//! Sampling a drawing through the camera: where each output pixel falls in the drawing, and the
//! bilinear mix of the four drawing pixels around that point.
//!
//! A drawing is sampled one source tile at a time, and one output row of the tile at a time,
//! straight into whatever the caller hands over: the frame itself, a row to be blended, or a
//! tile kept for the next frame. Nothing is allocated per tile on the way.
//!
//! There are three ways a drawing can reach the output, from cheapest to dearest:
//!
//! * a move by whole pixels copies the drawing's pixels;
//! * a zoom and pan without rotation puts every output column on one drawing column position
//!   and every output row on one drawing row position, so those are worked out once for the
//!   whole plane and the pixels are mixed in two passes, along the rows and then between them;
//! * anything else works out each output pixel's point in the drawing on its own.
//!
//! All three decide which tile draws an output pixel from that pixel's own coordinates, the same
//! way for every tile, so the tile cores split the output without a gap or an overlap.

use pegbar_core::prelude::*;

use crate::cache::{RenderedTile, SourceTile};
use crate::draw::Blender;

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

/// The two neighbouring drawing columns (or rows) a sample point is mixed from, and how much of
/// the second one it takes, out of 256.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Tap {
    lo: u32,
    hi: u32,
    weight: u32,
}

/// The taps for a point `at` along an axis of a drawing `size` pixels long. Pixel centres sit on
/// the half, and a tap past either end of the drawing repeats the edge pixel.
///
/// This is `floor` and `round` written out with casts and compares, because both are library
/// calls on the targets the engine is built for and this runs once or twice per output pixel
/// under a rotated camera. The results are the same for every input, which a test checks.
#[inline(always)]
fn tap(at: f32, size: u32) -> Tap {
    let f = at - 0.5;
    // Truncation rounds towards zero; step down once when that went up.
    let truncated = f as i32;
    let first = if truncated as f32 > f {
        truncated.saturating_sub(1)
    } else {
        truncated
    };
    let scaled = (f - first as f32) * 256.0;
    // Round half away from zero, held to 0..=256. The fraction is taken from a number that is
    // already in range, so the subtraction is exact.
    let weight = if scaled >= 256.0 {
        256
    } else if scaled > 0.0 {
        let whole = scaled as u32;
        if scaled - whole as f32 >= 0.5 {
            whole + 1
        } else {
            whole
        }
    } else {
        0
    };
    let last = size as i32 - 1;
    Tap {
        lo: first.clamp(0, last) as u32,
        hi: first.saturating_add(1).clamp(0, last) as u32,
        weight,
    }
}

/// One axis of a zoom and pan: for every output column (or row), where its centre falls in the
/// drawing and the taps it is mixed from.
#[derive(Debug)]
struct Axis {
    /// The drawing coordinate of each output pixel centre. It never decreases along the axis.
    at: Vec<f32>,
    taps: Vec<Tap>,
    /// Each tap's weight once per channel, which is how the mix along a row reads it.
    weights: Vec<[u16; 4]>,
}

impl Axis {
    fn new(at: Vec<f32>, size: u32) -> Self {
        let taps: Vec<Tap> = at.iter().map(|at| tap(*at, size)).collect();
        let weights = taps.iter().map(|tap| [tap.weight as u16; 4]).collect();
        Axis { at, taps, weights }
    }

    /// The output pixels whose centre falls in `from..to` of the drawing.
    fn reach(&self, from: i32, to: i32) -> (u32, u32) {
        let first = self.at.partition_point(|at| *at < from as f32);
        let end = self.at.partition_point(|at| *at < to as f32);
        (first as u32, end as u32)
    }

    /// The drawing pixels the centres of output pixels `from..to` fall in, both ends included,
    /// or `None` when one of them is off the drawing.
    fn footprint(&self, from: u32, to: u32, size: u32) -> Option<(i32, i32)> {
        let first = *self.at.get(from as usize)?;
        let last = *self.at.get(to.checked_sub(1)? as usize)?;
        // Written so that a coordinate that is not a number fails the test.
        if !(first >= 0.0 && last < size as f32) {
            return None;
        }
        Some((first as i32, last as i32))
    }
}

#[derive(Debug)]
enum Kind {
    /// A move by whole pixels.
    Shift { dx: i32, dy: i32 },
    /// A zoom and pan without rotation.
    Grid { columns: Axis, rows: Axis },
    /// Any other transform.
    Free {
        transform: Transform,
        inverse: Transform,
    },
}

/// How one drawing reaches one output through one transform.
#[derive(Debug)]
pub struct Sampler {
    out: Size,
    source: Size,
    kind: Kind,
}

impl Sampler {
    /// A sampler for a drawing of `source` pixels drawn through `transform` into an output of
    /// `out` pixels, or `None` when the transform flattens the drawing to nothing.
    pub fn new(transform: Transform, out: Size, source: Size) -> Option<Sampler> {
        let kind = if let Some((dx, dy)) = integer_translation(transform) {
            Kind::Shift { dx, dy }
        } else {
            let inverse = transform.invert()?;
            let finite = [
                inverse.a, inverse.b, inverse.c, inverse.d, inverse.tx, inverse.ty,
            ]
            .iter()
            .all(|v| v.is_finite());
            if finite && inverse.b == 0.0 && inverse.c == 0.0 && inverse.a > 0.0 && inverse.d > 0.0
            {
                // With no rotation the row has no say in a pixel's column in the drawing, and
                // the column has no say in its row: the terms that would carry it are zero. The
                // points are still worked out by the same two functions as under a rotated
                // camera, so the two kinds agree on what a transform means.
                let (row_x, row_y) = source_row(inverse, 0);
                let columns = (0..out.w)
                    .map(|x| source_point(inverse, row_x, row_y, x as f32 + 0.5).x)
                    .collect();
                let rows = (0..out.h)
                    .map(|y| {
                        let (row_x, row_y) = source_row(inverse, y);
                        source_point(inverse, row_x, row_y, 0.5).y
                    })
                    .collect();
                Kind::Grid {
                    columns: Axis::new(columns, source.w),
                    rows: Axis::new(rows, source.h),
                }
            } else {
                Kind::Free { transform, inverse }
            }
        };
        Some(Sampler { out, source, kind })
    }

    /// True when the drawing is copied, pixel for pixel.
    pub fn copies(&self) -> bool {
        matches!(self.kind, Kind::Shift { .. })
    }

    /// The output rectangle a tile's core can draw into, or `None` when it is out of frame. For
    /// a copy and for a zoom and pan every pixel of the rectangle is the tile's; under any other
    /// transform it is the bounding box of the tile's pixels.
    pub fn reach(&self, core: Rect) -> Option<Rect> {
        if core.is_empty() || self.out.w == 0 || self.out.h == 0 {
            return None;
        }
        let (x0, y0, x1, y1) = match &self.kind {
            Kind::Shift { dx, dy } => (
                (core.x + dx).max(0),
                (core.y + dy).max(0),
                (core.right() + dx).min(self.out.w as i32),
                (core.bottom() + dy).min(self.out.h as i32),
            ),
            Kind::Grid { columns, rows } => {
                let (x0, x1) = columns.reach(core.x, core.right());
                let (y0, y1) = rows.reach(core.y, core.bottom());
                (x0 as i32, y0 as i32, x1 as i32, y1 as i32)
            }
            Kind::Free { transform, .. } => {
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
                (
                    min_x.floor().max(0.0) as i32,
                    min_y.floor().max(0.0) as i32,
                    (max_x.ceil().max(0.0) as u32).min(self.out.w) as i32,
                    (max_y.ceil().max(0.0) as u32).min(self.out.h) as i32,
                )
            }
        };
        if x1 <= x0 || y1 <= y0 {
            return None;
        }
        Some(Rect::new(x0, y0, (x1 - x0) as u32, (y1 - y0) as u32))
    }

    /// The rectangle of drawing pixels that the centres of the output pixels in `cell` fall in,
    /// or `None` when any of them falls off the drawing. Each output pixel is drawn by the tile
    /// that holds its point, so when every tile this rectangle touches is solid paint, every
    /// pixel of the cell is opaque.
    pub fn footprint(&self, cell: Rect) -> Option<Rect> {
        if cell.is_empty() {
            return None;
        }
        let (x0, y0, x1, y1) = match &self.kind {
            Kind::Shift { dx, dy } => {
                let (x0, y0) = (cell.x - dx, cell.y - dy);
                let (x1, y1) = (cell.right() - dx - 1, cell.bottom() - dy - 1);
                if x0 < 0 || y0 < 0 || x1 >= self.source.w as i32 || y1 >= self.source.h as i32 {
                    return None;
                }
                (x0, y0, x1, y1)
            }
            Kind::Grid { columns, rows } => {
                let (x0, x1) =
                    columns.footprint(cell.x as u32, cell.right() as u32, self.source.w)?;
                let (y0, y1) =
                    rows.footprint(cell.y as u32, cell.bottom() as u32, self.source.h)?;
                (x0, y0, x1, y1)
            }
            Kind::Free { inverse, .. } => {
                // The points of the cell's pixels lie between the points of its corner pixels.
                // Each is worked out in single precision, which is good to a few thousandths of
                // a pixel at these sizes; the margin is far wider than that.
                const MARGIN: f32 = 0.05;
                let (left, right) = (cell.x as f32 + 0.5, cell.right() as f32 - 0.5);
                let mut min = Point::new(f32::MAX, f32::MAX);
                let mut max = Point::new(f32::MIN, f32::MIN);
                for y in [cell.y as u32, cell.bottom() as u32 - 1] {
                    let (row_x, row_y) = source_row(*inverse, y);
                    for px in [left, right] {
                        let at = source_point(*inverse, row_x, row_y, px);
                        min = Point::new(min.x.min(at.x), min.y.min(at.y));
                        max = Point::new(max.x.max(at.x), max.y.max(at.y));
                    }
                }
                let inside = min.x - MARGIN >= 0.0
                    && min.y - MARGIN >= 0.0
                    && max.x + MARGIN < self.source.w as f32
                    && max.y + MARGIN < self.source.h as f32;
                if !inside {
                    return None;
                }
                (
                    (min.x - MARGIN) as i32,
                    (min.y - MARGIN) as i32,
                    (max.x + MARGIN) as i32,
                    (max.y + MARGIN) as i32,
                )
            }
        };
        Some(Rect::new(
            x0,
            y0,
            (x1 - x0 + 1) as u32,
            (y1 - y0 + 1) as u32,
        ))
    }
}

/// Buffers the sampler works in, kept between tiles and frames so sampling allocates nothing.
#[derive(Debug, Default)]
pub struct Scratch {
    /// The two drawing rows an output row falls between, mixed into one: four channels per
    /// drawing pixel, each 256 times a channel value.
    mixed: Vec<[u16; 4]>,
    /// For each output pixel of a run, the mixed pixel of its left tap and of its right tap.
    lo: Vec<[u16; 4]>,
    hi: Vec<[u16; 4]>,
    /// What the blend that follows sampling works in.
    blend: BlendScratch,
}

/// Working space for putting a sampled row over the frame.
#[derive(Debug, Default)]
pub struct BlendScratch {
    /// One sampled output row on its way to being blended.
    pub row: Vec<u8>,
    /// What compositing that row works in.
    pub blender: Blender,
}

impl Scratch {
    /// The working space for compositing a row that was sampled earlier.
    pub fn blender(&mut self) -> &mut Blender {
        &mut self.blend.blender
    }
}

/// The first and third 16-bit lanes of a word of four.
const EVEN: u64 = 0x0000_ffff_0000_ffff;
/// One half in 16.16 fixed point, in both 32-bit lanes of a word.
const HALF: u64 = 0x0000_8000_0000_8000;
/// The low byte of both 32-bit lanes of a word.
const BYTES: u64 = 0x0000_00ff_0000_00ff;

/// Spread the four bytes of a pixel over the four 16-bit lanes of a word, so all four channels
/// are scaled by one multiplication.
#[inline(always)]
fn spread(pixel: [u8; 4]) -> u64 {
    let wide = u64::from(u32::from_le_bytes(pixel));
    let pairs = (wide | (wide << 16)) & EVEN;
    (pairs | (pairs << 8)) & 0x00ff_00ff_00ff_00ff
}

/// Mix two pixels whose channels are already 256 times a channel value, by a weight out of 256,
/// and round the result to bytes. The four channels go through two multiplications each as two
/// pairs of 32-bit lanes; a lane holds at most 255 * 256 * 256 plus the half, so none carries
/// into the next.
#[inline(always)]
fn mix_lanes(lo: u64, hi: u64, weight: u32) -> [u8; 4] {
    let weight = u64::from(weight);
    let keep = 256 - weight;
    let even = (((lo & EVEN) * keep + (hi & EVEN) * weight + HALF) >> 16) & BYTES;
    let odd = ((((lo >> 16) & EVEN) * keep + ((hi >> 16) & EVEN) * weight + HALF) >> 16) & BYTES;
    // Channels 0 and 1 are now the low two bytes of the word, 2 and 3 the two bytes above
    // bit 32.
    let both = even | (odd << 8);
    ((both & 0xffff) as u32 | ((both >> 16) & 0xffff_0000) as u32).to_le_bytes()
}

/// Mix two drawing rows by a row tap's weight, out of 256: the vertical half of the bilinear
/// mix, for every pixel of a tile's row at once. A channel comes out as 256 times its value,
/// which sixteen bits hold exactly, so the mix along the row can be done afterwards without
/// changing a bit of the sum of four weighted pixels the two halves stand for.
///
/// This loop and [`mix_columns`] are written over flat runs of numbers of one width, and kept
/// out of line so the compiler sees runs that cannot overlap: it then turns them into vector
/// instructions, eight or sixteen channels at a time.
#[inline(never)]
fn mix_rows(into: &mut [[u16; 4]], top: &[[u8; 4]], bottom: &[[u8; 4]], weight: u32) {
    let weight = weight as u16;
    let keep = 256 - weight;
    let values = top.as_flattened().iter().zip(bottom.as_flattened());
    for (out, (top, bottom)) in into.as_flattened_mut().iter_mut().zip(values) {
        *out = u16::from(*top) * keep + u16::from(*bottom) * weight;
    }
}

/// Mix the left and right taps of a run of output pixels by their column weights, out of 256,
/// and round to bytes: the horizontal half of the bilinear mix.
///
/// A tap's channel is `256 * whole + part`. The sum the mix stands for is
/// `(lo * keep + hi * weight + 32768) >> 16`, which needs 25 bits; mixing the whole and the part
/// on their own gives the same result out of two sums that fit in 16:
/// `(mixed whole + (mixed part >> 8) + 128) >> 8`. Dropping the low byte of the mixed part
/// before the half is added loses nothing, because the half is a whole number of 256ths.
#[inline(never)]
fn mix_columns(into: &mut [u8], lo: &[u16], hi: &[u16], weights: &[u16]) {
    let taps = lo.iter().zip(hi).zip(weights);
    for (out, ((lo, hi), weight)) in into.iter_mut().zip(taps) {
        let keep = 256 - weight;
        let whole = (lo >> 8) * keep + (hi >> 8) * weight;
        let part = (lo & 0xff) * keep + (hi & 0xff) * weight;
        *out = ((whole + (part >> 8) + 128) >> 8) as u8;
    }
}

/// One source tile being sampled into the output rows it reaches.
pub struct TileSampler<'a> {
    sampler: &'a Sampler,
    source: &'a SourceTile,
    reach: Rect,
    mixed: &'a mut Vec<[u16; 4]>,
    lo: &'a mut Vec<[u16; 4]>,
    hi: &'a mut Vec<[u16; 4]>,
}

impl<'a> TileSampler<'a> {
    /// Start sampling `source` into `reach`, which is the tile's [`Sampler::reach`].
    pub fn new(
        sampler: &'a Sampler,
        source: &'a SourceTile,
        reach: Rect,
        scratch: &'a mut Scratch,
    ) -> (Self, &'a mut BlendScratch) {
        let Scratch {
            mixed,
            lo,
            hi,
            blend,
        } = scratch;
        if matches!(sampler.kind, Kind::Grid { .. }) {
            mixed.resize(source.read.w as usize, [0; 4]);
            lo.resize(reach.w as usize, [0; 4]);
            hi.resize(reach.w as usize, [0; 4]);
        }
        let walk = TileSampler {
            sampler,
            source,
            reach,
            mixed,
            lo,
            hi,
        };
        (walk, blend)
    }

    /// The run of output columns on row `y` that this tile draws, which can be empty. This also
    /// makes the row ready for [`sample`], so it is called once before sampling the row.
    ///
    /// [`sample`]: TileSampler::sample
    pub fn span(&mut self, y: u32) -> (u32, u32) {
        let (from, to) = (self.reach.x as u32, self.reach.right() as u32);
        let source = self.source;
        match &self.sampler.kind {
            Kind::Shift { .. } => (from, to),
            Kind::Grid { columns, rows } => {
                let row = rows.taps[y as usize];
                mix_rows(
                    self.mixed,
                    source.row(row.lo),
                    source.row(row.hi),
                    row.weight,
                );
                if source.solid {
                    return (from, to);
                }
                // A tile with a pencil line through it is mostly nothing. The output pixels
                // that take anything from the line are the ones with a tap between the row's
                // first and last pixel with any alpha; the rest would sample to nothing.
                let Some(first) = self.mixed.iter().position(|pixel| pixel[3] != 0) else {
                    return (from, from);
                };
                let last = self
                    .mixed
                    .iter()
                    .rposition(|pixel| pixel[3] != 0)
                    .unwrap_or(first);
                let left = source.read.x as u32;
                let taps = &columns.taps[from as usize..to as usize];
                let skip = taps.partition_point(|tap| ((tap.hi - left) as usize) < first);
                let keep = taps.partition_point(|tap| (tap.lo - left) as usize <= last);
                (from + skip as u32, from + keep.max(skip) as u32)
            }
            Kind::Free { inverse, .. } => {
                let (mut from, mut to) = (from, to);
                let core = source.core;
                let (row_x, row_y) = source_row(*inverse, y);
                let outside = |x: u32| {
                    let at = source_point(*inverse, row_x, row_y, x as f32 + 0.5);
                    at.x < core.x as f32
                        || at.x >= core.right() as f32
                        || at.y < core.y as f32
                        || at.y >= core.bottom() as f32
                };
                // Along a row the point moves steadily across the drawing, so each edge of
                // the core is crossed once and the pixels inside it are one run. Walking in
                // from both ends of the bounding box finds that run with the same test, on the
                // same numbers, that every other tile uses.
                while from < to && outside(from) {
                    from += 1;
                }
                while to > from && outside(to - 1) {
                    to -= 1;
                }
                (from, to)
            }
        }
    }

    /// Sample output columns `from..to` of row `y` into `into`: four bytes per column. The
    /// columns must lie inside the run that [`span`] has just returned for the row.
    ///
    /// [`span`]: TileSampler::span
    pub fn sample(&mut self, y: u32, from: u32, to: u32, into: &mut [u8]) {
        let source = self.source;
        let left = source.read.x as u32;
        match &self.sampler.kind {
            Kind::Shift { dx, dy } => {
                let row = source.row((y as i32 - dy) as u32);
                let start = (from as i32 - dx - source.read.x) as usize;
                let run = &row[start..start + (to - from) as usize];
                into.copy_from_slice(run.as_flattened());
            }
            Kind::Grid { columns, .. } => {
                let run = from as usize..to as usize;
                let mixed = self.mixed.as_slice();
                let lo = &mut self.lo[..run.len()];
                let hi = &mut self.hi[..run.len()];
                // Fetch each pixel's two taps into runs of their own, so the mix that follows
                // reads straight through its inputs.
                let taps = lo.iter_mut().zip(hi.iter_mut());
                for ((lo, hi), tap) in taps.zip(&columns.taps[run.clone()]) {
                    *lo = mixed[(tap.lo - left) as usize];
                    *hi = mixed[(tap.hi - left) as usize];
                }
                mix_columns(
                    into,
                    lo.as_flattened(),
                    hi.as_flattened(),
                    columns.weights[run].as_flattened(),
                );
            }
            Kind::Free { inverse, .. } => {
                let (row_x, row_y) = source_row(*inverse, y);
                // Half-integer pixel centres are exact in f32, so counting them is the same as
                // converting each column.
                let mut px = from as f32 + 0.5;
                for out in into.chunks_exact_mut(4) {
                    let at = source_point(*inverse, row_x, row_y, px);
                    px += 1.0;
                    let column = tap(at.x, source.size.w);
                    let row = tap(at.y, source.size.h);
                    let (lo, hi) = ((column.lo - left) as usize, (column.hi - left) as usize);
                    let (top, bottom) = (source.row(row.lo), source.row(row.hi));
                    // Down the two columns first, then across, as the zoom and pan does it.
                    let weight = u64::from(row.weight);
                    let keep = 256 - weight;
                    let lo = spread(top[lo]) * keep + spread(bottom[lo]) * weight;
                    let hi = spread(top[hi]) * keep + spread(bottom[hi]) * weight;
                    out.copy_from_slice(&mix_lanes(lo, hi, column.weight));
                }
            }
        }
    }
}

/// Sample one source tile into a tile of its own, to be kept for the frames that show the same
/// drawing through the same transform.
pub fn render_tile(
    sampler: &Sampler,
    source: &SourceTile,
    scratch: &mut Scratch,
) -> Option<RenderedTile> {
    let reach = sampler.reach(source.core)?;
    let row_bytes = reach.w as usize * 4;
    let mut rgba = vec![0u8; row_bytes * reach.h as usize];
    let (mut walk, _) = TileSampler::new(sampler, source, reach, scratch);
    let mut full = true;
    let mut any = false;
    for (y, row) in (reach.y as u32..).zip(rgba.chunks_exact_mut(row_bytes)) {
        let (from, to) = walk.span(y);
        full &= to - from == reach.w;
        if from == to {
            continue;
        }
        any = true;
        let start = (from - reach.x as u32) as usize * 4;
        walk.sample(
            y,
            from,
            to,
            &mut row[start..start + (to - from) as usize * 4],
        );
    }
    any.then_some(RenderedTile {
        x: reach.x as u32,
        y: reach.y as u32,
        w: reach.w,
        h: reach.h,
        rgba,
        opaque: source.solid && full,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache::TILE;

    /// The sampler this module replaced: one tile, every pixel of its bounding box tested and
    /// sampled on its own with the library's `floor` and `round`. It is kept as the statement
    /// of what the picture is; the tests hold the faster paths to it bit for bit.
    fn reference(source: &SourceTile, transform: Transform, out: Size) -> Option<RenderedTile> {
        if source.core.is_empty() || out.w == 0 || out.h == 0 {
            return None;
        }
        let core = source.core;
        if let Some((dx, dy)) = integer_translation(transform) {
            let left = (core.x + dx).max(0);
            let top = (core.y + dy).max(0);
            let right = (core.right() + dx).min(out.w as i32);
            let bottom = (core.bottom() + dy).min(out.h as i32);
            if right <= left || bottom <= top {
                return None;
            }
            let (w, h) = ((right - left) as u32, (bottom - top) as u32);
            let mut rgba = Vec::new();
            for y in top..bottom {
                let row = source.row((y - dy) as u32);
                let start = (left - dx - source.read.x) as usize;
                rgba.extend_from_slice(row[start..start + w as usize].as_flattened());
            }
            return Some(RenderedTile {
                x: left as u32,
                y: top as u32,
                w,
                h,
                rgba,
                opaque: false,
            });
        }
        let inverse = transform.invert()?;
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
        for y in y0..y1 {
            let (row_x, row_y) = source_row(inverse, y);
            let row = (y - y0) as usize * w as usize * 4;
            let mut px = x0 as f32 + 0.5;
            for x in x0..x1 {
                let at = source_point(inverse, row_x, row_y, px);
                px += 1.0;
                if at.x < core.x as f32
                    || at.x >= core.right() as f32
                    || at.y < core.y as f32
                    || at.y >= core.bottom() as f32
                {
                    continue;
                }
                let i = row + (x - x0) as usize * 4;
                rgba[i..i + 4].copy_from_slice(&reference_sample(source, at));
            }
        }
        Some(RenderedTile {
            x: x0,
            y: y0,
            w,
            h,
            rgba,
            opaque: false,
        })
    }

    fn reference_sample(source: &SourceTile, at: Point) -> [u8; 4] {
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
        let read = source.read;
        let at = |x: i32, y: i32| {
            source.data[(y - read.y) as usize * read.w as usize + (x - read.x) as usize]
        };
        let (p00, p10, p01, p11) = (at(cx0, cy0), at(cx1, cy0), at(cx0, cy1), at(cx1, cy1));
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

    /// A small generator of repeatable noise, so the tests need no dependency.
    struct Noise(u64);

    impl Noise {
        fn next(&mut self) -> u32 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (self.0 >> 33) as u32
        }

        fn unit(&mut self) -> f32 {
            (self.next() % 1_000_000) as f32 / 1_000_000.0
        }
    }

    /// A drawing of noisy premultiplied pixels, with holes, cut into the compositor's tiles.
    fn noisy_tiles(size: Size, noise: &mut Noise) -> Vec<SourceTile> {
        let mut pixels = vec![[0u8; 4]; size.area() as usize];
        for (i, px) in pixels.iter_mut().enumerate() {
            let (x, y) = (i as u32 % size.w, i as u32 / size.w);
            // A band with no paint and a band of solid paint, so both ends of alpha are hit.
            let alpha = if (x / 24 + y / 16) % 5 == 0 {
                0
            } else if (x / 40) % 3 == 0 {
                255
            } else {
                noise.next() % 256
            };
            for value in px.iter_mut().take(3) {
                *value = (noise.next() % (alpha + 1)) as u8;
            }
            px[3] = alpha as u8;
        }
        let mut tiles = Vec::new();
        for ty in 0..size.h.div_ceil(TILE) {
            for tx in 0..size.w.div_ceil(TILE) {
                let core = Rect::new(
                    (tx * TILE) as i32,
                    (ty * TILE) as i32,
                    TILE.min(size.w - tx * TILE),
                    TILE.min(size.h - ty * TILE),
                );
                let x = (core.x - 1).max(0);
                let y = (core.y - 1).max(0);
                let right = (core.right() + 1).min(size.w as i32);
                let bottom = (core.bottom() + 1).min(size.h as i32);
                let read = Rect::new(x, y, (right - x) as u32, (bottom - y) as u32);
                let mut data = Vec::with_capacity(read.area() as usize);
                for row in read.y..read.bottom() {
                    let from = row as usize * size.w as usize + read.x as usize;
                    data.extend_from_slice(&pixels[from..from + read.w as usize]);
                }
                tiles.push(SourceTile {
                    read,
                    core,
                    size,
                    data,
                    solid: false,
                });
            }
        }
        tiles
    }

    /// Every tile of a drawing through `transform` must come out of the sampler exactly as it
    /// came out of the reference, and the tiles together must not draw a pixel twice.
    fn assert_matches_reference(size: Size, out: Size, transform: Transform, noise: &mut Noise) {
        let sampler = Sampler::new(transform, out, size).expect("a sampler");
        let mut scratch = Scratch::default();
        let mut drawn = vec![0u8; out.area() as usize];
        for tile in noisy_tiles(size, noise) {
            let want = reference(&tile, transform, out);
            let got = render_tile(&sampler, &tile, &mut scratch);
            let Some(want) = want else {
                assert!(
                    got.is_none(),
                    "a tile out of frame was sampled: {transform:?}"
                );
                continue;
            };
            let blank = want.rgba.chunks_exact(4).all(|p| p[3] == 0);
            let Some(got) = got else {
                assert!(blank, "a tile in frame was not sampled: {transform:?}");
                continue;
            };
            // The two may frame the tile differently; compare them pixel by pixel in the output.
            let at = |tile: &RenderedTile, x: u32, y: u32| -> [u8; 4] {
                if x < tile.x || y < tile.y || x >= tile.x + tile.w || y >= tile.y + tile.h {
                    return [0; 4];
                }
                let i = (((y - tile.y) * tile.w + (x - tile.x)) * 4) as usize;
                [
                    tile.rgba[i],
                    tile.rgba[i + 1],
                    tile.rgba[i + 2],
                    tile.rgba[i + 3],
                ]
            };
            let x0 = want.x.min(got.x);
            let y0 = want.y.min(got.y);
            let x1 = (want.x + want.w).max(got.x + got.w);
            let y1 = (want.y + want.h).max(got.y + got.h);
            for y in y0..y1 {
                for x in x0..x1 {
                    assert_eq!(
                        at(&got, x, y),
                        at(&want, x, y),
                        "output pixel ({x}, {y}) of the tile at {:?} through {transform:?}",
                        tile.core
                    );
                }
            }
            // Which pixels the tile claims, whatever their colour.
            let (mut walk, _) = TileSampler::new(&sampler, &tile, got.rect(), &mut scratch);
            for y in got.y..got.y + got.h {
                let (from, to) = walk.span(y);
                for x in from..to {
                    drawn[(y * out.w + x) as usize] += 1;
                }
            }
        }
        assert!(
            drawn.iter().all(|count| *count <= 1),
            "an output pixel was drawn by two tiles through {transform:?}"
        );
    }

    #[test]
    fn the_taps_are_the_ones_floor_and_round_give() {
        let reference = |at: f32, size: u32| {
            let f = at - 0.5;
            let first = f.floor() as i32;
            let weight = ((f - first as f32) * 256.0).round().clamp(0.0, 256.0) as u32;
            let last = size as i32 - 1;
            Tap {
                lo: first.clamp(0, last) as u32,
                hi: first.saturating_add(1).clamp(0, last) as u32,
                weight,
            }
        };
        let check = |at: f32| {
            for size in [1, 2, 1920] {
                assert_eq!(
                    tap(at, size),
                    reference(at, size),
                    "at {at:e} ({:#x})",
                    at.to_bits()
                );
            }
        };
        // Every weight boundary, and the floats on both sides of it, at several distances from
        // the origin.
        for base in [0.0f32, 0.5, 1.0, 63.5, 64.0, 1000.0, 1919.5, 4096.0] {
            for step in 0..=512 {
                let at = base + step as f32 / 512.0;
                check(at);
                check(f32::from_bits(at.to_bits().wrapping_add(1)));
                check(f32::from_bits(at.to_bits().wrapping_sub(1)));
                check(-at);
            }
        }
        // Numbers a camera would never produce, which must still not disagree or overflow.
        for at in [
            f32::MIN_POSITIVE,
            -f32::MIN_POSITIVE,
            1e-30,
            0.499_999_97,
            0.500_000_06,
            3e9,
            -3e9,
            2_147_483_648.0,
            -2_147_483_648.0,
            f32::MAX,
            f32::MIN,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
        ] {
            check(at);
        }
        let mut noise = Noise(7);
        for _ in 0..2_000_000 {
            // Any bit pattern at all, then points where a drawing actually is.
            check(f32::from_bits(noise.next() ^ (noise.next() << 16)));
            check(noise.unit() * 2048.0 - 64.0);
            check(noise.unit());
        }
    }

    #[test]
    fn a_whole_pixel_move_matches_the_reference() {
        let mut noise = Noise(1);
        let size = Size::new(200, 150);
        for (dx, dy) in [(0.0, 0.0), (7.0, -3.0), (-70.0, 40.0), (130.0, 100.0)] {
            let transform = Transform::translate(dx, dy);
            let sampler = Sampler::new(transform, Size::new(160, 120), size).expect("a sampler");
            assert!(sampler.copies());
            assert_matches_reference(size, Size::new(160, 120), transform, &mut noise);
        }
    }

    #[test]
    fn a_zoom_and_pan_matches_the_reference() {
        let mut noise = Noise(2);
        let size = Size::new(200, 150);
        let out = Size::new(180, 130);
        // The poses of the library's films, an exact doubling, a reduction to a thumbnail, and
        // a spread of others.
        let mut poses = vec![
            (1.05, 1.05, -3.25, 8.5),
            (1.12, 1.12, -31.786_255, -17.3),
            (2.0, 2.0, 0.0, 0.0),
            (0.075, 0.075, 1.0, 2.0),
            (1.0, 1.0, 0.5, 0.25),
            (0.999, 1.001, 0.0, 0.0),
            (37.0, 41.0, -900.0, -700.0),
        ];
        for _ in 0..40 {
            let scale = 0.2 + noise.unit() * 3.0;
            poses.push((
                scale,
                scale * (0.9 + noise.unit() * 0.2),
                noise.unit() * 300.0 - 250.0,
                noise.unit() * 300.0 - 250.0,
            ));
        }
        for (sx, sy, tx, ty) in poses {
            let transform = Transform::scale(sx, sy).then(Transform::translate(tx, ty));
            let sampler = Sampler::new(transform, out, size).expect("a sampler");
            assert!(matches!(sampler.kind, Kind::Grid { .. }), "{transform:?}");
            assert_matches_reference(size, out, transform, &mut noise);
        }
    }

    #[test]
    fn a_rotated_camera_matches_the_reference() {
        let mut noise = Noise(3);
        let size = Size::new(200, 150);
        let out = Size::new(180, 130);
        let mut poses = vec![
            (1.06, 4.0, 0.0, 0.0),
            (1.0, 90.0, 150.0, 0.0),
            (1.0, 180.0, 180.0, 130.0),
            (0.5, -33.0, 20.0, 60.0),
            (3.0, 1.5, -200.0, -100.0),
        ];
        for _ in 0..40 {
            poses.push((
                0.3 + noise.unit() * 2.5,
                noise.unit() * 360.0,
                noise.unit() * 300.0 - 100.0,
                noise.unit() * 300.0 - 100.0,
            ));
        }
        for (scale, degrees, tx, ty) in poses {
            let transform = Transform::scale(scale, scale)
                .then(Transform::rotate(degrees.to_radians()))
                .then(Transform::translate(tx, ty));
            let sampler = Sampler::new(transform, out, size).expect("a sampler");
            assert!(matches!(sampler.kind, Kind::Free { .. }), "{transform:?}");
            assert_matches_reference(size, out, transform, &mut noise);
        }
    }

    #[test]
    fn a_flat_transform_has_no_sampler() {
        let flat = Transform::scale(0.0, 1.0);
        assert!(Sampler::new(flat, Size::new(8, 8), Size::new(8, 8)).is_none());
    }

    fn opaque_strip(size: Size) -> Vec<SourceTile> {
        (0..size.w / TILE)
            .map(|tx| {
                let core = Rect::new((tx * TILE) as i32, 0, TILE, size.h);
                let x = (core.x - 1).max(0);
                let right = (core.right() + 1).min(size.w as i32);
                let read = Rect::new(x, 0, (right - x) as u32, size.h);
                SourceTile {
                    read,
                    core,
                    size,
                    data: vec![[40, 80, 120, 255]; read.area() as usize],
                    solid: true,
                }
            })
            .collect()
    }

    #[test]
    fn neighbouring_tiles_agree_on_which_of_them_draws_an_output_pixel() {
        // A strip of opaque paint as wide as a 1080p field, cut into tiles as the compositor
        // cuts it, through a camera 91 frames into the library's Kite film at 1280 pixels wide.
        // The centre of output column 953 falls 0.0005 of a drawing pixel short of the edge
        // between the tiles at 1344 and 1408.
        let size = Size::new(1920, 8);
        let zoom = Transform {
            a: 0.699_777_36,
            b: 0.0,
            c: 0.0,
            d: 0.699_777_36,
            tx: -31.786_255,
            ty: 0.0,
        };
        // The same camera turned a little, which takes the other sampling path.
        let turned = Transform::translate(-960.0, -4.0)
            .then(Transform::scale(0.699_777_36, 0.699_777_36))
            .then(Transform::rotate(0.4f32.to_radians()))
            .then(Transform::translate(640.0, 3.0));
        for (transform, out) in [(zoom, Size::new(1280, 6)), (turned, Size::new(1280, 6))] {
            let sampler = Sampler::new(transform, out, size).expect("a sampler");
            let mut scratch = Scratch::default();
            let mut drawn = vec![0u8; out.area() as usize];
            for tile in opaque_strip(size) {
                let Some(rendered) = render_tile(&sampler, &tile, &mut scratch) else {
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
            // The strip is wider than the output through this camera, so every output pixel
            // whose centre is inside the paint must be drawn by exactly one tile.
            let inverse = transform.invert().expect("invertible");
            for y in 0..out.h {
                for x in 0..out.w {
                    let at = inverse.apply(Point::new(x as f32 + 0.5, y as f32 + 0.5));
                    let margin = 0.01;
                    let inside = at.x > margin
                        && at.x < size.w as f32 - margin
                        && at.y > margin
                        && at.y < size.h as f32 - margin;
                    if inside {
                        assert_eq!(
                            drawn[(y * out.w + x) as usize],
                            1,
                            "output pixel ({x}, {y}) should be drawn by exactly one tile"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn an_identity_transform_copies_the_tile() {
        let size = Size::new(4, 4);
        let tile = SourceTile {
            read: size.as_rect(),
            core: size.as_rect(),
            size,
            data: vec![[10, 20, 30, 255]; 16],
            solid: true,
        };
        let sampler = Sampler::new(Transform::IDENTITY, Size::new(8, 8), size).expect("sampler");
        let rendered = render_tile(&sampler, &tile, &mut Scratch::default()).expect("tile");
        assert_eq!(
            (rendered.x, rendered.y, rendered.w, rendered.h),
            (0, 0, 4, 4)
        );
        assert!(rendered.opaque);
        assert_eq!(&rendered.rgba[..4], &[10, 20, 30, 255]);
    }

    #[test]
    fn sampling_outside_a_tile_is_transparent_and_inside_keeps_the_colour() {
        let size = Size::new(4, 4);
        let tile = SourceTile {
            read: size.as_rect(),
            core: size.as_rect(),
            size,
            data: vec![[40, 80, 120, 255]; 16],
            solid: true,
        };
        // Scale by two: every source pixel covers a two-by-two output block.
        let double = Sampler::new(Transform::scale(2.0, 2.0), Size::new(8, 8), size).expect("ok");
        let rendered = render_tile(&double, &tile, &mut Scratch::default()).expect("tile");
        assert_eq!(
            (rendered.x, rendered.y, rendered.w, rendered.h),
            (0, 0, 8, 8)
        );
        assert_eq!(&rendered.rgba[..4], &[40, 80, 120, 255]);
        // Shifting right leaves the first column to whatever is behind.
        let shift =
            Sampler::new(Transform::translate(1.0, 0.0), Size::new(8, 4), size).expect("ok");
        let shifted = render_tile(&shift, &tile, &mut Scratch::default()).expect("tile");
        assert_eq!((shifted.x, shifted.w), (1, 4));
        assert_eq!(shifted.rgba[3], 255);
    }

    #[test]
    fn a_cell_of_output_knows_which_drawing_pixels_it_falls_in() {
        let size = Size::new(256, 256);
        let out = Size::new(128, 128);
        let cell = Rect::new(32, 32, 32, 32);
        let copy = Sampler::new(Transform::translate(-64.0, 0.0), out, size).expect("ok");
        assert_eq!(copy.footprint(cell), Some(Rect::new(96, 32, 32, 32)));
        // Past the drawing's left edge there is nothing to be solid.
        let off = Sampler::new(Transform::translate(40.0, 0.0), out, size).expect("ok");
        assert_eq!(off.footprint(cell), None);
        // Half size: the cell's 32 pixel centres fall on drawing pixels 65 to 127.
        let half = Sampler::new(Transform::scale(0.5, 0.5), out, size).expect("ok");
        assert_eq!(half.footprint(cell), Some(Rect::new(65, 65, 63, 63)));
        // A quarter turn about the output's centre, at half size.
        let turned = Transform::translate(-128.0, -128.0)
            .then(Transform::scale(0.5, 0.5))
            .then(Transform::rotate(90f32.to_radians()))
            .then(Transform::translate(64.0, 64.0));
        let turned = Sampler::new(turned, out, size).expect("ok");
        let footprint = turned.footprint(cell).expect("inside the drawing");
        assert!(
            footprint.x >= 64 && footprint.right() <= 130,
            "{footprint:?}"
        );
        assert!(
            footprint.y >= 126 && footprint.bottom() <= 193,
            "{footprint:?}"
        );
    }
}
