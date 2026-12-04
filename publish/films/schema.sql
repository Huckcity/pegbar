-- Pegbar's shared films. A film row points at the bytes in R2; the manage key is
-- never stored, only its SHA-256 hash, and unpublishing removes the row and the
-- bytes together. Reports cascade with the film they are about.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS films (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  fps REAL NOT NULL DEFAULT 0,
  frames INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  film_key TEXT NOT NULL,
  poster_key TEXT,
  captions_key TEXT,
  listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)),
  created_unix INTEGER NOT NULL,
  plays INTEGER NOT NULL DEFAULT 0,
  manage_hash TEXT NOT NULL
);

-- The gallery reads listed films newest first; the id and slug routes read by key.
CREATE INDEX IF NOT EXISTS films_listed ON films (listed, created_unix DESC);
CREATE INDEX IF NOT EXISTS films_created ON films (created_unix DESC);

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  film_id TEXT NOT NULL REFERENCES films (id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  created_unix INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS reports_film ON reports (film_id);

-- Fixed-window counters, one row per route and caller, shared shape with the
-- licence Worker. Uploads and failed manage attempts both count here.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_unix INTEGER NOT NULL
);
