//! Typed identifiers. Every id is a small counter, so JSON numbers are safe in JavaScript.

use serde::{Deserialize, Serialize};

macro_rules! id_type {
    ($($(#[$doc:meta])* $name:ident),* $(,)?) => {
        $(
            $(#[$doc])*
            #[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
            #[serde(transparent)]
            pub struct $name(pub u64);

            impl $name {
                /// The id as a plain number.
                pub const fn raw(self) -> u64 {
                    self.0
                }
            }

            impl std::fmt::Display for $name {
                fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                    write!(f, "{}", self.0)
                }
            }
        )*
    };
}

id_type!(
    /// Identifies a film.
    FilmId,
    /// Identifies a scene (a cut) inside a film.
    SceneId,
    /// Identifies a plane (a multiplane layer) inside a scene.
    PlaneId,
    /// Identifies a drawing (a cel) in a film.
    DrawingId,
    /// Identifies a stroke while the brush engine is drawing it.
    StrokeId,
    /// Identifies a decoded sound in the sound engine.
    SoundId,
    /// Identifies a sound track in a film.
    TrackId,
    /// Identifies a clip on a sound track.
    ClipId,
    /// Identifies a cue on an exposure sheet.
    CueId,
    /// Identifies a brush preset.
    BrushId,
    /// Identifies a palette.
    PaletteId,
    /// Identifies a paper stock.
    PaperId,
    /// Identifies a texture (paper grain, brush grain).
    TextureId,
    /// Identifies a brush tip image.
    TipImageId,
);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_serialise_as_numbers() {
        let json = serde_json::to_string(&DrawingId(42)).expect("serialise");
        assert_eq!(json, "42");
        let back: DrawingId = serde_json::from_str("42").expect("deserialise");
        assert_eq!(back, DrawingId(42));
    }
}
