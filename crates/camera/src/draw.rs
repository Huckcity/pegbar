//! Pixel work for the compositor: sampling a drawing through the camera, compositing it, and
//! drawing the editor's overlays.

use pegbar_core::prelude::*;

use crate::cache::{RenderedTile, SourceTile};

/// Sample one source tile through `transform` into the output tile it covers. Only pixels whose
/// source point falls inside the tile's core are written, so neighbouring tiles do not overlap.
pub fn build_rendered(
    source: &SourceTile,
    transform: Transform,
    out: Size,
) -> Option<RenderedTile> {
    if source.core.is_empty() || out.w == 0 || out.h == 0 {
        return None;
    }
    if let Some((dx, dy)) = integer_translation(transform) {
        return translated(source, dx, dy, out);
    }
    let inverse = transform.invert()?;
    let core = source.core;
    let corners = [
        Point::new(core.x as f32, core.y as f32),
        Point::new(core.right() as f32, core.y as f32),
        Point::new(core.x as f32, core.bottom() as f32),
        Point::new(core.right() as f32, core.bottom() as f32),
    ]
    .map(|p| transform.apply(p));
    let min_x = corners.iter().map(|p| p.x).fold(f32::MAX, f32::min);
    let max_x = corners.iter().map(|p| p.x).fold(f32::MIN, f32::max);
    let min_y = corners.iter().map(|p| p.y).fold(f32::MAX, f32::min);
    let max_y = corners.iter().map(|p| p.y).fold(f32::MIN, f32::max);
    let x0 = min_x.floor().max(0.0) as u32;
    let y0 = min_y.floor().max(0.0) as u32;
    let x1 = (max_x.ceil().max(0.0) as u32).min(out.w);
    let y1 = (max_y.ceil().max(0.0) as u32).min(out.h);
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let w = x1 - x0;
    let h = y1 - y0;
    let mut rgba = vec![0u8; w as usize * h as usize * 4];
    let mut opaque = true;
    let mut used: Option<(u32, u32, u32, u32)> = None;
    for y in y0..y1 {
        let (row_x, row_y) = source_row(inverse, y);
        let row = (y - y0) as usize * w as usize * 4;
        // Half-integer pixel centres are exact in f32, so counting them is the same as
        // converting each column.
        let mut px = x0 as f32 + 0.5;
        for x in x0..x1 {
            let at = source_point(inverse, row_x, row_y, px);
            px += 1.0;
            if at.x < core.x as f32
                || at.x >= core.right() as f32
                || at.y < core.y as f32
                || at.y >= core.bottom() as f32
            {
                opaque = false;
                continue;
            }
            let pixel = sample_tile(source, at);
            if pixel[3] == 0 {
                opaque = false;
                continue;
            }
            if pixel[3] != 255 {
                opaque = false;
            }
            let i = row + (x - x0) as usize * 4;
            rgba[i..i + 4].copy_from_slice(&pixel);
            used = Some(match used {
                None => (x, y, x, y),
                Some((ux0, uy0, ux1, uy1)) => (ux0.min(x), uy0.min(y), ux1.max(x), uy1.max(y)),
            });
        }
    }
    let (ux0, uy0, ux1, uy1) = used?;
    let used_w = ux1 - ux0 + 1;
    let used_h = uy1 - uy0 + 1;
    if (ux0, uy0, used_w, used_h) != (x0, y0, w, h) {
        let mut tight = vec![0u8; used_w as usize * used_h as usize * 4];
        for y in 0..used_h {
            let from = ((uy0 - y0 + y) as usize * w as usize + (ux0 - x0) as usize) * 4;
            let to = y as usize * used_w as usize * 4;
            tight[to..to + used_w as usize * 4]
                .copy_from_slice(&rgba[from..from + used_w as usize * 4]);
        }
        return Some(RenderedTile {
            x: ux0,
            y: uy0,
            w: used_w,
            h: used_h,
            rgba: tight,
            opaque: opaque && (ux0, uy0, used_w, used_h) == (x0, y0, w, h),
        });
    }
    Some(RenderedTile {
        x: x0,
        y: y0,
        w,
        h,
        rgba,
        opaque,
    })
}

/// The part of an output row's source point that does not depend on the column.
#[inline(always)]
fn source_row(inverse: Transform, y: u32) -> (f32, f32) {
    let py = y as f32 + 0.5;
    (inverse.c * py + inverse.tx, inverse.d * py + inverse.ty)
}

/// Where the centre of output pixel `x` on a row falls in the drawing.
///
/// The point is worked out from the pixel's own coordinates and never stepped along the row from
/// wherever a tile happens to start. Every source tile therefore agrees, to the bit, on where an
/// output pixel falls, and the tile cores split the drawing without overlap, so exactly one tile
/// draws the pixel. Stepping would let the rounding error grow with the distance from a tile's
/// first column, and two tiles that disagree about a pixel next to their shared edge either both
/// leave it out, which is a transparent line through the plane, or both draw it.
#[inline(always)]
fn source_point(inverse: Transform, row_x: f32, row_y: f32, px: f32) -> Point {
    Point::new(inverse.a * px + row_x, inverse.b * px + row_y)
}

/// True when the transform only moves a pixel by whole output pixels, so the drawing can be
/// copied instead of sampled.
fn integer_translation(t: Transform) -> Option<(i32, i32)> {
    if (t.a - 1.0).abs() > 1e-4 || (t.d - 1.0).abs() > 1e-4 || t.b.abs() > 1e-4 || t.c.abs() > 1e-4
    {
        return None;
    }
    let dx = t.tx.round();
    let dy = t.ty.round();
    if (t.tx - dx).abs() > 1e-4 || (t.ty - dy).abs() > 1e-4 {
        return None;
    }
    Some((dx as i32, dy as i32))
}

fn translated(source: &SourceTile, dx: i32, dy: i32, out: Size) -> Option<RenderedTile> {
    let core = source.core;
    let left = (core.x + dx).max(0);
    let top = (core.y + dy).max(0);
    let right = (core.right() + dx).min(out.w as i32);
    let bottom = (core.bottom() + dy).min(out.h as i32);
    if right <= left || bottom <= top {
        return None;
    }
    let w = (right - left) as u32;
    let h = (bottom - top) as u32;
    let mut rgba = vec![0u8; w as usize * h as usize * 4];
    let read_row = source.read.w as usize * 4;
    let source_x = (left - dx - source.read.x) as usize * 4;
    for y in 0..h {
        let from_y = (top - dy - source.read.y) as usize + y as usize;
        let from = from_y * read_row + source_x;
        let to = y as usize * w as usize * 4;
        rgba[to..to + w as usize * 4].copy_from_slice(&source.data[from..from + w as usize * 4]);
    }
    let opaque = rgba.chunks_exact(4).all(|p| p[3] == 255);
    Some(RenderedTile {
        x: left as u32,
        y: top as u32,
        w,
        h,
        rgba,
        opaque,
    })
}

/// Bilinear sample of a source tile at a point in drawing pixels. `at` is inside the tile's core,
/// so the one-pixel border in `source.read` always holds the four taps (clamped at the canvas).
fn sample_tile(source: &SourceTile, at: Point) -> [u8; 4] {
    let data = &source.data;
    let read = source.read;
    let size = source.size;
    let fx = at.x - 0.5;
    let fy = at.y - 0.5;
    let x0 = fx.floor() as i32;
    let y0 = fy.floor() as i32;
    let wx = ((fx - x0 as f32) * 256.0).round().clamp(0.0, 256.0) as u32;
    let wy = ((fy - y0 as f32) * 256.0).round().clamp(0.0, 256.0) as u32;
    let cx0 = x0.clamp(0, size.w as i32 - 1);
    let cx1 = (x0 + 1).clamp(0, size.w as i32 - 1);
    let cy0 = y0.clamp(0, size.h as i32 - 1);
    let cy1 = (y0 + 1).clamp(0, size.h as i32 - 1);
    let p00 = tile_pixel(data, read, cx0, cy0);
    let p10 = tile_pixel(data, read, cx1, cy0);
    let p01 = tile_pixel(data, read, cx0, cy1);
    let p11 = tile_pixel(data, read, cx1, cy1);
    let w00 = (256 - wx) * (256 - wy);
    let w10 = wx * (256 - wy);
    let w01 = (256 - wx) * wy;
    let w11 = wx * wy;
    let mut out = [0u8; 4];
    for (c, value) in out.iter_mut().enumerate() {
        let sum = u32::from(p00[c]) * w00
            + u32::from(p10[c]) * w10
            + u32::from(p01[c]) * w01
            + u32::from(p11[c]) * w11
            + 32_768;
        *value = (sum >> 16) as u8;
    }
    out
}

#[inline(always)]
fn tile_pixel(data: &[u8], read: Rect, x: i32, y: i32) -> [u8; 4] {
    let i = ((y - read.y) as usize * read.w as usize + (x - read.x) as usize) * 4;
    [data[i], data[i + 1], data[i + 2], data[i + 3]]
}

/// Composite one sampled output tile over `out`.
pub fn composite_tile(out: &mut Frame, tile: &RenderedTile, opacity: f32, blend: Blend) {
    if tile.w == 0 || tile.h == 0 || opacity <= 0.0 {
        return;
    }
    if tile.opaque && opacity >= 1.0 && blend == Blend::Normal {
        let row_bytes = tile.w as usize * 4;
        for y in 0..tile.h {
            let from = y as usize * row_bytes;
            let to = ((tile.y + y) as usize * out.width as usize + tile.x as usize) * 4;
            out.rgba[to..to + row_bytes].copy_from_slice(&tile.rgba[from..from + row_bytes]);
        }
        return;
    }
    let row_bytes = tile.w as usize * 4;
    for y in 0..tile.h {
        let from = y as usize * row_bytes;
        let to = ((tile.y + y) as usize * out.width as usize + tile.x as usize) * 4;
        for x in 0..tile.w as usize {
            let s = from + x * 4;
            let d = to + x * 4;
            let src = [
                tile.rgba[s],
                tile.rgba[s + 1],
                tile.rgba[s + 2],
                tile.rgba[s + 3],
            ];
            if src[3] == 0 {
                continue;
            }
            composite_pixel(&mut out.rgba[d..d + 4], src, opacity, blend);
        }
    }
}

/// Composite a whole frame over `out`, visiting only `bounds`.
pub fn composite_rect(src: &Frame, bounds: Rect, opacity: f32, blend: Blend, out: &mut Frame) {
    if src.width != out.width || src.height != out.height {
        return;
    }
    let Some(rect) = bounds.clamp_to(out.size()) else {
        return;
    };
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            let i = (y as usize * out.width as usize + x as usize) * 4;
            let source = [
                src.rgba[i],
                src.rgba[i + 1],
                src.rgba[i + 2],
                src.rgba[i + 3],
            ];
            if source[3] == 0 {
                continue;
            }
            composite_pixel(&mut out.rgba[i..i + 4], source, opacity, blend);
        }
    }
}

#[inline(always)]
fn div255(value: u32) -> u32 {
    (value + 128 + ((value + 128) >> 8)) >> 8
}

#[inline(always)]
fn scale_byte(value: u8, factor: u32) -> u32 {
    (u32::from(value) * factor + 128) >> 8
}

/// Composite one premultiplied source pixel over one premultiplied destination pixel.
pub fn composite_pixel(dst: &mut [u8], src: [u8; 4], opacity: f32, blend: Blend) {
    if src[3] == 0 || opacity <= 0.0 {
        return;
    }
    let factor = (opacity.clamp(0.0, 1.0) * 256.0).round() as u32;
    if factor == 0 {
        return;
    }
    if blend == Blend::Normal {
        let sa = scale_byte(src[3], factor);
        if sa == 0 {
            return;
        }
        let inv = 255 - sa;
        for c in 0..3 {
            let s = scale_byte(src[c], factor);
            dst[c] = (s + div255(u32::from(dst[c]) * inv)) as u8;
        }
        let da = u32::from(dst[3]);
        dst[3] = (sa + div255(da * inv)) as u8;
        return;
    }
    let src_alpha = f32::from(src[3]) / 255.0;
    let as_ = src_alpha * opacity;
    if as_ <= 0.0 {
        return;
    }
    let ab = f32::from(dst[3]) / 255.0;
    let ar = as_ + ab - as_ * ab;
    if ar <= 0.0 {
        return;
    }
    for c in 0..3 {
        let cs = f32::from(src[c]) / 255.0 / src_alpha;
        let cb = if ab > 0.0 {
            f32::from(dst[c]) / 255.0 / ab
        } else {
            0.0
        };
        let blended = match blend {
            Blend::Normal => cs,
            Blend::Multiply => cs * cb,
            Blend::Screen => cs + cb - cs * cb,
            Blend::Overlay => {
                if cb < 0.5 {
                    2.0 * cs * cb
                } else {
                    1.0 - 2.0 * (1.0 - cs) * (1.0 - cb)
                }
            }
        };
        let straight = (1.0 - as_) * cb + as_ * blended;
        dst[c] = (straight * ar * 255.0).round().clamp(0.0, 255.0) as u8;
    }
    dst[3] = (ar * 255.0).round().clamp(0.0, 255.0) as u8;
}

/// Recolour one rectangle of a frame with a tint, keeping each pixel's alpha. A ghost on the
/// light table takes the tint's colour: multiplying would leave a graphite line black.
pub fn tint_rect(frame: &mut Frame, bounds: Rect, colour: Color) {
    let Some(rect) = bounds.clamp_to(frame.size()) else {
        return;
    };
    let t = colour.premultiplied();
    for y in rect.y..rect.bottom() {
        let row = y as usize * frame.width as usize;
        for x in rect.x..rect.right() {
            let i = (row + x as usize) * 4;
            let alpha = u16::from(frame.rgba[i + 3]);
            frame.rgba[i] = (u16::from(t[0]) * alpha / 255) as u8;
            frame.rgba[i + 1] = (u16::from(t[1]) * alpha / 255) as u8;
            frame.rgba[i + 2] = (u16::from(t[2]) * alpha / 255) as u8;
        }
    }
}

/// The editor's field guide: the field's edge, its centre, and the action and title safe areas.
pub fn draw_guides(out: &mut Frame, film: &Film, scene: &Scene, frame: u32) {
    let transform = crate::track::Track::field_transform(film, scene, frame, out.size());
    let field = film.field;
    let edge = Color::rgba(120, 160, 220, 150);
    let safe = Color::rgba(220, 180, 120, 110);
    let rect = Rect::new(0, 0, field.w, field.h);
    stroke_rect(out, &transform, rect, edge);
    let centre = Point::new(field.w as f32 / 2.0, field.h as f32 / 2.0);
    let tick = field.w as f32 * 0.02;
    stroke_line(
        out,
        &transform,
        Point::new(centre.x - tick, centre.y),
        Point::new(centre.x + tick, centre.y),
        edge,
    );
    stroke_line(
        out,
        &transform,
        Point::new(centre.x, centre.y - tick),
        Point::new(centre.x, centre.y + tick),
        edge,
    );
    for margin in [scene.camera.safe_action, scene.camera.safe_title] {
        if margin <= 0.0 || margin >= 0.5 {
            continue;
        }
        let inset_x = (field.w as f32 * margin) as u32;
        let inset_y = (field.h as f32 * margin) as u32;
        if field.w <= inset_x * 2 || field.h <= inset_y * 2 {
            continue;
        }
        stroke_rect(
            out,
            &transform,
            Rect::new(
                inset_x as i32,
                inset_y as i32,
                field.w - inset_x * 2,
                field.h - inset_y * 2,
            ),
            safe,
        );
    }
}

/// The peg bar's three holes, drawn where the paper's registration sits.
pub fn draw_pegbar(out: &mut Frame, film: &Film, scene: &Scene, frame: u32) {
    if !film.pegbar.visible {
        return;
    }
    let transform = crate::track::Track::field_transform(film, scene, frame, out.size());
    let peg = film.pegbar;
    let colour = Color::rgba(60, 60, 70, 200);
    for dx in [-peg.peg_spacing, 0.0, peg.peg_spacing] {
        fill_circle(
            out,
            &transform,
            Point::new(peg.center.x + dx, peg.center.y),
            peg.hole_radius.max(1.0),
            colour,
        );
    }
}

fn put(out: &mut Frame, x: i32, y: i32, colour: Color) {
    if x < 0 || y < 0 || x >= out.width as i32 || y >= out.height as i32 {
        return;
    }
    let i = (y as usize * out.width as usize + x as usize) * 4;
    composite_pixel(
        &mut out.rgba[i..i + 4],
        colour.premultiplied(),
        1.0,
        Blend::Normal,
    );
}

fn stroke_line(out: &mut Frame, transform: &Transform, from: Point, to: Point, colour: Color) {
    let a = transform.apply(from);
    let b = transform.apply(to);
    let steps = a.dist(b).ceil().max(1.0) as i32;
    for i in 0..=steps {
        let t = i as f32 / steps as f32;
        let p = a.lerp(b, t);
        put(out, p.x.floor() as i32, p.y.floor() as i32, colour);
    }
}

fn stroke_rect(out: &mut Frame, transform: &Transform, rect: Rect, colour: Color) {
    let x0 = rect.x as f32;
    let y0 = rect.y as f32;
    let x1 = rect.right() as f32;
    let y1 = rect.bottom() as f32;
    stroke_line(
        out,
        transform,
        Point::new(x0, y0),
        Point::new(x1, y0),
        colour,
    );
    stroke_line(
        out,
        transform,
        Point::new(x1, y0),
        Point::new(x1, y1),
        colour,
    );
    stroke_line(
        out,
        transform,
        Point::new(x1, y1),
        Point::new(x0, y1),
        colour,
    );
    stroke_line(
        out,
        transform,
        Point::new(x0, y1),
        Point::new(x0, y0),
        colour,
    );
}

fn fill_circle(out: &mut Frame, transform: &Transform, centre: Point, radius: f32, colour: Color) {
    let at = transform.apply(centre);
    let scale = (transform.a.hypot(transform.b)).max(0.01);
    let r = radius * scale;
    let from_x = (at.x - r).floor() as i32;
    let to_x = (at.x + r).ceil() as i32;
    let from_y = (at.y - r).floor() as i32;
    let to_y = (at.y + r).ceil() as i32;
    for y in from_y..=to_y {
        for x in from_x..=to_x {
            let dx = x as f32 + 0.5 - at.x;
            let dy = y as f32 + 0.5 - at.y;
            if dx * dx + dy * dy <= r * r {
                put(out, x, y, colour);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache::SourceTile;

    fn source(size: Size, pixel: [u8; 4]) -> SourceTile {
        let mut data = vec![0u8; size.area() as usize * 4];
        for px in data.chunks_exact_mut(4) {
            px.copy_from_slice(&pixel);
        }
        SourceTile {
            read: size.as_rect(),
            core: size.as_rect(),
            size,
            data,
        }
    }

    #[test]
    fn source_over_puts_the_source_on_top() {
        let mut dst = [0u8, 0, 0, 0];
        composite_pixel(&mut dst, [255, 0, 0, 255], 1.0, Blend::Normal);
        assert_eq!(dst, [255, 0, 0, 255]);
    }

    #[test]
    fn opacity_and_alpha_blend() {
        let mut dst = [0u8, 0, 0, 255];
        composite_pixel(&mut dst, [255, 255, 255, 255], 0.5, Blend::Normal);
        assert!((dst[0] as i32 - 128).abs() <= 1, "{dst:?}");
        assert_eq!(dst[3], 255);
    }

    #[test]
    fn multiply_darkens_and_screen_lightens() {
        let mut dst = [128u8, 128, 128, 255];
        composite_pixel(&mut dst, [128, 128, 128, 255], 1.0, Blend::Multiply);
        assert!(dst[0] < 128, "multiply is darker: {}", dst[0]);
        let mut dst = [128u8, 128, 128, 255];
        composite_pixel(&mut dst, [128, 128, 128, 255], 1.0, Blend::Screen);
        assert!(dst[0] > 128, "screen is lighter: {}", dst[0]);
    }

    #[test]
    fn a_transparent_source_changes_nothing() {
        let mut dst = [10u8, 20, 30, 255];
        composite_pixel(&mut dst, [0, 0, 0, 0], 1.0, Blend::Normal);
        assert_eq!(dst, [10, 20, 30, 255]);
    }

    #[test]
    fn an_identity_transform_copies_the_tile() {
        let tile = source(Size::new(4, 4), [10, 20, 30, 255]);
        let rendered = build_rendered(&tile, Transform::IDENTITY, Size::new(8, 8)).expect("tile");
        assert_eq!(
            (rendered.x, rendered.y, rendered.w, rendered.h),
            (0, 0, 4, 4)
        );
        assert!(rendered.opaque);
        assert_eq!(&rendered.rgba[..4], &[10, 20, 30, 255]);
    }

    #[test]
    fn sampling_outside_a_tile_is_transparent_and_inside_keeps_the_colour() {
        let tile = source(Size::new(4, 4), [40, 80, 120, 255]);
        // Scale by two: every source pixel covers a two-by-two output block.
        let rendered =
            build_rendered(&tile, Transform::scale(2.0, 2.0), Size::new(8, 8)).expect("tile");
        assert_eq!(
            (rendered.x, rendered.y, rendered.w, rendered.h),
            (0, 0, 8, 8)
        );
        assert_eq!(&rendered.rgba[..4], &[40, 80, 120, 255]);
        // Shifting right leaves the first column transparent.
        let shifted =
            build_rendered(&tile, Transform::translate(1.0, 0.0), Size::new(8, 4)).expect("tile");
        assert_eq!((shifted.x, shifted.w), (1, 4));
        assert_eq!(shifted.rgba[3], 255);
    }

    #[test]
    fn neighbouring_tiles_agree_on_which_of_them_draws_an_output_pixel() {
        use crate::cache::TILE;

        // A strip of opaque paint as wide as a 1080p field, cut into tiles as the compositor
        // cuts it, through a camera 91 frames into the library's Kite film at 1280 pixels wide.
        // The centre of output column 953 falls 0.0005 of a drawing pixel short of the edge
        // between the tiles at 1344 and 1408.
        let size = Size::new(1920, 8);
        let transform = Transform {
            a: 0.699_777_36,
            b: 0.0,
            c: 0.0,
            d: 0.699_777_36,
            tx: -31.786_255,
            ty: 0.0,
        };
        let out = Size::new(1280, 6);
        let mut drawn = vec![0u8; out.area() as usize];
        for tx in 0..size.w / TILE {
            let core = Rect::new((tx * TILE) as i32, 0, TILE, size.h);
            let x = (core.x - 1).max(0);
            let right = (core.right() + 1).min(size.w as i32);
            let read = Rect::new(x, 0, (right - x) as u32, size.h);
            let tile = SourceTile {
                read,
                core,
                size,
                data: [40, 80, 120, 255].repeat(read.area() as usize),
            };
            let Some(rendered) = build_rendered(&tile, transform, out) else {
                continue;
            };
            for y in 0..rendered.h {
                for x in 0..rendered.w {
                    let alpha = rendered.rgba[((y * rendered.w + x) * 4 + 3) as usize];
                    assert!(
                        alpha == 0 || alpha == 255,
                        "opaque paint sampled to alpha {alpha}"
                    );
                    if alpha == 255 {
                        drawn[((rendered.y + y) * out.w + rendered.x + x) as usize] += 1;
                    }
                }
            }
        }
        // The strip is wider and taller than the output through this camera, so every output
        // pixel is inside the paint and exactly one tile must draw it.
        for y in 0..out.h {
            for x in 0..out.w {
                assert_eq!(
                    drawn[(y * out.w + x) as usize],
                    1,
                    "output pixel ({x}, {y}) should be drawn by exactly one tile"
                );
            }
        }
    }

    #[test]
    fn tint_recolours_and_keeps_alpha() {
        let mut frame = Frame::new(1, 1);
        frame.rgba = vec![255, 255, 255, 128];
        tint_rect(&mut frame, Rect::new(0, 0, 1, 1), Color::rgb(0, 0, 255));
        assert_eq!(frame.rgba, vec![0, 0, 128, 128]);
        let mut black = Frame::new(1, 1);
        black.rgba = vec![0, 0, 0, 255];
        tint_rect(&mut black, Rect::new(0, 0, 1, 1), Color::rgb(64, 132, 214));
        assert_eq!(
            black.rgba,
            vec![64, 132, 214, 255],
            "a graphite line takes the tint"
        );
    }
}
