//! Pegbar's files: the project container, every export format, and the imports.
//!
//! A `.pegbar` file is a zip: `film.json` holds the document, each drawing channel is stored as
//! raw premultiplied RGBA under `drawings/<id>/<channel>.rgba`, and each sound as raw `f32` under
//! `sound/<id>.f32` with its shape in `sounds.json`. Storing pixels raw keeps a save lossless;
//! the zip's deflate does the compression.
//!
//! Beside the project file, this crate writes GIF, APNG, lossless animated WebP, PNG sequences,
//! sprite sheets with an atlas, layered PSD and OpenRaster, WAV, MP4 (H.264 in the crate's own
//! ISO-BMFF muxer) and WebM (VP9 and Opus in the crate's own EBML muxer). On the desktop the
//! default video encoder shells out to ffmpeg; a browser host can install a WebCodecs encoder
//! through [`Exporter::set_video_encoder`], and the public [`Mp4Muxer`] and [`WebmMuxer`] are
//! there for that host to put its encoded frames into a container.
//!
//! Imports bring in projects, PNG sequences and single PNGs, GIFs, WAV, PSD, OpenRaster, and
//! video reference frames through ffmpeg when it is on the machine.
//!
//! This crate depends on `paper` (to build a raster store when loading) and on `camera` (to
//! render frames for an export). Nothing depends on it.

#![warn(missing_docs)]

mod apng;
mod container;
mod export;
#[cfg(not(target_arch = "wasm32"))]
mod ffmpeg;
mod import;
mod layered;
mod mark;
mod mp4;
mod ora;
mod pixels;
mod psd;
#[cfg(test)]
mod roundtrip;
mod wav;
mod webm;
mod webp;
mod zipio;

pub use container::{save_to_buffer, LoadedFilm, CONTAINER_VERSION};
pub use export::export_to_buffer;
pub use mark::{draw as draw_mark, TEXT as WATERMARK_TEXT};
pub use mp4::{Mp4Codec, Mp4Muxer};
pub use webm::WebmMuxer;

#[cfg(not(target_arch = "wasm32"))]
pub use ffmpeg::{ffmpeg_available, FfmpegEncoder, FFMPEG_ENV};

use pegbar_core::prelude::*;

/// Reads and writes every file Pegbar knows.
pub struct Files {
    compositor: camera::Compositor,
    video: Option<Box<dyn VideoEncoder>>,
}

/// A default video encoder: ffmpeg on the command line and the desktop, none in the browser,
/// where the application installs a WebCodecs encoder through [`Exporter::set_video_encoder`].
fn default_video_encoder() -> Option<Box<dyn VideoEncoder>> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        ffmpeg::FfmpegEncoder::new().map(|encoder| Box::new(encoder) as Box<dyn VideoEncoder>)
    }
    #[cfg(target_arch = "wasm32")]
    {
        None
    }
}

impl Default for Files {
    fn default() -> Self {
        Files {
            compositor: camera::Compositor::default(),
            video: default_video_encoder(),
        }
    }
}

impl std::fmt::Debug for Files {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Files")
            .field("compositor", &self.compositor.cache_stats())
            .field("video_encoder", &self.video.is_some())
            .finish()
    }
}

impl Files {
    /// A file handler with its own compositor and, on the desktop, an ffmpeg video encoder.
    pub fn new() -> Self {
        Files::default()
    }

    /// True when a video encoder has been supplied.
    pub fn has_video_encoder(&self) -> bool {
        self.video.is_some()
    }
}

/// A file handler.
pub fn files() -> Files {
    Files::new()
}

/// Collects bytes in memory. The browser build hands the bytes to the application; the command
/// line writes them to a file.
#[derive(Debug, Default)]
pub struct Buffer {
    bytes: Vec<u8>,
}

impl Buffer {
    /// An empty buffer.
    pub fn new() -> Self {
        Buffer::default()
    }

    /// The bytes written so far.
    pub fn bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Take the bytes, leaving the buffer empty.
    pub fn take(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.bytes)
    }
}

impl ByteSink for Buffer {
    fn write(&mut self, bytes: &[u8]) -> Result<()> {
        self.bytes.extend_from_slice(bytes);
        Ok(())
    }
}

/// Entry points for the fuzz targets in `crates/files/fuzz`.
///
/// Every function takes arbitrary bytes and returns without panicking; the fuzz targets only
/// need to reach these paths. They are public because the fuzz crate is a separate package.
#[doc(hidden)]
pub mod fuzz {
    use super::*;

    /// Read a project container.
    pub fn project(bytes: &[u8]) {
        let mut files = Files::new();
        let _ = files.load(bytes);
    }

    /// Decode a PNG.
    pub fn png(bytes: &[u8]) {
        let _ = pixels::decode_png(bytes);
    }

    /// Decode a GIF into composed frames.
    pub fn gif(bytes: &[u8]) {
        let _ = import::decode_gif(bytes);
    }

    /// Read a Photoshop document.
    pub fn psd(bytes: &[u8]) {
        let _ = psd::read(bytes);
    }

    /// Read an OpenRaster document.
    pub fn ora(bytes: &[u8]) {
        let _ = ora::read(bytes);
    }

    /// Read every entry of a zip with the import limits.
    pub fn zip(bytes: &[u8]) {
        let _ = zipio::read_entries(
            bytes,
            zipio::MAX_ENTRIES,
            zipio::MAX_ENTRY_BYTES,
            zipio::MAX_TOTAL_BYTES,
        );
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use paper::Store;

    pub const SCENE: SceneId = SceneId(1);

    /// A film with one 48x48 scene, one drawing on every frame, and a filled square.
    pub fn world() -> (Film, Store) {
        let mut film = Film::new("Test", Fps::new(12, 1), Field::new(48, 48, 96.0), 6);
        let mut store = Store::new();
        let id = film.next_drawing_id();
        film.drawings
            .push(Drawing::new(id, "A1".to_string(), film.field.size()));
        store
            .create(id, Channel::Pencil, film.field.size())
            .expect("create");
        let rect = Rect::new(12, 12, 24, 24);
        let mut pixels = vec![0u8; rect.area() as usize * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[20, 40, 60, 255]);
        }
        store
            .canvas_mut(id, Channel::Pencil)
            .expect("canvas")
            .write_rect(rect, &pixels)
            .expect("write");
        film.scenes[0].planes[0].splice(0, 6, Some(id));
        (film, store)
    }

    /// A film with `count` drawings on one plane, each held for `hold` frames.
    pub fn poses(count: u32, hold: u32) -> (Film, Store) {
        let length = count * hold.max(1);
        let mut film = Film::new("Poses", Fps::new(12, 1), Field::new(48, 48, 96.0), length);
        let mut store = Store::new();
        for index in 0..count {
            let id = film.next_drawing_id();
            film.drawings
                .push(Drawing::new(id, format!("Pose {index}"), film.field.size()));
            store
                .create(id, Channel::Pencil, film.field.size())
                .expect("create");
            let rect = Rect::new(4, 4, 8, 8);
            let colour = [index as u8 * 20, 60, 90, 255];
            let mut pixels = vec![0u8; rect.area() as usize * 4];
            for px in pixels.chunks_exact_mut(4) {
                px.copy_from_slice(&colour);
            }
            store
                .canvas_mut(id, Channel::Pencil)
                .expect("canvas")
                .write_rect(rect, &pixels)
                .expect("write");
            film.scenes[0].planes[0].splice(index * hold.max(1), hold.max(1), Some(id));
        }
        film.scenes[0].planes[0].normalise(length);
        (film, store)
    }

    /// A silent sound engine for exports that do not carry sound.
    pub fn silence() -> pegbar_core::testing::NoSound {
        pegbar_core::testing::NoSound
    }
}
