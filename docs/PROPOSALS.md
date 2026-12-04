# Contract proposals

Changes a subsystem needs in `crates/pegbar-core`, `crates/pegbar-wasm` or `crates/session`, with
the signature it needs. The orchestrator applies them; the workstream keeps working underneath.

Each proposal names the crate that asked, what it needs, why, and the exact code.

## ink

### 1. `FillStyle` on `FillOpts` — applied

Applied on `contract/ink` (`ff5397b`) as proposed. `crates/ink` implements it: `Ink::fill` reads
`opts.style` instead of a fixed solid colour.

**Why:** a paint bucket that lays one solid colour cannot make the shading in showcase piece 3 (a
coloured sticker) or the painted background of piece 12 (a paper cut-out scene). The model already
carries textures for brushes (`Brush.texture`), so a texture fill has somewhere to point.

```rust
/// How a fill's colour varies across the region it fills.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FillStyle {
    /// One colour across the whole region.
    #[default]
    Solid,
    /// A linear gradient from the seed point.
    Gradient {
        /// The colour at the far end of the gradient.
        to: Color,
        /// Direction in radians; 0 runs left to right.
        angle: f32,
        /// Distance in pixels over which the gradient reaches `to`.
        extent: f32,
    },
    /// A paper texture multiplied over the fill.
    Texture {
        /// The texture. `TextureId(0)` is the default paper.
        texture: TextureId,
        /// How strongly the texture darkens the fill, 0 to 1.
        strength: f32,
    },
}

pub struct FillOpts {
    // Every existing field is unchanged.
    /// How the fill's colour varies across the region.
    #[serde(default)]
    pub style: FillStyle,
}
```

### 2. A palette per plane — deferred

Deferred by the orchestrator: it changes the document model for pieces 12 and 25, which are later
work, and everything in flight is built against the model as it stands. The orchestrator leans
towards `Plane.palette: Option<PaletteId>` with `Film.palettes: Vec<Palette>`, so a palette is
stored once rather than copied per plane. `crates/ink` holds no palette state of its own; nothing
is implemented ahead of the model.

**Why it is needed:** `Film.palette` is one colour model for the whole film. A cut-out background
painted once and held (piece 12), and a film brought in from another product (piece 25), keep a
character and a background on different palettes in the same scene. The ink crate cannot hold the
maps itself: an undo op is replayed against `Cx`, which owns the `Film` and the rasters but not the
painter, so any palette kept outside the model could not be undone.

### 3. Painting a run (on twos and any other hold) — applied

Applied on `contract/ink` (`ff5397b`). `crates/ink` implements it: `Ink::fill_run` paints every
distinct drawing an exposure run shows and keeps painting when a drawing's hand-drawn difference
puts the seed on a line.

**Why:** `Ink::fill` takes a `RasterTarget` and no `Film`, so it cannot see the exposure sheet and
cannot know that the click belongs to a run of drawings. Painting on twos means one click lands on
every distinct drawing the run shows, so a flat painted at frame 3 is not missing at frame 4.

```rust
/// A run of frames on one plane to paint.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillRun {
    /// The scene.
    pub scene: SceneId,
    /// The plane whose exposure sheet defines the run.
    pub plane: PlaneId,
    /// The first frame of the run.
    pub frame: u32,
    /// How many frames the run covers.
    pub frames: u32,
    /// The channel to paint.
    pub channel: Channel,
}

pub trait Ink: Send {
    /// Fill the same point on every distinct drawing exposed on a plane over a run of frames.
    fn fill_run(
        &mut self,
        film: &Film,
        rasters: &mut dyn RasterStore,
        run: &FillRun,
        at: Point,
        color: Color,
        opts: &FillOpts,
    ) -> Result<Op>;
}
```

### 4. A tolerance for recolouring — applied

Applied on `contract/ink` (`ff5397b`). `crates/ink` implements it: `Ink::recolour_near` takes the
tolerance, and `Ink::recolour` delegates to it at 8 ΔE.

**Why:** `Ink::recolour` had no tolerance, so the engine hard-coded one. Replacing a flat with a
neighbouring palette colour should catch the anti-aliased edge and the colour variants the artist
actually used, and how near is "near" is the artist's call. The comparison is CIE76 ΔE in CIELAB;
the tolerance is in the same 0 to 100 units.

```rust
pub trait Ink: Send {
    /// Replace every colour within `tolerance` ΔE of `from` with `to`.
    fn recolour_near(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        from: Color,
        to: Color,
        tolerance: f32,
        scope: RecolourScope,
    ) -> Result<Op>;
}
```

### 5. Note: `apply_grain` and texture ids

No change needed now. `Ink::apply_grain` takes a `TextureId` but the contract has no texture store,
so the ink crate generates the paper from the id: `TextureId(0)` is the default paper and any other
id is a repeatable variation of it. The library workstream owns scanned stock; when it lands,
either the grain sampling moves behind a texture source or `apply_grain` takes `Option<TextureId>`.
The crate's behaviour is documented at `crates/ink/src/grain.rs`.

## files

### 1. Imports as one undo step — proposed

`crates/files` now returns the one `Op` that reverts an import through
`Files::import_into_with_op`. `crates/session::Session::import_into` should record it, so an
import is undone in one step instead of not being in the history at all.

**Why:** importing a twelve-scan sequence now extends a one-frame scene to twenty-four frames.
Without recording the op, undo cannot put the scene length back or remove the drawings and their
rasters, which is what the scans journey and the editor's undo promise need.

```rust
pub fn import_into(&mut self, bytes: &[u8], opts: &ImportOpts) -> Result<ImportReport> {
    let (report, op) = self.files.import_into_with_op(
        &mut self.film,
        &mut self.rasters,
        &mut self.mixer,
        bytes,
        opts,
    )?;
    self.record(op);
    Ok(report)
}
```

The studio's `importFile` workaround in `app/src/store.ts` (`setSceneLength` then one
`setExposure` per imported drawing) should be removed at the same time: with the engine now
growing the scene, those calls are no-ops, and keeping them adds extra history steps that break
the single undo.

## sheet

### 1. Numbering and retired numbers in the film — proposed

`crates/sheet` keeps the numbering scheme and the set of numbers belonging to removed drawings
in its `Sheet`. That works for one open session, but a new `Sheet` is created when a project is
reopened, so the choice and the bookkeeping do not travel with the `.pegbar` file. Move both into
`FilmSettings`, whose changes already revert through `Op::Settings`:

```rust
/// How drawings are numbered on the exposure sheet.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Numbering {
    /// `1`, `2`, `3`.
    Plain,
    /// `A1`, `A2`, `A3`: the plane's column letter and then the number.
    #[default]
    Lettered,
    /// `001`, `002`, `003`.
    Padded,
}

pub struct FilmSettings {
    // Every existing field is unchanged.
    /// How drawings are numbered when the sheet renumbers them.
    #[serde(default)]
    pub numbering: Numbering,
    /// Numbers of drawings that have been removed while undo can still restore them.
    #[serde(default)]
    pub retired_drawing_names: std::collections::BTreeSet<String>,
}
```

`FilmSettings::new` sets `numbering: Numbering::default()` and an empty set; `numbering` and the
set need `pub use crate::model::Numbering;` in `prelude.rs`.

**Why:** the numbering scheme is part of the document, not of one editing session, and the retired
set is the only way `renumber_drawings` can keep a removed drawing's number free after the drawing
has left `Film.drawings`. `remove_drawing` and `remove_scene` wrap their retirement in an
`Op::Settings` snapshot (before/after the set), so undoing the removal restores both the drawing
and the availability of its number with the same history step.

### 2. The timing operations on `SheetOps` — proposed

The operations are implemented as inherent methods on `Sheet` today, under the frozen trait. The
session and the wasm bridge call subsystems through the traits, so these signatures belong in
`SheetOps`. The two scheme accessors are temporarily named `numbering_scheme` and
`set_numbering_scheme` on the concrete type so these trait names stay free; applying the contract
replaces them.

```rust
pub trait SheetOps {
    // Every existing method is unchanged.

    /// The scheme drawing numbers are written in.
    fn numbering(&self, film: &Film) -> Numbering;
    /// Choose the numbering scheme; returns the op that restores the previous one.
    fn set_numbering(&mut self, film: &mut Film, numbering: Numbering) -> Result<Op>;
    /// Renumber one plane in `numbering`, in exposure order, skipping retired numbers.
    fn renumber_drawings_with(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        numbering: Numbering,
    ) -> Result<Op>;
    /// Slide the run starting at `start` by `by` frames without changing the scene's length.
    fn slip_run(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        by: i32,
    ) -> Result<Op>;
    /// Merge the run starting at `start` with the one after it into one hold.
    fn merge_runs(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
    ) -> Result<Op>;
    /// Split the run starting at `start` at frame `at` into two runs.
    fn split_run(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        at: u32,
    ) -> Result<Op>;
    /// Move the run starting at `start` to another plane.
    fn move_run(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        from: PlaneId,
        start: u32,
        to: PlaneId,
    ) -> Result<Op>;
    /// Cut a scene in two at `at`; returns the new scene and the op that rejoins them.
    fn insert_cut(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        at: u32,
    ) -> Result<(SceneId, Op)>;
    /// Every finding with its drawing attached (see the next proposal).
    fn validate_sheet(&self, film: &Film) -> Vec<crate::model::Issue>;
}
```

**Why:** the sheet is the timing tool, and every one of these edits is one undo step returning one
`Op`. `renumber_drawings` keeps its current meaning (the film's chosen scheme); the explicit
`_with` form lets a script or a menu preview a scheme without changing the document. The studio
already needs `insert_cut` and the run operations for pieces 6, 8 and 11, and none of them may be
reached through a concrete `sheet::Sheet` from another subsystem.

### 3. The drawing on `Issue` — proposed

Validation names the scene, plane, frame and drawing a finding is about. The first three fields
exist; the fourth is folded into `SheetIssue` in `crates/sheet` and into the message of a frozen
`Issue`:

```rust
pub struct Issue {
    // Every existing field is unchanged.
    /// Where: the drawing, when the finding is about one.
    #[serde(default)]
    pub drawing: Option<DrawingId>,
}
```

`Film::validate` fills it for a run that shows a drawing not in the film and for an empty run that
still names one. `#[serde(default)]` keeps every existing project and journal readable. Once this
is applied, `SheetIssue` can be deleted and `Sheet::validate_sheet` returns `Vec<Issue>`.

**Why:** the studio has to select the exact drawing cell a validator is complaining about, and a
message string cannot do that. Keeping `Issue` serialisable is required by the journal, the wasm
bridge and every save round-trip, so this is a field on the existing type, not a parallel type.

## Decisions

The orchestrator applies proposals; this is where each one stands and why.

- **ink 1, 3, 4 — applied.** `FillStyle` on `FillOpts`, `FillRun` with `Ink::fill_run`, and
  `Ink::recolour_near` are on `crates/pegbar-core/src/traits.rs`, wired through `session` and the
  wasm boundary (`fillRun`, `recolourNear`).
- **ink 2 — deferred to the milestone that needs piece 12.** A palette per plane changes the
  document model for a piece that can be made with the film's palette, so it waits. The likely
  shape is `Plane.palette: Option<PaletteId>` with `Film.palettes: Vec<Palette>`.
- **ink 5 — noted.** The texture store arrives with the library's scanned stock.
- **sheet 1, 2, 3 — applied with the sheet interface, not before.** `crates/sheet` has the work
  merged and tested (51 tests, including a 400-step property test), but the numbering scheme and
  the retired numbers live on `Sheet` rather than in `FilmSettings`, the timing operations are
  inherent methods rather than `SheetOps`, and the drawing is folded into `SheetIssue`. No
  showcase piece in M2 depends on any of them, and applying the contract without the session and
  wasm passthroughs would leave the operations just as unreachable. Apply all three in one pass
  together with the passthroughs, when the exposure sheet gains a numbering choice, run timing and
  a scene cut.

**One consequence of a cut, for whoever builds the sheet interface:** `insert_cut` gives the new
scene's planes new ids, so the film's active plane still names the old scene's plane. Switching to
the new scene has to re-pick an active plane, and undoing the cut has to restore the previous one.
