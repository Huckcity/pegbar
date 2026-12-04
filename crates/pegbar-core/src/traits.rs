//! The frozen public API of every subsystem.
//!
//! Each trait here is implemented by exactly one crate, and that crate owns the directory named
//! after it. Nothing outside a subsystem's crate may depend on its concrete types: everything
//! else goes through these traits, so a subsystem can be rewritten without touching its
//! neighbours. A workstream that needs a change here proposes it and waits for the orchestrator.
//!
//! | Trait | Implemented by | What it owns |
//! |---|---|---|
//! | [`RasterStore`], [`Raster`], [`BrushEngine`], [`SelectionTool`] | `crates/paper` | pixels, brushes, selection |
//! | [`SheetOps`] | `crates/sheet` | timing, structure, playback |
//! | [`Compositor`], [`CameraOps`] | `crates/camera` | camera, multiplane compositing |
//! | [`Ink`] | `crates/ink` | fill, colour, line cleanup |
//! | [`SoundEngine`] | `crates/sound` | audio mixing, cues, lip-sync |
//! | [`Exporter`], [`Importer`], [`ProjectIo`], [`VideoEncoder`] | `crates/files` | files in and out |
//! | [`ScriptHost`] | `crates/script` | scripting and plugins |

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::geom::{Anchor, Color, Point, Rect, Size, Transform};
use crate::ids::{
    ClipId, CueId, DrawingId, PlaneId, SceneId, SoundId, StrokeId, TextureId, TrackId,
};
use crate::model::{
    Brush, Channel, ChannelSet, Cue, Ease, Film, Fps, OnionSkin, Palette, PlaneKind, Sample,
    SoundClip, Viseme,
};
use crate::ops::Op;

// ---------------------------------------------------------------------------------------------
// paper
// ---------------------------------------------------------------------------------------------

/// One channel of one drawing: premultiplied RGBA8 pixels, row-major, tight rows. Every rectangle
/// passed to [`Raster::read_rect`] and [`Raster::write_rect`] must lie inside the canvas.
pub trait Raster: Send {
    /// Canvas size in pixels.
    fn size(&self) -> Size;
    /// Copy `rect` into `out`, which must be exactly `rect.w * rect.h * 4` bytes.
    fn read_rect(&self, rect: Rect, out: &mut [u8]) -> Result<()>;
    /// Copy `src` into `rect`, which must be exactly `rect.w * rect.h * 4` bytes.
    fn write_rect(&mut self, rect: Rect, src: &[u8]) -> Result<()>;
    /// Rectangles changed since the last call to [`Raster::take_dirty`].
    fn dirty(&self) -> &[Rect];
    /// Take and clear the dirty rectangles.
    fn take_dirty(&mut self) -> Vec<Rect>;
    /// Make every pixel transparent.
    fn clear(&mut self);
    /// True when every pixel is transparent.
    fn is_blank(&self) -> bool;
    /// Bytes of memory this raster uses, for the memory budget.
    fn memory_bytes(&self) -> usize;
}

/// Every drawing's pixels, addressed by drawing and channel.
pub trait RasterStore: Send {
    /// Create an empty raster.
    fn create(&mut self, drawing: DrawingId, channel: Channel, size: Size) -> Result<()>;
    /// Remove a raster and its memory.
    fn remove(&mut self, drawing: DrawingId, channel: Channel) -> Result<()>;
    /// Resize a raster, keeping what fits, anchored by `anchor`.
    fn resize(
        &mut self,
        drawing: DrawingId,
        channel: Channel,
        size: Size,
        anchor: Anchor,
    ) -> Result<()>;
    /// Copy one channel from one drawing to another. The target must not exist yet.
    fn clone_channel(&mut self, from: DrawingId, to: DrawingId, channel: Channel) -> Result<()>;
    /// True when this drawing and channel exist.
    fn contains(&self, drawing: DrawingId, channel: Channel) -> bool;
    /// The size of a raster, if it exists.
    fn size(&self, drawing: DrawingId, channel: Channel) -> Option<Size>;
    /// Borrow a raster.
    fn raster(&self, drawing: DrawingId, channel: Channel) -> Option<&dyn Raster>;
    /// Borrow a raster mutably.
    fn raster_mut(&mut self, drawing: DrawingId, channel: Channel) -> Option<&mut dyn Raster>;
    /// Every drawing id with at least one raster.
    fn drawing_ids(&self) -> Vec<DrawingId>;
    /// Bytes of memory the whole store uses.
    fn memory_bytes(&self) -> usize;
}

/// Where a stroke or a fill goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RasterTarget {
    /// The drawing.
    pub drawing: DrawingId,
    /// The channel inside it.
    pub channel: Channel,
}

/// Lays brush strokes into a raster.
pub trait BrushEngine: Send {
    /// Start a stroke with `color` in hand. The first sample is drawn immediately.
    fn begin(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        brush: &Brush,
        color: Color,
        first: &Sample,
    ) -> Result<StrokeId>;
    /// Add a sample to a stroke in progress.
    fn extend(
        &mut self,
        rasters: &mut dyn RasterStore,
        stroke: StrokeId,
        sample: &Sample,
    ) -> Result<()>;
    /// Finish a stroke and return the op that reverts it.
    fn finish(&mut self, rasters: &mut dyn RasterStore, stroke: StrokeId) -> Result<Op>;
    /// Abandon a stroke in progress, restoring the raster.
    fn cancel(&mut self, rasters: &mut dyn RasterStore, stroke: StrokeId) -> Result<()>;
    /// The stroke in progress, if any.
    fn active(&self) -> Option<StrokeId>;
    /// A `size` by `size` premultiplied RGBA preview of the tip at full pressure.
    fn tip_preview(&self, brush: &Brush, size: u32) -> Result<Vec<u8>>;
}

/// How a selection combines with what is already selected.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SelectMode {
    /// Replace the selection.
    Replace,
    /// Add to the selection.
    Add,
    /// Remove from the selection.
    Subtract,
}

/// The shape of a selection.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SelectionShape {
    /// A rectangle in film pixels.
    Rect(Rect),
    /// An ellipse inside a rectangle.
    Ellipse(Rect),
    /// A freehand polygon in film pixels.
    Polygon(Vec<Point>),
}

/// Lifts pixels out of a raster so they can be moved and transformed, then puts them back.
pub trait SelectionTool: Send {
    /// Lift the pixels inside `shape` into a floating selection. Returns the op that reverts it.
    fn select(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        shape: SelectionShape,
        mode: SelectMode,
    ) -> Result<Op>;
    /// Move the floating selection.
    fn move_selection(&mut self, dx: f32, dy: f32) -> Result<()>;
    /// Transform the floating selection about its centre.
    fn transform_selection(&mut self, transform: Transform) -> Result<()>;
    /// The floating selection's bounds in film pixels, if there is one.
    fn selection_bounds(&self) -> Option<Rect>;
    /// Stamp the floating selection back down. Returns the op that reverts it.
    fn commit(&mut self, rasters: &mut dyn RasterStore, target: RasterTarget) -> Result<Op>;
    /// Drop the floating selection without stamping it. Returns the op that reverts it.
    fn discard(&mut self, rasters: &mut dyn RasterStore, target: RasterTarget) -> Result<Op>;
}

// ---------------------------------------------------------------------------------------------
// sheet
// ---------------------------------------------------------------------------------------------

/// Timing and structure: everything that changes the exposure sheet, the planes, the scenes or
/// the drawing index. Every method applies its change and returns the op that reverts it.
pub trait SheetOps {
    /// Create a blank drawing of the field's size, add it to the film, and give it an empty
    /// raster on the film's active channel so it can be drawn on straight away.
    fn new_drawing(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        name: Option<String>,
    ) -> Result<(DrawingId, Op)>;
    /// Create a channel's raster on a drawing if it does not exist yet. Returns an empty
    /// compound op when the channel already exists.
    fn ensure_channel(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        drawing: DrawingId,
        channel: Channel,
    ) -> Result<Op>;
    /// Copy a drawing, pixels included.
    fn duplicate_drawing(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        drawing: DrawingId,
    ) -> Result<(DrawingId, Op)>;
    /// Remove a drawing and every exposure that shows it.
    fn remove_drawing(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        drawing: DrawingId,
    ) -> Result<Op>;
    /// Rename a drawing.
    fn rename_drawing(&mut self, film: &mut Film, drawing: DrawingId, name: String) -> Result<Op>;
    /// Show `drawing` on `len` frames of a plane from `start`, replacing what was there.
    fn set_exposure(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        len: u32,
        drawing: Option<DrawingId>,
    ) -> Result<Op>;
    /// Insert `len` frames at `start` on every plane of a scene, showing `drawing` on `plane`.
    fn insert_frames(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        len: u32,
        drawing: Option<DrawingId>,
    ) -> Result<Op>;
    /// Remove `len` frames at `start` from every plane of a scene.
    fn remove_frames(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        start: u32,
        len: u32,
    ) -> Result<Op>;
    /// Change a scene's length, keeping every plane covering it.
    fn set_scene_length(&mut self, film: &mut Film, scene: SceneId, length: u32) -> Result<Op>;
    /// Slide a plane's exposures by `by` frames, wrapping nothing: frames fall off the ends.
    fn slip_plane(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        by: i32,
    ) -> Result<Op>;
    /// Add a plane of `kind` to a scene at `index` (or on top when `index` is `None`).
    fn add_plane(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        name: String,
        kind: PlaneKind,
        index: Option<usize>,
    ) -> Result<(PlaneId, Op)>;
    /// Remove a plane and its exposures.
    fn remove_plane(&mut self, film: &mut Film, scene: SceneId, plane: PlaneId) -> Result<Op>;
    /// Move a plane to a new index in the stack.
    fn move_plane(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        index: usize,
    ) -> Result<Op>;
    /// Change a plane's name, depth, opacity, visibility, lock, blend or offset.
    fn set_plane(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        change: PlaneChange,
    ) -> Result<Op>;
    /// Add a scene after `after` (or at the end when `after` is `None`).
    fn add_scene(
        &mut self,
        film: &mut Film,
        name: String,
        length: u32,
        after: Option<SceneId>,
    ) -> Result<(SceneId, Op)>;
    /// Remove a scene and the drawings only it used.
    fn remove_scene(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        scene: SceneId,
    ) -> Result<Op>;
    /// Move a scene to a new index.
    fn move_scene(&mut self, film: &mut Film, scene: SceneId, index: usize) -> Result<Op>;
    /// Rename a scene.
    fn rename_scene(&mut self, film: &mut Film, scene: SceneId, name: String) -> Result<Op>;
    /// Renumber a scene's drawings in exposure order, as `A1`, `A2`, …
    fn renumber_drawings(&mut self, film: &mut Film, scene: SceneId, plane: PlaneId) -> Result<Op>;
    /// The drawing shown on a frame of a plane.
    fn drawing_at(
        &self,
        film: &Film,
        scene: SceneId,
        plane: PlaneId,
        frame: u32,
    ) -> Option<DrawingId>;
    /// The exposure runs of a plane.
    fn exposures(&self, film: &Film, scene: SceneId, plane: PlaneId) -> Vec<ExposureView>;
    /// Check the film's structure and return what is wrong.
    fn validate(&self, film: &Film) -> Vec<crate::model::Issue>;
}

/// A change to a plane's properties. `None` leaves a property alone.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaneChange {
    /// New name.
    pub name: Option<String>,
    /// New multiplane depth.
    pub depth: Option<f32>,
    /// New opacity.
    pub opacity: Option<f32>,
    /// New visibility.
    pub visible: Option<bool>,
    /// New lock state.
    pub locked: Option<bool>,
    /// New blend mode.
    pub blend: Option<crate::model::Blend>,
    /// New offset from the peg registration.
    pub offset: Option<Point>,
}

/// One run on a plane, as the exposure sheet shows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExposureView {
    /// First frame.
    pub start: u32,
    /// Number of frames.
    pub len: u32,
    /// The drawing shown, if any.
    pub drawing: Option<DrawingId>,
}

// ---------------------------------------------------------------------------------------------
// camera
// ---------------------------------------------------------------------------------------------

/// One composited frame: premultiplied RGBA8, row-major, tight rows.
#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// `width * height * 4` bytes.
    pub rgba: Vec<u8>,
}

impl Frame {
    /// A transparent frame of `width` by `height`.
    pub fn new(width: u32, height: u32) -> Self {
        Frame {
            width,
            height,
            rgba: vec![0; width as usize * height as usize * 4],
        }
    }

    /// The frame's size.
    pub fn size(&self) -> Size {
        Size::new(self.width, self.height)
    }

    /// True when every pixel is transparent.
    pub fn is_blank(&self) -> bool {
        self.rgba.chunks_exact(4).all(|p| p[3] == 0)
    }
}

/// What to render and how.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderOpts {
    /// Output width in pixels.
    pub width: u32,
    /// Output height in pixels.
    pub height: u32,
    /// Colour behind the planes. `None` leaves the frame transparent.
    pub background: Option<Color>,
    /// Whether the paper stock is drawn under the planes.
    pub paper: bool,
    /// The onion skin, for the editor only.
    pub onion: Option<OnionSkin>,
    /// Which channels of each drawing to include.
    pub channels: ChannelSet,
    /// Whether reference planes are rendered.
    pub reference: bool,
    /// Whether editor overlays (field guide, safe areas) are drawn.
    pub guides: bool,
    /// Whether the peg bar is drawn.
    pub pegbar: bool,
    /// Render only this plane.
    pub only_plane: Option<PlaneId>,
}

impl RenderOpts {
    /// Options for an export: no overlays, no onion skin, every channel, no reference planes.
    pub fn export(width: u32, height: u32) -> Self {
        RenderOpts {
            width,
            height,
            background: None,
            paper: false,
            onion: None,
            channels: ChannelSet {
                pencil: true,
                ink: true,
                paint: true,
            },
            reference: false,
            guides: false,
            pegbar: false,
            only_plane: None,
        }
    }

    /// Options for the editor: overlays and the peg bar on.
    pub fn editor(width: u32, height: u32) -> Self {
        RenderOpts {
            guides: true,
            pegbar: true,
            ..RenderOpts::export(width, height)
        }
    }
}

/// What a compositor's cache holds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    /// Cached frames.
    pub frames: usize,
    /// Bytes the cache uses.
    pub bytes: usize,
    /// Frames served from the cache since the last reset.
    pub hits: u64,
    /// Frames rendered since the last reset.
    pub misses: u64,
}

/// What to drop from a compositor's cache.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Invalidate {
    /// Everything.
    All,
    /// One drawing changed.
    Drawing(DrawingId),
    /// A scene's structure or timing changed.
    Scene(SceneId),
    /// A scene's camera changed.
    Camera(SceneId),
    /// One frame changed.
    Frame(SceneId, u32),
}

/// Receives frames in order during a render.
pub trait FrameSink {
    /// Accept frame `index` of the render.
    fn frame(&mut self, index: u32, frame: &Frame) -> Result<()>;
}

/// Flattens a scene's planes through the camera into frames.
pub trait Compositor: Send {
    /// Render one frame of a scene into a new buffer.
    fn render(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scene: SceneId,
        frame: u32,
        opts: &RenderOpts,
    ) -> Result<Frame>;
    /// Render one frame into an existing buffer, reusing its allocation.
    fn render_into(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scene: SceneId,
        frame: u32,
        opts: &RenderOpts,
        out: &mut Frame,
    ) -> Result<()>;
    /// Render every frame of the film, or of `scenes` when given, in order.
    fn render_all(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scenes: Option<&[SceneId]>,
        opts: &RenderOpts,
        sink: &mut dyn FrameSink,
    ) -> Result<RenderReport>;
    /// Drop cached frames.
    fn invalidate(&mut self, what: &Invalidate);
    /// What the cache holds.
    fn cache_stats(&self) -> CacheStats;
}

/// What a render produced.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderReport {
    /// Frames rendered.
    pub frames: u32,
    /// Frames served from the cache.
    pub cached: u32,
    /// Bytes of output produced.
    pub bytes: u64,
}

/// Reads and edits a scene's camera track.
pub trait CameraOps {
    /// The camera on a frame.
    fn pose_at(&self, film: &Film, scene: SceneId, frame: u32) -> Result<crate::model::CameraPose>;
    /// The transform from a plane's drawing pixels to output pixels on a frame, including the
    /// multiplane depth.
    fn plane_transform(
        &self,
        film: &Film,
        scene: SceneId,
        plane: PlaneId,
        frame: u32,
        out_size: Size,
    ) -> Result<Transform>;
    /// Add or replace a key.
    fn set_key(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        key: crate::model::CameraKey,
    ) -> Result<Op>;
    /// Remove a key. The last key cannot be removed.
    fn remove_key(&mut self, film: &mut Film, scene: SceneId, frame: u32) -> Result<Op>;
    /// Change how the camera travels into a key.
    fn set_ease(&mut self, film: &mut Film, scene: SceneId, frame: u32, ease: Ease) -> Result<Op>;
    /// Change the guides.
    fn set_guides(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        fields: u8,
        safe_action: f32,
        safe_title: f32,
        show: bool,
    ) -> Result<Op>;
}

// ---------------------------------------------------------------------------------------------
// ink
// ---------------------------------------------------------------------------------------------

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

/// How a fill spreads.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillOpts {
    /// How far a pixel may differ from the seed and still be filled, 0 to 255.
    pub tolerance: u8,
    /// How many pixels of gap in the line art to close before filling, 0 for none.
    pub gap_close: u32,
    /// Fill every similar region, not only the one under the pointer.
    pub contiguous: bool,
    /// Read the seed from every channel, not only the target.
    pub sample_all_channels: bool,
    /// Feather the fill's edge by this many pixels.
    pub feather: f32,
    /// Fill opacity, 0 to 1.
    pub opacity: f32,
    /// How the fill's colour varies across the region.
    #[serde(default)]
    pub style: FillStyle,
}

impl Default for FillOpts {
    fn default() -> Self {
        FillOpts {
            tolerance: 24,
            gap_close: 2,
            contiguous: true,
            sample_all_channels: true,
            feather: 0.0,
            opacity: 1.0,
            style: FillStyle::Solid,
        }
    }
}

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

/// Which drawings a recolour touches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RecolourScope {
    /// One drawing, one channel.
    Channel(DrawingId, Channel),
    /// Every drawing on a plane of a scene.
    Plane(SceneId, PlaneId),
    /// Every drawing in a scene.
    Scene(SceneId),
    /// Every drawing in the film.
    Film,
}

/// How pencil lines become ink lines.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanOpts {
    /// Alpha below this becomes transparent, 0 to 255.
    pub threshold: u8,
    /// How much to smooth the line, 0 to 1.
    pub smooth: f32,
    /// How much to thicken the line, in pixels.
    pub dilate: f32,
    /// The ink colour.
    pub color: Color,
}

/// Ink and paint: filling, colour, line cleanup, grain.
pub trait Ink: Send {
    /// Flood a region with a colour. Returns the op that reverts it.
    fn fill(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        at: Point,
        color: Color,
        opts: &FillOpts,
    ) -> Result<Op>;
    /// Fill the same point on every distinct drawing exposed on a plane over a run of frames.
    /// Returns the op that reverts it.
    fn fill_run(
        &mut self,
        film: &Film,
        rasters: &mut dyn RasterStore,
        run: &FillRun,
        at: Point,
        color: Color,
        opts: &FillOpts,
    ) -> Result<Op>;
    /// Replace one colour with another across a scope. Returns the op that reverts it.
    fn recolour(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        from: Color,
        to: Color,
        scope: RecolourScope,
    ) -> Result<Op>;
    /// Replace every colour within `tolerance` ΔE of `from` with `to`. Returns the op that
    /// reverts it.
    fn recolour_near(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        from: Color,
        to: Color,
        tolerance: f32,
        scope: RecolourScope,
    ) -> Result<Op>;
    /// Turn a pencil channel into a clean ink line in place. Returns the op that reverts it.
    fn clean_lines(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        opts: &CleanOpts,
    ) -> Result<Op>;
    /// Multiply a texture over a channel. Returns the op that reverts it.
    fn apply_grain(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        texture: crate::ids::TextureId,
        strength: f32,
    ) -> Result<Op>;
    /// Replace the film's palette. Returns the op that reverts it.
    fn set_palette(&mut self, film: &mut Film, palette: Palette) -> Result<Op>;
    /// Add a swatch. Returns the op that reverts it.
    fn add_swatch(&mut self, film: &mut Film, name: String, color: Color) -> Result<Op>;
    /// Remove a swatch by index. Returns the op that reverts it.
    fn remove_swatch(&mut self, film: &mut Film, index: usize) -> Result<Op>;
    /// The colour under a point, read across the channels of a drawing.
    fn pick(&self, rasters: &dyn RasterStore, drawing: DrawingId, at: Point) -> Result<Color>;
}

// ---------------------------------------------------------------------------------------------
// sound
// ---------------------------------------------------------------------------------------------

/// Decoded audio: interleaved `f32` samples in -1..=1.
#[derive(Clone, Debug, PartialEq)]
pub struct AudioBuffer {
    /// Samples per second.
    pub sample_rate: u32,
    /// Channel count.
    pub channels: u16,
    /// Interleaved samples.
    pub data: Vec<f32>,
}

impl AudioBuffer {
    /// A silent buffer of `frames` frames.
    pub fn silent(sample_rate: u32, channels: u16, frames: u64) -> Self {
        AudioBuffer {
            sample_rate,
            channels,
            data: vec![0.0; frames as usize * channels.max(1) as usize],
        }
    }

    /// Frames (samples per channel).
    pub fn frames(&self) -> u64 {
        if self.channels == 0 {
            0
        } else {
            self.data.len() as u64 / u64::from(self.channels)
        }
    }

    /// Length in seconds.
    pub fn seconds(&self) -> f64 {
        if self.sample_rate == 0 {
            0.0
        } else {
            self.frames() as f64 / f64::from(self.sample_rate)
        }
    }

    /// The largest absolute sample.
    pub fn peak(&self) -> f32 {
        self.data.iter().fold(0.0f32, |m, s| m.max(s.abs()))
    }
}

/// Peak and RMS of a block of audio.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundLevels {
    /// Largest absolute sample. A limited mix is at most 1.0.
    pub peak: f32,
    /// Root mean square across every channel.
    pub rms: f32,
}

impl SoundLevels {
    /// Measure a buffer. A sample that is not finite counts as silence.
    pub fn of(buffer: &AudioBuffer) -> SoundLevels {
        if buffer.data.is_empty() {
            return SoundLevels::default();
        }
        let mut peak = 0.0f32;
        let mut sum = 0.0f64;
        for sample in &buffer.data {
            let value = if sample.is_finite() { *sample } else { 0.0 };
            peak = peak.max(value.abs());
            sum += f64::from(value) * f64::from(value);
        }
        SoundLevels {
            peak,
            rms: (sum / buffer.data.len() as f64).sqrt() as f32,
        }
    }
}

/// What the engine knows about a loaded sound.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundInfo {
    /// Identity.
    pub id: SoundId,
    /// Samples per second.
    pub sample_rate: u32,
    /// Channel count.
    pub channels: u16,
    /// Frames (samples per channel).
    pub frames: u64,
    /// Length in seconds.
    pub seconds: f64,
    /// Peak absolute sample of the sound, 0 to 1.
    #[serde(default)]
    pub peak: f32,
    /// RMS of the sound, 0 to 1.
    #[serde(default)]
    pub rms: f32,
}

/// A clip's placement, for the engine.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipPlacement {
    /// Which sound to play.
    pub sound: SoundId,
    /// Frame the clip starts on.
    pub start_frame: u32,
    /// Where in the sound to start, in seconds.
    pub offset_s: f32,
    /// How much to play, in seconds.
    pub len_s: f32,
    /// Clip gain.
    pub gain: f32,
    /// Fade in, in seconds.
    pub fade_in_s: f32,
    /// Fade out, in seconds.
    pub fade_out_s: f32,
    /// Track gain.
    pub track_gain: f32,
    /// Track pan, -1 to 1.
    pub track_pan: f32,
}

/// Mixing, tracks, cues and lip-sync.
pub trait SoundEngine: Send {
    /// Load decoded audio. Replaces any sound already loaded under this id.
    fn load(&mut self, id: SoundId, pcm: AudioBuffer) -> Result<SoundInfo>;
    /// Forget a sound.
    fn unload(&mut self, id: SoundId);
    /// What is loaded under an id.
    fn info(&self, id: SoundId) -> Option<SoundInfo>;
    /// The decoded audio, for saving and for the waveform.
    fn pcm(&self, id: SoundId) -> Option<&AudioBuffer>;
    /// `buckets` peak values across the whole sound, each 0 to 1.
    fn peaks(&self, id: SoundId, buckets: usize) -> Vec<f32>;
    /// The clips of a scene, resolved against the film's tracks.
    fn placements(&self, film: &Film, scene: SceneId) -> Vec<ClipPlacement>;
    /// Mix one video frame's worth of audio for a scene into `out` (interleaved stereo).
    fn mix_frame(&mut self, film: &Film, scene: SceneId, frame: u32, out: &mut [f32])
        -> Result<()>;
    /// Mix a whole scene.
    fn mix_scene(&mut self, film: &Film, scene: SceneId, sample_rate: u32) -> Result<AudioBuffer>;
    /// Mix a whole scene and report the peak and RMS of the result, after the limiter.
    fn mix_scene_levels(
        &mut self,
        film: &Film,
        scene: SceneId,
        sample_rate: u32,
    ) -> Result<(AudioBuffer, SoundLevels)>;
    /// Add a track. Returns the op that reverts it.
    fn add_track(&mut self, film: &mut Film, name: String) -> Result<(TrackId, Op)>;
    /// Remove a track. Returns the op that reverts it.
    fn remove_track(&mut self, film: &mut Film, track: TrackId) -> Result<Op>;
    /// Change a track's name, gain, pan or mute. Returns the op that reverts it.
    fn set_track(
        &mut self,
        film: &mut Film,
        track: TrackId,
        name: Option<String>,
        gain: Option<f32>,
        pan: Option<f32>,
        muted: Option<bool>,
    ) -> Result<Op>;
    /// Add a clip to a track. Returns the op that reverts it.
    fn add_clip(&mut self, film: &mut Film, track: TrackId, clip: SoundClip) -> Result<Op>;
    /// Remove a clip. Returns the op that reverts it.
    fn remove_clip(&mut self, film: &mut Film, track: TrackId, clip: ClipId) -> Result<Op>;
    /// Change a clip. Returns the op that reverts it.
    fn set_clip(&mut self, film: &mut Film, track: TrackId, clip: SoundClip) -> Result<Op>;
    /// Add a cue to a scene. Returns the op that reverts it.
    fn add_cue(&mut self, film: &mut Film, scene: SceneId, cue: Cue) -> Result<Op>;
    /// Remove a cue. Returns the op that reverts it.
    fn remove_cue(&mut self, film: &mut Film, scene: SceneId, cue: CueId) -> Result<Op>;
    /// The mouth shape on a frame, from the scene's viseme cues.
    fn viseme_at(&self, film: &Film, scene: SceneId, frame: u32) -> Viseme;
    /// Turn a line of dialogue into viseme cues across frames. Returns the op that reverts it.
    fn lip_sync(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        start_frame: u32,
        text: &str,
        frames_per_syllable: f32,
    ) -> Result<Op>;
    /// Drop cached mixes.
    fn invalidate(&mut self);
}

// ---------------------------------------------------------------------------------------------
// files
// ---------------------------------------------------------------------------------------------

/// Every format Pegbar writes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExportFormat {
    /// The project file.
    Pegbar,
    /// Animated GIF.
    Gif,
    /// Animated PNG.
    Apng,
    /// Animated WebP.
    Webp,
    /// One PNG per frame, zipped.
    PngSequence,
    /// A sprite sheet, with an optional JSON atlas.
    SpriteSheet,
    /// A layered Photoshop document.
    Psd,
    /// An OpenRaster document.
    Ora,
    /// A contact sheet of key drawings, as a PDF.
    ContactSheet,
    /// H.264 in MP4.
    Mp4,
    /// VP9 in WebM.
    Webm,
    /// The mixed sound, as WAV.
    Wav,
}

impl ExportFormat {
    /// The file extension, without a dot.
    pub fn extension(self) -> &'static str {
        match self {
            ExportFormat::Pegbar => "pegbar",
            ExportFormat::Gif => "gif",
            ExportFormat::Apng => "apng",
            ExportFormat::Webp => "webp",
            ExportFormat::PngSequence => "zip",
            ExportFormat::SpriteSheet => "png",
            ExportFormat::Psd => "psd",
            ExportFormat::Ora => "ora",
            ExportFormat::ContactSheet => "pdf",
            ExportFormat::Mp4 => "mp4",
            ExportFormat::Webm => "webm",
            ExportFormat::Wav => "wav",
        }
    }

    /// The media type.
    pub fn mime(self) -> &'static str {
        match self {
            ExportFormat::Pegbar => "application/octet-stream",
            ExportFormat::Gif => "image/gif",
            ExportFormat::Apng => "image/apng",
            ExportFormat::Webp => "image/webp",
            ExportFormat::PngSequence => "application/zip",
            ExportFormat::SpriteSheet => "image/png",
            ExportFormat::Psd => "image/vnd.adobe.photoshop",
            ExportFormat::Ora => "image/openraster",
            ExportFormat::ContactSheet => "application/pdf",
            ExportFormat::Mp4 => "video/mp4",
            ExportFormat::Webm => "video/webm",
            ExportFormat::Wav => "audio/wav",
        }
    }

    /// True when the format is a video that needs a [`VideoEncoder`].
    pub fn needs_video_encoder(self) -> bool {
        matches!(self, ExportFormat::Mp4 | ExportFormat::Webm)
    }
}

/// How a sprite sheet is laid out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtlasOpts {
    /// Cells per row; `None` lays them out in a square-ish grid, `ceil(sqrt(cells))` per row and
    /// never more columns than there are cells.
    pub columns: Option<u32>,
    /// Pixels between frames.
    pub padding: u32,
    /// Whether a JSON atlas is written beside the sheet.
    pub json: bool,
    /// Whether the sheet's size is rounded up to a power of two.
    pub power_of_two: bool,
}

impl Default for AtlasOpts {
    fn default() -> Self {
        AtlasOpts {
            columns: None,
            padding: 0,
            json: true,
            power_of_two: false,
        }
    }
}

/// A video codec.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoCodec {
    /// H.264.
    H264,
    /// VP9.
    Vp9,
    /// AV1.
    Av1,
}

/// Video encoding settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoOpts {
    /// Which codec.
    pub codec: VideoCodec,
    /// Target bitrate in kilobits per second.
    pub bitrate_kbps: u32,
    /// Constant rate factor, lower is better quality, 0 for the encoder's default.
    pub crf: u8,
}

impl Default for VideoOpts {
    fn default() -> Self {
        VideoOpts {
            codec: VideoCodec::H264,
            bitrate_kbps: 6000,
            crf: 20,
        }
    }
}

/// Everything an export needs to know.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOpts {
    /// What to write.
    pub format: ExportFormat,
    /// Which scenes; `None` means the whole film.
    pub scenes: Option<Vec<SceneId>>,
    /// A global frame range; `None` means every frame.
    pub range: Option<(u32, u32)>,
    /// Output width in pixels.
    pub width: u32,
    /// Output height in pixels.
    pub height: u32,
    /// Frame rate; `None` uses the film's.
    pub fps: Option<Fps>,
    /// How many times an animated image loops; `None` loops forever.
    pub loops: Option<u16>,
    /// Whether the background is left transparent.
    pub transparent: bool,
    /// The colour behind the film where a scene sets none of its own: the paper the film was
    /// drawn on. `None` is white. A transparent export ignores it.
    #[serde(default)]
    pub background: Option<Color>,
    /// Quality, 1 to 100, for formats that have a quality setting.
    pub quality: u8,
    /// Whether the free tier's mark is drawn in the corner.
    pub watermark: bool,
    /// Whether sound is included, for formats that can carry it.
    pub sound: bool,
    /// Sprite sheet layout.
    pub atlas: AtlasOpts,
    /// Video settings, for video formats.
    pub video: VideoOpts,
}

impl ExportOpts {
    /// Options for `format` at `width` by `height`, with everything else at its default.
    pub fn new(format: ExportFormat, width: u32, height: u32) -> Self {
        ExportOpts {
            format,
            scenes: None,
            range: None,
            width,
            height,
            fps: None,
            loops: None,
            transparent: false,
            background: None,
            quality: 90,
            watermark: false,
            sound: true,
            atlas: AtlasOpts::default(),
            video: VideoOpts::default(),
        }
    }
}

/// What an export produced.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    /// The format written.
    pub format: Option<ExportFormat>,
    /// Frames written.
    pub frames: u32,
    /// Bytes written.
    pub bytes: u64,
    /// The sprite sheet's atlas, as JSON, when the export made one. The caller writes it beside
    /// the sheet.
    pub atlas_json: Option<String>,
    /// Anything the caller should know, in plain sentences.
    pub notes: Vec<String>,
}

/// Receives bytes as an export writes them.
pub trait ByteSink {
    /// Accept bytes.
    fn write(&mut self, bytes: &[u8]) -> Result<()>;
    /// Called once when the export is complete.
    fn finish(&mut self) -> Result<()> {
        Ok(())
    }
}

/// Writes a film in any format.
pub trait Exporter: Send {
    /// Write the film. A video format needs a [`VideoEncoder`] to be given first with
    /// [`Exporter::set_video_encoder`].
    fn export(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        sound: &mut dyn SoundEngine,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport>;
    /// Supply the host's video encoder.
    fn set_video_encoder(&mut self, encoder: Option<Box<dyn VideoEncoder>>);
}

/// What a file is, as far as the importer can tell.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportKind {
    /// Work it out from the bytes.
    Auto,
    /// A Pegbar project.
    Pegbar,
    /// A zip of PNG frames.
    PngSequence,
    /// One image.
    Image,
    /// A layered Photoshop document.
    Psd,
    /// An OpenRaster document.
    Ora,
    /// An animated GIF.
    Gif,
    /// A video, as reference frames.
    Video,
    /// A sound file.
    Audio,
    /// A Pegbar brush pack.
    BrushPack,
}

/// How to bring a file in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOpts {
    /// What the file is.
    pub kind: ImportKind,
    /// The scene to import into; `None` makes a new scene.
    pub scene: Option<SceneId>,
    /// The plane to import onto; `None` makes a new plane.
    pub plane: Option<PlaneId>,
    /// The frame to start at.
    pub start_frame: u32,
    /// How many frames each imported image is held for.
    pub hold: u32,
    /// The channel imported images go into.
    pub channel: Channel,
    /// A name for what is imported.
    pub name: Option<String>,
}

impl Default for ImportOpts {
    fn default() -> Self {
        ImportOpts {
            kind: ImportKind::Auto,
            scene: None,
            plane: None,
            start_frame: 0,
            hold: 2,
            channel: Channel::Pencil,
            name: None,
        }
    }
}

/// What an import brought in.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    /// Drawings added.
    pub drawings: u32,
    /// Frames added.
    pub frames: u32,
    /// Sounds added.
    pub sounds: u32,
    /// Anything the caller should know, in plain sentences.
    pub warnings: Vec<String>,
}

/// Brings files into a film.
pub trait Importer: Send {
    /// Merge a file into the open film. This call keeps no history; an implementation that can
    /// return the single step that reverts an import offers it beside the trait, as
    /// `Files::import_into_with_op` does, and the session records that instead.
    fn import_into(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        sound: &mut dyn SoundEngine,
        bytes: &[u8],
        opts: &ImportOpts,
    ) -> Result<ImportReport>;
}

/// Reads and writes the project file.
pub trait ProjectIo {
    /// Write the whole project.
    fn save(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        sound: &dyn SoundEngine,
        sink: &mut dyn ByteSink,
    ) -> Result<SaveReport>;
    /// Read a project. The rasters are built by `crates/paper`, which `crates/files` depends on.
    fn load(&mut self, bytes: &[u8]) -> Result<LoadedProject>;
}

/// What a save wrote.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveReport {
    /// Bytes written.
    pub bytes: u64,
    /// Drawings written.
    pub drawings: u32,
    /// Sounds written.
    pub sounds: u32,
}

/// A project read from a file.
pub struct LoadedProject {
    /// The document.
    pub film: Film,
    /// Every drawing's pixels.
    pub rasters: Box<dyn RasterStore>,
    /// Every sound's decoded audio.
    pub sounds: Vec<(SoundId, AudioBuffer)>,
    /// Anything the caller should know, in plain sentences.
    pub warnings: Vec<String>,
}

impl std::fmt::Debug for LoadedProject {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LoadedProject")
            .field("film", &self.film.meta.title)
            .field("drawings", &self.rasters.drawing_ids().len())
            .field("sounds", &self.sounds.len())
            .field("warnings", &self.warnings)
            .finish()
    }
}

/// A host-provided video encoder: WebCodecs in a browser, ffmpeg in the CLI.
pub trait VideoEncoder: Send {
    /// True when this encoder can write `codec` at `width` by `height`.
    fn supports(&self, codec: VideoCodec, width: u32, height: u32) -> bool;
    /// Encode frames into a container. `audio` is the mix, when sound is included.
    fn encode(
        &mut self,
        frames: &mut dyn FrameSource,
        audio: Option<&AudioBuffer>,
        fps: Fps,
        opts: &VideoOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport>;
}

/// Supplies frames to a video encoder, one at a time.
pub trait FrameSource {
    /// Total frames available.
    fn len(&self) -> u32;
    /// True when no frames are available.
    fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// Render frame `index` into `out`.
    fn frame(&mut self, index: u32, out: &mut Frame) -> Result<()>;
}

// ---------------------------------------------------------------------------------------------
// script
// ---------------------------------------------------------------------------------------------

/// What a script is allowed to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptOpts {
    /// Whether the script may change the film.
    pub read_only: bool,
    /// How long the script may run, in milliseconds.
    pub timeout_ms: u32,
    /// How much memory the script may use, in bytes.
    pub memory_bytes: u64,
}

impl Default for ScriptOpts {
    fn default() -> Self {
        ScriptOpts {
            read_only: false,
            timeout_ms: 5_000,
            memory_bytes: 64 * 1024 * 1024,
        }
    }
}

/// What a script produced.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptOutput {
    /// Text the script printed.
    pub log: Vec<String>,
    /// The value the script returned, as JSON.
    pub value: serde_json::Value,
    /// Ops the script applied, already pushed onto the history by the host.
    pub ops: u32,
}

/// A plugin's manifest, as it appears in a `.pegbar-plugin` file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    /// Plugin name.
    pub name: String,
    /// Semantic version.
    pub version: String,
    /// Who wrote it.
    pub author: String,
    /// One sentence on what it does.
    pub description: String,
    /// What the plugin may do: `film.read`, `film.write`, `raster.write`, `sound.read`.
    pub permissions: Vec<String>,
}

/// Runs scripts and plugins against a film.
pub trait ScriptHost: Send {
    /// Run `source` against the open film.
    fn eval(
        &mut self,
        cx: &mut crate::ops::Cx<'_>,
        source: &str,
        opts: &ScriptOpts,
    ) -> Result<ScriptOutput>;
    /// Register a plugin from its manifest and source.
    fn register(&mut self, manifest: PluginManifest, source: &str) -> Result<()>;
    /// Registered plugins.
    fn plugins(&self) -> &[PluginManifest];
    /// Run a registered plugin by name.
    fn run(
        &mut self,
        cx: &mut crate::ops::Cx<'_>,
        name: &str,
        args: serde_json::Value,
        opts: &ScriptOpts,
    ) -> Result<ScriptOutput>;
}
