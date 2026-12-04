//! Drawing numbers: the three schemes an animator writes on an exposure sheet.
//!
//! A number is a drawing's [`Drawing::name`]. The scheme says how a number is written, not what
//! a drawing looks like: `1`, `A1` and `001` are the same sheet numbered three ways. The sheet
//! keeps the chosen scheme for the session, the retired numbers of drawings the artist removed,
//! and renumbers in exposure order without ever handing a retired number to a different drawing.

use std::collections::BTreeSet;

use pegbar_core::prelude::*;
use serde::{Deserialize, Serialize};

use crate::{plane_index, scene_index, Sheet};

/// How a film writes drawing numbers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Numbering {
    /// `1`, `2`, `3`.
    Plain,
    /// `A1`, `A2`, `A3`: the plane's column letter and a number. The first plane is A, the
    /// second B, and so on.
    #[default]
    Lettered,
    /// `001`, `002`, `003`: three digits, growing naturally past `999`.
    Padded,
}

impl Numbering {
    /// Every scheme, in the order the interface offers them.
    pub const ALL: [Numbering; 3] = [Numbering::Plain, Numbering::Lettered, Numbering::Padded];

    /// The scheme's name for menus and messages.
    pub fn label(self) -> &'static str {
        match self {
            Numbering::Plain => "1, 2, 3",
            Numbering::Lettered => "A1, A2, A3",
            Numbering::Padded => "001, 002",
        }
    }

    /// Write `number` on the plane at `plane_index` in the scheme.
    pub fn write(self, plane_index: usize, number: u32) -> String {
        match self {
            Numbering::Plain => number.to_string(),
            Numbering::Lettered => format!("{}{number}", crate::plane_letter(plane_index)),
            Numbering::Padded => format!("{number:03}"),
        }
    }
}

impl Sheet {
    /// The scheme this sheet numbers drawings with.
    pub fn numbering_scheme(&self) -> Numbering {
        self.numbering
    }

    /// Choose the scheme future renumbering uses. Renaming happens on
    /// [`Sheet::renumber_drawings_with`], so choosing a scheme never changes a drawing by itself.
    pub fn set_numbering_scheme(&mut self, numbering: Numbering) {
        self.numbering = numbering;
    }

    /// A sheet that numbers drawings in `numbering`.
    pub fn with_numbering(numbering: Numbering) -> Self {
        Sheet {
            numbering,
            ..Sheet::default()
        }
    }

    /// Renumber one plane in `scheme`, keeping drawings in exposure order.
    ///
    /// The first drawing to appear is number 1, then the next new drawing is 2, and so on.
    /// Numbers that belong to a drawing the artist removed are skipped, so undoing that removal
    /// never puts two drawings on the same number. A drawing that still holds its number keeps
    /// it; only the drawings after a gap move.
    pub fn renumber_drawings_with(
        &mut self,
        film: &mut Film,
        scene: SceneId,
        plane: PlaneId,
        scheme: Numbering,
    ) -> Result<Op> {
        let scene_index = scene_index(film, scene)?;
        let index = plane_index(&film.scenes[scene_index], plane)?;
        let order = film.scenes[scene_index].planes[index].drawings();

        // Numbers held by drawings this plane does not list. Renaming a drawing in this plane
        // must not collide with one of them.
        let mut elsewhere = BTreeSet::new();
        for drawing in &film.drawings {
            if !order.contains(&drawing.id) {
                elsewhere.insert(drawing.name.clone());
            }
        }

        let current: Vec<String> = order
            .iter()
            .map(|id| {
                film.drawing(*id)
                    .map_or_else(String::new, |d| d.name.clone())
            })
            .collect();

        let mut next = 1u32;
        let mut names = Vec::with_capacity(order.len());
        for name in &current {
            loop {
                let candidate = scheme.write(index, next);
                next += 1;
                if elsewhere.contains(&candidate) {
                    continue;
                }
                if self.retired.contains(&candidate) && candidate != *name {
                    continue;
                }
                names.push(candidate);
                break;
            }
        }

        let mut ops = Vec::new();
        for (drawing, name) in order.into_iter().zip(names) {
            let Some(d) = film.drawing_mut(drawing) else {
                continue;
            };
            if d.name == name {
                continue;
            }
            let before = d.meta();
            d.name = name;
            ops.push(Op::DrawingMeta {
                drawing,
                before,
                after: d.meta(),
            });
        }
        Ok(Op::Compound(ops))
    }
}

/// Record that `name` belonged to a drawing that has left the film, so renumbering does not
/// hand the same number to another drawing while undo can still bring the old one back.
pub(crate) fn retire(retired: &mut BTreeSet<String>, name: &str) {
    if !name.is_empty() {
        retired.insert(name.to_string());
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

    const SCENE: SceneId = SceneId(1);
    const PLANE: PlaneId = PlaneId(1);

    fn drawing(
        sheet: &mut Sheet,
        film: &mut Film,
        rasters: &mut FlatStore,
        name: &str,
    ) -> DrawingId {
        let (id, _) = sheet
            .new_drawing(film, rasters, Some(name.to_string()))
            .expect("drawing");
        id
    }

    #[test]
    fn plain_numbers_run_one_two_three_in_exposure_order() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::with_numbering(Numbering::Plain);
        let first = drawing(&mut sheet, &mut film, &mut rasters, "x");
        let second = drawing(&mut sheet, &mut film, &mut rasters, "y");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(second))
            .expect("expose");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 2, 2, Some(first))
            .expect("expose");
        sheet
            .renumber_drawings(&mut film, SCENE, PLANE)
            .expect("renumber");
        assert_eq!(film.drawing(second).expect("second").name, "1");
        assert_eq!(film.drawing(first).expect("first").name, "2");
    }

    #[test]
    fn lettered_numbers_carry_the_plane_letter() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::with_numbering(Numbering::Lettered);
        let top = drawing(&mut sheet, &mut film, &mut rasters, "one");
        let (back, _) = sheet
            .add_plane(
                &mut film,
                SCENE,
                "Back".to_string(),
                PlaneKind::Background,
                Some(0),
            )
            .expect("plane");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(top))
            .expect("expose");
        let sky = drawing(&mut sheet, &mut film, &mut rasters, "sky");
        sheet
            .set_exposure(&mut film, SCENE, back, 0, 2, Some(sky))
            .expect("expose");
        sheet.renumber_drawings(&mut film, SCENE, PLANE).expect("a");
        sheet.renumber_drawings(&mut film, SCENE, back).expect("b");
        assert_eq!(
            film.drawing(top).expect("top").name,
            "B1",
            "adding the plane above pushed the character to column B"
        );
        assert_eq!(film.drawing(sky).expect("sky").name, "A1");
    }

    #[test]
    fn padded_numbers_have_three_digits() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::with_numbering(Numbering::Padded);
        let first = drawing(&mut sheet, &mut film, &mut rasters, "x");
        let second = drawing(&mut sheet, &mut film, &mut rasters, "y");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(first))
            .expect("expose");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 2, 2, Some(second))
            .expect("expose");
        sheet
            .renumber_drawings(&mut film, SCENE, PLANE)
            .expect("renumber");
        assert_eq!(film.drawing(first).expect("first").name, "001");
        assert_eq!(film.drawing(second).expect("second").name, "002");
    }

    #[test]
    fn every_scheme_writes_past_the_first_plane_and_the_ninth_drawing() {
        assert_eq!(Numbering::Plain.write(0, 12), "12");
        assert_eq!(Numbering::Lettered.write(0, 12), "A12");
        assert_eq!(Numbering::Lettered.write(1, 1), "B1");
        assert_eq!(Numbering::Padded.write(0, 1), "001");
        assert_eq!(Numbering::Padded.write(0, 1000), "1000");
    }

    #[test]
    fn a_removed_drawings_number_is_not_reused() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::with_numbering(Numbering::Lettered);
        let first = drawing(&mut sheet, &mut film, &mut rasters, "A1");
        let second = drawing(&mut sheet, &mut film, &mut rasters, "A2");
        let third = drawing(&mut sheet, &mut film, &mut rasters, "A3");
        for (frame, id) in [(0, first), (2, second), (4, third)] {
            sheet
                .set_exposure(&mut film, SCENE, PLANE, frame, 2, Some(id))
                .expect("expose");
        }
        sheet
            .remove_drawing(&mut film, &mut rasters, first)
            .expect("remove");
        sheet
            .renumber_drawings(&mut film, SCENE, PLANE)
            .expect("renumber");
        assert_eq!(
            film.drawing(second).expect("second").name,
            "A2",
            "the retired A1 was skipped instead of being handed to A2"
        );
        assert_eq!(film.drawing(third).expect("third").name, "A3");
    }

    #[test]
    fn undoing_a_removal_lets_the_drawing_keep_its_retired_number() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::with_numbering(Numbering::Lettered);
        let first = drawing(&mut sheet, &mut film, &mut rasters, "A1");
        let second = drawing(&mut sheet, &mut film, &mut rasters, "A2");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(first))
            .expect("expose");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 2, 2, Some(second))
            .expect("expose");
        let removed = sheet
            .remove_drawing(&mut film, &mut rasters, first)
            .expect("remove");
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
            removed.revert(&mut cx).expect("undo remove");
        }
        sheet
            .renumber_drawings(&mut film, SCENE, PLANE)
            .expect("renumber");
        assert_eq!(film.drawing(first).expect("first").name, "A1");
        assert_eq!(film.drawing(second).expect("second").name, "A2");
    }

    #[test]
    fn choosing_a_scheme_changes_the_next_renumbering() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::new();
        assert_eq!(sheet.numbering_scheme(), Numbering::Lettered);
        let first = drawing(&mut sheet, &mut film, &mut rasters, "A1");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(first))
            .expect("expose");
        sheet.set_numbering_scheme(Numbering::Plain);
        assert_eq!(sheet.numbering_scheme(), Numbering::Plain);
        assert_eq!(
            film.drawing(first).expect("first").name,
            "A1",
            "choosing a scheme does not rename anything by itself"
        );
        sheet
            .renumber_drawings(&mut film, SCENE, PLANE)
            .expect("renumber");
        assert_eq!(film.drawing(first).expect("first").name, "1");
    }

    #[test]
    fn renumbering_undoes_and_redoes_as_one_step() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::with_numbering(Numbering::Padded);
        let first = drawing(&mut sheet, &mut film, &mut rasters, "rough a");
        let second = drawing(&mut sheet, &mut film, &mut rasters, "rough b");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(first))
            .expect("expose");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 2, 2, Some(second))
            .expect("expose");
        let op = sheet
            .renumber_drawings(&mut film, SCENE, PLANE)
            .expect("renumber");
        assert_eq!(film.drawing(first).expect("first").name, "001");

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
            op.revert(&mut cx).expect("undo");
        }
        assert_eq!(film.drawing(first).expect("first").name, "rough a");
        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.apply(&mut cx).expect("redo");
        }
        assert_eq!(film.drawing(first).expect("first").name, "001");
        assert_eq!(film.drawing(second).expect("second").name, "002");
    }

    #[test]
    fn renumbering_does_not_steal_another_planes_number() {
        let (mut film, mut rasters) = world();
        let mut sheet = Sheet::with_numbering(Numbering::Plain);
        let front = drawing(&mut sheet, &mut film, &mut rasters, "front");
        let (back, _) = sheet
            .add_plane(
                &mut film,
                SCENE,
                "Back".to_string(),
                PlaneKind::Background,
                Some(0),
            )
            .expect("plane");
        let sky = drawing(&mut sheet, &mut film, &mut rasters, "1");
        sheet
            .set_exposure(&mut film, SCENE, PLANE, 0, 2, Some(front))
            .expect("front");
        sheet
            .set_exposure(&mut film, SCENE, back, 0, 2, Some(sky))
            .expect("back");
        sheet.renumber_drawings(&mut film, SCENE, PLANE).expect("a");
        assert_eq!(
            film.drawing(front).expect("front").name,
            "2",
            "number 1 belongs to the drawing on the other plane"
        );
        assert_eq!(film.drawing(sky).expect("sky").name, "1");
    }
}
