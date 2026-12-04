#!/usr/bin/env node
/**
 * Load every asset in the library through the engine, and say what happened.
 *
 *   ./scripts/build-wasm.sh
 *   node library/tools/check.mjs
 *
 * Brushes are drawn on a scratch sheet; papers are imported as images; palettes are set on a
 * session; templates are opened as projects, validated and rendered. A brush or asset that the
 * engine cannot read fails the run. If the engine build does not yet implement a brush mode
 * (for example, an older paper engine without smudge), the preset is reported as deferred and
 * `--strict` turns that into a failure.
 */

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { loadEngine, libraryDir } from "./engine.mjs";
import { encodePng } from "./png.mjs";
import { color, fillAll, stroke, targetFor } from "./draw.mjs";
import { readZip, safeZipPath } from "./zip.mjs";

const STRICT = process.argv.includes("--strict");
const WIDTH = 640;
const HEIGHT = 400;

const { WasmSession, formatVersion } = await loadEngine();

const problems = [];
const deferred = [];

function fail(message) {
  problems.push(message);
}

function note(message) {
  console.log(message);
}

function requireFields(entry, fields, where) {
  for (const field of fields) {
    if (!(field in entry)) fail(`${where} is missing "${field}"`);
  }
}

function safePath(where) {
  const full = resolve(libraryDir, where);
  if (full !== libraryDir && !full.startsWith(`${libraryDir}${sep}`)) {
    fail(`path escapes the library: ${where}`);
    return null;
  }
  return full;
}

async function readAsset(entry, kind) {
  const path = safePath(entry.path);
  if (!path) return null;
  let info;
  try {
    info = await stat(path);
  } catch {
    fail(`${kind} ${entry.id}: ${entry.path} does not exist`);
    return null;
  }
  if (!info.isFile()) {
    fail(`${kind} ${entry.id}: ${entry.path} is not a file`);
    return null;
  }
  return { path, bytes: await readFile(path) };
}

function parseJson(bytes, where) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    fail(`${where}: not valid JSON (${error.message})`);
    return null;
  }
}

function assertSame(actual, expected, message) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Brushes

function brushPath() {
  const points = [];
  const steps = 220;
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    points.push({
      x: 70 + 500 * t,
      y: 200 + Math.sin(t * Math.PI * 3.2) * 34,
      pressure: 0.12 + 0.82 * Math.sin(t * Math.PI),
    });
  }
  return points;
}

function render(session, width, height, channels = { pencil: true, ink: true, paint: true }) {
  const film = session.film();
  const scene = film.scenes[0].id;
  const pixels = session.renderFrame(scene, 0, {
    width,
    height,
    background: null,
    paper: false,
    onion: null,
    channels,
    reference: true,
    guides: false,
    pegbar: false,
    onlyPlane: null,
  });
  return new Uint8Array(pixels);
}

function difference(before, after, width, height) {
  const map = new Float32Array(width * height);
  const columns = new Uint32Array(width);
  let changed = 0;
  let sum = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const delta =
        (Math.abs(before[i] - after[i]) +
          Math.abs(before[i + 1] - after[i + 1]) +
          Math.abs(before[i + 2] - after[i + 2]) +
          Math.abs(before[i + 3] - after[i + 3])) /
        4;
      map[y * width + x] = delta;
      if (delta > 2) {
        changed += 1;
        sum += delta;
        columns[x] += 1;
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }
  const bboxW = Math.max(0, maxX - minX + 1);
  const bboxH = Math.max(0, maxY - minY + 1);
  let activeColumns = 0;
  let columnPixels = 0;
  for (const count of columns) {
    if (count > 0) {
      activeColumns += 1;
      columnPixels += count;
    }
  }
  return {
    map,
    changed,
    mean: changed === 0 ? 0 : sum / changed,
    bboxW,
    bboxH,
    thickness: activeColumns === 0 ? 0 : columnPixels / activeColumns,
    coverage: bboxW * bboxH === 0 ? 0 : changed / (bboxW * bboxH),
  };
}

function shapeVector(diff, width, height, columns = 64, rows = 40) {
  const vector = new Float32Array(columns * rows);
  const blockW = width / columns;
  const blockH = height / rows;
  let max = 0;
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      let sum = 0;
      let count = 0;
      const x0 = Math.floor(column * blockW);
      const x1 = Math.floor((column + 1) * blockW);
      const y0 = Math.floor(row * blockH);
      const y1 = Math.floor((row + 1) * blockH);
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          sum += diff.map[y * width + x];
          count += 1;
        }
      }
      const value = count === 0 ? 0 : sum / count;
      vector[row * columns + column] = value;
      max = Math.max(max, value);
    }
  }
  if (max > 0) {
    for (let index = 0; index < vector.length; index += 1) vector[index] /= max;
  }
  return { vector, max };
}

function vectorDistance(a, b) {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) {
    sum += Math.abs(a[index] - b[index]);
  }
  return sum / a.length;
}

function drawUnderlay(session, drawing) {
  const target = targetFor(session, drawing, "pencil");
  fillAll(session, drawing, "pencil", color("#d6d2ca"));
  const underlayBrush = {
    id: 900,
    name: "Check underlay",
    shape: "round",
    tipImage: null,
    hardness: 1.0,
    aspect: 1.0,
    angle: 0.0,
    size: 15.0,
    minSize: 15.0,
    opacity: 0.9,
    flow: 1.0,
    spacing: 0.05,
    sizeFromPressure: 0.0,
    opacityFromPressure: 0.0,
    sizeFromTilt: 0.0,
    pressureCurve: [0.0, 0.0, 1.0, 1.0],
    stabiliser: 0.0,
    jitter: 0.0,
    scatter: 0.0,
    grain: 0.0,
    texture: null,
    mode: "normal",
    wet: 0.0,
  };
  const ink = color("#34312d");
  for (let x = 40; x <= WIDTH - 40; x += 44) {
    stroke(session, target, underlayBrush, ink, [
      { x, y: 28 },
      { x, y: HEIGHT - 28 },
    ]);
  }
}

async function checkBrushes(manifest) {
  note(`\nBrushes (${manifest.brushes.length})`);
  const records = [];
  for (const entry of manifest.brushes) {
    requireFields(entry, ["id", "name", "licence", "path"], `brush ${entry.id}`);
    if (entry.licence !== "CC0-1.0") fail(`brush ${entry.id}: licence is ${entry.licence}`);
    const asset = await readAsset(entry, "brush");
    if (!asset) continue;
    const brush = parseJson(asset.bytes, `brush ${entry.id}`);
    if (!brush) continue;
    assertSame(brush.name, entry.name, `brush ${entry.id}: manifest name and data name differ`);
    if (entry.defaultColor && !/^#[0-9a-fA-F]{6}$/.test(entry.defaultColor)) {
      fail(`brush ${entry.id}: defaultColor is not #rrggbb`);
    }
    const ink = color(entry.defaultColor ?? "#24221f");

    const session = new WasmSession(12, 1, WIDTH, HEIGHT, 1);
    const drawing = session.newDrawing(entry.name);
    session.setExposure(1, 1, 0, 1, drawing);
    drawUnderlay(session, drawing);
    const target = { drawing, channel: "pencil" };
    const before = render(session, WIDTH, HEIGHT);
    let modeDeferred = false;
    try {
      stroke(session, target, brush, ink, brushPath());
    } catch (error) {
      if (
        error &&
        error.kind === "unsupported" &&
        typeof error.message === "string" &&
        /brush mode/.test(error.message)
      ) {
        modeDeferred = true;
        deferred.push(
          `${entry.id}: parsed, but this engine build lacks the ${brush.mode} brush mode`,
        );
      } else {
        fail(`brush ${entry.id}: ${error.message ?? error}`);
        session.free();
        continue;
      }
    }
    if (modeDeferred) {
      note(`  ${entry.id.padEnd(22)} parsed; mode "${brush.mode}" not in this engine build yet`);
      session.free();
      continue;
    }
    const after = render(session, WIDTH, HEIGHT);
    const diff = difference(before, after, WIDTH, HEIGHT);
    const shape = shapeVector(diff, WIDTH, HEIGHT);
    if (diff.changed < 60 || shape.max < 1) {
      fail(`brush ${entry.id}: drew nothing visible (${diff.changed} changed pixels)`);
    } else {
      records.push({ entry, brush, diff, shape });
      note(
        `  ${entry.id.padEnd(22)} ${String(diff.changed).padStart(6)} px  ` +
          `bbox ${diff.bboxW}x${diff.bboxH}  thickness ${diff.thickness.toFixed(1)}  ` +
          `mean ${diff.mean.toFixed(1)}  coverage ${(diff.coverage * 100).toFixed(0)}%`,
      );
    }
    if (records.length > 0) {
      const last = records[records.length - 1];
      last.pixels = after;
    }
    session.free();
  }

  // Every pair must differ visibly. Shape distance catches different tips and pressure
  // responses; the mean and width ratios catch different darkness and weight.
  let closest = { distance: Infinity, a: null, b: null };
  for (let i = 0; i < records.length; i += 1) {
    for (let j = i + 1; j < records.length; j += 1) {
      const a = records[i];
      const b = records[j];
      const distance = vectorDistance(a.shape.vector, b.shape.vector);
      const meanRatio =
        Math.abs(a.diff.mean - b.diff.mean) / Math.max(a.diff.mean, b.diff.mean, 1);
      const widthRatio =
        Math.abs(a.diff.bboxW - b.diff.bboxW) / Math.max(a.diff.bboxW, b.diff.bboxW, 1);
      const heightRatio =
        Math.abs(a.diff.bboxH - b.diff.bboxH) / Math.max(a.diff.bboxH, b.diff.bboxH, 1);
      const thicknessRatio =
        Math.abs(a.diff.thickness - b.diff.thickness) /
        Math.max(a.diff.thickness, b.diff.thickness, 1);
      if (distance < closest.distance) {
        closest = { distance, a: a.entry.id, b: b.entry.id };
      }
      if (
        distance < 0.012 &&
        meanRatio < 0.08 &&
        widthRatio < 0.12 &&
        heightRatio < 0.12 &&
        thicknessRatio < 0.15
      ) {
        fail(
          `brushes ${a.entry.id} and ${b.entry.id} draw the same line ` +
            `(shape ${distance.toFixed(4)}, mean ${meanRatio.toFixed(3)}, ` +
            `width ${widthRatio.toFixed(3)}, height ${heightRatio.toFixed(3)}, ` +
            `thickness ${thicknessRatio.toFixed(3)})`,
        );
      }
    }
  }
  if (records.length > 1) {
    note(
      `  closest pair: ${closest.a} / ${closest.b} shape distance ${closest.distance.toFixed(4)}`,
    );
  }

  await writeContactSheet(records);
  return records.length;
}

async function writeContactSheet(records) {
  if (records.length === 0) return;
  const columns = 4;
  const rows = Math.ceil(records.length / columns);
  const tileW = 320;
  const tileH = 200;
  const out = new Uint8Array(tileW * columns * tileH * rows * 4);
  for (let index = 0; index < out.length; index += 4) {
    out[index] = 250;
    out[index + 1] = 248;
    out[index + 2] = 243;
    out[index + 3] = 255;
  }
  records.forEach((record, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    const pixels = record.pixels;
    for (let y = 0; y < tileH; y += 1) {
      for (let x = 0; x < tileW; x += 1) {
        const source = ((y * 2) * WIDTH + x * 2) * 4;
        const dest = ((row * tileH + y) * (tileW * columns) + col * tileW + x) * 4;
        // The engine hands back premultiplied pixels; composite the tile over paper so the
        // erasers read as holes rather than as black lines.
        const alpha = pixels[source + 3] / 255;
        out[dest] = Math.round(pixels[source] + 250 * (1 - alpha));
        out[dest + 1] = Math.round(pixels[source + 1] + 248 * (1 - alpha));
        out[dest + 2] = Math.round(pixels[source + 2] + 243 * (1 - alpha));
        out[dest + 3] = 255;
      }
    }
  });
  const outDir = join(libraryDir, "out");
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "brush-sheet.png"), encodePng(tileW * columns, tileH * rows, out));
  note(`  contact sheet: library/out/brush-sheet.png`);
}

// ---------------------------------------------------------------------------------------------
// Palettes

async function checkPalettes(manifest) {
  note(`\nPalettes (${manifest.palettes.length})`);
  let loaded = 0;
  for (const entry of manifest.palettes) {
    requireFields(
      entry,
      ["id", "name", "licence", "path", "paletteId"],
      `palette ${entry.id}`,
    );
    if (entry.licence !== "CC0-1.0") fail(`palette ${entry.id}: licence is ${entry.licence}`);
    const asset = await readAsset(entry, "palette");
    if (!asset) continue;
    const palette = parseJson(asset.bytes, `palette ${entry.id}`);
    if (!palette) continue;
    assertSame(palette.name, entry.name, `palette ${entry.id}: manifest name and data name differ`);
    assertSame(palette.id, entry.paletteId, `palette ${entry.id}: numeric id differs`);
    if (!Array.isArray(palette.swatches) || palette.swatches.length === 0) {
      fail(`palette ${entry.id}: has no swatches`);
      continue;
    }
    const session = new WasmSession(1, 1, 64, 64, 1);
    try {
      session.setPalette(palette);
      const film = session.film();
      assertSame(film.palette, palette, `palette ${entry.id}: engine round trip differs`);
      note(`  ${entry.id.padEnd(22)} ${palette.swatches.length} swatches`);
      loaded += 1;
    } catch (error) {
      fail(`palette ${entry.id}: ${error.message ?? error}`);
    }
    session.free();
  }
  return loaded;
}

// ---------------------------------------------------------------------------------------------
// Papers

function pngSize(bytes) {
  if (bytes.length < 24) return null;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return null;
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function checkPapers(manifest) {
  note(`\nPapers (${manifest.papers.length})`);
  let loaded = 0;
  for (const entry of manifest.papers) {
    requireFields(
      entry,
      ["id", "name", "licence", "path", "paperId", "width", "height"],
      `paper ${entry.id}`,
    );
    if (entry.licence !== "CC0-1.0") fail(`paper ${entry.id}: licence is ${entry.licence}`);
    const asset = await readAsset(entry, "paper");
    if (!asset) continue;
    const size = pngSize(asset.bytes);
    if (!size) {
      fail(`paper ${entry.id}: ${entry.path} is not a PNG`);
      continue;
    }
    if (size.width !== entry.width || size.height !== entry.height) {
      fail(
        `paper ${entry.id}: manifest says ${entry.width}x${entry.height}, PNG is ${size.width}x${size.height}`,
      );
    }
    const session = new WasmSession(1, 1, entry.width, entry.height, 1);
    try {
      const name = `Paper ${entry.id}`;
      const report = session.importInto(asset.bytes, {
        kind: "image",
        scene: 1,
        plane: 1,
        startFrame: 0,
        hold: 1,
        channel: "paint",
        name,
      });
      if (report.drawings !== 1) {
        fail(`paper ${entry.id}: engine imported ${report.drawings} drawings, expected 1`);
        session.free();
        continue;
      }
      const film = session.film();
      const drawing = film.drawings.find((item) => item.name === name);
      if (!drawing) {
        fail(`paper ${entry.id}: the imported drawing is not in the film`);
        session.free();
        continue;
      }
      if (drawing.size.w !== entry.width || drawing.size.h !== entry.height) {
        fail(
          `paper ${entry.id}: engine decoded ${drawing.size.w}x${drawing.size.h}, expected ${entry.width}x${entry.height}`,
        );
      }
      const pixels = render(session, entry.width, entry.height, {
        pencil: true,
        ink: true,
        paint: true,
      });
      let opaque = 0;
      for (let index = 3; index < pixels.length; index += 4) {
        if (pixels[index] > 0) opaque += 1;
      }
      if (opaque === 0) fail(`paper ${entry.id}: the imported texture rendered blank`);

      // The paper id is a project field, so prove it survives a save and reopen as well.
      const snapshot = session.film();
      snapshot.paper = entry.paperId;
      session.setFilm(snapshot);
      const reopened = WasmSession.fromProject(session.save());
      const paper = reopened.film().paper;
      if (paper !== entry.paperId) {
        fail(`paper ${entry.id}: paper id ${entry.paperId} did not survive save/open (got ${paper})`);
      }
      reopened.free();
      note(
        `  ${entry.id.padEnd(22)} ${entry.width}x${entry.height} PNG, ` +
          `${opaque} opaque pixels, paperId ${entry.paperId}`,
      );
      loaded += 1;
    } catch (error) {
      fail(`paper ${entry.id}: ${error.message ?? error}`);
    }
    session.free();
  }
  return loaded;
}

// ---------------------------------------------------------------------------------------------
// Templates

function countVisible(pixels) {
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (
      pixels[index] < 250 ||
      pixels[index + 1] < 250 ||
      pixels[index + 2] < 250
    ) {
      count += 1;
    }
  }
  return count;
}

function rendered(session, scene, frame, width, height, reference) {
  return countVisible(
    session.renderFrame(scene, frame, {
      width,
      height,
      background: { r: 255, g: 255, b: 255, a: 255 },
      paper: false,
      onion: null,
      channels: { pencil: true, ink: true, paint: true },
      reference,
      guides: false,
      pegbar: false,
      onlyPlane: null,
    }),
  );
}

function renderedPlane(session, scene, frame, width, height, plane, reference) {
  return countVisible(
    session.renderFrame(scene, frame, {
      width,
      height,
      background: { r: 255, g: 255, b: 255, a: 255 },
      paper: false,
      onion: null,
      channels: { pencil: true, ink: true, paint: true },
      reference,
      guides: false,
      pegbar: false,
      onlyPlane: plane,
    }),
  );
}

async function checkTemplates(manifest, papers, palettes) {
  note(`\nTemplates (${manifest.templates.length})`);
  const paperIds = new Set(papers.map((paper) => paper.paperId));
  const paletteIds = new Set(palettes.map((palette) => palette.paletteId));
  let loaded = 0;
  for (const entry of manifest.templates) {
    requireFields(
      entry,
      ["id", "name", "licence", "path", "frames", "fps", "width", "height", "blurb"],
      `template ${entry.id}`,
    );
    if (entry.licence !== "CC0-1.0") fail(`template ${entry.id}: licence is ${entry.licence}`);
    if (typeof entry.blurb !== "string" || entry.blurb.trim().length < 8) {
      fail(`template ${entry.id}: blurb is missing or too short`);
    }
    const asset = await readAsset(entry, "template");
    if (!asset) continue;
    try {
      const session = WasmSession.fromProject(asset.bytes);
      const film = session.film();
      const issues = session.validate().filter((issue) => issue.severity === "error");
      if (issues.length > 0) {
        fail(`template ${entry.id}: ${issues.map((issue) => issue.message).join("; ")}`);
        session.free();
        continue;
      }
      if (film.meta.title !== entry.name) {
        fail(`template ${entry.id}: manifest name "${entry.name}" and film title "${film.meta.title}" differ`);
      }
      const frames = film.scenes.reduce((sum, scene) => sum + scene.length, 0);
      if (frames !== entry.frames) {
        fail(`template ${entry.id}: manifest says ${entry.frames} frames, film has ${frames}`);
      }
      const fps = film.fps.num / film.fps.den;
      if (Math.abs(fps - entry.fps) > 1e-6) {
        fail(`template ${entry.id}: manifest says ${entry.fps} fps, film is ${fps}`);
      }
      if (film.field.w !== entry.width || film.field.h !== entry.height) {
        fail(
          `template ${entry.id}: manifest says ${entry.width}x${entry.height}, film is ${film.field.w}x${film.field.h}`,
        );
      }
      if (film.drawings.length < 2) {
        fail(`template ${entry.id}: a starter film needs more than one drawing`);
      }
      if (film.paper !== null && !paperIds.has(film.paper)) {
        fail(`template ${entry.id}: paper ${film.paper} is not in the library`);
      }
      if (!paletteIds.has(film.palette.id)) {
        fail(`template ${entry.id}: palette ${film.palette.id} is not in the library`);
      }
      for (const scene of film.scenes) {
        for (const plane of scene.planes) {
          if (plane.exposures.length === 0) {
            fail(`template ${entry.id}: plane ${plane.name} has no exposures`);
          }
        }
        for (const key of scene.camera.keys) {
          if (key.frame < 0 || key.frame >= scene.length) {
            fail(`template ${entry.id}: camera key at ${key.frame} is outside scene "${scene.name}"`);
          }
        }
      }
      const scene = film.scenes[0].id;
      const firstVisible = rendered(session, scene, 0, film.field.w, film.field.h, true);
      const firstArt = rendered(session, scene, 0, film.field.w, film.field.h, false);
      const lastFrame = film.scenes[0].length - 1;
      const lastVisible = rendered(session, scene, lastFrame, film.field.w, film.field.h, true);
      const lastArt = rendered(session, scene, lastFrame, film.field.w, film.field.h, false);
      if (firstVisible === 0 || lastVisible === 0) {
        fail(`template ${entry.id}: a frame rendered empty`);
      }
      if (firstArt === 0 && firstVisible === 0) {
        fail(`template ${entry.id}: the first frame has no art and no guide`);
      }
      if (lastArt === 0 && lastVisible === 0) {
        fail(`template ${entry.id}: the last frame has no art and no guide`);
      }

      // A reference plane must draw in the light table and never in an export.
      const guidePlanes = [];
      for (const guideScene of film.scenes) {
        for (const plane of guideScene.planes) {
          if (plane.kind === "reference") guidePlanes.push({ guideScene, plane });
        }
      }
      for (const { guideScene, plane } of guidePlanes) {
        const shown = renderedPlane(session, guideScene.id, 0, film.field.w, film.field.h, plane.id, true);
        const exported = renderedPlane(session, guideScene.id, 0, film.field.w, film.field.h, plane.id, false);
        if (shown === 0) fail(`template ${entry.id}: reference plane "${plane.name}" draws nothing`);
        if (exported !== 0) {
          fail(`template ${entry.id}: reference plane "${plane.name}" leaks into an export`);
        }
      }

      // The M3 starting points are blank sheets plus construction, with their timing keyed.
      const m3 = new Set([
        "logo-sting",
        "birthday-card",
        "comic-four-panel",
        "explainer-two-minute",
      ]);
      if (m3.has(entry.id)) {
        if (guidePlanes.length === 0) {
          fail(`template ${entry.id}: an M3 template needs a reference plane for its construction`);
        }
        if (firstArt !== 0) {
          fail(`template ${entry.id}: the drawing planes are not blank (${firstArt} art pixels)`);
        }
      }
      if (entry.id === "birthday-card" && film.scenes.length !== 2) {
        fail(`template ${entry.id}: the card needs a cover and an inside scene`);
      }
      if (entry.id === "comic-four-panel") {
        const art = film.scenes[0].planes.find((plane) => plane.kind !== "reference");
        if (!art) {
          fail(`template ${entry.id}: the comic has no drawing plane`);
        } else {
          if (art.exposures.some((run) => run.len !== 2)) {
            fail(`template ${entry.id}: the sheets are not on twos`);
          }
          const sheetIds = new Set(art.exposures.map((run) => run.drawing));
          if (sheetIds.size !== 2) {
            fail(`template ${entry.id}: expected two alternating sheets, found ${sheetIds.size}`);
          }
          if (art.exposures.some((run, index) => run.drawing !== art.exposures[index % 2].drawing)) {
            fail(`template ${entry.id}: the two sheets do not alternate`);
          }
        }
        const wanted = ["480,270", "1440,270", "480,810", "1440,810"];
        const keys = film.scenes[0].camera.keys.filter((key) => key.zoom === 2.0);
        for (const at of wanted) {
          const [x, y] = at.split(",").map(Number);
          if (!keys.some((key) => key.x === x && key.y === y)) {
            fail(`template ${entry.id}: no zoom-2.0 camera key on quadrant ${at}`);
          }
        }
      }
      if (entry.id === "explainer-two-minute") {
        const dialogue = film.scenes.flatMap((item) => item.cues).filter((cue) => cue.kind === "dialogue");
        if (dialogue.length < 8 || dialogue.length > 10) {
          fail(`template ${entry.id}: expected 8 to 10 dialogue cues, found ${dialogue.length}`);
        }
        for (const cue of dialogue) {
          if (typeof cue.text !== "string" || cue.text.trim().length < 8) {
            fail(`template ${entry.id}: dialogue cue ${cue.id} has no caption text`);
          }
          if (cue.frame < 0 || cue.frame >= entry.frames) {
            fail(`template ${entry.id}: dialogue cue ${cue.id} is outside the film`);
          }
        }
        const lastCue = Math.max(...dialogue.map((cue) => cue.frame), 0);
        if (lastCue < entry.frames - 600) {
          fail(`template ${entry.id}: the dialogue does not reach the last third of the film`);
        }
      }
      const reopened = WasmSession.fromProject(session.save());
      if (reopened.film().drawings.length !== film.drawings.length) {
        fail(`template ${entry.id}: save/open lost drawings`);
      }
      reopened.free();
      note(
        `  ${entry.id.padEnd(22)} ${film.drawings.length} drawings, ${frames} frames, ` +
          `${film.fps.num}/${film.fps.den} fps, ${film.scenes.length} scene(s), ` +
          `palette "${film.palette.name}", ${firstVisible} px visible ` +
          `(${firstArt} art, ${firstVisible - firstArt} guide)`,
      );
      loaded += 1;
      session.free();
    } catch (error) {
      fail(`template ${entry.id}: ${error.message ?? error}`);
    }
  }
  return loaded;
}

// ---------------------------------------------------------------------------------------------
// Films

async function checkFilms(manifest, papers, palettes) {
  note(`\nFilms (${manifest.films.length})`);
  const paperIds = new Set(papers.map((paper) => paper.paperId));
  const paletteIds = new Set(palettes.map((palette) => palette.paletteId));
  let loaded = 0;
  for (const entry of manifest.films) {
    requireFields(
      entry,
      [
        "id",
        "name",
        "licence",
        "path",
        "frames",
        "fps",
        "width",
        "height",
        "durationMs",
        "blurb",
      ],
      `film ${entry.id}`,
    );
    if (entry.licence !== "CC0-1.0") fail(`film ${entry.id}: licence is ${entry.licence}`);
    if (typeof entry.blurb !== "string" || entry.blurb.trim().length < 8) {
      fail(`film ${entry.id}: blurb is missing or too short`);
    }
    if (!Number.isInteger(entry.durationMs) || entry.durationMs <= 0) {
      fail(`film ${entry.id}: durationMs is not a positive integer`);
    }
    const asset = await readAsset(entry, "film");
    if (!asset) continue;
    try {
      const session = WasmSession.fromProject(asset.bytes);
      const film = session.film();
      const issues = session.validate().filter((issue) => issue.severity === "error");
      if (issues.length > 0) {
        fail(`film ${entry.id}: ${issues.map((issue) => issue.message).join("; ")}`);
        session.free();
        continue;
      }
      if (film.meta.title !== entry.name) {
        fail(`film ${entry.id}: manifest name "${entry.name}" and film title "${film.meta.title}" differ`);
      }
      const frames = film.scenes.reduce((sum, scene) => sum + scene.length, 0);
      if (frames !== entry.frames) {
        fail(`film ${entry.id}: manifest says ${entry.frames} frames, film has ${frames}`);
      }
      const fps = film.fps.num / film.fps.den;
      if (Math.abs(fps - entry.fps) > 1e-6) {
        fail(`film ${entry.id}: manifest says ${entry.fps} fps, film is ${fps}`);
      }
      if (film.field.w !== entry.width || film.field.h !== entry.height) {
        fail(
          `film ${entry.id}: manifest says ${entry.width}x${entry.height}, film is ${film.field.w}x${film.field.h}`,
        );
      }
      const expectedDuration = Math.round((frames / fps) * 1000);
      if (entry.durationMs !== expectedDuration) {
        fail(
          `film ${entry.id}: manifest says ${entry.durationMs} ms, ${frames} frames at ${fps} fps is ${expectedDuration} ms`,
        );
      }
      if (film.drawings.length < 2) {
        fail(`film ${entry.id}: a finished film needs more than one drawing`);
      }
      if (film.paper !== null && !paperIds.has(film.paper)) {
        fail(`film ${entry.id}: paper ${film.paper} is not in the library`);
      }
      if (!paletteIds.has(film.palette.id)) {
        fail(`film ${entry.id}: palette ${film.palette.id} is not in the library`);
      }
      for (const scene of film.scenes) {
        if (scene.planes.some((plane) => plane.kind === "reference")) {
          fail(`film ${entry.id}: a finished film must not carry a reference plane`);
        }
        for (const plane of scene.planes) {
          if (plane.exposures.length === 0) {
            fail(`film ${entry.id}: plane ${plane.name} has no exposures`);
          }
        }
        for (const key of scene.camera.keys) {
          if (key.frame < 0 || key.frame >= scene.length) {
            fail(`film ${entry.id}: camera key at ${key.frame} is outside scene "${scene.name}"`);
          }
        }
        for (const cue of scene.cues) {
          if (cue.frame < 0 || cue.frame >= scene.length) {
            fail(`film ${entry.id}: cue ${cue.id} is outside scene "${scene.name}"`);
          }
        }
      }
      const firstScene = film.scenes[0];
      const lastScene = film.scenes[film.scenes.length - 1];
      const firstArt = rendered(
        session,
        firstScene.id,
        0,
        film.field.w,
        film.field.h,
        false,
      );
      const lastArt = rendered(
        session,
        lastScene.id,
        lastScene.length - 1,
        film.field.w,
        film.field.h,
        false,
      );
      if (firstArt === 0 || lastArt === 0) {
        fail(`film ${entry.id}: the first or last frame renders empty`);
      }
      const reopened = WasmSession.fromProject(session.save());
      if (reopened.film().drawings.length !== film.drawings.length) {
        fail(`film ${entry.id}: save/open lost drawings`);
      }
      reopened.free();
      note(
        `  ${entry.id.padEnd(22)} ${film.drawings.length} drawings, ${frames} frames, ` +
          `${film.fps.num}/${film.fps.den} fps, ${film.scenes.length} scene(s), ` +
          `${entry.durationMs} ms, ${firstArt} px visible`,
      );
      loaded += 1;
      session.free();
    } catch (error) {
      fail(`film ${entry.id}: ${error.message ?? error}`);
    }
  }
  return loaded;
}

// ---------------------------------------------------------------------------------------------
// Packs

const PACK_KINDS = {
  brushes: { extension: ".json", singular: "brush" },
  palettes: { extension: ".json", singular: "palette" },
  papers: { extension: ".png", singular: "paper" },
  templates: { extension: ".pegbar", singular: "template" },
};

function packBrushDraws(packId, path, brush) {
  const session = new WasmSession(12, 1, WIDTH, HEIGHT, 1);
  try {
    const drawing = session.newDrawing(typeof brush.name === "string" ? brush.name : path);
    session.setExposure(1, 1, 0, 1, drawing);
    drawUnderlay(session, drawing);
    const before = render(session, WIDTH, HEIGHT);
    stroke(session, { drawing, channel: "pencil" }, brush, color("#24221f"), brushPath());
    const after = render(session, WIDTH, HEIGHT);
    const diff = difference(before, after, WIDTH, HEIGHT);
    if (diff.changed < 60) {
      fail(`pack ${packId}: brush ${path} drew nothing visible`);
    }
  } catch (error) {
    fail(`pack ${packId}: brush ${path}: ${error.message ?? error}`);
  } finally {
    session.free();
  }
}

function packPaletteLoads(packId, path, palette) {
  const session = new WasmSession(1, 1, 64, 64, 1);
  try {
    if (!Array.isArray(palette.swatches) || palette.swatches.length === 0) {
      fail(`pack ${packId}: palette ${path} has no swatches`);
      return;
    }
    session.setPalette(palette);
    const got = session.film().palette;
    if (got.id !== palette.id || got.name !== palette.name) {
      fail(`pack ${packId}: palette ${path} did not survive the engine round trip`);
    }
  } catch (error) {
    fail(`pack ${packId}: palette ${path}: ${error.message ?? error}`);
  } finally {
    session.free();
  }
}

function packPaperLoads(packId, path, bytes) {
  const size = pngSize(bytes);
  if (!size) {
    fail(`pack ${packId}: paper ${path} is not a PNG`);
    return;
  }
  const session = new WasmSession(1, 1, size.width, size.height, 1);
  try {
    const name = `Pack paper ${path}`;
    const report = session.importInto(bytes, {
      kind: "image",
      scene: 1,
      plane: 1,
      startFrame: 0,
      hold: 1,
      channel: "paint",
      name,
    });
    if (report.drawings !== 1) {
      fail(`pack ${packId}: paper ${path} imported ${report.drawings} drawings, expected 1`);
      return;
    }
    const pixels = render(session, size.width, size.height);
    let opaque = 0;
    for (let index = 3; index < pixels.length; index += 4) {
      if (pixels[index] > 0) opaque += 1;
    }
    if (opaque === 0) fail(`pack ${packId}: paper ${path} rendered blank`);
  } catch (error) {
    fail(`pack ${packId}: paper ${path}: ${error.message ?? error}`);
  } finally {
    session.free();
  }
}

function packTemplateLoads(packId, path, bytes) {
  try {
    const session = WasmSession.fromProject(bytes);
    try {
      const film = session.film();
      const issues = session.validate().filter((issue) => issue.severity === "error");
      if (issues.length > 0) {
        fail(`pack ${packId}: template ${path}: ${issues.map((issue) => issue.message).join("; ")}`);
        return;
      }
      if (film.drawings.length === 0) {
        fail(`pack ${packId}: template ${path} has no drawings`);
      }
      const firstScene = film.scenes[0];
      const lastScene = film.scenes[film.scenes.length - 1];
      const first = rendered(session, firstScene.id, 0, film.field.w, film.field.h, true);
      const last = rendered(
        session,
        lastScene.id,
        lastScene.length - 1,
        film.field.w,
        film.field.h,
        true,
      );
      if (first === 0 || last === 0) {
        fail(`pack ${packId}: template ${path} renders an empty frame`);
      }
    } finally {
      session.free();
    }
  } catch (error) {
    fail(`pack ${packId}: template ${path}: ${error.message ?? error}`);
  }
}

async function checkPacks(manifest) {
  note(`\nPacks (${manifest.packs.length})`);
  let loaded = 0;
  for (const entry of manifest.packs) {
    requireFields(
      entry,
      ["id", "name", "path", "version", "licence", "blurb", "price"],
      `pack ${entry.id}`,
    );
    if (entry.licence !== "CC0-1.0") fail(`pack ${entry.id}: licence is ${entry.licence}`);
    if (typeof entry.blurb !== "string" || entry.blurb.trim().length < 8) {
      fail(`pack ${entry.id}: blurb is missing or too short`);
    }
    if (!(entry.price === null || (typeof entry.price === "number" && entry.price >= 0))) {
      fail(`pack ${entry.id}: price must be null or a positive number`);
    }
    if (entry.path !== `packs/${entry.id}.zip`) {
      fail(`pack ${entry.id}: path is ${entry.path}, expected packs/${entry.id}.zip`);
    }
    const asset = await readAsset(entry, "pack");
    if (!asset) continue;
    try {
      const files = readZip(asset.bytes);
      const packBytes = files.get("pack.json");
      if (!packBytes) {
        fail(`pack ${entry.id}: the zip has no pack.json`);
        continue;
      }
      const pack = parseJson(packBytes, `pack ${entry.id} pack.json`);
      if (!pack) continue;
      if (pack.format !== 1) fail(`pack ${entry.id}: format is ${pack.format}, expected 1`);
      for (const field of ["id", "name", "version", "licence", "blurb", "price"]) {
        if (!(field in pack)) fail(`pack ${entry.id}: pack.json is missing "${field}"`);
      }
      for (const field of ["id", "name", "version", "licence", "blurb", "price"]) {
        if (JSON.stringify(pack[field]) !== JSON.stringify(entry[field])) {
          fail(
            `pack ${entry.id}: manifest ${field} ${JSON.stringify(entry[field])} and pack.json ${JSON.stringify(pack[field])} differ`,
          );
        }
      }
      const referenced = new Set(["pack.json"]);
      const counts = {};
      for (const [kind, meta] of Object.entries(PACK_KINDS)) {
        if (!Array.isArray(pack[kind])) {
          fail(`pack ${entry.id}: pack.json has no ${kind} array`);
          continue;
        }
        const seenHere = new Set();
        counts[kind] = 0;
        for (const path of pack[kind]) {
          if (!safeZipPath(path)) {
            fail(`pack ${entry.id}: ${kind} path ${JSON.stringify(path)} escapes the pack`);
            continue;
          }
          if (!path.startsWith(`${kind}/`) || !path.endsWith(meta.extension)) {
            fail(
              `pack ${entry.id}: ${kind} path ${path} is not a ${meta.singular} file under ${kind}/`,
            );
          }
          if (seenHere.has(path)) {
            fail(`pack ${entry.id}: ${path} is listed twice`);
            continue;
          }
          seenHere.add(path);
          if (referenced.has(path)) {
            fail(`pack ${entry.id}: ${path} is shared by two kinds`);
            continue;
          }
          referenced.add(path);
          const bytes = files.get(path);
          if (!bytes) {
            fail(`pack ${entry.id}: ${path} is listed but missing from the zip`);
            continue;
          }
          counts[kind] += 1;
          if (kind === "brushes") {
            const brush = parseJson(bytes, `pack ${entry.id} ${path}`);
            if (brush) packBrushDraws(entry.id, path, brush);
          } else if (kind === "palettes") {
            const palette = parseJson(bytes, `pack ${entry.id} ${path}`);
            if (palette) packPaletteLoads(entry.id, path, palette);
          } else if (kind === "papers") {
            packPaperLoads(entry.id, path, bytes);
          } else {
            packTemplateLoads(entry.id, path, bytes);
          }
        }
      }
      for (const path of files.keys()) {
        if (!referenced.has(path)) fail(`pack ${entry.id}: ${path} is not listed in pack.json`);
      }
      note(
        `  ${entry.id.padEnd(22)} ` +
          Object.entries(counts)
            .map(([kind, count]) => `${count} ${kind}`)
            .join(", ") +
          `, ${asset.bytes.length} bytes`,
      );
      loaded += 1;
    } catch (error) {
      fail(`pack ${entry.id}: ${error.message ?? error}`);
    }
  }

  if (STRICT) {
    try {
      const { buildPacks } = await import("./build-packs.mjs");
      const fresh = await buildPacks(manifest);
      const byId = new Map(fresh.map((pack) => [pack.id, pack]));
      for (const entry of manifest.packs) {
        const built = byId.get(entry.id);
        if (!built) {
          fail(`strict: pack ${entry.id} is not built by tools/build-packs.mjs`);
          continue;
        }
        const path = safePath(entry.path);
        if (!path) continue;
        let onDisk;
        try {
          onDisk = await readFile(path);
        } catch (error) {
          fail(`strict: pack ${entry.id}: ${error.message}`);
          continue;
        }
        if (!built.bytes.equals(onDisk)) {
          fail(`strict: pack ${entry.id} is stale; run node tools/build-packs.mjs`);
        }
      }
      for (const id of byId.keys()) {
        if (!manifest.packs.some((entry) => entry.id === id)) {
          fail(`strict: tools/build-packs.mjs builds ${id}, which the manifest does not list`);
        }
      }
    } catch (error) {
      fail(`strict: could not rebuild the packs: ${error.message ?? error}`);
    }
  }
  return loaded;
}

// ---------------------------------------------------------------------------------------------

const manifestPath = join(libraryDir, "manifest.json");
let manifest;
try {
  manifest = JSON.parse(await readFile(manifestPath, "utf8"));
} catch (error) {
  console.error(`could not read library/manifest.json: ${error.message}`);
  process.exit(1);
}

console.log(`Pegbar library check (engine format ${formatVersion()})`);
if (manifest.format !== 1) fail(`manifest format is ${manifest.format}, expected 1`);
if (manifest.licence !== "CC0-1.0") fail(`manifest licence is ${manifest.licence}`);
const SECTIONS = ["brushes", "papers", "palettes", "templates", "films", "packs"];
for (const section of SECTIONS) {
  if (!Array.isArray(manifest[section]) || manifest[section].length === 0) {
    fail(`manifest has no ${section}`);
  }
}
if ((manifest.brushes?.length ?? 0) < 15) fail("the library needs at least 15 brushes");
if ((manifest.papers?.length ?? 0) < 4) fail("the library needs at least 4 papers");
if ((manifest.palettes?.length ?? 0) < 5) fail("the library needs at least 5 palettes");
if ((manifest.templates?.length ?? 0) < 7) fail("the library needs at least 7 templates");
if ((manifest.films?.length ?? 0) < 2) fail("the library needs at least 2 sample films");
if ((manifest.packs?.length ?? 0) < 2) fail("the library needs at least 2 packs");

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const seen = new Map();
for (const section of SECTIONS) {
  for (const entry of manifest[section] ?? []) {
    const key = `${section}:${entry.id}`;
    if (seen.has(key)) fail(`duplicate id ${key}`);
    seen.set(key, entry);
    if (!SLUG.test(entry.id ?? "")) {
      fail(`${section} id ${JSON.stringify(entry.id)} is not a lowercase slug`);
    }
  }
}

const brushes = manifest.brushes ? await checkBrushes(manifest) : 0;
const papers = manifest.papers ?? [];
const palettes = manifest.palettes ?? [];
const loadedPapers = papers.length > 0 ? await checkPapers(manifest) : 0;
const loadedPalettes = palettes.length > 0 ? await checkPalettes(manifest) : 0;
const loadedTemplates =
  manifest.templates?.length > 0 ? await checkTemplates(manifest, papers, palettes) : 0;
const loadedFilms =
  manifest.films?.length > 0 ? await checkFilms(manifest, papers, palettes) : 0;
const loadedPacks = manifest.packs?.length > 0 ? await checkPacks(manifest) : 0;

if (deferred.length > 0) {
  console.log("\nDeferred (parsed, not drawable in this engine build):");
  for (const item of deferred) console.log(`  ${item}`);
  if (STRICT) {
    for (const item of deferred) fail(`strict: ${item}`);
  }
}

console.log(
  `\n${problems.length === 0 ? "OK" : "FAILED"}: ` +
    `${brushes} brushes, ${loadedPapers} papers, ${loadedPalettes} palettes, ` +
    `${loadedTemplates} templates, ${loadedFilms} films, ${loadedPacks} packs loaded through the engine` +
    `${deferred.length > 0 ? ` (${deferred.length} brush mode(s) deferred)` : ""}.`,
);
if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exitCode = 1;
}
