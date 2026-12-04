//! Bringing files into an open film.
//!
//! Imports are not undoable: the application snapshots the project first. Every drawing, plane,
//! scene, cue, track and clip that comes in gets a fresh id, and clips are moved along by the
//! length of the film they are imported into, so a second film's sound lands after the first.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Cursor;

use pegbar_core::prelude::*;
use zip::ZipArchive;

use crate::layered::{self, Document, Layer};
use crate::pixels;
use crate::{ora, psd, wav, zipio, Files};

/// The most frames a GIF import will decode.
const MAX_GIF_FRAMES: usize = 5_000;
/// The most pixels all GIF frames together may hold.
const MAX_GIF_PIXELS: u64 = 64_000_000;

/// What a file is, from its first bytes.
fn sniff(bytes: &[u8]) -> ImportKind {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        ImportKind::Image
    } else if bytes.starts_with(b"GIF8") {
        ImportKind::Gif
    } else if bytes.starts_with(b"8BPS") {
        ImportKind::Psd
    } else if bytes.starts_with(b"PK\x03\x04") {
        zip_kind(bytes).unwrap_or(ImportKind::Pegbar)
    } else if (bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE"))
        || is_mp3(bytes)
        || is_ogg_vorbis(bytes)
    {
        ImportKind::Audio
    } else if bytes.get(4..8) == Some(b"ftyp")
        || bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3])
        || bytes.starts_with(b"DKIF")
        || bytes.starts_with(b"OggS")
    {
        ImportKind::Video
    } else {
        ImportKind::Auto
    }
}

/// An MP3 file: an ID3 tag, or an MPEG audio frame header.
fn is_mp3(bytes: &[u8]) -> bool {
    bytes.starts_with(b"ID3") || (bytes.len() >= 2 && bytes[0] == 0xFF && (bytes[1] & 0xE0) == 0xE0)
}

/// An Ogg page carrying a Vorbis identification header. Ogg also carries Theora video, which
/// stays on the video path.
fn is_ogg_vorbis(bytes: &[u8]) -> bool {
    bytes.starts_with(b"OggS") && bytes.windows(7).any(|window| window == b"\x01vorbis")
}

fn zip_kind(bytes: &[u8]) -> Option<ImportKind> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).ok()?;
    let mut has_film = false;
    let mut has_stack = false;
    let mut pngs = 0usize;
    for index in 0..archive.len() {
        let entry = archive.by_index(index).ok()?;
        let name = entry.name();
        if name == "film.json" {
            has_film = true;
        } else if name == "stack.xml" {
            has_stack = true;
        } else if name.to_ascii_lowercase().ends_with(".png") {
            pngs += 1;
        }
    }
    if has_stack {
        Some(ImportKind::Ora)
    } else if has_film {
        Some(ImportKind::Pegbar)
    } else if pngs > 0 {
        Some(ImportKind::PngSequence)
    } else {
        None
    }
}

/// The plane an import goes onto: the one asked for, or a new one on the scene.
fn target_plane(
    film: &mut Film,
    scene: SceneId,
    wanted: Option<PlaneId>,
    name: &str,
    kind: PlaneKind,
) -> Result<PlaneId> {
    if let Some(plane) = wanted {
        if film.plane(scene, plane).is_some() {
            return Ok(plane);
        }
    }
    let id = film.next_plane_id();
    let length = film.scene_len(scene);
    let scene_ref = film
        .scene_mut(scene)
        .ok_or(PegbarError::NoSuchScene(scene))?;
    scene_ref
        .planes
        .push(Plane::new(id, name.to_string(), kind, length));
    Ok(id)
}

/// One drawing an import is about to add.
struct NewDrawing<'a> {
    plane: PlaneId,
    channel: Channel,
    start: u32,
    hold: u32,
    name: String,
    size: Size,
    /// Premultiplied RGBA, `size.area() * 4` bytes.
    pixels: &'a [u8],
}

/// Grow a scene so it covers `needed` frames, keeping every plane covering the new length.
/// Imports of a run of pictures are expected to extend a short film rather than drop pictures
/// that do not fit.
fn extend_scene(film: &mut Film, scene: SceneId, needed: u64) -> Result<()> {
    if needed > u64::from(u32::MAX) {
        return Err(PegbarError::invalid(
            "this import would make the scene longer than a scene can be",
        ));
    }
    let needed = needed as u32;
    if film.scene_len(scene) < needed {
        let scene_ref = film
            .scene_mut(scene)
            .ok_or(PegbarError::NoSuchScene(scene))?;
        scene_ref.set_length(needed);
    }
    Ok(())
}

/// Add one drawing to the film, with its premultiplied pixels, and show it for `hold` frames
/// from `start`.
fn add_drawing(
    film: &mut Film,
    rasters: &mut dyn RasterStore,
    new: NewDrawing<'_>,
) -> Result<DrawingId> {
    if new.pixels.len() != new.size.area() as usize * 4 {
        return Err(PegbarError::internal(
            "the drawing's pixels are not the size of its canvas",
        ));
    }
    let id = film.next_drawing_id();
    film.drawings.push(Drawing::new(id, new.name, new.size));
    rasters.create(id, new.channel, new.size)?;
    rasters
        .raster_mut(id, new.channel)
        .ok_or_else(|| PegbarError::internal("the new raster vanished"))?
        .write_rect(new.size.as_rect(), new.pixels)?;
    let scene_id = film
        .scenes
        .iter()
        .find(|s| s.planes.iter().any(|p| p.id == new.plane))
        .map(|s| s.id)
        .ok_or_else(|| PegbarError::internal("the target plane is in no scene"))?;
    let length = film.scene_len(scene_id);
    let target = film
        .plane_mut(scene_id, new.plane)
        .ok_or(PegbarError::NoSuchPlane(new.plane))?;
    target.splice(new.start.min(length), new.hold.max(1), Some(id));
    target.normalise(length);
    Ok(id)
}

/// Decode a GIF into composed canvas frames, premultiplied.
pub(crate) fn decode_gif(bytes: &[u8]) -> Result<(Size, Vec<Frame>)> {
    let mut options = gif::DecodeOptions::new();
    options.set_color_output(gif::ColorOutput::RGBA);
    options.set_memory_limit(gif::MemoryLimit::Bytes(
        std::num::NonZeroU64::new(64 * 1024 * 1024).expect("non-zero"),
    ));
    options.check_frame_consistency(true);
    let mut decoder = options
        .read_info(Cursor::new(bytes))
        .map_err(|e| PegbarError::format(format!("this is not a GIF: {e}")))?;
    let width = u32::from(decoder.width());
    let height = u32::from(decoder.height());
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 64_000_000 {
        return Err(PegbarError::format(format!(
            "a GIF of {width} by {height} is not supported"
        )));
    }
    let stride = width as usize * 4;
    let mut canvas = vec![0u8; stride * height as usize];
    let mut frames = Vec::new();
    let mut previous: Option<(gif::DisposalMethod, u32, u32, u32, u32, Vec<u8>)> = None;
    let mut total = 0u64;
    while let Some(source) = decoder
        .read_next_frame()
        .map_err(|e| PegbarError::format(format!("the GIF is damaged: {e}")))?
    {
        let (left, top) = (u32::from(source.left), u32::from(source.top));
        let (fw, fh) = (u32::from(source.width), u32::from(source.height));
        if left + fw > width || top + fh > height {
            return Err(PegbarError::format("a GIF frame lies outside the canvas"));
        }
        let buffer = source.buffer.to_vec();
        if buffer.len() < fw as usize * fh as usize * 4 {
            return Err(PegbarError::format("a GIF frame is shorter than its size"));
        }
        let dispose = source.dispose;
        let delay = source.delay;
        if frames.len() >= MAX_GIF_FRAMES {
            return Err(PegbarError::format(format!(
                "this GIF has more than {MAX_GIF_FRAMES} frames"
            )));
        }
        if let Some((method, left, top, fw, fh, saved)) = previous.take() {
            match method {
                gif::DisposalMethod::Background => {
                    for y in top..top + fh {
                        let start = (y as usize * width as usize + left as usize) * 4;
                        canvas[start..start + fw as usize * 4].fill(0);
                    }
                }
                gif::DisposalMethod::Previous => canvas.copy_from_slice(&saved),
                _ => {}
            }
        }
        let saved = if dispose == gif::DisposalMethod::Previous {
            canvas.clone()
        } else {
            Vec::new()
        };
        for y in 0..fh {
            for x in 0..fw {
                let src = (y as usize * fw as usize + x as usize) * 4;
                let px = &buffer[src..src + 4];
                if px[3] == 0 {
                    continue;
                }
                let dst = ((top + y) as usize * width as usize + (left + x) as usize) * 4;
                canvas[dst..dst + 4].copy_from_slice(px);
            }
        }
        total += u64::from(width) * u64::from(height);
        if total > MAX_GIF_PIXELS {
            return Err(PegbarError::format(
                "the GIF's frames are too large together",
            ));
        }
        let mut frame = Frame::new(width, height);
        frame
            .rgba
            .copy_from_slice(&pixels::premultiply_buffer(&canvas));
        let _ = delay;
        frames.push(frame);
        previous = Some((dispose, left, top, fw, fh, saved));
    }
    if frames.is_empty() {
        return Err(PegbarError::format("the GIF has no frames"));
    }
    Ok((Size::new(width, height), frames))
}

impl Files {
    fn import_project(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        sound: &mut dyn SoundEngine,
        bytes: &[u8],
    ) -> Result<ImportReport> {
        let loaded = self.read_container(bytes)?;
        let mut report = ImportReport {
            warnings: loaded.warnings.clone(),
            ..ImportReport::default()
        };
        let offset = film.total_frames();

        let mut drawing_ids: HashMap<DrawingId, DrawingId> = HashMap::new();
        for drawing in &loaded.film.drawings {
            let id = film.next_drawing_id();
            drawing_ids.insert(drawing.id, id);
            let mut copy = drawing.clone();
            copy.id = id;
            film.drawings.push(copy);
            for channel in Channel::ALL {
                let Some(source) = loaded.rasters.raster(drawing.id, channel) else {
                    continue;
                };
                let mut pixels = vec![0u8; source.size().area() as usize * 4];
                source.read_rect(source.size().as_rect(), &mut pixels)?;
                rasters.create(id, channel, source.size())?;
                rasters
                    .raster_mut(id, channel)
                    .ok_or_else(|| PegbarError::internal("the new raster vanished"))?
                    .write_rect(source.size().as_rect(), &pixels)?;
            }
            report.drawings += 1;
        }

        let mut sound_ids: HashMap<SoundId, SoundId> = HashMap::new();
        for (id, pcm) in &loaded.sounds {
            let fresh = SoundId(
                film.sound
                    .tracks
                    .iter()
                    .flat_map(|t| t.clips.iter().map(|c| c.sound.0))
                    .max()
                    .unwrap_or(0)
                    .max(sound_ids.values().map(|s: &SoundId| s.0).max().unwrap_or(0))
                    + 1,
            );
            sound.load(fresh, pcm.clone())?;
            sound_ids.insert(*id, fresh);
            report.sounds += 1;
        }

        for scene in &loaded.film.scenes {
            let id = film.next_scene_id();
            let mut copy = scene.clone();
            copy.id = id;
            for plane in &mut copy.planes {
                plane.id = film.next_plane_id();
                for exposure in &mut plane.exposures {
                    exposure.drawing = exposure.drawing.and_then(|d| drawing_ids.get(&d).copied());
                }
            }
            for cue in &mut copy.cues {
                cue.id = film.next_cue_id();
            }
            report.frames += copy.length;
            film.scenes.push(copy);
        }

        for track in &loaded.film.sound.tracks {
            let id = film.next_track_id();
            let mut copy = track.clone();
            copy.id = id;
            for clip in &mut copy.clips {
                clip.id = film.next_clip_id();
                clip.sound = sound_ids.get(&clip.sound).copied().unwrap_or(clip.sound);
                clip.start_frame += offset;
            }
            film.sound.tracks.push(copy);
        }
        Ok(report)
    }

    fn import_images(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        opts: &ImportOpts,
        images: Vec<(String, Vec<u8>)>,
    ) -> Result<ImportReport> {
        let scene = opts.scene.unwrap_or(film.settings.active_scene);
        if film.scene(scene).is_none() {
            return Err(PegbarError::NoSuchScene(scene));
        }
        let name = opts.name.clone().unwrap_or_else(|| "Imported".to_string());
        let hold = opts.hold.max(1);
        if !images.is_empty() {
            let needed = u64::from(opts.start_frame) + images.len() as u64 * u64::from(hold);
            extend_scene(film, scene, needed)?;
        }
        let plane = target_plane(film, scene, opts.plane, &name, PlaneKind::Character)?;
        let length = film.scene_len(scene);
        let mut report = ImportReport::default();
        for (index, (label, data)) in images.into_iter().enumerate() {
            let start = opts.start_frame + index as u32 * hold;
            if start >= length {
                report.warnings.push(format!(
                    "{label} is past the end of the scene and was left out"
                ));
                continue;
            }
            let (size, straight) = pixels::decode_png(&data)?;
            let premultiplied = pixels::premultiply_buffer(&straight);
            add_drawing(
                film,
                rasters,
                NewDrawing {
                    plane,
                    channel: opts.channel,
                    start,
                    hold,
                    name: label,
                    size,
                    pixels: &premultiplied,
                },
            )?;
            report.drawings += 1;
            report.frames += hold;
        }
        Ok(report)
    }

    fn import_gif(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        opts: &ImportOpts,
        bytes: &[u8],
    ) -> Result<ImportReport> {
        let scene = opts.scene.unwrap_or(film.settings.active_scene);
        if film.scene(scene).is_none() {
            return Err(PegbarError::NoSuchScene(scene));
        }
        let name = opts
            .name
            .clone()
            .unwrap_or_else(|| "Imported GIF".to_string());
        let (size, frames) = decode_gif(bytes)?;
        let hold = opts.hold.max(1);
        let needed = u64::from(opts.start_frame) + frames.len() as u64 * u64::from(hold);
        extend_scene(film, scene, needed)?;
        let plane = target_plane(film, scene, opts.plane, &name, PlaneKind::Character)?;
        let length = film.scene_len(scene);
        let mut report = ImportReport::default();
        for (index, frame) in frames.into_iter().enumerate() {
            let start = opts.start_frame + index as u32 * hold;
            if start >= length {
                report.warnings.push(format!(
                    "GIF frame {} is past the end of the scene and was left out",
                    index + 1
                ));
                continue;
            }
            add_drawing(
                film,
                rasters,
                NewDrawing {
                    plane,
                    channel: opts.channel,
                    start,
                    hold,
                    name: format!("{name} {:04}", index + 1),
                    size,
                    pixels: &frame.rgba,
                },
            )?;
            report.drawings += 1;
            report.frames += hold;
        }
        Ok(report)
    }

    fn import_audio(
        &mut self,
        film: &mut Film,
        sound: &mut dyn SoundEngine,
        opts: &ImportOpts,
        bytes: &[u8],
    ) -> Result<ImportReport> {
        let pcm = if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
            wav::read(bytes)?
        } else {
            sound::decode_audio(bytes)?
        };
        let mut report = ImportReport::default();
        if pcm.data.is_empty() {
            report
                .warnings
                .push("the WAV holds no samples, so nothing was imported".to_string());
            return Ok(report);
        }
        let fresh = film.next_sound_id();
        sound.load(fresh, pcm.clone())?;
        let track_id = film.next_track_id();
        let mut track = SoundTrack::new(
            track_id,
            opts.name
                .clone()
                .unwrap_or_else(|| "Imported sound".to_string()),
        );
        track.clips.push(SoundClip {
            id: film.next_clip_id(),
            sound: fresh,
            start_frame: opts.start_frame,
            offset_s: 0.0,
            len_s: pcm.seconds() as f32,
            gain: 1.0,
            fade_in_s: 0.0,
            fade_out_s: 0.0,
        });
        film.sound.tracks.push(track);
        report.sounds = 1;
        report.warnings.push(format!(
            "{:.2} seconds of sound at {} samples a second",
            pcm.seconds(),
            pcm.sample_rate
        ));
        Ok(report)
    }

    fn import_layers(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        opts: &ImportOpts,
        doc: Document,
    ) -> Result<ImportReport> {
        let scene = opts.scene.unwrap_or(film.settings.active_scene);
        if film.scene(scene).is_none() {
            return Err(PegbarError::NoSuchScene(scene));
        }
        layered::validate_document(doc.width, doc.height, doc.layers.len(), 0)?;
        let name = opts
            .name
            .clone()
            .unwrap_or_else(|| "Imported layers".to_string());
        let mut report = ImportReport::default();

        let structured = !doc.layers.is_empty()
            && doc
                .layers
                .iter()
                .all(|layer| layered::parse_layer_name(&layer.name).is_some());
        if !structured {
            let had_layers = !doc.layers.is_empty();
            let hold = opts.hold.max(1);
            if had_layers {
                let needed =
                    u64::from(opts.start_frame) + doc.layers.len() as u64 * u64::from(hold);
                extend_scene(film, scene, needed)?;
            }
            // A document that was not written by Pegbar: one plane per layer, one drawing each.
            for (index, layer) in doc.layers.into_iter().enumerate() {
                let plane = target_plane(
                    film,
                    scene,
                    opts.plane.filter(|_| index == 0),
                    &layer.name,
                    PlaneKind::Character,
                )?;
                if index == 0 {
                    if let Some(scene_ref) = film.scene_mut(scene) {
                        if let Some(plane_ref) = scene_ref.planes.iter_mut().find(|p| p.id == plane)
                        {
                            plane_ref.visible = layer.visible;
                            plane_ref.opacity = f32::from(layer.opacity) / 255.0;
                            plane_ref.blend = layer.blend;
                        }
                    }
                }
                let mut canvas = vec![0u8; doc.width as usize * doc.height as usize * 4];
                pixels::place_layer(pixels::Placement {
                    canvas: &mut canvas,
                    canvas_size: Size::new(doc.width, doc.height),
                    layer: &layer.pixels,
                    layer_size: Size::new(layer.width, layer.height),
                    x: layer.x,
                    y: layer.y,
                });
                add_drawing(
                    film,
                    rasters,
                    NewDrawing {
                        plane,
                        channel: opts.channel,
                        start: opts.start_frame + index as u32 * hold,
                        hold,
                        name: layer.name,
                        size: Size::new(doc.width, doc.height),
                        pixels: &canvas,
                    },
                )?;
                report.drawings += 1;
                report.frames += hold;
            }
            if !had_layers {
                report
                    .warnings
                    .push("the document has no layers".to_string());
            }
            let _ = name;
            return Ok(report);
        }

        let mut groups: BTreeMap<(String, u32), Vec<Layer>> = BTreeMap::new();
        for layer in doc.layers {
            let Some((plane, _channel, frame)) = layered::parse_layer_name(&layer.name) else {
                continue;
            };
            groups.entry((plane, frame)).or_default().push(layer);
        }
        if let Some(max_frame) = groups.keys().map(|(_, frame)| *frame).max() {
            let needed = u64::from(opts.start_frame) + u64::from(max_frame) + 1;
            extend_scene(film, scene, needed)?;
        }
        let length = film.scene_len(scene);
        for ((plane_name, frame), layers) in groups {
            let start = opts.start_frame + frame;
            if start >= length {
                report.warnings.push(format!(
                    "{plane_name} frame {frame} is past the end of the scene and was left out"
                ));
                continue;
            }
            let plane = {
                let existing = film
                    .scene(scene)
                    .and_then(|scene| scene.planes.iter().find(|p| p.name == plane_name))
                    .map(|p| p.id);
                match existing {
                    Some(id) => id,
                    None => {
                        let id = film.next_plane_id();
                        let scene_ref = film
                            .scene_mut(scene)
                            .ok_or(PegbarError::NoSuchScene(scene))?;
                        scene_ref.planes.push(Plane::new(
                            id,
                            plane_name.clone(),
                            PlaneKind::Character,
                            length,
                        ));
                        id
                    }
                }
            };
            if let Some(scene_ref) = film.scene_mut(scene) {
                if let Some(plane_ref) = scene_ref.planes.iter_mut().find(|p| p.id == plane) {
                    plane_ref.visible = layers.iter().all(|layer| layer.visible);
                    if let Some(first) = layers.first() {
                        plane_ref.opacity = f32::from(first.opacity) / 255.0;
                        plane_ref.blend = first.blend;
                    }
                }
            }
            let drawing = film.next_drawing_id();
            film.drawings.push(Drawing::new(
                drawing,
                format!("{plane_name} {frame:04}"),
                Size::new(doc.width, doc.height),
            ));
            for layer in &layers {
                let (_, channel, _) = layered::parse_layer_name(&layer.name)
                    .ok_or_else(|| PegbarError::internal("a parsed layer vanished"))?;
                let mut canvas = vec![0u8; doc.width as usize * doc.height as usize * 4];
                pixels::place_layer(pixels::Placement {
                    canvas: &mut canvas,
                    canvas_size: Size::new(doc.width, doc.height),
                    layer: &layer.pixels,
                    layer_size: Size::new(layer.width, layer.height),
                    x: layer.x,
                    y: layer.y,
                });
                if !rasters.contains(drawing, channel) {
                    rasters.create(drawing, channel, Size::new(doc.width, doc.height))?;
                }
                rasters
                    .raster_mut(drawing, channel)
                    .ok_or_else(|| PegbarError::internal("the new raster vanished"))?
                    .write_rect(Size::new(doc.width, doc.height).as_rect(), &canvas)?;
            }
            if let Some(plane_ref) = film.plane_mut(scene, plane) {
                plane_ref.splice(start, 1, Some(drawing));
                plane_ref.normalise(length);
            }
            report.drawings += 1;
            report.frames += 1;
        }
        Ok(report)
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn import_video(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        opts: &ImportOpts,
        bytes: &[u8],
    ) -> Result<ImportReport> {
        let scene = opts.scene.unwrap_or(film.settings.active_scene);
        if film.scene(scene).is_none() {
            return Err(PegbarError::NoSuchScene(scene));
        }
        let name = opts
            .name
            .clone()
            .unwrap_or_else(|| "Video reference".to_string());
        let decoded = crate::ffmpeg::decode_video_frames(bytes, film.fps)?;
        let used = decoded.len().min(10_001);
        let needed = u64::from(opts.start_frame) + used as u64;
        extend_scene(film, scene, needed)?;
        let plane = target_plane(film, scene, opts.plane, &name, PlaneKind::Reference)?;
        let mut report = ImportReport::default();
        let mut warnings = Vec::new();
        for (index, (size, pixels)) in decoded.into_iter().enumerate() {
            if index > 10_000 {
                warnings.push("only the first 10000 video frames were imported".to_string());
                break;
            }
            add_drawing(
                film,
                rasters,
                NewDrawing {
                    plane,
                    channel: opts.channel,
                    start: opts.start_frame + index as u32,
                    hold: 1,
                    name: format!("{name} {:04}", index + 1),
                    size,
                    pixels: &pixels,
                },
            )?;
            report.drawings += 1;
            report.frames += 1;
        }
        report.warnings = warnings;
        Ok(report)
    }

    /// The dispatch every import goes through. It applies its changes directly; the public
    /// [`Files::import_into_with_op`] wraps it in one undo step.
    fn import_raw(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        sound: &mut dyn SoundEngine,
        bytes: &[u8],
        opts: &ImportOpts,
    ) -> Result<ImportReport> {
        let kind = match opts.kind {
            ImportKind::Auto => sniff(bytes),
            other => other,
        };
        match kind {
            ImportKind::Pegbar => self.import_project(film, rasters, sound, bytes),
            ImportKind::Image => {
                let name = opts
                    .name
                    .clone()
                    .unwrap_or_else(|| "Imported image".to_string());
                self.import_images(film, rasters, opts, vec![(name, bytes.to_vec())])
            }
            ImportKind::Gif => self.import_gif(film, rasters, opts, bytes),
            ImportKind::Psd => {
                let doc = psd::read(bytes)?;
                self.import_layers(film, rasters, opts, doc)
            }
            ImportKind::Ora => {
                let doc = ora::read(bytes)?;
                self.import_layers(film, rasters, opts, doc)
            }
            ImportKind::Audio => self.import_audio(film, sound, opts, bytes),
            ImportKind::PngSequence => {
                let entries = zipio::read_entries(
                    bytes,
                    zipio::MAX_ENTRIES,
                    zipio::MAX_ENTRY_BYTES,
                    zipio::MAX_TOTAL_BYTES,
                )?;
                let mut images: Vec<(String, Vec<u8>)> = entries
                    .into_iter()
                    .filter(|(name, _)| name.to_ascii_lowercase().ends_with(".png"))
                    .collect();
                images.sort_by(|a, b| a.0.cmp(&b.0));
                if images.is_empty() {
                    return Err(PegbarError::format("the zip holds no PNG files"));
                }
                self.import_images(film, rasters, opts, images)
            }
            #[cfg(not(target_arch = "wasm32"))]
            ImportKind::Video => self.import_video(film, rasters, opts, bytes),
            #[cfg(target_arch = "wasm32")]
            ImportKind::Video => Err(PegbarError::unsupported(
                "video import needs ffmpeg, which the browser build does not have",
            )),
            ImportKind::BrushPack => Err(PegbarError::unsupported(
                "brush pack import is not in this build",
            )),
            ImportKind::Auto => Err(PegbarError::format(
                "this file is not a format Pegbar knows",
            )),
        }
    }

    /// Import a file and return the single undo step that removes everything it brought in.
    ///
    /// The session records the returned op after the import has already been applied, so undo
    /// restores the scene's length and exposures, removes the imported drawings and their
    /// pixels, and puts the sound tracks back. [`Importer::import_into`] discards the op for
    /// callers that do not keep history.
    pub fn import_into_with_op(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        sound: &mut dyn SoundEngine,
        bytes: &[u8],
        opts: &ImportOpts,
    ) -> Result<(ImportReport, Op)> {
        let scenes_before = film.scenes.clone();
        let drawings_before: HashSet<DrawingId> =
            film.drawings.iter().map(|drawing| drawing.id).collect();
        let sound_before = film.sound.clone();
        let report = self.import_raw(film, rasters, sound, bytes, opts)?;

        let mut ops = Vec::new();
        for (index, scene) in film.scenes.iter().enumerate() {
            let before = scenes_before
                .iter()
                .find(|candidate| candidate.id == scene.id)
                .cloned();
            if before.as_ref() != Some(scene) {
                ops.push(Op::Scene {
                    index,
                    before,
                    after: Some(scene.clone()),
                });
            }
        }
        for drawing in &film.drawings {
            if drawings_before.contains(&drawing.id) {
                continue;
            }
            ops.push(Op::Drawing {
                before: None,
                after: Some(drawing.clone()),
            });
            for channel in Channel::ALL {
                let Some(raster) = rasters.raster(drawing.id, channel) else {
                    continue;
                };
                let size = raster.size();
                let mut pixels = vec![0u8; size.area() as usize * 4];
                raster.read_rect(size.as_rect(), &mut pixels)?;
                let empty = vec![0u8; pixels.len()];
                ops.push(Op::RasterCreate {
                    drawing: drawing.id,
                    channel,
                    size,
                });
                let mut patch = RasterPatch::new(drawing.id, channel);
                patch.push(size.as_rect(), &empty, &pixels)?;
                ops.push(Op::RasterPatch(patch));
            }
        }
        if film.sound != sound_before {
            ops.push(Op::Sound {
                before: sound_before,
                after: film.sound.clone(),
            });
        }
        Ok((report, Op::Compound(ops)))
    }
}

impl Importer for Files {
    fn import_into(
        &mut self,
        film: &mut Film,
        rasters: &mut dyn RasterStore,
        sound: &mut dyn SoundEngine,
        bytes: &[u8],
        opts: &ImportOpts,
    ) -> Result<ImportReport> {
        self.import_raw(film, rasters, sound, bytes, opts)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::tests::{silence, world};

    fn ora_bytes() -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            "mimetype",
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored),
        )
        .expect("mimetype");
        zip.write_all(b"image/openraster").expect("mimetype");
        zip.start_file("stack.xml", zip::write::SimpleFileOptions::default())
            .expect("stack");
        zip.write_all(b"<image version=\"0.0.3\" w=\"4\" h=\"4\"><stack/></image>")
            .expect("stack");
        zip.finish().expect("finish").into_inner()
    }

    #[test]
    fn sniffing_tells_the_formats_apart() {
        assert_eq!(sniff(b"\x89PNG\r\n\x1a\n"), ImportKind::Image);
        assert_eq!(sniff(b"GIF89a..."), ImportKind::Gif);
        assert_eq!(sniff(b"8BPS"), ImportKind::Psd);
        assert_eq!(sniff(b"RIFF\0\0\0\0WAVEfmt "), ImportKind::Audio);
        assert_eq!(sniff(b"\0\0\0\x18ftypisom"), ImportKind::Video);
        assert_eq!(sniff(&[0x1A, 0x45, 0xDF, 0xA3, 0, 0]), ImportKind::Video);
        assert_eq!(sniff(b"PK\x03\x04"), ImportKind::Pegbar);
        assert_eq!(sniff(&ora_bytes()), ImportKind::Ora);
        assert_eq!(sniff(b"what is this"), ImportKind::Auto);
    }

    fn png_bytes(colour: [u8; 4]) -> Vec<u8> {
        let pixels: Vec<u8> = (0..4 * 4).flat_map(|_| colour).collect();
        crate::pixels::png_rgba(4, 4, &pixels).expect("png")
    }

    fn zip_of_pngs(count: usize) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for index in 0..count {
            zip.start_file(
                format!("scan_{index:03}.png"),
                zip::write::SimpleFileOptions::default(),
            )
            .expect("start");
            zip.write_all(&png_bytes([(index * 20) as u8, 40, 60, 255]))
                .expect("write");
        }
        zip.finish().expect("finish").into_inner()
    }

    fn one_frame_film() -> Film {
        Film::new("One", Fps::new(12, 1), Field::new(4, 4, 96.0), 1)
    }

    #[test]
    fn a_long_sequence_grows_the_scene() {
        let bytes = zip_of_pngs(12);
        let mut film = one_frame_film();
        let mut store = paper::Store::new();
        let mut files = Files::new();
        let report = files
            .import_into(
                &mut film,
                &mut store,
                &mut silence(),
                &bytes,
                &ImportOpts {
                    kind: ImportKind::PngSequence,
                    start_frame: 0,
                    hold: 2,
                    ..ImportOpts::default()
                },
            )
            .expect("import");
        assert_eq!(report.drawings, 12);
        assert_eq!(report.frames, 24);
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);
        assert_eq!(film.scenes[0].length, 24, "the scene grew to fit the run");
        let plane = film.scenes[0].planes.last().expect("the imported plane");
        assert_eq!(plane.exposures.len(), 12, "one run per scan");
        for (index, run) in plane.exposures.iter().enumerate() {
            assert_eq!(run.start, index as u32 * 2);
            assert_eq!(run.len, 2);
            assert!(run.drawing.is_some());
        }
        assert_eq!(film.drawings.len(), 12);
        assert_eq!(store.drawing_ids().len(), 12);
    }

    #[test]
    fn one_undo_removes_a_whole_imported_sequence() {
        let bytes = zip_of_pngs(12);
        let mut film = one_frame_film();
        let before_scene = film.scenes[0].clone();
        let mut store = paper::Store::new();
        let mut files = Files::new();
        let mut no_sound = silence();
        let (report, op) = files
            .import_into_with_op(
                &mut film,
                &mut store,
                &mut no_sound,
                &bytes,
                &ImportOpts {
                    kind: ImportKind::PngSequence,
                    start_frame: 0,
                    hold: 2,
                    ..ImportOpts::default()
                },
            )
            .expect("import");
        assert_eq!(report.drawings, 12);
        assert_eq!(film.scenes[0].length, 24);
        assert_eq!(film.drawings.len(), 12);

        let mut history = History::new(10, 16 * 1024 * 1024);
        history.record(op, Some("Import".to_string()));
        let mut compositor = pegbar_core::testing::NoCompositor;
        let mut events = EventBus::new();
        let mut undo_sound = silence();
        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut store,
                compositor: &mut compositor,
                sound: &mut undo_sound,
                events: &mut events,
            };
            history.undo(&mut cx).expect("undo");
        }
        assert_eq!(film.scenes[0], before_scene, "the scene came back exactly");
        assert!(film.drawings.is_empty(), "every imported drawing is gone");
        assert!(
            store.drawing_ids().is_empty(),
            "every imported raster is gone"
        );

        {
            let mut cx = Cx {
                film: &mut film,
                rasters: &mut store,
                compositor: &mut compositor,
                sound: &mut undo_sound,
                events: &mut events,
            };
            history.redo(&mut cx).expect("redo");
        }
        assert_eq!(film.scenes[0].length, 24);
        assert_eq!(film.drawings.len(), 12);
        assert_eq!(store.drawing_ids().len(), 12);
    }

    #[test]
    fn hostile_bytes_are_errors_for_every_import_kind() {
        let (mut film, mut store) = world();
        let mut files = Files::new();
        for (kind, bytes) in [
            (ImportKind::Image, b"not a png".as_slice()),
            (ImportKind::Gif, b"GIF89a but truncated"),
            (ImportKind::Psd, b"8BPS"),
            (ImportKind::Ora, b"PK\x03\x04"),
            (ImportKind::Audio, b"RIFF"),
            (ImportKind::PngSequence, b"PK\x03\x04"),
        ] {
            assert!(
                files
                    .import_into(
                        &mut film,
                        &mut store,
                        &mut silence(),
                        bytes,
                        &ImportOpts {
                            kind,
                            ..ImportOpts::default()
                        },
                    )
                    .is_err(),
                "{kind:?} accepted hostile bytes"
            );
        }
    }
}
