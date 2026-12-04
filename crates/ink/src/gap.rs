//! Closing gaps in line art without eating the line.
//!
//! The obvious gap closer is to dilate the whole line mask by `gap_close` pixels. It closes gaps,
//! but it also grows every line by that much: a one-pixel line becomes a five-pixel band and a
//! region narrower than the radius disappears, so the fill that follows is painted into a shape
//! the artist never drew.
//!
//! This module looks for the two ends of the same gap instead. Every pair of line pixels close
//! enough to be the two sides of a gap is considered, the straight run between them must be empty,
//! and each pixel must be the *end* of a stroke: its line art must lie behind it, not beside or
//! ahead of it. Two ends that face each other get a one-pixel bridge. Nothing else is added, so a
//! line keeps its weight, a corridor the artist drew open stays open, and a one-pixel line still
//! divides the shape it drew. The bridge is eight-connected and the fill is four-connected, so no
//! fill can slip through the diagonal joint between two bridge pixels. The bridge is painted by
//! the fill, so a closed gap does not leave a hairline of paper showing through the flat.

use std::collections::BTreeSet;

use pegbar_core::prelude::*;

/// A pair of stroke ends, how far apart they are, and where they are, nearest first.
type Candidate = (f32, (i32, i32), (i32, i32));

/// A line mask with its gaps closed.
pub(crate) struct Closed {
    /// The line art plus the bridges: the barrier a fill must not cross.
    pub barrier: Vec<bool>,
    /// The pixels that were added by a bridge. Original line art is never marked here.
    pub bridge: Vec<bool>,
}

/// Bridge the stroke ends of `mask` across gaps up to twice `gap_close` pixels wide.
pub(crate) fn close_gaps(mask: &[bool], size: Size, gap_close: u32) -> Closed {
    let mut closed = Closed {
        barrier: mask.to_vec(),
        bridge: vec![false; mask.len()],
    };
    // A gap two dozen pixels wide is a shape, not a drawing error, and the scan is quadratic in
    // the reach; stop well before it can be asked to walk the whole field.
    let gap_close = gap_close.min(8);
    if gap_close == 0 || size.w < 3 || size.h < 3 {
        return closed;
    }
    let Some(bounds) = mask_bounds(mask, size) else {
        return closed;
    };
    // A gap of `g` empty pixels puts the two stroke ends `g + 1` apart, and a dilation of radius
    // `gap_close` used to close gaps up to `2 * gap_close` wide; keep that reach.
    let reach = 2 * gap_close + 1;
    let mut candidates: Vec<Candidate> = Vec::new();
    for y in bounds.y..bounds.bottom() {
        for x in bounds.x..bounds.right() {
            if !mask[y as usize * size.w as usize + x as usize] {
                continue;
            }
            // A stroke end is always on the boundary of the line art: skip the inside of a solid
            // block, which can be most of a large drawn area.
            if is_interior(mask, size, (x, y)) {
                continue;
            }
            // Each pair of pixels is visited once, from the upper and left one.
            for dy in 0..=reach as i32 {
                let first = if dy == 0 { 1 } else { -(reach as i32) };
                for dx in first..=reach as i32 {
                    let (nx, ny) = (x + dx, y + dy);
                    if nx < 0 || ny < 0 || nx >= size.w as i32 || ny >= size.h as i32 {
                        continue;
                    }
                    if !mask[ny as usize * size.w as usize + nx as usize] {
                        continue;
                    }
                    let distance = ((dx * dx + dy * dy) as f32).sqrt();
                    if distance > reach as f32 || distance < 1.0 {
                        continue;
                    }
                    if !clear_between(mask, size, (x, y), (nx, ny)) {
                        continue;
                    }
                    let toward = (dx as f32 / distance, dy as f32 / distance);
                    if !is_stroke_end(mask, size, (x, y), toward)
                        || !is_stroke_end(mask, size, (nx, ny), (-toward.0, -toward.1))
                    {
                        continue;
                    }
                    candidates.push((distance, (x, y), (nx, ny)));
                }
            }
        }
    }
    // Shortest gap first, so a stroke end closes to the end nearest it rather than to whichever
    // pair happened to be visited first.
    candidates.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut used: BTreeSet<(i32, i32)> = BTreeSet::new();
    for (_, a, b) in candidates {
        if used.contains(&a) || used.contains(&b) {
            continue;
        }
        used.insert(a);
        used.insert(b);
        bridge(&mut closed, size, a, b);
    }
    closed
}

/// True when every neighbour of `p` is line art.
fn is_interior(mask: &[bool], size: Size, p: (i32, i32)) -> bool {
    for dy in -1..=1 {
        for dx in -1..=1 {
            if dx == 0 && dy == 0 {
                continue;
            }
            let (nx, ny) = (p.0 + dx, p.1 + dy);
            if nx < 0 || ny < 0 || nx >= size.w as i32 || ny >= size.h as i32 {
                return false;
            }
            if !mask[ny as usize * size.w as usize + nx as usize] {
                return false;
            }
        }
    }
    true
}

/// The tight bounds of every set pixel, or `None` when the mask is empty.
fn mask_bounds(mask: &[bool], size: Size) -> Option<Rect> {
    let w = size.w as usize;
    let mut min_x = size.w;
    let mut min_y = size.h;
    let mut max_x = 0;
    let mut max_y = 0;
    for (i, &set) in mask.iter().enumerate() {
        if !set {
            continue;
        }
        let x = (i % w) as u32;
        let y = (i / w) as u32;
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x);
        max_y = max_y.max(y);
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

/// True when every pixel strictly between `a` and `b` is empty.
fn clear_between(mask: &[bool], size: Size, a: (i32, i32), b: (i32, i32)) -> bool {
    let (mut x, mut y) = a;
    let (x1, y1) = b;
    let dx = (x1 - x).abs();
    let dy = -(y1 - y).abs();
    let sx = if x < x1 { 1 } else { -1 };
    let sy = if y < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x += sx;
        }
        if e2 <= dx {
            err += dx;
            y += sy;
        }
        if (x, y) == (x1, y1) {
            return true;
        }
        if x < 0 || y < 0 || x >= size.w as i32 || y >= size.h as i32 {
            return false;
        }
        if mask[y as usize * size.w as usize + x as usize] {
            return false;
        }
    }
}

/// True when the line art at `p` ends there, with the stroke running away from `toward`.
///
/// The stroke's local direction is the sum of the offsets to every line pixel in the eight
/// neighbourhood. On the side of a stroke the offsets cancel; at a stroke end they all point back
/// up the stroke, so the sum is the direction the line came from. An end is a pixel whose stroke
/// runs away from the gap.
fn is_stroke_end(mask: &[bool], size: Size, p: (i32, i32), toward: (f32, f32)) -> bool {
    let mut sum = (0.0f32, 0.0f32);
    for dy in -1..=1 {
        for dx in -1..=1 {
            if dx == 0 && dy == 0 {
                continue;
            }
            let (nx, ny) = (p.0 + dx, p.1 + dy);
            if nx < 0 || ny < 0 || nx >= size.w as i32 || ny >= size.h as i32 {
                continue;
            }
            if !mask[ny as usize * size.w as usize + nx as usize] {
                continue;
            }
            sum.0 += dx as f32;
            sum.1 += dy as f32;
        }
    }
    let length = (sum.0 * sum.0 + sum.1 * sum.1).sqrt();
    if length < 0.5 {
        // The line runs level with this pixel: it is a side, not an end.
        return false;
    }
    (sum.0 / length * toward.0 + sum.1 / length * toward.1) <= -0.5
}

/// Draw a one-pixel, eight-connected line from `a` to `b`, marking only the pixels that were not
/// already line art.
fn bridge(closed: &mut Closed, size: Size, a: (i32, i32), b: (i32, i32)) {
    let (mut x, mut y) = a;
    let (x1, y1) = b;
    let dx = (x1 - x).abs();
    let dy = -(y1 - y).abs();
    let sx = if x < x1 { 1 } else { -1 };
    let sy = if y < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        if x >= 0 && y >= 0 && x < size.w as i32 && y < size.h as i32 {
            let i = y as usize * size.w as usize + x as usize;
            if !closed.barrier[i] {
                closed.bridge[i] = true;
            }
            closed.barrier[i] = true;
        }
        if x == x1 && y == y1 {
            return;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x += sx;
        }
        if e2 <= dx {
            err += dx;
            y += sy;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    fn rect_mask(size: Size, lines: &[(i32, i32, u32, u32)]) -> Vec<bool> {
        let mut mask = vec![false; size.area() as usize];
        for &(x, y, w, h) in lines {
            for yy in y..y + h as i32 {
                for xx in x..x + w as i32 {
                    if xx >= 0 && yy >= 0 && xx < size.w as i32 && yy < size.h as i32 {
                        mask[yy as usize * size.w as usize + xx as usize] = true;
                    }
                }
            }
        }
        mask
    }

    #[test]
    fn one_pixel_line_with_a_one_pixel_gap_is_bridged_and_stays_one_pixel_wide() {
        let size = Size::new(24, 24);
        let mut mask = rect_mask(size, &[(10, 0, 1, 24)]);
        mask[11 * 24 + 10] = false;
        let closed = close_gaps(&mask, size, 1);

        assert!(closed.barrier[11 * 24 + 10], "the gap was not closed");
        assert_eq!(
            closed.bridge.iter().filter(|&&set| set).count(),
            1,
            "the bridge added line art outside the gap"
        );
        assert_eq!(
            closed.barrier.iter().filter(|&&set| set).count(),
            mask.iter().filter(|&&set| set).count() + 1,
            "the line was thickened"
        );
    }

    #[test]
    fn a_fill_cannot_walk_past_a_bridge() {
        let size = Size::new(24, 24);
        let mut mask = rect_mask(size, &[(10, 0, 1, 24)]);
        mask[11 * 24 + 10] = false;
        let closed = close_gaps(&mask, size, 1);

        let mut visited = vec![false; mask.len()];
        let mut queue = VecDeque::new();
        visited[11 * 24 + 9] = true;
        queue.push_back((9, 11));
        while let Some((x, y)) = queue.pop_front() {
            for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                let (nx, ny) = (x + dx, y + dy);
                if nx < 0 || ny < 0 || nx >= 24 || ny >= 24 {
                    continue;
                }
                let i = ny as usize * 24 + nx as usize;
                if visited[i] || closed.barrier[i] {
                    continue;
                }
                visited[i] = true;
                queue.push_back((nx, ny));
            }
        }
        assert!(
            !visited[11 * 24 + 11],
            "a four-connected fill crossed the bridge"
        );
    }

    #[test]
    fn a_narrow_corridor_stays_open_and_unthickened() {
        let size = Size::new(32, 20);
        // Two one-pixel walls with a one-pixel corridor between them, and a one-pixel gap in the
        // top wall halfway along.
        let mut mask = rect_mask(size, &[(2, 5, 20, 1), (2, 7, 20, 1)]);
        mask[5 * 32 + 12] = false;
        let closed = close_gaps(&mask, size, 2);

        assert!(!closed.barrier[6 * 32 + 10], "the corridor was sealed");
        assert_eq!(
            closed.bridge.iter().filter(|&&set| set).count(),
            1,
            "the loose ends of the two walls were joined across the corridor mouth"
        );
        assert!(
            closed.barrier[5 * 32 + 12],
            "the gap in the wall was missed"
        );
    }

    #[test]
    fn a_clean_corner_is_not_new_line_art() {
        let size = Size::new(16, 16);
        let mask = rect_mask(size, &[(2, 2, 12, 1), (2, 2, 1, 12)]);
        let closed = close_gaps(&mask, size, 2);
        assert_eq!(closed.barrier, mask, "a clean corner gained line art");
    }

    #[test]
    fn a_wide_gap_beyond_the_reach_is_left_alone() {
        let size = Size::new(24, 24);
        let mut mask = rect_mask(size, &[(10, 0, 1, 24)]);
        for y in 9..13 {
            mask[y * 24 + 10] = false;
        }
        let closed = close_gaps(&mask, size, 1);
        assert_eq!(
            closed.bridge.iter().filter(|&&set| set).count(),
            0,
            "a gap wider than asked was closed anyway"
        );
    }
}
