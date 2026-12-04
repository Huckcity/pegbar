//! Validation that names the place on the sheet.
//!
//! The model's own [`Film::validate`] predates drawings having a place in the message. This
//! module returns the same findings with the drawing attached, plus duplicate drawing numbers,
//! so the interface can select the exact cell a fix belongs to.

use std::collections::HashMap;

use pegbar_core::prelude::*;
use serde::{Deserialize, Serialize};

use crate::Sheet;

/// One thing wrong with an exposure sheet, with the drawing named when the finding is about one.
///
/// This is the shape [`Issue`] takes once the contract proposal that adds `drawing` to it is
/// applied. Until then [`SheetOps::validate`] folds the drawing into the message so the
/// information is not lost.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetIssue {
    /// How serious it is.
    pub severity: Severity,
    /// What is wrong, in a sentence a person can act on.
    pub message: String,
    /// Where: the scene.
    pub scene: Option<SceneId>,
    /// Where: the plane.
    pub plane: Option<PlaneId>,
    /// Where: the frame.
    pub frame: Option<u32>,
    /// Where: the drawing the finding is about, when it is about one.
    pub drawing: Option<DrawingId>,
}

impl SheetIssue {
    /// The finding as the frozen [`Issue`], with the drawing named in the message.
    pub fn into_issue(self) -> Issue {
        let message = match self.drawing {
            Some(drawing) => {
                let message = self.message.trim_end_matches('.');
                if self.message.ends_with('.') {
                    format!("{message} (drawing {}).", drawing.0)
                } else {
                    format!("{message} (drawing {})", drawing.0)
                }
            }
            None => self.message,
        };
        Issue {
            severity: self.severity,
            message,
            scene: self.scene,
            plane: self.plane,
            frame: self.frame,
        }
    }
}

fn issue(
    severity: Severity,
    message: String,
    scene: Option<SceneId>,
    plane: Option<PlaneId>,
    frame: Option<u32>,
    drawing: Option<DrawingId>,
) -> SheetIssue {
    SheetIssue {
        severity,
        message,
        scene,
        plane,
        frame,
        drawing,
    }
}

impl Sheet {
    /// Check the film's structure and return every finding with the scene, plane, frame and
    /// drawing it is about.
    pub fn validate_sheet(&self, film: &Film) -> Vec<SheetIssue> {
        let mut issues = Vec::new();
        if film.scenes.is_empty() {
            issues.push(issue(
                Severity::Error,
                "The film has no scenes.".to_string(),
                None,
                None,
                None,
                None,
            ));
        }
        if film.fps.num == 0 || film.fps.den == 0 {
            issues.push(issue(
                Severity::Error,
                "The frame rate is zero.".to_string(),
                None,
                None,
                None,
                None,
            ));
        }

        for scene in &film.scenes {
            if scene.length == 0 {
                issues.push(issue(
                    Severity::Warning,
                    format!("Scene \"{}\" has no frames.", scene.name),
                    Some(scene.id),
                    None,
                    None,
                    None,
                ));
            }
            if scene.planes.is_empty() {
                issues.push(issue(
                    Severity::Warning,
                    format!("Scene \"{}\" has no planes.", scene.name),
                    Some(scene.id),
                    None,
                    None,
                    None,
                ));
            }

            let mut first_use: HashMap<String, (DrawingId, PlaneId, u32)> = HashMap::new();
            let mut named: Vec<DrawingId> = Vec::new();
            for plane in &scene.planes {
                for run in &plane.exposures {
                    let Some(drawing) = run.drawing else {
                        continue;
                    };
                    if named.contains(&drawing) {
                        continue;
                    }
                    named.push(drawing);
                    let Some(d) = film.drawing(drawing) else {
                        continue;
                    };
                    match first_use.entry(d.name.clone()) {
                        std::collections::hash_map::Entry::Vacant(slot) => {
                            slot.insert((drawing, plane.id, run.start));
                        }
                        std::collections::hash_map::Entry::Occupied(existing) => {
                            let existing = existing.get();
                            if existing.0 != drawing {
                                issues.push(issue(
                                    Severity::Warning,
                                    format!(
                                        "Drawings {} and {} both use the number \"{}\" in scene \"{}\".",
                                        existing.0, drawing, d.name, scene.name
                                    ),
                                    Some(scene.id),
                                    Some(plane.id),
                                    Some(run.start),
                                    Some(drawing),
                                ));
                            }
                        }
                    }
                }

                let mut expected = 0u32;
                for run in &plane.exposures {
                    if run.len == 0 {
                        issues.push(issue(
                            Severity::Error,
                            format!(
                                "Plane \"{}\" has an empty run at frame {}.",
                                plane.name, run.start
                            ),
                            Some(scene.id),
                            Some(plane.id),
                            Some(run.start),
                            run.drawing,
                        ));
                    }
                    if run.start != expected {
                        issues.push(issue(
                            Severity::Error,
                            format!(
                                "Plane \"{}\" has a gap or overlap at frame {}.",
                                plane.name, expected
                            ),
                            Some(scene.id),
                            Some(plane.id),
                            Some(expected),
                            None,
                        ));
                    }
                    let end = run.start.saturating_add(run.len);
                    if end > scene.length {
                        issues.push(issue(
                            Severity::Error,
                            format!(
                                "Plane \"{}\" runs past the end of scene \"{}\" on frame {}.",
                                plane.name, scene.name, scene.length
                            ),
                            Some(scene.id),
                            Some(plane.id),
                            Some(scene.length),
                            run.drawing,
                        ));
                    }
                    expected = end;
                    if let Some(drawing) = run.drawing {
                        if film.drawing(drawing).is_none() {
                            issues.push(issue(
                                Severity::Error,
                                format!(
                                    "Plane \"{}\" shows drawing {} at frame {}, which is not in the film.",
                                    plane.name, drawing, run.start
                                ),
                                Some(scene.id),
                                Some(plane.id),
                                Some(run.start),
                                Some(drawing),
                            ));
                        }
                    }
                }
                if expected != scene.length {
                    issues.push(issue(
                        Severity::Error,
                        format!(
                            "Plane \"{}\" covers {} frames but the scene is {}.",
                            plane.name, expected, scene.length
                        ),
                        Some(scene.id),
                        Some(plane.id),
                        Some(expected.min(scene.length)),
                        None,
                    ));
                }
            }

            for key in &scene.camera.keys {
                if key.frame >= scene.length.max(1) {
                    issues.push(issue(
                        Severity::Warning,
                        format!(
                            "A camera key sits on frame {}, past the scene's end.",
                            key.frame
                        ),
                        Some(scene.id),
                        None,
                        Some(key.frame),
                        None,
                    ));
                }
            }
            for cue in &scene.cues {
                if cue.frame >= scene.length.max(1) {
                    issues.push(issue(
                        Severity::Warning,
                        format!("A cue sits on frame {}, past the scene's end.", cue.frame),
                        Some(scene.id),
                        None,
                        Some(cue.frame),
                        None,
                    ));
                }
            }
        }
        issues
    }

    /// The errors only, for a caller that needs to know whether the sheet can be used.
    pub fn sheet_errors(&self, film: &Film) -> Vec<SheetIssue> {
        self.validate_sheet(film)
            .into_iter()
            .filter(|issue| issue.severity == Severity::Error)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pegbar_core::testing::FlatStore;

    const SCENE: SceneId = SceneId(1);
    const PLANE: PlaneId = PlaneId(1);

    fn world() -> (Film, FlatStore) {
        (
            Film::new("Test", Fps::new(24, 1), Field::new(32, 32, 96.0), 24),
            FlatStore::new(),
        )
    }

    #[test]
    fn a_clean_sheet_has_no_findings() {
        let (mut film, mut rasters) = world();
        let sheet = Sheet::new();
        let mut sheet = sheet;
        let (a, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("drawing");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 4, 4, Some(a))
            .expect("expose");
        assert!(sheet.validate_sheet(&film).is_empty());
        assert!(sheet.validate(&film).is_empty());
    }

    #[test]
    fn a_gap_names_the_scene_plane_and_frame() {
        let (mut film, _) = world();
        let sheet = Sheet::new();
        film.scenes[0].planes[0].exposures =
            vec![Exposure::new(0, 4, None), Exposure::new(6, 18, None)];
        let findings = sheet.validate_sheet(&film);
        let gap = findings
            .iter()
            .find(|issue| issue.message.contains("gap or overlap"))
            .expect("gap");
        assert_eq!(gap.scene, Some(SCENE));
        assert_eq!(gap.plane, Some(PLANE));
        assert_eq!(gap.frame, Some(4));
        assert_eq!(gap.severity, Severity::Error);
    }

    #[test]
    fn a_missing_drawing_is_named_by_id() {
        let (mut film, _) = world();
        let sheet = Sheet::new();
        film.scenes[0].planes[0].exposures = vec![Exposure::new(0, 24, Some(DrawingId(99)))];
        let findings = sheet.validate_sheet(&film);
        let missing = findings
            .iter()
            .find(|issue| issue.message.contains("not in the film"))
            .expect("missing drawing");
        assert_eq!(missing.drawing, Some(DrawingId(99)));
        assert_eq!(missing.scene, Some(SCENE));
        assert_eq!(missing.plane, Some(PLANE));
        assert_eq!(missing.frame, Some(0));
    }

    #[test]
    fn two_drawings_cannot_share_a_number_in_one_scene() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet
            .new_drawing(&mut film, &mut rasters, Some("A1".to_string()))
            .expect("a");
        let (b, _) = sheet
            .new_drawing(&mut film, &mut rasters, Some("A1".to_string()))
            .expect("b");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(a))
            .expect("a");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 2, 2, Some(b))
            .expect("b");
        let findings = sheet.validate_sheet(&film);
        let duplicate = findings
            .iter()
            .find(|issue| issue.message.contains("both use the number"))
            .expect("duplicate number");
        assert_eq!(duplicate.drawing, Some(b));
        assert_eq!(duplicate.scene, Some(SCENE));
        assert_eq!(duplicate.plane, Some(PLANE));
        assert_eq!(duplicate.frame, Some(2));
    }

    #[test]
    fn the_frozen_issue_still_carries_the_drawing_in_its_message() {
        let (mut film, _) = world();
        let sheet = Sheet::new();
        film.scenes[0].planes[0].exposures = vec![Exposure::new(0, 24, Some(DrawingId(7)))];
        let issues = sheet.validate(&film);
        let missing = issues
            .iter()
            .find(|issue| issue.message.contains("not in the film"))
            .expect("missing drawing");
        assert!(missing.message.contains("drawing 7"), "{}", missing.message);
        let json = serde_json::to_string(missing).expect("serialise");
        assert!(json.contains("drawing 7"));
    }

    #[test]
    fn a_sheet_issue_round_trips_through_json() {
        let report = SheetIssue {
            severity: Severity::Warning,
            message: "A cue sits past the end.".to_string(),
            scene: Some(SCENE),
            plane: Some(PLANE),
            frame: Some(4),
            drawing: Some(DrawingId(2)),
        };
        let json = serde_json::to_string(&report).expect("serialise");
        assert!(json.contains("\"drawing\":2"));
        assert_eq!(
            serde_json::from_str::<SheetIssue>(&json).expect("deserialise"),
            report
        );
    }
}
