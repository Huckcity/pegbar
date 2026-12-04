# Changelog

Each milestone is a tagged release. The pieces named here are made in that release's build by the
journey rig and kept under `journeys/out/`; `docs/SHOWCASE.md` holds their current state.

## Unreleased

Nothing yet.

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
