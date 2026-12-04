//! Turning a pencil channel into a clean ink line, in place.

use pegbar_core::prelude::*;

/// The thickest a cleanup will make a line. Heavier than this is a brush stroke, not a cleaned
/// line, and it keeps the pass bounded when a script passes a silly number.
const MAX_DILATE: f32 = 32.0;

/// The smoothing amount, safe for a hostile or absent value.
fn smooth_amount(opts: &CleanOpts) -> f32 {
    if opts.smooth.is_finite() {
        opts.smooth.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// The dilation amount, safe for a hostile or absent value.
fn dilate_amount(opts: &CleanOpts) -> f32 {
    if opts.dilate.is_finite() {
        opts.dilate.clamp(0.0, MAX_DILATE)
    } else {
        0.0
    }
}

/// How far a cleanup's kernels reach from the pigment they touch, in pixels.
pub(crate) fn kernel_reach(opts: &CleanOpts) -> u32 {
    let smooth = smooth_amount(opts);
    let blur = if smooth > 0.0 {
        (smooth * 2.0).round().max(1.0) as u32
    } else {
        0
    };
    blur + dilate_amount(opts).ceil() as u32
}

/// Threshold, smooth, thicken and recolour a channel's pixels.
///
/// The order is the one the artist asks for: faint graphite goes first, the survivor's jaggies are
/// softened, the line is brought back to weight, and finally every surviving pixel takes the ink
/// colour. Because the pixels come from one place and go to another in a single pass, the caller
/// can hand the before and after straight to a [`RasterPatch`] and undo is exact.
pub(crate) fn cleaned(before: &[u8], size: Size, opts: &CleanOpts) -> Vec<u8> {
    let mut work = before.to_vec();

    // 1. Threshold. Below the cut is paper, not a lighter line.
    for px in work.chunks_exact_mut(4) {
        if px[3] < opts.threshold {
            px.fill(0);
        }
    }

    // 2. Smooth. A blur blended in by `smooth` takes the stair-steps off a hand-drawn edge without
    // moving the line's centre.
    let smooth = smooth_amount(opts);
    if smooth > 0.0 {
        let radius = (smooth * 2.0).round().max(1.0) as i32;
        let blurred = box_blur(&work, size, radius);
        for (out, soft) in work.chunks_exact_mut(4).zip(blurred.chunks_exact(4)) {
            for c in 0..4 {
                out[c] = (f32::from(out[c]) * (1.0 - smooth) + f32::from(soft[c]) * smooth)
                    .round()
                    .clamp(0.0, 255.0) as u8;
            }
        }
    }

    // 3. Dilate. `dilate` is in pixels and may be fractional; the coverage ramp keeps the new edge
    // soft instead of stair-stepped.
    let mut out = soft_dilate(&work, size, dilate_amount(opts));

    // 4. Recolour. One ink colour, multiplied by each pixel's coverage.
    let ink = opts.color;
    for px in out.chunks_exact_mut(4) {
        let alpha = ((u16::from(px[3]) * u16::from(ink.a) + 127) / 255) as u8;
        let channel = |value: u8| ((u16::from(value) * u16::from(alpha) + 127) / 255) as u8;
        px[0] = channel(ink.r);
        px[1] = channel(ink.g);
        px[2] = channel(ink.b);
        px[3] = alpha;
    }
    out
}

/// A separable box blur over premultiplied RGBA, edges extended.
fn box_blur(data: &[u8], size: Size, radius: i32) -> Vec<u8> {
    let w = size.w as i32;
    let h = size.h as i32;
    let span = (2 * radius + 1) as u32;
    let mut horizontal = vec![0u8; data.len()];
    for y in 0..h {
        for x in 0..w {
            let mut sum = [0u32; 4];
            for dx in -radius..=radius {
                let sx = (x + dx).clamp(0, w - 1);
                let index = (y * w + sx) as usize * 4;
                for (c, total) in sum.iter_mut().enumerate() {
                    *total += u32::from(data[index + c]);
                }
            }
            let index = (y * w + x) as usize * 4;
            for (c, total) in sum.iter().enumerate() {
                horizontal[index + c] = ((*total + span / 2) / span) as u8;
            }
        }
    }
    let mut out = vec![0u8; data.len()];
    for y in 0..h {
        for x in 0..w {
            let mut sum = [0u32; 4];
            for dy in -radius..=radius {
                let sy = (y + dy).clamp(0, h - 1);
                let index = (sy * w + x) as usize * 4;
                for (c, total) in sum.iter_mut().enumerate() {
                    *total += u32::from(horizontal[index + c]);
                }
            }
            let index = (y * w + x) as usize * 4;
            for (c, total) in sum.iter().enumerate() {
                out[index + c] = ((*total + span / 2) / span) as u8;
            }
        }
    }
    out
}

/// Grow pigment outwards by `amount` pixels, keeping fractional thickness as coverage.
fn soft_dilate(data: &[u8], size: Size, amount: f32) -> Vec<u8> {
    if amount <= 0.0 {
        return data.to_vec();
    }
    let w = size.w as i32;
    let h = size.h as i32;
    let reach = amount.ceil() as i32;
    let mut out = vec![0u8; data.len()];
    for y in 0..h {
        for x in 0..w {
            let mut best = 0.0f32;
            let mut source = None;
            for dy in -reach..=reach {
                for dx in -reach..=reach {
                    let distance = ((dx * dx + dy * dy) as f32).sqrt();
                    let coverage = (amount + 1.0 - distance).clamp(0.0, 1.0);
                    if coverage <= 0.0 {
                        continue;
                    }
                    let nx = x + dx;
                    let ny = y + dy;
                    if nx < 0 || ny < 0 || nx >= w || ny >= h {
                        continue;
                    }
                    let index = (ny * w + nx) as usize;
                    let alpha = f32::from(data[index * 4 + 3]) * coverage;
                    if alpha > best {
                        best = alpha;
                        source = Some(index);
                    }
                }
            }
            let index = (y * w + x) as usize * 4;
            out[index + 3] = best.round().clamp(0.0, 255.0) as u8;
            if let Some(source) = source {
                let source_alpha = data[source * 4 + 3];
                if source_alpha > 0 && out[index + 3] > 0 {
                    let scale = f32::from(out[index + 3]) / f32::from(source_alpha);
                    for c in 0..3 {
                        out[index + c] = (f32::from(data[source * 4 + c]) * scale)
                            .round()
                            .clamp(0.0, 255.0) as u8;
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A 16 by 16 canvas with a four by four opaque grey block at (4,4) and a faint pixel far off.
    fn pencil() -> (Size, Vec<u8>) {
        let size = Size::new(16, 16);
        let mut data = vec![0u8; size.area() as usize * 4];
        for y in 4..8usize {
            for x in 4..8usize {
                let index = (y * 16 + x) * 4;
                data[index..index + 4].copy_from_slice(&[180, 180, 180, 255]);
            }
        }
        let faint = (12 * 16 + 12) * 4;
        data[faint..faint + 4].copy_from_slice(&[200, 200, 200, 40]);
        (size, data)
    }

    fn alpha(data: &[u8], x: usize, y: usize) -> u8 {
        data[(y * 16 + x) * 4 + 3]
    }

    #[test]
    fn threshold_drops_faint_graphite_and_keeps_the_line() {
        let (size, data) = pencil();
        let opts = CleanOpts {
            threshold: 96,
            smooth: 0.0,
            dilate: 0.0,
            color: Color::BLACK,
        };
        let out = cleaned(&data, size, &opts);
        assert_eq!(alpha(&out, 12, 12), 0, "a faint pencil mark survived");
        assert_eq!(
            &out[(5 * 16 + 5) * 4..(5 * 16 + 5) * 4 + 4],
            &[0, 0, 0, 255]
        );
    }

    #[test]
    fn clean_lines_recolours_every_surviving_pixel_to_the_ink() {
        let (size, data) = pencil();
        let opts = CleanOpts {
            threshold: 96,
            smooth: 0.0,
            dilate: 0.0,
            color: Color::rgb(20, 40, 200),
        };
        let out = cleaned(&data, size, &opts);
        for index in 0..16 * 16 {
            let px = &out[index * 4..index * 4 + 4];
            if px[3] == 0 {
                continue;
            }
            assert_eq!(
                &px[..3],
                &[20, 40, 200],
                "pixel {index} kept its pencil grey"
            );
        }
    }

    #[test]
    fn smoothing_softens_a_hard_edge() {
        let size = Size::new(16, 16);
        let mut data = vec![0u8; 16 * 16 * 4];
        let index = (8 * 16 + 8) * 4;
        data[index..index + 4].copy_from_slice(&[0, 0, 0, 255]);
        let opts = CleanOpts {
            threshold: 1,
            smooth: 1.0,
            dilate: 0.0,
            color: Color::BLACK,
        };
        let out = cleaned(&data, size, &opts);
        assert!(alpha(&out, 8, 8) < 255, "the pixel was not softened");
        assert!(alpha(&out, 8, 8) > 0, "the line vanished");
        assert!(alpha(&out, 7, 8) > 0, "the softening did not spread");
    }

    #[test]
    fn dilation_thickens_by_the_asked_pixels() {
        let size = Size::new(16, 16);
        let mut data = vec![0u8; 16 * 16 * 4];
        let index = (8 * 16 + 8) * 4;
        data[index..index + 4].copy_from_slice(&[0, 0, 0, 255]);
        let opts = CleanOpts {
            threshold: 1,
            smooth: 0.0,
            dilate: 1.0,
            color: Color::BLACK,
        };
        let out = cleaned(&data, size, &opts);
        assert_eq!(alpha(&out, 9, 8), 255, "the line did not thicken");
        assert_eq!(alpha(&out, 8, 8), 255, "the line moved");
        assert_eq!(
            alpha(&out, 10, 8),
            0,
            "the line thickened further than asked"
        );
        assert_eq!(alpha(&out, 9, 9), 149, "the diagonal corner is not soft");
    }

    #[test]
    fn a_fractional_dilation_adds_partial_coverage() {
        let size = Size::new(16, 16);
        let mut data = vec![0u8; 16 * 16 * 4];
        let index = (8 * 16 + 8) * 4;
        data[index..index + 4].copy_from_slice(&[0, 0, 0, 255]);
        let opts = CleanOpts {
            threshold: 1,
            smooth: 0.0,
            dilate: 0.25,
            color: Color::BLACK,
        };
        let out = cleaned(&data, size, &opts);
        assert_eq!(alpha(&out, 8, 8), 255);
        assert_eq!(alpha(&out, 9, 8), 64, "a quarter pixel is not a quarter");
    }
}
