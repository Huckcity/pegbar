//! Stand-ins for the subsystems a test does not need, so no crate's tests depend on another
//! crate. Enabled by the `testing` feature, or by `cargo test` inside this crate.
//!
//! `FlatStore` is a working raster store: tests that exercise pixels can use it. `NoCompositor`
//! renders nothing and `NoSound` holds no audio, which is enough for anything that only changes
//! the document.

use std::collections::BTreeMap;

use crate::error::{PegbarError, Result};
use crate::geom::{Anchor, Rect, Size};
use crate::ids::{ClipId, CueId, DrawingId, SceneId, SoundId, TrackId};
use crate::model::{Channel, Cue, Film, SoundClip, Viseme};
use crate::ops::Op;
use crate::traits::{
    AudioBuffer, CacheStats, ClipPlacement, Compositor, Frame, FrameSink, Invalidate, Raster,
    RasterStore, RenderOpts, RenderReport, SoundEngine, SoundInfo, SoundLevels,
};

/// A compositor that renders nothing.
#[derive(Debug, Default)]
pub struct NoCompositor;

impl Compositor for NoCompositor {
    fn render(
        &mut self,
        _film: &Film,
        _rasters: &dyn RasterStore,
        _scene: SceneId,
        _frame: u32,
        _opts: &RenderOpts,
    ) -> Result<Frame> {
        Ok(Frame::new(1, 1))
    }

    fn render_into(
        &mut self,
        _film: &Film,
        _rasters: &dyn RasterStore,
        _scene: SceneId,
        _frame: u32,
        _opts: &RenderOpts,
        out: &mut Frame,
    ) -> Result<()> {
        out.rgba.iter_mut().for_each(|b| *b = 0);
        Ok(())
    }

    fn render_all(
        &mut self,
        _film: &Film,
        _rasters: &dyn RasterStore,
        _scenes: Option<&[SceneId]>,
        _opts: &RenderOpts,
        _sink: &mut dyn FrameSink,
    ) -> Result<RenderReport> {
        Ok(RenderReport::default())
    }

    fn invalidate(&mut self, _what: &Invalidate) {}

    fn cache_stats(&self) -> CacheStats {
        CacheStats::default()
    }
}

/// A sound engine that holds no audio and refuses every edit.
#[derive(Debug, Default)]
pub struct NoSound;

impl SoundEngine for NoSound {
    fn load(&mut self, id: SoundId, pcm: AudioBuffer) -> Result<SoundInfo> {
        let levels = SoundLevels::of(&pcm);
        Ok(SoundInfo {
            id,
            sample_rate: pcm.sample_rate,
            channels: pcm.channels,
            frames: pcm.frames(),
            seconds: pcm.seconds(),
            peak: levels.peak,
            rms: levels.rms,
        })
    }

    fn mix_scene_levels(
        &mut self,
        film: &Film,
        scene: SceneId,
        sample_rate: u32,
    ) -> Result<(AudioBuffer, SoundLevels)> {
        let mixed = self.mix_scene(film, scene, sample_rate)?;
        let levels = SoundLevels::of(&mixed);
        Ok((mixed, levels))
    }

    fn unload(&mut self, _id: SoundId) {}

    fn info(&self, _id: SoundId) -> Option<SoundInfo> {
        None
    }

    fn pcm(&self, _id: SoundId) -> Option<&AudioBuffer> {
        None
    }

    fn peaks(&self, _id: SoundId, _buckets: usize) -> Vec<f32> {
        Vec::new()
    }

    fn placements(&self, _film: &Film, _scene: SceneId) -> Vec<ClipPlacement> {
        Vec::new()
    }

    fn mix_frame(
        &mut self,
        _film: &Film,
        _scene: SceneId,
        _frame: u32,
        out: &mut [f32],
    ) -> Result<()> {
        out.iter_mut().for_each(|s| *s = 0.0);
        Ok(())
    }

    fn mix_scene(
        &mut self,
        _film: &Film,
        _scene: SceneId,
        sample_rate: u32,
    ) -> Result<AudioBuffer> {
        Ok(AudioBuffer::silent(sample_rate, 2, 0))
    }

    fn add_track(&mut self, _film: &mut Film, _name: String) -> Result<(TrackId, Op)> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn remove_track(&mut self, _film: &mut Film, _track: TrackId) -> Result<Op> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn set_track(
        &mut self,
        _film: &mut Film,
        _track: TrackId,
        _name: Option<String>,
        _gain: Option<f32>,
        _pan: Option<f32>,
        _muted: Option<bool>,
    ) -> Result<Op> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn add_clip(&mut self, _film: &mut Film, _track: TrackId, _clip: SoundClip) -> Result<Op> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn remove_clip(&mut self, _film: &mut Film, _track: TrackId, _clip: ClipId) -> Result<Op> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn set_clip(&mut self, _film: &mut Film, _track: TrackId, _clip: SoundClip) -> Result<Op> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn add_cue(&mut self, _film: &mut Film, _scene: SceneId, _cue: Cue) -> Result<Op> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn remove_cue(&mut self, _film: &mut Film, _scene: SceneId, _cue: CueId) -> Result<Op> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn viseme_at(&self, _film: &Film, _scene: SceneId, _frame: u32) -> Viseme {
        Viseme::Rest
    }

    fn lip_sync(
        &mut self,
        _film: &mut Film,
        _scene: SceneId,
        _start_frame: u32,
        _text: &str,
        _frames_per_syllable: f32,
    ) -> Result<Op> {
        Err(PegbarError::unsupported("no sound in this test"))
    }

    fn invalidate(&mut self) {}
}

/// One flat raster: `size.h` rows of `size.w * 4` premultiplied bytes.
#[derive(Clone, Debug, PartialEq)]
pub struct FlatRaster {
    size: Size,
    data: Vec<u8>,
    dirty: Vec<Rect>,
}

impl FlatRaster {
    /// A transparent raster of `size`.
    pub fn new(size: Size) -> Self {
        FlatRaster {
            size,
            data: vec![0; size.area() as usize * 4],
            dirty: Vec::new(),
        }
    }

    /// The whole raster.
    pub fn pixels(&self) -> &[u8] {
        &self.data
    }

    /// The whole raster, mutably.
    pub fn pixels_mut(&mut self) -> &mut [u8] {
        &mut self.data
    }
}

impl Raster for FlatRaster {
    fn size(&self) -> Size {
        self.size
    }

    fn read_rect(&self, rect: Rect, out: &mut [u8]) -> Result<()> {
        if !self.size.contains_rect(rect) || out.len() != rect.area() as usize * 4 {
            return Err(PegbarError::invalid("rectangle does not fit"));
        }
        let row = rect.w as usize * 4;
        for y in 0..rect.h as usize {
            let from = ((rect.y as usize + y) * self.size.w as usize + rect.x as usize) * 4;
            out[y * row..(y + 1) * row].copy_from_slice(&self.data[from..from + row]);
        }
        Ok(())
    }

    fn write_rect(&mut self, rect: Rect, src: &[u8]) -> Result<()> {
        if !self.size.contains_rect(rect) || src.len() != rect.area() as usize * 4 {
            return Err(PegbarError::invalid("rectangle does not fit"));
        }
        let row = rect.w as usize * 4;
        for y in 0..rect.h as usize {
            let at = ((rect.y as usize + y) * self.size.w as usize + rect.x as usize) * 4;
            self.data[at..at + row].copy_from_slice(&src[y * row..(y + 1) * row]);
        }
        if !self.dirty.contains(&rect) {
            self.dirty.push(rect);
        }
        Ok(())
    }

    fn dirty(&self) -> &[Rect] {
        &self.dirty
    }

    fn take_dirty(&mut self) -> Vec<Rect> {
        std::mem::take(&mut self.dirty)
    }

    fn clear(&mut self) {
        self.data.iter_mut().for_each(|b| *b = 0);
    }

    fn is_blank(&self) -> bool {
        self.data.chunks_exact(4).all(|p| p[3] == 0)
    }

    fn memory_bytes(&self) -> usize {
        self.data.len()
    }
}

/// A working raster store of flat rasters.
#[derive(Debug, Default)]
pub struct FlatStore {
    map: BTreeMap<(DrawingId, Channel), FlatRaster>,
}

impl FlatStore {
    /// An empty store.
    pub fn new() -> Self {
        FlatStore::default()
    }

    /// The raster behind a drawing and channel.
    pub fn raster_of(&self, drawing: DrawingId, channel: Channel) -> Option<&FlatRaster> {
        self.map.get(&(drawing, channel))
    }

    /// The raster behind a drawing and channel, mutably.
    pub fn raster_of_mut(
        &mut self,
        drawing: DrawingId,
        channel: Channel,
    ) -> Option<&mut FlatRaster> {
        self.map.get_mut(&(drawing, channel))
    }

    /// Every channel a drawing has.
    pub fn channels(&self, drawing: DrawingId) -> Vec<Channel> {
        Channel::ALL
            .into_iter()
            .filter(|c| self.map.contains_key(&(drawing, *c)))
            .collect()
    }
}

impl RasterStore for FlatStore {
    fn create(&mut self, drawing: DrawingId, channel: Channel, size: Size) -> Result<()> {
        if self.map.contains_key(&(drawing, channel)) {
            return Err(PegbarError::invalid("raster already exists"));
        }
        self.map.insert((drawing, channel), FlatRaster::new(size));
        Ok(())
    }

    fn remove(&mut self, drawing: DrawingId, channel: Channel) -> Result<()> {
        self.map
            .remove(&(drawing, channel))
            .map(|_| ())
            .ok_or(PegbarError::NoSuchDrawing(drawing))
    }

    fn resize(
        &mut self,
        drawing: DrawingId,
        channel: Channel,
        size: Size,
        _anchor: Anchor,
    ) -> Result<()> {
        let raster = self
            .map
            .get_mut(&(drawing, channel))
            .ok_or(PegbarError::NoSuchDrawing(drawing))?;
        *raster = FlatRaster::new(size);
        Ok(())
    }

    fn clone_channel(&mut self, from: DrawingId, to: DrawingId, channel: Channel) -> Result<()> {
        let source = self
            .map
            .get(&(from, channel))
            .ok_or(PegbarError::NoSuchDrawing(from))?
            .clone();
        self.map.insert((to, channel), source);
        Ok(())
    }

    fn contains(&self, drawing: DrawingId, channel: Channel) -> bool {
        self.map.contains_key(&(drawing, channel))
    }

    fn size(&self, drawing: DrawingId, channel: Channel) -> Option<Size> {
        self.map.get(&(drawing, channel)).map(|r| r.size)
    }

    fn raster(&self, drawing: DrawingId, channel: Channel) -> Option<&dyn Raster> {
        self.map.get(&(drawing, channel)).map(|r| r as &dyn Raster)
    }

    fn raster_mut(&mut self, drawing: DrawingId, channel: Channel) -> Option<&mut dyn Raster> {
        self.map
            .get_mut(&(drawing, channel))
            .map(|r| r as &mut dyn Raster)
    }

    fn drawing_ids(&self) -> Vec<DrawingId> {
        let mut ids: Vec<DrawingId> = self.map.keys().map(|(d, _)| *d).collect();
        ids.dedup();
        ids
    }

    fn memory_bytes(&self) -> usize {
        self.map.values().map(FlatRaster::memory_bytes).sum()
    }
}
