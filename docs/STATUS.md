# Status

Resume point. Read `docs/CHARTER.md` and `docs/SHOWCASE.md`, rerun `journeys/run`, then carry on
from the next actions. Do not re-plan from scratch.

## Now

- **Milestone:** M1, "First film". Gate: end of day 1, 4 Dec 2026.
- **Phase:** wave 1 is running (eight workstreams on their own worktrees).
- **Showcase:** piece 1 (the bouncing ball) is `good`, made in the deployed build. Pieces 2 to 8
  have journeys written and waiting for the interface's controls.

## What works

The walking skeleton, end to end, in a real browser and on a deployed URL:

- **Engines** (Rust, 148 tests, clippy clean): `paper`, `sheet`, `camera`, `ink`, `sound`,
  `files`, `session`. See `docs/WORKSTREAMS.md` for what each owns.
- **Browser boundary:** `pegbar-wasm` builds for `wasm32-unknown-unknown` (1.6 MB, 499 KB
  gzipped).
- **Application:** `app/` draws on the light table with real pointer events, flips, plays,
  undoes, saves, opens and exports; 563 KB gzipped with the engine.
- **Command line:** `pegbar new|info|list|validate|export`.
- **Journey rig:** `journeys/run.mjs` drives the built application (or a deployed one with
  `PEGBAR_URL`) and updates `docs/SHOWCASE.md`. `journeys/feel.mjs` measures the charter's feel
  budgets.
- **Deployed:** `https://pegbar-app.adam-p-gibbons.workers.dev` (Cloudflare Worker serving
  `app/dist`, tailing to `lookout-tail`). Journey 1 passes against it.
- **Registered:** `Huckcity/factory` estate register, `Huckcity/lookout` sites, the board's owner
  map. The repository is `Huckcity/pegbar`, private until M1.

## What the feel check says

`node journeys/feel.mjs`, against the spine build:

| Budget | Measured | Limit |
|---|---|---|
| Cold start to a ready light table | 147 ms | 2500 ms |
| Pointer down to the stroke on screen | 249 ms | 50 ms |
| New sheet | 596 ms | 80 ms |
| Undo a stroke | 603 ms | 60 ms |
| Playback frames in two seconds | 4 | 48 |
| GIF export of 61 frames at 960x540 | 3.8 s | 7.6 s |
| Application and engine, gzipped | 563 KB | 3500 KB |

Four budgets are missed and the fixes are owned: the compositor reads whole drawings and samples
every output pixel (camera), a stroke snapshots the whole canvas (paper), and the interface
converts every pixel in JavaScript on each repaint and re-fetches the whole document on each
change (studio). All three were told the numbers.

## What each workstream is doing

See `docs/WORKSTREAMS.md`. Wave 1: `paper`, `camera`, `files`, `ink`, `studio`, `library`,
`site`, `publish`. Wave 2: `sheet`, `sound`. Wave 4: `script`.

## Open merges

- **Merged:** `paper` (tiled canvases, full brushes, real selection). Verified: 148 tests, the
  application rebuilds, journey 1 and the feel check run on it.
- **Main's CI is red until `files` merges.** Two reasons, both known: the formatting break from my
  own onion-order edit (fixed in `e1e4911`), and `crates/files` failing
  `cargo clippy --workspace --all-targets -- -D warnings` from the spine commit — `add_drawing`
  takes 9 arguments, and four test helpers (`PLANE`, `stroked`, `alpha_at`, `render`) are dead.
  The `files` workstream owns that crate and has the list; do not fix it on main, it is rewriting
  those files.
- Wave 1's other worktrees are `~/unpane/streams/sjg7qk/worktrees/<name>` on branches
  `wave1/<name>`.

## Next three actions

1. Merge wave 1 worktree by worktree, reviewing each diff, then rebuild and run every journey and
   the feel check on main.
2. Ship M1: deploy the application and the product page, prove the sandbox purchase, make the
   repository public, tag `v0.1.0`, run a cold-user pass.
3. Start wave 2 (`sheet`, `sound`) on whatever the M1 gate shows is furthest from good.

## Approvals Adam owes

On the board as `Huckcity/ops#22` (Waiting on Adam, due 5 Dec 2026):

- Domain: `pegbar.app` (unregistered on 4 Dec 2026; `pegbar.studio` and `pegbar.dev` also free).
- Live Stripe objects for Pro (£79 one-off) and Studio (£12 per seat per month) on the ALGD
  shared account. The sandbox proof uses ALGD Tests.
- Which owner agent takes Pegbar; until one is chartered its issues go to any agent.
