# Status

Resume point. Read `docs/CHARTER.md` and `docs/SHOWCASE.md`, rerun `journeys/run`, then carry on
from the next actions. Do not re-plan from scratch.

## Now

- **Milestone:** M1, "First film". Gate: end of day 1, 4 Dec 2026.
- **Phase:** wave 1 is landing. Merged: `paper`, `camera`, `library`, `site`, `ink`. Still running:
  `files`, `studio`, `publish`, a site follow-up (honest tier copy, the `/app/` mount) and a
  cold-user pass.
- **Showcase:** piece 1 (the bouncing ball) is `good`. Pieces 2 to 8 have journeys written and
  waiting for the interface's controls.

## What works

The spine, end to end, in a real browser and on a deployed URL:

- **Engines** (Rust): `paper`, `sheet`, `camera`, `ink`, `sound`, `files`, `session`. The paper
  crate now stores tiled canvases, the full brush set and real selection; the camera crate reads
  tiles, caches per plane and channel, and invalidates precisely.
- **Browser boundary:** `pegbar-wasm` builds for `wasm32-unknown-unknown` (1.68 MB, 508 KB
  gzipped).
- **Application:** `app/` draws on the light table with real pointer events, flips, plays,
  undoes, saves, opens and exports; 588 KB gzipped with the engine.
- **Command line:** `pegbar new|info|list|validate|export`.
- **Library:** `library/` has 16 brushes, 4 papers, 6 palettes and 3 real `.pegbar` templates,
  all CC0, all loading through the engine (`node library/tools/check.mjs --strict`).
- **Journey rig:** `journeys/run.mjs` drives the built application (or a deployed one with
  `PEGBAR_URL`) and updates `docs/SHOWCASE.md`. `journeys/feel.mjs` measures the charter's feel
  budgets.
- **Deployed:** `https://pegbar-app.adam-p-gibbons.workers.dev` (Cloudflare Worker serving
  `app/dist`, tailing to `lookout-tail`). Journey 1 passes against it.
- **Registered:** `Huckcity/factory` estate register, `Huckcity/lookout` sites, the board's owner
  map. The repository is `Huckcity/pegbar`, private until M1.

## What the feel check says

`node journeys/feel.mjs` against main, with `paper` and `camera` merged:

| Budget | Measured | Limit |
|---|---|---|
| Cold start to a ready light table | 123 ms | 2500 ms |
| Pointer down to the stroke on screen | 23 ms | 50 ms |
| New sheet | 50 ms | 80 ms |
| Undo a stroke | 45 ms | 60 ms |
| Playback frames in two seconds | 48 | 40 |
| GIF export of 61 frames at 960x540 | 915 ms | 7625 ms |
| Application and engine, gzipped | 588 KB | 3500 KB |

Every budget holds. The compositor was the whole cost: before it landed the same script measured
242 ms, 615 ms, 634 ms and 4 frames. The interface's paint path is not a bottleneck, and the
interface workstream has been told not to regress these numbers.

## Open merges and contract work

- **Contract, applied and wired.** Ink's proposals 1, 3 and 4 are on main: `FillStyle` on
  `FillOpts`, `FillRun` with `Ink::fill_run`, and `Ink::recolour_near`. `Session::fill_run` and
  `Session::recolour_near` record their ops, and the wasm boundary exposes `fillRun` and
  `recolourNear`. The studio workstream has been told to paint a run with the paint bucket.
- **Deferred contract:** a palette per plane (Ink's proposal 2) is for the milestone that needs
  piece 12; the likely shape is `Plane.palette: Option<PaletteId>` with `Film.palettes`.
- **The studio is mounted at `/app/` on the site's Worker.** `app/vite.config.ts` sets
  `base: "./"` so the build works at a root and under a prefix; journey 1 passes against
  `http://127.0.0.1:8123/app/`. The site follow-up now in flight adds the copy of `app/dist` into
  `site/dist/app` and a `/app/*` policy in `site/static/_headers` that allows WebAssembly.
- **Main's CI is red until `files` merges.** `crates/files` fails
  `cargo clippy --workspace --all-targets -- -D warnings` from the spine commit: `add_drawing`
  takes 9 arguments, and four test helpers (`PLANE`, `stroked`, `alpha_at`, `render`) are dead.
  The `files` workstream owns that crate and has the list.
- **A public quick tunnel may be up.** The publish workstream exposes a loopback Stripe proxy
  through `cloudflared` to prove the sandbox purchase. The proxy is token-guarded, allowlisted and
  rate-limited, and it must be torn down when the proof is done; check
  `o2ctl services ls` for `pegbar-proxy` and `pegbar-tunnel` before ending a session.
- **`RenderOpts.paper` is not composited yet** (camera's note): paper stock in exports is an M2
  item, as is dirty-tile stroke invalidation.
- Wave 1's worktrees are `~/unpane/streams/sjg7qk/worktrees/<name>` on branches `wave1/<name>`.

## What each workstream is doing

See `docs/WORKSTREAMS.md`. Wave 1: `paper`, `camera`, `files`, `ink`, `studio`, `library`,
`site`, `publish`. Wave 2: `sheet`, `sound`. Wave 4: `script`.

## Next three actions

1. Merge `ink`, `files`, `studio`, `site` and `publish` as they land, wiring `session` and the
   wasm boundary to the new fill and recolour methods, then run every journey and the feel check
   on main.
2. Ship M1: deploy the application and the product page, prove the sandbox purchase, make the
   repository public, tag `v0.1.0`, fold in the cold-user pass.
3. Start wave 2 (`sheet`, `sound`) on whatever the M1 gate shows is furthest from good.

## Approvals Adam owes

On the board as `Huckcity/ops#22` (Waiting on Adam, due 5 Dec 2026):

- Domain: `pegbar.app` (unregistered on 4 Dec 2026; `pegbar.studio` and `pegbar.dev` also free).
- Live Stripe objects for Pro (£79 one-off) and Studio (£12 per seat per month) on the ALGD
  shared account. The sandbox proof uses ALGD Tests.
- Which owner agent takes Pegbar; until one is chartered its issues go to any agent.
