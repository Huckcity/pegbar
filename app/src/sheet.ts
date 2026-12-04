/**
 * The exposure sheet's arithmetic, kept out of the components so it can be tested without a
 * browser.
 *
 * A plane is a list of exposure runs: `{ start, len, drawing }`. A row is one frame; a cell is
 * what that plane shows on that frame. A held frame has no new number, which is exactly how a
 * paper exposure sheet reads: the number is written once and the hold runs down the column.
 */

import type { Cue, CueKind, ExposureView, Film, Plane, Scene } from "./model";

export interface SheetCell {
  frame: number;
  drawing: number | null;
  /** The drawing's number as written on the sheet, e.g. `A3`. */
  name: string;
  /** True when this frame continues the drawing above it. */
  held: boolean;
  /** First frame of the run this cell belongs to. */
  runStart: number;
  /** Frames in the run. */
  runLen: number;
}

export interface SheetRow {
  frame: number;
  cells: SheetCell[];
  cues: Cue[];
}

/** A plane's runs in frame order, without empty entries. */
export function exposureRuns(plane: Plane): ExposureView[] {
  return plane.exposures
    .filter((exposure) => exposure.len > 0)
    .map((exposure) => ({ start: exposure.start, len: exposure.len, drawing: exposure.drawing }))
    .sort((a, b) => a.start - b.start);
}

/** The run covering `frame`, if the plane shows anything there. */
export function runAt(runs: readonly ExposureView[], frame: number): ExposureView | null {
  return (
    runs.find((run) => frame >= run.start && frame < run.start + run.len) ?? null
  );
}

/**
 * The first frame after the run the current frame is in. A new sheet or a hold goes here, not at
 * `frame + 1`, or it would split a held drawing instead of following it.
 */
export function runEnd(runs: readonly ExposureView[], frame: number): number {
  const run = runAt(runs, frame);
  return run ? run.start + run.len : frame + 1;
}

/**
 * The frame of the neighbouring drawing in `direction`: the start of the previous or next run.
 * At either end the current run's start is returned, so a key press never wraps around a scene
 * without the person asking for it.
 */
export function stepDrawing(
  runs: readonly ExposureView[],
  frame: number,
  direction: -1 | 1,
): number {
  if (runs.length === 0) return frame;
  const current = runAt(runs, frame);
  if (!current) {
    const next = direction > 0 ? runs[0] : runs[runs.length - 1];
    return next?.start ?? frame;
  }
  const index = runs.findIndex((run) => run === current);
  const target = runs[index + direction];
  return target ? target.start : current.start;
}

/** One cell per frame, with the drawing's number only on the frame that exposes it. */
export function planeCells(
  plane: Plane,
  length: number,
  nameOf: (drawing: number | null) => string,
): SheetCell[] {
  const runs = exposureRuns(plane);
  const cells: SheetCell[] = [];
  let runIndex = 0;
  for (let frame = 0; frame < length; frame += 1) {
    while (runs[runIndex] && runs[runIndex]!.start + runs[runIndex]!.len <= frame) {
      runIndex += 1;
    }
    const run = runs[runIndex];
    const active = run && frame >= run.start && frame < run.start + run.len ? run : null;
    cells.push({
      frame,
      drawing: active ? active.drawing : null,
      name: active ? nameOf(active.drawing) : "",
      held: Boolean(active && active.drawing !== null && frame > active.start),
      runStart: active ? active.start : frame,
      runLen: active ? active.len : 0,
    });
  }
  return cells;
}

/** Every frame of the scene, every plane's cell on it, and the cues that land there. */
export function sheetRows(scene: Scene, film: Film, frameCount = scene.length): SheetRow[] {
  const nameOf = (drawing: number | null) =>
    drawing === null ? "" : (film.drawings.find((candidate) => candidate.id === drawing)?.name ?? "");
  const columns = scene.planes.map((plane) => planeCells(plane, frameCount, nameOf));
  const rows: SheetRow[] = [];
  for (let frame = 0; frame < frameCount; frame += 1) {
    rows.push({
      frame,
      cells: scene.planes.map((_, index) => columns[index]![frame]!),
      cues: scene.cues.filter((cue) => cue.frame === frame),
    });
  }
  return rows;
}

export type CueGroup = "dialogue" | "sound" | "music" | "mouth" | "note";

/** The kind of mark a cue leaves in the sheet's cue column. */
export function cueGroup(kind: CueKind): CueGroup {
  switch (kind) {
    case "dialogue":
      return "dialogue";
    case "sfx":
      return "sound";
    case "music":
      return "music";
    case "viseme":
      return "mouth";
    case "note":
      return "note";
  }
}

/** The letter written in the cue column. Not colour: a letter survives a photocopy and a screen reader. */
export function cueLetter(kind: CueKind): string {
  switch (cueGroup(kind)) {
    case "dialogue":
      return "D";
    case "sound":
      return "S";
    case "music":
      return "M";
    case "mouth":
      return "V";
    case "note":
      return "N";
  }
}

/** The next free cue id in a scene. */
export function nextCueId(scene: Scene): number {
  return scene.cues.reduce((highest, cue) => Math.max(highest, cue.id), 0) + 1;
}

/** A typed hold count, kept at one frame or more. */
export function holdCount(text: string): number {
  const value = Number.parseInt(text, 10);
  if (!Number.isFinite(value)) return 1;
  return Math.min(10_000, Math.max(1, value));
}

export interface HoldPlan {
  /** The drawing being held. */
  drawing: number;
  /** The run's last frame, which is where new exposure starts. */
  runEnd: number;
  /** Frames already on the sheet after this run that can be filled with the same drawing. */
  fill: number;
  /** Frames that have to be inserted because the scene ends or another drawing follows. */
  insert: number;
  /** Where the inserted frames go, once the fill has been applied. */
  insertAt: number;
}

/**
 * Work out what "hold this drawing for N more frames" means without changing the scene length
 * when it does not have to.
 *
 * The hill piece needs this: a background drawn on one frame of a forty-second scene is held for
 * the whole scene by filling the blank frames already in front of it, not by adding forty seconds
 * of new frames. When another drawing is in the way, the remainder is inserted before it.
 */
export function planHold(
  runs: readonly ExposureView[],
  frame: number,
  count: number,
  sceneLength: number,
): HoldPlan | null {
  if (count <= 0) return null;
  const current = runAt(runs, frame);
  if (!current || current.drawing === null) return null;
  const runEnd = current.start + current.len;
  const next = runs.find(
    (run) => run.drawing !== null && run.start >= runEnd && run.start + run.len > runEnd,
  );
  const limit = Math.min(next ? next.start : sceneLength, sceneLength);
  const available = Math.max(0, limit - runEnd);
  const fill = Math.min(count, available);
  const insert = count - fill;
  return { drawing: current.drawing, runEnd, fill, insert, insertAt: runEnd + fill };
}
