/**
 * Shared film-building helpers for the library's templates and sample films.
 *
 * A template is a real project made the way the application makes one: a WasmSession is created,
 * a palette is set, drawings are made and exposed, camera keys and cues are placed, and the
 * project is saved with `session.save()`. Everything here is deterministic: the same source
 * produces the same project bytes.
 */

import { readLibraryJson } from "./engine.mjs";
import { editFilm, line } from "./draw.mjs";

export const FIELD_W = 1920;
export const FIELD_H = 1080;
/** 2026-01-01T00:00:00Z, so rebuilding gives the same dates. */
export const LIBRARY_TIME = 1767225600;

/** Create a session, set its palette and metadata, and return it. */
export async function baseFilm({
  fps,
  frames,
  sceneName,
  title,
  palette,
  paperId,
  notes,
  author = "Pegbar",
}) {
  if (!WasmSession) throw new Error("call useEngine(await loadEngine()) first");
  const session = new WasmSession(fps, 1, FIELD_W, FIELD_H, frames);
  const paletteData = await readLibraryJson(`palettes/${palette}.json`);
  session.setPalette(paletteData);
  editFilm(session, (film) => {
    film.meta.title = title;
    film.meta.author = author;
    film.meta.createdUnix = LIBRARY_TIME;
    film.meta.modifiedUnix = LIBRARY_TIME;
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

// `WasmSession` is injected by the caller so this module can stay free of engine imports at the
// top level; the tools import the wasm bindings once.
let WasmSession = null;

/** Bind the engine's session class. Call once after `loadEngine()`. */
export function useEngine(module) {
  WasmSession = module.WasmSession;
}

/** Add a background guide plane, as the M2 templates do. */
export function addGuides(session, scene, name, opacity = 0.6) {
  const id = session.addPlane(scene, name, 0);
  editFilm(session, (film) => {
    const target = film.scenes.find((item) => item.id === scene);
    const plane = target.planes.find((item) => item.id === id);
    plane.kind = "background";
    plane.opacity = opacity;
    plane.name = name;
  });
  return id;
}

/** Add a reference plane: construction the light table shows and an export never contains. */
export function addReference(session, scene, name) {
  const id = session.addReferencePlane(scene, name);
  editFilm(session, (film) => {
    const target = film.scenes.find((item) => item.id === scene);
    const plane = target.planes.find((item) => item.id === id);
    plane.name = name;
    plane.visible = true;
    plane.opacity = 1;
  });
  return id;
}

/** Rename an art plane and make it the active one. */
export function setPlaneArt(session, scene, planeId, name) {
  editFilm(session, (film) => {
    const target = film.scenes.find((item) => item.id === scene);
    const plane = target.planes.find((item) => item.id === planeId);
    plane.name = name;
    plane.kind = "character";
    film.settings.activePlane = planeId;
  });
}

/** The scene with this id. */
export function sceneOf(session, sceneId) {
  return session.film().scenes.find((scene) => scene.id === sceneId);
}

/** Create `count` blank drawings named `prefix01`, `prefix02`, ... */
export function blankDrawings(session, count, prefix) {
  return Array.from({ length: count }, (_, index) =>
    session.newDrawing(`${prefix}${String(index + 1).padStart(2, "0")}`),
  );
}

/** Expose each drawing for `hold` frames in turn, from `start`. */
export function exposeHolds(session, scene, plane, drawings, hold, start = 0) {
  drawings.forEach((drawing, index) => {
    session.setExposure(scene, plane, start + index * hold, hold, drawing);
  });
}

/** Expose two drawings alternating on twos, as an animator would flip them. */
export function exposeOnTwos(session, scene, plane, drawings, frames) {
  for (let frame = 0; frame < frames; frame += 2) {
    const len = Math.min(2, frames - frame);
    session.setExposure(scene, plane, frame, len, drawings[(frame / 2) % drawings.length]);
  }
}

/** Draw a guide drawing and hold it for the whole scene. */
export function guideDrawing(session, sceneId, planeId, name, paint) {
  const scene = sceneOf(session, sceneId);
  const drawing = session.newDrawing(name);
  paint(drawing);
  session.setExposure(sceneId, planeId, 0, scene.length, drawing);
  return drawing;
}

// ---------------------------------------------------------------------------------------------
// Geometry

/** Four runs around a rectangle. */
export function rectRuns(x, y, w, h) {
  return [
    line(x, y, x + w, y, 4),
    line(x + w, y, x + w, y + h, 4),
    line(x + w, y + h, x, y + h, 4),
    line(x, y + h, x, y, 4),
  ];
}

/** Shift points. */
export function translate(points, dx, dy) {
  return points.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy }));
}

/** Squeeze points horizontally about a pivot, for a card cover swinging open. */
export function scaleAboutX(points, pivot, factor) {
  return points.map((point) => ({ ...point, x: pivot + (point.x - pivot) * factor }));
}

/** Squeeze points vertically about a pivot. */
export function scaleAboutY(points, pivot, factor) {
  return points.map((point) => ({ ...point, y: pivot + (point.y - pivot) * factor }));
}

/** A crosshair, useful for marking a centre on a guide. */
export function crossRuns(x, y, size = 18) {
  return [line(x - size, y, x + size, y, 4), line(x, y - size, x, y + size, 4)];
}

/** An arrow from one point to another, head included. */
export function arrowRuns(x1, y1, x2, y2, head = 22) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const left = angle + Math.PI * 0.82;
  const right = angle - Math.PI * 0.82;
  return [
    line(x1, y1, x2, y2, 4),
    line(x2, y2, x2 + Math.cos(left) * head, y2 + Math.sin(left) * head, 4),
    line(x2, y2, x2 + Math.cos(right) * head, y2 + Math.sin(right) * head, 4),
  ];
}

// ---------------------------------------------------------------------------------------------
// Lettering

/**
 * Stroke groups for a word, two groups per letter, so a title can write itself on. Only the
 * letters the library's titles use are drawn; a space advances the pen.
 */
export function letterGroups(word, { top, cap, width = 148, gap = 34, left = null } = {}) {
  const bottom = top + cap;
  const mid = top + cap * 0.5;
  const wordWidth = word.length * width + Math.max(0, word.length - 1) * gap;
  let x = left ?? (FIELD_W - wordWidth) / 2;
  const groups = [];
  const join = (...runs) => [].concat(...runs);

  for (const letter of word) {
    const w = width;
    const at = x;
    if (letter === " ") {
      x += width + gap;
      continue;
    }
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
    } else if (letter === "H") {
      groups.push([
        line(at, top, at, bottom, 4),
        line(at, top, at + w * 0.8, top, 4),
      ]);
      groups.push([
        line(at + w * 0.8, top, at + w * 0.8, bottom, 4),
        line(at, mid, at + w * 0.8, mid, 4),
      ]);
    } else if (letter === "I") {
      groups.push([line(at + w * 0.4, top, at + w * 0.4, bottom, 4)]);
      groups.push([
        line(at, top, at + w * 0.8, top, 4),
        line(at, bottom, at + w * 0.8, bottom, 4),
      ]);
    } else if (letter === "T") {
      groups.push([line(at, top, at + w * 0.9, top, 4)]);
      groups.push([line(at + w * 0.45, top, at + w * 0.45, bottom, 4)]);
    } else if (letter === "Y") {
      groups.push([
        line(at, top, at + w * 0.45, mid + 10, 4),
        line(at + w * 0.9, top, at + w * 0.45, mid + 10, 4),
      ]);
      groups.push([line(at + w * 0.45, mid + 10, at + w * 0.45, bottom, 4)]);
    } else if (letter === "D") {
      groups.push([
        line(at, top, at, bottom, 4),
        line(at, top, at + w * 0.62, top, 4),
        line(at + w * 0.62, top, at + w * 0.88, mid, 4),
      ]);
      groups.push([
        line(at + w * 0.88, mid, at + w * 0.62, bottom, 4),
        line(at + w * 0.62, bottom, at, bottom, 4),
      ]);
    } else {
      throw new Error(`no stroke letter for "${letter}"`);
    }
    x += width + gap;
  }
  return groups;
}
