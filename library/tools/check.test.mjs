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
  assert.ok(manifest.templates.length >= 3);
  const ids = new Set();
  for (const section of ["brushes", "papers", "palettes", "templates"]) {
    for (const entry of manifest[section]) {
      assert.equal(entry.licence, "CC0-1.0", `${section}/${entry.id} licence`);
      assert.ok(entry.id && entry.name && entry.path, `${section} entry fields`);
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
