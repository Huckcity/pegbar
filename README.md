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
| `app/` | The studio: the light table, the tools, the exposure sheet, the film strip, the panels and the licence panel. |
| `site/` | The product page, the manual and the legal pages, and the Worker that serves them and the studio. |
| `publish/` | The licence Worker: checkout, the one-time claim page, signed keys, webhooks. |
| `journeys/` | The rig that drives the real application through the showcase pieces and saves what it made, measures the feel budgets and proves the paid tier. |
| `library/` | What comes in the box: brushes, papers, palettes, templates. |
| `docs/` | The pick, the charter, the showcase, the workstreams, the release runbook, the wave-2 briefs and the resume point. |

## What you can make with it

Eight pieces are made in the real product by the journey rig and kept as release assets; the
full list, with what each one proves, is in `docs/SHOWCASE.md`:

1. A bouncing ball drawn on twos that loops without a seam.
2. A pencil test of a walk cycle, onion skin on, played at twelve drawings a second.
3. A coloured three-second looping sticker with a transparent background.
4. A hand-lettered title card that writes itself on.
5. A run cycle exported as a sprite sheet with a JSON atlas.
6. A twenty-second film of a figure crossing a hill, saved, reopened and exported as a PNG sequence.
7. A pencil test made from scans of paper drawings.
8. A twelve-panel storyboard that plays back as a silent animatic.

The studio is at `https://pegbar-site.adam-p-gibbons.workers.dev/app/` until the product domain is
registered.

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

# the feel budgets and the paid-tier proof
cd journeys && node feel.mjs
PEGBAR_LICENCE_KEY=<a key> node licence-proof.mjs

# the product site and the studio, deployed together
./scripts/deploy-site.sh
```

## Licence

The code is under the Business Source License 1.1: see `LICENSE`. The brushes, papers, palettes
and templates under `library/`, and the films the journeys make, are CC0: see `NOTICE.md`. A film
you make with Pegbar is yours.
