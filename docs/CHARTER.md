# Charter: Pegbar

A hand-drawn animation studio that runs in a browser tab and as a desktop app, built the way
animators work: a stack of paper on a light table, an exposure sheet for timing, a peg bar for
registration, a rostrum camera for moves.

## The point of view

Animation is paper. The tools are a light table, an exposure sheet, a peg bar and a camera, so the
interface is those four things and not a layer tree, a node graph or a row of keyframe diamonds.

What that means in the product:

- **Sheets, not layers.** A film is a stack of sheets. Each sheet shows one drawing per plane. A
  drawing can be held for as many sheets as you like, which is how timing is done.
- **The light table is the onion skin.** Earlier sheets show through in one tint, later sheets in
  another, and you choose how many and how faint.
- **The exposure sheet is the timeline.** One row per frame, one column per plane, with the
  drawing's number written in the cell, plus cues for dialogue, sound and mouth shapes.
- **The peg bar is registration.** Every sheet is registered to the same pegs, so a drawing that
  slips can be nudged back without moving the others.
- **The camera is a rostrum.** It sits over the paper: it can push in, pan and rotate, and planes
  at different depths move by different amounts.
- **A film is a link.** Anything you make can be published as a page that plays, with the project
  file beside it.

## Who it is for

Indie animators, motion designers, students and teachers, small studios, and people who make short
loops for social feeds. They pay today: Toon Boom Harmony users £207 to £926 a year, Adobe Animate
users about £216 a year, Moho users $399.99 once, DigiCel FlipBook users $99.99 once (sources in
`docs/PICK.md`).

## What it costs

| Tier | Price | What it is |
|---|---|---|
| Free | £0 | Browser app: draw, flip, onion skin, exposure sheet, playback, sound, publish a share link. Export GIF, MP4 and PNG sequence up to 720p with a small Pegbar mark. Unlimited local projects, 100 MB hosted. |
| Pro | £79 one-off | Free without the mark, 1080p and 4K export, sprite sheets, WebM with alpha, APNG, WebP, PSD and OpenRaster in and out, rotoscope, lip-sync, every brush and paper pack, scripting, and the desktop app with an offline licence key. |
| Studio | £12 per seat per month | Pro for every seat, plus a shared library, review links with frame-pinned comments, 8K export, batch rendering and 100 GB per seat. |
| Content packs | £9 to £19 each | Brush packs, paper stocks and sound packs. |

Licensing: Ed25519 offline keys for the desktop app and the CLI, issued by a Cloudflare Worker from
a Stripe webhook; Stripe subscriptions for Studio. Proven in the ALGD Tests sandbox before any live
object exists. Live Stripe objects, the domain and anything that costs money are Adam's approvals.

## Subsystems

Every subsystem is its own crate or package and owns its directory. Nothing outside a subsystem
depends on its concrete types: the contract is the traits in `crates/pegbar-core/src/traits.rs`.

| Subsystem | Directory | What it lets you do | Milestone |
|---|---|---|---|
| paper | `crates/paper` | Draw: brushes with pressure and tilt, a stabiliser, erasers, smudge, selection and transform, undo at pixel level. | M1 |
| sheet | `crates/sheet` | Time it: exposure sheet, holds, slips, new and duplicate drawings, planes, scenes, renumbering, playback clock. | M1 |
| ink | `crates/ink` | Colour it: flood fill that closes gaps in line art, colour flats, palettes, recolour, pencil-to-ink cleanup, paper grain. | M1 (fill and palette), M2 (the rest) |
| files | `crates/files` | Keep it and send it: the `.pegbar` project file, GIF, APNG, WebP, PNG sequence, sprite sheet with atlas, PSD, OpenRaster, MP4, WebM, WAV, and imports of the same. | M1 (GIF, APNG, WebP, PNG sequence, sprite sheet, project file), M2 (video, PSD, ORA, imports) |
| camera | `crates/camera` | Film it: multiplane compositor, camera keys with easing, depth parallax, field guides, frame cache, render pump. | M2 (crude in M1) |
| sound | `crates/sound` | Hear it: tracks and clips, cues on the exposure sheet, waveform peaks, mixing, lip-sync mouth shapes. | M2 (crude in M1) |
| studio | `app/`, `desktop/` | Use it: the light table, tools, exposure sheet, film strip, panels, keyboard, autosave and crash recovery, onboarding, accessibility, and the Tauri desktop shell. | M1 (web), M4 (desktop) |
| library | `library/` | Start from something: brushes, paper stocks, palettes, templates, sample films, sound pack, and the gallery manifest. | M1 (starter set), M3 (templates, packs, gallery) |
| publish | `publish/`, `site/` | Share it and buy it: accounts, sync, share links, player page, gallery, review comments, Stripe checkout, licence keys, product page and docs. | M1 (product page and licence keys), M3 (accounts, sync, gallery, review) |
| script | `crates/script` | Extend it: a scripting API over the film and a plugin manifest. | M4 |

Owned by the orchestrator, not by a workstream: `crates/pegbar-core` (the contract),
`crates/pegbar-wasm` (the browser boundary), `crates/pegbar-cli` (headless render and export),
`journeys/`, `docs/`, `.github/`, and the workspace manifest.

## Milestones

Each milestone is a tagged release with its showcase pieces made in that build, a changelog and an
updated product page. The gate is the showcase: if a piece cannot be made, it is cut or moved here
at the gate rather than shipped as a claim.

### M1 — First film (gate: end of day 1, 4 Dec 2026)

A person opens a URL, draws on a sheet, adds sheets, flips between them with the light table on,
times them on the exposure sheet, plays the film, saves it, reopens it, and exports a GIF. The
brush feels like a pencil. The free tier is real and the Pro licence can be bought in the sandbox
and pasted into the app.

Ships: the web app on a public URL, the product page with the price, the licence Worker, the public
repository, release `v0.1.0`. Showcase pieces 1 to 8.

### M2 — Camera, sound and film

The camera moves over a multiplane stack; sound sits under the frames; films export as MP4 with
sound; line art gets inked and painted; paper drawings and video come in.

Ships: 1080p and 4K export, MP4 and WebM, PSD and OpenRaster, PNG sequence and video import, the
sound subsystem, the full ink and paint set. Release `v0.2.0`. Showcase pieces 9 to 16.

### M3 — Publish and start from something

Templates, sample films, brushes and packs to start from; a film published to a link that plays on
a phone; a gallery of films made in Pegbar; captions beside a film.

Ships: the films Worker with D1 and R2, the player and gallery pages, the template picker, the
brush editor, the first content packs, captions as WebVTT. Release `v0.3.0`. Showcase pieces 17 to
21.

Publishing is link-based: a published film carries a share link and a manage link, and ownership
is the manage key, so there is no sign-in to attack. Accounts and sync were planned here and moved
to M4; `docs/WAVE3.md` says why.

### M4 — Accounts, sync and review

Sign-in with a one-time code by email, project files synced across devices, "my films", and review
comments pinned to a frame.

Ships: accounts and sessions, sync, the review pane, and the gallery's identity. Release
`v0.4.0`. Showcase pieces 22 and 27.

### M5 — Own it

The desktop app with an offline licence key, scripting and plugins, the Studio tier, a page for
people arriving from Toon Boom and Animate, batch rendering from the command line, and proof that
a crash loses nothing.

Ships: Tauri installers for Linux, macOS and Windows, the scripting API, Studio billing, the
switching page, the CLI. Release `v1.0.0`. Showcase pieces 23 to 26.

## How it is built

- **The contract is frozen.** `crates/pegbar-core` holds the document model and every subsystem's
  public API. Only the orchestrator changes it. A workstream that needs a change writes the
  proposal in its row of `docs/WORKSTREAMS.md` and waits.
- **One owner per directory.** A workstream touches its own directory and nothing else.
- **The orchestrator integrates.** It merges each worktree, reruns the tests and the journeys on
  main, and looks at what came out. A feature the journeys do not show did not happen.
- **Proof is use.** There is no judge rig, reference corpus or scoreboard. `journeys/run` drives
  the real application the way a person would and saves what it made; the pieces are looked at.
- **Sound is muted in automated runs.** Anything that makes sound runs with a dummy audio driver or
  renders to a file. Adam is in the room with this desktop.
- **Files from outside are hostile.** Every parser of a file a user can open is fuzzed before a
  public release.
- **Nothing is claimed that has not been seen.** Pages and the README say only what the product has
  been seen to do.

## Feel budgets

Checked in the journeys; a budget that slips is a broken build.

| What a person notices | Budget |
|---|---|
| Cold start to first stroke | 2.5 s or less in Chrome on a 2020 laptop; application and engine 3.5 MB gzipped or less |
| Pen down to pixels | 16 ms or less at 1080p |
| Playback | 24 fps at 1080p with 5 planes, 95% of frames on time or better |
| New sheet, undo step | 50 ms and 30 ms or less |
| Export a 20-second film (480 frames, 3 planes) | GIF in 20 s or less, MP4 in 30 s or less at 1080p |
| Autosave | Full save every 30 s and a journal entry per step; a crash loses at most the stroke in progress |
| Undo depth | 200 steps |
| Sound | No dropouts over a 60-second track during playback |
| Memory | A 3-minute film with 400 drawings at 1080p in 1.5 GB or less |

## Licence

Code: Business Source License 1.1 (source-available; see `LICENSE`). Each version becomes GNU
General Public License 2.0 or later four years after its first public release, which is the earliest
the licence permits. Library assets and the films made for the showcase: CC0, listed in
`NOTICE.md`. The public repository is `Huckcity/pegbar`.
