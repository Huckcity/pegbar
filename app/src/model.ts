/**
 * The document model, as the engine sends it. Field names are camelCase because the engine
 * serialises with `rename_all = "camelCase"`; ids are plain numbers.
 *
 * This mirrors `crates/pegbar-core/src/model.rs`. A change there needs a change here.
 */

export type Channel = "pencil" | "ink" | "paint";
export type PlaneKind = "background" | "character" | "overlay" | "reference";
export type Blend = "normal" | "multiply" | "screen" | "overlay";
export type Ease =
  | "linear"
  | "hold"
  | "inQuad"
  | "outQuad"
  | "inOutQuad"
  | "inCubic"
  | "outCubic"
  | "inOutCubic"
  | "inOutSine";
export type TipShape = "round" | "square" | "ellipse" | "image";
export type BrushMode = "normal" | "erase" | "smudge" | "multiply" | "screen";
export type PointerKind = "pen" | "mouse" | "touch" | "eraser";
export type Viseme =
  | "rest"
  | "ah"
  | "ee"
  | "oh"
  | "oo"
  | "closed"
  | "teeth"
  | "tongue";
export type CueKind = "dialogue" | "sfx" | "music" | "viseme" | "note";
export type Tier = "free" | "pro" | "studio";

export interface Color {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

export interface Fps {
  num: number;
  den: number;
}

export interface Field {
  w: number;
  h: number;
  dpi: number;
}

export interface Pegbar {
  center: Point;
  pegSpacing: number;
  holeRadius: number;
  visible: boolean;
}

export interface Exposure {
  start: number;
  len: number;
  drawing: number | null;
}

export interface Plane {
  id: number;
  name: string;
  kind: PlaneKind;
  depth: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  blend: Blend;
  offset: Point;
  exposures: Exposure[];
}

export interface CameraKey {
  frame: number;
  x: number;
  y: number;
  zoom: number;
  rotation: number;
  ease: Ease;
}

export interface CameraTrack {
  keys: CameraKey[];
  guideFields: number;
  safeAction: number;
  safeTitle: number;
  showGuides: boolean;
}

export interface Cue {
  id: number;
  frame: number;
  kind: CueKind;
  text: string;
  viseme: Viseme | null;
}

export interface Scene {
  id: number;
  name: string;
  length: number;
  planes: Plane[];
  camera: CameraTrack;
  cues: Cue[];
  background: Color | null;
}

export interface Drawing {
  id: number;
  name: string;
  size: Size;
  pegOffset: Point;
  notes: string;
}

export interface SoundClip {
  id: number;
  sound: number;
  startFrame: number;
  offsetS: number;
  lenS: number;
  gain: number;
  fadeInS: number;
  fadeOutS: number;
}

export interface SoundTrack {
  id: number;
  name: string;
  gain: number;
  pan: number;
  muted: boolean;
  clips: SoundClip[];
}

/** One bounded block of interleaved audio from the engine's playback or mix. */
export interface AudioChunk {
  sampleRate: number;
  channels: number;
  data: Float32Array;
}

/** The whole mix plus the levels the export meter reads. */
export interface MixLevels extends AudioChunk {
  peak: number;
  rms: number;
}

/** The track and clip a finished take was placed on. */
export interface RecordingResult {
  track: number;
  clip: number;
}

/** What an import brought into the film. */
export interface ImportReport {
  drawings: number;
  frames: number;
  sounds: number;
  warnings: string[];
}

export interface Swatch {
  name: string;
  color: Color;
}

export interface Palette {
  id: number;
  name: string;
  swatches: Swatch[];
}

export interface Brush {
  id: number;
  name: string;
  shape: TipShape;
  tipImage: number | null;
  hardness: number;
  aspect: number;
  angle: number;
  size: number;
  minSize: number;
  opacity: number;
  flow: number;
  spacing: number;
  sizeFromPressure: number;
  opacityFromPressure: number;
  sizeFromTilt: number;
  pressureCurve: [number, number, number, number];
  stabiliser: number;
  jitter: number;
  scatter: number;
  grain: number;
  texture: number | null;
  mode: BrushMode;
  wet: number;
}

export interface OnionSkin {
  before: number;
  after: number;
  opacity: number;
  previous: Color;
  next: Color;
  allPlanes: boolean;
}

export interface FilmSettings {
  onion: OnionSkin;
  loopPlayback: boolean;
  playRange: [number, number] | null;
  showPegbar: boolean;
  showField: boolean;
  simulatePressure: boolean;
  activeScene: number;
  activePlane: number;
  activeChannel: Channel;
  activeBrush: number | null;
}

export interface FilmMeta {
  title: string;
  author: string;
  createdUnix: number;
  modifiedUnix: number;
  notes: string;
}

export interface Film {
  format: number;
  id: number;
  meta: FilmMeta;
  fps: Fps;
  field: Field;
  pegbar: Pegbar;
  paper: number | null;
  palette: Palette;
  scenes: Scene[];
  drawings: Drawing[];
  sound: { tracks: SoundTrack[] };
  settings: FilmSettings;
}

export interface Sample {
  x: number;
  y: number;
  zoom?: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  timeMs: number;
  pointer: PointerKind;
}

export interface RasterTarget {
  drawing: number;
  channel: Channel;
}

export interface RenderOpts {
  width: number;
  height: number;
  background: Color | null;
  paper: boolean;
  onion: OnionSkin | null;
  channels: { pencil: boolean; ink: boolean; paint: boolean };
  reference: boolean;
  guides: boolean;
  pegbar: boolean;
  onlyPlane: number | null;
}

export interface FillOpts {
  tolerance: number;
  gapClose: number;
  contiguous: boolean;
  sampleAllChannels: boolean;
  feather: number;
  opacity: number;
  /** How the fill's colour varies across the region; solid is the paint bucket. */
  style: FillStyle;
}

export type FillStyle =
  | { kind: "solid" }
  | { kind: "gradient"; to: Color; angle: number; extent: number }
  | { kind: "texture"; texture: number; strength: number };

/** A run of frames on one plane to paint with the bucket. */
export interface FillRun {
  scene: number;
  plane: number;
  /** The first frame of the run. */
  frame: number;
  /** How many frames the run covers. */
  frames: number;
  channel: Channel;
}

export type ImportKind =
  | "auto"
  | "pegbar"
  | "pngSequence"
  | "image"
  | "psd"
  | "ora"
  | "gif"
  | "video"
  | "audio"
  | "brushPack";

export interface ImportOpts {
  kind: ImportKind;
  scene: number | null;
  plane: number | null;
  startFrame: number;
  hold: number;
  channel: Channel;
  name: string | null;
}

export interface ExposureView {
  start: number;
  len: number;
  drawing: number | null;
}

export interface Issue {
  severity: "error" | "warning";
  message: string;
  scene: number | null;
  plane: number | null;
  frame: number | null;
}

export interface Entitlements {
  tier: Tier;
  maxExportHeight: number;
  watermark: boolean;
  desktop: boolean;
  scripting: boolean;
  studio: boolean;
  maxHostedBytes: number;
  seats: number;
}

export interface ExportReport {
  format: string | null;
  frames: number;
  bytes: number;
  atlasJson: string | null;
  notes: string[];
}

export interface Transform {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
}

/** Where the camera is on a frame, as `session.poseAt` reports it. */
export interface CameraPose {
  x: number;
  y: number;
  zoom: number;
  rotation: number;
}

/** A partial change to a plane, as `session.setPlane` takes it. */
export interface PlaneChange {
  name?: string;
  depth?: number;
  opacity?: number;
  visible?: boolean;
  locked?: boolean;
  blend?: Blend;
  offset?: Point;
}

/** A change the engine reported. The shape is `{ kind: payload }`. */
export type EngineEvent = Record<string, unknown>;
