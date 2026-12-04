//! Lifting pixels out of a raster so they can be moved and put back.
//!
//! The spine does not implement selection: the walking skeleton's path is draw, flip, save,
//! export. Wave 1's paper workstream implements it behind the same trait.

use pegbar_core::prelude::*;

/// A selection tool that refuses every request in this build.
#[derive(Debug, Default)]
pub struct Selection;

impl Selection {
    /// A tool that supports nothing yet.
    pub fn new() -> Self {
        Selection
    }
}

impl SelectionTool for Selection {
    fn select(
        &mut self,
        _rasters: &mut dyn RasterStore,
        _target: RasterTarget,
        _shape: SelectionShape,
        _mode: SelectMode,
    ) -> Result<Op> {
        Err(PegbarError::unsupported("selection is not in this build"))
    }

    fn move_selection(&mut self, _dx: f32, _dy: f32) -> Result<()> {
        Err(PegbarError::unsupported("selection is not in this build"))
    }

    fn transform_selection(&mut self, _transform: Transform) -> Result<()> {
        Err(PegbarError::unsupported("selection is not in this build"))
    }

    fn selection_bounds(&self) -> Option<Rect> {
        None
    }

    fn commit(&mut self, _rasters: &mut dyn RasterStore, _target: RasterTarget) -> Result<Op> {
        Err(PegbarError::unsupported("selection is not in this build"))
    }

    fn discard(&mut self, _rasters: &mut dyn RasterStore, _target: RasterTarget) -> Result<Op> {
        Err(PegbarError::unsupported("selection is not in this build"))
    }
}
