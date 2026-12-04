//! Pegbar's rostrum camera: the multiplane compositor and the camera track.
//!
//! A frame is the scene's planes, back to front, each drawn through the camera. The camera's
//! translation is shared between planes by depth: a plane at depth 2 moves half as far across the
//! frame as a plane at depth 1, which is what a multiplane stand does. Zoom and rotation apply to
//! every plane equally, because the camera moves toward the glass rather than toward one plane.
//!
//! The spine reads a whole drawing per channel and blits it with bilinear sampling. Wave 2
//! replaces that with tile reads and per-plane caching; the traits do not change.

#![warn(missing_docs)]

use std::collections::{HashMap, VecDeque};

use pegbar_core::prelude::*;

mod draw;
mod track;

pub use track::Track;

use draw::{blit, draw_guides, draw_pegbar, tint};

/// How many frames the compositor keeps.
const DEFAULT_CAPACITY: usize = 96;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    scene: SceneId,
    frame: u32,
    width: u32,
    height: u32,
    signature: u64,
}

/// Flattens a scene's planes through the camera into frames.
#[derive(Debug)]
pub struct Compositor {
    cache: HashMap<CacheKey, Frame>,
    order: VecDeque<CacheKey>,
    capacity: usize,
    hits: u64,
    misses: u64,
    scratch: Frame,
    ghost: Frame,
}

impl Default for Compositor {
    fn default() -> Self {
        Compositor::new(DEFAULT_CAPACITY)
    }
}

impl Compositor {
    /// A compositor that keeps at most `capacity` frames.
    pub fn new(capacity: usize) -> Self {
        Compositor {
            cache: HashMap::new(),
            order: VecDeque::new(),
            capacity: capacity.max(1),
            hits: 0,
            misses: 0,
            scratch: Frame::new(0, 0),
            ghost: Frame::new(0, 0),
        }
    }

    /// Draw every visible plane of a frame into `out`. `scratch` holds one drawing's pixels at a
    /// time, so a caller can draw into two buffers without a second allocation.
    fn compose_planes(
        film: &Film,
        rasters: &dyn RasterStore,
        scene_id: SceneId,
        frame: u32,
        opts: &RenderOpts,
        scratch: &mut Frame,
        out: &mut Frame,
    ) -> Result<()> {
        let scene = film
            .scene(scene_id)
            .ok_or(PegbarError::NoSuchScene(scene_id))?;
        let out_size = out.size();
        for plane in &scene.planes {
            if !plane.visible || (plane.kind == PlaneKind::Reference && !opts.reference) {
                continue;
            }
            if opts.only_plane.is_some_and(|only| only != plane.id) {
                continue;
            }
            let Some(drawing_id) = plane.drawing_at(frame) else {
                continue;
            };
            let Some(drawing) = film.drawing(drawing_id) else {
                continue;
            };
            let mut transform = Track::plane_transform_for(film, scene, plane, frame, out_size)?;
            let offset = crate::track::drawing_offset(plane, drawing);
            if offset.x != 0.0 || offset.y != 0.0 {
                transform = Transform::translate(offset.x, offset.y).then(transform);
            }
            // Paint sits under the ink line, and the pencil line over both.
            for channel in [Channel::Paint, Channel::Ink, Channel::Pencil] {
                if !opts.channels.has(channel) {
                    continue;
                }
                let Some(raster) = rasters.raster(drawing_id, channel) else {
                    continue;
                };
                blit(raster, &transform, plane.opacity, plane.blend, scratch, out)?;
            }
        }
        Ok(())
    }

    fn compose(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scene_id: SceneId,
        frame: u32,
        opts: &RenderOpts,
        out: &mut Frame,
    ) -> Result<()> {
        let width = opts.width.max(1);
        let height = opts.height.max(1);
        out.width = width;
        out.height = height;
        out.rgba.clear();
        out.rgba.resize(width as usize * height as usize * 4, 0);
        if let Some(background) = opts.background {
            let px = background.premultiplied();
            for pixel in out.rgba.chunks_exact_mut(4) {
                pixel.copy_from_slice(&px);
            }
        }
        // The light table shows the sheets around this one through the paper, so the ghosts go
        // down first and the drawing being worked on goes on top.
        if let Some(onion) = opts.onion {
            let length = film.scene_len(scene_id);
            let ghost_opts = RenderOpts {
                onion: None,
                guides: false,
                pegbar: false,
                ..opts.clone()
            };
            let mut ghosts: Vec<(u32, Color)> = Vec::new();
            for k in 1..=u32::from(onion.before) {
                if let Some(f) = frame.checked_sub(k) {
                    ghosts.push((f, onion.previous));
                }
            }
            for k in 1..=u32::from(onion.after) {
                let f = frame + k;
                if f < length {
                    ghosts.push((f, onion.next));
                }
            }
            let span = u32::from(onion.before).max(u32::from(onion.after)).max(1) as f32 + 1.0;
            for (at, colour) in ghosts {
                let distance = frame.abs_diff(at) as f32;
                let opacity = onion.opacity * (1.0 - (distance - 1.0) / span).max(0.0);
                if opacity <= 0.0 {
                    continue;
                }
                self.ghost.width = width;
                self.ghost.height = height;
                self.ghost.rgba.clear();
                self.ghost
                    .rgba
                    .resize(width as usize * height as usize * 4, 0);
                Self::compose_planes(
                    film,
                    rasters,
                    scene_id,
                    at,
                    &ghost_opts,
                    &mut self.scratch,
                    &mut self.ghost,
                )?;
                tint(&mut self.ghost, colour);
                draw::composite(&self.ghost, opacity, Blend::Normal, out);
            }
        }

        Self::compose_planes(film, rasters, scene_id, frame, opts, &mut self.scratch, out)?;

        let scene = film
            .scene(scene_id)
            .ok_or(PegbarError::NoSuchScene(scene_id))?;
        if opts.guides {
            draw_guides(out, film, scene, frame);
        }
        if opts.pegbar {
            draw_pegbar(out, film, scene, frame);
        }
        Ok(())
    }

    fn insert(&mut self, key: CacheKey, frame: &Frame) {
        if self.cache.contains_key(&key) {
            return;
        }
        self.order.push_back(key);
        self.cache.insert(key, frame.clone());
        while self.order.len() > self.capacity {
            if let Some(oldest) = self.order.pop_front() {
                self.cache.remove(&oldest);
            }
        }
    }
}

/// What makes two renders of one frame different, for the cache key.
fn signature(opts: &RenderOpts) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |value: u64| {
        for byte in value.to_le_bytes() {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    mix(u64::from(
        opts.background
            .map_or(0, |c| u32::from_le_bytes([c.r, c.g, c.b, c.a])),
    ));
    mix(u64::from(opts.paper));
    mix(u64::from(opts.channels.pencil)
        | u64::from(opts.channels.ink) << 1
        | u64::from(opts.channels.paint) << 2);
    mix(u64::from(opts.reference));
    mix(u64::from(opts.guides));
    mix(u64::from(opts.pegbar));
    mix(opts.only_plane.map_or(u64::MAX, |p| p.0));
    mix(opts.onion.is_some() as u64);
    hash
}

impl pegbar_core::traits::Compositor for Compositor {
    fn render(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scene: SceneId,
        frame: u32,
        opts: &RenderOpts,
    ) -> Result<Frame> {
        let mut out = Frame::new(opts.width.max(1), opts.height.max(1));
        self.render_into(film, rasters, scene, frame, opts, &mut out)?;
        Ok(out)
    }

    fn render_into(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scene: SceneId,
        frame: u32,
        opts: &RenderOpts,
        out: &mut Frame,
    ) -> Result<()> {
        let length = film.scene_len(scene);
        if frame >= length {
            return Err(PegbarError::FrameOutOfRange {
                scene,
                frame,
                len: length,
            });
        }
        let key = CacheKey {
            scene,
            frame,
            width: opts.width.max(1),
            height: opts.height.max(1),
            signature: signature(opts),
        };
        if let Some(hit) = self.cache.get(&key) {
            self.hits += 1;
            out.width = hit.width;
            out.height = hit.height;
            out.rgba.clear();
            out.rgba.extend_from_slice(&hit.rgba);
            return Ok(());
        }
        self.misses += 1;
        self.compose(film, rasters, scene, frame, opts, out)?;
        self.insert(key, out);
        Ok(())
    }

    fn render_all(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scenes: Option<&[SceneId]>,
        opts: &RenderOpts,
        sink: &mut dyn FrameSink,
    ) -> Result<RenderReport> {
        let before = self.hits;
        let mut report = RenderReport::default();
        let mut index = 0u32;
        for scene in &film.scenes {
            if scenes.is_some_and(|wanted| !wanted.contains(&scene.id)) {
                continue;
            }
            for frame in 0..scene.length {
                let mut out = Frame::new(opts.width.max(1), opts.height.max(1));
                self.render_into(film, rasters, scene.id, frame, opts, &mut out)?;
                report.bytes += out.rgba.len() as u64;
                sink.frame(index, &out)?;
                index += 1;
            }
        }
        report.frames = index;
        report.cached = (self.hits - before) as u32;
        Ok(report)
    }

    fn invalidate(&mut self, what: &Invalidate) {
        match what {
            Invalidate::All => {
                self.cache.clear();
                self.order.clear();
            }
            Invalidate::Frame(scene, frame) => {
                self.cache
                    .retain(|key, _| !(key.scene == *scene && key.frame == *frame));
                self.order
                    .retain(|key| !(key.scene == *scene && key.frame == *frame));
            }
            Invalidate::Scene(scene) | Invalidate::Camera(scene) => {
                self.cache.retain(|key, _| key.scene != *scene);
                self.order.retain(|key| key.scene != *scene);
            }
            // A drawing's pixels changed: any frame might show it, so the whole cache goes. Wave 2
            // narrows this to the frames that actually show the drawing.
            Invalidate::Drawing(_) => {
                self.cache.clear();
                self.order.clear();
            }
        }
    }

    fn cache_stats(&self) -> CacheStats {
        CacheStats {
            frames: self.cache.len(),
            bytes: self.cache.values().map(|f| f.rgba.len()).sum(),
            hits: self.hits,
            misses: self.misses,
        }
    }
}

/// A compositor with the default capacity.
pub fn compositor() -> Compositor {
    Compositor::default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use paper::{Engine, Store};
    use pegbar_core::traits::{BrushEngine, Compositor as _};

    const SCENE: SceneId = SceneId(1);

    fn world() -> (Film, Store, Engine, Compositor) {
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(64, 64, 96.0), 8);
        film.settings.show_field = false;
        (film, Store::new(), Engine::new(), Compositor::new(8))
    }

    /// A drawing with a filled square of `size` at `at`.
    fn square(film: &mut Film, store: &mut Store, at: (i32, i32), size: u32) -> DrawingId {
        let id = film.next_drawing_id();
        film.drawings
            .push(Drawing::new(id, format!("A{}", id.0), film.field.size()));
        store
            .create(id, Channel::Pencil, film.field.size())
            .expect("create");
        let rect = Rect::new(at.0, at.1, size, size);
        let mut pixels = vec![0u8; rect.area() as usize * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[0, 0, 0, 255]);
        }
        store
            .canvas_mut(id, Channel::Pencil)
            .expect("canvas")
            .write_rect(rect, &pixels)
            .expect("write");
        id
    }

    fn alpha_at(frame: &Frame, x: u32, y: u32) -> u8 {
        frame.rgba[(y as usize * frame.width as usize + x as usize) * 4 + 3]
    }

    #[test]
    fn a_frame_shows_the_drawing_on_its_plane() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (10, 10), 8);
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        let opts = RenderOpts::export(64, 64);
        let frame = comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        assert_eq!(alpha_at(&frame, 12, 12), 255, "inside the square");
        assert_eq!(alpha_at(&frame, 2, 2), 0, "outside it");
    }

    #[test]
    fn an_empty_frame_is_blank_and_a_held_drawing_shows_on_every_frame() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (0, 0), 4);
        film.scenes[0].planes[0].splice(4, 4, Some(id));
        let opts = RenderOpts::export(64, 64);
        assert!(comp
            .render(&film, &store, SCENE, 0, &opts)
            .expect("render")
            .is_blank());
        let held = comp.render(&film, &store, SCENE, 5, &opts).expect("render");
        assert_eq!(alpha_at(&held, 1, 1), 255);
        assert!(
            comp.render(&film, &store, SCENE, 8, &opts).is_err(),
            "past the end"
        );
    }

    #[test]
    fn the_second_render_of_a_frame_comes_from_the_cache() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (0, 0), 4);
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        let opts = RenderOpts::export(64, 64);
        comp.render(&film, &store, SCENE, 0, &opts).expect("first");
        let before = comp.cache_stats();
        comp.render(&film, &store, SCENE, 0, &opts).expect("second");
        let after = comp.cache_stats();
        assert_eq!(after.hits, before.hits + 1);
        assert_eq!(after.misses, before.misses);
        comp.invalidate(&Invalidate::All);
        assert_eq!(comp.cache_stats().frames, 0);
    }

    #[test]
    fn the_camera_zooms_and_pans_the_frame() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (28, 28), 8);
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        let opts = RenderOpts::export(64, 64);
        let wide = comp.render(&film, &store, SCENE, 0, &opts).expect("wide");
        assert_eq!(alpha_at(&wide, 32, 32), 255);

        film.scenes[0].camera.keys[0].zoom = 4.0;
        comp.invalidate(&Invalidate::All);
        let close = comp.render(&film, &store, SCENE, 0, &opts).expect("close");
        // The square is four times bigger, so a pixel well outside it is now covered.
        assert_eq!(alpha_at(&close, 20, 32), 255);
    }

    #[test]
    fn a_far_plane_moves_less_than_a_near_one() {
        let (mut film, mut store, _engine, mut comp) = world();
        // Two squares on different rows, so each can be found on its own.
        let near = square(&mut film, &mut store, (28, 8), 4);
        let far = square(&mut film, &mut store, (28, 48), 4);
        film.scenes[0].planes[0].splice(0, 8, Some(near));
        let far_plane = {
            let mut sheet = sheet::Sheet::new();
            let (id, _) = sheet
                .add_plane(&mut film, SCENE, "Far".to_string(), Some(0))
                .expect("plane");
            id
        };
        film.scenes[0]
            .plane_mut(far_plane)
            .expect("plane")
            .splice(0, 8, Some(far));
        film.scenes[0].plane_mut(far_plane).expect("plane").depth = 4.0;
        // Pan the camera right by 16 pixels.
        film.scenes[0].camera.keys[0].x += 16.0;
        comp.invalidate(&Invalidate::All);

        let opts = RenderOpts::export(64, 64);
        let frame = comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        let first_x = |y: u32| (0..64).find(|x| alpha_at(&frame, *x, y) > 0);
        let near_x = first_x(10).expect("near plane visible");
        let far_x = first_x(50).expect("far plane visible");
        assert!(
            near_x + 8 <= far_x,
            "the near plane moved further: near at {near_x}, far at {far_x}"
        );
    }

    #[test]
    fn the_onion_skin_shows_tinted_ghosts_and_never_in_an_export() {
        let (mut film, mut store, _engine, mut comp) = world();
        // Two overlapping squares, so the test can tell a ghost under the drawing from one over it.
        let first = square(&mut film, &mut store, (20, 20), 8);
        let second = square(&mut film, &mut store, (24, 24), 8);
        film.scenes[0].planes[0].splice(0, 2, Some(first));
        film.scenes[0].planes[0].splice(2, 2, Some(second));
        film.scenes[0].planes[0].splice(4, 4, None);

        let mut opts = RenderOpts::editor(64, 64);
        // Overlays off: the title-safe guide passes through the pixels this test reads.
        opts.guides = false;
        opts.pegbar = false;
        opts.onion = Some(OnionSkin {
            before: 1,
            after: 0,
            opacity: 0.5,
            previous: Color::rgb(0, 0, 255),
            next: Color::rgb(255, 0, 0),
            all_planes: true,
        });
        let frame = comp.render(&film, &store, SCENE, 2, &opts).expect("render");
        // A pixel only the previous sheet covers: a blue ghost, fainter than a drawing.
        let ghost = alpha_at(&frame, 21, 21);
        assert!(ghost > 0 && ghost < 255, "ghost alpha {ghost}");
        let i = (21 * 64 + 21) * 4;
        assert!(
            frame.rgba[i + 2] > frame.rgba[i],
            "the ghost is tinted blue"
        );
        // A pixel both sheets cover: the one being worked on is on top, so it is black and opaque.
        let over = (26 * 64 + 26) * 4;
        assert_eq!(
            frame.rgba[over + 3],
            255,
            "the current drawing covers the ghost"
        );
        assert!(
            frame.rgba[over] < 40 && frame.rgba[over + 2] < 40,
            "the current drawing's own colour shows: {:?}",
            &frame.rgba[over..over + 4]
        );
        // A pixel only the current sheet covers.
        assert_eq!(alpha_at(&frame, 30, 30), 255);

        let export = comp
            .render(&film, &store, SCENE, 2, &RenderOpts::export(64, 64))
            .expect("export");
        assert_eq!(alpha_at(&export, 21, 21), 0, "no ghost in an export");
    }

    #[test]
    fn the_pegbar_and_guides_are_editor_only() {
        let (film, store, _engine, mut comp) = world();
        let opts = RenderOpts::editor(64, 64);
        let frame = comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        assert!(!frame.is_blank(), "the peg bar is drawn");
        let export = comp
            .render(&film, &store, SCENE, 0, &RenderOpts::export(64, 64))
            .expect("export");
        assert!(export.is_blank(), "an empty film exports as transparent");
    }

    #[test]
    fn render_all_walks_every_frame_in_order() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (0, 0), 4);
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        struct Collect(Vec<u32>);
        impl FrameSink for Collect {
            fn frame(&mut self, index: u32, frame: &Frame) -> Result<()> {
                assert_eq!(frame.width, 64);
                self.0.push(index);
                Ok(())
            }
        }
        let mut sink = Collect(Vec::new());
        let report = comp
            .render_all(&film, &store, None, &RenderOpts::export(64, 64), &mut sink)
            .expect("render all");
        assert_eq!(report.frames, 8);
        assert_eq!(sink.0, (0..8).collect::<Vec<_>>());
        assert!(report.bytes > 0);
    }

    #[test]
    fn a_plane_can_be_rendered_on_its_own() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (0, 0), 4);
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        let (other, _) = {
            let mut sheet = sheet::Sheet::new();
            sheet
                .add_plane(&mut film, SCENE, "Other".to_string(), None)
                .expect("plane")
        };
        let mut opts = RenderOpts::export(64, 64);
        opts.only_plane = Some(other);
        let frame = comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        assert!(frame.is_blank());
    }

    #[test]
    fn a_stroke_drawn_with_the_brush_engine_shows_up_in_the_frame() {
        let (mut film, mut store, mut engine, mut comp) = world();
        let id = film.next_drawing_id();
        film.drawings
            .push(Drawing::new(id, "A1".to_string(), film.field.size()));
        store
            .create(id, Channel::Pencil, film.field.size())
            .expect("create");
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        let stroke = engine
            .begin(
                &mut store,
                RasterTarget {
                    drawing: id,
                    channel: Channel::Pencil,
                },
                &Brush::pencil(BrushId(1)),
                Color::BLACK,
                &Sample::mouse(8.0, 32.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, stroke, &Sample::mouse(56.0, 32.0, 16.0))
            .expect("extend");
        engine.finish(&mut store, stroke).expect("finish");
        let frame = comp
            .render(&film, &store, SCENE, 0, &RenderOpts::export(64, 64))
            .expect("render");
        assert!(alpha_at(&frame, 32, 32) > 0, "the line is in the frame");
    }
}
