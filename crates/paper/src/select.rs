//! Selection: lifting pixels into a floating buffer, moving and transforming them, and putting
//! them back down.
//!
//! The floating selection keeps its own pixels and a one-bit-per-pixel mask for its bounds. Every
//! call that changes the raster returns a [`RasterPatch`] of only the tiles that changed, so undo
//! is proportional to the selection rather than the canvas.

use pegbar_core::prelude::*;

use crate::canvas::TILE;

/// A selection region in film coordinates: bounds plus one flag per pixel.
#[derive(Clone, Debug)]
struct Mask {
    bounds: Rect,
    bits: Vec<bool>,
}

impl Mask {
    fn empty() -> Self {
        Mask {
            bounds: Rect::new(0, 0, 0, 0),
            bits: Vec::new(),
        }
    }

    fn new(bounds: Rect) -> Self {
        Mask {
            bounds,
            bits: vec![false; bounds.area() as usize],
        }
    }

    fn is_empty(&self) -> bool {
        self.bits.is_empty() || !self.bits.iter().any(|b| *b)
    }

    fn get(&self, x: i32, y: i32) -> bool {
        if x < self.bounds.x
            || y < self.bounds.y
            || x >= self.bounds.right()
            || y >= self.bounds.bottom()
        {
            return false;
        }
        self.bits
            [(y - self.bounds.y) as usize * self.bounds.w as usize + (x - self.bounds.x) as usize]
    }

    fn set(&mut self, x: i32, y: i32, value: bool) {
        if x < self.bounds.x
            || y < self.bounds.y
            || x >= self.bounds.right()
            || y >= self.bounds.bottom()
        {
            return;
        }
        let i =
            (y - self.bounds.y) as usize * self.bounds.w as usize + (x - self.bounds.x) as usize;
        self.bits[i] = value;
    }

    /// The part inside a canvas, re-based.
    fn clipped(&self, size: Size) -> Mask {
        let Some(bounds) = self.bounds.intersect(size.as_rect()) else {
            return Mask::empty();
        };
        let mut out = Mask::new(bounds);
        for y in 0..bounds.h as i32 {
            for x in 0..bounds.w as i32 {
                out.set(
                    bounds.x + x,
                    bounds.y + y,
                    self.get(bounds.x + x, bounds.y + y),
                );
            }
        }
        out
    }

    fn union_with(&mut self, other: &Mask) {
        if other.is_empty() {
            return;
        }
        if self.is_empty() {
            *self = other.clone();
            return;
        }
        let bounds = self.bounds.union(other.bounds);
        let mut out = Mask::new(bounds);
        for y in 0..self.bounds.h as i32 {
            for x in 0..self.bounds.w as i32 {
                if self.get(self.bounds.x + x, self.bounds.y + y) {
                    out.set(self.bounds.x + x, self.bounds.y + y, true);
                }
            }
        }
        for y in 0..other.bounds.h as i32 {
            for x in 0..other.bounds.w as i32 {
                if other.get(other.bounds.x + x, other.bounds.y + y) {
                    out.set(other.bounds.x + x, other.bounds.y + y, true);
                }
            }
        }
        *self = out;
    }

    fn subtract(&mut self, other: &Mask) {
        if self.is_empty() || other.is_empty() {
            return;
        }
        let Some(overlap) = self.bounds.intersect(other.bounds) else {
            return;
        };
        for y in 0..overlap.h as i32 {
            for x in 0..overlap.w as i32 {
                let (gx, gy) = (overlap.x + x, overlap.y + y);
                if other.get(gx, gy) {
                    self.set(gx, gy, false);
                }
            }
        }
    }
}

/// The floating selection: its pixels, its mask, and where it is now and where it came from.
#[derive(Debug)]
struct Floating {
    target: RasterTarget,
    pixels: Vec<u8>,
    mask: Vec<bool>,
    width: u32,
    height: u32,
    /// Top-left position in film pixels; fractional because moves are.
    pos: Point,
    /// Where the buffer was lifted from, for [`SelectionTool::discard`].
    source: Rect,
}

impl Floating {
    fn bounds(&self) -> Rect {
        Rect::new(
            self.pos.x.round() as i32,
            self.pos.y.round() as i32,
            self.width,
            self.height,
        )
    }

    fn mask(&self) -> Mask {
        Mask {
            bounds: self.bounds(),
            bits: self.mask.clone(),
        }
    }
}

/// A selection tool with a floating selection, or nothing selected.
#[derive(Debug, Default)]
pub struct Selection {
    floating: Option<Floating>,
}

impl Selection {
    /// A tool with nothing selected.
    pub fn new() -> Self {
        Selection::default()
    }

    fn empty_op(target: RasterTarget) -> Op {
        Op::RasterPatch(RasterPatch::new(target.drawing, target.channel))
    }

    fn check_target(&self, target: RasterTarget) -> Result<()> {
        match &self.floating {
            Some(f) if f.target != target => Err(PegbarError::invalid(
                "the floating selection belongs to another drawing",
            )),
            _ => Ok(()),
        }
    }
}

/// The shape as a mask, clamped to a canvas.
fn shape_mask(shape: &SelectionShape, size: Size) -> Mask {
    let canvas = size.as_rect();
    match shape {
        SelectionShape::Rect(rect) => match rect.intersect(canvas) {
            Some(bounds) => {
                let mut mask = Mask::new(bounds);
                mask.bits.fill(true);
                mask
            }
            None => Mask::empty(),
        },
        SelectionShape::Ellipse(rect) => {
            let Some(bounds) = rect.intersect(canvas) else {
                return Mask::empty();
            };
            let mut mask = Mask::new(bounds);
            let cx = rect.x as f32 + rect.w as f32 / 2.0;
            let cy = rect.y as f32 + rect.h as f32 / 2.0;
            let rx = (rect.w as f32 / 2.0).max(f32::EPSILON);
            let ry = (rect.h as f32 / 2.0).max(f32::EPSILON);
            for y in 0..bounds.h as i32 {
                for x in 0..bounds.w as i32 {
                    let dx = (bounds.x + x) as f32 + 0.5 - cx;
                    let dy = (bounds.y + y) as f32 + 0.5 - cy;
                    if (dx / rx) * (dx / rx) + (dy / ry) * (dy / ry) <= 1.0 {
                        mask.set(bounds.x + x, bounds.y + y, true);
                    }
                }
            }
            mask
        }
        SelectionShape::Polygon(points) => {
            if points.len() < 3 {
                return Mask::empty();
            }
            let (mut min_x, mut min_y) = (f32::INFINITY, f32::INFINITY);
            let (mut max_x, mut max_y) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
            for p in points {
                min_x = min_x.min(p.x);
                min_y = min_y.min(p.y);
                max_x = max_x.max(p.x);
                max_y = max_y.max(p.y);
            }
            let Some(bounds) = Rect::new(
                min_x.floor() as i32,
                min_y.floor() as i32,
                (max_x.ceil() - min_x.floor()).max(0.0) as u32,
                (max_y.ceil() - min_y.floor()).max(0.0) as u32,
            )
            .intersect(canvas) else {
                return Mask::empty();
            };
            let mut mask = Mask::new(bounds);
            for y in 0..bounds.h as i32 {
                for x in 0..bounds.w as i32 {
                    let p = Point::new((bounds.x + x) as f32 + 0.5, (bounds.y + y) as f32 + 0.5);
                    if point_in_polygon(p, points) {
                        mask.set(bounds.x + x, bounds.y + y, true);
                    }
                }
            }
            mask
        }
    }
}

fn point_in_polygon(p: Point, points: &[Point]) -> bool {
    let mut inside = false;
    let mut j = points.len() - 1;
    for i in 0..points.len() {
        let a = points[i];
        let b = points[j];
        if (a.y > p.y) != (b.y > p.y) {
            let x = (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x;
            if p.x < x {
                inside = !inside;
            }
        }
        j = i;
    }
    inside
}

fn read_vec(raster: &dyn Raster, rect: Rect) -> Result<Vec<u8>> {
    let mut out = vec![0u8; rect.area() as usize * 4];
    raster.read_rect(rect, &mut out)?;
    Ok(out)
}

/// A lifted mask: the pixels that were under it and its bits.
struct Lifted {
    bounds: Rect,
    pixels: Vec<u8>,
    bits: Vec<bool>,
}

/// Read and clear the masked pixels of a raster, trimming the result to the mask's tight bounds.
fn lift(raster: &mut dyn Raster, mask: &Mask) -> Result<Lifted> {
    let bounds = mask.bounds;
    let source = read_vec(raster, bounds)?;
    let mut cleared = source.clone();
    let mut changed = false;
    let mut bits = vec![false; bounds.area() as usize];
    for y in 0..bounds.h as i32 {
        for x in 0..bounds.w as i32 {
            if !mask.get(bounds.x + x, bounds.y + y) {
                continue;
            }
            let i = (y as usize * bounds.w as usize + x as usize) * 4;
            bits[y as usize * bounds.w as usize + x as usize] = true;
            if cleared[i..i + 4].iter().any(|b| *b != 0) {
                cleared[i..i + 4].fill(0);
                changed = true;
            }
        }
    }
    if changed {
        raster.write_rect(bounds, &cleared)?;
    }
    // Trim to the bits that are set, so the floating selection's bounds and its commit patch are
    // the selection's own, not the union it was combined from.
    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;
    for y in 0..bounds.h as i32 {
        for x in 0..bounds.w as i32 {
            if bits[y as usize * bounds.w as usize + x as usize] {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x + 1);
                max_y = max_y.max(y + 1);
            }
        }
    }
    if min_x == i32::MAX {
        return Ok(Lifted {
            bounds: Rect::new(0, 0, 0, 0),
            pixels: Vec::new(),
            bits: Vec::new(),
        });
    }
    let tight = Rect::new(min_x, min_y, (max_x - min_x) as u32, (max_y - min_y) as u32);
    let mut pixels = vec![0u8; tight.area() as usize * 4];
    let mut trimmed = vec![false; tight.area() as usize];
    for y in 0..tight.h as i32 {
        for x in 0..tight.w as i32 {
            let (gx, gy) = (min_x + x, min_y + y);
            let from = (gy as usize * bounds.w as usize + gx as usize) * 4;
            let to = (y as usize * tight.w as usize + x as usize) * 4;
            pixels[to..to + 4].copy_from_slice(&source[from..from + 4]);
            trimmed[y as usize * tight.w as usize + x as usize] =
                bits[gy as usize * bounds.w as usize + gx as usize];
        }
    }
    Ok(Lifted {
        bounds: Rect::new(bounds.x + tight.x, bounds.y + tight.y, tight.w, tight.h),
        pixels,
        bits: trimmed,
    })
}

/// Write a floating buffer into a raster at `at`, either replacing masked pixels or compositing
/// them over what is there. Returns the part of the canvas that was touched.
fn place(
    raster: &mut dyn Raster,
    pixels: &[u8],
    mask: &[bool],
    width: u32,
    height: u32,
    at: Rect,
    blend: bool,
) -> Result<Option<Rect>> {
    let Some(region) = Rect::new(at.x, at.y, width, height).clamp_to(raster.size()) else {
        return Ok(None);
    };
    let mut dest = read_vec(raster, region)?;
    let mut changed = false;
    for y in 0..region.h as i32 {
        for x in 0..region.w as i32 {
            let (fx, fy) = (region.x + x, region.y + y);
            let (lx, ly) = (fx - at.x, fy - at.y);
            if lx < 0 || ly < 0 || lx >= width as i32 || ly >= height as i32 {
                continue;
            }
            if !mask[ly as usize * width as usize + lx as usize] {
                continue;
            }
            let src_i = (ly as usize * width as usize + lx as usize) * 4;
            let dst_i = (y as usize * region.w as usize + x as usize) * 4;
            let src = &pixels[src_i..src_i + 4];
            if blend {
                let sa = f32::from(src[3]) / 255.0;
                for c in 0..4 {
                    dest[dst_i + c] = (f32::from(src[c]) + f32::from(dest[dst_i + c]) * (1.0 - sa))
                        .round()
                        .clamp(0.0, 255.0) as u8;
                }
            } else if dest[dst_i..dst_i + 4] != *src {
                dest[dst_i..dst_i + 4].copy_from_slice(src);
                changed = true;
            }
        }
    }
    if changed || blend {
        raster.write_rect(region, &dest)?;
    }
    Ok(Some(region))
}

/// A patch covering only the pixels that differ, split per tile so a selection never rewrites the
/// whole canvas on undo.
fn diff_patch(
    drawing: DrawingId,
    channel: Channel,
    bounds: Rect,
    before: &[u8],
    after: &[u8],
) -> Result<RasterPatch> {
    let mut patch = RasterPatch::new(drawing, channel);
    if bounds.is_empty() {
        return Ok(patch);
    }
    let before_row = bounds.w as usize * 4;
    let tx0 = bounds.x as u32 / TILE;
    let ty0 = bounds.y as u32 / TILE;
    let tx1 = (bounds.right() as u32 - 1) / TILE;
    let ty1 = (bounds.bottom() as u32 - 1) / TILE;
    for ty in ty0..=ty1 {
        for tx in tx0..=tx1 {
            let tile =
                Rect::new((tx * TILE) as i32, (ty * TILE) as i32, TILE, TILE).intersect(bounds);
            let Some(tile) = tile else { continue };
            let (mut min_x, mut min_y, mut max_x, mut max_y) =
                (i32::MAX, i32::MAX, i32::MIN, i32::MIN);
            for y in 0..tile.h as i32 {
                for x in 0..tile.w as i32 {
                    let gx = tile.x + x - bounds.x;
                    let gy = tile.y + y - bounds.y;
                    let i = gy as usize * before_row + gx as usize * 4;
                    if before[i..i + 4] != after[i..i + 4] {
                        min_x = min_x.min(tile.x + x);
                        min_y = min_y.min(tile.y + y);
                        max_x = max_x.max(tile.x + x + 1);
                        max_y = max_y.max(tile.y + y + 1);
                    }
                }
            }
            if min_x == i32::MAX {
                continue;
            }
            let rect = Rect::new(min_x, min_y, (max_x - min_x) as u32, (max_y - min_y) as u32);
            let mut b = Vec::with_capacity(rect.area() as usize * 4);
            let mut a = Vec::with_capacity(rect.area() as usize * 4);
            for y in 0..rect.h as usize {
                let start = (rect.y as usize + y - bounds.y as usize) * before_row
                    + (rect.x - bounds.x) as usize * 4;
                b.extend_from_slice(&before[start..start + rect.w as usize * 4]);
                a.extend_from_slice(&after[start..start + rect.w as usize * 4]);
            }
            patch.push(rect, &b, &a)?;
        }
    }
    Ok(patch)
}

impl SelectionTool for Selection {
    fn select(
        &mut self,
        rasters: &mut dyn RasterStore,
        target: RasterTarget,
        shape: SelectionShape,
        mode: SelectMode,
    ) -> Result<Op> {
        self.check_target(target)?;
        let raster = rasters
            .raster_mut(target.drawing, target.channel)
            .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
        let size = raster.size();
        let new = shape_mask(&shape, size).clipped(size);
        let old = self.floating.take();
        let old_bounds = old.as_ref().map(Floating::bounds);
        let mut affected = new.bounds;
        if let Some(bounds) = old_bounds {
            affected = affected.union(bounds).clamp_to(size).unwrap_or(new.bounds);
        }
        affected = affected.clamp_to(size).unwrap_or(Rect::new(0, 0, 0, 0));
        if affected.is_empty() {
            return Ok(Self::empty_op(target));
        }
        let before = read_vec(raster, affected)?;

        // Put the previous float back where it now sits, so a new selection starts from pixels.
        if let Some(old) = &old {
            place(
                raster,
                &old.pixels,
                &old.mask,
                old.width,
                old.height,
                old.bounds(),
                false,
            )?;
        }

        let mut combined = match mode {
            SelectMode::Replace => new,
            SelectMode::Add => {
                let mut mask = old.as_ref().map_or_else(Mask::empty, Floating::mask);
                mask.union_with(&new);
                mask
            }
            SelectMode::Subtract => {
                let mut mask = old.as_ref().map_or_else(Mask::empty, Floating::mask);
                mask.subtract(&new);
                mask
            }
        };
        combined = combined.clipped(size);

        let lifted = if combined.is_empty() {
            None
        } else {
            Some(lift(raster, &combined)?)
        };
        let after = read_vec(raster, affected)?;
        let patch = diff_patch(target.drawing, target.channel, affected, &before, &after)?;

        self.floating = lifted.map(|lifted| Floating {
            target,
            pixels: lifted.pixels,
            mask: lifted.bits,
            width: lifted.bounds.w,
            height: lifted.bounds.h,
            pos: Point::new(lifted.bounds.x as f32, lifted.bounds.y as f32),
            source: lifted.bounds,
        });
        Ok(Op::RasterPatch(patch))
    }

    fn move_selection(&mut self, dx: f32, dy: f32) -> Result<()> {
        let floating = self
            .floating
            .as_mut()
            .ok_or_else(|| PegbarError::invalid("nothing is selected"))?;
        floating.pos.x += dx;
        floating.pos.y += dy;
        Ok(())
    }

    fn transform_selection(&mut self, transform: Transform) -> Result<()> {
        let floating = self
            .floating
            .as_mut()
            .ok_or_else(|| PegbarError::invalid("nothing is selected"))?;
        let bounds = floating.bounds();
        let centre = Point::new(
            bounds.x as f32 + bounds.w as f32 / 2.0,
            bounds.y as f32 + bounds.h as f32 / 2.0,
        );
        let about = Transform::translate(-centre.x, -centre.y)
            .then(transform)
            .then(Transform::translate(centre.x, centre.y));
        let inverse = about
            .invert()
            .ok_or_else(|| PegbarError::invalid("the transform is degenerate"))?;
        let corners = [
            Point::new(bounds.x as f32, bounds.y as f32),
            Point::new(bounds.right() as f32, bounds.y as f32),
            Point::new(bounds.x as f32, bounds.bottom() as f32),
            Point::new(bounds.right() as f32, bounds.bottom() as f32),
        ];
        let (mut min_x, mut min_y) = (f32::INFINITY, f32::INFINITY);
        let (mut max_x, mut max_y) = (f32::NEG_INFINITY, f32::NEG_INFINITY);
        for corner in corners {
            let p = about.apply(corner);
            min_x = min_x.min(p.x);
            min_y = min_y.min(p.y);
            max_x = max_x.max(p.x);
            max_y = max_y.max(p.y);
        }
        let next = Rect::new(
            min_x.floor() as i32,
            min_y.floor() as i32,
            (max_x.ceil() - min_x.floor()).max(1.0) as u32,
            (max_y.ceil() - min_y.floor()).max(1.0) as u32,
        );
        if next.area() > 64_000_000 {
            return Err(PegbarError::invalid(
                "the transformed selection would be too large",
            ));
        }
        let mut pixels = vec![0u8; next.area() as usize * 4];
        let mut mask = vec![false; next.area() as usize];
        let width = floating.width as usize;
        let height = floating.height as usize;
        let sample = |p: Point| -> Option<(i32, i32, f32, f32)> {
            let lx = p.x - bounds.x as f32 - 0.5;
            let ly = p.y - bounds.y as f32 - 0.5;
            let x0 = lx.floor();
            let y0 = ly.floor();
            if x0 < -1.0 || y0 < -1.0 || x0 >= width as f32 || y0 >= height as f32 {
                return None;
            }
            Some((x0 as i32, y0 as i32, lx - x0, ly - y0))
        };
        for y in 0..next.h as i32 {
            for x in 0..next.w as i32 {
                let q = Point::new(
                    next.x as f32 + x as f32 + 0.5,
                    next.y as f32 + y as f32 + 0.5,
                );
                let p = inverse.apply(q);
                let Some((x0, y0, fx, fy)) = sample(p) else {
                    continue;
                };
                let mut rgba = [0f32; 4];
                let mut cover = 0f32;
                for (dy, wy) in [(0, 1.0 - fy), (1, fy)] {
                    for (dx, wx) in [(0, 1.0 - fx), (1, fx)] {
                        let weight = wx * wy;
                        if weight <= 0.0 {
                            continue;
                        }
                        let sx = x0 + dx;
                        let sy = y0 + dy;
                        if sx < 0 || sy < 0 || sx >= width as i32 || sy >= height as i32 {
                            continue;
                        }
                        let i = sy as usize * width + sx as usize;
                        if floating.mask[i] {
                            cover += weight;
                        }
                        for c in 0..4 {
                            rgba[c] += f32::from(floating.pixels[i * 4 + c]) * weight;
                        }
                    }
                }
                let o = (y as usize * next.w as usize + x as usize) * 4;
                for c in 0..4 {
                    pixels[o + c] = rgba[c].round().clamp(0.0, 255.0) as u8;
                }
                mask[y as usize * next.w as usize + x as usize] = cover > 0.25;
            }
        }
        floating.pixels = pixels;
        floating.mask = mask;
        floating.width = next.w;
        floating.height = next.h;
        floating.pos = Point::new(next.x as f32, next.y as f32);
        Ok(())
    }

    fn selection_bounds(&self) -> Option<Rect> {
        self.floating.as_ref().map(Floating::bounds)
    }

    fn commit(&mut self, rasters: &mut dyn RasterStore, target: RasterTarget) -> Result<Op> {
        self.check_target(target)?;
        let floating = self
            .floating
            .take()
            .ok_or_else(|| PegbarError::invalid("nothing is selected"))?;
        let raster = rasters
            .raster_mut(target.drawing, target.channel)
            .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
        let at = floating.bounds();
        let Some(region) = at.clamp_to(raster.size()) else {
            return Ok(Self::empty_op(target));
        };
        let before = read_vec(raster, region)?;
        place(
            raster,
            &floating.pixels,
            &floating.mask,
            floating.width,
            floating.height,
            at,
            true,
        )?;
        let after = read_vec(raster, region)?;
        let patch = diff_patch(target.drawing, target.channel, region, &before, &after)?;
        Ok(Op::RasterPatch(patch))
    }

    fn discard(&mut self, rasters: &mut dyn RasterStore, target: RasterTarget) -> Result<Op> {
        self.check_target(target)?;
        let floating = self
            .floating
            .take()
            .ok_or_else(|| PegbarError::invalid("nothing is selected"))?;
        let raster = rasters
            .raster_mut(target.drawing, target.channel)
            .ok_or(PegbarError::NoSuchDrawing(target.drawing))?;
        let at = floating.source;
        let Some(region) = at.clamp_to(raster.size()) else {
            return Ok(Self::empty_op(target));
        };
        let before = read_vec(raster, region)?;
        place(
            raster,
            &floating.pixels,
            &floating.mask,
            floating.width,
            floating.height,
            at,
            false,
        )?;
        let after = read_vec(raster, region)?;
        let patch = diff_patch(target.drawing, target.channel, region, &before, &after)?;
        Ok(Op::RasterPatch(patch))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas::Store;

    fn world(size: u32) -> (Store, Selection) {
        let mut store = Store::new();
        store
            .create(DrawingId(1), Channel::Pencil, Size::new(size, size))
            .expect("create");
        (store, Selection::new())
    }

    fn target() -> RasterTarget {
        RasterTarget {
            drawing: DrawingId(1),
            channel: Channel::Pencil,
        }
    }

    fn fill(store: &mut Store, rect: Rect, color: [u8; 4]) {
        let bytes: Vec<u8> = color
            .iter()
            .copied()
            .cycle()
            .take(rect.area() as usize * 4)
            .collect();
        store
            .canvas_mut(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .write_rect(rect, &bytes)
            .expect("write");
    }

    fn pixel(store: &Store, x: i32, y: i32) -> [u8; 4] {
        let mut out = [0u8; 4];
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(Rect::new(x, y, 1, 1), &mut out)
            .expect("read");
        out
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

    fn count(store: &Store, rect: Rect, alpha: u8) -> usize {
        let mut out = vec![0u8; rect.area() as usize * 4];
        store
            .canvas(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .read_rect(rect, &mut out)
            .expect("read");
        out.chunks_exact(4).filter(|p| p[3] == alpha).count()
    }

    #[test]
    fn rectangle_select_lifts_pixels_and_reverts() {
        let (mut store, mut selection) = world(64);
        let region = Rect::new(10, 10, 12, 12);
        fill(&mut store, region, [20, 40, 60, 255]);
        let op = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(region),
                SelectMode::Replace,
            )
            .expect("select");
        assert_eq!(selection.selection_bounds(), Some(region));
        assert_eq!(pixel(&store, 15, 15)[3], 0, "the selection was lifted");
        assert_eq!(count(&store, region, 255), 0);
        revert(&mut store, &op);
        assert_eq!(pixel(&store, 15, 15), [20, 40, 60, 255]);
        apply(&mut store, &op);
        assert_eq!(pixel(&store, 15, 15)[3], 0);
    }

    #[test]
    fn ellipse_and_polygon_select_only_their_inside() {
        let (mut store, mut selection) = world(64);
        fill(&mut store, Rect::new(20, 20, 20, 20), [0, 0, 0, 255]);
        let op = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Ellipse(Rect::new(20, 20, 20, 20)),
                SelectMode::Replace,
            )
            .expect("select");
        assert_eq!(
            pixel(&store, 30, 30)[3],
            0,
            "the centre is inside the ellipse"
        );
        assert_eq!(pixel(&store, 21, 21)[3], 255, "the corner is outside it");
        revert(&mut store, &op);
        assert_eq!(pixel(&store, 30, 30)[3], 255);

        let triangle = vec![
            Point::new(40.0, 40.0),
            Point::new(58.0, 40.0),
            Point::new(40.0, 58.0),
        ];
        fill(&mut store, Rect::new(40, 40, 19, 19), [0, 0, 0, 255]);
        let op = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Polygon(triangle),
                SelectMode::Replace,
            )
            .expect("select");
        assert_eq!(pixel(&store, 42, 42)[3], 0, "inside the triangle");
        assert_eq!(pixel(&store, 56, 56)[3], 255, "outside the triangle");
        revert(&mut store, &op);
        assert_eq!(pixel(&store, 42, 42)[3], 255);
    }

    #[test]
    fn add_and_subtract_combine_masks_and_each_op_reverts() {
        let (mut store, mut selection) = world(64);
        let first = Rect::new(8, 8, 8, 8);
        let second = Rect::new(32, 8, 8, 8);
        fill(&mut store, first, [1, 2, 3, 255]);
        fill(&mut store, second, [4, 5, 6, 255]);

        let op_select = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(first),
                SelectMode::Replace,
            )
            .expect("select");
        assert_eq!(selection.selection_bounds(), Some(first));

        let op_add = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(second),
                SelectMode::Add,
            )
            .expect("add");
        assert_eq!(
            selection.selection_bounds(),
            Some(Rect::new(8, 8, 32, 8)),
            "add grows the selection to the union"
        );
        assert_eq!(
            pixel(&store, 35, 10)[3],
            0,
            "the added region is lifted too"
        );

        let op_sub = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(second),
                SelectMode::Subtract,
            )
            .expect("subtract");
        assert_eq!(
            selection.selection_bounds(),
            Some(first),
            "subtract leaves the first region"
        );
        assert_eq!(
            pixel(&store, 35, 10),
            [4, 5, 6, 255],
            "subtracted pixels are back"
        );

        revert(&mut store, &op_sub);
        assert_eq!(pixel(&store, 35, 10)[3], 0, "undo subtract lifts it again");
        revert(&mut store, &op_add);
        assert_eq!(
            pixel(&store, 35, 10),
            [4, 5, 6, 255],
            "undo add restores the pixels"
        );
        revert(&mut store, &op_select);
        assert_eq!(
            pixel(&store, 10, 10),
            [1, 2, 3, 255],
            "undo select restores the first"
        );
    }

    #[test]
    fn moving_then_committing_moves_the_pigment() {
        let (mut store, mut selection) = world(64);
        let region = Rect::new(5, 5, 8, 8);
        fill(&mut store, region, [9, 8, 7, 255]);
        let op_select = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(region),
                SelectMode::Replace,
            )
            .expect("select");
        selection.move_selection(20.0, 10.0).expect("move");
        assert_eq!(selection.selection_bounds(), Some(Rect::new(25, 15, 8, 8)));
        let op_commit = selection.commit(&mut store, target()).expect("commit");
        assert_eq!(selection.selection_bounds(), None);
        assert_eq!(pixel(&store, 27, 17), [9, 8, 7, 255]);
        assert_eq!(pixel(&store, 7, 7)[3], 0, "the source stayed empty");

        revert(&mut store, &op_commit);
        assert_eq!(pixel(&store, 27, 17)[3], 0, "undo commit removes the stamp");
        revert(&mut store, &op_select);
        assert_eq!(
            pixel(&store, 7, 7),
            [9, 8, 7, 255],
            "undo select restores the source"
        );
    }

    #[test]
    fn transform_scales_the_floating_selection() {
        let (mut store, mut selection) = world(64);
        let region = Rect::new(10, 10, 8, 8);
        fill(&mut store, region, [255, 255, 255, 255]);
        let op_select = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(region),
                SelectMode::Replace,
            )
            .expect("select");
        let before = selection.selection_bounds().expect("bounds");
        selection
            .transform_selection(Transform::scale(2.0, 2.0))
            .expect("transform");
        let after = selection.selection_bounds().expect("bounds");
        assert_eq!(after.w, before.w * 2);
        assert_eq!(after.h, before.h * 2);
        let op_commit = selection.commit(&mut store, target()).expect("commit");
        let painted = count(&store, Rect::new(4, 4, 24, 24), 255);
        assert!(painted > 150, "the scaled square was stamped: {painted}");
        revert(&mut store, &op_commit);
        assert_eq!(count(&store, Rect::new(4, 4, 24, 24), 255), 0);
        revert(&mut store, &op_select);
        assert_eq!(pixel(&store, 12, 12), [255, 255, 255, 255]);
    }

    #[test]
    fn transform_refuses_a_degenerate_matrix() {
        let (mut store, mut selection) = world(64);
        fill(&mut store, Rect::new(4, 4, 8, 8), [1, 1, 1, 255]);
        selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(Rect::new(4, 4, 8, 8)),
                SelectMode::Replace,
            )
            .expect("select");
        assert!(selection
            .transform_selection(Transform::scale(0.0, 0.0))
            .is_err());
    }

    #[test]
    fn discard_puts_the_pigment_back_where_it_came_from() {
        let (mut store, mut selection) = world(64);
        let region = Rect::new(5, 5, 8, 8);
        fill(&mut store, region, [11, 22, 33, 255]);
        let op_select = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(region),
                SelectMode::Replace,
            )
            .expect("select");
        selection.move_selection(20.0, 0.0).expect("move");
        let op_discard = selection.discard(&mut store, target()).expect("discard");
        assert_eq!(selection.selection_bounds(), None);
        assert_eq!(pixel(&store, 7, 7), [11, 22, 33, 255], "back at the source");
        assert_eq!(pixel(&store, 27, 7)[3], 0, "not at the moved position");
        revert(&mut store, &op_discard);
        assert_eq!(pixel(&store, 7, 7)[3], 0, "undo discard lifts it again");
        revert(&mut store, &op_select);
        assert_eq!(pixel(&store, 7, 7), [11, 22, 33, 255]);
    }

    #[test]
    fn an_empty_selection_is_allowed_and_subtract_without_a_selection_does_nothing() {
        let (mut store, mut selection) = world(32);
        let op = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(Rect::new(100, 100, 4, 4)),
                SelectMode::Replace,
            )
            .expect("select outside");
        assert_eq!(selection.selection_bounds(), None);
        revert(&mut store, &op);
        let op = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(Rect::new(1, 1, 4, 4)),
                SelectMode::Subtract,
            )
            .expect("subtract with nothing");
        assert_eq!(selection.selection_bounds(), None);
        assert_eq!(op.memory_bytes(), 64);
        revert(&mut store, &op);
    }

    #[test]
    fn moving_or_committing_without_a_selection_is_an_error() {
        let (mut store, mut selection) = world(32);
        assert!(selection.move_selection(1.0, 1.0).is_err());
        assert!(selection.commit(&mut store, target()).is_err());
        assert!(selection.discard(&mut store, target()).is_err());
    }

    #[test]
    fn a_selection_from_one_drawing_is_refused_on_another() {
        let (mut store, mut selection) = world(32);
        store
            .create(DrawingId(2), Channel::Pencil, Size::new(32, 32))
            .expect("create");
        selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(Rect::new(1, 1, 4, 4)),
                SelectMode::Replace,
            )
            .expect("select");
        let other = RasterTarget {
            drawing: DrawingId(2),
            channel: Channel::Pencil,
        };
        assert!(selection.commit(&mut store, other).is_err());
        assert!(selection
            .select(
                &mut store,
                other,
                SelectionShape::Rect(Rect::new(1, 1, 4, 4)),
                SelectMode::Add,
            )
            .is_err());
    }

    #[test]
    fn a_full_canvas_selection_patches_only_the_changed_tile() {
        let (mut store, mut selection) = world(1920);
        let region = Rect::new(700, 700, 4, 4);
        fill(&mut store, region, [1, 2, 3, 255]);
        let op = selection
            .select(
                &mut store,
                target(),
                SelectionShape::Rect(Size::new(1920, 1920).as_rect()),
                SelectMode::Replace,
            )
            .expect("select");
        // The selection covers the whole canvas but only one 4x4 patch has pigment, so the undo
        // patch carries only the tile that changed, not 1920x1920 pixels.
        assert!(op.memory_bytes() < 2 * 256 * 256 * 4);
        revert(&mut store, &op);
        assert_eq!(pixel(&store, 701, 701), [1, 2, 3, 255]);
    }
}
