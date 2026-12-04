//! A WebM (EBML) muxer for VP9 and Opus.
//!
//! WebM is Matroska's subset: an EBML header, a segment with an info element, a track list and
//! clusters of blocks. VP9 alpha is stored the way the WebM specification stores it, as a
//! second VP9 frame in each block's `BlockAdditional` with `BlockAddID` 1.

use pegbar_core::prelude::*;

/// One video frame, with its optional alpha plane (itself a VP9 frame).
struct Frame {
    data: Vec<u8>,
    alpha: Option<Vec<u8>>,
    keyframe: bool,
}

/// An Opus track.
struct Opus {
    sample_rate: u32,
    channels: u16,
    head: Vec<u8>,
    packets: Vec<Vec<u8>>,
    packet_ms: u32,
}

/// Muxes encoded VP9 video and Opus audio into a WebM file.
pub struct WebmMuxer {
    width: u32,
    height: u32,
    fps: Fps,
    frames: Vec<Frame>,
    audio: Option<Opus>,
}

fn id(out: &mut Vec<u8>, id: u32) {
    let bytes = id.to_be_bytes();
    let start = bytes.iter().position(|b| *b != 0).unwrap_or(3);
    out.extend_from_slice(&bytes[start..]);
}

fn size(out: &mut Vec<u8>, value: u64) {
    for length in 1..=8u32 {
        let limit = (1u64 << (7 * length)) - 1;
        if value < limit {
            let header = (1u64 << (7 * length)) | value;
            let bytes = header.to_be_bytes();
            out.extend_from_slice(&bytes[8 - length as usize..]);
            return;
        }
    }
    // Unreachable for values a Vec can hold, but keep the writer total.
    let header = (1u64 << 56) | value;
    out.extend_from_slice(&header.to_be_bytes());
}

fn element(out: &mut Vec<u8>, tag: u32, payload: &[u8]) {
    id(out, tag);
    size(out, payload.len() as u64);
    out.extend_from_slice(payload);
}

fn uint_payload(value: u64) -> Vec<u8> {
    if value == 0 {
        return vec![0];
    }
    let bytes = value.to_be_bytes();
    let start = bytes.iter().position(|b| *b != 0).unwrap_or(7);
    bytes[start..].to_vec()
}

fn uint_element(out: &mut Vec<u8>, tag: u32, value: u64) {
    element(out, tag, &uint_payload(value));
}

fn string_element(out: &mut Vec<u8>, tag: u32, value: &str) {
    element(out, tag, value.as_bytes());
}

fn float_element(out: &mut Vec<u8>, tag: u32, value: f64) {
    element(out, tag, &value.to_be_bytes());
}

impl WebmMuxer {
    /// A muxer for VP9 at `width` by `height`.
    pub fn vp9(width: u32, height: u32, fps: Fps) -> Result<Self> {
        if width == 0 || height == 0 {
            return Err(PegbarError::invalid("a WebM track needs a size"));
        }
        Ok(WebmMuxer {
            width,
            height,
            fps: Fps::new(fps.num.max(1), fps.den.max(1)),
            frames: Vec::new(),
            audio: None,
        })
    }

    /// Add one raw VP9 frame.
    pub fn add_frame(&mut self, data: &[u8], keyframe: bool) -> Result<()> {
        if data.is_empty() {
            return Err(PegbarError::invalid("a WebM sample cannot be empty"));
        }
        self.frames.push(Frame {
            data: data.to_vec(),
            alpha: None,
            keyframe,
        });
        Ok(())
    }

    /// Add a raw VP9 frame and its alpha plane, also a raw VP9 frame.
    pub fn add_frame_with_alpha(
        &mut self,
        data: &[u8],
        alpha: &[u8],
        keyframe: bool,
    ) -> Result<()> {
        if data.is_empty() || alpha.is_empty() {
            return Err(PegbarError::invalid("a WebM sample cannot be empty"));
        }
        self.frames.push(Frame {
            data: data.to_vec(),
            alpha: Some(alpha.to_vec()),
            keyframe,
        });
        Ok(())
    }

    /// Add an Opus track. `head` is the OpusHead identification header, and `packets` are the
    /// audio packets in order.
    pub fn set_opus_audio(
        &mut self,
        sample_rate: u32,
        channels: u16,
        head: Vec<u8>,
        packets: Vec<Vec<u8>>,
        packet_ms: u32,
    ) -> Result<()> {
        if sample_rate == 0 || channels == 0 || head.is_empty() || packet_ms == 0 {
            return Err(PegbarError::invalid(
                "an Opus track needs a sample rate, channels and header",
            ));
        }
        self.audio = Some(Opus {
            sample_rate,
            channels,
            head,
            packets,
            packet_ms,
        });
        Ok(())
    }

    fn frame_time(&self, index: usize) -> u64 {
        let micro = index as u128 * 1_000 * u128::from(self.fps.den);
        ((micro + u128::from(self.fps.num / 2)) / u128::from(self.fps.num)) as u64
    }

    /// Finish the file and return its bytes.
    pub fn finish(self) -> Result<Vec<u8>> {
        if self.frames.is_empty() {
            return Err(PegbarError::invalid("a WebM needs at least one frame"));
        }
        let frame_ms = (1_000.0 * f64::from(self.fps.den) / f64::from(self.fps.num)).round() as u64;
        let video_duration = self
            .frame_time(self.frames.len().saturating_sub(1))
            .saturating_add(frame_ms.max(1));
        let audio_duration = self.audio.as_ref().map_or(0, |audio| {
            audio.packets.len() as u64 * u64::from(audio.packet_ms)
        });
        let duration = video_duration.max(audio_duration);
        let has_alpha = self.frames.iter().any(|frame| frame.alpha.is_some());

        let mut ebml = Vec::new();
        uint_element(&mut ebml, 0x4286, 1);
        uint_element(&mut ebml, 0x42F7, 1);
        uint_element(&mut ebml, 0x42F2, 4);
        uint_element(&mut ebml, 0x42F3, 8);
        string_element(&mut ebml, 0x4282, "webm");
        uint_element(&mut ebml, 0x4287, 4);
        uint_element(&mut ebml, 0x4285, 2);
        let mut out = Vec::new();
        element(&mut out, 0x1A45DFA3, &ebml);

        let mut segment = Vec::new();
        let mut info = Vec::new();
        uint_element(&mut info, 0x2AD7B1, 1_000_000);
        string_element(&mut info, 0x4D80, "Pegbar");
        string_element(&mut info, 0x5741, "Pegbar");
        float_element(&mut info, 0x4489, duration as f64);
        element(&mut segment, 0x1549A966, &info);

        let mut tracks = Vec::new();
        let mut video = Vec::new();
        uint_element(&mut video, 0xD7, 1);
        uint_element(&mut video, 0x73C5, 1);
        uint_element(&mut video, 0x83, 1);
        uint_element(&mut video, 0x9C, 0);
        string_element(&mut video, 0x86, "V_VP9");
        let default_ns =
            (1_000_000_000.0 * f64::from(self.fps.den) / f64::from(self.fps.num)).round() as u64;
        uint_element(&mut video, 0x23E383, default_ns.max(1));
        if has_alpha {
            uint_element(&mut video, 0x55EE, 1);
        }
        let mut video_info = Vec::new();
        uint_element(&mut video_info, 0xB0, u64::from(self.width));
        uint_element(&mut video_info, 0xBA, u64::from(self.height));
        if has_alpha {
            uint_element(&mut video_info, 0x53C0, 1);
        }
        element(&mut video, 0xE0, &video_info);
        element(&mut tracks, 0xAE, &video);

        if let Some(audio) = &self.audio {
            let mut track = Vec::new();
            uint_element(&mut track, 0xD7, 2);
            uint_element(&mut track, 0x73C5, 2);
            uint_element(&mut track, 0x83, 2);
            uint_element(&mut track, 0x9C, 0);
            string_element(&mut track, 0x86, "A_OPUS");
            element(&mut track, 0x63A2, &audio.head);
            uint_element(&mut track, 0x56AA, 6_500_000); // CodecDelay
            uint_element(&mut track, 0x56BB, 80_000_000); // SeekPreRoll
            uint_element(
                &mut track,
                0x23E383,
                u64::from(audio.packet_ms).saturating_mul(1_000_000),
            );
            let mut audio_info = Vec::new();
            float_element(&mut audio_info, 0xB5, f64::from(audio.sample_rate));
            uint_element(&mut audio_info, 0x9F, u64::from(audio.channels));
            element(&mut track, 0xE1, &audio_info);
            element(&mut tracks, 0xAE, &track);
        }
        element(&mut segment, 0x1654AE6B, &tracks);

        // Video clusters start on a keyframe when possible and never span more than 30 seconds.
        let mut cluster: Option<Vec<u8>> = None;
        let mut cluster_time = 0u64;
        for (index, frame) in self.frames.iter().enumerate() {
            let time = self.frame_time(index);
            let split = match &cluster {
                None => true,
                Some(_) => {
                    time.saturating_sub(cluster_time) > 30_000
                        || (frame.keyframe && time.saturating_sub(cluster_time) > 2_000)
                }
            };
            if split {
                if let Some(cluster) = cluster.take() {
                    element(&mut segment, 0x1F43B675, &cluster);
                }
                cluster_time = time;
                let mut fresh = Vec::new();
                uint_element(&mut fresh, 0xE7, time);
                cluster = Some(fresh);
            }
            let Some(cluster) = cluster.as_mut() else {
                continue;
            };
            let relative = time.saturating_sub(cluster_time).min(32_767) as i16;
            let mut block = Vec::with_capacity(frame.data.len() + 8);
            block.push(0x81); // track 1
            block.extend_from_slice(&relative.to_be_bytes());
            block.push(if frame.keyframe { 0x80 } else { 0x00 });
            block.extend_from_slice(&frame.data);
            match &frame.alpha {
                None => element(cluster, 0xA3, &block),
                Some(alpha) => {
                    let mut more = Vec::new();
                    uint_element(&mut more, 0xEE, 1);
                    element(&mut more, 0xA5, alpha);
                    let mut additions = Vec::new();
                    element(&mut additions, 0xA6, &more);
                    let mut group = Vec::new();
                    element(&mut group, 0xA1, &block);
                    element(&mut group, 0x75A1, &additions);
                    element(cluster, 0xA0, &group);
                }
            }
        }
        if let Some(cluster) = cluster {
            element(&mut segment, 0x1F43B675, &cluster);
        }

        if let Some(audio) = &self.audio {
            let mut cluster: Option<Vec<u8>> = None;
            let mut cluster_time = 0u64;
            for (index, packet) in audio.packets.iter().enumerate() {
                let time = index as u64 * u64::from(audio.packet_ms);
                if cluster.is_none() || time.saturating_sub(cluster_time) > 30_000 {
                    if let Some(cluster) = cluster.take() {
                        element(&mut segment, 0x1F43B675, &cluster);
                    }
                    cluster_time = time;
                    let mut fresh = Vec::new();
                    uint_element(&mut fresh, 0xE7, time);
                    cluster = Some(fresh);
                }
                let Some(cluster) = cluster.as_mut() else {
                    continue;
                };
                let relative = time.saturating_sub(cluster_time).min(32_767) as i16;
                let mut block = Vec::with_capacity(packet.len() + 4);
                block.push(0x82); // track 2
                block.extend_from_slice(&relative.to_be_bytes());
                block.push(0x80);
                block.extend_from_slice(packet);
                element(cluster, 0xA3, &block);
            }
            if let Some(cluster) = cluster {
                element(&mut segment, 0x1F43B675, &cluster);
            }
        }

        element(&mut out, 0x18538067, &segment);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_webm_has_an_ebml_header_and_a_segment() {
        let mut mux = WebmMuxer::vp9(8, 8, Fps::new(12, 1)).expect("muxer");
        mux.add_frame(&[0x82, 0x49, 0x83, 0], true).expect("frame");
        mux.add_frame(&[0x86, 0x00, 0x40, 0x92], false)
            .expect("frame");
        let bytes = mux.finish().expect("webm");
        assert_eq!(&bytes[..4], &[0x1A, 0x45, 0xDF, 0xA3]);
        assert!(bytes.windows(4).any(|window| window == b"webm"));
    }

    #[test]
    fn size_encoding_is_self_describing() {
        let mut out = Vec::new();
        size(&mut out, 0);
        assert_eq!(out, vec![0x80]);
        out.clear();
        size(&mut out, 127);
        assert_eq!(out, vec![0x40, 0x7F]);
        out.clear();
        size(&mut out, 1_000);
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn audio_and_alpha_are_accepted() {
        let mut mux = WebmMuxer::vp9(8, 8, Fps::new(12, 1)).expect("muxer");
        mux.add_frame_with_alpha(&[0x82, 0x49, 0x83], &[0x82, 0x49, 0x83], true)
            .expect("frame");
        mux.set_opus_audio(48_000, 2, b"OpusHead".to_vec(), vec![vec![1, 2, 3]], 20)
            .expect("audio");
        let bytes = mux.finish().expect("webm");
        assert!(bytes.windows(4).any(|window| window == b"Opus"));
    }

    #[test]
    fn an_empty_webm_is_refused() {
        let mux = WebmMuxer::vp9(8, 8, Fps::new(12, 1)).expect("muxer");
        assert!(mux.finish().is_err());
    }
}
