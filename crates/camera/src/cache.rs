//! Cache building blocks for the compositor: source tiles read out of the raster store and
//! output tiles that have already been sampled through a plane transform.

use std::collections::HashMap;
use std::hash::Hash;

use pegbar_core::prelude::*;

/// Side length of one source tile, in drawing pixels. A tile is small enough that a scattered
/// pencil line only pays for the squares it touches, and large enough that the tile table is
/// cheap.
pub const TILE: u32 = 64;

const UNKNOWN: u8 = 0;
const BLANK: u8 = 1;
const CONTENT: u8 = 2;

/// The six components of a [`Transform`] as raw bits, so a cache key can be hashed and compared
/// exactly rather than approximately.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TransformBits(pub [u32; 6]);

impl From<Transform> for TransformBits {
    fn from(t: Transform) -> Self {
        let bits = |v: f32| {
            let b = v.to_bits();
            // Treat negative zero as zero so two identical poses share a cache entry.
            if b == 0x8000_0000 {
                0
            } else {
                b
            }
        };
        TransformBits([
            bits(t.a),
            bits(t.b),
            bits(t.c),
            bits(t.d),
            bits(t.tx),
            bits(t.ty),
        ])
    }
}

/// A byte-bounded least-recently-used map. Values say how many bytes they occupy, so the cache is
/// bounded by memory and not only by the number of entries.
#[derive(Debug)]
pub struct ByteCache<K, V> {
    map: HashMap<K, V>,
    stamps: HashMap<K, u64>,
    clock: u64,
    bytes: usize,
    budget: usize,
    size_of: fn(&V) -> usize,
}

impl<K: Clone + Eq + Hash, V> ByteCache<K, V> {
    /// An empty cache that holds at most `budget` bytes of values.
    pub fn new(budget: usize, size_of: fn(&V) -> usize) -> Self {
        ByteCache {
            map: HashMap::new(),
            stamps: HashMap::new(),
            clock: 0,
            bytes: 0,
            budget,
            size_of,
        }
    }

    /// Cached bytes.
    pub fn bytes(&self) -> usize {
        self.bytes
    }

    /// Number of entries.
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.map.len()
    }

    /// True when `key` is cached.
    pub fn contains_key(&self, key: &K) -> bool {
        self.map.contains_key(key)
    }

    /// Look a value up and mark it as recently used.
    pub fn get(&mut self, key: &K) -> Option<&V> {
        if !self.map.contains_key(key) {
            return None;
        }
        self.clock += 1;
        self.stamps.insert(key.clone(), self.clock);
        self.map.get(key)
    }

    /// Insert a value, replacing any value under the same key, and evict the least recently used
    /// entries until the byte budget is met.
    pub fn insert(&mut self, key: K, value: V) {
        if let Some(old) = self.map.remove(&key) {
            self.bytes = self.bytes.saturating_sub((self.size_of)(&old));
        }
        self.bytes += (self.size_of)(&value);
        self.clock += 1;
        self.stamps.insert(key.clone(), self.clock);
        self.map.insert(key, value);
        while self.bytes > self.budget {
            let Some(oldest) = self
                .stamps
                .iter()
                .min_by_key(|(_, stamp)| **stamp)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            self.stamps.remove(&oldest);
            if let Some(old) = self.map.remove(&oldest) {
                self.bytes = self.bytes.saturating_sub((self.size_of)(&old));
            }
        }
    }

    /// Remove every entry the predicate rejects.
    pub fn remove_where(&mut self, mut keep: impl FnMut(&K, &V) -> bool) {
        let before = self.map.len();
        self.map.retain(|k, v| keep(k, v));
        if self.map.len() == before {
            return;
        }
        self.stamps.retain(|k, _| self.map.contains_key(k));
        self.bytes = self.map.values().map(|v| (self.size_of)(v)).sum();
    }

    /// Remove everything.
    pub fn clear(&mut self) {
        self.map.clear();
        self.stamps.clear();
        self.bytes = 0;
    }
}

/// One tile of a drawing channel, read with a one-pixel border so bilinear sampling inside the
/// tile's core never has to reach into a neighbour.
#[derive(Debug)]
pub struct SourceTile {
    /// The rectangle that was read, including the border and clamped to the canvas.
    pub read: Rect,
    /// The tile's core rectangle, clipped to the canvas.
    pub core: Rect,
    /// The canvas size, for clamping samples at the drawing's edge.
    pub size: Size,
    /// Premultiplied RGBA8 pixels for `read`.
    pub data: Vec<u8>,
}

/// Which source tiles of a drawing channel are blank, and which have been read.
#[derive(Debug)]
struct TileMap {
    size: Size,
    cols: u32,
    rows: u32,
    state: Vec<u8>,
}

impl TileMap {
    fn new(size: Size) -> Self {
        let cols = size.w.div_ceil(TILE).max(1);
        let rows = size.h.div_ceil(TILE).max(1);
        TileMap {
            size,
            cols,
            rows,
            state: vec![UNKNOWN; cols as usize * rows as usize],
        }
    }

    fn index(&self, tx: u32, ty: u32) -> usize {
        ty as usize * self.cols as usize + tx as usize
    }

    fn state(&self, tx: u32, ty: u32) -> u8 {
        self.state[self.index(tx, ty)]
    }

    fn set_state(&mut self, tx: u32, ty: u32, state: u8) {
        let i = self.index(tx, ty);
        self.state[i] = state;
    }

    fn rect(&self, tx: u32, ty: u32) -> Rect {
        let x = tx * TILE;
        let y = ty * TILE;
        Rect::new(
            x as i32,
            y as i32,
            TILE.min(self.size.w - x),
            TILE.min(self.size.h - y),
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct SourceKey {
    drawing: DrawingId,
    channel: Channel,
    tx: u32,
    ty: u32,
}

/// The tiles read from every drawing channel, plus the blank-tile map that survives a byte
/// eviction so a blank tile is never read twice.
#[derive(Debug)]
pub struct TileCaches {
    maps: HashMap<(DrawingId, Channel), TileMap>,
    tiles: ByteCache<SourceKey, SourceTile>,
    reads: usize,
}

impl TileCaches {
    /// Empty caches with a byte budget for source pixels.
    pub fn new(budget: usize) -> Self {
        TileCaches {
            maps: HashMap::new(),
            tiles: ByteCache::new(budget, |t: &SourceTile| t.data.len()),
            reads: 0,
        }
    }

    /// Cached source bytes.
    pub fn bytes(&self) -> usize {
        self.tiles.bytes()
    }

    /// How many tiles have been read from the raster store.
    #[cfg(test)]
    pub fn reads(&self) -> usize {
        self.reads
    }

    /// Make tile `(tx, ty)` known, reading it on first use. Returns true when the tile has any
    /// non-transparent pixel.
    pub fn ensure(
        &mut self,
        raster: &dyn Raster,
        drawing: DrawingId,
        channel: Channel,
        tx: u32,
        ty: u32,
    ) -> Result<bool> {
        let size = raster.size();
        if size.w == 0 || size.h == 0 {
            return Ok(false);
        }
        let key = (drawing, channel);
        let stale = self.maps.get(&key).is_some_and(|map| map.size != size);
        if stale {
            self.maps.remove(&key);
            self.tiles
                .remove_where(|k, _| k.drawing == drawing && k.channel == channel);
        }
        let (map, fresh) = match self.maps.entry(key) {
            std::collections::hash_map::Entry::Occupied(entry) => (entry.into_mut(), false),
            std::collections::hash_map::Entry::Vacant(entry) => {
                (entry.insert(TileMap::new(size)), true)
            }
        };
        if fresh && raster.is_blank() {
            map.state.fill(BLANK);
            return Ok(false);
        }
        if tx >= map.cols || ty >= map.rows {
            return Ok(false);
        }
        let source_key = SourceKey {
            drawing,
            channel,
            tx,
            ty,
        };
        match map.state(tx, ty) {
            BLANK => Ok(false),
            CONTENT if self.tiles.contains_key(&source_key) => Ok(true),
            _ => {
                let tile = map.rect(tx, ty);
                let read = expand(tile, size);
                let mut data = vec![0u8; read.area() as usize * 4];
                raster.read_rect(read, &mut data)?;
                self.reads += 1;
                match content_bounds(&data, read, tile) {
                    None => {
                        map.set_state(tx, ty, BLANK);
                        Ok(false)
                    }
                    Some(core) => {
                        map.set_state(tx, ty, CONTENT);
                        // Keep only the content and the one-pixel border bilinear sampling
                        // needs, so a tile with a single pencil line costs a line, not 16 KiB.
                        let tight = expand(core, size);
                        let data = if tight == read {
                            data
                        } else {
                            crop(&data, read, tight)
                        };
                        self.tiles.insert(
                            source_key,
                            SourceTile {
                                read: tight,
                                core,
                                size,
                                data,
                            },
                        );
                        Ok(true)
                    }
                }
            }
        }
    }

    /// The pixels of a tile that was just ensured.
    pub fn source(
        &mut self,
        drawing: DrawingId,
        channel: Channel,
        tx: u32,
        ty: u32,
    ) -> Option<&SourceTile> {
        self.tiles.get(&SourceKey {
            drawing,
            channel,
            tx,
            ty,
        })
    }

    /// Drop every tile read from a drawing.
    pub fn remove_drawing(&mut self, drawing: DrawingId) {
        self.maps.retain(|(id, _), _| *id != drawing);
        self.tiles.remove_where(|k, _| k.drawing != drawing);
    }

    /// Drop everything read.
    pub fn clear(&mut self) {
        self.maps.clear();
        self.tiles.clear();
        self.reads = 0;
    }
}

fn expand(core: Rect, size: Size) -> Rect {
    let x = (core.x - 1).max(0);
    let y = (core.y - 1).max(0);
    let right = (core.right() + 1).min(size.w as i32);
    let bottom = (core.bottom() + 1).min(size.h as i32);
    Rect::new(x, y, (right - x) as u32, (bottom - y) as u32)
}

fn crop(data: &[u8], from: Rect, to: Rect) -> Vec<u8> {
    let mut out = vec![0u8; to.area() as usize * 4];
    let row = to.w as usize * 4;
    for y in 0..to.h as usize {
        let from_at =
            (((to.y - from.y) as usize + y) * from.w as usize + (to.x - from.x) as usize) * 4;
        let to_at = y * row;
        out[to_at..to_at + row].copy_from_slice(&data[from_at..from_at + row]);
    }
    out
}

/// The tight rectangle of non-transparent pixels inside a tile, or `None` when it is blank.
fn content_bounds(data: &[u8], read: Rect, tile: Rect) -> Option<Rect> {
    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;
    for y in tile.y..tile.bottom() {
        let row = ((y - read.y) as usize * read.w as usize + (tile.x - read.x) as usize) * 4;
        for x in 0..tile.w as usize {
            if data[row + x * 4 + 3] != 0 {
                let at = tile.x + x as i32;
                min_x = min_x.min(at);
                max_x = max_x.max(at);
                min_y = min_y.min(y);
                max_y = max_y.max(y);
            }
        }
    }
    if max_x < min_x {
        None
    } else {
        Some(Rect::new(
            min_x,
            min_y,
            (max_x - min_x + 1) as u32,
            (max_y - min_y + 1) as u32,
        ))
    }
}

/// A plane channel sampled through a transform into one output tile. The tile holds only the
/// pixels whose source point fell inside the source tile's core, so adjacent output tiles never
/// write the same destination pixel.
#[derive(Clone, Debug, PartialEq)]
pub struct RenderedTile {
    /// Left edge in the output.
    pub x: u32,
    /// Top edge in the output.
    pub y: u32,
    /// Width in output pixels.
    pub w: u32,
    /// Height in output pixels.
    pub h: u32,
    /// Premultiplied RGBA8 pixels for the tile's rectangle.
    pub rgba: Vec<u8>,
    /// True when every pixel in the rectangle is opaque, so it can be copied rather than
    /// composited.
    pub opaque: bool,
}

impl RenderedTile {
    /// A tile that contributes nothing.
    pub fn empty() -> Self {
        RenderedTile {
            x: 0,
            y: 0,
            w: 0,
            h: 0,
            rgba: Vec::new(),
            opaque: false,
        }
    }

    /// The output rectangle this tile covers.
    pub fn rect(&self) -> Rect {
        Rect::new(self.x as i32, self.y as i32, self.w, self.h)
    }
}

/// Identifies one sampled output tile: a drawing channel through one exact transform into one
/// output size.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct RenderedKey {
    /// The scene, so a camera edit can drop exactly its rendered tiles.
    pub scene: SceneId,
    /// The drawing read.
    pub drawing: DrawingId,
    /// The channel read.
    pub channel: Channel,
    /// Source tile column.
    pub tx: u32,
    /// Source tile row.
    pub ty: u32,
    /// The drawing-to-output transform.
    pub transform: TransformBits,
    /// Output width.
    pub width: u32,
    /// Output height.
    pub height: u32,
    /// Source canvas width.
    pub source_width: u32,
    /// Source canvas height.
    pub source_height: u32,
}

/// A cache of sampled output tiles.
pub fn rendered_cache(budget: usize) -> ByteCache<RenderedKey, RenderedTile> {
    ByteCache::new(budget, |t: &RenderedTile| t.rgba.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tile_with_alpha(alphas: &[u8]) -> Vec<u8> {
        let mut data = Vec::with_capacity(alphas.len() * 4);
        for a in alphas {
            data.extend_from_slice(&[0, 0, 0, *a]);
        }
        data
    }

    #[test]
    fn a_byte_cache_evicts_the_least_recently_used_entry() {
        let mut cache: ByteCache<u8, Vec<u8>> = ByteCache::new(10, |v| v.len());
        cache.insert(1, vec![0; 6]);
        cache.insert(2, vec![0; 6]);
        assert_eq!(cache.len(), 1, "the first entry is evicted");
        assert!(cache.contains_key(&2));
        cache.get(&2);
        cache.insert(3, vec![0; 6]);
        assert_eq!(
            cache.len(),
            1,
            "the second entry is evicted, not the touched one"
        );
        assert!(cache.contains_key(&3));
    }

    #[test]
    fn a_blank_drawing_is_skipped_without_reading_a_tile() {
        let mut caches = TileCaches::new(TILE as usize * TILE as usize * 4 * 2);
        let size = Size::new(TILE * 2, TILE);
        let raster = BlankRaster {
            size,
            data: tile_with_alpha(&vec![0; size.area() as usize]),
        };
        assert!(!caches
            .ensure(&raster, DrawingId(1), Channel::Pencil, 0, 0)
            .expect("read"));
        assert_eq!(caches.reads(), 0, "a blank drawing costs no reads");
        assert_eq!(caches.bytes(), 0);
    }

    #[test]
    fn blank_tiles_are_remembered_without_keeping_their_pixels() {
        let mut caches = TileCaches::new(TILE as usize * TILE as usize * 4 * 2);
        let size = Size::new(TILE * 2, TILE);
        let pixels = size.area() as usize;
        let mut data = tile_with_alpha(&vec![0; pixels]);
        // Put one mark in the second tile so the drawing is not blank as a whole.
        data[(TILE as usize) * 4 + 3] = 255;
        let raster = BlankRaster { size, data };
        assert!(!caches
            .ensure(&raster, DrawingId(1), Channel::Pencil, 0, 0)
            .expect("read"));
        assert_eq!(caches.reads(), 1);
        assert_eq!(caches.bytes(), 0, "a blank tile keeps no pixels");
        assert!(!caches
            .ensure(&raster, DrawingId(1), Channel::Pencil, 0, 0)
            .expect("read"));
        assert_eq!(
            caches.reads(),
            1,
            "a remembered blank tile is not read again"
        );
        assert!(caches
            .ensure(&raster, DrawingId(1), Channel::Pencil, 1, 0)
            .expect("read"));
        assert_eq!(caches.reads(), 2);
        assert!(caches.bytes() > 0);
        assert!(caches
            .ensure(&raster, DrawingId(1), Channel::Pencil, 1, 0)
            .expect("read"));
        assert_eq!(caches.reads(), 2, "a content tile is read once");
    }

    struct BlankRaster {
        size: Size,
        data: Vec<u8>,
    }

    impl Raster for BlankRaster {
        fn size(&self) -> Size {
            self.size
        }
        fn read_rect(&self, rect: Rect, out: &mut [u8]) -> Result<()> {
            assert!(self.size.contains_rect(rect));
            let row = rect.w as usize * 4;
            for y in 0..rect.h as usize {
                let from = ((rect.y as usize + y) * self.size.w as usize + rect.x as usize) * 4;
                out[y * row..(y + 1) * row].copy_from_slice(&self.data[from..from + row]);
            }
            Ok(())
        }
        fn write_rect(&mut self, _rect: Rect, _src: &[u8]) -> Result<()> {
            unreachable!()
        }
        fn dirty(&self) -> &[Rect] {
            &[]
        }
        fn take_dirty(&mut self) -> Vec<Rect> {
            Vec::new()
        }
        fn clear(&mut self) {
            self.data.fill(0);
        }
        fn is_blank(&self) -> bool {
            self.data.chunks_exact(4).all(|p| p[3] == 0)
        }
        fn memory_bytes(&self) -> usize {
            self.data.len()
        }
    }
}
