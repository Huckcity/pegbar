#!/usr/bin/env node
/**
 * Build the library's two sample films.
 *
 *   ./scripts/build-wasm.sh
 *   node library/tools/make-films.mjs
 *
 * These are finished films, not starting points: every plane carries its own drawings, there is
 * no construction reference plane, and they play from the first frame to the last. They are made
 * the same way the templates are: a WasmSession, the library's brushes, exposures, camera keys,
 * and `session.save()`.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadEngine, libraryDir } from "./engine.mjs";
import {
  color,
  editFilm,
  ellipse,
  fillAll,
  line,
  loadBrush,
  press,
  quadratic,
  stroke,
  targetFor,
  wobble,
} from "./draw.mjs";
import {
  baseFilm,
  blankDrawings,
  setPlaneArt,
  useEngine,
} from "./filmkit.mjs";

const engine = await loadEngine();
useEngine(engine);

const pen = await loadBrush("technical-pen");
const fine = await loadBrush("fine-liner");
const brushPen = await loadBrush("brush-pen");
const marker = await loadBrush("marker");
const airbrush = await loadBrush("airbrush");

/** Add an art plane and give it a role in the stack. */
function addPlane(session, scene, name, kind = "character", opacity = 1) {
  const id = session.addPlane(scene, name);
  editFilm(session, (film) => {
    const plane = film.scenes.find((item) => item.id === scene).planes.find((item) => item.id === id);
    plane.name = name;
    plane.kind = kind;
    plane.opacity = opacity;
  });
  return id;
}

/** A soft horizontal wash band, made from overlapping airbrush passes. */
function wash(session, target, ink, x0, x1, y, rows = 4, step = 26, jitter = 0) {
  for (let row = 0; row < rows; row += 1) {
    const yy = y + row * step;
    const points = wobble(
      line(x0 + (row % 2) * 12, yy, x1 - (row % 3) * 18, yy, 10),
      4 + jitter,
      0.02,
      row * 1.7,
    );
    stroke(session, target, airbrush, ink, points);
  }
}

/** A soft filled blob from overlapping airbrush ellipses. */
function softBlob(session, target, ink, cx, cy, rx, ry, rings = 6) {
  for (let ring = 0; ring < rings; ring += 1) {
    const scale = 1 - ring / rings;
    stroke(
      session,
      target,
      airbrush,
      ink,
      ellipse(cx, cy, rx * scale, ry * scale, 0, Math.PI * 2, 48),
    );
  }
}

/** A filled-looking disc from overlapping marker rings. */
function disc(session, target, brush, ink, cx, cy, radius, rings = 12) {
  for (let ring = 0; ring < rings; ring += 1) {
    const r = radius * (1 - ring / rings);
    if (r < 2) break;
    stroke(
      session,
      target,
      brush,
      ink,
      ellipse(cx, cy, r, r * 0.94, 0, Math.PI * 2, Math.max(24, Math.round(r))),
    );
  }
}

/** A gull: two arcs meeting at the body. */
function gull(session, target, ink, x, y, size = 1) {
  const left = quadratic(
    { x: x - 46 * size, y },
    { x: x - 24 * size, y: y - 30 * size },
    { x, y: y - 5 * size },
    18,
  );
  const right = quadratic(
    { x, y: y - 5 * size },
    { x: x + 24 * size, y: y - 30 * size },
    { x: x + 46 * size, y },
    18,
  );
  stroke(session, target, pen, ink, [...left, ...right.slice(1)]);
}

// ---------------------------------------------------------------------------------------------
// Paper boat: ten seconds on a grey sea

async function paperBoat() {
  const frames = 240;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "The crossing",
    title: "Paper boat",
    palette: "ink-and-wash",
    paperId: 1,
    notes:
      "A finished ten-second film. A paper boat crosses a grey sea while the camera follows it and the gulls keep their own time.",
  });
  const scene = session.film().scenes[0].id;
  const paper = color("#f4efe4");
  const ink = color("#141210");
  const warm = color("#8a8178");
  const cool = color("#7e8a90");
  const indigo = color("#334a6b");
  const ochre = color("#c08a3e");
  const sepia = color("#6b4f3a");
  const washRed = color("#a34e42");

  const seaPlane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, scene, seaPlane, "Sea and sky");
  const seaDrawing = session.newDrawing("Sea");
  session.ensureChannel(seaDrawing, "paint");
  fillAll(session, seaDrawing, "paint", paper);
  const sea = targetFor(session, seaDrawing, "ink");

  // A low sun under a long band of cloud.
  disc(session, sea, marker, ochre, 1480, 250, 84, 16);
  washedSky(session, sea, cool, indigo);
  stroke(session, sea, pen, ink, wobble(line(80, 560, 1840, 560, 5), 1.6, 0.03, 2));

  // The sea: long, uneven horizontals that shorten as they come forward.
  for (let index = 0; index < 26; index += 1) {
    const y = 600 + index * 17;
    const length = 540 + ((index * 137) % 880);
    const x = 140 + ((index * 211) % 420);
    const points = wobble(line(x, y, Math.min(1800, x + length), y, 9), 3.2, 0.035, index * 1.3);
    stroke(session, sea, index % 3 === 0 ? pen : fine, index % 4 === 0 ? indigo : warm, points);
    if (index % 5 === 0) {
      stroke(session, sea, fine, cool, wobble(line(x + 40, y + 9, x + 220, y + 9, 8), 2, 0.04, index));
    }
  }
  // The sun's reflection.
  for (let index = 0; index < 7; index += 1) {
    const y = 580 + index * 22;
    const width = 170 - index * 16;
    stroke(
      session,
      sea,
      fine,
      ochre,
      wobble(line(1480 - width / 2, y, 1480 + width / 2, y, 8), 2.2, 0.05, index),
    );
  }

  // Distant hills on the left.
  const hill = [
    ...quadratic({ x: 60, y: 560 }, { x: 280, y: 460 }, { x: 540, y: 548 }, 40),
    ...quadratic({ x: 540, y: 548 }, { x: 720, y: 500 }, { x: 860, y: 560 }, 32).slice(1),
  ];
  stroke(session, sea, brushPen, sepia, press(hill, (t) => 0.35 + Math.sin(t * Math.PI) * 0.25));
  for (let index = 0; index < 16; index += 1) {
    const x = 110 + index * 46;
    stroke(session, sea, fine, sepia, line(x, 548 + (index % 4) * 4, x + 24, 566, 8));
  }
  session.setExposure(scene, seaPlane, 0, frames, seaDrawing);

  // The boat: twelve drawings, one every twenty frames.
  const boatPlane = addPlane(session, scene, "Paper boat", "character");
  const boats = blankDrawings(session, 12, "B");
  boats.forEach((drawing, index) => {
    const target = targetFor(session, drawing, "ink");
    const x = 330 + index * 112;
    const y = 712 + Math.sin(index * 0.85) * 16;
    drawBoat(session, target, ink, ochre, washRed, cool, x, y, 1 - index * 0.012);
    session.setExposure(scene, boatPlane, index * 20, 20, drawing);
  });

  // Gulls: six arrangements, held forty frames each.
  const gullPlane = addPlane(session, scene, "Gulls", "overlay", 0.9);
  const gullDrawings = blankDrawings(session, 6, "G");
  const gullPositions = [
    [[420, 300], [560, 250], [300, 380]],
    [[480, 280], [640, 230], [360, 360]],
    [[540, 260], [720, 240], [420, 340]],
    [[610, 250], [790, 260], [470, 330]],
    [[680, 270], [860, 280], [540, 350]],
    [[740, 290], [930, 300], [610, 370]],
  ];
  gullDrawings.forEach((drawing, index) => {
    const target = targetFor(session, drawing, "ink");
    for (const [x, y] of gullPositions[index]) {
      gull(session, target, index % 2 === 0 ? warm : ink, x, y, 0.9);
    }
    session.setExposure(scene, gullPlane, index * 40, 40, drawing);
  });

  session.setKey(scene, { frame: 0, x: 960, y: 540, zoom: 1.0, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: 120, x: 990, y: 525, zoom: 1.04, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: frames - 1, x: 1010, y: 540, zoom: 1.08, rotation: 0, ease: "inOutSine" });
  return session;
}

function washedSky(session, target, cool, indigo) {
  wash(session, target, cool, -100, 2020, 110, 5, 30, 1);
  wash(session, target, indigo, -100, 2020, 210, 3, 30, 0.5);
  wash(session, target, cool, -100, 2020, 330, 3, 30, 0.5);
}

function drawBoat(session, target, ink, ochre, washRed, cool, x, y, scale) {
  const at = (px, py) => ({ x: x + px * scale, y: y + py * scale });
  const hull = [
    at(-130, 0),
    at(130, 0),
    at(86, 48),
    at(-86, 48),
    at(-130, 0),
  ];
  stroke(session, target, pen, ink, press(hull, (t) => 0.55 + Math.sin(t * Math.PI) * 0.25));
  // The paper folds: a centre line and two diagonals.
  stroke(session, target, fine, ink, line(x, y + 4 * scale, x, y + 44 * scale, 6));
  stroke(session, target, fine, ink, line(x - 116 * scale, y + 8 * scale, x, y + 30 * scale, 6));
  stroke(session, target, fine, ink, line(x + 116 * scale, y + 8 * scale, x, y + 30 * scale, 6));
  stroke(session, target, marker, ochre, line(x - 70 * scale, y + 14 * scale, x + 70 * scale, y + 14 * scale, 6));

  // The sail.
  const sail = [at(4, -12), at(4, -152), at(104, -12), at(4, -12)];
  stroke(session, target, pen, ink, press(sail, (t) => 0.45 + Math.sin(t * Math.PI) * 0.3));
  stroke(session, target, fine, cool, line(x + 18 * scale, y - 24 * scale, x + 78 * scale, y - 24 * scale, 6));
  stroke(session, target, fine, washRed, line(x + 12 * scale, y - 58 * scale, x + 88 * scale, y - 58 * scale, 6));
  const smallSail = [at(-8, -8), at(-8, -120), at(-88, -8), at(-8, -8)];
  stroke(session, target, pen, ink, press(smallSail, (t) => 0.42 + Math.sin(t * Math.PI) * 0.28));

  // The mast, the wake and the reflection.
  stroke(session, target, pen, ink, line(x, y - 8 * scale, x, y - 166 * scale, 5));
  stroke(session, target, pen, ochre, line(x, y - 166 * scale, x + 26 * scale, y - 176 * scale, 4));
  for (let index = 0; index < 4; index += 1) {
    const wave = wobble(
      line(x + (150 + index * 34) * scale, y + (12 + index * 9) * scale, x + (240 + index * 20) * scale, y + (14 + index * 9) * scale, 8),
      1.8,
      0.08,
      index,
    );
    stroke(session, target, fine, cool, wave);
  }
  for (let index = 0; index < 3; index += 1) {
    stroke(
      session,
      target,
      fine,
      cool,
      wobble(line(x - 80 * scale, y + (70 + index * 18) * scale, x + 80 * scale, y + (70 + index * 18) * scale, 8), 2.2, 0.05, index),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Kite: eight seconds above the hill

async function kite() {
  const frames = 192;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Up on the hill",
    title: "Kite",
    palette: "pastel-wash",
    paperId: 1,
    notes:
      "A finished eight-second film. A kite works a figure eight over the hill while the grass moves in the foreground and the camera follows the string.",
  });
  const scene = session.film().scenes[0].id;
  const paper = color("#faf4e8");
  const charcoal = color("#3c3a38");
  const umber = color("#7a5c48");
  const sage = color("#b5c9a8");
  const sky = color("#a8c8e0");
  const lavender = color("#b9a6cf");
  const butter = color("#f2df9e");
  const rose = color("#e8a0a8");
  const peach = color("#f6c7a8");

  const hillPlane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, scene, hillPlane, "Hill and sky");
  const hillDrawing = session.newDrawing("Hill");
  session.ensureChannel(hillDrawing, "paint");
  fillAll(session, hillDrawing, "paint", paper);
  const hill = targetFor(session, hillDrawing, "ink");

  // The sky, the sun and two soft clouds.
  wash(session, hill, sky, -100, 2020, 90, 6, 34, 1);
  wash(session, hill, lavender, -100, 2020, 300, 3, 30, 0.5);
  disc(session, hill, marker, butter, 1510, 230, 92, 18);
  for (let index = 0; index < 3; index += 1) {
    const cx = 300 + index * 120;
    const cy = 250 - index * 18;
    softBlob(session, hill, lavender, cx, cy, 110, 34);
    softBlob(session, hill, sky, cx + 60, cy + 30, 100, 30);
  }

  // Two hills, the near one filled with a sage wash.
  const farHill = quadratic({ x: 0, y: 760 }, { x: 620, y: 520 }, { x: 1920, y: 720 }, 70);
  stroke(session, hill, brushPen, color("#9fb79a"), press(farHill, (t) => 0.3 + Math.sin(t * Math.PI) * 0.2));
  const nearHill = quadratic({ x: 0, y: 900 }, { x: 760, y: 640 }, { x: 1920, y: 860 }, 80);
  stroke(session, hill, brushPen, umber, press(nearHill, (t) => 0.5 + Math.sin(t * Math.PI) * 0.28));
  for (let row = 0; row < 10; row += 1) {
    const y = 720 + row * 32;
    const x0 = -100;
    const x1 = 2020;
    stroke(session, hill, airbrush, sage, wobble(line(x0, y, x1, y, 10), 8, 0.02, row));
  }
  // Grass tufts on the hill.
  for (let index = 0; index < 60; index += 1) {
    const x = 40 + index * 32;
    const y = 780 + ((index * 37) % 240);
    stroke(session, hill, fine, index % 3 === 0 ? butter : umber, line(x, y, x + 5, y - 18, 6));
    stroke(session, hill, fine, umber, line(x + 5, y - 6, x + 12, y - 20, 6));
  }
  session.setExposure(scene, hillPlane, 0, frames, hillDrawing);

  // The kite: twelve positions on a figure eight, each held sixteen frames.
  const kitePlane = addPlane(session, scene, "Kite", "character");
  const kites = blankDrawings(session, 12, "K");
  kites.forEach((drawing, index) => {
    const target = targetFor(session, drawing, "ink");
    const x = 600 + index * 72;
    const y = 330 + Math.sin(index * 0.95) * 112;
    drawKite(session, target, charcoal, rose, butter, peach, x, y, 1 + (index % 3) * 0.04);
    session.setExposure(scene, kitePlane, index * 16, 16, drawing);
  });

  // The grass in front, four sheets swaying in the breeze.
  const grassPlane = addPlane(session, scene, "Grass", "overlay", 1);
  const grassDrawings = blankDrawings(session, 4, "F");
  grassDrawings.forEach((drawing, index) => {
    const target = targetFor(session, drawing, "ink");
    for (let blade = 0; blade < 26; blade += 1) {
      const x = 20 + blade * 76 + ((index * 13) % 20);
      const base = 1040 + ((blade * 31) % 30);
      const sway = Math.sin(index * 1.4 + blade) * 18;
      stroke(
        session,
        target,
        pen,
        blade % 4 === 0 ? color("#8ba37a") : umber,
        press(
          quadratic({ x, y: base }, { x: x + sway / 2, y: base - 52 }, { x: x + sway, y: base - 96 }, 16),
          (t) => 0.35 + Math.sin(t * Math.PI) * 0.3,
        ),
      );
    }
    for (let flower = 0; flower < 5; flower += 1) {
      const x = 140 + flower * 360 + index * 12;
      const y = 940 + (flower % 3) * 22;
      disc(session, target, marker, flower % 2 === 0 ? rose : butter, x, y, 13, 4);
      stroke(session, target, fine, charcoal, line(x, y + 12, x, y + 34, 5));
    }
    session.setExposure(scene, grassPlane, index * 48, 48, drawing);
  });

  session.setKey(scene, { frame: 0, x: 960, y: 560, zoom: 1.0, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: 96, x: 960, y: 525, zoom: 1.05, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: frames - 1, x: 1000, y: 540, zoom: 1.08, rotation: 0, ease: "inOutSine" });
  return session;
}

function drawKite(session, target, ink, rose, butter, peach, x, y, scale) {
  const at = (px, py) => ({ x: x + px * scale, y: y + py * scale });
  const body = [at(0, -92), at(62, 0), at(0, 78), at(-62, 0), at(0, -92)];
  stroke(session, target, pen, ink, press(body, (t) => 0.5 + Math.sin(t * Math.PI) * 0.3));
  stroke(session, target, fine, ink, line(x, y - 86 * scale, x, y + 74 * scale, 6));
  stroke(session, target, fine, ink, line(x - 58 * scale, y, x + 58 * scale, y, 6));
  // Two panels of colour, kept inside the frame of the kite.
  stroke(session, target, marker, rose, line(x - 44 * scale, y - 52 * scale, x - 10 * scale, y - 30 * scale, 8));
  stroke(session, target, marker, rose, line(x - 40 * scale, y - 34 * scale, x - 8 * scale, y - 14 * scale, 8));
  stroke(session, target, marker, butter, line(x + 10 * scale, y - 30 * scale, x + 44 * scale, y - 8 * scale, 8));
  stroke(session, target, marker, butter, line(x + 8 * scale, y - 12 * scale, x + 42 * scale, y + 10 * scale, 8));
  disc(session, target, marker, peach, x, y - 6 * scale, 16 * scale, 5);

  // The tail, with two bows.
  const tail = quadratic(at(0, 76), at(-40, 150), at(8, 236), 30);
  stroke(session, target, fine, ink, tail);
  for (const t of [0.45, 0.82]) {
    const point = pointOnCurve(at(0, 76), at(-40, 150), at(8, 236), t);
    stroke(session, target, pen, rose, line(point.x - 22, point.y - 8, point.x, point.y + 12, 6));
    stroke(session, target, pen, rose, line(point.x + 22, point.y - 8, point.x, point.y + 12, 6));
  }

  // The string runs down out of frame, toward the hand below the hill.
  stroke(
    session,
    target,
    fine,
    ink,
    wobble(line(x, y + 70 * scale, 300, 1110, 6), 2.2, 0.02, 3),
  );
}

function pointOnCurve(p0, p1, p2, t) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

// ---------------------------------------------------------------------------------------------

const films = [
  ["paper-boat", "Paper boat", paperBoat],
  ["kite", "Kite", kite],
];

const outDir = join(libraryDir, "films");
await mkdir(outDir, { recursive: true });

for (const [slug, label, build] of films) {
  const session = await build();
  const issues = session.validate().filter((issue) => issue.severity === "error");
  if (issues.length > 0) {
    throw new Error(`${label} is not valid: ${issues.map((i) => i.message).join("; ")}`);
  }
  const bytes = session.save();
  await writeFile(join(outDir, `${slug}.pegbar`), bytes);
  const film = session.film();
  const sceneFrames = film.scenes.reduce((sum, scene) => sum + scene.length, 0);
  console.log(
    `wrote films/${slug}.pegbar (${film.drawings.length} drawings, ` +
      `${film.scenes.length} scene(s), ${sceneFrames} frames, ${bytes.length} bytes)`,
  );
}
