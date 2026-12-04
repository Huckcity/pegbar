#!/usr/bin/env node
/**
 * Render contact sheets for the library's sample films, so a person can look at them.
 *
 *   node library/tools/film-sheets.mjs                 every film in the manifest
 *   node library/tools/film-sheets.mjs kite walk       only these ids
 *   node library/tools/film-sheets.mjs --out /tmp/x    write somewhere else
 *   node library/tools/film-sheets.mjs --frame 30 kite also write frame 30 at full sheet width
 *
 * Each film is opened from its saved project and rendered the way an export renders it (art
 * planes only, composited on white), then twelve frames spread across the film are laid out four
 * across. Sheets go to `library/out/films/`, which git ignores: they are for looking at, and are
 * made again from the films whenever someone wants them.
 */

import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadEngine, libraryDir, readManifest } from "./engine.mjs";
import { writePng } from "./png.mjs";

const args = process.argv.slice(2);
let outDir = join(libraryDir, "out", "films");
let single = null;
const ids = [];
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--out") outDir = args[(index += 1)];
  else if (args[index] === "--frame") single = Number(args[(index += 1)]);
  else ids.push(args[index]);
}

const engine = await loadEngine();
const manifest = await readManifest();
const entries = manifest.films.filter((entry) => ids.length === 0 || ids.includes(entry.id));
// A film that is still being drawn is not in the manifest yet; take it from films/ by id.
for (const id of ids) {
  if (!entries.some((entry) => entry.id === id)) {
    entries.push({ id, path: `films/${id}.pegbar` });
  }
}

/** Render one frame as an export would, flattened onto white. */
function frame(session, scene, index, width, height) {
  const pixels = new Uint8Array(
    session.renderFrame(scene, index, {
      width,
      height,
      background: null,
      paper: false,
      onion: null,
      channels: { pencil: true, ink: true, paint: true },
      reference: false,
      guides: false,
      pegbar: false,
      onlyPlane: null,
    }),
  );
  for (let i = 0; i < pixels.length; i += 4) {
    const a = pixels[i + 3] / 255;
    pixels[i] = Math.round(pixels[i] * a + 255 * (1 - a));
    pixels[i + 1] = Math.round(pixels[i + 1] * a + 255 * (1 - a));
    pixels[i + 2] = Math.round(pixels[i + 2] * a + 255 * (1 - a));
    pixels[i + 3] = 255;
  }
  return pixels;
}

function blit(sheet, sheetWidth, tile, tileWidth, tileHeight, left, top) {
  for (let y = 0; y < tileHeight; y += 1) {
    const from = y * tileWidth * 4;
    sheet.set(tile.subarray(from, from + tileWidth * 4), ((top + y) * sheetWidth + left) * 4);
  }
}

await mkdir(outDir, { recursive: true });

const COLUMNS = 4;
const ROWS = 3;
const TILE_W = 400;
const GAP = 8;

for (const entry of entries) {
  const session = engine.WasmSession.fromProject(await readFile(join(libraryDir, entry.path)));
  const film = session.film();
  const scene = film.scenes[0];
  const tileH = Math.round((TILE_W * film.field.h) / film.field.w);
  const count = COLUMNS * ROWS;
  const width = COLUMNS * TILE_W + (COLUMNS + 1) * GAP;
  const height = ROWS * tileH + (ROWS + 1) * GAP;
  const sheet = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0; i < sheet.length; i += 4) {
    sheet[i] = 46;
    sheet[i + 1] = 44;
    sheet[i + 2] = 42;
  }
  const picked = [];
  for (let index = 0; index < count; index += 1) {
    // Spread across the whole film, first frame to last.
    const at = Math.round((index * (scene.length - 1)) / (count - 1));
    picked.push(at);
    const tile = frame(session, scene.id, at, TILE_W, tileH);
    const column = index % COLUMNS;
    const row = Math.floor(index / COLUMNS);
    blit(sheet, width, tile, TILE_W, tileH, GAP + column * (TILE_W + GAP), GAP + row * (tileH + GAP));
  }
  await writePng(join(outDir, `${entry.id}.png`), width, height, sheet);
  console.log(`wrote ${entry.id}.png (frames ${picked.join(", ")})`);

  if (single !== null) {
    const fullW = 1280;
    const fullH = Math.round((fullW * film.field.h) / film.field.w);
    const at = Math.min(scene.length - 1, Math.max(0, single));
    await writePng(
      join(outDir, `${entry.id}-frame-${String(at).padStart(3, "0")}.png`),
      fullW,
      fullH,
      frame(session, scene.id, at, fullW, fullH),
    );
    console.log(`wrote ${entry.id}-frame-${String(at).padStart(3, "0")}.png`);
  }
  session.free();
}
