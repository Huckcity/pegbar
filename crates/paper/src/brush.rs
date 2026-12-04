//! The brush engine: lays a stroke into a raster, one stamp at a time, and hands back the op
//! that reverts it.
//!
//! A stroke snapshots the canvas when it begins and, when it finishes, keeps only the rectangle
//! that actually changed. The snapshot is transient; what lands in the undo history is the patch.
//! Wave 1 replaces the snapshot with per-tile diffs; the trait does not change.

use pegbar_core::prelude::*;

/// The stroke in progress.
#[derive(Debug)]
struct Stroke {
    id: StrokeId,
    target: RasterTarget,
    brush: Brush,
    color: Color,
    last: Point,
    last_pressure: f32,
    before: Vec<u8>,
    dirty: Option<Rect>,
}

/// Lays strokes.
#[derive(Debug, Default)]
pub struct Engine {
    next_id: u64,
    active: Option<Stroke>,
    scratch: Vec<u8>,
}

impl Engine {
    /// An engine with no stroke in progress.
    pub fn new() -> Self {
        Engine::default()
    }

    /// Take the stroke in progress, refusing (and keeping it) when the id is not its own.
    fn take(&mut self, stroke: StrokeId) -> Result<Stroke> {
        match self.active.as_ref() {
            Some(active) if active.id == stroke => Ok(self.active.take().expect("just checked")),
            _ => Err(PegbarError::NoSuchStroke(stroke)),
        }
    }

    fn diameter(brush: &Brush, pressure: f32) -> f32 {
        let p = response(brush, pressure);
        let mix = 1.0 - brush.size_from_pressure + brush.size_from_pressure * p;
        brush.min_size + (brush.size - brush.min_size) * mix
    }

    fn stamp(
        scratch: &mut Vec<u8>,
        raster: &mut dyn Raster,
        brush: &Brush,
        color: Color,
        at: Point,
        pressure: f32,
    ) -> Result<Option<Rect>> {
        let radius = (Self::diameter(brush, pressure) / 2.0).max(0.5);
        let p = response(brush, pressure);
        let opacity = (brush.opacity
            * (1.0 - brush.opacity_from_pressure + brush.opacity_from_pressure * p)
            * brush.flow)
            .clamp(0.0, 1.0);
        let x0 = (at.x - radius).floor() as i32;
        let y0 = (at.y - radius).floor() as i32;
        let x1 = (at.x + radius).ceil() as i32;
        let y1 = (at.y + radius).ceil() as i32;
        let Some(rect) = Rect::new(x0, y0, (x1 - x0).max(1) as u32, (y1 - y0).max(1) as u32)
            .clamp_to(raster.size())
        else {
            return Ok(None);
        };
        let want = rect.area() as usize * 4;
        scratch.clear();
        scratch.resize(want, 0);
        raster.read_rect(rect, scratch)?;
        let soft = (radius * (1.0 - brush.hardness)).max(0.25);
        let src = color.premultiplied();
        for row in 0..rect.h as usize {
            let y = rect.y + row as i32;
            for col in 0..rect.w as usize {
                let x = rect.x + col as i32;
                let dx = x as f32 + 0.5 - at.x;
                let dy = y as f32 + 0.5 - at.y;
                let d = (dx * dx + dy * dy).sqrt();
                let coverage = if d <= radius - soft {
                    1.0
                } else if d >= radius {
                    0.0
                } else {
                    (radius - d) / soft
                };
                let alpha = coverage * opacity;
                if alpha <= 0.0 {
                    continue;
                }
                let i = (row * rect.w as usize + col) * 4;
                let px = &mut scratch[i..i + 4];
                match brush.mode {
                    BrushMode::Normal => {
                        let sa = f32::from(src[3]) / 255.0 * alpha;
                        for c in 0..4 {
                            px[c] = (f32::from(src[c]) * alpha + f32::from(px[c]) * (1.0 - sa))
                                .round()
                                .clamp(0.0, 255.0) as u8;
                        }
                    }
                    BrushMode::Erase => {
                        let keep = 1.0 - alpha;
                        for byte in px.iter_mut() {
                            *byte = (f32::from(*byte) * keep).round().clamp(0.0, 255.0) as u8;
                        }
                    }
                    _ => unreachable!("modes are checked when a stroke begins"),
                }
            }
        }
        raster.write_rect(rect, scratch)?;
        Ok(Some(rect))
    }
}

/// The brush's pressure curve: a cubic Bezier from (0,0) to (1,1) with two control points.
fn response(brush: &Brush, pressure: f32) -> f32 {
    let [x1, y1, x2, y2] = brush.pressure_curve;
    let p = pressure.clamp(0.0, 1.0);
    let x =
        |t: f32| 3.0 * (1.0 - t) * (1.0 - t) * t * x1 + 3.0 * (1.0 - t) * t * t * x2 + t * t * t;
    let y =
        |t: f32| 3.0 * (1.0 - t) * (1.0 - t) * t * y1 + 3.0 * (1.0 - t) * t * t * y2 + t * t * t;
    let (mut lo, mut hi) = (0.0f32, 1.0f32);
    for _ in 0..24 {
        let mid = (lo + hi) / 2.0;
        if x(mid) < p {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    y((lo + hi) / 2.0).clamp(0.0, 1.0)
}

impl BrushEngine for Engine {
    fn begin(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        brush: &Brush,
        color: Color,
        first: &Sample,
    ) -> Result<StrokeId> {
        if self.active.is_some() {
            return Err(PegbarError::invalid(
                "a stroke is already in progress; finish or cancel it first",
            ));
        }
        if !matches!(brush.mode, BrushMode::Normal | BrushMode::Erase) {
            return Err(PegbarError::unsupported(format!(
                "the {:?} brush mode is not in this build",
                brush.mode
            )));
        }
        let raster = rasters
            .raster_mut(target.drawing, target.channel)
            .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
        let before = read_all(raster)?;
        let id = StrokeId(self.next_id.max(1));
        self.next_id = id.0 + 1;
        let mut stroke = Stroke {
            id,
            target,
            brush: brush.clone(),
            color,
            last: Point::new(first.x, first.y),
            last_pressure: first.pressure,
            before,
            dirty: None,
        };
        stroke.dirty = Self::stamp(
            &mut self.scratch,
            raster,
            brush,
            color,
            stroke.last,
            first.pressure,
        )?;
        self.active = Some(stroke);
        Ok(id)
    }

    fn extend(
        &mut self,
        rasters: &mut dyn RasterStore,
        stroke: StrokeId,
        sample: &Sample,
    ) -> Result<()> {
        let active = self
            .active
            .as_mut()
            .filter(|s| s.id == stroke)
            .ok_or(PegbarError::NoSuchStroke(stroke))?;
        let raster = rasters
            .raster_mut(active.target.drawing, active.target.channel)
            .ok_or(PegbarError::NoSuchDrawing(active.target.drawing))?;
        let from = active.last;
        let to = Point::new(sample.x, sample.y);
        let distance = from.dist(to);
        let step =
            (Self::diameter(&active.brush, active.last_pressure) * active.brush.spacing).max(0.5);
        let steps = (distance / step).ceil().max(1.0) as usize;
        for i in 1..=steps {
            let t = i as f32 / steps as f32;
            let at = from.lerp(to, t);
            let pressure = active.last_pressure + (sample.pressure - active.last_pressure) * t;
            if let Some(rect) = Self::stamp(
                &mut self.scratch,
                raster,
                &active.brush,
                active.color,
                at,
                pressure,
            )? {
                active.dirty = Some(active.dirty.map_or(rect, |d| d.union(rect)));
            }
        }
        active.last = to;
        active.last_pressure = sample.pressure;
        Ok(())
    }

    fn finish(&mut self, rasters: &mut dyn RasterStore, stroke: StrokeId) -> Result<Op> {
        let active = self.take(stroke)?;
        let raster = rasters
            .raster(active.target.drawing, active.target.channel)
            .ok_or(PegbarError::NoSuchDrawing(active.target.drawing))?;
        let mut patch = RasterPatch::new(active.target.drawing, active.target.channel);
        if let Some(rect) = active.dirty {
            let row_bytes = rect.w as usize * 4;
            let mut before = vec![0u8; rect.area() as usize * 4];
            for row in 0..rect.h as usize {
                let from =
                    ((rect.y as usize + row) * raster.size().w as usize + rect.x as usize) * 4;
                before[row * row_bytes..(row + 1) * row_bytes]
                    .copy_from_slice(&active.before[from..from + row_bytes]);
            }
            let mut after = vec![0u8; before.len()];
            raster.read_rect(rect, &mut after)?;
            patch.push(rect, &before, &after)?;
        }
        Ok(Op::RasterPatch(patch))
    }

    fn cancel(&mut self, rasters: &mut dyn RasterStore, stroke: StrokeId) -> Result<()> {
        let active = self.take(stroke)?;
        let raster = rasters
            .raster_mut(active.target.drawing, active.target.channel)
            .ok_or(PegbarError::NoSuchDrawing(active.target.drawing))?;
        raster.write_rect(raster.size().as_rect(), &active.before)?;
        Ok(())
    }

    fn active(&self) -> Option<StrokeId> {
        self.active.as_ref().map(|s| s.id)
    }

    fn tip_preview(&self, brush: &Brush, size: u32) -> Result<Vec<u8>> {
        let size = size.max(1);
        let mut raster = crate::canvas::Canvas::new(Size::new(size, size));
        let centre = Point::new(size as f32 / 2.0, size as f32 / 2.0);
        let scale = size as f32 / (brush.size.max(1.0) + 4.0);
        let mut preview = brush.clone();
        preview.size *= scale;
        preview.min_size *= scale;
        let mut scratch = Vec::new();
        Self::stamp(
            &mut scratch,
            &mut raster,
            &preview,
            Color::BLACK,
            centre,
            1.0,
        )?;
        Ok(raster.pixels().to_vec())
    }
}

fn read_all(raster: &dyn Raster) -> Result<Vec<u8>> {
    let mut out = vec![0u8; raster.size().area() as usize * 4];
    raster.read_rect(raster.size().as_rect(), &mut out)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas::Store;

    fn world() -> (Store, Engine) {
        let mut store = Store::new();
        store
            .create(DrawingId(1), Channel::Pencil, Size::new(64, 64))
            .expect("create");
        (store, Engine::new())
    }

    fn pencil() -> Brush {
        Brush {
            size: 10.0,
            min_size: 2.0,
            spacing: 0.1,
            stabiliser: 0.0,
            jitter: 0.0,
            ..Brush::pencil(BrushId(1))
        }
    }

    #[test]
    fn a_stroke_paints_and_its_op_reverts_it() {
        let (mut store, mut engine) = world();
        let target = RasterTarget {
            drawing: DrawingId(1),
            channel: Channel::Pencil,
        };
        let id = engine
            .begin(
                &mut store,
                target,
                &pencil(),
                Color::BLACK,
                &Sample::mouse(10.0, 10.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, id, &Sample::mouse(40.0, 40.0, 16.0))
            .expect("extend");
        let op = engine.finish(&mut store, id).expect("finish");
        let raster = store.canvas(DrawingId(1), Channel::Pencil).expect("canvas");
        assert!(!raster.is_blank(), "the stroke left pigment");
        let mut centre = vec![0u8; 4];
        raster
            .read_rect(Rect::new(25, 25, 1, 1), &mut centre)
            .expect("read");
        assert!(centre[3] > 0, "the middle of the line is opaque");

        // Undo through the op, the way the history does.
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(64, 64, 96.0), 12);
        let mut comp = crate::tests::NoCompositor;
        let mut sound = crate::tests::NoSound;
        let mut events = EventBus::new();
        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut store,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.revert(&mut cx).expect("revert");
        }
        assert!(store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .is_blank());
        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut store,
                compositor: &mut comp,
                sound: &mut sound,
                events: &mut events,
            };
            op.apply(&mut cx).expect("apply");
        }
        assert!(!store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .is_blank());
    }

    #[test]
    fn cancel_restores_the_canvas_and_leaves_no_op() {
        let (mut store, mut engine) = world();
        let target = RasterTarget {
            drawing: DrawingId(1),
            channel: Channel::Pencil,
        };
        let id = engine
            .begin(
                &mut store,
                target,
                &pencil(),
                Color::BLACK,
                &Sample::mouse(5.0, 5.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, id, &Sample::mouse(30.0, 5.0, 8.0))
            .expect("extend");
        engine.cancel(&mut store, id).expect("cancel");
        assert!(store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .is_blank());
        assert_eq!(engine.active(), None);
    }

    #[test]
    fn an_eraser_removes_pigment() {
        let (mut store, mut engine) = world();
        let target = RasterTarget {
            drawing: DrawingId(1),
            channel: Channel::Pencil,
        };
        let id = engine
            .begin(
                &mut store,
                target,
                &pencil(),
                Color::BLACK,
                &Sample::mouse(8.0, 8.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, id, &Sample::mouse(56.0, 8.0, 8.0))
            .expect("extend");
        engine.finish(&mut store, id).expect("finish");

        let eraser = Brush {
            size: 20.0,
            min_size: 20.0,
            ..Brush::eraser(BrushId(2))
        };
        let id = engine
            .begin(
                &mut store,
                target,
                &eraser,
                Color::BLACK,
                &Sample::mouse(8.0, 8.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, id, &Sample::mouse(56.0, 8.0, 8.0))
            .expect("extend");
        engine.finish(&mut store, id).expect("finish");
        let raster = store.canvas(DrawingId(1), Channel::Pencil).expect("canvas");
        let mut px = vec![0u8; 4];
        raster
            .read_rect(Rect::new(30, 8, 1, 1), &mut px)
            .expect("read");
        assert_eq!(px[3], 0, "the eraser cleared the line");
    }

    #[test]
    fn pressure_changes_the_line_weight() {
        let (mut store, mut engine) = world();
        let target = RasterTarget {
            drawing: DrawingId(1),
            channel: Channel::Pencil,
        };
        let brush = Brush {
            size_from_pressure: 1.0,
            ..pencil()
        };
        let id = engine
            .begin(
                &mut store,
                target,
                &brush,
                Color::BLACK,
                &Sample {
                    pressure: 1.0,
                    ..Sample::mouse(10.0, 32.0, 0.0)
                },
            )
            .expect("begin");
        engine
            .extend(
                &mut store,
                id,
                &Sample {
                    pressure: 0.0,
                    ..Sample::mouse(50.0, 32.0, 8.0)
                },
            )
            .expect("extend");
        engine.finish(&mut store, id).expect("finish");
        let raster = store.canvas(DrawingId(1), Channel::Pencil).expect("canvas");
        let thickness = |x: i32| {
            let mut n = 0;
            for y in 0..64 {
                let mut px = vec![0u8; 4];
                raster
                    .read_rect(Rect::new(x, y, 1, 1), &mut px)
                    .expect("read");
                if px[3] > 0 {
                    n += 1;
                }
            }
            n
        };
        assert!(
            thickness(12) > thickness(48),
            "heavy pressure is thicker than light"
        );
    }

    #[test]
    fn two_strokes_at_once_and_unknown_strokes_are_refused() {
        let (mut store, mut engine) = world();
        let target = RasterTarget {
            drawing: DrawingId(1),
            channel: Channel::Pencil,
        };
        let id = engine
            .begin(
                &mut store,
                target,
                &pencil(),
                Color::BLACK,
                &Sample::mouse(5.0, 5.0, 0.0),
            )
            .expect("begin");
        assert!(engine
            .begin(
                &mut store,
                target,
                &pencil(),
                Color::BLACK,
                &Sample::mouse(9.0, 9.0, 0.0)
            )
            .is_err());
        assert!(engine.finish(&mut store, StrokeId(999)).is_err());
        engine.finish(&mut store, id).expect("finish");
        assert!(engine
            .extend(&mut store, id, &Sample::mouse(1.0, 1.0, 0.0))
            .is_err());
    }

    #[test]
    fn unsupported_modes_are_refused_at_begin() {
        let (mut store, mut engine) = world();
        let target = RasterTarget {
            drawing: DrawingId(1),
            channel: Channel::Pencil,
        };
        let smudge = Brush {
            mode: BrushMode::Smudge,
            ..pencil()
        };
        assert!(engine
            .begin(
                &mut store,
                target,
                &smudge,
                Color::BLACK,
                &Sample::mouse(5.0, 5.0, 0.0)
            )
            .is_err());
    }

    #[test]
    fn the_tip_preview_is_a_square_of_pixels() {
        let (_, engine) = world();
        let preview = engine.tip_preview(&pencil(), 32).expect("preview");
        assert_eq!(preview.len(), 32 * 32 * 4);
        assert!(
            preview.chunks_exact(4).any(|p| p[3] > 0),
            "the tip leaves a mark"
        );
    }

    #[test]
    fn the_pressure_curve_is_monotone_and_pinned() {
        let brush = pencil();
        assert!(response(&brush, 0.0).abs() < 1e-3);
        assert!((response(&brush, 1.0) - 1.0).abs() < 1e-3);
        let mut last = 0.0;
        for step in 0..=10 {
            let value = response(&brush, step as f32 / 10.0);
            assert!(value >= last - 1e-4, "curve went backwards at {step}");
            last = value;
        }
    }
}
