import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Brush } from "./model";
import {
  addOwnBrush,
  brushSlug,
  clearOwnBrushes,
  libraryBrushes,
  libraryPacks,
  loadManifest,
  normaliseBrush,
  normalisePalette,
  ownBrushes,
  ownBrushesSnapshot,
  readLibraryBrush,
  readLibraryPalette,
  resetLibraryCache,
  saveOwnBrush,
  setLibraryBase,
  subscribeOwnBrushes,
} from "./library";

class MemoryStorage {
  private values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

function brush(overrides: Partial<Brush> = {}): Brush {
  return {
    id: 1,
    name: "Hard pencil",
    shape: "round",
    tipImage: null,
    hardness: 0.9,
    aspect: 1,
    angle: 0,
    size: 7,
    minSize: 1,
    opacity: 0.9,
    flow: 1,
    spacing: 0.04,
    sizeFromPressure: 0.8,
    opacityFromPressure: 0.3,
    sizeFromTilt: 0,
    pressureCurve: [0.25, 0.25, 0.75, 0.75],
    stabiliser: 0.2,
    jitter: 0,
    scatter: 0,
    grain: 0.2,
    texture: null,
    mode: "normal",
    wet: 0,
    ...overrides,
  };
}

const MANIFEST = {
  format: 1,
  name: "Test library",
  version: "1.0.0",
  licence: "CC0-1.0",
  brushes: [
    {
      id: "hard-pencil",
      name: "Hard pencil",
      path: "brushes/hard-pencil.json",
      defaultColor: "#2b2a27",
    },
    {
      id: "chalk",
      name: "Chalk",
      path: "brushes/chalk.json",
      defaultColor: "#9a9388",
    },
  ],
  palettes: [
    { id: "cel-paint", name: "Cel paint", path: "palettes/cel-paint.json", paletteId: 2 },
  ],
  papers: [
    {
      id: "toothy",
      name: "Toothy watercolour",
      path: "papers/toothy.png",
      paperId: 2,
      baseColor: "#efe8d8",
      tileable: true,
    },
  ],
  templates: [
    {
      id: "bouncing-ball",
      name: "Bouncing ball",
      path: "templates/bouncing-ball.pegbar",
      frames: 24,
      fps: 12,
      width: 1920,
      height: 1080,
    },
  ],
};

const BRUSHES: Record<string, unknown> = {
  "brushes/hard-pencil.json": brush(),
  "brushes/chalk.json": brush({ id: 7, name: "Chalk", size: 30, scatter: 0.4 }),
};

const files = new Map<string, string | Uint8Array>();
let calls: string[] = [];

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function response(body: string | Uint8Array | undefined): Response {
  if (body === undefined) return new Response("missing", { status: 404, statusText: "Not Found" });
  return new Response(typeof body === "string" ? body : bufferOf(body), { status: 200 });
}

beforeEach(() => {
  files.clear();
  calls = [];
  vi.stubGlobal("localStorage", new MemoryStorage());
  setLibraryBase("http://studio.test/app/");
  resetLibraryCache();
  clearOwnBrushes();
  files.set("manifest.json", JSON.stringify(MANIFEST));
  for (const [path, value] of Object.entries(BRUSHES)) {
    files.set(path, JSON.stringify(value));
  }
  files.set(
    "palettes/cel-paint.json",
    JSON.stringify({
      id: 2,
      name: "Cel paint",
      swatches: [
        { name: "Ink", color: { r: 27, g: 24, b: 21, a: 255 } },
        { name: "Bad", color: { r: "no", g: 1, b: 2, a: 255 } },
        { name: "Sky", color: "#bcd9e8" },
      ],
    }),
  );
  vi.stubGlobal("fetch", (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url.href);
    const path = url.pathname.replace("/app/library/", "");
    return Promise.resolve(response(files.get(path)));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearOwnBrushes();
  resetLibraryCache();
});

describe("the starter library", () => {
  it("reads the manifest and fills in the sections this build has not added yet", async () => {
    const manifest = await loadManifest();
    expect(manifest.name).toBe("Test library");
    expect(manifest.brushes.map((entry) => entry.id)).toEqual(["hard-pencil", "chalk"]);
    expect(manifest.films).toEqual([]);
    expect(manifest.packs).toEqual([]);

    const brushes = await libraryBrushes();
    expect(brushes[0]?.defaultColor).toBe("#2b2a27");
    expect(await libraryPacks()).toEqual([]);
  });

  it("fetches the manifest and each file once, and hands back readable brushes", async () => {
    const first = await loadManifest();
    const second = await loadManifest();
    expect(second).toBe(first);
    expect(calls.filter((url) => url.endsWith("manifest.json"))).toHaveLength(1);

    const entry = first.brushes[1]!;
    const loaded = await readLibraryBrush(entry);
    expect(loaded.name).toBe("Chalk");
    expect(loaded.size).toBe(30);
    expect(loaded.scatter).toBe(0.4);
    await readLibraryBrush(entry);
    expect(calls.filter((url) => url.endsWith("brushes/chalk.json"))).toHaveLength(1);
  });

  it("turns a palette file into swatches the studio can use, dropping broken colours", async () => {
    const manifest = await loadManifest();
    const palette = await readLibraryPalette(manifest.palettes[0]!);
    expect(palette.name).toBe("Cel paint");
    expect(palette.swatches.map((swatch) => swatch.name)).toEqual(["Ink", "Sky"]);
    expect(palette.swatches[1]?.color).toEqual({ r: 188, g: 217, b: 232, a: 255 });
  });

  it("does not cache a failed fetch, so a retry can succeed", async () => {
    files.delete("manifest.json");
    await expect(loadManifest()).rejects.toThrow("could not load manifest.json");
    files.set("manifest.json", JSON.stringify(MANIFEST));
    const manifest = await loadManifest();
    expect(manifest.format).toBe(1);
    expect(calls.filter((url) => url.endsWith("manifest.json"))).toHaveLength(2);
  });

  it("refuses a manifest this studio does not read", async () => {
    files.set("manifest.json", JSON.stringify({ ...MANIFEST, format: 2 }));
    await expect(loadManifest()).rejects.toThrow("this studio reads 1");
  });

  it("clamps a foreign brush instead of trusting its numbers", () => {
    const loaded = normaliseBrush({
      name: "From a pack",
      size: -4,
      opacity: 9,
      spacing: 0,
      shape: "triangle",
      mode: "teleport",
      pressureCurve: [0.5],
    });
    expect(loaded.name).toBe("From a pack");
    expect(loaded.size).toBe(1);
    expect(loaded.opacity).toBe(1);
    expect(loaded.spacing).toBe(0.005);
    expect(loaded.shape).toBe("round");
    expect(loaded.mode).toBe("normal");
    expect(loaded.pressureCurve).toEqual([0.5, 0.25, 0.75, 0.75]);
  });

  it("normalises a palette that has the wrong shape", () => {
    const palette = normalisePalette(
      { name: "Broken", swatches: [{ name: "Good", color: "#ff0000" }, "not a swatch", { color: {} }] },
      "Fallback",
    );
    expect(palette.name).toBe("Broken");
    expect(palette.swatches).toEqual([
      { name: "Good", color: { r: 255, g: 0, b: 0, a: 255 } },
    ]);
    expect(normalisePalette({}, "Fallback").name).toBe("Fallback");
  });
});

describe("the person's own brushes", () => {
  it("saves a brush under a slug and lists it beside the library's", () => {
    const saved = saveOwnBrush("Chalk line", brush({ size: 11, scatter: 0.6 }));
    expect(saved.id).toBe("chalk-line");
    expect(brushSlug("  Chalk   line!! ")).toBe("chalk-line");
    expect(brushSlug("***")).toBe("brush");
    expect(ownBrushes().map((entry) => entry.id)).toEqual(["chalk-line"]);
    expect(ownBrushesSnapshot()).toBe(ownBrushesSnapshot());
    expect(ownBrushes()[0]?.params.scatter).toBe(0.6);
  });

  it("replaces a brush with the same slug rather than listing it twice", () => {
    saveOwnBrush("Chalk line", brush({ size: 11 }));
    saveOwnBrush("chalk LINE", brush({ size: 42 }));
    expect(ownBrushes()).toHaveLength(1);
    expect(ownBrushes()[0]?.params.size).toBe(42);
  });

  it("keeps saved brushes in the browser and tells subscribers", () => {
    const seen: number[] = [];
    const stop = subscribeOwnBrushes(() => seen.push(ownBrushes().length));
    saveOwnBrush("Hard pencil", brush());
    addOwnBrush(brush({ name: "Soft pencil", id: 2 }));
    stop();
    expect(seen).toEqual([1, 2]);
    const stored = localStorage.getItem("pegbar.brushes");
    expect(stored).not.toBeNull();
    const parsed: unknown = JSON.parse(stored ?? "[]");
    expect(Array.isArray(parsed) ? parsed.length : 0).toBe(2);
    clearOwnBrushes();
    expect(localStorage.getItem("pegbar.brushes")).toBeNull();
    expect(ownBrushes()).toEqual([]);
  });
});
