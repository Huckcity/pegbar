//! Pegbar core: the shared document model and the frozen public API of every subsystem.
//!
//! Only the orchestrator changes this crate. A workstream that needs a contract change
//! writes the proposal in its row of `docs/WORKSTREAMS.md` and waits for the orchestrator to
//! apply it and announce it; it never edits this crate or another subsystem's directory.
//!
//! The model in [`model`] is real, working code: every subsystem reads and writes the same
//! `Film`. The traits in [`traits`] are the contract each subsystem implements in its own
//! crate. [`ops`] is the single undo vocabulary: a mutating API applies its change and returns
//! the [`Op`] that reverts it.

#![forbid(unsafe_code)]
#![warn(missing_docs)]

pub mod error;
pub mod events;
pub mod geom;
pub mod history;
pub mod ids;
pub mod licence;
pub mod model;
pub mod ops;
pub mod prelude;
#[cfg(any(test, feature = "testing"))]
pub mod testing;
pub mod traits;
pub mod version;

pub use error::{PegbarError, Result};
pub use events::{Event, EventBus};
pub use geom::{Anchor, Color, Point, Rect, Size, Transform};
pub use history::History;
pub use ids::{
    BrushId, ClipId, CueId, DrawingId, FilmId, PaletteId, PaperId, PlaneId, SceneId, SoundId,
    StrokeId, TextureId, TipImageId, TrackId,
};
pub use licence::{Entitlements, Licence, Tier};
pub use model::*;
pub use ops::{Cx, Op};
pub use traits::*;
pub use version::FORMAT_VERSION;
