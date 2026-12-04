//! Pixel work for the compositor: putting sampled drawings over the frame, and drawing the
//! editor's overlays.

use pegbar_core::prelude::*;

use crate::cache::{RenderedTile, SourceTile};
use crate::sample::{Sampler, Scratch, TileSampler};

/// A plane's opacity as the 0..=256 factor its pixels are scaled by.
pub fn opacity_factor(opacity: f32) -> u32 {
    (opacity.clamp(0.0, 1.0) * 256.0).round() as u32
}

/// How a plane's pixels go over the frame.
#[derive(Clone, Copy, Debug)]
pub struct Ink {
    opacity: f32,
    factor: u32,
    blend: Blend,
}

impl Ink {
    /// A plane's opacity and blend mode.
    pub fn new(opacity: f32, blend: Blend) -> Self {
        Ink {
            opacity,
            factor: if opacity > 0.0 {
                opacity_factor(opacity)
            } else {
                0
            },
            blend,
        }
    }

    /// True when nothing of the plane shows.
    pub fn is_clear(self) -> bool {
        self.factor == 0
    }

    /// True when an opaque pixel of the plane replaces what is under it, so opaque runs can be
    /// copied and solid paint hides the planes behind.
    pub fn covers(self) -> bool {
        self.factor == 256 && self.blend == Blend::Normal
    }
}

/// Sample one source tile through the camera straight over `out`. Returns the output rectangle
/// the tile can reach, or `None` when it is out of frame.
pub fn draw_tile(
    out: &mut Frame,
    sampler: &Sampler,
    source: &SourceTile,
    ink: Ink,
    scratch: &mut Scratch,
) -> Option<Rect> {
    let reach = sampler.reach(source.core)?;
    let width = out.width as usize;
    let (mut walk, blend) = TileSampler::new(sampler, source, reach, scratch);
    // Solid paint at full strength replaces what is under it: sample it into the frame itself.
    let direct = source.solid && ink.covers();
    for y in reach.y as u32..reach.bottom() as u32 {
        let (from, to) = walk.span(y);
        if from == to {
            continue;
        }
        let start = (y as usize * width + from as usize) * 4;
        let bytes = (to - from) as usize * 4;
        let target = &mut out.rgba[start..start + bytes];
        if direct {
            walk.sample(y, from, to, target);
        } else {
            blend.row.resize(bytes, 0);
            walk.sample(y, from, to, &mut blend.row);
            composite_span(target, &blend.row, ink, &mut blend.blender);
        }
    }
    Some(reach)
}

/// Composite one sampled output tile over `out`.
pub fn composite_tile(out: &mut Frame, tile: &RenderedTile, ink: Ink, blender: &mut Blender) {
    if tile.w == 0 || tile.h == 0 || ink.is_clear() {
        return;
    }
    let row_bytes = tile.w as usize * 4;
    let direct = tile.opaque && ink.covers();
    for (y, row) in (tile.y as usize..).zip(tile.rgba.chunks_exact(row_bytes)) {
        let to = (y * out.width as usize + tile.x as usize) * 4;
        let target = &mut out.rgba[to..to + row_bytes];
        if direct {
            target.copy_from_slice(row);
        } else {
            composite_span(target, row, ink, blender);
        }
    }
}

/// Working space for compositing, kept between runs and frames.
#[derive(Debug, Default)]
pub struct Blender {
    /// For each channel of a run, how much of the frame shows through it, out of 255.
    through: Vec<u16>,
    /// The blend tables in use, most recently made last.
    tables: Vec<BlendTable>,
}

/// How many blend tables are kept: one for each way a plane in the scene blends, with room for
/// a scene that uses all three modes and one of them at two strengths.
const BLEND_TABLES: usize = 4;

/// What a plane that multiplies, screens or overlays makes of an opaque pixel under one of its
/// own opaque pixels.
///
/// Those blends are worked out in floating point, with two divisions and a rounding for every
/// channel, which is some twenty times the cost of source-over. Between two opaque pixels the
/// answer for a channel depends on nothing but the two channel values, so all 65,536 answers
/// are worked out once, by the same arithmetic, and looked up after that. A beam of light
/// across a painted night sky is opaque on opaque nearly everywhere; the few pixels on its
/// soft edge still take the long way.
#[derive(Debug)]
struct BlendTable {
    opacity: u32,
    blend: Blend,
    /// The channel that results, indexed by the plane's channel times 256 plus the frame's.
    channel: Box<[u8]>,
    /// The alpha that results, the same for every pair.
    alpha: u8,
}

impl BlendTable {
    fn new(opacity: f32, blend: Blend) -> Self {
        let (as_, ab, ar) = blend_alphas(1.0, opacity, 255);
        let mut channel = vec![0u8; 1 << 16].into_boxed_slice();
        for (index, slot) in channel.iter_mut().enumerate() {
            let (src, dst) = ((index >> 8) as u8, index as u8);
            *slot = blend_channel(src, dst, 1.0, as_, ab, ar, blend);
        }
        BlendTable {
            opacity: opacity.to_bits(),
            blend,
            channel,
            alpha: blend_alpha(ar),
        }
    }
}

impl Blender {
    /// Where the table for a plane's opacity and blend mode is kept, making it if need be.
    fn table(&mut self, opacity: f32, blend: Blend) -> usize {
        let wanted =
            |table: &BlendTable| table.opacity == opacity.to_bits() && table.blend == blend;
        if let Some(at) = self.tables.iter().position(wanted) {
            return at;
        }
        if self.tables.len() == BLEND_TABLES {
            self.tables.remove(0);
        }
        self.tables.push(BlendTable::new(opacity, blend));
        self.tables.len() - 1
    }
}

/// Composite a run of premultiplied source pixels over the same run of the frame.
pub fn composite_span(dst: &mut [u8], src: &[u8], ink: Ink, blender: &mut Blender) {
    if ink.is_clear() {
        return;
    }
    if ink.blend != Blend::Normal {
        blend_span(dst, src, ink, blender);
        return;
    }
    // Source-over is the same sum for every channel of a pixel, alpha included: the source
    // scaled by the plane's opacity, plus what shows through of the frame. A wash of ink has a
    // different alpha on every pixel, so there is nothing to gain from telling pixels apart and
    // a lot from doing sixteen channels at a time. First how much shows through each pixel,
    // once per channel, then one pass over the bytes.
    let factor = ink.factor as u16;
    let through = &mut blender.through;
    through.resize(src.len(), 0);
    for (through, pixel) in through.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
        let alpha = (u16::from(pixel[3]) * factor + 128) >> 8;
        through.copy_from_slice(&[255 - alpha; 4]);
    }
    source_over(dst, src, through, factor);
}

/// Composite a run of a plane that multiplies, screens or overlays.
fn blend_span(dst: &mut [u8], src: &[u8], ink: Ink, blender: &mut Blender) {
    // The table is made when the first pixel that can use it turns up: a plane of soft marks
    // over clear film never asks for one.
    let mut table: Option<usize> = None;
    for (d, s) in dst.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
        if s[3] == 0 {
            continue;
        }
        if s[3] != 255 || d[3] != 255 {
            composite_pixel(d, [s[0], s[1], s[2], s[3]], ink.opacity, ink.blend);
            continue;
        }
        let at = *table.get_or_insert_with(|| blender.table(ink.opacity, ink.blend));
        let table = &blender.tables[at];
        for c in 0..3 {
            d[c] = table.channel[usize::from(s[c]) << 8 | usize::from(d[c])];
        }
        d[3] = table.alpha;
    }
}

/// Put a run of source channels, scaled by `factor` out of 256, over the same run of the frame,
/// of which `through` out of 255 shows through each. Every number on the way fits sixteen bits.
/// A channel through which everything shows is left exactly as it was, whatever the source
/// holds there.
///
/// Kept out of line so the compiler sees three runs that cannot overlap, and turns the loop
/// into vector instructions.
#[inline(never)]
fn source_over(dst: &mut [u8], src: &[u8], through: &[u16], factor: u16) {
    for ((d, s), through) in dst.iter_mut().zip(src).zip(through) {
        let source = (u16::from(*s) * factor + 128) >> 8;
        let under = u16::from(*d) * through + 128;
        let over = (source + ((under + (under >> 8)) >> 8)) as u8;
        // All ones where the source has a say, so the choice is arithmetic and not a branch.
        let mask = 0u8.wrapping_sub(u8::from(*through != 255));
        *d = (*d & !mask) | (over & mask);
    }
}

/// Lay a ghost over the frame: wherever the ghost's sheet has anything on it, the tint colour at
/// the sheet's alpha, composited at the ghost's opacity. A ghost on the light table takes the
/// tint's colour: multiplying would leave a graphite line black.
///
/// Only the sheet's alpha is read, so the two steps this stands for, recolouring the sheet and
/// compositing it, come down to one table of 256 premultiplied pixels and one pass.
pub fn composite_ghost(ghost: &Frame, bounds: Rect, colour: Color, opacity: f32, out: &mut Frame) {
    if ghost.width != out.width || ghost.height != out.height || opacity <= 0.0 {
        return;
    }
    let Some(rect) = bounds.clamp_to(out.size()) else {
        return;
    };
    let factor = opacity_factor(opacity);
    if factor == 0 {
        return;
    }
    let tint = colour.premultiplied();
    // What a sheet pixel of each alpha puts over the frame: the tint scaled to that alpha, then
    // by the ghost's opacity.
    let mut table = [[0u8; 4]; 256];
    for (alpha, entry) in table.iter_mut().enumerate() {
        let alpha = alpha as u16;
        for c in 0..3 {
            let tinted = (u16::from(tint[c]) * alpha / 255) as u8;
            entry[c] = scale_byte(tinted, factor) as u8;
        }
        entry[3] = scale_byte(alpha as u8, factor) as u8;
    }
    let width = out.width as usize;
    let run = rect.w as usize * 4;
    for y in rect.y as usize..rect.bottom() as usize {
        let start = (y * width + rect.x as usize) * 4;
        let sheet = &ghost.rgba[start..start + run];
        let target = &mut out.rgba[start..start + run];
        for (d, s) in target.chunks_exact_mut(4).zip(sheet.chunks_exact(4)) {
            if s[3] == 0 {
                continue;
            }
            let over = table[usize::from(s[3])];
            if over[3] == 0 {
                continue;
            }
            let inv = 255 - u32::from(over[3]);
            for c in 0..4 {
                d[c] = (u32::from(over[c]) + div255(u32::from(d[c]) * inv)) as u8;
            }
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
    let factor = opacity_factor(opacity);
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
    let (as_, ab, ar) = blend_alphas(src_alpha, opacity, dst[3]);
    if as_ <= 0.0 || ar <= 0.0 {
        return;
    }
    for c in 0..3 {
        dst[c] = blend_channel(src[c], dst[c], src_alpha, as_, ab, ar, blend);
    }
    dst[3] = blend_alpha(ar);
}

/// The alphas a blend works with: the source's with the plane's opacity, the frame's, and the
/// result's.
#[inline(always)]
fn blend_alphas(src_alpha: f32, opacity: f32, dst_alpha: u8) -> (f32, f32, f32) {
    let as_ = src_alpha * opacity;
    let ab = f32::from(dst_alpha) / 255.0;
    (as_, ab, as_ + ab - as_ * ab)
}

/// One premultiplied channel of a blend: un-premultiply both sides, blend, mix by the source's
/// alpha, premultiply by the result's.
#[inline(always)]
fn blend_channel(src: u8, dst: u8, src_alpha: f32, as_: f32, ab: f32, ar: f32, blend: Blend) -> u8 {
    let cs = f32::from(src) / 255.0 / src_alpha;
    let cb = if ab > 0.0 {
        f32::from(dst) / 255.0 / ab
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
    (straight * ar * 255.0).round().clamp(0.0, 255.0) as u8
}

#[inline(always)]
fn blend_alpha(ar: f32) -> u8 {
    (ar * 255.0).round().clamp(0.0, 255.0) as u8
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

    /// Premultiplied pixels of every alpha over destinations of every alpha.
    fn pixel_pairs() -> Vec<([u8; 4], [u8; 4])> {
        let mut pairs = Vec::new();
        for sa in (0..=255u32).step_by(5) {
            for da in (0..=255u32).step_by(15) {
                for (sk, dk) in [(0u32, 255u32), (255, 0), (128, 77), (255, 255)] {
                    pairs.push((
                        [
                            (sa * sk / 255) as u8,
                            (sa * 40 / 255) as u8,
                            sa as u8,
                            sa as u8,
                        ],
                        [
                            (da * dk / 255) as u8,
                            da as u8,
                            (da * 90 / 255) as u8,
                            da as u8,
                        ],
                    ));
                }
            }
        }
        pairs
    }

    /// The blend modes as they were first written, a pixel at a time, with nothing shared or
    /// looked up.
    fn blend_as_first_written(dst: &mut [u8], src: [u8; 4], opacity: f32, blend: Blend) {
        if src[3] == 0 || opacity <= 0.0 || opacity_factor(opacity) == 0 {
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

    const OPACITIES: [f32; 10] = [1.0, 0.999, 0.9, 0.55, 0.35, 0.003, 0.001, 0.0, -1.0, 2.0];

    #[test]
    fn a_span_composites_as_its_pixels_do_one_by_one() {
        let mut blender = Blender::default();
        for blend in [
            Blend::Normal,
            Blend::Multiply,
            Blend::Screen,
            Blend::Overlay,
        ] {
            for opacity in OPACITIES {
                let ink = Ink::new(opacity, blend);
                for (src, dst) in pixel_pairs() {
                    let mut want = dst;
                    if blend == Blend::Normal {
                        composite_pixel(&mut want, src, opacity, blend);
                    } else {
                        blend_as_first_written(&mut want, src, opacity, blend);
                    }
                    let mut got = dst;
                    composite_span(&mut got, &src, ink, &mut blender);
                    assert_eq!(got, want, "{src:?} over {dst:?} at {opacity} {blend:?}");
                }
            }
        }
    }

    #[test]
    fn opaque_on_opaque_blends_from_the_table_as_the_arithmetic_does() {
        let mut blender = Blender::default();
        for blend in [Blend::Multiply, Blend::Screen, Blend::Overlay] {
            for opacity in [1.0f32, 0.92, 0.55, 0.003, 2.0] {
                let ink = Ink::new(opacity, blend);
                // Every pair of channel values, three pairs to a pixel.
                let mut src = Vec::new();
                let mut dst = Vec::new();
                for s in 0..=255u8 {
                    for d in 0..=255u8 {
                        src.extend([s, s.wrapping_mul(7), 255 - s, 255]);
                        dst.extend([d, d.wrapping_mul(13), d, 255]);
                    }
                }
                let mut want = dst.clone();
                for (d, s) in want.chunks_exact_mut(4).zip(src.chunks_exact(4)) {
                    blend_as_first_written(d, [s[0], s[1], s[2], s[3]], opacity, blend);
                }
                composite_span(&mut dst, &src, ink, &mut blender);
                assert!(dst == want, "{blend:?} at {opacity}");
            }
        }
        assert_eq!(
            blender.tables.len(),
            BLEND_TABLES,
            "only so many tables are kept"
        );
    }

    /// The ghost pass as it was first written, in two steps: recolour the sheet, keeping each
    /// pixel's alpha, then composite it.
    fn tint_then_composite(sheet: [u8; 4], colour: Color, opacity: f32, dst: &mut [u8; 4]) {
        let t = colour.premultiplied();
        let alpha = u16::from(sheet[3]);
        let tinted = [
            (u16::from(t[0]) * alpha / 255) as u8,
            (u16::from(t[1]) * alpha / 255) as u8,
            (u16::from(t[2]) * alpha / 255) as u8,
            sheet[3],
        ];
        composite_pixel(dst, tinted, opacity, Blend::Normal);
    }

    #[test]
    fn a_ghost_is_the_tint_at_the_sheets_alpha_composited_at_its_opacity() {
        for colour in [
            Color::rgb(64, 132, 214),
            Color::rgb(214, 96, 64),
            Color::rgba(0, 0, 255, 128),
        ] {
            for opacity in [1.0f32, 0.35, 0.233, 0.1167, 0.002, 0.0] {
                let pairs = pixel_pairs();
                let mut ghost = Frame::new(pairs.len() as u32, 1);
                let mut out = Frame::new(pairs.len() as u32, 1);
                let mut want = Vec::new();
                for (i, (sheet, dst)) in pairs.iter().enumerate() {
                    ghost.rgba[i * 4..i * 4 + 4].copy_from_slice(sheet);
                    out.rgba[i * 4..i * 4 + 4].copy_from_slice(dst);
                    let mut pixel = *dst;
                    tint_then_composite(*sheet, colour, opacity, &mut pixel);
                    want.extend_from_slice(&pixel);
                }
                let bounds = Rect::new(0, 0, out.width, 1);
                composite_ghost(&ghost, bounds, colour, opacity, &mut out);
                assert_eq!(out.rgba, want, "{colour:?} at {opacity}");
            }
        }
    }

    #[test]
    fn a_ghost_recolours_and_keeps_alpha() {
        let mut sheet = Frame::new(2, 1);
        sheet.rgba = vec![255, 255, 255, 128, 0, 0, 0, 255];
        let mut out = Frame::new(2, 1);
        let bounds = Rect::new(0, 0, 2, 1);
        composite_ghost(&sheet, bounds, Color::rgb(64, 132, 214), 1.0, &mut out);
        assert_eq!(&out.rgba[..4], &[32, 66, 107, 128]);
        assert_eq!(
            &out.rgba[4..],
            &[64, 132, 214, 255],
            "a graphite line takes the tint"
        );
    }
}
