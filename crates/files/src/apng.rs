//! Animated PNG export.
//!
//! APNG is an ordinary PNG with `acTL`, `fcTL` and `fdAT` chunks in it. The `png` crate writes
//! those chunks when an encoder is told the animation's length before the header, so every
//! frame is an ordinary RGBA frame with its own delay.

use pegbar_core::prelude::*;

/// The delay numerator and denominator that show one frame for `1 / fps` seconds.
fn delay(fps: Fps) -> (u16, u16) {
    let num = fps.den.max(1);
    let den = fps.num.max(1);
    let g = gcd(num, den).max(1);
    let (mut num, mut den) = (num / g, den / g);
    while num > u32::from(u16::MAX) || den > u32::from(u16::MAX) {
        num /= 2;
        den /= 2;
    }
    (num.max(1) as u16, den.max(1) as u16)
}

fn gcd(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a
}

/// Write an animated PNG. `render` produces one premultiplied frame at a time so a long film
/// does not have to be held in memory.
pub(crate) fn write<F>(
    width: u32,
    height: u32,
    frames: u32,
    fps: Fps,
    loops: Option<u16>,
    mut render: F,
) -> Result<Vec<u8>>
where
    F: FnMut(u32) -> Result<Frame>,
{
    if width == 0 || height == 0 {
        return Err(PegbarError::invalid(
            "an APNG needs a width and a height of at least one pixel",
        ));
    }
    if frames == 0 {
        return Err(PegbarError::invalid("an APNG needs at least one frame"));
    }
    let (delay_num, delay_den) = delay(fps);
    let plays = u32::from(loops.unwrap_or(0));
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .set_animated(frames, plays)
            .map_err(|e| PegbarError::io(format!("could not start an APNG: {e}")))?;
        encoder
            .set_frame_delay(delay_num, delay_den)
            .map_err(|e| PegbarError::io(format!("could not set the APNG delay: {e}")))?;
        encoder
            .set_dispose_op(png::DisposeOp::Background)
            .map_err(|e| PegbarError::io(format!("could not set the APNG disposal: {e}")))?;
        encoder
            .set_blend_op(png::BlendOp::Source)
            .map_err(|e| PegbarError::io(format!("could not set the APNG blending: {e}")))?;
        let mut writer = encoder
            .write_header()
            .map_err(|e| PegbarError::io(format!("could not write an APNG header: {e}")))?;
        for index in 0..frames {
            let frame = render(index)?;
            if frame.width != width || frame.height != height {
                return Err(PegbarError::invalid(format!(
                    "APNG frame {index} is {}x{} and the animation is {width}x{height}",
                    frame.width, frame.height
                )));
            }
            writer
                .set_frame_delay(delay_num, delay_den)
                .map_err(|e| PegbarError::io(format!("could not set the APNG delay: {e}")))?;
            writer
                .write_image_data(&crate::pixels::unpremultiply(&frame.rgba))
                .map_err(|e| PegbarError::io(format!("could not write APNG frame {index}: {e}")))?;
        }
        writer
            .finish()
            .map_err(|e| PegbarError::io(format!("could not finish the APNG: {e}")))?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn frame(width: u32, height: u32, colour: [u8; 4]) -> Frame {
        let mut frame = Frame::new(width, height);
        for px in frame.rgba.chunks_exact_mut(4) {
            px.copy_from_slice(&colour);
        }
        frame
    }

    #[test]
    fn the_delay_is_one_over_the_frame_rate() {
        assert_eq!(delay(Fps::new(12, 1)), (1, 12));
        assert_eq!(delay(Fps::new(24, 2)), (1, 12));
        let (num, den) = delay(Fps::new(30_000, 1_001));
        assert_eq!(num, 1_001);
        assert_eq!(den, 30_000);
    }

    #[test]
    fn an_apng_has_one_frame_per_image_and_reads_back() {
        let bytes = write(4, 4, 3, Fps::new(12, 1), None, |index| {
            Ok(frame(4, 4, [index as u8 * 20, 0, 0, 255]))
        })
        .expect("apng");
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        let decoder = png::Decoder::new(Cursor::new(bytes));
        let mut reader = decoder.read_info().expect("header");
        assert!(reader.info().animation_control.is_some());
        assert_eq!(reader.info().animation_control.expect("actl").num_frames, 3);
        let mut buffer = vec![0u8; reader.output_buffer_size()];
        for index in 0..3u8 {
            let info = reader.next_frame(&mut buffer).expect("frame");
            assert_eq!(info.width, 4);
            assert_eq!(buffer[0], index * 20, "frame {index} came back");
        }
        assert!(reader.next_frame(&mut buffer).is_err(), "only three frames");
    }

    fn frame_delays(bytes: &[u8]) -> Vec<(u16, u16)> {
        let mut delays = Vec::new();
        let mut pos = 8usize;
        while pos + 12 <= bytes.len() {
            let length =
                u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]])
                    as usize;
            let kind = &bytes[pos + 4..pos + 8];
            let start = pos + 8;
            let end = start + length;
            if end > bytes.len() {
                break;
            }
            if kind == b"fcTL" && length >= 24 {
                let num = u16::from_be_bytes([bytes[start + 20], bytes[start + 21]]);
                let den = u16::from_be_bytes([bytes[start + 22], bytes[start + 23]]);
                delays.push((num, den));
            }
            pos = end + 4;
        }
        delays
    }

    #[test]
    fn apng_frame_delays_keep_the_film_duration() {
        for fps in [12u32, 24, 25, 30] {
            let bytes = write(4, 4, 24, Fps::new(fps, 1), None, |_| {
                Ok(frame(4, 4, [0, 0, 0, 255]))
            })
            .expect("apng");
            let delays = frame_delays(&bytes);
            assert_eq!(delays.len(), 24, "one fcTL per frame");
            let seconds: f64 = delays
                .iter()
                .map(|(num, den)| f64::from(*num) / f64::from((*den).max(1)))
                .sum();
            let truth = 24.0 / f64::from(fps);
            assert!(
                (seconds - truth).abs() < 0.010,
                "{fps} fps: {seconds} seconds, truth {truth}"
            );
        }
    }

    #[test]
    fn no_frames_is_an_error() {
        assert!(write(4, 4, 0, Fps::new(12, 1), None, |_| {
            Ok(frame(4, 4, [0, 0, 0, 255]))
        })
        .is_err());
    }
}
