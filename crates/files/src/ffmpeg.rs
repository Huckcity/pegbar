//! Video encoding through ffmpeg, for the command line and the desktop.
//!
//! The encoder renders the film into raw RGBA frames, pipes them to ffmpeg, and reads back a raw
//! H.264 elementary stream or VP9 in IVF. The elementary stream is then muxed by this crate's
//! MP4 and WebM muxers, so the container is Pegbar's own code on every platform. On the browser
//! the host supplies a [`VideoEncoder`] instead; the muxers are public for that host to use.

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::LazyLock;
use std::thread::JoinHandle;

use pegbar_core::prelude::*;

use crate::mp4::Mp4Muxer;
use crate::webm::WebmMuxer;

/// The environment variable that names the ffmpeg executable.
pub const FFMPEG_ENV: &str = "PEGBAR_FFMPEG";

/// One encoded video frame and whether it is a keyframe.
pub(crate) type EncodedFrame = (Vec<u8>, bool);
/// Encoded video frames in order.
pub(crate) type EncodedFrames = Vec<EncodedFrame>;
/// An H.264 stream: its SPS, its PPS and its access units.
type H264Stream = (Vec<u8>, Vec<u8>, EncodedFrames);

fn ffmpeg_path() -> PathBuf {
    std::env::var_os(FFMPEG_ENV)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("ffmpeg"))
}

/// True when an ffmpeg executable can be run.
pub fn ffmpeg_available() -> bool {
    static AVAILABLE: LazyLock<bool> = LazyLock::new(|| {
        Command::new(ffmpeg_path())
            .arg("-version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    });
    *AVAILABLE
}

fn encoder_list() -> Option<&'static str> {
    static LIST: LazyLock<Option<String>> = LazyLock::new(|| {
        let output = Command::new(ffmpeg_path())
            .args(["-hide_banner", "-encoders"])
            .stdin(Stdio::null())
            .output()
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
    });
    LIST.as_deref()
}

fn has_encoder(name: &str) -> bool {
    encoder_list().is_some_and(|list| {
        list.lines().any(|line| {
            line.split_whitespace()
                .nth(1)
                .is_some_and(|candidate| candidate == name)
        })
    })
}

fn pick_encoder(candidates: &'static [&'static str], what: &str) -> Result<&'static str> {
    candidates
        .iter()
        .copied()
        .find(|name| has_encoder(name))
        .ok_or_else(|| {
            PegbarError::unsupported(format!(
                "this ffmpeg has no {what} encoder (tried {})",
                candidates.join(", ")
            ))
        })
}

/// A running ffmpeg process with its output and error streams drained on threads.
struct Pipe {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: JoinHandle<Result<Vec<u8>>>,
    stderr: JoinHandle<String>,
}

impl Pipe {
    fn spawn(args: &[String]) -> Result<Self> {
        let mut child = Command::new(ffmpeg_path())
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                PegbarError::unsupported(format!(
                    "could not start {}: {e}",
                    ffmpeg_path().display()
                ))
            })?;
        let stdin = child.stdin.take();
        let mut out = child
            .stdout
            .take()
            .ok_or_else(|| PegbarError::io("ffmpeg has no output pipe"))?;
        let stdout = std::thread::spawn(move || -> Result<Vec<u8>> {
            let mut bytes = Vec::new();
            out.read_to_end(&mut bytes)
                .map_err(|e| PegbarError::io(format!("could not read ffmpeg's output: {e}")))?;
            Ok(bytes)
        });
        let mut err = child
            .stderr
            .take()
            .ok_or_else(|| PegbarError::io("ffmpeg has no error pipe"))?;
        let stderr = std::thread::spawn(move || {
            let mut text = String::new();
            let _ = err.read_to_string(&mut text);
            text
        });
        Ok(Pipe {
            child,
            stdin,
            stdout,
            stderr,
        })
    }

    fn write(&mut self, bytes: &[u8]) -> Result<()> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| PegbarError::io("ffmpeg's input pipe is closed"))?;
        stdin
            .write_all(bytes)
            .map_err(|e| PegbarError::io(format!("could not write to ffmpeg: {e}")))
    }

    fn finish(mut self) -> Result<Vec<u8>> {
        self.stdin.take();
        let status = self
            .child
            .wait()
            .map_err(|e| PegbarError::io(format!("could not wait for ffmpeg: {e}")))?;
        let bytes = self
            .stdout
            .join()
            .map_err(|_| PegbarError::internal("the ffmpeg output thread stopped"))??;
        let errors = self
            .stderr
            .join()
            .map_err(|_| PegbarError::internal("the ffmpeg error thread stopped"))?;
        if !status.success() {
            let message = errors.trim();
            return Err(PegbarError::io(format!(
                "ffmpeg failed: {}",
                if message.is_empty() {
                    "no error output"
                } else {
                    message
                }
            )));
        }
        Ok(bytes)
    }
}

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|value| (*value).to_string()).collect()
}

/// Straight RGBA padded to the encoder's even size, with transparent pixels outside the frame.
fn padded_rgba(frame: &Frame, width: u32, height: u32) -> Vec<u8> {
    let straight = crate::pixels::unpremultiply(&frame.rgba);
    if frame.width == width && frame.height == height {
        return straight;
    }
    let mut out = vec![0u8; width as usize * height as usize * 4];
    let rows = frame.height.min(height) as usize;
    let cols = frame.width.min(width) as usize;
    for row in 0..rows {
        let src = row * frame.width as usize * 4;
        let dst = row * width as usize * 4;
        out[dst..dst + cols * 4].copy_from_slice(&straight[src..src + cols * 4]);
    }
    out
}

fn video_input(
    size: &str,
    rate: &str,
    pixel_format: &str,
    encoder: &str,
    bitrate: u32,
    tail: &str,
    extra: &[&str],
) -> Vec<String> {
    let mut out = args(&[
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-f",
        "rawvideo",
        "-pix_fmt",
        pixel_format,
        "-s",
        size,
        "-r",
        rate,
        "-i",
        "pipe:0",
        "-an",
        "-c:v",
        encoder,
        "-b:v",
        &format!("{}k", bitrate.max(50)),
        "-pix_fmt",
        "yuv420p",
        "-f",
        tail,
        "pipe:1",
    ]);
    if !extra.is_empty() {
        if let Some(at) = out.iter().rposition(|arg| arg == "-f") {
            for (offset, value) in extra.iter().enumerate() {
                out.insert(at + offset, (*value).to_string());
            }
        }
    }
    out
}

/// The VP9 frames in an IVF file, with whether each is a keyframe.
fn ivf_frames(bytes: &[u8]) -> Result<Vec<(Vec<u8>, bool)>> {
    if bytes.len() < 32 || &bytes[..4] != b"DKIF" {
        return Err(PegbarError::io("ffmpeg did not write an IVF stream"));
    }
    let mut pos = 32usize;
    let mut frames = Vec::new();
    while pos + 12 <= bytes.len() {
        let size = u32::from_le_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]])
            as usize;
        let start = pos + 12;
        let end = start
            .checked_add(size)
            .filter(|end| *end <= bytes.len())
            .ok_or_else(|| PegbarError::io("an IVF frame runs past the stream"))?;
        let data = &bytes[start..end];
        if data.is_empty() {
            return Err(PegbarError::io("an IVF frame is empty"));
        }
        let header = data[0];
        let show_existing = header & 0x08 != 0;
        let keyframe = header & 0x04 == 0 && !show_existing;
        frames.push((data.to_vec(), keyframe));
        pos = end;
    }
    if frames.is_empty() {
        return Err(PegbarError::io("ffmpeg wrote no video frames"));
    }
    Ok(frames)
}

/// Split an Annex B H.264 stream into access units, extracting SPS and PPS.
fn h264_samples(bytes: &[u8]) -> Result<H264Stream> {
    let mut starts: Vec<(usize, usize)> = Vec::new();
    let mut pos = 0usize;
    while pos + 3 <= bytes.len() {
        if bytes[pos] == 0 && bytes[pos + 1] == 0 && bytes[pos + 2] == 1 {
            starts.push((pos, pos + 3));
            pos += 3;
        } else if pos + 4 <= bytes.len()
            && bytes[pos] == 0
            && bytes[pos + 1] == 0
            && bytes[pos + 2] == 0
            && bytes[pos + 3] == 1
        {
            starts.push((pos, pos + 4));
            pos += 4;
        } else {
            pos += 1;
        }
    }
    if starts.is_empty() {
        return Err(PegbarError::io("ffmpeg wrote no H.264 NAL units"));
    }
    let mut sps: Option<Vec<u8>> = None;
    let mut pps: Option<Vec<u8>> = None;
    let mut samples: Vec<(Vec<u8>, bool)> = Vec::new();
    let mut current: Vec<u8> = Vec::new();
    let mut current_key = false;
    for (index, (_, start)) in starts.iter().enumerate() {
        let end = starts
            .get(index + 1)
            .map(|(next, _)| *next)
            .unwrap_or(bytes.len());
        let mut nal = &bytes[*start..end];
        while let Some(last) = nal.last() {
            if *last == 0 {
                nal = &nal[..nal.len() - 1];
            } else {
                break;
            }
        }
        if nal.is_empty() {
            continue;
        }
        match nal[0] & 0x1F {
            7 => sps = Some(nal.to_vec()),
            8 => pps = Some(nal.to_vec()),
            9 => {}
            kind => {
                if kind == 1 || kind == 5 {
                    let new_picture = if current.is_empty() {
                        true
                    } else {
                        first_mb_is_zero(&nal[1..])
                    };
                    if new_picture && !current.is_empty() {
                        samples.push((std::mem::take(&mut current), current_key));
                        current_key = false;
                    }
                    if kind == 5 {
                        current_key = true;
                    }
                }
                current.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                current.extend_from_slice(nal);
            }
        }
    }
    if !current.is_empty() {
        samples.push((current, current_key));
    }
    let sps = sps.ok_or_else(|| PegbarError::io("ffmpeg wrote no H.264 SPS"))?;
    let pps = pps.ok_or_else(|| PegbarError::io("ffmpeg wrote no H.264 PPS"))?;
    if samples.is_empty() {
        return Err(PegbarError::io("ffmpeg wrote no H.264 frames"));
    }
    Ok((sps, pps, samples))
}

/// A bit reader for the one Exp-Golomb value this crate needs.
struct Bits<'a> {
    data: &'a [u8],
    bit: usize,
}

impl Bits<'_> {
    fn next(&mut self) -> Option<u32> {
        let byte = self.data.get(self.bit / 8)?;
        let value = u32::from((byte >> (7 - (self.bit % 8))) & 1);
        self.bit += 1;
        Some(value)
    }

    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0u32;
        while self.next()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        let mut value = 1u32;
        for _ in 0..zeros {
            value = (value << 1) | self.next()?;
        }
        Some(value - 1)
    }
}

/// Read `first_mb_in_slice` from a slice header. Zero starts a new coded picture; a later slice
/// of the same picture has a larger value.
fn first_mb_is_zero(slice: &[u8]) -> bool {
    Bits {
        data: slice,
        bit: 0,
    }
    .ue()
        == Some(0)
}

/// Encode PCM to AAC ADTS and parse the frames back out.
fn encode_aac(audio: &AudioBuffer) -> Result<(Vec<u8>, Vec<Vec<u8>>)> {
    let encoder = pick_encoder(&["aac", "libfdk_aac"], "AAC")?;
    let sample_rate = audio.sample_rate.to_string();
    let channels = audio.channels.max(1).to_string();
    let mut pipe = Pipe::spawn(&args(&[
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-f",
        "f32le",
        "-ar",
        &sample_rate,
        "-ac",
        &channels,
        "-i",
        "pipe:0",
        "-c:a",
        encoder,
        "-b:a",
        "192k",
        "-f",
        "adts",
        "pipe:1",
    ]))?;
    for sample in &audio.data {
        pipe.write(&sample.to_le_bytes())?;
    }
    let adts = pipe.finish()?;
    let mut pos = 0usize;
    let mut samples = Vec::new();
    let mut asc = None;
    while pos + 7 <= adts.len() {
        if adts[pos] != 0xFF || adts[pos + 1] & 0xF0 != 0xF0 {
            return Err(PegbarError::io("ffmpeg wrote a malformed ADTS frame"));
        }
        let protection_absent = adts[pos + 1] & 1 != 0;
        let profile = (adts[pos + 2] >> 6) & 0x03;
        let freq = (adts[pos + 2] >> 2) & 0x0F;
        let channel = ((adts[pos + 2] & 1) << 2) | (adts[pos + 3] >> 6);
        let length = ((usize::from(adts[pos + 3]) & 0x03) << 11)
            | (usize::from(adts[pos + 4]) << 3)
            | (usize::from(adts[pos + 5]) >> 5);
        let header = if protection_absent { 7 } else { 9 };
        if length < header || pos + length > adts.len() {
            return Err(PegbarError::io("an ADTS frame runs past the stream"));
        }
        if asc.is_none() {
            let object = u16::from(profile) + 1;
            let config = (object << 11) | (u16::from(freq) << 7) | (u16::from(channel) << 3);
            asc = Some(config.to_be_bytes().to_vec());
        }
        samples.push(adts[pos + header..pos + length].to_vec());
        pos += length;
    }
    if samples.is_empty() {
        return Err(PegbarError::io("ffmpeg wrote no AAC frames"));
    }
    Ok((asc.unwrap_or_else(|| vec![0x11, 0x90]), samples))
}

/// Encode PCM to Ogg Opus, then take the OpusHead and the audio packets out of the Ogg pages.
fn encode_opus(audio: &AudioBuffer) -> Result<(Vec<u8>, Vec<Vec<u8>>)> {
    let encoder = pick_encoder(&["libopus", "opus"], "Opus")?;
    let sample_rate = audio.sample_rate.to_string();
    let channels = audio.channels.max(1).to_string();
    let mut pipe = Pipe::spawn(&args(&[
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-f",
        "f32le",
        "-ar",
        &sample_rate,
        "-ac",
        &channels,
        "-i",
        "pipe:0",
        "-c:a",
        encoder,
        "-b:a",
        "128k",
        "-frame_duration",
        "20",
        "-f",
        "ogg",
        "pipe:1",
    ]))?;
    for sample in &audio.data {
        pipe.write(&sample.to_le_bytes())?;
    }
    let ogg = pipe.finish()?;
    let packets = ogg_packets(&ogg)?;
    let mut iter = packets.into_iter();
    let head = iter
        .next()
        .ok_or_else(|| PegbarError::io("ffmpeg wrote no Opus header"))?;
    if !head.starts_with(b"OpusHead") {
        return Err(PegbarError::io("ffmpeg did not write an OpusHead packet"));
    }
    let mut audio_packets = Vec::new();
    for packet in iter {
        if packet.starts_with(b"OpusTags") {
            continue;
        }
        audio_packets.push(packet);
    }
    if audio_packets.is_empty() {
        return Err(PegbarError::io("ffmpeg wrote no Opus packets"));
    }
    Ok((head, audio_packets))
}

fn ogg_packets(bytes: &[u8]) -> Result<Vec<Vec<u8>>> {
    let mut packets = Vec::new();
    let mut current = Vec::new();
    let mut pos = 0usize;
    while pos + 27 <= bytes.len() {
        if &bytes[pos..pos + 4] != b"OggS" {
            return Err(PegbarError::io("ffmpeg did not write an Ogg stream"));
        }
        let segments = bytes[pos + 26] as usize;
        let table_start = pos + 27;
        let table_end = table_start
            .checked_add(segments)
            .filter(|end| *end <= bytes.len())
            .ok_or_else(|| PegbarError::io("an Ogg page is truncated"))?;
        let table = &bytes[table_start..table_end];
        let mut data_pos = table_end;
        for lacing in table {
            let end = data_pos
                .checked_add(*lacing as usize)
                .filter(|end| *end <= bytes.len())
                .ok_or_else(|| PegbarError::io("an Ogg packet is truncated"))?;
            current.extend_from_slice(&bytes[data_pos..end]);
            data_pos = end;
            if *lacing < 255 {
                packets.push(std::mem::take(&mut current));
            }
        }
        pos = data_pos;
    }
    Ok(packets)
}

/// The ffmpeg-backed video encoder.
#[derive(Clone, Debug)]
pub struct FfmpegEncoder {
    _private: (),
}

impl FfmpegEncoder {
    /// A new encoder, or `None` when ffmpeg cannot be run.
    pub fn new() -> Option<Self> {
        ffmpeg_available().then_some(FfmpegEncoder { _private: () })
    }
}

impl VideoEncoder for FfmpegEncoder {
    fn supports(&self, codec: VideoCodec, width: u32, height: u32) -> bool {
        matches!(codec, VideoCodec::H264 | VideoCodec::Vp9)
            && width > 0
            && height > 0
            && width <= 65_535
            && height <= 65_535
    }

    fn encode(
        &mut self,
        frames: &mut dyn FrameSource,
        audio: Option<&AudioBuffer>,
        fps: Fps,
        opts: &VideoOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        if !ffmpeg_available() {
            return Err(PegbarError::unsupported(
                "ffmpeg is not on this machine, so this build cannot encode video",
            ));
        }
        let count = frames.len();
        if count == 0 {
            return Err(PegbarError::invalid("there are no frames to encode"));
        }
        let mut probe = Frame::new(0, 0);
        frames.frame(0, &mut probe)?;
        let (width, height) = (probe.width, probe.height);
        if width == 0 || height == 0 {
            return Err(PegbarError::invalid("the film renders to an empty frame"));
        }
        let (enc_w, enc_h) = (width + width % 2, height + height % 2);
        let mut notes = Vec::new();
        if enc_w != width || enc_h != height {
            notes.push(format!(
                "the video was padded from {width}x{height} to {enc_w}x{enc_h} for the codec"
            ));
        }

        let bytes = match opts.codec {
            VideoCodec::H264 => {
                let (sps, pps, samples) = encode_h264(frames, count, enc_w, enc_h, fps, opts)?;
                let mut mux = Mp4Muxer::h264(enc_w, enc_h, fps, &sps, &pps)?;
                for (data, keyframe) in &samples {
                    mux.add_frame(data, *keyframe)?;
                }
                if let Some(audio) = audio.filter(|audio| !audio.data.is_empty()) {
                    let (asc, encoded) = encode_aac(audio)?;
                    mux.set_aac_audio(
                        audio.sample_rate,
                        audio.channels.max(1),
                        asc,
                        encoded,
                        1024,
                    )?;
                }
                mux.finish()?
            }
            VideoCodec::Vp9 => {
                let (colour, alpha, any_alpha) =
                    encode_vp9(frames, count, enc_w, enc_h, fps, opts)?;
                let mut mux = WebmMuxer::vp9(enc_w, enc_h, fps)?;
                if any_alpha && alpha.len() == colour.len() {
                    for (index, (data, keyframe)) in colour.iter().enumerate() {
                        mux.add_frame_with_alpha(data, &alpha[index].0, *keyframe)?;
                    }
                    notes.push("VP9 alpha planes were encoded into the WebM".to_string());
                } else {
                    for (data, keyframe) in &colour {
                        mux.add_frame(data, *keyframe)?;
                    }
                }
                if let Some(audio) = audio.filter(|audio| !audio.data.is_empty()) {
                    let (head, packets) = encode_opus(audio)?;
                    mux.set_opus_audio(
                        audio.sample_rate,
                        audio.channels.max(1),
                        head,
                        packets,
                        20,
                    )?;
                }
                mux.finish()?
            }
            VideoCodec::Av1 => {
                return Err(PegbarError::unsupported(
                    "AV1 video is not in this build; MP4 writes H.264 and WebM writes VP9",
                ))
            }
        };

        sink.write(&bytes)?;
        sink.finish()?;
        Ok(ExportReport {
            format: None,
            frames: count,
            bytes: bytes.len() as u64,
            atlas_json: None,
            notes,
        })
    }
}

/// Encode H.264 and split it into access units.
fn encode_h264(
    frames: &mut dyn FrameSource,
    count: u32,
    width: u32,
    height: u32,
    fps: Fps,
    opts: &VideoOpts,
) -> Result<H264Stream> {
    let rate = format!("{}/{}", fps.num.max(1), fps.den.max(1));
    let size = format!("{width}x{height}");
    let encoder = pick_encoder(&["libx264", "libopenh264", "h264"], "H.264")?;
    let mut pipe = Pipe::spawn(&video_input(
        &size,
        &rate,
        "rgba",
        encoder,
        opts.bitrate_kbps,
        "h264",
        if encoder == "libx264" {
            &["-bf", "0"]
        } else {
            &[]
        },
    ))?;
    let mut frame = Frame::new(width, height);
    for index in 0..count {
        frames.frame(index, &mut frame)?;
        pipe.write(&padded_rgba(&frame, width, height))?;
    }
    let bytes = pipe.finish()?;
    h264_samples(&bytes)
}

/// Encode VP9 colour and alpha in two passes. Returns the frames, the alpha frames, and whether
/// any source pixel was translucent.
pub(crate) fn encode_vp9(
    frames: &mut dyn FrameSource,
    count: u32,
    width: u32,
    height: u32,
    fps: Fps,
    opts: &VideoOpts,
) -> Result<(EncodedFrames, EncodedFrames, bool)> {
    let rate = format!("{}/{}", fps.num.max(1), fps.den.max(1));
    let size = format!("{width}x{height}");
    let encoder = pick_encoder(&["libvpx-vp9"], "VP9")?;
    let mut colour = Pipe::spawn(&video_input(
        &size,
        &rate,
        "rgba",
        encoder,
        opts.bitrate_kbps,
        "ivf",
        &[],
    ))?;
    let mut alpha = Pipe::spawn(&video_input(
        &size,
        &rate,
        "gray",
        encoder,
        opts.bitrate_kbps,
        "ivf",
        &[],
    ))?;
    let mut frame = Frame::new(width, height);
    let mut any_alpha = false;
    for index in 0..count {
        frames.frame(index, &mut frame)?;
        let straight = padded_rgba(&frame, width, height);
        if !any_alpha && straight.chunks_exact(4).any(|px| px[3] != 255) {
            any_alpha = true;
        }
        colour.write(&straight)?;
        let plane: Vec<u8> = straight.chunks_exact(4).map(|px| px[3]).collect();
        alpha.write(&plane)?;
    }
    Ok((
        ivf_frames(&colour.finish()?)?,
        ivf_frames(&alpha.finish()?)?,
        any_alpha,
    ))
}

fn ffprobe_path() -> PathBuf {
    if let Some(path) = std::env::var_os("PEGBAR_FFPROBE") {
        return PathBuf::from(path);
    }
    if std::env::var_os(FFMPEG_ENV).is_some() {
        let mut probe = ffmpeg_path();
        probe.set_file_name(if cfg!(windows) {
            "ffprobe.exe"
        } else {
            "ffprobe"
        });
        return probe;
    }
    PathBuf::from("ffprobe")
}

/// Run a program with `input` on its standard input, returning its standard output.
///
/// The output and error pipes are drained on threads while the main thread writes the input, so
/// neither a large input nor a large error can fill a pipe and deadlock.
fn run_with_input(program: &std::path::Path, list: &[String], input: &[u8]) -> Result<Vec<u8>> {
    let mut child = Command::new(program)
        .args(list)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            PegbarError::unsupported(format!("could not start {}: {e}", program.display()))
        })?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| PegbarError::io("the program has no input pipe"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| PegbarError::io("the program has no output pipe"))?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| PegbarError::io("the program has no error pipe"))?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let result = stdout.read_to_end(&mut bytes);
        (result, bytes)
    });
    let error_reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.read_to_string(&mut text);
        text
    });
    let written = stdin.write_all(input);
    drop(stdin);
    let (read, bytes) = reader
        .join()
        .map_err(|_| PegbarError::internal("the output thread stopped"))?;
    let errors = error_reader
        .join()
        .map_err(|_| PegbarError::internal("the error thread stopped"))?;
    let status = child
        .wait()
        .map_err(|e| PegbarError::io(format!("could not wait for the program: {e}")))?;
    if let Err(error) = written {
        return Err(PegbarError::io(format!(
            "could not write the file to {}: {error}",
            program.display()
        )));
    }
    read.map_err(|e| PegbarError::io(format!("could not read the output: {e}")))?;
    if !status.success() {
        let message = errors.trim();
        return Err(PegbarError::format(format!(
            "the video could not be read: {}",
            if message.is_empty() {
                "no error output"
            } else {
                message
            }
        )));
    }
    Ok(bytes)
}

/// Decode a video into reference frames at `fps`, premultiplied for a raster.
pub(crate) fn decode_video_frames(bytes: &[u8], fps: Fps) -> Result<Vec<(Size, Vec<u8>)>> {
    if !ffmpeg_available() {
        return Err(PegbarError::unsupported(
            "video import needs ffmpeg, which is not on this machine",
        ));
    }
    let probe = run_with_input(
        &ffprobe_path(),
        &args(&[
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "csv=s=x:p=0",
            "pipe:0",
        ]),
        bytes,
    )?;
    let text = String::from_utf8_lossy(&probe);
    let dimensions = text
        .lines()
        .find(|line| line.contains('x'))
        .ok_or_else(|| PegbarError::format("the video has no picture"))?;
    let (w, h) = dimensions
        .trim()
        .split_once('x')
        .ok_or_else(|| PegbarError::format("the video's size could not be read"))?;
    let width = w
        .parse::<u32>()
        .map_err(|_| PegbarError::format("the video's width could not be read"))?;
    let height = h
        .parse::<u32>()
        .map_err(|_| PegbarError::format("the video's height could not be read"))?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 64_000_000 {
        return Err(PegbarError::format(format!(
            "a video of {width} by {height} is not supported"
        )));
    }
    let rate = format!("{}/{}", fps.num.max(1), fps.den.max(1));
    let raw = run_with_input(
        &ffmpeg_path(),
        &args(&[
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-i",
            "pipe:0",
            "-vf",
            &format!("fps={rate}"),
            "-an",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "pipe:1",
        ]),
        bytes,
    )?;
    let frame_len = width as usize * height as usize * 4;
    if frame_len == 0 || raw.len() % frame_len != 0 {
        return Err(PegbarError::format("the video frames are not RGBA"));
    }
    let count = raw.len() / frame_len;
    if count == 0 {
        return Err(PegbarError::format("the video has no frames"));
    }
    if count > 100_000 {
        return Err(PegbarError::format("the video has more than 100000 frames"));
    }
    let mut frames = Vec::with_capacity(count);
    for index in 0..count {
        let start = index * frame_len;
        let straight = &raw[start..start + frame_len];
        frames.push((
            Size::new(width, height),
            crate::pixels::premultiply_buffer(straight),
        ));
    }
    Ok(frames)
}
