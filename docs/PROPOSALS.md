# Contract proposals

Changes a subsystem needs in `crates/pegbar-core`, `crates/pegbar-wasm` or `crates/session`, with
the signature it needs. The orchestrator applies them; the workstream keeps working underneath.

Each proposal names the crate that asked, what it needs, why, and the exact code. Where the crate
already carries a working implementation, it is named so the orchestrator can wire it rather than
rewrite it.

## ink

### 1. `FillStyle` on `FillOpts`

**Needs:** a field on `FillOpts` in `crates/pegbar-core/src/traits.rs`.

**Why:** a paint bucket that lays one solid colour cannot make the shading in showcase piece 3 (a
coloured sticker) or the painted background of piece 12 (a paper cut-out scene). The model already
carries textures for brushes (`Brush.texture`), so a texture fill has somewhere to point.

**Code:**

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

`FillStyle` is `Copy`, so `FillOpts` stays `Copy`. `#[serde(default)]` and `Default for FillStyle`
keep every existing project file and every existing call site valid. `Ink::fill` then passes
`&opts.style` to the engine instead of `&FillStyle::Solid`.

**Already implemented:** `ink::FillStyle` (`crates/ink/src/lib.rs`) and
`ink::Painter::fill_styled`, which is `Ink::fill` with the style supplied by the caller. Ten lines
of wiring.

### 2. A palette per plane

**Needs:** a field on `Plane` and a method on `Ink`, in `crates/pegbar-core/src/model.rs` and
`crates/pegbar-core/src/traits.rs`.

**Why:** `Film.palette` is one colour model for the whole film. A cut-out background painted once
and held (piece 12), and a film brought in from another product (piece 25), keep a character and a
background on different palettes in the same scene. The ink crate cannot hold the maps itself: an
undo op is replayed against `Cx`, which owns the `Film` and the rasters but not the painter, so any
palette kept outside the model could not be undone.

**Code:**

```rust
pub struct Plane {
    // Every existing field is unchanged.
    /// The palette this plane paints from, or `None` to use the film's.
    pub palette: Option<Palette>,
}

pub trait Ink: Send {
    // Every existing method is unchanged.
    /// Give one plane its own palette, or `None` to fall back to the film's.
    fn set_plane_palette(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        palette: Option<Palette>,
    ) -> Result<Op>;
}
```

`Op::Plane { scene, before, after }` already stores the whole plane on both sides, so the undo op
exists and no new variant is needed. `Film.palette` stays the film's palette and the default for
planes without one. If the orchestrator would rather keep a palette library than a copy per plane,
`Plane.palette: Option<PaletteId>` plus `Film.palettes: Vec<Palette>` is the other shape; the ink
crate does not depend on which, but it does need to reach the palette from the plane.

### 3. Painting a run (on twos and any other hold)

**Needs:** a method on `Ink`, in `crates/pegbar-core/src/traits.rs`.

**Why:** `Ink::fill` takes a `RasterTarget` and no `Film`, so it cannot see the exposure sheet and
cannot know that the click belongs to a run of drawings. Painting on twos means one click lands on
every distinct drawing the run shows, so a flat painted at frame 3 is not missing at frame 4. The
same call paints a scene's drawings across a hold of any length.

**Code:**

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
    // Every existing method is unchanged.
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

**Already implemented:** `ink::FillRun` and `ink::Painter::fill_run` with this signature.

### 4. A tolerance for recolouring

**Needs:** a method on `Ink`, in `crates/pegbar-core/src/traits.rs`.

**Why:** `Ink::recolour` has no tolerance, so the engine hard-codes one. Replacing a flat with a
neighbouring palette colour should catch the anti-aliased edge and the colour variants the artist
actually used, and how near is "near" is the artist's call. The comparison is now CIE76 ΔE in
CIELAB; the tolerance is in the same 0 to 100 units.

**Code:**

```rust
pub trait Ink: Send {
    // Every existing method is unchanged.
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

`Ink::recolour` stays as it is and calls this with a default tolerance of 8 ΔE, so no existing
caller breaks. Changing `recolour`'s own signature to take a `RecolourOpts` struct would break
`crates/session` and `crates/pegbar-wasm`, which the orchestrator owns; this proposal does not ask
for that.

**Already implemented:** `ink::Painter::recolour_near`.

### 5. Note: `apply_grain` and texture ids

No change needed now. `Ink::apply_grain` takes a `TextureId` but the contract has no texture store,
so the ink crate generates the paper from the id: `TextureId(0)` is the default paper and any other
id is a repeatable variation of it. The library workstream will own scanned stock; when it lands,
either the grain sampling moves behind a texture source or `apply_grain` takes
`Option<TextureId>`. The crate's behaviour is documented at `crates/ink/src/grain.rs`.
