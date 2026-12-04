//! Cache building blocks for the compositor: source tiles read out of the raster store and
//! output tiles that have already been sampled through a plane transform.

use std::collections::{HashMap, VecDeque};
use std::hash::Hash;

use pegbar_core::prelude::*;

/// Side length of one source tile, in drawing pixels. A tile is small enough that a scattered
/// pencil line only pays for the squares it touches, and large enough that the tile table is
/// cheap.
pub const TILE: u32 = 64;

/// A tile that has not been read yet.
const UNKNOWN: u8 = 0;
/// A tile with no pixels in it.
pub const BLANK: u8 = 1;
/// A tile with something drawn in it.
pub const CONTENT: u8 = 2;
/// A tile that is opaque paint from edge to edge, border included: every output pixel sampled
/// from it is opaque, so it hides whatever is behind it.
pub const SOLID: u8 = 3;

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

#[derive(Debug)]
struct Stamped<V> {
    value: V,
    /// The clock reading when the value was last used.
    stamp: u64,
}

/// A byte-bounded least-recently-used map. Values say how many bytes they occupy, so the cache is
/// bounded by memory and not only by the number of entries.
///
/// Every use of a key is appended to a queue with the clock reading of that use. The oldest entry
/// is found by taking uses off the front of the queue and skipping the ones that are out of date,
/// so an eviction costs a few steps however many entries the cache holds. A moving camera fills
/// the cache with tiles that are never asked for again, and searching all of them for the oldest
/// on every insert used to cost more than sampling the tile.
#[derive(Debug)]
pub struct ByteCache<K, V> {
    map: HashMap<K, Stamped<V>>,
    queue: VecDeque<(K, u64)>,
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
            queue: VecDeque::new(),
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

    /// Record a use of `key` at the current clock reading.
    fn used(&mut self, key: &K) -> u64 {
        // Uses that have been superseded stay in the queue until they reach the front. Sweep
        // them out when they outnumber the live ones, so the queue stays in step with the map.
        if self.queue.len() > self.map.len() * 2 + 64 {
            let map = &self.map;
            self.queue
                .retain(|(key, stamp)| map.get(key).is_some_and(|entry| entry.stamp == *stamp));
        }
        self.clock += 1;
        self.queue.push_back((key.clone(), self.clock));
        self.clock
    }

    /// Look a value up and mark it as recently used.
    pub fn get(&mut self, key: &K) -> Option<&V> {
        if !self.map.contains_key(key) {
            return None;
        }
        let stamp = self.used(key);
        let entry = self.map.get_mut(key)?;
        entry.stamp = stamp;
        Some(&entry.value)
    }

    /// Insert a value, replacing any value under the same key, and evict the least recently used
    /// entries until the byte budget is met. The value just inserted always stays, so a caller
    /// can insert and then read back even when one value is larger than the budget.
    pub fn insert(&mut self, key: K, value: V) {
        if let Some(old) = self.map.remove(&key) {
            self.bytes = self.bytes.saturating_sub((self.size_of)(&old.value));
        }
        self.bytes += (self.size_of)(&value);
        let stamp = self.used(&key);
        self.map.insert(key, Stamped { value, stamp });
        while self.bytes > self.budget && self.map.len() > 1 {
            let Some((oldest, stamp)) = self.queue.pop_front() else {
                break;
            };
            if self
                .map
                .get(&oldest)
                .is_some_and(|entry| entry.stamp == stamp)
            {
                if let Some(old) = self.map.remove(&oldest) {
                    self.bytes = self.bytes.saturating_sub((self.size_of)(&old.value));
                }
            }
        }
    }

    /// Remove every entry the predicate rejects.
    pub fn remove_where(&mut self, mut keep: impl FnMut(&K, &V) -> bool) {
        let before = self.map.len();
        self.map.retain(|k, entry| keep(k, &entry.value));
        if self.map.len() == before {
            return;
        }
        let map = &self.map;
        self.queue.retain(|(key, _)| map.contains_key(key));
        self.bytes = self
            .map
            .values()
            .map(|entry| (self.size_of)(&entry.value))
            .sum();
    }

    /// Remove everything.
    pub fn clear(&mut self) {
        self.map.clear();
        self.queue.clear();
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
    /// Premultiplied RGBA8 pixels for `read`, row by row.
    pub data: Vec<[u8; 4]>,
    /// True when every pixel of `read` is opaque and the core is the whole tile, so everything
    /// sampled from the tile is opaque and can be copied over the output without blending.
    pub solid: bool,
}

impl SourceTile {
    /// One row of the tile's pixels, by its row in the drawing.
    #[inline]
    pub fn row(&self, y: u32) -> &[[u8; 4]] {
        let width = self.read.w as usize;
        let from = (y as usize - self.read.y as usize) * width;
        &self.data[from..from + width]
    }
}

/// A rectangle of source tiles, by tile column and row. Both ends are included.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TileRange {
    /// First tile column.
    pub tx0: u32,
    /// First tile row.
    pub ty0: u32,
    /// Last tile column.
    pub tx1: u32,
    /// Last tile row.
    pub ty1: u32,
}

impl TileRange {
    /// The tiles a rectangle of drawing pixels touches. The rectangle must not be empty.
    pub fn of(rect: Rect) -> Self {
        TileRange {
            tx0: rect.x as u32 / TILE,
            ty0: rect.y as u32 / TILE,
            tx1: (rect.right() as u32 - 1) / TILE,
            ty1: (rect.bottom() as u32 - 1) / TILE,
        }
    }

    /// Tile columns in the range.
    pub fn cols(self) -> u32 {
        self.tx1 - self.tx0 + 1
    }

    /// Tile rows in the range.
    pub fn rows(self) -> u32 {
        self.ty1 - self.ty0 + 1
    }

    /// Where tile `(tx, ty)` sits in a row-major list of the range's tiles.
    pub fn index(self, tx: u32, ty: u32) -> usize {
        (ty - self.ty0) as usize * self.cols() as usize + (tx - self.tx0) as usize
    }

    /// True when the tile is inside the range.
    pub fn contains(self, tx: u32, ty: u32) -> bool {
        tx >= self.tx0 && tx <= self.tx1 && ty >= self.ty0 && ty <= self.ty1
    }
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

/// The tiles read from every drawing channel, plus the map of what each tile holds, which
/// survives a byte eviction so a blank tile is never read twice and a tile that hides what is
/// behind it is known without its pixels.
#[derive(Debug)]
pub struct TileCaches {
    maps: HashMap<(DrawingId, Channel), TileMap>,
    tiles: ByteCache<SourceKey, SourceTile>,
    reads: usize,
    /// Where a tile is read to before it is known to hold anything worth keeping.
    buffer: Vec<[u8; 4]>,
}

impl TileCaches {
    /// Empty caches with a byte budget for source pixels.
    pub fn new(budget: usize) -> Self {
        TileCaches {
            maps: HashMap::new(),
            tiles: ByteCache::new(budget, |t: &SourceTile| t.data.len() * 4),
            reads: 0,
            buffer: Vec::new(),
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

    /// The tile map of a drawing channel, made on first use and remade when the canvas has
    /// changed size. A canvas with nothing on it is marked blank without reading a tile.
    fn map<'a>(
        maps: &'a mut HashMap<(DrawingId, Channel), TileMap>,
        tiles: &mut ByteCache<SourceKey, SourceTile>,
        raster: &dyn Raster,
        drawing: DrawingId,
        channel: Channel,
    ) -> &'a mut TileMap {
        let size = raster.size();
        let key = (drawing, channel);
        let stale = maps.get(&key).is_some_and(|map| map.size != size);
        if stale {
            maps.remove(&key);
            tiles.remove_where(|k, _| k.drawing != drawing || k.channel != channel);
        }
        maps.entry(key).or_insert_with(|| {
            let mut map = TileMap::new(size);
            if raster.is_blank() {
                map.state.fill(BLANK);
            }
            map
        })
    }

    /// Read tile `(tx, ty)` from the raster, record what it holds and keep its pixels when it
    /// has any.
    fn read(
        map: &mut TileMap,
        tiles: &mut ByteCache<SourceKey, SourceTile>,
        reads: &mut usize,
        buffer: &mut Vec<[u8; 4]>,
        raster: &dyn Raster,
        key: SourceKey,
    ) -> Result<u8> {
        let size = map.size;
        let tile = map.rect(key.tx, key.ty);
        let read = expand(tile, size);
        buffer.resize(read.area() as usize, [0; 4]);
        raster.read_rect(read, buffer.as_flattened_mut())?;
        *reads += 1;
        // Most tiles of a drawing of a character are clear film, and the first frame that shows
        // a drawing reads all of them. A tile of nothing but zeros is found sixteen bytes at a
        // time; only a tile with something on it is measured pixel by pixel.
        let core = if is_clear(buffer.as_flattened()) {
            None
        } else {
            content_bounds(buffer, read, tile)
        };
        let Some(core) = core else {
            map.set_state(key.tx, key.ty, BLANK);
            return Ok(BLANK);
        };
        // Keep only the content and the one-pixel border bilinear sampling needs, so a tile
        // with a single pencil line costs a line, not 16 KiB.
        let tight = expand(core, size);
        let data = if tight == read {
            buffer.clone()
        } else {
            crop(buffer, read, tight)
        };
        let solid = core == tile && data.iter().all(|pixel| pixel[3] == 255);
        let state = if solid { SOLID } else { CONTENT };
        map.set_state(key.tx, key.ty, state);
        tiles.insert(
            key,
            SourceTile {
                read: tight,
                core,
                size,
                data,
                solid,
            },
        );
        Ok(state)
    }

    /// Say what each tile of `range` holds, row by row, reading the tiles that have not been
    /// read before. Tiles outside the canvas are blank.
    pub fn classify(
        &mut self,
        raster: &dyn Raster,
        drawing: DrawingId,
        channel: Channel,
        range: TileRange,
        states: &mut Vec<u8>,
    ) -> Result<()> {
        states.clear();
        let size = raster.size();
        if size.w == 0 || size.h == 0 {
            states.resize(range.cols() as usize * range.rows() as usize, BLANK);
            return Ok(());
        }
        let map = Self::map(&mut self.maps, &mut self.tiles, raster, drawing, channel);
        for ty in range.ty0..=range.ty1 {
            for tx in range.tx0..=range.tx1 {
                if tx >= map.cols || ty >= map.rows {
                    states.push(BLANK);
                    continue;
                }
                let state = match map.state(tx, ty) {
                    UNKNOWN => {
                        let key = SourceKey {
                            drawing,
                            channel,
                            tx,
                            ty,
                        };
                        Self::read(
                            map,
                            &mut self.tiles,
                            &mut self.reads,
                            &mut self.buffer,
                            raster,
                            key,
                        )?
                    }
                    known => known,
                };
                states.push(state);
            }
        }
        Ok(())
    }

    /// The pixels of tile `(tx, ty)`, or `None` when the tile is blank. A tile whose pixels were
    /// evicted is read again.
    pub fn tile(
        &mut self,
        raster: &dyn Raster,
        drawing: DrawingId,
        channel: Channel,
        tx: u32,
        ty: u32,
    ) -> Result<Option<&SourceTile>> {
        let size = raster.size();
        if size.w == 0 || size.h == 0 {
            return Ok(None);
        }
        let key = SourceKey {
            drawing,
            channel,
            tx,
            ty,
        };
        let map = Self::map(&mut self.maps, &mut self.tiles, raster, drawing, channel);
        if tx >= map.cols || ty >= map.rows {
            return Ok(None);
        }
        let state = map.state(tx, ty);
        if state == BLANK {
            return Ok(None);
        }
        if (state == UNKNOWN || !self.tiles.contains_key(&key))
            && Self::read(
                map,
                &mut self.tiles,
                &mut self.reads,
                &mut self.buffer,
                raster,
                key,
            )? == BLANK
        {
            return Ok(None);
        }
        Ok(self.tiles.get(&key))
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

fn crop(data: &[[u8; 4]], from: Rect, to: Rect) -> Vec<[u8; 4]> {
    let mut out = Vec::with_capacity(to.area() as usize);
    let row = to.w as usize;
    for y in 0..to.h as usize {
        let from_at = ((to.y - from.y) as usize + y) * from.w as usize + (to.x - from.x) as usize;
        out.extend_from_slice(&data[from_at..from_at + row]);
    }
    out
}

/// True when every byte is zero.
fn is_clear(bytes: &[u8]) -> bool {
    // A run at a time, so the compiler can test sixteen bytes at once and a tile with paint
    // near its top is found out early.
    bytes
        .chunks(256)
        .all(|run| run.iter().fold(0u8, |any, byte| any | byte) == 0)
}

/// The tight rectangle of non-transparent pixels inside a tile, or `None` when it is blank.
fn content_bounds(data: &[[u8; 4]], read: Rect, tile: Rect) -> Option<Rect> {
    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;
    for y in tile.y..tile.bottom() {
        let row = (y - read.y) as usize * read.w as usize + (tile.x - read.x) as usize;
        for x in 0..tile.w as usize {
            if data[row + x][3] != 0 {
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
    fn a_byte_cache_keeps_evicting_in_order_of_use_as_entries_are_reused() {
        let mut cache: ByteCache<u32, Vec<u8>> = ByteCache::new(40, |v| v.len());
        for key in 0..4 {
            cache.insert(key, vec![0; 10]);
        }
        // Use the entries many times over, so most of the queue is out of date, and leave
        // entry 1 as the one used longest ago.
        for _ in 0..200 {
            for key in [0, 2, 3] {
                assert!(cache.get(&key).is_some());
            }
        }
        cache.insert(4, vec![0; 10]);
        assert!(!cache.contains_key(&1), "the entry used longest ago goes");
        assert_eq!(cache.len(), 4);
        cache.insert(5, vec![0; 10]);
        assert!(!cache.contains_key(&0), "then the next oldest");
        assert_eq!(cache.bytes(), 40);
        // One value larger than the whole budget stays until something replaces it.
        cache.insert(6, vec![0; 64]);
        assert_eq!(cache.len(), 1);
        assert!(cache.get(&6).is_some());
    }

    #[test]
    fn a_tile_of_opaque_paint_is_solid_and_a_tile_with_a_gap_is_not() {
        let mut caches = TileCaches::new(1 << 20);
        let size = Size::new(TILE * 3, TILE);
        let mut data = tile_with_alpha(&vec![255; size.area() as usize]);
        // One transparent pixel in the last tile, on its left edge: it is in the border the
        // middle tile samples from, so neither of the two is solid.
        data[(TILE as usize * 2) * 4 + 3] = 0;
        let raster = BlankRaster { size, data };
        let range = TileRange::of(size.as_rect());
        assert_eq!((range.cols(), range.rows()), (3, 1));
        let mut states = Vec::new();
        caches
            .classify(&raster, DrawingId(1), Channel::Paint, range, &mut states)
            .expect("classify");
        assert_eq!(states, vec![SOLID, CONTENT, CONTENT]);
        assert_eq!(caches.reads(), 3);
        let first = caches
            .tile(&raster, DrawingId(1), Channel::Paint, 0, 0)
            .expect("read")
            .expect("content");
        assert!(first.solid);
        assert_eq!(caches.reads(), 3, "classifying kept the pixels");
        // A range that runs off the canvas is blank there.
        let wide = TileRange {
            tx0: 2,
            ty0: 0,
            tx1: 3,
            ty1: 1,
        };
        caches
            .classify(&raster, DrawingId(1), Channel::Paint, wide, &mut states)
            .expect("classify");
        assert_eq!(states, vec![CONTENT, BLANK, BLANK, BLANK]);
    }

    #[test]
    fn one_faint_pixel_anywhere_in_a_tile_keeps_it_from_being_clear_film() {
        let size = Size::new(TILE * 3, TILE * 2);
        let range = TileRange::of(size.as_rect());
        // The first and the last pixel of the middle tile of the top row, and one in between:
        // each alone must be found, and must not be seen by the tiles around it, whose border
        // it is in.
        for (x, y) in [(TILE, 0), (TILE * 2 - 1, TILE - 1), (TILE + 30, 17)] {
            let mut alpha = vec![0u8; size.area() as usize];
            alpha[(y * size.w + x) as usize] = 1;
            let raster = BlankRaster {
                size,
                data: tile_with_alpha(&alpha),
            };
            let mut caches = TileCaches::new(1 << 20);
            let mut states = Vec::new();
            caches
                .classify(&raster, DrawingId(1), Channel::Pencil, range, &mut states)
                .expect("classify");
            assert_eq!(
                states,
                vec![BLANK, CONTENT, BLANK, BLANK, BLANK, BLANK],
                "a pixel at ({x}, {y})"
            );
            let tile = caches
                .tile(&raster, DrawingId(1), Channel::Pencil, 1, 0)
                .expect("read")
                .expect("content");
            assert_eq!(tile.core, Rect::new(x as i32, y as i32, 1, 1));
        }
    }

    #[test]
    fn a_tile_whose_pixels_were_evicted_is_read_again_and_still_known() {
        // Room for one tile's pixels only.
        let mut caches = TileCaches::new((TILE as usize + 1) * TILE as usize * 4);
        let size = Size::new(TILE * 2, TILE);
        let raster = BlankRaster {
            size,
            data: tile_with_alpha(&vec![255; size.area() as usize]),
        };
        let mut states = Vec::new();
        caches
            .classify(
                &raster,
                DrawingId(1),
                Channel::Paint,
                TileRange::of(size.as_rect()),
                &mut states,
            )
            .expect("classify");
        assert_eq!(states, vec![SOLID, SOLID]);
        assert_eq!(caches.reads(), 2);
        caches
            .classify(
                &raster,
                DrawingId(1),
                Channel::Paint,
                TileRange::of(size.as_rect()),
                &mut states,
            )
            .expect("classify");
        assert_eq!(caches.reads(), 2, "what a tile holds outlives its pixels");
        assert!(caches
            .tile(&raster, DrawingId(1), Channel::Paint, 0, 0)
            .expect("read")
            .is_some());
        assert_eq!(caches.reads(), 3, "the evicted tile is read again");
    }

    #[test]
    fn a_blank_drawing_is_skipped_without_reading_a_tile() {
        let mut caches = TileCaches::new(TILE as usize * TILE as usize * 4 * 2);
        let size = Size::new(TILE * 2, TILE);
        let raster = BlankRaster {
            size,
            data: tile_with_alpha(&vec![0; size.area() as usize]),
        };
        assert!(caches
            .tile(&raster, DrawingId(1), Channel::Pencil, 0, 0)
            .expect("read")
            .is_none());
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
        assert!(caches
            .tile(&raster, DrawingId(1), Channel::Pencil, 0, 0)
            .expect("read")
            .is_none());
        assert_eq!(caches.reads(), 1);
        assert_eq!(caches.bytes(), 0, "a blank tile keeps no pixels");
        assert!(caches
            .tile(&raster, DrawingId(1), Channel::Pencil, 0, 0)
            .expect("read")
            .is_none());
        assert_eq!(
            caches.reads(),
            1,
            "a remembered blank tile is not read again"
        );
        assert!(caches
            .tile(&raster, DrawingId(1), Channel::Pencil, 1, 0)
            .expect("read")
            .is_some());
        assert_eq!(caches.reads(), 2);
        assert!(caches.bytes() > 0);
        assert!(caches
            .tile(&raster, DrawingId(1), Channel::Pencil, 1, 0)
            .expect("read")
            .is_some());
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
