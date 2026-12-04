//! Photoshop documents: one layer per plane, channel and frame.
//!
//! A Photoshop file has no notion of a Pegbar plane or an exposure hold, so the exposure sheet is
//! flattened: every frame of every plane and channel becomes a layer of its own, named
//! `plane / channel / 0000`. Opening the file in Photoshop, Krita or GIMP shows the planes and
//! channels as layers; importing a Pegbar PSD groups them back into planes, channels and frames.

use std::io::Read;

use pegbar_core::prelude::*;

use crate::layered::{Document, Layer, MAX_LAYERS, MAX_PIXELS};

fn be16(out: &mut Vec<u8>, value: u16) {
    out.extend_from_slice(&value.to_be_bytes());
}

fn be32(out: &mut Vec<u8>, value: u32) {
    out.extend_from_slice(&value.to_be_bytes());
}

fn blend_key(blend: Blend) -> [u8; 4] {
    match blend {
        Blend::Normal => *b"norm",
        Blend::Multiply => *b"mul ",
        Blend::Screen => *b"scrn",
        Blend::Overlay => *b"ovrl",
    }
}

fn blend_from_key(key: &[u8]) -> Blend {
    match key {
        b"mul " => Blend::Multiply,
        b"scrn" => Blend::Screen,
        b"ovrl" => Blend::Overlay,
        _ => Blend::Normal,
    }
}

/// A Pascal string padded to a multiple of four bytes.
fn pascal(name: &str) -> Vec<u8> {
    let mut bytes = name.as_bytes().to_vec();
    bytes.truncate(255);
    let mut out = Vec::with_capacity(1 + bytes.len() + 3);
    out.push(bytes.len() as u8);
    out.extend_from_slice(&bytes);
    while out.len() % 4 != 0 {
        out.push(0);
    }
    out
}

/// The `luni` additional layer information block: the name in UTF-16.
fn unicode_name_block(name: &str) -> Vec<u8> {
    let units: Vec<u16> = name.encode_utf16().collect();
    let mut data = Vec::with_capacity(4 + units.len() * 2);
    be32(&mut data, units.len() as u32);
    for unit in units {
        data.extend_from_slice(&unit.to_be_bytes());
    }
    let mut out = Vec::with_capacity(12 + data.len());
    out.extend_from_slice(b"8BIM");
    out.extend_from_slice(b"luni");
    be32(&mut out, data.len() as u32);
    out.extend_from_slice(&data);
    if out.len() % 2 == 1 {
        out.push(0);
    }
    out
}

fn validate_document(width: u32, height: u32, layers: &[Layer]) -> Result<()> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(PegbarError::invalid(format!(
            "a PSD of {width} by {height} is not supported"
        )));
    }
    if layers.len() > MAX_LAYERS {
        return Err(PegbarError::invalid(format!(
            "a PSD with {} layers is not supported",
            layers.len()
        )));
    }
    let mut total = 0u64;
    for layer in layers {
        let area = u64::from(layer.width) * u64::from(layer.height);
        if layer.width == 0 || layer.height == 0 || area > MAX_PIXELS {
            return Err(PegbarError::invalid(format!(
                "layer {:?} is {} by {}",
                layer.name, layer.width, layer.height
            )));
        }
        if layer.pixels.len() != area as usize * 4 {
            return Err(PegbarError::internal(format!(
                "layer {:?} has {} pixel bytes for {area} pixels",
                layer.name,
                layer.pixels.len()
            )));
        }
        total += area;
    }
    if total > MAX_PIXELS * 2 {
        return Err(PegbarError::invalid(
            "the PSD's layers hold more pixels than this build allows",
        ));
    }
    Ok(())
}

/// Write a PSD. `composite` is the flattened image as straight-alpha RGBA.
pub(crate) fn write(
    width: u32,
    height: u32,
    layers: &[Layer],
    composite: &[u8],
) -> Result<Vec<u8>> {
    validate_document(width, height, layers)?;
    if composite.len() != width as usize * height as usize * 4 {
        return Err(PegbarError::internal(
            "the PSD composite is not the right size",
        ));
    }

    // Layer records and their channel data.
    let mut info = Vec::new();
    be16(&mut info, layers.len() as u16);
    for layer in layers {
        let right = layer
            .x
            .checked_add(layer.width as i32)
            .ok_or_else(|| PegbarError::invalid("a PSD layer is placed too far right"))?;
        let bottom = layer
            .y
            .checked_add(layer.height as i32)
            .ok_or_else(|| PegbarError::invalid("a PSD layer is placed too far down"))?;
        be32(&mut info, layer.y as u32);
        be32(&mut info, layer.x as u32);
        be32(&mut info, bottom as u32);
        be32(&mut info, right as u32);
        be16(&mut info, 4);
        let channel_len = 2u32
            .checked_add(
                layer
                    .width
                    .checked_mul(layer.height)
                    .ok_or_else(|| PegbarError::invalid("a PSD layer is too large"))?,
            )
            .ok_or_else(|| PegbarError::invalid("a PSD layer is too large"))?;
        for id in [0i16, 1, 2, -1] {
            be16(&mut info, id as u16);
            be32(&mut info, channel_len);
        }
        info.extend_from_slice(b"8BIM");
        info.extend_from_slice(&blend_key(layer.blend));
        info.push(layer.opacity);
        info.push(0); // clipping
                      // Bit 1 means hidden; bit 3 marks a Photoshop 5 layer.
        info.push(0x08 | if layer.visible { 0 } else { 0x02 });
        info.push(0); // filler
        let name = pascal(&layer.name);
        let unicode = unicode_name_block(&layer.name);
        let extra_len = 8 + name.len() + unicode.len();
        be32(&mut info, extra_len as u32);
        be32(&mut info, 0); // layer mask data
        be32(&mut info, 0); // blending ranges
        info.extend_from_slice(&name);
        info.extend_from_slice(&unicode);
    }
    for layer in layers {
        let pixels = &layer.pixels;
        for channel in 0..4usize {
            be16(&mut info, 0); // raw compression
            for index in (channel..pixels.len())
                .step_by(4)
                .take(layer.width as usize * layer.height as usize)
            {
                info.push(pixels[index]);
            }
        }
    }
    if info.len() % 2 == 1 {
        info.push(0);
    }

    let mut out = Vec::with_capacity(64 + info.len() + composite.len());
    out.extend_from_slice(b"8BPS");
    be16(&mut out, 1);
    out.extend_from_slice(&[0; 6]);
    be16(&mut out, 4); // channels: R, G, B, A
    be32(&mut out, height);
    be32(&mut out, width);
    be16(&mut out, 8); // bits per channel
    be16(&mut out, 3); // RGB
    be32(&mut out, 0); // colour mode data
    be32(&mut out, 0); // image resources

    // Layer and mask information.
    let mut layer_and_mask = Vec::with_capacity(4 + info.len() + 4);
    be32(&mut layer_and_mask, info.len() as u32);
    layer_and_mask.extend_from_slice(&info);
    be32(&mut layer_and_mask, 0); // global layer mask
    be32(&mut out, layer_and_mask.len() as u32);
    out.extend_from_slice(&layer_and_mask);

    // Flattened image data.
    be16(&mut out, 0); // raw
    for channel in 0..4usize {
        for index in (channel..composite.len()).step_by(4) {
            out.push(composite[index]);
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
    end: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Reader {
            data,
            pos: 0,
            end: data.len(),
        }
    }

    fn bounded(data: &'a [u8]) -> Self {
        Reader {
            data,
            pos: 0,
            end: data.len(),
        }
    }

    fn remaining(&self) -> usize {
        self.end.saturating_sub(self.pos)
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8]> {
        let stop = self
            .pos
            .checked_add(count)
            .filter(|stop| *stop <= self.end)
            .ok_or_else(|| PegbarError::format("the PSD ends in the middle of a field"))?;
        let slice = &self.data[self.pos..stop];
        self.pos = stop;
        Ok(slice)
    }

    fn skip(&mut self, count: usize) -> Result<()> {
        self.take(count).map(|_| ())
    }

    fn u8(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16> {
        let b = self.take(2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }

    fn i16(&mut self) -> Result<i16> {
        Ok(self.u16()? as i16)
    }

    fn u32(&mut self) -> Result<u32> {
        let b = self.take(4)?;
        Ok(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn i32(&mut self) -> Result<i32> {
        Ok(self.u32()? as i32)
    }
}

struct Record {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    opacity: u8,
    visible: bool,
    blend: Blend,
    name: String,
    channels: Vec<(i16, u32)>,
}

fn read_pascal(reader: &mut Reader<'_>) -> Result<String> {
    let len = reader.u8()? as usize;
    let bytes = reader.take(len)?;
    let consumed = 1 + len;
    let pad = (4 - consumed % 4) % 4;
    reader.skip(pad)?;
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

fn read_unicode(reader: &mut Reader<'_>) -> Result<String> {
    let count = reader.u32()? as usize;
    if count > 1_000_000 {
        return Err(PegbarError::format("a PSD layer name is too long"));
    }
    let bytes = reader.take(
        count
            .checked_mul(2)
            .ok_or_else(|| PegbarError::format("a PSD layer name is too long"))?,
    )?;
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|b| u16::from_be_bytes([b[0], b[1]]))
        .collect();
    Ok(String::from_utf16_lossy(&units))
}

fn read_extra(extra: &[u8]) -> Result<String> {
    let mut reader = Reader::bounded(extra);
    let mask_len = reader.u32()? as usize;
    reader.skip(mask_len)?;
    let ranges_len = reader.u32()? as usize;
    reader.skip(ranges_len)?;
    let mut name = read_pascal(&mut reader)?;
    let mut unicode = String::new();
    while reader.remaining() >= 12 {
        let signature = reader.take(4)?;
        let key = reader.take(4)?;
        let len = reader.u32()? as usize;
        let payload = reader.take(len)?;
        if signature == b"8BIM" && key == b"luni" {
            let mut inner = Reader::bounded(payload);
            if let Ok(found) = read_unicode(&mut inner) {
                unicode = found;
            }
        }
        if len % 2 == 1 && reader.remaining() > 0 {
            reader.skip(1)?;
        }
    }
    if !unicode.is_empty() {
        name = unicode;
    }
    Ok(name)
}

fn read_rle_row(reader: &mut Reader<'_>, width: usize) -> Result<Vec<u8>> {
    let mut out = Vec::with_capacity(width);
    while out.len() < width {
        let n = reader.u8()? as i8;
        match n {
            0..=127 => {
                let count = n as usize + 1;
                let bytes = reader.take(count)?;
                if out.len() + count > width {
                    return Err(PegbarError::format("a PSD RLE row runs past the layer"));
                }
                out.extend_from_slice(bytes);
            }
            -127..=-1 => {
                let count = (-i16::from(n)) as usize + 1;
                let value = reader.u8()?;
                if out.len() + count > width {
                    return Err(PegbarError::format("a PSD RLE row runs past the layer"));
                }
                out.resize(out.len() + count, value);
            }
            _ => {}
        }
    }
    Ok(out)
}

/// Read a PSD into layers.
pub(crate) fn read(bytes: &[u8]) -> Result<Document> {
    if bytes.len() < 26 || &bytes[..4] != b"8BPS" {
        return Err(PegbarError::format("this is not a Photoshop document"));
    }
    let mut reader = Reader::new(bytes);
    reader.skip(4)?;
    let version = reader.u16()?;
    if version != 1 {
        return Err(PegbarError::unsupported(format!(
            "PSD version {version} is not supported"
        )));
    }
    reader.skip(6)?;
    let channels = reader.u16()?;
    let height = reader.u32()?;
    let width = reader.u32()?;
    let depth = reader.u16()?;
    let mode = reader.u16()?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(PegbarError::format(format!(
            "a PSD of {width} by {height} is not supported"
        )));
    }
    if depth != 8 {
        return Err(PegbarError::unsupported(format!(
            "a {depth}-bit PSD is not supported; export at 8 bits"
        )));
    }
    if mode != 3 {
        return Err(PegbarError::unsupported(
            "only RGB Photoshop documents are supported",
        ));
    }
    if channels < 3 {
        return Err(PegbarError::format("a PSD needs at least three channels"));
    }
    let colour_len = reader.u32()? as usize;
    reader.skip(colour_len)?;
    let resources_len = reader.u32()? as usize;
    reader.skip(resources_len)?;

    let mut layers = Vec::new();
    let layer_mask_len = reader.u32()? as usize;
    if layer_mask_len == 0 {
        return Ok(Document {
            width,
            height,
            layers,
        });
    }
    if layer_mask_len > reader.remaining() {
        return Err(PegbarError::format("the PSD layer section is truncated"));
    }
    let layer_mask_end = reader.pos + layer_mask_len;
    let layer_info_len = reader.u32()? as usize;
    if layer_info_len == 0 {
        return Ok(Document {
            width,
            height,
            layers,
        });
    }
    let layer_info_start = reader.pos;
    let layer_info_end = layer_info_start
        .checked_add(layer_info_len)
        .filter(|end| *end <= layer_mask_end)
        .ok_or_else(|| PegbarError::format("the PSD layer section is truncated"))?;
    let count = reader.i16()?.unsigned_abs() as usize;
    if count > MAX_LAYERS {
        return Err(PegbarError::format(format!(
            "a PSD with {count} layers is not supported"
        )));
    }
    let mut records = Vec::with_capacity(count);
    for _ in 0..count {
        let top = reader.i32()?;
        let left = reader.i32()?;
        let bottom = reader.i32()?;
        let right = reader.i32()?;
        let width = right
            .checked_sub(left)
            .filter(|w| *w >= 0)
            .ok_or_else(|| PegbarError::format("a PSD layer has a negative width"))?
            as u32;
        let height = bottom
            .checked_sub(top)
            .filter(|h| *h >= 0)
            .ok_or_else(|| PegbarError::format("a PSD layer has a negative height"))?
            as u32;
        let channel_count = reader.u16()? as usize;
        if channel_count > 64 {
            return Err(PegbarError::format(
                "a PSD layer has a strange channel count",
            ));
        }
        if channel_count > 0
            && (width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS)
        {
            return Err(PegbarError::format(format!(
                "a PSD layer of {width} by {height} is not supported"
            )));
        }
        let mut layer_channels = Vec::with_capacity(channel_count);
        for _ in 0..channel_count {
            let id = reader.i16()?;
            let len = reader.u32()?;
            layer_channels.push((id, len));
        }
        let blend_sig = reader.take(4)?;
        if blend_sig != b"8BIM" && blend_sig != b"8B64" {
            return Err(PegbarError::format("a PSD layer has no blend signature"));
        }
        let key = reader.take(4)?.to_vec();
        let opacity = reader.u8()?;
        let _clipping = reader.u8()?;
        let flags = reader.u8()?;
        let _filler = reader.u8()?;
        let extra_len = reader.u32()? as usize;
        let extra_end = reader
            .pos
            .checked_add(extra_len)
            .filter(|end| *end <= layer_info_end)
            .ok_or_else(|| PegbarError::format("a PSD layer record is truncated"))?;
        let name = read_extra(&bytes[reader.pos..extra_end])?;
        reader.pos = extra_end;
        records.push(Record {
            x: left,
            y: top,
            width,
            height,
            opacity,
            visible: flags & 0x02 == 0,
            blend: blend_from_key(&key),
            name,
            channels: layer_channels,
        });
    }

    let mut total_pixels = 0u64;
    for record in records {
        if record.channels.is_empty() {
            // A layer group's divider: no pixels of its own.
            continue;
        }
        let area = u64::from(record.width) * u64::from(record.height);
        total_pixels += area;
        if total_pixels > MAX_PIXELS {
            return Err(PegbarError::format(
                "the PSD's layers hold more pixels than this build allows",
            ));
        }
        let pixel_count = area as usize;
        let mut red = vec![0u8; pixel_count];
        let mut green = vec![0u8; pixel_count];
        let mut blue = vec![0u8; pixel_count];
        let mut alpha = vec![255u8; pixel_count];
        for (id, len) in &record.channels {
            if *len < 2 {
                return Err(PegbarError::format("a PSD channel is too short"));
            }
            let channel_start = reader.pos;
            let compression = reader.u16()?;
            if compression > 2 {
                return Err(PegbarError::unsupported(format!(
                    "PSD channel compression {compression} is not supported"
                )));
            }
            let mut target = match id {
                0 => Some(&mut red),
                1 => Some(&mut green),
                2 => Some(&mut blue),
                -1 => Some(&mut alpha),
                _ => None,
            };
            if target.is_none() {
                let skip = *len as usize - 2;
                if reader.pos + skip > layer_info_end {
                    return Err(PegbarError::format("a PSD channel is truncated"));
                }
                reader.skip(skip)?;
                continue;
            }
            if compression == 2 {
                let channel_len = *len as usize - 2;
                if reader.pos + channel_len > layer_info_end {
                    return Err(PegbarError::format("a PSD channel is truncated"));
                }
                let packed = reader.take(channel_len)?;
                let mut decoded = Vec::with_capacity(pixel_count);
                flate2::read::ZlibDecoder::new(packed)
                    .take(pixel_count as u64 + 1)
                    .read_to_end(&mut decoded)
                    .map_err(|e| {
                        PegbarError::format(format!("a PSD ZIP channel is damaged: {e}"))
                    })?;
                if decoded.len() != pixel_count {
                    return Err(PegbarError::format(
                        "a PSD ZIP channel does not hold a whole layer",
                    ));
                }
                if let Some(target) = target.as_mut() {
                    target.copy_from_slice(&decoded);
                }
                continue;
            }
            if compression == 0 {
                if reader.pos + pixel_count > layer_info_end {
                    return Err(PegbarError::format("a PSD channel is truncated"));
                }
                let data = reader.take(pixel_count)?;
                if let Some(target) = target.as_mut() {
                    target.copy_from_slice(data);
                }
            } else {
                let mut rows = Vec::with_capacity(record.height as usize);
                for _ in 0..record.height {
                    rows.push(reader.u16()? as usize);
                }
                for (row, row_len) in rows.iter().enumerate() {
                    let end = reader
                        .pos
                        .checked_add(*row_len)
                        .filter(|end| *end <= layer_info_end)
                        .ok_or_else(|| PegbarError::format("a PSD RLE row is truncated"))?;
                    let mut row_reader = Reader::bounded(&bytes[reader.pos..end]);
                    let decoded = read_rle_row(&mut row_reader, record.width as usize)?;
                    if let Some(target) = target.as_mut() {
                        let start = row * record.width as usize;
                        target[start..start + record.width as usize].copy_from_slice(&decoded);
                    }
                    reader.pos = end;
                }
            }
            let consumed = reader.pos - channel_start;
            if consumed > *len as usize {
                return Err(PegbarError::format(
                    "a PSD channel is longer than its record says",
                ));
            }
            let padding = *len as usize - consumed;
            if reader.pos + padding > layer_info_end {
                return Err(PegbarError::format("a PSD channel is truncated"));
            }
            reader.skip(padding)?;
        }
        let mut pixels = vec![0u8; pixel_count * 4];
        for i in 0..pixel_count {
            pixels[i * 4] = red[i];
            pixels[i * 4 + 1] = green[i];
            pixels[i * 4 + 2] = blue[i];
            pixels[i * 4 + 3] = alpha[i];
        }
        layers.push(Layer {
            name: record.name,
            x: record.x,
            y: record.y,
            width: record.width,
            height: record.height,
            pixels,
            opacity: record.opacity,
            visible: record.visible,
            blend: record.blend,
        });
    }
    let _ = layer_info_end;
    Ok(Document {
        width,
        height,
        layers,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layer(name: &str, colour: [u8; 4]) -> Layer {
        Layer {
            name: name.to_string(),
            x: 0,
            y: 0,
            width: 4,
            height: 4,
            pixels: (0..16).flat_map(|_| colour).collect(),
            opacity: 255,
            visible: true,
            blend: Blend::Normal,
        }
    }

    #[test]
    fn a_psd_round_trips_layers_and_pixels() {
        let layers = vec![layer("Character / paint / 0000", [10, 20, 30, 255])];
        let composite: Vec<u8> = (0..16).flat_map(|_| [10, 20, 30, 255]).collect();
        let bytes = write(4, 4, &layers, &composite).expect("psd");
        assert_eq!(&bytes[..4], b"8BPS");
        let doc = read(&bytes).expect("read");
        assert_eq!(doc.width, 4);
        assert_eq!(doc.height, 4);
        assert_eq!(doc.layers.len(), 1);
        assert_eq!(doc.layers[0].name, "Character / paint / 0000");
        assert_eq!(doc.layers[0].pixels[..4], [10, 20, 30, 255]);
    }

    #[test]
    fn a_layer_rectangle_survives_the_round_trip() {
        let mut small = layer("Offset", [0, 255, 0, 255]);
        small.x = 3;
        small.y = 2;
        small.width = 2;
        small.height = 1;
        small.pixels = vec![1, 2, 3, 4, 5, 6, 7, 8];
        let composite = vec![0u8; 8 * 8 * 4];
        let bytes = write(8, 8, &[small], &composite).expect("psd");
        let doc = read(&bytes).expect("read");
        assert_eq!((doc.layers[0].x, doc.layers[0].y), (3, 2));
        assert_eq!((doc.layers[0].width, doc.layers[0].height), (2, 1));
        assert_eq!(doc.layers[0].pixels, vec![1, 2, 3, 4, 5, 6, 7, 8]);
    }

    #[test]
    fn a_truncated_psd_is_an_error() {
        let layers = vec![layer("A", [1, 2, 3, 255])];
        let composite = vec![0u8; 64];
        let bytes = write(4, 4, &layers, &composite).expect("psd");
        for cut in [0, 4, 26, 40, bytes.len() / 2] {
            assert!(read(&bytes[..cut]).is_err(), "cut at {cut}");
        }
    }

    #[test]
    fn a_zip_compressed_layer_reads_back() {
        use std::io::Write;
        let planes: [[u8; 4]; 4] = [[10; 4], [20; 4], [30; 4], [255; 4]];
        let compressed: Vec<Vec<u8>> = planes
            .iter()
            .map(|plane| {
                let mut encoder =
                    flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
                encoder.write_all(plane).expect("deflate");
                encoder.finish().expect("finish")
            })
            .collect();
        let name = pascal("Z");
        let extra_len = 8 + name.len();
        let mut info = Vec::new();
        be16(&mut info, 1);
        for top in [0] {
            be32(&mut info, top);
            be32(&mut info, 0);
            be32(&mut info, 2);
            be32(&mut info, 2);
            be16(&mut info, 4);
            for (id, data) in [0i16, 1, 2, -1].iter().zip(compressed.iter()) {
                be16(&mut info, *id as u16);
                be32(&mut info, (data.len() + 2) as u32);
            }
            info.extend_from_slice(b"8BIMnorm");
            info.push(255);
            info.push(0);
            info.push(8);
            info.push(0);
            be32(&mut info, extra_len as u32);
            be32(&mut info, 0);
            be32(&mut info, 0);
            info.extend_from_slice(&name);
            for data in &compressed {
                be16(&mut info, 2);
                info.extend_from_slice(data);
            }
        }
        if info.len() % 2 == 1 {
            info.push(0);
        }
        let mut out = Vec::new();
        out.extend_from_slice(b"8BPS");
        be16(&mut out, 1);
        out.extend_from_slice(&[0; 6]);
        be16(&mut out, 4);
        be32(&mut out, 2);
        be32(&mut out, 2);
        be16(&mut out, 8);
        be16(&mut out, 3);
        be32(&mut out, 0);
        be32(&mut out, 0);
        be32(&mut out, (info.len() + 4) as u32);
        be32(&mut out, info.len() as u32);
        out.extend_from_slice(&info);
        be32(&mut out, 0);
        be16(&mut out, 0);
        for plane in &planes {
            out.extend_from_slice(plane);
        }
        let doc = read(&out).expect("read zip psd");
        assert_eq!(doc.layers.len(), 1);
        assert_eq!(doc.layers[0].pixels[..4], [10, 20, 30, 255]);
    }

    #[test]
    fn hostile_headers_are_errors() {
        let mut bytes = vec![0u8; 64];
        bytes[..4].copy_from_slice(b"8BPS");
        bytes[4..6].copy_from_slice(&1u16.to_be_bytes());
        bytes[12..14].copy_from_slice(&4u16.to_be_bytes());
        bytes[14..18].copy_from_slice(&0xffff_ffffu32.to_be_bytes());
        bytes[18..22].copy_from_slice(&0xffff_ffffu32.to_be_bytes());
        bytes[22..24].copy_from_slice(&8u16.to_be_bytes());
        bytes[24..26].copy_from_slice(&3u16.to_be_bytes());
        assert!(read(&bytes).is_err());
    }
}
