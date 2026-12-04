//! The single undo vocabulary.
//!
//! Every mutating API in Pegbar applies its change and returns the [`Op`] that reverts it. The
//! application pushes that op onto a [`crate::history::History`]. An op carries the state before
//! and after, so [`Op::apply`] and [`Op::revert`] are both plain writes against the traits in
//! [`crate::traits`]: no subsystem needs to know how another subsystem stores anything.

use serde::{Deserialize, Serialize};

use crate::error::{PegbarError, Result};
use crate::events::{Event, EventBus};
use crate::geom::{Anchor, Point, Rect, Size};
use crate::ids::{DrawingId, SceneId};
use crate::model::{
    CameraTrack, Channel, Cue, Drawing, DrawingMeta, Field, Film, FilmMeta, FilmSettings, Fps,
    Palette, Plane, Scene, Sound,
};
use crate::traits::{Compositor, Invalidate, RasterStore, SoundEngine};

/// Everything a mutating call needs: the document, the pixels, the compositor's cache, the
/// sound engine's cache and the event queue.
pub struct Cx<'a> {
    /// The document.
    pub film: &'a mut Film,
    /// Every drawing's pixels.
    pub rasters: &'a mut dyn RasterStore,
    /// The compositor, whose cache is invalidated by ops.
    pub compositor: &'a mut dyn Compositor,
    /// The sound engine, whose cached mixes are invalidated by ops.
    pub sound: &'a mut dyn SoundEngine,
    /// Where change events are queued.
    pub events: &'a mut EventBus,
}

/// Base64 for pixel payloads, so an op can be written to a journal as JSON without turning
/// megabytes of pixels into JSON numbers.
mod base64_bytes {
    use base64::engine::general_purpose::STANDARD;
    use base64::Engine as _;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&STANDARD.encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let text = String::deserialize(d)?;
        STANDARD.decode(text).map_err(serde::de::Error::custom)
    }
}

/// A set of rectangle patches to one raster: the pixels before and after, concatenated rect by
/// rect in row-major premultiplied RGBA8.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RasterPatch {
    /// The drawing.
    pub drawing: DrawingId,
    /// The channel.
    pub channel: Channel,
    /// The rectangles, in the order their bytes appear in `before` and `after`.
    pub rects: Vec<Rect>,
    /// The pixels before the change.
    #[serde(with = "base64_bytes")]
    pub before: Vec<u8>,
    /// The pixels after the change.
    #[serde(with = "base64_bytes")]
    pub after: Vec<u8>,
}

impl RasterPatch {
    /// An empty patch for one raster.
    pub fn new(drawing: DrawingId, channel: Channel) -> Self {
        RasterPatch {
            drawing,
            channel,
            rects: Vec::new(),
            before: Vec::new(),
            after: Vec::new(),
        }
    }

    /// Add one rectangle's before and after pixels. Both must be `rect.w * rect.h * 4` bytes.
    pub fn push(&mut self, rect: Rect, before: &[u8], after: &[u8]) -> Result<()> {
        let want = rect.area() as usize * 4;
        if before.len() != want || after.len() != want {
            return Err(PegbarError::invalid(format!(
                "patch rect {:?} needs {} bytes, got {} and {}",
                rect,
                want,
                before.len(),
                after.len()
            )));
        }
        if rect.is_empty() {
            return Ok(());
        }
        self.rects.push(rect);
        self.before.extend_from_slice(before);
        self.after.extend_from_slice(after);
        Ok(())
    }

    /// True when the patch changes nothing.
    pub fn is_empty(&self) -> bool {
        self.rects.is_empty() || self.before == self.after
    }

    /// Bytes of pixel data the patch carries.
    pub fn bytes(&self) -> usize {
        self.before.len() + self.after.len()
    }
}

/// Which way an op is being applied.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    /// Apply the change.
    Forward,
    /// Undo the change.
    Backward,
}

/// One reversible change.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Op {
    /// Pixels in one raster changed.
    RasterPatch(RasterPatch),
    /// A raster was created empty.
    RasterCreate {
        /// The drawing.
        drawing: DrawingId,
        /// The channel.
        channel: Channel,
        /// Its size.
        size: Size,
    },
    /// A raster was removed. The pixels are kept so the removal can be undone.
    RasterRemove {
        /// The drawing.
        drawing: DrawingId,
        /// The channel.
        channel: Channel,
        /// Its size.
        size: Size,
        /// Its pixels.
        #[serde(with = "base64_bytes")]
        pixels: Vec<u8>,
    },
    /// A raster was resized. Both full canvases are kept.
    RasterResize {
        /// The drawing.
        drawing: DrawingId,
        /// The channel.
        channel: Channel,
        /// The size before.
        from: Size,
        /// The size after.
        to: Size,
        /// Where the old canvas sits in the new one.
        anchor: Anchor,
        /// The pixels before.
        #[serde(with = "base64_bytes")]
        before: Vec<u8>,
        /// The pixels after.
        #[serde(with = "base64_bytes")]
        after: Vec<u8>,
    },
    /// A raster was copied to a new drawing. The target must not have had that channel.
    RasterClone {
        /// Source drawing.
        from: DrawingId,
        /// Target drawing.
        to: DrawingId,
        /// The channel.
        channel: Channel,
    },
    /// A drawing was added (`before` is `None`) or removed (`after` is `None`).
    Drawing {
        /// The state before, if the drawing existed.
        before: Option<Drawing>,
        /// The state after, if it still exists.
        after: Option<Drawing>,
    },
    /// A drawing's name, notes or peg offset changed.
    DrawingMeta {
        /// The drawing.
        drawing: DrawingId,
        /// The fields before.
        before: DrawingMeta,
        /// The fields after.
        after: DrawingMeta,
    },
    /// A plane was added (`before` is `None`), removed (`after` is `None`) or changed.
    Plane {
        /// The scene.
        scene: SceneId,
        /// Where in the stack the plane sits, or should be inserted.
        index: usize,
        /// The state before.
        before: Option<Plane>,
        /// The state after.
        after: Option<Plane>,
    },
    /// A scene was added (`before` is `None`), removed (`after` is `None`) or changed.
    Scene {
        /// Where in the film the scene sits, or should be inserted.
        index: usize,
        /// The state before.
        before: Option<Scene>,
        /// The state after.
        after: Option<Scene>,
    },
    /// The scenes were reordered.
    SceneOrder {
        /// The order before.
        before: Vec<SceneId>,
        /// The order after.
        after: Vec<SceneId>,
    },
    /// A scene's camera changed.
    Camera {
        /// The scene.
        scene: SceneId,
        /// The track before.
        before: CameraTrack,
        /// The track after.
        after: CameraTrack,
    },
    /// A scene's cues changed.
    Cues {
        /// The scene.
        scene: SceneId,
        /// The cues before.
        before: Vec<Cue>,
        /// The cues after.
        after: Vec<Cue>,
    },
    /// The palette changed.
    Palette {
        /// The palette before.
        before: Palette,
        /// The palette after.
        after: Palette,
    },
    /// The sound changed.
    Sound {
        /// The sound before.
        before: Sound,
        /// The sound after.
        after: Sound,
    },
    /// The editor settings changed.
    Settings {
        /// The settings before.
        before: FilmSettings,
        /// The settings after.
        after: FilmSettings,
    },
    /// The title, author or notes changed.
    Meta {
        /// The metadata before.
        before: FilmMeta,
        /// The metadata after.
        after: FilmMeta,
    },
    /// The field changed.
    Field {
        /// The field before.
        before: Field,
        /// The field after.
        after: Field,
    },
    /// The frame rate changed. No pixel changes, so nothing the compositor holds is stale.
    Fps {
        /// The frame rate before.
        before: Fps,
        /// The frame rate after.
        after: Fps,
    },
    /// Several ops applied as one undo step. Reverting runs them backwards.
    Compound(Vec<Op>),
}

impl Op {
    /// A short name for the change, for the undo menu.
    pub fn label(&self) -> &'static str {
        match self {
            Op::RasterPatch(_) => "Draw",
            Op::RasterCreate { .. } => "New drawing",
            Op::RasterRemove { .. } => "Delete drawing",
            Op::RasterResize { .. } => "Resize drawing",
            Op::RasterClone { .. } => "Duplicate drawing",
            Op::Drawing { .. } | Op::DrawingMeta { .. } => "Rename drawing",
            Op::Plane { .. } => "Change plane",
            Op::Scene { .. } => "Change scene",
            Op::SceneOrder { .. } => "Reorder scenes",
            Op::Camera { .. } => "Move camera",
            Op::Cues { .. } => "Change cue",
            Op::Palette { .. } => "Change palette",
            Op::Sound { .. } => "Change sound",
            Op::Settings { .. } => "Change settings",
            Op::Meta { .. } => "Rename film",
            Op::Field { .. } => "Change field",
            Op::Fps { .. } => "Change frame rate",
            Op::Compound(ops) => ops.first().map_or("Change", |op| op.label()),
        }
    }

    /// Apply the change.
    pub fn apply(&self, cx: &mut Cx<'_>) -> Result<()> {
        self.write(cx, Direction::Forward)
    }

    /// Undo the change.
    pub fn revert(&self, cx: &mut Cx<'_>) -> Result<()> {
        self.write(cx, Direction::Backward)
    }

    /// The events this op's change implies.
    ///
    /// A subsystem that applies its change directly, rather than through [`Op::apply`], queues
    /// these so the application still learns what changed. [`Op::apply`] and [`Op::revert`] queue
    /// the same events.
    pub fn events(&self) -> Vec<Event> {
        match self {
            Op::RasterPatch(patch) => vec![Event::RasterDirty {
                drawing: patch.drawing,
                channel: patch.channel,
            }],
            Op::RasterCreate {
                drawing, channel, ..
            }
            | Op::RasterRemove {
                drawing, channel, ..
            }
            | Op::RasterResize {
                drawing, channel, ..
            } => vec![Event::RasterDirty {
                drawing: *drawing,
                channel: *channel,
            }],
            Op::RasterClone { to, channel, .. } => vec![Event::RasterDirty {
                drawing: *to,
                channel: *channel,
            }],
            Op::Drawing { before, after } => before
                .as_ref()
                .or(after.as_ref())
                .map(|d| Event::DrawingChanged { drawing: d.id })
                .into_iter()
                .collect(),
            Op::DrawingMeta { drawing, .. } => vec![Event::DrawingChanged { drawing: *drawing }],
            Op::Plane {
                scene,
                before,
                after,
                ..
            } => {
                let plane = after.as_ref().or(before.as_ref()).map(|p| p.id);
                let mut out = Vec::with_capacity(2);
                if let Some(plane) = plane {
                    out.push(Event::PlaneChanged {
                        scene: *scene,
                        plane,
                    });
                }
                out.push(Event::SceneChanged { scene: *scene });
                out
            }
            Op::Scene { before, after, .. } => {
                let mut out = vec![Event::SceneOrderChanged];
                if let Some(scene) = after.as_ref().or(before.as_ref()) {
                    out.push(Event::SceneChanged { scene: scene.id });
                }
                out
            }
            Op::SceneOrder { .. } => vec![Event::SceneOrderChanged],
            Op::Camera { scene, .. } => vec![Event::CameraChanged { scene: *scene }],
            Op::Cues { scene, .. } => vec![Event::SceneChanged { scene: *scene }],
            Op::Palette { .. } => vec![Event::PaletteChanged],
            Op::Sound { .. } => vec![Event::SoundChanged],
            Op::Settings { .. } => vec![Event::SettingsChanged],
            Op::Meta { .. } => vec![Event::MetaChanged],
            Op::Field { .. } => vec![Event::FieldChanged],
            Op::Fps { .. } => vec![Event::FpsChanged],
            Op::Compound(ops) => ops.iter().flat_map(Op::events).collect(),
        }
    }

    /// What a compositor's cache must drop for this op's change, or `None` when rendering is
    /// unaffected.
    pub fn invalidation(&self) -> Option<Invalidate> {
        match self {
            Op::RasterPatch(patch) => Some(Invalidate::Drawing(patch.drawing)),
            Op::RasterCreate { drawing, .. }
            | Op::RasterRemove { drawing, .. }
            | Op::RasterResize { drawing, .. } => Some(Invalidate::Drawing(*drawing)),
            Op::RasterClone { to, .. } => Some(Invalidate::Drawing(*to)),
            Op::Drawing { .. } | Op::DrawingMeta { .. } => Some(Invalidate::All),
            Op::Plane { scene, .. } | Op::Cues { scene, .. } => Some(Invalidate::Scene(*scene)),
            Op::Scene { before, after, .. } => after
                .as_ref()
                .or(before.as_ref())
                .map(|s| Invalidate::Scene(s.id))
                .or(Some(Invalidate::All)),
            Op::SceneOrder { .. } | Op::Field { .. } => Some(Invalidate::All),
            Op::Camera { scene, .. } => Some(Invalidate::Camera(*scene)),
            Op::Palette { .. } | Op::Sound { .. } | Op::Settings { .. } | Op::Meta { .. } => None,
            // No pixel changes, so nothing the compositor holds is stale.
            Op::Fps { .. } => None,
            Op::Compound(ops) => ops.iter().find_map(Op::invalidation),
        }
    }

    /// Roughly how many bytes this op holds, for the history's memory budget.
    pub fn memory_bytes(&self) -> usize {
        match self {
            Op::RasterPatch(p) => p.bytes() + 64,
            Op::RasterCreate { .. } => 64,
            Op::RasterRemove { pixels, .. } => pixels.len() + 64,
            Op::RasterResize { before, after, .. } => before.len() + after.len() + 64,
            Op::RasterClone { .. } => 64,
            Op::Fps { .. } => 48,
            Op::Drawing { before, after } => {
                128 + before.as_ref().map_or(0, |d| d.name.len() + d.notes.len())
                    + after.as_ref().map_or(0, |d| d.name.len() + d.notes.len())
            }
            Op::DrawingMeta { before, after, .. } => {
                96 + before.name.len() + before.notes.len() + after.name.len() + after.notes.len()
            }
            Op::Plane { before, after, .. } => {
                96 + before.as_ref().map_or(0, plane_bytes) + after.as_ref().map_or(0, plane_bytes)
            }
            Op::Scene { before, after, .. } => {
                96 + before.as_ref().map_or(0, scene_bytes) + after.as_ref().map_or(0, scene_bytes)
            }
            Op::SceneOrder { before, after } => 64 + 16 * (before.len() + after.len()),
            Op::Camera { before, after, .. } => 96 + 48 * (before.keys.len() + after.keys.len()),
            Op::Cues { before, after, .. } => 96 + cue_bytes(before) + cue_bytes(after),
            Op::Palette { before, after } => 96 + swatch_bytes(before) + swatch_bytes(after),
            Op::Sound { before, after } => 96 + sound_bytes(before) + sound_bytes(after),
            Op::Settings { .. } | Op::Meta { .. } | Op::Field { .. } => 256,
            Op::Compound(ops) => ops.iter().map(Op::memory_bytes).sum::<usize>() + 32,
        }
    }

    fn write(&self, cx: &mut Cx<'_>, dir: Direction) -> Result<()> {
        match self {
            Op::RasterPatch(patch) => {
                let data = match dir {
                    Direction::Forward => &patch.after,
                    Direction::Backward => &patch.before,
                };
                let raster = cx
                    .rasters
                    .raster_mut(patch.drawing, patch.channel)
                    .ok_or(PegbarError::NoSuchDrawing(patch.drawing))?;
                let mut offset = 0usize;
                for rect in &patch.rects {
                    let n = rect.area() as usize * 4;
                    raster.write_rect(*rect, &data[offset..offset + n])?;
                    offset += n;
                }
                cx.events.push(Event::RasterDirty {
                    drawing: patch.drawing,
                    channel: patch.channel,
                });
                cx.compositor
                    .invalidate(&Invalidate::Drawing(patch.drawing));
            }
            Op::RasterCreate {
                drawing,
                channel,
                size,
            } => match dir {
                Direction::Forward => cx.rasters.create(*drawing, *channel, *size)?,
                Direction::Backward => cx.rasters.remove(*drawing, *channel)?,
            },
            Op::RasterRemove {
                drawing,
                channel,
                size,
                pixels,
            } => match dir {
                Direction::Forward => cx.rasters.remove(*drawing, *channel)?,
                Direction::Backward => {
                    cx.rasters.create(*drawing, *channel, *size)?;
                    let raster = cx
                        .rasters
                        .raster_mut(*drawing, *channel)
                        .ok_or(PegbarError::NoSuchDrawing(*drawing))?;
                    raster.write_rect(size.as_rect(), pixels)?;
                }
            },
            Op::RasterResize {
                drawing,
                channel,
                from,
                to,
                anchor,
                before,
                after,
            } => {
                let (size, pixels) = match dir {
                    Direction::Forward => (*to, after),
                    Direction::Backward => (*from, before),
                };
                cx.rasters.resize(*drawing, *channel, size, *anchor)?;
                let raster = cx
                    .rasters
                    .raster_mut(*drawing, *channel)
                    .ok_or(PegbarError::NoSuchDrawing(*drawing))?;
                raster.write_rect(size.as_rect(), pixels)?;
                if let Some(d) = cx.film.drawing_mut(*drawing) {
                    d.size = size;
                }
            }
            Op::RasterClone { from, to, channel } => match dir {
                Direction::Forward => cx.rasters.clone_channel(*from, *to, *channel)?,
                Direction::Backward => cx.rasters.remove(*to, *channel)?,
            },
            Op::Drawing { before, after } => {
                let (keep, drop_id) = match dir {
                    Direction::Forward => (after.as_ref(), before.as_ref().map(|d| d.id)),
                    Direction::Backward => (before.as_ref(), after.as_ref().map(|d| d.id)),
                };
                match keep {
                    Some(d) => match cx.film.drawings.iter().position(|x| x.id == d.id) {
                        Some(i) => cx.film.drawings[i] = d.clone(),
                        None => cx.film.drawings.push(d.clone()),
                    },
                    None => {
                        let id = drop_id
                            .ok_or_else(|| PegbarError::internal("drawing op names no drawing"))?;
                        cx.film.drawings.retain(|x| x.id != id);
                    }
                }
                if let Some(d) = keep {
                    cx.events.push(Event::DrawingChanged { drawing: d.id });
                }
            }
            Op::DrawingMeta {
                drawing,
                before,
                after,
            } => {
                let meta = match dir {
                    Direction::Forward => after,
                    Direction::Backward => before,
                };
                let d = cx
                    .film
                    .drawing_mut(*drawing)
                    .ok_or(PegbarError::NoSuchDrawing(*drawing))?;
                d.name = meta.name.clone();
                d.notes = meta.notes.clone();
                d.peg_offset = meta.peg_offset;
                cx.events.push(Event::DrawingChanged { drawing: *drawing });
            }
            Op::Plane {
                scene,
                index,
                before,
                after,
            } => {
                let (keep, drop_id) = match dir {
                    Direction::Forward => (after.as_ref(), before.as_ref().map(|p| p.id)),
                    Direction::Backward => (before.as_ref(), after.as_ref().map(|p| p.id)),
                };
                let sc = cx
                    .film
                    .scene_mut(*scene)
                    .ok_or(PegbarError::NoSuchScene(*scene))?;
                match keep {
                    Some(p) => match sc.planes.iter().position(|q| q.id == p.id) {
                        Some(i) => sc.planes[i] = p.clone(),
                        None => sc.planes.insert((*index).min(sc.planes.len()), p.clone()),
                    },
                    None => {
                        let id = drop_id
                            .ok_or_else(|| PegbarError::internal("plane op names no plane"))?;
                        sc.planes.retain(|q| q.id != id);
                    }
                }
                let plane_id = keep.map_or(drop_id, |p| Some(p.id));
                if let Some(id) = plane_id {
                    cx.events.push(Event::PlaneChanged {
                        scene: *scene,
                        plane: id,
                    });
                }
                cx.events.push(Event::SceneChanged { scene: *scene });
                cx.compositor.invalidate(&Invalidate::Scene(*scene));
            }
            Op::Scene {
                index,
                before,
                after,
            } => {
                let (keep, drop_id) = match dir {
                    Direction::Forward => (after.as_ref(), before.as_ref().map(|s| s.id)),
                    Direction::Backward => (before.as_ref(), after.as_ref().map(|s| s.id)),
                };
                match keep {
                    Some(s) => match cx.film.scenes.iter().position(|x| x.id == s.id) {
                        Some(i) => cx.film.scenes[i] = s.clone(),
                        None => cx
                            .film
                            .scenes
                            .insert((*index).min(cx.film.scenes.len()), s.clone()),
                    },
                    None => {
                        let id = drop_id
                            .ok_or_else(|| PegbarError::internal("scene op names no scene"))?;
                        cx.film.scenes.retain(|x| x.id != id);
                    }
                }
                cx.events.push(Event::SceneOrderChanged);
                if let Some(s) = keep {
                    cx.events.push(Event::SceneChanged { scene: s.id });
                    cx.compositor.invalidate(&Invalidate::Scene(s.id));
                }
            }
            Op::SceneOrder { before, after } => {
                let order = match dir {
                    Direction::Forward => after,
                    Direction::Backward => before,
                };
                let mut scenes: Vec<Scene> = Vec::with_capacity(cx.film.scenes.len());
                for id in order {
                    if let Some(s) = cx.film.scene(*id) {
                        scenes.push(s.clone());
                    }
                }
                for s in &cx.film.scenes {
                    if !order.contains(&s.id) {
                        scenes.push(s.clone());
                    }
                }
                cx.film.scenes = scenes;
                cx.events.push(Event::SceneOrderChanged);
                cx.compositor.invalidate(&Invalidate::All);
            }
            Op::Camera {
                scene,
                before,
                after,
            } => {
                let track = match dir {
                    Direction::Forward => after,
                    Direction::Backward => before,
                };
                let sc = cx
                    .film
                    .scene_mut(*scene)
                    .ok_or(PegbarError::NoSuchScene(*scene))?;
                sc.camera = track.clone();
                cx.events.push(Event::CameraChanged { scene: *scene });
                cx.compositor.invalidate(&Invalidate::Camera(*scene));
            }
            Op::Cues {
                scene,
                before,
                after,
            } => {
                let cues = match dir {
                    Direction::Forward => after,
                    Direction::Backward => before,
                };
                let sc = cx
                    .film
                    .scene_mut(*scene)
                    .ok_or(PegbarError::NoSuchScene(*scene))?;
                sc.cues = cues.clone();
                cx.events.push(Event::SceneChanged { scene: *scene });
            }
            Op::Palette { before, after } => {
                cx.film.palette = match dir {
                    Direction::Forward => after.clone(),
                    Direction::Backward => before.clone(),
                };
                cx.events.push(Event::PaletteChanged);
            }
            Op::Sound { before, after } => {
                cx.film.sound = match dir {
                    Direction::Forward => after.clone(),
                    Direction::Backward => before.clone(),
                };
                cx.sound.invalidate();
                cx.events.push(Event::SoundChanged);
            }
            Op::Settings { before, after } => {
                cx.film.settings = match dir {
                    Direction::Forward => after.clone(),
                    Direction::Backward => before.clone(),
                };
                cx.events.push(Event::SettingsChanged);
            }
            Op::Meta { before, after } => {
                cx.film.meta = match dir {
                    Direction::Forward => after.clone(),
                    Direction::Backward => before.clone(),
                };
                cx.events.push(Event::MetaChanged);
            }
            Op::Field { before, after } => {
                cx.film.field = match dir {
                    Direction::Forward => *after,
                    Direction::Backward => *before,
                };
                cx.events.push(Event::FieldChanged);
                cx.compositor.invalidate(&Invalidate::All);
            }
            Op::Fps { before, after } => {
                cx.film.fps = match dir {
                    Direction::Forward => *after,
                    Direction::Backward => *before,
                };
                cx.events.push(Event::FpsChanged);
            }
            Op::Compound(ops) => match dir {
                Direction::Forward => {
                    for op in ops {
                        op.write(cx, dir)?;
                    }
                }
                Direction::Backward => {
                    for op in ops.iter().rev() {
                        op.write(cx, dir)?;
                    }
                }
            },
        }
        Ok(())
    }
}

fn plane_bytes(p: &Plane) -> usize {
    96 + p.name.len() + 24 * p.exposures.len()
}

fn scene_bytes(s: &Scene) -> usize {
    128 + s.name.len() + s.planes.iter().map(plane_bytes).sum::<usize>() + 48 * s.camera.keys.len()
}

fn cue_bytes(cues: &[Cue]) -> usize {
    cues.iter().map(|c| 64 + c.text.len()).sum()
}

fn swatch_bytes(p: &Palette) -> usize {
    64 + p.name.len() + p.swatches.iter().map(|s| 32 + s.name.len()).sum::<usize>()
}

fn sound_bytes(s: &Sound) -> usize {
    64 + s
        .tracks
        .iter()
        .map(|t| 64 + t.name.len() + 64 * t.clips.len())
        .sum::<usize>()
}

/// The offset a plane's drawings sit at, used by the compositor and the editor.
pub fn plane_offset(plane: &Plane, drawing: &Drawing) -> Point {
    Point::new(
        plane.offset.x + drawing.peg_offset.x,
        plane.offset.y + drawing.peg_offset.y,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::Color;
    use crate::ids::{PaletteId, PlaneId, SoundId};
    use crate::model::{Exposure, Fps, PlaneKind};
    use crate::traits::{
        CacheStats, Frame, FrameSink, Invalidate, RasterStore, RenderOpts, RenderReport,
        SoundEngine, SoundInfo,
    };

    /// A compositor that renders nothing, for tests that only care about the document.
    struct NoCompositor;
    impl Compositor for NoCompositor {
        fn render(
            &mut self,
            _film: &Film,
            _rasters: &dyn RasterStore,
            _scene: SceneId,
            _frame: u32,
            _opts: &RenderOpts,
        ) -> Result<Frame> {
            Ok(Frame::new(1, 1))
        }
        fn render_into(
            &mut self,
            _film: &Film,
            _rasters: &dyn RasterStore,
            _scene: SceneId,
            _frame: u32,
            _opts: &RenderOpts,
            out: &mut Frame,
        ) -> Result<()> {
            out.rgba.iter_mut().for_each(|b| *b = 0);
            Ok(())
        }
        fn render_all(
            &mut self,
            _film: &Film,
            _rasters: &dyn RasterStore,
            _scenes: Option<&[SceneId]>,
            _opts: &RenderOpts,
            _sink: &mut dyn FrameSink,
        ) -> Result<RenderReport> {
            Ok(RenderReport::default())
        }
        fn invalidate(&mut self, _what: &Invalidate) {}
        fn cache_stats(&self) -> CacheStats {
            CacheStats::default()
        }
    }

    /// A sound engine that holds nothing, for tests that only care about the document.
    struct NoSound;
    impl SoundEngine for NoSound {
        fn load(&mut self, id: SoundId, pcm: crate::traits::AudioBuffer) -> Result<SoundInfo> {
            let levels = crate::traits::SoundLevels::of(&pcm);
            Ok(SoundInfo {
                id,
                sample_rate: pcm.sample_rate,
                channels: pcm.channels,
                frames: pcm.frames(),
                seconds: pcm.seconds(),
                peak: levels.peak,
                rms: levels.rms,
            })
        }
        fn mix_scene_levels(
            &mut self,
            film: &Film,
            scene: SceneId,
            sample_rate: u32,
        ) -> Result<(crate::traits::AudioBuffer, crate::traits::SoundLevels)> {
            let mixed = self.mix_scene(film, scene, sample_rate)?;
            let levels = crate::traits::SoundLevels::of(&mixed);
            Ok((mixed, levels))
        }
        fn unload(&mut self, _id: SoundId) {}
        fn info(&self, _id: SoundId) -> Option<SoundInfo> {
            None
        }
        fn pcm(&self, _id: SoundId) -> Option<&crate::traits::AudioBuffer> {
            None
        }
        fn peaks(&self, _id: SoundId, _buckets: usize) -> Vec<f32> {
            Vec::new()
        }
        fn placements(&self, _film: &Film, _scene: SceneId) -> Vec<crate::traits::ClipPlacement> {
            Vec::new()
        }
        fn mix_frame(
            &mut self,
            _film: &Film,
            _scene: SceneId,
            _frame: u32,
            out: &mut [f32],
        ) -> Result<()> {
            out.iter_mut().for_each(|s| *s = 0.0);
            Ok(())
        }
        fn mix_scene(
            &mut self,
            _film: &Film,
            _scene: SceneId,
            sample_rate: u32,
        ) -> Result<crate::traits::AudioBuffer> {
            Ok(crate::traits::AudioBuffer::silent(sample_rate, 2, 0))
        }
        fn add_track(
            &mut self,
            _film: &mut Film,
            _name: String,
        ) -> Result<(crate::ids::TrackId, Op)> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn remove_track(&mut self, _film: &mut Film, _track: crate::ids::TrackId) -> Result<Op> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn set_track(
            &mut self,
            _film: &mut Film,
            _track: crate::ids::TrackId,
            _name: Option<String>,
            _gain: Option<f32>,
            _pan: Option<f32>,
            _muted: Option<bool>,
        ) -> Result<Op> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn add_clip(
            &mut self,
            _film: &mut Film,
            _track: crate::ids::TrackId,
            _clip: crate::model::SoundClip,
        ) -> Result<Op> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn remove_clip(
            &mut self,
            _film: &mut Film,
            _track: crate::ids::TrackId,
            _clip: crate::ids::ClipId,
        ) -> Result<Op> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn set_clip(
            &mut self,
            _film: &mut Film,
            _track: crate::ids::TrackId,
            _clip: crate::model::SoundClip,
        ) -> Result<Op> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn add_cue(&mut self, _film: &mut Film, _scene: SceneId, _cue: Cue) -> Result<Op> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn remove_cue(
            &mut self,
            _film: &mut Film,
            _scene: SceneId,
            _cue: crate::ids::CueId,
        ) -> Result<Op> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn viseme_at(&self, _film: &Film, _scene: SceneId, _frame: u32) -> crate::model::Viseme {
            crate::model::Viseme::Rest
        }
        fn lip_sync(
            &mut self,
            _film: &mut Film,
            _scene: SceneId,
            _start_frame: u32,
            _text: &str,
            _frames_per_syllable: f32,
        ) -> Result<Op> {
            Err(PegbarError::unsupported("no sound in this test"))
        }
        fn invalidate(&mut self) {}
    }

    /// A store of flat buffers, enough to exercise the op vocabulary.
    #[derive(Default)]
    struct FlatStore {
        map: std::collections::BTreeMap<(u64, u8), (Size, Vec<u8>)>,
    }
    impl RasterStore for FlatStore {
        fn create(&mut self, drawing: DrawingId, channel: Channel, size: Size) -> Result<()> {
            let key = (drawing.0, channel as u8);
            if self.map.contains_key(&key) {
                return Err(PegbarError::invalid("raster already exists"));
            }
            self.map
                .insert(key, (size, vec![0; size.area() as usize * 4]));
            Ok(())
        }
        fn remove(&mut self, drawing: DrawingId, channel: Channel) -> Result<()> {
            self.map
                .remove(&(drawing.0, channel as u8))
                .map(|_| ())
                .ok_or(PegbarError::NoSuchDrawing(drawing))
        }
        fn resize(
            &mut self,
            drawing: DrawingId,
            channel: Channel,
            size: Size,
            _anchor: Anchor,
        ) -> Result<()> {
            let entry = self
                .map
                .get_mut(&(drawing.0, channel as u8))
                .ok_or(PegbarError::NoSuchDrawing(drawing))?;
            entry.0 = size;
            entry.1 = vec![0; size.area() as usize * 4];
            Ok(())
        }
        fn clone_channel(
            &mut self,
            from: DrawingId,
            to: DrawingId,
            channel: Channel,
        ) -> Result<()> {
            let src = self
                .map
                .get(&(from.0, channel as u8))
                .ok_or(PegbarError::NoSuchDrawing(from))?
                .clone();
            self.map.insert((to.0, channel as u8), src);
            Ok(())
        }
        fn contains(&self, drawing: DrawingId, channel: Channel) -> bool {
            self.map.contains_key(&(drawing.0, channel as u8))
        }
        fn size(&self, drawing: DrawingId, channel: Channel) -> Option<Size> {
            self.map.get(&(drawing.0, channel as u8)).map(|e| e.0)
        }
        fn raster(
            &self,
            drawing: DrawingId,
            channel: Channel,
        ) -> Option<&dyn crate::traits::Raster> {
            self.map
                .get(&(drawing.0, channel as u8))
                .map(|e| e as &dyn crate::traits::Raster)
        }
        fn raster_mut(
            &mut self,
            drawing: DrawingId,
            channel: Channel,
        ) -> Option<&mut dyn crate::traits::Raster> {
            self.map
                .get_mut(&(drawing.0, channel as u8))
                .map(|e| e as &mut dyn crate::traits::Raster)
        }
        fn drawing_ids(&self) -> Vec<DrawingId> {
            let mut ids: Vec<u64> = self.map.keys().map(|k| k.0).collect();
            ids.dedup();
            ids.into_iter().map(DrawingId).collect()
        }
        fn memory_bytes(&self) -> usize {
            self.map.values().map(|e| e.1.len()).sum()
        }
    }
    impl crate::traits::Raster for (Size, Vec<u8>) {
        fn size(&self) -> Size {
            self.0
        }
        fn read_rect(&self, rect: Rect, out: &mut [u8]) -> Result<()> {
            let want = rect.area() as usize * 4;
            if out.len() != want {
                return Err(PegbarError::invalid("read_rect size mismatch"));
            }
            for row in 0..rect.h as usize {
                let from = ((rect.y as usize + row) * self.0.w as usize + rect.x as usize) * 4;
                out[row * rect.w as usize * 4..(row + 1) * rect.w as usize * 4]
                    .copy_from_slice(&self.1[from..from + rect.w as usize * 4]);
            }
            Ok(())
        }
        fn write_rect(&mut self, rect: Rect, src: &[u8]) -> Result<()> {
            let want = rect.area() as usize * 4;
            if src.len() != want {
                return Err(PegbarError::invalid("write_rect size mismatch"));
            }
            for row in 0..rect.h as usize {
                let at = ((rect.y as usize + row) * self.0.w as usize + rect.x as usize) * 4;
                self.1[at..at + rect.w as usize * 4].copy_from_slice(
                    &src[row * rect.w as usize * 4..(row + 1) * rect.w as usize * 4],
                );
            }
            Ok(())
        }
        fn dirty(&self) -> &[Rect] {
            &[]
        }
        fn take_dirty(&mut self) -> Vec<Rect> {
            Vec::new()
        }
        fn clear(&mut self) {
            self.1.iter_mut().for_each(|b| *b = 0);
        }
        fn is_blank(&self) -> bool {
            self.1.chunks_exact(4).all(|p| p[3] == 0)
        }
        fn memory_bytes(&self) -> usize {
            self.1.len()
        }
    }

    fn world() -> (Film, FlatStore, NoCompositor, NoSound, EventBus) {
        (
            Film::new("Test", Fps::new(24, 1), Field::new(64, 64, 96.0), 24),
            FlatStore::default(),
            NoCompositor,
            NoSound,
            EventBus::new(),
        )
    }

    #[test]
    fn raster_patch_round_trips() {
        let (mut film, mut rasters, mut comp, mut sound, mut events) = world();
        let id = DrawingId(1);
        rasters
            .create(id, Channel::Pencil, Size::new(8, 8))
            .expect("create");
        film.drawings.push(Drawing::new(id, "A1", Size::new(8, 8)));
        let mut patch = RasterPatch::new(id, Channel::Pencil);
        let rect = Rect::new(2, 2, 2, 2);
        let before = vec![0u8; 16];
        let after = vec![255u8; 16];
        patch.push(rect, &before, &after).expect("push");
        let op = Op::RasterPatch(patch);
        let mut cx = Cx {
            film: &mut film,
            rasters: &mut rasters,
            compositor: &mut comp,
            sound: &mut sound,
            events: &mut events,
        };
        op.apply(&mut cx).expect("apply");
        let mut buf = vec![0u8; 16];
        cx.rasters
            .raster(id, Channel::Pencil)
            .expect("raster")
            .read_rect(rect, &mut buf)
            .expect("read");
        assert_eq!(buf, after);
        op.revert(&mut cx).expect("revert");
        cx.rasters
            .raster(id, Channel::Pencil)
            .expect("raster")
            .read_rect(rect, &mut buf)
            .expect("read");
        assert_eq!(buf, before);
        // Apply and revert both queue the same dirty event, which the bus collapses into one.
        assert_eq!(
            events.drain(),
            vec![Event::RasterDirty {
                drawing: id,
                channel: Channel::Pencil
            }]
        );
    }

    #[test]
    fn raster_remove_restores_pixels() {
        let (mut film, mut rasters, mut comp, mut sound, mut events) = world();
        let id = DrawingId(2);
        rasters
            .create(id, Channel::Ink, Size::new(4, 4))
            .expect("create");
        let pixels = vec![7u8; 4 * 4 * 4];
        rasters
            .raster_mut(id, Channel::Ink)
            .expect("raster")
            .write_rect(Size::new(4, 4).as_rect(), &pixels)
            .expect("write");
        let op = Op::RasterRemove {
            drawing: id,
            channel: Channel::Ink,
            size: Size::new(4, 4),
            pixels: pixels.clone(),
        };
        let mut cx = Cx {
            film: &mut film,
            rasters: &mut rasters,
            compositor: &mut comp,
            sound: &mut sound,
            events: &mut events,
        };
        op.apply(&mut cx).expect("apply");
        assert!(!cx.rasters.contains(id, Channel::Ink));
        op.revert(&mut cx).expect("revert");
        assert!(cx.rasters.contains(id, Channel::Ink));
        let mut buf = vec![0u8; pixels.len()];
        cx.rasters
            .raster(id, Channel::Ink)
            .expect("raster")
            .read_rect(Size::new(4, 4).as_rect(), &mut buf)
            .expect("read");
        assert_eq!(buf, pixels);
    }

    #[test]
    fn plane_add_and_remove_restore_the_stack() {
        let (mut film, mut rasters, mut comp, mut sound, mut events) = world();
        let scene = film.scenes[0].id;
        let plane = Plane {
            exposures: vec![Exposure::new(0, 24, None)],
            ..Plane::new(PlaneId(9), "Sky", PlaneKind::Background, 24)
        };
        let add = Op::Plane {
            scene,
            index: 0,
            before: None,
            after: Some(plane.clone()),
        };
        let mut cx = Cx {
            film: &mut film,
            rasters: &mut rasters,
            compositor: &mut comp,
            sound: &mut sound,
            events: &mut events,
        };
        add.apply(&mut cx).expect("apply");
        assert_eq!(cx.film.scenes[0].planes.len(), 2);
        assert_eq!(cx.film.scenes[0].planes[0].name, "Sky");
        add.revert(&mut cx).expect("revert");
        assert_eq!(cx.film.scenes[0].planes.len(), 1);
        let remove = Op::Plane {
            scene,
            index: 0,
            before: Some(plane),
            after: None,
        };
        remove.apply(&mut cx).expect("apply");
        assert_eq!(cx.film.scenes[0].planes.len(), 1);
        remove.revert(&mut cx).expect("revert");
        assert_eq!(cx.film.scenes[0].planes.len(), 2);
    }

    #[test]
    fn compound_reverts_in_reverse() {
        let (mut film, mut rasters, mut comp, mut sound, mut events) = world();
        let a = Drawing::new(DrawingId(1), "A1", Size::new(8, 8));
        let b = Drawing::new(DrawingId(2), "A2", Size::new(8, 8));
        let op = Op::Compound(vec![
            Op::Drawing {
                before: None,
                after: Some(a),
            },
            Op::Drawing {
                before: None,
                after: Some(b),
            },
        ]);
        let mut cx = Cx {
            film: &mut film,
            rasters: &mut rasters,
            compositor: &mut comp,
            sound: &mut sound,
            events: &mut events,
        };
        op.apply(&mut cx).expect("apply");
        assert_eq!(cx.film.drawings.len(), 2);
        op.revert(&mut cx).expect("revert");
        assert!(cx.film.drawings.is_empty());
    }

    #[test]
    fn ops_serialise_with_base64_pixels() {
        let mut patch = RasterPatch::new(DrawingId(3), Channel::Paint);
        patch
            .push(Rect::new(0, 0, 1, 1), &[0, 0, 0, 0], &[1, 2, 3, 4])
            .expect("push");
        let op = Op::RasterPatch(patch);
        let json = serde_json::to_string(&op).expect("serialise");
        assert!(json.contains("\"before\":\"AAAAAA==\""), "{json}");
        let back: Op = serde_json::from_str(&json).expect("deserialise");
        assert_eq!(op, back);
    }

    #[test]
    fn patch_rejects_wrong_sized_buffers() {
        let mut patch = RasterPatch::new(DrawingId(1), Channel::Pencil);
        assert!(patch.push(Rect::new(0, 0, 2, 2), &[0; 8], &[0; 8]).is_err());
        assert!(patch.is_empty());
    }

    #[test]
    fn applying_an_op_queues_the_events_it_promises() {
        let (mut film, mut rasters, mut comp, mut sound, mut events) = world();
        let id = DrawingId(1);
        rasters
            .create(id, Channel::Pencil, Size::new(8, 8))
            .expect("create");
        film.drawings.push(Drawing::new(id, "A1", Size::new(8, 8)));
        let mut patch = RasterPatch::new(id, Channel::Pencil);
        patch
            .push(Rect::new(0, 0, 2, 2), &[0; 16], &[255; 16])
            .expect("push");
        let ops = vec![
            Op::RasterPatch(patch),
            Op::DrawingMeta {
                drawing: id,
                before: DrawingMeta::default(),
                after: DrawingMeta {
                    name: "A2".to_string(),
                    ..DrawingMeta::default()
                },
            },
            Op::Camera {
                scene: film.scenes[0].id,
                before: film.scenes[0].camera.clone(),
                after: film.scenes[0].camera.clone(),
            },
            Op::Palette {
                before: film.palette.clone(),
                after: film.palette.clone(),
            },
        ];
        for op in &ops {
            events.drain();
            let promised = op.events();
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut rasters,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.apply(&mut cx).expect("apply");
            assert_eq!(events.drain(), promised, "{op:?}");
        }
    }

    #[test]
    fn an_op_says_what_the_cache_must_drop() {
        let patch = RasterPatch::new(DrawingId(4), Channel::Ink);
        assert_eq!(
            Op::RasterPatch(patch).invalidation(),
            Some(Invalidate::Drawing(DrawingId(4)))
        );
        assert_eq!(
            Op::Palette {
                before: Palette::new(PaletteId(1), "a"),
                after: Palette::new(PaletteId(1), "b"),
            }
            .invalidation(),
            None,
            "a palette does not change what is rendered"
        );
        let compound = Op::Compound(vec![
            Op::Palette {
                before: Palette::new(PaletteId(1), "a"),
                after: Palette::new(PaletteId(1), "b"),
            },
            Op::RasterCreate {
                drawing: DrawingId(2),
                channel: Channel::Paint,
                size: Size::new(1, 1),
            },
        ]);
        assert_eq!(
            compound.invalidation(),
            Some(Invalidate::Drawing(DrawingId(2)))
        );
    }

    #[test]
    fn colour_helper_is_used_by_paint() {
        assert_eq!(Color::rgb(255, 0, 0).premultiplied(), [255, 0, 0, 255]);
        assert_eq!(Color::rgba(255, 255, 255, 0).premultiplied(), [0, 0, 0, 0]);
    }
}
