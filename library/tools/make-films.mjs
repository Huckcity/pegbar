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
import { color, editFilm, line, loadBrush, targetFor, wobble } from "./draw.mjs";
import { baseFilm, useEngine } from "./filmkit.mjs";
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
const airbrush = await loadBrush("airbrush");
const chalk = await loadBrush("chalk");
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

// ---------------------------------------------------------------------------------------------
// Shared by every film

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

const white = color("#ffffff");

/**
 * Flood a blank paint channel with a top-to-bottom gradient that does not band. A gradient fill
 * is eight bits deep, so a slow one changes by one level every ten rows or so and the steps show
 * as faint horizontal bands. Chalk laid very thinly over it, a lighter and a darker pass on every
 * row, breaks the steps into the tooth of the paper without moving the colour.
 */
function gradedAll(session, drawing, top, bottom, extent = 1076) {
  session.ensureChannel(drawing, "paint");
  const target = { drawing, channel: "paint" };
  session.fill(target, { x: 8, y: 2 }, top, {
    ...FILL,
    style: { kind: "gradient", to: bottom, angle: Math.PI / 2, extent },
  });
  const tooth = thinned(sized(chalk, 90, 90), 0.06);
  const shifted = (tone, by) => ({ r: clamp(tone.r + by, 0, 255), g: clamp(tone.g + by, 0, 255), b: clamp(tone.b + by, 0, 255), a: 255 });
  for (let y = -20; y < 1100; y += 27) {
    const here = mix(top, bottom, clamp((y - 2) / extent));
    for (const tone of [shifted(here, 36), shifted(here, -36)]) {
      draw(session, target, tooth, tone, pressed(lineTo(-80, y, 2000, y, 12), 0.5), 12);
    }
  }
}

/** The height of a left-to-right path at `x`. */
function pathHeight(points, x) {
  if (x <= points[0].x) return points[0].y;
  for (let index = 1; index < points.length; index += 1) {
    if (x <= points[index].x) {
      const a = points[index - 1];
      const b = points[index];
      return lerp(a.y, b.y, (x - a.x) / (b.x - a.x || 1));
    }
  }
  return points[points.length - 1].y;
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
  const frames = 114;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "Across the floor",
    title: "Bouncing ball",
    palette: "cel-paint",
    paperId: 1,
    notes:
      "A finished film of four and three-quarter seconds, drawn on twos. A rubber ball drops in and bounces across a sunlit floor, each bounce lower and quicker than the last, rolls into a tower of blocks and rocks to a stop; the top block teeters, hangs and falls.",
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

  // The bounce. Every landing falls on a drawn frame, and every arc is shorter and lower than
  // the one before. After the last hop the ball rolls, slowing, into a tower of blocks, comes
  // back off it and rocks to a stop.
  const contacts = [-26, 6, 28, 46, 60, 68];
  const gravity = 8.26;
  const speed = 15;
  const radius = 92;
  const ROLL = contacts[contacts.length - 1];
  const BUMP = ROLL + 10;
  const SETTLED = BUMP + 14;
  const rolled = (u) => 250 + (ROLL - 6) * speed + speed * (u - (u * u) / 40);
  const xAt = (f) => {
    if (f <= ROLL) return 250 + (f - 6) * speed;
    if (f <= BUMP) return rolled(f - ROLL);
    const u = Math.min(f, SETTLED) - BUMP;
    const rocking = f >= SETTLED ? 0 : 9 * Math.exp(-u / 5) * Math.sin(u * 0.8);
    return rolled(BUMP - ROLL) - 30 * (1 - Math.exp(-u / 3.2)) + rocking;
  };
  const TOWER = rolled(BUMP - ROLL) + radius;
  /** Height above the floor, vertical speed (down is positive) and the arc's landing speed. */
  const flight = (f) => {
    if (f >= ROLL) return { height: 0, fall: 0, impact: (gravity * (ROLL - contacts[contacts.length - 2])) / 2 };
    let arc = 0;
    while (arc < contacts.length - 2 && f >= contacts[arc + 1]) arc += 1;
    const span = contacts[arc + 1] - contacts[arc];
    const u = f - contacts[arc];
    const before = arc > 0 ? contacts[arc] - contacts[arc - 1] : span;
    return { height: (gravity * u * (span - u)) / 2, fall: gravity * (u - span / 2), impact: (gravity * before) / 2 };
  };

  const shadowPlane = addPlane(session, scene, "Shadow", "character", 0.55);
  session.setPlane(scene, shadowPlane, { blend: "multiply" });
  const ballPlane = addPlane(session, scene, "Ball", "character");
  const shadowTone = mix(brown, blue, 0.45);

  for (let f = 0; f <= SETTLED; f += 2) {
    const x = xAt(f);
    const { height, fall, impact } = flight(f);
    const landing = contacts.includes(f);
    const number = String(f / 2 + 1).padStart(2, "0");
    const hold = f === SETTLED ? frames - f : 2;

    // Squash on the floor, stretch along the path in flight, round at the top of the arc.
    let matrix;
    let centre;
    if (landing) {
      const squash = 1 + 0.4 * (impact / 132);
      matrix = [squash, 0, 0, 1 / squash];
      centre = { x, y: GROUND - radius / squash };
    } else if (f < ROLL) {
      const pace = Math.hypot(speed, fall);
      const stretch = 1 + 0.36 * smooth(26, 125, pace);
      matrix = stretchMatrix(Math.atan2(fall, speed), stretch, 1 / stretch);
      const reach = radius * Math.hypot(matrix[2], matrix[3]);
      centre = { x, y: Math.min(GROUND - radius - height, GROUND - reach) };
    } else if (f === BUMP) {
      // Up against the tower: narrower and taller for one drawing.
      matrix = [1 / 1.15, 0, 0, 1.15];
      centre = { x: TOWER - radius / 1.15, y: GROUND - radius * 1.15 };
    } else {
      // Rolling, and after the bump a wobble that dies away as the ball rocks to rest.
      const u = f - BUMP;
      const wobbling = u > 0 && f < SETTLED ? 1 + 0.1 * Math.exp(-u / 4.5) * Math.cos(u * 1.25 + 0.6) : 1;
      matrix = [wobbling, 0, 0, 1 / wobbling];
      centre = { x, y: GROUND - radius / wobbling };
    }

    const drawing = session.newDrawing(`B${number}`);
    const ball = sheet(session, drawing);
    // The ball turns as far as it has travelled, a little less than a rolling ball would.
    const spin = ((x - 250) / radius) * 0.7 + 0.4;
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
    const edge = turned(oval(0, 0, radius, radius), { x: 0, y: 0 }, 2.2 + f * 0.9);
    draw(session, ball.ink, quill, ink, taper(boil(unit(edge), 1.4, f + 1, 80), 0.45, 0.8, 0.45));
    session.setExposure(scene, ballPlane, f, hold, drawing);

    // The shadow gathers under the ball: wide and pale from a height, tight and dark on landing.
    // Once the ball is only rocking, the shadow it has is the shadow it keeps.
    const SHADOW_HELD = BUMP + 6;
    if (f <= SHADOW_HELD) {
      const lift = clamp(height / 700);
      const shadowDrawing = session.newDrawing(`S${number}`);
      const shadow = sheet(session, shadowDrawing).paint;
      const spread = radius * (landing ? 1.22 : 0.95 + lift * 1.1);
      const tone = mix(shadowTone, white, lift * 0.86);
      const under = { x: (f === SHADOW_HELD ? xAt(SETTLED) : centre.x) + 22 + lift * 190, y: GROUND + 2 };
      glow(session, shadow, sized(airbrush, 36 + lift * 34), tone, under.x, under.y, spread * 1.02, 12 + lift * 12, 3);
      if (lift < 0.3) {
        solid(session, shadow, pen, tone, oval(under.x, under.y, spread * (0.9 - lift), 13 * (1 - lift), 0, 40), 5);
      }
      session.setExposure(scene, shadowPlane, f, f === SHADOW_HELD ? frames - f : 2, shadowDrawing);
    }
  }

  // ---- The blocks. A cube is drawn turned in the picture: its near face, and whichever two of
  // its other faces look toward us, lighter the more they face the ceiling.
  const cube = (cel, cx, cy, size, angle, face, seed) => {
    const half = size / 2;
    const corners = turned(
      [
        { x: cx - half, y: cy - half },
        { x: cx + half, y: cy - half },
        { x: cx + half, y: cy + half },
        { x: cx - half, y: cy + half },
      ],
      { x: cx, y: cy },
      angle,
    );
    const away = { x: size * 0.3, y: -size * 0.28 };
    const back = corners.map((point) => ({ x: point.x + away.x, y: point.y + away.y }));
    const shapes = [];
    for (let index = 0; index < 4; index += 1) {
      const a = corners[index];
      const b = corners[(index + 1) % 4];
      // The outward normal of this edge of the near face.
      const normal = { x: (b.y - a.y) / size, y: -(b.x - a.x) / size };
      if (normal.x * away.x + normal.y * away.y <= 0.02 * size) continue;
      const light = -0.4 * normal.y - 0.32 * normal.x;
      const tone = light >= 0 ? mix(face, white, light) : mix(face, ink, -light);
      shapes.push([[a, b, back[(index + 1) % 4], back[index], { ...a }], tone]);
    }
    const front = [...corners, { ...corners[0] }];
    // A block in front hides the lines of whatever is behind it.
    const whole = [...shapes.map(([shape]) => shape), front];
    for (const shape of whole) solid(session, cel.ink, vinylEraser, ink, shape, 10);
    for (const [shape, tone] of shapes) solid(session, cel.paint, pen, tone, shape, 8);
    solid(session, cel.paint, pen, face, front, 10);
    // The grain of the wood, in the block's own frame.
    for (const across of [-0.22, 0.08, 0.3]) {
      const grain = turned(
        [
          { x: cx - half * 0.72, y: cy + size * across },
          { x: cx - half * 0.1, y: cy + size * (across + 0.035) },
          { x: cx + half * 0.66, y: cy + size * across },
        ],
        { x: cx, y: cy },
        angle,
      );
      draw(session, cel.paint, sized(brushPen, 5), mix(face, ink, 0.16), taper(spline(grain, false, 6), 0.3, 0.75));
    }
    for (const [index, shape] of [...shapes.map(([shape]) => shape), front].entries()) {
      draw(session, cel.ink, quill, ink, taper(boil(dense(shape, 6), 1.1, seed + index, 80), 0.4, 0.7));
    }
  };

  // The tower stands where the ball will find it; the blow shifts it for two drawings.
  const BASE = 150;
  const MIDDLE = 112;
  const TOP = 92;
  const STAND = GROUND + 12;
  const towerPlane = addPlane(session, scene, "Tower", "character");
  const towerDrawing = (name, shove) => {
    const drawing = session.newDrawing(name);
    const cel = sheet(session, drawing);
    // Its shadow lies along the floor, away from the window.
    glow(session, cel.paint, thinned(sized(airbrush, 44), 0.2), shadowTone, TOWER + BASE + 96, STAND + 2, 150, 15, 3);
    cube(cel, TOWER + BASE / 2 + shove * 0.3, STAND - BASE / 2, BASE, 0, blue, 3);
    cube(cel, TOWER + 24 + MIDDLE / 2 + shove, STAND - BASE - MIDDLE / 2, MIDDLE, shove * 0.004, mix(red, brown, 0.25), 9);
    // A spare block lies nearer to us, in the corner.
    cube(cel, 118, 1050, 124, 0, mix(cream, wood, 0.25), 14);
    return drawing;
  };
  const towerRest = towerDrawing("Tower", 0);
  session.setExposure(scene, towerPlane, 0, frames, towerRest);
  session.setExposure(scene, towerPlane, BUMP, 2, towerDrawing("Tower struck", 7));
  session.setExposure(scene, towerPlane, BUMP + 2, 2, towerDrawing("Tower back", -3));

  // The top block: it rocks back, hangs, tips over the far edge and falls. Angles are degrees,
  // clockwise; while it stands it turns about whichever lower corner is down.
  const topPlane = addPlane(session, scene, "Top block", "character");
  const shelf = { left: TOWER + 24 + MIDDLE - TOP, right: TOWER + 24 + MIDDLE, y: STAND - BASE - MIDDLE };
  const standing = (degrees, shove = 0) => {
    const angle = (degrees * Math.PI) / 180;
    const pivot = { x: (degrees >= 0 ? shelf.right : shelf.left) + shove, y: shelf.y };
    const offset = { x: degrees >= 0 ? -TOP / 2 : TOP / 2, y: -TOP / 2 };
    return { x: pivot.x + offset.x * Math.cos(angle) - offset.y * Math.sin(angle), y: pivot.y + offset.x * Math.sin(angle) + offset.y * Math.cos(angle), angle };
  };
  const RELEASE = BUMP + 18;
  const LANDS = RELEASE + 8;
  const released = standing(58);
  const landed = { x: shelf.right + 104, y: STAND - TOP / 2 };
  const falling = (f) => {
    const u = f - RELEASE;
    const span = LANDS - RELEASE;
    const drop = landed.y - released.y;
    const rise = (drop - (gravity * span * span) / 2) / span;
    return { x: lerp(released.x, landed.x, u / span), y: released.y + rise * u + (gravity * u * u) / 2, angle: lerp(released.angle, Math.PI, u / span) };
  };
  const topBeats = [
    [0, standing(0)],
    [BUMP, standing(2.5, 7)],
    [BUMP + 2, standing(-5, -3)],
    [BUMP + 4, standing(-8)],
    [BUMP + 6, standing(-8.6)],
    [BUMP + 8, standing(-5)],
    [BUMP + 10, standing(3)],
    [BUMP + 12, standing(13)],
    [BUMP + 14, standing(27)],
    [BUMP + 16, standing(42)],
    [RELEASE, released],
    [RELEASE + 2, falling(RELEASE + 2)],
    [RELEASE + 4, falling(RELEASE + 4)],
    [RELEASE + 6, falling(RELEASE + 6)],
    [LANDS, { ...landed, angle: Math.PI }],
    [LANDS + 2, { x: landed.x + 9, y: landed.y - 17, angle: Math.PI + 0.12 }],
    [LANDS + 4, { x: landed.x + 14, y: landed.y - 4, angle: Math.PI + 0.05 }],
    [LANDS + 6, { x: landed.x + 15, y: landed.y, angle: Math.PI }],
  ];
  topBeats.forEach(([at, pose], index) => {
    const drawing = session.newDrawing(`T${String(index + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    if (at >= LANDS - 2) {
      const near = clamp(1 - (landed.y - pose.y) / 120);
      glow(session, cel.paint, thinned(sized(airbrush, 34), 0.1 + 0.14 * near), shadowTone, pose.x + 40, STAND + 3, 76, 9, 3);
    }
    cube(cel, pose.x, pose.y, TOP, pose.angle, cream, 5);
    const until = index + 1 < topBeats.length ? topBeats[index + 1][0] : frames;
    session.setExposure(scene, topPlane, at, until - at, drawing);
  });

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
  gradedAll(session, nightDrawing, night, mix(blueprint, haze, 0.5));
  session.setExposure(scene, nightPlane, 0, frames, nightDrawing);

  // ---- Sky: a deep gradient, the stars, a thin moon and a bank of cloud on the horizon.
  const skyPlane = addPlane(session, scene, "Sky", "background");
  const skyDrawing = session.newDrawing("Sky");
  gradedAll(session, skyDrawing, night, mix(blueprint, haze, 0.5));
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
      // The outer beam ends bluntly, far out of the picture.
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
    // Inside the beam the light is strongest at the lamp and dies away along it: seven cores,
    // each shorter, narrower and brighter than the one round it, each running out to a point.
    // Turned toward us the beam is a cone seen from its mouth, and the cores end round instead.
    const core = (reach, widen, tone) => {
      const far = length * reach;
      const direction = side >= 0 ? 1 : -1;
      const spreadFar = 22 + far * 0.07 * widen + 260 * Math.max(0, toward) * (1 - Math.abs(side)) * widen;
      const round = smooth(0.5, 0.15, Math.abs(side));
      const upper = [];
      const lower = [];
      const centre = [];
      for (let step = 0; step <= 36; step += 1) {
        // Closer together toward the end, where the outline turns fastest.
        const u = 1 - Math.pow(1 - step / 36, 1.6);
        const pointed = u < 0.45 ? 1 : 1 - Math.pow((u - 0.45) / 0.55, 1.7);
        const blunt = u < 0.5 ? 1 : Math.sqrt(Math.max(0, 1 - Math.pow((u - 0.5) / 0.5, 2)));
        const half = lerp(16, spreadFar, u) * lerp(pointed, blunt, round);
        const at = { x: LAMP.x + direction * far * u, y: LAMP.y + far * u * tilt };
        centre.push({ ...at, half });
        // A nib cannot fill a shape narrower than itself: the last of the point is one stroke.
        if (half < 7 && u > 0.45) continue;
        upper.push({ x: at.x, y: at.y - half });
        lower.push({ x: at.x, y: at.y + half });
      }
      solid(session, cel.paint, pen, tone, [...upper, ...lower.reverse(), { ...upper[0] }], 8);
      const tail = centre.slice(upper.length - 1);
      const run = tail.length > 1 ? Math.hypot(tail.at(-1).x - tail[0].x, tail.at(-1).y - tail[0].y) : 0;
      if (run > 40) {
        draw(
          session,
          cel.paint,
          sized(brushPen, 18, 1),
          tone,
          tail.map((point) => ({ x: point.x, y: point.y, pressure: clamp(point.half / 9, 0.02, 0.8) })),
        );
      }
    };
    if (strength > 0.02) {
      wedge(1, 1, lit(44, 78, 96, strength));
      const steps = [
        [0.84, 0.78],
        [0.7, 0.6],
        [0.57, 0.45],
        [0.45, 0.33],
        [0.34, 0.23],
        [0.24, 0.15],
        [0.15, 0.09],
      ];
      steps.forEach(([reach, widen], index) => {
        const t = Math.pow((index + 1) / steps.length, 1.15);
        core(reach, widen, lit(lerp(44, 212, t), lerp(78, 218, t), lerp(96, 188, t), strength));
      });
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
  gradedAll(session, backDrawing, skyTop, skyLow, 620);
  session.setExposure(scene, backPlane, 0, frames, backDrawing);

  // ---- The sky: almost still under the camera. Sun, long clouds, the first stars.
  const skyPlane = addPlane(session, scene, "Sky", "background");
  const skyDrawing = session.newDrawing("Sky");
  gradedAll(session, skyDrawing, skyTop, skyLow, 620);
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
  const ridge = (name, { seed, level, swell, crag, tone, depth, haze, pines = [], hazeTone = paper, streak = null }) => {
    const plane = addPlane(session, scene, name, "background");
    const drawing = session.newDrawing(name);
    const cel = sheet(session, drawing);
    const line = ridgeLine(seed, level, swell, crag);
    solid(session, cel.paint, pen, tone, [...line, { x: 1980, y: 1120 }, { x: -60, y: 1120 }, { ...line[0] }], 14);
    for (const [at, height, lean] of pines) {
      solid(session, cel.paint, pen, tone, pineShape(at, heightOn(line, at) + height * 0.08, height, lean ?? 0), Math.max(3, height * 0.05));
    }
    // Broad strokes that follow the fall of the slope, well inside the hill's edge and barely
    // off its colour, so the hill is not a cut-out: toward the light on the far ranges, away
    // from it on the near ones.
    const grain = seeded(seed + 100);
    for (let index = 0; index < 9; index += 1) {
      const from = grain() * 1700 - 40;
      const reach = 260 + grain() * 300;
      const below = 30 + grain() * 96;
      const run = [];
      for (let x = from; x <= from + reach; x += 18) {
        const along = (x - from) / reach;
        run.push({ x, y: heightOn(line, x) + below + 14 * Math.sin(along * Math.PI) });
      }
      draw(session, cel.paint, sized(brushPen, 16 + grain() * 10), streak ?? mix(tone, deep, 0.07), taper(run, 0.15, 0.8));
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

  ridge("Far peaks", { seed: 4, level: 470, swell: 70, crag: 0.75, tone: mix(mix(rose, lavender, 0.4), paper, 0.25), depth: 6, haze: 3, hazeTone: mix(skyLow, paper, 0.4), streak: mix(mix(mix(rose, lavender, 0.4), paper, 0.25), skyLow, 0.2) });
  ridge("Mountains", { seed: 9, level: 540, swell: 56, crag: 0.5, tone: mix(rose, lavender, 0.72), depth: 4, haze: 3, hazeTone: mix(peach, paper, 0.5), streak: mix(mix(rose, lavender, 0.72), peach, 0.16) });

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
  const leadAt = (t) => ({ x: 40 + 1960 * t, y: 350 - 90 * Math.sin(t * Math.PI * 0.85) + 8 * Math.sin(t * 9) });
  for (let k = 0; k < GEESE; k += 1) {
    const drawing = session.newDrawing(`G${String(k + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    const t = k / (GEESE - 1);
    const lead = leadAt(t);
    // The line of flight, for the tilt of each bird.
    const next = leadAt(t + 0.01);
    const climb = (next.y - lead.y) / (next.x - lead.x);
    skein.forEach(([dx, dy], index) => {
      // The last bird on the long arm keeps falling behind and working back up.
      const straggler = index === 5;
      const behind = straggler ? 34 + 30 * Math.sin(k * 0.19) : 0;
      const x = lead.x + dx * 1.45 - behind + 6 * Math.sin(k * 0.21 + index * 1.7);
      // Eight drawings to a wingbeat, six for the bird catching up; each a little out of step
      // with the one ahead, and each lifted by its own downstroke.
      const beatAt = (Math.PI * 2 * (k + index * 2.6)) / (straggler ? 6 : 8);
      const beat = Math.sin(beatAt);
      const y = lead.y + dy * 1.45 + 4 * Math.sin(k * 0.33 + index) + 3.5 * Math.cos(beatAt);
      const size = 1.5;
      const at = (px, py) => ({ x: x + (px - py * climb) * size, y: y + (py + px * climb) * size });
      // The far wing, the body, the neck and head, then the near wing over them.
      const wing = (shift, lag, width) => {
        const up = Math.sin(beatAt - lag);
        const fold = Math.cos(beatAt - lag);
        const shape = spline([at(2 + shift, -1), at(-3 + shift - 2 * fold, -11 * up - 2), at(-9 + shift - 4 * fold, -21 * up + (up < 0 ? 3 : -1))], false, 5);
        draw(session, cel.ink, sized(brushPen, width), gooseTone, taper(shape, 0.2, 0.9, 0.15));
      };
      wing(4, 0.5, 6);
      draw(session, cel.ink, sized(brushPen, 8.5), gooseTone, taper([at(-12, 2), at(-2, 1), at(8, 0)], 0.3, 0.9, 0.7));
      draw(session, cel.ink, sized(pen, 3.4), gooseTone, pressed(dense([at(7, 0), at(15, -1.5 - beat * 0.6), at(20, -2.5 - beat)], 2), 0.6));
      solid(session, cel.ink, pen, gooseTone, oval(at(21, -2.5 - beat).x, at(21, -2.5 - beat).y, 3.4, 2.6, 0, 10), 2);
      wing(0, 0, 8);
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

// ---------------------------------------------------------------------------------------------
// Paper boat: ten seconds across a pond

async function paperBoat() {
  const frames = 240;
  const session = await baseFilm({
    fps: 24,
    frames,
    sceneName: "The pond at first light",
    title: "Paper boat",
    palette: "ink-and-wash",
    paperId: 1,
    notes:
      "A finished ten-second film. A paper boat drifts across a pond at first light, rocking on its own ripples over a broken reflection, and slows to rest beside the lily pads. A dragonfly follows it down the pond and settles on its peak, and a frog watches from a leaf. The boat is drawn on threes; the far bank, the water and the reeds sit at four depths under a camera that follows the boat.",
  });
  const scene = session.film().scenes[0].id;
  paintFirst(session);
  const paper = color("#f4efe4");
  const ink = color("#141210");
  const cool = color("#7e8a90");
  const sepia = color("#6b4f3a");
  const indigo = color("#334a6b");
  const ochre = color("#c08a3e");
  const washRed = color("#a34e42");
  // Ochre and indigo washed together, for leaves on the water.
  const pond = color("#6f8452");
  const quill = sized(brushPen, 5.5);
  const fineQuill = sized(brushPen, 3.6);
  const HORIZON = 420;
  const WATERLINE = 690;

  const skyTop = mix(paper, cool, 0.42);
  const skyLow = mix(paper, ochre, 0.3);
  const waterLight = mix(mix(paper, ochre, 0.16), cool, 0.2);
  const waterDeep = mix(indigo, ink, 0.12);
  const water = (t) => mix(waterLight, waterDeep, t);
  const closedBelow = (top) => [...top, { x: 1980, y: 1120 }, { x: -60, y: 1120 }, { ...top[0] }];

  // ---- Behind everything, on the camera's own plane: sky above, water below.
  const backPlane = firstPlane(session, scene, "First light");
  const backDrawing = session.newDrawing("First light");
  gradedAll(session, backDrawing, skyTop, skyLow, HORIZON);
  solid(session, { drawing: backDrawing, channel: "paint" }, pen, water(0.2), box(-40, HORIZON, 1960, 1120), 30);
  session.setExposure(scene, backPlane, 0, frames, backDrawing);

  // ---- The far bank: the sun coming up through mist, two lines of trees and what the still
  // water under them gives back. It carries its own sky, so it hides the plane behind it.
  const farPlane = addPlane(session, scene, "Far bank", "background");
  const farDrawing = session.newDrawing("Far bank");
  gradedAll(session, farDrawing, skyTop, skyLow, HORIZON);
  const far = sheet(session, farDrawing);
  const SUN = { x: 1340, y: 306 };
  solid(session, far.paint, pen, mix(skyLow, paper, 0.35), oval(SUN.x, SUN.y, 148, 148, 0, 48), 14);
  solid(session, far.paint, pen, mix(skyLow, paper, 0.7), oval(SUN.x, SUN.y, 100, 100, 0, 40), 12);
  solid(session, far.paint, pen, color("#fffaf0"), oval(SUN.x, SUN.y, 58, 58, 0, 36), 10);
  solid(session, far.paint, pen, water(0.2), box(-40, HORIZON, 1960, 1120), 30);
  /** A line of trees: round crowns run together, with a poplar here and there. */
  const treeLine = (seed, base, low, high) => {
    const random = seeded(seed);
    const top = [{ x: -60, y: base }];
    let x = -60;
    while (x < 1980) {
      const width = 70 + random() * 110;
      const poplar = random() < 0.2;
      const height = poplar ? high * (0.95 + random() * 0.35) : lerp(low, high, random());
      const reach = poplar ? width * 0.36 : width;
      for (let step = 0; step <= 6; step += 1) {
        const angle = Math.PI - (Math.PI * step) / 6;
        top.push({ x: x + reach / 2 + (Math.cos(angle) * reach) / 2, y: base - height * (0.42 + 0.58 * Math.sin(angle)) });
      }
      x += reach * 0.86;
    }
    top.push({ x: 1980, y: base });
    return top;
  };
  const farTrees = treeLine(5, HORIZON, 34, 92);
  const nearTrees = treeLine(17, HORIZON, 26, 128);
  const farTreeTone = mix(mix(cool, paper, 0.56), ochre, 0.08);
  const nearTreeTone = mix(mix(cool, indigo, 0.3), paper, 0.3);
  const mirrored = (top, squash) => top.map((point) => ({ x: point.x, y: HORIZON + (HORIZON - point.y) * squash }));
  solid(session, far.paint, pen, farTreeTone, [...farTrees, { ...farTrees[0] }], 8);
  solid(session, far.paint, pen, nearTreeTone, [...nearTrees, { ...nearTrees[0] }], 8);
  solid(session, far.paint, pen, mix(water(0.2), farTreeTone, 0.55), [...mirrored(farTrees, 0.7), { ...mirrored(farTrees, 0.7)[0] }], 8);
  solid(session, far.paint, pen, mix(water(0.2), nearTreeTone, 0.6), [...mirrored(nearTrees, 0.7), { ...mirrored(nearTrees, 0.7)[0] }], 8);
  // The sun lies on the water under itself; breaths of air cut the reflections into strips.
  const strip = seeded(71);
  for (let index = 0; index < 34; index += 1) {
    const y = HORIZON + 8 + strip() * 84;
    const x = strip() * 1960 - 20;
    const reach = 60 + strip() * 220;
    draw(session, far.paint, sized(pen, 2.4 + strip() * 2), water(0.2), pressed(lineTo(x - reach, y, x + reach, y, 6), 0.6));
  }
  for (let index = 0; index < 16; index += 1) {
    const t = index / 15;
    const y = HORIZON + 6 + t * 96;
    const reach = 54 - t * 20 + strip() * 22;
    draw(session, far.paint, sized(pen, 3 + t * 2), mix(skyLow, paper, 0.75), pressed(lineTo(SUN.x - reach + (strip() - 0.5) * 30, y, SUN.x + reach + (strip() - 0.5) * 30, y, 5), 0.6));
  }
  draw(session, far.paint, sized(pen, 5), mix(nearTreeTone, indigo, 0.35), pressed(wobble(lineTo(-60, HORIZON, 1980, HORIZON, 8), 1.2, 0.03, 2), 0.6));
  // Mist stands on the water in front of the bank.
  for (let row = 0; row < 3; row += 1) {
    draw(session, far.paint, thinned(sized(airbrush, 120), 0.11), paper, pressed(wobble(lineTo(-80, HORIZON - 26 + row * 30, 2000, HORIZON - 20 + row * 30, 14), 9, 0.02, row * 2.2), 0.6), 14);
  }
  session.setExposure(scene, farPlane, 0, frames, farDrawing);
  stage(session, scene, farPlane, { depth: 4 });

  // ---- The pond: flat bands, darker toward us.
  const waterPlane = addPlane(session, scene, "Water", "background");
  const waterDrawing = session.newDrawing("Water");
  const pondCel = sheet(session, waterDrawing);
  const BOAT_BAND = 0.53;
  const bands = [
    [512, 0.36],
    [600, BOAT_BAND],
    [856, 0.7],
    [984, 0.86],
  ];
  bands.forEach(([top, tone], index) => {
    const edge = [];
    for (let x = -40; x <= 1960; x += 80) edge.push({ x, y: top + Math.sin(x * 0.011 + index * 2) * 6 });
    solid(session, pondCel.paint, pen, water(tone), [...edge, { x: 1960, y: 1120 }, { x: -40, y: 1120 }, { ...edge[0] }], 24);
  });
  session.setExposure(scene, waterPlane, 0, frames, waterDrawing);

  // ---- Light on the water: four drawings on sixes, thickest where the sun lies.
  const glintPlane = addPlane(session, scene, "Glints", "background");
  const glintSeed = seeded(33);
  const glints = Array.from({ length: 150 }, (_, index) => {
    const sunny = index < 60;
    const t = Math.pow(glintSeed(), sunny ? 0.9 : 1.2);
    const y = 524 + t * 520;
    const spread = sunny ? 60 + t * 190 : 1100;
    return { x: sunny ? SUN.x + (glintSeed() - 0.5) * spread * 2 : glintSeed() * 2000 - 40, y, t, sunny, width: 16 + t * 70 * (0.4 + glintSeed() * 0.6), start: Math.floor(glintSeed() * 4), on: 1 + Math.floor(glintSeed() * 2.4) };
  });
  const toneAt = (y) => {
    let tone = 0.2;
    for (const [top, value] of bands) if (y >= top) tone = value;
    return tone;
  };
  for (let k = 0; k < 4; k += 1) {
    const drawing = session.newDrawing(`L${k + 1}`);
    const cel = sheet(session, drawing);
    for (const mark of glints) {
      const age = (k - mark.start + 4) % 4;
      if (age >= mark.on) continue;
      const light = mark.sunny ? mix(mix(skyLow, paper, 0.8), water(toneAt(mark.y)), 0.1 + mark.t * 0.25) : mix(water(toneAt(mark.y)), paper, 0.36);
      const width = mark.width * (age === 0 ? 1 : 0.6);
      draw(session, cel.paint, sized(brushPen, 3 + mark.t * 4.5), light, taper(lineTo(mark.x - width / 2, mark.y, mark.x + width / 2, mark.y + 1, 4), 0.25, 0.8));
    }
    for (let frame = k * 6; frame < frames; frame += 24) {
      session.setExposure(scene, glintPlane, frame, 6, drawing);
    }
  }

  // ---- Lily pads, and the two flowers that are open this early.
  const lilyPlane = addPlane(session, scene, "Lily pads", "background");
  const lilyDrawing = session.newDrawing("Lily pads");
  const lilies = sheet(session, lilyDrawing);
  const padTone = mix(pond, paper, 0.12);
  const padLight = mix(pond, mix(ochre, paper, 0.5), 0.4);
  const padShape = (x, y, rx, notch) => {
    const ry = rx * 0.34;
    const shape = [{ x, y }];
    for (let step = 0; step <= 40; step += 1) {
      const angle = notch + 0.22 + ((Math.PI * 2 - 0.44) * step) / 40;
      shape.push({ x: x + Math.cos(angle) * rx, y: y + Math.sin(angle) * ry });
    }
    shape.push({ x, y });
    return shape;
  };
  const pads = [
    [1500, 806, 118, 2.6],
    [1684, 756, 74, 0.4],
    [1740, 874, 112, 4.0],
    [1560, 922, 78, 5.4],
    [1860, 806, 62, 1.2],
    [1380, 934, 56, 3.4],
    [1830, 968, 84, 2.0],
    [150, 624, 78, 5.9],
    [282, 584, 50, 2.9],
    [66, 690, 92, 0.8],
    [330, 946, 70, 4.4],
    [214, 1010, 96, 1.5],
    [900, 990, 66, 3.0],
  ];
  for (const [x, y, rx, notch] of pads) {
    solid(session, lilies.paint, pen, mix(water(toneAt(y)), waterDeep, 0.45), moved(padShape(x, y, rx * 1.02, notch), 3, 7), 8);
    solid(session, lilies.paint, pen, padTone, padShape(x, y, rx, notch), 8);
    solid(session, lilies.paint, pen, padLight, padShape(x - rx * 0.12, y - rx * 0.05, rx * 0.62, notch), 6);
    for (const turn of [1.3, 2.5, 3.7, 4.9]) {
      draw(session, lilies.paint, sized(pen, 2.4), padTone, pressed(lineTo(x, y, x + Math.cos(notch + turn) * rx * 0.86, y + Math.sin(notch + turn) * rx * 0.3, 4), 0.6));
    }
  }
  const lily = (x, y, size) => {
    const petal = (angle, length, tone) => {
      const tip = { x: x + Math.cos(angle) * length, y: y - 6 + Math.sin(angle) * length * 0.62 };
      const side = { x: Math.cos(angle + Math.PI / 2) * size * 0.26, y: Math.sin(angle + Math.PI / 2) * size * 0.2 };
      const middle = { x: lerp(x, tip.x, 0.45), y: lerp(y - 6, tip.y, 0.45) };
      const shape = spline([{ x, y: y - 4 }, { x: middle.x + side.x, y: middle.y + side.y }, tip, { x: middle.x - side.x, y: middle.y - side.y }], true, 6);
      part(session, lilies, shape, tone, { edge: mix(sepia, washRed, 0.4), quill: fineQuill, seed: Math.round(angle * 10), nib: 4, shake: 0.5 });
    };
    for (let index = 0; index < 7; index += 1) petal(Math.PI + 0.1 + (index * (Math.PI - 0.2)) / 6, size * 1.05, mix(paper, washRed, 0.22));
    for (let index = 0; index < 5; index += 1) petal(Math.PI + 0.45 + (index * (Math.PI - 0.9)) / 4, size * 0.8, color("#fffaf0"));
    solid(session, lilies.paint, pen, ochre, oval(x, y - 10, size * 0.2, size * 0.13, 0, 12), 3);
  };
  lily(1706, 866, 52);
  lily(120, 636, 40);
  session.setExposure(scene, lilyPlane, 0, frames, lilyDrawing);

  // ---- The frog on the big leaf: mostly still, blinking, and croaking twice.
  const frogPlane = addPlane(session, scene, "Frog", "character");
  const FROG = { x: 1532, y: 806 };
  const frogTone = mix(mix(pond, ochre, 0.4), paper, 0.22);
  const frogDark = mix(pond, indigo, 0.35);
  const belly = mix(paper, ochre, 0.22);
  const frogDrawing = (name, lid, throat) => {
    const drawing = session.newDrawing(name);
    const cel = sheet(session, drawing);
    const at = (dx, dy) => ({ x: FROG.x + dx, y: FROG.y + dy });
    const lined = (seed) => ({ edge: ink, quill: sized(brushPen, 4.6), seed, shake: 0.7 });
    solid(session, cel.paint, pen, mix(padTone, waterDeep, 0.4), oval(FROG.x + 4, FROG.y + 2, 66, 9, 0, 24), 5);
    // The far eye, the folded hind leg, the body, the throat, the near eye, the front leg.
    part(session, cel, oval(at(-16, -66 - throat * 3).x, at(-16, -66 - throat * 3).y, 12, 12, 0, 18), frogDark, { ...lined(1), nib: 5 });
    part(session, cel, limb([at(26, -4), at(64, -2)], 11), frogDark, { ...lined(2), nib: 4 });
    part(session, cel, oval(at(36, -22).x, at(36, -22).y, 31, 20, -0.35, 26), frogTone, lined(3));
    const body = spline([at(60, -16), at(34, -52), at(-22, -60 - throat * 3), at(-62, -44 - throat * 3), at(-58, -26), at(-30, -8), at(22, -4)], true, 7);
    part(session, cel, body, frogTone, lined(4));
    solid(session, cel.paint, pen, frogDark, oval(at(22, -38).x, at(22, -38).y, 9, 5, -0.4, 12), 3);
    solid(session, cel.paint, pen, frogDark, oval(at(2, -46).x, at(2, -46).y, 6, 4, -0.2, 12), 3);
    part(session, cel, oval(at(-46 - throat * 4, -20 + throat * 2).x, at(-46 - throat * 4, -20 + throat * 2).y, 17 + throat * 11, 10 + throat * 13, 0, 24), belly, lined(5));
    draw(session, cel.ink, sized(brushPen, 4.2), ink, taper(spline([at(-62, -40 - throat * 3), at(-44, -33 - throat * 2), at(-22, -37 - throat * 2)], false, 6), 0.5, 0.8));
    const eye = at(-34, -64 - throat * 3);
    part(session, cel, oval(eye.x, eye.y, 15, 15, 0, 22), frogTone, lined(6));
    if (lid < 1) {
      solid(session, cel.paint, pen, color("#fff6dc"), oval(eye.x - 2, eye.y, 9.5, 9.5, 0, 16), 4);
      solid(session, cel.ink, pen, ink, oval(eye.x - 3, eye.y + 1, 6, 4.2, 0, 14), 3);
    }
    if (lid > 0) {
      // The lid comes down from above.
      const drop = lid < 1 ? 0.5 : 1;
      solid(session, cel.ink, vinylEraser, ink, box(eye.x - 13, eye.y - 11, eye.x + 9, eye.y - 11 + 21 * drop), 5);
      solid(session, cel.paint, pen, frogTone, box(eye.x - 13, eye.y - 11, eye.x + 9, eye.y - 11 + 21 * drop), 5);
      draw(session, cel.ink, sized(brushPen, 3.6), ink, taper(lineTo(eye.x - 12, eye.y - 11 + 21 * drop, eye.x + 8, eye.y - 11 + 21 * drop, 3), 0.5, 0.8));
    }
    part(session, cel, limb(spline([at(-30, -22), at(-38, -6), at(-56, -1)], false, 6), [13, 10, 9]), frogTone, { ...lined(7), nib: 5 });
    return drawing;
  };
  const frogs = {
    rest: frogDrawing("Frog", 0, 0),
    half: frogDrawing("Frog blink 1", 0.5, 0),
    shut: frogDrawing("Frog blink 2", 1, 0),
    swell: frogDrawing("Frog croak 1", 0, 0.45),
    full: frogDrawing("Frog croak 2", 0, 1),
  };
  const blink = (at) => [[at, 2, "half"], [at + 2, 3, "shut"], [at + 5, 2, "half"]];
  const croak = (at) => [[at, 3, "swell"], [at + 3, 6, "full"], [at + 9, 3, "swell"]];
  const frogBeats = [...blink(34), ...croak(84), ...croak(100), ...blink(146), ...croak(182), ...blink(212)];
  session.setExposure(scene, frogPlane, 0, frames, frogs.rest);
  for (const [at, length, which] of frogBeats) session.setExposure(scene, frogPlane, at, length, frogs[which]);

  // ---- The boat, on threes. It is already under way when the film opens and has all but
  // stopped by the end; it rocks once in two and a half seconds, and a ring leaves it each time.
  const boatPlane = addPlane(session, scene, "Boat and dragonfly", "character");
  const REST = 204;
  const boatX = (f) => lerp(540, 1150, 1 - Math.pow(1 - clamp(f / REST), 1.7));
  const bobAt = (f) => 6.5 * Math.sin((Math.PI * 2 * f) / 60 + 0.5);
  const rockAt = (f) => 0.062 * Math.sin((Math.PI * 2 * f) / 60 + 2.1) + 0.02 * Math.sin((Math.PI * 2 * f) / 40) - 0.03 * smooth(REST - 60, REST, f) * Math.cos((Math.PI * 2 * (f - REST)) / 30) * (1 - smooth(REST, REST + 36, f));
  const boatTone = color("#fffaf0");
  const boatShade = mix(paper, cool, 0.36);
  const band = water(BOAT_BAND);
  const PEAK = { x: 0, y: -182 };
  /** Where a point of the boat is in the field at frame `f`. */
  const afloat = (f) => {
    const x0 = boatX(f);
    const y0 = WATERLINE + bobAt(f);
    const cos = Math.cos(rockAt(f));
    const sin = Math.sin(rockAt(f));
    return (point) => ({ x: x0 + point.x * cos - point.y * sin, y: y0 + point.x * sin + point.y * cos });
  };
  // The dragonfly: where it hangs in the air, and when it darts. Places marked `boat` are
  // measured from the boat, so it keeps station on it once it has found it.
  const stops = [
    { until: 20, x: 1500, y: 520 },
    { until: 48, x: 1236, y: 452, dart: 7 },
    { until: 78, x: 930, y: 566, dart: 8 },
    { until: 110, boat: true, x: -230, y: -262, dart: 8 },
    { until: 140, boat: true, x: 236, y: -160, dart: 8 },
    { until: 168, boat: true, x: 44, y: -330, dart: 8 },
    { until: frames, boat: true, x: PEAK.x + 4, y: PEAK.y - 12, dart: 18, perch: true },
  ];
  const stopPlace = (stop, f) => (stop.boat ? afloat(f)({ x: stop.x, y: stop.y }) : { x: stop.x, y: stop.y });
  const dragonflyAt = (f) => {
    let index = 0;
    while (index < stops.length - 1 && f >= stops[index].until) index += 1;
    const stop = stops[index];
    const here = stopPlace(stop, f);
    const since = index === 0 ? 1e6 : f - stops[index - 1].until;
    if (index > 0 && since < stop.dart) {
      const from = stopPlace(stops[index - 1], f);
      const t = ease(since / stop.dart);
      // A dart is a shallow arc, not a ruled line.
      const lift = stop.perch ? -40 * Math.sin(Math.PI * t) : 26 * Math.sin(Math.PI * t);
      return { x: lerp(from.x, here.x, t), y: lerp(from.y, here.y, t) + lift, facing: here.x >= from.x ? 1 : -1, flying: true, darting: true };
    }
    const settled = stop.perch === true;
    const hover = settled ? { x: 0, y: 0 } : { x: 5 * Math.sin(f * 0.9 + index), y: 6 * Math.sin(f * 0.61 + index * 2) };
    const previous = index > 0 ? stopPlace(stops[index - 1], f) : { x: here.x + 1, y: here.y };
    return { x: here.x + hover.x, y: here.y + hover.y, facing: settled ? -1 : here.x >= previous.x ? 1 : -1, flying: !settled, settledFor: settled ? since - stop.dart : 0 };
  };

  const hullTop = [
    { x: -174, y: -66 },
    { x: -92, y: -45 },
    { x: 0, y: -38 },
    { x: 92, y: -45 },
    { x: 174, y: -66 },
  ];
  const hull = [...spline(hullTop, false, 6), { x: 104, y: 20 }, { x: -104, y: 20 }, { ...hullTop[0] }];
  const halfAt = (y) => 174 - ((y + 66) * 70) / 86;
  const sailLeft = [PEAK, { x: -70, y: -42 }, { x: 0, y: -38 }, { ...PEAK }];
  const sailRight = [PEAK, { x: 0, y: -38 }, { x: 70, y: -42 }, { ...PEAK }];
  const facet = [{ x: 0, y: -38 }, ...spline(hullTop, false, 6).filter((point) => point.x > 0), { x: 104, y: 20 }, { x: 26, y: 20 }, { x: 0, y: -38 }];
  const stripe = (from, to) => [
    { x: from === null ? -halfAt(-22) + 3 : from(-22), y: -22 },
    { x: to === null ? halfAt(-22) - 3 : to(-22), y: -22 },
    { x: to === null ? halfAt(-7) - 3 : to(-7), y: -7 },
    { x: from === null ? -halfAt(-7) + 3 : from(-7), y: -7 },
    { x: from === null ? -halfAt(-22) + 3 : from(-22), y: -22 },
  ];
  const crease = (y) => ((y + 38) * 26) / 58;

  for (let j = 0; j < frames / 3; j += 1) {
    const f = j * 3;
    const drawing = session.newDrawing(`B${String(j + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    const place = afloat(f);
    const placed = (points) => points.map(place);
    const x0 = boatX(f);
    const lined = (seed) => ({ edge: ink, quill, seed: j * 3 + seed, shake: 0.8 });

    // Rings leave the boat every time it dips, and stay where they were made.
    const rings = [];
    for (let born = -90; born <= f; born += 30) {
      const age = f - born;
      if (age >= 96) continue;
      const calm = 1 - smooth(REST - 30, REST + 40, born);
      rings.push({ x: boatX(born), rx: 150 + age * 2.7, strength: (1 - age / 96) * (0.35 + 0.65 * calm), seed: born });
    }
    const ringArc = (ring, from, to) => {
      const points = [];
      for (let step = 0; step <= 16; step += 1) {
        const angle = lerp(from, to, step / 16);
        points.push({ x: ring.x + Math.cos(angle) * ring.rx, y: WATERLINE + 8 + Math.sin(angle) * (ring.rx * 0.15 + 5) });
      }
      draw(session, cel.paint, sized(brushPen, 3 + 4.5 * ring.strength), mix(band, paper, 0.16 + 0.56 * ring.strength), taper(points, 0.25, 0.85));
    };
    // The far side of each ring goes down first, so the boat stands in front of it.
    for (const ring of rings) {
      const turnOf = ring.seed * 0.37;
      for (const [from, to] of [
        [1.08, 1.34],
        [1.4, 1.63],
        [1.7, 1.93],
      ]) {
        ringArc(ring, Math.PI * from + 0.1 * Math.sin(turnOf), Math.PI * to + 0.1 * Math.sin(turnOf + 1));
      }
    }

    // The boat: the peak behind, the hull in front of it, one side of each in shade.
    // A fine nib, so the paint stays inside the points of the folds.
    part(session, cel, placed(sailLeft), boatTone, { ...lined(1), nib: 4 });
    part(session, cel, placed(sailRight), boatShade, { ...lined(2), nib: 4 });
    part(session, cel, placed(hull), boatTone, { ...lined(3), nib: 4 });
    solid(session, cel.paint, pen, boatShade, placed(facet), 4);
    solid(session, cel.paint, pen, washRed, placed(stripe(null, (y) => crease(y))), 4);
    solid(session, cel.paint, pen, mix(washRed, ink, 0.28), placed(stripe((y) => crease(y), null)), 4);
    draw(session, cel.ink, sized(brushPen, 3.4), mix(ink, cool, 0.35), pressed(dense(placed([{ x: 0, y: -38 }, { x: 26, y: 20 }]), 5), 0.55));
    draw(session, cel.ink, quill, ink, taper(boil(dense(placed(hull), 6), 0.8, j + 2, 110), 0.5, 0.78, 0.5));

    // The water closes over the keel, and gives the boat back upside down and broken.
    const lapTop = [];
    for (let x = x0 - 132; x <= x0 + 132; x += 12) lapTop.push({ x, y: WATERLINE + 2.4 * Math.sin(x * 0.07 + f * 0.31) });
    const lap = [...lapTop, { x: x0 + 132, y: WATERLINE + 34 }, { x: x0 - 132, y: WATERLINE + 34 }, { ...lapTop[0] }];
    solid(session, cel.ink, vinylEraser, band, lap, 8);
    solid(session, cel.paint, pen, band, lap, 8);
    const given = (points) =>
      dense(placed(points), 7).map((point) => {
        const y = WATERLINE + 4 + Math.max(0, WATERLINE - point.y) * 0.8;
        const depth = y - WATERLINE;
        return { x: point.x + (1.5 + depth * 0.05) * Math.sin(y * 0.105 - f * 0.21), y };
      });
    solid(session, cel.paint, pen, mix(band, boatTone, 0.5), given(sailLeft), 6);
    solid(session, cel.paint, pen, mix(band, boatShade, 0.42), given(sailRight), 6);
    solid(session, cel.paint, pen, mix(band, boatTone, 0.56), given(hull), 6);
    solid(session, cel.paint, pen, mix(band, boatShade, 0.46), given(facet), 6);
    solid(session, cel.paint, pen, mix(band, washRed, 0.5), given(stripe(null, null)), 4);
    for (let row = 0; row < 11; row += 1) {
      const y = WATERLINE + 13 + row * 14 + ((j * 5) % 14);
      if (y > WATERLINE + 160) continue;
      const cut = wobble(lineTo(x0 - 190, y, x0 + 190, y + 1, 6), 1.6, 0.11, row * 1.9 + j * 0.7);
      draw(session, cel.paint, sized(pen, 2.6 + (row % 3) * 1.1), band, pressed(cut, 0.6));
    }
    // The near side of each ring, and the bright line where the hull meets the water.
    for (const ring of rings) {
      const turnOf = ring.seed * 0.37;
      for (const [from, to] of [
        [0.05, 0.3],
        [0.36, 0.62],
        [0.68, 0.95],
      ]) {
        ringArc(ring, Math.PI * from + 0.1 * Math.sin(turnOf + 2), Math.PI * to + 0.1 * Math.sin(turnOf + 3));
      }
    }
    draw(session, cel.paint, sized(brushPen, 5), mix(band, paper, 0.72), taper(lapTop.slice(1, -1), 0.3, 0.85));

    // The dragonfly: wings first, up and down by turns in the air, laid back once it has settled.
    const fly = dragonflyAt(f);
    const along = (reach, across = 0) => ({ x: fly.x + fly.facing * reach, y: fly.y + across });
    const wingTone = mix(color("#fffaf0"), cool, 0.1);
    const wingRoot = along(6, -4);
    /** One wing from the thorax; `back` is its angle from straight up, toward the tail. */
    const wing = (back, length, seed) => {
      const tip = { x: wingRoot.x - fly.facing * Math.sin(back) * length, y: wingRoot.y - Math.cos(back) * length };
      const shape = limb([wingRoot, { x: lerp(wingRoot.x, tip.x, 0.55), y: lerp(wingRoot.y, tip.y, 0.55) }, tip], [5, 15, 9]);
      part(session, cel, shape, wingTone, { edge: mix(ink, cool, 0.3), quill: sized(brushPen, 2.8), seed: j + seed, nib: 4, shake: 0.4 });
    };
    const raised = j % 2 === 0;
    const settling = !fly.flying && fly.settledFor < 9;
    const wingSet = fly.flying
      ? raised
        ? [[0.44, 56], [-0.16, 62]]
        : [[2.05, 50], [2.6, 46]]
      : settling && raised
        ? [[0.7, 56], [0.3, 62]]
        : [[1.26, 58], [0.98, 62]];
    wingSet.forEach(([back, length], index) => wing(back, length, index * 7));
    const tailDrop = fly.flying ? 5 : 9;
    part(session, cel, limb([along(14, -1), along(-18, 1), along(-66, tailDrop)], [11, 8, 4.5]), washRed, { edge: ink, quill: fineQuill, seed: j, nib: 4, shake: 0.4 });
    part(session, cel, oval(along(22).x, along(22).y - 2, 9, 8, 0, 16), mix(washRed, ink, 0.45), { edge: ink, quill: fineQuill, seed: j + 1, nib: 4, shake: 0.4 });

    session.setExposure(scene, boatPlane, f, 3, drawing);
  }

  // ---- Reeds at the near bank, dark against the light, moving on sixes.
  const reedPlane = addPlane(session, scene, "Reeds", "overlay");
  const reedTone = mix(mix(indigo, ink, 0.5), sepia, 0.2);
  const reedSeed = seeded(44);
  const reeds = [];
  for (const [from, to, count, tall, side] of [
    [-30, 200, 12, 800, 1],
    [1730, 1960, 9, 540, -1],
  ]) {
    for (let index = 0; index < count; index += 1) {
      reeds.push({
        x: lerp(from, to, reedSeed()),
        height: tall * (0.42 + reedSeed() * 0.58),
        lean: (reedSeed() * 0.2 - 0.06) * side,
        curl: (0.1 + reedSeed() * 0.16) * (reedSeed() < 0.7 ? side : -side),
        start: reedSeed() * 6,
        kind: index % 3,
      });
    }
  }
  for (let k = 0; k < 4; k += 1) {
    const drawing = session.newDrawing(`R${k + 1}`);
    const cel = sheet(session, drawing);
    for (const reed of reeds) {
      const sway = reed.lean + 0.03 * Math.sin((Math.PI * 2 * k) / 4 + reed.start);
      const root = { x: reed.x, y: 1100 };
      if (reed.kind === 0) {
        // A reed mace: a straight stalk, its brown head and the spike above it.
        const tip = { x: root.x + reed.height * sway, y: root.y - reed.height };
        const stalk = spline([root, { x: root.x + reed.height * sway * 0.4, y: root.y - reed.height * 0.55 }, tip], false, 10);
        draw(session, cel.ink, sized(brushPen, 8), reedTone, taper(stalk, 0.3, 0.85, 0.06));
        const head = stalk.filter((_, index) => index >= stalk.length * 0.7 && index <= stalk.length * 0.9);
        solid(session, cel.ink, pen, reedTone, limb(head, 21), 6);
      } else {
        // A leaf: broad at the foot, arching over to a point.
        const bend = sway + reed.curl * (1 + 0.5 * Math.sin((Math.PI * 2 * k) / 4 + reed.start + 1));
        const leaf = spline(
          [
            root,
            { x: root.x + reed.height * sway * 0.4, y: root.y - reed.height * 0.5 },
            { x: root.x + reed.height * (sway * 0.8 + bend * 0.3), y: root.y - reed.height * 0.82 },
            { x: root.x + reed.height * (sway + bend), y: root.y - reed.height * 0.9 },
          ],
          false,
          10,
        );
        draw(session, cel.ink, sized(brushPen, reed.kind === 1 ? 17 : 12), reedTone, taper(leaf, 0.08, 0.9, 0.14));
      }
    }
    for (let frame = k * 6; frame < frames; frame += 24) {
      session.setExposure(scene, reedPlane, frame, 6, drawing);
    }
  }
  stage(session, scene, reedPlane, { depth: 0.8 });

  // The camera goes with the boat and leans in as it slows.
  session.setKey(scene, { frame: 0, x: 926, y: 560, zoom: 1.06, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: frames - 1, x: 1016, y: 560, zoom: 1.13, rotation: 0, ease: "inOutSine" });
  return finished(session);
}

// ---------------------------------------------------------------------------------------------
// Kite: eight seconds on the hill, two figures of eight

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
      "A finished eight-second loop. A child on the hilltop flies a kite through two figures of eight: forty-eight drawings on twos for the flyer and forty-eight for the kite, whose tail follows a beat behind it. The wind takes the scarf and the grass the same way, and the camera leans toward the kite and back.",
  });
  const scene = session.film().scenes[0].id;
  paintFirst(session);
  const paper = color("#faf4e8");
  const peach = color("#f6c7a8");
  const rose = color("#e8a0a8");
  const lavender = color("#b9a6cf");
  const sky = color("#a8c8e0");
  const sage = color("#b5c9a8");
  const butter = color("#f2df9e");
  const umber = color("#7a5c48");
  const charcoal = color("#3c3a38");
  const white = color("#ffffff");
  // The palette's sky, rose, butter and sage, each taken further for a clear windy noon.
  const azure = color("#6aa5d6");
  const coral = color("#e2605c");
  const gold = color("#f0c456");
  const meadow = color("#7fa772");
  const slate = mix(lavender, charcoal, 0.62);
  const fineQuill = sized(brushPen, 4.6);
  const TURN = 48;

  // ---- The sky behind everything, on the camera's own plane. The clouds' plane is painted with
  // the same sky and sits at another depth, so there are always two whole skies behind the
  // picture and no camera position can open a gap to the bare field.
  const skyPlane = firstPlane(session, scene, "Sky");
  const skyDrawing = session.newDrawing("Sky");
  const skyTop = mix(azure, sky, 0.2);
  const skyLow = mix(sky, paper, 0.72);
  gradedAll(session, skyDrawing, skyTop, skyLow, 800);
  session.setExposure(scene, skyPlane, 0, frames, skyDrawing);

  // ---- Clouds, a long way off: flat rounds run together, with a cooler underside.
  const cloudPlane = addPlane(session, scene, "Clouds", "background");
  const cloudDrawing = session.newDrawing("Clouds");
  gradedAll(session, cloudDrawing, skyTop, skyLow, 800);
  const clouds = sheet(session, cloudDrawing);
  const cloudLight = mix(paper, white, 0.7);
  const cloudShade = mix(sky, paper, 0.5);
  for (const [cx, cy, w] of [
    [330, 250, 420],
    [860, 130, 300],
    [1330, 420, 520],
    [1730, 190, 340],
    [640, 520, 360],
    [1820, 560, 300],
  ]) {
    const lobes = [
      [0, 0, 0.5, 0.1],
      [-0.2, -0.07, 0.2, 0.12],
      [0.06, -0.12, 0.25, 0.17],
      [0.28, -0.05, 0.17, 0.1],
    ];
    for (const [dx, dy, rx, ry] of lobes) {
      solid(session, clouds.paint, pen, cloudShade, oval(cx + w * dx, cy + w * (dy + 0.035), w * rx, w * ry, 0, 40), 12);
    }
    for (const [dx, dy, rx, ry] of lobes) {
      solid(session, clouds.paint, pen, cloudLight, oval(cx + w * dx, cy + w * dy, w * rx, w * ry * 0.92, 0, 40), 12);
    }
  }
  session.setExposure(scene, cloudPlane, 0, frames, cloudDrawing);
  stage(session, scene, cloudPlane, { depth: 8 });

  // ---- The country beyond: two ridges, hedges, a farm.
  const farPlane = addPlane(session, scene, "Far hills", "background");
  const farDrawing = session.newDrawing("Far hills");
  const far = sheet(session, farDrawing);
  const rolling = (level, swell, a, b) => {
    const top = [];
    for (let x = -60; x <= 1980; x += 30) {
      top.push({ x, y: level - swell * (Math.sin(x * 0.0031 + a) * 0.6 + Math.sin(x * 0.0073 + b) * 0.4) });
    }
    return top;
  };
  const closedBelow = (top) => [...top, { x: 1980, y: 1120 }, { x: -60, y: 1120 }, { ...top[0] }];
  const farTone = mix(mix(sky, sage, 0.4), paper, 0.3);
  const midTone = mix(mix(sage, sky, 0.22), paper, 0.1);
  const farRidge = rolling(700, 34, 0.6, 2.2);
  const midRidge = rolling(772, 30, 3.4, 0.4);
  solid(session, far.paint, pen, farTone, closedBelow(farRidge), 14);
  solid(session, far.paint, pen, midTone, closedBelow(midRidge), 14);
  // Round trees stand along the nearer ridge.
  const hedgeTone = mix(midTone, meadow, 0.45);
  for (const [x, size] of [
    [150, 26],
    [196, 20],
    [470, 24],
    [1020, 28],
    [1066, 20],
    [1108, 24],
    [1500, 22],
    [1790, 27],
    [1836, 19],
  ]) {
    const y = pathHeight(midRidge, x);
    solid(session, far.paint, pen, hedgeTone, oval(x, y - size * 0.5, size, size * 0.86, 0, 24), 6);
  }
  // The farm: a white gable and a coral roof.
  const farmX = 1262;
  const farmY = pathHeight(midRidge, farmX) + 4;
  solid(session, far.paint, pen, mix(paper, white, 0.4), box(farmX - 22, farmY - 24, farmX + 22, farmY), 5);
  solid(session, far.paint, pen, mix(coral, paper, 0.25), [{ x: farmX - 28, y: farmY - 23 }, { x: farmX - 14, y: farmY - 42 }, { x: farmX + 14, y: farmY - 42 }, { x: farmX + 28, y: farmY - 23 }, { x: farmX - 28, y: farmY - 23 }], 5);
  session.setExposure(scene, farPlane, 0, frames, farDrawing);
  stage(session, scene, farPlane, { depth: 3 });

  // ---- The hill the flyer stands on.
  const hillPlane = addPlane(session, scene, "Hill", "background");
  const hillDrawing = session.newDrawing("Hill");
  const hill = sheet(session, hillDrawing);
  const crest = spline(
    [
      { x: -60, y: 880 },
      { x: 200, y: 800 },
      { x: 500, y: 742 },
      { x: 800, y: 770 },
      { x: 1160, y: 846 },
      { x: 1540, y: 912 },
      { x: 1980, y: 952 },
    ],
    false,
    12,
  );
  const hillY = (x) => pathHeight(crest, x);
  const hillTone = mix(sage, meadow, 0.55);
  const hillLight = mix(hillTone, butter, 0.4);
  const hillDark = mix(hillTone, meadow, 0.6);
  solid(session, hill.paint, pen, hillTone, closedBelow(crest), 16);
  // The sun is high on the left: the crest catches it, and the hill darkens down its far side.
  const lit = crest.filter((point) => point.x >= 60 && point.x <= 760);
  solid(
    session,
    hill.paint,
    pen,
    hillLight,
    [...lit, ...lit.slice().reverse().map((point, index, all) => ({ x: point.x, y: point.y + 46 * Math.sin((Math.PI * index) / (all.length - 1)) + 4 }))],
    8,
  );
  const lee = [];
  for (let x = 700; x <= 1980; x += 40) lee.push({ x, y: hillY(x) + 70 + 26 * Math.sin(x * 0.006) + smooth(1100, 700, x) * 260 });
  solid(session, hill.paint, pen, hillDark, [...lee, { x: 1980, y: 1120 }, { x: 700, y: 1120 }, { ...lee[0] }], 12);
  // The path the flyer came up by.
  const pathAt = (t) => ({ x: lerp(1240, 600, Math.pow(t, 0.8)) + 120 * Math.sin(t * 3.4) * (1 - t), y: lerp(1100, hillY(600) + 16, t) });
  const pathLeft = [];
  const pathRight = [];
  for (let step = 0; step <= 24; step += 1) {
    const t = step / 24;
    const at = pathAt(t);
    const half = lerp(64, 7, Math.pow(t, 0.7));
    pathLeft.push({ x: at.x - half, y: at.y });
    pathRight.push({ x: at.x + half, y: at.y });
  }
  solid(session, hill.paint, pen, mix(butter, paper, 0.45), [...pathLeft, ...pathRight.reverse(), { ...pathLeft[0] }], 7);
  // Tufts, lighter on the sunny side, and the flowers of a dry June.
  const tuftSeed = seeded(12);
  for (let index = 0; index < 150; index += 1) {
    const x = tuftSeed() * 1940 - 10;
    const top = hillY(x);
    const y = top + 26 + Math.pow(tuftSeed(), 1.4) * (1010 - top);
    const size = 9 + ((y - top) / 300) * 16 + tuftSeed() * 6;
    const tone = tuftSeed() < 0.4 ? hillLight : mix(hillDark, meadow, 0.5);
    for (const lean of [-0.5, 0.1, 0.7]) {
      const tip = { x: x + (lean + 0.5) * size * 0.9, y: y - size * (1 - Math.abs(lean) * 0.3) };
      draw(session, hill.paint, sized(brushPen, 4.5), tone, taper([{ x: x + lean * 4, y }, { x: lerp(x, tip.x, 0.5) + 1, y: lerp(y, tip.y, 0.55) }, tip], 0.15, 0.78, 0.12));
    }
  }
  for (let index = 0; index < 46; index += 1) {
    const x = tuftSeed() * 1900 + 10;
    const top = hillY(x);
    const y = top + 34 + tuftSeed() * (990 - top);
    const size = 3.4 + ((y - top) / 300) * 3.6;
    solid(session, hill.paint, pen, [white, butter, rose, white][index % 4], oval(x, y, size, size * 0.8, 0, 12), 3);
  }
  session.setExposure(scene, hillPlane, 0, frames, hillDrawing);

  // ---- The kite's path: across and down through the middle, up round the outside.
  const CENTRE = { x: 1300, y: 318 };
  const kiteAt = (turn) => {
    const a = Math.PI * 2 * (turn + 0.31);
    return { x: CENTRE.x + 320 * Math.sin(a), y: CENTRE.y + 128 * Math.sin(2 * a), sideways: Math.cos(a) };
  };
  const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
  const towards = (from, to, distance) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: from.x + ((to.x - from.x) / length) * distance, y: from.y + ((to.y - from.y) / length) * distance };
  };
  /** A two-part limb from `from` to `to`, bending below the line between them. */
  const bend = (from, to, upper, lower) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy) || 1;
    const d = Math.min(length, (upper + lower) * 0.999);
    const along = (upper * upper - lower * lower + d * d) / (2 * d);
    const off = Math.sqrt(Math.max(0, upper * upper - along * along));
    return { x: from.x + (dx / length) * along - (dy / length) * off, y: from.y + (dy / length) * along + (dx / length) * off };
  };

  // The flyer stands just over the crest, feet apart, and gives a little to every pull.
  const STAND = 566;
  const backFoot = { x: STAND - 44, y: hillY(STAND - 44) + 4 };
  const frontFoot = { x: STAND + 36, y: hillY(STAND + 36) + 4 };
  const poseAt = (k) => {
    const turn = k / TURN;
    const target = kiteAt(turn);
    // How far out the kite is, a little late: the flyer leans back as it goes and follows it in.
    const out = Math.sin(Math.PI * 2 * (turn + 0.31 - 0.035));
    const dive = Math.sin(Math.PI * 4 * (turn + 0.31 - 0.03));
    const lean = -0.15 - 0.075 * out;
    const hip = { x: STAND - 2 - 9 * out, y: hillY(STAND) - 128 + 6 * out + 3 * dive };
    const neck = { x: hip.x + Math.sin(lean) * 104, y: hip.y - Math.cos(lean) * 104 };
    const head = { x: neck.x + Math.sin(lean * 0.4) * 44 + 4, y: neck.y - 44 };
    const shoulder = { x: neck.x + 4, y: neck.y + 22 };
    const nearHand = towards(shoulder, target, 90 - 8 * out);
    const farHand = towards({ x: nearHand.x + 3, y: nearHand.y - 5 }, target, 30);
    const look = Math.atan2(target.y - head.y, target.x - head.x);
    return { turn, target, out, dive, lean, hip, neck, head, shoulder, nearHand, farHand, look };
  };

  // ---- The flyer.
  const flyerPlane = addPlane(session, scene, "Flyer", "character");
  const coat = gold;
  const coatShade = mix(gold, umber, 0.32);
  const skin = mix(peach, paper, 0.15);
  const hairTone = mix(umber, charcoal, 0.45);
  for (let k = 0; k < TURN; k += 1) {
    const drawing = session.newDrawing(`F${String(k + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    const pose = poseAt(k);
    const { hip, neck, head, shoulder, nearHand, farHand, look } = pose;
    const lined = (seed) => ({ edge: charcoal, quill: fineQuill, seed: k * 5 + seed, shake: 0.8 });
    const at = (base, dx, dy) => ({ x: base.x + dx, y: base.y + dy });
    // The wind comes in gusts: six flutters of cloth to one figure of eight.
    const flutter = (Math.PI * 2 * k) / 8;

    // The shadow lies down the slope, away from the sun.
    solid(session, cel.paint, pen, hillDark, turned(oval(STAND + 86, hillY(STAND + 86) + 14, 104, 13, 0, 30), { x: STAND + 86, y: hillY(STAND + 86) + 14 }, 0.1), 6);

    const arm = (hand, sleeve, seed) => {
      const elbow = bend(shoulder, hand, 48, 46);
      part(session, cel, limb(spline([shoulder, elbow, hand], false, 8), [30, 26, 21]), sleeve, lined(seed));
      part(session, cel, oval(hand.x, hand.y, 12, 11, 0, 18), skin, { ...lined(seed + 1), nib: 5 });
    };
    const leg = (foot, trousers, boot, seed) => {
      const ankle = { x: foot.x - 2, y: foot.y - 20 };
      const knee = bend(ankle, hip, 66, 68);
      part(session, cel, limb(spline([hip, knee, ankle], false, 8), [40, 33, 25]), trousers, lined(seed));
      const bootShape = spline(
        [at(foot, -17, -1), at(foot, -19, -22), at(foot, -11, -40), at(foot, 12, -40), at(foot, 19, -24), at(foot, 42, -17), at(foot, 53, -7), at(foot, 50, 0), at(foot, 14, 1), at(foot, -13, 0)],
        true,
        6,
      );
      part(session, cel, bootShape, boot, { ...lined(seed + 1), nib: 5 });
    };

    arm(farHand, coatShade, 1);
    leg(backFoot, mix(slate, charcoal, 0.3), mix(umber, charcoal, 0.4), 3);
    leg(frontFoot, slate, umber, 5);

    // The hood lies on the back of the neck, and the coat's skirt is blown out ahead.
    part(session, cel, oval(neck.x - 25, neck.y + 8, 15, 21, -0.3, 20), coatShade, { ...lined(6), nib: 6 });
    const hem = 10 * Math.sin(flutter - 0.6);
    const flap = 6 * Math.sin(flutter + 0.9);
    const coatShape = spline(
      [
        at(neck, -17, 0),
        at(neck, -34, 22),
        at(hip, -35, -44),
        at(hip, -40, -2),
        at(hip, -45 + hem * 0.3, 32),
        at(hip, 2 + hem * 0.8, 44),
        at(hip, 54 + hem * 1.5, 30 + flap),
        at(hip, 34, -26),
        at(neck, 31, 54),
        at(neck, 21, 4),
      ],
      true,
      7,
    );
    part(session, cel, coatShape, coat, { ...lined(7), nib: 9 });
    // The back of the coat is out of the sun.
    solid(
      session,
      cel.paint,
      pen,
      coatShade,
      spline([at(neck, -27, 26), at(hip, -29, -44), at(hip, -34, -2), at(hip, -38 + hem * 0.3, 27), at(hip, -18 + hem * 0.4, 33), at(hip, -17, -40), at(neck, -12, 30)], true, 6),
      5,
    );

    // The scarf's end streams out under the arms, each part a little later than the one before.
    const tail = [];
    for (let index = 0; index <= 8; index += 1) {
      const t = index / 8;
      tail.push({
        x: neck.x + 18 + 118 * t + 5 * Math.sin(flutter - 2.2 * t),
        y: neck.y + 14 + 30 * t + (2 + 15 * t) * Math.sin(flutter - 4.4 * t + 0.8),
      });
    }
    part(session, cel, limb(spline(tail, false, 5), [17, 17, 15, 11]), coral, lined(9));
    for (const t of [0.7, 0.88]) {
      const index = Math.round(t * 8);
      const here = tail[index];
      const next = tail[Math.min(8, index + 1)];
      const angle = Math.atan2(next.y - here.y, next.x - here.x) + Math.PI / 2;
      draw(session, cel.paint, sized(pen, 6), paper, pressed(lineTo(here.x - Math.cos(angle) * 5, here.y - Math.sin(angle) * 5, here.x + Math.cos(angle) * 5, here.y + Math.sin(angle) * 5, 4), 0.6));
    }

    // The head, turned up to the kite: the nose first, so the face's own edge closes over it.
    const R = 38;
    const face = (angle, reach) => ({ x: head.x + Math.cos(look + angle) * R * reach, y: head.y + Math.sin(look + angle) * R * reach });
    part(session, cel, oval(face(0.12, 1).x, face(0.12, 1).y, 9, 7, look, 16), skin, { ...lined(11), nib: 4 });
    part(session, cel, oval(head.x, head.y, R, R, 0, 44), skin, lined(12));
    solid(session, cel.paint, pen, mix(rose, peach, 0.35), oval(face(0.55, 0.5).x, face(0.55, 0.5).y, 9, 7, 0, 14), 4);
    // Hair over the crown and down the back of the head, and a quiff the wind keeps lifting.
    const cap = [];
    for (let step = 0; step <= 18; step += 1) {
      const angle = lerp(-1.0, -1.0 - Math.PI - 0.12, step / 18);
      cap.push(face(angle, 1.07));
    }
    for (let step = 0; step <= 8; step += 1) {
      const angle = lerp(-1.0 - Math.PI - 0.12, -1.0, step / 8);
      cap.push(face(angle, 0.62 + 0.26 * Math.sin((Math.PI * step) / 8)));
    }
    cap.push({ ...cap[0] });
    const lift = 0.1 * Math.sin(flutter + 0.4);
    const quiff = spline([face(-2.1, 1.0), face(-1.62, 1.26 + lift), face(-1.12, 1.5 + lift * 1.6), face(-0.78, 1.36 + lift * 2.2), face(-0.9, 1.12), face(-1.3, 0.92)], true, 6);
    part(session, cel, quiff, hairTone, { ...lined(14), nib: 5 });
    part(session, cel, cap, hairTone, { ...lined(13), nib: 6 });
    solid(session, cel.paint, pen, hairTone, quiff, 5);
    solid(session, cel.ink, pen, charcoal, oval(face(-0.34, 0.6).x, face(-0.34, 0.6).y, 4.2, 5.8, look, 12), 3);
    // Laughing.
    draw(session, cel.ink, sized(brushPen, 5), charcoal, taper(spline([face(0.36, 0.7), face(0.62, 0.84), face(0.9, 0.64)], false, 6), 0.45, 0.8));
    part(session, cel, limb([at(neck, -21, -7), at(neck, 2, 1), at(neck, 25, -5)], 24), coral, lined(15));

    arm(nearHand, coat, 17);
    // The winder, held across the line.
    const lineAngle = Math.atan2(pose.target.y - nearHand.y, pose.target.x - nearHand.x) + Math.PI / 2;
    const across = { x: Math.cos(lineAngle) * 17, y: Math.sin(lineAngle) * 17 };
    part(session, cel, limb([{ x: nearHand.x - across.x, y: nearHand.y - across.y }, { x: nearHand.x + across.x, y: nearHand.y + across.y }], 10), umber, { ...lined(19), nib: 4 });

    for (let frame = k * 2; frame < frames; frame += TURN * 2) {
      session.setExposure(scene, flyerPlane, frame, 2, drawing);
    }
  }

  // ---- The kite, its line and its tail.
  const kitePlane = addPlane(session, scene, "Kite", "character");
  // The tail is a chain: every link is pulled along by the one above it and pushed by the wind,
  // so a turn of the kite runs down it over the next half second. Three turns bring it to the
  // shape it keeps, and the third is the one drawn.
  const LINKS = 13;
  const LINK = 31;
  const anchorAt = (k) => {
    const { centre, axis } = kiteFrame(k);
    return { x: centre.x - axis.x * 112, y: centre.y - axis.y * 112 };
  };
  function kiteFrame(k) {
    const turn = k / TURN;
    const centre = kiteAt(turn);
    // The nose leans the way the kite is travelling.
    const tilt = 0.12 + 0.5 * centre.sideways;
    return { centre, axis: { x: Math.sin(tilt), y: -Math.cos(tilt) }, wing: { x: Math.cos(tilt), y: Math.sin(tilt) } };
  }
  let chain = Array.from({ length: LINKS + 1 }, (_, index) => {
    const start = anchorAt(0);
    return { x: start.x + index * LINK * 0.5, y: start.y + index * LINK * 0.86 };
  });
  const tails = [];
  for (let step = 0; step < TURN * 3; step += 1) {
    const k = step % TURN;
    const next = [anchorAt(k)];
    for (let index = 1; index <= LINKS; index += 1) {
      const want = { x: chain[index].x + 12, y: chain[index].y + 29 };
      next.push(towards(next[index - 1], want, LINK));
    }
    chain = next;
    if (step >= TURN * 2) tails[k] = next;
  }

  for (let k = 0; k < TURN; k += 1) {
    const drawing = session.newDrawing(`K${String(k + 1).padStart(2, "0")}`);
    const cel = sheet(session, drawing);
    const pose = poseAt(k);
    const { centre, axis, wing } = kiteFrame(k);
    const local = (along, across) => ({ x: centre.x + axis.x * along + wing.x * across, y: centre.y + axis.y * along + wing.y * across });
    const nose = local(86, 0);
    const foot = local(-112, 0);
    const left = local(10, -74);
    const right = local(10, 74);
    const cross = local(10, 0);

    // The line sags a little, and more when the kite comes in toward the flyer.
    const from = pose.nearHand;
    const middle = { x: lerp(from.x, cross.x, 0.5), y: lerp(from.y, cross.y, 0.5) + 30 - 16 * pose.out };
    const string = [];
    for (let step = 0; step <= 40; step += 1) {
      const t = step / 40;
      const u = 1 - t;
      string.push({ x: u * u * from.x + 2 * u * t * middle.x + t * t * cross.x, y: u * u * from.y + 2 * u * t * middle.y + t * t * cross.y });
    }
    draw(session, cel.ink, sized(pen, 2.6), mix(charcoal, sky, 0.25), pressed(string, 0.6));

    // The tail, with a ripple running down it, and its bows.
    const links = tails[k].map((point, index, all) => {
      if (index === 0) return point;
      const before = all[index - 1];
      const length = Math.hypot(point.x - before.x, point.y - before.y) || 1;
      const wave = index * 1.5 * Math.sin(index * 0.9 - (Math.PI * 2 * k) / 6);
      return { x: point.x - ((point.y - before.y) / length) * wave, y: point.y + ((point.x - before.x) / length) * wave };
    });
    const ribbon = spline(links, false, 6);
    draw(session, cel.ink, sized(brushPen, 6), charcoal, taper(ribbon, 0.3, 0.78, 0.05));
    for (const [count, index] of [2, 4, 6, 8, 10, 12].entries()) {
      const here = links[index];
      const before = links[index - 1];
      const length = Math.hypot(here.x - before.x, here.y - before.y) || 1;
      const t = { x: (here.x - before.x) / length, y: (here.y - before.y) / length };
      const twist = 0.5 * Math.sin((Math.PI * 2 * k) / 6 + count * 1.9);
      const n = { x: -t.y * Math.cos(twist) + t.x * Math.sin(twist), y: t.x * Math.cos(twist) + t.y * Math.sin(twist) };
      const size = 21 - count * 1.2;
      for (const sign of [-1, 1]) {
        const bow = [
          here,
          { x: here.x + sign * n.x * size + t.x * size * 0.5, y: here.y + sign * n.y * size + t.y * size * 0.5 },
          { x: here.x + sign * n.x * size - t.x * size * 0.5, y: here.y + sign * n.y * size - t.y * size * 0.5 },
          { ...here },
        ];
        part(session, cel, bow, count % 2 === 0 ? coral : gold, { edge: charcoal, quill: sized(brushPen, 3.6), seed: k + count, nib: 4, shake: 0.5 });
      }
    }

    // The kite: four panels on two spars.
    const outline = [nose, right, foot, left, { ...nose }];
    solid(session, cel.ink, vinylEraser, coral, outline, 10);
    solid(session, cel.paint, pen, coral, [nose, cross, left, { ...nose }], 8);
    solid(session, cel.paint, pen, gold, [nose, right, cross, { ...nose }], 8);
    solid(session, cel.paint, pen, gold, [cross, foot, left, { ...cross }], 8);
    solid(session, cel.paint, pen, coral, [cross, right, foot, { ...cross }], 8);
    // The sun is behind the left shoulder: the lee panels sit a tone down.
    solid(session, cel.paint, pen, mix(coral, umber, 0.3), [cross, local(10, 40), local(-62, 0), { ...cross }], 5);
    solid(session, cel.paint, pen, mix(gold, umber, 0.22), [cross, local(52, 0), local(10, 44), { ...cross }], 5);
    draw(session, cel.ink, sized(brushPen, 4.5), charcoal, pressed(dense([nose, foot], 5), 0.55));
    draw(session, cel.ink, sized(brushPen, 4.5), charcoal, pressed(dense([left, right], 5), 0.55));
    draw(session, cel.ink, sized(brushPen, 7), charcoal, taper(boil(dense(outline, 6), 0.9, k * 3 + 1, 120), 0.5, 0.78, 0.5));

    for (let frame = k * 2; frame < frames; frame += TURN * 2) {
      session.setExposure(scene, kitePlane, frame, 2, drawing);
    }
  }

  // ---- The long grass at our feet, leaning with the wind, on sixes.
  const grassPlane = addPlane(session, scene, "Grass", "overlay");
  const nearTone = mix(meadow, charcoal, 0.42);
  const nearLight = mix(meadow, sage, 0.25);
  const bladeSeed = seeded(8);
  const bladeList = Array.from({ length: 120 }, (_, index) => ({
    at: bladeSeed(),
    height: 46 + bladeSeed() * 120,
    lean: 0.18 + bladeSeed() * 0.5,
    start: bladeSeed() * 6,
    light: index % 5 === 0,
    flower: index % 9 === 4 ? [coral, white, gold][index % 3] : null,
  }));
  const floorAt = (x) => 1022 + Math.sin(x * 0.0045 + 0.6) * 16;
  for (let k = 0; k < 4; k += 1) {
    const drawing = session.newDrawing(`G${k + 1}`);
    const cel = sheet(session, drawing);
    const floorLine = [];
    for (let x = -60; x <= 1980; x += 60) floorLine.push({ x, y: floorAt(x) });
    solid(session, cel.paint, pen, nearTone, [...floorLine, { x: 1980, y: 1120 }, { x: -60, y: 1120 }, { ...floorLine[0] }], 14);
    for (const blade of bladeList) {
      const x = blade.at * 1980 - 30;
      const root = { x, y: floorAt(x) + 6 };
      const sway = blade.lean + 0.15 * Math.sin((Math.PI * 2 * k) / 4 + blade.start);
      const tip = { x: root.x + blade.height * sway, y: root.y - blade.height };
      const shape = spline([root, { x: root.x + blade.height * 0.25 * sway, y: root.y - blade.height * 0.62 }, tip], false, 6);
      draw(session, cel.ink, sized(brushPen, blade.flower ? 4.5 : 8), blade.light ? nearLight : nearTone, taper(shape, 0.1, 0.85, 0.1));
      if (blade.flower) {
        solid(session, cel.ink, pen, blade.flower, oval(tip.x, tip.y, 9, 8, 0, 14), 4);
        solid(session, cel.ink, pen, blade.flower === gold ? umber : gold, oval(tip.x, tip.y, 2.6, 2.6, 0, 8), 2);
      }
    }
    for (let frame = k * 6; frame < frames; frame += 24) {
      session.setExposure(scene, grassPlane, frame, 6, drawing);
    }
  }
  stage(session, scene, grassPlane, { depth: 0.8 });

  // The camera leans toward the kite and comes back, so the loop closes on itself.
  session.setKey(scene, { frame: 0, x: 960, y: 540, zoom: 1.04, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: 96, x: 1000, y: 534, zoom: 1.09, rotation: 0, ease: "inOutSine" });
  session.setKey(scene, { frame: frames - 1, x: 960, y: 540, zoom: 1.04, rotation: 0, ease: "inOutSine" });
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
