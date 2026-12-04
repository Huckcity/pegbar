//! Ink and paint: filling regions of a drawing, keeping a colour model, and recolouring.
//!
//! The fill is the heart of cel painting. It reads the channel, treats pixels with enough alpha as
//! line art, closes gaps in that line by `gap_close` pixels, and floods the region under the
//! pointer. The spine's gap closing is a dilation of the line mask; wave 1 replaces it with a
//! contour-following close that does not eat thin lines.

#![warn(missing_docs)]

use std::collections::VecDeque;

use pegbar_core::prelude::*;

/// Alpha at or above this counts as line art for a fill.
const LINE_ALPHA: u8 = 96;

/// Fills, palettes and recolouring.
#[derive(Clone, Copy, Debug, Default)]
pub struct Painter;

impl Painter {
    /// A painter.
    pub fn new() -> Self {
        Painter
    }
}

fn read_all(raster: &dyn Raster) -> Result<Vec<u8>> {
    let mut out = vec![0u8; raster.size().area() as usize * 4];
    raster.read_rect(raster.size().as_rect(), &mut out)?;
    Ok(out)
}

/// How far a pixel is from the seed colour, as the largest channel difference.
fn distance(px: &[u8], seed: &[u8]) -> u8 {
    let d = |a: u8, b: u8| a.abs_diff(b);
    d(px[0], seed[0])
        .max(d(px[1], seed[1]))
        .max(d(px[2], seed[2]))
        .max(d(px[3], seed[3]))
}

/// True where the pixels are line art.
fn line_mask(data: &[u8], size: Size) -> Vec<bool> {
    let mut mask = vec![false; size.area() as usize];
    for (flag, px) in mask.iter_mut().zip(data.chunks_exact(4)) {
        *flag = px[3] >= LINE_ALPHA;
    }
    mask
}

/// Grow the line mask by `radius` pixels, which closes gaps up to twice that wide.
fn dilate(mask: &mut [bool], size: Size, radius: u32) {
    if radius == 0 {
        return;
    }
    let mut current = mask.to_vec();
    for _ in 0..radius {
        let mut next = current.clone();
        for y in 0..size.h as i32 {
            for x in 0..size.w as i32 {
                let i = y as usize * size.w as usize + x as usize;
                if current[i] {
                    continue;
                }
                let near = [(1, 0), (-1, 0), (0, 1), (0, -1)].iter().any(|(dx, dy)| {
                    let nx = x + dx;
                    let ny = y + dy;
                    nx >= 0
                        && ny >= 0
                        && nx < size.w as i32
                        && ny < size.h as i32
                        && current[ny as usize * size.w as usize + nx as usize]
                });
                if near {
                    next[i] = true;
                }
            }
        }
        current = next;
    }
    mask.copy_from_slice(&current);
}

/// The rectangle that covers every changed pixel, or `None` when nothing changed.
fn changed_bounds(before: &[u8], after: &[u8], size: Size) -> Option<Rect> {
    let mut min_x = u32::MAX;
    let mut min_y = u32::MAX;
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    for y in 0..size.h {
        for x in 0..size.w {
            let i = (y as usize * size.w as usize + x as usize) * 4;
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

fn rect_bytes(data: &[u8], size: Size, rect: Rect) -> Vec<u8> {
    let mut out = vec![0u8; rect.area() as usize * 4];
    let row = rect.w as usize * 4;
    for y in 0..rect.h as usize {
        let from = ((rect.y as usize + y) * size.w as usize + rect.x as usize) * 4;
        out[y * row..(y + 1) * row].copy_from_slice(&data[from..from + row]);
    }
    out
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
        let raster = rasters
            .raster_mut(target.drawing, target.channel)
            .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
        let size = raster.size();
        let x = at.x.floor() as i32;
        let y = at.y.floor() as i32;
        if x < 0 || y < 0 || x >= size.w as i32 || y >= size.h as i32 {
            return Err(PegbarError::invalid("the fill starts outside the drawing"));
        }
        let before = read_all(raster)?;
        let mut after = before.clone();
        let mut barrier = line_mask(&before, size);
        dilate(&mut barrier, size, opts.gap_close);

        let start = y as usize * size.w as usize + x as usize;
        if barrier[start] {
            return Err(PegbarError::invalid(
                "the fill starts on a line; click inside the shape you want to fill",
            ));
        }
        let seed = before[start * 4..start * 4 + 4].to_vec();
        let paint = color.premultiplied();
        let opacity = opts.opacity.clamp(0.0, 1.0);
        let mut filled = vec![false; size.area() as usize];
        let mut queue = VecDeque::new();
        let visit = |index: usize, queue: &mut VecDeque<usize>, filled: &mut [bool]| {
            if filled[index] || barrier[index] {
                return;
            }
            let px = &before[index * 4..index * 4 + 4];
            if distance(px, &seed) > opts.tolerance {
                return;
            }
            filled[index] = true;
            queue.push_back(index);
        };
        if opts.contiguous {
            visit(start, &mut queue, &mut filled);
            while let Some(index) = queue.pop_front() {
                let px = &mut after[index * 4..index * 4 + 4];
                for c in 0..4 {
                    px[c] = (f32::from(paint[c]) * opacity + f32::from(px[c]) * (1.0 - opacity))
                        .round()
                        .clamp(0.0, 255.0) as u8;
                }
                let cx = (index % size.w as usize) as i32;
                let cy = (index / size.w as usize) as i32;
                for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                    let nx = cx + dx;
                    let ny = cy + dy;
                    if nx < 0 || ny < 0 || nx >= size.w as i32 || ny >= size.h as i32 {
                        continue;
                    }
                    let next = ny as usize * size.w as usize + nx as usize;
                    visit(next, &mut queue, &mut filled);
                }
            }
        } else {
            for index in 0..size.area() as usize {
                if barrier[index] {
                    continue;
                }
                let px = &before[index * 4..index * 4 + 4];
                if distance(px, &seed) > opts.tolerance {
                    continue;
                }
                let out = &mut after[index * 4..index * 4 + 4];
                for c in 0..4 {
                    out[c] = (f32::from(paint[c]) * opacity + f32::from(out[c]) * (1.0 - opacity))
                        .round()
                        .clamp(0.0, 255.0) as u8;
                }
            }
        }

        let mut patch = RasterPatch::new(target.drawing, target.channel);
        if let Some(rect) = changed_bounds(&before, &after, size) {
            let before_rect = rect_bytes(&before, size, rect);
            let after_rect = rect_bytes(&after, size, rect);
            raster.write_rect(rect, &after_rect)?;
            patch.push(rect, &before_rect, &after_rect)?;
        }
        Ok(Op::RasterPatch(patch))
    }

    fn recolour(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        from: Color,
        to: Color,
        scope: RecolourScope,
    ) -> Result<Op> {
        let mut targets: Vec<(DrawingId, Channel)> = Vec::new();
        match scope {
            RecolourScope::Channel(drawing, channel) => targets.push((drawing, channel)),
            RecolourScope::Plane(scene, plane) => {
                let p = film
                    .plane(scene, plane)
                    .ok_or(PegbarError::NoSuchPlane(plane))?;
                for drawing in p.drawings() {
                    for channel in Channel::ALL {
                        if rasters.contains(drawing, channel) {
                            targets.push((drawing, channel));
                        }
                    }
                }
            }
            RecolourScope::Scene(scene) => {
                let s = film.scene(scene).ok_or(PegbarError::NoSuchScene(scene))?;
                for drawing in s.planes.iter().flat_map(Plane::drawings) {
                    for channel in Channel::ALL {
                        if rasters.contains(drawing, channel) {
                            targets.push((drawing, channel));
                        }
                    }
                }
            }
            RecolourScope::Film => {
                for drawing in film.used_drawings() {
                    for channel in Channel::ALL {
                        if rasters.contains(drawing, channel) {
                            targets.push((drawing, channel));
                        }
                    }
                }
            }
        }
        let from_px = from.premultiplied();
        let to_px = to.premultiplied();
        let mut ops = Vec::new();
        for (drawing, channel) in targets {
            let raster = rasters
                .raster_mut(drawing, channel)
                .ok_or(PegbarError::NoSuchDrawing(drawing))?;
            let size = raster.size();
            let before = read_all(raster)?;
            let mut after = before.clone();
            for (index, px) in after.chunks_exact_mut(4).enumerate() {
                let src = &before[index * 4..index * 4 + 4];
                if distance(src, &from_px) <= 8 {
                    px.copy_from_slice(&to_px);
                }
            }
            let mut patch = RasterPatch::new(drawing, channel);
            if let Some(rect) = changed_bounds(&before, &after, size) {
                let before_rect = rect_bytes(&before, size, rect);
                let after_rect = rect_bytes(&after, size, rect);
                raster.write_rect(rect, &after_rect)?;
                patch.push(rect, &before_rect, &after_rect)?;
            }
            if !patch.is_empty() {
                ops.push(Op::RasterPatch(patch));
            }
        }
        Ok(Op::Compound(ops))
    }

    fn clean_lines(
        &mut self,
        _rasters: &mut dyn RasterStore,
        _target: RasterTarget,
        _opts: &CleanOpts,
    ) -> Result<Op> {
        Err(PegbarError::unsupported(
            "pencil-to-ink cleanup is not in this build",
        ))
    }

    fn apply_grain(
        &mut self,
        _rasters: &mut dyn RasterStore,
        _target: RasterTarget,
        _texture: TextureId,
        _strength: f32,
    ) -> Result<Op> {
        Err(PegbarError::unsupported("paper grain is not in this build"))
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
        for channel in [Channel::Ink, Channel::Paint, Channel::Pencil] {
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
            let alpha = u16::from(px[3]);
            let straight = |c: u8| ((u16::from(c) * 255 + alpha / 2) / alpha).min(255) as u8;
            return Ok(Color::rgba(
                straight(px[0]),
                straight(px[1]),
                straight(px[2]),
                px[3],
            ));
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

    fn alpha_at(store: &FlatStore, x: u32, y: u32) -> u8 {
        store
            .raster_of(DRAWING, Channel::Ink)
            .expect("canvas")
            .pixels()[(y as usize * 48 + x as usize) * 4 + 3]
    }

    fn pixel_at(store: &FlatStore, x: u32, y: u32) -> [u8; 4] {
        let data = store
            .raster_of(DRAWING, Channel::Ink)
            .expect("canvas")
            .pixels();
        let i = (y as usize * 48 + x as usize) * 4;
        [data[i], data[i + 1], data[i + 2], data[i + 3]]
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
        assert!(matches!(op, Op::RasterPatch(ref p) if !p.is_empty()));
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
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(48, 48, 96.0), 12);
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
        let mut gap = vec![0u8; 2 * 2 * 4];
        canvas
            .write_rect(Rect::new(28, 19, 2, 2), &gap)
            .expect("write");
        let mut painter = Painter::new();
        let target = RasterTarget {
            drawing: DRAWING,
            channel: Channel::Ink,
        };
        // Without gap closing the fill leaks out of the square.
        let leaked = painter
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
        assert!(matches!(leaked, Op::RasterPatch(ref p) if !p.is_empty()));
        assert_eq!(alpha_at(&store, 40, 20), 255, "it leaked through the gap");

        // With gap closing it stays in.
        let mut store = FlatStore::new();
        outlined_square(&mut store);
        let canvas = store.raster_of_mut(DRAWING, Channel::Ink).expect("canvas");
        gap.iter_mut().for_each(|b| *b = 0);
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
    fn picking_reads_the_first_channel_that_has_pigment() {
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
                Color::rgba(200, 100, 50, 128),
                &FillOpts::default(),
            )
            .expect("fill");
        let picked = painter
            .pick(&store, DRAWING, Point::new(20.0, 20.0))
            .expect("pick");
        // Premultiplied 8-bit storage quantises: 200 at alpha 128 is stored as 100 and reads
        // back as 199.
        assert_eq!(picked.a, 128);
        for (got, want) in [(picked.r, 200), (picked.g, 100), (picked.b, 50)] {
            assert!(got.abs_diff(want) <= 1, "picked {picked:?}");
        }
        assert_eq!(
            painter
                .pick(&store, DRAWING, Point::new(2.0, 2.0))
                .expect("pick"),
            Color::TRANSPARENT
        );
    }
}
