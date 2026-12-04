//! OpenRaster export and import.
//!
//! An `.ora` file is a zip with a `mimetype` file, a `stack.xml` describing the layer stack, and
//! one PNG per layer. The stack is written top-first as the specification requires; the reader
//! reverses it into bottom-first layers. `mergedimage.png` and `Thumbnails/thumbnail.png` are
//! written too, because the file layout specification requires them for viewer applications.

use std::io::{Cursor, Write};

use pegbar_core::prelude::*;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::layered::{Document, Layer, MAX_LAYERS, MAX_PIXELS};
use crate::pixels;
use crate::zipio;

/// The OpenRaster media type, stored verbatim in the archive's `mimetype` entry.
pub(crate) const MIMETYPE: &str = "image/openraster";

fn xml_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

fn xml_unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = rest.find('&') {
        out.push_str(&rest[..index]);
        rest = &rest[index..];
        let Some(end) = rest.find(';') else {
            out.push_str(rest);
            return out;
        };
        let entity = &rest[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                u32::from_str_radix(&entity[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
            }
            _ if entity.starts_with('#') => {
                entity[1..].parse::<u32>().ok().and_then(char::from_u32)
            }
            _ => None,
        };
        match decoded {
            Some(c) => out.push(c),
            None => out.push_str(&rest[..=end]),
        }
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    out
}

fn composite_op(blend: Blend) -> &'static str {
    match blend {
        Blend::Normal => "svg:src-over",
        Blend::Multiply => "svg:multiply",
        Blend::Screen => "svg:screen",
        Blend::Overlay => "svg:overlay",
    }
}

fn blend_from_op(op: &str) -> Blend {
    match op {
        "svg:multiply" => Blend::Multiply,
        "svg:screen" => Blend::Screen,
        "svg:overlay" => Blend::Overlay,
        _ => Blend::Normal,
    }
}

/// Write a layer stack as an OpenRaster file.
pub(crate) fn write(width: u32, height: u32, layers: &[Layer], merged: &[u8]) -> Result<Vec<u8>> {
    crate::layered::validate_document(width, height, layers.len(), total_pixels(layers))?;
    if merged.len() != width as usize * height as usize * 4 {
        return Err(PegbarError::internal(
            "the OpenRaster merged image is not the right size",
        ));
    }
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(
        "mimetype",
        SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
    )
    .map_err(|e| PegbarError::io(format!("could not start the OpenRaster mimetype: {e}")))?;
    zip.write_all(MIMETYPE.as_bytes())
        .map_err(|e| PegbarError::io(format!("could not write the OpenRaster mimetype: {e}")))?;

    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut stack = String::new();
    stack.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    stack.push_str(&format!(
        "<image version=\"0.0.3\" w=\"{width}\" h=\"{height}\">\n  <stack>\n"
    ));
    // The first element in an OpenRaster stack is the topmost; `layers` is bottom-first.
    for (index, layer) in layers.iter().enumerate().rev() {
        let name = xml_escape(&layer.name);
        let opacity = f32::from(layer.opacity) / 255.0;
        let visibility = if layer.visible { "visible" } else { "hidden" };
        let composite = composite_op(layer.blend);
        stack.push_str(&format!(
            "    <layer name=\"{name}\" src=\"data/layer_{index:04}.png\" x=\"{}\" y=\"{}\" opacity=\"{opacity:.4}\" visibility=\"{visibility}\" composite-op=\"{composite}\"/>\n",
            layer.x, layer.y
        ));
        let png = pixels::png_rgba(layer.width, layer.height, &layer.pixels)?;
        zip.start_file(format!("data/layer_{index:04}.png"), deflated)
            .map_err(|e| PegbarError::io(format!("could not start an OpenRaster layer: {e}")))?;
        zip.write_all(&png)
            .map_err(|e| PegbarError::io(format!("could not write an OpenRaster layer: {e}")))?;
    }
    stack.push_str("  </stack>\n</image>\n");
    zip.start_file("stack.xml", deflated)
        .map_err(|e| PegbarError::io(format!("could not start stack.xml: {e}")))?;
    zip.write_all(stack.as_bytes())
        .map_err(|e| PegbarError::io(format!("could not write stack.xml: {e}")))?;

    let merged_png = pixels::png_rgba(width, height, merged)?;
    zip.start_file("mergedimage.png", deflated)
        .map_err(|e| PegbarError::io(format!("could not start the merged image: {e}")))?;
    zip.write_all(&merged_png)
        .map_err(|e| PegbarError::io(format!("could not write the merged image: {e}")))?;

    let (thumb_w, thumb_h, thumbnail) = thumbnail(width, height, merged);
    let thumb_png = pixels::png_rgba(thumb_w, thumb_h, &thumbnail)?;
    zip.start_file("Thumbnails/thumbnail.png", deflated)
        .map_err(|e| PegbarError::io(format!("could not start the thumbnail: {e}")))?;
    zip.write_all(&thumb_png)
        .map_err(|e| PegbarError::io(format!("could not write the thumbnail: {e}")))?;

    let bytes = zip
        .finish()
        .map_err(|e| PegbarError::io(format!("could not finish the OpenRaster file: {e}")))?
        .into_inner();
    Ok(bytes)
}

fn total_pixels(layers: &[Layer]) -> u64 {
    layers
        .iter()
        .map(|layer| u64::from(layer.width) * u64::from(layer.height))
        .sum()
}

/// A nearest-neighbour thumbnail no larger than 256 by 256.
fn thumbnail(width: u32, height: u32, rgba: &[u8]) -> (u32, u32, Vec<u8>) {
    let scale = (256.0 / width.max(1) as f64)
        .min(256.0 / height.max(1) as f64)
        .min(1.0);
    let tw = ((width as f64 * scale).round() as u32)
        .clamp(1, 256)
        .min(width.max(1));
    let th = ((height as f64 * scale).round() as u32)
        .clamp(1, 256)
        .min(height.max(1));
    let mut out = vec![0u8; tw as usize * th as usize * 4];
    for y in 0..th {
        let sy = (u64::from(y) * u64::from(height) / u64::from(th)) as u32;
        for x in 0..tw {
            let sx = (u64::from(x) * u64::from(width) / u64::from(tw)) as u32;
            if sx >= width || sy >= height {
                continue;
            }
            let src = (sy as usize * width as usize + sx as usize) * 4;
            let dst = (y as usize * tw as usize + x as usize) * 4;
            out[dst..dst + 4].copy_from_slice(&rgba[src..src + 4]);
        }
    }
    (tw, th, out)
}

/// A tag found in the stack XML.
struct Tag<'a> {
    body: &'a str,
}

impl Tag<'_> {
    /// The value of an attribute, unescaped.
    fn attr(&self, name: &str) -> Option<String> {
        let bytes = self.body.as_bytes();
        let mut pos = 0usize;
        while pos < bytes.len() {
            while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
                pos += 1;
            }
            if pos >= bytes.len() || bytes[pos] == b'/' {
                break;
            }
            let name_start = pos;
            while pos < bytes.len()
                && !bytes[pos].is_ascii_whitespace()
                && bytes[pos] != b'='
                && bytes[pos] != b'/'
            {
                pos += 1;
            }
            let key = &self.body[name_start..pos];
            while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
                pos += 1;
            }
            if pos >= bytes.len() || bytes[pos] != b'=' {
                pos += 1;
                continue;
            }
            pos += 1;
            while pos < bytes.len() && bytes[pos].is_ascii_whitespace() {
                pos += 1;
            }
            if pos >= bytes.len() || (bytes[pos] != b'"' && bytes[pos] != b'\'') {
                break;
            }
            let quote = bytes[pos];
            pos += 1;
            let value_start = pos;
            while pos < bytes.len() && bytes[pos] != quote {
                pos += 1;
            }
            let value = &self.body[value_start..pos];
            if pos < bytes.len() {
                pos += 1;
            }
            if key == name {
                return Some(xml_unescape(value));
            }
        }
        None
    }
}

/// Every tag with `name` in an XML document, as raw attribute bodies.
fn tags<'a>(xml: &'a str, name: &str) -> Vec<Tag<'a>> {
    let mut out = Vec::new();
    let mut pos = 0usize;
    let needle = format!("<{name}");
    while let Some(rel) = xml[pos..].find(&needle) {
        let start = pos + rel;
        let after = start + needle.len();
        let Some(next) = xml.as_bytes().get(after).copied() else {
            break;
        };
        if !(next.is_ascii_whitespace() || next == b'/' || next == b'>') {
            pos = after;
            continue;
        }
        // Find the closing `>` outside quotes.
        let bytes = xml.as_bytes();
        let mut end = after;
        let mut quote: Option<u8> = None;
        while end < bytes.len() {
            let b = bytes[end];
            match quote {
                Some(q) if b == q => quote = None,
                Some(_) => {}
                None if b == b'"' || b == b'\'' => quote = Some(b),
                None if b == b'>' => break,
                None => {}
            }
            end += 1;
        }
        if end >= bytes.len() {
            break;
        }
        out.push(Tag {
            body: &xml[after..end],
        });
        pos = end + 1;
    }
    out
}

/// Read an OpenRaster file into layers, bottom-first.
pub(crate) fn read(bytes: &[u8]) -> Result<Document> {
    let entries = zipio::read_entries(
        bytes,
        zipio::MAX_ENTRIES,
        zipio::MAX_ENTRY_BYTES,
        zipio::MAX_TOTAL_BYTES,
    )?;
    let find = |name: &str| {
        entries
            .iter()
            .find(|(entry, _)| entry == name)
            .map(|(_, data)| data.as_slice())
    };
    let mimetype = find("mimetype")
        .ok_or_else(|| PegbarError::format("this zip is not an OpenRaster file"))?;
    if mimetype != MIMETYPE.as_bytes() {
        return Err(PegbarError::format(
            "this zip's mimetype is not image/openraster",
        ));
    }
    let stack = find("stack.xml")
        .ok_or_else(|| PegbarError::format("this OpenRaster file has no stack.xml"))?;
    if stack.len() > 4 * 1024 * 1024 {
        return Err(PegbarError::format("the OpenRaster stack.xml is too long"));
    }
    let stack = std::str::from_utf8(stack)
        .map_err(|_| PegbarError::format("the OpenRaster stack.xml is not UTF-8"))?;
    let image = tags(stack, "image")
        .into_iter()
        .next()
        .ok_or_else(|| PegbarError::format("the OpenRaster stack has no image element"))?;
    let width = image
        .attr("w")
        .and_then(|value| value.parse::<u32>().ok())
        .ok_or_else(|| PegbarError::format("the OpenRaster image has no width"))?;
    let height = image
        .attr("h")
        .and_then(|value| value.parse::<u32>().ok())
        .ok_or_else(|| PegbarError::format("the OpenRaster image has no height"))?;

    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(PegbarError::format(format!(
            "an OpenRaster image of {width} by {height} is not supported"
        )));
    }
    let layer_tags = tags(stack, "layer");
    if layer_tags.len() > MAX_LAYERS {
        return Err(PegbarError::format("this OpenRaster has too many layers"));
    }
    let mut layers = Vec::with_capacity(layer_tags.len());
    let mut total = 0u64;
    for tag in &layer_tags {
        let src = tag
            .attr("src")
            .ok_or_else(|| PegbarError::format("an OpenRaster layer has no source"))?;
        let data = find(&src).ok_or_else(|| {
            PegbarError::format(format!("the OpenRaster layer {src:?} is missing"))
        })?;
        let (size, pixels) = pixels::decode_png(data)?;
        total = total
            .checked_add(size.area())
            .filter(|total| *total <= MAX_PIXELS * 2)
            .ok_or_else(|| PegbarError::format("the OpenRaster layers are too large"))?;
        let x = tag
            .attr("x")
            .and_then(|value| value.parse::<i32>().ok())
            .unwrap_or(0);
        let y = tag
            .attr("y")
            .and_then(|value| value.parse::<i32>().ok())
            .unwrap_or(0);
        let opacity = tag
            .attr("opacity")
            .and_then(|value| value.parse::<f32>().ok())
            .unwrap_or(1.0)
            .clamp(0.0, 1.0);
        let visible = tag.attr("visibility").as_deref() != Some("hidden");
        let blend = tag
            .attr("composite-op")
            .as_deref()
            .map(blend_from_op)
            .unwrap_or(Blend::Normal);
        let name = tag.attr("name").unwrap_or_else(|| src.clone());
        layers.push(Layer {
            name,
            x,
            y,
            width: size.w,
            height: size.h,
            pixels,
            opacity: (opacity * 255.0).round().clamp(0.0, 255.0) as u8,
            visible,
            blend,
        });
    }
    // The stack lists the topmost layer first; the document holds bottom-first.
    layers.reverse();
    Ok(Document {
        width,
        height,
        layers,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layered::Layer;

    fn layer(name: &str, colour: [u8; 4]) -> Layer {
        Layer::filled(name, 4, 4, colour)
    }

    #[test]
    fn an_ora_round_trips_its_stack_and_pixels() {
        let mut ink = layer("Character / ink / 0000", [40, 50, 60, 200]);
        ink.opacity = 200;
        let layers = vec![layer("Character / paint / 0000", [10, 20, 30, 255]), ink];
        let merged = vec![9u8; 4 * 4 * 4];
        let bytes = write(4, 4, &layers, &merged).expect("ora");
        assert_eq!(&bytes[..2], b"PK");
        let entries = zipio::read_entries(
            &bytes,
            zipio::MAX_ENTRIES,
            zipio::MAX_ENTRY_BYTES,
            zipio::MAX_TOTAL_BYTES,
        )
        .expect("zip");
        assert_eq!(entries[0].0, "mimetype");
        assert_eq!(entries[0].1, MIMETYPE.as_bytes());
        let mut names: Vec<&str> = entries.iter().map(|(name, _)| name.as_str()).collect();
        names.sort();
        assert!(names.contains(&"mergedimage.png"));
        assert!(names.contains(&"Thumbnails/thumbnail.png"));
        let stack = entries
            .iter()
            .find(|(name, _)| name == "stack.xml")
            .map(|(_, data)| String::from_utf8_lossy(data).into_owned())
            .expect("stack");
        assert!(stack.contains("data/layer_0001.png"), "{stack}");
        assert!(stack.contains("composite-op=\"svg:src-over\""));

        let doc = read(&bytes).expect("read");
        assert_eq!(doc.layers.len(), 2);
        assert_eq!(doc.layers[0].name, "Character / paint / 0000");
        assert_eq!(doc.layers[1].name, "Character / ink / 0000");
        assert_eq!(doc.layers[1].opacity, 200);
        assert_eq!(&doc.layers[0].pixels[..4], &[10, 20, 30, 255]);
    }

    #[test]
    fn garbage_is_a_format_error() {
        for bytes in [b"".to_vec(), b"not a zip".to_vec(), b"PK\x03\x04".to_vec()] {
            assert!(read(&bytes).is_err());
        }
    }

    #[test]
    fn hostile_xml_is_an_error() {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("mimetype", SimpleFileOptions::default())
            .expect("start");
        zip.write_all(MIMETYPE.as_bytes()).expect("write");
        zip.start_file("stack.xml", SimpleFileOptions::default())
            .expect("start");
        let xml = "<image w=\"4\" h=\"4\"><stack><layer name=\"x\" src=\"data/x.png\" y=\"0\" x=\"0\"/></stack></image>";
        zip.write_all(xml.as_bytes()).expect("write");
        let bytes = zip.finish().expect("finish").into_inner();
        assert!(read(&bytes).is_err(), "the layer source is missing");
    }

    #[test]
    fn a_thumbnail_fits_in_256() {
        let rgba = vec![255u8; 1000 * 500 * 4];
        let (w, h, pixels) = thumbnail(1000, 500, &rgba);
        assert!(w <= 256 && h <= 256);
        assert_eq!(pixels.len(), w as usize * h as usize * 4);
    }
}
