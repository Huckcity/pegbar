//! Reading WAV files.

use pegbar_core::prelude::*;

/// The largest number of samples an import will allocate.
pub(crate) const MAX_SAMPLES: usize = 96_000_000;

struct Header {
    format: u16,
    channels: u16,
    sample_rate: u32,
    bits: u16,
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    let b = bytes.get(at..at + 2)?;
    Some(u16::from_le_bytes([b[0], b[1]]))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    let b = bytes.get(at..at + 4)?;
    Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
}

fn parse_format(chunk: &[u8]) -> Result<Header> {
    if chunk.len() < 16 {
        return Err(PegbarError::format("the WAV format chunk is too short"));
    }
    let mut format = u16_at(chunk, 0).unwrap_or(0);
    let channels = u16_at(chunk, 2).unwrap_or(0);
    let sample_rate = u32_at(chunk, 4).unwrap_or(0);
    let bits = u16_at(chunk, 14).unwrap_or(0);
    if format == 0xFFFE {
        if chunk.len() < 40 {
            return Err(PegbarError::format(
                "the WAV extensible format chunk is too short",
            ));
        }
        format = u16_at(chunk, 24).unwrap_or(0);
    }
    if channels == 0 || channels > 8 {
        return Err(PegbarError::format(format!(
            "a WAV with {channels} channels is not supported"
        )));
    }
    if !(1_000..=384_000).contains(&sample_rate) {
        return Err(PegbarError::format(format!(
            "a WAV at {sample_rate} samples a second is not supported"
        )));
    }
    let supported = matches!((format, bits), (1, 8 | 16 | 24 | 32) | (3, 32 | 64));
    if !supported {
        return Err(PegbarError::unsupported(format!(
            "WAV format {format} at {bits} bits is not supported"
        )));
    }
    Ok(Header {
        format,
        channels,
        sample_rate,
        bits,
    })
}

fn decode_pcm(data: &[u8], header: &Header, max_samples: usize) -> Result<Vec<f32>> {
    let bytes_per_sample = match (header.format, header.bits) {
        (1, 8) => 1,
        (1, 16) => 2,
        (1, 24) => 3,
        (1, 32) => 4,
        (3, 32) => 4,
        (3, 64) => 8,
        _ => return Err(PegbarError::unsupported("this WAV sample format")),
    };
    let frame_bytes = bytes_per_sample * header.channels as usize;
    if frame_bytes == 0 {
        return Ok(Vec::new());
    }
    let frames = data.len() / frame_bytes;
    let samples = frames
        .checked_mul(header.channels as usize)
        .ok_or_else(|| PegbarError::format("the WAV is too long"))?;
    if samples > max_samples {
        return Err(PegbarError::format(format!(
            "the WAV holds {samples} samples and the limit is {max_samples}"
        )));
    }
    let mut out = Vec::with_capacity(samples);
    for frame in data.chunks_exact(frame_bytes) {
        for sample in frame.chunks_exact(bytes_per_sample) {
            let value = match (header.format, header.bits) {
                (1, 8) => (f32::from(sample[0]) - 128.0) / 128.0,
                (1, 16) => f32::from(i16::from_le_bytes([sample[0], sample[1]])) / 32_768.0,
                (1, 24) => {
                    let raw = (i32::from(sample[0])
                        | (i32::from(sample[1]) << 8)
                        | (i32::from(sample[2]) << 16))
                        << 8
                        >> 8;
                    raw as f32 / 8_388_608.0
                }
                (1, 32) => {
                    i32::from_le_bytes([sample[0], sample[1], sample[2], sample[3]]) as f32
                        / 2_147_483_648.0
                }
                (3, 32) => f32::from_le_bytes([sample[0], sample[1], sample[2], sample[3]]),
                (3, 64) => {
                    let bytes = [
                        sample[0], sample[1], sample[2], sample[3], sample[4], sample[5],
                        sample[6], sample[7],
                    ];
                    f64::from_le_bytes(bytes) as f32
                }
                _ => 0.0,
            };
            out.push(if value.is_finite() { value } else { 0.0 });
        }
    }
    Ok(out)
}

/// Decode a WAV file into interleaved samples.
pub(crate) fn read(bytes: &[u8]) -> Result<AudioBuffer> {
    read_limited(bytes, MAX_SAMPLES)
}

fn read_limited(bytes: &[u8], max_samples: usize) -> Result<AudioBuffer> {
    if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(PegbarError::format("this is not a RIFF WAV file"));
    }
    let end = bytes.len();
    let mut pos = 12usize;
    let mut header: Option<Header> = None;
    let mut data_chunks: Vec<&[u8]> = Vec::new();
    while pos + 8 <= end {
        let id = &bytes[pos..pos + 4];
        let size = u32_at(bytes, pos + 4)
            .ok_or_else(|| PegbarError::format("the WAV is truncated"))?
            as usize;
        let start = pos + 8;
        let stop = start
            .checked_add(size)
            .filter(|stop| *stop <= end)
            .ok_or_else(|| PegbarError::format("a WAV chunk runs past the file"))?;
        let body = &bytes[start..stop];
        if id == b"fmt " {
            header = Some(parse_format(body)?);
        } else if id == b"data" {
            data_chunks.push(body);
        }
        pos = stop + (size % 2);
    }
    let header = header.ok_or_else(|| PegbarError::format("this WAV has no format chunk"))?;
    let mut data = Vec::new();
    for chunk in data_chunks {
        data.extend_from_slice(chunk);
    }
    let samples = decode_pcm(&data, &header, max_samples)?;
    Ok(AudioBuffer {
        sample_rate: header.sample_rate,
        channels: header.channels,
        data: samples,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(format: u16, bits: u16, channels: u16, rate: u32, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&((36 + data.len()) as u32).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&format.to_le_bytes());
        out.extend_from_slice(&channels.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        out.extend_from_slice(&(rate * u32::from(channels) * u32::from(bits / 8)).to_le_bytes());
        out.extend_from_slice(&(channels * (bits / 8)).to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(data);
        out
    }

    #[test]
    fn sixteen_bit_stereo_reads_back() {
        let samples: [i16; 4] = [0, 16_384, -16_384, -32_768];
        let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let bytes = wav(1, 16, 2, 8_000, &data);
        let audio = read(&bytes).expect("wav");
        assert_eq!(audio.sample_rate, 8_000);
        assert_eq!(audio.channels, 2);
        assert_eq!(audio.frames(), 2);
        assert!((audio.data[1] - 0.5).abs() < 1e-6);
        assert!((audio.data[2] + 0.5).abs() < 1e-6);
    }

    #[test]
    fn eight_bit_pcm_is_unsigned() {
        let bytes = wav(1, 8, 1, 8_000, &[128, 255, 0]);
        let audio = read(&bytes).expect("wav");
        assert!(audio.data[0].abs() < 1e-6);
        assert!((audio.data[1] - 0.992_187_5).abs() < 1e-6);
        assert!((audio.data[2] + 1.0).abs() < 1e-6);
    }

    #[test]
    fn twenty_four_bit_pcm_is_signed() {
        // +1.0 and -1.0 in 24-bit little-endian, then zero.
        let bytes = wav(
            1,
            24,
            1,
            8_000,
            &[0xFF, 0xFF, 0x7F, 0x00, 0x00, 0x80, 0, 0, 0],
        );
        let audio = read(&bytes).expect("wav");
        assert!((audio.data[0] - 1.0).abs() < 1e-6, "{}", audio.data[0]);
        assert!((audio.data[1] + 1.0).abs() < 1e-6, "{}", audio.data[1]);
        assert!(audio.data[2].abs() < 1e-6);
    }

    #[test]
    fn float_pcm_reads_back_exactly() {
        let data: Vec<u8> = [0.25f32, -0.75]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        let bytes = wav(3, 32, 1, 48_000, &data);
        let audio = read(&bytes).expect("wav");
        assert_eq!(audio.data, vec![0.25, -0.75]);
    }

    #[test]
    fn garbage_is_a_format_error() {
        for bytes in [
            b"".to_vec(),
            b"RIFF".to_vec(),
            b"RIFF\x00\x00\x00\x00WAVE".to_vec(),
            b"RIFF\xff\xff\xff\xffWAVEfmt ".to_vec(),
        ] {
            assert!(read(&bytes).is_err());
        }
    }

    #[test]
    fn a_huge_file_is_refused_before_allocating() {
        let data = vec![0u8; 1_000];
        let bytes = wav(1, 16, 2, 8_000, &data);
        assert!(read_limited(&bytes, 10).is_err());
    }
}
