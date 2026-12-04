//! Pixel conversions shared by the exporters and importers.

/// Straight-alpha RGBA from premultiplied pixels.
pub(crate) fn unpremultiply(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0u8; data.len()];
    for (dst, src) in out.chunks_exact_mut(4).zip(data.chunks_exact(4)) {
        let alpha = u16::from(src[3]);
        if alpha == 0 {
            continue;
        }
        for c in 0..3 {
            dst[c] = ((u16::from(src[c]) * 255 + alpha / 2) / alpha).min(255) as u8;
        }
        dst[3] = src[3];
    }
    out
}

/// Premultiplied RGBA from one straight pixel.
pub(crate) fn premultiply(r: u8, g: u8, b: u8, a: u8) -> [u8; 4] {
    let alpha = u32::from(a);
    let scale = |c: u8| ((u32::from(c) * alpha + 127) / 255) as u8;
    [scale(r), scale(g), scale(b), a]
}

/// A straight-alpha layer being placed into a premultiplied canvas.
pub(crate) struct Placement<'a> {
    /// The premultiplied canvas.
    pub canvas: &'a mut [u8],
    /// The canvas size.
    pub canvas_size: pegbar_core::geom::Size,
    /// Straight-alpha RGBA layer pixels.
    pub layer: &'a [u8],
    /// The layer's size.
    pub layer_size: pegbar_core::geom::Size,
    /// Left edge of the layer in the canvas.
    pub x: i32,
    /// Top edge of the layer in the canvas.
    pub y: i32,
}

/// Copy a straight-alpha RGBA layer into a premultiplied canvas, clipping anything outside it.
pub(crate) fn place_layer(placement: Placement<'_>) {
    let canvas_w = placement.canvas_size.w;
    let canvas_h = placement.canvas_size.h;
    let layer_w = placement.layer_size.w;
    let layer_h = placement.layer_size.h;
    let (x, y) = (placement.x, placement.y);
    if layer_w == 0 || layer_h == 0 || canvas_w == 0 || canvas_h == 0 {
        return;
    }
    if placement.layer.len() < layer_w as usize * layer_h as usize * 4
        || placement.canvas.len() < canvas_w as usize * canvas_h as usize * 4
    {
        return;
    }
    let left = x.max(0).min(canvas_w as i32);
    let top = y.max(0).min(canvas_h as i32);
    let right = (i64::from(x) + i64::from(layer_w)).min(i64::from(canvas_w));
    let bottom = (i64::from(y) + i64::from(layer_h)).min(i64::from(canvas_h));
    if right <= i64::from(left) || bottom <= i64::from(top) {
        return;
    }
    for cy in top..bottom as i32 {
        let sy = (cy as i64 - i64::from(y)) as usize;
        for cx in left..right as i32 {
            let sx = (cx as i64 - i64::from(x)) as usize;
            let src = (sy * layer_w as usize + sx) * 4;
            let dst = (cy as usize * canvas_w as usize + cx as usize) * 4;
            let px = premultiply(
                placement.layer[src],
                placement.layer[src + 1],
                placement.layer[src + 2],
                placement.layer[src + 3],
            );
            placement.canvas[dst..dst + 4].copy_from_slice(&px);
        }
    }
}

/// Encode a straight-alpha RGBA buffer as a PNG.
pub(crate) fn png_rgba(width: u32, height: u32, pixels: &[u8]) -> crate::Result<Vec<u8>> {
    use pegbar_core::prelude::*;
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| PegbarError::io(format!("could not write a PNG header: {e}")))?;
        writer
            .write_image_data(pixels)
            .map_err(|e| PegbarError::io(format!("could not write PNG pixels: {e}")))?;
    }
    Ok(out)
}

/// The most pixels one decoded image may hold.
pub(crate) const MAX_IMAGE_PIXELS: u64 = 64_000_000;

/// Decode a PNG into straight-alpha RGBA and its size.
pub(crate) fn decode_png(bytes: &[u8]) -> crate::Result<(pegbar_core::geom::Size, Vec<u8>)> {
    use pegbar_core::prelude::*;
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    decoder.set_limits(png::Limits {
        bytes: (MAX_IMAGE_PIXELS * 4) as usize,
    });
    let mut reader = decoder
        .read_info()
        .map_err(|e| PegbarError::format(format!("this is not a PNG: {e}")))?;
    let info = reader.info().clone();
    let size = Size::new(info.width, info.height);
    if size.area() > MAX_IMAGE_PIXELS {
        return Err(PegbarError::format(format!(
            "a PNG of {} by {} is too large",
            size.w, size.h
        )));
    }
    let mut buffer = vec![0u8; reader.output_buffer_size()];
    let read = reader
        .next_frame(&mut buffer)
        .map_err(|e| PegbarError::format(format!("the PNG is damaged: {e}")))?;
    buffer.truncate(read.buffer_size());
    let channels = match info.color_type {
        png::ColorType::Rgba => 4,
        png::ColorType::Rgb => 3,
        png::ColorType::GrayscaleAlpha => 2,
        png::ColorType::Grayscale => 1,
        other => {
            return Err(PegbarError::unsupported(format!(
                "PNG colour type {other:?} is not supported"
            )))
        }
    };
    let pixels = size
        .area()
        .checked_mul(4)
        .and_then(|n| usize::try_from(n).ok())
        .ok_or_else(|| PegbarError::format("the PNG is too large"))?;
    let mut out = vec![0u8; pixels];
    if buffer.len() < size.area() as usize * channels {
        return Err(PegbarError::format(
            "the PNG is shorter than its header says",
        ));
    }
    for (index, px) in out.chunks_exact_mut(4).enumerate() {
        let source = &buffer[index * channels..index * channels + channels];
        let (r, g, b, a) = match channels {
            4 => (source[0], source[1], source[2], source[3]),
            3 => (source[0], source[1], source[2], 255),
            2 => (source[0], source[0], source[0], source[1]),
            _ => (source[0], source[0], source[0], 255),
        };
        px.copy_from_slice(&[r, g, b, a]);
    }
    Ok((size, out))
}

/// Premultiply every pixel of a straight-alpha RGBA buffer.
pub(crate) fn premultiply_buffer(straight: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(straight.len());
    for px in straight.chunks_exact(4) {
        out.extend_from_slice(&premultiply(px[0], px[1], px[2], px[3]));
    }
    out
}
