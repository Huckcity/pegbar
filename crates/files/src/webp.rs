//! Animated, lossless WebP export.
//!
//! Each frame is a lossless VP8L image. The animation wrapper is RIFF: a `VP8X` header saying
//! that there is an animation and an alpha channel, an `ANIM` chunk with the loop count, and one
//! `ANMF` chunk per frame holding the frame's VP8L payload.

use pegbar_core::prelude::*;

/// Append a RIFF chunk, padded to an even length.
fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(kind);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}

fn put24(out: &mut Vec<u8>, value: u32) {
    let b = value.to_le_bytes();
    out.extend_from_slice(&b[..3]);
}

/// The VP8L payload inside a still WebP that `image-webp` wrote.
fn vp8l_payload(still: &[u8]) -> Result<&[u8]> {
    if still.len() < 12 || &still[..4] != b"RIFF" || &still[8..12] != b"WEBP" {
        return Err(PegbarError::internal(
            "the WebP encoder did not produce a RIFF file",
        ));
    }
    let mut pos = 12;
    while pos + 8 <= still.len() {
        let size = u32::from_le_bytes([
            still[pos + 4],
            still[pos + 5],
            still[pos + 6],
            still[pos + 7],
        ]) as usize;
        let start = pos + 8;
        let end = start
            .checked_add(size)
            .ok_or_else(|| PegbarError::format("a WebP chunk is too long"))?;
        if end > still.len() {
            return Err(PegbarError::format("a WebP chunk runs past the file"));
        }
        if &still[pos..pos + 4] == b"VP8L" {
            return Ok(&still[start..end]);
        }
        pos = end + (size % 2);
    }
    Err(PegbarError::format("the encoded frame has no VP8L data"))
}

/// Write an animated WebP. `render` produces one premultiplied frame at a time.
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
    if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
        return Err(PegbarError::invalid(
            "a WebP is between 1 and 16384 pixels on each side",
        ));
    }
    if frames == 0 {
        return Err(PegbarError::invalid("a WebP animation needs a frame"));
    }
    let num = u64::from(fps.num.max(1));
    let den = u64::from(fps.den.max(1));
    let time_ms = |index: u32| -> u64 {
        let micro = u128::from(index) * 1_000 * u128::from(den);
        ((micro + u128::from(num / 2)) / u128::from(num)) as u64
    };

    let mut payload = Vec::new();
    for index in 0..frames {
        let frame = render(index)?;
        if frame.width != width || frame.height != height {
            return Err(PegbarError::invalid(format!(
                "WebP frame {index} is {}x{} and the animation is {width}x{height}",
                frame.width, frame.height
            )));
        }
        let straight = crate::pixels::unpremultiply(&frame.rgba);
        let mut still = Vec::new();
        image_webp::WebPEncoder::new(&mut still)
            .encode(&straight, width, height, image_webp::ColorType::Rgba8)
            .map_err(|e| PegbarError::io(format!("could not encode WebP frame {index}: {e}")))?;
        let vp8l = vp8l_payload(&still)?;

        let start = time_ms(index);
        let end = time_ms(index + 1);
        let duration = (end - start).clamp(1, u64::from((1u32 << 24) - 1)) as u32;
        let mut anmf = Vec::with_capacity(16 + vp8l.len() + 8);
        put24(&mut anmf, 0); // x / 2
        put24(&mut anmf, 0); // y / 2
        put24(&mut anmf, width - 1);
        put24(&mut anmf, height - 1);
        put24(&mut anmf, duration);
        anmf.push(0x01); // do not blend: this frame replaces the canvas, and is left in place
        chunk(&mut anmf, b"VP8L", vp8l);
        chunk(&mut payload, b"ANMF", &anmf);
    }

    let mut out = Vec::with_capacity(payload.len() + 64);
    out.extend_from_slice(b"RIFF");
    let size_at = out.len();
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(b"WEBP");

    let mut vp8x = Vec::with_capacity(10);
    vp8x.push(0x02 | 0x10); // animation, alpha
    vp8x.extend_from_slice(&[0, 0, 0]);
    put24(&mut vp8x, width - 1);
    put24(&mut vp8x, height - 1);
    chunk(&mut out, b"VP8X", &vp8x);

    let mut anim = Vec::with_capacity(6);
    anim.extend_from_slice(&[0, 0, 0, 0]); // transparent background
    anim.extend_from_slice(&loops.unwrap_or(0).to_le_bytes());
    chunk(&mut out, b"ANIM", &anim);
    out.extend_from_slice(&payload);

    let riff_size = (out.len() - 8) as u32;
    out[size_at..size_at + 4].copy_from_slice(&riff_size.to_le_bytes());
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
    fn an_animated_webp_reads_back_with_its_frames() {
        let bytes = write(8, 8, 3, Fps::new(12, 1), Some(2), |index| {
            Ok(frame(8, 8, [index as u8 * 30, 10, 20, 255]))
        })
        .expect("webp");
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WEBP");
        let mut decoder = image_webp::WebPDecoder::new(Cursor::new(&bytes)).expect("decode");
        assert!(decoder.is_animated());
        assert_eq!(decoder.num_frames(), 3);
        assert!(decoder.has_alpha());
        let size = decoder.output_buffer_size().expect("size");
        let mut out = vec![0u8; size];
        for index in 0..3u8 {
            let duration = decoder.read_frame(&mut out).expect("frame");
            assert!((80..=84).contains(&duration), "duration {duration}");
            assert_eq!(out[0], index * 30, "frame {index} colour");
            assert_eq!(out[3], 255, "frame {index} alpha");
        }
    }

    #[test]
    fn a_transparent_webp_keeps_its_alpha() {
        let bytes = write(2, 2, 1, Fps::new(12, 1), None, |_| {
            Ok(frame(2, 2, [0, 0, 0, 0]))
        })
        .expect("webp");
        let mut decoder = image_webp::WebPDecoder::new(Cursor::new(&bytes)).expect("decode");
        let mut out = vec![0u8; decoder.output_buffer_size().expect("size")];
        decoder.read_image(&mut out).expect("pixels");
        assert_eq!(out, vec![0; 16]);
    }

    #[test]
    fn webp_frame_delays_keep_the_film_duration() {
        for fps in [12u32, 24, 25, 30] {
            let bytes = write(2, 2, 24, Fps::new(fps, 1), None, |_| {
                Ok(frame(2, 2, [0, 0, 0, 255]))
            })
            .expect("webp");
            let mut decoder = image_webp::WebPDecoder::new(Cursor::new(&bytes)).expect("decode");
            let total = decoder.loop_duration() as f64;
            let truth = 24.0 * 1000.0 / f64::from(fps);
            assert!(
                (total - truth).abs() < 10.0,
                "{fps} fps: {total} ms, truth {truth}"
            );
            if fps == 24 {
                let mut buffer = vec![0u8; decoder.output_buffer_size().expect("size")];
                let mut durations = Vec::new();
                for _ in 0..24 {
                    durations.push(decoder.read_frame(&mut buffer).expect("frame"));
                }
                assert!(
                    durations.windows(2).any(|pair| pair[0] != pair[1]),
                    "24 fps needs more than one delay: {durations:?}"
                );
            }
        }
    }

    #[test]
    fn a_zero_sized_webp_is_refused() {
        assert!(write(0, 4, 1, Fps::new(12, 1), None, |_| Ok(Frame::new(0, 4))).is_err());
    }
}
