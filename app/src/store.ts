/**
 * The application's state and the actions that change it.
 *
 * Every document change goes through the engine and then refreshes the snapshot the interface
 * renders from. Nothing here reimplements engine behaviour: pixels, timing and files are the
 * engine's. The studio owns the interface's own state — the active scene and plane, the brush in
 * hand, the light table's settings — and the autosave schedule.
 *
 * The journal is written after every document step; a full project every thirty seconds. On
 * start the last project is opened and the journal replayed, so a forced reload loses nothing
 * that had finished.
 */

import { useSyncExternalStore } from "react";
import { Engine, EngineError, loadEngine } from "./engine";
import { buildCaptions } from "./captions";
import { hexToColor } from "./colour";
import { LICENCE_PUBLIC_KEY_BYTES } from "./licence-key";
import {
  readSession,
  SessionWriter,
  storageAvailable,
  writeSession,
  type AutoState,
} from "./persist";
import { playbackSize } from "./playback-size";
import { openedShortNotice, roomNotice } from "./room";
import { exposureRuns, nextCueId, planHold, runAt, stepDrawing } from "./sheet";
import { playbackSeconds, startSound, startTake, stopSound, stopTake, takeActive } from "./sound";
import { readVideoFrames } from "./video";
import type {
  Brush,
  CameraKey,
  CameraPose,
  Channel,
  Color,
  Cue,
  CueKind,
  Entitlements,
  ExportReport,
  ExposureView,
  Film,
  ImportOpts,
  ImportReport,
  MixLevels,
  OnionSkin,
  Palette,
  Plane,
  Point,
  RenderOpts,
  RecordingResult,
  Sample,
  Scene,
  SoundClip,
} from "./model";

export type Tool = "pencil" | "eraser" | "fill";

/** Every film export the Export button can make. Video is offered only when the page encodes it. */
export type ExportFormat =
  | "gif"
  | "pngSequence"
  | "spriteSheet"
  | "apng"
  | "webp"
  | "psd"
  | "ora"
  | "mp4"
  | "webm";

/** What the worker has written so far, for the progress bar. */
export interface ExportProgress {
  done: number;
  total: number;
  phase: "frames" | "sound";
}

/** What an export has behind the drawing. */
export type ExportBackground = "paper" | "white" | "transparent";

export interface State {
  ready: boolean;
  error: string | null;
  /** Whether the error needs a reload: only a trapped engine does. */
  errorFatal: boolean;
  /**
   * Something the person must not miss and that the next click must not clear: a film that
   * opened with drawings left out, or one that is nearly too large to reopen. It stays until it
   * is dismissed.
   */
  notice: string | null;
  film: Film | null;
  frame: number;
  playing: boolean;
  /** The film's working title, shown and used for download names. */
  title: string;
  /** The film's rate on the clock: 12, 24, 25 or 30 frames a second. */
  fps: number;
  onion: boolean;
  /** The light table as the person has set it, over the film's own defaults. */
  onionSkin: OnionSkin;
  tool: Tool;
  brush: Brush;
  eraser: Brush;
  color: Color;
  channel: Channel;
  /** The scene being worked in. Held here so switching scenes keeps undo and the journal. */
  scene: number | null;
  /** The plane being worked on. */
  plane: number | null;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  entitlements: Entitlements | null;
  licenceError: string | null;
  /** The key this browser is working under, so the export worker and a reload can apply it. */
  licenceKey: string | null;
  status: string;
  /** True while the worker is writing an export; the interface stays usable. */
  exporting: boolean;
  /** How many frames the video export has written, or null for a format with no progress. */
  exportProgress: ExportProgress | null;
  /** True while a video is being read into a reference plane. */
  videoImporting: boolean;
  /** Bumped on every engine change, so the canvas knows to repaint. */
  revision: number;
  /** Bumped when drawings change, so thumbnails redraw without redrawing on every pointer move. */
  thumbRevision: number;
  /** True between the first and last sample of a stroke. */
  painting: boolean;
  /** Export size as a fraction of the field: 1, 0.5 or 0.25. */
  exportScale: number;
  /** Which film export the general Export button makes. */
  exportFormat: ExportFormat;
  /** A sprite sheet's atlas is ready for the second click. */
  atlasReady: boolean;
  /**
   * What an export has behind the drawing: the paper the light table shows, plain white, or
   * nothing. A format that cannot carry transparency falls back to the paper.
   */
  exportBackground: ExportBackground;
  /** The library paper stock the light table sits under, by its library id. */
  paper: string | null;
  /** That stock's base colour; null keeps the studio's own warm paper. */
  paperColor: Color | null;
  autosave: AutoState;
  autosaveAt: number | null;
  /** True after a manual Save: the browser copy waits for the next change. */
  sessionCleared: boolean;
  /** Journal entries waiting to be replayed after a crash. */
  journalEntries: number;
  /** Steps recovered from the journal when this session opened. */
  recovered: number;
  /** The first-run note, until a person has made their first mark. */
  firstRun: boolean;
  /** True between a Record press and the end of the take. */
  recording: boolean;
  /** True while the dialogue captions are shown over the light table. */
  captions: boolean;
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

const ONION: OnionSkin = {
  before: 1,
  after: 1,
  opacity: 0.35,
  previous: { r: 96, g: 130, b: 172, a: 255 },
  next: { r: 206, g: 112, b: 64, a: 255 },
  allPlanes: false,
};

let engine: Engine | null = null;
let writer: SessionWriter | null = null;
let stroke: number | null = null;
let strokeDrawing: number | null = null;
let strokeStarted = 0;
let playHandle: number | null = null;
let playStarted = 0;
let initStarted = false;
/** A manual Save handed the work to a file; the browser copy waits for the next change. */
let sessionCleared = false;
/** The atlas of the sprite sheet just exported, for the second click or the atlas button. */
let lastAtlas: string | null = null;
let journalQueued = false;
let exportCancel: (() => void) | null = null;
let exportCancelled = false;

class ExportCancelled extends Error {
  constructor() {
    super("Export cancelled");
    this.name = "ExportCancelled";
  }
}
const thumbnailCache = new Map<number, string>();
const repainters = new Set<() => void>();
let paintHandle: number | null = null;

const state: State = {
  ready: false,
  error: null,
  errorFatal: false,
  notice: null,
  film: null,
  frame: 0,
  playing: false,
  title: "Untitled film",
  fps: 24,
  onion: true,
  onionSkin: { ...ONION },
  tool: "pencil",
  brush: PENCIL,
  eraser: ERASER,
  color: INK,
  channel: "pencil",
  scene: null,
  plane: null,
  canUndo: false,
  canRedo: false,
  undoLabel: null,
  redoLabel: null,
  entitlements: null,
  licenceError: null,
  licenceKey: null,
  status: "Warming up the light table",
  exporting: false,
  exportProgress: null,
  videoImporting: false,
  revision: 0,
  thumbRevision: 0,
  painting: false,
  exportScale: 1,
  exportFormat: "gif",
  atlasReady: false,
  exportBackground: "paper",
  paper: null,
  paperColor: null,
  autosave: "idle",
  autosaveAt: null,
  sessionCleared: false,
  journalEntries: 0,
  recovered: 0,
  firstRun: false,
  recording: false,
  captions: false,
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
  schedulePaint();
  for (const listener of listeners) listener();
}

/** The light table asks to be repainted after a change; pointer moves and playback coalesce. */
export function onRepaint(listener: () => void): () => void {
  repainters.add(listener);
  return () => repainters.delete(listener);
}

function schedulePaint(): void {
  if (paintHandle !== null || repainters.size === 0) return;
  paintHandle = requestAnimationFrame(() => {
    paintHandle = null;
    for (const listener of repainters) listener();
  });
}

function paintNow(): void {
  if (paintHandle !== null) cancelAnimationFrame(paintHandle);
  paintHandle = null;
  for (const listener of repainters) listener();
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

/** A slice of the state; a change outside it does not re-render the subscriber. */
export function useStoreSelector<T>(select: (state: State) => T): T {
  return useSyncExternalStore(
    subscribe,
    () => select(published),
    () => select(published),
  );
}

/** The state, for code outside React. */
export function getState(): State {
  return published;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function fail(error: unknown): void {
  const raw = messageOf(error);
  const limit = /Free exports are limited to (\d+) lines; this one is (\d+)/.exec(raw);
  state.error = limit
    ? `Free exports are limited to ${limit[1]} pixels high; this one is ${limit[2]}. Choose Half or Quarter, or unlock Pro.`
    : raw;
  // Only a trapped engine needs a reload. A size limit, a blocked microphone or a file that
  // would not open does not, and offering a reload there reads as though the studio has crashed.
  state.errorFatal = error instanceof WebAssembly.RuntimeError;
  // The banner carries the detail once; the header says only that something stopped.
  state.status = "Stopped: see the message below";
  emit();
}

/** Put the notice away. */
export function dismissNotice(): void {
  state.notice = null;
  emit();
}

let roomWarned = false;

/**
 * Say once, before it is too late, that the film is close to the size that reopens whole. A
 * notice already on screen is left alone; this one waits for it to be dismissed.
 */
function checkRoom(): void {
  if (!engine || roomWarned || state.notice) return;
  const notice = roomNotice(engine.drawingBytes());
  if (!notice) return;
  roomWarned = true;
  state.notice = notice;
}

/** Clear the message. The studio carries on; only a trapped engine needs a reload. */
export function dismissError(): void {
  state.error = null;
  state.errorFatal = false;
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
  const chosen = film.scenes.find((candidate) => candidate.id === state.scene);
  return (
    chosen ??
    film.scenes.find((candidate) => candidate.id === film.settings.activeScene) ??
    film.scenes[0]!
  );
}

export function activePlane(film: Film): Plane {
  const scene = activeScene(film);
  return scene.planes.find((plane) => plane.id === state.plane) ?? scene.planes[0]!;
}

/** The drawing shown on the current frame of the active plane. */
export function currentDrawing(): number | null {
  const film = state.film;
  if (!film) return null;
  return runAt(exposureRuns(activePlane(film)), state.frame)?.drawing ?? null;
}

/** The name a drawing is written under on the exposure sheet. */
export function drawingName(film: Film | null, id: number | null): string {
  if (film === null || id === null) return "";
  return film.drawings.find((drawing) => drawing.id === id)?.name ?? String(id);
}

/** The camera's interpolated pose on the current frame: what the canvas actually shows. */
export function cameraPoseNow(): CameraPose | null {
  const film = state.film;
  if (!film || !engine) return null;
  const scene = activeScene(film);
  if (state.frame < 0 || state.frame >= scene.length) return null;
  return cameraPoseAt(scene, state.frame);
}

/**
 * A scene with no camera keys has not moved yet: the sensible start is the middle of the field at
 * 100%. The engine's empty pose is the zero default, which would read as a 0% zoom and a corner
 * centre; the studio's first key should not be a black shot.
 */
function cameraPoseAt(scene: Scene, frame: number): CameraPose {
  const film = state.film;
  const pose = requireEngine().poseAt(scene.id, frame);
  if (scene.camera.keys.length === 0 && film) {
    return { x: film.field.w / 2, y: film.field.h / 2, zoom: 1, rotation: 0 };
  }
  return pose;
}

function syncActive(film: Film): void {
  if (film.scenes.length === 0) return;
  // The active scene is document state now: the scene select writes it, undo reverts it, and
  // opening a project shows the scene it was left on. The studio's state follows the film.
  const scene =
    film.scenes.find((candidate) => candidate.id === film.settings.activeScene) ?? film.scenes[0]!;
  state.scene = scene.id;
  if (!scene.planes.some((candidate) => candidate.id === state.plane)) {
    state.plane =
      scene.planes.find((candidate) => candidate.id === film.settings.activePlane)?.id ??
      scene.planes[0]?.id ??
      null;
  }
}

function autosaveFailed(error: unknown): void {
  state.error = `Autosave failed: ${messageOf(error)}. Use Save to keep a copy.`;
  state.status = state.error;
  emit();
}

function persistJournal(): void {
  if (!engine || !state.ready || journalQueued) return;
  // The journal's serialisation sits behind the click-to-status path. Read it one short task
  // later; the status and the canvas are already on screen, and the write is queued anyway.
  journalQueued = true;
  state.autosave = "writing";
  window.setTimeout(() => {
    journalQueued = false;
    if (!engine) return;
    if (sessionCleared) {
      // A manual Save cleared the browser copy; the first change since then has to start a new
      // full session, or a reload would lose the work that came after the file was written. A
      // stroke is not finished yet, so wait for its last sample.
      if (!state.painting) writeFullSession();
      return;
    }
    const entries = engine.journal();
    state.journalEntries = entries.length;
    void ensureWriter()
      .enqueue(undefined, entries)
      .catch(autosaveFailed);
  }, 100);
}

function updateHistory(): void {
  if (!engine) return;
  state.canUndo = engine.canUndo();
  state.canRedo = engine.canRedo();
  state.undoLabel = engine.undoLabel();
  state.redoLabel = engine.redoLabel();
  state.entitlements = engine.entitlements();
}

/**
 * A structural change: drawings, exposures, scenes, planes or cues. Only here is the whole film
 * fetched and parsed, because only here does its shape change.
 */
function refreshFilm(): void {
  if (!engine) return;
  // A structural edit invalidates the chunks already handed to Web Audio. Stop the take-down
  // clock rather than let the picture and the old mix drift apart; the next Play rebuilds both.
  if (state.playing) stopPlay();
  lastAtlas = null;
  state.atlasReady = false;
  state.film = engine.film();
  state.title = state.film.meta.title.trim() || "Untitled film";
  updateHistory();
  checkRoom();
  const film = state.film;
  syncActive(film);
  if (state.frame < 0) state.frame = 0;
  const length = activeScene(film).length;
  if (state.frame >= length) state.frame = Math.max(0, length - 1);
  for (const drawing of thumbnailCache.keys()) {
    if (!film.drawings.some((candidate) => candidate.id === drawing)) {
      thumbnailCache.delete(drawing);
    }
  }
  engine.drainEvents();
  state.thumbRevision += 1;
  fitExportScale();
  persistJournal();
  emit();
}

/**
 * A pixel change or a history change: no film serialisation. The document's shape is the same,
 * so the interface already has what it needs; only the canvas and the thumbnail change.
 */
function refreshLight(options: { thumbs?: boolean } = {}): void {
  if (!engine) return;
  lastAtlas = null;
  state.atlasReady = false;
  if (state.frame < 0) state.frame = 0;
  updateHistory();
  engine.drainEvents();
  if (options.thumbs !== false) state.thumbRevision += 1;
  persistJournal();
  emit();
}

function ensureWriter(): SessionWriter {
  if (!writer) {
    writer = new SessionWriter(writeSession, (auto, at) => {
      state.autosave = auto;
      if (at !== null) state.autosaveAt = at;
      if (auto === "error") {
        state.error = storageAvailable()
          ? "The autosave could not be written. Use Save to keep a copy."
          : "This browser does not offer IndexedDB, so autosave is off. Use Save to keep a copy.";
        state.status = state.error;
      }
      emit();
    });
  }
  return writer;
}

/**
 * Write the whole project and clear the journal in the same transaction. The engine checkpoint
 * happens first: if the tab dies before the write lands, the old project and its matching old
 * journal are still on disk and still agree.
 */
function writeFullSession(): void {
  if (!engine) return;
  try {
    const bytes = engine.save();
    engine.checkpoint();
    state.journalEntries = 0;
    sessionCleared = false;
    state.sessionCleared = false;
    void ensureWriter()
      .enqueue(bytes, [])
      .catch(autosaveFailed);
  } catch (error) {
    fail(error);
  }
}

/** The thirty-second autosave. A manual Save pauses it until the next change. */
export function autosaveNow(): void {
  // A save in the middle of a stroke would checkpoint the journal with the stroke half made;
  // the stroke end journals itself, so wait for the hand to lift.
  if (!engine || !state.ready || sessionCleared || state.painting) return;
  writeFullSession();
}

const FIRST_RUN_KEY = "pegbar.firstRunDone";

function firstRunSeen(): boolean {
  try {
    return window.localStorage.getItem(FIRST_RUN_KEY) === "1";
  } catch {
    return false;
  }
}

function markFirstRunSeen(): void {
  state.firstRun = false;
  try {
    window.localStorage.setItem(FIRST_RUN_KEY, "1");
  } catch {
    // Storage can be off; the card will simply appear again next time.
  }
}

/** The first-run note has been read or the first mark has been made. */
export function dismissFirstRun(): void {
  markFirstRunSeen();
  state.status = "Pencil in hand. Draw the first line.";
  emit();
}

/** Load the engine and open the last session, or start a new film. */
export async function init(): Promise<void> {
  if (initStarted) return;
  initStarted = true;
  try {
    await loadEngine();
    let restored = false;
    let recovered = 0;
    try {
      const saved = await readSession();
      if (saved) {
        engine = Engine.fromProject(saved.project);
        restored = true;
        if (saved.journal.length > 0) {
          try {
            recovered = engine.replayJournal(saved.journal);
          } catch (error) {
            state.error = `Your last session opened, but ${messageOf(error)}. Save a copy now.`;
          }
        }
      }
    } catch (error) {
      engine = null;
      state.error = `The last session could not be opened (${messageOf(error)}), so the studio started a new film.`;
    }
    if (!engine) engine = Engine.create(24, 1, 1920, 1080, 1);

    // A key this browser remembered is applied to the new session, so Pro survives a reload and
    // the export worker can carry it.
    const remembered = storedLicence();
    if (remembered) {
      try {
        state.entitlements = engine.setLicence(
          remembered,
          LICENCE_PUBLIC_KEY_BYTES,
          Math.floor(Date.now() / 1000),
        );
        state.licenceKey = remembered;
      } catch {
        rememberLicence(null);
      }
    }

    state.recovered = recovered;
    state.firstRun = !restored && !firstRunSeen();
    state.ready = true;
    state.onionSkin = { ...engine.film().settings.onion };
    state.title = engine.film().meta.title.trim() || "Untitled film";
    state.fps = Math.round(engine.film().fps.num / Math.max(1, engine.film().fps.den));
    if (restored) {
      state.scene = engine.film().settings.activeScene;
      state.plane = engine.film().settings.activePlane;
    }
    state.status = restored
      ? recovered > 0
        ? `Recovered your last session: ${recovered} ${recovered === 1 ? "step" : "steps"} replayed`
        : "Your last session is open"
      : "Ready";

    ensureWriter();
    refreshFilm();
    // Establish a full save straight away, so the first stroke has a project to sit on top of.
    autosaveNow();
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

function ensureDrawing(scene: Scene, plane: Plane): { drawing: number; created: boolean } {
  const engine_ = requireEngine();
  const current = runAt(exposureRuns(plane), state.frame)?.drawing ?? null;
  if (current !== null) return { drawing: current, created: false };
  const drawing = engine_.newDrawing();
  engine_.setExposure(scene.id, plane.id, state.frame, 1, drawing);
  return { drawing, created: true };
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
      const { drawing, created } = ensureDrawing(scene, plane);
      engine_.ensureChannel(drawing, state.channel);
      const run = runAt(exposureRuns(plane), state.frame);
      engine_.fillRun(
        {
          scene: scene.id,
          plane: plane.id,
          frame: run ? run.start : state.frame,
          frames: run ? run.len : 1,
          channel: state.channel,
        },
        { x, y } as Point,
        state.color,
        {
          tolerance: 24,
          gapClose: 2,
          contiguous: true,
          sampleAllChannels: true,
          feather: 0,
          opacity: 1,
          style: { kind: "solid" },
        },
      );
      thumbnailCache.clear();
      state.status = "Filled";
      markFirstRunSeen();
      if (created) refreshFilm();
      else refreshLight();
      return;
    }

    const { drawing, created } = ensureDrawing(scene, plane);
    engine_.ensureChannel(drawing, state.channel);
    const brush = state.tool === "eraser" ? state.eraser : state.brush;
    state.painting = true;
    strokeDrawing = drawing;
    stroke = engine_.strokeBegin(
      { drawing, channel: state.channel },
      brush,
      state.color,
      sampleFrom(x, y, event),
    );
    if (created) refreshFilm();
    else refreshLight();
  });
}

/** Add a point to the stroke in progress. */
export function strokeMove(x: number, y: number, event: PointerEvent): void {
  if (stroke === null) return;
  guard(() => {
    requireEngine().strokeExtend(stroke as number, sampleFrom(x, y, event));
    // The canvas repaints on the next frame; no React render and no film serialisation.
    schedulePaint();
  });
}

/** Finish the stroke in progress. */
export function strokeEnd(): void {
  if (stroke === null) return;
  guard(() => {
    requireEngine().strokeEnd(stroke as number);
    stroke = null;
    state.painting = false;
    if (strokeDrawing !== null) thumbnailCache.delete(strokeDrawing);
    strokeDrawing = null;
    state.status = state.tool === "eraser" ? "Erased" : state.tool === "fill" ? "Filled" : "Drawn";
    // The first-run card stays put until the stroke ends, so the paper does not move under the
    // pointer during the very first line.
    markFirstRunSeen();
    checkRoom();
    refreshLight();
  });
}

/** Abandon the stroke in progress. */
export function strokeCancel(): void {
  if (stroke === null) return;
  guard(() => {
    requireEngine().strokeCancel(stroke as number);
    stroke = null;
    state.painting = false;
    strokeDrawing = null;
    state.status = "Stroke cancelled";
    refreshLight();
  });
}

// ------------------------------------------------------------------ sheets

/** The exposure runs of the active plane. */
export function exposures(): ExposureView[] {
  const film = state.film;
  if (!film) return [];
  return exposureRuns(activePlane(film));
}

/**
 * The frame a new sheet or a hold goes on: the first frame after the run the current frame is
 * in. Inserting at `frame + 1` would split a held drawing instead of following it.
 */
function runEnd(): number {
  const runs = exposures();
  const run = runAt(runs, state.frame);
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
    markFirstRunSeen();
    refreshFilm();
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
    const current = runAt(exposureRuns(plane), state.frame)?.drawing ?? null;
    const drawing = current === null ? engine_.newDrawing() : engine_.duplicateDrawing(current);
    engine_.insertFrames(scene.id, plane.id, at, 1, drawing);
    // A duplicate is the next drawing on the sheet, not "A1 copy copy copy".
    engine_.renumberDrawings(scene.id, plane.id);
    state.frame = at;
    state.status = "Sheet duplicated";
    markFirstRunSeen();
    refreshFilm();
  });
}

/** Hold this drawing for `count` more frames, filling blank sheet before adding any. */
export function holdFrames(count: number): void {
  guard(() => {
    const film = state.film;
    if (!film || count <= 0) return;
    const engine_ = requireEngine();
    const scene = activeScene(film);
    const plane = activePlane(film);
    const plan = planHold(exposureRuns(plane), state.frame, count, scene.length);
    if (!plan) {
      engine_.insertFrames(scene.id, plane.id, runEnd(), count, null);
      state.status = `Added ${count} ${count === 1 ? "frame" : "frames"}`;
      refreshFilm();
      return;
    }
    if (plan.fill > 0) {
      engine_.setExposure(scene.id, plane.id, plan.runEnd, plan.fill, plan.drawing);
    }
    if (plan.insert > 0) {
      engine_.insertFrames(scene.id, plane.id, plan.insertAt, plan.insert, plan.drawing);
    }
    state.status = `Added ${count} ${count === 1 ? "frame" : "frames"}`;
    refreshFilm();
  });
}

/** Remove `count` frames from this one, saying when camera keys went with them. */
export function deleteFrames(count: number): void {
  guard(() => {
    const film = state.film;
    if (!film || count <= 0) return;
    const engine_ = requireEngine();
    const scene = activeScene(film);
    const keysBefore = scene.camera.keys.length;
    engine_.removeFrames(scene.id, state.frame, count);
    const keysAfter = activeScene(engine_.film()).camera.keys.length;
    const lost = Math.max(0, keysBefore - keysAfter);
    state.status =
      `Removed ${count} ${count === 1 ? "frame" : "frames"}` +
      (lost > 0
        ? `; ${lost} camera ${lost === 1 ? "key" : "keys"} went with it`
        : "");
    refreshFilm();
  });
}

/** Slide the active plane's exposures by `by` frames. */
export function slipPlane(by: number): void {
  guard(() => {
    const film = state.film;
    if (!film || by === 0) return;
    const scene = activeScene(film);
    const plane = activePlane(film);
    requireEngine().slipPlane(scene.id, plane.id, by);
    state.status = `Slipped ${plane.name} ${by > 0 ? "later" : "earlier"} by ${Math.abs(by)}`;
    refreshFilm();
  });
}

/** Add a plane above the current one and make it the plane being drawn on. */
export function addPlane(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    const engine_ = requireEngine();
    const id = engine_.addPlane(scene.id, `Plane ${scene.planes.length + 1}`);
    state.plane = id;
    state.status = "Plane added; draw the background on it";
    refreshFilm();
  });
}

/** Add an empty reference plane and make it active, ready for a video or image to import onto. */
export function addReferencePlane(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    const count = scene.planes.filter((plane) => plane.kind === "reference").length + 1;
    const id = requireEngine().addReferencePlane(scene.id, `Reference ${count}`);
    state.plane = id;
    state.status =
      "Reference plane added; import a video onto it, then pick the working column to draw on";
    refreshFilm();
  });
}

/** Remove the active plane. */
export function removePlane(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    if (scene.planes.length <= 1) {
      throw new EngineError("invalid", "a scene needs at least one plane");
    }
    const plane = activePlane(film);
    requireEngine().removePlane(scene.id, plane.id);
    state.plane = null;
    state.status = `Removed ${plane.name}`;
    refreshFilm();
  });
}

/** Move the active plane one place earlier (back) or later (forward) in the stack. */
export function movePlane(direction: -1 | 1): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    const plane = activePlane(film);
    const index = scene.planes.findIndex((candidate) => candidate.id === plane.id);
    const target = index + direction;
    if (target < 0 || target >= scene.planes.length) return;
    requireEngine().movePlane(scene.id, plane.id, target);
    state.status = `Moved ${plane.name} ${direction < 0 ? "back" : "forward"}`;
    refreshFilm();
  });
}

/** Number the active plane's drawings down the exposure sheet: A1, A2, A3. */
export function renumberDrawings(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    const plane = activePlane(film);
    requireEngine().renumberDrawings(scene.id, plane.id);
    state.status = `Renumbered ${plane.name}`;
    refreshFilm();
  });
}

export function selectPlane(plane: number): void {
  state.plane = plane;
  emit();
}

// ------------------------------------------------------------------ scenes

export function selectScene(scene: number): void {
  const film = state.film;
  if (!film) return;
  if (state.playing) stopPlay();
  guard(() => {
    requireEngine().setActiveScene(scene);
    state.plane = null;
    state.frame = 0;
    state.status = `Scene: ${film.scenes.find((candidate) => candidate.id === scene)?.name ?? "scene"}`;
    thumbnailCache.clear();
    state.thumbRevision += 1;
    refreshFilm();
    paintNow();
  });
}

export function addScene(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const engine_ = requireEngine();
    const current = activeScene(film);
    const id = engine_.addScene(`Scene ${film.scenes.length + 1}`, current.length, current.id);
    engine_.setActiveScene(id);
    state.plane = null;
    state.frame = 0;
    state.status = "Scene added";
    refreshFilm();
  });
}

export function removeScene(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    if (film.scenes.length <= 1) {
      throw new EngineError("invalid", "a film needs at least one scene");
    }
    const scene = activeScene(film);
    const engine_ = requireEngine();
    engine_.removeScene(scene.id);
    const remaining = engine_.film().scenes.find((candidate) => candidate.id !== scene.id);
    if (remaining) engine_.setActiveScene(remaining.id);
    state.plane = null;
    state.frame = 0;
    state.status = `Removed ${scene.name}`;
    refreshFilm();
  });
}

export function renameScene(name: string): void {
  const trimmed = name.trim();
  if (trimmed.length === 0) return;
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    if (scene.name === trimmed) return;
    requireEngine().renameScene(scene.id, trimmed);
    state.status = `Scene renamed to ${trimmed}`;
    refreshFilm();
  });
}

// ------------------------------------------------------------------ cues

/** Add a dialogue, sound or note cue at the current frame. */
export function addCue(kind: CueKind, text: string): boolean {
  return (
    guard(() => {
      const film = state.film;
      if (!film) return false;
      const trimmed = text.trim();
      if (trimmed.length === 0) throw new EngineError("invalid", "write what the cue says first");
      const scene = activeScene(film);
      const cue: Cue = {
        id: nextCueId(scene),
        frame: state.frame,
        kind,
        text: trimmed,
        viseme: null,
      };
      requireEngine().addCue(scene.id, cue);
      state.status = `Cue added at frame ${state.frame + 1}`;
      refreshFilm();
      return true;
    }) ?? false
  );
}

export function removeCue(id: number): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    requireEngine().removeCue(scene.id, id);
    state.status = "Cue removed";
    refreshFilm();
  });
}

// ------------------------------------------------------------------ camera

function cameraKeyAt(film: Film): CameraKey | null {
  const scene = activeScene(film);
  return scene.camera.keys.find((key) => key.frame === state.frame) ?? null;
}

/** Put a camera key on this frame where the camera already is, so adding one does not jump. */
export function keyCamera(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    const engine_ = requireEngine();
    const pose = cameraPoseAt(scene, state.frame);
    engine_.setKey(scene.id, {
      frame: state.frame,
      x: pose.x,
      y: pose.y,
      zoom: pose.zoom,
      rotation: pose.rotation,
      ease: "inOutSine",
    });
    state.status = `Camera key at frame ${state.frame + 1}`;
    refreshFilm();
  });
}

export function removeCameraKey(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    requireEngine().removeKey(scene.id, state.frame);
    state.status = "Camera key removed";
    refreshFilm();
  });
}

function writeCameraKey(change: Partial<CameraKey>): void {
  const film = state.film;
  if (!film) return;
  const scene = activeScene(film);
  const engine_ = requireEngine();
  const pose = cameraPoseAt(scene, state.frame);
  const existing = cameraKeyAt(film);
  engine_.setKey(scene.id, {
    frame: state.frame,
    x: existing?.x ?? pose.x,
    y: existing?.y ?? pose.y,
    zoom: existing?.zoom ?? pose.zoom,
    rotation: existing?.rotation ?? pose.rotation,
    ease: existing?.ease ?? "inOutSine",
    ...change,
  });
}

export function setCameraZoom(zoom: number): void {
  guard(() => {
    writeCameraKey({ zoom: Math.min(4, Math.max(0.25, zoom)) });
    state.status = `Camera zoom ${Math.round(zoom * 100)}%`;
    refreshFilm();
  });
}

export function setCameraRotation(degrees: number): void {
  guard(() => {
    writeCameraKey({ rotation: degrees });
    state.status = `Camera rotation ${Math.round(degrees)}°`;
    refreshFilm();
  });
}

/** The camera's centre across the field, in field pixels. */
export function setCameraX(x: number): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const next = Math.min(film.field.w, Math.max(0, x));
    writeCameraKey({ x: next });
    state.status = `Camera centre ${Math.round(next)} px across`;
    refreshFilm();
  });
}

/** The camera's centre down the field, in field pixels. */
export function setCameraY(y: number): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const next = Math.min(film.field.h, Math.max(0, y));
    writeCameraKey({ y: next });
    state.status = `Camera centre ${Math.round(next)} px down`;
    refreshFilm();
  });
}

export function setCameraEase(ease: CameraKey["ease"]): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const scene = activeScene(film);
    if (!cameraKeyAt(film)) return;
    requireEngine().setEase(scene.id, state.frame, ease);
    state.status = `Camera ease: ${ease}`;
    refreshFilm();
  });
}

// ------------------------------------------------------------------ transport

export function gotoFrame(frame: number): void {
  const film = state.film;
  if (!film) return;
  if (state.playing) stopPlay();
  const length = activeScene(film).length;
  state.frame = Math.min(Math.max(0, frame), Math.max(0, length - 1));
  emit();
  paintNow();
}

export function stepFrames(by: number): void {
  gotoFrame(state.frame + by);
}

export function stepDrawings(direction: -1 | 1): void {
  const film = state.film;
  if (!film) return;
  if (state.playing) stopPlay();
  gotoFrame(stepDrawing(exposures(), state.frame, direction));
}

function stopPlay(): void {
  if (playHandle !== null) cancelAnimationFrame(playHandle);
  playHandle = null;
  stopSound();
  state.playing = false;
}

/**
 * The scene's clock. Sound is the master clock when it is running: the scheduled Web Audio
 * chunks and the frame both read the same `AudioContext` time, so the picture holds to the mix.
 * Without sound the wall clock is the fallback, exactly as before.
 */
function playTick(): void {
  const film = state.film;
  if (!film || !state.playing) return;
  const scene = activeScene(film);
  const fps = state.fps;
  const elapsed = playbackSeconds() ?? Math.max(0, (performance.now() - playStarted) / 1000);
  const length = Math.max(1, scene.length);
  const raw = Math.floor(elapsed * fps);
  const looping = film.settings.loopPlayback;
  const frame = looping ? raw % length : Math.min(raw, length - 1);
  if (frame !== state.frame) {
    state.frame = frame;
    emit();
    paintNow();
  }
  if (!looping && raw >= length - 1) {
    stopPlay();
    state.status = "End of scene";
    emit();
    paintNow();
    return;
  }
  playHandle = requestAnimationFrame(playTick);
}

export function togglePlay(): void {
  const film = state.film;
  if (!film) return;
  if (state.playing) {
    stopPlay();
    state.status = "Stopped";
    emit();
    return;
  }
  state.playing = true;
  playStarted = performance.now();
  try {
    startSound(requireEngine(), activeScene(film).id, 48_000, film.settings.loopPlayback);
  } catch {
    // the picture still plays when Web Audio is unavailable
  }
  state.status = "Playing";
  emit();
  playHandle = requestAnimationFrame(playTick);
}

// ------------------------------------------------------------------ sound

function nextClipId(film: Film): number {
  let highest = 0;
  for (const track of film.sound.tracks) {
    for (const clip of track.clips) highest = Math.max(highest, clip.id);
  }
  return highest + 1;
}

export function addSoundTrack(name = "Sound track"): number | null {
  return (
    guard(() => {
      const film = state.film;
      if (!film) return null;
      const id = requireEngine().addTrack(name);
      state.status = `Sound track ${name}`;
      refreshFilm();
      return id;
    }) ?? null
  );
}

export function removeSoundTrack(track: number): void {
  guard(() => {
    requireEngine().removeTrack(track);
    state.status = "Sound track removed";
    refreshFilm();
  });
}

export function setSoundTrack(
  track: number,
  change: { name?: string; gain?: number; pan?: number; muted?: boolean },
): void {
  guard(() => {
    requireEngine().setTrack(
      track,
      change.name ?? null,
      change.gain ?? null,
      change.pan ?? null,
      change.muted ?? null,
    );
    state.status = "Sound track changed";
    refreshFilm();
  });
}

/** Add a clip of an already loaded sound to a track at the current frame. */
export function addSoundClip(track: number, sound: number, lenS: number): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const clip: SoundClip = {
      id: nextClipId(film),
      sound,
      startFrame: state.frame,
      offsetS: 0,
      lenS,
      gain: 1,
      fadeInS: 0,
      fadeOutS: 0,
    };
    requireEngine().addClip(track, clip);
    state.status = "Sound clip added";
    refreshFilm();
  });
}

export function removeSoundClip(track: number, clip: number): void {
  guard(() => {
    requireEngine().removeClip(track, clip);
    state.status = "Sound clip removed";
    refreshFilm();
  });
}

/** The waveform data for a loaded sound, for the Sound panel's canvas. */
export function soundPeaks(sound: number, buckets = 240): Float32Array {
  try {
    return requireEngine().peaks(sound, buckets);
  } catch {
    return new Float32Array(buckets);
  }
}

/** The whole scene's mix and its peak/RMS, for the sound panel's export meter. */
export function checkSoundLevels(): MixLevels | null {
  const film = state.film;
  if (!film) return null;
  try {
    return requireEngine().mixSceneLevels(activeScene(film).id, 48_000);
  } catch (error) {
    fail(error);
    return null;
  }
}

/** Mouth shapes for one dialogue cue on the sheet. */
export function lipSyncCue(cue: Cue, framesPerSyllable = 2): void {
  guard(() => {
    const film = state.film;
    if (!film || cue.kind !== "dialogue" || cue.text.trim().length === 0) return;
    const scene = activeScene(film);
    requireEngine().lipSyncWith(
      scene.id,
      cue.frame,
      cue.text,
      Math.min(6, Math.max(1, framesPerSyllable)),
      1,
      true,
      false,
      true,
    );
    state.status = `Mouth shapes for “${cue.text}”`;
    refreshFilm();
  });
}

export function toggleRecording(): void {
  if (takeActive()) {
    finishTake();
    return;
  }
  void beginTake();
}

async function beginTake(): Promise<void> {
  const film = state.film;
  if (!film || !engine || takeActive() || state.recording) return;
  try {
    const started = await startTake(requireEngine(), activeScene(film).id, 0, 48_000, 60);
    if (!started) return;
    state.recording = true;
    gotoFrame(0);
    togglePlay();
    state.status = "Recording: the film plays under the take";
    emit();
  } catch (error) {
    state.recording = false;
    // A blocked microphone is the common case, and a bare "Permission denied" with a reload
    // button reads as a crash. Say what to do instead.
    const name = error instanceof DOMException ? error.name : "";
    if (name === "NotAllowedError" || name === "SecurityError") {
      state.error =
        "The browser is blocking the microphone. Allow it for this site in the address bar, then press Record again.";
      state.errorFatal = false;
      state.status = "Microphone blocked";
      emit();
      return;
    }
    if (name === "NotFoundError") {
      state.error = "No microphone was found. Connect one, then press Record again.";
      state.errorFatal = false;
      state.status = "No microphone";
      emit();
      return;
    }
    fail(error);
  }
}

function finishTake(): void {
  if (!takeActive()) {
    state.recording = false;
    emit();
    return;
  }
  if (state.playing) stopPlay();
  const result: RecordingResult | null = stopTake(requireEngine());
  state.recording = false;
  if (!result) {
    state.status = "Recording stopped";
    emit();
    return;
  }
  state.status = "Recorded a take on the scratch track";
  refreshFilm();
}

// ------------------------------------------------------------------ history

export function undo(): void {
  guard(() => {
    const label = requireEngine().undo();
    state.status = label ? `Undid ${label}` : "Nothing to undo";
    if (label === null) refreshLight();
    else if (label === "Draw") {
      // A pixel edit does not change the document's shape, and the thumbnail can catch up after
      // the step is acknowledged; the canvas and the undo buttons update now.
      thumbnailCache.clear();
      refreshLight({ thumbs: false });
      window.setTimeout(() => {
        state.thumbRevision += 1;
        emit();
      }, 150);
    } else refreshFilm();
  });
}

export function redo(): void {
  guard(() => {
    const label = requireEngine().redo();
    state.status = label ? `Redid ${label}` : "Nothing to redo";
    if (label === null) refreshLight();
    else if (label === "Draw") {
      thumbnailCache.clear();
      refreshLight({ thumbs: false });
      window.setTimeout(() => {
        state.thumbRevision += 1;
        emit();
      }, 150);
    } else refreshFilm();
  });
}

// ------------------------------------------------------------------ tools

export function setTool(tool: Tool): void {
  state.tool = tool;
  state.status = tool === "fill" ? "Fill: click inside a shape" : `Tool: ${tool}`;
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

/** Change a field of the brush in hand. */
export function setBrush(patch: Partial<Brush>): void {
  if (state.tool === "eraser") state.eraser = { ...state.eraser, ...patch };
  else state.brush = { ...state.brush, ...patch };
  emit();
}

export function setColor(color: Color): void {
  state.color = color;
  emit();
}

/** Set the colour from a hex field; returns false when the text is not a colour. */
export function setColourHex(text: string): boolean {
  const color = hexToColor(text);
  if (!color) return false;
  setColor(color);
  return true;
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
  paintNow();
}

/** Show the dialogue over the light table, or take it away. */
export function setCaptions(on: boolean): void {
  state.captions = on;
  state.status = on ? "Captions on" : "Captions off";
  emit();
}

/** Put a sentence in the header's status line, for a panel that owns a long job. */
export function reportStatus(text: string): void {
  state.status = text;
  emit();
}

export function setOnionSkin(patch: Partial<OnionSkin>): void {
  state.onionSkin = { ...state.onionSkin, ...patch };
  emit();
  paintNow();
}

export function resetOnionSkin(): void {
  const film = state.film;
  state.onionSkin = film ? { ...film.settings.onion } : { ...ONION };
  emit();
  paintNow();
}

// ------------------------------------------------------------------ palette

export function selectSwatch(index: number): void {
  const film = state.film;
  const swatch = film?.palette.swatches[index];
  if (!swatch) return;
  state.color = swatch.color;
  state.status = `${swatch.name} in hand`;
  emit();
}

export function addSwatch(): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const name = `Colour ${film.palette.swatches.length + 1}`;
    requireEngine().addSwatch(name, state.color);
    state.status = `${name} added to the palette`;
    refreshFilm();
  });
}

export function removeSwatch(index: number): void {
  guard(() => {
    const film = state.film;
    const swatch = film?.palette.swatches[index];
    if (!swatch) return;
    requireEngine().removeSwatch(index);
    state.status = `${swatch.name} removed`;
    refreshFilm();
  });
}

/**
 * Replace the film's palette with one from the library or a pack. It is one undoable document
 * step, so the swatches a person picked are what the palette panel and `h.state()` show.
 */
export function applyPalette(palette: Palette): void {
  guard(() => {
    requireEngine().setPalette(palette);
    state.status = `Palette: ${palette.name}`;
    refreshFilm();
  });
}

/**
 * Lay the light table under a library paper stock. The stock is the studio's working surface, not
 * a mark on the film, so this never enters the undo trail or the document.
 */
export function setPaperStock(id: string, name: string, color: Color | null): void {
  state.paper = id;
  state.paperColor = color;
  state.status = `Paper: ${name}`;
  emit();
  paintNow();
}

// ------------------------------------------------------------------ licence

const LICENCE_STORAGE_KEY = "pegbar.licenceKey";

/** The key this browser remembered, if any. */
function storedLicence(): string | null {
  try {
    return localStorage.getItem(LICENCE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function rememberLicence(key: string | null): void {
  try {
    if (key === null) localStorage.removeItem(LICENCE_STORAGE_KEY);
    else localStorage.setItem(LICENCE_STORAGE_KEY, key);
  } catch {
    // A browser that refuses storage keeps the key for this session only.
  }
}

/** Verify a licence key against the embedded public key and apply what it allows. */
export function applyLicence(key: string): void {
  try {
    const trimmed = key.trim();
    if (trimmed.length === 0) {
      throw new EngineError("licence", "Paste the key from your receipt first");
    }
    const entitlements = requireEngine().setLicence(
      trimmed,
      LICENCE_PUBLIC_KEY_BYTES,
      Math.floor(Date.now() / 1000),
    );
    state.entitlements = entitlements;
    state.licenceKey = trimmed;
    rememberLicence(trimmed);
    state.licenceError = null;
    state.error = null;
    state.status = `Licence accepted: ${entitlements.tier}`;
    fitExportScale();
    emit();
  } catch (error) {
    const message = messageOf(error);
    state.licenceError = message;
    state.status = "Licence key not accepted";
    emit();
  }
}

export function clearLicence(): void {
  requireEngine().clearLicence();
  state.entitlements = requireEngine().entitlements();
  state.licenceKey = null;
  rememberLicence(null);
  state.licenceError = null;
  state.status = "Licence removed; the studio is on the free tier";
  fitExportScale();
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
  const title = (state.title || film.meta.title).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return title.length > 0 ? title : "film";
}

/** The film's name as shown in the header and used for every download. */
export function setFilmTitle(title: string): void {
  state.title = title;
  emit();
}

/** Write the title into the document as one undoable step, when the field is committed. */
export function commitFilmTitle(): void {
  const film = state.film;
  if (!film || !engine) return;
  const title = state.title.trim();
  if (title === film.meta.title) {
    state.title = title || "Untitled film";
    emit();
    return;
  }
  guard(() => {
    requireEngine().setTitle(title);
    state.status = title.length > 0 ? `Title: ${title}` : "Title cleared";
    refreshFilm();
  });
}

/**
 * Save the project as a file, and clear the browser copy.
 *
 * A manual Save is the moment the person has the work in their own hands. The file is written
 * first; the IndexedDB session is then cleared in the same queue as the autosaves, so a reload
 * after saving starts a new film and the file is opened from Open. The first change after the
 * save writes a fresh full session, so autosave and crash recovery resume immediately.
 */
export async function saveProject(): Promise<void> {
  const film = state.film;
  if (!engine || !film) return;
  try {
    const bytes = engine.save();
    engine.checkpoint();
    state.journalEntries = 0;
    sessionCleared = true;
    state.sessionCleared = true;
    await ensureWriter().enqueue(null, []);
    download(bytes, `${fileStem(film)}.pegbar`, "application/octet-stream");
    state.status = `Saved ${bytes.length} bytes. Open the file to come back to it.`;
    emit();
  } catch (error) {
    fail(error);
  }
}

export function openProject(bytes: Uint8Array): void {
  guard(() => {
    const warnings = requireEngine().open(bytes);
    state.frame = 0;
    state.scene = null;
    state.plane = null;
    markFirstRunSeen();
    state.onionSkin = { ...requireEngine().film().settings.onion };
    const opened = requireEngine().film();
    state.title = opened.meta.title.trim() || "Untitled film";
    state.fps = Math.round(opened.fps.num / Math.max(1, opened.fps.den));
    state.status = warnings.length > 0 ? `Opened with ${warnings.length} warnings` : "Opened";
    roomWarned = false;
    // A film that opened short must say so where it cannot be missed: the status line is gone
    // at the next click, and saving from here writes the film without what was left out.
    state.notice = openedShortNotice(warnings);
    // Opening a file is not a journal entry; write the whole opened film as the new session.
    sessionCleared = true;
    refreshFilm();
  });
}

function exportOpts(
  format: string,
  overrides: Record<string, unknown> = {},
  scale = state.exportScale,
): Record<string, unknown> {
  const film = state.film;
  const field = film?.field ?? { w: 1920, h: 1080, dpi: 96 };
  const width = Math.max(1, Math.round(field.w * scale));
  const height = Math.max(1, Math.round(field.h * scale));
  return {
    format,
    scenes: null,
    range: null,
    width,
    height,
    fps: { num: state.fps, den: 1 },
    loops: null,
    transparent: state.exportBackground === "transparent",
    background: exportPaper(),
    quality: 90,
    watermark: false,
    sound: true,
    atlas: { columns: null, padding: 0, json: true, powerOfTwo: false },
    video: {
      codec: format === "webm" ? "vp9" : "h264",
      bitrateKbps: 6000,
      crf: 20,
    },
    ...overrides,
  };
}

/**
 * The engine's sentence when an export taller than the tier allows would be refused, or null when
 * it fits. The studio asks this before it serialises the film or starts a worker, so a free-tier
 * person is told at the click rather than after the work.
 */
function tierRefusal(height: number): EngineError | null {
  const entitlements = state.entitlements;
  if (!entitlements || entitlements.maxExportHeight <= 0) return null;
  if (height <= entitlements.maxExportHeight) return null;
  const tier =
    entitlements.tier === "free"
      ? "Free"
      : entitlements.tier === "pro"
        ? "Pro"
        : "Studio";
  return new EngineError(
    "licence",
    `${tier} exports are limited to ${entitlements.maxExportHeight} lines; this one is ${height}`,
  );
}

/**
 * The export sizes the studio offers, as fractions of the field, largest first. Two-thirds is
 * offered when it lands on whole, even pixels (1920×1080 becomes 1280×720), which is the largest
 * size the free tier writes for a 1080-line film.
 */
export function exportScales(field: { w: number; h: number }): number[] {
  const twoThirds = 2 / 3;
  const w = (field.w * 2) / 3;
  const h = (field.h * 2) / 3;
  const whole = Number.isInteger(w) && Number.isInteger(h) && w % 2 === 0 && h % 2 === 0;
  return whole ? [2, 1, twoThirds, 0.5, 0.25] : [2, 1, 0.5, 0.25];
}

/** Whether the tier this studio is on writes an export `height` pixels high. */
export function exportHeightAllowed(height: number): boolean {
  const entitlements = state.entitlements;
  return !entitlements || entitlements.maxExportHeight <= 0 || height <= entitlements.maxExportHeight;
}

// Once a person picks a size it is theirs; until then the studio keeps the size at the largest
// one their tier writes, so the first export of a free-tier film works instead of being refused.
let exportScaleChosen = false;

function fitExportScale(): void {
  if (exportScaleChosen) return;
  const film = state.film;
  if (!film || !state.entitlements) return;
  const offered = exportScales(film.field).filter((scale) => scale <= 1);
  const best =
    offered.find((scale) => exportHeightAllowed(Math.max(1, Math.round(film.field.h * scale)))) ??
    offered[offered.length - 1]!;
  state.exportScale = best;
}

/** Choose the export size as a fraction of the field. */
export function setExportScale(scale: number): void {
  exportScaleChosen = true;
  state.exportScale = Math.min(Math.max(scale, 0.05), 2);
  emit();
}

/** Choose what the general Export button makes. */
export function setExportFormat(format: State["exportFormat"]): void {
  state.exportFormat = format;
  emit();
}

/** Set the film's working rate: 12, 24, 25 or 30 frames a second. */
export function setFps(fps: number): void {
  const rate = Math.min(60, Math.max(1, Math.round(fps)));
  state.fps = rate;
  // The rate belongs to the document, so a saved project reopens at the rate it was made with.
  if (engine) engine.setFps({ num: rate, den: 1 });
  state.status = `${rate} frames a second`;
  emit();
}

export function setExportBackground(background: ExportBackground): void {
  state.exportBackground = background;
  state.status =
    background === "transparent"
      ? "Exports will have a transparent background"
      : background === "white"
        ? "Exports will have a white background"
        : "Exports will have the paper behind them, as on the light table";
  emit();
}

/**
 * The colour an export is laid on where a scene has no background of its own. The light table
 * shows the film on its paper, so that is what an export carries unless white was asked for; a
 * transparent export in a format with no alpha falls back to it too.
 */
function exportPaper(): Color {
  if (state.exportBackground === "white") return { r: 255, g: 255, b: 255, a: 255 };
  return state.paperColor ?? TABLE_PAPER;
}

/** Export on a worker; the main thread stays live and Cancel terminates the worker. */
function workerExport(
  project: Uint8Array,
  opts: Record<string, unknown>,
): Promise<{ bytes: Uint8Array; report: ExportReport }> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./export-worker.ts", import.meta.url), { type: "module" });
    } catch (error) {
      reject(error);
      return;
    }
    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      exportCancel = null;
      worker.terminate();
      action();
    };
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data as {
        ok?: boolean;
        bytes?: Uint8Array;
        report?: ExportReport;
        message?: string;
        kind?: string;
        progress?: ExportProgress;
      };
      if (data.progress) {
        state.exportProgress = data.progress;
        emit();
        return;
      }
      const ok = data.ok === true;
      if (ok && data.bytes && data.report) {
        finish(() => resolve({ bytes: data.bytes!, report: data.report! }));
      } else {
        finish(() =>
          reject(new EngineError(data.kind ?? "io", data.message ?? "the export failed")),
        );
      }
    };
    worker.onerror = (event) =>
      finish(() => reject(new Error(event.message || "the export worker did not start")));
    exportCancel = () => finish(() => reject(new ExportCancelled()));
    worker.postMessage({ project, opts, licence: state.licenceKey }, [project.buffer as ArrayBuffer]);
  });
}

/** Stop the export worker and clear its bar. */
export function cancelExport(): void {
  exportCancelled = true;
  if (exportCancel) {
    exportCancel();
    return;
  }
  if (state.exporting) {
    state.exporting = false;
    state.exportProgress = null;
    state.status = "Export cancelled";
    emit();
  }
}

/**
 * Run one export on the worker, or in the page when the worker cannot start, and return its
 * bytes. The sprite sheet's second file is the caller's business.
 */
async function renderExport(
  format: ExportFormat,
  scale = state.exportScale,
): Promise<{ bytes: Uint8Array; report: ExportReport }> {
  const opts = exportOpts(format, {}, scale);
  // Let the bar and the header status reach the screen before the project is serialised.
  await new Promise<void>((resolve) => setTimeout(resolve, 16));
  if (exportCancelled) throw new ExportCancelled();
  const project = requireEngine().save();
  try {
    return await workerExport(project, opts);
  } catch (error) {
    if (error instanceof ExportCancelled || error instanceof EngineError) throw error;
    // A browser that cannot start the worker must still be able to export a file the engine
    // writes itself. Video needs the worker for its WebCodecs encoders, so say that instead.
    if (format === "mp4" || format === "webm") {
      throw new EngineError(
        "unsupported",
        "This browser could not start the video export worker; try a reload.",
      );
    }
    return requireEngine().export(opts);
  }
}

export async function exportFilm(format: ExportFormat): Promise<void> {
  const film = state.film;
  if (!film || state.exporting) return;
  // A sprite sheet's atlas is a second file. The first click writes the sheet and keeps its
  // atlas; the next click writes the atlas, so the two files never race each other in the
  // browser's download queue.
  if (format === "spriteSheet" && lastAtlas) {
    const atlas = lastAtlas;
    lastAtlas = null;
    state.atlasReady = false;
    download(new TextEncoder().encode(atlas), `${fileStem(film)}.json`, "application/json");
    state.status = "Atlas JSON downloaded";
    emit();
    return;
  }
  const height = Math.max(1, Math.round(film.field.h * state.exportScale));
  const refusal = tierRefusal(height);
  if (refusal) {
    fail(refusal);
    return;
  }
  exportCancelled = false;
  state.exporting = true;
  state.exportProgress = null;
  state.error = null;
  state.status = "Exporting…";
  emit();
  try {
    const { bytes, report } = await renderExport(format);
    if (exportCancelled) {
      state.status = "Export cancelled";
      return;
    }
    const extension = format === "pngSequence" ? "zip" : format === "spriteSheet" ? "png" : format;
    download(bytes, `${fileStem(film)}.${extension}`, "application/octet-stream");
    if (format === "spriteSheet" && report.atlasJson) {
      lastAtlas = report.atlasJson;
      state.atlasReady = true;
      state.status = `Exported ${report.frames} frames. Click again for the atlas.`;
    } else {
      state.status = `Exported ${report.frames} frames`;
    }
  } catch (error) {
    if (error instanceof ExportCancelled) state.status = "Export cancelled";
    else fail(error);
  } finally {
    state.exporting = false;
    state.exportProgress = null;
    emit();
  }
}

/**
 * The same export the Export button makes, returned rather than downloaded, so Publish can
 * upload it. The header's progress bar and Cancel work for it too. `scale` lets Publish keep a
 * free-tier film inside the tier's line limit instead of being refused.
 */
export async function exportFilmBytes(
  format: ExportFormat,
  scale = state.exportScale,
): Promise<Uint8Array> {
  if (!state.film) throw new EngineError("io", "There is no film to export.");
  if (state.exporting) {
    throw new EngineError("busy", "An export is already running. Wait for it to finish.");
  }
  const height = Math.max(1, Math.round(state.film.field.h * scale));
  const refusal = tierRefusal(height);
  if (refusal) throw refusal;
  exportCancelled = false;
  state.exporting = true;
  state.exportProgress = null;
  state.error = null;
  state.status = "Exporting the film for publishing…";
  emit();
  try {
    const { bytes } = await renderExport(format, scale);
    if (exportCancelled) throw new ExportCancelled();
    return bytes;
  } catch (error) {
    state.status =
      error instanceof ExportCancelled
        ? "Export cancelled"
        : "The film could not be exported for publishing";
    throw error;
  } finally {
    state.exporting = false;
    state.exportProgress = null;
    emit();
  }
}

/** Write the atlas of the sprite sheet last exported, without exporting the sheet again. */
export function exportAtlas(): void {
  const film = state.film;
  if (!film || !lastAtlas) return;
  download(new TextEncoder().encode(lastAtlas), `${fileStem(film)}.json`, "application/json");
  state.status = "Atlas JSON downloaded";
  emit();
}

/** Write the film's dialogue as WebVTT, beside the exported film. */
export function downloadCaptions(): void {
  const film = state.film;
  if (!film) return;
  const text = buildCaptions(film, state.fps);
  download(new TextEncoder().encode(text), `${fileStem(film)}.vtt`, "text/vtt");
  state.status =
    text.trim() === "WEBVTT" ? "No dialogue cues to caption yet" : "Captions downloaded";
  emit();
}

/**
 * A PNG of the frame on the light table, for a published film's poster.
 *
 * The poster is the picture the person is looking at when they press Publish, drawn without the
 * guides, the peg bar or a reference plane, the way an export draws a frame. A frame that cannot
 * be drawn leaves the poster out rather than failing the publish.
 */
export function posterPng(width = 640): Promise<Uint8Array | null> {
  const film = state.film;
  if (!film || !engine) return Promise.resolve(null);
  try {
    const scene = activeScene(film);
    const frame = Math.min(Math.max(state.frame, 0), Math.max(0, scene.length - 1));
    const height = Math.max(1, Math.round((width * film.field.h) / film.field.w));
    const pixels = engine.renderFrame(scene.id, frame, {
      width,
      height,
      background: scene.background ?? exportPaper(),
      paper: true,
      onion: null,
      channels: { pencil: true, ink: true, paint: true },
      reference: false,
      guides: false,
      pegbar: false,
      onlyPlane: null,
    });
    const canvas = document.createElement("canvas");
    putPixels(canvas, pixels, width, height);
    const { promise, resolve } = Promise.withResolvers<Uint8Array | null>();
    canvas.toBlob((blob) => {
      if (!blob) {
        resolve(null);
        return;
      }
      void blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)));
    }, "image/png");
    return promise;
  } catch {
    return Promise.resolve(null);
  }
}

/**
 * Import a file into the film. `startFrame` is where an imported sound starts; it defaults to
 * the playhead, and the sound panel passes 0 so a music bed lands at the start of the scene
 * rather than wherever the person happened to be looking.
 */
export function importFile(
  bytes: Uint8Array,
  kind: ImportOpts["kind"],
  name: string,
  startFrame = state.frame,
): void {
  guard(() => {
    const film = state.film;
    if (!film) return;
    const engine_ = requireEngine();
    const scene = activeScene(film);

    const report = engine_.importInto(bytes, {
      kind,
      scene: scene.id,
      plane: null,
      startFrame,
      hold: 2,
      channel: state.channel,
      name,
    }) as unknown as ImportReport;

    const sounds = Number(report.sounds ?? 0);
    const drawings = Number(report.drawings ?? 0);
    const firstWarning = Array.isArray(report.warnings) ? report.warnings[0] : null;
    state.status =
      sounds > 0
        ? `Imported ${sounds} ${sounds === 1 ? "sound" : "sounds"}${firstWarning ? ` · ${firstWarning}` : ""}`
        : `Imported ${drawings} ${drawings === 1 ? "drawing" : "drawings"}`;
    // The import is one history op; write the whole film so a reload keeps it and Undo still
    // removes the whole import in one step.
    sessionCleared = true;
    refreshFilm();
  });
}

/** The reference plane's name from a file name, with its extension dropped. */
function videoStem(name: string): string {
  const stem = name.replace(/\.[^.]+$/, "").trim();
  return stem.length > 0 ? stem : "Video reference";
}

/**
 * Read a video in the page and put its frames on a reference plane.
 *
 * The browser cannot demux a video, so this seeks an HTMLVideoElement through the file and turns
 * each newly shown frame into a PNG; the engine then imports the sequence exactly as it imports
 * any other PNG sequence. If a reference plane is selected the frames go onto it; otherwise a new
 * reference plane is added under the working plane. A reference is a guide: it draws under the
 * drawing and never appears in an export.
 */
export async function importVideoFile(file: File): Promise<void> {
  if (state.videoImporting || !state.ready) return;
  state.videoImporting = true;
  state.error = null;
  state.status = "Reading the video…";
  emit();
  try {
    const read = await readVideoFrames(file, (done, total) => {
      state.status = `Reading the video… ${done} of ${total}`;
      emit();
    });
    const engine_ = requireEngine();
    const film = engine_.film();
    const scene = activeScene(film);
    const active =
      state.plane === null
        ? undefined
        : scene.planes.find((plane) => plane.id === state.plane);
    const name = videoStem(file.name);
    const plane =
      active?.kind === "reference"
        ? active.id
        : engine_.addReferencePlane(scene.id, name);
    const report = engine_.importInto(read.bytes, {
      kind: "pngSequence",
      scene: scene.id,
      plane,
      startFrame: 0,
      hold: 1,
      channel: "pencil",
      name,
    }) as unknown as ImportReport;
    const frames = Number(report.drawings ?? read.frames);
    const count = `${frames} ${frames === 1 ? "frame" : "frames"}`;
    state.status = read.truncated
      ? `Imported the first ${count} onto a reference plane · it draws under the working plane and stays out of exports`
      : `Imported ${count} onto a reference plane · it draws under the working plane and stays out of exports`;
    // The import is one document step; write the whole film so a reload keeps it.
    sessionCleared = true;
    refreshFilm();
  } catch (error) {
    fail(error);
  } finally {
    state.videoImporting = false;
    emit();
  }
}

// ------------------------------------------------------------------ rendering

/** The colour of the paper the light table sits under; the screen render is opaque paper. */
const TABLE_PAPER: Color = { r: 242, g: 236, b: 221, a: 255 };

/**
 * How the editor renders a frame: paper behind everything, overlays on, and the light table when
 * it is switched on. The screen render is opaque, so the engine's premultiplied pixels are also
 * straight alpha and need no per-pixel conversion before they reach the canvas.
 *
 * The light table asks for the reference planes, because tracing over one is what a reference is
 * for. A caller that wants a picture of the film rather than of the table passes `false`: the
 * film strip's thumbnails do, and every export leaves references out on its own.
 */
function editorRenderOpts(
  film: Film,
  width = film.field.w,
  height = film.field.h,
  reference = true,
): RenderOpts {
  return {
    width,
    height,
    background: state.paperColor ?? TABLE_PAPER,
    paper: true,
    onion: state.onion && !state.playing ? { ...state.onionSkin } : null,
    channels: { pencil: true, ink: true, paint: true },
    reference,
    guides: true,
    pegbar: true,
    onlyPlane: null,
  };
}

/** Write an opaque RGBA8 frame into a canvas without walking the pixels in JavaScript. */
function putPixels(
  canvas: HTMLCanvasElement,
  pixels: Uint8Array,
  width: number,
  height: number,
): void {
  if (width === 0 || height === 0) return;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return;
  // A view over the engine's own frame, not a copy of it: at 1080p the copy is 8 MB and several
  // milliseconds of every frame, and `putImageData` reads the pixels before it returns, which is
  // before the engine can render again. The frame is opaque, so premultiplied and straight alpha
  // are the same values.
  const view = new Uint8ClampedArray(pixels.buffer as ArrayBuffer, pixels.byteOffset, pixels.byteLength);
  context.putImageData(new ImageData(view, width, height), 0, 0);
}

/**
 * Render the current frame into a canvas. A still frame is rendered at the film's own
 * resolution and scaled down by CSS to fit the light table, so the pixels stay in film
 * coordinates: the journeys and the measuring tools read them the way the film is written, and
 * a drawing hand sees every pixel it puts down. A playing film is rendered at the size it is
 * shown, and the frame it stops on is painted again in full.
 */
export function paint(canvas: HTMLCanvasElement): void {
  const film = state.film;
  if (!film || !engine) return;
  const scene = activeScene(film);
  if (state.frame < 0 || state.frame >= scene.length) return;
  const { width, height } = state.playing
    ? playbackSize(film.field, canvas.getBoundingClientRect().width, window.devicePixelRatio || 1)
    : { width: film.field.w, height: film.field.h };
  const pixels = engine.renderFrame(scene.id, state.frame, editorRenderOpts(film, width, height));
  putPixels(canvas, pixels, width, height);
}

/** A small picture of a drawing, as a data URL, for the film strip. */
export function thumbnailUrl(scene: number, frame: number, drawing: number | null): string {
  const film = state.film;
  if (!film || !engine || drawing === null) return "";
  const hit = thumbnailCache.get(drawing);
  if (hit !== undefined) return hit;
  try {
    const width = 144;
    const height = Math.max(1, Math.round((width * film.field.h) / film.field.w));
    const pixels = engine.renderFrame(
      scene,
      frame,
      // A thumbnail is a picture of the film, so it leaves a reference out.
      editorRenderOpts(film, width, height, false),
    );
    const canvas = document.createElement("canvas");
    putPixels(canvas, pixels, width, height);
    const url = canvas.toDataURL("image/png");
    thumbnailCache.set(drawing, url);
    return url;
  } catch {
    // A thumbnail is an aid; a frame that cannot be drawn small must not stop the studio.
    return "";
  }
}
