/**
 * The engine: loads the WebAssembly module and wraps the session the application drives.
 *
 * The module is built by `scripts/build-wasm.sh` into `static/wasm`, which Vite serves as-is.
 * Model objects cross as JSON, pixels as `Uint8Array`, and errors as `{ kind, message }`.
 */

import init, { WasmSession, formatVersion } from "../static/wasm/pegbar_wasm.js";
import type {
  AudioChunk,
  Brush,
  CameraKey,
  CameraPose,
  Channel,
  Color,
  Cue,
  Entitlements,
  EngineEvent,
  ExposureView,
  ExportReport,
  FillOpts,
  FillRun,
  Film,
  ImportOpts,
  Issue,
  MixLevels,
  RecordingResult,
  Palette,
  PlaneChange,
  Point,
  RasterTarget,
  RenderOpts,
  Sample,
  SoundClip,
  Transform,
} from "./model";

/** An engine error as it crosses the boundary. */
export class EngineError extends Error {
  readonly kind: string;

  constructor(kind: string, message: string) {
    super(message);
    this.name = "EngineError";
    this.kind = kind;
  }
}

function wrap<T>(run: () => T): T {
  try {
    return run();
  } catch (thrown) {
    if (thrown && typeof thrown === "object" && "message" in thrown) {
      const kind = "kind" in thrown && typeof thrown.kind === "string" ? thrown.kind : "internal";
      const message = typeof thrown.message === "string" ? thrown.message : String(thrown);
      throw new EngineError(kind, message);
    }
    throw new EngineError("internal", String(thrown));
  }
}

let ready: Promise<void> | null = null;

/** Load the WebAssembly module once. */
export function loadEngine(): Promise<void> {
  if (!ready) {
    ready = init().then(() => undefined);
  }
  return ready;
}

/** The file format version the engine reads and writes. */
export function engineFormatVersion(): number {
  return formatVersion();
}

/**
 * One open film and its engines.
 *
 * The generated bindings are untyped (the module is built without declarations), so each method
 * casts the engine's own return value to the shape the Rust contract fixes for it. These are
 * boundary casts on this project's own module, not on outside data: the shapes are the ones
 * `crates/pegbar-core/src/model.rs` serialises, and `model.ts` mirrors them.
 */
export class Engine {
  private readonly session: WasmSession;

  private constructor(session: WasmSession) {
    this.session = session;
  }

  /** A new film of `frames` frames. */
  static create(fpsNum = 24, fpsDen = 1, width = 1920, height = 1080, frames = 24): Engine {
    return new Engine(new WasmSession(fpsNum, fpsDen, width, height, frames));
  }

  /** A film opened from a project file. */
  static fromProject(bytes: Uint8Array): Engine {
    return new Engine(wrap(() => WasmSession.fromProject(bytes)));
  }

  film(): Film {
    return wrap(() => this.session.film() as Film);
  }

  setFilm(film: Film): void {
    wrap(() => this.session.setFilm(film));
  }

  validate(): Issue[] {
    return wrap(() => this.session.validate() as Issue[]);
  }

  memoryBytes(): number {
    return this.session.memoryBytes();
  }

  /** Bytes the drawings hold, without the frame cache: what a saved film is measured by. */
  drawingBytes(): number {
    return this.session.drawingBytes();
  }

  // paper
  strokeBegin(target: RasterTarget, brush: Brush, color: Color, sample: Sample): number {
    return wrap(() => this.session.strokeBegin(target, brush, color, sample));
  }

  strokeExtend(stroke: number, sample: Sample): void {
    wrap(() => this.session.strokeExtend(stroke, sample));
  }

  strokeEnd(stroke: number): void {
    wrap(() => this.session.strokeEnd(stroke));
  }

  strokeCancel(stroke: number): void {
    wrap(() => this.session.strokeCancel(stroke));
  }

  // sheet
  newDrawing(name?: string): number {
    return wrap(() => this.session.newDrawing(name));
  }

  ensureChannel(drawing: number, channel: Channel): void {
    wrap(() => this.session.ensureChannel(drawing, channel));
  }

  duplicateDrawing(drawing: number): number {
    return wrap(() => this.session.duplicateDrawing(drawing));
  }

  removeDrawing(drawing: number): void {
    wrap(() => this.session.removeDrawing(drawing));
  }

  renameDrawing(drawing: number, name: string): void {
    wrap(() => this.session.renameDrawing(drawing, name));
  }

  setExposure(
    scene: number,
    plane: number,
    start: number,
    len: number,
    drawing: number | null,
  ): void {
    wrap(() => this.session.setExposure(scene, plane, start, len, drawing ?? undefined));
  }

  insertFrames(
    scene: number,
    plane: number,
    start: number,
    len: number,
    drawing: number | null,
  ): void {
    wrap(() => this.session.insertFrames(scene, plane, start, len, drawing ?? undefined));
  }

  removeFrames(scene: number, start: number, len: number): void {
    wrap(() => this.session.removeFrames(scene, start, len));
  }

  setSceneLength(scene: number, length: number): void {
    wrap(() => this.session.setSceneLength(scene, length));
  }

  moveScene(scene: number, index: number): void {
    wrap(() => this.session.moveScene(scene, index));
  }

  slipPlane(scene: number, plane: number, by: number): void {
    wrap(() => this.session.slipPlane(scene, plane, by));
  }

  addPlane(scene: number, name: string, index?: number): number {
    return wrap(() => this.session.addPlane(scene, name, index));
  }

  /** A reference plane: a guide to draw over, never rendered in the film. */
  addReferencePlane(scene: number, name: string, index?: number): number {
    return wrap(() => this.session.addReferencePlane(scene, name, index));
  }

  removePlane(scene: number, plane: number): void {
    wrap(() => this.session.removePlane(scene, plane));
  }

  movePlane(scene: number, plane: number, index: number): void {
    wrap(() => this.session.movePlane(scene, plane, index));
  }

  setPlane(scene: number, plane: number, change: PlaneChange): void {
    wrap(() => this.session.setPlane(scene, plane, change));
  }

  addScene(name: string, length: number, after?: number): number {
    return wrap(() => this.session.addScene(name, length, after));
  }

  removeScene(scene: number): void {
    wrap(() => this.session.removeScene(scene));
  }

  renameScene(scene: number, name: string): void {
    wrap(() => this.session.renameScene(scene, name));
  }

  renumberDrawings(scene: number, plane: number): void {
    wrap(() => this.session.renumberDrawings(scene, plane));
  }

  drawingAt(scene: number, plane: number, frame: number): number | null {
    const value = this.session.drawingAt(scene, plane, frame);
    return value === undefined ? null : value;
  }

  exposures(scene: number, plane: number): ExposureView[] {
    return wrap(() => this.session.exposures(scene, plane) as ExposureView[]);
  }

  setFps(fps: { num: number; den: number }): void {
    wrap(() => this.session.setFps(fps));
  }

  // ink
  fill(target: RasterTarget, at: Point, color: Color, opts: FillOpts): void {
    wrap(() => this.session.fill(target, at, color, opts));
  }

  /** Fill the same point on every distinct drawing a held run shows. */
  fillRun(run: FillRun, at: Point, color: Color, opts: FillOpts): void {
    wrap(() => this.session.fillRun(run, at, color, opts));
  }

  addSwatch(name: string, color: Color): void {
    wrap(() => this.session.addSwatch(name, color));
  }

  removeSwatch(index: number): void {
    wrap(() => this.session.removeSwatch(index));
  }

  setPalette(palette: Palette): void {
    wrap(() => this.session.setPalette(palette));
  }

  pick(drawing: number, at: Point): Color {
    return wrap(() => this.session.pick(drawing, at) as Color);
  }

  // camera
  setKey(scene: number, key: CameraKey): void {
    wrap(() => this.session.setKey(scene, key));
  }

  removeKey(scene: number, frame: number): void {
    wrap(() => this.session.removeKey(scene, frame));
  }

  setEase(scene: number, frame: number, ease: CameraKey["ease"]): void {
    wrap(() => this.session.setEase(scene, frame, ease));
  }

  poseAt(scene: number, frame: number): CameraPose {
    return wrap(() => this.session.poseAt(scene, frame) as CameraPose);
  }

  // document
  setTitle(title: string): void {
    wrap(() => this.session.setTitle(title));
  }

  setActiveScene(scene: number): void {
    wrap(() => this.session.setActiveScene(scene));
  }

  // sound
  peaks(sound: number, buckets: number): Float32Array {
    return wrap(() => this.session.peaks(sound, buckets) as Float32Array);
  }

  startPlayback(scene: number, sampleRate: number): void {
    wrap(() => this.session.startPlayback(scene, sampleRate));
  }

  playbackChunk(frames: number): AudioChunk | null {
    const chunk = this.session.playbackChunk(frames);
    return chunk === undefined || chunk === null ? null : (chunk as AudioChunk);
  }

  mixSceneLevels(scene: number, sampleRate: number): MixLevels {
    return wrap(() => this.session.mixSceneLevels(scene, sampleRate) as MixLevels);
  }

  lipSyncWith(
    scene: number,
    startFrame: number,
    text: string,
    framesPerSyllable: number,
    wordGap: number,
    closeMouth: boolean,
    dialogueCue: boolean,
    replace: boolean,
  ): void {
    wrap(() =>
      this.session.lipSyncWith(
        scene,
        startFrame,
        text,
        framesPerSyllable,
        wordGap,
        closeMouth,
        dialogueCue,
        replace,
      ),
    );
  }

  startRecording(
    scene: number,
    startFrame: number,
    sampleRate: number,
    channels: number,
    maxSeconds: number,
  ): void {
    wrap(() =>
      this.session.startRecording(scene, startFrame, sampleRate, channels, maxSeconds),
    );
  }

  pushRecording(samples: Float32Array): number {
    return wrap(() => this.session.pushRecording(samples));
  }

  finishRecording(): RecordingResult {
    return wrap(() => this.session.finishRecording() as RecordingResult);
  }

  addTrack(name: string): number {
    return wrap(() => this.session.addTrack(name));
  }

  removeTrack(track: number): void {
    wrap(() => this.session.removeTrack(track));
  }

  setTrack(
    track: number,
    name?: string | null,
    gain?: number | null,
    pan?: number | null,
    muted?: boolean | null,
  ): void {
    wrap(() =>
      this.session.setTrack(
        track,
        name ?? undefined,
        gain ?? undefined,
        pan ?? undefined,
        muted ?? undefined,
      ),
    );
  }

  addClip(track: number, clip: SoundClip): void {
    wrap(() => this.session.addClip(track, clip));
  }

  removeClip(track: number, clip: number): void {
    wrap(() => this.session.removeClip(track, clip));
  }

  setClip(track: number, clip: SoundClip): void {
    wrap(() => this.session.setClip(track, clip));
  }

  // cues
  addCue(scene: number, cue: Cue): void {
    wrap(() => this.session.addCue(scene, cue));
  }

  removeCue(scene: number, cue: number): void {
    wrap(() => this.session.removeCue(scene, cue));
  }

  planeTransform(
    scene: number,
    plane: number,
    frame: number,
    width: number,
    height: number,
  ): Transform {
    return wrap(() => this.session.planeTransform(scene, plane, frame, width, height) as Transform);
  }

  // render
  renderFrame(scene: number, frame: number, opts: RenderOpts): Uint8Array {
    return wrap(() => this.session.renderFrame(scene, frame, opts));
  }

  /** A frame as an export writes it: with the free tier's mark when the licence asks for one. */
  renderFrameForExport(scene: number, frame: number, opts: RenderOpts): Uint8Array {
    return wrap(() => this.session.renderFrameForExport(scene, frame, opts));
  }

  frameSize(): [number, number] {
    const [width, height] = this.session.frameSize();
    return [width ?? 0, height ?? 0];
  }

  // history
  undo(): string | null {
    const label = wrap(() => this.session.undo());
    return label === undefined ? null : label;
  }

  redo(): string | null {
    const label = wrap(() => this.session.redo());
    return label === undefined ? null : label;
  }

  canUndo(): boolean {
    return this.session.canUndo();
  }

  canRedo(): boolean {
    return this.session.canRedo();
  }

  undoLabel(): string | null {
    return this.session.undoLabel() ?? null;
  }

  redoLabel(): string | null {
    return this.session.redoLabel() ?? null;
  }

  journal(): unknown[] {
    return wrap(() => this.session.journal() as unknown[]);
  }

  checkpoint(): void {
    this.session.checkpoint();
  }

  replayJournal(entries: unknown[]): number {
    return wrap(() => this.session.replayJournal(entries));
  }

  // files
  save(): Uint8Array {
    return wrap(() => this.session.save());
  }

  open(bytes: Uint8Array): string[] {
    return wrap(() => this.session.openProject(bytes) as string[]);
  }

  export(opts: Record<string, unknown>): { bytes: Uint8Array; report: ExportReport } {
    const result = wrap(
      () => this.session.export(opts) as { bytes: Uint8Array; report: ExportReport },
    );
    return result;
  }

  importInto(bytes: Uint8Array, opts: ImportOpts): Record<string, unknown> {
    return wrap(() => this.session.importInto(bytes, opts) as Record<string, unknown>);
  }

  // licence
  setLicence(key: string, publicKey: Uint8Array, nowUnix: number): Entitlements {
    return wrap(() => this.session.setLicence(key, publicKey, nowUnix) as Entitlements);
  }

  entitlements(): Entitlements {
    return wrap(() => this.session.entitlements() as Entitlements);
  }

  clearLicence(): void {
    this.session.clearLicence();
  }

  // events and clock
  drainEvents(): EngineEvent[] {
    return wrap(() => this.session.drainEvents() as EngineEvent[]);
  }

  frameAt(elapsedSeconds: number, looping: boolean): number {
    return this.session.frameAt(elapsedSeconds, looping);
  }

  playRange(): [number, number] {
    const [from, to] = this.session.playRange();
    return [from ?? 0, to ?? 0];
  }
}
