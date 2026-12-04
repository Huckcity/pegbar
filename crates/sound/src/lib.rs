//! Sound: the loaded audio, the tracks and clips on the film, the cues on the exposure sheet, and
//! the mix.
//!
//! The engine works on decoded audio. Decoding MP3 and Ogg Vorbis is [`decode_audio`]; WAV is read
//! by `crates/files`. What lives here is everything that has to agree with the picture: where a
//! clip sits in frames, how the mix is balanced, and which mouth shape a frame shows.
//!
//! A clip's `start_frame` is a global film frame, so a clip belongs to the scene whose frame
//! range contains it.
//!
//! # Playback: a streaming sample grid, not repeated whole-scene mixes
//!
//! **Decision: a streaming renderer, not a chunked `mix_scene`.** A host asks
//! [`Playback::next_chunk`] (or [`Playback::next_into`] into a buffer it reuses) ahead of the
//! playhead and hands each chunk to Web Audio. `Playback` resolves the scene's clips once at
//! construction and then renders consecutive chunks through the same placement renderer that
//! `mix_scene` uses; calling `mix_scene` per chunk would re-resolve the scene and allocate the
//! whole scene again each time. The scene is rendered on one sample grid: sample `n` sounds at
//! `scene_start_frame / fps + n / rate`, and a clip that starts on frame `12` first sounds on the
//! first sample at or after `12 / fps`. A chunk boundary therefore cannot move a clip, and
//! rendering a scene as chunks is sample-for-sample identical to [`SoundEngine::mix_scene`].
//! Each chunk after the first allocates nothing. Memory is one chunk plus the decoded sounds,
//! not the whole film.
//!
//! # Levels
//!
//! The sum of the tracks passes through a memoryless soft limiter at [`LIMIT_THRESHOLD`]
//! (0.9, about -0.9 dBFS): samples at or below it pass unchanged, louder samples are bent through
//! `tanh` and approach 1.0 without crossing it. The limiter is the same in `mix_scene`, `mix_frame`
//! and every playback chunk, so a mix never changes level because of where a chunk starts. Clips
//! that all sit at unity and overlap at the same instant still peak below 1.0. [`Levels`] reports
//! the peak and RMS of any mix; the contract's `SoundInfo` does not yet carry them (see
//! `docs/PROPOSALS.md`).
//!
//! # Recording
//!
//! Nothing in this crate opens an input device. A host captures the microphone into an
//! [`AudioBuffer`], and [`Recorder::start`] consumes a [`UserGesture`] that only the host's Record
//! event handler can make. The finished [`Recording`] is loaded under a [`SoundId`] and placed on
//! the [`SCRATCH_TRACK`] by [`Mixer::place_recording`] as one undoable step. The same
//! [`Playback`] started at the recording's frame plays the film underneath the performance.

#![warn(missing_docs)]

mod import;
mod lip;
mod mix;
mod record;

#[cfg(test)]
mod alloc_probe;
#[cfg(test)]
mod test_support;

use std::collections::HashMap;
use std::sync::Arc;

use pegbar_core::prelude::*;

pub use import::{decode_audio, MAX_SAMPLES};
pub use lip::LipSyncOptions;
pub use mix::{Playback, LIMIT_THRESHOLD};
/// The contract's peak and RMS measurement, under the name this crate uses.
pub use pegbar_core::traits::SoundLevels as Levels;
pub use record::{CaptureOptions, Recorder, Recording, UserGesture, SCRATCH_TRACK};

/// The mixer's default sample rate.
pub const DEFAULT_RATE: u32 = 48_000;

/// A loaded sound and the levels measured when it arrived.
#[derive(Debug)]
struct Loaded {
    pcm: Arc<AudioBuffer>,
    levels: Levels,
}

/// Mixes a film's sound.
#[derive(Debug)]
pub struct Mixer {
    sounds: HashMap<SoundId, Loaded>,
    rate: u32,
    generation: u64,
}

impl Default for Mixer {
    fn default() -> Self {
        Mixer::new(DEFAULT_RATE)
    }
}

impl Mixer {
    /// A mixer that mixes `mix_frame` at `rate` samples per second.
    pub fn new(rate: u32) -> Self {
        Mixer {
            sounds: HashMap::new(),
            rate: rate.max(8_000),
            generation: 0,
        }
    }

    /// The sample rate `mix_frame` uses.
    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// Change the sample rate `mix_frame` uses.
    pub fn set_rate(&mut self, rate: u32) {
        let rate = rate.max(8_000);
        if rate != self.rate {
            self.rate = rate;
            self.generation += 1;
        }
    }

    /// Every loaded sound, in id order.
    pub fn sound_ids(&self) -> Vec<SoundId> {
        let mut ids: Vec<SoundId> = self.sounds.keys().copied().collect();
        ids.sort();
        ids
    }

    /// How many times the mix has been invalidated.
    pub fn generation(&self) -> u64 {
        self.generation
    }

    /// The measured peak and RMS of a loaded sound.
    pub fn sound_levels(&self, id: SoundId) -> Option<Levels> {
        self.sounds.get(&id).map(|loaded| loaded.levels)
    }

    /// Render a scene as bounded chunks on a sample grid that does not drift.
    ///
    /// The playback owns shared references to the sounds it needs, so a host can keep it in a
    /// session or a Web Audio worker without borrowing the mixer. Rebuild it after the film or a
    /// sound changes.
    pub fn playback(&self, film: &Film, scene: SceneId, sample_rate: u32) -> Result<Playback> {
        Playback::new(self, film, scene, sample_rate)
    }

    /// Start a scratch take against the moving picture.
    ///
    /// The returned [`Playback`] is already on `start_frame`, and the returned [`Recorder`] will
    /// place its capture on that same global frame, so a host can render the picture and capture
    /// the performance from one call. No microphone is opened here: `start_frame` must be inside
    /// `scene`, and the gesture is the host's Record press.
    pub fn record_to_picture(
        &self,
        film: &Film,
        scene: SceneId,
        start_frame: u32,
        capture: CaptureOptions,
        gesture: UserGesture,
    ) -> Result<(Playback, Recorder)> {
        let length = film.scene_len(scene);
        if film.scene(scene).is_none() {
            return Err(PegbarError::NoSuchScene(scene));
        }
        let scene_start = film.scene_start(scene);
        if start_frame < scene_start || start_frame >= scene_start.saturating_add(length) {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame: start_frame.saturating_sub(scene_start),
                len: length,
            });
        }
        let mut playback = self.playback(film, scene, capture.sample_rate)?;
        playback.seek_frame(start_frame - scene_start)?;
        let recorder = Recorder::start(
            gesture,
            capture.sample_rate,
            capture.channels,
            start_frame,
            capture.max_seconds,
        )?;
        Ok((playback, recorder))
    }

    /// Decode an MP3 or Ogg Vorbis file and load it under `id`.
    ///
    /// WAV stays with `crates/files`, which owns the WAV reader. This is the one-call path for
    /// the compressed formats a person drops on a sound track.
    pub fn import(&mut self, id: SoundId, bytes: &[u8]) -> Result<SoundInfo> {
        let pcm = decode_audio(bytes)?;
        self.load(id, pcm)
    }

    /// Turn a line of dialogue into viseme cues with explicit pacing and placement options.
    pub fn lip_sync_with(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        start_frame: u32,
        text: &str,
        options: &LipSyncOptions,
    ) -> Result<Op> {
        let index = film
            .scenes
            .iter()
            .position(|found| found.id == scene)
            .ok_or(PegbarError::NoSuchScene(scene))?;
        let length = film.scenes[index].length;
        let before = film.scenes[index].cues.clone();
        // A line owns the sheet up to the next dialogue cue. Clearing that run and writing it
        // again keeps a re-run on one line from disturbing the mouth shapes of the next.
        let end_of_run = before
            .iter()
            .filter(|cue| cue.kind == CueKind::Dialogue && cue.frame > start_frame)
            .map(|cue| cue.frame)
            .min()
            .unwrap_or(length);
        let next_id = film.next_cue_id();
        let fresh = lip::cues_for(length, start_frame, text, next_id, options)?;
        let mut cues: Vec<Cue> = before
            .iter()
            .filter(|cue| {
                let replaces_viseme = options.replace
                    && cue.kind == CueKind::Viseme
                    && cue.frame >= start_frame
                    && cue.frame < end_of_run;
                let replaces_line = options.dialogue_cue
                    && cue.kind == CueKind::Dialogue
                    && cue.frame == start_frame;
                !replaces_viseme && !replaces_line
            })
            .cloned()
            .collect();
        cues.extend(fresh);
        cues.sort_by_key(|cue| cue.frame);
        film.scenes[index].cues = cues.clone();
        Ok(Op::Cues {
            scene,
            before,
            after: cues,
        })
    }

    /// Load a finished capture and place it on the scratch track, as one undoable step.
    ///
    /// The scratch track is reused when it already exists. The clip keeps the capture's full
    /// length, even when it runs past the end of the scene it starts in, so lengthening the scene
    /// later does not lose the performance.
    pub fn place_recording(
        &mut self,
        film: &mut Film,
        sound_id: SoundId,
        recording: Recording,
    ) -> Result<(TrackId, ClipId, Op)> {
        let start_frame = recording.start_frame();
        if film.locate(start_frame).is_none() {
            return Err(PegbarError::invalid(format!(
                "recording starts on frame {start_frame}, which is outside the film"
            )));
        }
        let seconds = recording.pcm().seconds() as f32;
        let pcm = recording.into_pcm();
        self.load(sound_id, pcm)?;

        let mut ops = Vec::new();
        let track = match film
            .sound
            .tracks
            .iter()
            .find(|track| track.name == SCRATCH_TRACK)
        {
            Some(found) => found.id,
            None => {
                let (track, op) = self.add_track(film, SCRATCH_TRACK.to_string())?;
                ops.push(op);
                track
            }
        };
        let clip = film.next_clip_id();
        let op = self.add_clip(
            film,
            track,
            SoundClip {
                id: clip,
                sound: sound_id,
                start_frame,
                offset_s: 0.0,
                len_s: seconds,
                gain: 1.0,
                fade_in_s: 0.0,
                fade_out_s: 0.0,
            },
        )?;
        ops.push(op);
        let op = match ops.len() {
            0 => return Err(PegbarError::internal("a recording made no change")),
            1 => ops.pop().expect("one op"),
            _ => Op::Compound(ops),
        };
        Ok((track, clip, op))
    }
}

impl SoundEngine for Mixer {
    fn load(&mut self, id: SoundId, pcm: AudioBuffer) -> Result<SoundInfo> {
        if pcm.sample_rate == 0 || pcm.channels == 0 {
            return Err(PegbarError::invalid(
                "a sound needs a sample rate and at least one channel",
            ));
        }
        let levels = Levels::of(&pcm);
        let info = SoundInfo {
            id,
            sample_rate: pcm.sample_rate,
            channels: pcm.channels,
            frames: pcm.frames(),
            seconds: pcm.seconds(),
            peak: levels.peak,
            rms: levels.rms,
        };
        self.sounds.insert(
            id,
            Loaded {
                pcm: Arc::new(pcm),
                levels,
            },
        );
        self.generation += 1;
        Ok(info)
    }

    fn unload(&mut self, id: SoundId) {
        if self.sounds.remove(&id).is_some() {
            self.generation += 1;
        }
    }

    fn info(&self, id: SoundId) -> Option<SoundInfo> {
        self.sounds.get(&id).map(|loaded| SoundInfo {
            id,
            sample_rate: loaded.pcm.sample_rate,
            channels: loaded.pcm.channels,
            frames: loaded.pcm.frames(),
            seconds: loaded.pcm.seconds(),
            peak: loaded.levels.peak,
            rms: loaded.levels.rms,
        })
    }

    fn pcm(&self, id: SoundId) -> Option<&AudioBuffer> {
        self.sounds.get(&id).map(|loaded| loaded.pcm.as_ref())
    }

    fn peaks(&self, id: SoundId, buckets: usize) -> Vec<f32> {
        if buckets == 0 {
            return Vec::new();
        }
        let Some(loaded) = self.sounds.get(&id) else {
            return vec![0.0; buckets];
        };
        let source = &loaded.pcm;
        let frames = source.frames();
        if frames == 0 {
            return vec![0.0; buckets];
        }
        let channels = usize::from(source.channels);
        (0..buckets)
            .map(|bucket| {
                let start = frames.saturating_mul(bucket as u64) / buckets as u64;
                let end = frames.saturating_mul(bucket as u64 + 1) / buckets as u64;
                if start >= end {
                    return 0.0;
                }
                let from = start as usize * channels;
                let to = end as usize * channels;
                source.data[from..to]
                    .iter()
                    .fold(0.0f32, |peak, sample| peak.max(sample.abs()))
                    .min(1.0)
            })
            .collect()
    }

    fn placements(&self, film: &Film, scene: SceneId) -> Vec<ClipPlacement> {
        let Ok((start, length)) = mix::scene_window(film, scene) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for track in &film.sound.tracks {
            if track.muted {
                continue;
            }
            for clip in &track.clips {
                if clip.start_frame < start || clip.start_frame >= start.saturating_add(length) {
                    continue;
                }
                out.push(ClipPlacement {
                    sound: clip.sound,
                    start_frame: clip.start_frame,
                    offset_s: clip.offset_s,
                    len_s: clip.len_s,
                    gain: clip.gain,
                    fade_in_s: clip.fade_in_s,
                    fade_out_s: clip.fade_out_s,
                    track_gain: track.gain,
                    track_pan: track.pan,
                });
            }
        }
        out
    }

    fn mix_frame(
        &mut self,
        film: &Film,
        scene: SceneId,
        frame: u32,
        out: &mut [f32],
    ) -> Result<()> {
        mix::mix_frame(self, film, scene, frame, out)
    }

    fn mix_scene(&mut self, film: &Film, scene: SceneId, sample_rate: u32) -> Result<AudioBuffer> {
        mix::mix_scene(self, film, scene, sample_rate)
    }

    fn mix_scene_levels(
        &mut self,
        film: &Film,
        scene: SceneId,
        sample_rate: u32,
    ) -> Result<(AudioBuffer, Levels)> {
        let mixed = mix::mix_scene(self, film, scene, sample_rate)?;
        let levels = Levels::of(&mixed);
        Ok((mixed, levels))
    }

    fn add_track(&mut self, film: &mut Film, name: String) -> Result<(TrackId, Op)> {
        let before = film.sound.clone();
        let id = film.next_track_id();
        film.sound.tracks.push(SoundTrack::new(id, name));
        self.generation += 1;
        Ok((
            id,
            Op::Sound {
                before,
                after: film.sound.clone(),
            },
        ))
    }

    fn remove_track(&mut self, film: &mut Film, track: TrackId) -> Result<Op> {
        let before = film.sound.clone();
        let count = film.sound.tracks.len();
        film.sound.tracks.retain(|found| found.id != track);
        if film.sound.tracks.len() == count {
            return Err(PegbarError::invalid(format!("no sound track {track}")));
        }
        self.generation += 1;
        Ok(Op::Sound {
            before,
            after: film.sound.clone(),
        })
    }

    fn set_track(
        &mut self,
        film: &mut Film,
        track: TrackId,
        name: Option<String>,
        gain: Option<f32>,
        pan: Option<f32>,
        muted: Option<bool>,
    ) -> Result<Op> {
        let before = film.sound.clone();
        let target = film
            .sound
            .tracks
            .iter_mut()
            .find(|found| found.id == track)
            .ok_or_else(|| PegbarError::invalid(format!("no sound track {track}")))?;
        if let Some(name) = name {
            target.name = name;
        }
        if let Some(gain) = gain {
            target.gain = if gain.is_finite() {
                gain.clamp(0.0, 2.0)
            } else {
                1.0
            };
        }
        if let Some(pan) = pan {
            target.pan = if pan.is_finite() {
                pan.clamp(-1.0, 1.0)
            } else {
                0.0
            };
        }
        if let Some(muted) = muted {
            target.muted = muted;
        }
        self.generation += 1;
        Ok(Op::Sound {
            before,
            after: film.sound.clone(),
        })
    }

    fn add_clip(&mut self, film: &mut Film, track: TrackId, clip: SoundClip) -> Result<Op> {
        let before = film.sound.clone();
        let target = film
            .sound
            .tracks
            .iter_mut()
            .find(|found| found.id == track)
            .ok_or_else(|| PegbarError::invalid(format!("no sound track {track}")))?;
        target.clips.push(clip);
        target.clips.sort_by_key(|found| found.start_frame);
        self.generation += 1;
        Ok(Op::Sound {
            before,
            after: film.sound.clone(),
        })
    }

    fn remove_clip(&mut self, film: &mut Film, track: TrackId, clip: ClipId) -> Result<Op> {
        let before = film.sound.clone();
        let target = film
            .sound
            .tracks
            .iter_mut()
            .find(|found| found.id == track)
            .ok_or_else(|| PegbarError::invalid(format!("no sound track {track}")))?;
        let count = target.clips.len();
        target.clips.retain(|found| found.id != clip);
        if target.clips.len() == count {
            return Err(PegbarError::invalid(format!(
                "no clip {clip} on that track"
            )));
        }
        self.generation += 1;
        Ok(Op::Sound {
            before,
            after: film.sound.clone(),
        })
    }

    fn set_clip(&mut self, film: &mut Film, track: TrackId, clip: SoundClip) -> Result<Op> {
        let before = film.sound.clone();
        let target = film
            .sound
            .tracks
            .iter_mut()
            .find(|found| found.id == track)
            .ok_or_else(|| PegbarError::invalid(format!("no sound track {track}")))?;
        let slot = target
            .clips
            .iter_mut()
            .find(|found| found.id == clip.id)
            .ok_or_else(|| PegbarError::invalid(format!("no clip {} on that track", clip.id)))?;
        *slot = clip;
        target.clips.sort_by_key(|found| found.start_frame);
        self.generation += 1;
        Ok(Op::Sound {
            before,
            after: film.sound.clone(),
        })
    }

    fn add_cue(&mut self, film: &mut Film, scene: SceneId, cue: Cue) -> Result<Op> {
        let index = film
            .scenes
            .iter()
            .position(|found| found.id == scene)
            .ok_or(PegbarError::NoSuchScene(scene))?;
        if cue.frame >= film.scenes[index].length {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame: cue.frame,
                len: film.scenes[index].length,
            });
        }
        let before = film.scenes[index].cues.clone();
        film.scenes[index].cues.push(cue);
        film.scenes[index].cues.sort_by_key(|found| found.frame);
        Ok(Op::Cues {
            scene,
            before,
            after: film.scenes[index].cues.clone(),
        })
    }

    fn remove_cue(&mut self, film: &mut Film, scene: SceneId, cue: CueId) -> Result<Op> {
        let index = film
            .scenes
            .iter()
            .position(|found| found.id == scene)
            .ok_or(PegbarError::NoSuchScene(scene))?;
        let before = film.scenes[index].cues.clone();
        let count = before.len();
        film.scenes[index].cues.retain(|found| found.id != cue);
        if film.scenes[index].cues.len() == count {
            return Err(PegbarError::invalid(format!("no cue {cue} in that scene")));
        }
        Ok(Op::Cues {
            scene,
            before,
            after: film.scenes[index].cues.clone(),
        })
    }

    fn viseme_at(&self, film: &Film, scene: SceneId, frame: u32) -> Viseme {
        let Some(found) = film.scene(scene) else {
            return Viseme::Rest;
        };
        if frame >= found.length {
            return Viseme::Rest;
        }
        found
            .cues
            .iter()
            .filter(|cue| cue.kind == CueKind::Viseme && cue.frame <= frame)
            .max_by_key(|cue| cue.frame)
            .and_then(|cue| cue.viseme)
            .unwrap_or(Viseme::Rest)
    }

    fn lip_sync(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        start_frame: u32,
        text: &str,
        frames_per_syllable: f32,
    ) -> Result<Op> {
        self.lip_sync_with(
            film,
            scene,
            start_frame,
            text,
            &LipSyncOptions::paced(frames_per_syllable),
        )
    }

    fn invalidate(&mut self) {
        self.generation += 1;
    }
}

/// A mixer at the default rate.
pub fn mixer() -> Mixer {
    Mixer::default()
}

/// Entry points for the fuzz targets: every function takes arbitrary bytes and returns without
/// panicking. They are public because the fuzz crate is a separate package.
#[doc(hidden)]
pub mod fuzz {
    /// Decode an MP3 or Ogg Vorbis file.
    pub fn audio(bytes: &[u8]) {
        let _ = crate::decode_audio(bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use test_support::{clip, constant, film_with, round_trip, SCENE};

    #[test]
    fn loading_reports_the_buffer_and_unloading_forgets_it() {
        let mut mixer = Mixer::default();
        let pcm = constant(SoundId(1), 8_000, 1, 0.5, 8_000);
        let info = mixer.load(SoundId(1), pcm.clone()).expect("load");
        assert_eq!(info.frames, 8_000);
        assert!((info.seconds - 1.0).abs() < 1e-6);
        assert!(mixer.info(SoundId(1)).is_some());
        assert_eq!(mixer.pcm(SoundId(1)), Some(&pcm));
        assert_eq!(
            mixer.sound_levels(SoundId(1)).map(|levels| levels.peak),
            Some(0.5)
        );
        assert_eq!(mixer.generation(), 1);
        mixer.unload(SoundId(1));
        assert!(mixer.info(SoundId(1)).is_none());
        assert_eq!(mixer.sound_ids(), Vec::<SoundId>::new());
        assert_eq!(mixer.generation(), 2);
    }

    #[test]
    fn a_buffer_with_no_rate_or_channels_is_refused() {
        let mut mixer = Mixer::default();
        let bad = AudioBuffer {
            sample_rate: 0,
            channels: 1,
            data: vec![0.0],
        };
        assert!(mixer.load(SoundId(1), bad).is_err());
        let bad = AudioBuffer {
            sample_rate: 48_000,
            channels: 0,
            data: vec![0.0],
        };
        assert!(mixer.load(SoundId(1), bad).is_err());
    }

    #[test]
    fn peaks_follow_the_signal_and_cover_every_bucket() {
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 8_000, 1, 0.5, 8_000))
            .expect("load");
        let peaks = mixer.peaks(SoundId(1), 8);
        assert_eq!(peaks.len(), 8);
        assert!(
            peaks.iter().all(|peak| (*peak - 0.5).abs() < 1e-6),
            "{peaks:?}"
        );
        assert!(mixer.peaks(SoundId(9), 4).iter().all(|peak| *peak == 0.0));
        assert!(mixer.peaks(SoundId(1), 0).is_empty());

        // More buckets than frames still fills the buckets it can and never exceeds unity.
        let short = AudioBuffer {
            sample_rate: 48_000,
            channels: 1,
            data: vec![2.0, -2.0],
        };
        mixer.load(SoundId(2), short).expect("load");
        let peaks = mixer.peaks(SoundId(2), 4);
        assert_eq!(peaks.len(), 4);
        assert!(peaks.iter().all(|peak| *peak <= 1.0));
    }

    #[test]
    fn placements_only_include_the_scene_a_clip_starts_in() {
        let mut film = film_with(24, 24);
        film.scenes
            .push(Scene::new(SceneId(2), "Two".to_string(), 24, film.field));
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 8_000, 1, 0.5, 8_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 30, 0.5))
            .expect("clip");
        assert!(mixer.placements(&film, SCENE).is_empty());
        assert_eq!(mixer.placements(&film, SceneId(2)).len(), 1);
        assert!(mixer.placements(&film, SceneId(9)).is_empty());
        mixer
            .set_track(&mut film, track, None, None, None, Some(true))
            .expect("mute");
        assert!(mixer.placements(&film, SceneId(2)).is_empty());
    }

    #[test]
    fn add_track_undoes() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let (_track, op) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn remove_track_undoes() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 4, 0.5))
            .expect("clip");
        let op = mixer.remove_track(&mut film, track).expect("remove");
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn set_track_undoes() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        let op = mixer
            .set_track(
                &mut film,
                track,
                Some("Dialogue".to_string()),
                Some(0.4),
                Some(-0.5),
                Some(true),
            )
            .expect("set");
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn add_clip_undoes() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let op = mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 4, 0.5))
            .expect("clip");
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn remove_clip_undoes() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 4, 0.5))
            .expect("clip");
        let op = mixer
            .remove_clip(&mut film, track, ClipId(1))
            .expect("remove");
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn set_clip_undoes() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 4, 0.5))
            .expect("clip");
        let op = mixer
            .set_clip(
                &mut film,
                track,
                SoundClip {
                    gain: 0.3,
                    fade_out_s: 0.1,
                    ..clip(ClipId(1), SoundId(1), 8, 0.75)
                },
            )
            .expect("set");
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn add_cue_undoes() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let op = mixer
            .add_cue(
                &mut film,
                SCENE,
                Cue {
                    id: CueId(1),
                    frame: 6,
                    kind: CueKind::Dialogue,
                    text: "Hello".to_string(),
                    viseme: None,
                },
            )
            .expect("add");
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn remove_cue_undoes() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        mixer
            .add_cue(
                &mut film,
                SCENE,
                Cue {
                    id: CueId(1),
                    frame: 6,
                    kind: CueKind::Dialogue,
                    text: "Hello".to_string(),
                    viseme: None,
                },
            )
            .expect("add");
        let op = mixer
            .remove_cue(&mut film, SCENE, CueId(1))
            .expect("remove");
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn lip_sync_undoes_and_replaces_earlier_mouth_shapes() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        let old = Cue {
            id: CueId(1),
            frame: 20,
            kind: CueKind::Viseme,
            text: "old".to_string(),
            viseme: Some(Viseme::Ah),
        };
        mixer.add_cue(&mut film, SCENE, old).expect("old cue");
        let op = mixer
            .lip_sync(&mut film, SCENE, 4, "boom", 2.0)
            .expect("lip sync");
        assert_eq!(mixer.viseme_at(&film, SCENE, 20), Viseme::Rest);
        assert!(film.scenes[0]
            .cues
            .iter()
            .all(|cue| cue.frame != 20 || cue.kind != CueKind::Viseme || cue.text != "old"));
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn lip_sync_answers_for_every_frame_of_the_line() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .lip_sync(&mut film, SCENE, 0, "boom", 2.0)
            .expect("lip sync");
        assert_eq!(mixer.viseme_at(&film, SCENE, 0), Viseme::Closed);
        assert_eq!(mixer.viseme_at(&film, SCENE, 1), Viseme::Closed);
        assert_eq!(mixer.viseme_at(&film, SCENE, 2), Viseme::Oo);
        assert_eq!(mixer.viseme_at(&film, SCENE, 4), Viseme::Closed);
        assert_eq!(mixer.viseme_at(&film, SCENE, 6), Viseme::Rest);
        assert_eq!(mixer.viseme_at(&film, SCENE, 47), Viseme::Rest);
        assert_eq!(mixer.viseme_at(&film, SCENE, 48), Viseme::Rest);
        assert_eq!(mixer.viseme_at(&film, SceneId(9), 0), Viseme::Rest);

        let dialogue: Vec<&Cue> = film.scenes[0]
            .cues
            .iter()
            .filter(|cue| cue.kind == CueKind::Dialogue)
            .collect();
        assert_eq!(dialogue.len(), 1);
        assert_eq!(dialogue[0].text, "boom");
        assert_eq!(dialogue[0].frame, 0);
    }

    #[test]
    fn a_recording_starts_on_the_same_frame_as_the_picture() {
        let mut film = film_with(24, 24);
        film.scenes
            .push(Scene::new(SceneId(2), "Two".to_string(), 24, film.field));
        let mixer = Mixer::default();
        let (playback, recorder) = mixer
            .record_to_picture(
                &film,
                SCENE,
                12,
                CaptureOptions::new(48_000, 1, 10.0),
                UserGesture::granted_by_user_event(),
            )
            .expect("overdub");
        assert_eq!(playback.frame(), 12);
        assert_eq!(playback.position(), 24_000);
        assert_eq!(recorder.start_frame(), 12);

        // Global frame 30 belongs to scene 2 and starts 6 frames into it.
        let (playback, recorder) = mixer
            .record_to_picture(
                &film,
                SceneId(2),
                30,
                CaptureOptions::new(48_000, 1, 10.0),
                UserGesture::granted_by_user_event(),
            )
            .expect("overdub on the second scene");
        assert_eq!(playback.frame(), 6);
        assert_eq!(recorder.start_frame(), 30);

        assert!(mixer
            .record_to_picture(
                &film,
                SCENE,
                48,
                CaptureOptions::new(48_000, 1, 10.0),
                UserGesture::granted_by_user_event(),
            )
            .is_err());
    }

    #[test]
    fn a_cue_outside_the_scene_is_refused() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let cue = Cue {
            id: CueId(1),
            frame: 24,
            kind: CueKind::Sfx,
            text: "door".to_string(),
            viseme: None,
        };
        assert!(mixer.add_cue(&mut film, SCENE, cue).is_err());
        assert!(film.scenes[0].cues.is_empty());
    }

    #[test]
    fn lip_sync_leaves_the_next_lines_mouth_shapes_alone() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .add_cue(
                &mut film,
                SCENE,
                Cue {
                    id: CueId(1),
                    frame: 20,
                    kind: CueKind::Dialogue,
                    text: "next line".to_string(),
                    viseme: None,
                },
            )
            .expect("dialogue");
        mixer
            .add_cue(
                &mut film,
                SCENE,
                Cue {
                    id: CueId(2),
                    frame: 25,
                    kind: CueKind::Viseme,
                    text: "ah".to_string(),
                    viseme: Some(Viseme::Ah),
                },
            )
            .expect("viseme");
        mixer
            .lip_sync(&mut film, SCENE, 0, "boom", 2.0)
            .expect("lip sync");
        assert_eq!(mixer.viseme_at(&film, SCENE, 25), Viseme::Ah);
        assert_eq!(
            film.scenes[0]
                .cues
                .iter()
                .filter(|cue| cue.kind == CueKind::Dialogue)
                .count(),
            2
        );
    }

    #[test]
    fn a_scratch_recording_round_trips_through_a_clip() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let mut recorder =
            Recorder::start(UserGesture::granted_by_user_event(), 48_000, 1, 0, 10.0)
                .expect("start");
        let mut captured = Vec::with_capacity(48_000);
        for frame in 0..48_000 {
            let value = (2.0 * std::f32::consts::PI * 100.0 * frame as f32 / 48_000.0).sin() * 0.9;
            captured.push(value);
        }
        recorder
            .push_interleaved(&captured)
            .expect("capture one second");
        let recording = recorder.finish().expect("finish");
        let (_, clip, op) = mixer
            .place_recording(&mut film, SoundId(1), recording)
            .expect("place");
        assert_eq!(clip, ClipId(1));
        assert_eq!(film.sound.tracks.len(), 1);
        assert_eq!(film.sound.tracks[0].name, SCRATCH_TRACK);

        let mixed = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        assert_eq!(mixed.frames(), 48_000);
        let levels = Levels::of(&mixed);
        assert!(levels.peak <= 1.0, "no clipping: {}", levels.peak);
        assert!((levels.peak - 0.9).abs() < 1e-4, "peak {}", levels.peak);
        for (heard, source) in mixed.data.chunks_exact(2).zip(&captured) {
            assert!(
                (heard[0] - source).abs() < 1e-6,
                "{heard:?} against {source}"
            );
            assert!(
                (heard[1] - source).abs() < 1e-6,
                "{heard:?} against {source}"
            );
        }
        round_trip(&mut film, &mut mixer, &op);
    }

    #[test]
    fn the_scratch_track_is_reused_and_the_recording_is_one_undo_step() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        let mut ops = Vec::new();
        for (at, id) in [(0u32, 1u64), (24, 2)] {
            let mut recorder =
                Recorder::start(UserGesture::granted_by_user_event(), 48_000, 1, at, 10.0)
                    .expect("start");
            recorder
                .push_interleaved(&vec![0.25f32; 24_000])
                .expect("push");
            let recording = recorder.finish().expect("finish");
            let (_, _, op) = mixer
                .place_recording(&mut film, SoundId(id), recording)
                .expect("place");
            ops.push(op);
        }
        assert_eq!(film.sound.tracks.len(), 1);
        assert_eq!(film.sound.tracks[0].clips.len(), 2);
        assert_eq!(ops[0].label(), "Change sound");
        assert!(matches!(ops[1], Op::Sound { .. }));
    }

    #[test]
    fn a_recording_outside_the_film_is_refused() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let mut recorder =
            Recorder::start(UserGesture::granted_by_user_event(), 48_000, 1, 24, 10.0)
                .expect("start");
        recorder.push_interleaved(&vec![0.1f32; 100]).expect("push");
        let recording = recorder.finish().expect("finish");
        assert!(mixer
            .place_recording(&mut film, SoundId(1), recording)
            .is_err());
        assert!(film.sound.tracks.is_empty());
    }

    #[test]
    fn invalidate_and_edits_change_the_generation() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        let before = mixer.generation();
        mixer.invalidate();
        assert_eq!(mixer.generation(), before + 1);
        let (_, op) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        let after = mixer.generation();
        assert!(after > before + 1);
        let mut rasters = pegbar_core::testing::FlatStore::new();
        let mut comp = pegbar_core::testing::NoCompositor;
        let mut events = EventBus::new();
        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut mixer,
                events: &mut events,
            };
            op.revert(&mut cx).expect("revert");
        }
        assert_eq!(mixer.generation(), after + 1);
    }
}
