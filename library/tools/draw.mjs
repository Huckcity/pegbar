/**
 * Drawing helpers shared by the template builder and the validator.
 *
 * These go through the same session methods the application uses: a stroke begins with one
 * sample, extends with the rest, and ends. Nothing here touches a raster directly.
 */

import { readLibraryJson } from "./engine.mjs";

/** A pointer sample in film pixels. */
export function sample(x, y, pressure = 0.5, timeMs = 0) {
  return {
    x,
    y,
    pressure,
    tiltX: 0,
    tiltY: 0,
    timeMs,
    pointer: "pen",
  };
}

/** A colour from `#rrggbb` or an `{r,g,b,a}` object. */
export function color(value) {
  if (typeof value !== "string") return { a: 255, ...value };
  const hex = value.replace("#", "");
  const byte = (index) => Number.parseInt(hex.slice(index, index + 2), 16);
  return { r: byte(0), g: byte(2), b: byte(4), a: 255 };
}

/** Load a brush by its file name without the extension. */
export async function loadBrush(name) {
  return readLibraryJson(`brushes/${name}.json`);
}

/** Draw one stroke through the engine. Points are `{x, y, pressure?}`. */
export function stroke(session, target, brush, ink, points) {
  if (points.length === 0) return;
  for (const point of points) {
    if (
      !Number.isFinite(point.x) ||
      !Number.isFinite(point.y) ||
      !Number.isFinite(point.pressure ?? 0.5)
    ) {
      throw new Error(`a stroke point is not a finite number: ${JSON.stringify(point)}`);
    }
  }
  const first = points[0];
  const id = session.strokeBegin(
    target,
    brush,
    ink,
    sample(first.x, first.y, first.pressure ?? 0.5, 0),
  );
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    session.strokeExtend(
      id,
      sample(point.x, point.y, point.pressure ?? 0.5, index * 8),
    );
  }
  session.strokeEnd(id);
}

/** Points along a straight line. */
export function line(x1, y1, x2, y2, step = 4) {
  const distance = Math.hypot(x2 - x1, y2 - y1);
  const count = Math.max(2, Math.ceil(distance / step) + 1);
  return Array.from({ length: count }, (_, index) => {
    const t = index / (count - 1);
    return { x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t };
  });
}

/** Points around an ellipse. Angles are radians, clockwise on screen. */
export function ellipse(cx, cy, rx, ry, from = 0, to = Math.PI * 2, steps = 96) {
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = from + ((to - from) * index) / steps;
    return { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry };
  });
}

/** Points along a quadratic Bezier. */
export function quadratic(p0, p1, p2, steps = 48) {
  return Array.from({ length: steps + 1 }, (_, index) => {
    const t = index / steps;
    const u = 1 - t;
    return {
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    };
  });
}

/** Give every point a pressure from `pressureAt(t)`, t running 0..1. */
export function press(points, pressureAt) {
  return points.map((point, index) => ({
    ...point,
    pressure: pressureAt(points.length === 1 ? 0 : index / (points.length - 1)),
  }));
}

/** A gentle hand-made wobble, so lettering is not a plotter's. */
export function wobble(points, amplitude = 1.2, frequency = 0.035, seed = 0) {
  return points.map((point, index) => ({
    ...point,
    x: point.x + Math.sin(index * frequency + seed) * amplitude,
    y: point.y + Math.cos(index * frequency * 1.7 + seed) * amplitude * 0.7,
  }));
}

/** Draw a dashed run of points as separate strokes. */
export function dashed(session, target, brush, ink, points, dash = 14, gap = 10) {
  let run = [];
  let travelled = 0;
  let on = true;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    if (index > 0) {
      const previous = points[index - 1];
      travelled += Math.hypot(point.x - previous.x, point.y - previous.y);
    }
    if (on) run.push(point);
    if (travelled >= (on ? dash : gap)) {
      if (on && run.length > 1) stroke(session, target, brush, ink, run);
      run = [];
      travelled = 0;
      on = !on;
    }
  }
  if (on && run.length > 1) stroke(session, target, brush, ink, run);
}

/** Flood a blank channel with one colour. */
export function fillAll(session, drawing, channel, ink) {
  const target = { drawing, channel };
  session.fill(target, { x: 8, y: 8 }, ink, {
    tolerance: 255,
    gapClose: 0,
    contiguous: true,
    sampleAllChannels: false,
    feather: 0,
    opacity: 1,
  });
}

/** Edit the film snapshot and write it back. Used for the fields the session has no setter for. */
export function editFilm(session, edit) {
  const film = session.film();
  edit(film);
  session.setFilm(film);
  return film;
}

/** Ensure a drawing has a channel and return its stroke target. */
export function targetFor(session, drawing, channel) {
  session.ensureChannel(drawing, channel);
  return { drawing, channel };
}
