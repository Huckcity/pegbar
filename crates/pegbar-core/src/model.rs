//! The shared document model: one `Film` that every subsystem reads and writes.
//!
//! A film is a stack of scenes. A scene is an exposure sheet (one row per frame) over a
//! multiplane stack of planes, filmed by a camera, with cues and sound. Drawings are cels: they
//! carry metadata here and their pixels in a [`crate::traits::RasterStore`].
//!
//! The model is plain data with `serde`, so the same struct is the in-memory document, the
//! on-disk manifest and the JSON the browser application sees. Field names are camelCase in
//! JSON; enum variants are camelCase too.

use serde::{Deserialize, Serialize};

use crate::geom::{Color, Point, Size};
use crate::ids::{
    BrushId, ClipId, CueId, DrawingId, FilmId, PaletteId, PaperId, PlaneId, SceneId, SoundId,
    TextureId, TipImageId, TrackId,
};
use crate::version::FORMAT_VERSION;

/// The three sides of a cel: the rough pencil, the clean ink line, the colour flat.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Channel {
    /// The rough drawing, usually graphite or non-photo blue.
    Pencil,
    /// The clean line.
    Ink,
    /// The colour flat.
    Paint,
}

impl Channel {
    /// Every channel, back to front.
    pub const ALL: [Channel; 3] = [Channel::Pencil, Channel::Ink, Channel::Paint];

    /// The channel's name as it appears in files and in the interface.
    pub fn name(self) -> &'static str {
        match self {
            Channel::Pencil => "pencil",
            Channel::Ink => "ink",
            Channel::Paint => "paint",
        }
    }
}

/// Which channels of a drawing exist.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelSet {
    /// True when the pencil channel exists.
    pub pencil: bool,
    /// True when the ink channel exists.
    pub ink: bool,
    /// True when the paint channel exists.
    pub paint: bool,
}

impl ChannelSet {
    /// Nothing exists yet.
    pub const NONE: ChannelSet = ChannelSet {
        pencil: false,
        ink: false,
        paint: false,
    };

    /// True when `channel` exists.
    pub fn has(self, channel: Channel) -> bool {
        match channel {
            Channel::Pencil => self.pencil,
            Channel::Ink => self.ink,
            Channel::Paint => self.paint,
        }
    }

    /// Record that `channel` exists.
    pub fn insert(&mut self, channel: Channel) {
        match channel {
            Channel::Pencil => self.pencil = true,
            Channel::Ink => self.ink = true,
            Channel::Paint => self.paint = true,
        }
    }

    /// Record that `channel` no longer exists.
    pub fn remove(&mut self, channel: Channel) {
        match channel {
            Channel::Pencil => self.pencil = false,
            Channel::Ink => self.ink = false,
            Channel::Paint => self.paint = false,
        }
    }
}

/// A frame rate as a fraction, so 24000/1001 stays exact.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fps {
    /// Numerator.
    pub num: u32,
    /// Denominator.
    pub den: u32,
}

impl Fps {
    /// A frame rate of `num`/`den`.
    pub const fn new(num: u32, den: u32) -> Self {
        Self { num, den }
    }

    /// Frames per second as a float.
    pub fn as_f64(self) -> f64 {
        f64::from(self.num) / f64::from(self.den.max(1))
    }

    /// Seconds per frame.
    pub fn frame_seconds(self) -> f64 {
        1.0 / self.as_f64().max(1e-6)
    }

    /// The whole number of frames `seconds` covers, rounded down.
    pub fn frames_for(self, seconds: f64) -> u32 {
        (seconds * self.as_f64()).floor().max(0.0) as u32
    }
}

impl Default for Fps {
    fn default() -> Self {
        Fps::new(24, 1)
    }
}

/// The drawing field: the paper the film is drawn on, in pixels.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    /// Width in pixels.
    pub w: u32,
    /// Height in pixels.
    pub h: u32,
    /// Pixels per inch, for print and for scanning paper.
    pub dpi: f32,
}

impl Field {
    /// A field of `w` by `h` pixels at `dpi`.
    pub const fn new(w: u32, h: u32, dpi: f32) -> Self {
        Self { w, h, dpi }
    }

    /// The field as a size.
    pub fn size(self) -> Size {
        Size::new(self.w, self.h)
    }

    /// A 1920x1080 field at 96 dpi.
    pub fn hd() -> Self {
        Field::new(1920, 1080, 96.0)
    }
}

impl Default for Field {
    fn default() -> Self {
        Field::hd()
    }
}

/// The peg bar: the registration that keeps every sheet aligned.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pegbar {
    /// The centre peg's position in the field.
    pub center: Point,
    /// Distance from the centre peg to each side peg, in pixels.
    pub peg_spacing: f32,
    /// Radius of a peg hole in pixels.
    pub hole_radius: f32,
    /// True when the bar is drawn on the sheet (an Acme-style round centre peg).
    pub visible: bool,
}

impl Default for Pegbar {
    fn default() -> Self {
        Pegbar {
            center: Point::new(960.0, 48.0),
            peg_spacing: 512.0,
            hole_radius: 6.0,
            visible: true,
        }
    }
}

/// What a plane is for. It changes how the interface treats it, not how it renders.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlaneKind {
    /// Painted once and held: sky, ground, a room.
    Background,
    /// The animated subject.
    Character,
    /// Something in front of the subject.
    Overlay,
    /// A guide to draw over, never rendered in the film.
    Reference,
}

/// How a plane combines with the planes behind it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Blend {
    /// Normal alpha compositing.
    Normal,
    /// Multiply, for shadows and paper grain.
    Multiply,
    /// Screen, for light.
    Screen,
    /// Overlay.
    Overlay,
}

/// One run of frames on a plane showing one drawing. A hold is a long exposure.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Exposure {
    /// First frame of the run.
    pub start: u32,
    /// Number of frames the drawing is held for.
    pub len: u32,
    /// The drawing shown, or `None` for an empty run.
    pub drawing: Option<DrawingId>,
}

impl Exposure {
    /// A run of `len` frames from `start` showing `drawing`.
    pub const fn new(start: u32, len: u32, drawing: Option<DrawingId>) -> Self {
        Self {
            start,
            len,
            drawing,
        }
    }

    /// One frame past the end.
    pub fn end(self) -> u32 {
        self.start + self.len
    }

    /// True when `frame` falls inside this run.
    pub fn covers(self, frame: u32) -> bool {
        frame >= self.start && frame < self.end()
    }
}

/// A plane: one layer of the multiplane stack, with its own column on the exposure sheet.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plane {
    /// Identity.
    pub id: PlaneId,
    /// Name shown on the exposure sheet's column header.
    pub name: String,
    /// What the plane is for.
    pub kind: PlaneKind,
    /// Multiplane depth: 1.0 is the camera plane, larger is further away and moves less.
    pub depth: f32,
    /// Plane opacity, 0 to 1.
    pub opacity: f32,
    /// Whether the plane is rendered.
    pub visible: bool,
    /// Whether the plane can be edited.
    pub locked: bool,
    /// How the plane combines with what is behind it.
    pub blend: Blend,
    /// The plane's offset from the peg registration, in pixels.
    pub offset: Point,
    /// The exposure runs, sorted by start and contiguous over the scene.
    pub exposures: Vec<Exposure>,
}

impl Plane {
    /// A new empty plane of `len` frames.
    pub fn new(id: PlaneId, name: impl Into<String>, kind: PlaneKind, len: u32) -> Self {
        Plane {
            id,
            name: name.into(),
            kind,
            depth: 1.0,
            opacity: 1.0,
            visible: true,
            locked: false,
            blend: Blend::Normal,
            offset: Point::new(0.0, 0.0),
            exposures: if len == 0 {
                Vec::new()
            } else {
                vec![Exposure::new(0, len, None)]
            },
        }
    }

    /// The exposure covering `frame`.
    pub fn exposure_at(&self, frame: u32) -> Option<&Exposure> {
        self.exposures.iter().find(|e| e.covers(frame))
    }

    /// The drawing shown on `frame`, if any.
    pub fn drawing_at(&self, frame: u32) -> Option<DrawingId> {
        self.exposure_at(frame).and_then(|e| e.drawing)
    }

    /// Replace `len` frames from `start` with one run showing `drawing`, then re-normalise.
    /// Returns the runs that were removed, for the caller's change notification.
    pub fn splice(&mut self, start: u32, len: u32, drawing: Option<DrawingId>) -> Vec<Exposure> {
        let end = start.saturating_add(len);
        let mut removed = Vec::new();
        let mut kept = Vec::with_capacity(self.exposures.len() + 2);
        for e in self.exposures.drain(..) {
            let e_end = e.end();
            if e_end <= start || e.start >= end {
                kept.push(e);
                continue;
            }
            if e.start < start {
                kept.push(Exposure::new(e.start, start - e.start, e.drawing));
            }
            removed.push(e);
            if e_end > end {
                kept.push(Exposure::new(end, e_end - end, e.drawing));
            }
        }
        if len > 0 {
            kept.push(Exposure::new(start, len, drawing));
        }
        kept.sort_by_key(|e| e.start);
        self.exposures = merge_runs(kept);
        removed
    }

    /// Make the runs sorted, non-overlapping, inside `len`, with gaps filled by empty runs and
    /// neighbouring runs of the same drawing joined. Called after any structural edit.
    pub fn normalise(&mut self, len: u32) {
        let mut out: Vec<Exposure> = Vec::with_capacity(self.exposures.len() + 1);
        for e in self.exposures.drain(..) {
            if e.len == 0 || e.start >= len {
                continue;
            }
            let clipped = Exposure::new(e.start, e.len.min(len - e.start), e.drawing);
            let last_end = out.last().map_or(0, |e| e.end());
            if clipped.start >= last_end {
                if clipped.start > last_end {
                    out.push(Exposure::new(last_end, clipped.start - last_end, None));
                }
                out.push(clipped);
            } else if clipped.end() > last_end {
                // Overlap: what is already there wins, and only the part that reaches past it
                // is kept.
                out.push(Exposure::new(
                    last_end,
                    clipped.end() - last_end,
                    clipped.drawing,
                ));
            }
        }
        let covered = out.last().map_or(0, |e| e.end());
        if covered < len {
            out.push(Exposure::new(covered, len - covered, None));
        }
        self.exposures = merge_runs(out);
    }

    /// Insert `len` frames at `start`, showing `drawing` on them. Everything at or after `start`
    /// moves later. The plane's total length grows by `len`.
    pub fn insert(&mut self, start: u32, len: u32, drawing: Option<DrawingId>) {
        if len == 0 {
            return;
        }
        let mut out = Vec::with_capacity(self.exposures.len() + 2);
        for e in self.exposures.drain(..) {
            if e.end() <= start {
                out.push(e);
            } else if e.start >= start {
                out.push(Exposure::new(e.start + len, e.len, e.drawing));
            } else {
                out.push(Exposure::new(e.start, start - e.start, e.drawing));
                out.push(Exposure::new(start + len, e.end() - start, e.drawing));
            }
        }
        out.push(Exposure::new(start, len, drawing));
        out.sort_by_key(|e| e.start);
        self.exposures = merge_runs(out);
    }

    /// Remove `len` frames from `start`. Everything after moves earlier and the plane's total
    /// length shrinks by `len`.
    pub fn remove_range(&mut self, start: u32, len: u32) {
        if len == 0 {
            return;
        }
        let end = start.saturating_add(len);
        let mut out = Vec::with_capacity(self.exposures.len());
        for e in self.exposures.drain(..) {
            let e_end = e.end();
            if e_end <= start {
                out.push(e);
            } else if e.start >= end {
                out.push(Exposure::new(e.start - len, e.len, e.drawing));
            } else {
                if e.start < start {
                    out.push(Exposure::new(e.start, start - e.start, e.drawing));
                }
                if e_end > end {
                    out.push(Exposure::new(start, e_end - end, e.drawing));
                }
            }
        }
        out.sort_by_key(|e| e.start);
        self.exposures = merge_runs(out);
    }

    /// Every distinct drawing this plane shows, in order of first appearance.
    pub fn drawings(&self) -> Vec<DrawingId> {
        let mut seen = Vec::new();
        for e in &self.exposures {
            if let Some(d) = e.drawing {
                if !seen.contains(&d) {
                    seen.push(d);
                }
            }
        }
        seen
    }
}

fn merge_runs(runs: Vec<Exposure>) -> Vec<Exposure> {
    let mut out: Vec<Exposure> = Vec::with_capacity(runs.len());
    for e in runs {
        if e.len == 0 {
            continue;
        }
        match out.last_mut() {
            Some(last) if last.end() == e.start && last.drawing == e.drawing => last.len += e.len,
            _ => out.push(e),
        }
    }
    out
}

/// Easing between two camera keys.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Ease {
    /// Constant speed.
    Linear,
    /// Stay on the previous key until this one.
    Hold,
    /// Start slow.
    InQuad,
    /// End slow.
    OutQuad,
    /// Slow at both ends.
    InOutQuad,
    /// Start very slow.
    InCubic,
    /// End very slow.
    OutCubic,
    /// Very slow at both ends.
    InOutCubic,
    /// The gentlest of the standard curves.
    InOutSine,
}

impl Ease {
    /// The eased position for `t` in 0..=1.
    pub fn apply(self, t: f32) -> f32 {
        let t = t.clamp(0.0, 1.0);
        match self {
            Ease::Linear => t,
            Ease::Hold => 0.0,
            Ease::InQuad => t * t,
            Ease::OutQuad => 1.0 - (1.0 - t) * (1.0 - t),
            Ease::InOutQuad => {
                if t < 0.5 {
                    2.0 * t * t
                } else {
                    1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
                }
            }
            Ease::InCubic => t * t * t,
            Ease::OutCubic => 1.0 - (1.0 - t).powi(3),
            Ease::InOutCubic => {
                if t < 0.5 {
                    4.0 * t * t * t
                } else {
                    1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
                }
            }
            Ease::InOutSine => -(std::f32::consts::PI * t).cos() / 2.0 + 0.5,
        }
    }
}

/// One camera key: where the camera is on a frame.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraKey {
    /// The frame this key sits on.
    pub frame: u32,
    /// Camera centre in field pixels.
    pub x: f32,
    /// Camera centre in field pixels.
    pub y: f32,
    /// Zoom: 1.0 frames the whole field, 2.0 is twice as close.
    pub zoom: f32,
    /// Rotation in degrees, clockwise.
    pub rotation: f32,
    /// How the camera travels from the previous key to this one.
    pub ease: Ease,
}

impl CameraKey {
    /// A key at the field's centre with no zoom or rotation.
    pub fn home(frame: u32, field: Field) -> Self {
        CameraKey {
            frame,
            x: field.w as f32 / 2.0,
            y: field.h as f32 / 2.0,
            zoom: 1.0,
            rotation: 0.0,
            ease: Ease::InOutSine,
        }
    }
}

/// The camera's track over a scene, and the guides drawn over the field.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraTrack {
    /// Keys sorted by frame. The first key's ease is ignored.
    pub keys: Vec<CameraKey>,
    /// Which field guide to draw: 12 or 16 fields, or 0 for none.
    pub guide_fields: u8,
    /// Action-safe margin as a fraction of the frame, 0 to 0.5.
    pub safe_action: f32,
    /// Title-safe margin as a fraction of the frame, 0 to 0.5.
    pub safe_title: f32,
    /// Whether guides are drawn in the editor (never in an export).
    pub show_guides: bool,
}

impl CameraTrack {
    /// A track with a single home key on frame 0.
    pub fn home(field: Field) -> Self {
        CameraTrack {
            keys: vec![CameraKey::home(0, field)],
            guide_fields: 12,
            safe_action: 0.05,
            safe_title: 0.1,
            show_guides: false,
        }
    }

    /// The camera on `frame`, interpolated between the surrounding keys.
    pub fn pose_at(&self, frame: u32) -> CameraPose {
        let keys = &self.keys;
        if keys.is_empty() {
            return CameraPose::default();
        }
        let after = keys.iter().position(|k| k.frame >= frame);
        match after {
            None => pose_of(&keys[keys.len() - 1]),
            Some(0) => pose_of(&keys[0]),
            Some(i) => {
                let a = &keys[i - 1];
                let b = &keys[i];
                if b.frame == a.frame {
                    return pose_of(b);
                }
                let t = (frame - a.frame) as f32 / (b.frame - a.frame) as f32;
                let e = b.ease.apply(t);
                CameraPose {
                    x: a.x + (b.x - a.x) * e,
                    y: a.y + (b.y - a.y) * e,
                    zoom: a.zoom + (b.zoom - a.zoom) * e,
                    rotation: a.rotation + (b.rotation - a.rotation) * e,
                }
            }
        }
    }
}

fn pose_of(key: &CameraKey) -> CameraPose {
    CameraPose {
        x: key.x,
        y: key.y,
        zoom: key.zoom,
        rotation: key.rotation,
    }
}

/// Where the camera is: centre, zoom and rotation.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraPose {
    /// Camera centre in field pixels.
    pub x: f32,
    /// Camera centre in field pixels.
    pub y: f32,
    /// Zoom, 1.0 frames the whole field.
    pub zoom: f32,
    /// Rotation in degrees, clockwise.
    pub rotation: f32,
}

/// A mark on the exposure sheet: dialogue, a sound effect, a mouth shape, a note.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CueKind {
    /// A line of dialogue.
    Dialogue,
    /// A sound effect.
    Sfx,
    /// A musical hit.
    Music,
    /// A mouth shape, for lip-sync.
    Viseme,
    /// A note to the animator.
    Note,
}

/// A mouth shape. The set is small on purpose: it maps to what a mouth drawing looks like.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Viseme {
    /// Mouth closed and relaxed.
    Rest,
    /// Wide open: "ah".
    Ah,
    /// Spread: "ee".
    Ee,
    /// Rounded: "oh".
    Oh,
    /// Tight round: "oo".
    Oo,
    /// Closed lips: "m", "b", "p".
    Closed,
    /// Lower lip under teeth: "f", "v".
    Teeth,
    /// Tongue visible: "l", "th", "d".
    Tongue,
}

impl Viseme {
    /// The viseme for a phoneme-ish letter or digraph, or `None` when it is silent.
    pub fn for_sound(sound: &str) -> Option<Viseme> {
        let s = sound.to_ascii_lowercase();
        Some(match s.as_str() {
            "a" | "ah" | "aa" | "ae" | "ar" => Viseme::Ah,
            "e" | "ee" | "ea" | "i" | "ie" | "y" => Viseme::Ee,
            "o" | "oh" | "oa" | "aw" | "or" => Viseme::Oh,
            "u" | "oo" | "ou" | "ow" | "w" => Viseme::Oo,
            "m" | "b" | "p" => Viseme::Closed,
            "f" | "v" => Viseme::Teeth,
            "l" | "th" | "d" | "t" | "n" => Viseme::Tongue,
            _ => return None,
        })
    }
}

/// A mark on the exposure sheet at one frame.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    /// Identity.
    pub id: CueId,
    /// The frame the cue sits on.
    pub frame: u32,
    /// What kind of cue it is.
    pub kind: CueKind,
    /// The text: the line, the effect's name, the note.
    pub text: String,
    /// The mouth shape, when `kind` is [`CueKind::Viseme`].
    pub viseme: Option<Viseme>,
}

/// A scene: one cut, with its exposure sheet, its planes, its camera and its cues.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    /// Identity.
    pub id: SceneId,
    /// Name shown on the film strip.
    pub name: String,
    /// Length in frames.
    pub length: u32,
    /// The planes, back to front.
    pub planes: Vec<Plane>,
    /// The camera track.
    pub camera: CameraTrack,
    /// Cues, sorted by frame.
    pub cues: Vec<Cue>,
    /// The colour behind everything, when the paper is not the background.
    pub background: Option<Color>,
}

impl Scene {
    /// A scene of `length` frames with one character plane and a home camera.
    pub fn new(id: SceneId, name: impl Into<String>, length: u32, field: Field) -> Self {
        Scene {
            id,
            name: name.into(),
            length,
            planes: vec![Plane::new(
                PlaneId(1),
                "Character",
                PlaneKind::Character,
                length,
            )],
            camera: CameraTrack::home(field),
            cues: Vec::new(),
            background: None,
        }
    }

    /// The plane with this id.
    pub fn plane(&self, id: PlaneId) -> Option<&Plane> {
        self.planes.iter().find(|p| p.id == id)
    }

    /// The plane with this id, mutably.
    pub fn plane_mut(&mut self, id: PlaneId) -> Option<&mut Plane> {
        self.planes.iter_mut().find(|p| p.id == id)
    }

    /// Move camera keys and cues at or after `at` by `by` frames, dropping any that fall before
    /// frame 0. Used when frames are inserted or removed.
    pub fn shift_marks(&mut self, at: u32, by: i32) {
        let moved = |frame: u32| -> Option<u32> {
            let next = i64::from(frame) + i64::from(by);
            (next >= 0).then_some(next as u32)
        };
        let mut keys: Vec<CameraKey> = Vec::with_capacity(self.camera.keys.len());
        for key in &self.camera.keys {
            if key.frame < at {
                keys.push(*key);
            } else if let Some(frame) = moved(key.frame) {
                keys.push(CameraKey { frame, ..*key });
            }
        }
        keys.sort_by_key(|k| k.frame);
        self.camera.keys = keys;

        let mut cues: Vec<Cue> = Vec::with_capacity(self.cues.len());
        for cue in &self.cues {
            if cue.frame < at {
                cues.push(cue.clone());
            } else if let Some(frame) = moved(cue.frame) {
                cues.push(Cue {
                    frame,
                    ..cue.clone()
                });
            }
        }
        cues.sort_by_key(|c| c.frame);
        self.cues = cues;
    }

    /// Change the scene's length, keeping every plane covering it and dropping what falls off
    /// the end.
    pub fn set_length(&mut self, length: u32) {
        self.length = length;
        for plane in &mut self.planes {
            plane.normalise(length);
        }
        self.camera.keys.retain(|k| k.frame < length.max(1));
        if self.camera.keys.is_empty() {
            self.camera.keys.push(CameraKey::home(0, Field::hd()));
        }
        self.cues.retain(|c| c.frame < length.max(1));
    }
}

/// A drawing's metadata. The pixels live in a [`crate::traits::RasterStore`], which is also the
/// only place that knows which channels exist: a drawing's channel set is derived from the store
/// so the two can never disagree.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Drawing {
    /// Identity.
    pub id: DrawingId,
    /// The number on the sheet, such as `A12`.
    pub name: String,
    /// Canvas size in pixels. Only a raster resize changes this.
    pub size: Size,
    /// The drawing's offset from the peg registration, for paper that slipped.
    pub peg_offset: Point,
    /// Free text.
    pub notes: String,
}

impl Drawing {
    /// A blank drawing of `size`.
    pub fn new(id: DrawingId, name: impl Into<String>, size: Size) -> Self {
        Drawing {
            id,
            name: name.into(),
            size,
            peg_offset: Point::new(0.0, 0.0),
            notes: String::new(),
        }
    }

    /// The fields an undo op owns: everything except identity and size.
    pub fn meta(&self) -> DrawingMeta {
        DrawingMeta {
            name: self.name.clone(),
            notes: self.notes.clone(),
            peg_offset: self.peg_offset,
        }
    }
}

/// The parts of a drawing an undo op may change. Size is owned by raster resize ops, so it is
/// deliberately absent.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingMeta {
    /// The number on the sheet.
    pub name: String,
    /// Free text.
    pub notes: String,
    /// Offset from the peg registration.
    pub peg_offset: Point,
}

/// One clip of sound on a track.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundClip {
    /// Identity.
    pub id: ClipId,
    /// Which loaded sound this clip plays.
    pub sound: SoundId,
    /// The frame the clip starts on.
    pub start_frame: u32,
    /// Where in the sound the clip starts, in seconds.
    pub offset_s: f32,
    /// How much of the sound the clip plays, in seconds.
    pub len_s: f32,
    /// Clip gain, 0 to 2.
    pub gain: f32,
    /// Fade in, in seconds.
    pub fade_in_s: f32,
    /// Fade out, in seconds.
    pub fade_out_s: f32,
}

/// One sound track: a row of clips with a gain, a pan and a mute.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundTrack {
    /// Identity.
    pub id: TrackId,
    /// Name shown beside the track.
    pub name: String,
    /// Track gain, 0 to 2.
    pub gain: f32,
    /// Pan, -1 (left) to 1 (right).
    pub pan: f32,
    /// Whether the track is silent.
    pub muted: bool,
    /// Clips, sorted by start frame.
    pub clips: Vec<SoundClip>,
}

impl SoundTrack {
    /// An empty track.
    pub fn new(id: TrackId, name: impl Into<String>) -> Self {
        SoundTrack {
            id,
            name: name.into(),
            gain: 1.0,
            pan: 0.0,
            muted: false,
            clips: Vec::new(),
        }
    }
}

/// A film's sound: its tracks.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sound {
    /// Tracks, in order.
    pub tracks: Vec<SoundTrack>,
}

/// A named colour in a palette.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Swatch {
    /// Name, such as `Skin light`.
    pub name: String,
    /// The colour.
    pub color: Color,
}

/// A palette: the film's colour model.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Palette {
    /// Identity.
    pub id: PaletteId,
    /// Name.
    pub name: String,
    /// Swatches, in order.
    pub swatches: Vec<Swatch>,
}

impl Palette {
    /// An empty palette.
    pub fn new(id: PaletteId, name: impl Into<String>) -> Self {
        Palette {
            id,
            name: name.into(),
            swatches: Vec::new(),
        }
    }
}

/// How a brush tip is shaped.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TipShape {
    /// A soft or hard circle.
    Round,
    /// A square.
    Square,
    /// An ellipse, flattened by `aspect` and turned by `angle`.
    Ellipse,
    /// An image tip.
    Image,
}

/// How a brush lays pigment down.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrushMode {
    /// Normal painting.
    Normal,
    /// Erase towards transparent.
    Erase,
    /// Drag existing pigment along the stroke.
    Smudge,
    /// Darken what is underneath.
    Multiply,
    /// Lighten what is underneath.
    Screen,
}

/// A brush preset: everything the engine needs to lay a stroke, and everything the brush
/// editor shows.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Brush {
    /// Identity.
    pub id: BrushId,
    /// Name shown in the brush list.
    pub name: String,
    /// Tip shape.
    pub shape: TipShape,
    /// Tip image, when `shape` is [`TipShape::Image`].
    pub tip_image: Option<TipImageId>,
    /// Tip hardness, 0 (soft) to 1 (hard).
    pub hardness: f32,
    /// Tip aspect: 1 is round, lower is flatter.
    pub aspect: f32,
    /// Tip angle in degrees.
    pub angle: f32,
    /// Diameter in pixels at full pressure.
    pub size: f32,
    /// Diameter in pixels at zero pressure.
    pub min_size: f32,
    /// Maximum opacity, 0 to 1.
    pub opacity: f32,
    /// Pigment flow per stamp, 0 to 1.
    pub flow: f32,
    /// Distance between stamps as a fraction of the tip size.
    pub spacing: f32,
    /// How much pressure drives size, 0 to 1.
    pub size_from_pressure: f32,
    /// How much pressure drives opacity, 0 to 1.
    pub opacity_from_pressure: f32,
    /// How much tilt drives size, 0 to 1.
    pub size_from_tilt: f32,
    /// Cubic Bezier control points `(x1, y1, x2, y2)` mapping pressure to response.
    pub pressure_curve: [f32; 4],
    /// Stroke smoothing, 0 (off) to 1 (very lazy).
    pub stabiliser: f32,
    /// Random size jitter, 0 to 1.
    pub jitter: f32,
    /// Random position scatter, as a fraction of the tip size.
    pub scatter: f32,
    /// Grain strength, 0 to 1.
    pub grain: f32,
    /// Grain texture.
    pub texture: Option<TextureId>,
    /// How the brush lays pigment down.
    pub mode: BrushMode,
    /// Smudge strength, 0 to 1, when the mode is [`BrushMode::Smudge`].
    pub wet: f32,
}

impl Brush {
    /// A plain round pencil: hard, opaque, pressure-driven size.
    pub fn pencil(id: BrushId) -> Self {
        Brush {
            id,
            name: "Pencil".to_string(),
            shape: TipShape::Round,
            tip_image: None,
            hardness: 0.85,
            aspect: 1.0,
            angle: 0.0,
            size: 6.0,
            min_size: 1.5,
            opacity: 0.92,
            flow: 1.0,
            spacing: 0.08,
            size_from_pressure: 0.75,
            opacity_from_pressure: 0.35,
            size_from_tilt: 0.0,
            pressure_curve: [0.25, 0.25, 0.75, 0.75],
            stabiliser: 0.25,
            jitter: 0.05,
            scatter: 0.0,
            grain: 0.35,
            texture: None,
            mode: BrushMode::Normal,
            wet: 0.0,
        }
    }

    /// A soft round eraser.
    pub fn eraser(id: BrushId) -> Self {
        Brush {
            name: "Eraser".to_string(),
            mode: BrushMode::Erase,
            hardness: 0.6,
            size: 18.0,
            min_size: 6.0,
            opacity: 1.0,
            grain: 0.0,
            jitter: 0.0,
            stabiliser: 0.15,
            ..Brush::pencil(id)
        }
    }
}

/// What the pointer is: a pen reports pressure and tilt, a mouse reports neither.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PointerKind {
    /// A stylus.
    Pen,
    /// A mouse or trackpad.
    Mouse,
    /// A finger.
    Touch,
    /// An eraser end of a stylus.
    Eraser,
}

/// One pointer sample: where the pointer is and how hard it is pressing.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    /// Position in film pixels.
    pub x: f32,
    /// Position in film pixels.
    pub y: f32,
    /// Pressure, 0 to 1. A mouse reports 0.5.
    pub pressure: f32,
    /// Tilt along x, in degrees, -90 to 90.
    pub tilt_x: f32,
    /// Tilt along y, in degrees, -90 to 90.
    pub tilt_y: f32,
    /// Milliseconds since the stroke began.
    pub time_ms: f64,
    /// What the pointer is.
    pub pointer: PointerKind,
}

impl Sample {
    /// A mouse sample at `(x, y)` with half pressure.
    pub fn mouse(x: f32, y: f32, time_ms: f64) -> Self {
        Sample {
            x,
            y,
            pressure: 0.5,
            tilt_x: 0.0,
            tilt_y: 0.0,
            time_ms,
            pointer: PointerKind::Mouse,
        }
    }
}

/// How the onion skin tints the frames around the current one.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnionSkin {
    /// How many frames before the current one to show.
    pub before: u8,
    /// How many frames after the current one to show.
    pub after: u8,
    /// Opacity of the nearest ghost, 0 to 1; further ghosts fade from here.
    pub opacity: f32,
    /// Tint for earlier frames.
    pub previous: Color,
    /// Tint for later frames.
    pub next: Color,
    /// Whether ghosts come from every plane or only the plane being drawn on.
    pub all_planes: bool,
}

impl Default for OnionSkin {
    fn default() -> Self {
        OnionSkin {
            before: 2,
            after: 1,
            opacity: 0.35,
            previous: Color::rgb(64, 132, 214),
            next: Color::rgb(214, 96, 64),
            all_planes: true,
        }
    }
}

/// Editor state that is saved with the film so it reopens where it was left.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmSettings {
    /// The onion skin.
    pub onion: OnionSkin,
    /// Whether playback loops.
    pub loop_playback: bool,
    /// The frame range playback is limited to, if any.
    pub play_range: Option<(u32, u32)>,
    /// Whether the peg bar is drawn on the field.
    pub show_pegbar: bool,
    /// Whether the field guide is drawn.
    pub show_field: bool,
    /// Whether pointer speed stands in for pressure when the pointer has none.
    pub simulate_pressure: bool,
    /// The scene being edited.
    pub active_scene: SceneId,
    /// The plane being drawn on.
    pub active_plane: PlaneId,
    /// The channel being drawn on.
    pub active_channel: Channel,
    /// The brush in hand.
    pub active_brush: Option<BrushId>,
}

impl FilmSettings {
    /// Defaults for a new film with one scene and one plane.
    pub fn new(scene: SceneId, plane: PlaneId) -> Self {
        FilmSettings {
            onion: OnionSkin::default(),
            loop_playback: true,
            play_range: None,
            show_pegbar: true,
            show_field: true,
            simulate_pressure: true,
            active_scene: scene,
            active_plane: plane,
            active_channel: Channel::Pencil,
            active_brush: None,
        }
    }
}

/// Title, author and dates.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmMeta {
    /// Title.
    pub title: String,
    /// Who made it.
    pub author: String,
    /// Unix seconds when the film was created.
    pub created_unix: i64,
    /// Unix seconds when the film was last changed.
    pub modified_unix: i64,
    /// Free text.
    pub notes: String,
}

/// How serious a validation issue is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    /// The film will not render correctly.
    Error,
    /// The film renders, but something is off.
    Warning,
}

/// One thing a validator found.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    /// How serious it is.
    pub severity: Severity,
    /// What is wrong, in a sentence a person can act on.
    pub message: String,
    /// Where: the scene.
    pub scene: Option<SceneId>,
    /// Where: the plane.
    pub plane: Option<PlaneId>,
    /// Where: the frame.
    pub frame: Option<u32>,
}

/// A film: the whole document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Film {
    /// File format version.
    pub format: u32,
    /// Identity.
    pub id: FilmId,
    /// Title, author, dates.
    pub meta: FilmMeta,
    /// Frame rate.
    pub fps: Fps,
    /// The drawing field.
    pub field: Field,
    /// The peg bar.
    pub pegbar: Pegbar,
    /// The paper stock, if any.
    pub paper: Option<PaperId>,
    /// The colour model.
    pub palette: Palette,
    /// The scenes, in order.
    pub scenes: Vec<Scene>,
    /// Every drawing's metadata.
    pub drawings: Vec<Drawing>,
    /// The sound.
    pub sound: Sound,
    /// Editor state.
    pub settings: FilmSettings,
}

impl Film {
    /// A new film with one scene of `length` frames and one character plane.
    pub fn new(title: impl Into<String>, fps: Fps, field: Field, length: u32) -> Film {
        let scene = Scene::new(SceneId(1), "Scene 1", length, field);
        let plane = scene.planes[0].id;
        Film {
            format: FORMAT_VERSION,
            id: FilmId(1),
            meta: FilmMeta {
                title: title.into(),
                ..FilmMeta::default()
            },
            fps,
            field,
            pegbar: Pegbar {
                center: Point::new(field.w as f32 / 2.0, 48.0),
                ..Pegbar::default()
            },
            paper: None,
            palette: Palette::new(PaletteId(1), "Palette"),
            scenes: vec![scene],
            drawings: Vec::new(),
            sound: Sound::default(),
            settings: FilmSettings::new(SceneId(1), plane),
        }
    }

    /// The scene with this id.
    pub fn scene(&self, id: SceneId) -> Option<&Scene> {
        self.scenes.iter().find(|s| s.id == id)
    }

    /// The scene with this id, mutably.
    pub fn scene_mut(&mut self, id: SceneId) -> Option<&mut Scene> {
        self.scenes.iter_mut().find(|s| s.id == id)
    }

    /// The drawing with this id.
    pub fn drawing(&self, id: DrawingId) -> Option<&Drawing> {
        self.drawings.iter().find(|d| d.id == id)
    }

    /// The drawing with this id, mutably.
    pub fn drawing_mut(&mut self, id: DrawingId) -> Option<&mut Drawing> {
        self.drawings.iter_mut().find(|d| d.id == id)
    }

    /// The plane with this id inside a scene.
    pub fn plane(&self, scene: SceneId, plane: PlaneId) -> Option<&Plane> {
        self.scene(scene)?.plane(plane)
    }

    /// The plane with this id inside a scene, mutably.
    pub fn plane_mut(&mut self, scene: SceneId, plane: PlaneId) -> Option<&mut Plane> {
        self.scene_mut(scene)?.plane_mut(plane)
    }

    /// The number of frames in a scene.
    pub fn scene_len(&self, scene: SceneId) -> u32 {
        self.scene(scene).map_or(0, |s| s.length)
    }

    /// The number of frames in the whole film.
    pub fn total_frames(&self) -> u32 {
        self.scenes.iter().map(|s| s.length).sum()
    }

    /// The first global frame of a scene.
    pub fn scene_start(&self, scene: SceneId) -> u32 {
        let mut at = 0;
        for s in &self.scenes {
            if s.id == scene {
                return at;
            }
            at += s.length;
        }
        at
    }

    /// The scene and local frame for a global frame number.
    pub fn locate(&self, global_frame: u32) -> Option<(SceneId, u32)> {
        let mut at = 0;
        for s in &self.scenes {
            if global_frame < at + s.length {
                return Some((s.id, global_frame - at));
            }
            at += s.length;
        }
        None
    }

    /// The next free id of a kind, counting from the largest in use.
    pub fn next_drawing_id(&self) -> DrawingId {
        DrawingId(self.drawings.iter().map(|d| d.id.0).max().unwrap_or(0) + 1)
    }

    /// The next free scene id.
    pub fn next_scene_id(&self) -> SceneId {
        SceneId(self.scenes.iter().map(|s| s.id.0).max().unwrap_or(0) + 1)
    }

    /// The next free plane id across every scene.
    pub fn next_plane_id(&self) -> PlaneId {
        PlaneId(
            self.scenes
                .iter()
                .flat_map(|s| s.planes.iter().map(|p| p.id.0))
                .max()
                .unwrap_or(0)
                + 1,
        )
    }

    /// The next free cue id across every scene.
    pub fn next_cue_id(&self) -> CueId {
        CueId(
            self.scenes
                .iter()
                .flat_map(|s| s.cues.iter().map(|c| c.id.0))
                .max()
                .unwrap_or(0)
                + 1,
        )
    }

    /// The next free track id.
    pub fn next_track_id(&self) -> TrackId {
        TrackId(self.sound.tracks.iter().map(|t| t.id.0).max().unwrap_or(0) + 1)
    }

    /// The next free sound id.
    pub fn next_sound_id(&self) -> SoundId {
        SoundId(
            self.sound
                .tracks
                .iter()
                .flat_map(|t| t.clips.iter().map(|c| c.sound.0))
                .max()
                .unwrap_or(0)
                + 1,
        )
    }

    /// The next free clip id.
    pub fn next_clip_id(&self) -> ClipId {
        ClipId(
            self.sound
                .tracks
                .iter()
                .flat_map(|t| t.clips.iter().map(|c| c.id.0))
                .max()
                .unwrap_or(0)
                + 1,
        )
    }

    /// Every drawing shown anywhere in the film, without repeats.
    pub fn used_drawings(&self) -> Vec<DrawingId> {
        let mut out = Vec::new();
        for scene in &self.scenes {
            for plane in &scene.planes {
                for d in plane.drawings() {
                    if !out.contains(&d) {
                        out.push(d);
                    }
                }
            }
        }
        out
    }

    /// Check the invariants the rest of the code relies on. Returns every problem found.
    pub fn validate(&self) -> Vec<Issue> {
        let mut issues = Vec::new();
        if self.scenes.is_empty() {
            issues.push(Issue {
                severity: Severity::Error,
                message: "The film has no scenes.".to_string(),
                scene: None,
                plane: None,
                frame: None,
            });
        }
        if self.fps.num == 0 || self.fps.den == 0 {
            issues.push(Issue {
                severity: Severity::Error,
                message: "The frame rate is zero.".to_string(),
                scene: None,
                plane: None,
                frame: None,
            });
        }
        for scene in &self.scenes {
            if scene.length == 0 {
                issues.push(Issue {
                    severity: Severity::Warning,
                    message: format!("Scene \"{}\" has no frames.", scene.name),
                    scene: Some(scene.id),
                    plane: None,
                    frame: None,
                });
            }
            if scene.planes.is_empty() {
                issues.push(Issue {
                    severity: Severity::Warning,
                    message: format!("Scene \"{}\" has no planes.", scene.name),
                    scene: Some(scene.id),
                    plane: None,
                    frame: None,
                });
            }
            for plane in &scene.planes {
                let mut expected = 0u32;
                for e in &plane.exposures {
                    if e.len == 0 {
                        issues.push(Issue {
                            severity: Severity::Error,
                            message: format!(
                                "Plane \"{}\" has an empty run at frame {}.",
                                plane.name, e.start
                            ),
                            scene: Some(scene.id),
                            plane: Some(plane.id),
                            frame: Some(e.start),
                        });
                    }
                    if e.start != expected {
                        issues.push(Issue {
                            severity: Severity::Error,
                            message: format!(
                                "Plane \"{}\" has a gap or overlap at frame {}.",
                                plane.name, expected
                            ),
                            scene: Some(scene.id),
                            plane: Some(plane.id),
                            frame: Some(expected),
                        });
                    }
                    expected = e.start.saturating_add(e.len);
                    if let Some(d) = e.drawing {
                        if self.drawing(d).is_none() {
                            issues.push(Issue {
                                severity: Severity::Error,
                                message: format!(
                                    "Plane \"{}\" shows drawing {} at frame {}, which is not in the film.",
                                    plane.name, d, e.start
                                ),
                                scene: Some(scene.id),
                                plane: Some(plane.id),
                                frame: Some(e.start),
                            });
                        }
                    }
                }
                if expected != scene.length {
                    issues.push(Issue {
                        severity: Severity::Error,
                        message: format!(
                            "Plane \"{}\" covers {} frames but the scene is {}.",
                            plane.name, expected, scene.length
                        ),
                        scene: Some(scene.id),
                        plane: Some(plane.id),
                        frame: None,
                    });
                }
            }
            for key in &scene.camera.keys {
                if key.frame >= scene.length.max(1) {
                    issues.push(Issue {
                        severity: Severity::Warning,
                        message: format!(
                            "A camera key sits on frame {}, past the scene's end.",
                            key.frame
                        ),
                        scene: Some(scene.id),
                        plane: None,
                        frame: Some(key.frame),
                    });
                }
            }
        }
        issues
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plane() -> Plane {
        Plane::new(PlaneId(1), "Character", PlaneKind::Character, 24)
    }

    #[test]
    fn splice_replaces_a_range_and_keeps_runs_contiguous() {
        let mut p = plane();
        p.splice(4, 8, Some(DrawingId(7)));
        assert_eq!(p.exposures.len(), 3);
        assert_eq!(p.drawing_at(3), None);
        assert_eq!(p.drawing_at(4), Some(DrawingId(7)));
        assert_eq!(p.drawing_at(11), Some(DrawingId(7)));
        assert_eq!(p.drawing_at(12), None);
        assert_eq!(p.exposures[1], Exposure::new(4, 8, Some(DrawingId(7))));
    }

    #[test]
    fn splice_splits_a_run_it_partly_covers() {
        let mut p = plane();
        p.splice(0, 24, Some(DrawingId(1)));
        p.splice(8, 4, Some(DrawingId(2)));
        assert_eq!(
            p.exposures,
            vec![
                Exposure::new(0, 8, Some(DrawingId(1))),
                Exposure::new(8, 4, Some(DrawingId(2))),
                Exposure::new(12, 12, Some(DrawingId(1))),
            ]
        );
        assert_eq!(p.drawings(), vec![DrawingId(1), DrawingId(2)]);
    }

    #[test]
    fn splice_joins_neighbouring_runs_of_the_same_drawing() {
        let mut p = plane();
        p.splice(0, 4, Some(DrawingId(3)));
        p.splice(4, 4, Some(DrawingId(3)));
        assert_eq!(
            p.exposures,
            vec![
                Exposure::new(0, 8, Some(DrawingId(3))),
                Exposure::new(8, 16, None),
            ]
        );
    }

    #[test]
    fn normalise_fills_gaps_and_trims_the_end() {
        let mut p = Plane {
            exposures: vec![Exposure::new(4, 4, Some(DrawingId(1)))],
            ..plane()
        };
        p.normalise(10);
        assert_eq!(
            p.exposures,
            vec![
                Exposure::new(0, 4, None),
                Exposure::new(4, 4, Some(DrawingId(1))),
                Exposure::new(8, 2, None),
            ]
        );
    }

    #[test]
    fn remove_range_moves_later_runs_earlier() {
        let mut p = plane();
        p.splice(8, 4, Some(DrawingId(1)));
        p.splice(16, 4, Some(DrawingId(2)));
        p.remove_range(4, 3);
        // Both runs moved three frames earlier; the run that spanned the cut kept its tail.
        assert_eq!(p.drawing_at(5), Some(DrawingId(1)));
        assert_eq!(p.drawing_at(8), Some(DrawingId(1)));
        assert_eq!(p.drawing_at(9), None);
        assert_eq!(p.drawing_at(13), Some(DrawingId(2)));
        assert_eq!(p.drawing_at(16), Some(DrawingId(2)));
        assert_eq!(p.exposures.last().map(|e| e.end()), Some(21));
    }

    #[test]
    fn insert_and_remove_range_move_the_runs() {
        let mut p = plane();
        p.splice(0, 24, Some(DrawingId(1)));
        p.insert(10, 4, Some(DrawingId(2)));
        assert_eq!(
            p.exposures,
            vec![
                Exposure::new(0, 10, Some(DrawingId(1))),
                Exposure::new(10, 4, Some(DrawingId(2))),
                Exposure::new(14, 14, Some(DrawingId(1))),
            ]
        );
        assert_eq!(p.exposures.last().map(|e| e.end()), Some(28));

        p.remove_range(10, 4);
        assert_eq!(p.exposures, vec![Exposure::new(0, 24, Some(DrawingId(1)))]);
    }

    #[test]
    fn insert_inside_a_run_splits_it_and_remove_inside_a_run_shortens_it() {
        let mut p = plane();
        p.splice(0, 24, Some(DrawingId(5)));
        p.insert(6, 2, None);
        assert_eq!(p.drawing_at(5), Some(DrawingId(5)));
        assert_eq!(p.drawing_at(6), None);
        assert_eq!(p.drawing_at(8), Some(DrawingId(5)));
        p.remove_range(6, 2);
        assert_eq!(p.exposures, vec![Exposure::new(0, 24, Some(DrawingId(5)))]);
    }

    #[test]
    fn shift_marks_moves_keys_and_cues_after_the_cut() {
        let mut scene = Scene::new(SceneId(1), "S", 24, Field::hd());
        scene.camera.keys.push(CameraKey {
            frame: 12,
            ..CameraKey::home(12, Field::hd())
        });
        scene.cues.push(Cue {
            id: CueId(1),
            frame: 4,
            kind: CueKind::Note,
            text: "before".to_string(),
            viseme: None,
        });
        scene.cues.push(Cue {
            id: CueId(2),
            frame: 12,
            kind: CueKind::Note,
            text: "after".to_string(),
            viseme: None,
        });
        scene.shift_marks(10, 4);
        assert_eq!(
            scene
                .camera
                .keys
                .iter()
                .map(|k| k.frame)
                .collect::<Vec<_>>(),
            vec![0, 16]
        );
        assert_eq!(
            scene.cues.iter().map(|c| c.frame).collect::<Vec<_>>(),
            vec![4, 16]
        );
        scene.shift_marks(10, -20);
        assert_eq!(
            scene
                .camera
                .keys
                .iter()
                .map(|k| k.frame)
                .collect::<Vec<_>>(),
            vec![0]
        );
        assert_eq!(
            scene.cues.iter().map(|c| c.frame).collect::<Vec<_>>(),
            vec![4]
        );
    }

    #[test]
    fn camera_holds_before_the_first_key_and_after_the_last() {
        let field = Field::new(1000, 1000, 96.0);
        let mut track = CameraTrack::home(field);
        track.keys.push(CameraKey {
            frame: 10,
            x: 600.0,
            y: 500.0,
            zoom: 2.0,
            rotation: 0.0,
            ease: Ease::Linear,
        });
        assert_eq!(track.pose_at(0).zoom, 1.0);
        // Halfway from x=500 (the field centre) to x=600, linear.
        assert_eq!(track.pose_at(5).x, 550.0);
        assert_eq!(track.pose_at(20).zoom, 2.0);
    }

    #[test]
    fn film_round_trips_through_json() {
        let mut film = Film::new("Test", Fps::new(24, 1), Field::hd(), 48);
        film.drawings
            .push(Drawing::new(DrawingId(1), "A1", film.field.size()));
        film.scenes[0].planes[0].splice(0, 2, Some(DrawingId(1)));
        let json = serde_json::to_string(&film).expect("serialise");
        let back: Film = serde_json::from_str(&json).expect("deserialise");
        assert_eq!(film, back);
        assert!(back.validate().is_empty(), "{:?}", back.validate());
        assert!(json.contains("\"activeScene\""), "json uses camelCase");
    }

    #[test]
    fn locate_maps_global_frames_to_scenes() {
        let mut film = Film::new("Test", Fps::new(24, 1), Field::hd(), 10);
        let second = Scene::new(SceneId(2), "Scene 2", 5, film.field);
        film.scenes.push(second);
        assert_eq!(film.total_frames(), 15);
        assert_eq!(film.locate(9), Some((SceneId(1), 9)));
        assert_eq!(film.locate(10), Some((SceneId(2), 0)));
        assert_eq!(film.locate(15), None);
        assert_eq!(film.scene_start(SceneId(2)), 10);
    }

    #[test]
    fn validate_reports_a_missing_drawing() {
        let mut film = Film::new("Test", Fps::new(24, 1), Field::hd(), 12);
        film.scenes[0].planes[0].splice(0, 4, Some(DrawingId(9)));
        let issues = film.validate();
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].severity, Severity::Error);
    }

    #[test]
    fn ease_endpoints_are_fixed() {
        for ease in [
            Ease::Linear,
            Ease::InQuad,
            Ease::OutQuad,
            Ease::InOutQuad,
            Ease::InCubic,
            Ease::OutCubic,
            Ease::InOutCubic,
            Ease::InOutSine,
        ] {
            assert!(ease.apply(0.0).abs() < 1e-6, "{ease:?} at 0");
            assert!((ease.apply(1.0) - 1.0).abs() < 1e-6, "{ease:?} at 1");
        }
        assert_eq!(Ease::Hold.apply(1.0), 0.0);
    }
}
