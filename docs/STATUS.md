# Status

Resume point. Read `docs/CHARTER.md` and `docs/SHOWCASE.md`, rerun `journeys/run`, then carry on
from the next actions. Do not re-plan from scratch.

## Now

- **Milestone:** M1, "First film". Gate: end of day 1, 4 Dec 2026.
- **Phase:** wave 1 has landed. Merged: `paper`, `camera`, `library`, `site`, `ink`, `files`,
  `studio`, `publish`. In flight: the `files` import fix, the `studio` punch list from the
  cold-user pass, and an independent security review of `publish/`.
- **Showcase:** seven of eight pieces are `good` in the real product: 1 ball, 2 walk, 3 sticker,
  4 title, 5 sprites, 6 hill, 8 animatic. Piece 7 (scans) waits on the import fix.

## What works

- **Engines** (Rust): `paper` (tiled canvases, the full brush set, real selection), `sheet`,
  `camera` (tile reads, per-plane caches, 136 MiB ceiling, 7 ms frames), `ink` (gap closing, line
  cleanup, grain, CIELAB recolour, run painting, styled fills), `sound` (spine), `files` (project,
  GIF with exact timing, PNG sequence, sprite sheet with one cell per pose, APNG, WebP, PSD,
  OpenRaster, MP4, WebM, imports, six fuzz targets), `session`.
- **Browser boundary:** `pegbar-wasm` with `fillRun` and `recolourNear` wired.
- **Application:** the studio interface: exposure sheet, film strip with thumbnails, scene list,
  camera lane, brush, palette, channel, light-table and licence panels, every shortcut with a
  keyboard dialog, IndexedDB autosave and journal recovery, first-run, empty, loading and error
  states, the identity pass and a 380 px layout. 32 unit tests.
- **Site:** product page with the four prices and an M1/milestone split, getting started, manual,
  Harmony/Animate switching, terms and privacy with the ALGD seller block; the studio is mounted at
  `/app/` with its own Content-Security-Policy.
- **Paid tier:** the licence Worker is deployed at
  `https://pegbar-licence.adam-p-gibbons.workers.dev`, the sandbox payment link is wired into the
  product page, and `journeys/licence-proof.mjs` pastes a Worker-minted key into the studio and
  sees Pro unlock with no mark on a full-size export.
- **Library:** 16 brushes, 4 papers, 6 palettes, 3 `.pegbar` templates, all CC0.
- **Journey rig:** `journeys/run.mjs`, `journeys/feel.mjs`, `journeys/licence-proof.mjs`. The rig
  needs no external tool: it reads GIF and zip itself and decodes images in the page.
- **Deployed:** the application at `https://pegbar-app.adam-p-gibbons.workers.dev` is the old spine
  build; M1 deploys with `scripts/deploy-site.sh`.
- **Registered:** `Huckcity/factory`, `Huckcity/lookout`, the board's owner map. The repository is
  `Huckcity/pegbar`, private until M1.

## What the checks say

- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and
  `cargo test --workspace` are green on `main`.
- `node journeys/run.mjs`: seven of eight good; `scans` fails on the import clip.
- `node journeys/feel.mjs`: every budget holds except undo, 96 ms against 60 ms. The studio
  workstream has it as a punch-list item.
- `node library/tools/check.mjs --strict`: 16 brushes, 4 papers, 6 palettes, 3 templates.

## The cold-user pass

A person who had never seen Pegbar made a thirty-second title card, and found what no journey can:
the film strip grows until it breaks the layout because every duplicate appends " copy" and the
names wrap; an export freezes the interface with no progress; nothing shows the frame rate or the
running time; "Held for 1 more frames"; two controls both labelled "Size"; a free-limit message in
jargon, shown twice; no scrollbar on the strip. The studio workstream has the list with the
evidence in `/tmp/cold-user/`. The pass ran against the old deployed build, so the parts the
studio has since fixed (thumbnails, keyboard dialog, first-run, numeric hold) are already done.

## Open work

- **Import clip (files, in flight):** `import_images` stops at the scene length, so a twelve-scan
  zip into a one-frame film keeps one scan. It must extend the scene as part of the import op.
- **Punch list (studio, in flight):** the cold-user findings above and the undo budget.
- **Security review (in flight):** an independent review of `publish/`. The workstream's own review
  was manual because `skill://security-review` is not installed on this workstation.
- **Deferred contract:** a palette per plane (Ink's proposal 2), for the milestone that needs
  piece 12; the likely shape is `Plane.palette: Option<PaletteId>` with `Film.palettes`.
- **M2 items:** paper stock in exports (`RenderOpts.paper` is not composited), dirty-tile stroke
  invalidation, a session setter for the active scene so the engine clock follows a scene switch.
  See `docs/WAVE2.md` for the wave-2 briefs.

## Next three actions

1. Merge the `files` import fix and the `studio` punch list, then run every journey, the feel
   check and the licence proof on `main`.
2. Ship M1 with `docs/RELEASE.md`: build, deploy with `scripts/deploy-site.sh`, prove against the
   deployed URL, make the repository public, tag `v0.1.0`.
3. Start wave 2 (`sound`, `sheet`) from `docs/WAVE2.md`.

## Approvals Adam owes

On the board as `Huckcity/ops#22` (Waiting on Adam, due 5 Dec 2026):

- Domain: `pegbar.app` (unregistered on 4 Dec 2026; `pegbar.studio` and `pegbar.dev` also free).
- Live Stripe objects for Pro (£79 one-off) and Studio (£12 per seat per month) on the ALGD shared
  account, and a live `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. The proof uses ALGD Tests.
- Which owner agent takes Pegbar; until one is chartered its issues go to any agent.
- A refund and revocation policy for the perpetual Pro key: there is no refund handler yet.
