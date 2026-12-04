//! The one error type every subsystem returns.

use crate::ids::{DrawingId, PlaneId, SceneId, SoundId, StrokeId};

/// Anything that can go wrong inside Pegbar.
#[derive(Debug, thiserror::Error)]
pub enum PegbarError {
    /// The film has no such drawing.
    #[error("no such drawing {0}")]
    NoSuchDrawing(DrawingId),
    /// The film has no such scene.
    #[error("no such scene {0}")]
    NoSuchScene(SceneId),
    /// The scene has no such plane.
    #[error("no such plane {0}")]
    NoSuchPlane(PlaneId),
    /// The brush engine has no such stroke in progress.
    #[error("no such stroke {0}")]
    NoSuchStroke(StrokeId),
    /// The sound engine has no such sound loaded.
    #[error("no such sound {0}")]
    NoSuchSound(SoundId),
    /// A frame number outside the scene.
    #[error("frame {frame} is outside scene {scene}, which is {len} frames long")]
    FrameOutOfRange {
        /// The scene.
        scene: SceneId,
        /// The frame that was asked for.
        frame: u32,
        /// The scene's length in frames.
        len: u32,
    },
    /// An argument was wrong in a way the caller can fix.
    #[error("invalid argument: {0}")]
    Invalid(String),
    /// The operation is not supported by this build or this platform.
    #[error("unsupported: {0}")]
    Unsupported(String),
    /// Reading or writing failed.
    #[error("io: {0}")]
    Io(String),
    /// A file on disk or from the network could not be understood.
    #[error("format: {0}")]
    Format(String),
    /// Allocation failed, or a size limit was reached.
    #[error("out of memory: {0}")]
    OutOfMemory(String),
    /// The licence does not allow this.
    #[error("licence: {0}")]
    Licence(String),
    /// A bug: an invariant the crate maintains was broken.
    #[error("internal: {0}")]
    Internal(String),
}

impl PegbarError {
    /// Build an [`PegbarError::Invalid`].
    pub fn invalid(message: impl Into<String>) -> Self {
        PegbarError::Invalid(message.into())
    }

    /// Build an [`PegbarError::Unsupported`].
    pub fn unsupported(message: impl Into<String>) -> Self {
        PegbarError::Unsupported(message.into())
    }

    /// Build an [`PegbarError::Io`].
    pub fn io(message: impl Into<String>) -> Self {
        PegbarError::Io(message.into())
    }

    /// Build an [`PegbarError::Format`].
    pub fn format(message: impl Into<String>) -> Self {
        PegbarError::Format(message.into())
    }

    /// Build an [`PegbarError::Internal`].
    pub fn internal(message: impl Into<String>) -> Self {
        PegbarError::Internal(message.into())
    }
}

/// The result type every subsystem uses. The error defaults to [`PegbarError`]; a caller that
/// needs a different error type names it (`Result<T, MyError>`).
pub type Result<T, E = PegbarError> = std::result::Result<T, E>;
