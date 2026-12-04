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

## sound

### 1. Peak and RMS in `SoundInfo` — proposed

The engine measures both a loaded sound and a scene mix (after the limiter). The result type is
`crates/sound::Levels`, and `Mixer::sound_levels` and `Mixer::mix_scene_levels` are implemented
and tested. The contract has nowhere to put the numbers, so `SoundInfo` should carry them, and
the trait should expose the mix measurement. `crates/sound` will re-export the core `SoundLevels`
as `Levels` and delete its own copy when this lands.

```rust
// crates/pegbar-core/src/traits.rs
/// Peak and RMS of a block of audio.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundLevels {
    /// Largest absolute sample. A limited mix is at most 1.0.
    pub peak: f32,
    /// Root mean square across every channel.
    pub rms: f32,
}

pub struct SoundInfo {
    // Every existing field is unchanged.
    /// Peak absolute sample of the sound, 0 to 1.
    #[serde(default)]
    pub peak: f32,
    /// RMS of the sound, 0 to 1.
    #[serde(default)]
    pub rms: f32,
}

pub trait SoundEngine: Send {
    // Every existing method is unchanged.
    /// Mix a whole scene and report the peak and RMS of the result, after the limiter.
    fn mix_scene_levels(
        &mut self,
        film: &Film,
        scene: SceneId,
        sample_rate: u32,
    ) -> Result<(AudioBuffer, SoundLevels)>;
}
```

**Why:** the M2 brief asks for the mix's peak and RMS in `SoundInfo`, and mixer caches want the
loaded sound's level for the waveform and meters. Adding fields to `SoundInfo` means every
`SoundInfo` constructor in `crates/files`, `crates/session` and the test doubles must fill the
two new fields; the engine computes them in `load` and `info`. `mix_scene_levels` is already an
inherent method on `sound::Mixer`, so applying this is a move, not new DSP.

### 2. `files` imports MP3 and Ogg through the sound decoder — proposed

`crates/sound::decode_audio` reads MP3 and Ogg Vorbis with Symphonia, refuses WAV with a pointer
to `crates/files`, and refuses non-audio with a clear error; it has tests for both decoders and
for rejection. `crates/files` still sniffs only RIFF/WAVE and always calls `wav::read`, so an MP3
dropped on the film is reported as unknown. Add the sound crate as a dependency and route the
two compressed formats through it.

```toml
# crates/files/Cargo.toml
[dependencies]
pegbar-sound = { path = "../sound" }
```

```rust
// crates/files/src/import.rs, in `sniff`
let mp3 = bytes.starts_with(b"ID3")
    || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0);
} else if bytes.starts_with(b"OggS") || mp3 {
    ImportKind::Audio
}
```

```rust
// crates/files/src/import.rs, in `import_audio`
let pcm = if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
    wav::read(bytes)?
} else {
    sound::decode_audio(bytes)?
};
```

**Why:** piece 25 (work brought in from another product) and the ordinary "drop an MP3 on the
sound track" path go through `Files::import_into`. WAV stays `files`' own reader, as the sound
brief requires; only the compressed formats come from `crates/sound`.

### 3. Session and wasm exposure for playback and recording — proposed

`crates/sound::Playback` is owned (it holds shared `Arc` buffers, not a borrow of `Mixer`), so a
session can keep one between calls. The studio needs these entry points; `Session` is the only
object `crates/pegbar-wasm` exposes.

```rust
impl Session {
    /// (Re)build the chunked playback for a scene. Call after an edit or a seek.
    pub fn start_playback(&mut self, scene: SceneId, sample_rate: u32) -> Result<()>;
    /// The next bounded chunk, or `None` at the end of the scene. Allocates one chunk.
    pub fn playback_chunk(&mut self, frames: usize) -> Result<Option<AudioBuffer>>;
    /// The mix's peak and RMS for the export meter.
    pub fn mix_scene_levels(
        &mut self,
        scene: SceneId,
        sample_rate: u32,
    ) -> Result<(AudioBuffer, sound::Levels)>;
    /// Lip-sync with the pacing and replacement options the studio sets.
    pub fn lip_sync_with(
        &mut self,
        scene: SceneId,
        start_frame: u32,
        text: &str,
        options: &sound::LipSyncOptions,
    ) -> Result<()>;
    /// Recording: the first call consumes the gesture from the Record press. No microphone is
    /// opened by the engine; the browser pushes captured blocks through `push_recording`.
    pub fn start_recording(
        &mut self,
        gesture: sound::UserGesture,
        sample_rate: u32,
        channels: u16,
        start_frame: u32,
        max_seconds: f64,
    ) -> Result<()>;
    pub fn push_recording(&mut self, samples: &[f32]) -> Result<usize>;
    /// Load the capture, put it on the scratch track, and record the single undo op.
    pub fn finish_recording(&mut self) -> Result<(TrackId, ClipId)>;
}
```

**Why:** the browser renders chunks ahead of the playhead and hands them to Web Audio; each
`playback_chunk` call is one allocation and no per-frame allocation. Recording arrives in
callbacks separated from the Record press, so the `Recorder` must live in the session between
them, and the finished take must be one undo step. The studio starts `start_playback` on the
same frame before the first `push_recording`, which is the "film playing underneath" the brief
asks for.

