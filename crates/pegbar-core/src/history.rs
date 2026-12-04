//! The undo history, and the journal that makes crash recovery possible.
//!
//! A caller applies a change, gets the [`Op`] that reverts it, and hands it to
//! [`History::record`]. Undo and redo replay ops against a [`Cx`]. Every recorded step and every
//! undo or redo is also appended to a journal; the application writes the journal beside the
//! last full save, and replays it after a crash so nothing drawn since that save is lost.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::events::Event;
use crate::ops::{Cx, Direction, Op};

/// One step in the journal: an op and the direction it moved the film in.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    /// Steps since the journal was created, starting at 1.
    pub seq: u64,
    /// The name shown in the undo menu.
    pub label: String,
    /// The change.
    pub op: Op,
    /// Which way it was applied.
    pub direction: Direction,
}

/// The undo history.
#[derive(Debug)]
pub struct History {
    undo: VecDeque<(Op, String)>,
    redo: Vec<(Op, String)>,
    limit: usize,
    bytes_limit: usize,
    bytes: usize,
    next_seq: u64,
    journal: Vec<JournalEntry>,
}

impl Default for History {
    fn default() -> Self {
        History::new(200, 256 * 1024 * 1024)
    }
}

impl History {
    /// A history holding at most `limit` steps and at most `bytes_limit` bytes of undo data.
    pub fn new(limit: usize, bytes_limit: usize) -> Self {
        History {
            undo: VecDeque::new(),
            redo: Vec::new(),
            limit: limit.max(1),
            bytes_limit: bytes_limit.max(1),
            bytes: 0,
            next_seq: 1,
            journal: Vec::new(),
        }
    }

    /// Record a change the caller has already applied. Clears the redo stack.
    pub fn record(&mut self, op: Op, label: Option<String>) {
        let label = label.unwrap_or_else(|| op.label().to_string());
        self.bytes += op.memory_bytes();
        self.push_journal(op.clone(), Direction::Forward, label.clone());
        self.undo.push_back((op, label));
        self.redo.clear();
        self.trim();
    }

    /// Undo the latest step. Returns its label, or `None` when there is nothing to undo.
    pub fn undo(&mut self, cx: &mut Cx<'_>) -> Result<Option<String>> {
        let Some((op, label)) = self.undo.pop_back() else {
            return Ok(None);
        };
        match op.revert(cx) {
            Ok(()) => {
                self.bytes = self.bytes.saturating_sub(op.memory_bytes());
                self.push_journal(op.clone(), Direction::Backward, label.clone());
                self.redo.push((op, label.clone()));
                cx.events.push(Event::HistoryChanged);
                Ok(Some(label))
            }
            Err(err) => {
                self.undo.push_back((op, label));
                Err(err)
            }
        }
    }

    /// Redo the latest undone step. Returns its label, or `None` when there is nothing to redo.
    pub fn redo(&mut self, cx: &mut Cx<'_>) -> Result<Option<String>> {
        let Some((op, label)) = self.redo.pop() else {
            return Ok(None);
        };
        match op.apply(cx) {
            Ok(()) => {
                self.bytes += op.memory_bytes();
                self.push_journal(op.clone(), Direction::Forward, label.clone());
                self.undo.push_back((op, label.clone()));
                self.trim();
                cx.events.push(Event::HistoryChanged);
                Ok(Some(label))
            }
            Err(err) => {
                self.redo.push((op, label));
                Err(err)
            }
        }
    }

    /// True when there is a step to undo.
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    /// True when there is a step to redo.
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    /// The label of the step undo would revert.
    pub fn undo_label(&self) -> Option<&str> {
        self.undo.back().map(|(_, label)| label.as_str())
    }

    /// The label of the step redo would apply.
    pub fn redo_label(&self) -> Option<&str> {
        self.redo.last().map(|(_, label)| label.as_str())
    }

    /// How many steps can be undone.
    pub fn len(&self) -> usize {
        self.undo.len()
    }

    /// True when nothing can be undone.
    pub fn is_empty(&self) -> bool {
        self.undo.is_empty()
    }

    /// Bytes of undo data held.
    pub fn memory_bytes(&self) -> usize {
        self.bytes
    }

    /// Forget every step and the journal.
    pub fn clear(&mut self) {
        self.undo.clear();
        self.redo.clear();
        self.journal.clear();
        self.bytes = 0;
    }

    /// The steps taken since the last checkpoint.
    pub fn journal(&self) -> &[JournalEntry] {
        &self.journal
    }

    /// Call after a full save: the journal is now redundant.
    pub fn checkpoint(&mut self) {
        self.journal.clear();
    }

    /// Replay journal entries onto the open film, as crash recovery does. Returns how many
    /// entries were replayed. A failing entry stops the replay and leaves the film as it was at
    /// that point.
    pub fn replay(&mut self, cx: &mut Cx<'_>, entries: &[JournalEntry]) -> Result<u32> {
        let mut done = 0;
        for entry in entries {
            let result = match entry.direction {
                Direction::Forward => entry.op.apply(cx),
                Direction::Backward => entry.op.revert(cx),
            };
            result?;
            self.next_seq = self.next_seq.max(entry.seq + 1);
            done += 1;
        }
        Ok(done)
    }

    fn push_journal(&mut self, op: Op, direction: Direction, label: String) {
        let seq = self.next_seq;
        self.next_seq += 1;
        self.journal.push(JournalEntry {
            seq,
            label,
            op,
            direction,
        });
    }

    fn trim(&mut self) {
        while self.undo.len() > self.limit || (self.bytes > self.bytes_limit && self.undo.len() > 1)
        {
            match self.undo.pop_front() {
                Some((op, _)) => self.bytes = self.bytes.saturating_sub(op.memory_bytes()),
                None => break,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::events::EventBus;
    use crate::model::{Drawing, Field, Film, Fps};
    use crate::traits::{
        AudioBuffer, CacheStats, ClipPlacement, Compositor, Frame, FrameSink, Invalidate, Raster,
        RasterStore, RenderOpts, RenderReport, SoundEngine, SoundInfo, SoundLevels,
    };
    use crate::{DrawingId, SceneId, SoundId};

    struct Nothing;
    impl Compositor for Nothing {
        fn render(
            &mut self,
            _f: &Film,
            _r: &dyn RasterStore,
            _s: SceneId,
            _fr: u32,
            _o: &RenderOpts,
        ) -> Result<Frame> {
            Ok(Frame::new(1, 1))
        }
        fn render_into(
            &mut self,
            _f: &Film,
            _r: &dyn RasterStore,
            _s: SceneId,
            _fr: u32,
            _o: &RenderOpts,
            out: &mut Frame,
        ) -> Result<()> {
            out.rgba.iter_mut().for_each(|b| *b = 0);
            Ok(())
        }
        fn render_all(
            &mut self,
            _f: &Film,
            _r: &dyn RasterStore,
            _s: Option<&[SceneId]>,
            _o: &RenderOpts,
            _sink: &mut dyn FrameSink,
        ) -> Result<RenderReport> {
            Ok(RenderReport::default())
        }
        fn invalidate(&mut self, _w: &Invalidate) {}
        fn cache_stats(&self) -> CacheStats {
            CacheStats::default()
        }
    }

    struct Silence;
    impl SoundEngine for Silence {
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
        fn peaks(&self, _id: SoundId, _b: usize) -> Vec<f32> {
            Vec::new()
        }
        fn placements(&self, _f: &Film, _s: SceneId) -> Vec<ClipPlacement> {
            Vec::new()
        }
        fn mix_frame(&mut self, _f: &Film, _s: SceneId, _fr: u32, out: &mut [f32]) -> Result<()> {
            out.iter_mut().for_each(|s| *s = 0.0);
            Ok(())
        }
        fn mix_scene(&mut self, _f: &Film, _s: SceneId, rate: u32) -> Result<AudioBuffer> {
            Ok(AudioBuffer::silent(rate, 2, 0))
        }
        fn add_track(&mut self, _f: &mut Film, _n: String) -> Result<(crate::TrackId, Op)> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn remove_track(&mut self, _f: &mut Film, _t: crate::TrackId) -> Result<Op> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn set_track(
            &mut self,
            _f: &mut Film,
            _t: crate::TrackId,
            _n: Option<String>,
            _g: Option<f32>,
            _p: Option<f32>,
            _m: Option<bool>,
        ) -> Result<Op> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn add_clip(
            &mut self,
            _f: &mut Film,
            _t: crate::TrackId,
            _c: crate::SoundClip,
        ) -> Result<Op> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn remove_clip(
            &mut self,
            _f: &mut Film,
            _t: crate::TrackId,
            _c: crate::ClipId,
        ) -> Result<Op> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn set_clip(
            &mut self,
            _f: &mut Film,
            _t: crate::TrackId,
            _c: crate::SoundClip,
        ) -> Result<Op> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn add_cue(&mut self, _f: &mut Film, _s: SceneId, _c: crate::Cue) -> Result<Op> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn remove_cue(&mut self, _f: &mut Film, _s: SceneId, _c: crate::CueId) -> Result<Op> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn viseme_at(&self, _f: &Film, _s: SceneId, _fr: u32) -> crate::Viseme {
            crate::Viseme::Rest
        }
        fn lip_sync(
            &mut self,
            _f: &mut Film,
            _s: SceneId,
            _st: u32,
            _t: &str,
            _fps: f32,
        ) -> Result<Op> {
            Err(crate::PegbarError::unsupported("test"))
        }
        fn invalidate(&mut self) {}
    }

    struct NoRasters;
    impl RasterStore for NoRasters {
        fn create(&mut self, _d: DrawingId, _c: crate::Channel, _s: crate::Size) -> Result<()> {
            Ok(())
        }
        fn remove(&mut self, _d: DrawingId, _c: crate::Channel) -> Result<()> {
            Ok(())
        }
        fn resize(
            &mut self,
            _d: DrawingId,
            _c: crate::Channel,
            _s: crate::Size,
            _a: crate::Anchor,
        ) -> Result<()> {
            Ok(())
        }
        fn clone_channel(
            &mut self,
            _f: DrawingId,
            _t: DrawingId,
            _c: crate::Channel,
        ) -> Result<()> {
            Ok(())
        }
        fn contains(&self, _d: DrawingId, _c: crate::Channel) -> bool {
            false
        }
        fn size(&self, _d: DrawingId, _c: crate::Channel) -> Option<crate::Size> {
            None
        }
        fn raster(&self, _d: DrawingId, _c: crate::Channel) -> Option<&dyn Raster> {
            None
        }
        fn raster_mut(&mut self, _d: DrawingId, _c: crate::Channel) -> Option<&mut dyn Raster> {
            None
        }
        fn drawing_ids(&self) -> Vec<DrawingId> {
            Vec::new()
        }
        fn memory_bytes(&self) -> usize {
            0
        }
    }

    fn add_drawing_op(n: u64) -> Op {
        Op::Drawing {
            before: None,
            after: Some(Drawing::new(
                DrawingId(n),
                format!("A{n}"),
                crate::Size::new(8, 8),
            )),
        }
    }

    #[test]
    fn undo_and_redo_walk_the_same_path() {
        let mut film = Film::new("t", Fps::new(24, 1), Field::hd(), 12);
        let mut rasters = NoRasters;
        let mut comp = Nothing;
        let mut sound = Silence;
        let mut events = EventBus::new();
        let mut history = History::default();

        let op = add_drawing_op(1);
        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.apply(&mut cx).expect("apply");
        }
        history.record(op, None);
        assert_eq!(film.drawings.len(), 1);

        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            assert_eq!(
                history.undo(&mut cx).expect("undo").as_deref(),
                Some("Rename drawing")
            );
        }
        assert!(film.drawings.is_empty());
        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            assert!(history.redo(&mut cx).expect("redo").is_some());
        }
        assert_eq!(film.drawings.len(), 1);
    }

    #[test]
    fn recording_clears_redo_and_the_limit_holds() {
        let mut history = History::new(2, usize::MAX);
        history.record(add_drawing_op(1), None);
        history.record(add_drawing_op(2), None);
        history.record(add_drawing_op(3), None);
        assert_eq!(history.len(), 2);
        assert!(!history.can_redo());
    }

    #[test]
    fn journal_replay_reproduces_the_state() {
        let mut film = Film::new("t", Fps::new(24, 1), Field::hd(), 12);
        let mut rasters = NoRasters;
        let mut comp = Nothing;
        let mut sound = Silence;
        let mut events = EventBus::new();
        let mut history = History::default();
        for n in 1..=3 {
            let op = add_drawing_op(n);
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.apply(&mut cx).expect("apply");
            history.record(op, None);
        }
        let journal = history.journal().to_vec();
        let json = serde_json::to_string(&journal).expect("journal serialises");

        // A crash: a fresh film, the journal replayed.
        let mut recovered = Film::new("t", Fps::new(24, 1), Field::hd(), 12);
        let mut rec_history = History::default();
        let entries: Vec<JournalEntry> = serde_json::from_str(&json).expect("journal parses");
        let mut cx = Cx {
            film: &mut recovered,
            rasters: &mut rasters,
            compositor: &mut comp,
            sound: &mut sound,
            events: &mut events,
        };
        assert_eq!(rec_history.replay(&mut cx, &entries).expect("replay"), 3);
        assert_eq!(recovered.drawings.len(), 3);
        assert_eq!(recovered.drawings, film.drawings);
    }

    #[test]
    fn checkpoint_empties_the_journal() {
        let mut history = History::default();
        history.record(add_drawing_op(1), None);
        assert_eq!(history.journal().len(), 1);
        history.checkpoint();
        assert!(history.journal().is_empty());
        assert_eq!(history.len(), 1, "undo survives a checkpoint");
    }
}
