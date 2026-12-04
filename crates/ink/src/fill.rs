//! The flood fill: a region, the colour it reads and the colour it lays down.

use std::collections::VecDeque;

use pegbar_core::prelude::*;

use crate::gap::close_gaps;
use crate::{commit, distance, fill_colour, line_mask, read_all, FillStyle, LINE_ALPHA};

/// Flood a region of `target` with a colour and return the op that reverts it.
pub(crate) fn fill(
    rasters: &mut dyn RasterStore,
    target: RasterTarget,
    at: Point,
    color: Color,
    opts: &FillOpts,
    style: &FillStyle,
) -> Result<Op> {
    let size = rasters
        .size(target.drawing, target.channel)
        .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
    let x0 = at.x.floor() as i32;
    let y0 = at.y.floor() as i32;
    if x0 < 0 || y0 < 0 || x0 >= size.w as i32 || y0 >= size.h as i32 {
        return Err(PegbarError::invalid("the fill starts outside the drawing"));
    }
    let before = {
        let raster = rasters
            .raster(target.drawing, target.channel)
            .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
        read_all(raster)?
    };

    // Line art stops a fill. With `sample_all_channels` the drawing is read as one picture: the
    // ink of one channel closes a fill on another, so a flat painted on the paint channel stays
    // inside a line drawn on the ink channel, and the seed colour is what the picture shows.
    let mut barrier = line_mask(&before, size);
    let mut merged = Vec::new();
    let mut others: Vec<(Channel, Vec<u8>)> = Vec::new();
    if opts.sample_all_channels {
        for channel in Channel::ALL {
            if channel == target.channel {
                continue;
            }
            if let Some(raster) = rasters.raster(target.drawing, channel) {
                others.push((channel, read_all(raster)?));
            }
        }
    }
    // One channel is its own picture: only build the composite when there is another channel to
    // put over or under it.
    if !others.is_empty() {
        merged = vec![0u8; before.len()];
        for channel in [Channel::Paint, Channel::Ink, Channel::Pencil] {
            let data: &[u8] = if channel == target.channel {
                &before
            } else {
                let Some((_, data)) = others.iter().find(|(c, _)| *c == channel) else {
                    continue;
                };
                data
            };
            for (index, px) in data.chunks_exact(4).enumerate() {
                if px[3] >= LINE_ALPHA {
                    barrier[index] = true;
                }
                over(&mut merged[index * 4..index * 4 + 4], px);
            }
        }
    }
    let samples: &[u8] = if merged.is_empty() { &before } else { &merged };

    let closed = close_gaps(&barrier, size, opts.gap_close);
    let barrier = closed.barrier;
    let start = y0 as usize * size.w as usize + x0 as usize;
    if barrier[start] {
        return Err(PegbarError::invalid(
            "the fill starts on a line; click inside the shape you want to fill",
        ));
    }
    let seed = [
        samples[start * 4],
        samples[start * 4 + 1],
        samples[start * 4 + 2],
        samples[start * 4 + 3],
    ];
    let mut filled = vec![false; size.area() as usize];
    if opts.contiguous {
        flood(
            samples,
            &barrier,
            size,
            start,
            &seed,
            opts.tolerance,
            &mut filled,
        );
    } else {
        for (index, flag) in filled.iter_mut().enumerate() {
            *flag = !barrier[index]
                && distance(&samples[index * 4..index * 4 + 4], &seed) <= opts.tolerance;
        }
    }
    // Paint the bridges that touch the filled region, so a closed gap does not leave a hairline of
    // paper showing through the flat.
    plug(&closed.bridge, &mut filled, size);

    let opacity = if opts.opacity.is_finite() {
        opts.opacity.clamp(0.0, 1.0)
    } else {
        1.0
    };
    let feather = opts.feather.max(0.0);
    let weights = if feather > 0.0 {
        Some(feather_weights(&filled, size, feather))
    } else {
        None
    };
    let mut after = before.clone();
    for (index, px) in after.chunks_exact_mut(4).enumerate() {
        if !filled[index] {
            continue;
        }
        let mut alpha = opacity;
        if let Some(weights) = &weights {
            alpha *= weights[index];
        }
        if alpha <= 0.0 {
            continue;
        }
        let x = (index % size.w as usize) as u32;
        let y = (index / size.w as usize) as u32;
        let paint =
            fill_colour(*style, color, x, y, (x0 as f32 + 0.5, y0 as f32 + 0.5)).premultiplied();
        for (c, target_byte) in px.iter_mut().enumerate() {
            *target_byte = (f32::from(paint[c]) * alpha + f32::from(*target_byte) * (1.0 - alpha))
                .round()
                .clamp(0.0, 255.0) as u8;
        }
    }
    commit(rasters, target, size.as_rect(), &before, &after)
}

/// The four-connected region of pixels within `tolerance` of `seed` that the barrier does not cut
/// off from `start`.
fn flood(
    samples: &[u8],
    barrier: &[bool],
    size: Size,
    start: usize,
    seed: &[u8; 4],
    tolerance: u8,
    filled: &mut [bool],
) {
    let w = size.w as usize;
    let mut queue = VecDeque::new();
    filled[start] = true;
    queue.push_back(start);
    while let Some(index) = queue.pop_front() {
        let cx = index % w;
        let cy = index / w;
        for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
            let nx = cx as i32 + dx;
            let ny = cy as i32 + dy;
            if nx < 0 || ny < 0 || nx >= size.w as i32 || ny >= size.h as i32 {
                continue;
            }
            let next = ny as usize * w + nx as usize;
            if filled[next] || barrier[next] {
                continue;
            }
            if distance(&samples[next * 4..next * 4 + 4], seed) > tolerance {
                continue;
            }
            filled[next] = true;
            queue.push_back(next);
        }
    }
}

/// Extend `filled` across the bridge pixels that touch it.
fn plug(bridge: &[bool], filled: &mut [bool], size: Size) {
    let w = size.w as usize;
    let neighbours = |index: usize, filled: &[bool]| -> Vec<usize> {
        let x = (index % w) as i32;
        let y = (index / w) as i32;
        let mut out = Vec::with_capacity(8);
        for dy in -1..=1_i32 {
            for dx in -1..=1_i32 {
                if dx == 0 && dy == 0 {
                    continue;
                }
                let nx = x + dx;
                let ny = y + dy;
                if nx < 0 || ny < 0 || nx >= size.w as i32 || ny >= size.h as i32 {
                    continue;
                }
                let near = ny as usize * w + nx as usize;
                if bridge[near] || filled[near] {
                    out.push(near);
                }
            }
        }
        out
    };
    let mut queue: VecDeque<usize> = VecDeque::new();
    for index in 0..bridge.len() {
        if !bridge[index] || filled[index] {
            continue;
        }
        if neighbours(index, filled).iter().any(|&near| filled[near]) {
            filled[index] = true;
            queue.push_back(index);
        }
    }
    while let Some(index) = queue.pop_front() {
        for next in neighbours(index, filled) {
            if filled[next] || !bridge[next] {
                continue;
            }
            filled[next] = true;
            queue.push_back(next);
        }
    }
}

/// How opaque the fill is at each pixel, ramping from the region's edge to `feather` pixels inside.
fn feather_weights(filled: &[bool], size: Size, feather: f32) -> Vec<f32> {
    let w = size.w as usize;
    let h = size.h as usize;
    let inf = f32::INFINITY;
    let mut dist = vec![inf; filled.len()];
    for y in 0..h {
        for x in 0..w {
            let index = y * w + x;
            if !filled[index] {
                continue;
            }
            let edge = x == 0
                || y == 0
                || x + 1 == w
                || y + 1 == h
                || [(1, 0), (-1, 0), (0, 1), (0, -1)].iter().any(|(dx, dy)| {
                    let nx = x as i32 + dx;
                    let ny = y as i32 + dy;
                    !(0..w as i32).contains(&nx)
                        || !(0..h as i32).contains(&ny)
                        || !filled[ny as usize * w + nx as usize]
                });
            if edge {
                dist[index] = 0.0;
            }
        }
    }
    const DIAGONAL: f32 = std::f32::consts::SQRT_2;
    for y in 0..h {
        for x in 0..w {
            let index = y * w + x;
            if !filled[index] || dist[index] == 0.0 {
                continue;
            }
            let mut best = dist[index];
            for (dx, dy, weight) in [
                (-1, 0, 1.0),
                (0, -1, 1.0),
                (-1, -1, DIAGONAL),
                (1, -1, DIAGONAL),
            ] {
                let nx = x as i32 + dx;
                let ny = y as i32 + dy;
                if nx < 0 || ny < 0 || nx >= w as i32 || ny >= h as i32 {
                    continue;
                }
                let near = ny as usize * w + nx as usize;
                if filled[near] {
                    best = best.min(dist[near] + weight);
                }
            }
            dist[index] = best;
        }
    }
    for y in (0..h).rev() {
        for x in (0..w).rev() {
            let index = y * w + x;
            if !filled[index] || dist[index] == 0.0 {
                continue;
            }
            let mut best = dist[index];
            for (dx, dy, weight) in [
                (1, 0, 1.0),
                (0, 1, 1.0),
                (1, 1, DIAGONAL),
                (-1, 1, DIAGONAL),
            ] {
                let nx = x as i32 + dx;
                let ny = y as i32 + dy;
                if nx < 0 || ny < 0 || nx >= w as i32 || ny >= h as i32 {
                    continue;
                }
                let near = ny as usize * w + nx as usize;
                if filled[near] {
                    best = best.min(dist[near] + weight);
                }
            }
            dist[index] = best;
        }
    }
    dist.iter()
        .map(|&d| ((d + 0.5) / feather).clamp(0.0, 1.0))
        .collect()
}

/// Composite one premultiplied pixel over another, in place. `dst` is what is underneath.
pub(crate) fn over(dst: &mut [u8], src: &[u8]) {
    let alpha = u32::from(src[3]);
    let clear = 255 - alpha;
    for (c, byte) in dst.iter_mut().take(3).enumerate() {
        *byte = (u32::from(src[c]) + (u32::from(*byte) * clear + 127) / 255).min(255) as u8;
    }
    dst[3] = (alpha + (u32::from(dst[3]) * clear + 127) / 255).min(255) as u8;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_solid_pixel_composites_over_a_solid_pixel() {
        let mut dst = [0, 0, 0, 255];
        over(&mut dst, &[255, 0, 0, 255]);
        assert_eq!(dst, [255, 0, 0, 255]);
        let mut clear = [0, 0, 0, 0];
        over(&mut clear, &[0, 0, 128, 128]);
        assert_eq!(clear, [0, 0, 128, 128]);
    }

    #[test]
    fn feather_ramps_from_the_edge_inwards() {
        let size = Size::new(9, 5);
        let filled = vec![true; size.area() as usize];
        let weights = feather_weights(&filled, size, 2.0);
        assert_eq!(weights[0], 0.25, "the corner is mostly transparent");
        assert_eq!(weights[2 * 9 + 4], 1.0, "the middle is opaque");
    }
}
