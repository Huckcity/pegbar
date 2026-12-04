//! The brush engine: lays a stroke into a raster, one stamp at a time, and hands back the op
//! that reverts it.
//!
//! Every stamp honours the brush: pressure curve and pressure-driven size and opacity, tilt-driven
//! size and tip direction, elliptical and square tips, flow, grain and texture, jitter, scatter, a
//! lazy-rope stabiliser, and the normal, erase, smudge, multiply and screen modes.
//!
//! While a stroke is open the only thing kept from the canvas is the before-pixels of the 256x256
//! tiles the stroke touches, so a pencil on a blank 1080p drawing costs tiles, not eight
//! megabytes. When the stroke finishes, the tight bounds of what actually changed become one
//! [`RasterPatch`], which is what the undo history stores.

use std::collections::BTreeMap;

use pegbar_core::prelude::*;

use crate::canvas::TILE;

/// The before-pixels of one tile, captured the first time a stroke touches it.
#[derive(Debug)]
struct TileSnapshot {
    rect: Rect,
    bytes: Vec<u8>,
}

/// Everything a stroke carries that does not change from stamp to stamp, plus the resources a
/// stamp needs to avoid allocating: the touched-tile snapshots, the stabiliser's rope and the
/// smudge carry. There is exactly one of these per stroke and one scratch buffer per engine.
#[derive(Debug)]
struct StampState {
    brush: Brush,
    color: Color,
    rng: u64,
    before: BTreeMap<(u32, u32), TileSnapshot>,
    /// Pigment carried by a smudge stamp.
    smudge: Vec<u8>,
    smudge_rect: Option<Rect>,
}

impl StampState {
    fn new(brush: Brush, color: Color, seed: u64) -> Self {
        StampState {
            brush,
            color,
            rng: seed | 1,
            before: BTreeMap::new(),
            smudge: Vec::new(),
            smudge_rect: None,
        }
    }

    fn roll(&mut self) -> f32 {
        // SplitMix64, one value in 0..1.
        self.rng = self.rng.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.rng;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        (z >> 40) as f32 / ((1u64 << 24) as f32)
    }

    /// Snapshot every tile the rectangle touches, before the first write into it.
    fn snapshot_tiles(&mut self, raster: &dyn Raster, rect: Rect) -> Result<()> {
        if rect.is_empty() {
            return Ok(());
        }
        let size = raster.size();
        let tx0 = rect.x as u32 / TILE;
        let ty0 = rect.y as u32 / TILE;
        let tx1 = (rect.right() as u32 - 1) / TILE;
        let ty1 = (rect.bottom() as u32 - 1) / TILE;
        for ty in ty0..=ty1 {
            for tx in tx0..=tx1 {
                if self.before.contains_key(&(tx, ty)) {
                    continue;
                }
                let clipped = Rect::new(
                    (tx * TILE) as i32,
                    (ty * TILE) as i32,
                    TILE.min(size.w - tx * TILE),
                    TILE.min(size.h - ty * TILE),
                );
                let mut bytes = vec![0u8; clipped.area() as usize * 4];
                raster.read_rect(clipped, &mut bytes)?;
                self.before.insert(
                    (tx, ty),
                    TileSnapshot {
                        rect: clipped,
                        bytes,
                    },
                );
            }
        }
        Ok(())
    }
}

/// The stroke in progress.
#[derive(Debug)]
struct Stroke {
    id: StrokeId,
    target: RasterTarget,
    last: Point,
    last_pressure: f32,
    dirty: Option<Rect>,
    state: StampState,
}

impl Stroke {
    fn mark_dirty(&mut self, rect: Option<Rect>) {
        if let Some(rect) = rect {
            self.dirty = Some(self.dirty.map_or(rect, |d| d.union(rect)));
        }
    }

    /// The before-pixels of `rect`, assembled from the tile snapshots.
    fn before_of(&self, rect: Rect) -> Vec<u8> {
        let mut out = vec![0u8; rect.area() as usize * 4];
        let row_bytes = rect.w as usize * 4;
        for row in 0..rect.h as usize {
            let y = rect.y + row as i32;
            let ty = y as u32 / TILE;
            let mut col = 0usize;
            while col < rect.w as usize {
                let x = rect.x + col as i32;
                let tx = x as u32 / TILE;
                let snapshot = self.state.before.get(&(tx, ty));
                // Snapshots of edge tiles are trimmed to the canvas, so their row stride is the
                // tile's own width, not 256.
                let run = match snapshot {
                    Some(tile) => ((tile.rect.right() - x) as usize).min(rect.w as usize - col),
                    None => (TILE as usize - (x as u32 % TILE) as usize).min(rect.w as usize - col),
                };
                let dst = row * row_bytes + col * 4;
                if let Some(tile) = snapshot {
                    let src = ((y - tile.rect.y) as usize * tile.rect.w as usize
                        + (x - tile.rect.x) as usize)
                        * 4;
                    out[dst..dst + run * 4].copy_from_slice(&tile.bytes[src..src + run * 4]);
                }
                col += run;
            }
        }
        out
    }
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

    fn diameter(brush: &Brush, pressure: f32, tilt: f32) -> f32 {
        let p = response(brush, pressure);
        let mix = 1.0 - brush.size_from_pressure + brush.size_from_pressure * p;
        let base = brush.min_size + (brush.size - brush.min_size) * mix;
        base * (1.0 + brush.size_from_tilt.clamp(0.0, 1.0) * tilt)
    }

    /// A 0..1 measure of how far the pen is tipped from upright.
    fn tilt_amount(tilt_x: f32, tilt_y: f32) -> f32 {
        (tilt_x.hypot(tilt_y) / 90.0).clamp(0.0, 1.0)
    }

    fn stamp(
        scratch: &mut Vec<u8>,
        raster: &mut dyn Raster,
        state: &mut StampState,
        at: Point,
        pressure: f32,
        tilt_x: f32,
        tilt_y: f32,
    ) -> Result<Option<Rect>> {
        let tilt = Self::tilt_amount(tilt_x, tilt_y);
        let mut diameter = Self::diameter(&state.brush, pressure, tilt);
        let jitter = state.brush.jitter.clamp(0.0, 1.0);
        if jitter > 0.0 {
            diameter = (diameter * (1.0 + jitter * (state.roll() * 2.0 - 1.0))).max(0.5);
        }
        let radius = (diameter.min(16384.0) / 2.0).max(0.5);
        let mut centre = at;
        let scatter = state.brush.scatter.clamp(0.0, 4.0);
        if scatter > 0.0 {
            let amount = scatter * diameter;
            centre.x += (state.roll() * 2.0 - 1.0) * amount;
            centre.y += (state.roll() * 2.0 - 1.0) * amount;
        }
        let p = response(&state.brush, pressure);
        let opacity = (state.brush.opacity
            * (1.0 - state.brush.opacity_from_pressure + state.brush.opacity_from_pressure * p)
            * state.brush.flow)
            .clamp(0.0, 1.0);
        let aspect = state.brush.aspect.clamp(0.05, 1.0);
        let angle = (state.brush.angle + tilt_y.atan2(tilt_x).to_degrees() * tilt).to_radians();
        let (sin, cos) = angle.sin_cos();
        let shape = state.brush.shape;

        // The axis-aligned extent of the rotated tip.
        let (ex, ey) = match shape {
            TipShape::Square => (
                radius * (cos.abs() + sin.abs()),
                radius * (cos.abs() + sin.abs()),
            ),
            _ => (
                radius * (cos * cos + aspect * aspect * sin * sin).sqrt(),
                radius * (sin * sin + aspect * aspect * cos * cos).sqrt(),
            ),
        };
        let x0 = (centre.x - ex).floor() as i64;
        let y0 = (centre.y - ey).floor() as i64;
        let x1 = (centre.x + ex).ceil() as i64;
        let y1 = (centre.y + ey).ceil() as i64;
        let size = raster.size();
        let x0 = x0.max(0);
        let y0 = y0.max(0);
        let x1 = x1.min(i64::from(size.w));
        let y1 = y1.min(i64::from(size.h));
        if x1 <= x0 || y1 <= y0 {
            return Ok(None);
        }
        let rect = Rect::new(x0 as i32, y0 as i32, (x1 - x0) as u32, (y1 - y0) as u32);
        let want = rect.area() as usize * 4;
        scratch.clear();
        scratch.resize(want, 0);
        raster.read_rect(rect, scratch)?;
        let soft = (radius * (1.0 - state.brush.hardness)).max(0.25);
        let src = state.color.premultiplied();
        let grain = state.brush.grain.clamp(0.0, 1.0);
        let grain_seed = state.brush.texture.map_or(0, |t| t.0);
        let tip_seed = state.brush.tip_image.map_or(0, |t| t.0) ^ 0x51ED_2701;
        let smudge_wet = state.brush.wet.clamp(0.0, 1.0);
        let mode = state.brush.mode;
        state.snapshot_tiles(raster, rect)?;

        let first_smudge = state.smudge_rect.is_none();
        let carried = state.smudge_rect;
        let carried_width = carried.map_or(0, |r| r.w as usize);
        let row_bytes = rect.w as usize * 4;

        for row in 0..rect.h as usize {
            let y = rect.y + row as i32;
            for col in 0..rect.w as usize {
                let x = rect.x + col as i32;
                let dx = x as f32 + 0.5 - centre.x;
                let dy = y as f32 + 0.5 - centre.y;
                let u = dx * cos + dy * sin;
                let v = -dx * sin + dy * cos;
                let d = match shape {
                    TipShape::Square => u.abs().max(v.abs()),
                    _ => (u * u + (v / aspect) * (v / aspect)).sqrt(),
                };
                let mut coverage = if d <= radius - soft {
                    1.0
                } else if d >= radius {
                    0.0
                } else {
                    (radius - d) / soft
                };
                if shape == TipShape::Image {
                    // No image registry crosses the contract, so an image tip is a deterministic
                    // stipple seeded by its id: a dry, broken tip rather than a silent round one.
                    coverage *= 0.25 + 0.75 * noise(x, y, tip_seed);
                }
                if coverage <= 0.0 {
                    continue;
                }
                let mut alpha = coverage * opacity;
                if grain > 0.0 {
                    alpha *= 1.0 - grain * (1.0 - noise(x, y, grain_seed));
                }
                if alpha <= 0.0 {
                    continue;
                }
                let i = row * row_bytes + col * 4;
                let px = &mut scratch[i..i + 4];

                if mode == BrushMode::Smudge {
                    if first_smudge {
                        continue;
                    }
                    let mut mix = (coverage * smudge_wet).clamp(0.0, 1.0);
                    if grain > 0.0 {
                        mix *= 1.0 - grain * (1.0 - noise(x, y, grain_seed));
                    }
                    let Some(old) = carried else { continue };
                    // Drag the pigment with the stamp: the current footprint samples the carried
                    // footprint at the same local offset, which is one movement behind it.
                    let ox = x - rect.x;
                    let oy = y - rect.y;
                    if ox < 0 || oy < 0 || ox >= old.w as i32 || oy >= old.h as i32 {
                        continue;
                    }
                    let ci = (oy as usize * carried_width + ox as usize) * 4;
                    for c in 0..4 {
                        let carried = f32::from(state.smudge[ci + c]);
                        px[c] = (f32::from(px[c]) * (1.0 - mix) + carried * mix)
                            .round()
                            .clamp(0.0, 255.0) as u8;
                    }
                    continue;
                }

                match mode {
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
                    BrushMode::Multiply | BrushMode::Screen => {
                        let a = alpha;
                        for c in 0..3 {
                            let dst = f32::from(px[c]) / 255.0;
                            let source = f32::from(src[c]) / 255.0;
                            let blended = if mode == BrushMode::Multiply {
                                dst * source
                            } else {
                                dst + source - dst * source
                            };
                            px[c] = ((dst + (blended - dst) * a) * 255.0)
                                .round()
                                .clamp(0.0, 255.0) as u8;
                        }
                        let dst = f32::from(px[3]) / 255.0;
                        let source = f32::from(src[3]) / 255.0;
                        let blended = if mode == BrushMode::Multiply {
                            dst * source
                        } else {
                            dst + source - dst * source
                        };
                        px[3] = ((dst + (blended - dst) * a) * 255.0)
                            .round()
                            .clamp(0.0, 255.0) as u8;
                    }
                    BrushMode::Smudge => unreachable!("handled above"),
                }
            }
        }

        if mode == BrushMode::Smudge {
            if first_smudge {
                // The first dab only picks pigment up.
                state.smudge.clear();
                state.smudge.extend_from_slice(scratch);
                state.smudge_rect = Some(rect);
                return Ok(None);
            }
            state.smudge.clear();
            state.smudge.extend_from_slice(scratch);
            state.smudge_rect = Some(rect);
        }

        raster.write_rect(rect, scratch)?;
        Ok(Some(rect))
    }

    /// Run one stroke through a raster and return the op that reverts it once it finishes.
    fn finish_stroke(stroke: &Stroke, raster: &dyn Raster) -> Result<Op> {
        let mut patch = RasterPatch::new(stroke.target.drawing, stroke.target.channel);
        if let Some(rect) = stroke.dirty {
            let before = stroke.before_of(rect);
            let mut after = vec![0u8; before.len()];
            raster.read_rect(rect, &mut after)?;
            if before != after {
                patch.push(rect, &before, &after)?;
            }
        }
        Ok(Op::RasterPatch(patch))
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

/// Deterministic value noise in 0..1, stable in canvas space so overlapping stamps share grain.
fn noise(x: i32, y: i32, seed: u64) -> f32 {
    let mut h = seed
        ^ (x as i64 as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)
        ^ (y as i64 as u64).wrapping_mul(0xC2B2_AE3D_27D4_EB4F);
    h ^= h >> 33;
    h = h.wrapping_mul(0xFF51_AFD7_ED55_8CCD);
    h ^= h >> 33;
    h = h.wrapping_mul(0xC4CE_B9FE_1A85_EC53);
    h ^= h >> 33;
    (h >> 40) as f32 / ((1u64 << 24) as f32)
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
        let raster = rasters
            .raster_mut(target.drawing, target.channel)
            .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
        let id = StrokeId(self.next_id.max(1));
        self.next_id = id.0 + 1;
        let mut stroke = Stroke {
            id,
            target,
            last: Point::new(first.x, first.y),
            last_pressure: first.pressure,
            dirty: None,
            state: StampState::new(brush.clone(), color, id.0.wrapping_mul(0x9E37_79B9)),
        };
        let rect = Self::stamp(
            &mut self.scratch,
            raster,
            &mut stroke.state,
            stroke.last,
            first.pressure,
            first.tilt_x,
            first.tilt_y,
        )?;
        stroke.mark_dirty(rect);
        self.active = Some(stroke);
        Ok(id)
    }

    fn extend(
        &mut self,
        rasters: &mut dyn RasterStore,
        stroke: StrokeId,
        sample: &Sample,
    ) -> Result<()> {
        let scratch = &mut self.scratch;
        let active = self
            .active
            .as_mut()
            .filter(|s| s.id == stroke)
            .ok_or(PegbarError::NoSuchStroke(stroke))?;
        let raster = rasters
            .raster_mut(active.target.drawing, active.target.channel)
            .ok_or(PegbarError::NoSuchDrawing(active.target.drawing))?;
        let from = active.last;
        let target = Point::new(sample.x, sample.y);
        // A lazy rope: the stamped point chases the pointer, never arriving in one sample.
        let chase = (1.0 - active.state.brush.stabiliser.clamp(0.0, 1.0)).clamp(0.02, 1.0);
        let to = from.lerp(target, chase);
        let distance = from.dist(to);
        if distance < 0.01 {
            active.last_pressure = sample.pressure;
            return Ok(());
        }
        let step = (Engine::diameter(
            &active.state.brush,
            active.last_pressure,
            Engine::tilt_amount(sample.tilt_x, sample.tilt_y),
        ) * active.state.brush.spacing.max(0.01))
        .max(0.5);
        let steps = (distance / step).ceil().max(1.0) as usize;
        let last_pressure = active.last_pressure;
        for i in 1..=steps {
            let t = i as f32 / steps as f32;
            let at = from.lerp(to, t);
            let pressure = last_pressure + (sample.pressure - last_pressure) * t;
            let rect = Engine::stamp(
                scratch,
                raster,
                &mut active.state,
                at,
                pressure,
                sample.tilt_x,
                sample.tilt_y,
            )?;
            active.mark_dirty(rect);
        }
        active.last = to;
        active.last_pressure = sample.pressure;
        Ok(())
    }

    fn finish(&mut self, rasters: &mut dyn RasterStore, stroke: StrokeId) -> Result<Op> {
        let mut active = self.take(stroke)?;
        let raster = rasters
            .raster(active.target.drawing, active.target.channel)
            .ok_or(PegbarError::NoSuchDrawing(active.target.drawing))?;
        // The tight bounding box of a long stroke can span tiles the stamps never touched (the
        // corners of a diagonal, for example). They still hold their original pixels, so snapshot
        // them now, before the before-image is assembled.
        if let Some(rect) = active.dirty {
            active.state.snapshot_tiles(raster, rect)?;
        }
        Engine::finish_stroke(&active, raster)
    }

    fn cancel(&mut self, rasters: &mut dyn RasterStore, stroke: StrokeId) -> Result<()> {
        let active = self.take(stroke)?;
        let raster = rasters
            .raster_mut(active.target.drawing, active.target.channel)
            .ok_or(PegbarError::NoSuchDrawing(active.target.drawing))?;
        for snapshot in active.state.before.values() {
            raster.write_rect(snapshot.rect, &snapshot.bytes)?;
        }
        Ok(())
    }

    fn active(&self) -> Option<StrokeId> {
        self.active.as_ref().map(|s| s.id)
    }

    fn tip_preview(&self, brush: &Brush, size: u32) -> Result<Vec<u8>> {
        let size = size.max(1);
        let mut raster = crate::canvas::Canvas::new(Size::new(size, size));
        let centre = Point::new(size as f32 / 2.0, size as f32 / 2.0);
        let scale = size as f32 / (brush.size.max(1.0) * 1.6 + 4.0);
        let mut preview = brush.clone();
        preview.size *= scale;
        preview.min_size *= scale;
        preview.scatter = 0.0;
        preview.stabiliser = 0.0;
        preview.flow = 1.0;
        preview.opacity = 1.0;
        let mut scratch = Vec::new();
        let mut state = StampState::new(preview, Color::BLACK, 1);
        Engine::stamp(&mut scratch, &mut raster, &mut state, centre, 1.0, 0.0, 0.0)?;
        Ok(raster.pixels().to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas::{Store, TILE_BYTES};

    fn world() -> (Store, Engine) {
        let mut store = Store::new();
        store
            .create(DrawingId(1), Channel::Pencil, Size::new(64, 64))
            .expect("create");
        (store, Engine::new())
    }

    fn world_1080p() -> (Store, Engine) {
        let mut store = Store::new();
        store
            .create(DrawingId(1), Channel::Pencil, Size::new(1920, 1080))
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

    fn target() -> RasterTarget {
        RasterTarget {
            drawing: DrawingId(1),
            channel: Channel::Pencil,
        }
    }

    fn apply(store: &mut Store, op: &Op) {
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(64, 64, 96.0), 12);
        let mut comp = crate::tests::NoCompositor;
        let mut sound = crate::tests::NoSound;
        let mut events = EventBus::new();
        let mut cx = Cx {
            film: &mut film,
            rasters: store,
            compositor: &mut comp,
            sound: &mut sound,
            events: &mut events,
        };
        op.apply(&mut cx).expect("apply");
    }

    fn revert(store: &mut Store, op: &Op) {
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(64, 64, 96.0), 12);
        let mut comp = crate::tests::NoCompositor;
        let mut sound = crate::tests::NoSound;
        let mut events = EventBus::new();
        let mut cx = Cx {
            film: &mut film,
            rasters: store,
            compositor: &mut comp,
            sound: &mut sound,
            events: &mut events,
        };
        op.revert(&mut cx).expect("revert");
    }

    fn alpha_count(store: &Store) -> usize {
        let canvas = store.canvas(DrawingId(1), Channel::Pencil).expect("canvas");
        let mut pixels = vec![0u8; 64 * 64 * 4];
        canvas
            .read_rect(Size::new(64, 64).as_rect(), &mut pixels)
            .expect("read");
        pixels.chunks_exact(4).filter(|p| p[3] > 0).count()
    }

    fn alpha_bounds(pixels: &[u8], width: usize) -> Rect {
        let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0usize, 0usize);
        for (i, px) in pixels.chunks_exact(4).enumerate() {
            if px[3] == 0 {
                continue;
            }
            let (x, y) = (i % width, i / width);
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x + 1);
            y1 = y1.max(y + 1);
        }
        assert!(x0 != usize::MAX, "nothing was painted");
        Rect::new(x0 as i32, y0 as i32, (x1 - x0) as u32, (y1 - y0) as u32)
    }

    #[test]
    fn a_stroke_paints_and_its_op_reverts_it() {
        let (mut store, mut engine) = world();
        let id = engine
            .begin(
                &mut store,
                target(),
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
        revert(&mut store, &op);
        assert!(store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .is_blank());
        apply(&mut store, &op);
        assert!(!store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .is_blank());
    }

    #[test]
    fn cancel_restores_the_canvas_and_leaves_no_op() {
        let (mut store, mut engine) = world();
        let id = engine
            .begin(
                &mut store,
                target(),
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
    fn cancel_only_touches_the_tiles_the_stroke_touched() {
        let (mut store, mut engine) = world();
        let untouched = Rect::new(0, 40, 8, 8);
        store
            .canvas_mut(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .write_rect(untouched, &[3u8; 8 * 8 * 4])
            .expect("write");
        let id = engine
            .begin(
                &mut store,
                target(),
                &pencil(),
                Color::BLACK,
                &Sample::mouse(30.0, 5.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, id, &Sample::mouse(50.0, 5.0, 8.0))
            .expect("extend");
        engine.cancel(&mut store, id).expect("cancel");
        let mut out = vec![0u8; 4];
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(Rect::new(1, 41, 1, 1), &mut out)
            .expect("read");
        assert_eq!(out, [3, 3, 3, 3], "elsewhere on the tile is untouched");
    }

    #[test]
    fn an_eraser_removes_pigment_and_reverts() {
        let (mut store, mut engine) = world();
        let id = engine
            .begin(
                &mut store,
                target(),
                &pencil(),
                Color::BLACK,
                &Sample::mouse(8.0, 8.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, id, &Sample::mouse(56.0, 8.0, 8.0))
            .expect("extend");
        engine.finish(&mut store, id).expect("finish");
        let painted = alpha_count(&store);

        let eraser = Brush {
            size: 20.0,
            min_size: 20.0,
            ..Brush::eraser(BrushId(2))
        };
        let id = engine
            .begin(
                &mut store,
                target(),
                &eraser,
                Color::BLACK,
                &Sample::mouse(8.0, 8.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, id, &Sample::mouse(56.0, 8.0, 8.0))
            .expect("extend");
        let op = engine.finish(&mut store, id).expect("finish");
        assert!(alpha_count(&store) < painted, "the eraser cleared the line");
        let raster = store.canvas(DrawingId(1), Channel::Pencil).expect("canvas");
        let mut px = vec![0u8; 4];
        raster
            .read_rect(Rect::new(30, 8, 1, 1), &mut px)
            .expect("read");
        assert_eq!(px[3], 0);
        revert(&mut store, &op);
        assert_eq!(alpha_count(&store), painted, "undo restored the line");
    }

    #[test]
    fn pressure_changes_the_line_weight() {
        let (mut store, mut engine) = world();
        let brush = Brush {
            size_from_pressure: 1.0,
            ..pencil()
        };
        let id = engine
            .begin(
                &mut store,
                target(),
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
    fn every_mode_begins_and_leaves_the_canvas_revertible() {
        for mode in [
            BrushMode::Normal,
            BrushMode::Erase,
            BrushMode::Smudge,
            BrushMode::Multiply,
            BrushMode::Screen,
        ] {
            let (mut store, mut engine) = world();
            let brush = Brush {
                mode,
                wet: 0.8,
                ..pencil()
            };
            let id = engine
                .begin(
                    &mut store,
                    target(),
                    &brush,
                    Color::rgb(200, 40, 40),
                    &Sample::mouse(8.0, 32.0, 0.0),
                )
                .unwrap_or_else(|e| panic!("{mode:?} refused at begin: {e}"));
            engine
                .extend(&mut store, id, &Sample::mouse(48.0, 32.0, 8.0))
                .expect("extend");
            let op = engine.finish(&mut store, id).expect("finish");
            apply(&mut store, &op);
            revert(&mut store, &op);
        }
    }

    #[test]
    fn multiply_darkens_and_screen_lightens() {
        let (mut store, mut engine) = world();
        let all = Size::new(64, 64).as_rect();
        // A mid grey field.
        store
            .canvas_mut(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .write_rect(all, &[128u8; 64 * 64 * 4])
            .expect("write");
        let sample = |x: f32, y: f32| Sample::mouse(x, y, 0.0);

        let multiply = Brush {
            mode: BrushMode::Multiply,
            size: 12.0,
            min_size: 12.0,
            hardness: 1.0,
            opacity: 1.0,
            flow: 1.0,
            ..pencil()
        };
        let id = engine
            .begin(
                &mut store,
                target(),
                &multiply,
                Color::WHITE,
                &sample(20.0, 20.0),
            )
            .expect("begin");
        let op = engine.finish(&mut store, id).expect("finish");
        let mut px = vec![0u8; 4];
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(Rect::new(20, 20, 1, 1), &mut px)
            .expect("read");
        assert_eq!(px[0], 128, "multiplying by white leaves the grey alone");
        revert(&mut store, &op);

        let screen = Brush {
            mode: BrushMode::Screen,
            size: 12.0,
            min_size: 12.0,
            hardness: 1.0,
            opacity: 1.0,
            flow: 1.0,
            ..pencil()
        };
        let id = engine
            .begin(
                &mut store,
                target(),
                &screen,
                Color::BLACK,
                &sample(20.0, 20.0),
            )
            .expect("begin");
        engine.finish(&mut store, id).expect("finish");
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(Rect::new(20, 20, 1, 1), &mut px)
            .expect("read");
        assert_eq!(px[0], 128, "screening black leaves the grey alone");
    }

    #[test]
    fn smudge_drags_pigment_into_the_blank() {
        let (mut store, mut engine) = world();
        let bar = Rect::new(10, 28, 22, 8);
        let bytes = vec![90u8; bar.area() as usize * 4];
        store
            .canvas_mut(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .write_rect(bar, &bytes)
            .expect("write");
        let mut before = vec![0u8; 4];
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(Rect::new(40, 31, 1, 1), &mut before)
            .expect("read");
        assert_eq!(before[3], 0, "the carry area starts blank");

        let smudge = Brush {
            mode: BrushMode::Smudge,
            size: 12.0,
            min_size: 12.0,
            wet: 1.0,
            spacing: 0.08,
            stabiliser: 0.0,
            ..pencil()
        };
        let id = engine
            .begin(
                &mut store,
                target(),
                &smudge,
                Color::BLACK,
                &Sample::mouse(20.0, 31.0, 0.0),
            )
            .expect("begin");
        for step in 1..=6 {
            engine
                .extend(
                    &mut store,
                    id,
                    &Sample::mouse(20.0 + step as f32 * 5.0, 31.0, step as f64 * 8.0),
                )
                .expect("extend");
        }
        let op = engine.finish(&mut store, id).expect("finish");
        let mut after = vec![0u8; 4];
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(Rect::new(40, 31, 1, 1), &mut after)
            .expect("read");
        assert!(after[3] > 0, "the smudge carried pigment to {after:?}");
        revert(&mut store, &op);
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(Rect::new(40, 31, 1, 1), &mut after)
            .expect("read");
        assert_eq!(after[3], 0, "undo removes the carried pigment");
    }

    #[test]
    fn tilt_broadens_the_tip_when_size_from_tilt_is_set() {
        let count = |tilt: (f32, f32), size_from_tilt: f32| {
            let (mut store, mut engine) = world();
            let brush = Brush {
                size_from_tilt,
                ..pencil()
            };
            let id = engine
                .begin(
                    &mut store,
                    target(),
                    &brush,
                    Color::BLACK,
                    &Sample {
                        tilt_x: tilt.0,
                        tilt_y: tilt.1,
                        ..Sample::mouse(32.0, 32.0, 0.0)
                    },
                )
                .expect("begin");
            engine.finish(&mut store, id).expect("finish");
            alpha_count(&store)
        };
        let flat = count((0.0, 0.0), 1.0);
        let tipped = count((80.0, 0.0), 1.0);
        assert!(tipped > flat, "tilt broadens the tip: {tipped} vs {flat}");
        let equal_flat = count((0.0, 0.0), 0.0);
        let equal_tipped = count((80.0, 0.0), 0.0);
        assert_eq!(
            equal_flat, equal_tipped,
            "with size_from_tilt off, tilt changes nothing"
        );
    }

    #[test]
    fn tilt_steers_the_ellipse_and_aspect_flattens_it() {
        let preview = |angle: f32| {
            let (_, engine) = world();
            let brush = Brush {
                shape: TipShape::Ellipse,
                aspect: 0.25,
                angle,
                size: 20.0,
                min_size: 20.0,
                size_from_pressure: 0.0,
                ..pencil()
            };
            engine.tip_preview(&brush, 64).expect("preview")
        };
        let flat = preview(0.0);
        let b = alpha_bounds(&flat, 64);
        assert!(b.w > b.h * 2, "a flat ellipse is wide: {b:?}");
        let turned = preview(90.0);
        let b = alpha_bounds(&turned, 64);
        assert!(b.h > b.w * 2, "a turned ellipse is tall: {b:?}");

        // A tipped stylus turns the ellipse with the tilt direction when size_from_tilt is on.
        let (mut store, mut engine) = world();
        let brush = Brush {
            shape: TipShape::Ellipse,
            aspect: 0.25,
            angle: 0.0,
            size: 20.0,
            min_size: 20.0,
            size_from_pressure: 0.0,
            size_from_tilt: 1.0,
            ..pencil()
        };
        let id = engine
            .begin(
                &mut store,
                target(),
                &brush,
                Color::BLACK,
                &Sample {
                    tilt_x: 0.0,
                    tilt_y: 80.0,
                    ..Sample::mouse(32.0, 32.0, 0.0)
                },
            )
            .expect("begin");
        let op = engine.finish(&mut store, id).expect("finish");
        let mut pixels = vec![0u8; 64 * 64 * 4];
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(Size::new(64, 64).as_rect(), &mut pixels)
            .expect("read");
        let b = alpha_bounds(&pixels, 64);
        assert!(b.h > b.w, "tilt along y turns the ellipse upright: {b:?}");
        revert(&mut store, &op);
    }

    #[test]
    fn the_stabiliser_steadies_a_shaky_hand() {
        let draw = |stabiliser: f32| {
            let (mut store, mut engine) = world();
            let brush = Brush {
                stabiliser,
                spacing: 0.2,
                ..pencil()
            };
            let id = engine
                .begin(
                    &mut store,
                    target(),
                    &brush,
                    Color::BLACK,
                    &Sample::mouse(8.0, 32.0, 0.0),
                )
                .expect("begin");
            for i in 1..=24 {
                let y = if i % 2 == 0 { 24.0 } else { 40.0 };
                engine
                    .extend(
                        &mut store,
                        id,
                        &Sample::mouse(8.0 + i as f32 * 2.0, y, i as f64 * 8.0),
                    )
                    .expect("extend");
            }
            engine.finish(&mut store, id).expect("finish");
            let raster = store.canvas(DrawingId(1), Channel::Pencil).expect("canvas");
            let mut n = 0;
            for y in 0..64 {
                let mut px = vec![0u8; 4];
                raster
                    .read_rect(Rect::new(40, y, 1, 1), &mut px)
                    .expect("read");
                if px[3] > 0 {
                    n += 1;
                }
            }
            n
        };
        let shaky = draw(0.0);
        let steady = draw(0.95);
        assert!(
            steady < shaky,
            "the lazy rope shortens the vertical wobble: {steady} < {shaky}"
        );
    }

    #[test]
    fn jitter_changes_the_tip_size() {
        let (_, engine) = world();
        let steady = Brush {
            jitter: 0.0,
            ..pencil()
        };
        let jittery = Brush {
            jitter: 1.0,
            ..pencil()
        };
        let a = engine.tip_preview(&steady, 64).expect("preview");
        let b = engine.tip_preview(&jittery, 64).expect("preview");
        assert_ne!(a, b, "jitter changes what one stamp lays down");
    }

    #[test]
    fn scatter_widens_the_stamp_track() {
        let bounds = |scatter: f32| {
            let (mut store, mut engine) = world();
            let brush = Brush {
                scatter,
                spacing: 0.5,
                ..pencil()
            };
            let id = engine
                .begin(
                    &mut store,
                    target(),
                    &brush,
                    Color::BLACK,
                    &Sample::mouse(10.0, 32.0, 0.0),
                )
                .expect("begin");
            engine
                .extend(&mut store, id, &Sample::mouse(50.0, 32.0, 16.0))
                .expect("extend");
            let op = engine.finish(&mut store, id).expect("finish");
            let Op::RasterPatch(patch) = &op else {
                panic!("a stroke returns a patch")
            };
            let rect = patch.rects.first().copied().expect("a changed rect");
            revert(&mut store, &op);
            rect
        };
        let tight = bounds(0.0);
        let wild = bounds(0.9);
        assert!(
            wild.h > tight.h + 4,
            "scatter throws stamps off the line: {wild:?} vs {tight:?}"
        );
    }

    #[test]
    fn grain_breaks_the_tip_and_texture_changes_the_pattern() {
        let sample = |grain: f32, texture: Option<TextureId>| {
            let (mut store, mut engine) = world();
            let brush = Brush {
                size: 20.0,
                min_size: 20.0,
                hardness: 1.0,
                opacity: 1.0,
                flow: 1.0,
                grain,
                texture,
                ..pencil()
            };
            let id = engine
                .begin(
                    &mut store,
                    target(),
                    &brush,
                    Color::BLACK,
                    &Sample::mouse(32.0, 32.0, 0.0),
                )
                .expect("begin");
            engine.finish(&mut store, id).expect("finish");
            let mut pixels = vec![0u8; 64 * 64 * 4];
            store
                .canvas(DrawingId(1), Channel::Pencil)
                .expect("canvas")
                .read_rect(Size::new(64, 64).as_rect(), &mut pixels)
                .expect("read");
            assert_eq!(pixels.len(), 64 * 64 * 4);
            pixels
        };
        let smooth = sample(0.0, None);
        let grainy = sample(0.8, None);
        let opaque = smooth.chunks_exact(4).filter(|p| p[3] > 0).count();
        assert!(opaque > 0);
        let faint = grainy.chunks_exact(4).filter(|p| p[3] < 200).count();
        assert!(
            faint > opaque / 10,
            "grain breaks up the stamp's opacity: {faint} faint of {opaque}"
        );
        let textured = sample(0.8, Some(TextureId(7)));
        assert_ne!(grainy, textured, "the texture id changes the grain");
        assert_ne!(textured, sample(0.8, Some(TextureId(8))));
    }

    #[test]
    fn flow_controls_how_much_pigment_one_stamp_lays_down() {
        let alpha_at = |flow: f32| {
            let (mut store, mut engine) = world();
            let brush = Brush {
                size: 20.0,
                min_size: 20.0,
                hardness: 1.0,
                opacity: 1.0,
                flow,
                ..pencil()
            };
            let id = engine
                .begin(
                    &mut store,
                    target(),
                    &brush,
                    Color::BLACK,
                    &Sample::mouse(32.0, 32.0, 0.0),
                )
                .expect("begin");
            engine.finish(&mut store, id).expect("finish");
            let mut px = vec![0u8; 4];
            store
                .canvas(DrawingId(1), Channel::Pencil)
                .expect("canvas")
                .read_rect(Rect::new(32, 32, 1, 1), &mut px)
                .expect("read");
            px[3]
        };
        assert!(alpha_at(1.0) > alpha_at(0.25));
    }

    #[test]
    fn two_strokes_at_once_and_unknown_strokes_are_refused() {
        let (mut store, mut engine) = world();
        let id = engine
            .begin(
                &mut store,
                target(),
                &pencil(),
                Color::BLACK,
                &Sample::mouse(5.0, 5.0, 0.0),
            )
            .expect("begin");
        assert!(engine
            .begin(
                &mut store,
                target(),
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

    #[test]
    fn a_pencil_stroke_at_1080p_patches_its_bounds_not_the_canvas() {
        let (mut store, mut engine) = world_1080p();
        let brush = Brush {
            size: 6.0,
            min_size: 6.0,
            size_from_pressure: 0.0,
            spacing: 0.25,
            ..pencil()
        };
        let id = engine
            .begin(
                &mut store,
                target(),
                &brush,
                Color::BLACK,
                &Sample::mouse(100.0, 100.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, id, &Sample::mouse(300.0, 100.0, 16.0))
            .expect("extend");
        let op = engine.finish(&mut store, id).expect("finish");
        let Op::RasterPatch(patch) = &op else {
            panic!("a stroke returns a patch")
        };
        assert_eq!(patch.rects.len(), 1, "one tight rectangle");
        let rect = patch.rects[0];
        assert!(
            rect.w >= 200 && rect.w < 220,
            "width is the stroke: {rect:?}"
        );
        assert!(rect.h <= 8, "height is the pencil: {rect:?}");
        assert!(
            op.memory_bytes() < 16 * 1024,
            "the undo step is kilobytes, not eight megabytes: {}",
            op.memory_bytes()
        );
        revert(&mut store, &op);
        assert!(store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .is_blank());
    }

    #[test]
    fn a_stroke_on_a_mostly_empty_1080p_drawing_allocates_one_tile() {
        let (mut store, mut engine) = world_1080p();
        let empty = store.memory_bytes();
        let id = engine
            .begin(
                &mut store,
                target(),
                &Brush {
                    size: 6.0,
                    min_size: 6.0,
                    size_from_pressure: 0.0,
                    ..pencil()
                },
                Color::BLACK,
                &Sample::mouse(50.0, 50.0, 0.0),
            )
            .expect("begin");
        engine.finish(&mut store, id).expect("finish");
        let used = store.memory_bytes() - empty;
        assert!(
            used <= TILE_BYTES + 4096,
            "one small mark costs one 256x256 tile, got {used} bytes"
        );
    }

    #[test]
    fn two_hundred_strokes_on_1080p_stay_inside_the_memory_budget() {
        let (mut store, mut engine) = world_1080p();
        let brush = Brush {
            size: 6.0,
            min_size: 6.0,
            size_from_pressure: 0.0,
            spacing: 0.5,
            ..pencil()
        };
        let mut ops = Vec::new();
        for i in 0..200u32 {
            let col = i % 8;
            let row = i / 8 % 5;
            let round = i / 40;
            let x = 20.0 + col as f32 * 236.0 + round as f32 * 9.0;
            let y = 20.0 + row as f32 * 208.0;
            let id = engine
                .begin(
                    &mut store,
                    target(),
                    &brush,
                    Color::BLACK,
                    &Sample::mouse(x, y, 0.0),
                )
                .expect("begin");
            engine
                .extend(&mut store, id, &Sample::mouse(x + 150.0, y + 150.0, 16.0))
                .expect("extend");
            ops.push(engine.finish(&mut store, id).expect("finish"));
        }
        let raster_bytes = store.memory_bytes();
        let undo_bytes: usize = ops.iter().map(Op::memory_bytes).sum();
        assert!(
            raster_bytes + undo_bytes < 300 * 1024 * 1024,
            "rasters {raster_bytes} + undo {undo_bytes} must stay under 300 MB"
        );
        // Every stroke round-trips its own patch.
        for op in ops.iter().rev() {
            revert(&mut store, op);
        }
        assert!(store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .is_blank());
    }
}
