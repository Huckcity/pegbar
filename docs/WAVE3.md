# Wave 3: publish and start from something (M3)

The briefs for M3. Read `docs/STATUS.md` first: M2 shipped as `v0.2.0` on 4 Dec 2026, and this
file is written against that build. Adjust a brief rather than following it blindly if the build
has moved.

## The M3 gate

`docs/CHARTER.md`: start from something (templates, sample films, brushes, packs) and share it
(publish a film, a link that plays on a phone, a gallery). Release `v0.3.0`. Showcase pieces 17
to 21, each made in the real product by the journey rig against the deployed build:

| # | Piece | Journey | Needs |
|---|---|---|---|
| 17 | A fifteen-second animated logo made from a template, in my own colours | `logo` | the template picker, the palette picker |
| 18 | A birthday card made from a template and published as a link that plays on a phone | `card` | a template, publish, the player page |
| 19 | A four-panel comic strip that animates, published to the gallery | `comic` | publish with "list in the gallery", the gallery page |
| 20 | A two-minute explainer with voice-over and captions | `explainer` | recording, captions as WebVTT, publish with captions |
| 21 | A brush pack I made, exported, and opened in another project | `brushpack` | the brush editor, pack export and import |

## The plan change: accounts and sync move to M4

The charter's M3 prose named accounts and sync. They move to M4, with review comments, for one
reason: an account-gated publish cannot be proven by the showcase without a test credential in a
deployment that is user-facing today, and identity is what review comments need anyway.

So M3 publishing is **link-based**: publishing a film mints a share link and a manage link. The
manage link carries its key in the URL fragment, so it is never sent to the server, and a person
keeps it in a bookmark or the studio remembers it in the browser. Ownership is the key; there is
no sign-in, no password and no account to attack. The gallery lists films that asked to be listed.

M4 is then "Accounts, sync and review": sign-in with a one-time code by email (the licence Worker
already sends mail through Cloudflare Email Service from `pegbar.algd.store`), sync of project
files across devices, "my films", and review comments pinned to frames. Pieces 22 to 26 move with
it.

## Frozen contracts

Only the orchestrator changes these. A workstream that needs a change writes it in its row of
`docs/PROPOSALS.md` and waits.

### 1. The films API

A new Worker, `pegbar-films`, at `https://pegbar-films.adam-p-gibbons.workers.dev`, with D1 and
R2. The studio calls it cross-origin, so every response carries CORS for the site origin and for
`http://127.0.0.1` and `http://localhost` in development.

```
POST /api/films
  multipart/form-data
    file      the film bytes (video/mp4, video/webm, image/gif, image/apng, image/webp)
    poster    a PNG of one frame (optional)
    captions  WebVTT text (optional)
    meta      JSON: { title, author, width, height, fps, frames, durationMs, mime, listed }
  201 { id, slug, url, manageUrl, galleryUrl }
      url       https://<origin>/f/<slug>
      manageUrl url + "#manage=<key>"   the key is returned once; only its hash is stored
      galleryUrl https://<origin>/gallery
  400 bad meta · 413 too large · 415 unsupported type · 429 rate limited
  Limits: 32 MB film, 4 MB poster, 256 KB captions, 10 uploads an hour per address.

GET  /api/films            200 { films: [...] }   listed only, newest first, at most 60
GET  /api/films/:id        200 { film: {...} } | 404
POST /api/films/:id/unpublish   header X-Pegbar-Manage: <key>   200 { ok: true } | 403 | 404
POST /api/films/:id/report      body { reason }                 202 { ok: true }
GET  /f/:slug              the player page (HTML, phone first)
GET  /gallery              the gallery page (HTML); GET / redirects to it
GET  /media/:key           bytes from R2, immutable cache
```

A film row is `{ id, slug, title, author, mime, width, height, fps, frames, durationMs, posterUrl,
url, createdUnix, plays }`. The manage key is compared against a stored SHA-256 hash; a wrong key
is 403 and is rate limited like an upload. Unpublishing deletes the R2 objects and the row.

The player page plays the film with `<video>` (MP4, WebM) or `<img>` (GIF, APNG, WebP), shows the
title and author, adds `<track kind="captions">` when captions were uploaded, counts a play once,
and offers a report link. It must work at 380 px wide with no horizontal overflow.

### 2. Captions

The studio builds WebVTT from the film's dialogue cues: one cue per dialogue cue, `startFrame` and
its length at the film's fps, text as written. The file starts `WEBVTT` and uses
`HH:MM:SS.mmm --> HH:MM:SS.mmm`. It is offered as a download beside the film and sent with a
publish. Nothing is burned into the picture.

### 3. Packs

A pack is a zip:

```
pack.json   { "format": 1, "id", "name", "version", "licence", "blurb", "price": null,
              "brushes": ["brushes/x.json"], "palettes": [...], "papers": [...],
              "templates": ["templates/x.pegbar"] }
brushes/…   one JSON per brush, the shape library/brushes/*.json already uses
palettes/…  the shape library/palettes/*.json already uses
papers/…    the shape library/papers/*.json already uses
templates/… .pegbar project files
```

The studio exports a pack from its own brushes in the same format and imports any pack, whether it
came from the library, a file or another project.

### 4. Templates and the library mount

`library/manifest.json` gains `packs: [{ id, name, path, version, licence, blurb, price }]` and
`films: [{ id, name, path, frames, fps, width, height, durationMs, blurb }]`. Templates keep their
entry shape (`id`, `name`, `path`, `frames`, `fps`, `width`, `height`, `blurb`). The app's build
copies `library/{manifest.json,brushes,palettes,papers,templates,packs,films}` into
`app/dist/library/`, so the studio fetches `./library/...` relative to its own base and the site
serves it at `/app/library/...` with no site change. The starter library ships with the studio;
packs are fetched from the same place.

### 5. Test ids the journeys use

`publish`, `publish-format`, `publish-submit`, `publish-url`, `publish-manage-url`,
`publish-listed`, `publish-unpublish`, `publish-status`; `templates`, `template-<id>`,
`template-open`; `brush-library`, `brush-<id>`, `brush-editor`, `brush-name`, `brush-save`,
`pack-export`, `pack-import`, `pack-file`; `captions-toggle`, `captions-export`.

## The briefs

### A. The films Worker

Owns `publish/films/**` and `scripts/deploy-films.sh`. Builds the Worker to the contract above:
D1 for rows, R2 for bytes, the player and gallery pages, CORS, rate limits, the manage key's hash,
unpublish, reports, and a Lookout tail consumer. Provision the D1 database and the R2 bucket with
wrangler and commit their ids in `publish/films/wrangler.jsonc`. Tests with `node --test` against
in-memory D1 and R2 fakes, in the style of `publish/test/`. Deploy it, then report the deployed
origin and the version id.

### B. The library content

Owns `library/**`. Adds four templates the pieces need — `logo-sting` (fifteen seconds, a logo
that assembles), `birthday-card` (a card that opens), `comic-four-panel` (one wide drawing in four
panels with camera keys that pan panel to panel), `explainer-two-minute` (two minutes with caption
cues already placed) — two sample films to open and play, and two packs (`starter`, free, and
`ink-and-paper`, free until live Stripe objects exist). Adds `packs` to the manifest, a
`tools/build-packs.mjs` that writes the zips, and extends `tools/check.mjs` so `--strict` fails on
a malformed template, pack or manifest. Every brush, palette, paper and template must load through
the engine.

### C1. Studio: start from something

Owns `app/src/library.ts`, `LibraryPanel.tsx`, `BrushEditor.tsx`, `TemplatesDialog.tsx`,
`packs.ts`, their tests, and its own edits to `store.ts`, `App.tsx` and `styles.css`. Wires the
starter library into the studio for the first time: a brush picker over the library's brushes plus
the person's own, a palette picker, the paper picker, and "New film from a template". The brush
editor edits a brush's parameters and saves it as one of the person's own; a pack exports those
brushes as a zip and imports any pack. Append CSS at the end of `styles.css`.

### C2. Studio: share it

Owns `app/src/publish.ts`, `PublishPanel.tsx`, `captions.ts`, `CaptionsOverlay.tsx`, their tests,
and its own edits to `store.ts`, `App.tsx` and `styles.css`. A Publish control exports the film
(MP4, WebM or GIF), builds the poster and the captions, uploads to the films Worker, and shows the
share link, the manage link and whether it is listed in the gallery; the studio remembers manage
links in the browser and can unpublish. Captions are built from the dialogue cues, shown over the
light table during playback, and downloaded as `.vtt`. Append CSS at the end of `styles.css`.

## Order and ownership

A, B, C1 and C2 run in parallel in their own worktrees. C1 and C2 both touch `store.ts`,
`App.tsx` and `styles.css`: keep the edits small and local, append rather than reflow, and the
orchestrator merges. Nobody edits `crates/pegbar-core`; a workstream that needs a contract change
writes it in `docs/PROPOSALS.md`. The journey pieces are written by the orchestrator against the
test ids above while the wave runs.
