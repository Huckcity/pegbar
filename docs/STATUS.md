# Status

Resume point. Read `docs/CHARTER.md` and `docs/SHOWCASE.md`, rerun `journeys/run`, then carry on
from the next actions. Do not re-plan from scratch.

## Now

- **Milestone:** M1, "First film", 4 Dec 2026.
- **Phase:** wave 1 has landed and M1 is deployed and proven. Merged: `paper`, `camera`, `library`,
  `site`, `ink`, `files`, `studio`, `publish`. Nothing is in flight except the release cold-user
  pass.
- **Showcase:** all eight M1 pieces are `good` in the real product, made against the deployed
  build: 1 ball, 2 walk, 3 sticker, 4 title, 5 sprites, 6 hill, 7 scans, 8 animatic.

## What is live

- **Product page and studio:** `https://pegbar-site.adam-p-gibbons.workers.dev` (the studio at
  `/app/`). Deploy with `scripts/deploy-site.sh`; without `PEGBAR_DOMAIN` it strips the
  custom-domain routes and deploys to workers.dev.
- **Licence Worker:** `https://pegbar-licence.adam-p-gibbons.workers.dev`, sandbox, with the
  payer binding, refund and dispute revocation, claim-URL redaction and proxy hardening from the
  security review deployed.
- **The older `pegbar-app` Worker is superseded**; the estate register and Lookout point at
  `pegbar-site`.

## What the checks say, against the deployed build

- `PEGBAR_URL=<origin>/app/ node journeys/run.mjs`: 8 good, 0 rough, 0 failed.
- `PEGBAR_URL=<origin>/app/ node journeys/feel.mjs`: every budget holds (cold start 715 ms over the
  network, pointer 15 ms, new sheet 55 ms, undo 37 ms, playback 46 frames in two seconds, GIF
  export 1.4 s, download 699 KB).
- `PEGBAR_URL=<origin>/app/ PEGBAR_LICENCE_KEY=… node journeys/licence-proof.mjs`: the studio
  starts free, the key unlocks Pro, a full-size GIF exports with no mark, and Pro survives a
  reload.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and
  `cargo test --workspace` are green, and CI is green on `main`.
- `node library/tools/check.mjs --strict`: 16 brushes, 4 papers, 6 palettes, 3 templates.

## What the cold-user passes found

The first pass, against the pre-release build, made a thirty-second title card and found what no
journey can: the film strip grew until it broke the layout because every duplicate appended
" copy"; an export froze the interface; nothing showed the frame rate or the running time; "Held
for 1 more frames"; two controls both labelled "Size"; a free-limit message in jargon, shown
twice; no scrollbar on the strip. All of it is fixed.

Two defects the passes did not find were found by the release proofs and are fixed:

- **The deployed studio never started.** `_headers` adds the site-wide Content-Security-Policy to
  every path and cannot remove it from one, and a browser enforces every policy it is given, so
  `/app/` lost WebAssembly. The site Worker now replaces the header for the studio's paths.
- **A Pro export never arrived.** The export runs in a worker whose session starts on the free
  tier, so a full-size export was refused there. The studio passes the key to the worker and
  remembers it in the browser.

## Open work

- **Released:** `v0.1.0`, "First film", at
  `https://github.com/Huckcity/pegbar/releases/tag/v0.1.0`, repository public, with the eight
  pieces' films attached as assets. Cut on the build proven above.
- **Deferred contract:** a palette per plane (Ink's proposal 2), for the milestone that needs
  piece 12; the likely shape is `Plane.palette: Option<PaletteId>` with `Film.palettes`.
- **M2 items:** paper stock in exports (`RenderOpts.paper` is not composited), dirty-tile stroke
  invalidation, a session setter for the active scene and for the film title, a contact-sheet PDF,
  PSD reading beyond 8-bit RGB, an APNG and WebP importer, a browser WebCodecs encoder shim. From
  the release cold-user pass: a text or lettering tool (a title had to be drawn stroke by stroke),
  inserting a drawing before the current one, video export in the interface (the engine writes MP4
  and WebM), and a "New film" control. Contrast was designed with the token palette but not
  machine-audited. See `docs/WAVE2.md`.
- **Known residual risk:** a refunded or disputed perpetual Pro key keeps verifying offline. The
  Worker revokes in D1 and stops re-issuing; whether Pro keys carry a finite expiry or an online
  check is Adam's decision.

## Next three actions

1. Start wave 2 (`sound`, `sheet`) from `docs/WAVE2.md`; the worktrees
   `~/unpane/streams/sjg7qk/worktrees/{sound,sheet}` are ready on `wave2/*`.
2. When Adam answers the approvals below, buy the domain, create the live Stripe objects and
   switch the licence Worker to live mode.
3. A contrast audit of the studio, and a text tool for titles.

## Approvals Adam owes

On the board as `Huckcity/ops#22` (Waiting on Adam, due 5 Dec 2026):

- Domain: `pegbar.app` (unregistered on 4 Dec 2026; `pegbar.studio` and `pegbar.dev` also free).
- Live Stripe objects for Pro (£79 one-off) and Studio (£12 per seat per month) on the ALGD shared
  account, and a live `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. The proof uses ALGD Tests.
- A refund and revocation policy for the perpetual Pro key.
- Which owner agent takes Pegbar; until one is chartered its issues go to any agent.
