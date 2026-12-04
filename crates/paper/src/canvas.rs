//! Pegbar's canvas: premultiplied RGBA8 pixels held as 256x256 tiles, allocated only where
//! something has been drawn, and the store that holds the canvases.
//!
//! A blank 1080p drawing costs a map and a size, not eight megabytes. Reads of missing tiles
//! return transparent pixels without allocating; writes allocate the tiles they touch. The whole
//! flat image is materialised only for callers of [`Canvas::pixels`], and cached until the next
//! write.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use pegbar_core::prelude::*;

/// The edge of one tile, in pixels.
pub const TILE: u32 = 256;

/// Bytes in one full tile.
pub(crate) const TILE_BYTES: usize = (TILE * TILE * 4) as usize;

/// One drawing channel's pixels.
#[derive(Clone, Debug)]
pub struct Canvas {
    size: Size,
    /// Allocated tiles, keyed by tile column and row. Edge tiles are full size; only the part
    /// inside the canvas is ever read or written.
    tiles: BTreeMap<(u32, u32), Vec<u8>>,
    dirty: Vec<Rect>,
    /// The flat image, built on demand by [`Canvas::pixels`].
    flat: OnceLock<Vec<u8>>,
}

impl PartialEq for Canvas {
    fn eq(&self, other: &Self) -> bool {
        self.size == other.size && self.tiles == other.tiles && self.dirty == other.dirty
    }
}

impl Canvas {
    /// A transparent canvas of `size`.
    pub fn new(size: Size) -> Self {
        Canvas {
            size,
            tiles: BTreeMap::new(),
            dirty: Vec::new(),
            flat: OnceLock::new(),
        }
    }

    /// The whole canvas: `size.h` rows of `size.w * 4` bytes, materialised and cached.
    ///
    /// This copies the tiles into one allocation; drawing code should use the [`Raster`]
    /// rectangle methods instead so it never pays for empty space.
    pub fn pixels(&self) -> &[u8] {
        self.flat.get_or_init(|| {
            let mut out = vec![0u8; self.size.area() as usize * 4];
            for row in 0..self.size.h as usize {
                self.copy_row_out(
                    row as i32,
                    0,
                    self.size.w as usize,
                    &mut out,
                    row * self.size.w as usize,
                );
            }
            out
        })
    }

    /// Record that `rect` changed.
    pub fn mark_dirty(&mut self, rect: Rect) {
        if rect.is_empty() {
            return;
        }
        if !self.dirty.contains(&rect) {
            self.dirty.push(rect);
        }
    }

    /// Allocate the tile at `(tx, ty)` if it does not exist yet.
    fn tile_mut(&mut self, tx: u32, ty: u32) -> &mut Vec<u8> {
        self.tiles
            .entry((tx, ty))
            .or_insert_with(|| vec![0; TILE_BYTES])
    }

    /// Copy one row of `rect` out of the tiles into `out` (which is laid out as `rect`).
    fn copy_row_out(&self, y: i32, x: i32, width: usize, out: &mut [u8], out_row: usize) {
        let ty = y as u32 / TILE;
        let ty_off = (y as u32 % TILE) as usize;
        let mut col = 0usize;
        while col < width {
            let x_at = x + col as i32;
            let tx = x_at as u32 / TILE;
            let tx_off = (x_at as u32 % TILE) as usize;
            let run = (width - col).min((TILE as usize) - tx_off);
            let dst = (out_row + col) * 4;
            match self.tiles.get(&(tx, ty)) {
                Some(tile) => {
                    let src = (ty_off * TILE as usize + tx_off) * 4;
                    out[dst..dst + run * 4].copy_from_slice(&tile[src..src + run * 4]);
                }
                None => out[dst..dst + run * 4].fill(0),
            }
            col += run;
        }
    }

    fn check(&self, rect: Rect, bytes: usize) -> Result<()> {
        if !self.size.contains_rect(rect) {
            return Err(PegbarError::invalid(format!(
                "rectangle {rect:?} is outside the {}x{} canvas",
                self.size.w, self.size.h
            )));
        }
        let want = rect.area() as usize * 4;
        if bytes != want {
            return Err(PegbarError::invalid(format!(
                "rectangle {rect:?} needs {want} bytes, got {bytes}"
            )));
        }
        Ok(())
    }
}

impl Raster for Canvas {
    fn size(&self) -> Size {
        self.size
    }

    fn read_rect(&self, rect: Rect, out: &mut [u8]) -> Result<()> {
        self.check(rect, out.len())?;
        if let Some(flat) = self.flat.get() {
            let row_bytes = rect.w as usize * 4;
            for row in 0..rect.h as usize {
                let from = ((rect.y as usize + row) * self.size.w as usize + rect.x as usize) * 4;
                out[row * row_bytes..(row + 1) * row_bytes]
                    .copy_from_slice(&flat[from..from + row_bytes]);
            }
            return Ok(());
        }
        for row in 0..rect.h as usize {
            self.copy_row_out(
                rect.y + row as i32,
                rect.x,
                rect.w as usize,
                out,
                row * rect.w as usize,
            );
        }
        Ok(())
    }

    fn write_rect(&mut self, rect: Rect, src: &[u8]) -> Result<()> {
        self.check(rect, src.len())?;
        if rect.is_empty() {
            return Ok(());
        }
        // Any cached flat image is stale from here on.
        self.flat = OnceLock::new();
        let row_bytes = rect.w as usize * 4;
        for row in 0..rect.h as usize {
            let y = rect.y + row as i32;
            let ty = y as u32 / TILE;
            let ty_off = (y as u32 % TILE) as usize;
            let src_row = &src[row * row_bytes..(row + 1) * row_bytes];
            let mut col = 0usize;
            while col < rect.w as usize {
                let x = rect.x + col as i32;
                let tx = x as u32 / TILE;
                let tx_off = (x as u32 % TILE) as usize;
                let run = (rect.w as usize - col).min((TILE as usize) - tx_off);
                let run_bytes = &src_row[col * 4..(col + run) * 4];
                if self.tiles.contains_key(&(tx, ty)) || run_bytes.iter().any(|b| *b != 0) {
                    let tile = self.tile_mut(tx, ty);
                    let at = (ty_off * TILE as usize + tx_off) * 4;
                    tile[at..at + run * 4].copy_from_slice(run_bytes);
                }
                col += run;
            }
        }
        self.mark_dirty(rect);
        Ok(())
    }

    fn dirty(&self) -> &[Rect] {
        &self.dirty
    }

    fn take_dirty(&mut self) -> Vec<Rect> {
        std::mem::take(&mut self.dirty)
    }

    fn clear(&mut self) {
        self.tiles.clear();
        self.flat = OnceLock::new();
        self.dirty.clear();
        self.mark_dirty(self.size.as_rect());
    }

    fn is_blank(&self) -> bool {
        self.tiles
            .values()
            .all(|tile| tile.chunks_exact(4).all(|p| p[3] == 0))
    }

    fn memory_bytes(&self) -> usize {
        let flat = self.flat.get().map_or(0, Vec::len);
        std::mem::size_of::<Self>() + self.tiles.len() * TILE_BYTES + flat
    }
}

/// Every drawing's pixels.
#[derive(Debug, Default)]
pub struct Store {
    map: BTreeMap<(DrawingId, Channel), Canvas>,
}

impl Store {
    /// An empty store.
    pub fn new() -> Self {
        Store::default()
    }

    /// The concrete canvas behind a drawing and channel.
    pub fn canvas(&self, drawing: DrawingId, channel: Channel) -> Option<&Canvas> {
        self.map.get(&(drawing, channel))
    }

    /// The concrete canvas behind a drawing and channel, mutably.
    pub fn canvas_mut(&mut self, drawing: DrawingId, channel: Channel) -> Option<&mut Canvas> {
        self.map.get_mut(&(drawing, channel))
    }

    /// Every channel that exists for a drawing.
    pub fn channels(&self, drawing: DrawingId) -> Vec<Channel> {
        Channel::ALL
            .into_iter()
            .filter(|c| self.map.contains_key(&(drawing, *c)))
            .collect()
    }
}

impl RasterStore for Store {
    fn create(&mut self, drawing: DrawingId, channel: Channel, size: Size) -> Result<()> {
        if self.map.contains_key(&(drawing, channel)) {
            return Err(PegbarError::invalid(format!(
                "drawing {drawing} already has a {} channel",
                channel.name()
            )));
        }
        if size.w == 0 || size.h == 0 {
            return Err(PegbarError::invalid("a canvas needs a width and a height"));
        }
        self.map.insert((drawing, channel), Canvas::new(size));
        Ok(())
    }

    fn remove(&mut self, drawing: DrawingId, channel: Channel) -> Result<()> {
        self.map
            .remove(&(drawing, channel))
            .map(|_| ())
            .ok_or(PegbarError::NoSuchDrawing(drawing))
    }

    fn resize(
        &mut self,
        drawing: DrawingId,
        channel: Channel,
        size: Size,
        anchor: Anchor,
    ) -> Result<()> {
        let canvas = self
            .map
            .get_mut(&(drawing, channel))
            .ok_or(PegbarError::NoSuchDrawing(drawing))?;
        if size == canvas.size {
            return Ok(());
        }
        let (dx, dy) = anchor.offset(canvas.size, size);
        // The columns of the old canvas that land inside the new one.
        let sx0 = (-dx).max(0);
        let sx1 = (canvas.size.w as i32).min(size.w as i32 - dx);
        let mut row = Vec::new();
        let mut next = Canvas::new(size);
        if sx1 > sx0 {
            row.resize((sx1 - sx0) as usize * 4, 0);
            for y in 0..canvas.size.h as i32 {
                let ty = y + dy;
                if ty < 0 || ty >= size.h as i32 {
                    continue;
                }
                canvas.read_rect(Rect::new(sx0, y, (sx1 - sx0) as u32, 1), &mut row)?;
                if row.iter().all(|b| *b == 0) {
                    continue;
                }
                next.write_rect(Rect::new(sx0 + dx, ty, (sx1 - sx0) as u32, 1), &row)?;
            }
        }
        next.dirty.clear();
        next.mark_dirty(size.as_rect());
        *canvas = next;
        Ok(())
    }

    fn clone_channel(&mut self, from: DrawingId, to: DrawingId, channel: Channel) -> Result<()> {
        let source = self
            .map
            .get(&(from, channel))
            .ok_or(PegbarError::NoSuchDrawing(from))?;
        if self.map.contains_key(&(to, channel)) {
            return Err(PegbarError::invalid(format!(
                "drawing {to} already has a {} channel",
                channel.name()
            )));
        }
        let mut copy = source.clone();
        copy.dirty.clear();
        copy.mark_dirty(copy.size.as_rect());
        self.map.insert((to, channel), copy);
        Ok(())
    }

    fn contains(&self, drawing: DrawingId, channel: Channel) -> bool {
        self.map.contains_key(&(drawing, channel))
    }

    fn size(&self, drawing: DrawingId, channel: Channel) -> Option<Size> {
        self.map.get(&(drawing, channel)).map(|c| c.size)
    }

    fn raster(&self, drawing: DrawingId, channel: Channel) -> Option<&dyn Raster> {
        self.map.get(&(drawing, channel)).map(|c| c as &dyn Raster)
    }

    fn raster_mut(&mut self, drawing: DrawingId, channel: Channel) -> Option<&mut dyn Raster> {
        self.map
            .get_mut(&(drawing, channel))
            .map(|c| c as &mut dyn Raster)
    }

    fn drawing_ids(&self) -> Vec<DrawingId> {
        let mut ids: Vec<DrawingId> = self.map.keys().map(|(d, _)| *d).collect();
        ids.dedup();
        ids
    }

    fn memory_bytes(&self) -> usize {
        self.map.values().map(Canvas::memory_bytes).sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_and_write_round_trip() {
        let mut canvas = Canvas::new(Size::new(4, 4));
        let rect = Rect::new(1, 1, 2, 2);
        let pixels = vec![9u8; 16];
        canvas.write_rect(rect, &pixels).expect("write");
        let mut out = vec![0u8; 16];
        canvas.read_rect(rect, &mut out).expect("read");
        assert_eq!(out, pixels);
        assert_eq!(canvas.dirty(), &[rect]);
        assert_eq!(canvas.take_dirty(), vec![rect]);
        assert!(canvas.dirty().is_empty());
    }

    #[test]
    fn rectangles_outside_the_canvas_are_refused() {
        let mut canvas = Canvas::new(Size::new(4, 4));
        let mut out = vec![0u8; 16];
        assert!(canvas.read_rect(Rect::new(3, 3, 2, 2), &mut out).is_err());
        assert!(canvas.write_rect(Rect::new(-1, 0, 2, 2), &[0; 16]).is_err());
        assert!(canvas.write_rect(Rect::new(0, 0, 2, 2), &[0; 8]).is_err());
    }

    #[test]
    fn a_blank_1080p_drawing_costs_almost_nothing() {
        let canvas = Canvas::new(Size::new(1920, 1080));
        assert!(canvas.is_blank());
        assert!(
            canvas.memory_bytes() < 64 * 1024,
            "a blank 1080p canvas must not allocate eight megabytes, got {}",
            canvas.memory_bytes()
        );
        let mut out = vec![0u8; 64 * 64 * 4];
        canvas
            .read_rect(Rect::new(900, 500, 64, 64), &mut out)
            .expect("read");
        assert!(out.iter().all(|b| *b == 0), "missing tiles read as nothing");
        assert!(canvas.memory_bytes() < 64 * 1024, "reads do not allocate");
    }

    #[test]
    fn only_touched_tiles_are_allocated_and_clear_frees_them() {
        let mut canvas = Canvas::new(Size::new(1920, 1080));
        let before = canvas.memory_bytes();
        canvas
            .write_rect(Rect::new(1000, 700, 8, 8), &[7u8; 8 * 8 * 4])
            .expect("write");
        let after = canvas.memory_bytes();
        assert!(after > before);
        assert!(
            after < before + TILE_BYTES + 4096,
            "one small mark allocates one tile, not the image"
        );
        assert!(!canvas.is_blank());
        canvas.clear();
        assert!(canvas.is_blank());
        assert_eq!(canvas.memory_bytes(), before);
        assert_eq!(canvas.dirty(), &[Size::new(1920, 1080).as_rect()]);
    }

    #[test]
    fn writes_of_transparent_pixels_do_not_allocate() {
        let mut canvas = Canvas::new(Size::new(512, 512));
        let before = canvas.memory_bytes();
        canvas
            .write_rect(Rect::new(10, 10, 32, 32), &[0u8; 32 * 32 * 4])
            .expect("write");
        assert_eq!(canvas.memory_bytes(), before);
    }

    #[test]
    fn rectangles_straddling_tiles_round_trip() {
        let mut canvas = Canvas::new(Size::new(600, 300));
        let rect = Rect::new(250, 250, 12, 12);
        let pixels: Vec<u8> = (0..rect.area() * 4).map(|i| (i % 251) as u8).collect();
        canvas.write_rect(rect, &pixels).expect("write");
        let mut out = vec![0u8; pixels.len()];
        canvas.read_rect(rect, &mut out).expect("read");
        assert_eq!(out, pixels);
        let mut row = vec![0u8; 300 * 4];
        canvas
            .read_rect(Rect::new(0, 253, 300, 1), &mut row)
            .expect("read row");
        assert!(
            row.iter().any(|b| *b != 0),
            "the mark survives a row read across the seam"
        );
    }

    #[test]
    fn pixels_materialises_the_whole_canvas_and_invalidates() {
        let mut canvas = Canvas::new(Size::new(300, 10));
        canvas
            .write_rect(Rect::new(299, 9, 1, 1), &[1, 2, 3, 4])
            .expect("write");
        let flat = canvas.pixels().to_vec();
        assert_eq!(flat.len(), 300 * 10 * 4);
        assert_eq!(&flat[(9 * 300 + 299) * 4..][..4], [1, 2, 3, 4]);
        canvas
            .write_rect(Rect::new(0, 0, 1, 1), &[9, 9, 9, 9])
            .expect("write again");
        let flat = canvas.pixels();
        assert_eq!(&flat[..4], [9, 9, 9, 9]);
        assert_eq!(&flat[(9 * 300 + 299) * 4..][..4], [1, 2, 3, 4]);
    }

    #[test]
    fn resize_keeps_what_fits_and_anchors_it() {
        let mut store = Store::new();
        store
            .create(DrawingId(1), Channel::Pencil, Size::new(4, 4))
            .expect("create");
        let canvas = store
            .canvas_mut(DrawingId(1), Channel::Pencil)
            .expect("canvas");
        let mut pixels = vec![0u8; 64];
        pixels[0..4].copy_from_slice(&[1, 2, 3, 4]);
        canvas
            .write_rect(Size::new(4, 4).as_rect(), &pixels)
            .expect("write");
        store
            .resize(
                DrawingId(1),
                Channel::Pencil,
                Size::new(6, 6),
                Anchor::Center,
            )
            .expect("resize");
        let canvas = store.canvas(DrawingId(1), Channel::Pencil).expect("canvas");
        assert_eq!(canvas.size(), Size::new(6, 6));
        let mut out = vec![0u8; 4];
        canvas
            .read_rect(Rect::new(1, 1, 1, 1), &mut out)
            .expect("read");
        assert_eq!(
            out,
            [1, 2, 3, 4],
            "the old origin moved by the centre offset"
        );
    }

    #[test]
    fn resize_across_tile_seams_keeps_pigment() {
        let mut store = Store::new();
        store
            .create(DrawingId(1), Channel::Pencil, Size::new(300, 300))
            .expect("create");
        store
            .canvas_mut(DrawingId(1), Channel::Pencil)
            .expect("canvas")
            .write_rect(Rect::new(255, 255, 2, 2), &[5u8; 16])
            .expect("write");
        store
            .resize(
                DrawingId(1),
                Channel::Pencil,
                Size::new(280, 280),
                Anchor::TopLeft,
            )
            .expect("resize");
        let canvas = store.canvas(DrawingId(1), Channel::Pencil).expect("canvas");
        let mut out = vec![0u8; 4];
        canvas
            .read_rect(Rect::new(255, 255, 1, 1), &mut out)
            .expect("read");
        assert_eq!(out, [5, 5, 5, 5]);
        let mut gone = vec![0u8; 4];
        canvas
            .read_rect(Rect::new(279, 279, 1, 1), &mut gone)
            .expect("read");
        assert_eq!(gone, [0, 0, 0, 0]);
    }

    #[test]
    fn creating_twice_is_an_error_and_removing_twice_is_an_error() {
        let mut store = Store::new();
        store
            .create(DrawingId(1), Channel::Ink, Size::new(2, 2))
            .expect("create");
        assert!(store
            .create(DrawingId(1), Channel::Ink, Size::new(2, 2))
            .is_err());
        store.remove(DrawingId(1), Channel::Ink).expect("remove");
        assert!(store.remove(DrawingId(1), Channel::Ink).is_err());
    }

    #[test]
    fn clone_channel_copies_pixels_and_refuses_an_existing_target() {
        let mut store = Store::new();
        store
            .create(DrawingId(1), Channel::Paint, Size::new(2, 2))
            .expect("create");
        store
            .canvas_mut(DrawingId(1), Channel::Paint)
            .expect("canvas")
            .write_rect(Size::new(2, 2).as_rect(), &[7u8; 16])
            .expect("write");
        store
            .clone_channel(DrawingId(1), DrawingId(2), Channel::Paint)
            .expect("clone");
        assert!(store.contains(DrawingId(2), Channel::Paint));
        assert!(store
            .clone_channel(DrawingId(1), DrawingId(2), Channel::Paint)
            .is_err());
        assert_eq!(store.channels(DrawingId(2)), vec![Channel::Paint]);
        let mut out = vec![0u8; 16];
        store
            .canvas(DrawingId(2), Channel::Paint)
            .expect("copy")
            .read_rect(Size::new(2, 2).as_rect(), &mut out)
            .expect("read");
        assert_eq!(out, [7u8; 16]);
    }

    #[test]
    fn a_whole_canvas_patch_round_trips_through_the_tiles() {
        let mut canvas = Canvas::new(Size::new(600, 600));
        let all = Size::new(600, 600).as_rect();
        let before = canvas.pixels().to_vec();
        let mut after = before.clone();
        for (i, b) in after.iter_mut().enumerate() {
            *b = (i % 256) as u8;
        }
        canvas.write_rect(all, &after).expect("write");
        let mut back = vec![0u8; after.len()];
        canvas.read_rect(all, &mut back).expect("read");
        assert_eq!(back, after);
    }
}
