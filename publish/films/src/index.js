// Pegbar's films Worker.
//
//   POST /api/films                  multipart upload; 201 with the share and manage links
//   GET  /api/films                  listed films, newest first
//   GET  /api/films/:id              one film
//   POST /api/films/:id/unpublish    X-Pegbar-Manage: <key>; remove the row and the bytes
//   POST /api/films/:id/report       { reason }; 202
//   GET  /f/:slug                    the player page
//   GET  /gallery                    the gallery page; / redirects to it
//   GET  /media/:key                 bytes from R2, immutable
//   GET  /fonts/:file, /favicon.svg  the pages' fonts and icon, from the assets binding
//
// The studio calls this cross-origin, so every response carries CORS for the site
// origin and for local development. Uploads and wrong manage keys have a fixed-window
// limit in D1. The manage key is returned once and only its SHA-256 hash is stored.

import {
  bumpPlays,
  deleteFilm,
  filmById,
  filmBySlug,
  insertFilm,
  insertReport,
  limit,
  listedFilms,
  rowToFilm,
} from "./db.js";
import {
  DEFAULT_SITE_ORIGIN,
  PAGE_CSP,
  errorPage,
  galleryPage,
  playerPage,
  reportedPage,
} from "./pages.js";
import { PLAYER_SCRIPT, PLAYER_SCRIPT_PATH } from "./player-script.js";
import { FONT_FILES } from "./styles.js";
import {
  HttpError,
  callerIp,
  cleanText,
  nowUnix,
  randomToken,
  safeEqual,
  sha256Hex,
  slugify,
} from "./util.js";

const MAX_FILM = 32 * 1024 * 1024;
const MAX_POSTER = 4 * 1024 * 1024;
const MAX_CAPTIONS = 256 * 1024;
// The parts plus room for the multipart boundaries and headers.
const MAX_UPLOAD = MAX_FILM + MAX_POSTER + MAX_CAPTIONS + 64 * 1024;
const MAX_REPORT = 8 * 1024;

// A person publishing a batch of films is not an attacker: thirty an hour leaves room for a
// session's worth of uploads while still bounding what one address can store.
const UPLOADS_PER_HOUR = 30;
const MANAGE_FAILURES_PER_HOUR = 10;
const REPORTS_PER_HOUR = 20;
const GALLERY_SIZE = 60;

// The one origin, besides local development, that may call the API from a browser.
const SITE_ORIGIN = DEFAULT_SITE_ORIGIN;

// The files the pages load from this origin, each from the assets binding
// (wrangler.jsonc serves ./public). Nothing outside this list is answered, so
// a file dropped into ./public is not published by accident.
const FONT_CACHE = "public, max-age=31536000, immutable";
const STATIC_FILES = {
  "/favicon.svg": { type: "image/svg+xml", cache: "public, max-age=86400" },
  // Browsers ask for this address when a page names no icon; it is the same drawing.
  "/favicon.ico": { type: "image/svg+xml", cache: "public, max-age=86400", asset: "/favicon.svg" },
  "/fonts/FAMILJEN-GROTESK-LICENSE.txt": { type: "text/plain; charset=utf-8", cache: FONT_CACHE },
  "/fonts/COURIER-PRIME-LICENSE.txt": { type: "text/plain; charset=utf-8", cache: FONT_CACHE },
  ...Object.fromEntries(
    FONT_FILES.map((font) => [`/fonts/${font.file}`, { type: "font/woff2", cache: FONT_CACHE }]),
  ),
};

// The accepted film types and the signature their bytes must carry.
const FILM_TYPES = {
  "video/mp4": "mp4",
  "video/webm": "webm",
  "image/gif": "gif",
  "image/apng": "png",
  "image/webp": "webp",
};
const EXT_FOR_SIGNATURE = { mp4: "mp4", webm: "webm", gif: "gif", png: "png", webp: "webp" };

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "permissions-policy": "interest-cohort=()",
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const MIME_BY_EXT = {
  mp4: "video/mp4",
  webm: "video/webm",
  gif: "image/gif",
  png: "image/png",
  webp: "image/webp",
  vtt: "text/vtt; charset=utf-8",
};

/** The public origin links and pages are built from. */
function originOf(request, env) {
  const configured = String(env.PUBLIC_ORIGIN || "").replace(/\/+$/, "");
  return configured || new URL(request.url).origin;
}

/**
 * The product site the pages link back to ("Make your own" opens its studio).
 * SITE_ORIGIN in the environment moves the links when the site moves; it does
 * not change who may call the API, which stays the constant above.
 */
function siteOriginOf(env) {
  const configured = String(env.SITE_ORIGIN || "").trim().replace(/\/+$/, "");
  if (!configured) return DEFAULT_SITE_ORIGIN;
  try {
    const url = new URL(configured);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol === "https:" || (url.protocol === "http:" && local)) return url.origin;
  } catch {
    /* fall through to the default */
  }
  return DEFAULT_SITE_ORIGIN;
}

function allowedOrigin(origin) {
  if (origin === SITE_ORIGIN) return true;
  try {
    const url = new URL(origin);
    return (
      url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

/**
 * CORS for the studio's origin and local development. A disallowed origin gets no
 * allow header, so the browser refuses to read the response. The manage header is
 * always listed, which is what makes a browser preflight unpublish.
 */
function corsFor(request) {
  const origin = request.headers.get("origin");
  if (!origin) return {};
  if (!allowedOrigin(origin)) return { vary: "origin" };
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-pegbar-manage",
    "access-control-expose-headers": "location",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

function responder(cors) {
  const base = { ...SECURITY_HEADERS, ...cors };
  return {
    json(value, status = 200, empty = false) {
      return new Response(empty ? null : JSON.stringify(value), {
        status,
        headers: {
          ...base,
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    },
    js(body, status = 200, empty = false) {
      return new Response(empty ? null : body, {
        status,
        headers: {
          ...base,
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "public, max-age=300",
        },
      });
    },
    html(body, status = 200, empty = false) {
      return new Response(empty ? null : body, {
        status,
        headers: {
          ...base,
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": PAGE_CSP,
        },
      });
    },
    text(body, status = 200, empty = false, extra = {}) {
      return new Response(empty ? null : body, {
        status,
        headers: {
          ...base,
          ...extra,
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    },
    empty(status, extra = {}) {
      return new Response(null, { status, headers: { ...base, ...extra } });
    },
    redirect(location) {
      return new Response(null, { status: 302, headers: { ...base, location } });
    },
    preflight() {
      return new Response(null, { status: 204, headers: { ...base } });
    },
  };
}

/** The first bytes of a file, for the signature check. */
async function headOf(file, length = 16) {
  return new Uint8Array(await file.slice(0, length).arrayBuffer());
}

/** The container the bytes really are, by signature. */
function sniffType(bytes) {
  const startsWith = (offset, text) => {
    for (let i = 0; i < text.length; i++) {
      if (bytes[offset + i] !== text.charCodeAt(i)) return false;
    }
    return true;
  };
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "webm";
  }
  if (bytes.length >= 6 && (startsWith(0, "GIF87a") || startsWith(0, "GIF89a"))) return "gif";
  if (bytes.length >= 8 && PNG_SIGNATURE.every((byte, i) => bytes[i] === byte)) return "png";
  if (bytes.length >= 12 && startsWith(0, "RIFF") && startsWith(8, "WEBP")) return "webp";
  if (bytes.length >= 8 && startsWith(4, "ftyp")) return "mp4";
  return "";
}

function integerField(value, minimum, maximum, name) {
  if (value === undefined || value === null || value === "") return 0;
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new HttpError(400, `The meta field ${name} is out of range.`);
  }
  return number;
}

function numberField(value, minimum, maximum, name) {
  if (value === undefined || value === null || value === "") return 0;
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw new HttpError(400, `The meta field ${name} is out of range.`);
  }
  return number;
}

/** Validate the `meta` part; every value is a number, a string or a boolean. */
function parseMeta(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(400, "The meta field is required.");
  }
  let raw;
  try {
    raw = JSON.parse(value);
  } catch {
    throw new HttpError(400, "The meta field must be JSON.");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "The meta field must be an object.");
  }
  const title = cleanText(raw.title, 200);
  if (!title) throw new HttpError(400, "A film needs a title.");
  const mime = String(raw.mime || "").trim().toLowerCase();
  if (!FILM_TYPES[mime]) {
    throw new HttpError(
      415,
      "That film type is not supported. Publish MP4, WebM, GIF, APNG or WebP.",
    );
  }
  return {
    title,
    author: cleanText(raw.author, 120),
    mime,
    width: integerField(raw.width, 0, 20_000, "width"),
    height: integerField(raw.height, 0, 20_000, "height"),
    fps: numberField(raw.fps, 0, 240, "fps"),
    frames: integerField(raw.frames, 0, 10_000_000, "frames"),
    durationMs: integerField(raw.durationMs, 0, 86_400_000, "durationMs"),
    listed: raw.listed === true || raw.listed === "true" || raw.listed === 1,
  };
}

function isFile(value) {
  return Boolean(value) && typeof value === "object" && typeof value.size === "number" && typeof value.slice === "function";
}

function slugSuffix(length = 8) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map((byte) => alphabet[byte % alphabet.length]).join("");
}

/** Decode one path segment, answering 400 rather than throwing on bad escapes. */
function decodeSegment(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, "That address is not valid.");
  }
}

async function upload(request, env, now, origin, reply) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_UPLOAD) {
    throw new HttpError(413, "That upload is too large. A film may be at most 32 MB.");
  }
  await limit(env.DB, `upload:${callerIp(request)}`, UPLOADS_PER_HOUR, 3600, now);

  let form;
  try {
    form = await request.formData();
  } catch {
    throw new HttpError(400, "Send the film as multipart/form-data.");
  }

  const file = form.get("file");
  if (!isFile(file)) throw new HttpError(400, "The file field is required.");
  if (file.size === 0) throw new HttpError(400, "The file field is empty.");
  if (file.size > MAX_FILM) throw new HttpError(413, "A film may be at most 32 MB.");

  const meta = parseMeta(form.get("meta"));
  const signature = sniffType(await headOf(file));
  if (signature !== FILM_TYPES[meta.mime]) {
    throw new HttpError(415, `That file is not ${meta.mime}.`);
  }

  const posterPart = form.get("poster");
  let poster = null;
  if (isFile(posterPart) && posterPart.size > 0) {
    if (posterPart.size > MAX_POSTER) throw new HttpError(413, "A poster may be at most 4 MB.");
    const signatureBytes = await headOf(posterPart, 8);
    if (!PNG_SIGNATURE.every((byte, i) => signatureBytes[i] === byte)) {
      throw new HttpError(415, "The poster must be a PNG.");
    }
    poster = posterPart;
  } else if (typeof posterPart === "string" && posterPart.trim()) {
    throw new HttpError(400, "The poster must be a PNG file.");
  }

  const captionsPart = form.get("captions");
  let captions = "";
  if (isFile(captionsPart) && captionsPart.size > 0) {
    if (captionsPart.size > MAX_CAPTIONS) {
      throw new HttpError(413, "Captions may be at most 256 KB.");
    }
    captions = await captionsPart.text();
  } else if (typeof captionsPart === "string" && captionsPart.trim()) {
    if (new TextEncoder().encode(captionsPart).byteLength > MAX_CAPTIONS) {
      throw new HttpError(413, "Captions may be at most 256 KB.");
    }
    captions = captionsPart;
  }
  if (captions.trim() && !/^\uFEFF?WEBVTT(?:[ \t][^\r\n]*)?(?:\r?\n|$)/.test(captions)) {
    throw new HttpError(400, "The captions must be a WebVTT file.");
  }

  const id = `film_${randomToken(12)}`;
  const slug = `${slugify(meta.title)}-${slugSuffix(8)}`;
  const manageKey = randomToken(32);
  const manageHash = await sha256Hex(manageKey);
  const extension = EXT_FOR_SIGNATURE[signature];
  const filmKey = `films/${id}.${extension}`;
  const posterKey = poster ? `posters/${id}.png` : null;
  const captionsKey = captions.trim() ? `captions/${id}.vtt` : null;

  try {
    await env.BUCKET.put(filmKey, file, {
      httpMetadata: { contentType: meta.mime },
      customMetadata: { film: id },
    });
    if (posterKey) {
      await env.BUCKET.put(posterKey, poster, { httpMetadata: { contentType: "image/png" } });
    }
    if (captionsKey) {
      await env.BUCKET.put(captionsKey, captions, {
        httpMetadata: { contentType: "text/vtt; charset=utf-8" },
      });
    }
    await insertFilm(env.DB, {
      id,
      slug,
      title: meta.title,
      author: meta.author,
      mime: meta.mime,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      frames: meta.frames,
      durationMs: meta.durationMs,
      filmKey,
      posterKey,
      captionsKey,
      listed: meta.listed,
      createdUnix: now,
      manageHash,
    });
  } catch (error) {
    await env.BUCKET.delete([filmKey, posterKey, captionsKey].filter(Boolean));
    throw error;
  }

  const filmUrl = `${origin}/f/${slug}`;
  return reply.json(
    {
      id,
      slug,
      url: filmUrl,
      manageUrl: `${filmUrl}#manage=${manageKey}`,
      galleryUrl: `${origin}/gallery`,
    },
    201,
  );
}

async function unpublish(request, env, id, now, reply) {
  const film = await filmById(env.DB, id);
  if (!film) throw new HttpError(404, "No such film.");
  const key = request.headers.get("x-pegbar-manage") || "";
  if (!key) throw new HttpError(403, "That manage key is not right.");
  const hash = await sha256Hex(key);
  if (!safeEqual(hash, film.manageHash)) {
    // A wrong key is a guess; count it like an upload so guessing is expensive.
    await limit(env.DB, `manage:${callerIp(request)}`, MANAGE_FAILURES_PER_HOUR, 3600, now);
    throw new HttpError(403, "That manage key is not right.");
  }
  const keys = [film.filmKey, film.posterKey, film.captionsKey].filter(Boolean);
  if (keys.length) await env.BUCKET.delete(keys);
  await deleteFilm(env.DB, film.id);
  return reply.json({ ok: true }, 200);
}

/** A report is JSON from the studio and a form from the player page. */
async function readReport(request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declared) && declared > MAX_REPORT) {
    throw new HttpError(413, "That report is too long.");
  }
  const raw = await request.text();
  if (raw.length > MAX_REPORT) throw new HttpError(413, "That report is too long.");
  const type = String(request.headers.get("content-type") || "").toLowerCase();
  if (type.includes("application/json")) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new HttpError(400, "That request was not valid JSON.");
    }
    return { data: data && typeof data === "object" ? data : {}, form: false };
  }
  if (type.includes("application/x-www-form-urlencoded")) {
    return { data: Object.fromEntries(new URLSearchParams(raw)), form: true };
  }
  throw new HttpError(415, "Send the report as JSON or a form.");
}

async function report(request, env, id, now, reply, pageContext) {
  const film = await filmById(env.DB, id);
  if (!film) throw new HttpError(404, "No such film.");
  await limit(env.DB, `report:${callerIp(request)}`, REPORTS_PER_HOUR, 3600, now);
  const submission = await readReport(request);
  const reason = cleanText(submission.data.reason, 1000);
  if (reason.length < 3) throw new HttpError(400, "Say what is wrong with the film.");
  await insertReport(env.DB, {
    id: `rep_${randomToken(12)}`,
    filmId: film.id,
    reason,
    createdUnix: now,
  });
  if (submission.form) return reply.html(reportedPage(film, pageContext), 202);
  return reply.json({ ok: true }, 202);
}

function parseRange(value) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(value || "").trim());
  if (!match) return null;
  if (!match[1]) return null; // a suffix range is rare; serve the whole file instead
  const offset = Number(match[1]);
  if (!Number.isSafeInteger(offset) || offset < 0) return null;
  if (!match[2]) return { offset };
  const end = Number(match[2]);
  if (!Number.isSafeInteger(end) || end < offset) return null;
  return { offset, length: end - offset + 1 };
}

function typeForKey(key) {
  const extension = String(key).split(".").pop().toLowerCase();
  return MIME_BY_EXT[extension] || "application/octet-stream";
}

function mediaHeaders(object, key, cors, range) {
  const total = Number(object.size) || 0;
  const headers = {
    ...SECURITY_HEADERS,
    ...cors,
    "content-type": object.httpMetadata?.contentType || typeForKey(key),
    "cache-control": "public, max-age=31536000, immutable",
    "accept-ranges": "bytes",
    "content-length": String(total),
  };
  if (object.httpEtag) headers.etag = object.httpEtag;
  if (range) {
    const start = range.offset;
    const length = range.length ?? Math.max(0, total - start);
    headers["content-length"] = String(length);
    headers["content-range"] = `bytes ${start}-${start + length - 1}/${total}`;
  }
  return headers;
}

async function mediaResponse(request, env, key, cors, headOnly) {
  if (!key || key.includes("..") || key.startsWith("/")) {
    throw new HttpError(404, "No such file.");
  }
  const range = parseRange(request.headers.get("range"));
  if (headOnly) {
    const object = await env.BUCKET.head(key);
    if (!object) throw new HttpError(404, "No such file.");
    return new Response(null, { status: 200, headers: mediaHeaders(object, key, cors, null) });
  }
  const object = await env.BUCKET.get(key, range ? { range } : undefined);
  if (!object) throw new HttpError(404, "No such file.");
  const total = Number(object.size) || 0;
  if (range && range.offset >= total) {
    return new Response(null, {
      status: 416,
      headers: {
        ...SECURITY_HEADERS,
        ...cors,
        "content-range": `bytes */${total}`,
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }
  return new Response(object.body, {
    status: range ? 206 : 200,
    headers: mediaHeaders(object, key, cors, range),
  });
}

/** A font, a licence or the icon, from the assets binding, under our own headers. */
async function staticResponse(request, env, path, cors, headOnly) {
  const file = STATIC_FILES[path];
  if (!file || !env.ASSETS) throw new HttpError(404, "No such file.");
  const headers = {};
  const known = request.headers.get("if-none-match");
  if (known) headers["if-none-match"] = known;
  const upstream = await env.ASSETS.fetch(
    new Request(new URL(file.asset || path, request.url), { method: "GET", headers }),
  );
  const base = { ...SECURITY_HEADERS, ...cors, "cache-control": file.cache };
  const etag = upstream.headers.get("etag");
  if (etag) base.etag = etag;
  if (upstream.status === 304) return new Response(null, { status: 304, headers: base });
  if (upstream.status !== 200) throw new HttpError(404, "No such file.");
  const length = upstream.headers.get("content-length");
  if (length) base["content-length"] = length;
  return new Response(headOnly ? null : upstream.body, {
    status: 200,
    headers: { ...base, "content-type": file.type },
  });
}

function titleForStatus(status) {
  if (status === 400) return "That did not work";
  if (status === 403) return "Not allowed";
  if (status === 404) return "Not found";
  if (status === 413) return "Too large";
  if (status === 415) return "Unsupported type";
  if (status === 429) return "Slow down";
  return "Something went wrong";
}

export async function handle(request, env, ctx = {}, deps = {}) {
  const now = (deps.now || nowUnix)();
  const url = new URL(request.url);
  const path = url.pathname;
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const origin = originOf(request, env);
  // What a page needs to link itself (canonical, Open Graph) and the product.
  const pageContext = { origin, siteOrigin: siteOriginOf(env), galleryLimit: GALLERY_SIZE };
  const cors = corsFor(request);
  const reply = responder(cors);
  const method = String(request.method || "GET").toUpperCase();
  const headOnly = method === "HEAD";

  try {
    if (method === "OPTIONS") {
      if (trimmed === "/api/films" || trimmed.startsWith("/api/films/")) {
        return reply.preflight();
      }
      return reply.empty(405, { allow: "GET, HEAD" });
    }

    if (trimmed === "/") {
      if (method !== "GET" && method !== "HEAD") return reply.empty(405, { allow: "GET, HEAD" });
      return reply.redirect("/gallery");
    }

    if (trimmed === PLAYER_SCRIPT_PATH) {
      if (method !== "GET" && method !== "HEAD") return reply.empty(405, { allow: "GET, HEAD" });
      return reply.js(PLAYER_SCRIPT, 200, headOnly);
    }

    if (STATIC_FILES[path]) {
      if (method !== "GET" && method !== "HEAD") return reply.empty(405, { allow: "GET, HEAD" });
      return await staticResponse(request, env, path, cors, headOnly);
    }

    if (trimmed === "/gallery") {
      if (method !== "GET" && method !== "HEAD") return reply.empty(405, { allow: "GET, HEAD" });
      const films = await listedFilms(env.DB, GALLERY_SIZE);
      return reply.html(galleryPage(films, pageContext), 200, headOnly);
    }

    if (trimmed.startsWith("/f/")) {
      if (method !== "GET" && method !== "HEAD") return reply.empty(405, { allow: "GET, HEAD" });
      const slug = decodeSegment(trimmed.slice(3));
      const film = slug && !slug.includes("/") ? await filmBySlug(env.DB, slug) : null;
      if (!film) {
        return reply.html(
          errorPage(
            404,
            "Not found",
            "That film is not here. It may have been unpublished.",
            pageContext,
          ),
          404,
          headOnly,
        );
      }
      if (!headOnly) await bumpPlays(env.DB, film.id);
      return reply.html(playerPage(film, pageContext), 200, headOnly);
    }

    if (trimmed.startsWith("/media/")) {
      if (method !== "GET" && method !== "HEAD") return reply.empty(405, { allow: "GET, HEAD" });
      return await mediaResponse(request, env, decodeSegment(trimmed.slice(7)), cors, headOnly);
    }

    if (trimmed === "/api/films") {
      if (method === "GET" || method === "HEAD") {
        const films = (await listedFilms(env.DB, GALLERY_SIZE)).map((row) => rowToFilm(row, origin));
        return reply.json({ films }, 200, headOnly);
      }
      if (method === "POST") return await upload(request, env, now, origin, reply);
      return reply.empty(405, { allow: "GET, HEAD, POST" });
    }

    const unpublishMatch = trimmed.match(/^\/api\/films\/([^/]+)\/unpublish$/);
    if (unpublishMatch) {
      if (method !== "POST") return reply.empty(405, { allow: "POST" });
      return await unpublish(request, env, decodeSegment(unpublishMatch[1]), now, reply);
    }

    const reportMatch = trimmed.match(/^\/api\/films\/([^/]+)\/report$/);
    if (reportMatch) {
      if (method !== "POST") return reply.empty(405, { allow: "POST" });
      return await report(request, env, decodeSegment(reportMatch[1]), now, reply, pageContext);
    }

    const filmMatch = trimmed.match(/^\/api\/films\/([^/]+)$/);
    if (filmMatch) {
      if (method !== "GET" && method !== "HEAD") return reply.empty(405, { allow: "GET, HEAD" });
      const film = await filmById(env.DB, decodeSegment(filmMatch[1]));
      if (!film) throw new HttpError(404, "No such film.");
      return reply.json({ film: rowToFilm(film, origin) }, 200, headOnly);
    }

    if (trimmed.startsWith("/api/")) {
      return reply.json({ ok: false, error: "Not found." }, 404, headOnly);
    }
    return reply.html(
      errorPage(404, "Not found", "There is nothing at that address.", pageContext),
      404,
      headOnly,
    );
  } catch (error) {
    const status = Number(error?.status) || 500;
    if (status >= 500) {
      console.error(`films ${method} ${path} failed: ${error?.stack || error?.message || error}`);
    }
    const message =
      status >= 500
        ? "Something went wrong on our side. Try again in a moment."
        : String(error?.message || "That request could not be answered.");
    let response;
    if (trimmed.startsWith("/api/")) {
      response = reply.json({ ok: false, error: message }, status, headOnly);
    } else if (trimmed.startsWith("/media/") || trimmed.startsWith("/fonts/") || STATIC_FILES[path]) {
      response = reply.text(message, status, headOnly);
    } else {
      response = reply.html(
        errorPage(status, titleForStatus(status), message, pageContext),
        status,
        headOnly,
      );
    }
    if (error?.retryAfter) response.headers.set("retry-after", String(error.retryAfter));
    return response;
  }
}

export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
};
