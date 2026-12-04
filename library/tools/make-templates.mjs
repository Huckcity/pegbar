#!/usr/bin/env node
/**
 * Build the library's templates.
 *
 *   ./scripts/build-wasm.sh
 *   node library/tools/make-templates.mjs
 *
 * Each template is made the way the application makes a film: a WasmSession is created, the
 * palette is set, drawings are made, exposures are put on the sheet, camera keys and dialogue
 * cues are placed, and the project is saved with `session.save()`. The output is a real
 * `.pegbar` project, not a hand-written JSON file.
 *
 * The M2 templates carry finished artwork. The M3 templates are starting points: their drawing
 * planes are blank, their construction is on a reference plane (shown in the light table and
 * never in an export), and the timing is already keyed.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadEngine, libraryDir } from "./engine.mjs";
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
import {
  FIELD_H,
  FIELD_W,
  addGuides,
  addReference,
  baseFilm,
  blankDrawings,
  crossRuns,
  exposeHolds,
  exposeOnTwos,
  guideDrawing,
  letterGroups,
  rectRuns,
  setPlaneArt,
  useEngine,
} from "./filmkit.mjs";

const engine = await loadEngine();
useEngine(engine);

const pen = await loadBrush("technical-pen");
const pencil = await loadBrush("hard-pencil");
const roughing = await loadBrush("non-photo-blue");
const brushPen = await loadBrush("brush-pen");

/** Draw a list of point runs with one brush. */
function runs(session, target, brush, ink, points) {
  for (const run of points) stroke(session, target, brush, ink, run);
}

/** Set the onion-skin defaults the M3 templates open with. */
function lightTable(session, before = 1, after = 1) {
  editFilm(session, (film) => {
    film.settings.onion.before = before;
    film.settings.onion.after = after;
    film.settings.onion.opacity = 0.35;
  });
}

// ---------------------------------------------------------------------------------------------
// The M2 practice sheets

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

  const groups = letterGroups("PEGBAR", { top: 400, cap: 250, width: 148, gap: 34 });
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
// The M3 starting points

const CONSTRUCTION = "#7fb8d9";
const CONSTRUCTION_SOFT = "#a9c8db";
const GUIDE = "#9aa6ae";

async function logoSting() {
  const frames = 360;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Logo sting",
    title: "Logo sting",
    palette: "ink-and-wash",
    paperId: 1,
    notes:
      "Fifteen seconds at 24 fps. The drawing is one plane of six blank sheets, each held sixty frames: draw the mark a stage at a time and it assembles as the film plays. The construction (bar, peg holes, pencil and wordmark) is a reference plane, so it shows in the light table and never in an export. The slow push-in is keyed; replace it or add your own camera keys.",
  });
  const scene = session.film().scenes[0].id;
  const plane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, scene, plane, "Logo");
  const drawings = blankDrawings(session, 6, "L");
  exposeHolds(session, scene, plane, drawings, 60);
  lightTable(session);

  const reference = addReference(session, scene, "Construction");
  guideDrawing(session, scene, reference, "Construction", (drawing) => {
    const target = targetFor(session, drawing, "ink");
    const ink = color(GUIDE);
    const construction = color(CONSTRUCTION);
    const soft = color(CONSTRUCTION_SOFT);

    // Field, centre line and thirds.
    dashed(session, target, pen, ink, rectRuns(80, 60, 1760, 960).flat(), 18, 12);
    dashed(session, target, pen, soft, line(960, 96, 960, 984, 4), 14, 12);
    dashed(session, target, pen, soft, line(80, 540, 1840, 540, 4), 18, 16);

    // The bar, with its three peg holes.
    runs(session, target, pen, construction, rectRuns(660, 600, 600, 100));
    for (const x of [810, 960, 1110]) {
      stroke(session, target, pen, construction, ellipse(x, 650, 34, 34, 0, Math.PI * 2, 72));
      runs(session, target, pen, soft, crossRuns(x, 650, 14));
    }

    // The pencil that drops into the centre hole.
    runs(session, target, pen, construction, rectRuns(930, 230, 60, 330));
    stroke(session, target, pen, construction, [
      ...line(930, 560, 960, 640, 4),
      ...line(960, 640, 990, 560, 4),
      ...line(990, 560, 930, 560, 4),
    ]);
    runs(session, target, pen, construction, rectRuns(930, 196, 60, 34));
    dashed(session, target, pen, soft, line(960, 96, 960, 190, 4), 10, 9);
    runs(session, target, pen, soft, crossRuns(960, 650, 18));

    // The wordmark's cap and baseline, with faint letter guides.
    dashed(session, target, pen, ink, line(620, 760, 1300, 760, 4), 16, 12);
    dashed(session, target, pen, ink, line(620, 900, 1300, 900, 4), 16, 12);
    dashed(session, target, pen, soft, line(620, 900, 620, 760, 4), 10, 9);
    dashed(session, target, pen, soft, line(1300, 900, 1300, 760, 4), 10, 9);
    const ghost = letterGroups("PEGBAR", { top: 760, cap: 140, width: 88, gap: 20 });
    for (const group of ghost) {
      for (const points of group) stroke(session, target, roughing, soft, points);
    }

    // Assembly arrows: the bar slides in, the pencil drops, the word writes on.
    for (const points of [
      [line(560, 650, 640, 650, 4)],
      [line(960, 150, 960, 186, 4)],
      [line(1320, 650, 1420, 650, 4)],
    ]) {
      runs(session, target, pen, construction, points);
    }
    runs(session, target, pen, construction, [
      [...line(560, 650, 584, 638, 4), ...line(560, 650, 584, 662, 4)],
      [...line(960, 150, 948, 174, 4), ...line(960, 150, 972, 174, 4)],
      [...line(1420, 650, 1396, 638, 4), ...line(1420, 650, 1396, 662, 4)],
    ]);
  });

  // A slow push-in across the whole sting.
  session.setKey(scene, { frame: 0, x: 960, y: 540, zoom: 1.0, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: 120, x: 960, y: 540, zoom: 1.02, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: frames - 1, x: 960, y: 540, zoom: 1.06, rotation: 0, ease: "inOutSine" });
  return session;
}

async function birthdayCard() {
  const session = await baseFilm({
    fps: 24,
    frames: 120,
    sceneName: "Cover",
    title: "Birthday card",
    palette: "pastel-wash",
    paperId: 1,
    notes:
      "Two scenes of five seconds each at 24 fps. The cover opens onto the inside: draw the front on the cover's blank sheet and the message on the inside's. Both scenes carry the fold and the frame on a reference plane, so the guide shows in the light table and never in an export. Each scene has its own slow push; key a camera move between them if you want the card to swing open on screen.",
  });
  const coverScene = session.film().scenes[0].id;
  const coverPlane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, coverScene, coverPlane, "Cover art");
  const coverDrawing = session.newDrawing("C01");
  session.setExposure(coverScene, coverPlane, 0, 120, coverDrawing);

  const coverReference = addReference(session, coverScene, "Fold and frame");
  guideDrawing(session, coverScene, coverReference, "Cover fold", (drawing) => {
    const target = targetFor(session, drawing, "ink");
    const ink = color(GUIDE);
    const construction = color(CONSTRUCTION);
    const soft = color(CONSTRUCTION_SOFT);
    runs(session, target, pen, construction, rectRuns(480, 160, 960, 760));
    dashed(session, target, pen, soft, rectRuns(520, 200, 880, 680).flat(), 16, 12);
    dashed(session, target, pen, ink, line(480, 160, 480, 920, 4), 14, 12);
    dashed(session, target, pen, soft, line(720, 160, 720, 920, 4), 12, 12);
    runs(session, target, pen, soft, crossRuns(960, 540, 18));
    // The fold direction, and the space the message will occupy.
    dashed(session, target, pen, construction, line(440, 540, 520, 540, 4), 10, 10);
    runs(session, target, pen, construction, [
      [...line(520, 540, 496, 528, 4), ...line(520, 540, 496, 552, 4)],
    ]);
    dashed(session, target, pen, soft, line(560, 720, 1360, 720, 4), 18, 14);
    dashed(session, target, pen, soft, line(560, 800, 1360, 800, 4), 18, 14);
  });
  session.setKey(coverScene, { frame: 0, x: 960, y: 540, zoom: 1.0, rotation: 0, ease: "inOutSine" });
  session.setKey(coverScene, { frame: 119, x: 960, y: 540, zoom: 1.04, rotation: 0, ease: "inOutSine" });

  const insideScene = session.addScene("Inside", 120);
  const insidePlane = session.film().scenes[1].planes[0].id;
  setPlaneArt(session, insideScene, insidePlane, "Inside art");
  const insideDrawing = session.newDrawing("I01");
  session.setExposure(insideScene, insidePlane, 0, 120, insideDrawing);

  const insideReference = addReference(session, insideScene, "Fold and frame");
  guideDrawing(session, insideScene, insideReference, "Inside fold", (drawing) => {
    const target = targetFor(session, drawing, "ink");
    const ink = color(GUIDE);
    const construction = color(CONSTRUCTION);
    const soft = color(CONSTRUCTION_SOFT);
    runs(session, target, pen, construction, rectRuns(240, 160, 1440, 760));
    dashed(session, target, pen, ink, line(960, 160, 960, 920, 4), 14, 12);
    dashed(session, target, pen, soft, rectRuns(280, 200, 640, 680).flat(), 16, 12);
    dashed(session, target, pen, soft, rectRuns(1000, 200, 640, 680).flat(), 16, 12);
    runs(session, target, pen, soft, crossRuns(600, 540, 18));
    runs(session, target, pen, soft, crossRuns(1320, 540, 18));
    // A baseline for the greeting on each page.
    dashed(session, target, pen, construction, line(320, 760, 900, 760, 4), 18, 14);
    dashed(session, target, pen, construction, line(1020, 760, 1600, 760, 4), 18, 14);
  });
  session.setKey(insideScene, { frame: 0, x: 960, y: 540, zoom: 1.0, rotation: 0, ease: "inOutSine" });
  session.setKey(insideScene, { frame: 119, x: 960, y: 540, zoom: 1.04, rotation: 0, ease: "inOutSine" });

  lightTable(session, 1, 1);
  return session;
}

async function comicFourPanel() {
  const frames = 144;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Four panels",
    title: "Four-panel comic",
    palette: "storyboard",
    paperId: 1,
    notes:
      "Six seconds at 24 fps. The drawing plane holds two blank sheets alternating on twos, so whatever panel the camera is on animates while the other panels wait off screen. The 2x2 panel frames are a reference plane: shown in the light table, never in an export. The camera sits on each quadrant in turn at zoom 2.0, a second and a half each.",
  });
  const scene = session.film().scenes[0].id;
  const plane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, scene, plane, "Art");
  const sheets = blankDrawings(session, 2, "P");
  exposeOnTwos(session, scene, plane, sheets, frames);
  lightTable(session, 2, 1);

  const reference = addReference(session, scene, "Panels");
  guideDrawing(session, scene, reference, "Panels", (drawing) => {
    const target = targetFor(session, drawing, "ink");
    const ink = color("#7aaed0");
    const soft = color("#a9c8db");
    const panels = [
      [40, 30, 880, 480],
      [1000, 30, 880, 480],
      [40, 570, 880, 480],
      [1000, 570, 880, 480],
    ];
    for (const [x, y, w, h] of panels) {
      runs(session, target, pen, ink, rectRuns(x, y, w, h));
      dashed(session, target, pen, soft, rectRuns(x + 18, y + 18, w - 36, h - 36).flat(), 14, 12);
    }
    // Gutter guides and the four quadrant centres the camera keys use.
    dashed(session, target, pen, soft, line(960, 30, 960, 1050, 4), 14, 12);
    dashed(session, target, pen, soft, line(40, 540, 1880, 540, 4), 14, 12);
    for (const [x, y] of [[480, 270], [1440, 270], [480, 810], [1440, 810]]) {
      runs(session, target, pen, soft, crossRuns(x, y, 20));
    }
    // Panel numbers as tally marks, so the frames still read at a glance.
    for (let index = 0; index < 4; index += 1) {
      const x = panels[index][0] + 26;
      const y = panels[index][1] + 26;
      for (let mark = 0; mark <= index; mark += 1) {
        stroke(session, target, pen, ink, line(x + mark * 12, y, x + mark * 12, y + 22, 3));
      }
    }
  });

  // The camera visits each quadrant in turn, a second and a half each.
  const quadrants = [
    { at: 0, x: 480, y: 270 },
    { at: 30, x: 480, y: 270 },
    { at: 36, x: 1440, y: 270 },
    { at: 66, x: 1440, y: 270 },
    { at: 72, x: 480, y: 810 },
    { at: 102, x: 480, y: 810 },
    { at: 108, x: 1440, y: 810 },
    { at: 143, x: 1440, y: 810 },
  ];
  for (const key of quadrants) {
    session.setKey(scene, {
      frame: key.at,
      x: key.x,
      y: key.y,
      zoom: 2.0,
      rotation: 0,
      ease: "inOutSine",
    });
  }
  return session;
}

async function explainerTwoMinute() {
  const frames = 2880;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Explainer",
    title: "Two-minute explainer",
    palette: "cel-paint",
    paperId: 1,
    notes:
      "Two minutes at 24 fps. The drawing plane holds eight blank sheets of six seconds each; the ten dialogue cues are already placed, and they become the film's captions. The layout is a reference plane, so it shows in the light table and never in an export.",
  });
  const scene = session.film().scenes[0].id;
  const plane = session.film().scenes[0].planes[0].id;
  setPlaneArt(session, scene, plane, "Art");
  const sheets = blankDrawings(session, 8, "E");
  exposeHolds(session, scene, plane, sheets, 360);
  lightTable(session);

  const reference = addReference(session, scene, "Layout");
  guideDrawing(session, scene, reference, "Layout", (drawing) => {
    const target = targetFor(session, drawing, "ink");
    const ink = color(GUIDE);
    const construction = color(CONSTRUCTION);
    const soft = color(CONSTRUCTION_SOFT);
    runs(session, target, pen, construction, rectRuns(60, 50, 1800, 980));
    dashed(session, target, pen, soft, rectRuns(120, 110, 1680, 860).flat(), 22, 16);
    // The title strip and the lower-third caption safe area.
    dashed(session, target, pen, ink, line(120, 240, 1800, 240, 4), 16, 12);
    dashed(session, target, pen, construction, rectRuns(180, 800, 1560, 170).flat(), 18, 14);
    dashed(session, target, pen, soft, line(120, 520, 1800, 520, 4), 20, 18);
    runs(session, target, pen, soft, crossRuns(960, 540, 24));
    // Thirds, for a composition that sits in the frame.
    for (const x of [620, 1300]) {
      dashed(session, target, pen, soft, line(x, 240, x, 800, 4), 16, 14);
    }
    for (const y of [420, 680]) {
      dashed(session, target, pen, soft, line(120, y, 1800, y, 4), 16, 14);
    }
  });

  const captions = [
    "Every film starts with one drawing, and a line you can trust.",
    "Pegbar keeps the sheet, the sketch and the timing together.",
    "Work on twos, or on ones. The rhythm is yours to set.",
    "The light table shows the sheet before and the sheet after.",
    "A camera key turns the frame into a shot.",
    "The peg bar holds the paper steady, like a real desk.",
    "Draw the next pose, and the film begins to breathe.",
    "Record a line, and the mouth shapes follow the words.",
    "The dialogue you write here becomes the captions.",
    "Publish it, and the link plays wherever the film is seen.",
  ];
  captions.forEach((text, index) => {
    session.addCue(scene, {
      id: index + 1,
      frame: index * 300,
      kind: "dialogue",
      text,
      viseme: null,
    });
  });

  session.setKey(scene, { frame: 0, x: 960, y: 540, zoom: 1.0, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: 1440, x: 960, y: 540, zoom: 1.0, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: frames - 1, x: 960, y: 540, zoom: 1.02, rotation: 0, ease: "inOutSine" });
  return session;
}

// ---------------------------------------------------------------------------------------------

const templates = [
  ["bouncing-ball", "Bouncing ball practice sheet", bouncingBall],
  ["walk-cycle", "Walk cycle sheet", walkCycle],
  ["title-card", "Title card", titleCard],
  ["logo-sting", "Logo sting", logoSting],
  ["birthday-card", "Birthday card", birthdayCard],
  ["comic-four-panel", "Four-panel comic", comicFourPanel],
  ["explainer-two-minute", "Two-minute explainer", explainerTwoMinute],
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
  const sceneFrames = film.scenes.reduce((sum, scene) => sum + scene.length, 0);
  console.log(
    `wrote templates/${slug}.pegbar (${film.drawings.length} drawings, ` +
      `${film.scenes.length} scene(s), ${sceneFrames} frames, ${bytes.length} bytes)`,
  );
}
