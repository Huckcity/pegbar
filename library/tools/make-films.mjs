#!/usr/bin/env node
/**
 * Build the library's six sample films.
 *
 *   ./scripts/build-wasm.sh
 *   node library/tools/make-films.mjs            all six
 *   node library/tools/make-films.mjs kite       only the films named
 *
 * Look at what was built with `node library/tools/film-sheets.mjs`.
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
import {
  boil,
  clamp,
  dense,
  draw,
  ease,
  glow,
  hatch,
  lerp,
  limb,
  mix,
  moved,
  oval,
  pressed,
  scaled,
  seeded,
  sized,
  smooth,
  solid,
  spline,
  taper,
  thinned,
  turned,
} from "./filmart.mjs";

const engine = await loadEngine();
useEngine(engine);

const pen = await loadBrush("technical-pen");
const fine = await loadBrush("fine-liner");
const brushPen = await loadBrush("brush-pen");
const marker = await loadBrush("marker");
const airbrush = await loadBrush("airbrush");
const chalk = await loadBrush("chalk");
const charcoal = await loadBrush("charcoal");
const dryBrush = await loadBrush("dry-brush");
const softPencil = await loadBrush("soft-pencil");
const watercolour = await loadBrush("watercolour");
const vinylEraser = await loadBrush("vinyl-eraser");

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

// Shared by the later films

const FILL = {
  tolerance: 255,
  gapClose: 0,
  contiguous: true,
  sampleAllChannels: false,
  feather: 0,
  opacity: 1,
};

/** Flood a blank paint channel with a top-to-bottom gradient. */
function gradientAll(session, drawing, top, bottom) {
  session.ensureChannel(drawing, "paint");
  session.fill({ drawing, channel: "paint" }, { x: 8, y: 2 }, top, {
    ...FILL,
    style: { kind: "gradient", to: bottom, angle: Math.PI / 2, extent: 1076 },
  });
}

/** Name the film's first plane and give it its place in the stack. */
function firstPlane(session, scene, name, kind = "background") {
  const id = session.film().scenes[0].planes[0].id;
  editFilm(session, (film) => {
    const plane = film.scenes.find((item) => item.id === scene).planes.find((item) => item.id === id);
    plane.name = name;
    plane.kind = kind;
    film.settings.activePlane = id;
  });
  return id;
}

/** A closed rectangle. */
function box(x0, y0, x1, y1) {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
    { x: x0, y: y0 },
  ];
}

/** A drawing's paint and ink targets. A channel is made the first time it is drawn on. */
function sheet(session, drawing) {
  const made = {};
  const target = (channel) => {
    made[channel] ??= targetFor(session, drawing, channel);
    return made[channel];
  };
  return {
    get paint() {
      return target("paint");
    },
    get ink() {
      return target("ink");
    },
  };
}

/**
 * These films are painted, so their drawings start on the paint channel and carry no empty
 * pencil sheet. `finished` hands the film back with the pencil chosen, as a new film has it.
 */
function paintFirst(session) {
  editFilm(session, (film) => {
    film.settings.activeChannel = "paint";
  });
}

function finished(session) {
  editFilm(session, (film) => {
    film.settings.activeChannel = "pencil";
  });
  return session;
}

/** Apply a 2x2 matrix about the origin, then move to a centre. */
function mapped(points, [a, b, c, d], centre) {
  return points.map((point) => ({
    ...point,
    x: centre.x + point.x * a + point.y * b,
    y: centre.y + point.x * c + point.y * d,
  }));
}

/** Stretch by `along` in the direction `angle`, and by `across` at right angles to it. */
function stretchMatrix(angle, along, across) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [
    along * cos * cos + across * sin * sin,
    (along - across) * cos * sin,
    (along - across) * cos * sin,
    along * sin * sin + across * cos * cos,
  ];
}

// ---------------------------------------------------------------------------------------------
// Bouncing ball: three and a half seconds across a sunlit floor

async function bouncingBall() {
  const frames = 84;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Across the floor",
    title: "Bouncing ball",
    palette: "cel-paint",
    paperId: 1,
    notes:
      "A finished loop of three and a half seconds, drawn on twos. A rubber ball drops in, bounces across a sunlit floor, each bounce lower and quicker than the last, and leaves the frame.",
  });
  const scene = session.film().scenes[0].id;
  const ink = color("#1b1815");
  const red = color("#cf4b3f");
  const redShadow = color("#9e332c");
  const cream = color("#ffe0c2");
  const blue = color("#395a7a");
  const brown = color("#4a3428");
  const wood = color("#d99a78");
  const white = color("#ffffff");
  const paper = color("#f3ead9");
  const wall = color("#efe3cb");
  const wallLow = color("#e7d6b8");
  const floor = mix(mix(wood, brown, 0.22), paper, 0.22);
  const sunWall = color("#fbf5e6");
  const sunFloor = mix(floor, cream, 0.6);
  const quill = sized(brushPen, 8);
  paintFirst(session);
  const FLOOR_TOP = 742;
  const GROUND = 900;

  // The room: a warm wall, a skirting board, floorboards, and the afternoon through a window.
  const roomPlane = firstPlane(session, scene, "Room");
  const roomDrawing = session.newDrawing("Room");
  gradientAll(session, roomDrawing, wall, wallLow);
  const room = sheet(session, roomDrawing);

  // Plaster: broad, faint, uneven patches of light, so the wall is not a flat.
  const patches = seeded(7);
  for (let index = 0; index < 30; index += 1) {
    const x = patches() * 1920;
    const y = patches() * (FLOOR_TOP - 120);
    const reach = 160 + patches() * 260;
    const tilt = (patches() - 0.5) * 0.9;
    draw(
      session,
      room.paint,
      thinned(sized(chalk, 80 + patches() * 60), 0.045),
      index % 3 === 0 ? wood : white,
      pressed(wobble(lineTo(x - reach, y - reach * tilt * 0.3, x + reach, y + reach * tilt * 0.3, 12), 10, 0.07, index), 0.5),
      12,
    );
  }

  // The window's light on the wall: six panes, leaning with the sun.
  const lean = 0.2;
  const pane = (column, row) => {
    const x0 = 1120 + column * 150;
    const y0 = 130 + row * 178;
    const at = (x, y) => ({ x: x + (y - 130) * lean, y });
    return [at(x0, y0), at(x0 + 132, y0), at(x0 + 132, y0 + 160), at(x0, y0 + 160), at(x0, y0)];
  };
  for (let column = 0; column < 2; column += 1) {
    for (let row = 0; row < 3; row += 1) {
      solid(session, room.paint, pen, sunWall, pane(column, row), 12);
    }
  }

  // The floor, lighter where the window falls across it.
  solid(session, room.paint, pen, floor, box(-20, FLOOR_TOP, 1940, 1100), 36);
  const sunOnFloor = (column) => {
    const x0 = 1262 + column * 150;
    const at = (x, y) => ({ x: x + (y - FLOOR_TOP) * 0.95, y });
    return [at(x0, FLOOR_TOP + 6), at(x0 + 132, FLOOR_TOP + 6), at(x0 + 132, 1100), at(x0, 1100), at(x0, FLOOR_TOP + 6)];
  };
  for (let column = 0; column < 2; column += 1) {
    solid(session, room.paint, pen, sunFloor, sunOnFloor(column), 12);
  }
  for (let index = 0; index < 8; index += 1) {
    const y = FLOOR_TOP + 30 + index * 44;
    draw(
      session,
      room.paint,
      thinned(sized(chalk, 50), 0.13),
      index % 2 === 0 ? brown : cream,
      pressed(wobble(lineTo(-20, y, 1940, y - 6, 12), 7, 0.04, index * 2.3), 0.5),
      12,
    );
  }
  // Boards run away from us, closer together toward the wall.
  const boards = [FLOOR_TOP, 790, 852, 940, 1060, 1100];
  boards.slice(1, 5).forEach((y, index) => {
    draw(session, room.ink, fine, brown, wobble(lineTo(-10, y, 1930, y, 6), 1.4, 0.03, index * 1.3));
  });
  const ends = seeded(41);
  for (let index = 0; index < 10; index += 1) {
    const row = index % (boards.length - 1);
    const x = 90 + ends() * 1740;
    draw(session, room.ink, fine, brown, lineTo(x, boards[row] + 2, x + (boards[row + 1] - boards[row]) * 0.12, boards[row + 1] - 2, 4));
  }

  // The skirting board.
  solid(session, room.paint, pen, color("#f6f0e2"), box(-20, FLOOR_TOP - 58, 1940, FLOOR_TOP), 14);
  draw(session, room.ink, quill, brown, taper(wobble(lineTo(-10, FLOOR_TOP - 58, 1930, FLOOR_TOP - 58, 6), 1.2, 0.02, 1), 0.3, 0.42));
  draw(session, room.ink, quill, ink, taper(wobble(lineTo(-10, FLOOR_TOP, 1930, FLOOR_TOP, 6), 1.4, 0.02, 4), 0.42, 0.62));
  draw(session, room.ink, fine, brown, wobble(lineTo(-10, FLOOR_TOP - 44, 1930, FLOOR_TOP - 44, 6), 1, 0.02, 7));
  session.setExposure(scene, roomPlane, 0, frames, roomDrawing);

  // The bounce. Contacts fall on drawn frames; every arc is shorter and lower than the one before.
  // Time runs four frames ahead of the film, so the ball is already falling when it comes in.
  const lead = 4;
  const contacts = [-16, 16, 38, 56, 70, 80, 88];
  const gravity = 8.26;
  const speed = 24;
  const radius = 92;
  const xAt = (t) => 490 + (t - 16) * speed;
  /** Height above the floor, vertical speed (down is positive) and the arc's landing speed. */
  const flight = (t) => {
    let arc = 0;
    while (arc < contacts.length - 2 && t >= contacts[arc + 1]) arc += 1;
    const span = contacts[arc + 1] - contacts[arc];
    const u = t - contacts[arc];
    const before = arc > 0 ? contacts[arc] - contacts[arc - 1] : span;
    return { height: (gravity * u * (span - u)) / 2, fall: gravity * (u - span / 2), impact: (gravity * before) / 2 };
  };

  const shadowPlane = addPlane(session, scene, "Shadow", "character", 0.55);
  session.setPlane(scene, shadowPlane, { blend: "multiply" });
  const ballPlane = addPlane(session, scene, "Ball", "character");
  const shadowTone = mix(brown, blue, 0.45);

  for (let t = lead; t < frames + lead; t += 2) {
    const x = xAt(t);
    const { height, fall, impact } = flight(t);
    const landing = contacts.includes(t);
    const number = String((t - lead) / 2 + 1).padStart(2, "0");

    // Squash on the floor, stretch along the path in flight, round at the top of the arc.
    let matrix;
    let centre;
    if (landing) {
      const squash = 1 + 0.4 * (impact / 132);
      matrix = [squash, 0, 0, 1 / squash];
      centre = { x, y: GROUND - radius / squash };
    } else {
      const pace = Math.hypot(speed, fall);
      const stretch = 1 + 0.34 * smooth(30, 125, pace);
      matrix = stretchMatrix(Math.atan2(fall, speed), stretch, 1 / stretch);
      const reach = radius * Math.hypot(matrix[2], matrix[3]);
      centre = { x, y: Math.min(GROUND - radius - height, GROUND - reach) };
    }
    if (centre.y < -radius * 1.5 || x > 1920 + radius * 1.5) continue;

    const drawing = session.newDrawing(`B${number}`);
    const ball = sheet(session, drawing);
    const spin = t * 0.17;
    const unit = (points) => mapped(points, matrix, centre);
    solid(session, ball.paint, pen, red, unit(oval(0, 0, radius, radius)), 12);
    // The shaded side stays away from the window; the light stays toward it.
    const shade = [];
    for (let step = 0; step <= 18; step += 1) {
      const angle = 0.15 + (1.75 * step) / 18;
      shade.push({ x: Math.cos(angle) * radius * 0.74, y: Math.sin(angle) * radius * 0.74 });
    }
    draw(session, ball.paint, thinned(sized(chalk, 34), 0.42), redShadow, unit(taper(shade, 0.25, 0.85)), 4);
    // A cream band round the middle turns with the ball.
    const band = [];
    const halfWidth = 0.27;
    const arcFrom = Math.asin(halfWidth);
    for (let step = 0; step <= 10; step += 1) {
      const angle = lerp(-arcFrom, arcFrom, step / 10);
      band.push({ x: Math.cos(angle) * radius * 0.99, y: Math.sin(angle) * radius * 0.99 });
    }
    for (let step = 0; step <= 10; step += 1) {
      const angle = Math.PI + lerp(-arcFrom, arcFrom, step / 10);
      band.push({ x: Math.cos(angle) * radius * 0.99, y: Math.sin(angle) * radius * 0.99 });
    }
    band.push({ ...band[0] });
    solid(session, ball.paint, pen, cream, unit(turned(dense(band, 6), { x: 0, y: 0 }, spin)), 6);
    solid(session, ball.paint, pen, white, unit(oval(-radius * 0.4, -radius * 0.48, radius * 0.17, radius * 0.1, 0.7, 20)), 4);
    const edge = turned(oval(0, 0, radius, radius), { x: 0, y: 0 }, 2.2 + t * 0.9);
    draw(session, ball.ink, quill, ink, taper(boil(unit(edge), 1.4, t + 1, 80), 0.45, 0.8, 0.45));
    session.setExposure(scene, ballPlane, t - lead, 2, drawing);

    // The shadow gathers under the ball: wide and pale from a height, tight and dark on landing.
    const lift = clamp(height / 700);
    const shadowDrawing = session.newDrawing(`S${number}`);
    const shadow = sheet(session, shadowDrawing).paint;
    const spread = radius * (landing ? 1.22 : 0.95 + lift * 1.1);
    const tone = mix(shadowTone, white, lift * 0.86);
    const under = { x: x + 22 + lift * 190, y: GROUND + 2 };
    glow(session, shadow, sized(airbrush, 36 + lift * 34), tone, under.x, under.y, spread * 1.02, 12 + lift * 12, 3);
    if (lift < 0.3) {
      solid(session, shadow, pen, tone, oval(under.x, under.y, spread * (0.9 - lift), 13 * (1 - lift), 0, 40), 5);
    }
    session.setExposure(scene, shadowPlane, t - lead, 2, shadowDrawing);
  }

  // Building blocks in the near corner, out of the ball's way.
  const blockPlane = addPlane(session, scene, "Blocks", "overlay");
  const blockDrawing = session.newDrawing("Blocks");
  const blocks = sheet(session, blockDrawing);
  const block = (x, y, size, face, seed) => {
    const front = box(x, y, x + size, y + size);
    const top = [
      { x, y },
      { x: x + size * 0.3, y: y - size * 0.28 },
      { x: x + size * 1.3, y: y - size * 0.28 },
      { x: x + size, y },
      { x, y },
    ];
    const side = [
      { x: x + size, y },
      { x: x + size * 1.3, y: y - size * 0.28 },
      { x: x + size * 1.3, y: y + size * 0.72 },
      { x: x + size, y: y + size },
      { x: x + size, y },
    ];
    // A block in front hides the lines of the one behind it.
    const whole = [top[0], top[1], top[2], side[2], side[3], front[3], front[0]];
    solid(session, blocks.ink, vinylEraser, ink, whole, 12);
    solid(session, blocks.paint, pen, face, front, 12);
    solid(session, blocks.paint, pen, mix(face, white, 0.4), top, 8);
    solid(session, blocks.paint, pen, mix(face, ink, 0.32), side, 8);
    hatch(session, blocks.paint, thinned(sized(chalk, 20), 0.3), mix(face, ink, 0.35), { x: x + 10, y: y + size * 0.5, w: size - 20, h: size * 0.44 }, { gap: 15, seed });
    for (const [index, shape] of [front, top, side].entries()) {
      draw(session, blocks.ink, quill, ink, taper(boil(shape, 1.2, seed + index, 80), 0.4, 0.7));
    }
  };
  block(132, 856, 112, cream, 5);
  block(40, 956, 146, blue, 3);
  block(222, 990, 104, mix(red, brown, 0.25), 9);
  session.setExposure(scene, blockPlane, 0, frames, blockDrawing);

  return finished(session);
}

/** A straight run of points, named so a film's local `line` brush can keep its name. */
function lineTo(x1, y1, x2, y2, step = 4) {
  return line(x1, y1, x2, y2, step);
}

/**
 * Paint one part of a figure: clear the lines it covers, lay its colour in, then ink its edge.
 * Parts are painted back to front, so a near arm hides the coat behind it, line and all.
 */
function part(session, cel, outline, fill, { nib = 8, edge = null, quill = null, seed = 0, shake = 1.1 } = {}) {
  solid(session, cel.ink, vinylEraser, fill, outline, Math.max(8, nib));
  solid(session, cel.paint, pen, fill, outline, nib);
  if (edge && quill) {
    draw(session, cel.ink, quill, edge, taper(boil(outline, shake, seed, 70), 0.4, 0.76, 0.5));
  }
}

/** A leaf: a pointed oval with a stem, turned to `angle`. */
function leafShape(x, y, size, angle) {
  const half = [];
  for (let step = 0; step <= 8; step += 1) {
    const t = step / 8;
    half.push({ x: lerp(-size, size, t), y: -Math.sin(t * Math.PI) * size * 0.46 });
  }
  const other = half
    .slice(1, -1)
    .reverse()
    .map((point) => ({ x: point.x, y: -point.y * 0.8 }));
  return turned(moved([...half, ...other, { ...half[0] }], x, y), { x, y }, angle);
}

/** Wrap `value` into 0..period. */
const wrap = (value, period) => ((value % period) + period) % period;

// ---------------------------------------------------------------------------------------------
// Walk cycle: twelve drawings on twos, into the wind

async function walkCycle() {
  const frames = 96;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Along the railings",
    title: "Walk cycle",
    palette: "cel-paint",
    paperId: 1,
    notes:
      "A finished four-second loop. Twelve drawings on twos carry a walker in a red coat along the park railings, into a wind that takes the scarf and the leaves the other way. The street is drawn sliding past, the trees behind the railings at half its speed.",
  });
  const scene = session.film().scenes[0].id;
  const ink = color("#1b1815");
  const skin = color("#f2c6a0");
  const skinShadow = color("#d99a78");
  const hair = color("#3a2c28");
  const red = color("#cf4b3f");
  const redShadow = color("#9e332c");
  const blue = color("#395a7a");
  const blueShadow = color("#27415b");
  const shoe = color("#4a3428");
  const white = color("#ffffff");
  const sky = color("#bcd9e8");
  const cream = color("#f7eedc");
  const quill = sized(brushPen, 6.5);
  paintFirst(session);
  const G = 884;
  const CX = 880;
  // The street and the leaves repeat every two strides: twenty-four drawings, shown twice.
  const drawingsPerLoop = 24;

  // ---- The far background: sky, the town beyond the park, the lawn and the pavement.
  const farPlane = firstPlane(session, scene, "Sky and park");
  const farDrawing = session.newDrawing("Park");
  gradientAll(session, farDrawing, mix(sky, white, 0.08), cream);
  const far = sheet(session, farDrawing);

  solid(session, far.paint, pen, mix(sky, white, 0.5), oval(1580, 170, 104, 104), 14);
  solid(session, far.paint, pen, color("#fff6df"), oval(1580, 170, 66, 66), 14);
  // Flat clouds, each a few rounds run together.
  const cloudTone = mix(white, sky, 0.12);
  for (const [cx, cy, w] of [
    [300, 210, 300],
    [820, 120, 210],
    [1210, 280, 250],
    [1820, 330, 220],
  ]) {
    solid(session, far.paint, pen, cloudTone, oval(cx, cy, w * 0.5, w * 0.11, 0, 40), 12);
    solid(session, far.paint, pen, cloudTone, oval(cx - w * 0.16, cy - w * 0.07, w * 0.2, w * 0.13, 0, 30), 12);
    solid(session, far.paint, pen, cloudTone, oval(cx + w * 0.1, cy - w * 0.1, w * 0.24, w * 0.17, 0, 30), 12);
    solid(session, far.paint, pen, cloudTone, oval(cx + w * 0.3, cy - w * 0.03, w * 0.15, w * 0.09, 0, 30), 12);
  }

  // Rooftops and trees beyond the park, in two pale tones.
  const roofs = seeded(11);
  const skyline = [{ x: -20, y: 700 }];
  let x = -20;
  while (x < 1940) {
    const kind = roofs();
    const width = 70 + roofs() * 90;
    const top = 560 + roofs() * 50;
    if (kind < 0.45) {
      // A pitched roof with a chimney.
      skyline.push({ x, y: top + 40 }, { x: x + width * 0.5, y: top }, { x: x + width * 0.62, y: top + 10 });
      skyline.push({ x: x + width * 0.62, y: top - 18 }, { x: x + width * 0.74, y: top - 18 }, { x: x + width * 0.74, y: top + 20 });
      skyline.push({ x: x + width, y: top + 40 });
    } else if (kind < 0.7) {
      skyline.push({ x, y: top + 26 }, { x: x + width, y: top + 26 });
    } else {
      // A round tree.
      for (let step = 0; step <= 8; step += 1) {
        const angle = Math.PI + (Math.PI * step) / 8;
        skyline.push({ x: x + width / 2 + Math.cos(angle) * width * 0.5, y: top + 44 + Math.sin(angle) * width * 0.55 });
      }
    }
    x += width;
  }
  skyline.push({ x: 1940, y: 700 }, { x: -20, y: 700 });
  solid(session, far.paint, pen, mix(sky, blue, 0.2), skyline, 10);
  const hedge = [{ x: -20, y: 720 }];
  for (let hx = -20; hx <= 1940; hx += 70) {
    hedge.push({ x: hx, y: 652 + Math.sin(hx * 0.013) * 9 + Math.sin(hx * 0.041 + 1) * 6 });
  }
  hedge.push({ x: 1940, y: 720 }, { x: -20, y: 720 });
  solid(session, far.paint, pen, mix(sky, blue, 0.36), spline(hedge.slice(1, -2), false, 6).concat([{ x: 1940, y: 720 }, { x: -20, y: 720 }, { ...hedge[1] }]), 10);

  // The lawn, with the dry texture of autumn grass.
  const lawn = mix(cream, skinShadow, 0.34);
  solid(session, far.paint, pen, lawn, box(-20, 700, 1940, 812), 24);
  for (let row = 0; row < 4; row += 1) {
    draw(
      session,
      far.paint,
      thinned(sized(chalk, 34), 0.2),
      row % 2 === 0 ? skinShadow : cream,
      pressed(wobble(lineTo(-20, 716 + row * 22, 1940, 716 + row * 22, 12), 5, 0.05, row * 2.1), 0.5),
      12,
    );
  }

  // The pavement and its kerb.
  const pavement = color("#ddd2c3");
  solid(session, far.paint, pen, pavement, box(-20, 800, 1940, 1100), 36);
  for (let row = 0; row < 6; row += 1) {
    draw(
      session,
      far.paint,
      thinned(sized(chalk, 60), row % 2 === 0 ? 0.05 : 0.12),
      row % 2 === 0 ? shoe : white,
      pressed(wobble(lineTo(-20, 830 + row * 46, 1940, 826 + row * 46, 12), 7, 0.04, row * 1.7), 0.5),
      12,
    );
  }
  draw(session, far.ink, sized(brushPen, 8), blueShadow, taper(wobble(lineTo(-10, 800, 1930, 800, 6), 1.3, 0.02, 2), 0.42, 0.6));
  draw(session, far.ink, fine, shoe, wobble(lineTo(-10, 812, 1930, 812, 6), 1.1, 0.03, 5));
  draw(session, far.ink, fine, shoe, wobble(lineTo(-10, 968, 1930, 968, 6), 1.4, 0.03, 8));
  session.setExposure(scene, farPlane, 0, frames, farDrawing);

  // ---- The street slides past: two strides of the walk carry the pavement 960 pixels, so
  // twenty-four drawings bring every lamp to the place of the one before it. The trees stand
  // further back and pass at half the speed.
  const streetPlane = addPlane(session, scene, "Street", "background");
  const canopy = mix(skinShadow, cream, 0.3);
  const canopyDark = mix(skinShadow, red, 0.25);
  const bark = mix(shoe, sky, 0.25);
  const fallen = seeded(23);
  const litter = Array.from({ length: 10 }, (_, index) => ({
    x: fallen() * 960,
    y: 826 + fallen() * 230,
    size: 11 + fallen() * 9,
    angle: fallen() * Math.PI,
    tone: [red, skinShadow, mix(shoe, skinShadow, 0.4)][index % 3],
  }));
  for (let k = 0; k < drawingsPerLoop; k += 1) {
    const drawing = session.newDrawing(`S${String(k + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    const shift = k * 40;
    // Trees behind the railings, one every 480 pixels, two shapes turn about.
    for (let copy = -1; copy <= 5; copy += 1) {
      const tx = 330 + copy * 480 - shift / 2;
      if (tx < -260 || tx > 2180) continue;
      const tall = wrap(copy, 2) === 0;
      const top = tall ? 400 : 452;
      const trunk = limb(
        spline([{ x: tx, y: 800 }, { x: tx - 6, y: 640 }, { x: tx + (tall ? 10 : -8), y: top + 90 }, { x: tx + 4, y: top + 10 }], false, 8),
        [28, 20, 13],
      );
      solid(session, cel.paint, pen, bark, trunk, 8);
      for (const [dx, dy, len, lean] of [
        [-4, 600, 110, -0.9],
        [6, 548, 120, 0.8],
      ]) {
        draw(session, cel.paint, sized(pen, 8), bark, pressed(lineTo(tx + dx, dy, tx + dx + Math.sin(lean) * len, dy - Math.cos(lean) * len, 6), 0.6));
      }
      const crown = tall
        ? [
            [-88, 470, 90, 66, canopy],
            [80, 436, 100, 72, canopy],
            [-8, 372, 112, 82, canopyDark],
            [30, 428, 66, 48, canopy],
          ]
        : [
            [-70, 500, 84, 60, canopy],
            [76, 486, 88, 62, canopyDark],
            [6, 440, 96, 66, canopy],
          ];
      for (const [dx, dy, rx, ry, tone] of crown) {
        solid(session, cel.paint, pen, tone, boil(oval(tx + dx, dy, rx, ry, 0, 30), 7, dx * 0.1, 160), 14);
      }
    }
    // The railings: two rails and a post every 60 pixels.
    draw(session, cel.ink, sized(pen, 7), blueShadow, pressed(lineTo(-10, 712, 1930, 712, 8), 0.6));
    draw(session, cel.ink, sized(pen, 7), blueShadow, pressed(lineTo(-10, 786, 1930, 786, 8), 0.6));
    for (let px = -wrap(shift, 60); px < 1960; px += 60) {
      if (px < -10) continue;
      draw(session, cel.ink, pen, blueShadow, pressed(lineTo(px, 694, px, 800, 5), 0.6));
    }
    // Lamp posts at the kerb, one every 960 pixels.
    for (let copy = -1; copy <= 3; copy += 1) {
      const lx = 1130 + copy * 960 - shift;
      if (lx < -80 || lx > 2000) continue;
      solid(session, cel.ink, vinylEraser, blueShadow, box(lx - 14, 690, lx + 14, 802), 8);
      solid(session, cel.paint, pen, blueShadow, box(lx - 6, 372, lx + 6, 804), 6);
      solid(session, cel.paint, pen, blueShadow, box(lx - 13, 764, lx + 13, 804), 6);
      solid(session, cel.paint, pen, color("#fff3d0"), [{ x: lx - 22, y: 312 }, { x: lx + 22, y: 312 }, { x: lx + 15, y: 372 }, { x: lx - 15, y: 372 }, { x: lx - 22, y: 312 }], 6);
      solid(session, cel.paint, pen, blueShadow, [{ x: lx - 30, y: 312 }, { x: lx, y: 286 }, { x: lx + 30, y: 312 }, { x: lx - 30, y: 312 }], 6);
    }
    // The pavement's joints and the leaves lying on it.
    for (let joint = -1; joint < 8; joint += 1) {
      const jx = 140 + joint * 320 - wrap(shift, 960);
      if (jx < -20 || jx > 2040) continue;
      draw(session, cel.ink, fine, shoe, wobble(lineTo(jx, 813, jx - 96, 1080, 5), 1.2, 0.05, wrap(joint, 3)));
    }
    for (const leaf of litter) {
      for (let copy = -1; copy <= 2; copy += 1) {
        const lx = leaf.x - wrap(shift, 960) + copy * 960;
        if (lx < -40 || lx > 1960) continue;
        solid(session, cel.paint, pen, leaf.tone, leafShape(lx, leaf.y, leaf.size, leaf.angle), 4);
      }
    }
    for (let frame = k * 2; frame < frames; frame += drawingsPerLoop * 2) {
      session.setExposure(scene, streetPlane, frame, 2, drawing);
    }
  }

  // ---- The walker: twelve drawings, two steps.
  const walkerPlane = addPlane(session, scene, "Walker", "character");
  const THIGH = 120;
  const SHIN = 124;
  const ANKLE = 28;
  const STEP = 240;
  const HEEL = -20;
  const TOE = 60;
  const turn = (point, angle) => ({
    x: point.x * Math.cos(angle) - point.y * Math.sin(angle),
    y: point.x * Math.sin(angle) + point.y * Math.cos(angle),
  });
  const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });

  /** Where a foot is on the ground and how it is pitched, `s` running 0..1 through the stance. */
  const stance = (s) => {
    const flat = CX + STEP / 2 - STEP * s;
    if (s < 0.16) {
      const pitch = lerp(-0.4, 0, s / 0.16);
      return { origin: add({ x: flat + HEEL, y: G }, turn({ x: -HEEL, y: 0 }, pitch)), pitch };
    }
    if (s > 0.56) {
      const pitch = 0.85 * ease((s - 0.56) / 0.44);
      return { origin: add({ x: flat + TOE, y: G }, turn({ x: -TOE, y: 0 }, pitch)), pitch };
    }
    return { origin: { x: flat, y: G }, pitch: 0 };
  };
  /** The foot in the air, from toe-off to heel strike. */
  const swing = (s) => {
    const from = stance(1);
    const to = stance(0);
    const along = ease(Math.pow(s, 0.9));
    const pitch = s < 0.35 ? lerp(0.85, 0.5, s / 0.35) : lerp(0.5, -0.4, ease((s - 0.35) / 0.65));
    return {
      origin: {
        x: lerp(from.origin.x, to.origin.x, along),
        y: lerp(from.origin.y, to.origin.y, along) - 52 * Math.pow(Math.sin(Math.PI * s), 1.3),
      },
      pitch,
    };
  };
  const foot = (phase) => {
    const p = wrap(phase, 1);
    return p < 0.5 ? stance(p / 0.5) : swing((p - 0.5) / 0.5);
  };
  const kneeOf = (hip, ankle) => {
    const dx = ankle.x - hip.x;
    const dy = ankle.y - hip.y;
    const length = Math.hypot(dx, dy) || 1;
    const d = Math.min(length, (THIGH + SHIN) * 0.999);
    const along = (THIGH * THIGH - SHIN * SHIN + d * d) / (2 * d);
    const off = Math.sqrt(Math.max(0, THIGH * THIGH - along * along));
    const ux = dx / length;
    const uy = dy / length;
    return { x: hip.x + ux * along + uy * off, y: hip.y + uy * along - ux * off };
  };

  for (let k = 0; k < 12; k += 1) {
    const phase = k / 12;
    const drawing = session.newDrawing(`W${String(k + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    const lined = (seed) => ({ edge: ink, quill, seed: k * 7 + seed });
    const step = wrap(phase, 0.5) / 0.5;

    // The hips ride low just after each contact and high as the leg passes under.
    const near = foot(phase);
    const farFoot = foot(phase + 0.5);
    const ankleOf = (pose) => add(pose.origin, turn({ x: 0, y: -ANKLE }, pose.pitch));
    const nearAnkle = ankleOf(near);
    const farAnkle = ankleOf(farFoot);
    let hipY = G - (250 - 13 * Math.cos(Math.PI * 2 * (step - 0.17)));
    const reach = (THIGH + SHIN) * 0.992;
    for (const ankle of [nearAnkle, farAnkle]) {
      const dx = ankle.x - CX;
      hipY = Math.max(hipY, ankle.y - Math.sqrt(Math.max(0, reach * reach - dx * dx)));
    }
    const hip = { x: CX + 3 * Math.sin(Math.PI * 4 * phase), y: hipY };
    const neck = { x: hip.x + 20 + 3 * Math.sin(Math.PI * 4 * phase + 0.6), y: hip.y - 188 };
    // The head follows the body a little late.
    const lateBob = 5 * Math.cos(Math.PI * 2 * (step - 0.17 - 0.12));
    const head = { x: neck.x + 14, y: neck.y - 58 + lateBob * 0.5 };

    // The shadow on the pavement.
    const spread = Math.abs(near.origin.x - farFoot.origin.x);
    glow(session, cel.paint, thinned(sized(airbrush, 40), 0.1), mix(shoe, blueShadow, 0.5), CX + 30, G + 10, 96 + spread * 0.3, 9, 3);

    const arm = (armPhase, sleeve, mitten, seed) => {
      const sw = -Math.cos(Math.PI * 2 * armPhase);
      const late = -Math.cos(Math.PI * 2 * (armPhase - 0.07));
      const upper = 0.02 + 0.62 * sw;
      const fore = upper + 0.12 + 0.5 * ((late + 1) / 2);
      const shoulder = { x: neck.x - 6, y: neck.y + 36 };
      const elbow = { x: shoulder.x + Math.sin(upper) * 92, y: shoulder.y + Math.cos(upper) * 92 };
      const wrist = { x: elbow.x + Math.sin(fore) * 84, y: elbow.y + Math.cos(fore) * 84 };
      const hand = { x: wrist.x + Math.sin(fore) * 16, y: wrist.y + Math.cos(fore) * 16 };
      part(session, cel, oval(hand.x, hand.y, 21, 18, Math.PI / 2 - fore, 24), mitten, { ...lined(seed), nib: 6 });
      part(session, cel, limb(spline([shoulder, elbow, wrist], false, 8), [44, 38, 32]), sleeve, lined(seed + 1));
    };
    const leg = (pose, ankle, trousers, boot, seed) => {
      const knee = kneeOf(hip, ankle);
      const place = (px, py) => add(pose.origin, turn({ x: px, y: py }, pose.pitch));
      const bootShape = spline(
        [place(-24, -2), place(-26, -30), place(-17, -58), place(17, -58), place(26, -34), place(58, -24), place(74, -10), place(70, 0), place(20, 1), place(-18, 0)],
        true,
        6,
      );
      part(session, cel, limb(spline([hip, knee, ankle], false, 8), [50, 42, 30]), trousers, lined(seed));
      part(session, cel, bootShape, boot, { ...lined(seed + 1), nib: 6 });
    };

    // Back to front: the far arm and leg, the near leg, the coat, the scarf, the head, the near arm.
    arm(phase + 0.5, redShadow, mix(sky, blue, 0.35), 1);
    leg(farFoot, farAnkle, blueShadow, mix(shoe, ink, 0.35), 3);
    leg(near, nearAnkle, blue, shoe, 5);

    const hem = 9 * Math.sin(Math.PI * 4 * phase - 1.3);
    const at = (base, dx, dy) => ({ x: base.x + dx, y: base.y + dy });
    const coat = spline(
      [
        at(neck, -26, 2),
        at(neck, -52, 36),
        at(hip, -56, -84),
        at(hip, -64, -4),
        at(hip, -80 + hem, 58),
        at(hip, -10 + hem * 0.8, 70),
        at(hip, 60 + hem * 0.6, 62),
        at(hip, 54, -14),
        at(neck, 42, 74),
        at(neck, 28, 4),
      ],
      true,
      7,
    );
    part(session, cel, coat, red, { ...lined(7), nib: 10 });
    // Shade on the back of the coat, and two buttons the near arm will pass over.
    hatch(session, cel.paint, thinned(sized(chalk, 22), 0.4), redShadow, { x: hip.x - 52, y: hip.y - 70, w: 46, h: 110 }, { gap: 15, seed: k, angle: -1.1 });
    for (const dy of [-96, -44]) {
      solid(session, cel.paint, pen, redShadow, oval(hip.x + 36, hip.y + dy, 7, 7, 0, 14), 4);
    }

    // The scarf's tail streams behind, each part a little later than the one before.
    const tail = [];
    for (let index = 0; index <= 8; index += 1) {
      const t = index / 8;
      tail.push({
        x: neck.x - 24 - 214 * t + 8 * Math.sin(Math.PI * 4 * phase - 2.2 * t),
        y: neck.y - 4 + 44 * t * t + (4 + 34 * t) * Math.sin(Math.PI * 4 * phase - 4.6 * t + 0.8),
      });
    }
    const scarf = color("#fbf3e0");
    part(session, cel, limb(spline(tail, false, 5), [32, 30, 27, 22]), scarf, lined(9));
    for (const t of [0.75, 0.88]) {
      const index = Math.round(t * 8);
      const here = tail[index];
      const next = tail[Math.min(8, index + 1)];
      const angle = Math.atan2(next.y - here.y, next.x - here.x) + Math.PI / 2;
      draw(
        session,
        cel.paint,
        sized(pen, 9),
        blue,
        pressed(lineTo(here.x - Math.cos(angle) * 11, here.y - Math.sin(angle) * 11, here.x + Math.cos(angle) * 11, here.y + Math.sin(angle) * 11, 4), 0.6),
      );
    }

    // The head: nose first, so the face's own edge closes over it.
    part(session, cel, oval(head.x + 52, head.y + 10, 12, 9, 0.2, 18), skin, { ...lined(11), nib: 5 });
    part(session, cel, oval(head.x, head.y, 54, 54, 0, 48), skin, lined(12));
    solid(session, cel.paint, pen, mix(skinShadow, red, 0.3), oval(head.x + 20, head.y + 22, 12, 9, 0, 16), 5);
    solid(session, cel.paint, pen, hair, oval(head.x - 44, head.y + 18, 13, 24, 0.3, 18), 6);
    solid(session, cel.ink, pen, ink, oval(head.x + 29, head.y + 7, 4.5, 6.5, 0, 14), 4);
    draw(session, cel.ink, sized(brushPen, 5), ink, taper(spline([at(head, 30, 30), at(head, 38, 35), at(head, 46, 30)], false, 6), 0.4, 0.7));
    part(session, cel, limb([at(neck, -32, -6), at(neck, 2, 2), at(neck, 36, -2)], 36), scarf, lined(13));
    // The hat sits low; its bobble arrives late.
    const brimLeft = at(head, -58, -2);
    const brimRight = at(head, 52, -22);
    const dome = [brimLeft];
    const from = Math.atan2(-2, -58) + Math.PI * 2;
    const to = Math.atan2(-22, 52) + Math.PI * 2;
    for (let stepIndex = 1; stepIndex < 16; stepIndex += 1) {
      const angle = lerp(from, to, stepIndex / 16);
      const lift = 1 + 0.16 * Math.sin((Math.PI * stepIndex) / 16);
      dome.push({ x: head.x + Math.cos(angle) * 58 * lift, y: head.y + Math.sin(angle) * 58 * lift });
    }
    dome.push(brimRight, { ...brimLeft });
    const bobble = { x: head.x - 20 - 3 * Math.sin(Math.PI * 4 * phase - 1.6), y: head.y - 76 + lateBob * 1.4 };
    part(session, cel, oval(bobble.x, bobble.y, 19, 19, 0, 20), white, { ...lined(14), nib: 6 });
    part(session, cel, dome, blue, lined(15));
    part(session, cel, limb([brimLeft, brimRight], 22), white, { ...lined(16), nib: 6 });

    arm(phase, red, sky, 17);

    for (let repeat = 0; repeat < frames / 24; repeat += 1) {
      session.setExposure(scene, walkerPlane, repeat * 24 + k * 2, 2, drawing);
    }
  }

  // ---- Leaves on the wind, nearer than the walker and quicker than the pavement.
  const leafPlane = addPlane(session, scene, "Leaves", "overlay");
  const gust = seeded(5);
  const flying = Array.from({ length: 9 }, (_, index) => ({
    x: gust() * 2400,
    // Two lanes, over the walker's head and below the scarf, so no leaf crosses the face.
    y: index % 3 === 0 ? 90 + gust() * 130 : 520 + gust() * 470,
    size: 16 + gust() * 14,
    spins: 1 + Math.floor(gust() * 3),
    waves: 1 + Math.floor(gust() * 2),
    lift: 16 + gust() * 34,
    start: gust() * Math.PI * 2,
    tone: [red, skinShadow, mix(shoe, skinShadow, 0.45), mix(red, skinShadow, 0.5)][index % 4],
  }));
  for (let k = 0; k < drawingsPerLoop; k += 1) {
    const drawing = session.newDrawing(`L${String(k + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    const turnOf = k / drawingsPerLoop;
    for (const [index, leaf] of flying.entries()) {
      const lx = wrap(leaf.x - k * 100, 2400) - 200;
      if (lx < -60 || lx > 1980) continue;
      const ly = leaf.y + leaf.lift * Math.sin(Math.PI * 2 * leaf.waves * turnOf + leaf.start);
      const angle = leaf.start + Math.PI * 2 * leaf.spins * turnOf;
      // A leaf seen edge-on is thin; it flattens and fills out as it tumbles.
      const flat = 0.35 + 0.65 * Math.abs(Math.cos(angle * 1.5 + index));
      const shape = scaled(leafShape(lx, ly, leaf.size, 0), { x: lx, y: ly }, 1, flat);
      const turnedShape = turned(shape, { x: lx, y: ly }, angle);
      solid(session, cel.paint, pen, leaf.tone, turnedShape, 5);
      draw(session, cel.ink, fine, shoe, pressed(turned(lineTo(lx - leaf.size * 1.3, ly, lx + leaf.size * 0.7, ly, 4), { x: lx, y: ly }, angle), 0.5));
    }
    for (let frame = k * 2; frame < frames; frame += drawingsPerLoop * 2) {
      session.setExposure(scene, leafPlane, frame, 2, drawing);
    }
  }

  return finished(session);
}

/** Change where a plane sits in the multiplane stack and how it blends. */
function stage(session, scene, plane, change) {
  session.setPlane(scene, plane, change);
}

// ---------------------------------------------------------------------------------------------
// Lighthouse: eight seconds of a turning lamp

async function lighthouse() {
  const frames = 192;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "The point at night",
    title: "Lighthouse",
    palette: "blueprint",
    paperId: 1,
    notes:
      "A finished eight-second loop. The lamp turns twice, its beam sweeping out over the water, across the viewer and away behind the tower, while the swell runs in on threes and the grass on the near headland leans in the wind. The beam is its own plane, blended as light.",
  });
  const scene = session.film().scenes[0].id;
  paintFirst(session);
  const night = color("#0c1f38");
  const blueprint = color("#1f4e79");
  const haze = color("#2c668f");
  const construction = color("#4f83ad");
  const cyan = color("#79c8e8");
  const whiteLine = color("#f4fbff");
  const gridWhite = color("#cfe3f2");
  const red = color("#e06655");
  const yellow = color("#f2d377");
  const dark = color("#081425");
  const rockTone = color("#0e2036");
  const quill = sized(brushPen, 6);
  const HORIZON = 628;
  const LAMP = { x: 1326, y: 250 };

  // ---- The night behind everything: the same gradient as the sky, on the camera's own plane.
  // The planes above it move against each other as the camera leans in; this one is what shows
  // through if two of them ever part by a pixel.
  const nightPlane = firstPlane(session, scene, "Night");
  const nightDrawing = session.newDrawing("Night");
  gradientAll(session, nightDrawing, night, mix(blueprint, haze, 0.5));
  session.setExposure(scene, nightPlane, 0, frames, nightDrawing);

  // ---- Sky: a deep gradient, the stars, a thin moon and a bank of cloud on the horizon.
  const skyPlane = addPlane(session, scene, "Sky", "background");
  const skyDrawing = session.newDrawing("Sky");
  gradientAll(session, skyDrawing, night, mix(blueprint, haze, 0.5));
  const skyCel = sheet(session, skyDrawing);
  // Under the sea the sky is the sea's own dark, well below the horizon so it never shows.
  solid(session, skyCel.paint, pen, mix(blueprint, night, 0.6), box(-40, HORIZON + 30, 1960, 1120), 30);
  const starSeed = seeded(19);
  for (let index = 0; index < 110; index += 1) {
    const x = starSeed() * 1920;
    const y = starSeed() * (HORIZON - 120);
    const size = 1.6 + starSeed() * 2.6;
    const tone = index % 5 === 0 ? cyan : whiteLine;
    draw(session, skyCel.paint, sized(pen, size), mix(tone, night, starSeed() * 0.45), pressed(lineTo(x, y, x + 0.6, y, 1), 0.6));
  }
  // The moon: a disc, with a bite taken out of it in the sky's own colour.
  solid(session, skyCel.paint, pen, color("#eaf4fb"), oval(352, 196, 46, 46, 0, 40), 8);
  solid(session, skyCel.paint, pen, mix(night, mix(blueprint, haze, 0.5), 184 / 1076), oval(374, 184, 44, 44, 0, 40), 8);
  for (const [cx, cy, w, tone] of [
    [300, 566, 520, 0.3],
    [820, 590, 380, 0.42],
    [1560, 548, 460, 0.3],
    [1180, 600, 300, 0.5],
  ]) {
    const cloud = mix(blueprint, haze, tone);
    solid(session, skyCel.paint, pen, cloud, oval(cx, cy, w * 0.5, 15, 0, 40), 10);
    solid(session, skyCel.paint, pen, cloud, oval(cx - w * 0.12, cy - 13, w * 0.24, 13, 0, 30), 10);
    solid(session, skyCel.paint, pen, cloud, oval(cx + w * 0.16, cy - 9, w * 0.2, 11, 0, 30), 10);
  }
  session.setExposure(scene, skyPlane, 0, frames, skyDrawing);
  stage(session, scene, skyPlane, { depth: 4 });

  // ---- Sea: darker toward us, with a far headland on the horizon.
  const seaPlane = addPlane(session, scene, "Sea", "background");
  const seaDrawing = session.newDrawing("Sea");
  const seaCel = sheet(session, seaDrawing);
  const seaBands = [
    [HORIZON, mix(blueprint, night, 0.25)],
    [HORIZON + 70, mix(blueprint, night, 0.45)],
    [HORIZON + 170, mix(blueprint, night, 0.65)],
    [HORIZON + 300, mix(blueprint, night, 0.82)],
  ];
  seaBands.forEach(([top, tone], index) => {
    const edge = [];
    for (let x = -40; x <= 1960; x += 80) {
      edge.push({ x, y: top + (index === 0 ? 0 : Math.sin(x * 0.011 + index * 2) * 7) });
    }
    solid(session, seaCel.paint, pen, tone, [...edge, { x: 1960, y: 1120 }, { x: -40, y: 1120 }, { ...edge[0] }], 24);
  });
  const headland = spline(
    [{ x: -40, y: HORIZON + 4 }, { x: 60, y: HORIZON - 30 }, { x: 240, y: HORIZON - 44 }, { x: 420, y: HORIZON - 22 }, { x: 560, y: HORIZON - 26 }, { x: 700, y: HORIZON + 4 }],
    false,
    8,
  );
  solid(session, seaCel.paint, pen, mix(blueprint, night, 0.55), [...headland, { x: -40, y: HORIZON + 4 }], 8);
  draw(session, seaCel.ink, fine, mix(haze, cyan, 0.3), wobble(lineTo(-40, HORIZON, 1960, HORIZON, 6), 0.8, 0.02, 3));
  // The moon's road on the water.
  const road = seeded(31);
  for (let index = 0; index < 26; index += 1) {
    const t = index / 25;
    const y = HORIZON + 10 + t * t * 360;
    const reach = 16 + t * 70;
    const x = 352 + (road() - 0.5) * reach * 1.6;
    draw(
      session,
      seaCel.paint,
      sized(pen, 2.5 + t * 3),
      mix(gridWhite, blueprint, 0.25 + road() * 0.4),
      pressed(lineTo(x - reach * (0.3 + road() * 0.5), y, x + reach * (0.3 + road() * 0.5), y, 4), 0.6),
    );
  }
  session.setExposure(scene, seaPlane, 0, frames, seaDrawing);
  stage(session, scene, seaPlane, { depth: 2 });

  // ---- The swell: eight drawings on threes.
  const swellPlane = addPlane(session, scene, "Swell", "background");
  const crest = seeded(47);
  const crests = Array.from({ length: 64 }, () => {
    const t = Math.pow(crest(), 1.5);
    return { x: crest() * 2100 - 90, t, start: crest(), length: 0.6 + crest() * 0.8 };
  });
  for (let k = 0; k < 8; k += 1) {
    const drawing = session.newDrawing(`S${k + 1}`);
    const cel = sheet(session, drawing);
    const turnOf = k / 8;
    for (const [index, wave] of crests.entries()) {
      const y = HORIZON + 14 + wave.t * 430;
      const size = 26 + wave.t * 120;
      // Each crest rides toward the shore, swelling and fading once in the loop.
      const life = wrap(turnOf + wave.start, 1);
      const strength = Math.sin(life * Math.PI);
      if (strength < 0.18) continue;
      const x = wave.x + life * size * 0.9;
      const lift = size * 0.07 * strength;
      const arc = spline(
        [
          { x: x - size * wave.length * 0.5, y: y + lift * 0.4 },
          { x: x - size * 0.2, y: y - lift },
          { x: x + size * 0.15, y: y - lift * 0.7 },
          { x: x + size * wave.length * 0.5, y: y + lift * 0.5 },
        ],
        false,
        6,
      );
      draw(
        session,
        cel.ink,
        sized(brushPen, 2.5 + wave.t * 5),
        mix(index % 3 === 0 ? cyan : construction, night, 0.75 - strength * 0.55),
        taper(arc, 0.2, 0.75),
      );
    }
    for (let frame = k * 3; frame < frames; frame += 24) {
      session.setExposure(scene, swellPlane, frame, 3, drawing);
    }
  }
  stage(session, scene, swellPlane, { depth: 1.6 });

  // ---- The point: rock, tower, cottage.
  const pointPlane = addPlane(session, scene, "Lighthouse", "character");
  const pointDrawing = session.newDrawing("Point");
  const point = sheet(session, pointDrawing);
  const rock = spline(
    [
      { x: 930, y: 790 },
      { x: 1010, y: 720 },
      { x: 1090, y: 700 },
      { x: 1150, y: 650 },
      { x: 1230, y: 636 },
      { x: 1420, y: 630 },
      { x: 1560, y: 640 },
      { x: 1700, y: 664 },
      { x: 1830, y: 650 },
      { x: 1980, y: 690 },
    ],
    false,
    8,
  );
  solid(session, point.paint, pen, rockTone, [...rock, { x: 1980, y: 1120 }, { x: 860, y: 1120 }, { x: 880, y: 860 }, { ...rock[0] }], 14);
  // Moonlit edges and the dry grain of the stone.
  draw(session, point.paint, thinned(sized(chalk, 16), 0.5), mix(construction, rockTone, 0.4), taper(moved(rock.slice(0, 60), 4, 9), 0.3, 0.8), 5);
  for (const [x, y, w, h, angle] of [
    [960, 800, 150, 120, -0.9],
    [1120, 700, 170, 150, -1.0],
    [1500, 690, 260, 170, -0.8],
    [1250, 860, 300, 180, -1.1],
  ]) {
    hatch(session, point.paint, thinned(sized(chalk, 26), 0.22), mix(construction, rockTone, 0.6), { x, y, w, h }, { gap: 24, seed: x, angle });
  }

  // The cottage, with one lit window.
  const wallLight = mix(gridWhite, blueprint, 0.35);
  const wallDark = mix(gridWhite, blueprint, 0.62);
  part(session, point, box(1452, 574, 1590, 640), wallDark, { edge: dark, quill, seed: 3 });
  part(session, point, [{ x: 1440, y: 578 }, { x: 1474, y: 536 }, { x: 1570, y: 536 }, { x: 1604, y: 578 }, { x: 1440, y: 578 }], mix(blueprint, night, 0.6), { edge: dark, quill, seed: 4 });
  solid(session, point.paint, pen, mix(blueprint, night, 0.6), box(1544, 514, 1560, 540), 6);
  solid(session, point.paint, pen, yellow, box(1500, 594, 1530, 622), 5);
  draw(session, point.ink, fine, dark, lineTo(1515, 594, 1515, 622, 3));
  draw(session, point.ink, fine, dark, lineTo(1500, 608, 1530, 608, 3));

  // The tower: light to the moon, shaded away from it, two red bands.
  const BASE = 636;
  const TOP = 306;
  const halfAt = (y) => lerp(40, 66, (y - TOP) / (BASE - TOP));
  const slice = (y0, y1, from, to) => [
    { x: LAMP.x + halfAt(y0) * from, y: y0 },
    { x: LAMP.x + halfAt(y0) * to, y: y0 },
    { x: LAMP.x + halfAt(y1) * to, y: y1 },
    { x: LAMP.x + halfAt(y1) * from, y: y1 },
    { x: LAMP.x + halfAt(y0) * from, y: y0 },
  ];
  solid(session, point.paint, pen, gridWhite, slice(TOP, BASE, -1, 0.2), 10);
  solid(session, point.paint, pen, mix(gridWhite, blueprint, 0.42), slice(TOP, BASE, 0.2, 1), 10);
  for (const [y0, y1] of [
    [356, 420],
    [500, 564],
  ]) {
    solid(session, point.paint, pen, red, slice(y0, y1, -1, 0.2), 8);
    solid(session, point.paint, pen, mix(red, night, 0.4), slice(y0, y1, 0.2, 1), 8);
  }
  hatch(session, point.paint, thinned(sized(chalk, 18), 0.25), mix(gridWhite, blueprint, 0.6), { x: LAMP.x + 6, y: TOP + 10, w: 44, h: BASE - TOP - 20 }, { gap: 20, seed: 5, angle: -1.2 });
  draw(session, point.ink, quill, dark, taper(boil(slice(TOP, BASE, -1, 1), 1, 2, 90), 0.45, 0.75));
  // The door and two small windows.
  solid(session, point.paint, pen, dark, [{ x: LAMP.x - 30, y: BASE }, { x: LAMP.x - 30, y: BASE - 34 }, { x: LAMP.x - 18, y: BASE - 46 }, { x: LAMP.x - 6, y: BASE - 34 }, { x: LAMP.x - 6, y: BASE }, { x: LAMP.x - 30, y: BASE }], 5);
  solid(session, point.paint, pen, dark, box(LAMP.x - 22, 448, LAMP.x - 10, 472), 4);
  solid(session, point.paint, pen, dark, box(LAMP.x + 2, 384, LAMP.x + 12, 404), 4);
  // The gallery, the lantern and its cap.
  part(session, point, box(LAMP.x - 56, TOP - 14, LAMP.x + 56, TOP + 2), mix(blueprint, night, 0.7), { edge: dark, quill, seed: 6 });
  for (let rail = -52; rail <= 52; rail += 13) {
    draw(session, point.ink, fine, dark, lineTo(LAMP.x + rail, TOP - 14, LAMP.x + rail, TOP - 40, 3));
  }
  draw(session, point.ink, sized(pen, 3), dark, pressed(lineTo(LAMP.x - 56, TOP - 40, LAMP.x + 56, TOP - 40, 4), 0.6));
  part(session, point, box(LAMP.x - 30, LAMP.y - 36, LAMP.x + 30, TOP - 14), mix(yellow, whiteLine, 0.45), { edge: dark, quill, seed: 7 });
  for (const mullion of [-10, 10]) {
    draw(session, point.ink, sized(pen, 3), dark, pressed(lineTo(LAMP.x + mullion, LAMP.y - 36, LAMP.x + mullion, TOP - 14, 4), 0.6));
  }
  part(session, point, [{ x: LAMP.x - 40, y: LAMP.y - 36 }, { x: LAMP.x - 20, y: LAMP.y - 62 }, { x: LAMP.x, y: LAMP.y - 72 }, { x: LAMP.x + 20, y: LAMP.y - 62 }, { x: LAMP.x + 40, y: LAMP.y - 36 }, { x: LAMP.x - 40, y: LAMP.y - 36 }], mix(blueprint, night, 0.7), { edge: dark, quill, seed: 8 });
  draw(session, point.ink, sized(pen, 4), dark, pressed(lineTo(LAMP.x, LAMP.y - 72, LAMP.x, LAMP.y - 96, 3), 0.6));
  session.setExposure(scene, pointPlane, 0, frames, pointDrawing);

  // ---- Surf at the foot of the rock: on threes with the swell.
  const surfPlane = addPlane(session, scene, "Surf", "character");
  for (let k = 0; k < 8; k += 1) {
    const drawing = session.newDrawing(`F${k + 1}`);
    const cel = sheet(session, drawing);
    const turnOf = k / 8;
    // Foam where the swell meets the rock: streaks lying on the water, running out and back.
    const shoreAt = (y) => lerp(1000, 866, clamp((y - 720) / 260));
    for (let row = 0; row < 7; row += 1) {
      const y = 742 + row * 52 + (row % 2) * 8;
      const life = wrap(turnOf + row * 0.29, 1);
      const push = Math.sin(life * Math.PI);
      const edge = shoreAt(y) + 10;
      const reach = 46 + row * 12 + push * (40 + row * 10);
      const streak = [];
      for (let step = 0; step <= 10; step += 1) {
        const t = step / 10;
        streak.push({ x: edge - reach * t, y: y + Math.sin(t * 5 + row + k * 0.8) * (2 + row * 0.5) + t * 5 });
      }
      draw(session, cel.ink, sized(brushPen, 5 + row * 0.9), mix(gridWhite, blueprint, 0.1 + (1 - push) * 0.35), taper(streak, 0.2, 0.85, 0.2));
      if (push > 0.35) {
        const outer = streak.map((point) => ({ x: point.x - reach * 0.5 - 18, y: point.y + 13 })).slice(2, 8);
        draw(session, cel.ink, sized(brushPen, 3.5 + row * 0.6), mix(gridWhite, blueprint, 0.5), taper(outer, 0.2, 0.7));
      }
    }
    for (let frame = k * 3; frame < frames; frame += 24) {
      session.setExposure(scene, surfPlane, frame, 3, drawing);
    }
  }

  // ---- The beam: one turn in forty-eight drawings, blended as light.
  const beamPlane = addPlane(session, scene, "Beam", "overlay", 0.92);
  stage(session, scene, beamPlane, { blend: "screen" });
  const glint = seeded(53);
  const glints = Array.from({ length: 70 }, () => {
    const t = Math.pow(glint(), 1.3);
    return { x: glint() * 1300, y: HORIZON + 12 + t * 330, width: 14 + t * 44 };
  });
  for (let k = 0; k < 48; k += 1) {
    const drawing = session.newDrawing(`B${String(k + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    // 0 points right, a quarter turn points at us, a half turn points left.
    const angle = (Math.PI * 2 * k) / 48 + 0.2;
    const side = Math.cos(angle);
    const toward = Math.sin(angle);
    const power = 0.5 + 0.5 * toward;
    // The beam is long: it only shows its end when it is turned nearly along our line of sight.
    const length = 4400 * Math.abs(side) + 60;
    const tilt = 0.03 + 0.07 * toward;
    const lit = (r, g, b, scale) => ({ r: Math.round(r * scale), g: Math.round(g * scale), b: Math.round(b * scale), a: 255 });
    // Behind the tower the beam is hidden; it fades out as it goes round and in as it returns.
    const strength = (0.4 + 0.6 * power) * (toward < 0 ? smooth(0.2, 0.55, Math.abs(side)) : 1);
    const wedge = (reach, widen, tone) => {
      const far = length * reach;
      const direction = side >= 0 ? 1 : -1;
      const spreadFar = 22 + far * 0.07 * widen + 260 * Math.max(0, toward) * (1 - Math.abs(side)) * widen;
      const tip = { x: LAMP.x + direction * far, y: LAMP.y + far * tilt };
      // The brighter cores thin to a point; the outer beam ends bluntly, far out of the picture.
      const nose = 0.35 + 3 * (1 - reach);
      const shape = [
        { x: LAMP.x, y: LAMP.y - 16 },
        { x: tip.x, y: tip.y - spreadFar },
        ...Array.from({ length: 7 }, (_, index) => {
          const a = -Math.PI / 2 + (Math.PI * (index + 1)) / 8;
          return { x: tip.x + direction * Math.cos(a) * spreadFar * nose, y: tip.y + Math.sin(a) * spreadFar };
        }),
        { x: tip.x, y: tip.y + spreadFar },
        { x: LAMP.x, y: LAMP.y + 16 },
        { x: LAMP.x, y: LAMP.y - 16 },
      ];
      solid(session, cel.paint, pen, tone, shape, 10);
    };
    if (strength > 0.02) {
      wedge(1, 1, lit(44, 78, 96, strength));
      wedge(0.8, 0.66, lit(74, 112, 124, strength));
      wedge(0.56, 0.36, lit(128, 160, 158, strength));
      wedge(0.3, 0.14, lit(206, 214, 186, strength));
    }
    // The lamp itself, and the flare as the beam crosses us.
    const flare = Math.pow(Math.max(0, toward), 6);
    solid(session, cel.paint, pen, lit(70, 84, 76, 0.4 + 0.6 * power), oval(LAMP.x, LAMP.y, 46 + flare * 230, 46 + flare * 230, 0, 40), 10);
    solid(session, cel.paint, pen, lit(132, 136, 100, 0.5 + 0.5 * power), oval(LAMP.x, LAMP.y, 30 + flare * 150, 30 + flare * 150, 0, 30), 8);
    solid(session, cel.paint, pen, lit(210, 196, 130, 0.7 + 0.3 * power), oval(LAMP.x, LAMP.y, 20 + flare * 84, 20 + flare * 84, 0, 30), 8);
    solid(session, cel.paint, pen, lit(255, 246, 204, 1), oval(LAMP.x, LAMP.y, 13 + flare * 38, 13 + flare * 38, 0, 24), 6);
    if (flare > 0.2) {
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
      ]) {
        const span = 780 * flare;
        const ray = limb([{ x: LAMP.x - dx * span, y: LAMP.y - dy * span * 0.5 }, { x: LAMP.x, y: LAMP.y }, { x: LAMP.x + dx * span, y: LAMP.y + dy * span * 0.5 }], [2, 14, 2]);
        solid(session, cel.paint, pen, lit(226, 218, 170, 1), ray, 4);
      }
    }
    // Where the beam lies over the water, the crests catch it.
    if (side < -0.12 && strength > 0.3) {
      const farX = LAMP.x - length;
      for (const mark of glints) {
        if (mark.x < farX || mark.x > lerp(960, 820, clamp((mark.y - 700) / 200))) continue;
        const along = (LAMP.x - mark.x) / length;
        if (wrap(mark.x * 0.37 + k * 0.31, 1) > 0.5 + 0.3 * along) continue;
        draw(
          session,
          cel.paint,
          sized(pen, 3 + mark.width * 0.06),
          lit(150, 176, 170, strength * (1 - along * 0.5)),
          pressed(lineTo(mark.x - mark.width / 2, mark.y, mark.x + mark.width / 2, mark.y, 4), 0.6),
        );
      }
    }
    for (let frame = k * 2; frame < frames; frame += 96) {
      session.setExposure(scene, beamPlane, frame, 2, drawing);
    }
  }

  // ---- The near headland: dark, with grass leaning in the wind on sixes.
  const nearPlane = addPlane(session, scene, "Headland", "overlay");
  const blades = seeded(61);
  const tufts = Array.from({ length: 80 }, () => ({ at: blades(), height: 40 + blades() * 90, lean: 0.2 + blades() * 0.5, start: blades() * Math.PI * 2 }));
  const slope = (x) => 892 + (x / 900) * 150 + Math.sin(x * 0.012) * 14;
  for (let k = 0; k < 4; k += 1) {
    const drawing = session.newDrawing(`H${k + 1}`);
    const cel = sheet(session, drawing);
    const ground = [];
    for (let x = -40; x <= 920; x += 40) ground.push({ x, y: slope(x) });
    solid(session, cel.paint, pen, dark, [...ground, { x: 920, y: 1120 }, { x: -40, y: 1120 }, { ...ground[0] }], 14);
    for (const tuft of tufts) {
      const x = tuft.at * 880 - 20;
      const root = { x, y: slope(x) + 8 };
      const sway = tuft.lean + 0.16 * Math.sin((Math.PI * 2 * k) / 4 + tuft.start);
      const blade = spline(
        [root, { x: root.x + tuft.height * 0.3 * sway, y: root.y - tuft.height * 0.6 }, { x: root.x + tuft.height * sway, y: root.y - tuft.height }],
        false,
        6,
      );
      draw(session, cel.ink, sized(brushPen, 7), dark, taper(blade, 0.1, 0.8, 0.1));
    }
    for (let frame = k * 6; frame < frames; frame += 24) {
      session.setExposure(scene, nearPlane, frame, 6, drawing);
    }
  }
  stage(session, scene, nearPlane, { depth: 0.75 });

  // The camera leans in toward the lamp and eases back, so the loop closes on itself.
  session.setKey(scene, { frame: 0, x: 960, y: 540, zoom: 1.03, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: 96, x: 988, y: 524, zoom: 1.08, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: frames - 1, x: 960, y: 540, zoom: 1.03, rotation: 0, ease: "inOutSine" });
  return finished(session);
}

/** The silhouette of a pine: a trunk and four tiers, standing on `(x, y)`. */
function pineShape(x, y, height, lean = 0) {
  const tiers = 4;
  const left = [{ x: x - height * 0.035, y }, { x: x - height * 0.035, y: y - height * 0.16 }];
  const right = [{ x: x + height * 0.035, y }, { x: x + height * 0.035, y: y - height * 0.16 }];
  for (let tier = 0; tier < tiers; tier += 1) {
    const base = y - height * (0.16 + (0.84 * tier) / tiers);
    const top = base - (height * 0.84) / tiers;
    const width = height * 0.25 * (1 - (tier / tiers) * 0.72);
    const shift = lean * (tier / tiers) * height;
    left.push({ x: x - width + shift, y: base + height * 0.03 }, { x: x - width * 0.36 + shift, y: top + height * 0.02 });
    right.push({ x: x + width + shift, y: base + height * 0.03 }, { x: x + width * 0.36 + shift, y: top + height * 0.02 });
  }
  const tip = { x: x + lean * height, y: y - height };
  return [...left, tip, ...right.reverse(), { ...left[0] }];
}

// ---------------------------------------------------------------------------------------------
// Evening hills: ten seconds on the multiplane

async function eveningHills() {
  const frames = 240;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Across the valley",
    title: "Evening hills",
    palette: "pastel-wash",
    paperId: 1,
    notes:
      "A finished ten-second film. The camera tracks across a valley at dusk and leans in; six ridges sit at six depths and slide past one another, a skein of geese crosses on twos and smoke stands up from a cabin chimney.",
  });
  const scene = session.film().scenes[0].id;
  paintFirst(session);
  const paper = color("#faf4e8");
  const peach = color("#f6c7a8");
  const rose = color("#e8a0a8");
  const lavender = color("#b9a6cf");
  const skyBlue = color("#a8c8e0");
  const butter = color("#f2df9e");
  const umber = color("#7a5c48");
  const charcoal = color("#3c3a38");
  // The valley's own shadow colour: the palette's lavender taken down toward night.
  const deep = color("#3d3152");
  const plum = mix(lavender, deep, 0.7);
  const skyTop = mix(lavender, skyBlue, 0.45);
  const skyLow = mix(butter, peach, 0.35);

  // ---- Behind everything, on the camera's own plane: the sky's colours again.
  const backPlane = firstPlane(session, scene, "Dusk");
  const backDrawing = session.newDrawing("Dusk");
  session.ensureChannel(backDrawing, "paint");
  session.fill({ drawing: backDrawing, channel: "paint" }, { x: 8, y: 2 }, skyTop, {
    ...FILL,
    style: { kind: "gradient", to: skyLow, angle: Math.PI / 2, extent: 620 },
  });
  session.setExposure(scene, backPlane, 0, frames, backDrawing);

  // ---- The sky: almost still under the camera. Sun, long clouds, the first stars.
  const skyPlane = addPlane(session, scene, "Sky", "background");
  const skyDrawing = session.newDrawing("Sky");
  session.ensureChannel(skyDrawing, "paint");
  session.fill({ drawing: skyDrawing, channel: "paint" }, { x: 8, y: 2 }, skyTop, {
    ...FILL,
    style: { kind: "gradient", to: skyLow, angle: Math.PI / 2, extent: 620 },
  });
  const skyCel = sheet(session, skyDrawing);
  const SUN = { x: 1130, y: 452 };
  solid(session, skyCel.paint, pen, mix(skyLow, paper, 0.3), oval(SUN.x, SUN.y, 150, 150, 0, 48), 14);
  solid(session, skyCel.paint, pen, mix(skyLow, paper, 0.6), oval(SUN.x, SUN.y, 104, 104, 0, 40), 12);
  solid(session, skyCel.paint, pen, color("#fffaf0"), oval(SUN.x, SUN.y, 62, 62, 0, 36), 10);
  for (const [cx, cy, w, tone] of [
    [420, 250, 520, mix(rose, lavender, 0.35)],
    [760, 330, 360, mix(rose, peach, 0.4)],
    [1480, 280, 460, mix(rose, lavender, 0.2)],
    [1700, 390, 300, mix(peach, rose, 0.3)],
    [980, 190, 300, mix(lavender, rose, 0.3)],
  ]) {
    solid(session, skyCel.paint, pen, tone, oval(cx, cy, w * 0.5, 13, 0, 40), 9);
    solid(session, skyCel.paint, pen, tone, oval(cx - w * 0.14, cy - 11, w * 0.22, 11, 0, 30), 9);
    solid(session, skyCel.paint, pen, tone, oval(cx + w * 0.17, cy - 8, w * 0.2, 10, 0, 30), 9);
    // The sun still reaches the underside.
    draw(session, skyCel.paint, sized(pen, 4), mix(butter, paper, 0.4), pressed(wobble(lineTo(cx - w * 0.34, cy + 10, cx + w * 0.3, cy + 11, 6), 1.5, 0.05, cx), 0.6));
  }
  const starSeed = seeded(3);
  for (let index = 0; index < 26; index += 1) {
    const x = starSeed() * 1920;
    const y = 40 + starSeed() * 170;
    draw(session, skyCel.paint, sized(pen, 2 + starSeed() * 2), mix(paper, skyTop, starSeed() * 0.5), pressed(lineTo(x, y, x + 0.6, y, 1), 0.6));
  }
  session.setExposure(scene, skyPlane, 0, frames, skyDrawing);
  stage(session, scene, skyPlane, { depth: 12 });

  /** A ridge line across the whole field and a little beyond. */
  const ridgeLine = (seed, level, swell, crag) => {
    const random = seeded(seed);
    const phases = [random() * 6, random() * 6, random() * 6, random() * 6];
    const top = [];
    for (let x = -60; x <= 1980; x += 20) {
      const rolling = Math.sin(x * 0.0032 + phases[0]) * 0.55 + Math.sin(x * 0.0071 + phases[1]) * 0.3 + Math.sin(x * 0.015 + phases[2]) * 0.15;
      const peaks = Math.abs(Math.sin(x * 0.0052 + phases[3])) * 2 - 1;
      top.push({ x, y: level - swell * lerp(rolling, peaks, crag) + (random() - 0.5) * crag * 12 });
    }
    return top;
  };
  const heightOn = (line, x) => {
    const index = clamp(Math.floor((x + 60) / 20), 0, line.length - 2);
    const t = clamp((x - line[index].x) / 20);
    return lerp(line[index].y, line[index + 1].y, t);
  };
  /** Paint one ridge on its own plane: the hill, haze gathering at its foot, trees on its crest. */
  const ridge = (name, { seed, level, swell, crag, tone, depth, haze, pines = [], hazeTone = paper }) => {
    const plane = addPlane(session, scene, name, "background");
    const drawing = session.newDrawing(name);
    const cel = sheet(session, drawing);
    const line = ridgeLine(seed, level, swell, crag);
    solid(session, cel.paint, pen, tone, [...line, { x: 1980, y: 1120 }, { x: -60, y: 1120 }, { ...line[0] }], 14);
    for (const [at, height, lean] of pines) {
      solid(session, cel.paint, pen, tone, pineShape(at, heightOn(line, at) + height * 0.08, height, lean ?? 0), Math.max(3, height * 0.05));
    }
    // Dry strokes along the slopes, a shade darker, so the hill is not a cut-out.
    const grain = seeded(seed + 100);
    for (let index = 0; index < 22; index += 1) {
      const x = grain() * 1900;
      const y = heightOn(line, x) + 30 + grain() * 120;
      const reach = 80 + grain() * 160;
      draw(
        session,
        cel.paint,
        thinned(sized(chalk, 26 + grain() * 18), 0.16),
        mix(tone, deep, 0.45),
        taper(wobble(lineTo(x - reach, y + reach * 0.16, x + reach, y - reach * 0.1, 10), 5, 0.06, index), 0.2, 0.7),
        10,
      );
    }
    // Haze lies in the valley in front of each ridge.
    for (let row = 0; row < haze; row += 1) {
      const y = level + swell * 0.9 + 70 + row * 46;
      draw(
        session,
        cel.paint,
        thinned(sized(airbrush, 190), 0.13),
        hazeTone,
        pressed(wobble(lineTo(-80, y, 2000, y + 10, 14), 12, 0.02, row * 2.2 + seed), 0.6),
        14,
      );
    }
    session.setExposure(scene, plane, 0, frames, drawing);
    stage(session, scene, plane, { depth });
    return { plane, line, cel };
  };

  ridge("Far peaks", { seed: 4, level: 470, swell: 70, crag: 0.75, tone: mix(mix(rose, lavender, 0.4), paper, 0.25), depth: 6, haze: 3, hazeTone: mix(skyLow, paper, 0.4) });
  ridge("Mountains", { seed: 9, level: 540, swell: 56, crag: 0.5, tone: mix(rose, lavender, 0.72), depth: 4, haze: 3, hazeTone: mix(peach, paper, 0.5) });

  // ---- Geese, between the mountains and the hills, on twos.
  const geesePlane = addPlane(session, scene, "Geese", "character");
  const gooseTone = mix(deep, charcoal, 0.3);
  const skein = [
    [0, 0],
    [-44, 22],
    [-40, -26],
    [-90, 42],
    [-84, -50],
    [-138, 66],
    [-130, -72],
  ];
  // A saved film holds about 120 full drawings, so the geese take 96 of them: they come in
  // from the left a second after the film starts and are gone a second before it ends.
  const GEESE = 96;
  const geeseStart = 24;
  for (let k = 0; k < GEESE; k += 1) {
    const drawing = session.newDrawing(`G${String(k + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    const t = k / (GEESE - 1);
    const lead = { x: 40 + 1960 * t, y: 350 - 90 * Math.sin(t * Math.PI * 0.85) + 8 * Math.sin(t * 9) };
    skein.forEach(([dx, dy], index) => {
      const x = lead.x + dx + 5 * Math.sin(k * 0.21 + index * 1.7);
      const y = lead.y + dy + 4 * Math.sin(k * 0.33 + index);
      // Eight drawings to a wingbeat; each bird a little out of step with the one ahead.
      const beat = Math.sin((Math.PI * 2 * (k + index * 2.6)) / 8);
      const span = 21 - 3 * Math.abs(beat);
      const tipY = -13 * beat;
      const wings = spline(
        [
          { x: x - span, y: y + tipY },
          { x: x - span * 0.5, y: y + tipY * 0.35 - 4 },
          { x, y },
          { x: x + span * 0.5, y: y + tipY * 0.35 - 4 },
          { x: x + span, y: y + tipY },
        ],
        false,
        5,
      );
      draw(session, cel.ink, sized(brushPen, 5), gooseTone, taper(wings, 0.3, 0.85));
      draw(session, cel.ink, sized(pen, 3.2), gooseTone, pressed(lineTo(x - 5, y + 1, x + 9, y - 1, 2), 0.6));
    });
    session.setExposure(scene, geesePlane, geeseStart + k * 2, 2, drawing);
  }
  stage(session, scene, geesePlane, { depth: 3.2 });

  ridge("Hills", {
    seed: 14,
    level: 632,
    swell: 44,
    crag: 0.2,
    tone: mix(lavender, deep, 0.26),
    depth: 2.6,
    haze: 3,
    hazeTone: mix(rose, paper, 0.55),
    pines: [
      [180, 44],
      [214, 58],
      [252, 40],
      [760, 50],
      [800, 62],
      [1380, 46],
      [1420, 60],
      [1462, 42],
      [1760, 52],
    ],
  });
  const valley = ridge("Valley side", {
    seed: 22,
    level: 742,
    swell: 46,
    crag: 0.12,
    tone: mix(lavender, deep, 0.5),
    depth: 1.7,
    haze: 2,
    hazeTone: mix(lavender, paper, 0.5),
    pines: [
      [90, 86],
      [150, 110],
      [210, 80],
      [560, 96],
      [620, 120],
      [690, 84],
      [1480, 100],
      [1540, 128],
      [1610, 92],
      [1680, 112],
      [1860, 90],
    ],
  });

  // The cabin on the valley side, one window lit.
  const cabinX = 1060;
  const cabinY = heightOn(valley.line, cabinX) + 14;
  const cabin = valley.cel;
  solid(session, cabin.paint, pen, mix(plum, deep, 0.5), box(cabinX - 44, cabinY - 44, cabinX + 44, cabinY), 6);
  solid(session, cabin.paint, pen, mix(deep, charcoal, 0.3), [{ x: cabinX - 56, y: cabinY - 42 }, { x: cabinX - 26, y: cabinY - 78 }, { x: cabinX + 26, y: cabinY - 78 }, { x: cabinX + 56, y: cabinY - 42 }, { x: cabinX - 56, y: cabinY - 42 }], 6);
  solid(session, cabin.paint, pen, mix(deep, charcoal, 0.3), box(cabinX + 18, cabinY - 96, cabinX + 32, cabinY - 70), 5);
  solid(session, cabin.paint, pen, butter, box(cabinX - 24, cabinY - 32, cabinX - 2, cabinY - 12), 4);
  solid(session, cabin.paint, pen, mix(butter, peach, 0.5), box(cabinX + 12, cabinY - 30, cabinX + 26, cabinY), 4);
  const CHIMNEY = { x: cabinX + 25, y: cabinY - 100 };

  // ---- Smoke: eight drawings on threes, each puff rising into the place of the one above.
  const smokePlane = addPlane(session, scene, "Smoke", "character", 0.9);
  for (let k = 0; k < 8; k += 1) {
    const drawing = session.newDrawing(`S${k + 1}`);
    const cel = sheet(session, drawing);
    for (let puff = 0; puff < 6; puff += 1) {
      const life = (puff + k / 8) / 6;
      const x = CHIMNEY.x + 70 * Math.pow(life, 1.5) + 9 * Math.sin(life * 7 + puff);
      const y = CHIMNEY.y - 190 * life;
      const size = 9 + 30 * life;
      const fade = 1 - life;
      glow(session, cel.paint, thinned(sized(airbrush, size * 1.5), 0.1 + 0.3 * fade), mix(paper, peach, 0.25), x, y, size, size * 0.85, 2);
    }
    for (let frame = k * 3; frame < frames; frame += 24) {
      session.setExposure(scene, smokePlane, frame, 3, drawing);
    }
  }
  stage(session, scene, smokePlane, { depth: 1.7 });

  ridge("Near hill", {
    seed: 31,
    level: 900,
    swell: 60,
    crag: 0.05,
    tone: mix(lavender, deep, 0.8),
    depth: 1,
    haze: 0,
    pines: [
      [60, 210],
      [170, 150],
      [1500, 170],
      [1600, 240],
      [1720, 190],
      [1840, 150],
      [1250, 120],
    ],
  });

  // ---- Nearest of all: a bough and the grass at our feet, moving in the air on sixes.
  const nearPlane = addPlane(session, scene, "Grass", "overlay");
  const nearTone = mix(deep, charcoal, 0.45);
  const bladeSeed = seeded(8);
  const bladeList = Array.from({ length: 90 }, () => ({ at: bladeSeed(), height: 50 + bladeSeed() * 110, lean: -0.25 + bladeSeed() * 0.5, start: bladeSeed() * 6 }));
  for (let k = 0; k < 4; k += 1) {
    const drawing = session.newDrawing(`N${k + 1}`);
    const cel = sheet(session, drawing);
    const floorLine = [];
    for (let x = -60; x <= 1980; x += 60) floorLine.push({ x, y: 1012 + Math.sin(x * 0.004 + 1) * 22 });
    solid(session, cel.paint, pen, nearTone, [...floorLine, { x: 1980, y: 1120 }, { x: -60, y: 1120 }, { ...floorLine[0] }], 14);
    for (const blade of bladeList) {
      const x = blade.at * 1960 - 20;
      const root = { x, y: 1016 + Math.sin(x * 0.004 + 1) * 22 };
      const sway = blade.lean + 0.14 * Math.sin((Math.PI * 2 * k) / 4 + blade.start);
      const shape = spline(
        [root, { x: root.x + blade.height * 0.3 * sway, y: root.y - blade.height * 0.6 }, { x: root.x + blade.height * sway, y: root.y - blade.height }],
        false,
        6,
      );
      draw(session, cel.ink, sized(brushPen, 7), nearTone, taper(shape, 0.1, 0.8, 0.1));
    }
    // A tall pine at the left edge, close enough that only half of it is in the picture.
    const lean = 0.004 * Math.sin((Math.PI * 2 * k) / 4);
    solid(session, cel.paint, pen, nearTone, pineShape(20, 1090, 1010, lean), 12);
    for (let frame = k * 6; frame < frames; frame += 24) {
      session.setExposure(scene, nearPlane, frame, 6, drawing);
    }
  }
  stage(session, scene, nearPlane, { depth: 0.85 });

  // The camera tracks right across the valley, rises a little and leans in.
  session.setKey(scene, { frame: 0, x: 874, y: 556, zoom: 1.12, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: frames - 1, x: 1114, y: 514, zoom: 1.25, rotation: 0, ease: "inOutSine" });
  return finished(session);
}

// NEWFILMS

const films = [
  ["paper-boat", "Paper boat", paperBoat],
  ["kite", "Kite", kite],
  ["bouncing-ball", "Bouncing ball", bouncingBall],
  ["walk-cycle", "Walk cycle", walkCycle],
  ["lighthouse", "Lighthouse", lighthouse],
  ["evening-hills", "Evening hills", eveningHills],
];

// `node make-films.mjs kite` rebuilds one film; with no names, all of them.
const wanted = process.argv.slice(2);

const outDir = join(libraryDir, "films");
await mkdir(outDir, { recursive: true });

for (const [slug, label, build] of films) {
  if (wanted.length > 0 && !wanted.includes(slug)) continue;
  const session = await build();
  const issues = session.validate().filter((issue) => issue.severity === "error");
  if (issues.length > 0) {
    throw new Error(`${label} is not valid: ${issues.map((i) => i.message).join("; ")}`);
  }
  const bytes = session.save();
  // A film is only finished if it opens again whole: the reader leaves out what it cannot hold.
  const reader = new engine.WasmSession(24, 1, 1920, 1080, 1);
  const warnings = reader.openProject(bytes);
  reader.free();
  if (warnings.length > 0) {
    throw new Error(`${label} does not open again whole: ${warnings.slice(0, 3).join("; ")}`);
  }
  await writeFile(join(outDir, `${slug}.pegbar`), bytes);
  const film = session.film();
  const sceneFrames = film.scenes.reduce((sum, scene) => sum + scene.length, 0);
  console.log(
    `wrote films/${slug}.pegbar (${film.drawings.length} drawings, ` +
      `${film.scenes.length} scene(s), ${sceneFrames} frames, ${bytes.length} bytes)`,
  );
  session.free();
}
