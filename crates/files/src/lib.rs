//! Pegbar's files: the project container, every export format, and the imports.
//!
//! A `.pegbar` file is a zip: `film.json` holds the document, each drawing channel is stored as
//! raw premultiplied RGBA under `drawings/<id>/<channel>.rgba`, and each sound as raw `f32` under
//! `sound/<id>.f32` with its shape in `sounds.json`. Storing pixels raw keeps a save lossless;
//! the zip's deflate does the compression.
//!
//! This crate depends on `paper` (to build a raster store when loading) and on `camera` (to
//! render frames for an export). Nothing depends on it.

#![warn(missing_docs)]

mod container;
mod export;
mod import;
mod mark;

pub use container::{save_to_buffer, LoadedFilm, CONTAINER_VERSION};
pub use export::export_to_buffer;
pub use mark::TEXT as WATERMARK_TEXT;

use pegbar_core::prelude::*;

/// Reads and writes every file Pegbar knows.
#[derive(Default)]
pub struct Files {
    compositor: camera::Compositor,
    video: Option<Box<dyn VideoEncoder>>,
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
    /// A file handler with its own compositor.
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

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use paper::{Engine, Store};
    use pegbar_core::traits::BrushEngine;

    pub const SCENE: SceneId = SceneId(1);
    pub const PLANE: PlaneId = PlaneId(1);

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

    /// The same film with a stroke drawn by the brush engine, to prove the whole path works.
    pub fn stroked() -> (Film, Store) {
        let (mut film, mut store) = world();
        let id = film.drawings[0].id;
        let mut engine = Engine::new();
        let stroke = engine
            .begin(
                &mut store,
                RasterTarget {
                    drawing: id,
                    channel: Channel::Pencil,
                },
                &Brush::pencil(BrushId(1)),
                Color::BLACK,
                &Sample::mouse(4.0, 4.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, stroke, &Sample::mouse(40.0, 40.0, 16.0))
            .expect("extend");
        engine.finish(&mut store, stroke).expect("finish");
        (film, store)
    }

    /// The alpha of a rendered frame at a pixel.
    pub fn alpha_at(frame: &Frame, x: u32, y: u32) -> u8 {
        frame.rgba[(y as usize * frame.width as usize + x as usize) * 4 + 3]
    }

    /// A silent sound engine for exports that do not carry sound.
    pub fn silence() -> pegbar_core::testing::NoSound {
        pegbar_core::testing::NoSound
    }

    /// Render one frame the way an export does.
    pub fn render(film: &Film, store: &Store) -> Frame {
        let mut compositor = camera::Compositor::new(2);
        compositor
            .render(film, store, SCENE, 0, &RenderOpts::export(48, 48))
            .expect("render")
    }
}
