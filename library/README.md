# The Pegbar starter library

What a film starts from: sixteen brushes, four paper stocks, six palettes and three films. Every
asset here is original and **CC0-1.0**; the tools that build the generated assets are part of the
Pegbar source.

```
manifest.json          what is in the box, and where every file lives
brushes/*.json         Brush JSON, exactly the shape the engine reads
papers/*.png           seamless 512x512 RGBA textures, generated
palettes/*.json        Palette JSON, exactly the shape the engine reads
templates/*.pegbar     real projects, saved by a WasmSession
tools/make-papers.mjs  rebuilds papers/
tools/make-templates.mjs  rebuilds templates/ through the engine
tools/check.mjs        loads every asset through the engine and fails on a bad one
tools/png.mjs          a dependency-free PNG writer for the paper generator
tools/engine.mjs       loads app/static/wasm the way the application does
tools/draw.mjs         stroke/line/ellipse helpers over the session API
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
- Every `id` is a stable slug, unique inside its section, and every `path` exists.
- Every entry has the fields its kind needs. Extra fields (`blurb`, `defaultColor`, `baseColor`)
  are for the interface; the engine never reads them.
- There is at least one asset of each kind, and at least 15 brushes, 4 papers, 5 palettes and
  3 templates.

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

The manifest's `frames`, `fps`, `width` and `height` are checked against the saved film. Templates
carry the library palette they use and, where there is one, the `paperId` of their stock.

## Building and checking

```sh
./scripts/build-wasm.sh                 # from the repository root
node library/tools/make-papers.mjs      # regenerate papers/
node library/tools/make-templates.mjs   # regenerate templates/
node library/tools/check.mjs            # load everything through the engine
```

`check.mjs` draws every brush on a scratch sheet over a striped underlay, compares the resulting
change images pairwise, and fails if two presets leave the same line. It imports every paper as a
PNG through the engine's image importer, proves the `paperId` survives save/open, sets every
palette on a session, and opens, validates, renders and re-saves every template. The contact sheet
it writes to `library/out/brush-sheet.png` (gitignored) shows the lines side by side.

If the engine build does not implement a brush mode, the preset is reported as deferred rather than
treated as malformed; `node library/tools/check.mjs --strict` makes a deferred mode a failure. The
wave-1 paper engine adds `BrushMode::Smudge`, so `--strict` is the check for the integrated build.

## Showcase pieces

The box gives a person a starting point for:

- **1, the bouncing ball** — the practice sheet has the path, the ground and every ball position.
- **2, the walk cycle** — eight exposed sheets, the ground line and a construction figure.
- **4, the title card** — a finished writing-on title to edit or replace.
- **3, 5, 17, 18 and 19** — a palette and brush set to colour, letter and lay out with.
- **21, the brush pack** — the sixteen presets are the starter pack.
