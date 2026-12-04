//! Timing and structure: everything that changes the exposure sheet, the planes, the scenes or
//! the drawing index.
//!
//! Every method applies its change and returns the op that reverts it, so the caller records the
//! op and nothing else. Structural edits that touch a whole scene return an [`Op::Scene`], which
//! carries the scene before and after; edits to one plane return an [`Op::Plane`].

#![warn(missing_docs)]

pub mod clock;
mod numbering;
mod timing;
mod validate;

use std::collections::BTreeSet;

use pegbar_core::prelude::*;

pub use clock::{frame_at, play_range, seconds_for_frame};
pub use numbering::Numbering;
pub use validate::SheetIssue;

/// The exposure sheet's operations: everything lives in the film and the store, except the
/// numbering scheme and the numbers of drawings that have been removed.
#[derive(Clone, Debug, Default)]
pub struct Sheet {
    numbering: Numbering,
    retired: BTreeSet<String>,
}

impl Sheet {
    /// A sheet operator.
    pub fn new() -> Self {
        Sheet::default()
    }
}

pub(crate) fn scene_index(film: &Film, scene: SceneId) -> Result<usize> {
    film.scenes
        .iter()
        .position(|s| s.id == scene)
        .ok_or(PegbarError::NoSuchScene(scene))
}

pub(crate) fn plane_index(scene: &Scene, plane: PlaneId) -> Result<usize> {
    scene
        .planes
        .iter()
        .position(|p| p.id == plane)
        .ok_or(PegbarError::NoSuchPlane(plane))
}

fn read_all(raster: &dyn Raster) -> Result<Vec<u8>> {
    let mut out = vec![0u8; raster.size().area() as usize * 4];
    raster.read_rect(raster.size().as_rect(), &mut out)?;
    Ok(out)
}

/// The letter a plane's drawings are numbered with: the first plane is A, the second B, and so on.
pub(crate) fn plane_letter(index: usize) -> char {
    char::from(b'A' + (index % 26) as u8)
}

impl SheetOps for Sheet {
    fn new_drawing(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        name: Option<String>,
    ) -> Result<(DrawingId, Op)> {
        let id = film.next_drawing_id();
        let drawing = Drawing::new(
            id,
            name.unwrap_or_else(|| format!("A{}", id.0)),
            film.field.size(),
        );
        let channel = film.settings.active_channel;
        let size = drawing.size;
        film.drawings.push(drawing.clone());
        rasters.create(id, channel, size)?;
        Ok((
            id,
            Op::Compound(vec![
                Op::Drawing {
                    before: None,
                    after: Some(drawing),
                },
                Op::RasterCreate {
                    drawing: id,
                    channel,
                    size,
                },
            ]),
        ))
    }

    fn ensure_channel(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        drawing: DrawingId,
        channel: Channel,
    ) -> Result<Op> {
        let size = film
            .drawing(drawing)
            .ok_or(PegbarError::NoSuchDrawing(drawing))?
            .size;
        if rasters.contains(drawing, channel) {
            return Ok(Op::Compound(Vec::new()));
        }
        rasters.create(drawing, channel, size)?;
        Ok(Op::RasterCreate {
            drawing,
            channel,
            size,
        })
    }

    fn duplicate_drawing(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        drawing: DrawingId,
    ) -> Result<(DrawingId, Op)> {
        let source = film
            .drawing(drawing)
            .ok_or(PegbarError::NoSuchDrawing(drawing))?
            .clone();
        let id = film.next_drawing_id();
        let mut copy = source.clone();
        copy.id = id;
        copy.name = format!("{} copy", source.name);
        film.drawings.push(copy.clone());
        let mut ops = vec![Op::Drawing {
            before: None,
            after: Some(copy),
        }];
        for channel in Channel::ALL {
            if rasters.contains(drawing, channel) {
                rasters.clone_channel(drawing, id, channel)?;
                ops.push(Op::RasterClone {
                    from: drawing,
                    to: id,
                    channel,
                });
            }
        }
        Ok((id, Op::Compound(ops)))
    }

    fn remove_drawing(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        drawing: DrawingId,
    ) -> Result<Op> {
        let meta = film
            .drawing(drawing)
            .ok_or(PegbarError::NoSuchDrawing(drawing))?
            .clone();
        let mut ops = Vec::new();

        // Exposures first, so the drawing is unreferenced before its pixels go.
        for scene in &mut film.scenes {
            let length = scene.length;
            let scene_id = scene.id;
            let mut changed = Vec::new();
            for (index, plane) in scene.planes.iter_mut().enumerate() {
                if !plane.drawings().contains(&drawing) {
                    continue;
                }
                let before = plane.clone();
                for exposure in &mut plane.exposures {
                    if exposure.drawing == Some(drawing) {
                        exposure.drawing = None;
                    }
                }
                plane.normalise(length);
                changed.push((index, before, plane.clone()));
            }
            for (index, before, after) in changed {
                ops.push(Op::Plane {
                    scene: scene_id,
                    index,
                    before: Some(before),
                    after: Some(after),
                });
            }
        }

        for channel in Channel::ALL {
            if let Some(raster) = rasters.raster(drawing, channel) {
                ops.push(Op::RasterRemove {
                    drawing,
                    channel,
                    size: raster.size(),
                    pixels: read_all(raster)?,
                });
                rasters.remove(drawing, channel)?;
            }
        }

        film.drawings.retain(|d| d.id != drawing);
        crate::numbering::retire(&mut self.retired, &meta.name);
        ops.push(Op::Drawing {
            before: Some(meta),
            after: None,
        });
        Ok(Op::Compound(ops))
    }

    fn rename_drawing(&mut self, film: &mut Film, drawing: DrawingId, name: String) -> Result<Op> {
        let d = film
            .drawing_mut(drawing)
            .ok_or(PegbarError::NoSuchDrawing(drawing))?;
        let before = d.meta();
        d.name = name;
        let after = d.meta();
        Ok(Op::DrawingMeta {
            drawing,
            before,
            after,
        })
    }

    fn set_exposure(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        len: u32,
        drawing: Option<DrawingId>,
    ) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let length = film.scenes[scene_index].length;
        if start > length {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame: start,
                len: length,
            });
        }
        if let Some(d) = drawing {
            if film.drawing(d).is_none() {
                return Err(PegbarError::NoSuchDrawing(d));
            }
        }
        let index = plane_index(&film.scenes[scene_index], plane)?;
        let before = film.scenes[scene_index].planes[index].clone();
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

    fn insert_frames(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        len: u32,
        drawing: Option<DrawingId>,
    ) -> Result<Op> {
        let index = scene_index(film, scene)?;
        let before = film.scenes[index].clone();
        let length = before.length;
        if start > length {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame: start,
                len: length,
            });
        }
        {
            let sc = &mut film.scenes[index];
            for p in &mut sc.planes {
                let shown = if p.id == plane { drawing } else { None };
                p.insert(start, len, shown);
                p.normalise(length + len);
            }
            sc.length = length + len;
            sc.shift_marks(start, len as i32);
        }
        let after = film.scenes[index].clone();
        Ok(Op::Scene {
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    fn remove_frames(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        start: u32,
        len: u32,
    ) -> Result<Op> {
        let index = scene_index(film, scene)?;
        let before = film.scenes[index].clone();
        let length = before.length;
        if start.saturating_add(len) > length {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame: start.saturating_add(len),
                len: length,
            });
        }
        {
            let sc = &mut film.scenes[index];
            for p in &mut sc.planes {
                p.remove_range(start, len);
                p.normalise(length - len);
            }
            sc.length = length - len;
            sc.shift_marks(start, -(len as i32));
        }
        let after = film.scenes[index].clone();
        Ok(Op::Scene {
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    fn set_scene_length(&mut self, film: &mut Film, scene: SceneId, length: u32) -> Result<Op> {
        let index = scene_index(film, scene)?;
        let before = film.scenes[index].clone();
        film.scenes[index].set_length(length);
        let after = film.scenes[index].clone();
        Ok(Op::Scene {
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    fn slip_plane(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        by: i32,
    ) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let index = plane_index(&film.scenes[scene_index], plane)?;
        let length = film.scenes[scene_index].length as i64;
        let before = film.scenes[scene_index].planes[index].clone();
        {
            let target = &mut film.scenes[scene_index].planes[index];
            let mut shifted = Vec::with_capacity(target.exposures.len());
            for e in &target.exposures {
                let from = i64::from(e.start) + i64::from(by);
                let to = from + i64::from(e.len);
                let from = from.max(0);
                let to = to.min(length);
                if to > from {
                    shifted.push(Exposure::new(from as u32, (to - from) as u32, e.drawing));
                }
            }
            target.exposures = shifted;
            target.normalise(length as u32);
        }
        let after = film.scenes[scene_index].planes[index].clone();
        Ok(Op::Plane {
            scene,
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    fn add_plane(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        name: String,
        kind: PlaneKind,
        index: Option<usize>,
    ) -> Result<(PlaneId, Op)> {
        let scene_index = scene_index(film, scene)?;
        let id = film.next_plane_id();
        let length = film.scenes[scene_index].length;
        let plane = Plane::new(id, name, kind, length);
        let at = index
            .unwrap_or(usize::MAX)
            .min(film.scenes[scene_index].planes.len());
        film.scenes[scene_index].planes.insert(at, plane.clone());
        Ok((
            id,
            Op::Plane {
                scene,
                index: at,
                before: None,
                after: Some(plane),
            },
        ))
    }

    fn remove_plane(&mut self, film: &mut Film, scene: SceneId, plane: PlaneId) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let index = plane_index(&film.scenes[scene_index], plane)?;
        if film.scenes[scene_index].planes.len() == 1 {
            return Err(PegbarError::invalid(
                "a scene needs at least one plane; add another before removing this one",
            ));
        }
        let before = film.scenes[scene_index].planes.remove(index);
        Ok(Op::Plane {
            scene,
            index,
            before: Some(before),
            after: None,
        })
    }

    fn move_plane(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        index: usize,
    ) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let from = plane_index(&film.scenes[scene_index], plane)?;
        let before = film.scenes[scene_index].clone();
        {
            let planes = &mut film.scenes[scene_index].planes;
            let moved = planes.remove(from);
            planes.insert(index.min(planes.len()), moved);
        }
        let after = film.scenes[scene_index].clone();
        Ok(Op::Scene {
            index: scene_index,
            before: Some(before),
            after: Some(after),
        })
    }

    fn set_plane(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        change: PlaneChange,
    ) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let index = plane_index(&film.scenes[scene_index], plane)?;
        let before = film.scenes[scene_index].planes[index].clone();
        {
            let target = &mut film.scenes[scene_index].planes[index];
            if let Some(name) = change.name {
                target.name = name;
            }
            if let Some(depth) = change.depth {
                target.depth = depth.max(0.01);
            }
            if let Some(opacity) = change.opacity {
                target.opacity = opacity.clamp(0.0, 1.0);
            }
            if let Some(visible) = change.visible {
                target.visible = visible;
            }
            if let Some(locked) = change.locked {
                target.locked = locked;
            }
            if let Some(blend) = change.blend {
                target.blend = blend;
            }
            if let Some(offset) = change.offset {
                target.offset = offset;
            }
        }
        let after = film.scenes[scene_index].planes[index].clone();
        Ok(Op::Plane {
            scene,
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    fn add_scene(
        &mut self,
        film: &mut Film,
        name: String,
        length: u32,
        after: Option<SceneId>,
    ) -> Result<(SceneId, Op)> {
        let id = film.next_scene_id();
        let plane_id = film.next_plane_id();
        let mut scene = Scene::new(id, name, length, film.field);
        scene.planes[0].id = plane_id;
        let index = match after {
            Some(after) => scene_index(film, after)? + 1,
            None => film.scenes.len(),
        };
        film.scenes.insert(index, scene.clone());
        Ok((
            id,
            Op::Scene {
                index,
                before: None,
                after: Some(scene),
            },
        ))
    }

    fn remove_scene(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        scene: SceneId,
    ) -> Result<Op> {
        let index = scene_index(film, scene)?;
        if film.scenes.len() == 1 {
            return Err(PegbarError::invalid(
                "a film needs at least one scene; add another before removing this one",
            ));
        }
        let removed = film.scenes[index].clone();
        let mut ops = vec![Op::Scene {
            index,
            before: Some(removed.clone()),
            after: None,
        }];

        // Drawings nothing else shows go with the scene.
        let mut others: Vec<DrawingId> = Vec::new();
        for (i, s) in film.scenes.iter().enumerate() {
            if i != index {
                others.extend(s.planes.iter().flat_map(Plane::drawings));
            }
        }
        for drawing in removed.planes.iter().flat_map(Plane::drawings) {
            if others.contains(&drawing) {
                continue;
            }
            let meta = film.drawing(drawing).cloned();
            for channel in Channel::ALL {
                if let Some(raster) = rasters.raster(drawing, channel) {
                    ops.push(Op::RasterRemove {
                        drawing,
                        channel,
                        size: raster.size(),
                        pixels: read_all(raster)?,
                    });
                    rasters.remove(drawing, channel)?;
                }
            }
            film.drawings.retain(|d| d.id != drawing);
            if let Some(meta) = &meta {
                crate::numbering::retire(&mut self.retired, &meta.name);
            }
            ops.push(Op::Drawing {
                before: meta,
                after: None,
            });
        }

        film.scenes.remove(index);
        if film.settings.active_scene == scene {
            let before = film.settings.clone();
            film.settings.active_scene = film.scenes[0].id;
            film.settings.active_plane = film.scenes[0].planes[0].id;
            ops.push(Op::Settings {
                before,
                after: film.settings.clone(),
            });
        }
        Ok(Op::Compound(ops))
    }

    fn move_scene(&mut self, film: &mut Film, scene: SceneId, index: usize) -> Result<Op> {
        let from = scene_index(film, scene)?;
        let before: Vec<SceneId> = film.scenes.iter().map(|s| s.id).collect();
        let moved = film.scenes.remove(from);
        film.scenes.insert(index.min(film.scenes.len()), moved);
        let after: Vec<SceneId> = film.scenes.iter().map(|s| s.id).collect();
        Ok(Op::SceneOrder { before, after })
    }

    fn rename_scene(&mut self, film: &mut Film, scene: SceneId, name: String) -> Result<Op> {
        let index = scene_index(film, scene)?;
        let before = film.scenes[index].clone();
        film.scenes[index].name = name;
        let after = film.scenes[index].clone();
        Ok(Op::Scene {
            index,
            before: Some(before),
            after: Some(after),
        })
    }

    fn renumber_drawings(&mut self, film: &mut Film, scene: SceneId, plane: PlaneId) -> Result<Op> {
        let numbering = self.numbering;
        self.renumber_drawings_with(film, scene, plane, numbering)
    }

    fn drawing_at(
        &self,
        film: &Film,
        scene: SceneId,
        plane: PlaneId,
        frame: u32,
    ) -> Option<DrawingId> {
        film.plane(scene, plane)?.drawing_at(frame)
    }

    fn exposures(&self, film: &Film, scene: SceneId, plane: PlaneId) -> Vec<ExposureView> {
        film.plane(scene, plane)
            .map(|p| {
                p.exposures
                    .iter()
                    .map(|e| ExposureView {
                        start: e.start,
                        len: e.len,
                        drawing: e.drawing,
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn validate(&self, film: &Film) -> Vec<Issue> {
        self.validate_sheet(film)
            .into_iter()
            .map(SheetIssue::into_issue)
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pegbar_core::testing::{FlatStore, NoCompositor, NoSound};

    fn world() -> (Film, FlatStore) {
        (
            Film::new("Test", Fps::new(24, 1), Field::new(32, 32, 96.0), 24),
            FlatStore::new(),
        )
    }

    /// The default film's scene and plane ids, so a test can pass them in the same call as
    /// `&mut film`.
    const SCENE: SceneId = SceneId(1);
    const PLANE: PlaneId = PlaneId(1);

    #[test]
    fn a_new_drawing_can_be_shown_and_found_again() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (id, _op) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("new drawing");
        assert!(
            rasters.contains(id, Channel::Pencil),
            "active channel exists"
        );
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 4, 2, Some(id))
            .expect("expose");
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 4), Some(id));
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 6), None);
        assert_eq!(sheet.exposures(&film, SCENE, PLANE).len(), 3);
        assert!(film.validate().is_empty());
    }

    #[test]
    fn a_hold_is_one_long_exposure() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (id, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("new");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 24, Some(id))
            .expect("expose");
        let runs = sheet.exposures(&film, SCENE, PLANE);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].len, 24);
    }

    #[test]
    fn inserting_and_removing_frames_keeps_every_plane_covering_the_scene() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (id, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("new");
        let (bg, _) = sheet
            .add_plane(
                &mut film,
                SCENE,
                "Sky".to_string(),
                PlaneKind::Background,
                Some(0),
            )
            .expect("plane");
        sheet
            .set_exposure(&mut film, SCENE, bg, 0, 24, None)
            .expect("expose");
        // The drawing sits after the point frames are inserted at, so it has to move.
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 8, 4, Some(id))
            .expect("expose");

        sheet
            .insert_frames(&mut film, SCENE, PLANE, 4, 3, None)
            .expect("insert");
        assert_eq!(film.scene_len(SCENE), 27);
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 8), None);
        assert_eq!(
            sheet.drawing_at(&film, SCENE, PLANE, 11),
            Some(id),
            "the drawing moved later by three frames"
        );
        assert_eq!(
            sheet.drawing_at(&film, SCENE, PLANE, 14),
            Some(id),
            "and kept its length"
        );
        assert!(film.validate().is_empty(), "{:?}", film.validate());

        sheet.remove_frames(&mut film, SCENE, 4, 3).expect("remove");
        assert_eq!(film.scene_len(SCENE), 24);
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 8), Some(id));
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 11), Some(id));
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 12), None);
        assert!(film.validate().is_empty(), "{:?}", film.validate());
    }

    #[test]
    fn a_run_ending_at_the_insertion_point_does_not_move() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (id, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("new");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 4, Some(id))
            .expect("expose");
        sheet
            .insert_frames(&mut film, SCENE, PLANE, 4, 3, None)
            .expect("insert");
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 3), Some(id));
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 4), None);
        assert_eq!(film.scene_len(SCENE), 27);
    }

    #[test]
    fn frames_past_the_end_are_refused() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        sheet
            .insert_frames(&mut film, SCENE, PLANE, 99, 1, None)
            .expect_err("past the end");
        sheet
            .remove_frames(&mut film, SCENE, 20, 10)
            .expect_err("past the end");
        let _ = &mut rasters;
    }

    #[test]
    fn duplicating_a_drawing_copies_its_pixels() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (id, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("new");
        rasters
            .raster_of_mut(id, Channel::Pencil)
            .expect("raster")
            .write_rect(Size::new(32, 32).as_rect(), &[200u8; 32 * 32 * 4])
            .expect("write");
        sheet
            .ensure_channel(&mut film, &mut rasters, id, Channel::Ink)
            .expect("ink channel");
        let (copy, _op) = sheet
            .duplicate_drawing(&mut film, &mut rasters, id)
            .expect("copy");
        assert_ne!(copy, id);
        assert_eq!(
            rasters.channels(copy),
            vec![Channel::Pencil, Channel::Ink],
            "every channel came across"
        );
        assert_eq!(
            rasters
                .raster_of(copy, Channel::Pencil)
                .expect("raster")
                .pixels()[3],
            200
        );
    }

    #[test]
    fn removing_a_drawing_clears_its_exposures_and_pixels_and_undo_restores_both() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (id, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("new");
        rasters
            .raster_of_mut(id, Channel::Pencil)
            .expect("raster")
            .write_rect(Size::new(32, 32).as_rect(), &[9u8; 32 * 32 * 4])
            .expect("write");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 6, Some(id))
            .expect("expose");
        let op = sheet
            .remove_drawing(&mut film, &mut rasters, id)
            .expect("remove");
        assert!(film.drawing(id).is_none());
        assert!(!rasters.contains(id, Channel::Pencil));
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 0), None);
        assert!(film.validate().is_empty());

        let mut comp = NoCompositor;
        let mut sound = NoSound;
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
        assert!(film.drawing(id).is_some());
        assert_eq!(
            rasters
                .raster_of(id, Channel::Pencil)
                .expect("raster")
                .pixels()[3],
            9,
            "the pixels came back"
        );
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 0), Some(id));
    }

    #[test]
    fn slipping_a_plane_drops_what_falls_off_the_end() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (id, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("new");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 4, Some(id))
            .expect("expose");
        sheet.slip_plane(&mut film, SCENE, PLANE, 20).expect("slip");
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 20), Some(id));
        assert_eq!(sheet.drawing_at(&film, SCENE, PLANE, 0), None);
        assert!(film.validate().is_empty());
        sheet
            .slip_plane(&mut film, SCENE, PLANE, -30)
            .expect("slip back");
        assert!(film
            .plane(SCENE, PLANE)
            .expect("plane")
            .drawings()
            .is_empty());
        assert!(film.validate().is_empty());
    }

    #[test]
    fn the_last_plane_and_the_last_scene_cannot_be_removed() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        sheet
            .remove_plane(&mut film, SCENE, PLANE)
            .expect_err("last plane");
        sheet
            .remove_scene(&mut film, &mut rasters, SCENE)
            .expect_err("last scene");
    }

    #[test]
    fn removing_a_scene_takes_its_private_drawings_with_it() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (shared, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("shared");
        let (private, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("private");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(shared))
            .expect("expose");
        let (second, _) = sheet
            .add_scene(&mut film, "Scene 2".to_string(), 12, None)
            .expect("scene");
        let second_plane = film.scene(second).expect("scene").planes[0].id;
        sheet
            .set_exposure(&mut film, second, second_plane, 0, 2, Some(shared))
            .expect("expose");
        sheet
            .set_exposure(&mut film, second, second_plane, 2, 2, Some(private))
            .expect("expose");

        sheet
            .remove_scene(&mut film, &mut rasters, second)
            .expect("remove");
        assert!(
            film.drawing(shared).is_some(),
            "still used by the first scene"
        );
        assert!(
            film.drawing(private).is_none(),
            "only the removed scene used it"
        );
        assert!(!rasters.contains(private, Channel::Pencil));
        assert_eq!(film.scenes.len(), 1);
        assert!(film.validate().is_empty(), "{:?}", film.validate());
    }

    #[test]
    fn renumbering_names_drawings_in_exposure_order_per_plane() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (first, _) = sheet
            .new_drawing(&mut film, &mut rasters, Some("zz".to_string()))
            .expect("a");
        let (second, _) = sheet
            .new_drawing(&mut film, &mut rasters, Some("yy".to_string()))
            .expect("b");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(second))
            .expect("expose");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 2, 2, Some(first))
            .expect("expose");
        sheet
            .renumber_drawings(&mut film, SCENE, PLANE)
            .expect("renumber");
        assert_eq!(film.drawing(second).expect("b").name, "A1");
        assert_eq!(film.drawing(first).expect("a").name, "A2");
    }

    #[test]
    fn moving_a_plane_reorders_the_stack_and_undo_restores_it() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (bg, _) = sheet
            .add_plane(
                &mut film,
                SCENE,
                "Sky".to_string(),
                PlaneKind::Background,
                Some(0),
            )
            .expect("plane");
        let order = |film: &Film| {
            film.scenes[0]
                .planes
                .iter()
                .map(|p| p.name.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(order(&film), vec!["Sky", "Character"]);
        let op = sheet.move_plane(&mut film, SCENE, bg, 1).expect("move");
        assert_eq!(order(&film), vec!["Character", "Sky"]);
        let mut comp = NoCompositor;
        let mut sound = NoSound;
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
        assert_eq!(order(&film), vec!["Sky", "Character"]);
    }

    #[test]
    fn reordering_scenes_and_undoing_keeps_them_all() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (second, _) = sheet
            .add_scene(&mut film, "Scene 2".to_string(), 6, None)
            .expect("scene");
        let op = sheet.move_scene(&mut film, second, 0).expect("move");
        assert_eq!(film.scenes[0].name, "Scene 2");
        assert_eq!(film.total_frames(), 30);
        let mut comp = NoCompositor;
        let mut sound = NoSound;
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
        assert_eq!(film.scenes[0].name, "Scene 1");
        assert_eq!(film.scenes.len(), 2);
    }

    #[test]
    fn setting_a_plane_clamped_its_values() {
        let (mut film, _) = world();
        let mut sheet = Sheet::new();
        sheet
            .set_plane(
                &mut film,
                SCENE,
                PLANE,
                PlaneChange {
                    opacity: Some(4.0),
                    depth: Some(0.0),
                    name: Some("Hero".to_string()),
                    ..PlaneChange::default()
                },
            )
            .expect("set");
        let plane = film.plane(SCENE, PLANE).expect("plane");
        assert_eq!(plane.opacity, 1.0);
        assert!(plane.depth >= 0.01);
        assert_eq!(plane.name, "Hero");
    }

    #[test]
    fn ensure_channel_is_idempotent() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let (id, _) = sheet
            .new_drawing(&mut film, &mut rasters, None)
            .expect("new");
        let again = sheet
            .ensure_channel(&mut film, &mut rasters, id, Channel::Pencil)
            .expect("again");
        assert!(matches!(again, Op::Compound(ref ops) if ops.is_empty()));
        sheet
            .ensure_channel(&mut film, &mut rasters, id, Channel::Paint)
            .expect("paint");
        assert_eq!(rasters.channels(id), vec![Channel::Pencil, Channel::Paint]);
    }

    /// A tiny deterministic generator: the same edits every run, so a failure names a step.
    struct Rng(u64);

    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0
        }

        fn below(&mut self, n: usize) -> usize {
            (self.next() % n as u64) as usize
        }

        fn range(&mut self, from: i32, to: i32) -> i32 {
            from + self.below((to - from + 1) as usize) as i32
        }
    }

    fn assert_sheet_consistent(sheet: &Sheet, film: &Film, step: usize) {
        for scene in &film.scenes {
            assert!(scene.length > 0, "step {step}: scene became empty");
            for plane in &scene.planes {
                let mut at = 0;
                for run in &plane.exposures {
                    assert_eq!(
                        run.start, at,
                        "step {step}: {} has a gap or overlap at {at}",
                        plane.name
                    );
                    assert!(run.len > 0, "step {step}: an empty run survived");
                    at = at.saturating_add(run.len);
                }
                assert_eq!(
                    at, scene.length,
                    "step {step}: plane \"{}\" covers {at} of {} frames",
                    plane.name, scene.length
                );
            }
        }
        let errors = sheet.sheet_errors(film);
        assert!(errors.is_empty(), "step {step}: {errors:?}");
    }

    fn plane_runs(sheet: &Sheet, film: &Film, scene: SceneId, plane: PlaneId) -> Vec<ExposureView> {
        sheet.exposures(film, scene, plane)
    }

    #[test]
    fn a_random_sequence_of_edits_keeps_the_sheet_consistent_and_undoes_exactly() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        let mut drawings = Vec::new();
        for n in 0..5 {
            let (id, _) = sheet
                .new_drawing(&mut film, &mut rasters, Some(format!("drawing {n}")))
                .expect("drawing");
            drawings.push(id);
        }
        let (back, _) = sheet
            .add_plane(
                &mut film,
                SCENE,
                "Back".to_string(),
                PlaneKind::Background,
                Some(0),
            )
            .expect("back plane");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 6, Some(drawings[0]))
            .expect("seed a");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 6, 6, Some(drawings[1]))
            .expect("seed b");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 12, 6, Some(drawings[2]))
            .expect("seed c");
        sheet
            .set_exposure(&mut film, SCENE, back, 0, 24, Some(drawings[3]))
            .expect("seed back");

        let mut scenes = vec![SCENE];
        let mut planes: Vec<Vec<PlaneId>> = vec![vec![back, PLANE]];
        let initial = film.clone();
        let mut ops = Vec::new();
        let mut rng = Rng(0x9e37_79b9_7f4a_7c15);

        for step in 0..400 {
            let scene_at = rng.below(scenes.len());
            let scene = scenes[scene_at];
            let plane = planes[scene_at][rng.below(planes[scene_at].len())];
            let length = film.scene_len(scene);
            let operation = rng.below(9);
            let op = match operation {
                0 => {
                    let start = rng.below(length as usize + 1) as u32;
                    let len = rng.below(6) as u32 + 1;
                    let drawing = drawings[rng.below(drawings.len())];
                    sheet.set_exposure(&mut film, scene, plane, start, len, Some(drawing))
                }
                1 => {
                    let start = rng.below(length as usize + 1) as u32;
                    let len = rng.below(4) as u32 + 1;
                    let drawing = drawings[rng.below(drawings.len())];
                    sheet.insert_frames(&mut film, scene, plane, start, len, Some(drawing))
                }
                2 if length > 4 => {
                    let start = rng.below((length - 2) as usize) as u32;
                    let len = rng.below((length - start - 1) as usize) as u32 + 1;
                    sheet.remove_frames(&mut film, scene, start, len)
                }
                3 => {
                    let by = rng.range(-3, 3);
                    sheet.slip_plane(&mut film, scene, plane, by)
                }
                4 => {
                    let runs = plane_runs(&sheet, &film, scene, plane);
                    let starts: Vec<u32> = runs
                        .iter()
                        .filter(|run| run.drawing.is_some())
                        .map(|run| run.start)
                        .collect();
                    if starts.is_empty() {
                        continue;
                    }
                    let start = starts[rng.below(starts.len())];
                    let by = rng.range(-3, 3);
                    sheet.slip_run(&mut film, scene, plane, start, by)
                }
                5 => {
                    let runs = plane_runs(&sheet, &film, scene, plane);
                    if runs.len() < 2 {
                        continue;
                    }
                    let start = runs[rng.below(runs.len() - 1)].start;
                    sheet.merge_runs(&mut film, scene, plane, start)
                }
                6 => {
                    let runs = plane_runs(&sheet, &film, scene, plane);
                    let splittable: Vec<&ExposureView> = runs
                        .iter()
                        .filter(|run| run.len > 1 && run.drawing.is_some())
                        .collect();
                    if splittable.is_empty() {
                        continue;
                    }
                    let run = splittable[rng.below(splittable.len())];
                    let at = run.start + 1 + rng.below(run.len as usize - 1) as u32;
                    sheet.split_run(&mut film, scene, plane, run.start, at)
                }
                7 => {
                    if planes[scene_at].len() < 2 {
                        continue;
                    }
                    let to_at = rng.below(planes[scene_at].len());
                    let to = planes[scene_at][to_at];
                    if to == plane {
                        continue;
                    }
                    let runs = plane_runs(&sheet, &film, scene, plane);
                    let starts: Vec<u32> = runs
                        .iter()
                        .filter(|run| run.drawing.is_some())
                        .map(|run| run.start)
                        .collect();
                    if starts.is_empty() {
                        continue;
                    }
                    let start = starts[rng.below(starts.len())];
                    sheet.move_run(&mut film, scene, plane, start, to)
                }
                8 if length > 2 => {
                    let at = 1 + rng.below(length as usize - 1) as u32;
                    match sheet.insert_cut(&mut film, scene, at) {
                        Ok((new_scene, op)) => {
                            let new_at = scene_at + 1;
                            let new_planes = film
                                .scenes
                                .iter()
                                .find(|s| s.id == new_scene)
                                .expect("cut scene")
                                .planes
                                .iter()
                                .map(|p| p.id)
                                .collect();
                            scenes.insert(new_at, new_scene);
                            planes.insert(new_at, new_planes);
                            Ok(op)
                        }
                        Err(err) => Err(err),
                    }
                }
                _ => {
                    let numbering = Numbering::ALL[rng.below(Numbering::ALL.len())];
                    sheet.renumber_drawings_with(&mut film, scene, plane, numbering)
                }
            };
            if let Ok(op) = op {
                ops.push(op);
            }
            assert_sheet_consistent(&sheet, &film, step);
        }

        let edited = film.clone();
        let mut comp = NoCompositor;
        let mut sound = NoSound;
        let mut events = EventBus::new();
        for op in ops.iter().rev() {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.revert(&mut cx).expect("undo a random edit");
        }
        assert_eq!(film, initial, "undoing every edit restores the film");
        for op in &ops {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.apply(&mut cx).expect("redo a random edit");
        }
        assert_eq!(film, edited, "redoing every edit restores the result");
    }
}
