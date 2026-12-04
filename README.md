# Pegbar

Hand-drawn animation on a light table, in a browser tab.

Pegbar is a studio built the way animators work: a stack of paper on a light table, an exposure
sheet for timing, a peg bar for registration, a rostrum camera for moves. There is no layer tree,
no node graph and no row of keyframe diamonds. A drawing can be held for as many sheets as you
like, which is how timing is done, and the sheets around the one you are on show through the paper.

## What is in this repository

| Path | What it is |
|---|---|
| `crates/pegbar-core` | The shared document model and the public API of every subsystem. |
| `crates/paper` | The canvas and the brushes: pixels, strokes, selection. |
| `crates/sheet` | The exposure sheet: timing, planes, scenes, the drawing index, the playback clock. |
| `crates/camera` | The rostrum camera: multiplane compositing, camera keys, the light table, guides, the peg bar. |
| `crates/ink` | Ink and paint: flood fill that closes gaps in line art, recolour, palettes. |
| `crates/sound` | Tracks, clips, cues, mixing, lip-sync. |
| `crates/files` | The `.pegbar` project file and every export and import format. |
| `crates/session` | One open film with every engine attached, the undo history and the crash-recovery journal. |
| `crates/pegbar-wasm` | The browser boundary. |
| `crates/pegbar-cli` | The same session on the command line: `pegbar new`, `info`, `list`, `validate`, `export`. |
| `app/` | The studio: the light table, the tools and the film strip. |
| `journeys/` | The rig that drives the real application through the showcase pieces and saves what it made. |
| `library/` | What comes in the box: brushes, papers, palettes, templates. |
| `docs/` | The pick, the charter, the showcase, the workstreams and the resume point. |

## Build it

```
# the engines and the command line
cargo test --workspace
cargo run -p pegbar-cli -- --help

# the application
./scripts/build-wasm.sh release
cd app && npm install && npm run dev

# the journeys, against the built application
cd app && npm run build && cd ../journeys && npm install && node run.mjs
```

## Licence

The code is under the Business Source License 1.1: see `LICENSE`. The brushes, papers, palettes
and templates under `library/`, and the films the journeys make, are CC0: see `NOTICE.md`. A film
you make with Pegbar is yours.
