//! The playback clock: which frame is on screen at a moment in time.
//!
//! Pure arithmetic over the film's frame rate, so the application and the renderer agree on what
//! "frame 37 at 24 fps" means without either of them owning a timer.

use pegbar_core::prelude::*;

/// The frame showing `elapsed_s` seconds into a run of `frames` frames.
///
/// With `looping` the run repeats; without it, playback stops on the last frame. A small epsilon
/// keeps a frame boundary from falling to the previous frame when the seconds were computed from
/// a frame number in the first place.
pub fn frame_at(fps: Fps, elapsed_s: f64, frames: u32, looping: bool) -> u32 {
    if frames == 0 {
        return 0;
    }
    let raw = (elapsed_s.max(0.0) * fps.as_f64() + 1e-6).floor();
    if looping {
        (raw as u64 % u64::from(frames)) as u32
    } else {
        (raw.min(f64::from(frames - 1))) as u32
    }
}

/// How many seconds into a run a frame sits.
pub fn seconds_for_frame(fps: Fps, frame: u32) -> f64 {
    f64::from(frame) * fps.frame_seconds()
}

/// The frame range a scene's play range covers, clamped to the scene.
pub fn play_range(film: &Film, scene: SceneId) -> (u32, u32) {
    let length = film.scene_len(scene);
    match film.settings.play_range {
        Some((from, to)) if from <= to && to < length => (from, to),
        _ => (0, length.saturating_sub(1)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_advance_at_the_film_rate() {
        let fps = Fps::new(24, 1);
        assert_eq!(frame_at(fps, 0.0, 24, true), 0);
        assert_eq!(frame_at(fps, 1.0 / 24.0, 24, true), 1);
        assert_eq!(frame_at(fps, 0.5, 24, true), 12);
    }

    #[test]
    fn looping_wraps_and_playing_once_stops_on_the_last_frame() {
        let fps = Fps::new(24, 1);
        assert_eq!(frame_at(fps, 1.0, 24, true), 0);
        assert_eq!(frame_at(fps, 1.0 + 1.0 / 24.0, 24, true), 1);
        assert_eq!(frame_at(fps, 10.0, 24, false), 23);
        assert_eq!(frame_at(fps, 0.0, 0, true), 0);
    }

    #[test]
    fn a_fractional_rate_keeps_its_ratio() {
        let fps = Fps::new(24000, 1001);
        assert!((fps.as_f64() - 23.976).abs() < 0.001);
        assert_eq!(frame_at(fps, 1.0, 100, true), 23);
    }

    #[test]
    fn seconds_and_frames_are_inverses() {
        let fps = Fps::new(12, 1);
        for frame in 0..24 {
            assert_eq!(
                frame_at(fps, seconds_for_frame(fps, frame), 24, false),
                frame
            );
        }
    }

    #[test]
    fn the_play_range_falls_back_to_the_whole_scene() {
        let mut film = Film::new("t", Fps::new(24, 1), Field::hd(), 48);
        let scene = film.scenes[0].id;
        assert_eq!(play_range(&film, scene), (0, 47));
        film.settings.play_range = Some((10, 20));
        assert_eq!(play_range(&film, scene), (10, 20));
        film.settings.play_range = Some((10, 99));
        assert_eq!(play_range(&film, scene), (0, 47), "out of range falls back");
    }
}
