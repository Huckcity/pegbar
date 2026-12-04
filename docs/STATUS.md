# Status

Resume point. Read `docs/CHARTER.md` and `docs/SHOWCASE.md`, rerun `journeys/run`, then carry on
from the next actions. Do not re-plan from scratch.

## Now

- **Milestone:** M1, "First film". Gate: end of day 1, 4 Dec 2026.
- **Phase:** spine. The contract is frozen and committed; the walking skeleton is next.
- **Showcase:** 0 of 26 pieces started. M1 owns pieces 1 to 8.

## What works

- `crates/pegbar-core`: the document model (`Film`, scenes, planes, exposures, drawings, camera,
  sound, cues, brushes, palettes), the undo vocabulary (`Op`, `Cx`, `History` with a journal), the
  event bus, licences and entitlements, and the public API of every subsystem as traits. 35 tests,
  clippy clean, formatted.
- `docs/PICK.md`: demand, incumbents' sourced prices, duplicates, name, language.

## What each workstream is doing

See `docs/WORKSTREAMS.md`. Every stream is at "spine": the orchestrator is writing the crude
version of each so the whole path works end to end before any subsystem goes deep.

## Open merges

None.

## Next three actions

1. Build the walking skeleton: crude `paper`, `sheet`, `camera`, `ink`, `sound`, `files`,
   `pegbar-wasm`, `pegbar-cli`, and a minimal `app/` that can draw on a sheet, add sheets, flip,
   play, save, reopen and export a GIF.
2. Build `journeys/run`: Playwright drives the real app through piece 1, saves screenshots and the
   export, and updates `docs/SHOWCASE.md`.
3. Fan out wave 1 on the skeleton: paper, sheet, files, studio, ink, library, publish.

## Approvals Adam owes

Batched at the end of the session; nothing blocks the build.

- Domain: `pegbar.app` (unregistered on 4 Dec 2026; `pegbar.studio` and `pegbar.dev` also free).
  Until then the app and product page are served from Cloudflare Workers' own domain.
- Live Stripe objects for Pro (£79 one-off) and Studio (£12 per seat per month) on the ALGD shared
  account. The sandbox proof uses ALGD Tests.
- Code signing certificates for the desktop installers (M4).
