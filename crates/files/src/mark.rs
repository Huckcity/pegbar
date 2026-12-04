//! The free tier's mark: a small line of text in the corner of an export.
//!
//! A 5x7 bitmap face for the letters the mark needs. Wave 1's files workstream replaces it with
//! the product's own mark.

use pegbar_core::prelude::*;

/// The text the mark shows.
pub const TEXT: &str = "MADE WITH PEGBAR";

const GLYPHS: [(char, [&str; 7]); 13] = [
    (
        'M',
        [
            "#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#",
        ],
    ),
    (
        'A',
        [
            ".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#",
        ],
    ),
    (
        'D',
        [
            "####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####.",
        ],
    ),
    (
        'E',
        [
            "#####", "#....", "#....", "####.", "#....", "#....", "#####",
        ],
    ),
    (
        'W',
        [
            "#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#",
        ],
    ),
    (
        'I',
        [
            ".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###.",
        ],
    ),
    (
        'T',
        [
            "#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#..",
        ],
    ),
    (
        'H',
        [
            "#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#",
        ],
    ),
    (
        'P',
        [
            "####.", "#...#", "#...#", "####.", "#....", "#....", "#....",
        ],
    ),
    (
        'G',
        [
            ".###.", "#...#", "#....", "#.###", "#...#", "#...#", ".###.",
        ],
    ),
    (
        'B',
        [
            "####.", "#...#", "#...#", "####.", "#...#", "#...#", "####.",
        ],
    ),
    (
        'R',
        [
            "####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#",
        ],
    ),
    (
        ' ',
        [
            ".....", ".....", ".....", ".....", ".....", ".....", ".....",
        ],
    ),
];

fn glyph(letter: char) -> Option<&'static [&'static str; 7]> {
    GLYPHS
        .iter()
        .find(|(c, _)| *c == letter)
        .map(|(_, rows)| rows)
}

/// The size in pixels of the mark at a given scale.
pub fn size(scale: u32) -> Size {
    Size::new(
        (TEXT.chars().count() as u32 * 6).saturating_sub(1) * scale,
        7 * scale,
    )
}

/// Draw the mark in the bottom-right corner of a frame.
pub fn draw(frame: &mut Frame) {
    let scale = (frame.height / 360).max(1);
    let mark = size(scale);
    let margin = 6 * scale;
    if frame.width < mark.w + margin * 2 || frame.height < mark.h + margin * 2 {
        return;
    }
    let left = frame.width - mark.w - margin;
    let top = frame.height - mark.h - margin;
    // A soft plate so the text reads on any drawing.
    let plate = Color::rgba(0, 0, 0, 110);
    for y in (top - margin / 2)..(top + mark.h + margin / 2).min(frame.height) {
        for x in (left - margin / 2)..(left + mark.w + margin / 2).min(frame.width) {
            put(frame, x, y, plate);
        }
    }
    let ink = Color::rgba(255, 255, 255, 230);
    for (index, letter) in TEXT.chars().enumerate() {
        let Some(rows) = glyph(letter) else { continue };
        for (row, line) in rows.iter().enumerate() {
            for (col, cell) in line.chars().enumerate() {
                if cell != '#' {
                    continue;
                }
                for dy in 0..scale {
                    for dx in 0..scale {
                        put(
                            frame,
                            left + (index as u32 * 6 + col as u32) * scale + dx,
                            top + row as u32 * scale + dy,
                            ink,
                        );
                    }
                }
            }
        }
    }
}

fn put(frame: &mut Frame, x: u32, y: u32, colour: Color) {
    if x >= frame.width || y >= frame.height {
        return;
    }
    let i = (y as usize * frame.width as usize + x as usize) * 4;
    let src = colour.premultiplied();
    let dst = &mut frame.rgba[i..i + 4];
    let sa = f32::from(src[3]) / 255.0;
    for c in 0..4 {
        dst[c] = (f32::from(src[c]) + f32::from(dst[c]) * (1.0 - sa))
            .round()
            .clamp(0.0, 255.0) as u8;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mark_draws_pixels_in_the_bottom_right() {
        let mut frame = Frame::new(640, 360);
        draw(&mut frame);
        let marked = frame.rgba.chunks_exact(4).filter(|p| p[3] > 0).count();
        assert!(marked > 100, "the mark covers {marked} pixels");
        let top_left = frame.rgba[3];
        assert_eq!(top_left, 0, "the top-left corner is untouched");
    }

    #[test]
    fn a_tiny_frame_is_left_alone() {
        let mut frame = Frame::new(20, 20);
        draw(&mut frame);
        assert!(frame.is_blank());
    }

    #[test]
    fn every_letter_of_the_mark_has_a_glyph() {
        for letter in TEXT.chars() {
            assert!(glyph(letter).is_some(), "no glyph for {letter:?}");
        }
        assert_eq!(size(1), Size::new(16 * 6 - 1, 7));
    }
}
