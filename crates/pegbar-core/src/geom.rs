//! Geometry and colour primitives shared by every subsystem.
//!
//! Coordinates are pixels in the drawing field: `x` grows right, `y` grows down, the origin is
//! the top-left corner of the field. Film coordinates are `f32`; raster rectangles are `i32`
//! origins with `u32` sizes so a rectangle can be clamped against a canvas without overflow.

use serde::{Deserialize, Serialize};

/// A point in film coordinates.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    /// Horizontal position in pixels.
    pub x: f32,
    /// Vertical position in pixels.
    pub y: f32,
}

impl Point {
    /// A point at `(x, y)`.
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }

    /// Distance to `other`.
    pub fn dist(self, other: Point) -> f32 {
        (self.x - other.x).hypot(self.y - other.y)
    }

    /// Linear interpolation towards `other`.
    pub fn lerp(self, other: Point, t: f32) -> Point {
        Point::new(
            self.x + (other.x - self.x) * t,
            self.y + (other.y - self.y) * t,
        )
    }
}

/// A width and height in pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Size {
    /// Width in pixels.
    pub w: u32,
    /// Height in pixels.
    pub h: u32,
}

impl Size {
    /// A size of `w` by `h`.
    pub const fn new(w: u32, h: u32) -> Self {
        Self { w, h }
    }

    /// Pixel count.
    pub fn area(self) -> u64 {
        u64::from(self.w) * u64::from(self.h)
    }

    /// The whole canvas as a rectangle at the origin.
    pub fn as_rect(self) -> Rect {
        Rect::new(0, 0, self.w, self.h)
    }

    /// True when `r` lies inside this size.
    pub fn contains_rect(self, r: Rect) -> bool {
        r.x >= 0 && r.y >= 0 && r.right() <= self.w as i32 && r.bottom() <= self.h as i32
    }
}

/// An axis-aligned pixel rectangle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    /// Left edge.
    pub x: i32,
    /// Top edge.
    pub y: i32,
    /// Width in pixels.
    pub w: u32,
    /// Height in pixels.
    pub h: u32,
}

impl Rect {
    /// A rectangle at `(x, y)` of `w` by `h`.
    pub const fn new(x: i32, y: i32, w: u32, h: u32) -> Self {
        Self { x, y, w, h }
    }

    /// Exclusive right edge.
    pub fn right(self) -> i32 {
        self.x + self.w as i32
    }

    /// Exclusive bottom edge.
    pub fn bottom(self) -> i32 {
        self.y + self.h as i32
    }

    /// True when the rectangle has no pixels.
    pub fn is_empty(self) -> bool {
        self.w == 0 || self.h == 0
    }

    /// Pixel count.
    pub fn area(self) -> u64 {
        u64::from(self.w) * u64::from(self.h)
    }

    /// The smallest rectangle containing both.
    pub fn union(self, other: Rect) -> Rect {
        if self.is_empty() {
            return other;
        }
        if other.is_empty() {
            return self;
        }
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        let right = self.right().max(other.right());
        let bottom = self.bottom().max(other.bottom());
        Rect::new(x, y, (right - x) as u32, (bottom - y) as u32)
    }

    /// The overlap, if any.
    pub fn intersect(self, other: Rect) -> Option<Rect> {
        let x = self.x.max(other.x);
        let y = self.y.max(other.y);
        let right = self.right().min(other.right());
        let bottom = self.bottom().min(other.bottom());
        if right <= x || bottom <= y {
            None
        } else {
            Some(Rect::new(x, y, (right - x) as u32, (bottom - y) as u32))
        }
    }

    /// The part of this rectangle inside a canvas of `size`, or `None` when it misses.
    pub fn clamp_to(self, size: Size) -> Option<Rect> {
        self.intersect(size.as_rect())
    }

    /// True when `p` is inside.
    pub fn contains_point(self, p: Point) -> bool {
        p.x >= self.x as f32
            && p.y >= self.y as f32
            && p.x < self.right() as f32
            && p.y < self.bottom() as f32
    }
}

/// A 2x3 affine transform: `x' = a*x + c*y + tx`, `y' = b*x + d*y + ty`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transform {
    /// Row 0, column 0.
    pub a: f32,
    /// Row 1, column 0.
    pub b: f32,
    /// Row 0, column 1.
    pub c: f32,
    /// Row 1, column 1.
    pub d: f32,
    /// Horizontal translation.
    pub tx: f32,
    /// Vertical translation.
    pub ty: f32,
}

impl Default for Transform {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Transform {
    /// The identity transform.
    pub const IDENTITY: Transform = Transform {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        tx: 0.0,
        ty: 0.0,
    };

    /// A translation.
    pub const fn translate(tx: f32, ty: f32) -> Self {
        Transform {
            tx,
            ty,
            ..Transform::IDENTITY
        }
    }

    /// A scale about the origin.
    pub const fn scale(sx: f32, sy: f32) -> Self {
        Transform {
            a: sx,
            d: sy,
            ..Transform::IDENTITY
        }
    }

    /// A rotation by `radians` about the origin.
    pub fn rotate(radians: f32) -> Self {
        let (s, c) = radians.sin_cos();
        Transform {
            a: c,
            b: s,
            c: -s,
            d: c,
            tx: 0.0,
            ty: 0.0,
        }
    }

    /// `self` followed by `next` (apply `self` first, then `next`).
    pub fn then(self, next: Transform) -> Transform {
        Transform {
            a: next.a * self.a + next.c * self.b,
            b: next.b * self.a + next.d * self.b,
            c: next.a * self.c + next.c * self.d,
            d: next.b * self.c + next.d * self.d,
            tx: next.a * self.tx + next.c * self.ty + next.tx,
            ty: next.b * self.tx + next.d * self.ty + next.ty,
        }
    }

    /// Apply to a point.
    pub fn apply(self, p: Point) -> Point {
        Point::new(
            self.a * p.x + self.c * p.y + self.tx,
            self.b * p.x + self.d * p.y + self.ty,
        )
    }

    /// The inverse, or `None` when the transform is singular.
    pub fn invert(self) -> Option<Transform> {
        let det = self.a * self.d - self.b * self.c;
        if det.abs() < 1e-9 {
            return None;
        }
        let inv = 1.0 / det;
        Some(Transform {
            a: self.d * inv,
            b: -self.b * inv,
            c: -self.c * inv,
            d: self.a * inv,
            tx: (self.c * self.ty - self.d * self.tx) * inv,
            ty: (self.b * self.tx - self.a * self.ty) * inv,
        })
    }

    /// True when this is the identity within a small tolerance.
    pub fn is_identity(self) -> bool {
        (self.a - 1.0).abs() < 1e-6
            && self.b.abs() < 1e-6
            && self.c.abs() < 1e-6
            && (self.d - 1.0).abs() < 1e-6
            && self.tx.abs() < 1e-6
            && self.ty.abs() < 1e-6
    }
}

/// An sRGB colour with straight (non-premultiplied) alpha.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Color {
    /// Red channel.
    pub r: u8,
    /// Green channel.
    pub g: u8,
    /// Blue channel.
    pub b: u8,
    /// Alpha channel, 255 is opaque.
    pub a: u8,
}

impl Default for Color {
    fn default() -> Self {
        Self::BLACK
    }
}

impl Color {
    /// Opaque black.
    pub const BLACK: Color = Color::rgb(0, 0, 0);
    /// Opaque white.
    pub const WHITE: Color = Color::rgb(255, 255, 255);
    /// Fully transparent.
    pub const TRANSPARENT: Color = Color::rgba(0, 0, 0, 0);

    /// An opaque colour.
    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    /// A colour with alpha.
    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Parse `#rgb`, `#rrggbb` or `#rrggbbaa`.
    pub fn from_hex(text: &str) -> Option<Color> {
        let hex = text.strip_prefix('#').unwrap_or(text);
        let byte = |i: usize| u8::from_str_radix(hex.get(i..i + 2)?, 16).ok();
        match hex.len() {
            3 => {
                let nibble = |i: usize| {
                    u8::from_str_radix(hex.get(i..i + 1)?, 16)
                        .ok()
                        .map(|v| v * 17)
                };
                Some(Color::rgb(nibble(0)?, nibble(1)?, nibble(2)?))
            }
            6 => Some(Color::rgb(byte(0)?, byte(2)?, byte(4)?)),
            8 => Some(Color::rgba(byte(0)?, byte(2)?, byte(4)?, byte(6)?)),
            _ => None,
        }
    }

    /// `#rrggbb`, or `#rrggbbaa` when not opaque.
    pub fn to_hex(self) -> String {
        if self.a == 255 {
            format!("#{:02x}{:02x}{:02x}", self.r, self.g, self.b)
        } else {
            format!("#{:02x}{:02x}{:02x}{:02x}", self.r, self.g, self.b, self.a)
        }
    }

    /// Premultiplied RGBA bytes, the layout every raster in Pegbar uses.
    pub fn premultiplied(self) -> [u8; 4] {
        let a = u16::from(self.a);
        [
            ((u16::from(self.r) * a + 127) / 255) as u8,
            ((u16::from(self.g) * a + 127) / 255) as u8,
            ((u16::from(self.b) * a + 127) / 255) as u8,
            self.a,
        ]
    }

    /// True when alpha is 255.
    pub fn is_opaque(self) -> bool {
        self.a == 255
    }

    /// The same colour with a different alpha.
    pub fn with_alpha(self, a: u8) -> Color {
        Color { a, ..self }
    }
}

/// Where a canvas is anchored when it is resized.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Anchor {
    /// Top-left corner.
    TopLeft,
    /// Top edge, centred.
    Top,
    /// Top-right corner.
    TopRight,
    /// Left edge, centred.
    Left,
    /// Centre.
    Center,
    /// Right edge, centred.
    Right,
    /// Bottom-left corner.
    BottomLeft,
    /// Bottom edge, centred.
    Bottom,
    /// Bottom-right corner.
    BottomRight,
}

impl Anchor {
    /// The offset of the old canvas inside the new one when growing from `from` to `to`.
    pub fn offset(self, from: Size, to: Size) -> (i32, i32) {
        let dx = to.w as i64 - from.w as i64;
        let dy = to.h as i64 - from.h as i64;
        let x = match self {
            Anchor::TopLeft | Anchor::Left | Anchor::BottomLeft => 0,
            Anchor::Top | Anchor::Center | Anchor::Bottom => dx.div_euclid(2),
            Anchor::TopRight | Anchor::Right | Anchor::BottomRight => dx,
        };
        let y = match self {
            Anchor::TopLeft | Anchor::Top | Anchor::TopRight => 0,
            Anchor::Left | Anchor::Center | Anchor::Right => dy.div_euclid(2),
            Anchor::BottomLeft | Anchor::Bottom | Anchor::BottomRight => dy,
        };
        (x as i32, y as i32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rect_union_and_intersection() {
        let a = Rect::new(0, 0, 10, 10);
        let b = Rect::new(5, 5, 10, 10);
        assert_eq!(a.union(b), Rect::new(0, 0, 15, 15));
        assert_eq!(a.intersect(b), Some(Rect::new(5, 5, 5, 5)));
        assert_eq!(a.intersect(Rect::new(20, 20, 5, 5)), None);
        assert_eq!(
            Rect::new(-5, -5, 10, 10).clamp_to(Size::new(4, 4)),
            Some(Rect::new(0, 0, 4, 4))
        );
    }

    #[test]
    fn transform_round_trip() {
        let t = Transform::translate(10.0, 4.0)
            .then(Transform::scale(2.0, 3.0))
            .then(Transform::rotate(std::f32::consts::FRAC_PI_2));
        let p = Point::new(3.0, -2.0);
        let back = t.invert().expect("invertible").apply(t.apply(p));
        assert!(
            (back.x - p.x).abs() < 1e-3 && (back.y - p.y).abs() < 1e-3,
            "{back:?}"
        );
    }

    #[test]
    fn colour_hex_round_trip() {
        for text in ["#000000", "#ffffff", "#1b2a3c", "#1b2a3c80"] {
            let c = Color::from_hex(text).expect("valid hex");
            assert_eq!(c.to_hex(), text);
        }
        assert_eq!(Color::from_hex("#abc"), Some(Color::rgb(170, 187, 204)));
        assert_eq!(Color::from_hex("nope"), None);
    }

    #[test]
    fn anchor_offsets() {
        assert_eq!(
            Anchor::Center.offset(Size::new(10, 10), Size::new(14, 16)),
            (2, 3)
        );
        assert_eq!(
            Anchor::BottomRight.offset(Size::new(10, 10), Size::new(14, 16)),
            (4, 6)
        );
        // Shrinking keeps the anchored corner: top-left loses the right and bottom edges.
        assert_eq!(
            Anchor::TopLeft.offset(Size::new(10, 10), Size::new(6, 6)),
            (0, 0)
        );
        assert_eq!(
            Anchor::BottomRight.offset(Size::new(10, 10), Size::new(6, 6)),
            (-4, -4)
        );
        assert_eq!(
            Anchor::Center.offset(Size::new(10, 10), Size::new(6, 6)),
            (-2, -2)
        );
    }
}
