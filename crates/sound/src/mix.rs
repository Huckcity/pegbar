//! Sample-accurate mixing, the soft limiter, peak/RMS measurement, and chunked playback.
//!
//! The scene is a sample grid: sample `n` of a scene sounds at
//! `scene_start_frame / fps + n / rate` seconds. A clip that starts on global frame `12` first
//! sounds on the first sample whose time is at or after `12 / fps`, so it lands on the same sample
//! whether the caller renders the whole scene at once or a chunk at a time.

use std::sync::Arc;

use pegbar_core::prelude::*;

use crate::Mixer;

/// The mix never leaves samples above this magnitude untouched. It is about -0.9 dBFS.
///
/// Below the threshold the mix is linear. Above it the signal is bent through `tanh` and
/// approaches 1.0 without reaching it, so overlapping clips at unity cannot clip `mix_scene`.
pub const LIMIT_THRESHOLD: f32 = 0.9;

/// Peak and RMS of a block of interleaved audio.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Levels {
    /// Largest absolute sample. A limited mix is at most 1.0.
    pub peak: f32,
    /// Root mean square across every channel.
    pub rms: f32,
}

impl Levels {
    /// Measure a buffer.
    pub fn of(buffer: &AudioBuffer) -> Levels {
        levels(&buffer.data)
    }
}

/// Measure interleaved samples.
pub(crate) fn levels(samples: &[f32]) -> Levels {
    if samples.is_empty() {
        return Levels::default();
    }
    let mut peak = 0.0f32;
    let mut sum = 0.0f64;
    for sample in samples {
        let value = if sample.is_finite() { *sample } else { 0.0 };
        peak = peak.max(value.abs());
        sum += f64::from(value) * f64::from(value);
    }
    Levels {
        peak,
        rms: (sum / samples.len() as f64).sqrt() as f32,
    }
}

/// Bend one sample through the limiter. Transparent at or below [`LIMIT_THRESHOLD`].
pub(crate) fn limit_sample(sample: f32) -> f32 {
    if !sample.is_finite() {
        return 0.0;
    }
    let magnitude = sample.abs();
    if magnitude <= LIMIT_THRESHOLD {
        return sample;
    }
    let over = (magnitude - LIMIT_THRESHOLD) / (1.0 - LIMIT_THRESHOLD);
    let shaped = LIMIT_THRESHOLD + (1.0 - LIMIT_THRESHOLD) * over.tanh();
    let shaped = shaped.clamp(-1.0, 1.0);
    if sample < 0.0 {
        -shaped
    } else {
        shaped
    }
}

/// Limit every sample in place.
pub(crate) fn limit_in_place(samples: &mut [f32]) {
    for sample in samples {
        *sample = limit_sample(*sample);
    }
}

/// The frame range a scene covers, as `(first global frame, length in frames)`.
pub(crate) fn scene_window(film: &Film, scene: SceneId) -> Result<(u32, u32)> {
    let Some(found) = film.scene(scene) else {
        return Err(PegbarError::NoSuchScene(scene));
    };
    Ok((film.scene_start(scene), found.length))
}

/// A scene's length in samples at `rate`, rounded to the nearest sample.
pub(crate) fn scene_samples(length: u32, fps: Fps, rate: u32) -> u64 {
    let num = u128::from(length) * u128::from(rate) * u128::from(fps.den);
    let den = u128::from(fps.num.max(1));
    ((num + den / 2) / den) as u64
}

/// The first sample of a scene-local frame, rounded down.
fn frame_sample(frame: u32, fps: Fps, rate: u32) -> u64 {
    let num = u128::from(frame) * u128::from(rate) * u128::from(fps.den);
    (num / u128::from(fps.num.max(1))) as u64
}

/// The first sample of a clip that starts `frames` after the scene, rounded up.
fn clip_first_sample(frames: u32, fps: Fps, rate: u32) -> u64 {
    let num = u128::from(frames) * u128::from(rate) * u128::from(fps.den);
    let den = u128::from(fps.num.max(1));
    num.div_ceil(den) as u64
}

/// The sample timeline of one scene.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Timeline {
    /// The scene's first global frame.
    pub scene_start: u32,
    /// The film's rate.
    pub fps: Fps,
    /// The output sample rate.
    pub rate: u32,
    /// The scene's length in samples.
    pub total: u64,
}

impl Timeline {
    pub(crate) fn new(scene_start: u32, length: u32, fps: Fps, rate: u32) -> Timeline {
        Timeline {
            scene_start,
            fps,
            rate,
            total: scene_samples(length, fps, rate),
        }
    }
}

/// One clip resolved for rendering: its buffer and every level already worked out.
#[derive(Debug)]
pub(crate) struct Resolved {
    source: Arc<AudioBuffer>,
    start_frame: u32,
    offset_s: f32,
    len_s: f32,
    gain_left: f32,
    gain_right: f32,
    fade_in_s: f32,
    fade_out_s: f32,
}

impl Resolved {
    fn new(source: Arc<AudioBuffer>, clip: &SoundClip, track: &SoundTrack) -> Resolved {
        let pan = if track.pan.is_finite() {
            track.pan.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        let angle = (pan + 1.0) * std::f32::consts::FRAC_PI_4;
        let gain = if clip.gain.is_finite() {
            clip.gain
        } else {
            0.0
        } * if track.gain.is_finite() {
            track.gain
        } else {
            0.0
        };
        Resolved {
            source,
            start_frame: clip.start_frame,
            offset_s: clip.offset_s.max(0.0),
            len_s: clip.len_s.max(0.0),
            // Equal-power pan, scaled so a centred clip keeps its level.
            gain_left: gain * angle.cos() * std::f32::consts::SQRT_2,
            gain_right: gain * angle.sin() * std::f32::consts::SQRT_2,
            fade_in_s: clip.fade_in_s.max(0.0),
            fade_out_s: clip.fade_out_s.max(0.0),
        }
    }

    /// The scene-local sample range this clip occupies, `[first, end)`.
    fn bounds(&self, timeline: &Timeline) -> (u64, u64) {
        if self.len_s <= 0.0 {
            return (0, 0);
        }
        let frames_in = self.start_frame - timeline.scene_start;
        let first = clip_first_sample(frames_in, timeline.fps, timeline.rate);
        let length = (f64::from(self.len_s) * f64::from(timeline.rate)).round();
        let length = if length.is_finite() && length > 0.0 {
            length as u64
        } else {
            0
        };
        (first, first.saturating_add(length))
    }
}

/// Visit every unmuted clip that starts in a scene, resolving its sound if it is loaded.
pub(crate) fn for_each_placement(
    mixer: &Mixer,
    film: &Film,
    start: u32,
    length: u32,
    mut visit: impl FnMut(Resolved),
) {
    for track in &film.sound.tracks {
        if track.muted {
            continue;
        }
        for clip in &track.clips {
            if clip.start_frame < start || clip.start_frame >= start.saturating_add(length) {
                continue;
            }
            if let Some(loaded) = mixer.sounds.get(&clip.sound) {
                visit(Resolved::new(loaded.pcm.clone(), clip, track));
            }
        }
    }
}

/// Collect the scene's clips, for playback.
pub(crate) fn resolve(mixer: &Mixer, film: &Film, scene: SceneId) -> Result<Vec<Resolved>> {
    let (start, length) = scene_window(film, scene)?;
    let mut placements = Vec::new();
    for_each_placement(mixer, film, start, length, |placement| {
        placements.push(placement)
    });
    Ok(placements)
}

/// Read one stereo sample from a buffer at a fractional frame position.
fn read_at(source: &AudioBuffer, frame_position: f64) -> (f32, f32) {
    let frames = source.frames();
    if frames == 0 || !frame_position.is_finite() || frame_position < 0.0 {
        return (0.0, 0.0);
    }
    let index = frame_position.floor() as u64;
    if index >= frames {
        return (0.0, 0.0);
    }
    let fraction = (frame_position - index as f64) as f32;
    let next = (index + 1).min(frames - 1);
    let channels = source.channels.max(1) as usize;
    let here = index as usize * channels;
    let there = next as usize * channels;
    let data = &source.data;
    let left = data[here] + (data[there] - data[here]) * fraction;
    let right = if channels > 1 {
        data[here + 1] + (data[there + 1] - data[here + 1]) * fraction
    } else {
        left
    };
    (left, right)
}

/// Add one clip's samples to a scene-local output range.
fn render_placement(placement: &Resolved, timeline: &Timeline, origin: u64, out: &mut [f32]) {
    let (first, end) = placement.bounds(timeline);
    let out_end = origin
        .saturating_add((out.len() / 2) as u64)
        .min(timeline.total);
    let from = first.max(origin);
    let to = end.min(out_end);
    if from >= to {
        return;
    }
    let source = placement.source.as_ref();
    if source.frames() == 0 {
        return;
    }

    let inv_rate = 1.0 / f64::from(timeline.rate);
    let seconds_per_frame = 1.0 / timeline.fps.as_f64().max(1e-6);
    let clip_start_s = f64::from(placement.start_frame - timeline.scene_start) * seconds_per_frame;
    let fade_in_s = f64::from(placement.fade_in_s);
    let fade_out_s = f64::from(placement.fade_out_s);
    let len_s = f64::from(placement.len_s);
    let fade_out_start_s = len_s - fade_out_s;
    let source_rate = f64::from(source.sample_rate);

    let left_gain = placement.gain_left;
    let right_gain = placement.gain_right;

    for sample in from..to {
        let raw = sample as f64 * inv_rate - clip_start_s;
        // `first` is the first sample at or after the clip's start. Rounding can put its
        // computed time a hair before the clip, so clamp the first sample to zero rather than
        // drop it and start the clip one sample late.
        let rel_s = if raw < 0.0 { 0.0 } else { raw };
        if rel_s >= len_s {
            break;
        }
        let shape = if placement.fade_in_s > 0.0 && rel_s < fade_in_s {
            (rel_s / fade_in_s) as f32
        } else if placement.fade_out_s > 0.0 && rel_s > fade_out_start_s {
            ((len_s - rel_s) / fade_out_s) as f32
        } else {
            1.0
        };
        let source_position = (f64::from(placement.offset_s) + rel_s) * source_rate;
        let (left, right) = read_at(source, source_position);
        let at = ((sample - origin) as usize) * 2;
        out[at] += left * left_gain * shape;
        out[at + 1] += right * right_gain * shape;
    }
}

/// Mix a whole scene into interleaved stereo at `sample_rate`.
pub(crate) fn mix_scene(
    mixer: &Mixer,
    film: &Film,
    scene: SceneId,
    sample_rate: u32,
) -> Result<AudioBuffer> {
    if sample_rate == 0 {
        return Err(PegbarError::invalid("a mix needs a sample rate"));
    }
    let (start, length) = scene_window(film, scene)?;
    let timeline = Timeline::new(start, length, film.fps, sample_rate);
    let samples = usize::try_from(timeline.total)
        .ok()
        .and_then(|frames| frames.checked_mul(2))
        .ok_or_else(|| {
            PegbarError::OutOfMemory(
                "the scene's mix does not fit in this address space".to_string(),
            )
        })?;
    let mut data = vec![0.0f32; samples];
    for_each_placement(mixer, film, start, length, |placement| {
        render_placement(&placement, &timeline, 0, &mut data);
    });
    limit_in_place(&mut data);
    Ok(AudioBuffer {
        sample_rate,
        channels: 2,
        data,
    })
}

/// Mix `out.len()/2` samples starting at the first sample of a frame.
pub(crate) fn mix_frame(
    mixer: &Mixer,
    film: &Film,
    scene: SceneId,
    frame: u32,
    out: &mut [f32],
) -> Result<()> {
    let (start, length) = scene_window(film, scene)?;
    if frame >= length {
        return Err(PegbarError::FrameOutOfRange {
            scene,
            frame,
            len: length,
        });
    }
    let rate = mixer.rate;
    let timeline = Timeline::new(start, length, film.fps, rate);
    let frames = out.len() / 2;
    let written = &mut out[..frames * 2];
    written.fill(0.0);
    let origin = frame_sample(frame, film.fps, rate);
    for_each_placement(mixer, film, start, length, |placement| {
        render_placement(&placement, &timeline, origin, written);
    });
    limit_in_place(written);
    Ok(())
}

/// A scene rendered as consecutive chunks, for playback that starts at once and stays bounded.
///
/// `Playback` pre-resolves the scene's clips once. Every `next_into` call after that is
/// allocation free, so a host can render quarter-second chunks into a ring of Web Audio buffers
/// ahead of the playhead without the engine allocating per video frame.
#[derive(Debug)]
pub struct Playback {
    placements: Vec<Resolved>,
    timeline: Timeline,
    scene: SceneId,
    length: u32,
    position: u64,
}

impl Playback {
    pub(crate) fn new(
        mixer: &Mixer,
        film: &Film,
        scene: SceneId,
        sample_rate: u32,
    ) -> Result<Playback> {
        if sample_rate == 0 {
            return Err(PegbarError::invalid("playback needs a sample rate"));
        }
        let (start, length) = scene_window(film, scene)?;
        let placements = resolve(mixer, film, scene)?;
        Ok(Playback {
            placements,
            timeline: Timeline::new(start, length, film.fps, sample_rate),
            scene,
            length,
            position: 0,
        })
    }

    /// The rate the mix is rendered at.
    pub fn sample_rate(&self) -> u32 {
        self.timeline.rate
    }

    /// The scene's length in samples per channel.
    pub fn total_samples(&self) -> u64 {
        self.timeline.total
    }

    /// The sample the next chunk starts on.
    pub fn position(&self) -> u64 {
        self.position
    }

    /// The scene-local frame the playhead is on.
    pub fn frame(&self) -> u32 {
        let exact =
            self.position as f64 * self.timeline.fps.as_f64() / f64::from(self.timeline.rate);
        let mut frame = exact.floor().max(0.0) as u32;
        // Frame starts are rounded down to a sample, so the sample at a frame start can sit a
        // hair before the frame's exact time. Step onto the frame whose first sample this is.
        if frame + 1 < self.length
            && frame_sample(frame + 1, self.timeline.fps, self.timeline.rate) <= self.position
        {
            frame += 1;
        }
        frame.min(self.length.saturating_sub(1))
    }

    /// Move the playhead to the first sample of `frame`.
    pub fn seek_frame(&mut self, frame: u32) -> Result<()> {
        if frame >= self.length {
            return Err(PegbarError::FrameOutOfRange {
                scene: self.scene,
                frame,
                len: self.length,
            });
        }
        self.position = frame_sample(frame, self.timeline.fps, self.timeline.rate);
        Ok(())
    }

    /// Move the playhead to a scene sample. Samples past the end are clamped to the end.
    pub fn seek_sample(&mut self, sample: u64) {
        self.position = sample.min(self.timeline.total);
    }

    /// Render from `first_sample` into `out`, returning the samples per channel written.
    ///
    /// This does not allocate and does not move the playhead, so a host can prefetch ahead.
    pub fn render_into(&self, first_sample: u64, out: &mut [f32]) -> usize {
        let frames = out.len() / 2;
        let available = self.timeline.total.saturating_sub(first_sample);
        let written = frames.min(available as usize);
        let slice = &mut out[..written * 2];
        slice.fill(0.0);
        for placement in &self.placements {
            render_placement(placement, &self.timeline, first_sample, slice);
        }
        limit_in_place(slice);
        written
    }

    /// Render the next chunk into `out` and advance the playhead.
    pub fn next_into(&mut self, out: &mut [f32]) -> usize {
        let written = self.render_into(self.position, out);
        self.position += written as u64;
        written
    }

    /// Render the next `frames` samples into a fresh buffer. One allocation per chunk.
    pub fn next_chunk(&mut self, frames: usize) -> Result<AudioBuffer> {
        let remaining = usize::try_from(self.timeline.total - self.position).unwrap_or(usize::MAX);
        let frames = frames.min(remaining);
        let mut buffer = AudioBuffer::silent(self.timeline.rate, 2, frames as u64);
        let written = self.next_into(&mut buffer.data);
        buffer.data.truncate(written * 2);
        Ok(buffer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::*;

    const SCENE: SceneId = SceneId(1);

    #[test]
    fn the_limiter_is_transparent_below_the_threshold_and_never_passes_unity() {
        for sample in [-0.9f32, -0.5, 0.0, 0.25, 0.9] {
            assert_eq!(limit_sample(sample), sample);
        }
        for sample in [-100.0f32, -2.0, -0.91, 0.91, 2.0, 100.0] {
            let limited = limit_sample(sample);
            assert!(limited.is_finite());
            assert!(limited.abs() <= 1.0, "{sample} became {limited}");
            assert!(limited.signum() == sample.signum());
        }
        assert!(limit_sample(f32::NAN) == 0.0);
    }

    #[test]
    fn a_sixty_second_scene_mixes_in_one_allocation() {
        let mut film = film_with(1440, 24);
        let mut mixer = Mixer::default();
        let source = constant(SoundId(1), 48_000, 2, 0.5, 48_000 * 60);
        mixer.load(SoundId(1), source).expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Bed".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 0, 60.0))
            .expect("clip");

        let started = std::time::Instant::now();
        let (mixed, allocations) = crate::alloc_probe::measure(|| {
            mixer
                .mix_scene(&film, SCENE, 48_000)
                .expect("sixty seconds")
        });
        let elapsed = started.elapsed();
        println!(
            "60 s at 48 kHz stereo: {} frames in {elapsed:?} ({allocations} allocations)",
            mixed.frames()
        );
        assert_eq!(mixed.frames(), 48_000 * 60);
        assert!(mixed.peak() <= 1.0);
        assert!(
            allocations <= 1,
            "the mix should allocate only its output, not per sample or per frame: {allocations}"
        );
        if !cfg!(debug_assertions) {
            assert!(
                elapsed < std::time::Duration::from_millis(200),
                "60 s of stereo should render in under 200 ms: {elapsed:?}"
            );
        }
    }

    #[test]
    fn moving_a_clip_moves_its_sound() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Sfx".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 0, 0.5))
            .expect("clip");
        mixer
            .set_clip(&mut film, track, clip(ClipId(1), SoundId(1), 12, 0.5))
            .expect("move");
        let mixed = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let first = mixed
            .data
            .chunks_exact(2)
            .position(|sample| sample[0].abs() > 0.1)
            .expect("audible");
        assert_eq!(first, 24_000);
    }

    #[test]
    fn a_clip_on_frame_twelve_lands_on_sample_twenty_four_thousand() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Sfx".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 12, 0.5))
            .expect("clip");

        let mixed = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let first = mixed
            .data
            .chunks_exact(2)
            .position(|sample| sample[0].abs() > 0.1)
            .expect("the clip is audible");
        assert_eq!(first, 24_000);
        assert!(mixed.data[..24_000 * 2].iter().all(|s| *s == 0.0));

        // 30 fps: frame 12 is 0.4 seconds, 19200 samples.
        film.fps = Fps::new(30, 1);
        let mixed = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let first = mixed
            .data
            .chunks_exact(2)
            .position(|sample| sample[0].abs() > 0.1)
            .expect("the clip is audible");
        assert_eq!(first, 19_200);

        // 29.97 fps: 12 / 29.97 seconds is 19219.2 samples, so the clip starts on 19220.
        film.fps = Fps::new(30_000, 1_001);
        let mixed = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let first = mixed
            .data
            .chunks_exact(2)
            .position(|sample| sample[0].abs() > 0.1)
            .expect("the clip is audible");
        assert_eq!(first, 19_220);
    }

    #[test]
    fn chunk_boundaries_do_not_move_a_clip() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Sfx".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 12, 0.5))
            .expect("clip");

        for chunk in [333usize, 1_000, 1_024, 4_096, 48_000] {
            let mut playback = mixer.playback(&film, SCENE, 48_000).expect("playback");
            let mut heard_at = None;
            let mut at = 0u64;
            let mut buffer = vec![0.0f32; chunk * 2];
            while at < playback.total_samples() {
                let written = playback.next_into(&mut buffer);
                if written == 0 {
                    break;
                }
                if heard_at.is_none() {
                    if let Some(offset) = buffer[..written * 2]
                        .chunks_exact(2)
                        .position(|sample| sample[0].abs() > 0.1)
                    {
                        heard_at = Some(at + offset as u64);
                    }
                }
                at += written as u64;
            }
            assert_eq!(heard_at, Some(24_000), "chunk size {chunk}");
            assert_eq!(playback.position(), playback.total_samples());
        }
    }

    #[test]
    fn playback_matches_the_whole_scene_mix_sample_for_sample() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), sine(SoundId(1), 48_000, 0.5, 1.0))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(
                &mut film,
                track,
                SoundClip {
                    fade_in_s: 0.1,
                    fade_out_s: 0.1,
                    ..clip(ClipId(1), SoundId(1), 11, 0.75)
                },
            )
            .expect("clip");
        let whole = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let mut playback = mixer.playback(&film, SCENE, 48_000).expect("playback");
        let mut assembled = Vec::new();
        loop {
            let chunk = playback.next_chunk(777).expect("chunk");
            if chunk.data.is_empty() {
                break;
            }
            assembled.extend_from_slice(&chunk.data);
        }
        assert_eq!(assembled.len(), whole.data.len());
        for (a, b) in assembled.iter().zip(&whole.data) {
            assert!((a - b).abs() < 1e-6, "{a} against {b}");
        }
    }

    #[test]
    fn a_frame_at_a_time_matches_the_scene() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), sine(SoundId(1), 48_000, 0.4, 0.7))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(
                &mut film,
                track,
                SoundClip {
                    fade_in_s: 0.05,
                    ..clip(ClipId(1), SoundId(1), 12, 0.5)
                },
            )
            .expect("clip");
        let whole = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let mut frame = vec![0.0f32; 2_000 * 2];
        for at in 12..36u32 {
            mixer
                .mix_frame(&film, SCENE, at, &mut frame)
                .expect("frame");
            let first = at as usize * 2_000 * 2;
            for (a, b) in frame.iter().zip(&whole.data[first..first + 4_000]) {
                assert!((a - b).abs() < 1e-6, "frame {at}: {a} against {b}");
            }
        }
    }

    #[test]
    fn mixing_a_frame_allocates_nothing() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), sine(SoundId(1), 48_000, 0.4, 1.0))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 0, 1.0))
            .expect("clip");
        let mut out = vec![0.0f32; 2_000 * 2];
        let ((), allocations) = crate::alloc_probe::measure(|| {
            mixer.mix_frame(&film, SCENE, 10, &mut out).expect("frame");
        });
        assert_eq!(allocations, 0, "no per-frame allocation");

        let mut playback = mixer.playback(&film, SCENE, 48_000).expect("playback");
        let ((), allocations) = crate::alloc_probe::measure(|| {
            playback.next_into(&mut out);
        });
        assert_eq!(allocations, 0, "no allocation in a playback chunk");
    }

    #[test]
    fn levels_measure_peak_and_rms() {
        let buffer = AudioBuffer {
            sample_rate: 48_000,
            channels: 2,
            data: vec![0.5, -0.5, 0.5, -0.5],
        };
        let measured = Levels::of(&buffer);
        assert!((measured.peak - 0.5).abs() < 1e-6);
        assert!((measured.rms - 0.5).abs() < 1e-6);
        assert_eq!(Levels::of(&AudioBuffer::silent(48_000, 2, 0)).peak, 0.0);
    }

    #[test]
    fn overlapping_unity_clips_do_not_clip() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        for id in 1..=8u64 {
            mixer
                .load(SoundId(id), constant(SoundId(id), 48_000, 1, 1.0, 48_000))
                .expect("load");
        }
        let (track, _) = mixer
            .add_track(&mut film, "Stack".to_string())
            .expect("track");
        for id in 1..=8u64 {
            mixer
                .add_clip(&mut film, track, clip(ClipId(id), SoundId(id), 0, 1.0))
                .expect("clip");
        }
        let mixed = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let levels = Levels::of(&mixed);
        assert!(levels.peak <= 1.0, "peak {}", levels.peak);
        assert!(
            levels.peak > 0.95,
            "the loud mix is still loud: {}",
            levels.peak
        );
        assert!(levels.rms <= 1.0);
        assert!(mixed.data.iter().all(|sample| sample.is_finite()));
    }

    #[test]
    fn peak_and_rms_are_reported_for_a_scene_mix() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.25, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Bed".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 0, 1.0))
            .expect("clip");
        let (mixed, levels) = mixer.mix_scene_levels(&film, SCENE, 48_000).expect("mix");
        assert!((levels.peak - Levels::of(&mixed).peak).abs() < 1e-7);
        assert!((levels.rms - Levels::of(&mixed).rms).abs() < 1e-7);
        assert!((levels.peak - 0.25).abs() < 1e-6);
        assert!((levels.rms - 0.25).abs() < 1e-6);
        let source = mixer.sound_levels(SoundId(1)).expect("loaded");
        assert!((source.peak - 0.25).abs() < 1e-7);
        assert!((source.rms - 0.25).abs() < 1e-7);
    }

    #[test]
    fn a_centred_clip_keeps_its_level_and_pan_moves_it() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 0, 1.0))
            .expect("clip");
        let mut out = vec![0.0f32; 4_000];
        mixer.mix_frame(&film, SCENE, 0, &mut out).expect("frame");
        assert!((out[0] - 0.5).abs() < 1e-6);
        assert!((out[1] - 0.5).abs() < 1e-6);

        mixer
            .set_track(&mut film, track, None, None, Some(1.0), None)
            .expect("pan right");
        mixer.mix_frame(&film, SCENE, 0, &mut out).expect("frame");
        assert!(out[0].abs() < 1e-6, "left is quiet: {}", out[0]);
        assert!(out[1] > 0.6, "right carries it: {}", out[1]);
    }

    #[test]
    fn fades_shape_the_clip() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(
                &mut film,
                track,
                SoundClip {
                    fade_in_s: 0.25,
                    fade_out_s: 0.25,
                    ..clip(ClipId(1), SoundId(1), 0, 0.5)
                },
            )
            .expect("clip");
        let mixed = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        let at = |seconds: f64| mixed.data[(seconds * 48_000.0) as usize * 2];
        assert!(at(0.0).abs() < 1e-4, "starts at nothing: {}", at(0.0));
        assert!(
            (at(0.125) - 0.25).abs() < 1e-3,
            "half way up: {}",
            at(0.125)
        );
        assert!((at(0.25) - 0.5).abs() < 1e-3, "full: {}", at(0.25));
        assert!(
            (at(0.375) - 0.25).abs() < 1e-3,
            "half way down: {}",
            at(0.375)
        );
        assert!(at(0.5).abs() < 1e-4, "ends at nothing: {}", at(0.5));
    }

    #[test]
    fn gain_scales_a_clip_and_a_track() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.4, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(
                &mut film,
                track,
                SoundClip {
                    gain: 0.5,
                    ..clip(ClipId(1), SoundId(1), 0, 1.0)
                },
            )
            .expect("clip");
        let mut out = vec![0.0f32; 2_000];
        mixer.mix_frame(&film, SCENE, 0, &mut out).expect("frame");
        assert!((out[0] - 0.2).abs() < 1e-6, "clip gain: {}", out[0]);
        mixer
            .set_track(&mut film, track, None, Some(0.5), None, None)
            .expect("track gain");
        mixer.mix_frame(&film, SCENE, 0, &mut out).expect("frame");
        assert!((out[0] - 0.1).abs() < 1e-6, "track gain: {}", out[0]);
    }

    #[test]
    fn muted_tracks_and_unloaded_sounds_are_silent() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 0, 1.0))
            .expect("clip");
        mixer
            .add_clip(&mut film, track, clip(ClipId(2), SoundId(9), 0, 1.0))
            .expect("clip");
        mixer
            .set_track(&mut film, track, None, None, None, Some(true))
            .expect("mute");
        let mut out = vec![0.0f32; 2_000];
        mixer.mix_frame(&film, SCENE, 0, &mut out).expect("frame");
        assert!(out.iter().all(|s| *s == 0.0));
    }

    #[test]
    fn a_sound_with_a_different_rate_is_resampled_by_interpolation() {
        let mut film = film_with(24, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 24_000, 1, 0.5, 24_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Voice".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 0, 1.0))
            .expect("clip");
        let mixed = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");
        assert!((mixed.data[0] - 0.5).abs() < 1e-6);
        assert!((mixed.data[1] - 0.5).abs() < 1e-6);
        assert!(mixed.data.iter().all(|s| (*s - 0.5).abs() < 1e-6));
    }

    #[test]
    fn scenes_start_where_the_sheet_says() {
        let mut film = film_with(24, 24);
        film.scenes
            .push(Scene::new(SceneId(2), "Two".to_string(), 24, film.field));
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Bed".to_string())
            .expect("track");
        // A clip at global frame 30 starts 6 frames into scene 2.
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 30, 0.5))
            .expect("clip");
        assert!(mixer
            .mix_scene(&film, SCENE, 48_000)
            .expect("scene one")
            .data
            .iter()
            .all(|s| *s == 0.0));
        let second = mixer
            .mix_scene(&film, SceneId(2), 48_000)
            .expect("scene two");
        let first = second
            .data
            .chunks_exact(2)
            .position(|sample| sample[0].abs() > 0.1)
            .expect("audible");
        assert_eq!(first, 6 * 2_000);
    }

    #[test]
    fn seeking_and_frame_reporting_agree_on_a_fractional_rate() {
        let mut film = film_with(48, 24);
        film.fps = Fps::new(30_000, 1_001);
        let mixer = Mixer::default();
        let mut playback = mixer.playback(&film, SCENE, 48_000).expect("playback");
        playback.seek_frame(12).expect("seek");
        assert_eq!(playback.frame(), 12);
        assert_eq!(playback.position(), 19_219);
        playback.seek_frame(0).expect("seek");
        assert_eq!(playback.frame(), 0);
        assert_eq!(playback.position(), 0);
        assert!(playback.seek_frame(48).is_err());
    }

    #[test]
    fn a_playback_chunk_costs_one_allocation_and_the_next_chunks_none() {
        let mut film = film_with(48, 24);
        let mut mixer = Mixer::default();
        mixer
            .load(SoundId(1), constant(SoundId(1), 48_000, 1, 0.5, 48_000))
            .expect("load");
        let (track, _) = mixer
            .add_track(&mut film, "Bed".to_string())
            .expect("track");
        mixer
            .add_clip(&mut film, track, clip(ClipId(1), SoundId(1), 0, 1.0))
            .expect("clip");
        let mut playback = mixer.playback(&film, SCENE, 48_000).expect("playback");
        let (chunk, allocations) =
            crate::alloc_probe::measure(|| playback.next_chunk(12_000).expect("chunk"));
        assert_eq!(chunk.frames(), 12_000);
        assert_eq!(allocations, 1, "one buffer per chunk");
        let mut out = vec![0.0f32; 12_000 * 2];
        let (_, allocations) = crate::alloc_probe::measure(|| playback.next_into(&mut out));
        assert_eq!(allocations, 0, "the next chunk reuses the caller's buffer");
    }

    #[test]
    fn reading_a_stereo_source_keeps_its_channels() {
        let source = AudioBuffer {
            sample_rate: 8_000,
            channels: 2,
            data: vec![0.5, -0.5, 0.5, -0.5],
        };
        assert_eq!(read_at(&source, 0.0), (0.5, -0.5));
        assert_eq!(read_at(&source, 0.5), (0.5, -0.5));
        assert_eq!(read_at(&source, 2.0), (0.0, 0.0), "past the end");
        assert_eq!(read_at(&source, -1.0), (0.0, 0.0), "before the start");
        assert_eq!(read_at(&source, f64::NAN), (0.0, 0.0));
    }
}
