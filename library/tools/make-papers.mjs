#!/usr/bin/env node
/**
 * Build the four paper stocks.
 *
 *   node library/tools/make-papers.mjs
 *
 * Every tile is 512x512 RGBA and wraps seamlessly: the noise lattice and the ruling repeat on
 * the tile boundary, so a stock drawn as a pattern has no visible seam. The manifest points at
 * the PNGs this writes.
 */

import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writePng } from "./png.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const library = join(here, "..");
const outDir = join(library, "papers");
const SIZE = 512;

function mulberry32(seed) {
  return function random() {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lattice(x, y, period, seed) {
  const xi = ((x % period) + period) % period;
  const yi = ((y % period) + period) % period;
  let h = Math.imul(xi + 0x9e3779b9, 374761393) ^ Math.imul(yi + 0x85ebca6b, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177) ^ seed;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const smooth = (t) => t * t * (3 - 2 * t);

function valueNoise(x, y, period, seed) {
  const cell = SIZE / period;
  const gx = Math.floor(x / cell);
  const gy = Math.floor(y / cell);
  const fx = smooth((x - gx * cell) / cell);
  const fy = smooth((y - gy * cell) / cell);
  const a = lattice(gx, gy, period, seed);
  const b = lattice(gx + 1, gy, period, seed);
  const c = lattice(gx, gy + 1, period, seed);
  const d = lattice(gx + 1, gy + 1, period, seed);
  return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
}

function fbm(x, y, seed) {
  const periods = [4, 8, 16, 32, 64, 128, 256];
  let sum = 0;
  let weight = 0;
  let amplitude = 1;
  for (const period of periods) {
    sum += valueNoise(x, y, period, seed + period) * amplitude;
    weight += amplitude;
    amplitude *= 0.55;
  }
  return sum / weight;
}

function put(rgba, x, y, r, g, b, a = 255) {
  const i = (y * SIZE + x) * 4;
  rgba[i] = Math.max(0, Math.min(255, Math.round(r)));
  rgba[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
  rgba[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
  rgba[i + 3] = a;
}

function base(rgba, r, g, b) {
  for (let i = 0; i < SIZE * SIZE; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
}

function flecks(rgba, seed, count, minLuma, maxLuma) {
  const random = mulberry32(seed);
  for (let n = 0; n < count; n += 1) {
    const x = Math.floor(random() * SIZE);
    const y = Math.floor(random() * SIZE);
    const luma = minLuma + random() * (maxLuma - minLuma);
    const spread = 0.5 + random() * 0.9;
    const i = (y * SIZE + x) * 4;
    rgba[i] = Math.round(rgba[i] * (1 - spread) + luma * spread);
    rgba[i + 1] = Math.round(rgba[i + 1] * (1 - spread) + luma * spread);
    rgba[i + 2] = Math.round(rgba[i + 2] * (1 - spread) + luma * spread);
  }
}

function plain() {
  const rgba = new Uint8Array(SIZE * SIZE * 4);
  base(rgba, 246, 241, 230);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const broad = fbm(x, y, 11) - 0.5;
      const fine = lattice(x, y, SIZE, 90210) - 0.5;
      const shade = broad * 7 + fine * 3;
      put(rgba, x, y, 246 + shade, 241 + shade * 0.96, 230 + shade * 0.88);
    }
  }
  flecks(rgba, 71, 900, 220, 238);
  return rgba;
}

function toothy() {
  const rgba = new Uint8Array(SIZE * SIZE * 4);
  base(rgba, 239, 232, 216);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const broad = fbm(x, y, 23) - 0.5;
      const grain = valueNoise(x, y, 256, 419) - 0.5;
      const tooth = valueNoise(x, y, 128, 733) - 0.5;
      // A raised tooth catches light on one side and shadow on the other.
      const relief = tooth - valueNoise(x + 1, y + 1, 128, 733);
      const shade = broad * 13 + grain * 11 + relief * 26;
      put(rgba, x, y, 239 + shade, 232 + shade * 0.97, 216 + shade * 0.9);
    }
  }
  // Soft fibres pressed into the sheet.
  const random = mulberry32(3301);
  for (let n = 0; n < 380; n += 1) {
    const x0 = random() * SIZE;
    const y0 = random() * SIZE;
    const length = 4 + random() * 15;
    const drift = (random() - 0.5) * 3;
    const dark = random() < 0.5;
    for (let step = 0; step < length; step += 1) {
      const x = Math.floor((x0 + step + SIZE) % SIZE);
      const y = Math.floor((y0 + step * drift * 0.1 + SIZE) % SIZE);
      const i = (y * SIZE + x) * 4;
      const delta = dark ? -14 : 9;
      rgba[i] += delta;
      rgba[i + 1] += delta;
      rgba[i + 2] += delta;
    }
  }
  flecks(rgba, 17, 1400, 210, 232);
  return rgba;
}

function laid() {
  const rgba = new Uint8Array(SIZE * SIZE * 4);
  base(rgba, 242, 235, 221);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const broad = fbm(x, y, 41) - 0.5;
      const grain = lattice(x, y, SIZE, 1234) - 0.5;
      let shade = broad * 8 + grain * 4;
      // Laid lines every 8 px, with the light catching the top of each laid wire.
      const line = y % 8;
      if (line === 0) shade -= 9;
      else if (line === 1) shade += 3;
      // Chain lines every 64 px, a little heavier.
      if (x % 64 === 0) shade -= 13;
      else if (x % 64 === 1) shade += 3;
      put(rgba, x, y, 242 + shade, 235 + shade * 0.97, 221 + shade * 0.9);
    }
  }
  flecks(rgba, 53, 700, 214, 234);
  return rgba;
}

function blueprint() {
  const rgba = new Uint8Array(SIZE * SIZE * 4);
  base(rgba, 31, 78, 121);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const broad = fbm(x, y, 67) - 0.5;
      const grain = lattice(x, y, SIZE, 851) - 0.5;
      let shade = broad * 9 + grain * 4;
      let r = 31 + shade;
      let g = 78 + shade;
      let b = 121 + shade * 1.1;
      const minorX = x % 32 === 0;
      const minorY = y % 32 === 0;
      const majorX = x % 128 === 0;
      const majorY = y % 128 === 0;
      if (minorX || minorY) {
        r = r * 0.62 + 108 * 0.38;
        g = g * 0.62 + 160 * 0.38;
        b = b * 0.62 + 190 * 0.38;
      }
      if (majorX || majorY) {
        r = r * 0.4 + 198 * 0.6;
        g = g * 0.4 + 224 * 0.6;
        b = b * 0.4 + 240 * 0.6;
      }
      if (majorX && majorY) {
        r = 232;
        g = 243;
        b = 250;
      }
      put(rgba, x, y, r, g, b);
    }
  }
  // A faint wash, as if the print has been handled.
  const random = mulberry32(909);
  for (let n = 0; n < 55; n += 1) {
    const cx = random() * SIZE;
    const cy = random() * SIZE;
    const radius = 8 + random() * 40;
    const strength = 3 + random() * 6;
    for (let y = Math.floor(cy - radius); y <= cy + radius; y += 1) {
      for (let x = Math.floor(cx - radius); x <= cx + radius; x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy > radius * radius) continue;
        const i = (((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)) * 4;
        rgba[i] += strength;
        rgba[i + 1] += strength;
        rgba[i + 2] += strength;
      }
    }
  }
  return rgba;
}

const stocks = [
  ["plain.png", plain],
  ["toothy.png", toothy],
  ["laid.png", laid],
  ["blueprint.png", blueprint],
];

await mkdir(outDir, { recursive: true });
for (const [name, make] of stocks) {
  const rgba = make();
  await writePng(join(outDir, name), SIZE, SIZE, rgba);
  console.log(`wrote papers/${name} (${SIZE}x${SIZE})`);
}

