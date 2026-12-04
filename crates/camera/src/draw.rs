//! Pixel work for the compositor: sampling a drawing through the camera, compositing it, and
//! drawing the editor's overlays.

use pegbar_core::prelude::*;

/// Read a drawing and draw it into `out` through `transform`, with `opacity` and `blend`.
/// `scratch` is reused for the drawing's pixels.
pub fn blit(
    raster: &dyn Raster,
    transform: &Transform,
    opacity: f32,
    blend: Blend,
    scratch: &mut Frame,
    out: &mut Frame,
) -> Result<()> {
    if opacity <= 0.0 {
        return Ok(());
    }
    let Some(inverse) = transform.invert() else {
        return Ok(());
    };
    let source = raster.size();
    scratch.width = source.w;
    scratch.height = source.h;
    scratch.rgba.clear();
    scratch.rgba.resize(source.area() as usize * 4, 0);
    raster.read_rect(source.as_rect(), &mut scratch.rgba)?;

    // Only the part of the output the drawing can reach is worth visiting.
    let corners = [
        Point::new(0.0, 0.0),
        Point::new(source.w as f32, 0.0),
        Point::new(0.0, source.h as f32),
        Point::new(source.w as f32, source.h as f32),
    ]
    .map(|p| transform.apply(p));
    let min_x = corners.iter().map(|p| p.x).fold(f32::MAX, f32::min);
    let max_x = corners.iter().map(|p| p.x).fold(f32::MIN, f32::max);
    let min_y = corners.iter().map(|p| p.y).fold(f32::MAX, f32::min);
    let max_y = corners.iter().map(|p| p.y).fold(f32::MIN, f32::max);
    let x0 = min_x.floor().max(0.0) as u32;
    let y0 = min_y.floor().max(0.0) as u32;
    let x1 = (max_x.ceil().max(0.0) as u32).min(out.width);
    let y1 = (max_y.ceil().max(0.0) as u32).min(out.height);
    if x1 <= x0 || y1 <= y0 {
        return Ok(());
    }

    for y in y0..y1 {
        for x in x0..x1 {
            let at = inverse.apply(Point::new(x as f32 + 0.5, y as f32 + 0.5));
            let sample = sample(&scratch.rgba, source, at);
            if sample[3] == 0 {
                continue;
            }
            let i = (y as usize * out.width as usize + x as usize) * 4;
            composite_pixel(&mut out.rgba[i..i + 4], sample, opacity, blend);
        }
    }
    Ok(())
}

/// Bilinear sample of a premultiplied RGBA buffer at a point in drawing pixels.
fn sample(data: &[u8], size: Size, at: Point) -> [u8; 4] {
    let fx = at.x - 0.5;
    let fy = at.y - 0.5;
    if fx < -0.5 || fy < -0.5 || fx > size.w as f32 - 0.5 || fy > size.h as f32 - 0.5 {
        return [0; 4];
    }
    let x0 = fx.floor() as i32;
    let y0 = fy.floor() as i32;
    let tx = fx - x0 as f32;
    let ty = fy - y0 as f32;
    let at_px = |x: i32, y: i32| -> [f32; 4] {
        let cx = x.clamp(0, size.w as i32 - 1) as usize;
        let cy = y.clamp(0, size.h as i32 - 1) as usize;
        let i = (cy * size.w as usize + cx) * 4;
        [
            f32::from(data[i]),
            f32::from(data[i + 1]),
            f32::from(data[i + 2]),
            f32::from(data[i + 3]),
        ]
    };
    let mut out = [0f32; 4];
    for (channel, value) in out.iter_mut().enumerate() {
        let a = at_px(x0, y0)[channel];
        let b = at_px(x0 + 1, y0)[channel];
        let c = at_px(x0, y0 + 1)[channel];
        let d = at_px(x0 + 1, y0 + 1)[channel];
        let top = a + (b - a) * tx;
        let bottom = c + (d - c) * tx;
        *value = top + (bottom - top) * ty;
    }
    [
        out[0].round().clamp(0.0, 255.0) as u8,
        out[1].round().clamp(0.0, 255.0) as u8,
        out[2].round().clamp(0.0, 255.0) as u8,
        out[3].round().clamp(0.0, 255.0) as u8,
    ]
}

/// Composite one premultiplied source pixel over one premultiplied destination pixel.
pub fn composite_pixel(dst: &mut [u8], src: [u8; 4], opacity: f32, blend: Blend) {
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
        let cs = if src_alpha > 0.0 {
            f32::from(src[c]) / 255.0 / src_alpha
        } else {
            0.0
        };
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

/// Composite a whole frame over `out`.
pub fn composite(src: &Frame, opacity: f32, blend: Blend, out: &mut Frame) {
    if src.width != out.width || src.height != out.height {
        return;
    }
    for (dst, source) in out.rgba.chunks_exact_mut(4).zip(src.rgba.chunks_exact(4)) {
        let px = [source[0], source[1], source[2], source[3]];
        if px[3] == 0 {
            continue;
        }
        composite_pixel(dst, px, opacity, blend);
    }
}

/// Recolour a frame with a tint, keeping each pixel's alpha. A ghost on the light table takes
/// the tint's colour: multiplying would leave a graphite line black.
pub fn tint(frame: &mut Frame, colour: Color) {
    let t = colour.premultiplied();
    for px in frame.rgba.chunks_exact_mut(4) {
        let alpha = u16::from(px[3]);
        px[0] = (u16::from(t[0]) * alpha / 255) as u8;
        px[1] = (u16::from(t[1]) * alpha / 255) as u8;
        px[2] = (u16::from(t[2]) * alpha / 255) as u8;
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
    fn sampling_outside_the_drawing_is_transparent() {
        let data = vec![255u8; 4 * 4 * 4];
        assert_eq!(
            sample(&data, Size::new(4, 4), Point::new(-2.0, 1.0)),
            [0; 4]
        );
        assert_eq!(sample(&data, Size::new(4, 4), Point::new(9.0, 1.0)), [0; 4]);
        assert_eq!(sample(&data, Size::new(4, 4), Point::new(2.0, 2.0))[3], 255);
    }

    #[test]
    fn tint_recolours_and_keeps_alpha() {
        let mut frame = Frame::new(1, 1);
        frame.rgba = vec![255, 255, 255, 128];
        tint(&mut frame, Color::rgb(0, 0, 255));
        assert_eq!(frame.rgba, vec![0, 0, 128, 128]);
        let mut black = Frame::new(1, 1);
        black.rgba = vec![0, 0, 0, 255];
        tint(&mut black, Color::rgb(64, 132, 214));
        assert_eq!(
            black.rgba,
            vec![64, 132, 214, 255],
            "a graphite line takes the tint"
        );
    }
}
