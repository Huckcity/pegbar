import { describe, expect, it } from "vitest";
import type { Brush } from "./model";
import type { SavedBrush } from "./library";
import { exportBrushPack, packFileName, parsePackManifest, readPack, readZip, writeZip } from "./packs";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function brush(overrides: Partial<Brush> = {}): Brush {
  return {
    id: 1,
    name: "Chalk line",
    shape: "square",
    tipImage: null,
    hardness: 0.7,
    aspect: 1.1,
    angle: 12,
    size: 18,
    minSize: 2,
    opacity: 0.75,
    flow: 0.9,
    spacing: 0.03,
    sizeFromPressure: 0.6,
    opacityFromPressure: 0.2,
    sizeFromTilt: 0.1,
    pressureCurve: [0.1, 0.2, 0.8, 0.9],
    stabiliser: 0.4,
    jitter: 0.05,
    scatter: 0.3,
    grain: 0.25,
    texture: null,
    mode: "normal",
    wet: 0.1,
    ...overrides,
  };
}

function saved(name: string, params: Brush): SavedBrush {
  return { id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, params, savedUnix: 0 };
}

/**
 * A zip whose entries are deflated, which the studio's own writer never makes: it proves the
 * reader against the compression another tool's pack uses.
 */
function bufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([bufferOf(data)])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function compressedZip(entries: { name: string; data: Uint8Array }[]): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const compressed = await deflateRaw(entry.data);
    const local = new Uint8Array(30 + name.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(8, 8, true);
    localView.setUint32(18, compressed.length, true);
    localView.setUint32(22, entry.data.length, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);

    const header = new Uint8Array(46 + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 8, true);
    view.setUint16(10, 8, true);
    view.setUint32(20, compressed.length, true);
    view.setUint32(24, entry.data.length, true);
    view.setUint16(28, name.length, true);
    view.setUint32(42, offset, true);
    header.set(name, 46);
    parts.push(local, compressed);
    central.push(header);
    offset += local.length + compressed.length;
  }
  const directorySize = central.reduce((total, part) => total + part.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, entries.length, true);
  endView.setUint16(10, entries.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);
  const total = offset + directorySize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...parts, ...central, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

describe("brush packs", () => {
  it("exports the person's brushes in the format the contract fixes, and reads them back", async () => {
    const bytes = exportBrushPack(
      [
        saved("Chalk line", brush({ size: 18, scatter: 0.3, opacity: 0.75 })),
        saved("Chalk line", brush({ id: 2, size: 40 })),
      ],
      { name: "My brushes" },
    );
    const contents = await readPack(bytes);
    expect(contents.manifest.format).toBe(1);
    expect(contents.manifest.id).toBe("my-brushes");
    expect(contents.manifest.name).toBe("My brushes");
    expect(contents.manifest.price).toBeNull();
    expect(contents.manifest.brushes).toEqual([
      "brushes/chalk-line.json",
      "brushes/chalk-line-2.json",
    ]);
    expect(contents.brushes).toHaveLength(2);
    expect(contents.brushes[0]?.brush.size).toBe(18);
    expect(contents.brushes[0]?.brush.scatter).toBe(0.3);
    expect(contents.brushes[0]?.brush.opacity).toBe(0.75);
    expect(contents.brushes[1]?.brush.size).toBe(40);
    expect(contents.palettes).toEqual([]);
    expect(contents.templates).toEqual([]);
    expect(packFileName("My brushes")).toBe("my-brushes.zip");
  });

  it("reads a pack written by another tool with deflated entries", async () => {
    const pack = {
      format: 1,
      id: "starter",
      name: "Starter",
      version: "1.0.0",
      licence: "CC0-1.0",
      blurb: "A starter pack",
      price: null,
      brushes: ["brushes/soft-pencil.json"],
      palettes: [],
      papers: [],
      templates: [],
    };
    const bytes = await compressedZip([
      { name: "pack.json", data: encoder.encode(JSON.stringify(pack)) },
      {
        name: "brushes/soft-pencil.json",
        data: encoder.encode(JSON.stringify(brush({ name: "Soft pencil", size: 9 }))),
      },
    ]);
    const contents = await readPack(bytes);
    expect(contents.manifest.id).toBe("starter");
    expect(contents.brushes[0]?.brush.name).toBe("Soft pencil");
    expect(contents.brushes[0]?.brush.size).toBe(9);
  });

  it("keeps a pack's palette, paper metadata and template bytes", async () => {
    const bytes = writeZip([
      {
        name: "pack.json",
        data: encoder.encode(
          JSON.stringify({
            format: 1,
            id: "ink-and-paper",
            name: "Ink and paper",
            brushes: [],
            palettes: ["palettes/ink.json"],
            papers: ["papers/blueprint.json"],
            templates: ["templates/logo-sting.pegbar"],
          }),
        ),
      },
      {
        name: "palettes/ink.json",
        data: encoder.encode(
          JSON.stringify({
            id: 3,
            name: "Ink",
            swatches: [{ name: "Ink", color: { r: 0, g: 0, b: 0, a: 255 } }],
          }),
        ),
      },
      {
        name: "papers/blueprint.json",
        data: encoder.encode(JSON.stringify({ name: "Blueprint grid", baseColor: "#1f4e79" })),
      },
      { name: "templates/logo-sting.pegbar", data: new Uint8Array([80, 75, 3, 4]) },
    ]);
    const contents = await readPack(bytes);
    expect(contents.palettes[0]?.palette.name).toBe("Ink");
    expect(contents.papers[0]?.name).toBe("Blueprint grid");
    expect(contents.papers[0]?.baseColor).toBe("#1f4e79");
    expect(contents.templates[0]?.name).toBe("logo sting");
    expect(Array.from(contents.templates[0]?.bytes ?? [])).toEqual([80, 75, 3, 4]);
  });

  it("refuses a zip that is not a pack", async () => {
    await expect(readPack(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow("not a zip");
    await expect(
      readPack(writeZip([{ name: "other.json", data: encoder.encode("{}") }])),
    ).rejects.toThrow("does not contain it");
  });

  it("refuses a pack whose manifest is the wrong format, or whose files escape the zip", async () => {
    const badFormat = writeZip([
      {
        name: "pack.json",
        data: encoder.encode(JSON.stringify({ format: 2, id: "x", name: "X" })),
      },
    ]);
    await expect(readPack(badFormat)).rejects.toThrow("this studio reads 1");
    await expect(
      readZip(writeZip([{ name: "../outside.json", data: encoder.encode("{}") }])),
    ).rejects.toThrow("outside it");
  });

  it("refuses a pack that names a file it does not carry", async () => {
    const bytes = writeZip([
      {
        name: "pack.json",
        data: encoder.encode(
          JSON.stringify({
            format: 1,
            id: "missing",
            name: "Missing",
            brushes: ["brushes/gone.json"],
          }),
        ),
      },
    ]);
    await expect(readPack(bytes)).rejects.toThrow("does not contain it");
  });

  it("parses the manifest's optional fields with the contract's defaults", () => {
    const manifest = parsePackManifest({ format: 1, id: "x", name: "X", brushes: ["b.json"] });
    expect(manifest.version).toBe("1.0.0");
    expect(manifest.licence).toBe("CC0-1.0");
    expect(manifest.price).toBeNull();
    expect(manifest.palettes).toEqual([]);
    expect(() => parsePackManifest({ format: 1, name: "No id" })).toThrow("no id or name");
    expect(() => parsePackManifest({ format: 1, id: "x", name: "X", brushes: [4] })).toThrow(
      "not a file path",
    );
  });

  it("round-trips a stored entry's bytes exactly", async () => {
    const data = new Uint8Array([0, 255, 10, 128, 1, 2, 3]);
    const files = await readZip(writeZip([{ name: "bytes.bin", data }]));
    expect(decoder.decode(files.get("bytes.bin"))).toBe(decoder.decode(data));
  });
});
