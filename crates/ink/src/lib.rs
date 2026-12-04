//! Ink and paint: filling regions of a drawing, keeping a colour model, and recolouring.
//!
//! The fill is the heart of cel painting. It reads the channel, treats pixels with enough alpha as
//! line art, closes gaps in that line, and floods the region under the pointer.
//!
//! The gap closer follows the contour of the line rather than dilating the mask: the line art is
//! thinned to a skeleton, the ends of every stroke are found, and two ends that face each other
//! across a narrow gap are bridged with one pixel. A one-pixel line keeps its weight, a narrow
//! region between two lines stays fillable, and the bridge itself is painted by the fill so no
//! hairline of paper is left showing through the flat.
//!
//! Cleanup, grain and recolour read and write a raster's dirty region rather than the whole field.
//! A tiled canvas allocates nothing for paper that was never drawn, so those passes take the union
//! of the rectangles written to the raster (falling back to the whole canvas if a caller has taken
//! them) and never carry empty tiles into a buffer.
//!
//! With [`FillOpts::sample_all_channels`] (the default) the drawing is read as one picture: the
//! ink of one channel stops a flat painted on another. Two colour models are kept: a fill's
//! tolerance stays a per-channel difference in premultiplied RGBA, because that is what a paint
//! bucket means, while recolouring compares CIELAB ΔE, because replacing a palette colour is a
//! judgement about what the eye calls the same colour.
//!
//! # Contract extensions this crate is ready for
//!
//! The frozen [`FillOpts`] has no field for a gradient or texture fill, and [`Ink`] has no method
//! that paints a run of drawings or takes a recolour tolerance. The working implementations are
//! [`Painter::fill_styled`], [`Painter::fill_run`] and [`Painter::recolour_near`]; the signatures
//! they need in `crates/pegbar-core` are written up in `docs/PROPOSALS.md`. A palette per plane
//! needs a model field, so it is proposed there and not implemented here.

#![warn(missing_docs)]

mod colour;
mod fill;
mod gap;
mod grain;
mod lines;

use serde::{Deserialize, Serialize};

use pegbar_core::prelude::*;

/// Alpha at or above this counts as line art for a fill.
pub(crate) const LINE_ALPHA: u8 = 96;

/// The perceptual distance, in CIE76 ΔE, that [`Ink::recolour`] treats as the same colour.
const DEFAULT_RECOLOUR_TOLERANCE: f32 = 8.0;

/// Fills, palettes and recolouring.
#[derive(Clone, Copy, Debug, Default)]
pub struct Painter;

impl Painter {
    /// A painter.
    pub fn new() -> Self {
        Painter
    }

    /// Flood a region with a gradient or a texture.
    ///
    /// This is [`Ink::fill`] with the styles the contract cannot carry yet, as proposed in
    /// `docs/PROPOSALS.md`: the region is found exactly as the solid fill finds it, and only the
    /// colour laid down varies across it.
    pub fn fill_styled(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        at: Point,
        color: Color,
        opts: &FillOpts,
        style: FillStyle,
    ) -> Result<Op> {
        fill::fill(rasters, target, at, color, opts, &style)
    }

    /// Replace every colour within `tolerance` ΔE of `from` with `to`.
    ///
    /// [`Ink::recolour`] calls this with a fixed tolerance to keep the frozen signature; the
    /// contract extension proposed in `docs/PROPOSALS.md` exposes the tolerance itself.
    pub fn recolour_near(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        from: Color,
        to: Color,
        tolerance: f32,
        scope: RecolourScope,
    ) -> Result<Op> {
        colour::recolour(film, rasters, from, to, tolerance, scope)
    }

    /// Fill the same point on every drawing exposed on a plane over a run of frames.
    ///
    /// This is painting on twos, or any other hold: the artist clicks once inside the shape and
    /// every distinct drawing the run shows gets the fill, so a flat painted at frame 3 is not
    /// missing from frame 4 because the drawing changes there. Drawings in the run that have no
    /// raster in the channel are skipped.
    pub fn fill_run(
        &mut self,
        film: &Film,
        rasters: &mut dyn RasterStore,
        run: &FillRun,
        at: Point,
        color: Color,
        opts: &FillOpts,
    ) -> Result<Op> {
        let plane = film
            .plane(run.scene, run.plane)
            .ok_or(PegbarError::NoSuchPlane(run.plane))?;
        let end = run.frame.saturating_add(run.frames.max(1));
        let mut drawings: Vec<DrawingId> = Vec::new();
        for exposure in &plane.exposures {
            if exposure.end() <= run.frame || exposure.start >= end {
                continue;
            }
            if let Some(drawing) = exposure.drawing {
                if !drawings.contains(&drawing) {
                    drawings.push(drawing);
                }
            }
        }
        let mut painted = 0;
        let mut first_error = None;
        let mut ops = Vec::new();
        for drawing in drawings {
            if !rasters.contains(drawing, run.channel) {
                continue;
            }
            // Hand-drawn drawings in a run differ: the seed may land on a line in one of them and
            // inside the shape in the next. Paint the ones it fits and keep the rest of the run.
            match fill::fill(
                rasters,
                RasterTarget {
                    drawing,
                    channel: run.channel,
                },
                at,
                color,
                opts,
                &FillStyle::Solid,
            ) {
                Ok(op) => {
                    painted += 1;
                    if let Op::RasterPatch(patch) = &op {
                        if !patch.is_empty() {
                            ops.push(op);
                        }
                    }
                }
                Err(error) => {
                    first_error.get_or_insert(error);
                }
            }
        }
        if painted == 0 {
            return Err(first_error.unwrap_or_else(|| {
                PegbarError::invalid("there is no drawing with that channel over the run")
            }));
        }
        Ok(Op::Compound(ops))
    }
}

/// A run of frames on one plane to paint.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FillRun {
    /// The scene.
    pub scene: SceneId,
    /// The plane whose exposure sheet defines the run.
    pub plane: PlaneId,
    /// The first frame of the run.
    pub frame: u32,
    /// How many frames the run covers.
    pub frames: u32,
    /// The channel to paint.
    pub channel: Channel,
}

/// How a fill's colour varies across the region it fills.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum FillStyle {
    /// One colour across the whole region.
    #[default]
    Solid,
    /// A linear gradient from the seed point.
    Gradient {
        /// The colour at the far end of the gradient.
        to: Color,
        /// Direction in radians; 0 runs left to right.
        angle: f32,
        /// Distance in pixels over which the gradient reaches `to`.
        extent: f32,
    },
    /// A paper texture multiplied over the fill.
    Texture {
        /// The texture. `TextureId(0)` is the default paper.
        texture: TextureId,
        /// How strongly the texture darkens the fill, 0 to 1.
        strength: f32,
    },
}

/// The colour a fill lays down at one pixel of its region.
///
/// This is a free function rather than a method so the style type can move to the contract without
/// taking the drawing code with it.
pub(crate) fn fill_colour(
    style: FillStyle,
    base: Color,
    x: u32,
    y: u32,
    origin: (f32, f32),
) -> Color {
    match style {
        FillStyle::Solid => base,
        FillStyle::Gradient { to, angle, extent } => {
            let dx = x as f32 + 0.5 - origin.0;
            let dy = y as f32 + 0.5 - origin.1;
            let angle = if angle.is_finite() { angle } else { 0.0 };
            let span = if extent.is_finite() {
                extent.max(1.0)
            } else {
                1.0
            };
            let t = ((dx * angle.cos() + dy * angle.sin()) / span).clamp(0.0, 1.0);
            lerp_colour(base, to, t)
        }
        FillStyle::Texture { texture, strength } => {
            let factor = grain::grain_multiplier(x, y, texture, strength);
            let channel = |value: u8| (f32::from(value) * factor).round().clamp(0.0, 255.0) as u8;
            Color::rgba(channel(base.r), channel(base.g), channel(base.b), base.a)
        }
    }
}

/// Blend two colours in straight sRGB.
fn lerp_colour(from: Color, to: Color, t: f32) -> Color {
    let blend = |a: u8, b: u8| {
        (f32::from(a) * (1.0 - t) + f32::from(b) * t)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    Color::rgba(
        blend(from.r, to.r),
        blend(from.g, to.g),
        blend(from.b, to.b),
        blend(from.a, to.a),
    )
}

/// The whole raster, for the flood fill, which may cross the canvas.
fn read_all(raster: &dyn Raster) -> Result<Vec<u8>> {
    let mut out = vec![0u8; raster.size().area() as usize * 4];
    raster.read_rect(raster.size().as_rect(), &mut out)?;
    Ok(out)
}

/// Read one rectangle of a raster.
pub(crate) fn read_rect(raster: &dyn Raster, rect: Rect) -> Result<Vec<u8>> {
    let mut out = vec![0u8; rect.area() as usize * 4];
    raster.read_rect(rect, &mut out)?;
    Ok(out)
}

/// The region of a raster that can hold pigment: everything written to it.
///
/// A tiled canvas allocates nothing for a region that was never drawn, so a pass that walked the
/// whole field would carry every empty tile. The dirty rectangles are the record of what was
/// written; when a caller has taken them, fall back to the whole canvas rather than miss pigment.
pub(crate) fn content_rect(raster: &dyn Raster) -> Option<Rect> {
    let size = raster.size();
    let mut union: Option<Rect> = None;
    for rect in raster.dirty() {
        let Some(rect) = rect.clamp_to(size) else {
            continue;
        };
        union = Some(union.map_or(rect, |union| union.union(rect)));
    }
    match union {
        Some(rect) => Some(rect),
        None if !raster.is_blank() => Some(size.as_rect()),
        None => None,
    }
}

/// `rect` grown by `margin` pixels on every side and clamped to the canvas.
pub(crate) fn grow(rect: Rect, margin: u32, size: Size) -> Rect {
    let margin = margin as i32;
    let x = (rect.x - margin).max(0);
    let y = (rect.y - margin).max(0);
    let right = (rect.right() + margin).min(size.w as i32);
    let bottom = (rect.bottom() + margin).min(size.h as i32);
    Rect::new(x, y, (right - x).max(0) as u32, (bottom - y).max(0) as u32)
}

/// How far a pixel is from the seed colour, as the largest channel difference.
pub(crate) fn distance(px: &[u8], seed: &[u8]) -> u8 {
    let d = |a: u8, b: u8| a.abs_diff(b);
    d(px[0], seed[0])
        .max(d(px[1], seed[1]))
        .max(d(px[2], seed[2]))
        .max(d(px[3], seed[3]))
}

/// True where the pixels are line art.
pub(crate) fn line_mask(data: &[u8], size: Size) -> Vec<bool> {
    let mut mask = vec![false; size.area() as usize];
    for (flag, px) in mask.iter_mut().zip(data.chunks_exact(4)) {
        *flag = px[3] >= LINE_ALPHA;
    }
    mask
}

/// The rectangle that covers every changed pixel of a `w` by `h` buffer, or `None` when nothing
/// changed.
fn changed_bounds(before: &[u8], after: &[u8], w: u32, h: u32) -> Option<Rect> {
    let mut min_x = u32::MAX;
    let mut min_y = u32::MAX;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    for y in 0..h {
        for x in 0..w {
            let i = (y as usize * w as usize + x as usize) * 4;
            if before[i..i + 4] != after[i..i + 4] {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    (min_x <= max_x).then(|| {
        Rect::new(
            min_x as i32,
            min_y as i32,
            max_x - min_x + 1,
            max_y - min_y + 1,
        )
    })
}

/// Copy one rectangle out of a buffer `row_width` pixels wide.
fn rect_bytes(data: &[u8], row_width: u32, rect: Rect) -> Vec<u8> {
    let mut out = vec![0u8; rect.area() as usize * 4];
    let row = rect.w as usize * 4;
    for y in 0..rect.h as usize {
        let from = ((rect.y as usize + y) * row_width as usize + rect.x as usize) * 4;
        out[y * row..(y + 1) * row].copy_from_slice(&data[from..from + row]);
    }
    out
}

/// Write the changed pixels of one rectangle and return the op that reverts them.
pub(crate) fn commit(
    rasters: &mut dyn RasterStore,
    target: RasterTarget,
    rect: Rect,
    before: &[u8],
    after: &[u8],
) -> Result<Op> {
    let mut patch = RasterPatch::new(target.drawing, target.channel);
    if let Some(changed) = changed_bounds(before, after, rect.w, rect.h) {
        let absolute = Rect::new(rect.x + changed.x, rect.y + changed.y, changed.w, changed.h);
        let before_rect = rect_bytes(before, rect.w, changed);
        let after_rect = rect_bytes(after, rect.w, changed);
        let raster = rasters
            .raster_mut(target.drawing, target.channel)
            .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
        raster.write_rect(absolute, &after_rect)?;
        patch.push(absolute, &before_rect, &after_rect)?;
    }
    Ok(Op::RasterPatch(patch))
}

impl Ink for Painter {
    fn fill(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        at: Point,
        color: Color,
        opts: &FillOpts,
    ) -> Result<Op> {
        fill::fill(rasters, target, at, color, opts, &FillStyle::Solid)
    }

    fn recolour(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        from: Color,
        to: Color,
        scope: RecolourScope,
    ) -> Result<Op> {
        colour::recolour(film, rasters, from, to, DEFAULT_RECOLOUR_TOLERANCE, scope)
    }

    fn clean_lines(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        opts: &CleanOpts,
    ) -> Result<Op> {
        let (rect, before) = {
            let raster = rasters
                .raster(target.drawing, target.channel)
                .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
            let Some(content) = content_rect(raster) else {
                return Ok(Op::RasterPatch(RasterPatch::new(
                    target.drawing,
                    target.channel,
                )));
            };
            // The smoothing and dilation kernels reach a few pixels past the pigment; read that
            // margin so the pass sees what it needs and writes back only what changed.
            let reach = lines::kernel_reach(opts);
            let rect = grow(content, reach.saturating_mul(2), raster.size());
            let before = read_rect(raster, rect)?;
            (rect, before)
        };
        let after = lines::cleaned(&before, Size::new(rect.w, rect.h), opts);
        commit(rasters, target, rect, &before, &after)
    }

    fn apply_grain(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        texture: TextureId,
        strength: f32,
    ) -> Result<Op> {
        let (rect, before) = {
            let raster = rasters
                .raster(target.drawing, target.channel)
                .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
            let Some(content) = content_rect(raster) else {
                return Ok(Op::RasterPatch(RasterPatch::new(
                    target.drawing,
                    target.channel,
                )));
            };
            let before = read_rect(raster, content)?;
            (content, before)
        };
        let after = grain::grained(&before, Size::new(rect.w, rect.h), texture, strength);
        commit(rasters, target, rect, &before, &after)
    }

    fn set_palette(&mut self, film: &mut Film, palette: Palette) -> Result<Op> {
        let before = film.palette.clone();
        film.palette = palette.clone();
        Ok(Op::Palette {
            before,
            after: palette,
        })
    }

    fn add_swatch(&mut self, film: &mut Film, name: String, color: Color) -> Result<Op> {
        let before = film.palette.clone();
        film.palette.swatches.push(Swatch { name, color });
        Ok(Op::Palette {
            before,
            after: film.palette.clone(),
        })
    }

    fn remove_swatch(&mut self, film: &mut Film, index: usize) -> Result<Op> {
        if index >= film.palette.swatches.len() {
            return Err(PegbarError::invalid(format!(
                "the palette has {} swatches, so there is no swatch {index}",
                film.palette.swatches.len()
            )));
        }
        let before = film.palette.clone();
        film.palette.swatches.remove(index);
        Ok(Op::Palette {
            before,
            after: film.palette.clone(),
        })
    }

    fn pick(&self, rasters: &dyn RasterStore, drawing: DrawingId, at: Point) -> Result<Color> {
        // The compositor lays paint down first, ink over it and pencil over both, so the colour
        // under the pointer is the topmost channel with pigment.
        for channel in [Channel::Pencil, Channel::Ink, Channel::Paint] {
            let Some(raster) = rasters.raster(drawing, channel) else {
                continue;
            };
            let size = raster.size();
            let x = at.x.floor() as i32;
            let y = at.y.floor() as i32;
            if x < 0 || y < 0 || x >= size.w as i32 || y >= size.h as i32 {
                continue;
            }
            let mut px = [0u8; 4];
            raster.read_rect(Rect::new(x, y, 1, 1), &mut px)?;
            if px[3] == 0 {
                continue;
            }
            return Ok(colour::straight(&px));
        }
        Ok(Color::TRANSPARENT)
    }
}

/// A painter.
pub fn painter() -> Painter {
    Painter
}

#[cfg(test)]
mod tests {
    use super::*;
    use pegbar_core::testing::FlatStore;

    const DRAWING: DrawingId = DrawingId(1);

    /// A drawing with a black square outline from (10,10) to (30,30), 2 pixels thick.
    fn outlined_square(store: &mut FlatStore) {
        store
            .create(DRAWING, Channel::Ink, Size::new(48, 48))
            .expect("create");
        let canvas = store.raster_of_mut(DRAWING, Channel::Ink).expect("canvas");
        let mut pixels = vec![0u8; 48 * 48 * 4];
        for y in 0..48usize {
            for x in 0..48usize {
                let in_square = (10..30).contains(&x) && (10..30).contains(&y);
                let in_hollow = (12..28).contains(&x) && (12..28).contains(&y);
                let on_edge = in_square && !in_hollow;
                if on_edge {
                    let i = (y * 48 + x) * 4;
                    pixels[i..i + 4].copy_from_slice(&[0, 0, 0, 255]);
                }
            }
        }
        canvas
            .write_rect(Size::new(48, 48).as_rect(), &pixels)
            .expect("write");
    }

    /// A one-pixel line art square from (6,6) to (12,12) with one pixel missing from the left wall
    /// at (6,8). The interior is four by four, so any closing that thickens the line by two pixels
    /// would leave nothing to fill.
    fn thin_square(store: &mut FlatStore) {
        store
            .create(DRAWING, Channel::Ink, Size::new(24, 24))
            .expect("create");
        let canvas = store.raster_of_mut(DRAWING, Channel::Ink).expect("canvas");
        let mut pixels = vec![0u8; 24 * 24 * 4];
        for y in 6..12usize {
            for x in 6..12usize {
                let on_edge = x == 6 || x == 11 || y == 6 || y == 11;
                if on_edge && !(x == 6 && y == 8) {
                    let i = (y * 24 + x) * 4;
                    pixels[i..i + 4].copy_from_slice(&[0, 0, 0, 255]);
                }
            }
        }
        canvas
            .write_rect(Size::new(24, 24).as_rect(), &pixels)
            .expect("write");
    }

    fn alpha_at(store: &FlatStore, x: u32, y: u32) -> u8 {
        store
            .raster_of(DRAWING, Channel::Ink)
            .expect("canvas")
            .pixels()[(y as usize * 48 + x as usize) * 4 + 3]
    }

    fn alpha_in(store: &FlatStore, channel: Channel, x: u32, y: u32, width: u32) -> u8 {
        store.raster_of(DRAWING, channel).expect("canvas").pixels()
            [(y as usize * width as usize + x as usize) * 4 + 3]
    }

    fn pixel_at(store: &FlatStore, x: u32, y: u32) -> [u8; 4] {
        let data = store
            .raster_of(DRAWING, Channel::Ink)
            .expect("canvas")
            .pixels();
        let i = (y as usize * 48 + x as usize) * 4;
        [data[i], data[i + 1], data[i + 2], data[i + 3]]
    }

    fn revert(store: &mut FlatStore, op: &Op) {
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(48, 48, 96.0), 12);
        let mut comp = pegbar_core::testing::NoCompositor;
        let mut sound = pegbar_core::testing::NoSound;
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

    #[test]
    fn a_fill_stays_inside_the_line() {
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Ink,
        };
        let op = painter
            .fill(
                &mut store,
                target,
                Point::new(20.0, 20.0),
                Color::rgb(255, 0, 0),
                &FillOpts::default(),
            )
            .expect("fill");
        assert_eq!(pixel_at(&store, 20, 20), [255, 0, 0, 255], "inside is red");
        assert_eq!(alpha_at(&store, 5, 5), 0, "outside is untouched");
        assert_eq!(
            pixel_at(&store, 10, 10),
            [0, 0, 0, 255],
            "the line is untouched"
        );
        assert!(matches!(&op, Op::RasterPatch(p) if !p.is_empty()));
    }

    #[test]
    fn a_fill_can_be_undone() {
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Ink,
        };
        let op = painter
            .fill(
                &mut store,
                target,
                Point::new(20.0, 20.0),
                Color::rgb(0, 255, 0),
                &FillOpts::default(),
            )
            .expect("fill");
        revert(&mut store, &op);
        assert_eq!(alpha_at(&store, 20, 20), 0);
    }

    #[test]
    fn filling_on_a_line_or_outside_the_drawing_is_refused() {
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Ink,
        };
        assert!(painter
            .fill(
                &mut store,
                target,
                Point::new(10.0, 10.0),
                Color::WHITE,
                &FillOpts::default()
            )
            .is_err());
        assert!(painter
            .fill(
                &mut store,
                target,
                Point::new(-4.0, 4.0),
                Color::WHITE,
                &FillOpts::default()
            )
            .is_err());
    }

    #[test]
    fn gap_closing_fills_through_a_gap_in_the_line() {
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        // Knock a two-pixel gap in the right-hand edge.
        let canvas = store.raster_of_mut(DRAWING, Channel::Ink).expect("canvas");
        let gap = vec![0u8; 2 * 2 * 4];
        canvas
            .write_rect(Rect::new(28, 19, 2, 2), &gap)
            .expect("write");
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Ink,
        };
        // Without gap closing the fill leaks out of the square.
        painter
            .fill(
                &mut store,
                target,
                Point::new(20.0, 20.0),
                Color::rgb(255, 0, 0),
                &FillOpts {
                    gap_close: 0,
                    ..FillOpts::default()
                },
            )
            .expect("fill");
        assert_eq!(alpha_at(&store, 40, 20), 255, "it leaked through the gap");

        // With gap closing it stays in.
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        let canvas = store.raster_of_mut(DRAWING, Channel::Ink).expect("canvas");
        canvas
            .write_rect(Rect::new(28, 19, 2, 2), &gap)
            .expect("write");
        painter
            .fill(
                &mut store,
                target,
                Point::new(20.0, 20.0),
                Color::rgb(255, 0, 0),
                &FillOpts {
                    gap_close: 2,
                    ..FillOpts::default()
                },
            )
            .expect("fill");
        assert_eq!(alpha_at(&store, 40, 20), 0, "the gap was closed");
        assert_eq!(pixel_at(&store, 20, 20), [255, 0, 0, 255]);
    }

    #[test]
    fn a_one_pixel_gap_in_a_one_pixel_line_does_not_leak_and_does_not_eat_the_shape() {
        let mut store = FlatStore::new();
        thin_square(&mut store);
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Ink,
        };
        painter
            .fill(
                &mut store,
                target,
                Point::new(8.0, 8.0),
                Color::rgb(255, 0, 0),
                &FillOpts {
                    gap_close: 2,
                    ..FillOpts::default()
                },
            )
            .expect("the thin shape survived the gap close");

        for y in 7..11 {
            for x in 7..11 {
                assert_eq!(
                    alpha_in(&store, Channel::Ink, x, y, 24),
                    255,
                    "interior pixel ({x},{y}) was eaten"
                );
            }
        }
        assert_eq!(
            alpha_in(&store, Channel::Ink, 5, 8, 24),
            0,
            "the fill leaked through the one-pixel gap"
        );
        assert_eq!(
            alpha_in(&store, Channel::Ink, 6, 8, 24),
            255,
            "the gap was left as a hairline instead of being plugged"
        );
        assert_eq!(
            alpha_in(&store, Channel::Ink, 6, 6, 24),
            255,
            "the line itself was eaten"
        );
    }

    #[test]
    fn sampling_all_channels_keeps_a_flat_inside_an_ink_line() {
        let size = Size::new(24, 24);
        let mut store = FlatStore::new();
        thin_square(&mut store);
        store.create(DRAWING, Channel::Paint, size).expect("paint");
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Paint,
        };
        painter
            .fill(
                &mut store,
                target,
                Point::new(8.0, 8.0),
                Color::rgb(90, 160, 60),
                &FillOpts::default(),
            )
            .expect("fill");
        assert_eq!(
            alpha_in(&store, Channel::Paint, 8, 8, 24),
            255,
            "the flat did not land inside the ink"
        );
        assert_eq!(
            alpha_in(&store, Channel::Paint, 2, 2, 24),
            0,
            "the flat leaked past the ink line"
        );
    }

    #[test]
    fn a_fill_that_ignores_other_channels_leaks() {
        let size = Size::new(24, 24);
        let mut store = FlatStore::new();
        thin_square(&mut store);
        store.create(DRAWING, Channel::Paint, size).expect("paint");
        let mut painter = Painter::new();
        painter
            .fill(
                &mut store,
                RasterTarget {
                    drawing: DRAWING,
                    channel: Channel::Paint,
                },
                Point::new(8.0, 8.0),
                Color::rgb(90, 160, 60),
                &FillOpts {
                    sample_all_channels: false,
                    ..FillOpts::default()
                },
            )
            .expect("fill");
        assert_eq!(
            alpha_in(&store, Channel::Paint, 2, 2, 24),
            255,
            "the paint channel alone had nothing to stop the flood"
        );
    }

    #[test]
    fn a_non_contiguous_fill_takes_every_matching_region() {
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Ink,
        };
        painter
            .fill(
                &mut store,
                target,
                Point::new(20.0, 20.0),
                Color::rgb(0, 0, 255),
                &FillOpts {
                    contiguous: false,
                    ..FillOpts::default()
                },
            )
            .expect("fill");
        assert_eq!(pixel_at(&store, 20, 20)[2], 255);
        assert_eq!(pixel_at(&store, 5, 5)[2], 255, "the outside matched too");
    }

    #[test]
    fn a_feathered_fill_fades_inwards_and_leaks_nothing() {
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        let mut painter = Painter::new();
        painter
            .fill(
                &mut store,
                RasterTarget {
                    drawing: DRAWING,
                    channel: Channel::Ink,
                },
                Point::new(20.0, 20.0),
                Color::rgb(255, 0, 0),
                &FillOpts {
                    feather: 3.0,
                    ..FillOpts::default()
                },
            )
            .expect("fill");
        assert_eq!(alpha_at(&store, 20, 20), 255, "the middle is solid");
        let edge = alpha_at(&store, 12, 12);
        assert!(edge > 0 && edge < 255, "the edge is {edge}, not feathered");
        assert_eq!(alpha_at(&store, 5, 5), 0, "feather painted outside");
    }

    #[test]
    fn a_gradient_fill_varies_across_the_region() {
        let size = Size::new(48, 12);
        let mut store = FlatStore::new();
        store.create(DRAWING, Channel::Paint, size).expect("create");
        let mut painter = Painter::new();
        painter
            .fill_styled(
                &mut store,
                RasterTarget {
                    drawing: DRAWING,
                    channel: Channel::Paint,
                },
                Point::new(10.0, 6.0),
                Color::WHITE,
                &FillOpts::default(),
                FillStyle::Gradient {
                    to: Color::BLACK,
                    angle: 0.0,
                    extent: 10.0,
                },
            )
            .expect("fill");
        let red_at = |x: u32| {
            store
                .raster_of(DRAWING, Channel::Paint)
                .expect("canvas")
                .pixels()[(6 * 48 + x as usize) * 4] as u32
        };
        assert_eq!(red_at(10), 255, "the seed is the start colour");
        assert_eq!(red_at(20), 0, "one extent away is the end colour");
        assert!(red_at(15) > red_at(16), "the gradient is not monotonic");
        assert_eq!(red_at(40), 0, "the gradient clamps at the end colour");
    }

    #[test]
    fn a_texture_fill_keeps_the_base_colour_and_adds_tooth() {
        let size = Size::new(32, 32);
        let mut store = FlatStore::new();
        store.create(DRAWING, Channel::Paint, size).expect("create");
        let mut painter = Painter::new();
        painter
            .fill_styled(
                &mut store,
                RasterTarget {
                    drawing: DRAWING,
                    channel: Channel::Paint,
                },
                Point::new(16.0, 16.0),
                Color::rgb(200, 200, 200),
                &FillOpts::default(),
                FillStyle::Texture {
                    texture: TextureId(3),
                    strength: 0.6,
                },
            )
            .expect("fill");
        let pixels = store
            .raster_of(DRAWING, Channel::Paint)
            .expect("canvas")
            .pixels();
        let mut distinct = std::collections::BTreeSet::new();
        for px in pixels.chunks_exact(4) {
            assert!(px[0] <= 200, "a texture fill lightened the colour");
            distinct.insert(px[0]);
        }
        assert!(distinct.len() > 4, "the texture is flat: {distinct:?}");
    }

    #[test]
    fn clean_lines_turns_pencil_into_ink_and_undoes_exactly() {
        let size = Size::new(32, 32);
        let mut store = FlatStore::new();
        store
            .create(DRAWING, Channel::Pencil, size)
            .expect("create");
        let canvas = store
            .raster_of_mut(DRAWING, Channel::Pencil)
            .expect("canvas");
        let mut pixels = vec![0u8; 32 * 32 * 4];
        for y in 10..20usize {
            for x in 10..20usize {
                let index = (y * 32 + x) * 4;
                pixels[index..index + 4].copy_from_slice(&[170, 170, 170, 255]);
            }
        }
        // A faint smudge the threshold must drop.
        let faint = (24 * 32 + 24) * 4;
        pixels[faint..faint + 4].copy_from_slice(&[190, 190, 190, 30]);
        canvas.write_rect(size.as_rect(), &pixels).expect("write");

        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Pencil,
        };
        let op = painter
            .clean_lines(
                &mut store,
                target,
                &CleanOpts {
                    threshold: 96,
                    smooth: 0.4,
                    dilate: 1.0,
                    color: Color::BLACK,
                },
            )
            .expect("clean");
        let cleaned = store
            .raster_of(DRAWING, Channel::Pencil)
            .expect("canvas")
            .pixels()
            .to_vec();
        assert_ne!(cleaned, pixels, "clean_lines changed nothing");
        assert_eq!(
            &cleaned[(15 * 32 + 15) * 4..(15 * 32 + 15) * 4 + 4],
            &[0, 0, 0, 255],
            "the line did not become solid ink"
        );
        assert_eq!(
            cleaned[(24 * 32 + 24) * 4 + 3],
            0,
            "the faint pencil survived"
        );
        revert(&mut store, &op);
        let after = store
            .raster_of(DRAWING, Channel::Pencil)
            .expect("canvas")
            .pixels();
        assert_eq!(
            after,
            &pixels[..],
            "undo did not restore the pencil exactly"
        );
    }

    #[test]
    fn grain_darkens_a_channel_and_undoes() {
        let size = Size::new(16, 16);
        let mut store = FlatStore::new();
        store.create(DRAWING, Channel::Paint, size).expect("create");
        let canvas = store
            .raster_of_mut(DRAWING, Channel::Paint)
            .expect("canvas");
        let mut pixels = vec![0u8; 16 * 16 * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[180, 120, 90, 255]);
        }
        canvas.write_rect(size.as_rect(), &pixels).expect("write");

        let mut painter = Painter::new();
        let op = painter
            .apply_grain(
                &mut store,
                RasterTarget {
                    drawing: DRAWING,
                    channel: Channel::Paint,
                },
                TextureId(0),
                0.7,
            )
            .expect("grain");
        let grained = store
            .raster_of(DRAWING, Channel::Paint)
            .expect("canvas")
            .pixels();
        assert!(
            grained.chunks_exact(4).any(|px| px[0] < 180),
            "the grain did nothing"
        );
        assert!(grained.chunks_exact(4).all(|px| px[3] == 255));
        revert(&mut store, &op);
        assert_eq!(
            store
                .raster_of(DRAWING, Channel::Paint)
                .expect("canvas")
                .pixels(),
            &pixels[..]
        );
    }

    #[test]
    fn recolour_replaces_one_colour_across_a_scope() {
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(48, 48, 96.0), 12);
        film.drawings
            .push(Drawing::new(DRAWING, "A1".to_string(), Size::new(48, 48)));
        film.scenes[0].planes[0].splice(0, 12, Some(DRAWING));
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Ink,
        };
        painter
            .fill(
                &mut store,
                target,
                Point::new(20.0, 20.0),
                Color::rgb(255, 0, 0),
                &FillOpts::default(),
            )
            .expect("fill");
        painter
            .recolour(
                &mut film,
                &mut store,
                Color::rgb(255, 0, 0),
                Color::rgb(0, 0, 255),
                RecolourScope::Film,
            )
            .expect("recolour");
        assert_eq!(pixel_at(&store, 20, 20), [0, 0, 255, 255]);
    }

    #[test]
    fn recolour_leaves_colours_outside_the_tolerance_alone() {
        let size = Size::new(16, 4);
        let mut store = FlatStore::new();
        store.create(DRAWING, Channel::Paint, size).expect("create");
        let canvas = store
            .raster_of_mut(DRAWING, Channel::Paint)
            .expect("canvas");
        let mut pixels = vec![0u8; size.area() as usize * 4];
        for (index, px) in pixels.chunks_exact_mut(4).enumerate() {
            let colour = match index {
                0..=5 => [255, 0, 0, 255],
                6..=10 => [250, 6, 6, 255],
                _ => [0, 0, 255, 255],
            };
            px.copy_from_slice(&colour);
        }
        canvas.write_rect(size.as_rect(), &pixels).expect("write");

        let mut film = Film::new("t", Fps::new(24, 1), Field::new(16, 4, 96.0), 1);
        let mut painter = Painter::new();
        painter
            .recolour_near(
                &mut film,
                &mut store,
                Color::rgb(255, 0, 0),
                Color::rgb(0, 200, 0),
                12.0,
                RecolourScope::Channel(DRAWING, Channel::Paint),
            )
            .expect("recolour");
        let painted = store
            .raster_of(DRAWING, Channel::Paint)
            .expect("canvas")
            .pixels();
        let at = |x: usize| {
            let i = x * 4;
            [painted[i], painted[i + 1], painted[i + 2], painted[i + 3]]
        };
        assert_eq!(at(2), [0, 200, 0, 255], "the exact colour was not replaced");
        assert_eq!(
            at(8),
            [0, 200, 0, 255],
            "a colour inside the tolerance was left behind"
        );
        assert_eq!(at(12), [0, 0, 255, 255], "a colour outside it was touched");
    }

    #[test]
    fn painting_a_run_fills_every_drawing_on_twos() {
        let size = Size::new(24, 24);
        let size_field = Field::new(24, 24, 96.0);
        let mut store = FlatStore::new();
        let (a1, a2, a3) = (DrawingId(1), DrawingId(2), DrawingId(3));
        for drawing in [a1, a2, a3] {
            store.create(drawing, Channel::Paint, size).expect("create");
            let canvas = store
                .raster_of_mut(drawing, Channel::Paint)
                .expect("canvas");
            let mut pixels = vec![0u8; size.area() as usize * 4];
            for y in 4..20usize {
                for x in 4..20usize {
                    let edge = x == 4 || x == 19 || y == 4 || y == 19;
                    if edge {
                        let i = (y * 24 + x) * 4;
                        pixels[i..i + 4].copy_from_slice(&[0, 0, 0, 255]);
                    }
                }
            }
            canvas.write_rect(size.as_rect(), &pixels).expect("write");
        }
        let mut film = Film::new("t", Fps::new(24, 1), size_field, 6);
        for drawing in [a1, a2, a3] {
            film.drawings
                .push(Drawing::new(drawing, drawing.to_string(), size));
        }
        let plane = film.scenes[0].planes[0].id;
        film.scenes[0].planes[0].splice(0, 2, Some(a1));
        film.scenes[0].planes[0].splice(2, 2, Some(a2));
        film.scenes[0].planes[0].splice(4, 2, Some(a3));

        let mut painter = Painter::new();
        painter
            .fill_run(
                &film,
                &mut store,
                &FillRun {
                    scene: film.scenes[0].id,
                    plane,
                    frame: 0,
                    frames: 4,
                    channel: Channel::Paint,
                },
                Point::new(10.0, 10.0),
                Color::rgb(20, 120, 200),
                &FillOpts::default(),
            )
            .expect("fill run");
        for drawing in [a1, a2] {
            assert_eq!(
                store
                    .raster_of(drawing, Channel::Paint)
                    .expect("canvas")
                    .pixels()[(10 * 24 + 10) * 4 + 3],
                255,
                "drawing {drawing} in the run was not painted"
            );
        }
        assert_eq!(
            store
                .raster_of(a3, Channel::Paint)
                .expect("canvas")
                .pixels()[(10 * 24 + 10) * 4 + 3],
            0,
            "a drawing outside the run was painted"
        );
    }

    #[test]
    fn palette_edits_are_undoable_and_bounds_checked() {
        let mut film = Film::new("t", Fps::new(24, 1), Field::hd(), 12);
        let mut painter = Painter::new();
        let op = painter
            .add_swatch(&mut film, "Skin".to_string(), Color::rgb(240, 200, 170))
            .expect("add");
        assert_eq!(film.palette.swatches.len(), 1);
        assert!(painter.remove_swatch(&mut film, 5).is_err());
        let mut store = FlatStore::new();
        let mut comp = pegbar_core::testing::NoCompositor;
        let mut sound = pegbar_core::testing::NoSound;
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
        assert!(film.palette.swatches.is_empty());
    }

    #[test]
    fn picking_reads_the_topmost_channel_with_pigment() {
        let size = Size::new(8, 8);
        let mut store = FlatStore::new();
        store.create(DRAWING, Channel::Ink, size).expect("ink");
        store
            .create(DRAWING, Channel::Pencil, size)
            .expect("pencil");
        let ink = store.raster_of_mut(DRAWING, Channel::Ink).expect("ink");
        ink.write_rect(Rect::new(0, 0, 8, 1), &[255, 0, 0, 255].repeat(8))
            .expect("write");
        let pencil = store
            .raster_of_mut(DRAWING, Channel::Pencil)
            .expect("pencil");
        pencil
            .write_rect(Rect::new(0, 0, 8, 1), &[0, 0, 255, 255].repeat(8))
            .expect("write");

        let painter = Painter::new();
        let picked = painter
            .pick(&store, DRAWING, Point::new(4.0, 0.0))
            .expect("pick");
        assert_eq!(picked, Color::rgb(0, 0, 255), "pencil sits over ink");
        assert_eq!(
            painter
                .pick(&store, DRAWING, Point::new(4.0, 4.0))
                .expect("pick"),
            Color::TRANSPARENT
        );
    }
    #[test]
    fn painting_a_run_skips_a_drawing_where_the_seed_lands_on_a_line() {
        let size = Size::new(24, 24);
        let (a1, a2) = (DrawingId(1), DrawingId(2));
        let mut store = FlatStore::new();
        for drawing in [a1, a2] {
            store.create(drawing, Channel::Paint, size).expect("create");
        }
        // The second drawing has a line straight through the seed point.
        let index = (10 * 24 + 10) * 4;
        store
            .raster_of_mut(a2, Channel::Paint)
            .expect("canvas")
            .write_rect(Rect::new(10, 10, 1, 1), &[0, 0, 0, 255])
            .expect("write");
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(24, 24, 96.0), 4);
        for drawing in [a1, a2] {
            film.drawings
                .push(Drawing::new(drawing, drawing.to_string(), size));
        }
        let plane = film.scenes[0].planes[0].id;
        film.scenes[0].planes[0].splice(0, 2, Some(a1));
        film.scenes[0].planes[0].splice(2, 2, Some(a2));

        let mut painter = Painter::new();
        painter
            .fill_run(
                &film,
                &mut store,
                &FillRun {
                    scene: film.scenes[0].id,
                    plane,
                    frame: 0,
                    frames: 4,
                    channel: Channel::Paint,
                },
                Point::new(10.0, 10.0),
                Color::rgb(20, 120, 200),
                &FillOpts::default(),
            )
            .expect("the run painted what it could");
        assert_eq!(
            store
                .raster_of(a1, Channel::Paint)
                .expect("canvas")
                .pixels()[(5 * 24 + 5) * 4 + 3],
            255,
            "the drawing the seed fits was not painted"
        );
        assert_eq!(
            store
                .raster_of(a2, Channel::Paint)
                .expect("canvas")
                .pixels()[index + 3],
            255,
            "the line in the second drawing was painted over"
        );
    }

    #[test]
    fn recolouring_a_channel_that_does_not_exist_is_an_error() {
        let mut store = FlatStore::new();
        let mut film = Film::new("t", Fps::new(24, 1), Field::hd(), 1);
        let mut painter = Painter::new();
        assert!(painter
            .recolour(
                &mut film,
                &mut store,
                Color::BLACK,
                Color::WHITE,
                RecolourScope::Channel(DRAWING, Channel::Paint),
            )
            .is_err());
    }
    #[test]
    fn cleanup_grain_and_recolour_read_only_the_dirty_region() {
        let size = Size::new(64, 64);
        let mut store = FlatStore::new();
        store
            .create(DRAWING, Channel::Pencil, size)
            .expect("create");
        // A stroke written through the raster: this is the drawing's dirty region.
        let mut stroke = vec![0u8; 8 * 8 * 4];
        for px in stroke.chunks_exact_mut(4) {
            px.copy_from_slice(&[170, 170, 170, 255]);
        }
        store
            .raster_of_mut(DRAWING, Channel::Pencil)
            .expect("canvas")
            .write_rect(Rect::new(10, 10, 8, 8), &stroke)
            .expect("write");
        // Pigment outside the dirty region, planted behind the raster's back. A pass that walked
        // the whole field would carry it; a pass that reads the dirty region does not see it.
        let outside = (50 * 64 + 50) * 4;
        store
            .raster_of_mut(DRAWING, Channel::Pencil)
            .expect("canvas")
            .pixels_mut()[outside..outside + 4]
            .copy_from_slice(&[200, 200, 200, 40]);

        let mut painter = Painter::new();
        painter
            .clean_lines(
                &mut store,
                RasterTarget {
                    drawing: DRAWING,
                    channel: Channel::Pencil,
                },
                &CleanOpts {
                    threshold: 96,
                    smooth: 0.0,
                    dilate: 1.0,
                    color: Color::BLACK,
                },
            )
            .expect("clean");
        {
            let pixels = store
                .raster_of(DRAWING, Channel::Pencil)
                .expect("canvas")
                .pixels();
            assert_eq!(
                &pixels[outside..outside + 4],
                &[200, 200, 200, 40],
                "clean_lines read outside the dirty region"
            );
            assert_eq!(
                pixels[(12 * 64 + 12) * 4 + 3],
                255,
                "the stroke in the dirty region was not cleaned"
            );
        }

        painter
            .apply_grain(
                &mut store,
                RasterTarget {
                    drawing: DRAWING,
                    channel: Channel::Pencil,
                },
                TextureId(0),
                1.0,
            )
            .expect("grain");
        {
            let pixels = store
                .raster_of(DRAWING, Channel::Pencil)
                .expect("canvas")
                .pixels();
            assert_eq!(
                &pixels[outside..outside + 4],
                &[200, 200, 200, 40],
                "grain read outside the dirty region"
            );
        }

        // The same for a recolour on a channel with a small dirty flat.
        let mut store = FlatStore::new();
        store.create(DRAWING, Channel::Paint, size).expect("create");
        let mut flat = [255u8, 0, 0, 255].repeat(8 * 8);
        store
            .raster_of_mut(DRAWING, Channel::Paint)
            .expect("canvas")
            .write_rect(Rect::new(10, 10, 8, 8), &flat)
            .expect("write");
        let red = (50 * 64 + 50) * 4;
        store
            .raster_of_mut(DRAWING, Channel::Paint)
            .expect("canvas")
            .pixels_mut()[red..red + 4]
            .copy_from_slice(&[255, 0, 0, 255]);
        flat.clear();
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(64, 64, 96.0), 1);
        painter
            .recolour_near(
                &mut film,
                &mut store,
                Color::rgb(255, 0, 0),
                Color::rgb(0, 200, 0),
                10.0,
                RecolourScope::Channel(DRAWING, Channel::Paint),
            )
            .expect("recolour");
        let pixels = store
            .raster_of(DRAWING, Channel::Paint)
            .expect("canvas")
            .pixels();
        assert_eq!(
            &pixels[(12 * 64 + 12) * 4..(12 * 64 + 12) * 4 + 4],
            &[0, 200, 0, 255],
            "the flat in the dirty region was not recoloured"
        );
        assert_eq!(
            &pixels[red..red + 4],
            &[255, 0, 0, 255],
            "recolour read outside the dirty region"
        );
    }
}
