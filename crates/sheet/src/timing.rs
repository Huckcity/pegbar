//! Per-plane timing: slip, merge, split and move the runs an exposure sheet is made of.
//!
//! A run is an [`Exposure`]: one drawing held for a number of frames. Each operation in this
//! module changes only the planes named in the call, keeps the scene's length, and returns one
//! [`Op`] that puts the sheet back exactly as it was.

use pegbar_core::prelude::*;

use crate::{plane_index, scene_index, Sheet};

/// A run of a plane, identified by the frame it starts on.
fn run_index(plane: &Plane, start: u32) -> Result<usize> {
    plane
        .exposures
        .iter()
        .position(|e| e.start == start)
        .ok_or_else(|| {
            PegbarError::invalid(format!(
                "no exposure run starts on frame {start} of plane \"{}\"",
                plane.name
            ))
        })
}

fn shown_run(plane: &Plane, start: u32) -> Result<Exposure> {
    let run = plane.exposures[run_index(plane, start)?];
    if run.drawing.is_none() {
        return Err(PegbarError::invalid(format!(
            "the run at frame {start} of plane \"{}\" is empty",
            plane.name
        )));
    }
    Ok(run)
}

impl Sheet {
    /// Slide the run starting at `start` by `by` whole frames, keeping the scene's length.
    ///
    /// Frames the run moves onto change to the run's drawing; the frames it leaves become empty.
    /// Frames that would fall off either end of the scene are dropped. Sliding by 0 leaves the
    /// sheet as it is.
    pub fn slip_run(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        by: i32,
    ) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let index = plane_index(&film.scenes[scene_index], plane)?;
        let length = film.scenes[scene_index].length;
        let before = film.scenes[scene_index].planes[index].clone();
        let run = shown_run(&before, start)?;
        if by != 0 {
            let target = &mut film.scenes[scene_index].planes[index];
            let from = i64::from(run.start) + i64::from(by);
            let to = from + i64::from(run.len);
            target.splice(run.start, run.len, None);
            let from = from.max(0);
            let to = to.min(i64::from(length));
            if to > from {
                target.splice(from as u32, (to - from) as u32, run.drawing);
            }
            target.normalise(length);
        }
        let after = film.scenes[scene_index].planes[index].clone();
        Ok(Op::Plane {
            scene,
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    /// Merge the run starting at `start` with the run immediately after it into one hold.
    ///
    /// The hold shows the first run's drawing; when the first run is empty, it shows the second's.
    /// The scene keeps its length and the combined run covers both spans.
    pub fn merge_runs(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
    ) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let index = plane_index(&film.scenes[scene_index], plane)?;
        let length = film.scenes[scene_index].length;
        let before = film.scenes[scene_index].planes[index].clone();
        let first_index = run_index(&before, start)?;
        let first = before.exposures[first_index];
        let second = before
            .exposures
            .get(first_index + 1)
            .copied()
            .ok_or_else(|| {
                PegbarError::invalid(format!(
                    "the run at frame {start} of plane \"{}\" is the last one",
                    before.name
                ))
            })?;
        if first.end() != second.start {
            return Err(PegbarError::internal(
                "the exposures of a plane are not contiguous",
            ));
        }
        if first.drawing.is_none() && second.drawing.is_none() {
            return Err(PegbarError::invalid(
                "there is nothing to hold: both runs are empty",
            ));
        }
        let drawing = first.drawing.or(second.drawing);
        let len = first.len + second.len;
        {
            let target = &mut film.scenes[scene_index].planes[index];
            target.splice(start, len, drawing);
            target.normalise(length);
        }
        let after = film.scenes[scene_index].planes[index].clone();
        Ok(Op::Plane {
            scene,
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    /// Split the run starting at `start` at frame `at`, keeping both halves on the same drawing.
    ///
    /// The sheet shows two runs so one half can be re-timed or replaced without touching the
    /// other. The scene's length does not change. `at` must fall strictly inside the run.
    pub fn split_run(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        at: u32,
    ) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let index = plane_index(&film.scenes[scene_index], plane)?;
        let before = film.scenes[scene_index].planes[index].clone();
        let run_index = run_index(&before, start)?;
        let run = shown_run(&before, start)?;
        if at <= start || at >= run.end() {
            return Err(PegbarError::invalid(format!(
                "frame {at} is not inside the run from {} to {}",
                run.start,
                run.end()
            )));
        }
        {
            let target = &mut film.scenes[scene_index].planes[index];
            let head = Exposure::new(start, at - start, run.drawing);
            let tail = Exposure::new(at, run.end() - at, run.drawing);
            target.exposures[run_index] = head;
            target.exposures.insert(run_index + 1, tail);
        }
        let after = film.scenes[scene_index].planes[index].clone();
        Ok(Op::Plane {
            scene,
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    /// Move the run starting at `start` from one plane to another, keeping its frame and length.
    ///
    /// Whatever the destination showed on those frames is replaced. The source and destination
    /// keep covering the whole scene; the scene's length does not change.
    pub fn move_run(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        from: PlaneId,
        start: u32,
        to: PlaneId,
    ) -> Result<Op> {
        if from == to {
            return Err(PegbarError::invalid(
                "a run cannot be moved to the plane it is already on",
            ));
        }
        let scene_index = scene_index(film, scene)?;
        let from_index = plane_index(&film.scenes[scene_index], from)?;
        let to_index = plane_index(&film.scenes[scene_index], to)?;
        let length = film.scenes[scene_index].length;
        let before_from = film.scenes[scene_index].planes[from_index].clone();
        let before_to = film.scenes[scene_index].planes[to_index].clone();
        let run = shown_run(&before_from, start)?;
        {
            let source = &mut film.scenes[scene_index].planes[from_index];
            source.splice(start, run.len, None);
            source.normalise(length);
        }
        {
            let destination = &mut film.scenes[scene_index].planes[to_index];
            destination.splice(start, run.len, run.drawing);
            destination.normalise(length);
        }
        let after_from = film.scenes[scene_index].planes[from_index].clone();
        let after_to = film.scenes[scene_index].planes[to_index].clone();
        Ok(Op::Compound(vec![
            Op::Plane {
                scene,
                index: from_index,
                before: Some(before_from),
                after: Some(after_from),
            },
            Op::Plane {
                scene,
                index: to_index,
                before: Some(before_to),
                after: Some(after_to),
            },
        ]))
    }

    /// Cut a scene in two at frame `at`: frames before `at` stay in the scene, frames from `at`
    /// move to a new scene directly after it.
    ///
    /// Every plane is split with the same frame mapping, so a drawing held across the cut stays
    /// on screen. Camera keys and cues after the cut move with the frames, and the new scene's
    /// camera starts on the pose the old one reached at the cut, so playback runs on without a
    /// jump. The film's total length does not change. `at` must be inside the scene, not at
    /// either end.
    pub fn insert_cut(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        at: u32,
    ) -> Result<(SceneId, Op)> {
        let index = scene_index(film, scene)?;
        let before = film.scenes[index].clone();
        let length = before.length;
        if at == 0 || at >= length {
            return Err(PegbarError::invalid(format!(
                "a cut must fall between frame 1 and frame {}, not {at}",
                length.saturating_sub(1)
            )));
        }

        let new_scene_id = film.next_scene_id();
        let next_plane = film
            .scenes
            .iter()
            .flat_map(|s| s.planes.iter())
            .map(|p| p.id.0)
            .max()
            .unwrap_or(0)
            + 1;

        let (old_camera, new_camera) = split_camera(&before.camera, at);
        let mut old = before.clone();
        old.length = at;
        old.camera = old_camera;
        old.cues.retain(|c| c.frame < at);
        for plane in &mut old.planes {
            plane.normalise(at);
        }

        let mut new = before.clone();
        new.id = new_scene_id;
        new.name = format!("{} cut", before.name);
        new.length = length - at;
        new.camera = new_camera;
        new.cues = before
            .cues
            .iter()
            .filter(|c| c.frame >= at)
            .map(|c| Cue {
                frame: c.frame - at,
                ..c.clone()
            })
            .collect();
        new.planes = before
            .planes
            .iter()
            .enumerate()
            .map(|(offset, plane)| {
                let mut moved = plane.clone();
                moved.id = PlaneId(next_plane + offset as u64);
                moved.exposures = plane
                    .exposures
                    .iter()
                    .filter_map(|e| {
                        let from = e.start.max(at);
                        let to = e.end().min(length);
                        (to > from).then(|| Exposure::new(from - at, to - from, e.drawing))
                    })
                    .collect();
                moved.normalise(new.length);
                moved
            })
            .collect();

        film.scenes[index] = old.clone();
        film.scenes.insert(index + 1, new.clone());
        Ok((
            new_scene_id,
            Op::Compound(vec![
                Op::Scene {
                    index,
                    before: Some(before),
                    after: Some(old),
                },
                Op::Scene {
                    index: index + 1,
                    before: None,
                    after: Some(new),
                },
            ]),
        ))
    }
}

/// Split a camera track at `at`, returning the part before the cut and the part after it.
///
/// The last move before the cut was heading for a key that moves to the new scene. Keep its
/// sampled poses on the old side, so every frame before the cut films exactly what it did before
/// the cut; the new side starts on the pose the move had reached.
fn split_camera(track: &CameraTrack, at: u32) -> (CameraTrack, CameraTrack) {
    let mut old = track.clone();
    let heading_for = track.keys.iter().any(|key| key.frame >= at);
    old.keys.retain(|key| key.frame < at);
    match old.keys.last().copied() {
        None => {
            let pose = track.pose_at(0);
            old.keys.push(CameraKey {
                frame: 0,
                x: pose.x,
                y: pose.y,
                zoom: pose.zoom,
                rotation: pose.rotation,
                ease: Ease::Linear,
            });
        }
        Some(last) if heading_for => {
            // Interpolation only samples whole frames, so a key on each frame of the last
            // segment reproduces the move exactly without a key past the new scene's end.
            for frame in last.frame + 1..at {
                let pose = track.pose_at(frame);
                old.keys.push(CameraKey {
                    frame,
                    x: pose.x,
                    y: pose.y,
                    zoom: pose.zoom,
                    rotation: pose.rotation,
                    ease: Ease::Linear,
                });
            }
        }
        Some(_) => {}
    }

    let pose = track.pose_at(at);
    let mut keys = vec![CameraKey {
        frame: 0,
        x: pose.x,
        y: pose.y,
        zoom: pose.zoom,
        rotation: pose.rotation,
        ease: Ease::Linear,
    }];
    keys.extend(
        track
            .keys
            .iter()
            .filter(|key| key.frame > at)
            .map(|key| CameraKey {
                frame: key.frame - at,
                ..*key
            }),
    );

    let mut new = track.clone();
    new.keys = keys;
    (old, new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pegbar_core::testing::{FlatStore, NoCompositor, NoSound};

    fn world() -> (Film, FlatStore) {
        (
            Film::new("Test", Fps::new(24, 1), Field::new(32, 32, 96.0), 12),
            FlatStore::new(),
        )
    }

    const SCENE: SceneId = SceneId(1);
    const PLANE: PlaneId = PlaneId(1);

    fn cx<'a>(
        film: &'a mut Film,
        rasters: &'a mut FlatStore,
        compositor: &'a mut NoCompositor,
        sound: &'a mut NoSound,
        events: &'a mut EventBus,
    ) -> Cx<'a> {
        Cx {
            film,
            rasters,
            compositor,
            sound,
            events,
        }
    }

    fn expose(
        sheet: &mut Sheet,
        film: &mut Film,
        start: u32,
        len: u32,
        drawing: Option<DrawingId>,
    ) {
        sheet
            .set_exposure(film, SCENE, PLANE, start, len, drawing)
            .expect("expose");
    }

    fn runs(sheet: &Sheet, film: &Film) -> Vec<ExposureView> {
        sheet.exposures(film, SCENE, PLANE)
    }

    #[test]
    fn slipping_a_run_moves_it_and_leaves_a_gap() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        let (b, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("b");
        expose(&mut sheet, &mut film, 0, 4, Some(a));
        expose(&mut sheet, &mut film, 4, 4, Some(b));
        sheet.slip_run(&mut film, SCENE, PLANE, 0, 3).expect("slip");
        assert_eq!(
            runs(&sheet, &film),
            vec![
                ExposureView {
                    start: 0,
                    len: 3,
                    drawing: None
                },
                ExposureView {
                    start: 3,
                    len: 4,
                    drawing: Some(a)
                },
                ExposureView {
                    start: 7,
                    len: 1,
                    drawing: Some(b)
                },
                ExposureView {
                    start: 8,
                    len: 4,
                    drawing: None
                },
            ]
        );
        assert_eq!(film.scene_len(SCENE), 12);
        assert!(sheet.validate_sheet(&film).is_empty());
    }

    #[test]
    fn slipping_a_run_off_the_end_keeps_the_scene_whole() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 0, 4, Some(a));
        sheet
            .slip_run(&mut film, SCENE, PLANE, 0, -3)
            .expect("slip");
        assert_eq!(
            runs(&sheet, &film),
            vec![
                ExposureView {
                    start: 0,
                    len: 1,
                    drawing: Some(a)
                },
                ExposureView {
                    start: 1,
                    len: 11,
                    drawing: None
                }
            ]
        );
        sheet
            .slip_run(&mut film, SCENE, PLANE, 0, 100)
            .expect("slip away");
        assert!(runs(&sheet, &film).iter().all(|run| run.drawing.is_none()));
        assert_eq!(film.scene_len(SCENE), 12);
        assert!(sheet.validate_sheet(&film).is_empty());
    }

    #[test]
    fn a_slip_undoes_and_redoes() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 0, 4, Some(a));
        let before = runs(&sheet, &film);
        let op = sheet.slip_run(&mut film, SCENE, PLANE, 0, 5).expect("slip");
        assert_ne!(runs(&sheet, &film), before);
        let mut comp = NoCompositor;
        let mut sound = NoSound;
        let mut events = EventBus::new();
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.revert(&mut cx).expect("undo");
        }
        assert_eq!(runs(&sheet, &film), before);
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.apply(&mut cx).expect("redo");
        }
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 5), Some(a));
    }

    #[test]
    fn merging_two_runs_makes_one_hold_of_the_first_drawing() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        let (b, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("b");
        expose(&mut sheet, &mut film, 0, 4, Some(a));
        expose(&mut sheet, &mut film, 4, 5, Some(b));
        let before = runs(&sheet, &film);
        let op = sheet.merge_runs(&mut film, SCENE, PLANE, 0).expect("merge");
        assert_eq!(
            runs(&sheet, &film),
            vec![
                ExposureView {
                    start: 0,
                    len: 9,
                    drawing: Some(a)
                },
                ExposureView {
                    start: 9,
                    len: 3,
                    drawing: None
                }
            ]
        );
        assert_eq!(film.scene_len(SCENE), 12);

        let mut comp = NoCompositor;
        let mut sound = NoSound;
        let mut events = EventBus::new();
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.revert(&mut cx).expect("undo merge");
        }
        assert_eq!(runs(&sheet, &film), before);
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.apply(&mut cx).expect("redo merge");
        }
        assert_eq!(runs(&sheet, &film)[0].len, 9);
    }

    #[test]
    fn merging_an_empty_run_onto_a_drawing_fills_it() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 0, 4, None);
        expose(&mut sheet, &mut film, 4, 4, Some(a));
        sheet.merge_runs(&mut film, SCENE, PLANE, 0).expect("merge");
        assert_eq!(
            runs(&sheet, &film)[0],
            ExposureView {
                start: 0,
                len: 8,
                drawing: Some(a)
            }
        );
    }

    #[test]
    fn the_last_run_has_nothing_to_merge_with() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 8, 4, Some(a));
        sheet
            .merge_runs(&mut film, SCENE, PLANE, 8)
            .expect_err("last run");
        sheet
            .merge_runs(&mut film, SCENE, PLANE, 3)
            .expect_err("no run there");
    }

    #[test]
    fn splitting_a_run_keeps_both_halves_and_the_scene_length() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 0, 8, Some(a));
        let before = runs(&sheet, &film);
        let op = sheet
            .split_run(&mut film, SCENE, PLANE, 0, 3)
            .expect("split");
        assert_eq!(
            runs(&sheet, &film),
            vec![
                ExposureView {
                    start: 0,
                    len: 3,
                    drawing: Some(a)
                },
                ExposureView {
                    start: 3,
                    len: 5,
                    drawing: Some(a)
                },
                ExposureView {
                    start: 8,
                    len: 4,
                    drawing: None
                },
            ]
        );
        assert_eq!(film.scene_len(SCENE), 12);
        assert!(sheet.validate_sheet(&film).is_empty());

        let mut comp = NoCompositor;
        let mut sound = NoSound;
        let mut events = EventBus::new();
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.revert(&mut cx).expect("undo split");
        }
        assert_eq!(runs(&sheet, &film), before);
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.apply(&mut cx).expect("redo split");
        }
        assert_eq!(runs(&sheet, &film).len(), 3);
    }

    #[test]
    fn a_split_must_fall_inside_the_run() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 0, 4, Some(a));
        sheet
            .split_run(&mut film, SCENE, PLANE, 0, 0)
            .expect_err("at the start");
        sheet
            .split_run(&mut film, SCENE, PLANE, 0, 4)
            .expect_err("at the end");
    }

    #[test]
    fn moving_a_run_to_another_plane_swaps_what_each_shows() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        let (b, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("b");
        let (back, _) = sheet
            .add_plane(
                &mut film,
                SCENE,
                "Back".to_string(),
                PlaneKind::Background,
                Some(0),
            )
            .expect("plane");
        expose(&mut sheet, &mut film, 0, 4, Some(a));
        sheet
            .set_exposure(&mut film, SCENE, back, 4, 2, Some(b))
            .expect("back");
        let front_before = runs(&sheet, &film);
        let op = sheet
            .move_run(&mut film, SCENE, PLANE, 0, back)
            .expect("move");
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 0), None);
        assert_eq!(sheet.drawing_at(&film, SCENE, back, 0), Some(a));
        assert_eq!(sheet.drawing_at(&film, SCENE, back, 3), Some(a));
        assert_eq!(sheet.drawing_at(&film, SCENE, back, 4), Some(b));
        assert_eq!(film.scene_len(SCENE), 12);

        let mut comp = NoCompositor;
        let mut sound = NoSound;
        let mut events = EventBus::new();
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.revert(&mut cx).expect("undo move");
        }
        assert_eq!(runs(&sheet, &film), front_before);
        assert_eq!(sheet.drawing_at(&film, SCENE, back, 4), Some(b));
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.apply(&mut cx).expect("redo move");
        }
        assert_eq!(sheet.drawing_at(&film, SCENE, back, 0), Some(a));
    }

    #[test]
    fn moving_a_run_to_its_own_plane_is_refused() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 0, 4, Some(a));
        sheet
            .move_run(&mut film, SCENE, PLANE, 0, PLANE)
            .expect_err("same plane");
    }

    #[test]
    fn a_cut_moves_later_frames_to_a_new_scene_and_playback_continues() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        let (b, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("b");
        expose(&mut sheet, &mut film, 0, 4, Some(a));
        expose(&mut sheet, &mut film, 4, 4, Some(b));
        // A cue and a camera move on either side of the cut.
        film.scenes[0].cues.push(Cue {
            id: CueId(1),
            frame: 2,
            kind: CueKind::Note,
            text: "before".to_string(),
            viseme: None,
        });
        film.scenes[0].cues.push(Cue {
            id: CueId(2),
            frame: 8,
            kind: CueKind::Note,
            text: "after".to_string(),
            viseme: None,
        });
        film.scenes[0].camera.keys = vec![
            CameraKey::home(0, film.field),
            CameraKey {
                frame: 8,
                x: 40.0,
                y: 40.0,
                zoom: 2.0,
                rotation: 10.0,
                ease: Ease::Linear,
            },
        ];
        let total = film.total_frames();
        let old_start = film.scene_start(SCENE);
        let pose = film.scenes[0].camera.pose_at(6);
        let pose_before = film.scenes[0].camera.pose_at(5);

        let (second, op) = sheet.insert_cut(&mut film, SCENE, 6).expect("cut");
        assert_eq!(film.scene_len(SCENE), 6);
        assert_eq!(film.scene_len(second), 6);
        assert_eq!(film.total_frames(), total);
        assert_eq!(film.scene_start(second), old_start + 6);
        assert_eq!(film.scenes[1].camera.pose_at(0), pose);
        assert_eq!(
            film.scenes[0].camera.pose_at(5),
            pose_before,
            "the move before the cut still reaches the same pose"
        );
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 5), Some(b));
        assert_eq!(
            sheet.drawing_at(&film, second, film.scenes[1].planes[0].id, 0),
            Some(b)
        );
        assert_eq!(film.scenes[0].cues.len(), 1);
        assert_eq!(film.scenes[1].cues[0].frame, 2);
        assert_eq!(film.scenes[1].cues[0].text, "after");
        assert!(sheet.validate_sheet(&film).is_empty());

        let mut comp = NoCompositor;
        let mut sound = NoSound;
        let mut events = EventBus::new();
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.revert(&mut cx).expect("undo cut");
        }
        assert_eq!(film.scenes.len(), 1);
        assert_eq!(film.scene_len(SCENE), 12);
        assert_eq!(film.total_frames(), total);
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 7), Some(b));
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            op.apply(&mut cx).expect("redo cut");
        }
        assert_eq!(film.scenes.len(), 2);
        assert_eq!(film.scene_start(second), old_start + 6);
    }

    #[test]
    fn a_split_and_a_merge_undo_and_redo_in_sequence() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        let (b, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("b");
        expose(&mut sheet, &mut film, 0, 6, Some(a));
        expose(&mut sheet, &mut film, 6, 6, Some(b));
        let original = runs(&sheet, &film);
        let split = sheet
            .split_run(&mut film, SCENE, PLANE, 0, 3)
            .expect("split");
        assert_eq!(runs(&sheet, &film).len(), 3);
        let merge = sheet.merge_runs(&mut film, SCENE, PLANE, 0).expect("merge");
        assert_eq!(runs(&sheet, &film), original, "a merge rejoins the split");

        let mut comp = NoCompositor;
        let mut sound = NoSound;
        let mut events = EventBus::new();
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            merge.revert(&mut cx).expect("undo merge");
        }
        assert_eq!(runs(&sheet, &film).len(), 3);
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            split.revert(&mut cx).expect("undo split");
        }
        assert_eq!(runs(&sheet, &film), original);
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            split.apply(&mut cx).expect("redo split");
        }
        assert_eq!(runs(&sheet, &film).len(), 3);
        {
            let mut cx = cx(&mut film, &mut rasters, &mut comp, &mut sound, &mut events);
            merge.apply(&mut cx).expect("redo merge");
        }
        assert_eq!(runs(&sheet, &film), original);
    }

    #[test]
    fn a_slip_needs_a_real_run_to_slide() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 2, 4, Some(a));
        sheet
            .slip_run(&mut film, SCENE, PLANE, 0, 1)
            .expect_err("an empty run");
        sheet
            .slip_run(&mut film, SCENE, PLANE, 3, 1)
            .expect_err("inside a run, not at its start");
    }

    #[test]
    fn a_cut_must_leave_frames_on_both_sides() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let _ = &mut rasters;
        sheet.insert_cut(&mut film, SCENE, 0).expect_err("start");
        sheet.insert_cut(&mut film, SCENE, 12).expect_err("end");
    }

    #[test]
    fn a_cut_that_splits_a_hold_keeps_the_drawing_on_both_sides() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (a, _) = sheet.new_drawing(&mut film, &mut rasters, None).expect("a");
        expose(&mut sheet, &mut film, 0, 8, Some(a));
        let (second, _) = sheet.insert_cut(&mut film, SCENE, 3).expect("cut");
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 2), Some(a));
        let second_plane = film.scenes[1].planes[0].id;
        assert_eq!(sheet.drawing_at(&film, second, second_plane, 0), Some(a));
        assert_eq!(film.scenes[1].length, 9);
    }
}
