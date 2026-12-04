/**
 * The application's state and the actions that change it.
 *
 * Every action goes through the engine and then refreshes the snapshot the interface renders
 * from. Nothing here reimplements engine behaviour: timing, pixels and files are the engine's.
 */

import { useSyncExternalStore } from "react";
import { Engine, EngineError, loadEngine } from "./engine";
import type {
  Brush,
  Channel,
  Color,
  Entitlements,
  ExposureView,
  Film,
  ImportOpts,
  Point,
  RenderOpts,
  Sample,
  Scene,
} from "./model";

export type Tool = "pencil" | "eraser" | "fill";

export interface State {
  ready: boolean;
  error: string | null;
  film: Film | null;
  frame: number;
  playing: boolean;
  onion: boolean;
  tool: Tool;
  brush: Brush;
  eraser: Brush;
  color: Color;
  channel: Channel;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  entitlements: Entitlements | null;
  status: string;
  /** Bumped on every engine change, so the canvas knows to repaint. */
  revision: number;
  /** Export size as a fraction of the field: 1, 0.5 or 0.25. */
  exportScale: number;
}

const PENCIL: Brush = {
  id: 1,
  name: "Pencil",
  shape: "round",
  tipImage: null,
  hardness: 0.85,
  aspect: 1,
  angle: 0,
  size: 6,
  minSize: 1.5,
  opacity: 0.92,
  flow: 1,
  spacing: 0.08,
  sizeFromPressure: 0.75,
  opacityFromPressure: 0.35,
  sizeFromTilt: 0,
  pressureCurve: [0.25, 0.25, 0.75, 0.75],
  stabiliser: 0.25,
  jitter: 0.05,
  scatter: 0,
  grain: 0.35,
  texture: null,
  mode: "normal",
  wet: 0,
};

const ERASER: Brush = {
  ...PENCIL,
  id: 2,
  name: "Eraser",
  hardness: 0.6,
  size: 18,
  minSize: 6,
  opacity: 1,
  grain: 0,
  jitter: 0,
  stabiliser: 0.15,
  mode: "erase",
};

const INK: Color = { r: 28, g: 27, b: 24, a: 255 };

let engine: Engine | null = null;
let stroke: number | null = null;
let strokeStarted = 0;
let playHandle: number | null = null;
let playStarted = 0;

const state: State = {
  ready: false,
  error: null,
  film: null,
  frame: 0,
  playing: false,
  onion: true,
  tool: "pencil",
  brush: PENCIL,
  eraser: ERASER,
  color: INK,
  channel: "pencil",
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
  entitlements: null,
  status: "Loading the engine",
  revision: 0,
  exportScale: 1,
};

const listeners = new Set<() => void>();

/**
 * What React sees. `useSyncExternalStore` compares snapshots by identity, so every change
 * publishes a new object; the working copy above is mutated in place.
 */
let published: State = { ...state };

function emit(): void {
  state.revision += 1;
  published = { ...state };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): State {
  return published;
}

/** The state, for components. */
export function useStore(): State {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** The state, for code outside React. */
export function getState(): State {
  return published;
}

function fail(error: unknown): void {
  state.error = error instanceof Error ? error.message : String(error);
  state.status = state.error;
  emit();
}

function guard<T>(run: () => T): T | undefined {
  try {
    state.error = null;
    return run();
  } catch (error) {
    fail(error);
    return undefined;
  }
}

function requireEngine(): Engine {
  if (!engine) throw new EngineError("internal", "the engine is not loaded yet");
  return engine;
}

export function activeScene(film: Film): Scene {
  const scene = film.scenes.find((candidate) => candidate.id === film.settings.activeScene);
  return scene ?? film.scenes[0]!;
}

export function activePlane(film: Film) {
  const scene = activeScene(film);
  return scene.planes.find((plane) => plane.id === film.settings.activePlane) ?? scene.planes[0]!;
}

/** The drawing shown on the current frame of the active plane. */
export function currentDrawing(): number | null {
  const film = state.film;
  if (!film || !engine) return null;
  const scene = activeScene(film);
  const plane = activePlane(film);
  return engine.drawingAt(scene.id, plane.id, state.frame);
}

function refresh(): void {
  if (!engine) return;
  state.film = engine.film();
  state.canUndo = engine.canUndo();
  state.canRedo = engine.canRedo();
  state.undoLabel = engine.undoLabel();
  state.redoLabel = engine.redoLabel();
  state.entitlements = engine.entitlements();
  const length = activeScene(state.film).length;
  if (state.frame >= length) state.frame = Math.max(0, length - 1);
  engine.drainEvents();
  emit();
}

/** Load the engine and start a film. */
export async function init(): Promise<void> {
  try {
    await loadEngine();
    // A film starts as one sheet of paper: sheets are added as they are drawn.
    engine = Engine.create(24, 1, 1920, 1080, 1);
    state.ready = true;
    state.status = "Ready";
    refresh();
  } catch (error) {
    fail(error);
  }
}

// ------------------------------------------------------------------ drawing

function sampleFrom(x: number, y: number, event: PointerEvent): Sample {
  return {
    x,
    y,
    pressure: event.pointerType === "mouse" || event.pressure === 0 ? 0.5 : event.pressure,
    tiltX: event.tiltX,
    tiltY: event.tiltY,
    timeMs: event.timeStamp - strokeStarted,
    pointer: event.pointerType === "pen" ? "pen" : event.pointerType === "touch" ? "touch" : "mouse",
  };
}

/** Begin a stroke at a point in film pixels. */
export function strokeStart(x: number, y: number, event: PointerEvent): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const engine_ = requireEngine();
    const scene = activeScene(film);
    const plane = activePlane(film);
    strokeStarted = event.timeStamp;

    if (state.tool === "fill") {
      let drawing = engine_.drawingAt(scene.id, plane.id, state.frame);
      if (drawing === null) {
        drawing = engine_.newDrawing();
        engine_.setExposure(scene.id, plane.id, state.frame, 1, drawing);
      }
      engine_.ensureChannel(drawing, state.channel);
      engine_.fill(
        { drawing, channel: state.channel },
        { x, y } as Point,
        state.color,
        {
          tolerance: 24,
          gapClose: 2,
          contiguous: true,
          sampleAllChannels: true,
          feather: 0,
          opacity: 1,
        },
      );
      state.status = "Filled";
      refresh();
      return;
    }

    let drawing = engine_.drawingAt(scene.id, plane.id, state.frame);
    if (drawing === null) {
      drawing = engine_.newDrawing();
      engine_.setExposure(scene.id, plane.id, state.frame, 1, drawing);
    }
    engine_.ensureChannel(drawing, state.channel);
    const brush = state.tool === "eraser" ? state.eraser : state.brush;
    stroke = engine_.strokeBegin(
      { drawing, channel: state.channel },
      brush,
      state.color,
      sampleFrom(x, y, event),
    );
    refresh();
  });
}

/** Add a point to the stroke in progress. */
export function strokeMove(x: number, y: number, event: PointerEvent): void {
  if (stroke === null) return;
  guard(() => {
    requireEngine().strokeExtend(stroke as number, sampleFrom(x, y, event));
    emit();
  });
}

/** Finish the stroke in progress. */
export function strokeEnd(): void {
  if (stroke === null) return;
  guard(() => {
    requireEngine().strokeEnd(stroke as number);
    stroke = null;
    state.status = "Drawn";
    refresh();
  });
}

/** Abandon the stroke in progress. */
export function strokeCancel(): void {
  if (stroke === null) return;
  guard(() => {
    requireEngine().strokeCancel(stroke as number);
    stroke = null;
    state.status = "Stroke cancelled";
    refresh();
  });
}

// ------------------------------------------------------------------ sheets

/** The exposure runs of the active plane. */
export function exposures(): ExposureView[] {
  const film = state.film;
  if (!film || !engine) return [];
  const scene = activeScene(film);
  const plane = activePlane(film);
  return engine.exposures(scene.id, plane.id);
}

/**
 * The frame a new sheet or a hold goes on: the first frame after the run the current frame is
 * in. Inserting at `frame + 1` would split a held drawing instead of following it.
 */
function runEnd(): number {
  const film = state.film;
  if (!film) return state.frame + 1;
  const run = exposures().find(
    (candidate) => state.frame >= candidate.start && state.frame < candidate.start + candidate.len,
  );
  return run ? run.start + run.len : state.frame + 1;
}

/** Add a sheet after this drawing's run with a fresh drawing, and go to it. */
export function newSheet(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const engine_ = requireEngine();
    const scene = activeScene(film);
    const plane = activePlane(film);
    const at = runEnd();
    const drawing = engine_.newDrawing();
    engine_.insertFrames(scene.id, plane.id, at, 1, drawing);
    state.frame = at;
    state.status = "New sheet";
    refresh();
  });
}

/** Add a sheet after this drawing's run holding a copy of it, and go to it. */
export function duplicateSheet(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const engine_ = requireEngine();
    const scene = activeScene(film);
    const plane = activePlane(film);
    const at = runEnd();
    const current = engine_.drawingAt(scene.id, plane.id, state.frame);
    const drawing = current === null ? engine_.newDrawing() : engine_.duplicateDrawing(current);
    engine_.insertFrames(scene.id, plane.id, at, 1, drawing);
    state.frame = at;
    state.status = "Sheet duplicated";
    refresh();
  });
}

/** Hold this drawing for `count` more frames. */
export function holdFrames(count: number): void {
  guard(() => {
    const film = state.film;
    if (!film || count <= 0) return;
    const engine_ = requireEngine();
    const scene = activeScene(film);
    const plane = activePlane(film);
    const current = engine_.drawingAt(scene.id, plane.id, state.frame);
    engine_.insertFrames(scene.id, plane.id, runEnd(), count, current);
    state.status = `Held for ${count} more frames`;
    refresh();
  });
}

/** Remove `count` frames from this one. */
export function deleteFrames(count: number): void {
  guard(() => {
    const film = state.film;
    if (!film || count <= 0) return;
    const engine_ = requireEngine();
    const scene = activeScene(film);
    engine_.removeFrames(scene.id, state.frame, count);
    state.status = `Removed ${count} frames`;
    refresh();
  });
}

// ------------------------------------------------------------------ transport

export function gotoFrame(frame: number): void {
  const film = state.film;
  if (!film) return;
  const length = activeScene(film).length;
  state.frame = Math.min(Math.max(0, frame), Math.max(0, length - 1));
  emit();
}

function stopPlay(): void {
  if (playHandle !== null) cancelAnimationFrame(playHandle);
  playHandle = null;
  state.playing = false;
}

function playTick(now: number): void {
  const film = state.film;
  if (!film || !engine || !state.playing) return;
  const elapsed = (now - playStarted) / 1000;
  state.frame = engine.frameAt(elapsed, film.settings.loopPlayback);
  emit();
  playHandle = requestAnimationFrame(playTick);
}

export function togglePlay(): void {
  if (state.playing) {
    stopPlay();
    state.status = "Stopped";
    emit();
    return;
  }
  state.playing = true;
  playStarted = performance.now();
  state.status = "Playing";
  emit();
  playHandle = requestAnimationFrame(playTick);
}

// ------------------------------------------------------------------ history

export function undo(): void {
  guard(() => {
    const label = requireEngine().undo();
    state.status = label ? `Undid ${label}` : "Nothing to undo";
    refresh();
  });
}

export function redo(): void {
  guard(() => {
    const label = requireEngine().redo();
    state.status = label ? `Redid ${label}` : "Nothing to redo";
    refresh();
  });
}

// ------------------------------------------------------------------ tools

export function setTool(tool: Tool): void {
  state.tool = tool;
  state.status = `Tool: ${tool}`;
  emit();
}

export function setBrushSize(size: number): void {
  const clamped = Math.min(Math.max(1, size), 200);
  if (state.tool === "eraser") {
    state.eraser = { ...state.eraser, size: clamped, minSize: Math.min(state.eraser.minSize, clamped) };
  } else {
    state.brush = { ...state.brush, size: clamped, minSize: Math.min(state.brush.minSize, clamped) };
  }
  emit();
}

export function setColor(color: Color): void {
  state.color = color;
  emit();
}

export function setChannel(channel: Channel): void {
  state.channel = channel;
  state.status = `Drawing on ${channel}`;
  emit();
}

export function toggleOnion(): void {
  state.onion = !state.onion;
  state.status = state.onion ? "Light table on" : "Light table off";
  emit();
}

// ------------------------------------------------------------------ files

function download(bytes: Uint8Array, name: string, type: string): void {
  // A copy with its own buffer: the engine's arrays are views into WebAssembly memory, which a
  // Blob will not take.
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function fileStem(film: Film): string {
  const title = film.meta.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return title.length > 0 ? title : "film";
}

export function saveProject(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const bytes = requireEngine().save();
    download(bytes, `${fileStem(film)}.pegbar`, "application/octet-stream");
    state.status = `Saved ${bytes.length} bytes`;
    emit();
  });
}

export function openProject(bytes: Uint8Array): void {
  guard(() => {
    const warnings = requireEngine().open(bytes);
    state.frame = 0;
    state.status = warnings.length > 0 ? `Opened with ${warnings.length} warnings` : "Opened";
    refresh();
  });
}

function exportOpts(format: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const film = state.film;
  const field = film?.field ?? { w: 1920, h: 1080, dpi: 96 };
  const scale = state.exportScale;
  const width = Math.max(1, Math.round(field.w * scale));
  const height = Math.max(1, Math.round(field.h * scale));
  return {
    format,
    scenes: null,
    range: null,
    width,
    height,
    fps: null,
    loops: null,
    transparent: false,
    quality: 90,
    watermark: false,
    sound: true,
    atlas: { columns: null, padding: 0, json: true, powerOfTwo: false },
    video: { codec: "h264", bitrateKbps: 6000, crf: 20 },
    ...overrides,
  };
}

/** Choose the export size as a fraction of the field. */
export function setExportScale(scale: number): void {
  state.exportScale = Math.min(Math.max(scale, 0.05), 1);
  emit();
}

export function exportFilm(format: "gif" | "pngSequence" | "spriteSheet" | "pegbar"): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const { bytes, report } = requireEngine().export(exportOpts(format));
    const extension = format === "pngSequence" ? "zip" : format === "spriteSheet" ? "png" : format;
    download(bytes, `${fileStem(film)}.${extension}`, "application/octet-stream");
    if (report.atlasJson) {
      download(
        new TextEncoder().encode(report.atlasJson),
        `${fileStem(film)}.json`,
        "application/json",
      );
    }
    state.status = `Exported ${report.frames} frames`;
    emit();
  });
}

export function importFile(bytes: Uint8Array, kind: ImportOpts["kind"], name: string): void {
  guard(() => {
    const report = requireEngine().importInto(bytes, {
      kind,
      scene: null,
      plane: null,
      startFrame: state.frame,
      hold: 2,
      channel: state.channel,
      name,
    });
    state.status = `Imported ${String(report["drawings"] ?? 0)} drawings`;
    refresh();
  });
}

// ------------------------------------------------------------------ rendering

/** How the editor renders a frame: overlays on, and the light table when it is switched on. */
export function editorRenderOpts(film: Film): RenderOpts {
  return {
    width: film.field.w,
    height: film.field.h,
    background: null,
    paper: false,
    onion: state.onion ? film.settings.onion : null,
    channels: { pencil: true, ink: true, paint: true },
    reference: false,
    guides: true,
    pegbar: true,
    onlyPlane: null,
  };
}

/** Render the current frame into a canvas. */
export function paint(canvas: HTMLCanvasElement): void {
  const film = state.film;
  if (!film || !engine) return;
  const scene = activeScene(film);
  const pixels = engine.renderFrame(scene.id, state.frame, editorRenderOpts(film));
  const [width, height] = engine.frameSize();
  if (width === 0 || height === 0) return;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return;
  const image = context.createImageData(width, height);
  const out = image.data;
  // The engine hands over premultiplied pixels; a canvas wants straight alpha.
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3] ?? 0;
    if (alpha === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
      out[i + 3] = 0;
      continue;
    }
    out[i] = Math.min(255, Math.round(((pixels[i] ?? 0) * 255) / alpha));
    out[i + 1] = Math.min(255, Math.round(((pixels[i + 1] ?? 0) * 255) / alpha));
    out[i + 2] = Math.min(255, Math.round(((pixels[i + 2] ?? 0) * 255) / alpha));
    out[i + 3] = alpha;
  }
  context.putImageData(image, 0, 0);
}
