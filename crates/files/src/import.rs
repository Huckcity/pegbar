//! Bringing files into an open film.
//!
//! Imports are not undoable: the application snapshots the project first. Every drawing, plane,
//! scene, cue, track and clip that comes in gets a fresh id, and clips are moved along by the
//! length of the film they are imported into, so a second film's sound lands after the first.

use std::collections::HashMap;
use std::io::{Cursor, Read};

use pegbar_core::prelude::*;
use zip::ZipArchive;

use crate::Files;

/// Decode a PNG into premultiplied RGBA.
fn decode_png(bytes: &[u8]) -> Result<(Size, Vec<u8>)> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder
        .read_info()
        .map_err(|e| PegbarError::format(format!("this is not a PNG: {e}")))?;
    let info = reader.info().clone();
    let size = Size::new(info.width, info.height);
    let mut buffer = vec![0u8; reader.output_buffer_size()];
    let read = reader
        .next_frame(&mut buffer)
        .map_err(|e| PegbarError::format(format!("the PNG is damaged: {e}")))?;
    buffer.truncate(read.buffer_size());
    let channels = match info.color_type {
        png::ColorType::Rgba => 4,
        png::ColorType::Rgb => 3,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Grayscale => 1,
        other => {
            return Err(PegbarError::unsupported(format!(
                "PNG colour type {other:?} is not supported"
            )))
        }
    };
    let mut out = vec![0u8; size.area() as usize * 4];
    for (index, px) in out.chunks_exact_mut(4).enumerate() {
        let source = &buffer[index * channels..index * channels + channels];
        let (r, g, b, a) = match channels {
            4 => (source[0], source[1], source[2], source[3]),
            3 => (source[0], source[1], source[2], 255),
            2 => (source[0], source[0], source[0], source[1]),
            _ => (source[0], source[0], source[0], 255),
        };
        px.copy_from_slice(&Color::rgba(r, g, b, a).premultiplied());
    }
    Ok((size, out))
}

/// What a file is, from its first bytes.
fn sniff(bytes: &[u8]) -> ImportKind {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        ImportKind::Image
    } else if bytes.starts_with(b"GIF8") {
        ImportKind::Gif
    } else if bytes.starts_with(b"PK\x03\x04") {
        ImportKind::Pegbar
    } else if bytes.starts_with(b"RIFF") {
        ImportKind::Audio
    } else {
        ImportKind::Auto
    }
}

/// The plane an import goes onto: the one asked for, or a new one on the scene.
fn target_plane(
    film: &mut Film,
    scene: SceneId,
    wanted: Option<PlaneId>,
    name: &str,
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
    scene_ref.planes.push(Plane::new(
        id,
        name.to_string(),
        PlaneKind::Character,
        length,
    ));
    Ok(id)
}

/// Add one drawing to the film, with its pixels, and show it for `hold` frames from `start`.
fn add_drawing(
    film: &mut Film,
    rasters: &mut dyn RasterStore,
    plane: PlaneId,
    channel: Channel,
    start: u32,
    hold: u32,
    name: String,
    size: Size,
    pixels: &[u8],
) -> Result<DrawingId> {
    let id = film.next_drawing_id();
    film.drawings.push(Drawing::new(id, name, size));
    rasters.create(id, channel, size)?;
    rasters
        .raster_mut(id, channel)
        .ok_or_else(|| PegbarError::internal("the new raster vanished"))?
        .write_rect(size.as_rect(), pixels)?;
    let scene_id = film
        .scenes
        .iter()
        .find(|s| s.planes.iter().any(|p| p.id == plane))
        .map(|s| s.id)
        .ok_or_else(|| PegbarError::internal("the target plane is in no scene"))?;
    let length = film.scene_len(scene_id);
    let target = film
        .plane_mut(scene_id, plane)
        .ok_or(PegbarError::NoSuchPlane(plane))?;
    target.splice(start.min(length), hold.max(1), Some(id));
    target.normalise(length);
    Ok(id)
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
        let plane = target_plane(film, scene, opts.plane, &name)?;
        let mut report = ImportReport::default();
        for (index, (label, data)) in images.into_iter().enumerate() {
            let (size, pixels) = decode_png(&data)?;
            let start = opts.start_frame + index as u32 * opts.hold.max(1);
            add_drawing(
                film,
                rasters,
                plane,
                opts.channel,
                start,
                opts.hold.max(1),
                label,
                size,
                &pixels,
            )?;
            report.drawings += 1;
            report.frames += opts.hold.max(1);
        }
        Ok(report)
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
            ImportKind::PngSequence => {
                let mut archive = ZipArchive::new(Cursor::new(bytes))
                    .map_err(|e| PegbarError::format(format!("this is not a zip: {e}")))?;
                let mut names: Vec<String> = (0..archive.len())
                    .filter_map(|i| archive.by_index(i).ok().map(|e| e.name().to_string()))
                    .filter(|name| name.to_ascii_lowercase().ends_with(".png"))
                    .collect();
                names.sort();
                let mut images = Vec::new();
                for name in names {
                    let mut data = Vec::new();
                    archive
                        .by_name(&name)
                        .map_err(|e| PegbarError::io(format!("could not read {name}: {e}")))?
                        .read_to_end(&mut data)
                        .map_err(|e| PegbarError::io(format!("could not read {name}: {e}")))?;
                    images.push((name, data));
                }
                if images.is_empty() {
                    return Err(PegbarError::format("the zip holds no PNG files"));
                }
                self.import_images(film, rasters, opts, images)
            }
            other => Err(PegbarError::unsupported(format!(
                "{other:?} import is not in this build"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::container::save_to_buffer;
    use crate::tests::{silence, world, SCENE};
    use pegbar_core::testing::FlatStore;
    use std::io::Write;

    fn png(width: u32, height: u32, colour: [u8; 4]) -> Vec<u8> {
        let mut out = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut out, width, height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().expect("header");
            let data: Vec<u8> = (0..width * height).flat_map(|_| colour).collect();
            writer.write_image_data(&data).expect("pixels");
        }
        out
    }

    #[test]
    fn a_png_becomes_a_drawing_on_a_new_plane() {
        let (mut film, mut store) = world();
        let mut files = Files::new();
        let data = png(16, 16, [255, 0, 0, 255]);
        let report = files
            .import_into(
                &mut film,
                &mut store,
                &mut silence(),
                &data,
                &ImportOpts {
                    kind: ImportKind::Image,
                    hold: 3,
                    name: Some("Scan".to_string()),
                    ..ImportOpts::default()
                },
            )
            .expect("import");
        assert_eq!(report.drawings, 1);
        assert_eq!(report.frames, 3);
        assert_eq!(film.scenes[0].planes.len(), 2, "a new plane was added");
        let plane = film.scenes[0].planes[1].id;
        let drawing = film.scenes[0].planes[1].drawing_at(0).expect("shown");
        let mut px = [0u8; 4];
        store
            .raster(drawing, Channel::Pencil)
            .expect("raster")
            .read_rect(Rect::new(0, 0, 1, 1), &mut px)
            .expect("read");
        assert_eq!(px, [255, 0, 0, 255]);
        assert_eq!(film.scenes[0].planes[1].name, "Scan");
        let _ = plane;
    }

    #[test]
    fn a_zip_of_pngs_becomes_a_run_of_drawings() {
        let (mut film, mut store) = world();
        let mut files = Files::new();
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for i in 0..3u8 {
            zip.start_file(
                format!("scan_{i}.png"),
                zip::write::SimpleFileOptions::default(),
            )
            .expect("start");
            zip.write_all(&png(8, 8, [i * 40, 0, 0, 255]))
                .expect("write");
        }
        let bytes = zip.finish().expect("finish").into_inner();
        let report = files
            .import_into(
                &mut film,
                &mut store,
                &mut silence(),
                &bytes,
                &ImportOpts {
                    kind: ImportKind::PngSequence,
                    hold: 2,
                    ..ImportOpts::default()
                },
            )
            .expect("import");
        assert_eq!(report.drawings, 3);
        let plane = film.scenes[0].planes[1].id;
        assert_eq!(
            film.scenes[0].planes[1].drawing_at(0),
            film.scenes[0].planes[1].drawing_at(1)
        );
        assert_ne!(
            film.scenes[0].planes[1].drawing_at(0),
            film.scenes[0].planes[1].drawing_at(2)
        );
        assert!(film.validate().is_empty(), "{:?}", film.validate());
        let _ = plane;
    }

    #[test]
    fn importing_a_project_appends_its_scenes_with_fresh_ids() {
        let (film, store) = world();
        let mut files = Files::new();
        let bytes = save_to_buffer(&mut files, &film, &store, &silence()).expect("save");

        let mut target = Film::new("Mine", Fps::new(12, 1), Field::new(48, 48, 96.0), 4);
        let mut target_store = FlatStore::new();
        // The open film already has a drawing, so the imported one has to take a fresh id.
        let mine = target.next_drawing_id();
        target
            .drawings
            .push(Drawing::new(mine, "Mine".to_string(), target.field.size()));
        target_store
            .create(mine, Channel::Pencil, target.field.size())
            .expect("create");
        let mut files = Files::new();
        let report = files
            .import_into(
                &mut target,
                &mut target_store,
                &mut silence(),
                &bytes,
                &ImportOpts {
                    kind: ImportKind::Pegbar,
                    ..ImportOpts::default()
                },
            )
            .expect("import");
        assert_eq!(report.drawings, 1);
        assert_eq!(target.scenes.len(), 2);
        assert_eq!(target.total_frames(), 10);
        let imported = &target.scenes[1];
        assert_ne!(imported.id, film.scenes[0].id, "a fresh scene id");
        let drawing = imported.planes[0].drawing_at(0).expect("shown");
        assert_ne!(drawing, mine, "a fresh drawing id");
        assert_ne!(drawing, film.drawings[0].id, "not the source film's id");
        assert!(target_store.contains(drawing, Channel::Pencil));
        let mut px = [0u8; 4];
        target_store
            .raster(drawing, Channel::Pencil)
            .expect("raster")
            .read_rect(Rect::new(20, 20, 1, 1), &mut px)
            .expect("read");
        assert_eq!(px, [20, 40, 60, 255], "the pixels came across");
        assert!(target.validate().is_empty(), "{:?}", target.validate());
    }

    #[test]
    fn importing_a_project_moves_its_sound_after_the_open_film() {
        let (mut film, store) = world();
        let mut mixer = sound::Mixer::default();
        mixer
            .load(
                SoundId(1),
                AudioBuffer {
                    sample_rate: 8_000,
                    channels: 1,
                    data: vec![0.25; 800],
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
                    start_frame: 2,
                    offset_s: 0.0,
                    len_s: 0.1,
                    gain: 1.0,
                    fade_in_s: 0.0,
                    fade_out_s: 0.0,
                },
            )
            .expect("clip");
        let mut files = Files::new();
        let bytes = save_to_buffer(&mut files, &film, &store, &mixer).expect("save");

        let mut target = Film::new("Mine", Fps::new(12, 1), Field::new(48, 48, 96.0), 4);
        let mut target_store = FlatStore::new();
        let mut target_mixer = sound::Mixer::default();
        let mut files = Files::new();
        let report = files
            .import_into(
                &mut target,
                &mut target_store,
                &mut target_mixer,
                &bytes,
                &ImportOpts {
                    kind: ImportKind::Pegbar,
                    ..ImportOpts::default()
                },
            )
            .expect("import");
        assert_eq!(report.sounds, 1);
        assert_eq!(target.sound.tracks.len(), 1);
        assert_eq!(
            target.sound.tracks[0].clips[0].start_frame, 6,
            "two frames in, after the four frames already in the film"
        );
        assert!(target_mixer
            .info(target.sound.tracks[0].clips[0].sound)
            .is_some());
    }

    #[test]
    fn sniffing_tells_images_from_projects() {
        assert_eq!(sniff(&png(1, 1, [0, 0, 0, 255])), ImportKind::Image);
        assert_eq!(sniff(b"GIF89a..."), ImportKind::Gif);
        assert_eq!(sniff(b"PK\x03\x04rest"), ImportKind::Pegbar);
        assert_eq!(sniff(b"RIFF....WAVE"), ImportKind::Audio);
        assert_eq!(sniff(b"random"), ImportKind::Auto);
    }

    #[test]
    fn hostile_bytes_are_format_errors_and_never_panics() {
        let (mut film, mut store) = world();
        let mut files = Files::new();
        for bytes in [
            vec![],
            b"not a png".to_vec(),
            vec![0x89, b'P', b'N', b'G', 0, 0, 0, 0],
            vec![0xff; 2048],
        ] {
            let result = files.import_into(
                &mut film,
                &mut store,
                &mut silence(),
                &bytes,
                &ImportOpts {
                    kind: ImportKind::Image,
                    ..ImportOpts::default()
                },
            );
            assert!(
                result.is_err(),
                "{:?} should not import",
                &bytes[..bytes.len().min(8)]
            );
        }
    }

    #[test]
    fn formats_this_build_does_not_read_are_refused() {
        let (mut film, mut store) = world();
        let mut files = Files::new();
        for kind in [
            ImportKind::Gif,
            ImportKind::Psd,
            ImportKind::Ora,
            ImportKind::Video,
            ImportKind::Audio,
            ImportKind::BrushPack,
        ] {
            let result = files.import_into(
                &mut film,
                &mut store,
                &mut silence(),
                b"whatever",
                &ImportOpts {
                    kind,
                    ..ImportOpts::default()
                },
            );
            assert!(
                matches!(result, Err(PegbarError::Unsupported(_))),
                "{kind:?}"
            );
        }
    }

    #[test]
    fn a_zip_with_no_pngs_is_refused() {
        let (mut film, mut store) = world();
        let mut files = Files::new();
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("notes.txt", zip::write::SimpleFileOptions::default())
            .expect("start");
        zip.write_all(b"hello").expect("write");
        let bytes = zip.finish().expect("finish").into_inner();
        assert!(files
            .import_into(
                &mut film,
                &mut store,
                &mut silence(),
                &bytes,
                &ImportOpts {
                    kind: ImportKind::PngSequence,
                    ..ImportOpts::default()
                }
            )
            .is_err());
        let _ = SCENE;
    }

    #[test]
    fn importing_into_a_missing_scene_is_refused() {
        let (mut film, mut store) = world();
        let mut files = Files::new();
        let data = png(4, 4, [0, 0, 0, 255]);
        assert!(files
            .import_into(
                &mut film,
                &mut store,
                &mut silence(),
                &data,
                &ImportOpts {
                    kind: ImportKind::Image,
                    scene: Some(SceneId(9)),
                    ..ImportOpts::default()
                }
            )
            .is_err());
    }
}
