# Status

Resume point. Read `docs/CHARTER.md` and `docs/SHOWCASE.md`, rerun `journeys/run`, then carry on
from the next actions. Do not re-plan from scratch.

## Now

- **Milestone:** M2, "Camera, sound and film", in progress. M1 "First film" is released as
  `v0.1.0`.
- **Phase:** wave 2 has landed and merged: `sound` (bounded playback, recording behind a user
  gesture, MP3 and Ogg import, levels, lip-sync) and `sheet` (slip, merge, split, move, scene cuts,
  sheet validation, drawing numbering). Studio's pass A is merged: APNG, animated WebP, layered
  PSD and OpenRaster in the export select, a Double (4K) size, PSD and ORA import, the two camera
  centre sliders, and a contrast audit that measures 34 colour pairs at both sizes. Studio's pass
  B, the sound interface, is in flight; pass C, video, follows it.
- **Showcase:** pieces 1 to 9, 12 and 13 are `good` in the real product. Pieces 10, 11, 14 and 16
  wait on the interface passes that expose sound and video; 15 is being proven now.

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

## What the checks say, against the current build

The deployed build is `v0.1.0`; everything since is proven locally until M2 is cut.

- `node journeys/run.mjs`: 9 good, 0 rough, 0 failed, of 9, after the engine work of wave 2 and the
  boundary additions, so nothing in the released eight regressed.
- Pieces 12, 13 and 15 pass on their own: the cut-out pan moves the background 412 px across the
  frame; the boil exports 24 PNG frames at 3840×2160 with a Pro key and its loop seam is within
  1.6× the median step; the PSD round trip is in `journeys/pieces/psd.mjs`.
- The rig now launches a browser per piece: `browser: "chrome"` for a piece that needs H.264 or
  AAC, which Playwright's bundled Chromium lacks, and `mic: true` for a piece that records, which
  gets a synthetic microphone. Every launch stays muted.
- Fixtures: `journeys/fixtures/rotoscope.webm` (VP9, 24 frames at 12 fps) for the rotoscope, and
  `journeys/fixtures/bed.mp3` (sixty seconds, mono) for the short's sound track.
- The 4K piece needs a licence: set `PEGBAR_LICENCE_KEY`, or keep the sandbox key at
  `publish/.sandbox/pro.key` (gitignored). Without one the journey proves the free-tier refusal
  and reports the piece as rough.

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
- **Deferred contract:** a palette per plane (Ink's proposal 2), which piece 12 turned out not to
  need; the likely shape is still `Plane.palette: Option<PaletteId>` with `Film.palettes`, and it
  waits for a piece that recolours planes.
- **M2 items:** paper stock in exports (`RenderOpts.paper` is not composited), dirty-tile stroke
  invalidation, a contact-sheet PDF, PSD reading beyond 8-bit RGB, an APNG and WebP importer, a
  browser WebCodecs encoder shim. From the release cold-user pass: a text or lettering tool (a
  title had to be drawn stroke by stroke), inserting a drawing before the current one, and a "New
  film" control. See `docs/WAVE2.md`.
- **Known residual risk:** a refunded or disputed perpetual Pro key keeps verifying offline. The
  Worker revokes in D1 and stops re-issuing; whether Pro keys carry a finite expiry or an online
  check is Adam's decision.

## Next three actions

1. When Studio's pass B lands, review and merge it, then write pieces 10 and 11 and brief pass C
   (video: MP4, WebM with alpha, the video reference import) from `docs/WAVE2.md`.
2. Prove pieces 14 and 16 against pass C, then cut M2: deploy, run every journey against the
   deployed build, write the release notes, tag `v0.2.0` and attach the films.
3. When Adam answers the approvals below, buy the domain, create the live Stripe objects and
   switch the licence Worker to live mode.

## Approvals Adam owes

On the board as `Huckcity/ops#22` (Waiting on Adam, due 5 Dec 2026):

- Domain: `pegbar.app` (unregistered on 4 Dec 2026; `pegbar.studio` and `pegbar.dev` also free).
- Live Stripe objects for Pro (£79 one-off) and Studio (£12 per seat per month) on the ALGD shared
  account, and a live `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. The proof uses ALGD Tests.
- A refund and revocation policy for the perpetual Pro key.
- Which owner agent takes Pegbar; until one is chartered its issues go to any agent.
