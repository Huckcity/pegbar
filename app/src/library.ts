/**
 * The starter library, and the brushes a person makes themselves.
 *
 * The build copies `library/` beside the studio's own files, so everything here is fetched from
 * `./library/...` relative to the page. The manifest is read once; each file is fetched the first
 * time something asks for it and kept for the session. A failed fetch is not cached, so a network
 * hiccup does not poison the rest of the session.
 *
 * The person's own brushes are not files: they live in this browser, saved from the brush editor
 * and exported in a pack. They are listed beside the library's in the brush picker.
 */

import { hexToColor } from "./colour";
import type { Brush, BrushMode, Color, Palette, Swatch, TipShape } from "./model";

export interface LibraryEntry {
  id: string;
  name: string;
  path: string;
  licence?: string;
  blurb?: string;
}

export interface LibraryBrushEntry extends LibraryEntry {
  defaultColor: string;
}

export interface LibraryPaperEntry extends LibraryEntry {
  paperId: number | null;
  width: number | null;
  height: number | null;
  tileable: boolean;
  baseColor: string;
}

export interface LibraryPaletteEntry extends LibraryEntry {
  paletteId: number | null;
}

export interface LibraryTemplateEntry extends LibraryEntry {
  frames: number;
  fps: number;
  width: number;
  height: number;
}

export interface LibraryFilmEntry extends LibraryEntry {
  frames: number | null;
  fps: number | null;
  durationMs: number | null;
  poster: string | null;
}

export interface LibraryPackEntry extends LibraryEntry {
  version: string;
  price: number | null;
}

export interface LibraryManifest {
  format: number;
  name: string;
  version: string;
  licence: string;
  brushes: LibraryBrushEntry[];
  palettes: LibraryPaletteEntry[];
  papers: LibraryPaperEntry[];
  templates: LibraryTemplateEntry[];
  films: LibraryFilmEntry[];
  packs: LibraryPackEntry[];
}

/** A brush the person saved, as it is listed beside the library's. */
export interface SavedBrush {
  /** The slug the picker's test id and storage use: "Chalk line" is "chalk-line". */
  id: string;
  name: string;
  params: Brush;
  savedUnix: number;
}

const TIP_SHAPES: TipShape[] = ["round", "square", "ellipse", "image"];
const BRUSH_MODES: BrushMode[] = ["normal", "erase", "smudge", "multiply", "screen"];
const OWN_BRUSH_KEY = "pegbar.brushes";

// ------------------------------------------------------------------ manifest

function documentBase(): string {
  return typeof document === "undefined" ? "http://localhost/" : document.baseURI;
}

let base: URL | null = null;

/**
 * Point the library at another root. The studio never calls this: the base is the page the
 * studio was served from, which puts the library at `/app/library/` on the site and at
 * `/library/` under `vite preview`. The tests use it to stand a library in front of a fake fetch.
 */
export function setLibraryBase(url: string | URL): void {
  base = new URL(url, documentBase());
  resetLibraryCache();
}

/** Where a library path is fetched from, for tests and for error messages. */
export function libraryUrl(path: string): URL {
  const clean = path.replace(/^\/+/, "");
  return new URL(`library/${clean}`, base ?? documentBase());
}

const byteCache = new Map<string, Promise<Uint8Array>>();
const jsonCache = new Map<string, Promise<unknown>>();
let manifestPromise: Promise<LibraryManifest> | null = null;

/** Forget everything fetched. The studio does not need it; a test does. */
export function resetLibraryCache(): void {
  byteCache.clear();
  jsonCache.clear();
  manifestPromise = null;
}

async function download(path: string): Promise<Uint8Array> {
  const url = libraryUrl(path);
  const response = await fetch(url.href);
  if (!response.ok) {
    throw new Error(
      `the library could not load ${path} (${response.status} ${response.statusText})`,
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** The bytes of one library file, fetched once and kept for the session. */
export function fetchLibraryBytes(path: string): Promise<Uint8Array> {
  let pending = byteCache.get(path);
  if (!pending) {
    pending = download(path).catch((error: unknown) => {
      byteCache.delete(path);
      throw error;
    });
    byteCache.set(path, pending);
  }
  return pending;
}

async function fetchJson(path: string): Promise<unknown> {
  let pending = jsonCache.get(path);
  if (!pending) {
    pending = (async () => {
      const bytes = await fetchLibraryBytes(path);
      try {
        return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
      } catch (error) {
        throw new Error(`${path} is not valid JSON (${messageOf(error)})`);
      }
    })().catch((error: unknown) => {
      jsonCache.delete(path);
      throw error;
    });
    jsonCache.set(path, pending);
  }
  return pending;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function record(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function numberOr(value: unknown, fallback: number): number {
  return finite(value) ?? fallback;
}

function listOf(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : [];
}

function entryFields(source: Record<string, unknown>): { id: string; name: string; path: string } | null {
  const id = text(source.id);
  const name = text(source.name);
  const path = text(source.path);
  return id.length > 0 && name.length > 0 && path.length > 0 ? { id, name, path } : null;
}

function common(source: Record<string, unknown>): Pick<LibraryEntry, "licence" | "blurb"> {
  return { licence: text(source.licence), blurb: text(source.blurb) };
}

function brushEntries(raw: unknown): LibraryBrushEntry[] {
  const entries: LibraryBrushEntry[] = [];
  for (const item of listOf(raw)) {
    const source = record(item);
    const fields = entryFields(source);
    if (!fields) continue;
    entries.push({
      ...fields,
      ...common(source),
      defaultColor: text(source.defaultColor, "#2b2a27"),
    });
  }
  return entries;
}

function paletteEntries(raw: unknown): LibraryPaletteEntry[] {
  const entries: LibraryPaletteEntry[] = [];
  for (const item of listOf(raw)) {
    const source = record(item);
    const fields = entryFields(source);
    if (!fields) continue;
    entries.push({
      ...fields,
      ...common(source),
      paletteId: finite(source.paletteId),
    });
  }
  return entries;
}

function paperEntries(raw: unknown): LibraryPaperEntry[] {
  const entries: LibraryPaperEntry[] = [];
  for (const item of listOf(raw)) {
    const source = record(item);
    const fields = entryFields(source);
    if (!fields) continue;
    entries.push({
      ...fields,
      ...common(source),
      paperId: finite(source.paperId),
      width: finite(source.width),
      height: finite(source.height),
      tileable: source.tileable === true,
      baseColor: text(source.baseColor, "#f6f1e6"),
    });
  }
  return entries;
}

function templateEntries(raw: unknown): LibraryTemplateEntry[] {
  const entries: LibraryTemplateEntry[] = [];
  for (const item of listOf(raw)) {
    const source = record(item);
    const fields = entryFields(source);
    if (!fields) continue;
    entries.push({
      ...fields,
      ...common(source),
      frames: Math.max(1, Math.round(numberOr(source.frames, 24))),
      fps: Math.max(1, Math.round(numberOr(source.fps, 24))),
      width: Math.max(1, Math.round(numberOr(source.width, 1920))),
      height: Math.max(1, Math.round(numberOr(source.height, 1080))),
    });
  }
  return entries;
}

function filmEntries(raw: unknown): LibraryFilmEntry[] {
  const entries: LibraryFilmEntry[] = [];
  for (const item of listOf(raw)) {
    const source = record(item);
    const fields = entryFields(source);
    if (!fields) continue;
    entries.push({
      ...fields,
      ...common(source),
      frames: finite(source.frames),
      fps: finite(source.fps),
      durationMs: finite(source.durationMs),
      poster: typeof source.poster === "string" ? source.poster : null,
    });
  }
  return entries;
}

function packEntries(raw: unknown): LibraryPackEntry[] {
  const entries: LibraryPackEntry[] = [];
  for (const item of listOf(raw)) {
    const source = record(item);
    const fields = entryFields(source);
    if (!fields) continue;
    entries.push({
      ...fields,
      ...common(source),
      version: text(source.version, "1.0.0"),
      price: finite(source.price),
    });
  }
  return entries;
}

/** Read a manifest the studio and `library/tools/check.mjs` agree on. */
export function parseLibraryManifest(raw: unknown): LibraryManifest {
  const source = record(raw);
  const format = finite(source.format);
  if (format === null) throw new Error("the library manifest has no format");
  if (format !== 1) throw new Error(`the library manifest is format ${format}; this studio reads 1`);
  return {
    format,
    name: text(source.name, "Pegbar library"),
    version: text(source.version, "1.0.0"),
    licence: text(source.licence, "CC0-1.0"),
    brushes: brushEntries(source.brushes),
    palettes: paletteEntries(source.palettes),
    papers: paperEntries(source.papers),
    templates: templateEntries(source.templates),
    films: filmEntries(source.films),
    packs: packEntries(source.packs),
  };
}

/** The manifest, fetched once. */
export function loadManifest(): Promise<LibraryManifest> {
  if (!manifestPromise) {
    manifestPromise = fetchJson("manifest.json")
      .then(parseLibraryManifest)
      .catch((error: unknown) => {
        manifestPromise = null;
        throw error;
      });
  }
  return manifestPromise;
}

export async function libraryBrushes(): Promise<LibraryBrushEntry[]> {
  return (await loadManifest()).brushes;
}

export async function libraryPalettes(): Promise<LibraryPaletteEntry[]> {
  return (await loadManifest()).palettes;
}

export async function libraryPapers(): Promise<LibraryPaperEntry[]> {
  return (await loadManifest()).papers;
}

export async function libraryTemplates(): Promise<LibraryTemplateEntry[]> {
  return (await loadManifest()).templates;
}

export async function libraryFilms(): Promise<LibraryFilmEntry[]> {
  return (await loadManifest()).films;
}

export async function libraryPacks(): Promise<LibraryPackEntry[]> {
  return (await loadManifest()).packs;
}

/** The bytes of any library file, for a template, a sample film, a paper or a pack. */
export function readLibraryBytes(entry: LibraryEntry): Promise<Uint8Array> {
  return fetchLibraryBytes(entry.path);
}

// ------------------------------------------------------------------ brushes

/** Read one brush file: the same JSON shape `library/brushes/*.json` uses. */
export async function readLibraryBrush(entry: LibraryEntry): Promise<Brush> {
  const raw = await fetchJson(entry.path);
  return normaliseBrush(raw, entry.name);
}

/**
 * Coerce a brush from a file, a pack or storage. Every field is checked, so a foreign pack can
 * bring a brush the studio can draw with and nothing it cannot.
 */
export function normaliseBrush(raw: unknown, fallbackName = "Brush"): Brush {
  const source = record(raw);
  const curve = listOf(source.pressureCurve);
  const shape = TIP_SHAPES.includes(source.shape as TipShape)
    ? (source.shape as TipShape)
    : "round";
  const mode = BRUSH_MODES.includes(source.mode as BrushMode)
    ? (source.mode as BrushMode)
    : "normal";
  return {
    id: Math.round(numberOr(source.id, 1)),
    name: text(source.name, fallbackName) || fallbackName,
    shape,
    tipImage: finite(source.tipImage),
    hardness: clamp01(numberOr(source.hardness, 0.85)),
    aspect: Math.max(0.05, numberOr(source.aspect, 1)),
    angle: numberOr(source.angle, 0),
    size: Math.max(1, numberOr(source.size, 6)),
    minSize: Math.max(0, numberOr(source.minSize, 1.5)),
    opacity: clamp01(numberOr(source.opacity, 0.92)),
    flow: clamp01(numberOr(source.flow, 1)),
    spacing: Math.min(1, Math.max(0.005, numberOr(source.spacing, 0.08))),
    sizeFromPressure: clamp01(numberOr(source.sizeFromPressure, 0.75)),
    opacityFromPressure: clamp01(numberOr(source.opacityFromPressure, 0.35)),
    sizeFromTilt: clamp01(numberOr(source.sizeFromTilt, 0)),
    pressureCurve: [
      numberOr(curve[0], 0.25),
      numberOr(curve[1], 0.25),
      numberOr(curve[2], 0.75),
      numberOr(curve[3], 0.75),
    ],
    stabiliser: clamp01(numberOr(source.stabiliser, 0.25)),
    jitter: clamp01(numberOr(source.jitter, 0)),
    scatter: Math.max(0, numberOr(source.scatter, 0)),
    grain: clamp01(numberOr(source.grain, 0)),
    texture: finite(source.texture),
    mode,
    wet: clamp01(numberOr(source.wet, 0)),
  };
}

/** Read one palette file: the same JSON shape `library/palettes/*.json` uses. */
export async function readLibraryPalette(entry: LibraryEntry): Promise<Palette> {
  return normalisePalette(await fetchJson(entry.path), entry.name);
}

export function normalisePalette(raw: unknown, fallbackName = "Palette"): Palette {
  const source = record(raw);
  const swatches: Swatch[] = [];
  for (const [index, item] of listOf(source.swatches).entries()) {
    const swatch = record(item);
    const color = normaliseColor(swatch.color);
    if (!color) continue;
    swatches.push({ name: text(swatch.name, `Colour ${index + 1}`), color });
  }
  return {
    id: Math.round(numberOr(source.id, 1)),
    name: text(source.name, fallbackName) || fallbackName,
    swatches,
  };
}

function normaliseColor(raw: unknown): Color | null {
  if (typeof raw === "string") return hexToColor(raw);
  const source = record(raw);
  const r = finite(source.r);
  const g = finite(source.g);
  const b = finite(source.b);
  if (r === null || g === null || b === null) return null;
  return {
    r: channel(r),
    g: channel(g),
    b: channel(b),
    a: channel(numberOr(source.a, 255)),
  };
}

function channel(value: number): number {
  return Math.min(255, Math.max(0, Math.round(value)));
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

// ------------------------------------------------------------------ own brushes

/** The slug the picker uses for a brush name, as the journeys look it up. */
export function brushSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "brush";
}

let ownCache: SavedBrush[] | null = null;
const ownListeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // A browser can refuse access to storage; the brushes then live for this session only.
    return null;
  }
}

function readStoredBrushes(): SavedBrush[] {
  const raw = storage()?.getItem(OWN_BRUSH_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const brushes: SavedBrush[] = [];
    for (const item of parsed) {
      const source = record(item);
      const name = text(source.name);
      if (name.length === 0) continue;
      const id = text(source.id) || brushSlug(name);
      brushes.push({
        id,
        name,
        params: normaliseBrush(source.params, name),
        savedUnix: numberOr(source.savedUnix, 0),
      });
    }
    return brushes;
  } catch {
    return [];
  }
}

function ownBrushesNow(): SavedBrush[] {
  if (ownCache === null) ownCache = readStoredBrushes();
  return ownCache;
}

function publishOwn(change: SavedBrush[]): void {
  ownCache = change;
  try {
    storage()?.setItem(OWN_BRUSH_KEY, JSON.stringify(change));
  } catch {
    // A browser that refuses storage still lists the brushes for this session.
  }
  for (const listener of ownListeners) listener();
}

/** The brushes this browser saved, newest last. */
export function ownBrushes(): SavedBrush[] {
  return ownBrushesNow();
}

export function subscribeOwnBrushes(listener: () => void): () => void {
  ownListeners.add(listener);
  return () => {
    ownListeners.delete(listener);
  };
}

/** A stable snapshot for `useSyncExternalStore`; it changes identity only when a brush does. */
export function ownBrushesSnapshot(): SavedBrush[] {
  return ownBrushesNow();
}

/** Save (or replace, by slug) a brush among the person's own. */
export function saveOwnBrush(name: string, params: Brush): SavedBrush {
  const trimmed = name.trim() || params.name.trim() || "Untitled brush";
  const id = brushSlug(trimmed);
  const saved: SavedBrush = {
    id,
    name: trimmed,
    params: normaliseBrush({ ...params, name: trimmed }, trimmed),
    savedUnix: Date.now(),
  };
  publishOwn([...ownBrushesNow().filter((brush) => brush.id !== id), saved]);
  return saved;
}

/** Add a brush that came from a pack, under its own name. */
export function addOwnBrush(brush: Brush): SavedBrush {
  return saveOwnBrush(brush.name, brush);
}

export function removeOwnBrush(id: string): void {
  publishOwn(ownBrushesNow().filter((brush) => brush.id !== id));
}

/** Remove every saved brush. The studio has no button for this; a test and a reset use it. */
export function clearOwnBrushes(): void {
  publishOwn([]);
  try {
    storage()?.removeItem(OWN_BRUSH_KEY);
  } catch {
    // Nothing to clear when storage is off.
  }
}
