# The Pegbar starter library

What a film starts from: sixteen brushes, four paper stocks, six palettes, seven templates, six
finished sample films and two packs. Every asset here is original and **CC0-1.0**; the tools that
build the generated assets are part of the Pegbar source.

```
manifest.json          what is in the box, and where every file lives
brushes/*.json         Brush JSON, exactly the shape the engine reads
papers/*.png           seamless 512x512 RGBA textures, generated
palettes/*.json        Palette JSON, exactly the shape the engine reads
templates/*.pegbar     real projects, saved by a WasmSession
films/*.pegbar         six finished films, saved the same way
packs/*.zip            the starter and ink-and-paper packs, deterministic zips
tools/make-papers.mjs  rebuilds papers/
tools/make-templates.mjs  rebuilds templates/ through the engine
tools/make-films.mjs   rebuilds films/ through the engine
tools/film-sheets.mjs  renders a contact sheet of each film to out/films/ for looking at
tools/build-packs.mjs  builds packs/ from the source files
tools/check.mjs        loads every asset through the engine and fails on a bad one
tools/check.test.mjs   unit and format tests that need no engine
tools/zip.mjs          a dependency-free deterministic zip writer and reader
tools/png.mjs          a dependency-free PNG writer for the paper generator
tools/engine.mjs       loads app/static/wasm the way the application does
tools/draw.mjs         stroke/line/ellipse helpers over the session API
tools/filmkit.mjs      sessions, reference planes, holds and lettering shared by the builders
tools/filmart.mjs      flat shapes, limbs, hatching and tapered lines for the sample films
```

## The manifest

`library/manifest.json` is the index. It is grouped by kind, and every entry has an `id`, a
`name`, a `licence` and a `path`. Paths are relative to this directory and may not escape it.

```json
{
  "format": 1,
  "name": "Pegbar starter library",
  "version": "1.0.0",
  "licence": "CC0-1.0",
  "brushes": [
    {
      "id": "hard-pencil",
      "name": "Hard pencil",
      "licence": "CC0-1.0",
      "path": "brushes/hard-pencil.json",
      "defaultColor": "#2b2a27",
      "blurb": "A sharp HB: crisp at the point, a little tooth on the edge."
    }
  ],
  "papers": [
    {
      "id": "plain",
      "name": "Studio plain",
      "licence": "CC0-1.0",
      "path": "papers/plain.png",
      "paperId": 1,
      "width": 512,
      "height": 512,
      "tileable": true,
      "baseColor": "#f6f1e6",
      "blurb": "A warm, almost smooth sheet."
    }
  ],
  "palettes": [
    {
      "id": "pencil-test",
      "name": "Pencil test",
      "licence": "CC0-1.0",
      "path": "palettes/pencil-test.json",
      "paletteId": 1,
      "blurb": "Graphite, non-photo blue and a red construction pencil."
    }
  ],
  "templates": [
    {
      "id": "bouncing-ball",
      "name": "Bouncing ball practice sheet",
      "licence": "CC0-1.0",
      "path": "templates/bouncing-ball.pegbar",
      "frames": 24,
      "fps": 12,
      "width": 1920,
      "height": 1080,
      "blurb": "Twelve sheets on twos with a ground line and a bounce path."
    }
  ]
}
```

Rules the validator enforces:

- `format` is `1`; `licence` and every entry's `licence` are `CC0-1.0`.
- Every `id` is a lowercase slug, unique inside its section, and every `path` exists.
- Every entry has the fields its kind needs. Extra fields (`blurb`, `defaultColor`, `baseColor`)
  are for the interface; the engine never reads them.
- There are at least 15 brushes, 4 papers, 5 palettes, 7 templates, 2 films and 2 packs.
- A template, film or pack has no unlicensed or empty blurb; a film's `durationMs` is its frames
  at its frame rate; a pack's manifest entry matches its `pack.json`.

### Brushes

A brush file is a `Brush` object from `crates/pegbar-core/src/model.rs`: `id`, `name`, `shape`,
`tipImage`, `hardness`, `aspect`, `angle`, `size`, `minSize`, `opacity`, `flow`, `spacing`,
`sizeFromPressure`, `opacityFromPressure`, `sizeFromTilt`, `pressureCurve`, `stabiliser`, `jitter`,
`scatter`, `grain`, `texture`, `mode`, `wet`. The numeric `id` is the `BrushId` the application
stores in `FilmSettings.activeBrush`; the manifest's slug is the stable library identity.

`defaultColor` in the manifest is the ink a preset starts with in the interface. It is not part of
the `Brush` object and does not travel in the brush file.

The sixteen presets:

| id | What it is |
|---|---|
| `hard-pencil` | sharp HB, pressure-driven point |
| `soft-pencil` | 4B, soft shoulder, darker when pressed |
| `non-photo-blue` | roughing pencil for the pencil channel |
| `technical-pen` | fixed 0.3 line |
| `brush-pen` | flexible nib, strong taper |
| `charcoal` | broad dry stick, broken edge |
| `chalk` | pale crumbly stick |
| `marker` | broad translucent chisel band |
| `airbrush` | wide, faint cone |
| `watercolour` | loaded mop with an uneven wash |
| `smudge` | soft blender that drags existing pigment |
| `kneaded-eraser` | soft putty eraser |
| `vinyl-eraser` | hard block eraser |
| `pencil-eraser` | small, pressure-sensitive eraser |
| `fine-liner` | 0.1 detail line |
| `dry-brush` | starved bristle brush that skips |

### Papers

A paper is a seamless 512x512 RGBA PNG. `paperId` is the numeric `PaperId` a film stores in
`Film.paper`; the four ids are 1 to 4. `width`, `height`, `tileable` and `baseColor` describe the
texture for the interface.

The generator is deterministic: the same script produces the same bytes. It uses periodic value
noise and rulings that divide 512, so the tile has no visible seam. `node library/tools/make-papers.mjs`
rebuilds all four.

### Palettes

A palette file is a `Palette` object: `id`, `name`, `swatches`, where each swatch is `{name, color}`
and `color` is `{r,g,b,a}`. The numeric `id` must equal the manifest's `paletteId`. The six palettes
are named for the job they do: pencil test, cel paint, storyboard, blueprint, pastel wash and ink
and wash.

### Templates

A template is a real `.pegbar` project, not a hand-written JSON file. `node library/tools/make-templates.mjs`
opens a `WasmSession` from `app/static/wasm`, sets a palette, draws with the library's own brushes
through `strokeBegin` / `strokeExtend` / `strokeEnd`, puts drawings on the exposure sheet with
`setExposure`, sets camera keys, and saves with `session.save()`.

| id | Film |
|---|---|
| `bouncing-ball` | 24 frames at 12 fps; twelve sheets on twos; ground line, dashed bounce path and a ball position on every sheet; the first sheet has a construction ball |
| `walk-cycle` | 16 frames at 12 fps; eight sheets on twos; ground line, centre line, head and hip guides, and a construction figure on W1 |
| `title-card` | 48 frames at 24 fps; a ruled cream card and a hand-lettered PEGBAR that writes itself on over two seconds; a slow push-in |
| `logo-sting` | 360 frames at 24 fps; six blank sheets on sixty-frame holds, a construction guide for the peg bar, pencil and PEGBAR wordmark on a reference plane, and a slow push-in already keyed |
| `birthday-card` | 240 frames at 24 fps in two scenes (cover and inside); blank sheets, with the fold and frame on a reference plane |
| `comic-four-panel` | 144 frames at 24 fps; two blank sheets alternating on twos, a 2x2 panel grid on a reference plane, and camera keys on each quadrant at zoom 2.0 |
| `explainer-two-minute` | 2880 frames at 24 fps; eight blank sheets on six-second holds, a layout reference plane, and ten dialogue cues placed for captions |

The M3 templates are starting points rather than finished artwork. Their drawing planes are blank
and their construction lives on a `reference` plane: the light table shows it, the renderer never
puts it in an export. `check.mjs` proves both halves of that rule for every reference plane. The
manifest's `frames`, `fps`, `width` and `height` are checked against the saved film. Templates
carry the library palette they use and, where there is one, the `paperId` of their stock.

### Films

`films/*.pegbar` holds six finished films, not starting points. All are 1920x1080 at 24 fps:

| Film | Frames | Length | What it shows |
| --- | --- | --- | --- |
| `paper-boat` | 240 | 10 s | a paper boat drifting across a pond on threes, with its reflection, its ripples, a dragonfly that settles on it and a frog on a lily pad, under a camera that follows it |
| `kite` | 192 | 8 s | a child flying a kite through two figures of eight on twos, the tail a beat behind the kite, looping |
| `bouncing-ball` | 114 | 4.75 s | arcs, squash and stretch and a contact shadow, on twos; the ball rolls into a tower of blocks and the top block falls |
| `walk-cycle` | 96 | 4 s | a twelve-drawing walk on twos over a scrolling street, looping |
| `lighthouse` | 192 | 8 s | a turning beam on a screen plane over a night sea, looping |
| `evening-hills` | 240 | 10 s | a multiplane move across eight depths of hills at dusk |

Every plane carries its own drawings and there is no reference plane. Every film paints its own
full-frame background plane, because an export composites on white. `paper-boat`, `kite`,
`lighthouse` and `evening-hills` key the camera, and each of those paints a second whole
background on a plane at another depth: under a moving camera the renderer can leave a seam one
pixel wide in a plane, and the second background keeps the bare field from showing through it.
`bouncing-ball` and `walk-cycle` hold the camera still. A sky that is a gradient is filled and
then given a thin tooth of chalk (`gradedAll` in `make-films.mjs`): a gradient fill is eight bits
deep, and a slow one shows its steps as bands without it.

`node library/tools/make-films.mjs` rebuilds the films through the engine, and
`node library/tools/film-sheets.mjs` renders twelve frames of each to `library/out/films/`
(gitignored) so a change can be looked at. The manifest entry adds `durationMs` to the template
fields.

A saved project reopens at most 256 million pixels of drawings, which is 123 full sheets at
1920x1080; drawings past that are left out with a warning. `make-films.mjs` reopens every film it
writes and stops if the engine reports one.

### Packs

A pack is a zip in the format `docs/WAVE3.md` §3 freezes: `pack.json` at the root with
`format: 1`, the pack's identity and four arrays of relative paths, then one file per brush,
palette, paper and template at the same path the library uses.

```
pack.json
brushes/*.json
palettes/*.json
papers/*.png
templates/*.pegbar
```

`node library/tools/build-packs.mjs` builds both zips from the manifest and the source files. The
writer stores entries with a fixed timestamp and no compression, so two runs produce byte-identical
zips. `starter` carries all sixteen brushes, four papers, six palettes and the three M2 templates;
`ink-and-paper` carries the dip pens, dry brush and mop with laid and toothy stock, the ink and wash
palette and the title card. Both are free (`price: null`) until live Stripe objects exist.

## Building and checking

```sh
./scripts/build-wasm.sh                 # from the repository root
node library/tools/make-papers.mjs      # regenerate papers/
node library/tools/make-templates.mjs   # regenerate templates/
node library/tools/make-films.mjs       # regenerate films/
node library/tools/build-packs.mjs      # regenerate packs/
node library/tools/check.mjs            # load everything through the engine
```

`PEGBAR_WASM_DIR` points the tools at another engine build, so a worktree can check against the
main checkout's `app/static/wasm` without rebuilding (run from the repository root):

```sh
PEGBAR_WASM_DIR=app/static/wasm node library/tools/check.mjs --strict
```

`check.mjs` draws every brush on a scratch sheet over a striped underlay, compares the resulting
change images pairwise, and fails if two presets leave the same line. It imports every paper as a
PNG through the engine's image importer, proves the `paperId` survives save/open, sets every
palette on a session, and opens, validates, renders and re-saves every template and film. It also
opens both packs, proves each brush draws, each palette sets, each paper imports and each template
opens, and refuses an archive whose `pack.json` disagrees with the manifest or whose entries do not
match. Under `--strict` it rebuilds both packs and fails if the zips on disk are stale. The contact
sheet it writes to `library/out/brush-sheet.png` (gitignored) shows the lines side by side.

If the engine build does not implement a brush mode, the preset is reported as deferred rather than
treated as malformed; `node library/tools/check.mjs --strict` makes a deferred mode a failure. The
wave-1 paper engine adds `BrushMode::Smudge`, so `--strict` is the check for the integrated build.

## Showcase pieces

The box gives a person a starting point for:

- **1, the bouncing ball** — the practice sheet has the path, the ground and every ball position.
- **2, the walk cycle** — eight exposed sheets, the ground line and a construction figure.
- **4, the title card** — a finished writing-on title to edit or replace.
- **17, the logo** — `logo-sting` has the construction and the timing; the palette picker recolours it.
- **18, the birthday card** — `birthday-card` opens on two blank scenes with the fold marked.
- **19, the comic** — `comic-four-panel` holds two sheets on twos and pans the camera across a 2x2 grid.
- **20, the explainer** — `explainer-two-minute` carries ten dialogue cues ready to become captions.
- **3, 5, 17, 18 and 19** — a palette and brush set to colour, letter and lay out with.
- **21, the brush pack** — the sixteen presets are the starter pack.
