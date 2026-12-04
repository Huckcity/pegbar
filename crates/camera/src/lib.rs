//! Pegbar's rostrum camera: the multiplane compositor and the camera track.
//!
//! A frame is the scene's planes, back to front, each drawn through the camera. The camera's
//! translation is shared between planes by depth: a plane at depth 2 moves half as far across the
//! frame as a plane at depth 1, which is what a multiplane stand does. Zoom and rotation apply to
//! every plane equally, because the camera moves toward the glass rather than toward one plane.
//!
//! Rendering reads only the tiles a frame needs, keeps the tiles it read per drawing channel, and
//! keeps the sampled output of each tile per drawing channel and camera pose. A held drawing with
//! a held camera is therefore composited from cache on every frame, and a frame whose whole
//! exposure stack and pose repeat is served whole.

#![warn(missing_docs)]

use std::collections::{HashMap, VecDeque};

use pegbar_core::prelude::*;

mod cache;
mod draw;
mod track;

pub use track::Track;

use cache::{
    rendered_cache, ByteCache, RenderedKey, RenderedTile, TileCaches, TransformBits, TILE,
};
use draw::{build_rendered, composite_rect, composite_tile, draw_guides, draw_pegbar, tint_rect};

/// How many frames the compositor keeps.
const DEFAULT_CAPACITY: usize = 96;
/// How many bytes of finished frames the compositor keeps.
const DEFAULT_FRAME_BYTES: usize = 48 * 1024 * 1024;
/// How many bytes of sampled output tiles the compositor keeps.
const DEFAULT_RENDERED_BYTES: usize = 64 * 1024 * 1024;
/// How many bytes of source tiles the compositor keeps.
const DEFAULT_SOURCE_BYTES: usize = 24 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    scene: SceneId,
    width: u32,
    height: u32,
    signature: u64,
}

#[derive(Debug)]
struct CachedFrame {
    frame: Frame,
    /// The scene presentation the frame was rendered with: camera pose, guides and peg bar.
    scene_signature: u64,
    /// Every drawing the frame shows, ghosts included.
    drawings: Vec<DrawingId>,
    /// The scene's frames this image has been served for.
    uses: Vec<u32>,
}

/// Flattens a scene's planes through the camera into frames.
#[derive(Debug)]
pub struct Compositor {
    cache: HashMap<CacheKey, CachedFrame>,
    order: VecDeque<CacheKey>,
    capacity: usize,
    frame_bytes: usize,
    frame_budget: usize,
    hits: u64,
    misses: u64,
    /// A reusable whole-frame buffer for onion ghosts.
    ghost: Frame,
    tiles: TileCaches,
    rendered: ByteCache<RenderedKey, RenderedTile>,
    /// Scenes whose camera or guides changed; their frames are pruned against the new film the
    /// next time one of their frames is rendered.
    pending_camera: Vec<SceneId>,
}

impl Default for Compositor {
    fn default() -> Self {
        Compositor::new(DEFAULT_CAPACITY)
    }
}

impl Compositor {
    /// A compositor that keeps at most `capacity` frames.
    pub fn new(capacity: usize) -> Self {
        Compositor::with_budgets(
            capacity,
            DEFAULT_FRAME_BYTES,
            DEFAULT_RENDERED_BYTES,
            DEFAULT_SOURCE_BYTES,
        )
    }

    /// A compositor with explicit frame, sampled-tile and source-tile byte budgets.
    pub fn with_budgets(
        capacity: usize,
        frame_bytes: usize,
        rendered_bytes: usize,
        source_bytes: usize,
    ) -> Self {
        Compositor {
            cache: HashMap::new(),
            order: VecDeque::new(),
            capacity: capacity.max(1),
            frame_bytes: 0,
            frame_budget: frame_bytes.max(1),
            hits: 0,
            misses: 0,
            ghost: Frame::new(0, 0),
            tiles: TileCaches::new(source_bytes.max(1)),
            rendered: rendered_cache(rendered_bytes.max(1)),
            pending_camera: Vec::new(),
        }
    }

    fn compose(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scene_id: SceneId,
        frame: u32,
        opts: &RenderOpts,
        out: &mut Frame,
    ) -> Result<Vec<DrawingId>> {
        let width = opts.width.max(1);
        let height = opts.height.max(1);
        resize_frame(out, width, height);
        if let Some(background) = opts.background {
            fill_frame(out, background.premultiplied());
        }
        let mut drawings = Vec::new();
        // The light table shows the sheets around this one through the paper, so the ghosts go
        // down first and the drawing being worked on goes on top.
        if let Some(onion) = opts.onion {
            let length = film.scene_len(scene_id);
            let only_plane = opts
                .only_plane
                .or_else(|| (!onion.all_planes).then_some(film.settings.active_plane));
            let ghost_opts = RenderOpts {
                onion: None,
                guides: false,
                pegbar: false,
                only_plane,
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
                resize_frame(&mut self.ghost, width, height);
                let (ghost_drawings, bounds) = compose_planes(
                    &mut self.tiles,
                    &mut self.rendered,
                    film,
                    rasters,
                    scene_id,
                    at,
                    frame,
                    &ghost_opts,
                    &mut self.ghost,
                )?;
                drawings.extend(ghost_drawings);
                if let Some(bounds) = bounds {
                    tint_rect(&mut self.ghost, bounds, colour);
                    composite_rect(&self.ghost, bounds, opacity, Blend::Normal, out);
                }
            }
        }
        let (current, _) = compose_planes(
            &mut self.tiles,
            &mut self.rendered,
            film,
            rasters,
            scene_id,
            frame,
            frame,
            opts,
            out,
        )?;
        drawings.extend(current);
        drawings.sort_unstable();
        drawings.dedup();

        let scene = film
            .scene(scene_id)
            .ok_or(PegbarError::NoSuchScene(scene_id))?;
        if opts.guides {
            draw_guides(out, film, scene, frame);
        }
        if opts.pegbar {
            draw_pegbar(out, film, scene, frame);
        }
        Ok(drawings)
    }

    fn insert_frame(&mut self, key: CacheKey, cached: CachedFrame) {
        if let Some(old) = self.cache.remove(&key) {
            self.frame_bytes = self.frame_bytes.saturating_sub(old.frame.rgba.len());
            if let Some(at) = self.order.iter().position(|k| *k == key) {
                self.order.remove(at);
            }
        }
        self.frame_bytes += cached.frame.rgba.len();
        self.order.push_back(key);
        self.cache.insert(key, cached);
        while self.cache.len() > self.capacity || self.frame_bytes > self.frame_budget {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            if let Some(old) = self.cache.remove(&oldest) {
                self.frame_bytes = self.frame_bytes.saturating_sub(old.frame.rgba.len());
            }
        }
    }

    #[cfg(test)]
    fn source_reads(&self) -> usize {
        self.tiles.reads()
    }

    #[cfg(test)]
    fn rendered_tiles(&self) -> usize {
        self.rendered.len()
    }

    fn touch(&mut self, key: &CacheKey) {
        if let Some(at) = self.order.iter().position(|k| k == key) {
            if let Some(k) = self.order.remove(at) {
                self.order.push_back(k);
            }
        }
    }

    fn remove_frame(&mut self, key: &CacheKey) {
        if let Some(old) = self.cache.remove(key) {
            self.frame_bytes = self.frame_bytes.saturating_sub(old.frame.rgba.len());
        }
        self.order.retain(|k| k != key);
    }

    /// Drop the cached frames whose camera pose or guides no longer match `film`. This is the
    /// precise half of `Invalidate::Camera`: the invalidation arrives before the compositor can
    /// see the edited film, so it is applied the next time a frame of the scene is rendered.
    fn prune_camera(&mut self, film: &Film) {
        if self.pending_camera.is_empty() {
            return;
        }
        let pending = std::mem::take(&mut self.pending_camera);
        for scene_id in pending {
            let scene = film.scene(scene_id);
            let keys: Vec<CacheKey> = self
                .cache
                .keys()
                .copied()
                .filter(|key| key.scene == scene_id)
                .collect();
            for key in keys {
                let Some(entry) = self.cache.get_mut(&key) else {
                    continue;
                };
                if let Some(scene) = scene {
                    entry.uses.retain(|frame| {
                        scene_signature(film, scene, *frame) == entry.scene_signature
                    });
                } else {
                    entry.uses.clear();
                }
                if entry.uses.is_empty() {
                    self.remove_frame(&key);
                }
            }
        }
    }
}

fn resize_frame(frame: &mut Frame, width: u32, height: u32) {
    frame.width = width;
    frame.height = height;
    let bytes = width as usize * height as usize * 4;
    if frame.rgba.len() != bytes {
        frame.rgba.clear();
        frame.rgba.resize(bytes, 0);
    } else {
        frame.rgba.fill(0);
    }
}

fn fill_frame(frame: &mut Frame, pixel: [u8; 4]) {
    for chunk in frame.rgba.chunks_exact_mut(4) {
        chunk.copy_from_slice(&pixel);
    }
}

/// Draw every visible plane of a frame into `out`, returning the drawings shown and the rectangle
/// that received any pixels.
#[allow(clippy::too_many_arguments)]
fn compose_planes(
    tiles: &mut TileCaches,
    rendered: &mut ByteCache<RenderedKey, RenderedTile>,
    film: &Film,
    rasters: &dyn RasterStore,
    scene_id: SceneId,
    frame: u32,
    pose_frame: u32,
    opts: &RenderOpts,
    out: &mut Frame,
) -> Result<(Vec<DrawingId>, Option<Rect>)> {
    let scene = film
        .scene(scene_id)
        .ok_or(PegbarError::NoSuchScene(scene_id))?;
    let out_size = out.size();
    // The sheets are stacked under one camera, so a ghost is seen through the pose of the frame
    // being worked on, not through the pose of its own frame.
    let pose = scene.camera.pose_at(pose_frame);
    let mut drawings = Vec::new();
    let mut bounds: Option<Rect> = None;
    for plane in &scene.planes {
        if !plane.visible
            || plane.opacity <= 0.0
            || (plane.kind == PlaneKind::Reference && !opts.reference)
        {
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
        // The plane shows this drawing whether or not a requested channel has pixels yet, so a
        // stroke that creates the channel will invalidate the frame.
        drawings.push(drawing_id);
        let mut transform = Track::transform_at_depth_with_pose(film, pose, plane.depth, out_size);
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
            if let Some(rect) = blit_channel(
                tiles,
                rendered,
                scene_id,
                drawing_id,
                channel,
                raster,
                &transform,
                out,
                plane.opacity,
                plane.blend,
            )? {
                bounds = Some(match bounds {
                    None => rect,
                    Some(b) => b.union(rect),
                });
            }
        }
    }
    Ok((drawings, bounds))
}

/// Sample one drawing channel through the camera, tile by tile, compositing each cached output
/// tile over `out`. Returns the rectangle that received pixels.
#[allow(clippy::too_many_arguments)]
fn blit_channel(
    tiles: &mut TileCaches,
    rendered: &mut ByteCache<RenderedKey, RenderedTile>,
    scene: SceneId,
    drawing: DrawingId,
    channel: Channel,
    raster: &dyn Raster,
    transform: &Transform,
    out: &mut Frame,
    opacity: f32,
    blend: Blend,
) -> Result<Option<Rect>> {
    if opacity <= 0.0 {
        return Ok(None);
    }
    let source_size = raster.size();
    if source_size.w == 0 || source_size.h == 0 {
        return Ok(None);
    }
    let Some(inverse) = transform.invert() else {
        return Ok(None);
    };
    let Some(source_rect) = visible_source_rect(inverse, out.size(), source_size) else {
        return Ok(None);
    };
    let tx0 = source_rect.x as u32 / TILE;
    let ty0 = source_rect.y as u32 / TILE;
    let tx1 = (source_rect.right() as u32 - 1) / TILE;
    let ty1 = (source_rect.bottom() as u32 - 1) / TILE;
    let key_bits = TransformBits::from(*transform);
    let mut bounds: Option<Rect> = None;
    for ty in ty0..=ty1 {
        for tx in tx0..=tx1 {
            if !tiles.ensure(raster, drawing, channel, tx, ty)? {
                continue;
            }
            let key = RenderedKey {
                scene,
                drawing,
                channel,
                tx,
                ty,
                transform: key_bits,
                width: out.width,
                height: out.height,
                source_width: source_size.w,
                source_height: source_size.h,
            };
            if !rendered.contains_key(&key) {
                let tile = tiles
                    .source(drawing, channel, tx, ty)
                    .and_then(|source| build_rendered(source, *transform, out.size()))
                    .unwrap_or_else(RenderedTile::empty);
                rendered.insert(key, tile);
            }
            if let Some(tile) = rendered.get(&key) {
                if tile.w == 0 || tile.h == 0 {
                    continue;
                }
                composite_tile(out, tile, opacity, blend);
                let rect = tile.rect();
                bounds = Some(match bounds {
                    None => rect,
                    Some(b) => b.union(rect),
                });
            }
        }
    }
    Ok(bounds)
}

/// The part of a drawing that can reach the output, in drawing pixels, including a two-pixel
/// margin so bilinear taps at the edge are available.
fn visible_source_rect(inverse: Transform, out: Size, source: Size) -> Option<Rect> {
    let corners = [
        Point::new(0.0, 0.0),
        Point::new(out.w as f32, 0.0),
        Point::new(0.0, out.h as f32),
        Point::new(out.w as f32, out.h as f32),
    ]
    .map(|p| inverse.apply(p));
    let min_x = corners.iter().map(|p| p.x).fold(f32::MAX, f32::min);
    let max_x = corners.iter().map(|p| p.x).fold(f32::MIN, f32::max);
    let min_y = corners.iter().map(|p| p.y).fold(f32::MAX, f32::min);
    let max_y = corners.iter().map(|p| p.y).fold(f32::MIN, f32::max);
    let x0 = (min_x.floor() - 2.0).max(0.0) as i64;
    let y0 = (min_y.floor() - 2.0).max(0.0) as i64;
    let x1 = (max_x.ceil() + 2.0).min(source.w as f32) as i64;
    let y1 = (max_y.ceil() + 2.0).min(source.h as f32) as i64;
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    Some(Rect::new(
        x0 as i32,
        y0 as i32,
        (x1 - x0) as u32,
        (y1 - y0) as u32,
    ))
}

/// What makes two renders of one frame different, for the cache key.
fn opts_signature(opts: &RenderOpts) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |value: u64| {
        for byte in value.to_le_bytes() {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    mix(match opts.background {
        None => u64::MAX,
        Some(c) => u64::from(u32::from_le_bytes([c.r, c.g, c.b, c.a])),
    });
    mix(u64::from(opts.paper));
    mix(u64::from(opts.channels.pencil)
        | u64::from(opts.channels.ink) << 1
        | u64::from(opts.channels.paint) << 2);
    mix(u64::from(opts.reference));
    mix(u64::from(opts.guides));
    mix(u64::from(opts.pegbar));
    mix(opts.only_plane.map_or(u64::MAX, |p| p.0));
    match opts.onion {
        None => mix(0),
        Some(onion) => {
            mix(1);
            mix(u64::from(onion.before));
            mix(u64::from(onion.after));
            mix(u64::from(onion.opacity.to_bits()));
            mix(u64::from(u32::from_le_bytes([
                onion.previous.r,
                onion.previous.g,
                onion.previous.b,
                onion.previous.a,
            ])));
            mix(u64::from(u32::from_le_bytes([
                onion.next.r,
                onion.next.g,
                onion.next.b,
                onion.next.a,
            ])));
            mix(u64::from(onion.all_planes));
        }
    }
    hash
}

/// Everything outside the planes that changes a frame: the camera pose at this frame, the guide
/// settings and the peg bar.
fn scene_signature(film: &Film, scene: &Scene, frame: u32) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |value: u64| {
        for byte in value.to_le_bytes() {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    let pose = scene.camera.pose_at(frame);
    mix(u64::from(pose.x.to_bits()));
    mix(u64::from(pose.y.to_bits()));
    mix(u64::from(pose.zoom.to_bits()));
    mix(u64::from(pose.rotation.to_bits()));
    mix(u64::from(scene.camera.guide_fields));
    mix(u64::from(scene.camera.safe_action.to_bits()));
    mix(u64::from(scene.camera.safe_title.to_bits()));
    mix(u64::from(scene.camera.show_guides));
    mix(u64::from(film.field.w));
    mix(u64::from(film.field.h));
    mix(u64::from(film.pegbar.visible));
    mix(u64::from(film.pegbar.center.x.to_bits()));
    mix(u64::from(film.pegbar.center.y.to_bits()));
    mix(u64::from(film.pegbar.peg_spacing.to_bits()));
    mix(u64::from(film.pegbar.hole_radius.to_bits()));
    hash
}

fn blend_code(blend: Blend) -> u64 {
    match blend {
        Blend::Normal => 0,
        Blend::Multiply => 1,
        Blend::Screen => 2,
        Blend::Overlay => 3,
    }
}

/// A hash of everything a frame shows: the exposure stack, each plane's transform and blend, and
/// the presentation around it. Frames that hash the same render to the same pixels, which is what
/// lets a drawing held on twos come from the cache on its second sheet.
fn plan_signature(film: &Film, scene: &Scene, frame: u32, opts: &RenderOpts) -> u64 {
    let mut hash = scene_signature(film, scene, frame);
    let mut mix = |value: u64| {
        for byte in value.to_le_bytes() {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    mix(opts_signature(opts));
    mix(scene.id.0);
    // The ghosts around a frame are part of the frame, and they move with it.
    if opts.onion.is_some() {
        mix(u64::from(frame));
    }
    for plane in &scene.planes {
        if !plane.visible
            || plane.opacity <= 0.0
            || (plane.kind == PlaneKind::Reference && !opts.reference)
        {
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
        mix(plane.id.0);
        mix(drawing_id.0);
        mix(u64::from(plane.depth.to_bits()));
        mix(u64::from(plane.opacity.to_bits()));
        mix(blend_code(plane.blend));
        mix(u64::from(plane.offset.x.to_bits()));
        mix(u64::from(plane.offset.y.to_bits()));
        mix(u64::from(drawing.peg_offset.x.to_bits()));
        mix(u64::from(drawing.peg_offset.y.to_bits()));
    }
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
        self.prune_camera(film);
        let scene_ref = film.scene(scene).ok_or(PegbarError::NoSuchScene(scene))?;
        let width = opts.width.max(1);
        let height = opts.height.max(1);
        let key = CacheKey {
            scene,
            width,
            height,
            signature: plan_signature(film, scene_ref, frame, opts),
        };
        if self.cache.contains_key(&key) {
            self.touch(&key);
            self.hits += 1;
            let hit = self.cache.get_mut(&key).expect("checked above");
            if !hit.uses.contains(&frame) {
                hit.uses.push(frame);
            }
            out.width = hit.frame.width;
            out.height = hit.frame.height;
            out.rgba.clear();
            out.rgba.extend_from_slice(&hit.frame.rgba);
            return Ok(());
        }
        self.misses += 1;
        let drawings = self.compose(film, rasters, scene, frame, opts, out)?;
        let scene_signature = scene_signature(film, scene_ref, frame);
        self.insert_frame(
            key,
            CachedFrame {
                frame: out.clone(),
                scene_signature,
                drawings,
                uses: vec![frame],
            },
        );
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
        let mut out = Frame::new(opts.width.max(1), opts.height.max(1));
        for scene in &film.scenes {
            if scenes.is_some_and(|wanted| !wanted.contains(&scene.id)) {
                continue;
            }
            for frame in 0..scene.length {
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
                self.frame_bytes = 0;
                self.tiles.clear();
                self.rendered.clear();
                self.pending_camera.clear();
            }
            Invalidate::Frame(scene, frame) => {
                let keys: Vec<CacheKey> = self
                    .cache
                    .iter()
                    .filter(|(key, entry)| key.scene == *scene && entry.uses.contains(frame))
                    .map(|(key, _)| *key)
                    .collect();
                for key in keys {
                    self.remove_frame(&key);
                }
            }
            Invalidate::Scene(scene) => {
                let keys: Vec<CacheKey> = self
                    .cache
                    .keys()
                    .copied()
                    .filter(|key| key.scene == *scene)
                    .collect();
                for key in keys {
                    self.remove_frame(&key);
                }
                self.rendered.remove_where(|key, _| key.scene != *scene);
                self.pending_camera.retain(|id| id != scene);
            }
            // The camera edit is already in the film by the time this arrives; the compositor
            // cannot see the new track here, so the cached frames are checked against it on the
            // next render of the scene. Their sampled tiles are pose-specific and safe to drop.
            Invalidate::Camera(scene) => {
                self.rendered.remove_where(|key, _| key.scene != *scene);
                if !self.pending_camera.contains(scene) {
                    self.pending_camera.push(*scene);
                }
            }
            Invalidate::Drawing(drawing) => {
                let keys: Vec<CacheKey> = self
                    .cache
                    .iter()
                    .filter(|(_, entry)| entry.drawings.contains(drawing))
                    .map(|(key, _)| *key)
                    .collect();
                for key in keys {
                    self.remove_frame(&key);
                }
                self.tiles.remove_drawing(*drawing);
                self.rendered.remove_where(|key, _| key.drawing != *drawing);
            }
        }
    }

    fn cache_stats(&self) -> CacheStats {
        CacheStats {
            frames: self.cache.len(),
            bytes: self.frame_bytes + self.tiles.bytes() + self.rendered.bytes(),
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

    fn add_plane(film: &mut Film, name: &str, kind: PlaneKind) -> PlaneId {
        let scene = &mut film.scenes[0];
        let id = PlaneId(scene.planes.iter().map(|p| p.id.0).max().unwrap_or(0) + 1);
        scene.planes.push(Plane::new(id, name, kind, scene.length));
        id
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
    fn the_frame_cache_is_bounded_by_its_count() {
        let (mut film, mut store, _engine, _comp) = world();
        // Eight frames, each with a different drawing, so none shares a cache entry.
        for frame in 0..8u32 {
            let id = square(&mut film, &mut store, ((frame * 4) as i32, 0), 4);
            film.scenes[0].planes[0].splice(frame, 1, Some(id));
        }
        let mut comp =
            Compositor::with_budgets(3, 4 * 1024 * 1024, 4 * 1024 * 1024, 4 * 1024 * 1024);
        let opts = RenderOpts::export(64, 64);
        for frame in 0..8 {
            comp.render(&film, &store, SCENE, frame, &opts)
                .expect("render");
            assert!(
                comp.cache_stats().frames <= 3,
                "the frame count bound holds at frame {frame}"
            );
        }
        assert_eq!(comp.cache_stats().frames, 3);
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
    fn a_held_exposure_is_rendered_once_and_served_for_every_sheet() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (0, 0), 4);
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        let opts = RenderOpts::export(64, 64);
        for frame in 0..8 {
            comp.render(&film, &store, SCENE, frame, &opts)
                .expect("render");
        }
        let stats = comp.cache_stats();
        assert_eq!(stats.misses, 1, "eight identical sheets render once");
        assert_eq!(stats.frames, 1);
    }

    #[test]
    fn invalidating_a_drawing_keeps_frames_that_do_not_show_it() {
        let (mut film, mut store, _engine, mut comp) = world();
        let first = square(&mut film, &mut store, (0, 0), 4);
        let second = square(&mut film, &mut store, (10, 10), 4);
        film.scenes[0].planes[0].splice(0, 4, Some(first));
        film.scenes[0].planes[0].splice(4, 4, Some(second));
        let opts = RenderOpts::export(64, 64);
        for frame in 0..8 {
            comp.render(&film, &store, SCENE, frame, &opts)
                .expect("render");
        }
        assert_eq!(comp.cache_stats().frames, 2);
        comp.invalidate(&Invalidate::Drawing(first));
        assert_eq!(
            comp.cache_stats().frames,
            1,
            "only the frame showing the changed drawing is dropped"
        );
        let before = comp.cache_stats();
        comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        assert_eq!(comp.cache_stats().misses, before.misses + 1);
        comp.render(&film, &store, SCENE, 4, &opts).expect("render");
        assert_eq!(
            comp.cache_stats().hits,
            before.hits + 1,
            "a frame without the drawing still hits"
        );
    }

    #[test]
    fn a_stroke_on_one_drawing_does_not_drop_frames_that_do_not_show_it() {
        let (mut film, mut store, mut engine, mut comp) = world();
        let first = square(&mut film, &mut store, (0, 0), 4);
        let second = square(&mut film, &mut store, (10, 10), 4);
        film.scenes[0].planes[0].splice(0, 4, Some(first));
        film.scenes[0].planes[0].splice(4, 4, Some(second));
        let opts = RenderOpts::export(64, 64);
        for frame in 0..8 {
            comp.render(&film, &store, SCENE, frame, &opts)
                .expect("render");
        }
        let stroke = engine
            .begin(
                &mut store,
                RasterTarget {
                    drawing: first,
                    channel: Channel::Pencil,
                },
                &Brush::pencil(BrushId(1)),
                Color::BLACK,
                &Sample::mouse(8.0, 8.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, stroke, &Sample::mouse(20.0, 8.0, 16.0))
            .expect("extend");
        let op = engine.finish(&mut store, stroke).expect("finish");
        let invalidation = op.invalidation().expect("a stroke invalidates pixels");
        assert_eq!(invalidation, Invalidate::Drawing(first));
        comp.invalidate(&invalidation);
        assert_eq!(comp.cache_stats().frames, 1);
        let before = comp.cache_stats();
        comp.render(&film, &store, SCENE, 3, &opts).expect("render");
        assert_eq!(comp.cache_stats().misses, before.misses + 1);
        comp.render(&film, &store, SCENE, 5, &opts).expect("render");
        assert_eq!(comp.cache_stats().hits, before.hits + 1);
    }

    #[test]
    fn camera_invalidation_keeps_frames_whose_pose_did_not_change() {
        let (mut film, mut store, _engine, mut comp) = world();
        let first = square(&mut film, &mut store, (0, 0), 4);
        let second = square(&mut film, &mut store, (10, 10), 4);
        film.scenes[0].planes[0].splice(0, 4, Some(first));
        film.scenes[0].planes[0].splice(4, 4, Some(second));
        let field = film.field;
        let mut track = Track::new();
        track
            .set_key(&mut film, SCENE, CameraKey::home(4, field))
            .expect("key");
        track
            .set_key(&mut film, SCENE, CameraKey::home(7, field))
            .expect("key");
        let opts = RenderOpts::export(64, 64);
        for frame in 0..8 {
            comp.render(&film, &store, SCENE, frame, &opts)
                .expect("render");
        }
        comp.invalidate(&Invalidate::Camera(SCENE));
        // Frame 0 is the first key and did not move; it must still come from the cache.
        let before = comp.cache_stats();
        comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        assert_eq!(comp.cache_stats().hits, before.hits + 1);
        // Frame 4 is also on an untouched key.
        let before = comp.cache_stats();
        comp.render(&film, &store, SCENE, 4, &opts).expect("render");
        assert_eq!(comp.cache_stats().hits, before.hits + 1);
        // Frame 5 interpolates towards the edited key and must be rendered again.
        track
            .set_key(
                &mut film,
                SCENE,
                CameraKey {
                    zoom: 4.0,
                    ..CameraKey::home(7, field)
                },
            )
            .expect("key");
        comp.invalidate(&Invalidate::Camera(SCENE));
        let before = comp.cache_stats();
        comp.render(&film, &store, SCENE, 5, &opts).expect("render");
        assert_eq!(comp.cache_stats().misses, before.misses + 1);
    }

    #[test]
    fn scene_invalidation_keeps_other_scenes() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (0, 0), 4);
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        let second = Scene::new(SceneId(2), "Scene 2", 4, film.field);
        let second_id = second.planes[0].id;
        film.scenes.push(second);
        film.scenes[1].planes[0].splice(0, 4, Some(id));
        let opts = RenderOpts::export(64, 64);
        comp.render(&film, &store, SCENE, 0, &opts).expect("one");
        comp.render(&film, &store, SceneId(2), 0, &opts)
            .expect("two");
        assert_eq!(comp.cache_stats().frames, 2);
        comp.invalidate(&Invalidate::Scene(SCENE));
        assert_eq!(comp.cache_stats().frames, 1);
        let before = comp.cache_stats();
        comp.render(&film, &store, SceneId(2), 0, &opts)
            .expect("two");
        assert_eq!(comp.cache_stats().hits, before.hits + 1);
        assert!(film
            .scene(SceneId(2))
            .expect("scene")
            .plane(second_id)
            .is_some());
    }

    #[test]
    fn invisible_empty_opacity_and_reference_planes_are_skipped() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (0, 0), 4);
        let reference = add_plane(&mut film, "Ref", PlaneKind::Reference);
        let hidden = add_plane(&mut film, "Hidden", PlaneKind::Character);
        let clear = add_plane(&mut film, "Clear", PlaneKind::Character);
        for plane in &mut film.scenes[0].planes {
            plane.splice(0, 8, Some(id));
        }
        film.scenes[0].plane_mut(reference).expect("plane").visible = true;
        film.scenes[0].plane_mut(hidden).expect("plane").visible = false;
        film.scenes[0].plane_mut(clear).expect("plane").opacity = 0.0;
        film.scenes[0].planes[0].splice(0, 8, None);
        let opts = RenderOpts::export(64, 64);
        let frame = comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        assert!(frame.is_blank());
        let mut with_reference = opts.clone();
        with_reference.reference = true;
        let frame = comp
            .render(&film, &store, SCENE, 0, &with_reference)
            .expect("render");
        assert_eq!(alpha_at(&frame, 1, 1), 255, "the reference plane shows");
    }

    #[test]
    fn only_the_tiles_the_camera_can_see_are_read() {
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(256, 256, 96.0), 1);
        let mut store = Store::new();
        let id = film.next_drawing_id();
        film.drawings
            .push(Drawing::new(id, "A1", Size::new(256, 256)));
        store
            .create(id, Channel::Pencil, Size::new(256, 256))
            .expect("create");
        let mut pixels = vec![0u8; 8 * 8 * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[0, 0, 0, 255]);
        }
        store
            .canvas_mut(id, Channel::Pencil)
            .expect("canvas")
            .write_rect(Rect::new(0, 0, 8, 8), &pixels)
            .expect("write");
        film.scenes[0].planes[0].splice(0, 1, Some(id));
        let opts = RenderOpts::export(64, 64);
        let mut comp = Compositor::new(8);
        film.scenes[0].camera.keys[0].zoom = 4.0;
        let frame = comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        assert!(frame.is_blank(), "the square is outside the zoomed view");
        assert_eq!(
            comp.source_reads(),
            4,
            "a 64x64 view of a 256x256 drawing reads a two-by-two tile patch"
        );
        film.scenes[0].camera.keys[0].zoom = 1.0;
        comp.invalidate(&Invalidate::All);
        let frame = comp.render(&film, &store, SCENE, 0, &opts).expect("render");
        assert_eq!(alpha_at(&frame, 1, 1), 255);
        assert_eq!(comp.source_reads(), 16, "the whole drawing is visible");
    }

    #[test]
    fn a_held_drawing_is_not_read_or_sampled_again_when_another_plane_animates() {
        let (mut film, mut store, _engine, mut comp) = world();
        let held = square(&mut film, &mut store, (0, 0), 8);
        let moving_a = square(&mut film, &mut store, (20, 20), 8);
        let moving_b = square(&mut film, &mut store, (30, 30), 8);
        let moving = add_plane(&mut film, "Moving", PlaneKind::Character);
        film.scenes[0].planes[0].splice(0, 8, Some(held));
        film.scenes[0]
            .plane_mut(moving)
            .expect("plane")
            .splice(0, 4, Some(moving_a));
        film.scenes[0]
            .plane_mut(moving)
            .expect("plane")
            .splice(4, 4, Some(moving_b));
        let opts = RenderOpts::export(64, 64);
        comp.render(&film, &store, SCENE, 0, &opts).expect("first");
        let reads = comp.source_reads();
        let tiles = comp.rendered_tiles();
        comp.render(&film, &store, SCENE, 4, &opts).expect("second");
        assert_eq!(
            comp.source_reads(),
            reads + 1,
            "only the changed drawing's tile is read"
        );
        assert_eq!(
            comp.rendered_tiles(),
            tiles + 1,
            "only the changed drawing's output tile is sampled"
        );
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
                .add_plane(
                    &mut film,
                    SCENE,
                    "Far".to_string(),
                    PlaneKind::Background,
                    Some(0),
                )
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
    fn a_ghost_is_drawn_through_the_camera_of_the_frame_being_worked_on() {
        let (mut film, mut store, _engine, mut comp) = world();
        // Two different sheets, so the test can tell the ghost from the drawing being worked on.
        let first = square(&mut film, &mut store, (20, 20), 8);
        let second = square(&mut film, &mut store, (44, 44), 8);
        film.scenes[0].planes[0].splice(0, 1, Some(first));
        film.scenes[0].planes[0].splice(1, 1, Some(second));

        // The camera is at home on frame 0 and zoomed out to half on frame 1.
        let home = film.scenes[0].camera.keys[0];
        film.scenes[0].camera.keys.push(CameraKey {
            frame: 1,
            zoom: 0.5,
            ..home
        });

        let mut opts = RenderOpts::editor(64, 64);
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
        let frame = comp.render(&film, &store, SCENE, 1, &opts).expect("render");
        // The ghost of frame 0 sits where the working frame's camera puts it: half size, towards
        // the centre of the field.
        assert!(
            alpha_at(&frame, 29, 29) > 0,
            "the ghost is drawn through the working frame's camera"
        );
        assert_eq!(
            alpha_at(&frame, 21, 21),
            0,
            "and not through the camera of its own frame"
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
    fn the_onion_skin_can_show_only_the_plane_being_worked_on() {
        let (mut film, mut store, _engine, mut comp) = world();
        let previous = square(&mut film, &mut store, (10, 10), 8);
        film.scenes[0].planes[0].splice(0, 1, Some(previous));
        film.scenes[0].planes[0].splice(1, 7, None);
        let active = add_plane(&mut film, "Active", PlaneKind::Character);
        film.settings.active_plane = active;
        let mut opts = RenderOpts::editor(64, 64);
        opts.guides = false;
        opts.pegbar = false;
        opts.onion = Some(OnionSkin {
            before: 1,
            after: 0,
            opacity: 1.0,
            previous: Color::rgb(0, 0, 255),
            next: Color::rgb(255, 0, 0),
            all_planes: false,
        });
        let frame = comp.render(&film, &store, SCENE, 1, &opts).expect("render");
        assert!(
            frame.is_blank(),
            "no ghost from a plane not being worked on"
        );
        opts.onion.as_mut().expect("onion").all_planes = true;
        let frame = comp.render(&film, &store, SCENE, 1, &opts).expect("render");
        assert_eq!(alpha_at(&frame, 11, 11), 255, "the ghost reappears");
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
        assert_eq!(
            report.cached, 7,
            "the held drawing is served from the cache"
        );
    }

    #[test]
    fn a_plane_can_be_rendered_on_its_own() {
        let (mut film, mut store, _engine, mut comp) = world();
        let id = square(&mut film, &mut store, (0, 0), 4);
        film.scenes[0].planes[0].splice(0, 8, Some(id));
        let (other, _) = {
            let mut sheet = sheet::Sheet::new();
            sheet
                .add_plane(
                    &mut film,
                    SCENE,
                    "Other".to_string(),
                    PlaneKind::Character,
                    None,
                )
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

    /// An opaque drawing covering the whole field, on the scene's first plane.
    fn full_field(film: &mut Film, store: &mut Store, frames: u32) -> DrawingId {
        let size = film.field.size();
        let id = film.next_drawing_id();
        film.drawings.push(Drawing::new(id, "BG", size));
        store.create(id, Channel::Paint, size).expect("create");
        let mut pixels = vec![0u8; size.area() as usize * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[52, 68, 86, 255]);
        }
        store
            .canvas_mut(id, Channel::Paint)
            .expect("canvas")
            .write_rect(Rect::new(0, 0, size.w, size.h), &pixels)
            .expect("write");
        film.scenes[0].planes[0].splice(0, frames, Some(id));
        id
    }

    /// Every output pixel whose centre lands inside the drawing must be opaque. Returns the
    /// holes as (x, y, alpha).
    fn holes(film: &Film, frame_index: u32, frame: &Frame, depth: f32) -> Vec<(u32, u32, u8)> {
        let scene = &film.scenes[0];
        let pose = scene.camera.pose_at(frame_index);
        let t = Track::transform_at_depth_with_pose(film, pose, depth, frame.size());
        let inv = t.invert().expect("invertible");
        let (a, b, c, d, tx, ty) = (
            f64::from(inv.a),
            f64::from(inv.b),
            f64::from(inv.c),
            f64::from(inv.d),
            f64::from(inv.tx),
            f64::from(inv.ty),
        );
        let (w, h) = (f64::from(film.field.w), f64::from(film.field.h));
        let mut out = Vec::new();
        for y in 0..frame.height {
            for x in 0..frame.width {
                let px = f64::from(x) + 0.5;
                let py = f64::from(y) + 0.5;
                let sx = a * px + c * py + tx;
                let sy = b * px + d * py + ty;
                let margin = 0.01;
                if sx < margin || sx > w - margin || sy < margin || sy > h - margin {
                    continue;
                }
                let alpha = alpha_at(frame, x, y);
                if alpha != 255 {
                    out.push((x, y, alpha));
                }
            }
        }
        out
    }

    /// A camera move over a wide strip of opaque paint, rendered at the strip's own size. The
    /// strip is wide so the move crosses many tile edges at drawing coordinates in the thousands,
    /// and short so every frame of the move can be checked.
    fn strip_move(keys: &[(u32, f32, f32, f32)], depth: f32) -> (Film, Store, u32) {
        let frames = keys.last().expect("keys").0 + 1;
        let mut film = Film::new("t", Fps::new(24, 1), Field::new(1920, 16, 96.0), frames);
        film.settings.show_field = false;
        let mut store = Store::new();
        full_field(&mut film, &mut store, frames);
        film.scenes[0].planes[0].depth = depth;
        film.scenes[0].camera.keys = keys
            .iter()
            .map(|&(frame, x, zoom, rotation)| CameraKey {
                frame,
                x,
                y: 8.0,
                zoom,
                rotation,
                ease: Ease::InOutSine,
            })
            .collect();
        (film, store, frames)
    }

    /// Render every frame of a strip move and insist that the paint has no hole in it.
    fn assert_no_holes(keys: &[(u32, f32, f32, f32)], depth: f32) {
        let (film, store, frames) = strip_move(keys, depth);
        let opts = RenderOpts::export(1920, 16);
        let mut comp = Compositor::new(4);
        for index in 0..frames {
            let frame = comp
                .render(&film, &store, SCENE, index, &opts)
                .expect("render");
            let found = holes(&film, index, &frame, depth);
            assert!(
                found.is_empty(),
                "frame {index}: {} pixels inside the paint are not opaque, the first at ({}, {}) with alpha {}",
                found.len(),
                found[0].0,
                found[0].1,
                found[0].2,
            );
        }
    }

    #[test]
    fn a_zoom_and_pan_leave_no_transparent_column_in_an_opaque_plane() {
        // The move of the library's Kite film, along its long axis.
        assert_no_holes(
            &[
                (0, 960.0, 1.0, 0.0),
                (96, 960.0, 1.05, 0.0),
                (191, 1000.0, 1.08, 0.0),
            ],
            1.0,
        );
    }

    #[test]
    fn a_far_plane_under_a_moving_camera_has_no_transparent_column() {
        // The plane's share of the pan is the camera's divided by its depth, so it sits on other
        // fractions of a pixel than the camera does.
        assert_no_holes(
            &[
                (0, 960.0, 1.0, 0.0),
                (60, 990.0, 1.04, 0.0),
                (119, 1010.0, 1.08, 0.0),
            ],
            2.6,
        );
    }

    #[test]
    fn a_rotating_camera_leaves_no_hole_in_an_opaque_plane() {
        assert_no_holes(&[(0, 960.0, 1.0, 0.0), (47, 980.0, 1.06, 4.0)], 1.0);
    }

    #[test]
    fn sampled_tiles_served_from_the_cache_match_a_fresh_render() {
        let (film, store, frames) =
            strip_move(&[(0, 960.0, 1.0, 0.0), (23, 975.0, 1.05, 1.5)], 1.0);
        let opts = RenderOpts::export(1920, 16);
        // One frame of capacity: the second pass finds its sampled tiles in the cache, and has
        // to composite them again because the finished frames are gone.
        let mut comp = Compositor::new(1);
        let first: Vec<Frame> = (0..frames)
            .map(|index| {
                comp.render(&film, &store, SCENE, index, &opts)
                    .expect("render")
            })
            .collect();
        let sampled = comp.rendered_tiles();
        for (index, expected) in first.iter().enumerate() {
            let again = comp
                .render(&film, &store, SCENE, index as u32, &opts)
                .expect("render");
            assert!(
                again == *expected,
                "frame {index} changed when it came from cached tiles"
            );
            let fresh = Compositor::new(1)
                .render(&film, &store, SCENE, index as u32, &opts)
                .expect("render");
            assert!(
                fresh == *expected,
                "frame {index} differs from a fresh compositor's"
            );
        }
        assert_eq!(
            comp.rendered_tiles(),
            sampled,
            "the second pass sampled nothing new"
        );
    }

    // ------------------------------------------------------------------ benchmark

    /// 48 frames of a 1080p scene with five visible planes at 24 fps: a painted background held
    /// for the whole scene, a held midground, overlay and foreground, and a pencil character
    /// animated on twos. Run with:
    ///
    /// ```text
    /// cargo test -p pegbar-camera -- --ignored
    /// ```
    #[test]
    #[ignore = "benchmark, run with --ignored"]
    fn benchmark_1080p_five_planes() {
        use std::time::{Duration, Instant};

        const W: u32 = 1920;
        const H: u32 = 1080;
        const FRAMES: u32 = 48;
        let field = Field::new(W, H, 96.0);
        let mut film = Film::new("benchmark", Fps::new(24, 1), field, FRAMES);
        film.settings.show_field = false;
        let mut store = Store::new();

        // A full-bleed painted background, held.
        let background = film.next_drawing_id();
        film.drawings
            .push(Drawing::new(background, "BG", field.size()));
        store
            .create(background, Channel::Paint, field.size())
            .expect("create");
        let mut pixels = vec![0u8; W as usize * H as usize * 4];
        for px in pixels.chunks_exact_mut(4) {
            px.copy_from_slice(&[52, 68, 86, 255]);
        }
        store
            .canvas_mut(background, Channel::Paint)
            .expect("canvas")
            .write_rect(Rect::new(0, 0, W, H), &pixels)
            .expect("write");
        film.scenes[0].planes[0].splice(0, FRAMES, Some(background));
        film.scenes[0].planes[0].name = "Background".to_string();
        film.scenes[0].planes[0].depth = 4.0;

        // A held midground and a held foreground overlay.
        for (name, colour, depth, size, at) in [
            ("Midground", [70, 92, 64, 255], 2.5, 600u32, (300, 600)),
            ("Overlay", [24, 24, 28, 255], 0.5, 400u32, (1200, 100)),
        ] {
            let id = film.next_drawing_id();
            film.drawings
                .push(Drawing::new(id, name, Size::new(size, size)));
            store
                .create(id, Channel::Paint, Size::new(size, size))
                .expect("create");
            let mut data = vec![0u8; size as usize * size as usize * 4];
            for px in data.chunks_exact_mut(4) {
                px.copy_from_slice(&colour);
            }
            store
                .canvas_mut(id, Channel::Paint)
                .expect("canvas")
                .write_rect(Rect::new(0, 0, size, size), &data)
                .expect("write");
            let plane = add_plane(&mut film, name, PlaneKind::Background);
            let plane = film.scenes[0].plane_mut(plane).expect("plane");
            plane.depth = depth;
            plane.splice(0, FRAMES, Some(id));
            film.drawing_mut(id).expect("drawing").peg_offset =
                Point::new(at.0 as f32, at.1 as f32);
        }

        // A pencil character on twos: 24 drawings, each a small filled cel moved around.
        let character = add_plane(&mut film, "Character", PlaneKind::Character);
        for i in 0..24u32 {
            let id = film.next_drawing_id();
            let size = Size::new(360, 420);
            film.drawings.push(Drawing::new(id, format!("C{i}"), size));
            store.create(id, Channel::Pencil, size).expect("create");
            let mut data = vec![0u8; size.area() as usize * 4];
            let stroke = Rect::new(20, 30, 310, 360);
            let row = stroke.w as usize * 4;
            for y in stroke.y as usize..stroke.bottom() as usize {
                let at = (y * size.w as usize + stroke.x as usize) * 4;
                for (i, px) in data[at..at + row].chunks_exact_mut(4).enumerate() {
                    let edge = i < 6 || i + 6 >= stroke.w as usize || y % 24 == 0;
                    if edge {
                        px.copy_from_slice(&[20, 20, 20, 255]);
                    }
                }
            }
            store
                .canvas_mut(id, Channel::Pencil)
                .expect("canvas")
                .write_rect(Rect::new(0, 0, size.w, size.h), &data)
                .expect("write");
            film.drawing_mut(id).expect("drawing").peg_offset =
                Point::new(280.0 + (i % 8) as f32 * 130.0, 300.0);
            film.scenes[0]
                .plane_mut(character)
                .expect("plane")
                .splice(i * 2, 2, Some(id));
        }

        // A fifth held plane, in front, so all five planes contribute to the frame.
        let foreground = add_plane(&mut film, "Foreground", PlaneKind::Overlay);
        let id = film.next_drawing_id();
        let size = Size::new(500, 220);
        film.drawings.push(Drawing::new(id, "FG", size));
        store.create(id, Channel::Paint, size).expect("create");
        let mut data = vec![0u8; size.area() as usize * 4];
        for px in data.chunks_exact_mut(4) {
            px.copy_from_slice(&[92, 60, 42, 255]);
        }
        store
            .canvas_mut(id, Channel::Paint)
            .expect("canvas")
            .write_rect(Rect::new(0, 0, size.w, size.h), &data)
            .expect("write");
        film.drawing_mut(id).expect("drawing").peg_offset = Point::new(1100.0, 800.0);
        {
            let plane = film.scenes[0].plane_mut(foreground).expect("plane");
            plane.depth = 0.8;
            plane.splice(0, FRAMES, Some(id));
        }

        let opts = RenderOpts::export(W, H);
        let mut comp = compositor();
        let mut frame = Frame::new(W, H);
        let start = Instant::now();
        let mut times = Vec::with_capacity(FRAMES as usize);
        for index in 0..FRAMES {
            let at = Instant::now();
            comp.render_into(&film, &store, SCENE, index, &opts, &mut frame)
                .expect("render");
            times.push(at.elapsed());
        }
        let elapsed = start.elapsed();
        let mean = elapsed / FRAMES;
        // A stroke's first repaint: the drawing the character is showing on the last frame
        // changes, the cache invalidates it, and the frame is rendered again.
        let mut engine = Engine::new();
        let drawn = film.scenes[0]
            .plane(character)
            .expect("character")
            .drawing_at(FRAMES - 1)
            .expect("a drawing on the last frame");
        store
            .canvas_mut(drawn, Channel::Pencil)
            .expect("canvas")
            .take_dirty();
        let stroke = engine
            .begin(
                &mut store,
                RasterTarget {
                    drawing: drawn,
                    channel: Channel::Pencil,
                },
                &Brush::pencil(BrushId(1)),
                Color::BLACK,
                &Sample::mouse(40.0, 44.0, 0.0),
            )
            .expect("begin");
        engine
            .extend(&mut store, stroke, &Sample::mouse(220.0, 44.0, 16.0))
            .expect("extend");
        let op = engine.finish(&mut store, stroke).expect("finish");
        comp.invalidate(&op.invalidation().expect("drawing invalidated"));
        let at = Instant::now();
        comp.render_into(&film, &store, SCENE, FRAMES - 1, &opts, &mut frame)
            .expect("repaint");
        let stroke_repaint = at.elapsed();
        let at = Instant::now();
        comp.render_into(&film, &store, SCENE, FRAMES - 1, &opts, &mut frame)
            .expect("cache hit");
        let cache_hit = at.elapsed();
        let mut sorted = times.clone();
        sorted.sort_unstable();
        let p95 = sorted[sorted.len() * 95 / 100];
        let slowest = *sorted.last().expect("frames");
        let stats = comp.cache_stats();
        println!(
            "1080p five planes: {} frames in {:?}, mean {:?} ({:.2} fps), p95 {:?}, slowest {:?}, cache {} frames / {} bytes, {} hits, {} misses",
            FRAMES,
            elapsed,
            mean,
            FRAMES as f64 / elapsed.as_secs_f64(),
            p95,
            slowest,
            stats.frames,
            stats.bytes,
            stats.hits,
            stats.misses,
        );
        println!("stroke first repaint: {stroke_repaint:?}; cached repaint: {cache_hit:?}");
        assert!(
            mean < Duration::from_millis(20),
            "mean frame time {mean:?} is over the 20 ms budget"
        );
    }
}
