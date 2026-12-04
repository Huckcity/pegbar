# Showcase

The definition of done: things a person makes with Pegbar, written the way a person would describe
them. Every piece is made in the real product, in the build of its milestone, and its output is
kept. `journeys/run` drives each one and updates the state column; a piece that used to work and no
longer does is a broken build.

States: `not started`, `rough` (it can be made, and it is not good enough to show), `good` (made in
the released build and worth showing).

| # | Piece | Milestone | Journey | State |
|---|---|---|---|---|
| 1 | A bouncing ball drawn on twos that loops without a seam | M1 | `ball` | good |
| 2 | A pencil test of a walk cycle: eight drawings, onion skin on, played at 12 frames a second | M1 | `walk` | good |
| 3 | A coloured three-second looping sticker with a transparent background, exported as a GIF | M1 | `sticker` | good |
| 4 | A hand-lettered title card that writes itself on over two seconds | M1 | `title` | good |
| 5 | A six-frame run cycle exported as a sprite sheet with a JSON atlas, for a game | M1 | `sprites` | good |
| 6 | A twenty-second film of a figure crossing a hill: saved, closed, reopened, exported as a PNG sequence | M1 | `hill` | good |
| 7 | A pencil test made from scans of paper drawings | M1 | `scans` | good |
| 8 | A twelve-panel storyboard that plays back as a silent animatic | M1 | `animatic` | good |
| 9 | A thirty-second title sequence with a camera push-in over three planes | M2 | `pushin` | good |
| 10 | A sixty-second short film with a sound track, exported as 1080p MP4 | M2 | `short` | good |
| 11 | A character saying one line, with the mouth shapes on the exposure sheet | M2 | `lipsync` | good |
| 12 | A paper cut-out scene: a background painted once and held, a camera pan across it | M2 | `cutout` | good |
| 13 | A looping hand-drawn pattern that boils, exported at 4K | M2 | `boil` | good |
| 14 | A rotoscope: a video of a hand traced over twenty-four frames | M2 | `roto` | good |
| 15 | A film exported as a layered PSD that opens with its planes intact | M2 | `psd` | good |
| 16 | A 1080p WebM with alpha for a game cutscene | M2 | `webm` | good |
| 17 | A fifteen-second animated logo made from a template, in my own colours | M3 | `logo` | not started |
| 18 | A birthday card made from a template and published as a link that plays on a phone | M3 | `card` | not started |
| 19 | A four-panel comic strip that animates, published to the gallery | M3 | `comic` | not started |
| 20 | A two-minute explainer with voice-over and captions | M3 | `explainer` | not started |
| 21 | A brush pack I made, exported, and opened in another project | M3 | `brushpack` | not started |
| 22 | A film reviewed by someone else, with comments pinned to frames | M4 | `review` | not started |
| 23 | A five-minute short assembled from six scenes in the desktop app and rendered in batch | M5 | `desktop` | not started |
| 24 | A script that recolours every drawing in a film and renumbers the exposure sheet | M5 | `script` | not started |
| 25 | A Toon Boom or Animate user's work brought in: layered PSD, PNG sequence and audio rebuilt as a Pegbar film | M5 | `switch` | not started |
| 26 | A film that survives a crash: reopened after a forced quit with nothing lost | M5 | `crash` | not started |
| 27 | A film started on one device and finished on another, with nothing lost | M4 | `sync` | not started |

## What "made" means

A piece is `good` when all of these are true:

1. It was made in the released build by a journey that drives the real interface: pointer events
   for drawing, real key presses for shortcuts, the real export path.
2. Its output exists in `journeys/out/<journey>/` and has been looked at: screenshots of the
   editor at the moment it was made, the exported file, and for anything with sound a rendered
   audio file with its duration, level and spectrogram.
3. It is what the sentence says. A bouncing ball that does not read as a ball is `rough`.
4. A cold user could make it from the one-line brief without being told how.

## Cold-user passes

Before each release a fresh sub-agent gets the released build and one brief from this list, with no
source access and no hints, and reports where it got stuck, what it could not find and what looked
wrong. Those are fixed before the release. A different brief each release.

| Release | Brief | Result |
|---|---|---|
| v0.1.0 | "Make a 30-second title animation" | Made: a 30.0-second GIF title card, 720 frames at 24 fps, with a camera push-in, exported at 960×540 with the free-tier mark (`/tmp/cold-user-release/pegbar-title-30s.gif`). The first minute was clear. Fixed from the pass: the film strip growing until it broke the layout, an export that froze the interface, no frame rate or running time shown, "Held for 1 more frames", two controls labelled "Size", a free-limit message in jargon shown twice, no strip scrollbar, the zoom readout not matching what "Key camera here" stores, the strip not following the playhead, hold's add-versus-set meaning, two ways to export, an unreachable export panel, an uneditable "Untitled", a camera bar that looked clickable, "lines" instead of "pixels high", and onion ghosts drawn through their own frame's camera instead of the working frame's. Not in this milestone: a text tool, insert-a-drawing-before, video export in the interface, a "New film" control. |
