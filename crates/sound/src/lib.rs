//! Sound: the loaded audio, the tracks and clips on the film, the cues on the exposure sheet, and
//! the mix.
//!
//! The engine works on decoded audio. Decoding a compressed file is the host's job: Web Audio in
//! the browser, ffmpeg in the command line. What lives here is everything that has to agree with
//! the picture: where a clip sits in frames, how the mix is balanced, and which mouth shape a
//! frame shows.
//!
//! A clip's `start_frame` is a global film frame, so a clip belongs to the scene whose frame
//! range contains it.

#![warn(missing_docs)]

use std::collections::HashMap;

use pegbar_core::prelude::*;

/// The mixer's default sample rate.
pub const DEFAULT_RATE: u32 = 48_000;

/// Mixes a film's sound.
#[derive(Debug)]
pub struct Mixer {
    sounds: HashMap<SoundId, AudioBuffer>,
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
        self.rate = rate.max(8_000);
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

    /// The global frame range a scene covers.
    fn window(film: &Film, scene: SceneId) -> Result<(u32, u32)> {
        let length = film.scene_len(scene);
        if film.scene(scene).is_none() {
            return Err(PegbarError::NoSuchScene(scene));
        }
        Ok((film.scene_start(scene), length))
    }

    /// One stereo sample of the mix at a film time.
    fn sample_at(&self, film: &Film, placements: &[ClipPlacement], time_s: f64) -> (f32, f32) {
        let fps = film.fps.as_f64();
        let mut left = 0.0f32;
        let mut right = 0.0f32;
        for placement in placements {
            let Some(source) = self.sounds.get(&placement.sound) else {
                continue;
            };
            let clip_start_s = f64::from(placement.start_frame) / fps;
            let rel = time_s - clip_start_s;
            let len = f64::from(placement.len_s);
            if rel < 0.0 || rel >= len || len <= 0.0 {
                continue;
            }
            let fade = if placement.fade_in_s > 0.0 && rel < f64::from(placement.fade_in_s) {
                (rel / f64::from(placement.fade_in_s)) as f32
            } else if placement.fade_out_s > 0.0 && rel > len - f64::from(placement.fade_out_s) {
                ((len - rel) / f64::from(placement.fade_out_s)) as f32
            } else {
                1.0
            };
            let (l, r) = read(source, f64::from(placement.offset_s) + rel);
            let gain = placement.gain * placement.track_gain * fade;
            let pan = placement.track_pan.clamp(-1.0, 1.0);
            let angle = (pan + 1.0) * std::f32::consts::FRAC_PI_4;
            // Equal-power pan, scaled so a centred clip keeps its level.
            left += l * gain * angle.cos() * std::f32::consts::SQRT_2;
            right += r * gain * angle.sin() * std::f32::consts::SQRT_2;
        }
        (left, right)
    }
}

/// Read one stereo sample from a buffer at a time in seconds, interpolating between frames.
fn read(source: &AudioBuffer, time_s: f64) -> (f32, f32) {
    let frames = source.frames();
    if frames == 0 || time_s < 0.0 || source.sample_rate == 0 {
        return (0.0, 0.0);
    }
    let position = time_s * f64::from(source.sample_rate);
    let index = position.floor() as u64;
    if index >= frames {
        return (0.0, 0.0);
    }
    let fraction = (position - index as f64) as f32;
    let next = (index + 1).min(frames - 1);
    let at = |frame: u64, channel: usize| -> f32 {
        let i = (frame * u64::from(source.channels) + channel as u64) as usize;
        source.data.get(i).copied().unwrap_or(0.0)
    };
    let lerp = |a: f32, b: f32| a + (b - a) * fraction;
    let left = lerp(at(index, 0), at(next, 0));
    let right = if source.channels > 1 {
        lerp(at(index, 1), at(next, 1))
    } else {
        left
    };
    (left, right)
}

/// Split a word into the sounds a mouth makes for it, longest digraph first.
fn sounds_of(word: &str) -> Vec<String> {
    const DIGRAPHS: [&str; 14] = [
        "th", "oo", "ee", "ou", "ow", "oa", "aw", "ar", "or", "ae", "ea", "ie", "ah", "oh",
    ];
    let lower = word.to_ascii_lowercase();
    let chars: Vec<char> = lower.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        if !chars[i].is_ascii_alphabetic() {
            i += 1;
            continue;
        }
        if i + 1 < chars.len() {
            let pair: String = chars[i..i + 2].iter().collect();
            if DIGRAPHS.contains(&pair.as_str()) {
                out.push(pair);
                i += 2;
                continue;
            }
        }
        out.push(chars[i].to_string());
        i += 1;
    }
    out
}

impl SoundEngine for Mixer {
    fn load(&mut self, id: SoundId, pcm: AudioBuffer) -> Result<SoundInfo> {
        if pcm.sample_rate == 0 || pcm.channels == 0 {
            return Err(PegbarError::invalid(
                "a sound needs a sample rate and at least one channel",
            ));
        }
        let info = SoundInfo {
            id,
            sample_rate: pcm.sample_rate,
            channels: pcm.channels,
            frames: pcm.frames(),
            seconds: pcm.seconds(),
        };
        self.sounds.insert(id, pcm);
        self.generation += 1;
        Ok(info)
    }

    fn unload(&mut self, id: SoundId) {
        if self.sounds.remove(&id).is_some() {
            self.generation += 1;
        }
    }

    fn info(&self, id: SoundId) -> Option<SoundInfo> {
        self.sounds.get(&id).map(|pcm| SoundInfo {
            id,
            sample_rate: pcm.sample_rate,
            channels: pcm.channels,
            frames: pcm.frames(),
            seconds: pcm.seconds(),
        })
    }

    fn pcm(&self, id: SoundId) -> Option<&AudioBuffer> {
        self.sounds.get(&id)
    }

    fn peaks(&self, id: SoundId, buckets: usize) -> Vec<f32> {
        if buckets == 0 {
            return Vec::new();
        }
        let Some(source) = self.sounds.get(&id) else {
            return vec![0.0; buckets];
        };
        let frames = source.frames() as usize;
        if frames == 0 {
            return vec![0.0; buckets];
        }
        let per = frames.div_ceil(buckets).max(1);
        (0..buckets)
            .map(|bucket| {
                let start = bucket * per;
                if start >= frames {
                    return 0.0;
                }
                let end = (start + per).min(frames);
                let from = start * source.channels as usize;
                let to = end * source.channels as usize;
                source.data[from..to]
                    .iter()
                    .fold(0.0f32, |peak, sample| peak.max(sample.abs()))
            })
            .collect()
    }

    fn placements(&self, film: &Film, scene: SceneId) -> Vec<ClipPlacement> {
        let Ok((start, length)) = Self::window(film, scene) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for track in &film.sound.tracks {
            if track.muted {
                continue;
            }
            for clip in &track.clips {
                if clip.start_frame < start || clip.start_frame >= start + length {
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
        let (start, length) = Self::window(film, scene)?;
        if frame >= length {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame,
                len: length,
            });
        }
        let placements = self.placements(film, scene);
        let frame_seconds = film.fps.frame_seconds();
        let base = f64::from(start + frame) * frame_seconds;
        for (i, sample) in out.chunks_exact_mut(2).enumerate() {
            let time = base + i as f64 / f64::from(self.rate);
            let (left, right) = self.sample_at(film, &placements, time);
            sample[0] = left;
            sample[1] = right;
        }
        Ok(())
    }

    fn mix_scene(&mut self, film: &Film, scene: SceneId, sample_rate: u32) -> Result<AudioBuffer> {
        let (start, length) = Self::window(film, scene)?;
        if sample_rate == 0 {
            return Err(PegbarError::invalid("a mix needs a sample rate"));
        }
        let placements = self.placements(film, scene);
        let frame_seconds = film.fps.frame_seconds();
        let frames = (f64::from(length) * frame_seconds * f64::from(sample_rate)).round() as u64;
        let mut data = vec![0.0f32; frames as usize * 2];
        let base = f64::from(start) * frame_seconds;
        for (i, sample) in data.chunks_exact_mut(2).enumerate() {
            let time = base + i as f64 / f64::from(sample_rate);
            let (left, right) = self.sample_at(film, &placements, time);
            sample[0] = left;
            sample[1] = right;
        }
        Ok(AudioBuffer {
            sample_rate,
            channels: 2,
            data,
        })
    }

    fn add_track(&mut self, film: &mut Film, name: String) -> Result<(TrackId, Op)> {
        let before = film.sound.clone();
        let id = film.next_track_id();
        film.sound.tracks.push(SoundTrack::new(id, name));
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
        film.sound.tracks.retain(|t| t.id != track);
        if film.sound.tracks.len() == count {
            return Err(PegbarError::invalid(format!("no sound track {track}")));
        }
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
            .find(|t| t.id == track)
            .ok_or_else(|| PegbarError::invalid(format!("no sound track {track}")))?;
        if let Some(name) = name {
            target.name = name;
        }
        if let Some(gain) = gain {
            target.gain = gain.clamp(0.0, 2.0);
        }
        if let Some(pan) = pan {
            target.pan = pan.clamp(-1.0, 1.0);
        }
        if let Some(muted) = muted {
            target.muted = muted;
        }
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
            .find(|t| t.id == track)
            .ok_or_else(|| PegbarError::invalid(format!("no sound track {track}")))?;
        target.clips.push(clip);
        target.clips.sort_by_key(|c| c.start_frame);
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
            .find(|t| t.id == track)
            .ok_or_else(|| PegbarError::invalid(format!("no sound track {track}")))?;
        let count = target.clips.len();
        target.clips.retain(|c| c.id != clip);
        if target.clips.len() == count {
            return Err(PegbarError::invalid(format!(
                "no clip {clip} on that track"
            )));
        }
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
            .find(|t| t.id == track)
            .ok_or_else(|| PegbarError::invalid(format!("no sound track {track}")))?;
        let slot = target
            .clips
            .iter_mut()
            .find(|c| c.id == clip.id)
            .ok_or_else(|| PegbarError::invalid(format!("no clip {} on that track", clip.id)))?;
        *slot = clip;
        target.clips.sort_by_key(|c| c.start_frame);
        Ok(Op::Sound {
            before,
            after: film.sound.clone(),
        })
    }

    fn add_cue(&mut self, film: &mut Film, scene: SceneId, cue: Cue) -> Result<Op> {
        let index = film
            .scenes
            .iter()
            .position(|s| s.id == scene)
            .ok_or(PegbarError::NoSuchScene(scene))?;
        let before = film.scenes[index].cues.clone();
        film.scenes[index].cues.push(cue);
        film.scenes[index].cues.sort_by_key(|c| c.frame);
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
            .position(|s| s.id == scene)
            .ok_or(PegbarError::NoSuchScene(scene))?;
        let before = film.scenes[index].cues.clone();
        let count = before.len();
        film.scenes[index].cues.retain(|c| c.id != cue);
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
        let Some(s) = film.scene(scene) else {
            return Viseme::Rest;
        };
        if frame >= s.length {
            return Viseme::Rest;
        }
        s.cues
            .iter()
            .filter(|c| c.kind == CueKind::Viseme && c.frame <= frame)
            .max_by_key(|c| c.frame)
            .and_then(|c| c.viseme)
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
        let index = film
            .scenes
            .iter()
            .position(|s| s.id == scene)
            .ok_or(PegbarError::NoSuchScene(scene))?;
        let length = film.scenes[index].length;
        let step = frames_per_syllable.round().max(1.0) as u32;
        let before = film.scenes[index].cues.clone();
        let mut cues = before.clone();
        let mut next_id = film.next_cue_id();
        let mut frame = start_frame;
        for word in text.split_whitespace() {
            for sound in sounds_of(word) {
                let Some(viseme) = Viseme::for_sound(&sound) else {
                    continue;
                };
                if frame >= length {
                    break;
                }
                cues.push(Cue {
                    id: next_id,
                    frame,
                    kind: CueKind::Viseme,
                    text: sound,
                    viseme: Some(viseme),
                });
                next_id = CueId(next_id.0 + 1);
                frame += step;
            }
            frame += 1;
        }
        cues.sort_by_key(|c| c.frame);
        film.scenes[index].cues = cues.clone();
        Ok(Op::Cues {
            scene,
            before,
            after: cues,
        })
    }

    fn invalidate(&mut self) {
        self.generation += 1;
    }
}

/// A mixer at the default rate.
pub fn mixer() -> Mixer {
    Mixer::default()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCENE: SceneId = SceneId(1);

    fn film() -> Film {
        Film::new("t", Fps::new(24, 1), Field::new(64, 64, 96.0), 48)
    }

    /// One second of a 440 Hz sine at `rate`, mono.
    fn sine(id: SoundId, rate: u32) -> (SoundId, AudioBuffer) {
        let frames = rate as usize;
        let data = (0..frames)
            .map(|i| (2.0 * std::f32::consts::PI * 440.0 * i as f32 / rate as f32).sin() * 0.5)
            .collect();
        (
            id,
            AudioBuffer {
                sample_rate: rate,
                channels: 1,
                data,
            },
        )
    }

    fn clip(id: ClipId, sound: SoundId, start_frame: u32) -> SoundClip {
        SoundClip {
            id,
            sound,
            start_frame,
            offset_s: 0.0,
            len_s: 0.5,
            gain: 1.0,
            fade_in_s: 0.0,
            fade_out_s: 0.0,
        }
    }

    #[test]
    fn loading_reports_the_buffer_and_unloading_forgets_it() {
        let mut mixer = Mixer::default();
        let (id, pcm) = sine(SoundId(1), 8_000);
        let info = mixer.load(id, pcm).expect("load");
        assert_eq!(info.frames, 8_000);
        assert!((info.seconds - 1.0).abs() < 1e-6);
        assert!(mixer.info(id).is_some());
        assert!(mixer.pcm(id).is_some());
        mixer.unload(id);
        assert!(mixer.info(id).is_none());
        assert_eq!(mixer.sound_ids(), Vec::<SoundId>::new());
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
    }

    #[test]
    fn peaks_follow_the_signal() {
        let mut mixer = Mixer::default();
        let (id, pcm) = sine(SoundId(1), 8_000);
        mixer.load(id, pcm).expect("load");
        let peaks = mixer.peaks(id, 8);
        assert_eq!(peaks.len(), 8);
        assert!(peaks.iter().all(|p| (*p - 0.5).abs() < 0.01), "{peaks:?}");
        assert!(mixer.peaks(SoundId(9), 4).iter().all(|p| *p == 0.0));
        assert!(mixer.peaks(id, 0).is_empty());
    }

    #[test]
    fn a_clip_sounds_from_its_start_frame() {
        let mut film = film();
        let mut mixer = Mixer::default();
        let (sound, pcm) = sine(SoundId(1), 48_000);
        mixer.load(sound, pcm).expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), sound, 24))
            .expect("clip");

        // The scene is two seconds; the clip starts one second in and plays for half a second.
        let mix = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let half = mix.data.len() / 2;
        let first = mix.data[..half].iter().fold(0.0f32, |m, s| m.max(s.abs()));
        let second = mix.data[half..].iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(first < 0.01, "silence before the clip: {first}");
        assert!(second > 0.4, "the clip sounds after it: {second}");
        let mut frame = vec![0.0f32; 2 * 2_000];
        mixer
            .mix_frame(&film, SCENE, 24, &mut frame)
            .expect("frame");
        let peak = frame.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(peak > 0.4, "the clip is audible on its frame: {peak}");
        assert!(mixer.mix_frame(&film, SCENE, 99, &mut [0.0; 4]).is_err());
    }

    #[test]
    fn pan_moves_the_signal_between_channels() {
        let mut film = film();
        let mut mixer = Mixer::default();
        let (sound, pcm) = sine(SoundId(1), 48_000);
        mixer.load(sound, pcm).expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), sound, 0))
            .expect("clip");
        mixer
            .set_track(&mut film, track, None, None, Some(-1.0), None)
            .expect("pan left");
        let mut out = vec![0.0f32; 2 * 4_000];
        mixer.mix_frame(&film, SCENE, 0, &mut out).expect("frame");
        let left: f32 = out.iter().step_by(2).map(|s| s.abs()).fold(0.0, f32::max);
        let right: f32 = out
            .iter()
            .skip(1)
            .step_by(2)
            .map(|s| s.abs())
            .fold(0.0, f32::max);
        assert!(left > 0.3, "left channel carries it: {left}");
        assert!(right < 0.05, "right channel is quiet: {right}");
    }

    #[test]
    fn a_muted_track_is_silent_and_a_fade_shapes_the_clip() {
        let mut film = film();
        let mut mixer = Mixer::default();
        let (sound, pcm) = sine(SoundId(1), 48_000);
        mixer.load(sound, pcm).expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(
                &mut film,
                track,
                SoundClip {
                    fade_in_s: 0.2,
                    ..clip(ClipId(1), sound, 0)
                },
            )
            .expect("clip");
        let mut out = vec![0.0f32; 2 * 2_000];
        mixer.mix_frame(&film, SCENE, 0, &mut out).expect("frame");
        let first = out[0].abs();
        let later = out[1_800].abs().max(out[1_801].abs());
        assert!(later > first, "the fade in rises: {first} then {later}");

        mixer
            .set_track(&mut film, track, None, None, None, Some(true))
            .expect("mute");
        let mut out = vec![0.0f32; 2 * 2_000];
        mixer.mix_frame(&film, SCENE, 0, &mut out).expect("frame");
        assert!(out.iter().all(|s| s.abs() < 1e-6), "muted");
    }

    #[test]
    fn track_and_clip_edits_are_undoable() {
        let mut film = film();
        let mut mixer = Mixer::default();
        let (track, op) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        assert_eq!(film.sound.tracks.len(), 1);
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
        assert!(film.sound.tracks.is_empty());
        assert!(mixer.remove_track(&mut film, track).is_err());
    }

    #[test]
    fn lip_sync_writes_mouth_shapes_and_viseme_at_reads_them() {
        let mut film = film();
        let mut mixer = Mixer::default();
        let op = mixer
            .lip_sync(&mut film, SCENE, 0, "boom", 2.0)
            .expect("lip sync");
        let cues: Vec<&Cue> = film.scenes[0]
            .cues
            .iter()
            .filter(|c| c.kind == CueKind::Viseme)
            .collect();
        assert_eq!(cues.len(), 3, "b, oo, m: {cues:?}");
        assert_eq!(cues[0].viseme, Some(Viseme::Closed));
        assert_eq!(cues[1].viseme, Some(Viseme::Oo));
        assert_eq!(cues[2].viseme, Some(Viseme::Closed));
        assert_eq!(mixer.viseme_at(&film, SCENE, 0), Viseme::Closed);
        assert_eq!(mixer.viseme_at(&film, SCENE, 2), Viseme::Oo);
        assert_eq!(mixer.viseme_at(&film, SCENE, 99), Viseme::Rest);
        assert!(matches!(op, Op::Cues { .. }));
    }

    #[test]
    fn lip_sync_stops_at_the_end_of_the_scene() {
        let mut film = film();
        let mut mixer = Mixer::default();
        mixer
            .lip_sync(&mut film, SCENE, 40, "a very long line of dialogue", 3.0)
            .expect("lip sync");
        assert!(film.scenes[0].cues.iter().all(|c| c.frame < 48));
    }

    #[test]
    fn cues_can_be_added_and_removed() {
        let mut film = film();
        let mut mixer = Mixer::default();
        let cue = Cue {
            id: CueId(1),
            frame: 6,
            kind: CueKind::Dialogue,
            text: "Hello".to_string(),
            viseme: None,
        };
        mixer.add_cue(&mut film, SCENE, cue.clone()).expect("add");
        assert_eq!(film.scenes[0].cues.len(), 1);
        mixer
            .remove_cue(&mut film, SCENE, CueId(1))
            .expect("remove");
        assert!(film.scenes[0].cues.is_empty());
        assert!(mixer.remove_cue(&mut film, SCENE, CueId(1)).is_err());
        assert!(mixer.add_cue(&mut film, SceneId(9), cue.clone()).is_err());
    }

    #[test]
    fn sounds_of_splits_digraphs() {
        assert_eq!(sounds_of("the"), vec!["th", "e"]);
        assert_eq!(sounds_of("Boom!"), vec!["b", "oo", "m"]);
        assert_eq!(sounds_of("a-b"), vec!["a", "b"]);
    }

    #[test]
    fn placements_only_include_the_scene_a_clip_starts_in() {
        let mut film = film();
        film.scenes
            .push(Scene::new(SceneId(2), "Two".to_string(), 24, film.field));
        let mut mixer = Mixer::default();
        let (sound, pcm) = sine(SoundId(1), 8_000);
        mixer.load(sound, pcm).expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), sound, 60))
            .expect("clip");
        assert!(mixer.placements(&film, SCENE).is_empty());
        assert_eq!(mixer.placements(&film, SceneId(2)).len(), 1);
        assert!(mixer.placements(&film, SceneId(9)).is_empty());
    }

    #[test]
    fn a_stereo_source_keeps_its_channels() {
        let source = AudioBuffer {
            sample_rate: 8_000,
            channels: 2,
            data: vec![0.5, -0.5, 0.5, -0.5],
        };
        assert_eq!(read(&source, 0.0), (0.5, -0.5));
        assert_eq!(read(&source, 1.0), (0.0, 0.0), "past the end");
        assert_eq!(read(&source, -1.0), (0.0, 0.0), "before the start");
    }
}
