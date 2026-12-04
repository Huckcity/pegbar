//! Capturing a scratch track.
//!
//! The engine never opens a microphone. The browser asks the person for permission, captures on
//! the `AudioContext` the film is playing through, and pushes the interleaved samples here. The
//! capture starts only after a real press: [`Recorder::start`] consumes a [`UserGesture`], which a
//! host builds only from the event handler for the person's Record action. An automated run has
//! no gesture to pass, so it cannot record.

use pegbar_core::prelude::*;

/// The name of the track a scratch recording lands on.
pub const SCRATCH_TRACK: &str = "Scratch";

/// How a capture is taken: its rate, its channel count and its memory bound.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CaptureOptions {
    /// Samples per second the host opens the microphone at.
    pub sample_rate: u32,
    /// Channels in the capture, 1 to 8.
    pub channels: u16,
    /// The longest take allowed, in seconds.
    pub max_seconds: f64,
}

impl CaptureOptions {
    /// A capture at `sample_rate` with `channels` channels.
    pub fn new(sample_rate: u32, channels: u16, max_seconds: f64) -> CaptureOptions {
        CaptureOptions {
            sample_rate,
            channels,
            max_seconds,
        }
    }
}

/// The person asked to record.
///
/// The host constructs this in the pointer or keyboard handler that handles the Record control,
/// after the person pressed it. There is deliberately no other way to get one.
#[derive(Debug)]
#[must_use = "a gesture is consumed by starting a recording"]
pub struct UserGesture(());

impl UserGesture {
    /// The host's Record handler calls this after the person's press. Do not call it from a timer,
    /// an automatic import, a test fixture or a page load: those are not a user gesture.
    pub fn granted_by_user_event() -> Self {
        UserGesture(())
    }
}

/// A capture in progress. Samples arrive in the rate the host opened the microphone at.
#[derive(Debug)]
pub struct Recorder {
    sample_rate: u32,
    channels: u16,
    start_frame: u32,
    data: Vec<f32>,
    limit_frames: u64,
}

impl Recorder {
    /// Begin a capture that will be placed at global film frame `start_frame`.
    ///
    /// `max_seconds` bounds the memory a runaway capture can take; pushing past it is an error,
    /// not a silent truncation. The host starts the scene's [`crate::Playback`] at the same frame
    /// so the person performs to picture.
    pub fn start(
        _gesture: UserGesture,
        sample_rate: u32,
        channels: u16,
        start_frame: u32,
        max_seconds: f64,
    ) -> Result<Recorder> {
        if !(1_000..=384_000).contains(&sample_rate) {
            return Err(PegbarError::invalid(format!(
                "a microphone at {sample_rate} samples a second is not supported"
            )));
        }
        if channels == 0 || channels > 8 {
            return Err(PegbarError::invalid("a recording needs 1 to 8 channels"));
        }
        if !max_seconds.is_finite() || max_seconds <= 0.0 {
            return Err(PegbarError::invalid(
                "a recording needs a positive length limit",
            ));
        }
        let limit_frames = (max_seconds * f64::from(sample_rate)).round() as u64;
        Ok(Recorder {
            sample_rate,
            channels,
            start_frame,
            data: Vec::new(),
            limit_frames,
        })
    }

    /// The rate the samples arrive at.
    pub fn sample_rate(&self) -> u32 {
        self.sample_rate
    }

    /// The channel count of the samples.
    pub fn channels(&self) -> u16 {
        self.channels
    }

    /// The global film frame the capture was started on.
    pub fn start_frame(&self) -> u32 {
        self.start_frame
    }

    /// Frames captured so far.
    pub fn frames(&self) -> u64 {
        if self.channels == 0 {
            0
        } else {
            self.data.len() as u64 / u64::from(self.channels)
        }
    }

    /// Seconds captured so far.
    pub fn seconds(&self) -> f64 {
        self.frames() as f64 / f64::from(self.sample_rate)
    }

    /// Whether nothing has arrived yet.
    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
    }

    /// Append interleaved samples from the capture callback.
    ///
    /// Returns the number of frames appended. A block that would pass the capture's length limit,
    /// that is not a whole number of frames, or that holds a non-finite sample is refused whole.
    pub fn push_interleaved(&mut self, samples: &[f32]) -> Result<usize> {
        let channels = usize::from(self.channels);
        if samples.len() % channels != 0 {
            return Err(PegbarError::invalid(format!(
                "a capture block of {} samples is not whole {channels}-channel frames",
                samples.len()
            )));
        }
        let frames = (samples.len() / channels) as u64;
        if self.frames().saturating_add(frames) > self.limit_frames {
            return Err(PegbarError::invalid(format!(
                "the recording reached its {:.1} second limit",
                self.limit_frames as f64 / f64::from(self.sample_rate)
            )));
        }
        if let Some(bad) = samples.iter().find(|sample| !sample.is_finite()) {
            return Err(PegbarError::invalid(format!(
                "the microphone returned a sample that is not a number: {bad}"
            )));
        }
        self.data.extend_from_slice(samples);
        Ok(frames as usize)
    }

    /// Finish the capture.
    pub fn finish(self) -> Result<Recording> {
        if self.data.is_empty() {
            return Err(PegbarError::invalid("the recording captured no samples"));
        }
        Ok(Recording {
            pcm: AudioBuffer {
                sample_rate: self.sample_rate,
                channels: self.channels,
                data: self.data,
            },
            start_frame: self.start_frame,
        })
    }
}

/// A finished capture, ready to load and place on the scratch track.
#[derive(Clone, Debug, PartialEq)]
pub struct Recording {
    pcm: AudioBuffer,
    start_frame: u32,
}

impl Recording {
    /// The captured audio.
    pub fn pcm(&self) -> &AudioBuffer {
        &self.pcm
    }

    /// Take the captured audio.
    pub fn into_pcm(self) -> AudioBuffer {
        self.pcm
    }

    /// The global film frame the capture started on.
    pub fn start_frame(&self) -> u32 {
        self.start_frame
    }

    /// A clip that plays this capture from the frame it was started on.
    pub fn clip(&self, id: ClipId, sound: SoundId, gain: f32) -> SoundClip {
        SoundClip {
            id,
            sound,
            start_frame: self.start_frame,
            offset_s: 0.0,
            len_s: self.pcm.seconds() as f32,
            gain,
            fade_in_s: 0.0,
            fade_out_s: 0.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gesture() -> UserGesture {
        UserGesture::granted_by_user_event()
    }

    #[test]
    fn a_capture_keeps_its_length_and_samples() {
        let mut recorder = Recorder::start(gesture(), 48_000, 1, 12, 10.0).expect("start");
        let mut captured = Vec::with_capacity(48_000);
        for frame in 0..48_000 {
            let value = (2.0 * std::f32::consts::PI * 100.0 * frame as f32 / 48_000.0).sin() * 0.9;
            captured.push(value);
        }
        assert_eq!(
            recorder
                .push_interleaved(&captured[..24_000])
                .expect("first block"),
            24_000
        );
        assert_eq!(
            recorder
                .push_interleaved(&captured[24_000..])
                .expect("second block"),
            24_000
        );
        assert_eq!(recorder.frames(), 48_000);
        assert!((recorder.seconds() - 1.0).abs() < 1e-9);
        let recording = recorder.finish().expect("finish");
        assert_eq!(recording.pcm().frames(), 48_000);
        assert_eq!(recording.pcm().channels, 1);
        assert_eq!(recording.pcm().sample_rate, 48_000);
        assert_eq!(recording.start_frame(), 12);
        assert!(recording.pcm().peak() <= 1.0);
        assert!((recording.pcm().peak() - 0.9).abs() < 1e-6);
        for (a, b) in recording.pcm().data.iter().zip(&captured) {
            assert_eq!(a, b, "the capture is untouched");
        }
    }

    #[test]
    fn a_stereo_capture_interleaves_and_comes_back_intact() {
        let mut recorder = Recorder::start(gesture(), 44_100, 2, 0, 10.0).expect("start");
        let block: Vec<f32> = [0.5f32, -0.5].repeat(441);
        recorder.push_interleaved(&block).expect("push");
        let recording = recorder.finish().expect("finish");
        assert_eq!(recording.pcm().frames(), 441);
        assert_eq!(recording.pcm().channels, 2);
        assert_eq!(recording.pcm().data[0], 0.5);
        assert_eq!(recording.pcm().data[1], -0.5);
    }

    #[test]
    fn a_block_that_is_not_whole_frames_is_refused() {
        let mut recorder = Recorder::start(gesture(), 48_000, 2, 0, 10.0).expect("start");
        assert!(recorder.push_interleaved(&[0.0, 0.0, 0.0]).is_err());
        assert!(recorder.is_empty());
    }

    #[test]
    fn a_capture_that_runs_past_its_limit_is_refused_whole() {
        let mut recorder = Recorder::start(gesture(), 48_000, 1, 0, 1.0).expect("start");
        recorder
            .push_interleaved(&vec![0.1f32; 48_000])
            .expect("one second");
        assert!(recorder.push_interleaved(&[0.1]).is_err());
        assert_eq!(recorder.frames(), 48_000);
        assert!(recorder.finish().is_ok());
    }

    #[test]
    fn a_non_finite_sample_is_refused() {
        let mut recorder = Recorder::start(gesture(), 48_000, 1, 0, 10.0).expect("start");
        assert!(recorder.push_interleaved(&[f32::NAN]).is_err());
        assert!(recorder.is_empty());
    }

    #[test]
    fn an_empty_capture_is_not_a_recording() {
        let recorder = Recorder::start(gesture(), 48_000, 1, 0, 10.0).expect("start");
        assert!(recorder.finish().is_err());
    }

    #[test]
    fn bad_parameters_are_refused() {
        assert!(Recorder::start(gesture(), 0, 1, 0, 10.0).is_err());
        assert!(Recorder::start(gesture(), 48_000, 0, 0, 10.0).is_err());
        assert!(Recorder::start(gesture(), 48_000, 1, 0, 0.0).is_err());
    }

    #[test]
    fn a_recording_builds_the_clip_that_places_it() {
        let mut recorder = Recorder::start(gesture(), 48_000, 1, 24, 10.0).expect("start");
        recorder
            .push_interleaved(&vec![0.25f32; 24_000])
            .expect("push");
        let recording = recorder.finish().expect("finish");
        let clip = recording.clip(ClipId(7), SoundId(3), 0.8);
        assert_eq!(clip.id, ClipId(7));
        assert_eq!(clip.sound, SoundId(3));
        assert_eq!(clip.start_frame, 24);
        assert!((clip.len_s - 0.5).abs() < 1e-6);
        assert!((clip.gain - 0.8).abs() < 1e-6);
    }
}
