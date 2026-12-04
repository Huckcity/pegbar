# Status

Resume point. Read `docs/CHARTER.md` and `docs/SHOWCASE.md`, rerun `journeys/run`, then carry on
from the next actions. Do not re-plan from scratch.

## Now

- **Milestone:** M1, "First film". Gate: end of day 1, 4 Dec 2026.
- **Phase:** spine complete; wave 1 is next.
- **Showcase:** piece 1 (the bouncing ball) is the first journey. Pieces 2 to 8 are unstarted.

## What works

The walking skeleton, end to end, in a real browser:

- **Engines** (Rust, 148 tests, clippy clean): `paper` (canvas, brushes, selection stub),
  `sheet` (exposure sheet, planes, scenes, renumbering, playback clock), `camera` (multiplane
  compositor, camera keys, easing, onion skin, guides, peg bar, frame cache), `ink` (flood fill
  with gap closing, recolour, palette, colour picking), `sound` (tracks, clips, cues, mixing,
  lip-sync), `files` (the `.pegbar` container, GIF, PNG sequence, sprite sheet with atlas, WAV,
  PNG and project imports, the free-tier mark), and `session` (one open film with every engine
  attached, undo history with a crash-recovery journal, entitlements enforced on export).
- **Browser boundary:** `pegbar-wasm` builds for `wasm32-unknown-unknown` (1.6 MB, 499 KB
  gzipped) and exposes the session to the application.
- **Application:** `app/` (React, TypeScript, Vite) draws on the light table with real pointer
  events, flips frames, plays, undoes, saves, opens and exports. It builds to about 580 KB
  gzipped with the engine.
- **Command line:** `pegbar new|info|list|validate|export` drives the same session without a
  browser.
- **Journey rig:** `journeys/run.mjs` serves the built application, drives it with Playwright
  (muted), saves screenshots and downloads under `journeys/out/<piece>/`, and updates each
  piece's state in `docs/SHOWCASE.md`.

## What each workstream is doing

See `docs/WORKSTREAMS.md`. Every stream has a crude but real implementation on the walking
skeleton's path; wave 1 deepens them.

## Open merges

None.

## Next three actions

1. Fan out wave 1 on the skeleton: `paper`, `sheet`, `files`, `studio`, `ink`, `library`,
   `publish`. Each gets its own worktree and its own directory.
2. Write the remaining M1 journeys (pieces 2 to 8) against the deepened engines.
3. Ship M1: product page, licence Worker, sandbox purchase, public repository, tag `v0.1.0`.

## Approvals Adam owes

Batched at the end of the session; nothing blocks the build.

- Domain: `pegbar.app` (unregistered on 4 Dec 2026; `pegbar.studio` and `pegbar.dev` also free).
  Until then the app and product page are served from Cloudflare Workers' own domain.
- Live Stripe objects for Pro (£79 one-off) and Studio (£12 per seat per month) on the ALGD shared
  account. The sandbox proof uses ALGD Tests.
- Code signing certificates for the desktop installers (M4).
