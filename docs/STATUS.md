# Status

Resume point. Read `docs/CHARTER.md` and `docs/SHOWCASE.md`, rerun `journeys/run`, then carry on
from the next actions. Do not re-plan from scratch.

## Now

- **Milestone:** M3, "Publish and start from something", is released as `v0.3.0`; `v0.3.1`
  "A clearer desk" reworked the studio, `v0.3.2` "The line follows the pencil" fixed the live
  stroke, and `v0.3.3` "A painted film plays at speed" is the build that is live. M2 "Camera, sound and film" is `v0.2.0` and M1
  "First film" `v0.1.0`.
- **`v0.3.1` is a polish release with no new pieces.** The studio is laid out around the paper:
  a one-row header with Export behind one button, four tabs on the left (Draw, Film, Sound,
  Library), the transport under the paper, and the camera lane and the exposure sheet's plane
  and cue controls folded until wanted. A closed tab, menu or fold stays mounted, hidden, and
  names its opener in `data-reveal-by`; `app/scripts/reveal.mjs` opens it before a journey acts,
  so a new control behind a tab needs nothing extra in the rig. A free film's export size starts
  at one the free tier writes. `/app/?template=<id>` starts from a template. The film pages
  wear the site's identity, the site has eight pages for the jobs people search for
  (`site/src/jobs.mjs`), and the library has six finished films. `CHANGELOG.md` has the list.
- **Phase:** wave 3 has landed and merged, and the cold-user fixes after it. The films Worker is
  deployed at `https://pegbar-films.adam-p-gibbons.workers.dev` (share links, the player page,
  the gallery, D1 and R2, 59 tests). The library has four new templates, six sample films and two
  packs. The studio starts from something (the library's brushes, palettes and papers; New film
  from a template; the brush editor; pack export and import) and shares (captions as WebVTT;
  publishing with a share link, a manage link, a byline and the gallery). The briefs and the
  frozen contracts are `docs/WAVE3.md`.
- **Plan change:** accounts and sync moved from M3 to M4, and M4's old content became M5. M3
  publishing is link-based: a film carries a share link and a manage link, and ownership is the
  manage key, so there is no sign-in to attack. `docs/WAVE3.md` says why.
- **Showcase:** all twenty-one pieces are `good` in the real product, against the deployed build.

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

The deployed build is `v0.3.3`; these are the numbers the release was cut on, 4 Dec 2026.

- `PEGBAR_URL=<origin>/app/ node journeys/run.mjs`: 21 good, 0 rough, 0 failed.
- `PEGBAR_URL=<origin>/app/ node journeys/feel.mjs`: every budget holds (cold start 1.0 s over
  the network, pointer 15 ms, a held pointer draws on 12 moves of 12 and the slowest takes 20 ms,
  new sheet 9 ms against a budget of 80, undo 17 ms against 60, playback 45 frames in two
  seconds, GIF export 1.7 s, download 966 KB). New sheet and undo are timed in the page, from
  the click to the frame that shows it. The two held-pointer budgets exist because a line that
  only appeared on release passed every other check. Two budgets hold a painted film: the
  library's Evening hills, five planes under a camera move, shows 46 frames in two seconds
  (budget 40) and its slowest frame step with the onion skin on takes 32 ms (budget 80). Before
  `v0.3.3` that film showed about 12 frames and a step took about 850 ms, and no budget saw it,
  because the budgets drew pencil on one plane.
  The first run after the `v0.3.3` deploy, seconds after it, failed the three drawing budgets
  (no pointer event reached the paper; cold start 2.1 s); the next four runs, three slow-network
  probes and the 21 journeys all drew. It did not reproduce and its cause is not known, so a
  feel run that fails the drawing budgets straight after a deploy is worth a screenshot before a
  rerun.
- `cargo run --release -p pegbar-session --example render_bench -- bench library/films/*.pegbar`
  times the light table's render natively: an uncached 1080p frame of any library film takes 2
  to 10 ms, playing or paused. `render_bench compare` checks frames against a saved reference
  set, which is how the compositor's rewrite was shown to give the same bytes.
- `PEGBAR_URL=<origin>/app/ node journeys/licence-proof.mjs publish/.sandbox/pro.key`: the studio
  starts free, the key unlocks Pro, a full-size GIF exports with no mark, and Pro survives a
  reload.
- **The films Worker.** `node --test publish/films/test/*.test.mjs`: 59 pass. The pieces publish
  to the deployed Worker, play the share link on a 380 px phone, and take the film down from the
  manage page. The gallery holds the library's six films, published by `node journeys/seed-gallery.mjs`,
  with their manage links in `publish/.sandbox/gallery-seeds.json` (gitignored). The seed takes
  down a film it no longer lists, or whose poster frame has changed, before it publishes.
- **The deployed site itself.** Piece 14 imports its video there and a fake-device take lands on
  the scratch track. Both were dead on the deployed build until the studio's CSP gained
  `media-src 'self' blob:` and the Worker stopped sending `microphone=()` to `/app/`; the local
  server sends no headers, so only the deployed proof shows it.
- `npm run verify` in `app/`: recovery, full save, shortcuts, panels, contrast (every pair at
  1280×900 and 380×800, with each tab, menu and fold opened in turn, none failing), sound import, waveform, levels, playback, a fake-device
  take, lip-sync, the title and active scene surviving a reload, APNG, WebP, PSD and OpenRaster,
  WebM with alpha, MP4 with H.264 and AAC or Opus, a video on a reference plane kept out of the
  export, the export progress and Cancel, and no horizontal overflow at either size.
- `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings` and
  `cargo test --workspace` are green, and CI is green on `main` (it had been failing on
  `cargo fmt --check` since `v0.3.0`; the first green run is the `v0.3.1` merge).
- `node library/tools/check.mjs --strict`: 16 brushes, 4 papers, 6 palettes, 7 templates, 6 films
  and 2 packs load through the engine. `node library/tools/film-sheets.mjs` renders a contact
  sheet of each film to `library/out/films/` (gitignored); look at them after changing a film.
- `npm test` in `site/`: 26 pass. A deploy without `PEGBAR_DOMAIN` builds the site with the
  workers.dev origin and the ALGD mailbox (`PEGBAR_SITE_URL`, `PEGBAR_SUPPORT`), because
  `pegbar.app` is not registered; the share card image `site/static/og.png` still prints
  `pegbar.app`.
- The audio decoder is fuzzed (`crates/sound/fuzz`, target `audio`). It found two crashes in
  Symphonia 0.5.5: an MP3 whose LAME tag underflows a subtraction in the demuxer, and a 39-byte
  file whose ID3v2 frame header claims 3.9 GB, which the tag reader allocated. Both are fixed in
  Symphonia 0.6.1, which the decoder now uses; the target then ran 526,434 executions in three
  minutes with no crash.
- The rig launches a browser per piece: `browser: "chrome"` for a piece that needs H.264 or AAC,
  which Playwright's bundled Chromium lacks, and `mic: true` for a piece that records, which gets a
  synthetic microphone. Every launch stays muted.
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

The M2 pass made a ten-second film with a camera move, imported music, lip-synced a line and
exported it, and reported eighteen moments of friction. Fixed here:

- **A video export with sound** was the pass's single biggest ask, and pass C delivered it: MP4
  and WebM carry the mix and the frame rate.
- **A reference plane was invisible**, so a video could be imported but not traced.
- **A free-tier video carried no mark.**
- **The error banner pushed the studio down**, so a click meant for the light table landed on the
  canvas as a mark. The banner is an overlay now, and only a trapped engine offers a reload.
- **A blocked microphone** said "Permission denied" beside a reload button. It now says how to
  allow the microphone, and the banner can be dismissed.
- **The cue column was too narrow** and Lip-sync sat on top of the line; the hold preview read as
  the current hold; "At frame 1" looked like an input; the export sizes had no pixel dimensions;
  the quick-add buttons both said "Add 2"; an imported sound landed at the playhead rather than at
  the start of the scene; and an erase reported "Drawn".
- **Lip-sync had no legend.** The cue form now says what the V marks mean and that the mouths are
  drawn by hand.
- **A dot that would not erase** was not reproducible: the engine clears a dot at that place at
  both sizes the pass tried, and the cause was the banner's layout shift above, which moved the
  paper under the pointer. Worth watching in the next cold-user pass.

Written down rather than fixed:

- Drawing on a held frame edits the whole hold; there is no "new drawing here", so a person who
  wants one drawing per mouth shape has to plan the holds first.
- The sound timeline is a flat bar: no trim, zoom or film-end marker, and a clip cannot be dragged
  after it is placed.
- Deleting a dialogue cue leaves the mouth shapes it generated.
- The exposure sheet does not follow the playhead when it is scrolled by hand.
- A PNG sequence carries no frame-rate manifest, so the rate lives only in the studio.
- The light table's ghost of the neighbouring sheets can be mistaken for the current drawing.

The M3 pass made a fifteen-second film from the logo template with a brush of its own, a music
bed and a caption, published it, watched it on a phone and took it down, and reported
twenty-one moments of friction. Fixed here:

- **The manage link managed nothing.** The key lives in the URL fragment, which the server never
  sees, and the player page had no script to act on it. The page now offers Unpublish when the
  fragment carries a key, strips the fragment, and says what happened.
- **The template's guides looked like the film's content**, so the film they published was blank
  paper. A reference plane now reads as guides that do not export, and the template dialog says so.
- **The publish dialog's links could not be read**: the manage link was clipped and the note under
  it cut off.
- **The byline did not match the field**: the author input showed a placeholder while the film
  carried its own author.
- **The free-tier export refusal arrived after two minutes of encoding**; it is refused before any
  work starts now.
- **Unpublish was one misclick from losing a film**; it takes two steps.
- **Trimming frames removed a camera key silently**; the status line says how many went.
- **A negative hold was silently clamped to one frame**; it is refused with a sentence.
- **The brush editor's fields overlapped** at the panel's width.
- **"New film from a template" was below the fold**, under sixteen brushes, six palettes and four
  papers.
- **The captions overlay did not show on the stage** with the switch on and the playhead inside a
  cue.
- **The player's captions were an unstyled browser default.**
- **The wave's panels repainted on every state change**, which slipped two feel budgets; they are
  memoised now.

Written down rather than fixed:

- The template dialog's verb replaces the open film with no offer to save it first.
- New sheet adds a one-frame hold, so a film grows by a frame with every sheet.
- The exposure sheet has no duration column: a hold can be lengthened but not shortened except by
  deleting frames one at a time.
- Space does not play while a button has focus, and there is no transport beside the stage.
- A dialogue cue has no length, so a caption's duration is derived from the next cue.
- A sound clip longer than the film is neither trimmed nor flagged, and the level check has
  nothing to measure.
- The left column is one long scroll from the tools down to the packs.
- The studio keeps a manage link for a film that was taken down from the manage page.

Four defects the passes did not find were found by the release proofs and are fixed:

- **The deployed studio never started.** `_headers` adds the site-wide Content-Security-Policy to
  every path and cannot remove it from one, and a browser enforces every policy it is given, so
  `/app/` lost WebAssembly. The site Worker now replaces the header for the studio's paths.
- **A Pro export never arrived.** The export runs in a worker whose session starts on the free
  tier, so a full-size export was refused there. The studio passes the key to the worker and
  remembers it in the browser.
- **A video could not be imported on the deployed site.** The studio's policy had no `media-src`,
  so it fell back to `default-src 'self'` and refused the blob element a reference plane is drawn
  from. Piece 14 failed on workers.dev while passing locally.
- **The microphone was refused on the deployed site.** The Worker sent
  `Permissions-Policy: microphone=()` on every path, the studio's included, so Record could never
  reach a device. The studio's own paths now allow it and the rest of the site stays shut.

## Open work

- **Released:** `v0.1.0` "First film", `v0.2.0` "Camera, sound and film", `v0.3.0` "Publish and
  start from something" and `v0.3.1` "A clearer desk", at
  `https://github.com/Huckcity/pegbar/releases`, repository public. `v0.3.0` carries the M3
  pieces' films and proof screenshots as assets.
- **What the tiers unlock today:** the whole studio is free; Free exports up to 720 pixels high
  with the mark; Pro (£9 once, set by Adam's "make it really cheap" on 4 Dec 2026) removes the
  mark and exports up to 2160. Nothing reachable is gated behind Studio, so the site shows Studio
  and the paid packs as planned, with no button, and the licence Worker's config carries no
  Studio price, which takes Studio off its shop front and makes its checkout answer 503.
- **Pro keys stay perpetual and offline.** At £9 a refunded key that keeps working costs less
  than an expiry or an online check would cost every paying customer.
- **Owner:** Dex (with Bass Woodshed and DAW X-Ray), from the 07:00 owner round; the charter is
  in `bass-woodshed`, because this repository is public.
- **Known limits of the engine and the film tools:**
  - A film holds up to 2 GiB of drawn tiles and reopens whole. The studio gives a notice at
    three quarters of that, and a film that opens with anything left out says so until the
    notice is dismissed (`app/src/room.ts`). Lifting the limit means reading drawings lazily.
  - A rotated camera is sampled pixel by pixel and is not vectorised; no library film rotates,
    so its speed is not measured. Multiply, screen and overlay planes take a slower path on
    partly transparent pixels.
  - The browser engine uses WebAssembly SIMD (`.cargo/config.toml`), so it needs Chrome 91,
    Firefox 89 or Safari 16.4 and later.
  - While a film plays the light table is rendered at the size it is shown, so the field guides
    are drawn a little heavier than on a still frame.
  - A gradient fill is 8-bit with no dither, so a slow gradient bands; the films add a chalk
    tooth over theirs. `solid()` in `library/tools/filmart.mjs` leaves blobs at acute corners,
    and `taper()` accepts its limits either way round.
  - The sample films were judged from stills and contact sheets (`library/out/films/`), and the
    camera films keep a second opaque backdrop from before the seam was fixed.
- **Deferred contract:** a palette per plane (Ink's proposal 2), which piece 12 turned out not to
  need; the likely shape is still `Plane.palette: Option<PaletteId>` with `Film.palettes`, and it
  waits for a piece that recolours planes.
- **M2 items:** paper stock in exports (`RenderOpts.paper` is not composited), dirty-tile stroke
  invalidation, a contact-sheet PDF, PSD reading beyond 8-bit RGB, an APNG and WebP importer, a
  browser WebCodecs encoder shim. From the release cold-user pass: a text or lettering tool (a
  title had to be drawn stroke by stroke), inserting a drawing before the current one, and a "New
  film" control. See `docs/WAVE2.md`.
- **Written down, not fixed:** the six gaps the M2 cold-user pass named, listed above.
- **Known residual risk:** a refunded or disputed perpetual Pro key keeps verifying offline. The
  Worker revokes in D1 and stops re-issuing; whether Pro keys carry a finite expiry or an online
  check is Adam's decision.

## Next three actions

1. Write the M4 showcase pieces (22, a film reviewed by someone else; 27, a film started on one
   device and finished on another) and the M4 contracts, then dispatch the wave: accounts with a
   one-time code by email (the licence Worker already sends mail through Cloudflare Email Service
   from `pegbar.algd.store`), sessions, project files synced to R2, "my films", and review
   comments pinned to a frame. Release `v0.4.0`.
2. Keep the release train: deploy the films Worker and the site, run every journey and the feel
   budgets against the deployed build, write the release notes, tag, attach the films.
3. Once `pegbar.app` is bought (the one step below that is Adam's), move the site to it and do
   the live Stripe flip in the same pass.

## Approvals Adam owes

On the board as `Huckcity/ops#22`. Adam said on 4 Dec 2026 to use best judgement on the domain,
live Stripe, the key policy, the terms and the owner; the decisions are above. One step is still
his, because the permission check refused it to an agent:

- **Buy `pegbar.app`** (available, 8.20 USD for the first year at Cloudflare Registrar):
  `secrets run CLOUDFLARE_TOKEN=CLOUDFLARE_REGISTRAR_TOKEN -- node bin/factory.mjs buy pegbar.app --yes --max-price 10`
  in a clone of `Huckcity/factory`, or the Cloudflare dashboard.

Then an agent does the rest in one pass:

1. Deploy the site with `PEGBAR_DOMAIN=pegbar.app scripts/deploy-site.sh`; route `support@` to
   `adam@algd.store`; move the films Worker's `PUBLIC_ORIGIN`, `SITE_ORIGIN` and its hard-coded
   CORS origin; add the Search Console property and sitemap; update the estate register and
   Lookout.
2. The live Stripe flip on ALGD shared (`acct_1UKO7rISCz7PyaP9`), per the `stripe-live` skill: a
   Pegbar Pro product, a £9 one-off price and a payment link that returns to
   `/claim#session_id={CHECKOUT_SESSION_ID}`; a live webhook endpoint at `/api/stripe`; a fresh
   production signing key (`LICENCE_PRIVATE_KEY`, with its public half in
   `app/src/licence-key.ts` and the engine, so sandbox keys stop unlocking production);
   `LIVEMODE=true`, the live price and link in `publish/wrangler.jsonc`, and
   `STRIPE_SECRET_KEY` set to the ALGD restricted key. That key reads Checkout Sessions only,
   which is all the claim page and the webhook need; `/api/checkout` then cannot create a
   session, and the shop front already sends buyers to the payment link instead.
3. `proLink` in `site/src/config.mjs` becomes the live link; read the live link, price and
   webhook back (`active`, `livemode: true`, 900 GBP) and check `/api/health`.
