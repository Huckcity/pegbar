// A test world: a real in-memory SQLite database wearing the D1 interface and a
// small R2 that keeps objects in a Map. Neither is a production dependency; the
// Worker uses the real bindings. Every request goes through `handle` like the
// deployed Worker, with a controllable clock.

import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { handle } from "../src/index.js";

export const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
export const T0 = 1_795_000_000;
export const HOUR = 3600;

class D1Statement {
  constructor(database, sql, args = []) {
    this.database = database;
    this.sql = sql;
    this.args = args;
  }

  bind(...args) {
    return new D1Statement(
      this.database,
      this.sql,
      args.map((value) => (value === undefined ? null : value)),
    );
  }

  async first(column) {
    const row = this.database.prepare(this.sql).get(...this.args) ?? null;
    if (!row) return null;
    return column ? row[column] ?? null : row;
  }

  async all() {
    const rows = this.database.prepare(this.sql).all(...this.args);
    return { success: true, results: rows, meta: { rows_read: rows.length } };
  }

  async run() {
    const info = this.database.prepare(this.sql).run(...this.args);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(info.changes || 0),
        last_row_id: Number(info.lastInsertRowid || 0),
        duration: 0,
      },
    };
  }
}

class D1Database {
  constructor(database) {
    this.database = database;
  }

  prepare(sql) {
    return new D1Statement(this.database, sql);
  }

  async batch(statements) {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }

  exec(sql) {
    this.database.exec(sql);
    return this;
  }
}

/** Open an empty D1-compatible database and apply schema.sql. */
export function newD1(schema = SCHEMA) {
  const database = new DatabaseSync(":memory:");
  const d1 = new D1Database(database);
  d1.exec("PRAGMA foreign_keys = ON;");
  d1.exec(schema);
  return d1;
}

async function toBytes(value) {
  if (value === null || value === undefined) return new Uint8Array(0);
  if (typeof value === "string") return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (typeof value.arrayBuffer === "function") return new Uint8Array(await value.arrayBuffer());
  if (typeof value.getReader === "function") {
    const chunks = [];
    let total = 0;
    const reader = value.getReader();
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      chunks.push(chunk);
      total += chunk.byteLength;
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }
  throw new Error("the fake R2 cannot store that value");
}

function metadata(key, object) {
  return {
    key,
    size: object.size,
    etag: object.etag,
    httpEtag: `"${object.etag}"`,
    httpMetadata: { ...object.httpMetadata },
    customMetadata: { ...object.customMetadata },
    uploaded: object.uploaded,
  };
}

/** An R2-shaped bucket backed by a Map of key -> bytes. */
export function newR2() {
  const objects = new Map();
  let sequence = 0;

  const bucket = {
    async put(key, value, options = {}) {
      const bytes = await toBytes(value);
      const object = {
        size: bytes.byteLength,
        bytes,
        etag: `etag-${++sequence}`,
        httpMetadata: { ...(options.httpMetadata || {}) },
        customMetadata: { ...(options.customMetadata || {}) },
        uploaded: new Date(),
      };
      objects.set(key, object);
      return metadata(key, object);
    },

    async get(key, options = {}) {
      const object = objects.get(key);
      if (!object) return null;
      let bytes = object.bytes;
      let range;
      if (options.range) {
        const offset = Number(options.range.offset || 0);
        const length =
          options.range.length === undefined ? object.size - offset : Number(options.range.length);
        range = { offset, length };
        bytes = object.bytes.slice(offset, offset + length);
      }
      return {
        ...metadata(key, object),
        range,
        body: new Blob([bytes]).stream(),
        arrayBuffer: async () => bytes.slice().buffer,
        text: async () => new TextDecoder().decode(bytes),
      };
    },

    async head(key) {
      const object = objects.get(key);
      return object ? metadata(key, object) : null;
    },

    async delete(keys) {
      for (const key of [].concat(keys)) objects.delete(key);
    },

    async list() {
      return { objects: [...objects.keys()].map((key) => metadata(key, objects.get(key))) };
    },
  };

  return { bucket, objects };
}

/**
 * The assets binding, backed by the real ./public directory: a file that is
 * there answers 200 with an etag, anything else 404, like Workers static assets
 * with no not-found handling.
 */
export function newAssets(directory = fileURLToPath(new URL("../public/", import.meta.url))) {
  const requests = [];
  return {
    requests,
    async fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname);
      requests.push(path);
      const file = `${directory.replace(/\/+$/, "")}${path}`;
      if (path.includes("..") || path.endsWith("/") || !existsSync(file)) {
        return new Response("Not found", { status: 404 });
      }
      const bytes = readFileSync(file);
      const etag = `"asset-${bytes.byteLength}"`;
      if (request.headers.get("if-none-match") === etag) {
        return new Response(null, { status: 304, headers: { etag } });
      }
      return new Response(bytes, {
        status: 200,
        headers: { etag, "content-length": String(bytes.byteLength) },
      });
    },
  };
}

// A 1×1 transparent GIF, the canonical 43 bytes.
export const gif = new Uint8Array(
  Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"),
);
export const mp4 = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00,
  0x00,
]);
export const webm = new Uint8Array([
  0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2,
  0x81, 0x04,
]);
export const webp = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38,
  0x20, 0x0e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
export const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
  0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00,
]);

export const vtt = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello, Pegbar.\n";

export function filmMeta(overrides = {}) {
  return {
    title: "A small film",
    author: "Ada",
    width: 480,
    height: 360,
    fps: 12,
    frames: 24,
    durationMs: 2000,
    mime: "image/gif",
    listed: false,
    ...overrides,
  };
}

/** Build a multipart/form-data body by hand, so the test controls every part. */
export function multipart(parts) {
  const boundary = `----pegbar${Math.random().toString(16).slice(2)}`;
  const chunks = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    chunks.push(
      Buffer.from(
        `Content-Disposition: form-data; name="${part.name}"${
          part.filename ? `; filename="${part.filename}"` : ""
        }\r\n`,
      ),
    );
    if (part.type) chunks.push(Buffer.from(`Content-Type: ${part.type}\r\n`));
    chunks.push(Buffer.from("\r\n"));
    chunks.push(
      part.value instanceof Uint8Array ? Buffer.from(part.value) : Buffer.from(String(part.value)),
    );
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

export function partsFor({ file, poster, captions, meta, fileType } = {}) {
  const parts = [
    {
      name: "file",
      filename: "film.bin",
      type: fileType || "application/octet-stream",
      value: file || gif,
    },
    { name: "meta", value: typeof meta === "string" ? meta : JSON.stringify(filmMeta(meta)) },
  ];
  if (poster) parts.push({ name: "poster", filename: "poster.png", type: "image/png", value: poster });
  if (captions) {
    parts.push({ name: "captions", filename: "film.vtt", type: "text/vtt", value: captions });
  }
  return parts;
}

export async function makeWorld(options = {}) {
  const db = newD1();
  const r2 = newR2();
  let clock = options.clock ?? T0;

  const assets = newAssets();
  const env = {
    DB: db,
    BUCKET: r2.bucket,
    ASSETS: assets,
    PUBLIC_ORIGIN: "https://pegbar.test",
    ...(options.env || {}),
  };

  async function send(path, { method = "GET", body, headers = {}, ip = "203.0.113.10", now } = {}) {
    const finalHeaders = { ...headers };
    if (ip) finalHeaders["cf-connecting-ip"] = ip;
    let payload = body;
    if (
      body !== null &&
      typeof body === "object" &&
      !(body instanceof Uint8Array) &&
      !(body instanceof ArrayBuffer) &&
      !(body instanceof Blob)
    ) {
      payload = JSON.stringify(body);
      if (!finalHeaders["content-type"]) finalHeaders["content-type"] = "application/json";
    }
    const request = new Request(`https://pegbar.test${path}`, {
      method,
      headers: finalHeaders,
      ...(payload !== undefined ? { body: payload } : {}),
    });
    const at = now ?? clock;
    const response = await handle(request, env, {}, { now: () => at });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* html or text */
    }
    return { status: response.status, headers: response.headers, text, json, bytes };
  }

  async function upload(parts, options = {}) {
    const form = multipart(parts);
    return send("/api/films", {
      method: "POST",
      body: form.body,
      headers: { "content-type": form.contentType, ...(options.headers || {}) },
      ip: options.ip,
      now: options.now,
    });
  }

  /** Upload a small GIF with the given meta; the common case, spelled short. */
  function publish(meta = {}, options = {}) {
    return upload(partsFor({ meta }), options);
  }

  return {
    env,
    db,
    r2,
    assets,
    send,
    upload,
    publish,
    partsFor,
    row: (sql, ...args) => db.prepare(sql).bind(...args).first(),
    rows: (sql, ...args) => db.prepare(sql).bind(...args).all().then((result) => result.results),
    clock: () => clock,
    setClock: (value) => {
      clock = value;
    },
    advance: (seconds) => {
      clock += seconds;
    },
  };
}
