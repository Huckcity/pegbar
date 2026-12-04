//! Small fixtures shared by the crate's tests.

use pegbar_core::prelude::*;
use pegbar_core::testing::{FlatStore, NoCompositor};

use crate::Mixer;

/// The first scene of every test film.
pub(crate) const SCENE: SceneId = SceneId(1);

/// A film with one scene of `frames` at `fps_num / 1`.
pub(crate) fn film_with(frames: u32, fps_num: u32) -> Film {
    Film::new(
        "test",
        Fps::new(fps_num.max(1), 1),
        Field::new(64, 64, 96.0),
        frames,
    )
}

/// A constant signal, useful for finding exactly where a clip starts.
pub(crate) fn constant(
    _id: SoundId,
    rate: u32,
    channels: u16,
    value: f32,
    frames: u64,
) -> AudioBuffer {
    AudioBuffer {
        sample_rate: rate,
        channels,
        data: vec![value; frames as usize * usize::from(channels)],
    }
}

/// One second or less of a mono sine.
pub(crate) fn sine(_id: SoundId, rate: u32, amplitude: f32, seconds: f64) -> AudioBuffer {
    let frames = (f64::from(rate) * seconds).round() as usize;
    let data = (0..frames)
        .map(|index| {
            (2.0 * std::f32::consts::PI * 440.0 * index as f32 / rate as f32).sin() * amplitude
        })
        .collect();
    AudioBuffer {
        sample_rate: rate,
        channels: 1,
        data,
    }
}

/// A clip with no fade, unity gain and no offset.
pub(crate) fn clip(id: ClipId, sound: SoundId, start_frame: u32, len_s: f32) -> SoundClip {
    SoundClip {
        id,
        sound,
        start_frame,
        offset_s: 0.0,
        len_s,
        gain: 1.0,
        fade_in_s: 0.0,
        fade_out_s: 0.0,
    }
}

/// Run a `Cx` operation.
pub(crate) fn run<F>(film: &mut Film, mixer: &mut Mixer, operation: F) -> Result<()>
where
    F: FnOnce(&mut Cx<'_>) -> Result<()>,
{
    let mut rasters = FlatStore::new();
    let mut compositor = NoCompositor;
    let mut events = EventBus::new();
    let mut cx = Cx {
        film,
        rasters: &mut rasters,
        compositor: &mut compositor,
        sound: mixer,
        events: &mut events,
    };
    operation(&mut cx)
}

/// Revert an op, re-apply it, and revert it again, checking both states.
pub(crate) fn round_trip(film: &mut Film, mixer: &mut Mixer, op: &Op) {
    let after = film.clone();
    run(film, mixer, |cx| op.revert(cx)).expect("revert");
    let before = film.clone();
    assert_ne!(film, &after, "the op changed the film");
    run(film, mixer, |cx| op.apply(cx)).expect("apply");
    assert_eq!(film, &after, "apply restores the after state");
    run(film, mixer, |cx| op.revert(cx)).expect("revert again");
    assert_eq!(film, &before, "revert restores the before state");
}
