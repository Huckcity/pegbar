//! What changed, for anything that needs to redraw.

use serde::Serialize;

use crate::ids::{DrawingId, PlaneId, SceneId};
use crate::model::Channel;

/// A change the application should react to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Event {
    /// Pixels changed in a raster.
    RasterDirty {
        /// The drawing.
        drawing: DrawingId,
        /// The channel.
        channel: Channel,
    },
    /// A drawing was added, removed or renamed.
    DrawingChanged {
        /// The drawing.
        drawing: DrawingId,
    },
    /// A scene's planes, exposures, length or cues changed.
    SceneChanged {
        /// The scene.
        scene: SceneId,
    },
    /// The order of scenes changed.
    SceneOrderChanged,
    /// A scene's camera changed.
    CameraChanged {
        /// The scene.
        scene: SceneId,
    },
    /// A plane's properties changed.
    PlaneChanged {
        /// The scene.
        scene: SceneId,
        /// The plane.
        plane: PlaneId,
    },
    /// The palette changed.
    PaletteChanged,
    /// The sound changed.
    SoundChanged,
    /// The film's settings changed.
    SettingsChanged,
    /// The film's metadata changed.
    MetaChanged,
    /// The field changed.
    FieldChanged,
    /// The film's frame rate changed.
    FpsChanged,
    /// The undo history changed.
    HistoryChanged,
}

/// A queue of events, drained by the application after each call into the engine.
#[derive(Clone, Debug, Default)]
pub struct EventBus {
    events: Vec<Event>,
}

impl EventBus {
    /// An empty bus.
    pub fn new() -> Self {
        Self::default()
    }

    /// Queue an event.
    pub fn push(&mut self, event: Event) {
        if self.events.last() != Some(&event) {
            self.events.push(event);
        }
    }

    /// Take everything queued.
    pub fn drain(&mut self) -> Vec<Event> {
        std::mem::take(&mut self.events)
    }

    /// How many events are queued.
    pub fn len(&self) -> usize {
        self.events.len()
    }

    /// True when nothing is queued.
    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drain_empties_the_bus_and_repeats_collapse() {
        let mut bus = EventBus::new();
        bus.push(Event::PaletteChanged);
        bus.push(Event::PaletteChanged);
        bus.push(Event::MetaChanged);
        assert_eq!(bus.len(), 2);
        assert_eq!(bus.drain().len(), 2);
        assert!(bus.is_empty());
    }
}
