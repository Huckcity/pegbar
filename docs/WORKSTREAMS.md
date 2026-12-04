# Workstreams

One owner per directory. A workstream touches its own directory and nothing else: not the contract,
not another subsystem, not the journey rig, not the docs except its own row here.

| Stream | Directory | Wave | Doing now | Unblocks | Status |
|---|---|---|---|---|---|
| paper | `crates/paper` | 1 | Spine: flat rasters and a round brush. Then tiles, pressure and tilt, stabiliser, eraser, smudge, selection. | 1–8, 13, 14 | spine |
| sheet | `crates/sheet` | 1 | Spine: exposures, holds, drawing index. Then scenes, slips, renumbering, validation, playback clock. | 1, 2, 6, 8, 23 | spine |
| files | `crates/files` | 1 | Spine: project file and GIF. Then APNG, WebP, PNG sequence, sprite sheet and atlas, then MP4 and WebM, PSD, ORA, imports. | 3, 5, 7, 14, 15, 16, 25 | spine |
| studio | `app/`, `desktop/` | 1 | Spine: canvas, tools, sheet strip, save, open, export. Then the light table, exposure sheet, film strip, panels, keyboard, autosave and recovery, onboarding. | all | spine |
| ink | `crates/ink` | 1 | Spine: flood fill and palette. Then gap closing, recolour, line cleanup, grain. | 3, 4, 12, 15, 21 | spine |
| library | `library/` | 1 | Starter brushes, papers and palettes, one template, and the manifest format. | 17, 18, 19, 21 | spine |
| publish | `publish/`, `site/` | 1 | Product page, licence Worker, sandbox payment link, offline key check in the app. | 18, 19, 22 | spine |
| camera | `crates/camera` | 2 | Spine: flat compositing. Then multiplane depth, camera keys, easing, guides, frame cache. | 9, 12, 13, 16, 28 | spine |
| sound | `crates/sound` | 2 | Spine: no audio. Then tracks and clips, cues, peaks, mixing, lip-sync. | 10, 11, 20 | spine |
| script | `crates/script` | 4 | Nothing until M4. | 24 | not started |

Orchestrator-owned, no workstream may edit: `crates/pegbar-core`, `crates/pegbar-wasm`,
`crates/pegbar-cli`, `journeys/`, `docs/` (except this file's own row), `.github/`, `Cargo.toml`,
`package.json`, `tsconfig.json`, `vite.config.ts`.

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

A workstream that needs a change to `crates/pegbar-core`, to `crates/pegbar-wasm` or to another
subsystem's API writes the proposal here and stops. The orchestrator applies it, announces it in the
commit, and the workstream carries on.

| From | Proposal | State |
|---|---|---|
| | | |
