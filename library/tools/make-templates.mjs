#!/usr/bin/env node
/**
 * Build the three starter films.
 *
 *   ./scripts/build-wasm.sh
 *   node library/tools/make-templates.mjs
 *
 * Each template is made the way the application makes a film: a WasmSession is created, the
 * palette is set, drawings are drawn with the library's own brushes through strokeBegin /
 * strokeExtend / strokeEnd, exposures are put on the sheet, and the project is saved with
 * `session.save()`. The output is a real `.pegbar` project, not a hand-written JSON file.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadEngine, libraryDir, readLibraryJson } from "./engine.mjs";
import {
  color,
  dashed,
  editFilm,
  ellipse,
  fillAll,
  line,
  loadBrush,
  press,
  stroke,
  targetFor,
  wobble,
} from "./draw.mjs";

const FIELD_W = 1920;
const FIELD_H = 1080;
const TEMPLATE_TIME = 1767225600; // 2026-01-01, so rebuilding gives the same dates

const { WasmSession } = await loadEngine();

const pen = await loadBrush("technical-pen");
const pencil = await loadBrush("hard-pencil");
const roughing = await loadBrush("non-photo-blue");
const brushPen = await loadBrush("brush-pen");

async function baseFilm({
  fps,
  frames,
  sceneName,
  title,
  palette,
  paperId,
  notes,
}) {
  const session = new WasmSession(fps, 1, FIELD_W, FIELD_H, frames);
  const paletteData = await readLibraryJson(`palettes/${palette}.json`);
  session.setPalette(paletteData);
  editFilm(session, (film) => {
    film.meta.title = title;
    film.meta.author = "Pegbar";
    film.meta.createdUnix = TEMPLATE_TIME;
    film.meta.modifiedUnix = TEMPLATE_TIME;
    film.meta.notes = notes;
    film.paper = paperId;
    film.scenes[0].name = sceneName;
    film.settings.loopPlayback = true;
    film.settings.simulatePressure = true;
    film.settings.activeChannel = "pencil";
    film.settings.activeBrush = 1;
  });
  return session;
}

function addGuides(session, scene, name, opacity = 0.6) {
  const id = session.addPlane(scene, name, 0);
  editFilm(session, (film) => {
    const plane = film.scenes[0].planes.find((p) => p.id === id);
    plane.kind = "background";
    plane.opacity = opacity;
    plane.name = name;
  });
  return id;
}

function setPlaneArt(session, scene, planeId, name) {
  editFilm(session, (film) => {
    const plane = film.scenes[0].planes.find((p) => p.id === planeId);
    plane.name = name;
    plane.kind = "character";
    film.settings.activePlane = planeId;
  });
}

// ---------------------------------------------------------------------------------------------
// The bouncing-ball practice sheet

async function bouncingBall() {
  const frames = 24;
  const session = await baseFilm({
    fps: 12,
    frames,
    sceneName: "Bouncing ball",
    title: "Bouncing ball practice sheet",
    palette: "pencil-test",
    paperId: 1,
    notes:
      "One ball per sheet, on twos. The dashed line is the path; the circles are where the ball sits. Keep the contact on the ground line.",
  });
  const scene = session.film().scenes[0].id;
  const ballPlane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, scene, ballPlane, "Ball");
  const guidePlane = addGuides(session, scene, "Guides", 0.7);

  // The path: three bounces with less height each time.
  const bounces = [
    { p0: { x: 280, y: 840 }, p1: { x: 600, y: -240 }, p2: { x: 920, y: 840 }, at: [0, 0.2, 0.4, 0.6, 0.8, 1] },
    { p0: { x: 920, y: 840 }, p1: { x: 1120, y: 40 }, p2: { x: 1320, y: 840 }, at: [0, 0.5, 1] },
    { p0: { x: 1320, y: 840 }, p1: { x: 1460, y: 400 }, p2: { x: 1600, y: 840 }, at: [0, 0.5, 1] },
  ];

  const positions = [];
  const guideDrawing = session.newDrawing("Guides");
  const guideTarget = targetFor(session, guideDrawing, "ink");
  const guideInk = color("#8a9aa6");
  const construction = color("#7fb8d9");

  for (const bounce of bounces) {
    const points = quadraticPoints(bounce);
    dashed(session, guideTarget, pen, guideInk, points, 12, 10);
    for (const t of bounce.at) {
      positions.push(pointOnQuadratic(bounce, t));
    }
  }

  // Ground and its hatching.
  stroke(session, guideTarget, pen, guideInk, line(180, 850, 1740, 850, 3));
  for (let x = 200; x <= 1720; x += 60) {
    stroke(session, guideTarget, pen, guideInk, line(x, 850, x - 18, 874, 3));
  }

  // Where each ball sits, with a centre cross so it is easy to line up.
  for (const position of positions) {
    const contact = Math.abs(position.y - 840) < 0.5;
    const rx = contact ? 34 : 24;
    const ry = contact ? 22 : 24;
    stroke(session, guideTarget, roughing, construction, ellipse(position.x, position.y, rx, ry, 0, Math.PI * 2, 64));
    stroke(session, guideTarget, pen, construction, line(position.x - 9, position.y, position.x + 9, position.y, 2));
    stroke(session, guideTarget, pen, construction, line(position.x, position.y - 9, position.x, position.y + 9, 2));
    stroke(session, guideTarget, pen, guideInk, line(position.x, 850, position.x, 878, 2));
  }

  session.setExposure(scene, guidePlane, 0, frames, guideDrawing);

  // Twelve sheets, each held for two frames.
  const drawings = [];
  for (let index = 0; index < 12; index += 1) {
    drawings.push(session.newDrawing(`A${index + 1}`));
  }
  const firstTarget = targetFor(session, drawings[0], "pencil");
  const start = positions[0];
  stroke(
    session,
    firstTarget,
    roughing,
    construction,
    ellipse(start.x, start.y, 44, 28, 0, Math.PI * 2, 80),
  );
  stroke(
    session,
    firstTarget,
    roughing,
    construction,
    line(start.x - 16, start.y, start.x + 16, start.y, 3),
  );
  stroke(
    session,
    firstTarget,
    roughing,
    construction,
    line(start.x, start.y - 12, start.x, start.y + 12, 3),
  );

  for (let index = 0; index < drawings.length; index += 1) {
    session.setExposure(scene, ballPlane, index * 2, 2, drawings[index]);
  }

  editFilm(session, (film) => {
    film.settings.onion.before = 2;
    film.settings.onion.after = 1;
    film.settings.onion.opacity = 0.35;
  });
  return session;
}

function quadraticPoints({ p0, p1, p2 }) {
  const points = [];
  for (let index = 0; index <= 64; index += 1) {
    const t = index / 64;
    const u = 1 - t;
    points.push({
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    });
  }
  return points;
}

function pointOnQuadratic({ p0, p1, p2 }, t) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

// ---------------------------------------------------------------------------------------------
// The walk-cycle sheet

async function walkCycle() {
  const frames = 16;
  const session = await baseFilm({
    fps: 12,
    frames,
    sceneName: "Walk cycle",
    title: "Walk cycle sheet",
    palette: "pencil-test",
    paperId: 1,
    notes:
      "Eight drawings on twos. The pale figure on W1 is a construction hint; draw the walk on the eight sheets and flip them with the light table on.",
  });
  const scene = session.film().scenes[0].id;
  const walkPlane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, scene, walkPlane, "Walk");
  const groundPlane = addGuides(session, scene, "Ground", 0.65);

  const guideDrawing = session.newDrawing("Ground");
  const ground = targetFor(session, guideDrawing, "ink");
  const guideInk = color("#8a8178");
  const construction = color("#7fb8d9");

  stroke(session, ground, pen, guideInk, line(180, 860, 1740, 860, 3));
  for (let x = 200; x <= 1720; x += 60) {
    stroke(session, ground, pen, guideInk, line(x, 860, x - 18, 884, 3));
  }
  // Centre line, head height and hip height.
  dashed(session, ground, pen, construction, line(960, 220, 960, 840, 4), 10, 9);
  dashed(session, ground, pen, construction, line(700, 250, 1220, 250, 4), 8, 9);
  dashed(session, ground, pen, construction, line(780, 620, 1140, 620, 4), 8, 9);

  // A construction figure to start from.
  const hint = targetFor(session, guideDrawing, "pencil");
  const blue = color("#8dbfe0");
  stroke(session, hint, roughing, blue, ellipse(960, 340, 58, 62, 0, Math.PI * 2, 80));
  stroke(session, hint, roughing, blue, line(960, 402, 960, 620, 4));
  stroke(session, hint, roughing, blue, line(880, 450, 1040, 450, 4));
  stroke(session, hint, roughing, blue, line(900, 620, 1020, 620, 4));
  stroke(session, hint, roughing, blue, line(880, 450, 830, 570, 4));
  stroke(session, hint, roughing, blue, line(1040, 450, 1090, 560, 4));
  stroke(session, hint, roughing, blue, line(920, 620, 875, 840, 4));
  stroke(session, hint, roughing, blue, line(1000, 620, 1045, 840, 4));
  stroke(session, hint, roughing, blue, line(875, 840, 835, 850, 4));
  stroke(session, hint, roughing, blue, line(1045, 840, 1085, 850, 4));

  session.setExposure(scene, groundPlane, 0, frames, guideDrawing);

  const drawings = [];
  for (let index = 0; index < 8; index += 1) {
    drawings.push(session.newDrawing(`W${index + 1}`));
  }
  for (let index = 0; index < drawings.length; index += 1) {
    session.setExposure(scene, walkPlane, index * 2, 2, drawings[index]);
  }

  editFilm(session, (film) => {
    film.settings.onion.before = 2;
    film.settings.onion.after = 1;
    film.settings.onion.opacity = 0.4;
  });
  return session;
}

// ---------------------------------------------------------------------------------------------
// The title card

function titleGroups() {
  const top = 400;
  const cap = 250;
  const bottom = top + cap;
  const mid = top + cap * 0.5;
  const width = 148;
  const gap = 34;
  const word = "PEGBAR";
  const wordWidth = word.length * width + (word.length - 1) * gap;
  let x = (FIELD_W - wordWidth) / 2;
  const groups = [];
  // Each group is one write-on step, and each step is a list of strokes, each stroke a list of
  // points. Two steps per letter keeps the reveal to twelve sheets.
  const join = (...runs) => [].concat(...runs);

  for (const letter of word) {
    const w = width;
    const at = x;
    if (letter === "P") {
      groups.push([line(at, top, at, bottom, 4)]);
      groups.push([
        join(
          line(at, top, at + w * 0.7, top, 4),
          line(at + w * 0.7, top, at + w * 0.7, mid - 12, 4),
          line(at + w * 0.7, mid - 12, at, mid - 12, 4),
        ),
      ]);
    } else if (letter === "E") {
      groups.push([
        line(at, top, at, bottom, 4),
        line(at, top, at + w * 0.8, top, 4),
      ]);
      groups.push([
        line(at, mid, at + w * 0.66, mid, 4),
        line(at, bottom, at + w * 0.82, bottom, 4),
      ]);
    } else if (letter === "G") {
      groups.push([
        line(at + w * 0.84, top, at, top, 4),
        line(at, top, at, bottom, 4),
      ]);
      groups.push([
        line(at, bottom, at + w * 0.86, bottom, 4),
        line(at + w * 0.86, bottom, at + w * 0.86, mid + 20, 4),
        line(at + w * 0.86, mid + 20, at + w * 0.42, mid + 20, 4),
      ]);
    } else if (letter === "B") {
      groups.push([
        line(at, top, at, bottom, 4),
        join(
          line(at, top, at + w * 0.68, top, 4),
          line(at + w * 0.68, top, at + w * 0.68, mid - 10, 4),
          line(at + w * 0.68, mid - 10, at, mid - 10, 4),
        ),
      ]);
      groups.push([
        join(
          line(at, mid - 10, at + w * 0.76, mid - 10, 4),
          line(at + w * 0.76, mid - 10, at + w * 0.76, bottom, 4),
          line(at + w * 0.76, bottom, at, bottom, 4),
        ),
      ]);
    } else if (letter === "A") {
      groups.push([
        line(at + w * 0.08, bottom, at + w * 0.5, top, 4),
        line(at + w * 0.5, top, at + w * 0.92, bottom, 4),
      ]);
      groups.push([line(at + w * 0.24, mid + 26, at + w * 0.76, mid + 26, 4)]);
    } else if (letter === "R") {
      groups.push([
        line(at, top, at, bottom, 4),
        join(
          line(at, top, at + w * 0.68, top, 4),
          line(at + w * 0.68, top, at + w * 0.68, mid - 10, 4),
          line(at + w * 0.68, mid - 10, at, mid - 10, 4),
        ),
      ]);
      groups.push([line(at + w * 0.48, mid - 10, at + w * 0.96, bottom, 4)]);
    }
    x += width + gap;
  }
  return groups;
}

async function titleCard() {
  const frames = 48;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Title card",
    title: "Title card",
    palette: "ink-and-wash",
    paperId: 1,
    notes:
      "A title that writes itself on over two seconds. Replace the letters by drawing on the T sheets; each sheet is held for four frames.",
  });
  const scene = session.film().scenes[0].id;
  const titlePlane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, scene, titlePlane, "Title");
  const cardPlane = addGuides(session, scene, "Card", 1.0);

  const card = session.newDrawing("Card");
  session.ensureChannel(card, "paint");
  fillAll(session, card, "paint", color("#f1e7d4"));
  const cardInk = targetFor(session, card, "ink");
  const rule = color("#6b4f3a");
  const outer = [
    ...line(56, 56, 1864, 56, 4),
    ...line(1864, 56, 1864, 1024, 4),
    ...line(1864, 1024, 56, 1024, 4),
    ...line(56, 1024, 56, 56, 4),
  ];
  const inner = [
    ...line(84, 84, 1836, 84, 4),
    ...line(1836, 84, 1836, 996, 4),
    ...line(1836, 996, 84, 996, 4),
    ...line(84, 996, 84, 84, 4),
  ];
  stroke(session, cardInk, pen, rule, outer);
  stroke(session, cardInk, pen, rule, inner);
  stroke(session, cardInk, pen, rule, line(470, 746, 1450, 746, 4));
  const diamond = [
    { x: 960, y: 730 },
    { x: 976, y: 746 },
    { x: 960, y: 762 },
    { x: 944, y: 746 },
    { x: 960, y: 730 },
  ];
  stroke(session, cardInk, pen, rule, diamond);

  session.setExposure(scene, cardPlane, 0, frames, card);

  const groups = titleGroups();
  const ink = color("#211b17");
  const drawings = [];
  for (let index = 0; index < 12; index += 1) {
    drawings.push(session.newDrawing(`T${String(index + 1).padStart(2, "0")}`));
  }
  for (let index = 0; index < drawings.length; index += 1) {
    const target = targetFor(session, drawings[index], "ink");
    for (let group = 0; group <= index && group < groups.length; group += 1) {
      for (const points of groups[group]) {
        const shaped = wobble(
          press(points, (t) => 0.62 + Math.sin(t * Math.PI) * 0.28),
          1.3,
          0.045,
          group * 2.1 + index * 0.3,
        );
        stroke(session, target, brushPen, ink, shaped);
      }
    }
    if (index === drawings.length - 1) {
      // A small swash under the finished word.
      const swash = wobble(
        press(line(460, 792, 1460, 792, 4), (t) => 0.45 + Math.sin(t * Math.PI) * 0.4),
        1.4,
        0.05,
        12,
      );
      stroke(session, target, brushPen, ink, swash);
    }
  }
  for (let index = 0; index < drawings.length; index += 1) {
    session.setExposure(scene, titlePlane, index * 4, 4, drawings[index]);
  }

  // A slow push-in, so the card breathes without moving the lettering.
  session.setKey(scene, {
    frame: 0,
    x: FIELD_W / 2,
    y: FIELD_H / 2,
    zoom: 1.0,
    rotation: 0,
    ease: "inOutSine",
  });
  session.setKey(scene, {
    frame: frames - 1,
    x: FIELD_W / 2,
    y: FIELD_H / 2,
    zoom: 1.03,
    rotation: 0,
    ease: "inOutSine",
  });
  return session;
}

// ---------------------------------------------------------------------------------------------

const templates = [
  ["bouncing-ball", "Bouncing ball practice sheet", bouncingBall],
  ["walk-cycle", "Walk cycle sheet", walkCycle],
  ["title-card", "Title card", titleCard],
];

const outDir = join(libraryDir, "templates");
await mkdir(outDir, { recursive: true });

for (const [slug, label, build] of templates) {
  const session = await build();
  const issues = session.validate().filter((issue) => issue.severity === "error");
  if (issues.length > 0) {
    throw new Error(`${label} is not valid: ${issues.map((i) => i.message).join("; ")}`);
  }
  const bytes = session.save();
  await writeFile(join(outDir, `${slug}.pegbar`), bytes);
  const film = session.film();
  console.log(
    `wrote templates/${slug}.pegbar (${film.drawings.length} drawings, ${film.scenes[0].length} frames, ${bytes.length} bytes)`,
  );
}
