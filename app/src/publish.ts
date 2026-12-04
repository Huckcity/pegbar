/**
 * Publishing a film to the films Worker.
 *
 * The studio exports the film on the path the Export button already uses, draws a poster from the
 * frame on the light table, writes the dialogue as WebVTT and posts all of it as one
 * `multipart/form-data` request to `POST /api/films` (docs/WAVE3.md §1):
 *
 *   file      the film bytes, video/mp4, video/webm or image/gif
 *   poster    a PNG of one frame
 *   captions  the WebVTT text, when the film has dialogue
 *   meta      JSON { title, author, width, height, fps, frames, durationMs, mime, listed }
 *
 * The Worker answers `201 { id, slug, url, manageUrl, galleryUrl }`. The manage link carries its
 * key in the fragment, so only a person who kept the link can unpublish; the studio keeps the
 * whole record in the browser and offers it again when the film is reopened. Unpublishing posts
 * that key alone as `X-Pegbar-Manage`; there is no session on either side.
 *
 * Nothing here touches the engine or the page, so the tests drive it with fake bytes and a fake
 * fetch. `PublishPanel` wires in the studio's real export and poster.
 */

import type { Film } from "./model";
import { buildCaptions, captionCues } from "./captions";

export type PublishFormat = "mp4" | "webm" | "gif";

/** Where the films Worker lives unless the build names another origin. */
export const DEFAULT_PUBLISH_ORIGIN = "https://pegbar-films.adam-p-gibbons.workers.dev";

/** A record of one published film, as the studio keeps it in the browser. */
export interface PublishRecord {
  id: string;
  slug: string;
  /** The share link: `<origin>/f/<slug>`. */
  url: string;
  /** The share link with `#manage=<key>`; the key is the only proof of ownership. */
  manageUrl: string;
  galleryUrl: string;
  listed: boolean;
  publishedUnix: number;
}

/** The `meta` field of an upload. */
export interface PublishMeta {
  title: string;
  author: string;
  width: number;
  height: number;
  fps: number;
  frames: number;
  durationMs: number;
  mime: string;
  listed: boolean;
}

/** The part of `window.localStorage` the studio uses, for the tests' fake. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type PublishFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface PublishRequest {
  film: Film;
  /** The film's rate on the clock. */
  fps: number;
  title: string;
  /** The export size as a fraction of the field: the same one the Export button uses. */
  scale: number;
  format: PublishFormat;
  listed: boolean;
  /** The studio's export path, returning the bytes instead of downloading them. */
  exportBytes: (format: PublishFormat) => Promise<Uint8Array>;
  /** A PNG of one frame for the player and the gallery, or null when none can be drawn. */
  poster: () => Promise<Uint8Array | null> | Uint8Array | null;
  origin?: string;
  fetchImpl?: PublishFetch;
  /** Where the record is remembered; the panel passes the browser's localStorage. */
  storage?: KeyValueStore | null;
  /** What the upload is doing, for the panel's status line. */
  report?: (stage: string) => void;
}

const UNREACHABLE = "Could not reach the films Worker. Check the connection and try again.";
const UNREADABLE = "The films Worker sent back something the studio could not read.";
const STORAGE_PREFIX = "pegbar.publish.";

/** The Worker's origin: the build's setting, or the deployed Worker. */
export function publishOrigin(): string {
  const configured = import.meta.env.VITE_PUBLISH_ORIGIN;
  const value = typeof configured === "string" ? configured.trim() : "";
  return (value.length > 0 ? value : DEFAULT_PUBLISH_ORIGIN).replace(/\/+$/, "");
}

export function mimeOf(format: PublishFormat): string {
  switch (format) {
    case "mp4":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "gif":
      return "image/gif";
  }
}

/** A file name stem from the film's title, the same shape the studio's downloads use. */
function stemOf(title: string): string {
  const stem = title.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return stem.length > 0 ? stem : "film";
}

/** The `meta` JSON, with the picture's real size so the player can letterbox it. */
export function publishMeta(input: {
  film: Film;
  title: string;
  fps: number;
  scale: number;
  format: PublishFormat;
  listed: boolean;
}): PublishMeta {
  const rate = Math.max(1, Math.round(Number.isFinite(input.fps) ? input.fps : 24));
  const scale = Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1;
  const frames = input.film.scenes.reduce((total, scene) => total + Math.max(0, scene.length), 0);
  return {
    title: input.title.trim() || input.film.meta.title.trim() || "Untitled film",
    author: input.film.meta.author.trim() || "Anonymous",
    width: Math.max(1, Math.round(input.film.field.w * scale)),
    height: Math.max(1, Math.round(input.film.field.h * scale)),
    fps: rate,
    frames,
    durationMs: Math.round((frames * 1000) / rate),
    mime: mimeOf(input.format),
    listed: input.listed,
  };
}

/** The body, in the contract's order: file, poster, captions, meta. */
export function publishForm(parts: {
  bytes: Uint8Array;
  format: PublishFormat;
  poster: Uint8Array | null;
  captions: string | null;
  meta: PublishMeta;
}): FormData {
  const stem = stemOf(parts.meta.title);
  const form = new FormData();
  // Copies with their own buffers: an engine byte array is a view into WebAssembly memory,
  // which a Blob cannot take.
  const file = new Uint8Array(parts.bytes);
  form.append(
    "file",
    new Blob([file.buffer], { type: mimeOf(parts.format) }),
    `${stem}.${parts.format}`,
  );
  if (parts.poster) {
    const poster = new Uint8Array(parts.poster);
    form.append("poster", new Blob([poster.buffer], { type: "image/png" }), `${stem}.png`);
  }
  if (parts.captions !== null) {
    form.append("captions", new Blob([parts.captions], { type: "text/vtt" }), `${stem}.vtt`);
  }
  form.append("meta", JSON.stringify(parts.meta));
  return form;
}

/** A plain sentence for every refusal, so nobody is shown a status code. */
export function publishError(status: number): string {
  switch (status) {
    case 400:
      return "The films Worker could not read the film's details. Try publishing again.";
    case 403:
      return "That manage key is not right for this film, so it was left as it is.";
    case 404:
      return "The films Worker has no film at that address. It may already be unpublished.";
    case 413:
      return "That film is too large to publish. Export a smaller size or a shorter film and try again.";
    case 415:
      return "The films Worker cannot play that file type. Publish as MP4, WebM or GIF.";
    case 429:
      return "Too many films have been published from this connection in the last hour. Try again later.";
    default:
      return status >= 500
        ? "The films Worker had a problem. Try again in a moment."
        : "The films Worker refused the film. Try again in a moment.";
  }
}

/** The key in a manage link's fragment, decoded; empty when the link carries none. */
export function manageKeyOf(manageUrl: string): string {
  const hash = manageUrl.indexOf("#");
  if (hash < 0) return "";
  for (const part of manageUrl.slice(hash + 1).split("&")) {
    const equals = part.indexOf("=");
    const name = equals < 0 ? part : part.slice(0, equals);
    if (name !== "manage") continue;
    const value = equals < 0 ? "" : part.slice(equals + 1);
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return "";
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

/**
 * What identifies a film between visits.
 *
 * The engine gives every film id 1 and never stamps the creation time, so neither is an identity
 * on its own: the title is the only thing that survives a save and a reopen. A built or imported
 * project that does carry a creation time is kept apart by it. Renaming a film after publishing
 * moves its remembered record with the name; the manage link the person kept still works.
 */
export function filmIdentity(film: Film): string {
  const title = film.meta.title.trim().toLowerCase().replace(/\s+/g, " ");
  return `${title.length > 0 ? title : "untitled"}:${film.meta.createdUnix}`;
}

function browserStore(): KeyValueStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Keep the record under the film's identity, so reopening the film offers the links again. */
export function rememberPublish(
  film: Film,
  record: PublishRecord,
  store: KeyValueStore | null = browserStore(),
): void {
  if (!store) return;
  try {
    store.setItem(`${STORAGE_PREFIX}${filmIdentity(film)}`, JSON.stringify(record));
  } catch {
    // A full or refused storage is not a reason to lose the link that was just made.
  }
}

/** The record in a stored string, or null when the string is not one. */
function storedRecord(raw: string | null): PublishRecord | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const fields = parsed as Record<string, unknown>;
    if (
      typeof fields.id !== "string" ||
      typeof fields.url !== "string" ||
      typeof fields.manageUrl !== "string" ||
      fields.url.length === 0 ||
      fields.manageUrl.length === 0
    ) {
      return null;
    }
    return parsed as PublishRecord;
  } catch {
    return null;
  }
}

/** The record remembered for this film, or null when it was never published here. */
export function recallPublish(
  film: Film,
  store: KeyValueStore | null = browserStore(),
): PublishRecord | null {
  if (!store) return null;
  try {
    return storedRecord(store.getItem(`${STORAGE_PREFIX}${filmIdentity(film)}`));
  } catch {
    return null;
  }
}

/** Forget the film's record, after it has been unpublished. */
export function forgetPublish(
  film: Film,
  store: KeyValueStore | null = browserStore(),
): void {
  if (!store) return;
  try {
    store.removeItem(`${STORAGE_PREFIX}${filmIdentity(film)}`);
  } catch {
    // Nothing to do: the record is only a convenience.
  }
}

function recordOf(body: unknown, listed: boolean): PublishRecord {
  if (!body || typeof body !== "object") throw new Error(UNREADABLE);
  const data = body as Record<string, unknown>;
  const url = typeof data.url === "string" ? data.url : "";
  const manageUrl = typeof data.manageUrl === "string" ? data.manageUrl : "";
  if (url.length === 0 || manageUrl.length === 0) throw new Error(UNREADABLE);
  return {
    id: typeof data.id === "string" ? data.id : String(data.id ?? ""),
    slug: typeof data.slug === "string" ? data.slug : "",
    url,
    manageUrl,
    galleryUrl: typeof data.galleryUrl === "string" ? data.galleryUrl : "",
    listed,
    publishedUnix: Math.floor(Date.now() / 1000),
  };
}

/**
 * Export the film, draw the poster, write the captions and upload the lot.
 *
 * The record is kept in the browser before this returns, so a failure to draw the share links on
 * screen can never lose the only copy of the manage key.
 */
export async function publishFilm(request: PublishRequest): Promise<PublishRecord> {
  const origin = (request.origin ?? publishOrigin()).replace(/\/+$/, "");
  const fetchImpl = request.fetchImpl ?? fetch;
  const report = request.report ?? (() => {});
  const meta = publishMeta({
    film: request.film,
    title: request.title,
    fps: request.fps,
    scale: request.scale,
    format: request.format,
    listed: request.listed,
  });

  report("Exporting the film…");
  const bytes = await request.exportBytes(request.format);

  report("Drawing the poster…");
  let poster: Uint8Array | null = null;
  try {
    poster = await request.poster();
  } catch {
    // The poster is optional in the contract; a frame that cannot be drawn is not fatal.
    poster = null;
  }

  const cues = captionCues(request.film, request.fps);
  const captions = cues.length > 0 ? buildCaptions(request.film, request.fps) : null;
  const form = publishForm({ bytes, format: request.format, poster, captions, meta });

  report("Uploading the film…");
  let response: Response;
  try {
    response = await fetchImpl(`${origin}/api/films`, { method: "POST", body: form });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (!response.ok) throw new Error(publishError(response.status));
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(UNREADABLE);
  }
  const record = recordOf(body, meta.listed);
  rememberPublish(
    request.film,
    record,
    request.storage === undefined ? browserStore() : request.storage,
  );
  return record;
}

/** Unpublish with the manage key alone: the film's id and the key from the manage link. */
export async function unpublishFilm(
  record: PublishRecord,
  fetchImpl: PublishFetch = fetch,
): Promise<void> {
  const key = manageKeyOf(record.manageUrl);
  if (key.length === 0) {
    throw new Error("That manage link carries no key, so the studio cannot unpublish the film.");
  }
  if (record.id.length === 0) {
    throw new Error("The studio does not know which film to unpublish. Publish it again.");
  }
  const origin = originOf(record.url) || publishOrigin();
  let response: Response;
  try {
    response = await fetchImpl(`${origin}/api/films/${encodeURIComponent(record.id)}/unpublish`, {
      method: "POST",
      headers: { "X-Pegbar-Manage": key },
    });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (!response.ok) throw new Error(publishError(response.status));
}
