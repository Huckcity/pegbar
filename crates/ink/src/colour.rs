//! Colour models: what "the same colour" means, decided in a perceptual space.
//!
//! Recolouring used to compare the largest channel difference between two premultiplied bytes.
//! That measure treats a step of one in red as the same size as a step of one in green, which the
//! eye does not: a fill sitting at the edge of a tolerance band would recolor in one hue and not
//! in another. This module converts sRGB to CIELAB and compares CIE76 ΔE, so a tolerance means
//! roughly the same thing across the palette.

use pegbar_core::prelude::*;

use crate::{commit, content_rect, read_rect};

/// The perceptual distance between two colours, CIE76 ΔE in CIELAB (0 is identical, 100 is
/// opposite).
pub(crate) fn delta_e(a: Color, b: Color) -> f32 {
    let (a, b) = (lab(a), lab(b));
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

/// A pixel's straight (unpremultiplied) colour.
pub(crate) fn straight(px: &[u8]) -> Color {
    if px[3] == 0 {
        return Color::TRANSPARENT;
    }
    let alpha = u16::from(px[3]);
    let channel = |value: u8| ((u16::from(value) * 255 + alpha / 2) / alpha).min(255) as u8;
    Color::rgba(channel(px[0]), channel(px[1]), channel(px[2]), px[3])
}

/// True when a pixel is within `tolerance` ΔE of `from`.
///
/// A pixel's alpha does not enter the comparison: an anti-aliased edge is the same colour at a
/// lower coverage, and recolouring must carry it along or leave a fringe of the old colour. A
/// fully transparent pixel only matches a fully transparent `from`.
fn near(pixel: Color, from: Color, tolerance: f32) -> bool {
    if from.a == 0 {
        return pixel.a < 8;
    }
    if pixel.a < 8 {
        return false;
    }
    delta_e(pixel, from) <= tolerance.max(0.0)
}

/// Replace every colour within `tolerance` of `from` with `to` across a scope.
pub(crate) fn recolour(
    film: &mut Film,
    rasters: &mut dyn RasterStore,
    from: Color,
    to: Color,
    tolerance: f32,
    scope: RecolourScope,
) -> Result<Op> {
    let mut ops = Vec::new();
    for (drawing, channel) in targets(film, rasters, scope)? {
        let (rect, before) = {
            let raster = rasters
                .raster(drawing, channel)
                .ok_or(PegbarError::NoSuchDrawing(drawing))?;
            let Some(content) = content_rect(raster) else {
                continue;
            };
            let before = read_rect(raster, content)?;
            (content, before)
        };
        let mut after = before.clone();
        for (index, px) in after.chunks_exact_mut(4).enumerate() {
            let src = &before[index * 4..index * 4 + 4];
            if !near(straight(src), from, tolerance) {
                continue;
            }
            // Keep the pixel's coverage, so the shape of an anti-aliased flat survives.
            let alpha = ((u16::from(src[3]) * u16::from(to.a) + 127) / 255) as u8;
            for (c, value) in [to.r, to.g, to.b].into_iter().enumerate() {
                px[c] = ((u16::from(value) * u16::from(alpha) + 127) / 255) as u8;
            }
            px[3] = alpha;
        }
        let op = commit(
            rasters,
            RasterTarget { drawing, channel },
            rect,
            &before,
            &after,
        )?;
        if let Op::RasterPatch(patch) = &op {
            if !patch.is_empty() {
                ops.push(op);
            }
        }
    }
    Ok(Op::Compound(ops))
}

/// Every raster a scope names that actually exists.
fn targets(
    film: &Film,
    rasters: &dyn RasterStore,
    scope: RecolourScope,
) -> Result<Vec<(DrawingId, Channel)>> {
    // A named channel is taken at its word: a missing raster is an error, not a silent no-op.
    let mut targets = Vec::new();
    match scope {
        RecolourScope::Channel(drawing, channel) => targets.push((drawing, channel)),
        RecolourScope::Plane(scene, plane) => {
            let plane = film
                .plane(scene, plane)
                .ok_or(PegbarError::NoSuchPlane(plane))?;
            for drawing in plane.drawings() {
                for channel in Channel::ALL {
                    if rasters.contains(drawing, channel) {
                        targets.push((drawing, channel));
                    }
                }
            }
        }
        RecolourScope::Scene(scene) => {
            let scene = film.scene(scene).ok_or(PegbarError::NoSuchScene(scene))?;
            for drawing in scene.planes.iter().flat_map(Plane::drawings) {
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
    Ok(targets)
}

/// sRGB to CIELAB with a D65 white point.
fn lab(color: Color) -> [f32; 3] {
    let linear = |value: u8| {
        let v = f32::from(value) / 255.0;
        if v <= 0.040_45 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    let (r, g, b) = (linear(color.r), linear(color.g), linear(color.b));
    let x = 0.412_456_4 * r + 0.357_576_1 * g + 0.180_437_5 * b;
    let y = 0.212_672_9 * r + 0.715_152_2 * g + 0.072_175 * b;
    let z = 0.019_333_9 * r + 0.119_192 * g + 0.950_304_1 * b;
    let f = |t: f32| {
        if t > 0.008_856 {
            t.cbrt()
        } else {
            7.787 * t + 16.0 / 116.0
        }
    };
    let (fx, fy, fz) = (f(x / 0.950_47), f(y), f(z / 1.088_83));
    [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn perceptual_distance_matches_what_the_eye_says() {
        assert_eq!(delta_e(Color::rgb(255, 0, 0), Color::rgb(255, 0, 0)), 0.0);
        assert!(delta_e(Color::rgb(255, 0, 0), Color::rgb(0, 0, 255)) > 50.0);
        assert!(
            delta_e(Color::rgb(255, 0, 0), Color::rgb(250, 4, 4)) < 5.0,
            "a red and a slightly darker red are far apart"
        );
        // Black and white are as far apart as two colours get.
        assert!(delta_e(Color::BLACK, Color::WHITE) > 95.0);
    }

    #[test]
    fn tolerance_is_perceptual_not_per_channel() {
        let red = Color::rgb(255, 0, 0);
        assert!(near(Color::rgb(250, 4, 4), red, 8.0));
        assert!(!near(Color::rgb(200, 0, 0), red, 8.0));
        assert!(!near(Color::rgb(0, 0, 255), red, 8.0));
        assert!(near(Color::TRANSPARENT, Color::TRANSPARENT, 8.0));
        assert!(!near(Color::TRANSPARENT, red, 8.0));
    }

    #[test]
    fn straight_undoes_premultiplication() {
        let straight = straight(&[100, 50, 25, 128]);
        assert_eq!(straight.a, 128);
        assert!((i16::from(straight.r) - 199).abs() <= 1, "{straight:?}");
        assert_eq!(straight.g, 100);
        assert_eq!(straight.b, 50);
    }
}
