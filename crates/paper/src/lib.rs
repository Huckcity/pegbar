//! Pegbar's canvas and brushes.
//!
//! Implements the paper half of the contract in `pegbar-core`: [`canvas::Store`] is the
//! [`RasterStore`], [`canvas::Canvas`] is the [`Raster`], [`brush::Engine`] is the
//! [`BrushEngine`] and [`select::Selection`] is the [`SelectionTool`].

#![warn(missing_docs)]

pub mod brush;
pub mod canvas;
pub mod select;

pub use brush::Engine;
pub use canvas::{Canvas, Store};
pub use select::Selection;

/// A new, empty raster store.
pub fn store() -> Store {
    Store::new()
}

/// A new brush engine.
pub fn engine() -> Engine {
    Engine::new()
}

/// A new selection tool.
pub fn selection() -> Selection {
    Selection::new()
}

#[cfg(test)]
pub(crate) mod tests {
    //! Stand-ins for the subsystems paper's tests do not need, so the paper crate's tests do
    //! not depend on the camera or sound crates.

    use pegbar_core::prelude::*;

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
}
