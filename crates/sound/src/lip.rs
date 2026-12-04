//! Turning a line of dialogue into viseme cues on the exposure sheet.
//!
//! The engine does not listen to the recording: it paces the words a line is written with. A
//! word is split into the sounds a mouth makes (letters and the common digraphs, longest first),
//! each sound becomes one viseme cue, and cues step by a configurable number of frames. A word
//! with no mouth shapes still takes a beat, so the timing does not bunch up.

use pegbar_core::prelude::*;

/// How a line of dialogue is spread over the sheet.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LipSyncOptions {
    /// Frames one spoken sound occupies. A syllable, which is a run of sounds, is paced by this.
    pub frames_per_syllable: f32,
    /// Extra frames after each word.
    pub word_gap: u32,
    /// Write a closing [`Viseme::Rest`] cue once the line is over, so the mouth does not stay open.
    pub close_mouth: bool,
    /// Put the line itself on the sheet as a [`CueKind::Dialogue`] cue on the first frame.
    pub dialogue_cue: bool,
    /// Replace the scene's viseme cues between the start frame and the next dialogue cue (or the
    /// end of the scene), so running lip-sync again on an edited line does not pile a second set
    /// of mouth shapes on top of the first.
    pub replace: bool,
}

impl Default for LipSyncOptions {
    fn default() -> Self {
        LipSyncOptions::paced(2.0)
    }
}

impl LipSyncOptions {
    /// The defaults at a given pacing.
    pub fn paced(frames_per_syllable: f32) -> Self {
        LipSyncOptions {
            frames_per_syllable,
            word_gap: 1,
            close_mouth: true,
            dialogue_cue: true,
            replace: true,
        }
    }
}

/// The mouth sounds of a word, longest digraph first.
pub(crate) fn sounds_of(word: &str) -> Vec<String> {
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

/// Build the cues for a line, starting at `next_id`.
pub(crate) fn cues_for(
    length: u32,
    start_frame: u32,
    text: &str,
    next_id: CueId,
    options: &LipSyncOptions,
) -> Result<Vec<Cue>> {
    if length == 0 {
        return Err(PegbarError::invalid(
            "the scene has no frames to lip-sync on",
        ));
    }
    if start_frame >= length {
        return Err(PegbarError::FrameOutOfRange {
            scene: SceneId(0),
            frame: start_frame,
            len: length,
        });
    }
    if !options.frames_per_syllable.is_finite() || options.frames_per_syllable <= 0.0 {
        return Err(PegbarError::invalid(
            "frames per syllable must be a positive number",
        ));
    }
    let step = options.frames_per_syllable.round().max(1.0) as u32;
    let mut id = next_id;
    let mut cues = Vec::new();
    let line = text.trim();

    if options.dialogue_cue && !line.is_empty() {
        cues.push(Cue {
            id,
            frame: start_frame,
            kind: CueKind::Dialogue,
            text: line.to_string(),
            viseme: None,
        });
        id = CueId(id.0 + 1);
    }

    let mut frame = start_frame;
    let mut last_viseme = None;
    for word in line.split_whitespace() {
        for sound in sounds_of(word) {
            let Some(viseme) = Viseme::for_sound(&sound) else {
                continue;
            };
            if frame >= length {
                break;
            }
            cues.push(Cue {
                id,
                frame,
                kind: CueKind::Viseme,
                text: sound,
                viseme: Some(viseme),
            });
            last_viseme = Some(frame);
            id = CueId(id.0 + 1);
            frame = frame.saturating_add(step);
        }
        frame = frame.saturating_add(options.word_gap);
    }

    if options.close_mouth {
        if let Some(last) = last_viseme {
            let rest = last.saturating_add(step).min(length - 1);
            if rest > last {
                cues.push(Cue {
                    id,
                    frame: rest,
                    kind: CueKind::Viseme,
                    text: "rest".to_string(),
                    viseme: Some(Viseme::Rest),
                });
            }
        }
    }

    cues.sort_by_key(|cue| cue.frame);
    Ok(cues)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn visemes(cues: &[Cue]) -> Vec<(u32, Viseme)> {
        cues.iter()
            .filter(|cue| cue.kind == CueKind::Viseme)
            .filter_map(|cue| cue.viseme.map(|viseme| (cue.frame, viseme)))
            .collect()
    }

    #[test]
    fn sounds_split_longest_digraph_first() {
        assert_eq!(sounds_of("the"), vec!["th", "e"]);
        assert_eq!(sounds_of("Boom!"), vec!["b", "oo", "m"]);
        assert_eq!(sounds_of("a-b"), vec!["a", "b"]);
        assert_eq!(sounds_of("through"), vec!["th", "r", "ou", "g", "h"]);
    }

    #[test]
    fn a_line_becomes_mouth_shapes_at_the_pacing() {
        let cues = cues_for(48, 0, "boom", CueId(1), &LipSyncOptions::paced(2.0)).expect("cues");
        assert_eq!(
            visemes(&cues),
            vec![
                (0, Viseme::Closed),
                (2, Viseme::Oo),
                (4, Viseme::Closed),
                (6, Viseme::Rest)
            ]
        );
        assert_eq!(cues[0].kind, CueKind::Dialogue);
        assert_eq!(cues[0].text, "boom");
        assert_eq!(cues[0].frame, 0);
    }

    #[test]
    fn pacing_is_configurable() {
        let slow = cues_for(48, 0, "boom", CueId(1), &LipSyncOptions::paced(3.0)).expect("cues");
        assert_eq!(
            visemes(&slow),
            vec![
                (0, Viseme::Closed),
                (3, Viseme::Oo),
                (6, Viseme::Closed),
                (9, Viseme::Rest)
            ]
        );
        let fast = cues_for(48, 0, "boom", CueId(1), &LipSyncOptions::paced(0.4)).expect("cues");
        assert_eq!(
            visemes(&fast),
            vec![
                (0, Viseme::Closed),
                (1, Viseme::Oo),
                (2, Viseme::Closed),
                (3, Viseme::Rest)
            ]
        );
    }

    #[test]
    fn a_line_starts_where_it_is_placed() {
        let cues = cues_for(48, 10, "boom", CueId(1), &LipSyncOptions::paced(2.0)).expect("cues");
        assert_eq!(
            visemes(&cues),
            vec![
                (10, Viseme::Closed),
                (12, Viseme::Oo),
                (14, Viseme::Closed),
                (16, Viseme::Rest)
            ]
        );
    }

    #[test]
    fn words_are_separated_and_silent_letters_do_not_hold_the_mouth() {
        let cues = cues_for(60, 0, "go up", CueId(1), &LipSyncOptions::paced(2.0)).expect("cues");
        // g is not a shape; o is Oh at 0, u is Oo at 3 (step 2, word gap 1), p is Closed at 5.
        assert_eq!(
            visemes(&cues),
            vec![
                (0, Viseme::Oh),
                (3, Viseme::Oo),
                (5, Viseme::Closed),
                (7, Viseme::Rest)
            ]
        );
    }

    #[test]
    fn a_line_that_runs_off_the_scene_stops() {
        let cues = cues_for(
            12,
            8,
            "a very long line of dialogue",
            CueId(1),
            &LipSyncOptions::paced(3.0),
        )
        .expect("cues");
        assert!(cues.iter().all(|cue| cue.frame < 12), "{cues:?}");
        assert!(visemes(&cues).iter().any(|(frame, _)| *frame == 8));
    }

    #[test]
    fn an_empty_line_writes_nothing() {
        let cues = cues_for(48, 0, "   ", CueId(1), &LipSyncOptions::default()).expect("cues");
        assert!(cues.is_empty());
    }

    #[test]
    fn ids_are_unique_and_continue_from_the_scene() {
        let cues = cues_for(48, 0, "boom", CueId(40), &LipSyncOptions::default()).expect("cues");
        let ids: Vec<u64> = cues.iter().map(|cue| cue.id.0).collect();
        let mut sorted = ids.clone();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted, ids);
        assert_eq!(ids[0], 40);
        assert_eq!(ids[1], 41);
    }

    #[test]
    fn the_options_allow_a_line_with_no_closing_rest_or_dialogue_cue() {
        let options = LipSyncOptions {
            close_mouth: false,
            dialogue_cue: false,
            ..LipSyncOptions::paced(2.0)
        };
        let cues = cues_for(48, 0, "boom", CueId(1), &options).expect("cues");
        assert_eq!(visemes(&cues).len(), 3);
        assert!(cues.iter().all(|cue| cue.kind == CueKind::Viseme));
    }

    #[test]
    fn bad_pacing_and_a_bad_start_frame_are_refused() {
        assert!(cues_for(48, 0, "boom", CueId(1), &LipSyncOptions::paced(0.0)).is_err());
        assert!(cues_for(48, 0, "boom", CueId(1), &LipSyncOptions::paced(f32::NAN)).is_err());
        assert!(cues_for(48, 48, "boom", CueId(1), &LipSyncOptions::default()).is_err());
        assert!(cues_for(0, 0, "boom", CueId(1), &LipSyncOptions::default()).is_err());
    }
}
