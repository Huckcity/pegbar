/**
 * Drawing helpers for the library's later sample films.
 *
 * `draw.mjs` lays a stroke down exactly as it is given. A film drawn that way shows the brush's
 * stabiliser: a corner is cut and a stroke stops short of its last point, because the stamped
 * point chases the pointer and never quite arrives. The helpers here draw the way a hand does:
 * a path is walked in small steps and the pen rests on its last point, so a shape closes and a
 * corner stays a corner. They also build the things a painted film is made of: flat shapes laid
 * in with a broad nib, limbs, soft-edged washes and lines that boil from one drawing to the next.
 *
 * Everything is deterministic. There is no `Math.random`; a wobble is a sum of sines keyed by a
 * seed, and a scatter comes from a seeded generator.
 */

import { stroke } from "./draw.mjs";

// ---------------------------------------------------------------------------------------------
// Numbers

/** A small seeded generator, for scattering stars, tufts and pebbles the same way every build. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (value, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, value));
/** Slow at both ends. */
export const ease = (t) => 0.5 - Math.cos(Math.PI * clamp(t)) / 2;
/** 0 below `a`, 1 above `b`, smooth between. */
export function smooth(a, b, value) {
  const t = clamp((value - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/** Blend two `{r,g,b,a}` colours. */
export function mix(from, to, t) {
  return {
    r: Math.round(lerp(from.r, to.r, t)),
    g: Math.round(lerp(from.g, to.g, t)),
    b: Math.round(lerp(from.b, to.b, t)),
    a: Math.round(lerp(from.a ?? 255, to.a ?? 255, t)),
  };
}

// ---------------------------------------------------------------------------------------------
// Paths

/** Walk a path in steps of about `step` pixels, carrying pressure along. */
export function dense(points, step = 3) {
  if (points.length < 2) return points.slice();
  const out = [{ ...points[0] }];
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    const count = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (let part = 1; part <= count; part += 1) {
      const t = part / count;
      const point = { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
      if (a.pressure !== undefined || b.pressure !== undefined) {
        point.pressure = lerp(a.pressure ?? 0.5, b.pressure ?? 0.5, t);
      }
      out.push(point);
    }
  }
  return out;
}

/** A smooth curve through control points (Catmull-Rom), open or closed. */
export function spline(controls, closed = false, steps = 14) {
  const n = controls.length;
  if (n < 3) return controls.slice();
  const at = (index) =>
    closed ? controls[((index % n) + n) % n] : controls[clamp(index, 0, n - 1)];
  const out = [];
  const spans = closed ? n : n - 1;
  for (let span = 0; span < spans; span += 1) {
    const p0 = at(span - 1);
    const p1 = at(span);
    const p2 = at(span + 1);
    const p3 = at(span + 2);
    for (let part = 0; part < steps; part += 1) {
      const t = part / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push({
        x:
          0.5 *
          (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
        y:
          0.5 *
          (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      });
    }
  }
  out.push(closed ? { ...out[0] } : { ...controls[n - 1] });
  return out;
}

/** A closed ellipse, optionally turned by `turn` radians. */
export function oval(cx, cy, rx, ry, turn = 0, steps = 72) {
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = (Math.PI * 2 * index) / steps;
    const x = Math.cos(angle) * rx;
    const y = Math.sin(angle) * ry;
    return { x: cx + x * cos - y * sin, y: cy + x * sin + y * cos };
  });
}

/** Turn points about a pivot. */
export function turned(points, pivot, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return points.map((point) => {
    const dx = point.x - pivot.x;
    const dy = point.y - pivot.y;
    return { ...point, x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
  });
}

/** Shift points. */
export function moved(points, dx, dy) {
  return points.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy }));
}

/** Scale points about a pivot. */
export function scaled(points, pivot, sx, sy = sx) {
  return points.map((point) => ({
    ...point,
    x: pivot.x + (point.x - pivot.x) * sx,
    y: pivot.y + (point.y - pivot.y) * sy,
  }));
}

/**
 * The hand's unevenness: a slow drift along the path. A different seed for each drawing makes a
 * held shape boil the way a redrawn one does.
 */
export function boil(points, amplitude = 1.6, seed = 0, wavelength = 90) {
  let travelled = 0;
  return points.map((point, index) => {
    if (index > 0) {
      travelled += Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y);
    }
    const u = (travelled / wavelength) * Math.PI * 2;
    return {
      ...point,
      x: point.x + amplitude * (Math.sin(u + seed * 1.7) * 0.6 + Math.sin(u * 2.3 + seed * 3.1) * 0.4),
      y: point.y + amplitude * (Math.cos(u * 1.3 + seed * 2.3) * 0.6 + Math.sin(u * 2.9 + seed * 0.7) * 0.4),
    };
  });
}

/** Pressure that swells in the middle and lifts at both ends, as a brush line does. */
export function taper(points, lo = 0.15, hi = 0.8, bias = 0.5) {
  const last = Math.max(1, points.length - 1);
  return points.map((point, index) => {
    const t = index / last;
    const hump = t < bias ? t / bias : (1 - t) / (1 - bias);
    return { ...point, pressure: lo + (hi - lo) * Math.sin((clamp(hump) * Math.PI) / 2) };
  });
}

/** One pressure for the whole path. */
export function pressed(points, pressure) {
  return points.map((point) => ({ ...point, pressure }));
}

// ---------------------------------------------------------------------------------------------
// Brushes

/** The same brush at another size, as dragging its size slider would give. */
export function sized(brush, size, minSize = null) {
  const ratio = brush.size > 0 ? brush.minSize / brush.size : 1;
  return { ...brush, size, minSize: minSize ?? Math.max(0.6, size * ratio) };
}

/** The same brush laid down more thinly or more heavily. */
export function thinned(brush, opacity) {
  return { ...brush, opacity };
}

// ---------------------------------------------------------------------------------------------
// Marks

/**
 * Draw a stroke as a hand would: in small steps, resting on the last point until the stabilised
 * tip has caught up, so the stroke ends where the path ends.
 */
export function draw(session, target, brush, ink, points, step = null) {
  if (points.length === 0) return;
  const stride = step ?? Math.max(1.5, Math.min(4, brush.size * 0.5));
  const path = dense(points, stride);
  const lag = clamp(brush.stabiliser ?? 0, 0, 0.95);
  if (lag > 0.01) {
    const rests = Math.min(14, Math.ceil(Math.log(0.04) / Math.log(lag)));
    const last = path[path.length - 1];
    for (let rest = 0; rest < rests; rest += 1) path.push({ ...last });
  }
  stroke(session, target, brush, ink, path);
}

/** The horizontal spans of a closed outline on the row `y` (even-odd). */
function spans(outline, y) {
  const crossings = [];
  for (let index = 0; index < outline.length; index += 1) {
    const a = outline[index];
    const b = outline[(index + 1) % outline.length];
    if (a.y === b.y) continue;
    if ((y >= a.y && y < b.y) || (y >= b.y && y < a.y)) {
      crossings.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
    }
  }
  crossings.sort((p, q) => p - q);
  const out = [];
  for (let index = 0; index + 1 < crossings.length; index += 2) {
    out.push([crossings[index], crossings[index + 1]]);
  }
  return out;
}

/**
 * Lay a flat shape in with a broad nib: once round the edge, then back and forth across the
 * inside, the way a cel is painted up to its line. `brush` is used at `nib` pixels wide.
 */
export function solid(session, target, brush, ink, outline, nib = 10) {
  // A filling nib does not need its stamps as close as a line does.
  const tip = { ...brush, size: nib, minSize: nib, spacing: Math.max(brush.spacing, 0.16) };
  // The nib's centre keeps half its width inside the outline, so its edge is the outline.
  const inner = inset(dense(outline, Math.max(3, nib * 0.4)), nib * 0.45);
  let top = Infinity;
  let bottom = -Infinity;
  for (const point of inner) {
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }
  const pitch = nib * 0.5;
  let rows = 0;
  for (let y = top + 0.01; y <= bottom; y += pitch) {
    for (const [left, right] of spans(inner, y)) {
      if (right - left < 0.5) continue;
      const row = rows % 2 === 0 ? [{ x: left, y }, { x: right, y }] : [{ x: right, y }, { x: left, y }];
      draw(session, target, tip, ink, pressed(row, 0.6), nib);
    }
    rows += 1;
  }
  draw(session, target, tip, ink, pressed(inner, 0.6), Math.max(2, nib * 0.3));
}

/** Move a closed outline inward by `distance` pixels, keeping its corners. */
export function inset(outline, distance) {
  // A closed path repeats its first point; work on the ring and close it again afterwards.
  const ring = outline.slice();
  const first = ring[0];
  const end = ring[ring.length - 1];
  if (ring.length > 1 && Math.hypot(first.x - end.x, first.y - end.y) < 1e-6) ring.pop();
  const n = ring.length;
  // The winding decides which side is inside.
  let area = 0;
  for (let index = 0; index < n; index += 1) {
    const a = ring[index];
    const b = ring[(index + 1) % n];
    area += a.x * b.y - b.x * a.y;
  }
  const sign = area > 0 ? 1 : -1;
  const unit = (from, to) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  };
  const moved = ring.map((point, index) => {
    const into = unit(ring[(index - 1 + n) % n], point);
    const out = unit(point, ring[(index + 1) % n]);
    // The inward normals of the two edges that meet here, and the mitre between them.
    const n1 = { x: -into.y * sign, y: into.x * sign };
    const n2 = { x: -out.y * sign, y: out.x * sign };
    let bx = n1.x + n2.x;
    let by = n1.y + n2.y;
    const length = Math.hypot(bx, by);
    if (length < 1e-6) return { ...point };
    bx /= length;
    by /= length;
    const reach = distance / Math.max(0.5, bx * n1.x + by * n1.y);
    return { ...point, x: point.x + bx * reach, y: point.y + by * reach };
  });
  moved.push({ ...moved[0] });
  return moved;
}

/**
 * The outline of a limb: a centre line with a width at each point, round at both ends. Give
 * `widths` one number or one per point.
 */
export function limb(centre, widths, cap = 6) {
  const path = dense(centre, 6);
  const widthAt = (index) => {
    if (typeof widths === "number") return widths;
    const t = (index / (path.length - 1)) * (widths.length - 1);
    const lo = Math.floor(t);
    const hi = Math.min(widths.length - 1, lo + 1);
    return lerp(widths[lo], widths[hi], t - lo);
  };
  const left = [];
  const right = [];
  for (let index = 0; index < path.length; index += 1) {
    const before = path[Math.max(0, index - 1)];
    const after = path[Math.min(path.length - 1, index + 1)];
    const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    const nx = -(after.y - before.y) / length;
    const ny = (after.x - before.x) / length;
    const half = widthAt(index) / 2;
    left.push({ x: path[index].x + nx * half, y: path[index].y + ny * half });
    right.push({ x: path[index].x - nx * half, y: path[index].y - ny * half });
  }
  // Each end is a half circle from one side round the tip to the other.
  const round = (centrePoint, from) => {
    const start = Math.atan2(from.y - centrePoint.y, from.x - centrePoint.x);
    const radius = Math.hypot(from.x - centrePoint.x, from.y - centrePoint.y);
    return Array.from({ length: cap - 1 }, (_, index) => {
      const angle = start - (Math.PI * (index + 1)) / cap;
      return { x: centrePoint.x + Math.cos(angle) * radius, y: centrePoint.y + Math.sin(angle) * radius };
    });
  };
  const end = path.length - 1;
  return [
    ...left,
    ...round(path[end], left[end]),
    ...right.reverse(),
    ...round(path[0], right[right.length - 1]),
    { ...left[0] },
  ];
}

/** A soft patch of colour: overlapping passes of a wide soft brush across an ellipse. */
export function glow(session, target, brush, ink, cx, cy, rx, ry, passes = 5) {
  for (let pass = 0; pass < passes; pass += 1) {
    const scale = 1 - pass / (passes + 1);
    draw(session, target, brush, ink, pressed(oval(cx, cy, rx * scale, ry * scale, 0, 40), 0.5), 8);
  }
  draw(session, target, brush, ink, pressed([{ x: cx - rx * 0.1, y: cy }, { x: cx + rx * 0.1, y: cy }], 0.5), 8);
}

/** Dry, grainy shading: loose parallel strokes across a box, at an angle. */
export function hatch(session, target, brush, ink, box, { angle = -0.5, gap = 14, seed = 0, pressure = 0.5 } = {}) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const reach = Math.hypot(box.w, box.h) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const random = seeded(seed + 17);
  for (let offset = -reach; offset <= reach; offset += gap) {
    const length = reach * (0.75 + random() * 0.25);
    const shift = (random() - 0.5) * gap * 0.6;
    const from = { x: cx - cos * length - sin * (offset + shift), y: cy - sin * length + cos * (offset + shift) };
    const to = { x: cx + cos * length - sin * (offset + shift), y: cy + sin * length + cos * (offset + shift) };
    const inside = (point) =>
      point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h;
    const run = dense([from, to], 6).filter(inside);
    if (run.length > 2) draw(session, target, brush, ink, taper(run, pressure * 0.4, pressure), 6);
  }
}
