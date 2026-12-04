//! The camera track: where the camera is on each frame, and the edits that change it.

use pegbar_core::prelude::*;

/// Reads and edits a scene's camera track.
#[derive(Clone, Copy, Debug, Default)]
pub struct Track;

impl Track {
    /// A camera operator.
    pub fn new() -> Self {
        Track
    }

    /// The transform from field pixels to output pixels for a plane at `depth`, for an already
    /// interpolated camera pose.
    pub(crate) fn transform_at_depth_with_pose(
        film: &Film,
        pose: CameraPose,
        depth: f32,
        out: Size,
    ) -> Transform {
        let field = film.field;
        let fit = (out.w as f32 / field.w as f32).min(out.h as f32 / field.h as f32);
        let scale = fit * pose.zoom.max(0.01);
        let centre = Point::new(field.w as f32 / 2.0, field.h as f32 / 2.0);
        let depth = depth.max(0.01);
        let camera = Point::new(
            centre.x + (pose.x - centre.x) / depth,
            centre.y + (pose.y - centre.y) / depth,
        );
        Transform::translate(-camera.x, -camera.y)
            .then(Transform::scale(scale, scale))
            .then(Transform::rotate(pose.rotation.to_radians()))
            .then(Transform::translate(out.w as f32 / 2.0, out.h as f32 / 2.0))
    }

    /// The transform from field pixels to output pixels for a plane at `depth`.
    ///
    /// The camera frames the whole field at zoom 1. Its translation is divided by the plane's
    /// depth, so a distant plane shifts less across the frame; zoom and rotation apply to every
    /// plane.
    fn transform_at_depth(
        film: &Film,
        scene: &Scene,
        frame: u32,
        depth: f32,
        out: Size,
    ) -> Transform {
        let pose = scene.camera.pose_at(frame);
        Self::transform_at_depth_with_pose(film, pose, depth, out)
    }

    /// The transform for a plane of a scene on a frame.
    pub fn plane_transform_for(
        film: &Film,
        scene: &Scene,
        plane: &Plane,
        frame: u32,
        out: Size,
    ) -> Result<Transform> {
        if frame >= scene.length {
            return Err(PegbarError::FrameOutOfRange {
                scene: scene.id,
                frame,
                len: scene.length,
            });
        }
        Ok(Self::transform_at_depth(
            film,
            scene,
            frame,
            plane.depth,
            out,
        ))
    }

    /// The transform for the field itself, which is the camera plane at depth 1.
    pub fn field_transform(film: &Film, scene: &Scene, frame: u32, out: Size) -> Transform {
        Self::transform_at_depth(film, scene, frame, 1.0, out)
    }

    fn edit(
        film: &mut Film,
        scene: SceneId,
        change: impl FnOnce(&mut CameraTrack) -> Result<()>,
    ) -> Result<Op> {
        let scene_ref = film
            .scene_mut(scene)
            .ok_or(PegbarError::NoSuchScene(scene))?;
        let before = scene_ref.camera.clone();
        change(&mut scene_ref.camera)?;
        let after = scene_ref.camera.clone();
        Ok(Op::Camera {
            scene,
            before,
            after,
        })
    }
}

/// A drawing's offset from the peg registration, plus its plane's offset.
pub fn drawing_offset(plane: &Plane, drawing: &Drawing) -> Point {
    Point::new(
        plane.offset.x + drawing.peg_offset.x,
        plane.offset.y + drawing.peg_offset.y,
    )
}

impl CameraOps for Track {
    fn pose_at(&self, film: &Film, scene: SceneId, frame: u32) -> Result<CameraPose> {
        let scene_ref = film.scene(scene).ok_or(PegbarError::NoSuchScene(scene))?;
        if frame >= scene_ref.length {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame,
                len: scene_ref.length,
            });
        }
        Ok(scene_ref.camera.pose_at(frame))
    }

    fn plane_transform(
        &self,
        film: &Film,
        scene: SceneId,
        plane: PlaneId,
        frame: u32,
        out_size: Size,
    ) -> Result<Transform> {
        let scene_ref = film.scene(scene).ok_or(PegbarError::NoSuchScene(scene))?;
        let plane_ref = scene_ref
            .plane(plane)
            .ok_or(PegbarError::NoSuchPlane(plane))?;
        Self::plane_transform_for(film, scene_ref, plane_ref, frame, out_size)
    }

    fn set_key(&mut self, film: &mut Film, scene: SceneId, key: CameraKey) -> Result<Op> {
        let length = film.scene_len(scene);
        if key.frame >= length {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame: key.frame,
                len: length,
            });
        }
        if key.zoom <= 0.0 {
            return Err(PegbarError::invalid(
                "a camera key's zoom must be above zero",
            ));
        }
        Self::edit(film, scene, |track| {
            match track.keys.iter().position(|k| k.frame == key.frame) {
                Some(i) => track.keys[i] = key,
                None => {
                    track.keys.push(key);
                    track.keys.sort_by_key(|k| k.frame);
                }
            }
            Ok(())
        })
    }

    fn remove_key(&mut self, film: &mut Film, scene: SceneId, frame: u32) -> Result<Op> {
        Self::edit(film, scene, |track| {
            if track.keys.len() == 1 {
                return Err(PegbarError::invalid(
                    "a scene needs one camera key; move it instead of removing it",
                ));
            }
            let before = track.keys.len();
            track.keys.retain(|k| k.frame != frame);
            if track.keys.len() == before {
                return Err(PegbarError::invalid(format!(
                    "no camera key on frame {frame}"
                )));
            }
            Ok(())
        })
    }

    fn set_ease(&mut self, film: &mut Film, scene: SceneId, frame: u32, ease: Ease) -> Result<Op> {
        Self::edit(film, scene, |track| {
            let key = track
                .keys
                .iter_mut()
                .find(|k| k.frame == frame)
                .ok_or_else(|| PegbarError::invalid(format!("no camera key on frame {frame}")))?;
            key.ease = ease;
            Ok(())
        })
    }

    fn set_guides(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        fields: u8,
        safe_action: f32,
        safe_title: f32,
        show: bool,
    ) -> Result<Op> {
        if safe_action < 0.0 || safe_action >= 0.5 || safe_title < 0.0 || safe_title >= 0.5 {
            return Err(PegbarError::invalid(
                "safe areas are margins between 0 and half the frame",
            ));
        }
        Self::edit(film, scene, |track| {
            track.guide_fields = fields;
            track.safe_action = safe_action;
            track.safe_title = safe_title;
            track.show_guides = show;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCENE: SceneId = SceneId(1);
    const PLANE: PlaneId = PlaneId(1);

    fn film() -> Film {
        Film::new("t", Fps::new(24, 1), Field::new(100, 100, 96.0), 24)
    }

    #[test]
    fn a_home_camera_maps_the_field_onto_the_output() {
        let film = film();
        let scene = &film.scenes[0];
        let t = Track::plane_transform_for(&film, scene, &scene.planes[0], 0, Size::new(200, 200))
            .expect("transform");
        let corner = t.apply(Point::new(0.0, 0.0));
        assert!(
            (corner.x - 0.0).abs() < 1e-3 && (corner.y - 0.0).abs() < 1e-3,
            "{corner:?}"
        );
        let far = t.apply(Point::new(100.0, 100.0));
        assert!((far.x - 200.0).abs() < 1e-3, "{far:?}");
    }

    #[test]
    fn keys_are_kept_sorted_and_replace_by_frame() {
        let mut film = film();
        let field = film.field;
        let mut track = Track::new();
        track
            .set_key(
                &mut film,
                SCENE,
                CameraKey {
                    frame: 12,
                    x: 60.0,
                    ..CameraKey::home(12, field)
                },
            )
            .expect("key");
        track
            .set_key(
                &mut film,
                SCENE,
                CameraKey {
                    frame: 6,
                    x: 40.0,
                    ..CameraKey::home(6, field)
                },
            )
            .expect("key");
        let keys = &film.scenes[0].camera.keys;
        assert_eq!(
            keys.iter().map(|k| k.frame).collect::<Vec<_>>(),
            vec![0, 6, 12]
        );
        track
            .set_key(
                &mut film,
                SCENE,
                CameraKey {
                    frame: 6,
                    x: 45.0,
                    ..CameraKey::home(6, field)
                },
            )
            .expect("replace");
        assert_eq!(film.scenes[0].camera.keys.len(), 3);
        assert_eq!(film.scenes[0].camera.keys[1].x, 45.0);
    }

    #[test]
    fn a_key_past_the_end_or_with_no_zoom_is_refused() {
        let mut film = film();
        let field = film.field;
        let mut track = Track::new();
        assert!(track
            .set_key(&mut film, SCENE, CameraKey::home(99, field))
            .is_err());
        assert!(track
            .set_key(
                &mut film,
                SCENE,
                CameraKey {
                    zoom: 0.0,
                    ..CameraKey::home(3, field)
                }
            )
            .is_err());
    }

    #[test]
    fn the_last_key_cannot_be_removed_and_a_missing_key_is_an_error() {
        let mut film = film();
        let field = film.field;
        let mut track = Track::new();
        assert!(track.remove_key(&mut film, SCENE, 0).is_err());
        track
            .set_key(&mut film, SCENE, CameraKey::home(5, field))
            .expect("key");
        assert!(track.remove_key(&mut film, SCENE, 9).is_err());
        track.remove_key(&mut film, SCENE, 5).expect("remove");
        assert_eq!(film.scenes[0].camera.keys.len(), 1);
    }

    #[test]
    fn an_edit_returns_an_op_that_restores_the_track() {
        let mut film = film();
        let field = film.field;
        let mut track = Track::new();
        let before = film.scenes[0].camera.clone();
        let op = track
            .set_key(&mut film, SCENE, CameraKey::home(8, field))
            .expect("key");
        let mut rasters = pegbar_core::testing::FlatStore::new();
        let mut comp = crate::Compositor::new(1);
        let mut sound = pegbar_core::testing::NoSound;
        let mut events = EventBus::new();
        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.revert(&mut cx).expect("revert");
        }
        assert_eq!(film.scenes[0].camera, before);
    }

    #[test]
    fn guides_reject_margins_outside_the_frame() {
        let mut film = film();
        let mut track = Track::new();
        assert!(track
            .set_guides(&mut film, SCENE, 12, 0.6, 0.1, true)
            .is_err());
        track
            .set_guides(&mut film, SCENE, 16, 0.05, 0.1, true)
            .expect("guides");
        assert_eq!(film.scenes[0].camera.guide_fields, 16);
        assert!(film.scenes[0].camera.show_guides);
    }

    #[test]
    fn a_far_plane_transform_shifts_less() {
        let mut film = film();
        film.scenes[0].camera.keys[0].x = 70.0;
        let scene = &film.scenes[0];
        let near =
            Track::plane_transform_for(&film, scene, &scene.planes[0], 0, Size::new(100, 100))
                .expect("near");
        let mut far_plane = scene.planes[0].clone();
        far_plane.depth = 2.0;
        let far = Track::plane_transform_for(&film, scene, &far_plane, 0, Size::new(100, 100))
            .expect("far");
        let near_x = near.apply(Point::new(50.0, 50.0)).x;
        let far_x = far.apply(Point::new(50.0, 50.0)).x;
        assert!(
            near_x < far_x,
            "the near plane moved further left: {near_x} vs {far_x}"
        );
    }

    #[test]
    fn pose_and_transform_refuse_frames_past_the_end() {
        let film = film();
        let track = Track::new();
        assert!(track.pose_at(&film, SCENE, 24).is_err());
        assert!(track
            .plane_transform(&film, SCENE, PLANE, 24, Size::new(10, 10))
            .is_err());
        assert!(track.pose_at(&film, SceneId(9), 0).is_err());
    }
}
