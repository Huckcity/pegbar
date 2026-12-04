/**
 * Unit and property tests for the library assets and the PNG writer.
 *
 *   node --test library/tools/check.test.mjs
 *
 * These do not need the WebAssembly engine; `check.mjs` is the engine integration test.
 */

import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { encodePng } from "./png.mjs";
import { libraryDir } from "./engine.mjs";
import { buildPacks } from "./build-packs.mjs";
import { readZip } from "./zip.mjs";

const BRUSH_FIELDS = [
  "id",
  "name",
  "shape",
  "tipImage",
  "hardness",
  "aspect",
  "angle",
  "size",
  "minSize",
  "opacity",
  "flow",
  "spacing",
  "sizeFromPressure",
  "opacityFromPressure",
  "sizeFromTilt",
  "pressureCurve",
  "stabiliser",
  "jitter",
  "scatter",
  "grain",
  "texture",
  "mode",
  "wet",
];

const SHAPES = new Set(["round", "square", "ellipse", "image"]);
const MODES = new Set(["normal", "erase", "smudge", "multiply", "screen"]);

function mulberry32(seed) {
  return function random() {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function readChunks(bytes) {
  assert.equal(
    Buffer.from(bytes.subarray(0, 8)).toString("hex"),
    "89504e470d0a1a0a",
    "PNG signature",
  );
  const chunks = [];
  let offset = 8;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString("ascii");
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, data });
    offset += length + 12;
  }
  return chunks;
}

function decodePng(bytes) {
  const chunks = readChunks(bytes);
  const header = chunks.find((chunk) => chunk.type === "IHDR");
  assert.ok(header, "IHDR");
  const width = header.data.readUInt32BE(0);
  const height = header.data.readUInt32BE(4);
  assert.equal(header.data[8], 8, "bit depth");
  assert.equal(header.data[9], 6, "RGBA colour type");
  const idat = chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  assert.equal(raw.length, (stride + 1) * height, "scanline count");
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    assert.equal(raw[y * (stride + 1)], 0, "filter 0");
    pixels.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), y * stride);
  }
  return { width, height, pixels };
}

async function readJson(path) {
  return JSON.parse(await readFile(join(libraryDir, path), "utf8"));
}

test("the PNG writer round-trips random RGBA images", () => {
  const random = mulberry32(0x5eed);
  for (let round = 0; round < 12; round += 1) {
    const width = 1 + Math.floor(random() * 31);
    const height = 1 + Math.floor(random() * 17);
    const pixels = new Uint8Array(width * height * 4);
    for (let index = 0; index < pixels.length; index += 1) {
      pixels[index] = Math.floor(random() * 256);
    }
    const decoded = decodePng(encodePng(width, height, pixels));
    assert.equal(decoded.width, width);
    assert.equal(decoded.height, height);
    assert.deepEqual(decoded.pixels, pixels, `round ${round}: ${width}x${height}`);
  }
});

test("the manifest lists unique, licensed files that exist", async () => {
  const manifest = await readJson("manifest.json");
  assert.equal(manifest.format, 1);
  assert.equal(manifest.licence, "CC0-1.0");
  assert.ok(manifest.brushes.length >= 15);
  assert.ok(manifest.papers.length >= 4);
  assert.ok(manifest.palettes.length >= 5);
  assert.equal(manifest.templates.length, 7, "seven templates");
  assert.equal(manifest.films.length, 2, "two sample films");
  assert.equal(manifest.packs.length, 2, "two packs");
  const fields = {
    brushes: ["id", "name", "path", "licence", "blurb"],
    papers: ["id", "name", "path", "licence", "paperId", "width", "height", "tileable", "blurb"],
    palettes: ["id", "name", "path", "licence", "paletteId", "blurb"],
    templates: ["id", "name", "path", "licence", "frames", "fps", "width", "height", "blurb"],
    films: [
      "id",
      "name",
      "path",
      "licence",
      "frames",
      "fps",
      "width",
      "height",
      "durationMs",
      "blurb",
    ],
    packs: ["id", "name", "path", "version", "licence", "blurb", "price"],
  };
  const ids = new Set();
  for (const [section, required] of Object.entries(fields)) {
    for (const entry of manifest[section]) {
      assert.equal(entry.licence, "CC0-1.0", `${section}/${entry.id} licence`);
      for (const field of required) {
        assert.ok(field in entry, `${section}/${entry.id} has ${field}`);
      }
      assert.ok(entry.id && entry.name && entry.path, `${section} entry fields`);
      assert.ok(entry.blurb.length >= 8, `${section}/${entry.id} blurb`);
      const key = `${section}:${entry.id}`;
      assert.ok(!ids.has(key), `duplicate ${key}`);
      ids.add(key);
      const info = await stat(join(libraryDir, entry.path));
      assert.ok(info.isFile(), `${entry.path} exists`);
    }
  }
});

test("every brush is a complete, finite Brush object", async () => {
  const manifest = await readJson("manifest.json");
  const numericIds = new Set();
  const modes = new Map();
  for (const entry of manifest.brushes) {
    const brush = await readJson(entry.path);
    for (const field of BRUSH_FIELDS) {
      assert.ok(field in brush, `${entry.id} has ${field}`);
    }
    assert.equal(brush.name, entry.name, `${entry.id} name`);
    assert.ok(SHAPES.has(brush.shape), `${entry.id} shape`);
    assert.ok(MODES.has(brush.mode), `${entry.id} mode`);
    assert.ok(Number.isFinite(brush.id) && brush.id > 0, `${entry.id} id`);
    assert.ok(!numericIds.has(brush.id), `${entry.id} numeric id is unique`);
    numericIds.add(brush.id);
    for (const field of [
      "hardness",
      "opacity",
      "flow",
      "sizeFromPressure",
      "opacityFromPressure",
      "sizeFromTilt",
      "stabiliser",
      "jitter",
      "scatter",
      "grain",
      "wet",
    ]) {
      assert.ok(
        Number.isFinite(brush[field]) && brush[field] >= 0 && brush[field] <= 1,
        `${entry.id} ${field} is 0..1`,
      );
    }
    assert.ok(Number.isFinite(brush.size) && brush.size > 0, `${entry.id} size`);
    assert.ok(
      Number.isFinite(brush.minSize) && brush.minSize >= 0 && brush.minSize <= brush.size,
      `${entry.id} minSize`,
    );
    assert.ok(Number.isFinite(brush.spacing) && brush.spacing > 0, `${entry.id} spacing`);
    assert.equal(brush.pressureCurve.length, 4, `${entry.id} pressure curve`);
    for (const value of brush.pressureCurve) {
      assert.ok(Number.isFinite(value) && value >= 0 && value <= 1, `${entry.id} curve value`);
    }
    const count = modes.get(brush.mode) ?? 0;
    modes.set(brush.mode, count + 1);
  }
  assert.ok(modes.get("erase") >= 3, "three erasers");
  assert.ok(modes.get("smudge") >= 1, "a smudge");
});

test("every palette has named, valid swatches", async () => {
  const manifest = await readJson("manifest.json");
  const ids = new Set();
  for (const entry of manifest.palettes) {
    const palette = await readJson(entry.path);
    assert.equal(palette.name, entry.name, `${entry.id} name`);
    assert.equal(palette.id, entry.paletteId, `${entry.id} numeric id`);
    assert.ok(!ids.has(palette.id), `${entry.id} numeric id is unique`);
    ids.add(palette.id);
    assert.ok(palette.swatches.length >= 6, `${entry.id} swatch count`);
    for (const swatch of palette.swatches) {
      assert.ok(swatch.name.length > 0, `${entry.id} swatch name`);
      for (const channel of ["r", "g", "b", "a"]) {
        const value = swatch.color[channel];
        assert.ok(
          Number.isInteger(value) && value >= 0 && value <= 255,
          `${entry.id} ${swatch.name} ${channel}`,
        );
      }
    }
  }
});

test("every paper is a 512x512 RGBA tile", async () => {
  const manifest = await readJson("manifest.json");
  const ids = new Set();
  for (const entry of manifest.papers) {
    const bytes = await readFile(join(libraryDir, entry.path));
    const decoded = decodePng(bytes);
    assert.equal(decoded.width, entry.width, `${entry.id} width`);
    assert.equal(decoded.height, entry.height, `${entry.id} height`);
    assert.equal(entry.width, 512);
    assert.equal(entry.height, 512);
    assert.equal(entry.tileable, true, `${entry.id} tileable`);
    assert.ok(!ids.has(entry.paperId), `${entry.id} paperId is unique`);
    ids.add(entry.paperId);
    let variation = 0;
    for (let index = 4; index < decoded.pixels.length; index += 4) {
      if (decoded.pixels[index] !== decoded.pixels[index - 4]) variation += 1;
    }
    assert.ok(variation > 1000, `${entry.id} has texture, not a flat colour`);
  }
});

test("every template is a saved project with matching metadata", async () => {
  const manifest = await readJson("manifest.json");
  for (const entry of manifest.templates) {
    const bytes = await readFile(join(libraryDir, entry.path));
    assert.equal(bytes.subarray(0, 2).toString("ascii"), "PK", `${entry.id} is a zip`);
    assert.ok(bytes.length > 20000, `${entry.id} has content`);
    assert.ok(entry.frames > 0 && entry.fps > 0, `${entry.id} timing`);
    assert.ok(entry.width > 0 && entry.height > 0, `${entry.id} field`);
  }
});

test("every sample film is a saved project with matching metadata", async () => {
  const manifest = await readJson("manifest.json");
  for (const entry of manifest.films) {
    const bytes = await readFile(join(libraryDir, entry.path));
    assert.equal(bytes.subarray(0, 2).toString("ascii"), "PK", `${entry.id} is a zip`);
    assert.ok(bytes.length > 20000, `${entry.id} has content`);
    assert.ok(entry.frames > 0 && entry.fps > 0, `${entry.id} timing`);
    assert.ok(entry.width > 0 && entry.height > 0, `${entry.id} field`);
    assert.equal(entry.durationMs, Math.round((entry.frames / entry.fps) * 1000));
  }
});

test("the packs are deterministic and the zips on disk are current", async () => {
  const manifest = await readJson("manifest.json");
  const first = await buildPacks(manifest);
  const second = await buildPacks(manifest);
  assert.equal(first.length, manifest.packs.length);
  for (const [index, built] of first.entries()) {
    const entry = manifest.packs.find((pack) => pack.id === built.id);
    assert.ok(entry, `pack ${built.id} is in the manifest`);
    assert.deepEqual(second[index].bytes, built.bytes, `${built.id} builds the same twice`);
    const disk = await readFile(join(libraryDir, entry.path));
    assert.deepEqual(Buffer.from(built.bytes), disk, `${built.id}.zip on disk is current`);
  }
});

test("every pack follows the frozen format and its files are loadable assets", async () => {
  const manifest = await readJson("manifest.json");
  const expected = {
    brushes: { extension: ".json" },
    palettes: { extension: ".json" },
    papers: { extension: ".png" },
    templates: { extension: ".pegbar" },
  };
  for (const entry of manifest.packs) {
    const bytes = await readFile(join(libraryDir, entry.path));
    const files = readZip(bytes);
    assert.ok(files.has("pack.json"), `${entry.id} has pack.json`);
    const pack = JSON.parse(files.get("pack.json").toString("utf8"));
    assert.equal(pack.format, 1, `${entry.id} format`);
    for (const field of ["id", "name", "version", "licence", "blurb", "price"]) {
      assert.deepEqual(pack[field], entry[field], `${entry.id} ${field}`);
    }
    const referenced = new Set(["pack.json"]);
    const numericBrushIds = new Set();
    for (const [kind, meta] of Object.entries(expected)) {
      assert.ok(Array.isArray(pack[kind]) && pack[kind].length > 0, `${entry.id} has ${kind}`);
      for (const path of pack[kind]) {
        assert.ok(path.startsWith(`${kind}/`), `${entry.id} ${path} is under ${kind}/`);
        assert.ok(path.endsWith(meta.extension), `${entry.id} ${path} extension`);
        assert.ok(!referenced.has(path), `${entry.id} ${path} is listed once`);
        referenced.add(path);
        const data = files.get(path);
        assert.ok(data, `${entry.id} ${path} is in the zip`);
        if (kind === "brushes") {
          const brush = JSON.parse(data.toString("utf8"));
          for (const field of BRUSH_FIELDS) assert.ok(field in brush, `${entry.id} ${path} ${field}`);
          assert.ok(!numericBrushIds.has(brush.id), `${entry.id} brush id ${brush.id} is unique`);
          numericBrushIds.add(brush.id);
          assert.ok(SHAPES.has(brush.shape), `${entry.id} ${path} shape`);
          assert.ok(MODES.has(brush.mode), `${entry.id} ${path} mode`);
        } else if (kind === "palettes") {
          const palette = JSON.parse(data.toString("utf8"));
          assert.ok(Array.isArray(palette.swatches) && palette.swatches.length > 0);
        } else if (kind === "papers") {
          const decoded = decodePng(data);
          assert.equal(decoded.width, 512, `${entry.id} ${path} width`);
          assert.equal(decoded.height, 512, `${entry.id} ${path} height`);
        } else {
          assert.equal(data.subarray(0, 2).toString("ascii"), "PK", `${entry.id} ${path} is a project`);
          assert.ok(data.length > 20000, `${entry.id} ${path} has content`);
        }
      }
    }
    for (const path of files.keys()) {
      assert.ok(referenced.has(path), `${entry.id} has no unlisted file ${path}`);
    }
  }
});
