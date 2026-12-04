//! An ISO base media file (MP4) muxer for H.264 and VP9.
//!
//! The muxer takes encoded samples, one frame at a time, and writes a flat (non-fragmented) MP4:
//! `ftyp`, one `mdat` holding the samples, and a `moov` with a video track and an optional audio
//! track. Both `avc1` with an `avcC` decoder configuration and `vp09` with a `vpcC` are written,
//! so a host encoder (WebCodecs in the browser, ffmpeg on the desktop) can hand over encoded
//! frames and let this crate do the container. The audio track is AAC where the host has an AAC
//! encoder and Opus where it does not, which on Linux is every browser.

use pegbar_core::prelude::*;

/// One encoded video sample.
struct Sample {
    data: Vec<u8>,
    keyframe: bool,
}

/// Which codec the audio track carries.
#[derive(Clone, Copy, PartialEq, Eq)]
enum AudioCodec {
    /// AAC-LC in an MPEG-4 audio stream.
    Aac,
    /// Opus, which is what a browser without an AAC encoder can make.
    Opus,
}

/// An audio track supplied by the caller.
struct Audio {
    /// The track's time scale: the audio's own rate for AAC, Opus's 48 kHz for Opus.
    sample_rate: u32,
    channels: u16,
    /// The decoder configuration: an AudioSpecificConfig for AAC, an OpusHead for Opus.
    config: Vec<u8>,
    samples: Vec<Vec<u8>>,
    /// Samples per packet: 1024 for AAC, the packet's length for Opus.
    delta: u32,
    codec: AudioCodec,
}

/// Which codec the video track carries.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mp4Codec {
    /// H.264/AVC.
    H264,
    /// VP9.
    Vp9,
}

/// Muxes encoded video and AAC audio into an MP4 file.
pub struct Mp4Muxer {
    width: u32,
    height: u32,
    fps: Fps,
    codec: Mp4Codec,
    /// `avcC` payload for H.264.
    avcc: Option<Vec<u8>>,
    samples: Vec<Sample>,
    audio: Option<Audio>,
}

fn boxed(kind: &[u8; 4], payload: Vec<u8>) -> Result<Vec<u8>> {
    let size = payload
        .len()
        .checked_add(8)
        .ok_or_else(|| PegbarError::invalid("an MP4 box is too large"))?;
    if size > u32::MAX as usize {
        return Err(PegbarError::invalid("an MP4 box is larger than 4 GB"));
    }
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&(size as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(&payload);
    Ok(out)
}

fn full_box(kind: &[u8; 4], version: u8, flags: u32, payload: Vec<u8>) -> Result<Vec<u8>> {
    let mut body = Vec::with_capacity(payload.len() + 4);
    body.push(version);
    body.extend_from_slice(&flags.to_be_bytes()[1..]);
    body.extend_from_slice(&payload);
    boxed(kind, body)
}

fn push_u16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_be_bytes());
}

fn push_u32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_be_bytes());
}

/// The matrix every track uses: no rotation, unit scale.
fn matrix(out: &mut Vec<u8>) {
    for value in [0x0001_0000u32, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000] {
        push_u32(out, value);
    }
}

impl Mp4Muxer {
    /// A muxer for H.264, from the SPS and PPS the encoder produced.
    pub fn h264(width: u32, height: u32, fps: Fps, sps: &[u8], pps: &[u8]) -> Result<Self> {
        if width == 0
            || height == 0
            || width > 65_535
            || height > 65_535
            || sps.len() < 4
            || sps.len() > 255
            || pps.len() > 255
        {
            return Err(PegbarError::invalid(
                "an H.264 track needs a size and a valid SPS and PPS",
            ));
        }
        let mut avcc = Vec::with_capacity(11 + sps.len() + pps.len());
        avcc.push(1); // configurationVersion
        avcc.push(sps[1]); // AVCProfileIndication
        avcc.push(sps[2]); // profile_compatibility
        avcc.push(sps[3]); // AVCLevelIndication
        avcc.push(0xFF); // 4-byte NAL lengths
        avcc.push(0xE1); // one SPS
        push_u16(&mut avcc, sps.len() as u16);
        avcc.extend_from_slice(sps);
        avcc.push(1); // one PPS
        push_u16(&mut avcc, pps.len() as u16);
        avcc.extend_from_slice(pps);
        Ok(Mp4Muxer {
            width,
            height,
            fps: normal_fps(fps),
            codec: Mp4Codec::H264,
            avcc: Some(avcc),
            samples: Vec::new(),
            audio: None,
        })
    }

    /// A muxer for VP9.
    pub fn vp9(width: u32, height: u32, fps: Fps) -> Result<Self> {
        if width == 0 || height == 0 || width > 65_535 || height > 65_535 {
            return Err(PegbarError::invalid("a VP9 track needs a size up to 65535"));
        }
        Ok(Mp4Muxer {
            width,
            height,
            fps: normal_fps(fps),
            codec: Mp4Codec::Vp9,
            avcc: None,
            samples: Vec::new(),
            audio: None,
        })
    }

    /// The codec this muxer writes.
    pub fn codec(&self) -> Mp4Codec {
        self.codec
    }

    /// Add one encoded video sample. H.264 samples must already use 4-byte length prefixes;
    /// VP9 samples are raw VP9 frames.
    pub fn add_frame(&mut self, data: &[u8], keyframe: bool) -> Result<()> {
        if data.is_empty() {
            return Err(PegbarError::invalid("a video sample cannot be empty"));
        }
        self.samples.push(Sample {
            data: data.to_vec(),
            keyframe,
        });
        Ok(())
    }

    /// Add an AAC track. `asc` is the AudioSpecificConfig and `samples` are raw AAC frames.
    pub fn set_aac_audio(
        &mut self,
        sample_rate: u32,
        channels: u16,
        asc: Vec<u8>,
        samples: Vec<Vec<u8>>,
        delta: u32,
    ) -> Result<()> {
        if sample_rate == 0 || sample_rate > 65_535 {
            return Err(PegbarError::invalid(
                "an MP4 audio track needs a sample rate",
            ));
        }
        if channels == 0 || channels > 32 {
            return Err(PegbarError::invalid("an MP4 audio track needs channels"));
        }
        if delta == 0 {
            return Err(PegbarError::invalid("an AAC frame cannot be empty"));
        }
        self.audio = Some(Audio {
            sample_rate,
            channels,
            config: asc,
            samples,
            delta,
            codec: AudioCodec::Aac,
        });
        Ok(())
    }

    /// Add an Opus track. `head` is the OpusHead identification header, `packets` are the Opus
    /// packets in order, and `packet_ms` is how long each one lasts. The track is written at
    /// Opus's own 48 kHz whatever rate the audio was encoded at, and the header's input rate goes
    /// into the `dOps` box, where a player looks for it.
    pub fn set_opus_audio(
        &mut self,
        sample_rate: u32,
        channels: u16,
        head: Vec<u8>,
        packets: Vec<Vec<u8>>,
        packet_ms: u32,
    ) -> Result<()> {
        if sample_rate == 0 || sample_rate > 65_535 {
            return Err(PegbarError::invalid(
                "an MP4 audio track needs a sample rate",
            ));
        }
        if channels == 0 || channels > 32 {
            return Err(PegbarError::invalid("an MP4 audio track needs channels"));
        }
        if packet_ms == 0 {
            return Err(PegbarError::invalid("an Opus packet cannot be empty"));
        }
        let specific = opus_specific(&head)?;
        if specific.input_rate != 0 && specific.input_rate != sample_rate {
            return Err(PegbarError::invalid(format!(
                "the Opus header says {} Hz and the track says {sample_rate} Hz",
                specific.input_rate
            )));
        }
        let delta = u64::from(packet_ms) * OPUS_RATE / 1000;
        if delta == 0 {
            return Err(PegbarError::invalid(
                "an Opus packet is shorter than one sample",
            ));
        }
        self.audio = Some(Audio {
            sample_rate: OPUS_RATE as u32,
            channels,
            config: head,
            samples: packets,
            delta: delta.min(u64::from(u32::MAX)) as u32,
            codec: AudioCodec::Opus,
        });
        Ok(())
    }

    /// The video's duration in the movie time scale.
    fn video_duration(&self) -> u64 {
        self.samples.len() as u64 * u64::from(self.fps.den)
    }

    fn audio_duration(&self) -> Option<u64> {
        self.audio
            .as_ref()
            .map(|audio| audio.samples.len() as u64 * u64::from(audio.delta))
    }

    /// Finish the file and return its bytes.
    pub fn finish(self) -> Result<Vec<u8>> {
        if self.samples.is_empty() {
            return Err(PegbarError::invalid("an MP4 needs at least one frame"));
        }
        let movie_timescale = u64::from(self.fps.num);
        let video_duration = self.video_duration();
        let audio_duration = self.audio_duration().unwrap_or(0);
        let audio_in_movie = self
            .audio
            .as_ref()
            .map(|audio| {
                (audio_duration * movie_timescale + u64::from(audio.sample_rate) / 2)
                    / u64::from(audio.sample_rate)
            })
            .unwrap_or(0);
        let movie_duration = video_duration.max(audio_in_movie);

        // Lay the samples out in the mdat: video first, then audio.
        let mut mdat_len = 0u64;
        for sample in &self.samples {
            mdat_len += sample.data.len() as u64;
        }
        if let Some(audio) = &self.audio {
            for sample in &audio.samples {
                mdat_len += sample.len() as u64;
            }
        }
        let large_mdat = mdat_len + 8 > u32::MAX as u64;
        let mdat_header = if large_mdat { 16u64 } else { 8u64 };

        // ftyp.
        let mut ftyp_payload = Vec::new();
        ftyp_payload.extend_from_slice(b"isom");
        push_u32(&mut ftyp_payload, 0x200);
        let brands: [&[u8; 4]; 4] = match self.codec {
            Mp4Codec::H264 => [b"isom", b"iso2", b"avc1", b"mp41"],
            Mp4Codec::Vp9 => [b"isom", b"iso2", b"vp09", b"mp41"],
        };
        for brand in brands {
            ftyp_payload.extend_from_slice(brand);
        }
        let ftyp = boxed(b"ftyp", ftyp_payload)?;

        let mut offsets = Vec::with_capacity(self.samples.len());
        let mut running = ftyp.len() as u64 + mdat_header;
        for sample in &self.samples {
            if running > u32::MAX as u64 {
                return Err(PegbarError::invalid(
                    "this build writes 32-bit MP4 chunk offsets only",
                ));
            }
            offsets.push(running as u32);
            running += sample.data.len() as u64;
        }
        let mut audio_offsets = Vec::new();
        if let Some(audio) = &self.audio {
            for sample in &audio.samples {
                if running > u32::MAX as u64 {
                    return Err(PegbarError::invalid(
                        "this build writes 32-bit MP4 chunk offsets only",
                    ));
                }
                audio_offsets.push(running as u32);
                running += sample.len() as u64;
            }
        }

        let mov = self.build_moov(
            movie_timescale as u32,
            movie_duration,
            video_duration,
            audio_in_movie,
            &offsets,
            &audio_offsets,
        )?;

        let mut out =
            Vec::with_capacity(ftyp.len() + mdat_header as usize + mdat_len as usize + mov.len());
        out.extend_from_slice(&ftyp);
        if large_mdat {
            out.extend_from_slice(&1u32.to_be_bytes());
            out.extend_from_slice(b"mdat");
            out.extend_from_slice(&(mdat_len + 16).to_be_bytes());
        } else {
            out.extend_from_slice(&((mdat_len + 8) as u32).to_be_bytes());
            out.extend_from_slice(b"mdat");
        }
        for sample in &self.samples {
            out.extend_from_slice(&sample.data);
        }
        if let Some(audio) = &self.audio {
            for sample in &audio.samples {
                out.extend_from_slice(sample);
            }
        }
        out.extend_from_slice(&mov);
        Ok(out)
    }

    fn build_moov(
        &self,
        movie_timescale: u32,
        movie_duration: u64,
        video_duration: u64,
        audio_in_movie: u64,
        offsets: &[u32],
        audio_offsets: &[u32],
    ) -> Result<Vec<u8>> {
        let mut moov = Vec::new();
        // mvhd
        let mut mvhd = Vec::new();
        push_u32(&mut mvhd, 0); // creation
        push_u32(&mut mvhd, 0); // modification
        push_u32(&mut mvhd, movie_timescale);
        push_u32(&mut mvhd, movie_duration.min(u32::MAX as u64) as u32);
        push_u32(&mut mvhd, 0x0001_0000); // rate
        push_u16(&mut mvhd, 0x0100); // volume
        push_u16(&mut mvhd, 0); // reserved
        push_u32(&mut mvhd, 0);
        push_u32(&mut mvhd, 0);
        matrix(&mut mvhd);
        for _ in 0..6 {
            push_u32(&mut mvhd, 0);
        }
        push_u32(&mut mvhd, 3); // next track id
        moov.extend_from_slice(&full_box(b"mvhd", 0, 0, mvhd)?);

        // Video track.
        let mut trak = Vec::new();
        let mut tkhd = Vec::new();
        push_u32(&mut tkhd, 0);
        push_u32(&mut tkhd, 0);
        push_u32(&mut tkhd, 1); // track id
        push_u32(&mut tkhd, 0);
        push_u32(&mut tkhd, video_duration.min(u32::MAX as u64) as u32);
        push_u32(&mut tkhd, 0);
        push_u32(&mut tkhd, 0);
        push_u16(&mut tkhd, 0); // layer
        push_u16(&mut tkhd, 0); // alternate group
        push_u16(&mut tkhd, 0); // volume
        push_u16(&mut tkhd, 0);
        matrix(&mut tkhd);
        push_u32(&mut tkhd, self.width << 16);
        push_u32(&mut tkhd, self.height << 16);
        trak.extend_from_slice(&full_box(b"tkhd", 0, 7, tkhd)?);

        let mut mdia = Vec::new();
        let mut mdhd = Vec::new();
        push_u32(&mut mdhd, 0);
        push_u32(&mut mdhd, 0);
        push_u32(&mut mdhd, self.fps.num);
        push_u32(&mut mdhd, video_duration.min(u32::MAX as u64) as u32);
        push_u16(&mut mdhd, 0x55C4); // und
        push_u16(&mut mdhd, 0);
        mdia.extend_from_slice(&full_box(b"mdhd", 0, 0, mdhd)?);
        mdia.extend_from_slice(&hdlr(b"vide", "VideoHandler")?);

        let mut minf = Vec::new();
        let mut vmhd = Vec::new();
        push_u16(&mut vmhd, 0);
        for _ in 0..3 {
            push_u16(&mut vmhd, 0);
        }
        minf.extend_from_slice(&full_box(b"vmhd", 0, 1, vmhd)?);
        minf.extend_from_slice(&dinf()?);

        let mut stbl = Vec::new();
        let entry = self.sample_entry()?;
        let mut stsd = Vec::new();
        push_u32(&mut stsd, 1);
        stsd.extend_from_slice(&entry);
        stbl.extend_from_slice(&full_box(b"stsd", 0, 0, stsd)?);
        stbl.extend_from_slice(&full_box(
            b"stts",
            0,
            0,
            times_table(self.samples.len(), self.fps.den),
        )?);
        let mut stss = Vec::new();
        let sync: Vec<u32> = self
            .samples
            .iter()
            .enumerate()
            .filter(|(_, sample)| sample.keyframe)
            .map(|(index, _)| index as u32 + 1)
            .collect();
        let sync = if sync.is_empty() { vec![1] } else { sync };
        push_u32(&mut stss, sync.len() as u32);
        for number in sync {
            push_u32(&mut stss, number);
        }
        stbl.extend_from_slice(&full_box(b"stss", 0, 0, stss)?);
        let mut stsc = Vec::new();
        push_u32(&mut stsc, 1);
        push_u32(&mut stsc, 1); // first chunk
        push_u32(&mut stsc, 1); // samples per chunk
        push_u32(&mut stsc, 1); // sample description
        stbl.extend_from_slice(&full_box(b"stsc", 0, 0, stsc)?);
        let mut stsz = Vec::new();
        push_u32(&mut stsz, 0);
        push_u32(&mut stsz, self.samples.len() as u32);
        for sample in &self.samples {
            push_u32(&mut stsz, sample.data.len() as u32);
        }
        stbl.extend_from_slice(&full_box(b"stsz", 0, 0, stsz)?);
        let mut stco = Vec::new();
        push_u32(&mut stco, offsets.len() as u32);
        for offset in offsets {
            push_u32(&mut stco, *offset);
        }
        stbl.extend_from_slice(&full_box(b"stco", 0, 0, stco)?);

        minf.extend_from_slice(&boxed(b"stbl", stbl)?);
        mdia.extend_from_slice(&boxed(b"minf", minf)?);
        trak.extend_from_slice(&boxed(b"mdia", mdia)?);
        moov.extend_from_slice(&boxed(b"trak", trak)?);

        if let Some(audio) = &self.audio {
            let mut trak = Vec::new();
            let mut tkhd = Vec::new();
            push_u32(&mut tkhd, 0);
            push_u32(&mut tkhd, 0);
            push_u32(&mut tkhd, 2);
            push_u32(&mut tkhd, 0);
            push_u32(&mut tkhd, audio_in_movie.min(u32::MAX as u64) as u32);
            push_u32(&mut tkhd, 0);
            push_u32(&mut tkhd, 0);
            push_u16(&mut tkhd, 0);
            push_u16(&mut tkhd, 1); // alternate group
            push_u16(&mut tkhd, 0x0100); // volume
            push_u16(&mut tkhd, 0);
            matrix(&mut tkhd);
            push_u32(&mut tkhd, 0);
            push_u32(&mut tkhd, 0);
            trak.extend_from_slice(&full_box(b"tkhd", 0, 7, tkhd)?);

            let mut mdia = Vec::new();
            let mut mdhd = Vec::new();
            push_u32(&mut mdhd, 0);
            push_u32(&mut mdhd, 0);
            push_u32(&mut mdhd, audio.sample_rate);
            push_u32(
                &mut mdhd,
                (audio.samples.len() as u64 * u64::from(audio.delta)).min(u32::MAX as u64) as u32,
            );
            push_u16(&mut mdhd, 0x55C4);
            push_u16(&mut mdhd, 0);
            mdia.extend_from_slice(&full_box(b"mdhd", 0, 0, mdhd)?);
            mdia.extend_from_slice(&hdlr(b"soun", "SoundHandler")?);

            let mut minf = Vec::new();
            minf.extend_from_slice(&full_box(b"smhd", 0, 0, vec![0, 0, 0, 0])?);
            minf.extend_from_slice(&dinf()?);
            let mut stbl = Vec::new();
            let mut stsd = Vec::new();
            push_u32(&mut stsd, 1);
            stsd.extend_from_slice(&audio_entry(audio)?);
            stbl.extend_from_slice(&full_box(b"stsd", 0, 0, stsd)?);
            stbl.extend_from_slice(&full_box(
                b"stts",
                0,
                0,
                times_table(audio.samples.len(), audio.delta),
            )?);
            let mut stsc = Vec::new();
            push_u32(&mut stsc, 1);
            push_u32(&mut stsc, 1);
            push_u32(&mut stsc, 1);
            push_u32(&mut stsc, 1);
            stbl.extend_from_slice(&full_box(b"stsc", 0, 0, stsc)?);
            let mut stsz = Vec::new();
            push_u32(&mut stsz, 0);
            push_u32(&mut stsz, audio.samples.len() as u32);
            for sample in &audio.samples {
                push_u32(&mut stsz, sample.len() as u32);
            }
            stbl.extend_from_slice(&full_box(b"stsz", 0, 0, stsz)?);
            let mut stco = Vec::new();
            push_u32(&mut stco, audio_offsets.len() as u32);
            for offset in audio_offsets {
                push_u32(&mut stco, *offset);
            }
            stbl.extend_from_slice(&full_box(b"stco", 0, 0, stco)?);
            minf.extend_from_slice(&boxed(b"stbl", stbl)?);
            mdia.extend_from_slice(&boxed(b"minf", minf)?);
            trak.extend_from_slice(&boxed(b"mdia", mdia)?);
            moov.extend_from_slice(&boxed(b"trak", trak)?);
        }

        boxed(b"moov", moov)
    }

    fn sample_entry(&self) -> Result<Vec<u8>> {
        let mut body = Vec::new();
        body.extend_from_slice(&[0; 6]);
        push_u16(&mut body, 1); // data reference
        push_u16(&mut body, 0);
        push_u16(&mut body, 0);
        body.extend_from_slice(&[0; 12]);
        push_u16(&mut body, self.width.min(u16::MAX as u32) as u16);
        push_u16(&mut body, self.height.min(u16::MAX as u32) as u16);
        push_u32(&mut body, 0x0048_0000);
        push_u32(&mut body, 0x0048_0000);
        push_u32(&mut body, 0);
        push_u16(&mut body, 1);
        body.extend_from_slice(&[0; 32]);
        push_u16(&mut body, 0x0018);
        push_u16(&mut body, 0xFFFF);
        match self.codec {
            Mp4Codec::H264 => {
                let avcc = self
                    .avcc
                    .as_ref()
                    .ok_or_else(|| PegbarError::internal("no avcC in an H.264 track"))?;
                body.extend_from_slice(&boxed(b"avcC", avcc.clone())?);
                boxed(b"avc1", body)
            }
            Mp4Codec::Vp9 => {
                // profile, level, 8-bit 4:2:0 limited range, BT.709 primaries,
                // transfer and matrix.
                let mut vpcc = vec![0, 0, 0x82, 1, 1, 1];
                push_u16(&mut vpcc, 0); // no codec initialisation data
                body.extend_from_slice(&full_box(b"vpcC", 1, 0, vpcc)?);
                boxed(b"vp09", body)
            }
        }
    }
}

fn normal_fps(fps: Fps) -> Fps {
    Fps::new(fps.num.max(1), fps.den.max(1))
}

fn times_table(count: usize, delta: u32) -> Vec<u8> {
    let mut out = Vec::new();
    if count == 0 {
        push_u32(&mut out, 0);
        return out;
    }
    push_u32(&mut out, 1);
    push_u32(&mut out, count as u32);
    push_u32(&mut out, delta.max(1));
    out
}

fn hdlr(kind: &[u8; 4], name: &str) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    push_u32(&mut body, 0); // pre-defined
    body.extend_from_slice(kind);
    for _ in 0..3 {
        push_u32(&mut body, 0);
    }
    body.extend_from_slice(name.as_bytes());
    body.push(0);
    full_box(b"hdlr", 0, 0, body)
}

fn dinf() -> Result<Vec<u8>> {
    let url = full_box(b"url ", 0, 1, Vec::new())?;
    let mut dref = Vec::new();
    push_u32(&mut dref, 1);
    dref.extend_from_slice(&url);
    let dref = full_box(b"dref", 0, 0, dref)?;
    boxed(b"dinf", dref)
}

/// A descriptor with a 7-bit encoded length.
fn descriptor(tag: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    let mut length = payload.len();
    let mut stack = [0u8; 5];
    let mut count = 0;
    loop {
        stack[count] = (length & 0x7F) as u8;
        count += 1;
        length >>= 7;
        if length == 0 {
            break;
        }
    }
    for index in (0..count).rev() {
        let mut byte = stack[index];
        if index != 0 {
            byte |= 0x80;
        }
        out.push(byte);
    }
    out.extend_from_slice(payload);
    out
}

fn audio_entry(audio: &Audio) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    body.extend_from_slice(&[0; 6]);
    push_u16(&mut body, 1);
    push_u16(&mut body, 0);
    push_u16(&mut body, 0);
    push_u32(&mut body, 0);
    push_u16(&mut body, audio.channels);
    push_u16(&mut body, 16);
    push_u16(&mut body, 0);
    push_u16(&mut body, 0);
    push_u32(&mut body, audio.sample_rate << 16);
    match audio.codec {
        AudioCodec::Aac => body.extend_from_slice(&esds(&audio.config)?),
        AudioCodec::Opus => {
            body.extend_from_slice(&boxed(b"dOps", opus_specific(&audio.config)?.bytes)?);
        }
    }
    boxed(
        match audio.codec {
            AudioCodec::Aac => b"mp4a",
            AudioCodec::Opus => b"Opus",
        },
        body,
    )
}

/// The `esds` box for an AudioSpecificConfig.
fn esds(asc: &[u8]) -> Result<Vec<u8>> {
    let dsi = descriptor(0x05, asc);
    let mut decoder = Vec::new();
    decoder.push(0x40); // MPEG-4 audio
    decoder.push(0x15); // audio stream
    decoder.extend_from_slice(&[0, 0, 0]); // buffer size
    push_u32(&mut decoder, 128_000);
    push_u32(&mut decoder, 128_000);
    decoder.extend_from_slice(&dsi);
    let decoder = descriptor(0x04, &decoder);
    let sl = descriptor(0x06, &[0x02]);
    let mut es = Vec::new();
    push_u16(&mut es, 1);
    es.push(0);
    es.extend_from_slice(&decoder);
    es.extend_from_slice(&sl);
    let es = descriptor(0x03, &es);
    full_box(b"esds", 0, 0, es)
}

/// Opus always decodes at this rate, so an Opus track's time scale is this whatever the audio
/// was encoded at.
const OPUS_RATE: u64 = 48_000;

/// The fields of an OpusHead, and the `dOps` box that carries them.
struct OpusSpecific {
    input_rate: u32,
    bytes: Vec<u8>,
}

/// Read an OpusHead identification header and write the `dOps` box: the same fields, big-endian,
/// without the magic or the version.
fn opus_specific(head: &[u8]) -> Result<OpusSpecific> {
    if head.len() < 19 || &head[..8] != b"OpusHead" {
        return Err(PegbarError::invalid(
            "an Opus track needs an OpusHead identification header",
        ));
    }
    let version = head[8];
    if version != 1 {
        return Err(PegbarError::invalid(format!(
            "this build reads OpusHead version 1, not {version}"
        )));
    }
    let channels = head[9];
    let pre_skip = u16::from_le_bytes([head[10], head[11]]);
    let input_rate = u32::from_le_bytes([head[12], head[13], head[14], head[15]]);
    let gain = i16::from_le_bytes([head[16], head[17]]);
    let family = head[18];
    if family != 0 {
        return Err(PegbarError::unsupported(
            "this build writes Opus without a channel mapping table",
        ));
    }
    let mut bytes = Vec::with_capacity(11);
    bytes.push(0); // Version
    bytes.push(channels); // OutputChannelCount
    bytes.extend_from_slice(&pre_skip.to_be_bytes());
    bytes.extend_from_slice(&input_rate.to_be_bytes());
    bytes.extend_from_slice(&gain.to_be_bytes());
    bytes.push(0); // ChannelMappingFamily
    Ok(OpusSpecific { input_rate, bytes })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A muxer with one frame in it, ready for an audio track.
    fn video() -> Mp4Muxer {
        let mut mux = Mp4Muxer::vp9(48, 48, Fps::new(12, 1)).expect("muxer");
        mux.add_frame(&[0x82, 0x49, 0x83], true).expect("frame");
        mux
    }

    /// An OpusHead identification header for `rate` and `channels`.
    fn opus_head(rate: u32, channels: u8) -> Vec<u8> {
        let mut head = Vec::from(&b"OpusHead"[..]);
        head.push(1); // version
        head.push(channels);
        head.extend_from_slice(&312u16.to_le_bytes()); // pre-skip
        head.extend_from_slice(&rate.to_le_bytes());
        head.extend_from_slice(&0i16.to_le_bytes()); // output gain
        head.push(0); // channel mapping family
        head
    }

    fn contains(bytes: &[u8], needle: &[u8]) -> bool {
        bytes.windows(needle.len()).any(|window| window == needle)
    }

    #[test]
    fn an_opus_track_is_written_with_its_dops_box() {
        let mut mux = video();
        mux.set_opus_audio(48_000, 2, opus_head(48_000, 2), vec![vec![0xfc]; 50], 20)
            .expect("opus");
        let bytes = mux.finish().expect("finish");
        assert!(contains(&bytes, b"Opus"), "the sample entry is Opus");
        assert!(
            contains(&bytes, b"dOps"),
            "the decoder configuration is dOps"
        );
        assert!(
            !contains(&bytes, b"OpusHead"),
            "the header itself is not copied into the file"
        );
    }

    #[test]
    fn an_aac_track_still_writes_mp4a_and_esds() {
        let mut mux = video();
        mux.set_aac_audio(48_000, 2, vec![0x12, 0x10], vec![vec![0x21]; 40], 1024)
            .expect("aac");
        let bytes = mux.finish().expect("finish");
        assert!(contains(&bytes, b"mp4a"), "the sample entry is mp4a");
        assert!(
            contains(&bytes, b"esds"),
            "the decoder configuration is esds"
        );
    }

    #[test]
    fn a_header_that_is_not_an_opus_head_is_refused() {
        let mut mux = video();
        let error = mux
            .set_opus_audio(48_000, 2, vec![0; 19], vec![vec![0xfc]], 20)
            .expect_err("a header that is not an OpusHead");
        assert!(error.to_string().contains("OpusHead"), "{error}");
    }

    #[test]
    fn an_opus_header_that_disagrees_with_the_track_is_refused() {
        let mut mux = video();
        let error = mux
            .set_opus_audio(48_000, 2, opus_head(44_100, 2), vec![vec![0xfc]], 20)
            .expect_err("a header at another rate");
        assert!(error.to_string().contains("44100"), "{error}");
    }
}
