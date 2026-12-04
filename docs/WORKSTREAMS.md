# Workstreams

One owner per directory. A workstream touches its own directory and nothing else: not the contract,
not another subsystem, not the journey rig, not the docs except its own row here.

| Stream | Directory | Wave | Doing now | Unblocks | Status |
|---|---|---|---|---|---|
| paper | `crates/paper` | 1 | Tiles on demand, every brush field (pressure and tilt, elliptical tips, stabiliser, jitter, scatter, grain and texture, flow, smudge, multiply, screen), real selection with add/subtract, move, transform, commit and discard, per-tile stroke undo. Next: none in this ticket; image tips use a procedural stipple until a tip-image registry exists. | 1–8, 13, 14 | tiles, brush and selection done |
| sheet | `crates/sheet` | 1 | Spine: exposures, holds, slips, planes, scenes, renumbering, validation, playback clock. Wave 2: plain, lettered and padded numbering with retired numbers; per-plane slip, merge, split and move, each one undoable op with the scene length held; scene cuts that keep the camera pose, cues and global playback continuous; validation findings carrying scene, plane, frame and drawing; a 400-edit random property test with full undo and redo. Next: apply the three contract proposals (numbering and retired numbers on `FilmSettings`, the timing methods on `SheetOps`, `Issue.drawing`) and wire the session and wasm bridges. | 1, 2, 6, 8, 11, 23 | wave 2 done |
| files | `crates/files` | 1 | Project container, GIF, PNG sequence, sprite sheet with atlas, WAV, PNG and project import, the free-tier mark. Added APNG, lossless animated WebP, layered PSD and OpenRaster (one layer per plane/channel/frame), an ISO-BMFF muxer for H.264 and VP9, a WebM muxer for VP9 and Opus, an ffmpeg `VideoEncoder`, and imports for video reference frames, WAV, GIF, PSD and OpenRaster. Fuzz targets for the project container, PNG, GIF, PSD, OpenRaster and zip readers live in `crates/files/fuzz/`. Left: contact-sheet PDF; PSD reading is 8-bit RGB, compression 0/1/2 (ZIP with prediction is refused); browser WebCodecs encoders still need the orchestrator's host shim to call the public muxers. | 3, 5, 6, 7, 10, 14, 15, 16, 25 | M1/M2 formats done |
| studio | `app/`, `desktop/` | 1 | Spine done. Wave 1: the exposure sheet with holds, slips, plane order and dialogue/sound cues; film-strip thumbnails and a scene list; brush, palette, channel, light-table and camera panels; every shortcut with a discoverable keyboard reference; IndexedDB autosave and journal recovery; first-run, empty, loading and error states; licence panel and entitlements; identity pass; 380 px layout. M2 interface: APNG, animated WebP, layered PSD and OpenRaster exports; double-size 4K (the engine refuses the free tier at 2160); PSD/ORA came back through the image import; camera centre pan with the sliders in field pixels; the 1280/380 contrast audit in `npm run verify` (body, disabled, hover and focus). M2 sound: tracks/clips with gain, pan and mute, the waveform drawn from `peaks`, chunked Web Audio playback on the audio clock, a fake-device-held take placed on the scratch track, WAV/MP3/Ogg import through the engine's sniffer, dialogue-to-viseme cues on the exposure sheet with configurable pacing, and the mix's peak/RMS. The film title and active scene are document state, undo as one step and survive a reload. M2 video: MP4 with H.264 and AAC when the browser has an AAC encoder and Opus when it does not, WebM with VP9 alpha and Opus, the WebCodecs encoder probe with its visible reason, a video read through an `HTMLVideoElement` onto a reference plane (the 12 fps fixture becomes its 24 real frames) that stays out of every export, and the export worker's frame progress and Cancel. Next: the desktop shell, accounts/sync, the library's sound pack. | all | M1 + M2 interface + sound + video done |
| ink | `crates/ink` | 1 | Spine: flood fill, recolour, palette, colour picking. Wave 1: gap closing that bridges stroke ends and keeps one-pixel lines, pencil-to-ink `clean_lines` with exact undo, procedural paper grain, CIELAB recolour with a tolerance, painting a whole run, gradient and texture fills; cleanup, grain and recolour read only a drawing's dirty region on the tiled canvas. The approved contract additions (`FillOpts.style`, `Ink::fill_run`, `Ink::recolour_near`) are implemented against `crates/pegbar-core` as of `contract/ink`. Next: per-plane palettes, deferred to piece 12. | 3, 4, 12, 15, 21 | wave 1 done |
| library | `library/` | 1 | Starter set: 16 brushes, 4 generated paper stocks, 6 palettes, 3 generated `.pegbar` templates, the manifest and an engine validator. Next: sound pack, gallery manifest, content-pack export. | 1, 2, 4, 17, 18, 19, 21 | starter set done |
| publish | `publish/`, `site/` | 1 | Licence Worker: Pro and Studio checkout, one-time claim, signed Ed25519 keys, Stripe webhooks for renewal, cancellation, refunds and failed invoices, key resend, D1, rate limits and per-tenant tests; sandbox purchases, a refund and the real engine proven. Site: product page with the four prices and the M1/milestone split, getting started, manual, Harmony/Animate guide, terms and privacy with the ALGD seller block, JSON-LD, share image, sitemap, www redirect, analytics and error beacons, and the studio mounted at `/app/` with its own CSP. Next: live Stripe objects and the domain (Adam), accounts and sync for M3; the offline perpetual Pro key limitation is recorded in `publish/README.md`. | M1 Pro tier, 18, 19, 22 | licence Worker and site done |
| camera | `crates/camera` | 2 | Tile reads (64 px, content-tight), source and sampled-tile caches per drawing channel, byte-bounded frame cache, precise `Drawing`/`Scene`/`Camera` invalidation, onion plane filter, 1080p five-plane benchmark (mean 7.9 ms debug, 2.5 ms release; p95 12.6 ms debug, 6 ms release; stroke first repaint 7.9 ms debug, 1.6 ms release), 136 MiB cache ceiling (48 frame + 64 sampled-tile + 24 source bytes; 6 1080p frames). Next: dirty-tile stroke invalidation needs a rect in the contract; paper stock compositing. | 2, 6, 8, 9, 12, 13, 16, 28 | wave 2 done |
| sound | `crates/sound` | 2 | Sample-accurate chunked playback over an owned `Playback` (60 s at 48 kHz stereo: about 40 ms release, one allocation), streaming `mix_frame` with zero allocations, a memoryless soft limiter at 0.9 with peak/RMS reporting, MP3 and Ogg Vorbis import through Symphonia (MPL-2.0, in `NOTICE.md`) with clear non-audio rejection, a gesture-gated `Recorder` that places a take on the scratch track as one undo op, and configurable lip-sync with closing mouth shapes. Next: the `files`/`session` wiring and `SoundInfo` levels are proposed in `docs/PROPOSALS.md`; the waveform UI is the studio's and the sound pack is the library's. | 10, 11, 20 | wave 2 engine done, integration proposals open |
| script | `crates/script` | 4 | Nothing until M4. | 24 | not started |

Orchestrator-owned, no workstream may edit: `crates/pegbar-core`, `crates/pegbar-wasm`,
`crates/pegbar-cli`, `crates/session`, `journeys/`, `docs/` (except this file's own row),
`.github/`, `scripts/`, `Cargo.toml`, `package.json`, `tsconfig.json`, `vite.config.ts`.

## Machine budget

At most five agents compiling at once. Each agent uses its own `CARGO_TARGET_DIR` and
`CARGO_BUILD_JOBS=4`. Long renders and test runs go under `nice -n 10`. Worktree target directories
are deleted after a merge.

## Hand-off

Every workstream finishes by:

1. Running its own tests, `cargo fmt` and `cargo clippy --all-targets -- -D warnings` (or
   `npm run check` for the app), and fixing what fails.
2. Updating its row above: what it did, what is left, which showcase pieces now work.
3. Committing in its worktree with a message that names the subsystem and the pieces.

A half-finished workstream is reviewed before it is merged, never merged blind.

## Contract change proposals

A workstream that needs a change to `crates/pegbar-core`, to `crates/pegbar-wasm`, to
`crates/session` or to another subsystem's API writes the proposal here and stops. The
orchestrator applies it, announces it in the commit, and the workstream carries on.

| From | Proposal | State |
|---|---|---|
| | | |
