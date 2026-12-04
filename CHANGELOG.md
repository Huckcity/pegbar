# Changelog

Each milestone is a tagged release. The pieces named here are made in that release's build by the
journey rig and kept under `journeys/out/`; `docs/SHOWCASE.md` holds their current state.

## v0.3.4 — On pegbar.app (4 Dec 2026)

The same studio as `v0.3.3`, at its own address and on sale.

- **Pegbar is at `pegbar.app`**, with the studio at `pegbar.app/app/`. The gallery and share
  links are at `films.pegbar.app` and the licence service at `licence.pegbar.app`. The address
  the site had before redirects, and films shared from the old address still play.
- **Pro is on sale for £9, once.** The button on the prices page is a live Stripe payment link,
  and the key that arrives is signed with a production key. Keys from the sandbox no longer
  unlock the studio.
- **`support@pegbar.app` is read.** Mail to it and to `hello@pegbar.app` is forwarded, and a
  test message is shown as delivered onward.

## v0.3.3 — A painted film plays at speed (4 Dec 2026)

No new pieces. This release goes through what was still weak in `v0.3.2` and fixes it.

- **A finished film plays at its frame rate.** A film with paint on every plane and a moving
  camera showed about one frame in five: a 1080p frame of the library's Evening hills took
  325 ms to render, Kite 135 ms. The compositor now samples a zoom-and-pan camera a row and a
  column at a time straight into the frame, skips whatever sits behind solid paint, draws the
  onion skin in one pass, and uses WebAssembly SIMD in the browser. The same frames take 9 ms,
  and every one of 120 reference frames is the same bytes as before. Stepping a frame of
  Evening hills with the onion skin on went from about 850 ms to about 35 ms in the browser.
  The engine needs Chrome 91, Firefox 89 or Safari 16.4 and later.
- **Playback is rendered at the size the light table shows it**, and the frame it stops on is
  painted again in full. A still frame is still rendered at the film's own size.
- **No more one-pixel gaps under a moving camera.** With a zoom, some frames had a transparent
  column through a plane, which exported as a line. Every tile of a drawing now works out an
  output pixel's place from the pixel itself, so exactly one tile draws it.
- **Exports sit on the paper.** A film was drawn on cream and exported on white. Background in
  the Export menu is now Paper (the light table's colour, the default), White or Transparent,
  and a published film and its poster use the same choice.
- **A film that opens short says so until it is dismissed.** When a file opens with a drawing or
  a sound left out, a notice names it and says to keep the file; it was a status line that the
  next click replaced. A film nearing the 2 GB of drawings that reopens whole gets the same
  notice while there is still room to save and split it.
- **Kite and Paper boat are redrawn**, to the standard of the four newer films: a child flying a
  kite through two figures of eight on a hilltop, and a paper boat crossing a pond at first
  light with a dragonfly that settles on it. Bouncing ball now ends on something: the ball rolls
  into a tower of blocks and the top one falls. Evening hills and Lighthouse lose their sky
  banding, the hills their smudge, and the beam runs out to a point.
- **The feel budgets measure the studio.** New sheet and undo are timed in the page, from the
  click to the frame that shows it (about 10 ms and 20 ms; the rig's own round trips had made
  them read 75 and 57). Two new budgets hold a painted film with a camera move to 40 frames
  shown in two seconds and 80 ms for its slowest frame step.
- **The gallery follows the library.** The seeding script publishes a film again when its file
  or the way a published film looks has changed.

## v0.3.2 — The line follows the pencil (4 Dec 2026)

- **A line shows while it is being drawn.** On a drawing that already had a stroke, a new line
  appeared only when the pointer was released: the light table kept showing the frame it had
  cached before the pointer went down. A stroke in progress now drops that frame on every move.
  The first line on a blank sheet was not affected, which is why the pieces never showed it.
- **Two new feel budgets**: every move of a held pointer must put more ink on the screen, and the
  slowest of them must do it within 50 ms.
- **Pro is £9 once** (it was £79). The site, the share card and the licence Worker's shop front
  say so, and a sandbox purchase at £9 unlocks Pro in the studio.
- **Only what is on sale is offered.** The shop front described Pro as including scripting and a
  desktop app and sold Studio; it now says what Pro does and offers Pro alone. The terms lose
  the desktop application, the Studio subscription and the pack clauses.

## v0.3.1 — A clearer desk (4 Dec 2026)

No new pieces. The same twenty-one are made in this build; what changed is how the studio, the
film pages and the site meet a person who has not seen them before.

- **The studio is rearranged around the paper.** The header is one row, and Export's format, size
  and background are behind its button. The left column is four tabs (Draw, Film, Sound, Library)
  instead of one long scroll. Play, step, new sheet, duplicate, hold, undo and redo sit under the
  paper. The camera lane and the exposure sheet's plane and cue controls fold away until they are
  wanted, and the paper takes the room the window has.
- **The first export works.** A free film's export size starts at the largest one the free tier
  writes, with a new 1280×720 size, and sizes the tier does not write are marked Pro. Before, the
  size started at 1080 and the first export was refused.
- **Space plays** after a button has been clicked with the pointer.
- **A link can start from a template:** `/app/?template=walk-cycle`. On a studio with work on the
  table it opens the Templates dialog with that template chosen, and replaces nothing by itself.
- **The Templates dialog offers to save the open film first.**
- **Export progress and its Cancel hang under the Export button**, where nothing covers them.
- **The error banner's buttons have a focus ring that can be seen** (ink on the red, was 1.25:1).
- **The gallery and the player page look like Pegbar**: the site's paper, type, peg marks, header
  and footer; a film is a sheet pinned on the wall; Open Graph tags and a favicon; unlisted films
  are not indexed.
- **Six finished films in the library and the gallery**, four of them new: a bouncing ball, a walk
  cycle on a windy street, a lighthouse at night and a multiplane evening over the hills.
- **A long film reopens whole.** A saved film used to reopen at most 123 sheets at 1920×1080,
  however little was drawn on them; the rest were left out with a warning in the status line,
  and the next save lost them. Drawings are now budgeted by the memory they hold.
- **The site names the address it is served from** (canonical link, share card, sitemap) and a
  support mailbox that is read, until the product has its own domain.
- **Eight pages for the jobs people search for** (sprite sheets, GIFs, frame-by-frame, rotoscoping,
  storyboards and animatics, stick figures, beginners, Chromebook and Linux), and the switching
  page answers "Adobe Animate alternative".
- **The manual, getting started and the price table describe this release.** They had described
  the first one.
- **For the journeys:** a closed tab, menu or fold stays mounted and names its opener in
  `data-reveal-by`; `app/scripts/reveal.mjs` opens it before acting, the way a person would. The
  contrast audit opens every one of them too.

## v0.3.0 — Publish and start from something (4 Dec 2026)

M3, "Publish and start from something". A film starts from a template, a brush or a pack, and
leaves as a link that plays on a phone or a place in the gallery.

### What a person can make

Five more pieces, made in the real product by the journey rig:

17. A fifteen-second animated logo made from a template, in my own colours.
18. A birthday card made from a template and published as a link that plays on a phone.
19. A four-panel comic strip that animates, published to the gallery.
20. A two-minute explainer with voice-over and captions.
21. A brush pack I made, exported, and opened in another project.

### What is in it

- **Templates.** New film from a template: the library's starter templates plus four new ones (a
  logo sting, a birthday card, a four-panel comic, a two-minute explainer), each with its timing
  and camera already keyed and its construction guides on a reference plane an export never
  contains.
- **The library in the studio.** The sixteen starter brushes, six palettes and four papers are
  reachable for the first time, beside the brushes a person makes.
- **The brush editor and packs.** Every brush parameter with a live preview; a saved brush joins
  the picker; the person's brushes export as a pack, and any pack imports from a file or from the
  library.
- **Sample films.** Two finished films to open and play.
- **Publishing.** A film exports to MP4, WebM or GIF, gets a poster frame and its captions, and
  uploads to the films Worker. The studio shows a share link and a manage link; the manage link's
  key lives in the URL fragment, so it is never sent to the server, and it is the only way to take
  a film down.
- **The player and the gallery.** A share link plays on a 380 px phone with its captions; a film
  that asks to be listed appears in the gallery with its byline.
- **Captions.** The dialogue cues become WebVTT: shown over the light table during playback,
  downloaded beside the film, and sent with a publish so the player page carries them.

### What is not in it yet

Accounts, sync across devices and review comments, which are M4; the desktop application,
scripting and the Studio tier, which are M5. Content packs are free until live Stripe objects
exist. See `docs/CHARTER.md`.

### What was proven for this release

- **The pieces.** `journeys/run.mjs` makes all twenty-one in the real product, against the
  deployed build: 21 good, 0 rough, 0 failed.
- **The feel budgets.** `journeys/feel.mjs` against the deployed build: cold start 1,568 ms over
  the network, pointer down to pixels 15 ms, new sheet 40 ms, undo 38 ms, playback 45 frames in
  two seconds, a 61-frame GIF export in 1.5 s, 949 KB for the application and the engine.
- **The paid tier.** `journeys/licence-proof.mjs` against the deployed build: the studio starts
  on the free tier, the key unlocks Pro, a full-size GIF exports with no mark, and Pro survives a
  reload.
- **The films Worker.** The pieces publish to it, play the share link on a 380 px phone, and take
  the film down from the manage page; 43 tests cover the API, the pages and the manage script.
- **The library on the deployed site.** The pieces open templates, pick palettes and import packs
  against the deployed build, so the studio's own fetch of the library is proven there.
- **A first-time user.** A cold-user pass made a fifteen-second film from a template with a brush
  of its own, a music bed and a caption, published it, watched it on a phone and took it down,
  and reported twenty-one moments of friction. What was fixed and what is written down is in
  `docs/STATUS.md`.

## v0.2.0 — Camera, sound and film (4 Dec 2026)

M2, "Camera, sound and film". The camera moves, sound goes under a film, and a film exports in
the formats a person actually needs.

### What a person can make

Eight more pieces, made in the real product by the journey rig:

9. A thirty-second title sequence with a camera push-in over three planes.
10. A sixty-second short film with a sound track, exported as 1080p MP4.
11. A character saying one line, with the mouth shapes on the exposure sheet.
12. A paper cut-out scene: a background painted once and held, a camera pan across it.
13. A looping hand-drawn pattern that boils, exported at 4K.
14. A rotoscope: a video of a hand traced over twenty-four frames.
15. A film exported as a layered PSD that opens with its planes intact.
16. A 1080p WebM with alpha for a game cutscene.

### What is in it

- **The camera.** Two centre sliders in field pixels, so a pan can be keyed; a scene with no keys
  starts at the middle of the field at 100% rather than on a black corner; and a camera lane that
  interpolates between keys.
- **Sound.** A sound panel with tracks (rename, gain, pan, mute), clips placed at whole frames, a
  waveform drawn from the engine's peaks, and a level check that reports the mix's peak and RMS.
  Playback is scheduled on the audio clock, so the picture and the mix share one time. A Record
  control captures the microphone onto a scratch track as one undo step, and opens it only from
  its own press. MP3, Ogg Vorbis and WAV import through the engine's own sniffing.
- **Lip-sync.** Every dialogue cue can be lip-synced: the line becomes one mouth shape per sound
  the mouth makes, at a pace you choose, and the shapes appear on the exposure sheet's cue column.
- **Export formats.** APNG, animated WebP, a layered PSD, OpenRaster, MP4 with its sound, and WebM
  with alpha, alongside GIF, PNG sequence and sprite sheet. A Double (4K) size the free tier
  refuses and Pro allows. The MP4's sound is AAC where the browser has an AAC encoder and Opus
  where it does not, and the panel says which it chose.
- **Import.** A layered PSD or OpenRaster opens with its planes. A video opens as a reference plane
  to trace over, which shows under the drawing on the light table and is never in an export.
- **The film title and the active scene** are saved with the project and undone in one step.
- **The exposure sheet's timing.** Slip, merge, split and move a run, cut a scene, and a drawing
  numbering scheme that travels with the project file.
- **Contrast.** An audit measures 34 colour pairs at 1280×900 and 380×800 and fails under 4.5:1 for
  text or 3:1 for focus rings. Every pair passes.

### What is not in it yet

Accounts, the gallery, the desktop application and scripting, as the charter's M3 and M4 bring
them. Four gaps a first-time user named are written down in `docs/STATUS.md` rather than fixed
here: splitting a held frame into its own drawing, trimming a clip on the sound timeline, removing
a line's mouth shapes along with the line, and a frame-rate manifest inside a PNG sequence.

### What was proven for this release

- **The pieces.** `journeys/run.mjs` makes all sixteen in the real product, against the deployed
  build: 16 good, 0 rough, 0 failed.
- **The feel budgets.** `journeys/feel.mjs` against the deployed build: cold start 759 ms over the
  network, pointer down to pixels 26 ms, new sheet 54 ms, undo 49 ms, playback 44 frames in two
  seconds, a 61-frame GIF export in 1.4 s, 935 KB for the application and the engine.
- **The paid tier.** `journeys/licence-proof.mjs` against the deployed build: the studio starts
  on the free tier, the key unlocks Pro, a full-size GIF exports with no mark, and Pro survives a
  reload.
- **A first-time user.** A cold-user pass made a ten-second film with a camera move, music, a
  lip-synced line and an export, and reported eighteen moments of friction. What was fixed and
  what is written down is in `docs/STATUS.md`.
- **The deployed site.** Two policy defects that only the deployed build shows, because the local
  server sends no headers: the studio's CSP refused the blob video a reference plane is drawn
  from, and the Worker refused the microphone on the studio's own paths. Both are fixed, and both
  are proven on the deployed build: piece 14 passes there, and a fake-device take lands.
- **The parsers.** The audio decoder's fuzz target found two crashes in Symphonia 0.5.5, both
  fixed by moving to 0.6.1; the target then ran 526,434 executions in three minutes with no crash.
- **The video codecs.** Neither browser on the build machine has an AAC encoder, so the MP4
  carries Opus there; the export panel says which it chose.

## v0.1.0 — First film (4 Dec 2026)

The first release: open a link, draw on a sheet, add sheets, flip between them with the light
table on, time them on the exposure sheet, play the film, save it, reopen it and export it.

### What a person can make

1. A bouncing ball drawn on twos that loops without a seam.
2. A pencil test of a walk cycle: eight drawings, onion skin on, played at 12 frames a second.
3. A coloured three-second looping sticker with a transparent background, exported as a GIF.
4. A hand-lettered title card that writes itself on over two seconds.
5. A six-frame run cycle exported as a sprite sheet with a JSON atlas.
6. A twenty-second film of a figure crossing a hill: saved, closed, reopened, exported as a PNG
   sequence.
7. A pencil test made from scans of paper drawings.
8. A twelve-panel storyboard that plays back as a silent animatic.

### What is in it

- The light table: a drawing field with a peg bar, field guides and the sheets around the one you
  are on showing through in two tints, underneath the drawing.
- The exposure sheet: holds, slips, new and duplicate sheets, delete, renumbering.
- Tools: pencil, eraser and flood fill, with size, colour and channel; undo and redo.
- Export: GIF, PNG sequence, sprite sheet with a JSON atlas, the project file; the free tier
  exports up to 720 lines with a mark.
- The project file: `.pegbar`, opened and saved from the browser.
- The licence: a Pro key bought in the sandbox and pasted into the studio unlocks exports without
  the mark and up to 1080p. The key is checked offline, against a public key in the application.
- The command line: `pegbar new`, `info`, `list`, `validate`, `export`.

### What is not in it yet

The camera's moves, sound, the remaining export formats, accounts, the gallery, the desktop
application and scripting. See `docs/CHARTER.md` for the milestones that bring them.

### What was proven for this release

- **The pieces.** `journeys/run.mjs` makes all eight in the real product, against the deployed
  build: 8 good, 0 rough, 0 failed.
- **The feel budgets.** `journeys/feel.mjs` against the deployed build: cold start 715 ms over the
  network, pointer down to pixels 15 ms, new sheet 55 ms, undo 37 ms, playback 46 frames in two
  seconds, a 61-frame GIF export in 1.4 s, 699 KB for the application and the engine.
- **The paid tier.** `journeys/licence-proof.mjs` pastes a key minted by the deployed licence
  Worker into the studio: the tier changes to Pro, a full-size GIF exports with no mark, and Pro
  survives a reload. The purchase itself was made in the ALGD Tests sandbox, and a refund was
  issued to prove revocation.
- **A first-time user.** A cold-user pass made a thirty-second title card with a camera push-in
  and exported it. What they found is in `docs/SHOWCASE.md`, and all of it is fixed here.
- **The parsers.** Six fuzz targets ran for 666 seconds and 4,125,177 executions with no crash.
- **The paid path.** An independent security review of the licence Worker found two high
  findings, both fixed: the licence is bound to the payer rather than to whoever started the
  checkout, and refunds and disputes revoke it.
