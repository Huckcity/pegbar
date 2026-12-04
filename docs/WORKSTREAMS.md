# Workstreams

One owner per directory. A workstream touches its own directory and nothing else: not the contract,
not another subsystem, not the journey rig, not the docs except its own row here.

| Stream | Directory | Wave | Doing now | Unblocks | Status |
|---|---|---|---|---|---|
| paper | `crates/paper` | 1 | Spine: flat canvases, a round brush with pressure, eraser, undo patches. Next: tiles, tilt, stabiliser, smudge, grain, selection. | 1–8, 13, 14 | spine done |
| sheet | `crates/sheet` | 1 | Spine: exposures, holds, slips, planes, scenes, renumbering, validation, playback clock. Next: scene cuts in the interface, drawing numbering schemes, per-plane timing tools. | 1, 2, 6, 8, 23 | spine done |
| files | `crates/files` | 1 | Spine: project container, GIF, PNG sequence, sprite sheet with atlas, WAV, PNG and project import, the free-tier mark. Next: APNG, WebP, MP4 and WebM through a host encoder, PSD and OpenRaster, video reference import. | 3, 5, 7, 14, 15, 16, 25 | spine done |
| studio | `app/`, `desktop/` | 1 | Spine done. Wave 1: the exposure sheet with holds, slips, plane order and dialogue/sound cues; film-strip thumbnails and a scene list; brush, palette, channel, light-table and camera panels; every shortcut with a discoverable keyboard reference; IndexedDB autosave and journal recovery; first-run, empty, loading and error states; licence panel and entitlements; identity pass; 380 px layout. Next: a session setter for the active scene (the studio keeps its own playback clock while another scene is open), the desktop shell, the sound waveform. | all | M1 interface done |
| ink | `crates/ink` | 1 | Spine: flood fill with gap closing, recolour, palette, colour picking. Next: line cleanup, paper grain, colour models, gradient and texture fills. | 3, 4, 12, 15, 21 | spine done |
| library | `library/` | 1 | Nothing yet. Next: the manifest format, starter brushes, papers and palettes, one template. | 17, 18, 19, 21 | not started |
| publish | `publish/`, `site/` | 1 | Nothing yet. Next: the product page, the licence Worker, the sandbox payment link, offline key checking in the application. | 18, 19, 22 | not started |
| camera | `crates/camera` | 2 | Spine: multiplane compositor, camera keys, easing, onion skin, guides, peg bar, frame cache. Next: per-plane caching, tile reads, proper invalidation. | 9, 12, 13, 16, 28 | spine done |
| sound | `crates/sound` | 2 | Spine: tracks, clips, cues, mixing with pan and fades, peaks, lip-sync. Next: the waveform in the interface, recording, a sound pack. | 10, 11, 20 | spine done |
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
