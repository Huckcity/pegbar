//! Round-trip tests: write a film, read it back, and compare the pixels.

#![cfg(test)]

use std::io::{Cursor, Write};
use std::process::{Command, Stdio};

use pegbar_core::prelude::*;

use crate::tests::{silence, world, SCENE};
use crate::{export_to_buffer, save_to_buffer, Files};

fn render_frames(film: &Film, store: &paper::Store, count: u32) -> Vec<Frame> {
    let mut compositor = camera::Compositor::new(2);
    let mut opts = RenderOpts::export(film.field.w, film.field.h);
    opts.background = Some(Color::WHITE);
    (0..count)
        .map(|frame| {
            compositor
                .render(film, store, SCENE, frame, &opts)
                .expect("render")
        })
        .collect()
}

fn target_film(length: u32) -> Film {
    Film::new("Target", Fps::new(12, 1), Field::new(48, 48, 96.0), length)
}

fn imported_drawing_pixels(film: &Film, rasters: &dyn RasterStore, frame: u32) -> Vec<u8> {
    let plane = film.scenes[0].planes.last().expect("an imported plane").id;
    let drawing = film.scenes[0]
        .planes
        .last()
        .expect("an imported plane")
        .drawing_at(frame)
        .expect("a drawing on the frame");
    let raster = rasters
        .raster(drawing, Channel::Pencil)
        .expect("a pencil raster");
    let mut px = vec![0u8; raster.size().area() as usize * 4];
    raster
        .read_rect(raster.size().as_rect(), &mut px)
        .expect("read");
    let _ = plane;
    px
}

#[test]
fn an_apng_round_trips_every_frame() {
    let (film, store) = world();
    let expected = render_frames(&film, &store, 6);
    let mut files = Files::new();
    let opts = ExportOpts::new(ExportFormat::Apng, 48, 48);
    let (bytes, report) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("apng");
    assert_eq!(report.frames, 6);
    assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
    let mut reader = png::Decoder::new(Cursor::new(bytes))
        .read_info()
        .expect("apng info");
    let mut buffer = vec![0u8; reader.output_buffer_size()];
    for (index, want) in expected.iter().enumerate() {
        reader.next_frame(&mut buffer).expect("apng frame");
        assert_eq!(
            &buffer[..want.rgba.len()],
            &want.rgba[..],
            "APNG frame {index} differs"
        );
    }
}

#[test]
fn an_animated_webp_round_trips_every_frame() {
    let (film, store) = world();
    let expected = render_frames(&film, &store, 6);
    let mut files = Files::new();
    let opts = ExportOpts::new(ExportFormat::Webp, 48, 48);
    let (bytes, report) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("webp");
    assert_eq!(report.frames, 6);
    let mut decoder = image_webp::WebPDecoder::new(Cursor::new(bytes)).expect("webp decoder");
    assert_eq!(decoder.num_frames(), 6);
    let mut buffer = vec![0u8; decoder.output_buffer_size().expect("size")];
    for (index, want) in expected.iter().enumerate() {
        decoder.read_frame(&mut buffer).expect("webp frame");
        assert_eq!(&buffer[..], &want.rgba[..], "WebP frame {index} differs");
    }
}

#[test]
fn a_png_sequence_imports_frame_for_frame() {
    let (film, store) = world();
    let expected = render_frames(&film, &store, 6);
    let mut files = Files::new();
    let opts = ExportOpts::new(ExportFormat::PngSequence, 48, 48);
    let (bytes, _) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sequence");

    let mut target = target_film(6);
    let mut target_store = paper::Store::new();
    let mut files = Files::new();
    let report = files
        .import_into(
            &mut target,
            &mut target_store,
            &mut silence(),
            &bytes,
            &ImportOpts {
                kind: ImportKind::PngSequence,
                hold: 1,
                ..ImportOpts::default()
            },
        )
        .expect("import");
    assert_eq!(report.drawings, 6);
    for (frame, want) in expected.iter().enumerate() {
        let got = imported_drawing_pixels(&target, &target_store, frame as u32);
        assert_eq!(&got[..], &want.rgba[..], "PNG sequence frame {frame}");
    }
}

#[test]
fn a_gif_imports_with_its_colours_close() {
    let (film, store) = world();
    let expected = render_frames(&film, &store, 6);
    let mut files = Files::new();
    let opts = ExportOpts::new(ExportFormat::Gif, 48, 48);
    let (bytes, _) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("gif");

    let mut target = target_film(6);
    let mut target_store = paper::Store::new();
    let mut files = Files::new();
    files
        .import_into(
            &mut target,
            &mut target_store,
            &mut silence(),
            &bytes,
            &ImportOpts {
                kind: ImportKind::Gif,
                hold: 1,
                ..ImportOpts::default()
            },
        )
        .expect("import");
    for (frame, want) in expected.iter().enumerate() {
        let got = imported_drawing_pixels(&target, &target_store, frame as u32);
        let other = imported_drawing_pixels(&target, &target_store, 0);
        assert_eq!(got, other, "every GIF frame is the same drawing here");
        for (a, b) in got.iter().zip(want.rgba.iter()) {
            let difference = i32::from(*a) - i32::from(*b);
            assert!(
                difference.abs() <= 40,
                "GIF frame {frame}: {a} and {b} differ"
            );
        }
    }
}

#[test]
fn a_psd_round_trips_planes_channels_and_frames() {
    let (film, store) = world();
    let id = film.drawings[0].id;
    let mut source = vec![0u8; 48 * 48 * 4];
    store
        .raster(id, Channel::Pencil)
        .expect("raster")
        .read_rect(Size::new(48, 48).as_rect(), &mut source)
        .expect("read");

    let mut files = Files::new();
    let opts = ExportOpts::new(ExportFormat::Psd, 48, 48);
    let (bytes, report) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("psd");
    assert_eq!(report.frames, 6);
    assert_eq!(crate::psd::read(&bytes).expect("read psd").layers.len(), 6);

    let mut target = target_film(6);
    let mut target_store = paper::Store::new();
    let mut files = Files::new();
    let report = files
        .import_into(
            &mut target,
            &mut target_store,
            &mut silence(),
            &bytes,
            &ImportOpts {
                kind: ImportKind::Psd,
                ..ImportOpts::default()
            },
        )
        .expect("import psd");
    assert_eq!(report.drawings, 6);
    assert_eq!(target.scenes[0].planes.len(), 1, "one plane came back");
    assert_eq!(target.scenes[0].planes[0].name, "Character");
    for frame in 0..6 {
        let got = imported_drawing_pixels(&target, &target_store, frame);
        assert_eq!(got, source, "PSD frame {frame} differs");
    }
}

#[test]
fn an_ora_round_trips_planes_channels_and_frames() {
    let (film, store) = world();
    let id = film.drawings[0].id;
    let mut source = vec![0u8; 48 * 48 * 4];
    store
        .raster(id, Channel::Pencil)
        .expect("raster")
        .read_rect(Size::new(48, 48).as_rect(), &mut source)
        .expect("read");

    let mut files = Files::new();
    let opts = ExportOpts::new(ExportFormat::Ora, 48, 48);
    let (bytes, report) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("ora");
    assert_eq!(report.frames, 6);

    // Unzip it and check the stack the way a reader would.
    let entries = crate::zipio::read_entries(&bytes, 100, 1 << 26, 1 << 28).expect("zip");
    assert_eq!(entries[0].0, "mimetype");
    assert_eq!(entries[0].1, b"image/openraster");
    let stack = entries
        .iter()
        .find(|(name, _)| name == "stack.xml")
        .map(|(_, data)| String::from_utf8_lossy(data).into_owned())
        .expect("stack");
    assert_eq!(stack.matches("<layer ").count(), 6);
    assert!(entries.iter().any(|(name, _)| name == "mergedimage.png"));

    let mut target = target_film(6);
    let mut target_store = paper::Store::new();
    let mut files = Files::new();
    let report = files
        .import_into(
            &mut target,
            &mut target_store,
            &mut silence(),
            &bytes,
            &ImportOpts {
                kind: ImportKind::Ora,
                ..ImportOpts::default()
            },
        )
        .expect("import ora");
    assert_eq!(report.drawings, 6);
    assert_eq!(target.scenes[0].planes.len(), 1, "one plane came back");
    for frame in 0..6 {
        let got = imported_drawing_pixels(&target, &target_store, frame);
        assert_eq!(got, source, "ORA frame {frame} differs");
    }
}

#[test]
fn a_wav_imports_with_its_samples_close() {
    let (mut film, store) = world();
    let mut mixer = sound::Mixer::default();
    mixer
        .load(
            SoundId(1),
            AudioBuffer {
                sample_rate: 8_000,
                channels: 2,
                data: (0..1_600).map(|i| (i as f32 / 50.0).sin() * 0.5).collect(),
            },
        )
        .expect("load");
    let (track, _) = mixer
        .add_track(&mut film, "Voice".to_string())
        .expect("track");
    mixer
        .add_clip(
            &mut film,
            track,
            SoundClip {
                id: ClipId(1),
                sound: SoundId(1),
                start_frame: 0,
                offset_s: 0.0,
                len_s: 0.1,
                gain: 1.0,
                fade_in_s: 0.0,
                fade_out_s: 0.0,
            },
        )
        .expect("clip");
    let mut files = Files::new();
    let opts = ExportOpts::new(ExportFormat::Wav, 48, 48);
    let (bytes, _) = export_to_buffer(&mut files, &film, &store, &mut mixer, &opts).expect("wav");
    let expected = mixer.mix_scene(&film, SCENE, 48_000).expect("mix");

    let mut target = target_film(6);
    let mut target_store = paper::Store::new();
    let mut target_mixer = sound::Mixer::default();
    let mut files = Files::new();
    let report = files
        .import_into(
            &mut target,
            &mut target_store,
            &mut target_mixer,
            &bytes,
            &ImportOpts {
                kind: ImportKind::Audio,
                ..ImportOpts::default()
            },
        )
        .expect("import wav");
    assert_eq!(report.sounds, 1);
    assert_eq!(target.sound.tracks.len(), 1);
    let imported = target_mixer
        .pcm(target.sound.tracks[0].clips[0].sound)
        .expect("pcm");
    assert_eq!(imported.sample_rate, 48_000);
    assert_eq!(imported.data.len(), expected.data.len());
    for (index, (got, want)) in imported.data.iter().zip(expected.data.iter()).enumerate() {
        assert!(
            (got - want).abs() <= 1.0 / 16_000.0,
            "sample {index}: {got} and {want} differ"
        );
    }
}

fn ffprobe(bytes: &[u8], select: &str) -> serde_json::Value {
    let mut child = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-count_frames",
            "-select_streams",
            select,
            "-show_entries",
            "stream=codec_name,codec_type,nb_read_frames,duration,width,height:format=duration",
            "-of",
            "json",
            "pipe:0",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("ffprobe");
    child
        .stdin
        .take()
        .expect("stdin")
        .write_all(bytes)
        .expect("write video");
    let output = child.wait_with_output().expect("ffprobe output");
    assert!(
        output.status.success(),
        "ffprobe failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("ffprobe json")
}

#[test]
fn an_mp4_is_h264_with_the_right_frames_and_duration() {
    let (film, store) = world();
    let mut files = Files::new();
    if !files.has_video_encoder() {
        return;
    }
    let opts = ExportOpts::new(ExportFormat::Mp4, 48, 48);
    let (bytes, report) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("mp4");
    assert_eq!(report.frames, 6);
    let probe = ffprobe(&bytes, "v:0");
    let stream = &probe["streams"][0];
    assert_eq!(stream["codec_name"], "h264");
    assert_eq!(stream["nb_read_frames"], "6");
    let duration = stream["duration"]
        .as_str()
        .expect("duration")
        .parse::<f64>()
        .expect("number");
    assert!(
        (duration - 0.5).abs() < 0.06,
        "duration {duration} should be about 0.5s"
    );
    assert_eq!(stream["width"], 48);
    assert_eq!(stream["height"], 48);
}

#[test]
fn an_mp4_can_carry_its_sound() {
    let (mut film, store) = world();
    let mut mixer = sound::Mixer::default();
    mixer
        .load(
            SoundId(1),
            AudioBuffer {
                sample_rate: 8_000,
                channels: 2,
                data: (0..1_600).map(|i| (i as f32 / 40.0).sin() * 0.4).collect(),
            },
        )
        .expect("load");
    let (track, _) = mixer
        .add_track(&mut film, "Voice".to_string())
        .expect("track");
    mixer
        .add_clip(
            &mut film,
            track,
            SoundClip {
                id: ClipId(1),
                sound: SoundId(1),
                start_frame: 0,
                offset_s: 0.0,
                len_s: 0.1,
                gain: 1.0,
                fade_in_s: 0.0,
                fade_out_s: 0.0,
            },
        )
        .expect("clip");
    let mut files = Files::new();
    if !files.has_video_encoder() {
        return;
    }
    let opts = ExportOpts::new(ExportFormat::Mp4, 48, 48);
    let (bytes, _) = export_to_buffer(&mut files, &film, &store, &mut mixer, &opts).expect("mp4");
    let probe = ffprobe(&bytes, "a:0");
    let stream = &probe["streams"][0];
    assert_eq!(stream["codec_name"], "aac");
    assert_eq!(stream["codec_type"], "audio");
}

#[test]
fn a_webm_is_vp9_with_the_right_frames() {
    let (film, store) = world();
    let mut files = Files::new();
    if !files.has_video_encoder() {
        return;
    }
    let opts = ExportOpts::new(ExportFormat::Webm, 48, 48);
    let (bytes, report) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("webm");
    assert_eq!(report.frames, 6);
    let probe = ffprobe(&bytes, "v:0");
    let stream = &probe["streams"][0];
    assert_eq!(stream["codec_name"], "vp9");
    assert_eq!(stream["nb_read_frames"], "6");
    let duration = probe["format"]["duration"]
        .as_str()
        .expect("duration")
        .parse::<f64>()
        .expect("number");
    assert!(
        (duration - 0.5).abs() < 0.08,
        "duration {duration} should be about 0.5s"
    );
}

#[test]
fn a_video_imports_as_reference_frames() {
    let (film, store) = world();
    let mut files = Files::new();
    if !files.has_video_encoder() {
        return;
    }
    let opts = ExportOpts::new(ExportFormat::Mp4, 48, 48);
    let (bytes, _) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("mp4");

    let mut target = target_film(6);
    let mut target_store = paper::Store::new();
    let mut files = Files::new();
    let report = files
        .import_into(
            &mut target,
            &mut target_store,
            &mut silence(),
            &bytes,
            &ImportOpts {
                kind: ImportKind::Video,
                ..ImportOpts::default()
            },
        )
        .expect("import video");
    assert_eq!(report.drawings, 6, "one drawing per video frame");
    assert_eq!(
        target.scenes[0].planes.last().expect("plane").kind,
        PlaneKind::Reference
    );
    // The square is lossy but still recognisably much darker than the white paper.
    let pixels = imported_drawing_pixels(&target, &target_store, 3);
    let centre = (24 * 48 + 24) * 4;
    assert!(pixels[centre] < 90, "red is {}", pixels[centre]);
    assert!(pixels[centre + 1] < 110, "green is {}", pixels[centre + 1]);
}

#[test]
fn the_project_file_still_round_trips() {
    let (film, store) = world();
    let mut files = Files::new();
    let bytes = save_to_buffer(&mut files, &film, &store, &silence()).expect("save");
    let loaded = files.load(&bytes).expect("load");
    assert_eq!(loaded.film, film);
}

struct FramesSource {
    frames: Vec<Frame>,
}

impl FrameSource for FramesSource {
    fn len(&self) -> u32 {
        self.frames.len() as u32
    }

    fn frame(&mut self, index: u32, out: &mut Frame) -> Result<()> {
        let frame = self
            .frames
            .get(index as usize)
            .ok_or_else(|| PegbarError::invalid("no such frame"))?;
        out.width = frame.width;
        out.height = frame.height;
        out.rgba.clear();
        out.rgba.extend_from_slice(&frame.rgba);
        Ok(())
    }
}

#[test]
fn the_mp4_muxer_writes_vp9_too() {
    let (film, store) = world();
    let expected = render_frames(&film, &store, 6);
    let mut source = FramesSource { frames: expected };
    let (colour, _alpha, _) = match crate::ffmpeg::encode_vp9(
        &mut source,
        6,
        48,
        48,
        Fps::new(12, 1),
        &VideoOpts::default(),
    ) {
        Ok(parts) => parts,
        // A machine without a VP9 encoder cannot exercise the muxer; the engine says so plainly
        // and this test has nothing to assert there.
        Err(PegbarError::Unsupported(message)) => {
            eprintln!("skipping the VP9 muxer test: {message}");
            return;
        }
        Err(error) => panic!("vp9 frames: {error}"),
    };
    let mut mux = crate::mp4::Mp4Muxer::vp9(48, 48, Fps::new(12, 1)).expect("muxer");
    for (data, keyframe) in colour {
        mux.add_frame(&data, keyframe).expect("sample");
    }
    let bytes = mux.finish().expect("mp4");
    let probe = ffprobe(&bytes, "v:0");
    let stream = &probe["streams"][0];
    assert_eq!(stream["codec_name"], "vp9");
    assert_eq!(stream["nb_read_frames"], "6");
}

fn decode_with_ffmpeg(bytes: &[u8]) -> Vec<u8> {
    let mut child = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-c:v",
            "libvpx-vp9",
            "-i",
            "pipe:0",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgba",
            "pipe:1",
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("ffmpeg");
    child
        .stdin
        .take()
        .expect("stdin")
        .write_all(bytes)
        .expect("write video");
    let output = child.wait_with_output().expect("ffmpeg output");
    assert!(
        output.status.success(),
        "ffmpeg failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output.stdout
}

#[test]
fn a_transparent_webm_keeps_its_alpha() {
    let (film, store) = world();
    let mut files = Files::new();
    if !files.has_video_encoder() {
        return;
    }
    let opts = ExportOpts {
        transparent: true,
        ..ExportOpts::new(ExportFormat::Webm, 48, 48)
    };
    let (bytes, report) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("webm");
    assert!(
        report.notes.iter().any(|note| note.contains("alpha")),
        "{:?}",
        report.notes
    );
    let raw = decode_with_ffmpeg(&bytes);
    assert_eq!(raw.len(), 48 * 48 * 4 * 6);
    let alpha = |x: usize, y: usize| raw[(y * 48 + x) * 4 + 3];
    assert!(
        alpha(0, 0) < 32,
        "the corner is transparent: {}",
        alpha(0, 0)
    );
    assert!(
        alpha(24, 24) > 220,
        "the square is opaque: {}",
        alpha(24, 24)
    );
}

#[test]
fn a_webm_can_carry_its_sound() {
    let (mut film, store) = world();
    let mut mixer = sound::Mixer::default();
    mixer
        .load(
            SoundId(1),
            AudioBuffer {
                sample_rate: 8_000,
                channels: 2,
                data: (0..1_600).map(|i| (i as f32 / 40.0).sin() * 0.4).collect(),
            },
        )
        .expect("load");
    let (track, _) = mixer
        .add_track(&mut film, "Voice".to_string())
        .expect("track");
    mixer
        .add_clip(
            &mut film,
            track,
            SoundClip {
                id: ClipId(1),
                sound: SoundId(1),
                start_frame: 0,
                offset_s: 0.0,
                len_s: 0.1,
                gain: 1.0,
                fade_in_s: 0.0,
                fade_out_s: 0.0,
            },
        )
        .expect("clip");
    let mut files = Files::new();
    if !files.has_video_encoder() {
        return;
    }
    let opts = ExportOpts::new(ExportFormat::Webm, 48, 48);
    let (bytes, _) = export_to_buffer(&mut files, &film, &store, &mut mixer, &opts).expect("webm");
    let probe = ffprobe(&bytes, "a:0");
    let stream = &probe["streams"][0];
    assert_eq!(stream["codec_name"], "opus");
    assert_eq!(stream["codec_type"], "audio");
}

#[test]
fn an_odd_sized_video_is_padded_to_even_dimensions() {
    let (film, store) = world();
    let mut files = Files::new();
    if !files.has_video_encoder() {
        return;
    }
    let opts = ExportOpts::new(ExportFormat::Mp4, 49, 49);
    let (bytes, report) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("mp4");
    assert_eq!(report.frames, 6);
    assert!(
        report.notes.iter().any(|note| note.contains("padded")),
        "{:?}",
        report.notes
    );
    let probe = ffprobe(&bytes, "v:0");
    let stream = &probe["streams"][0];
    assert_eq!(stream["width"], 50);
    assert_eq!(stream["height"], 50);
}

#[test]
fn a_transparent_gif_imports_with_a_clear_background() {
    let (film, store) = world();
    let mut files = Files::new();
    let opts = ExportOpts {
        transparent: true,
        ..ExportOpts::new(ExportFormat::Gif, 48, 48)
    };
    let (bytes, _) =
        export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("gif");
    let mut target = target_film(6);
    let mut target_store = paper::Store::new();
    let mut files = Files::new();
    files
        .import_into(
            &mut target,
            &mut target_store,
            &mut silence(),
            &bytes,
            &ImportOpts {
                kind: ImportKind::Gif,
                hold: 1,
                ..ImportOpts::default()
            },
        )
        .expect("import");
    let pixels = imported_drawing_pixels(&target, &target_store, 0);
    assert_eq!(pixels[3], 0, "the corner is transparent");
    let centre = (24 * 48 + 24) * 4;
    assert_eq!(pixels[centre + 3], 255, "the square is opaque");
}
