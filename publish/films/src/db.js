// D1 access and the fixed-window rate limiter. Every query is a prepared
// statement; no value is interpolated into SQL.

import { HttpError } from "./util.js";

const FILM_COLUMNS = `
  id, slug, title, author, mime, width, height, fps, frames,
  duration_ms AS durationMs, film_key AS filmKey, poster_key AS posterKey,
  captions_key AS captionsKey, listed, created_unix AS createdUnix, plays,
  manage_hash AS manageHash
`;

/** The row a caller may see, in the shape the films API fixes. */
export function rowToFilm(row, origin) {
  if (!row) return null;
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    author: row.author,
    mime: row.mime,
    width: Number(row.width) || 0,
    height: Number(row.height) || 0,
    fps: Number(row.fps) || 0,
    frames: Number(row.frames) || 0,
    durationMs: Number(row.durationMs) || 0,
    posterUrl: row.posterKey ? `${origin}/media/${row.posterKey}` : null,
    url: `${origin}/f/${row.slug}`,
    createdUnix: Number(row.createdUnix) || 0,
    plays: Number(row.plays) || 0,
  };
}

export function filmById(db, id) {
  return db.prepare(`SELECT ${FILM_COLUMNS} FROM films WHERE id = ?`).bind(id).first();
}

export function filmBySlug(db, slug) {
  return db.prepare(`SELECT ${FILM_COLUMNS} FROM films WHERE slug = ?`).bind(slug).first();
}

/** Listed films, newest first, at most `limit`. */
export function listedFilms(db, limit) {
  return db
    .prepare(
      `SELECT ${FILM_COLUMNS} FROM films WHERE listed = 1
       ORDER BY created_unix DESC, id DESC LIMIT ?`,
    )
    .bind(limit)
    .all()
    .then((result) => result.results || []);
}

export function insertFilm(db, film) {
  return db
    .prepare(
      `INSERT INTO films
         (id, slug, title, author, mime, width, height, fps, frames, duration_ms,
          film_key, poster_key, captions_key, listed, created_unix, plays, manage_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .bind(
      film.id,
      film.slug,
      film.title,
      film.author,
      film.mime,
      film.width,
      film.height,
      film.fps,
      film.frames,
      film.durationMs,
      film.filmKey,
      film.posterKey,
      film.captionsKey,
      film.listed ? 1 : 0,
      film.createdUnix,
      film.manageHash,
    )
    .run();
}

/** Delete a film and its reports together. */
export async function deleteFilm(db, id) {
  await db.batch([
    db.prepare("DELETE FROM reports WHERE film_id = ?").bind(id),
    db.prepare("DELETE FROM films WHERE id = ?").bind(id),
  ]);
}

export function bumpPlays(db, id) {
  return db.prepare("UPDATE films SET plays = plays + 1 WHERE id = ?").bind(id).run();
}

export function insertReport(db, report) {
  return db
    .prepare("INSERT INTO reports (id, film_id, reason, created_unix) VALUES (?, ?, ?, ?)")
    .bind(report.id, report.filmId, report.reason, report.createdUnix)
    .run();
}

/**
 * Increment one fixed-window bucket and return its new count. A window is
 * `windowSeconds` long; the key includes the window number so it resets itself.
 */
export async function rateLimitHit(db, bucket, windowSeconds, now) {
  const window = Math.floor(now / windowSeconds);
  const key = `${bucket}:${window}`;
  const expires = (window + 1) * windowSeconds;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, count, expires_unix)
       VALUES (?, 1, ?)
       ON CONFLICT (bucket) DO UPDATE SET count = count + 1
       RETURNING count, expires_unix`,
    )
    .bind(key, expires)
    .first();
  const retryAfter = Math.max(1, Number(row?.expires_unix || expires) - now);
  // Keep the table from growing forever without a cron. A rare delete is enough.
  const chance = crypto.getRandomValues(new Uint8Array(1))[0];
  if (chance < 3) {
    await db.prepare("DELETE FROM rate_limits WHERE expires_unix < ?").bind(now).run();
  }
  return { count: Number(row?.count || 1), retryAfter };
}

/** Count one attempt; over the limit means 429 with a retry-after. */
export async function rateLimit(db, bucket, limit, windowSeconds, now) {
  const row = await rateLimitHit(db, bucket, windowSeconds, now);
  return { limited: row.count > limit, retryAfter: row.retryAfter };
}

/** Count one attempt in `bucket`, throwing 429 once the window is full. */
export async function limit(db, bucket, maximum, windowSeconds, now) {
  const result = await rateLimit(db, bucket, maximum, windowSeconds, now);
  if (result.limited) {
    throw new HttpError(429, "Too many requests from this address. Try again later.", {
      retryAfter: result.retryAfter,
    });
  }
}
