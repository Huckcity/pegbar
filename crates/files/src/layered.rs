//! The layer stack that PSD and OpenRaster share.

use pegbar_core::prelude::*;

/// One layer with straight-alpha RGBA pixels and its own rectangle.
#[derive(Clone, Debug)]
pub(crate) struct Layer {
    /// The name shown in the layer panel.
    pub name: String,
    /// Left edge of the layer rectangle.
    pub x: i32,
    /// Top edge of the layer rectangle.
    pub y: i32,
    /// Rectangle width.
    pub width: u32,
    /// Rectangle height.
    pub height: u32,
    /// Straight-alpha RGBA, `width * height * 4` bytes.
    pub pixels: Vec<u8>,
    /// Layer opacity, 0 to 255.
    pub opacity: u8,
    /// Whether the layer is visible.
    pub visible: bool,
    /// How the layer combines with the layers below.
    pub blend: Blend,
}

impl Layer {
    /// A full-canvas opaque layer of one colour, for tests.
    #[cfg(test)]
    pub(crate) fn filled(name: impl Into<String>, width: u32, height: u32, rgba: [u8; 4]) -> Self {
        Layer {
            name: name.into(),
            x: 0,
            y: 0,
            width,
            height,
            pixels: (0..u64::from(width) * u64::from(height))
                .flat_map(|_| rgba)
                .collect(),
            opacity: 255,
            visible: true,
            blend: Blend::Normal,
        }
    }
}

/// A layered document read from a PSD or an OpenRaster file.
#[derive(Clone, Debug)]
pub(crate) struct Document {
    /// Canvas width.
    pub width: u32,
    /// Canvas height.
    pub height: u32,
    /// Layers, bottom to top.
    pub layers: Vec<Layer>,
}

/// The largest canvas or layer area a document may have.
pub(crate) const MAX_PIXELS: u64 = 64_000_000;
/// The most layers a document may hold.
pub(crate) const MAX_LAYERS: usize = 4_096;

/// A layer named `plane / channel / frame`, as the PSD and OpenRaster exporters write them.
pub(crate) fn parse_layer_name(name: &str) -> Option<(String, Channel, u32)> {
    let mut parts = name.rsplitn(3, " / ");
    let frame = parts.next()?.trim().parse::<u32>().ok()?;
    let channel = match parts.next()?.trim() {
        "pencil" => Channel::Pencil,
        "ink" => Channel::Ink,
        "paint" => Channel::Paint,
        _ => return None,
    };
    let plane = parts.next()?.trim().to_string();
    if plane.is_empty() {
        return None;
    }
    Some((plane, channel, frame))
}

/// The layer name for a plane, channel and frame.
pub(crate) fn layer_name(plane: &str, channel: Channel, frame: u32) -> String {
    format!("{plane} / {} / {frame:04}", channel.name())
}

/// Validate a document's dimensions and total pixels before any layer is allocated.
pub(crate) fn validate_document(
    width: u32,
    height: u32,
    layer_count: usize,
    total_pixels: u64,
) -> Result<()> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(PegbarError::format(format!(
            "a document of {width} by {height} is not supported"
        )));
    }
    if layer_count > MAX_LAYERS {
        return Err(PegbarError::format(format!(
            "a document with {layer_count} layers is not supported"
        )));
    }
    if total_pixels > MAX_PIXELS * 2 {
        return Err(PegbarError::format(
            "the document's layers hold more pixels than this build allows",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layer_names_come_apart_again() {
        let (plane, channel, frame) = parse_layer_name("Character / ink / 0012").expect("parses");
        assert_eq!(plane, "Character");
        assert_eq!(channel, Channel::Ink);
        assert_eq!(frame, 12);
        assert!(parse_layer_name("Character / rough / 0012").is_none());
        assert!(parse_layer_name("A layer").is_none());
        assert!(parse_layer_name(" / ink / 0001").is_none());
    }
}
