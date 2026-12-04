//! The `.pegbar` project container.

use std::io::{Cursor, Read, Write};

use pegbar_core::prelude::*;
use serde::{Deserialize, Serialize};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::{Buffer, Files};

/// The container layout version.
pub const CONTAINER_VERSION: u32 = 1;

/// The largest `film.json` this build reads.
const MAX_MANIFEST_BYTES: u64 = 64 * 1024 * 1024;
/// The most drawings a project may hold.
const MAX_DRAWINGS: usize = 100_000;
/// The largest drawing canvas, in pixels.
const MAX_DRAWING_PIXELS: u64 = 64_000_000;
/// The most canvas area all drawings may claim together, drawn on or not. Every claimed pixel is
/// inflated and looked at, so this bounds the time a hostile file can take; it is about 3,800
/// full 1080p sheets.
const MAX_TOTAL_PIXELS: u64 = 8_000_000_000;
/// The most memory the drawings may hold once loaded. A canvas keeps only the tiles that carry
/// ink, so this counts what a film really uses and a long film of line drawings fits where the
/// same number of blank-to-the-edges canvases would not. The studio runs in a 4 GiB address
/// space with the caches and the undo history beside the drawings.
const MAX_RASTER_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// The largest sound buffer this build reads, in bytes.
const MAX_SOUND_BYTES: u64 = 512 * 1024 * 1024;
/// The most sound bytes all sounds may hold together.
const MAX_TOTAL_SOUND_BYTES: u64 = 512 * 1024 * 1024;

/// The manifest of the sounds in a project file.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SoundEntry {
    id: u64,
    sample_rate: u32,
    channels: u16,
    frames: u64,
}

/// A film read from a project file, before it is merged into an open film.
#[derive(Debug)]
pub struct LoadedFilm {
    /// The document.
    pub film: Film,
    /// Every drawing's pixels.
    pub rasters: paper::Store,
    /// Every sound, decoded.
    pub sounds: Vec<(SoundId, AudioBuffer)>,
    /// Anything the caller should know.
    pub warnings: Vec<String>,
}

fn options() -> SimpleFileOptions {
    SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)
}

fn write_entry(zip: &mut ZipWriter<Cursor<Vec<u8>>>, name: &str, bytes: &[u8]) -> Result<()> {
    zip.start_file(name, options())
        .map_err(|e| PegbarError::io(format!("could not start {name}: {e}")))?;
    zip.write_all(bytes)
        .map_err(|e| PegbarError::io(format!("could not write {name}: {e}")))
}

/// Every sound id a film references.
fn used_sounds(film: &Film) -> Vec<SoundId> {
    let mut ids: Vec<SoundId> = film
        .sound
        .tracks
        .iter()
        .flat_map(|t| t.clips.iter().map(|c| c.sound))
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

impl Files {
    /// Read a project file into a film, a concrete raster store and its sounds. The session
    /// uses this; [`ProjectIo::load`] boxes the store for callers that only have the trait.
    pub fn load_film(&mut self, bytes: &[u8]) -> Result<LoadedFilm> {
        self.read_container(bytes)
    }

    /// Write the whole project into a zip in memory.
    pub(crate) fn container(
        &self,
        film: &Film,
        rasters: &dyn RasterStore,
        sound: &dyn SoundEngine,
    ) -> Result<Vec<u8>> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let manifest = serde_json::to_vec_pretty(film)
            .map_err(|e| PegbarError::internal(format!("film does not serialise: {e}")))?;
        write_entry(&mut zip, "film.json", &manifest)?;

        for drawing in &film.drawings {
            for channel in Channel::ALL {
                let Some(raster) = rasters.raster(drawing.id, channel) else {
                    continue;
                };
                let mut pixels = vec![0u8; raster.size().area() as usize * 4];
                raster.read_rect(raster.size().as_rect(), &mut pixels)?;
                write_entry(
                    &mut zip,
                    &format!("drawings/{}/{}.rgba", drawing.id, channel.name()),
                    &pixels,
                )?;
            }
        }

        let mut entries = Vec::new();
        for id in used_sounds(film) {
            let Some(pcm) = sound.pcm(id) else {
                continue;
            };
            let mut bytes = Vec::with_capacity(pcm.data.len() * 4);
            for sample in &pcm.data {
                bytes.extend_from_slice(&sample.to_le_bytes());
            }
            write_entry(&mut zip, &format!("sound/{}.f32", id), &bytes)?;
            entries.push(SoundEntry {
                id: id.0,
                sample_rate: pcm.sample_rate,
                channels: pcm.channels,
                frames: pcm.frames(),
            });
        }
        let sounds = serde_json::to_vec(&entries)
            .map_err(|e| PegbarError::internal(format!("sounds do not serialise: {e}")))?;
        write_entry(&mut zip, "sounds.json", &sounds)?;

        let zip = zip
            .finish()
            .map_err(|e| PegbarError::io(format!("could not finish the project file: {e}")))?;
        Ok(zip.into_inner())
    }

    /// Read a project file into a film, a raster store and its sounds.
    pub(crate) fn read_container(&self, bytes: &[u8]) -> Result<LoadedFilm> {
        let mut archive = ZipArchive::new(Cursor::new(bytes))
            .map_err(|e| PegbarError::format(format!("this is not a Pegbar project: {e}")))?;
        if archive.len() > 100_000 {
            return Err(PegbarError::format(
                "this project holds more files than this build allows",
            ));
        }
        let mut warnings = Vec::new();

        let mut manifest = Vec::new();
        {
            let file = archive
                .by_name("film.json")
                .map_err(|_| PegbarError::format("this project file has no film.json"))?;
            if file.size() > MAX_MANIFEST_BYTES {
                return Err(PegbarError::format("film.json is too large"));
            }
            file.take(MAX_MANIFEST_BYTES + 1)
                .read_to_end(&mut manifest)
                .map_err(|e| PegbarError::io(format!("could not read film.json: {e}")))?;
        }
        if manifest.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(PegbarError::format("film.json is too large"));
        }
        let mut film: Film = serde_json::from_slice(&manifest)
            .map_err(|e| PegbarError::format(format!("film.json is damaged: {e}")))?;
        pegbar_core::version::migrate(&mut film)?;
        if film.drawings.len() > MAX_DRAWINGS {
            return Err(PegbarError::format(
                "this project holds more drawings than this build allows",
            ));
        }

        let mut rasters = paper::Store::new();
        let mut total_pixels = 0u64;
        let mut held_bytes = 0u64;
        for drawing in &film.drawings {
            let area = drawing.size.area();
            if area > MAX_DRAWING_PIXELS || total_pixels + area > MAX_TOTAL_PIXELS {
                warnings.push(format!(
                    "drawing {} is {} by {} and was left out",
                    drawing.name, drawing.size.w, drawing.size.h
                ));
                continue;
            }
            if held_bytes >= MAX_RASTER_BYTES {
                warnings.push(format!(
                    "drawing {} was left out: the film holds more drawing than this build can open",
                    drawing.name
                ));
                continue;
            }
            total_pixels += area;
            for channel in Channel::ALL {
                let name = format!("drawings/{}/{}.rgba", drawing.id, channel.name());
                let Ok(entry) = archive.by_name(&name) else {
                    continue;
                };
                let want = drawing.size.area() as usize * 4;
                if entry.size() != want as u64 {
                    warnings.push(format!(
                        "drawing {} {} is {} bytes and should be {}; it was left out",
                        drawing.name,
                        channel.name(),
                        entry.size(),
                        want
                    ));
                    continue;
                }
                let mut pixels = Vec::with_capacity(want);
                entry
                    .take(want as u64 + 1)
                    .read_to_end(&mut pixels)
                    .map_err(|e| PegbarError::io(format!("could not read {name}: {e}")))?;
                if pixels.len() != want {
                    warnings.push(format!(
                        "drawing {} {} is {} bytes and should be {}; it was left out",
                        drawing.name,
                        channel.name(),
                        pixels.len(),
                        want
                    ));
                    continue;
                }
                rasters.create(drawing.id, channel, drawing.size)?;
                let canvas = rasters
                    .canvas_mut(drawing.id, channel)
                    .ok_or_else(|| PegbarError::internal("raster vanished"))?;
                canvas.write_rect(drawing.size.as_rect(), &pixels)?;
                held_bytes += Raster::memory_bytes(canvas) as u64;
            }
        }

        let mut sounds = Vec::new();
        let entries: Vec<SoundEntry> = match archive.by_name("sounds.json") {
            Ok(entry) => {
                if entry.size() > 16 * 1024 * 1024 {
                    return Err(PegbarError::format("sounds.json is too large"));
                }
                let mut raw = Vec::new();
                entry
                    .take(16 * 1024 * 1024 + 1)
                    .read_to_end(&mut raw)
                    .map_err(|e| PegbarError::io(format!("could not read sounds.json: {e}")))?;
                let entries: Vec<SoundEntry> = serde_json::from_slice(&raw)
                    .map_err(|e| PegbarError::format(format!("sounds.json is damaged: {e}")))?;
                if entries.len() > 10_000 {
                    return Err(PegbarError::format(
                        "this project lists more sounds than this build allows",
                    ));
                }
                entries
            }
            Err(_) => Vec::new(),
        };
        let mut total_sound_bytes = 0u64;
        for entry in entries {
            let Ok(file) = archive.by_name(&format!("sound/{}.f32", entry.id)) else {
                warnings.push(format!("sound {} is listed but missing", entry.id));
                continue;
            };
            let want = entry
                .frames
                .checked_mul(u64::from(entry.channels.max(1)))
                .and_then(|samples| samples.checked_mul(4))
                .ok_or_else(|| PegbarError::format("a sound is too large"))?;
            if want > MAX_SOUND_BYTES || total_sound_bytes + want > MAX_TOTAL_SOUND_BYTES {
                warnings.push(format!("sound {} is too large and was left out", entry.id));
                continue;
            }
            total_sound_bytes += want;
            if file.size() != want {
                warnings.push(format!(
                    "sound {} is {} bytes and should be {}; it was left out",
                    entry.id,
                    file.size(),
                    want
                ));
                continue;
            }
            let mut raw = Vec::with_capacity(want as usize);
            file.take(want + 1)
                .read_to_end(&mut raw)
                .map_err(|e| PegbarError::io(format!("could not read sound {}: {e}", entry.id)))?;
            if raw.len() as u64 != want {
                warnings.push(format!(
                    "sound {} is {} bytes and should be {}; it was left out",
                    entry.id,
                    raw.len(),
                    want
                ));
                continue;
            }
            let data = raw
                .chunks_exact(4)
                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                .collect();
            sounds.push((
                SoundId(entry.id),
                AudioBuffer {
                    sample_rate: entry.sample_rate,
                    channels: entry.channels,
                    data,
                },
            ));
        }

        Ok(LoadedFilm {
            film,
            rasters,
            sounds,
            warnings,
        })
    }
}

impl ProjectIo for Files {
    fn save(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        sound: &dyn SoundEngine,
        sink: &mut dyn ByteSink,
    ) -> Result<SaveReport> {
        let bytes = self.container(film, rasters, sound)?;
        let drawings = film.drawings.len() as u32;
        let sounds = used_sounds(film).len() as u32;
        sink.write(&bytes)?;
        sink.finish()?;
        Ok(SaveReport {
            bytes: bytes.len() as u64,
            drawings,
            sounds,
        })
    }

    fn load(&mut self, bytes: &[u8]) -> Result<LoadedProject> {
        let loaded = self.read_container(bytes)?;
        Ok(LoadedProject {
            film: loaded.film,
            rasters: Box::new(loaded.rasters),
            sounds: loaded.sounds,
            warnings: loaded.warnings,
        })
    }
}

/// Write a project to a buffer, for tests and for the command line.
pub fn save_to_buffer(
    files: &mut Files,
    film: &Film,
    rasters: &dyn RasterStore,
    sound: &dyn SoundEngine,
) -> Result<Vec<u8>> {
    let mut buffer = Buffer::new();
    files.save(film, rasters, sound, &mut buffer)?;
    Ok(buffer.take())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{silence, world, SCENE};

    #[test]
    fn a_project_round_trips_pixels_and_structure() {
        let (film, store) = world();
        let mut files = Files::new();
        let bytes = save_to_buffer(&mut files, &film, &store, &silence()).expect("save");
        assert!(bytes.starts_with(b"PK"), "a zip");

        let loaded = files.load(&bytes).expect("load");
        assert_eq!(loaded.film, film);
        let id = film.drawings[0].id;
        let original = store
            .canvas(id, Channel::Pencil)
            .expect("canvas")
            .pixels()
            .to_vec();
        let back = loaded.rasters.raster(id, Channel::Pencil).expect("raster");
        let mut pixels = vec![0u8; original.len()];
        back.read_rect(Size::new(48, 48).as_rect(), &mut pixels)
            .expect("read");
        assert_eq!(pixels, original, "the pixels came back exactly");
        assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
    }

    #[test]
    fn a_project_round_trips_its_sounds() {
        let (mut film, store) = world();
        let mut mixer = sound::Mixer::default();
        let pcm = AudioBuffer {
            sample_rate: 8_000,
            channels: 2,
            data: (0..1_600).map(|i| (i as f32 / 100.0).sin()).collect(),
        };
        mixer.load(SoundId(1), pcm.clone()).expect("load");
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
        let bytes = save_to_buffer(&mut files, &film, &store, &mixer).expect("save");
        let loaded = files.load(&bytes).expect("load");
        assert_eq!(loaded.sounds.len(), 1);
        assert_eq!(loaded.sounds[0].0, SoundId(1));
        assert_eq!(loaded.sounds[0].1.data, pcm.data, "samples are exact");
        assert_eq!(loaded.film.sound.tracks.len(), 1);
    }

    #[test]
    fn garbage_is_a_format_error_and_never_a_panic() {
        let mut files = Files::new();
        for bytes in [
            b"".to_vec(),
            b"not a zip at all".to_vec(),
            vec![0u8; 4096],
            b"PK\x03\x04 but truncated".to_vec(),
        ] {
            assert!(
                files.load(&bytes).is_err(),
                "{:?}",
                &bytes[..bytes.len().min(8)]
            );
        }
    }

    #[test]
    fn a_zip_without_a_film_is_refused() {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        write_entry(&mut zip, "readme.txt", b"hello").expect("write");
        let bytes = zip.finish().expect("finish").into_inner();
        let error = Files::new().load(&bytes).expect_err("no film.json");
        assert!(matches!(error, PegbarError::Format(_)), "{error:?}");
    }

    #[test]
    fn a_short_drawing_is_reported_and_left_out() {
        let (film, store) = world();
        let mut files = Files::new();
        let mut bytes = save_to_buffer(&mut files, &film, &store, &silence()).expect("save");
        // Rebuild the zip with a truncated drawing so the reader has to cope.
        let mut archive = ZipArchive::new(Cursor::new(&bytes)).expect("zip");
        let mut out = ZipWriter::new(Cursor::new(Vec::new()));
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).expect("entry");
            let name = entry.name().to_string();
            let mut data = Vec::new();
            entry.read_to_end(&mut data).expect("read");
            if name.ends_with(".rgba") {
                data.truncate(data.len() / 2);
            }
            write_entry(&mut out, &name, &data).expect("write");
        }
        bytes = out.finish().expect("finish").into_inner();
        let loaded = files.load(&bytes).expect("load");
        assert_eq!(loaded.warnings.len(), 1, "{:?}", loaded.warnings);
        assert!(loaded.rasters.drawing_ids().is_empty());
        let _ = SCENE;
    }

    #[test]
    fn a_long_film_of_full_size_sheets_reopens_whole() {
        // 130 sheets of 1920 by 1080 claim 270 million pixels, more than a film could once
        // reopen: the drawings past the 123rd were left out. Each holds one small mark, as a
        // line drawing does, so the film is light in memory and all of it comes back.
        let (mut film, mut store) = world();
        let size = Size::new(1920, 1080);
        let mut last = None;
        for i in 0..130i32 {
            let id = film.next_drawing_id();
            film.drawings
                .push(Drawing::new(id, format!("Sheet {}", i + 1), size));
            store.create(id, Channel::Pencil, size).expect("create");
            store
                .canvas_mut(id, Channel::Pencil)
                .expect("canvas")
                .write_rect(Rect::new(900 + i % 50, 500, 2, 2), &[200u8; 16])
                .expect("write");
            last = Some(id);
        }
        let mut files = Files::new();
        let bytes = save_to_buffer(&mut files, &film, &store, &silence()).expect("save");
        let loaded = files.load(&bytes).expect("load");
        assert!(loaded.warnings.is_empty(), "{:?}", loaded.warnings);
        assert_eq!(loaded.rasters.drawing_ids().len(), 131);
        let sheet = loaded
            .rasters
            .raster(last.expect("a sheet"), Channel::Pencil)
            .expect("the last sheet");
        assert!(!sheet.is_blank(), "the last sheet kept its mark");
    }

    #[test]
    fn a_newer_container_version_is_refused() {
        let (mut film, store) = world();
        film.format = pegbar_core::FORMAT_VERSION + 1;
        let mut files = Files::new();
        let bytes = save_to_buffer(&mut files, &film, &store, &silence()).expect("save");
        assert!(files.load(&bytes).is_err());
    }
}
