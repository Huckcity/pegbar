//! Pegbar's canvas: one flat premultiplied RGBA8 buffer per drawing channel, and the store that
//! holds them.
//!
//! The spine keeps a whole canvas in one allocation. The trait is what everything else depends
//! on, so a tiled store can replace this without touching a caller.

use std::collections::BTreeMap;

use pegbar_core::prelude::*;

/// One drawing channel's pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct Canvas {
    size: Size,
    data: Vec<u8>,
    dirty: Vec<Rect>,
}

impl Canvas {
    /// A transparent canvas of `size`.
    pub fn new(size: Size) -> Self {
        Canvas {
            size,
            data: vec![0; size.area() as usize * 4],
            dirty: Vec::new(),
        }
    }

    /// The whole canvas: `size.h` rows of `size.w * 4` bytes.
    pub fn pixels(&self) -> &[u8] {
        &self.data
    }

    /// The whole canvas, mutably.
    pub fn pixels_mut(&mut self) -> &mut [u8] {
        &mut self.data
    }

    /// Record that `rect` changed.
    pub fn mark_dirty(&mut self, rect: Rect) {
        if !self.dirty.contains(&rect) {
            self.dirty.push(rect);
        }
    }

    fn index(&self, x: i32, y: i32) -> usize {
        (y as usize * self.size.w as usize + x as usize) * 4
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
        let row_bytes = rect.w as usize * 4;
        for row in 0..rect.h as usize {
            let from = self.index(rect.x, rect.y + row as i32);
            out[row * row_bytes..(row + 1) * row_bytes]
                .copy_from_slice(&self.data[from..from + row_bytes]);
        }
        Ok(())
    }

    fn write_rect(&mut self, rect: Rect, src: &[u8]) -> Result<()> {
        self.check(rect, src.len())?;
        let row_bytes = rect.w as usize * 4;
        for row in 0..rect.h as usize {
            let at = self.index(rect.x, rect.y + row as i32);
            self.data[at..at + row_bytes]
                .copy_from_slice(&src[row * row_bytes..(row + 1) * row_bytes]);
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
        self.data.iter_mut().for_each(|b| *b = 0);
        self.mark_dirty(self.size.as_rect());
    }

    fn is_blank(&self) -> bool {
        self.data.chunks_exact(4).all(|p| p[3] == 0)
    }

    fn memory_bytes(&self) -> usize {
        self.data.len()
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
        let mut next = Canvas::new(size);
        for y in 0..canvas.size.h as i32 {
            let ty = y + dy;
            if ty < 0 || ty >= size.h as i32 {
                continue;
            }
            for x in 0..canvas.size.w as i32 {
                let tx = x + dx;
                if tx < 0 || tx >= size.w as i32 {
                    continue;
                }
                let from = canvas.index(x, y);
                let to = next.index(tx, ty);
                next.data[to..to + 4].copy_from_slice(&canvas.data[from..from + 4]);
            }
        }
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
    }
}
