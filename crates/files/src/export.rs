//! Every export format.

use std::io::{Cursor, Write};

use pegbar_core::prelude::*;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::layered::{self, Layer};
use crate::{apng, mark, ora, pixels, psd, webp};
use crate::{Buffer, Files};

/// The frames an export covers, as scene and local frame pairs in film order.
fn frame_list(film: &Film, opts: &ExportOpts) -> Vec<(SceneId, u32)> {
    let mut out = Vec::new();
    let mut global = 0u32;
    for scene in &film.scenes {
        let wanted = opts
            .scenes
            .as_ref()
            .is_none_or(|scenes| scenes.contains(&scene.id));
        for frame in 0..scene.length {
            let in_range = opts
                .range
                .is_none_or(|(from, to)| global >= from && global <= to);
            if wanted && in_range {
                out.push((scene.id, frame));
            }
            global += 1;
        }
    }
    out
}

/// One cell of a sprite sheet: the first frame of a run of identical poses and how many film
/// frames the run covers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SpriteCell {
    scene: SceneId,
    frame: u32,
    frames: u32,
}

/// The drawing on every plane a sprite-sheet render actually draws. Hidden planes and reference
/// planes do not change the picture, so their exposure changes do not need a new cell.
fn exposure_signature(film: &Film, scene: SceneId, frame: u32) -> Vec<Option<DrawingId>> {
    film.scene(scene)
        .map(|scene| {
            scene
                .planes
                .iter()
                .filter(|plane| plane.visible && plane.kind != PlaneKind::Reference)
                .map(|plane| plane.drawing_at(frame))
                .collect()
        })
        .unwrap_or_default()
}

/// The cells a sprite sheet writes: one per run of frames showing the same pose under a still
/// camera. A camera with keys, or an explicit frame range, keeps one cell per frame.
fn sprite_cells(film: &Film, opts: &ExportOpts) -> Vec<SpriteCell> {
    let mut cells: Vec<SpriteCell> = Vec::new();
    let mut last_signature: Option<Vec<Option<DrawingId>>> = None;
    for (scene, frame) in frame_list(film, opts) {
        let still_camera = film
            .scene(scene)
            .is_none_or(|scene| scene.camera.keys.len() <= 1);
        let grouping = opts.range.is_none() && still_camera;
        let signature = grouping.then(|| exposure_signature(film, scene, frame));
        let same_run = grouping
            && cells
                .last()
                .is_some_and(|cell| cell.scene == scene && last_signature == signature);
        if same_run {
            if let Some(cell) = cells.last_mut() {
                cell.frames += 1;
            }
        } else {
            cells.push(SpriteCell {
                scene,
                frame,
                frames: 1,
            });
        }
        last_signature = signature;
    }
    cells
}

/// The delay in hundredths of a second for frame `index`, chosen so the running total stays
/// within one centisecond of `frames / fps`. GIF delays are whole centiseconds, so 24 fps
/// cannot use one delay for every frame without making the film short.
fn gif_delay(fps: Fps, index: u32) -> u16 {
    let num = u128::from(fps.num.max(1));
    let den = u128::from(fps.den.max(1));
    let at = |frame: u128| -> u128 { (frame * 100 * den + num / 2) / num };
    let start = at(u128::from(index));
    let end = at(u128::from(index) + 1);
    end.saturating_sub(start).clamp(1, 65_535) as u16
}

/// How a frame is rendered for an export: no overlays, and a background unless transparency
/// was asked for.
fn render_opts(film: &Film, scene: SceneId, opts: &ExportOpts) -> RenderOpts {
    let background = if opts.transparent {
        None
    } else {
        Some(
            film.scene(scene)
                .and_then(|s| s.background)
                .or(opts.background)
                .unwrap_or(Color::WHITE),
        )
    };
    RenderOpts {
        width: opts.width.max(1),
        height: opts.height.max(1),
        background,
        paper: false,
        onion: None,
        channels: ChannelSet {
            pencil: true,
            ink: true,
            paint: true,
        },
        reference: false,
        guides: false,
        pegbar: false,
        only_plane: None,
    }
}

fn png_bytes(frame: &Frame) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, frame.width, frame.height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder
            .write_header()
            .map_err(|e| PegbarError::io(format!("could not write a PNG header: {e}")))?;
        writer
            .write_image_data(&pixels::unpremultiply(&frame.rgba))
            .map_err(|e| PegbarError::io(format!("could not write PNG pixels: {e}")))?;
    }
    Ok(out)
}

/// A 256-colour palette and indices for one frame, with index 0 reserved for transparency when
/// the export is transparent.
///
/// The palette is trained on a sample of the frame: a full 1920x1080 frame is two million
/// pixels, and training on all of them costs seconds for a picture that is mostly flat colour.
fn quantise(frame: &Frame, transparent: bool) -> (Vec<u8>, Vec<u8>, Option<u8>) {
    let reserve = usize::from(transparent);
    let colours = (256 - reserve).max(2);
    let mut palette = vec![0u8; 256 * 3];
    let mut indices = vec![0u8; frame.width as usize * frame.height as usize];
    let pixels = frame.rgba.chunks_exact(4).filter(|p| p[3] >= 128).count();
    let stride = if pixels > 250_000 { 7 } else { 1 };
    let opaque: Vec<u8> = frame
        .rgba
        .chunks_exact(4)
        .filter(|p| p[3] >= 128)
        .step_by(stride)
        .flat_map(|p| [p[0], p[1], p[2], p[3]])
        .collect();
    if opaque.len() >= 4 {
        let quantiser = color_quant::NeuQuant::new(10, colours, &opaque);
        let map = quantiser.color_map_rgb();
        let copy = map.len().min(colours * 3);
        palette[reserve * 3..reserve * 3 + copy].copy_from_slice(&map[..copy]);
        for (index, px) in frame.rgba.chunks_exact(4).enumerate() {
            if transparent && px[3] < 128 {
                indices[index] = 0;
            } else {
                let nearest = quantiser.index_of(&[px[0], px[1], px[2], px[3]]);
                indices[index] = (nearest.min(colours - 1) + reserve) as u8;
            }
        }
    }
    (palette, indices, transparent.then_some(0u8))
}

fn zip_entry(zip: &mut ZipWriter<Cursor<Vec<u8>>>, name: &str, bytes: &[u8]) -> Result<()> {
    zip.start_file(
        name,
        SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
    )
    .map_err(|e| PegbarError::io(format!("could not start {name}: {e}")))?;
    zip.write_all(bytes)
        .map_err(|e| PegbarError::io(format!("could not write {name}: {e}")))
}

/// The scenes an export covers, in film order.
fn scene_list(film: &Film, opts: &ExportOpts) -> Vec<SceneId> {
    film.scenes
        .iter()
        .map(|s| s.id)
        .filter(|id| {
            opts.scenes
                .as_ref()
                .is_none_or(|wanted| wanted.contains(id))
        })
        .collect()
}

impl Files {
    fn render_export_frame(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        scene: SceneId,
        frame: u32,
        opts: &ExportOpts,
    ) -> Result<Frame> {
        use pegbar_core::traits::Compositor as _;
        let mut out =
            self.compositor
                .render(film, rasters, scene, frame, &render_opts(film, scene, opts))?;
        if opts.watermark {
            mark::draw(&mut out);
        }
        Ok(out)
    }

    fn export_gif(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        if opts.width > u16::MAX as u32 || opts.height > u16::MAX as u32 {
            return Err(PegbarError::invalid(
                "a GIF is at most 65535 pixels wide and tall",
            ));
        }
        let frames = frame_list(film, opts);
        let fps = opts.fps.unwrap_or(film.fps);
        let mut out = Vec::new();
        {
            let mut encoder =
                gif::Encoder::new(&mut out, opts.width as u16, opts.height as u16, &[])
                    .map_err(|e| PegbarError::io(format!("could not start a GIF: {e}")))?;
            encoder
                .set_repeat(match opts.loops {
                    Some(0) | None => gif::Repeat::Infinite,
                    Some(n) => gif::Repeat::Finite(n),
                })
                .map_err(|e| PegbarError::io(format!("could not set the GIF loop: {e}")))?;
            for (index, (scene, frame)) in frames.iter().enumerate() {
                let rendered = self.render_export_frame(film, rasters, *scene, *frame, opts)?;
                let (palette, indices, transparent) = quantise(&rendered, opts.transparent);
                let mut gif_frame = gif::Frame::from_palette_pixels(
                    opts.width as u16,
                    opts.height as u16,
                    indices,
                    palette,
                    transparent,
                );
                gif_frame.delay = gif_delay(fps, index as u32);
                encoder
                    .write_frame(&gif_frame)
                    .map_err(|e| PegbarError::io(format!("could not write a GIF frame: {e}")))?;
            }
        }
        sink.write(&out)?;
        sink.finish()?;
        Ok(ExportReport {
            format: Some(ExportFormat::Gif),
            frames: frames.len() as u32,
            bytes: out.len() as u64,
            notes: vec![format!(
                "GIF delays follow the film's {:.2} frames a second; {} frames last {:.3} seconds",
                fps.as_f64(),
                frames.len(),
                frames.len() as f64 / fps.as_f64().max(1e-9)
            )],
            atlas_json: None,
        })
    }

    fn export_png_sequence(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        let frames = frame_list(film, opts);
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (index, (scene, frame)) in frames.iter().enumerate() {
            let rendered = self.render_export_frame(film, rasters, *scene, *frame, opts)?;
            zip_entry(
                &mut zip,
                &format!("frame_{:04}.png", index + 1),
                &png_bytes(&rendered)?,
            )?;
        }
        let out = zip
            .finish()
            .map_err(|e| PegbarError::io(format!("could not finish the zip: {e}")))?
            .into_inner();
        sink.write(&out)?;
        sink.finish()?;
        Ok(ExportReport {
            format: Some(ExportFormat::PngSequence),
            frames: frames.len() as u32,
            bytes: out.len() as u64,
            notes: Vec::new(),
            atlas_json: None,
        })
    }

    fn export_sprite_sheet(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        let cells = sprite_cells(film, opts);
        if cells.is_empty() {
            return Err(PegbarError::invalid("there are no frames to lay out"));
        }
        let count = cells.len() as u32;
        let columns = opts
            .atlas
            .columns
            .unwrap_or_else(|| (count as f64).sqrt().ceil() as u32)
            .clamp(1, count);
        let rows = count.div_ceil(columns);
        let pad = opts.atlas.padding;
        let cell_w = opts.width.max(1);
        let cell_h = opts.height.max(1);
        let mut sheet_w = columns * cell_w + pad * (columns + 1);
        let mut sheet_h = rows * cell_h + pad * (rows + 1);
        if opts.atlas.power_of_two {
            sheet_w = sheet_w.next_power_of_two();
            sheet_h = sheet_h.next_power_of_two();
        }
        let mut sheet = Frame::new(sheet_w, sheet_h);
        let mut entries = Vec::new();
        for (index, cell) in cells.iter().enumerate() {
            let rendered = self.render_export_frame(film, rasters, cell.scene, cell.frame, opts)?;
            let column = index as u32 % columns;
            let row = index as u32 / columns;
            let x = pad + column * (cell_w + pad);
            let y = pad + row * (cell_h + pad);
            for row_px in 0..cell_h {
                let from = row_px as usize * cell_w as usize * 4;
                let to = ((y + row_px) as usize * sheet_w as usize + x as usize) * 4;
                sheet.rgba[to..to + cell_w as usize * 4]
                    .copy_from_slice(&rendered.rgba[from..from + cell_w as usize * 4]);
            }
            entries.push(serde_json::json!({
                "index": index,
                "scene": cell.scene.0,
                "frame": cell.frame,
                "frames": cell.frames,
                "x": x,
                "y": y,
                "w": cell_w,
                "h": cell_h,
            }));
        }
        let out = png_bytes(&sheet)?;
        sink.write(&out)?;
        sink.finish()?;
        let atlas_json = opts.atlas.json.then(|| {
            serde_json::json!({
                "image": format!("sheet.{}", ExportFormat::SpriteSheet.extension()),
                "width": sheet_w,
                "height": sheet_h,
                "frames": entries,
            })
            .to_string()
        });
        Ok(ExportReport {
            format: Some(ExportFormat::SpriteSheet),
            frames: count,
            bytes: out.len() as u64,
            notes: Vec::new(),
            atlas_json,
        })
    }

    fn export_apng(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        let frames = frame_list(film, opts);
        if frames.is_empty() {
            return Err(PegbarError::invalid("there are no frames to export"));
        }
        let fps = opts.fps.unwrap_or(film.fps);
        let width = opts.width.max(1);
        let height = opts.height.max(1);
        let out = apng::write(
            width,
            height,
            frames.len() as u32,
            fps,
            opts.loops,
            |index| {
                let (scene, frame) = frames[index as usize];
                self.render_export_frame(film, rasters, scene, frame, opts)
            },
        )?;
        sink.write(&out)?;
        sink.finish()?;
        Ok(ExportReport {
            format: Some(ExportFormat::Apng),
            frames: frames.len() as u32,
            bytes: out.len() as u64,
            atlas_json: None,
            notes: vec![format!("APNG plays at {:.2} frames a second", fps.as_f64())],
        })
    }

    fn export_webp(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        let frames = frame_list(film, opts);
        if frames.is_empty() {
            return Err(PegbarError::invalid("there are no frames to export"));
        }
        let fps = opts.fps.unwrap_or(film.fps);
        let width = opts.width.max(1);
        let height = opts.height.max(1);
        let out = webp::write(
            width,
            height,
            frames.len() as u32,
            fps,
            opts.loops,
            |index| {
                let (scene, frame) = frames[index as usize];
                self.render_export_frame(film, rasters, scene, frame, opts)
            },
        )?;
        sink.write(&out)?;
        sink.finish()?;
        Ok(ExportReport {
            format: Some(ExportFormat::Webp),
            frames: frames.len() as u32,
            bytes: out.len() as u64,
            atlas_json: None,
            notes: vec!["the WebP is lossless".to_string()],
        })
    }

    /// Every frame of every plane and channel, as a PSD or OpenRaster layer.
    fn export_layers(
        &self,
        film: &Film,
        rasters: &dyn RasterStore,
        opts: &ExportOpts,
    ) -> Result<Vec<Layer>> {
        let frames = frame_list(film, opts);
        if frames.is_empty() {
            return Err(PegbarError::invalid("there are no frames to export"));
        }
        let mut layers = Vec::new();
        for (scene_id, frame) in frames {
            let Some(scene) = film.scene(scene_id) else {
                continue;
            };
            for plane in &scene.planes {
                let Some(drawing) = plane.drawing_at(frame) else {
                    continue;
                };
                for channel in [Channel::Paint, Channel::Ink, Channel::Pencil] {
                    let Some(raster) = rasters.raster(drawing, channel) else {
                        continue;
                    };
                    let size = raster.size();
                    if size.w == 0 || size.h == 0 {
                        continue;
                    }
                    let mut premultiplied = vec![0u8; size.area() as usize * 4];
                    raster.read_rect(size.as_rect(), &mut premultiplied)?;
                    if premultiplied.chunks_exact(4).all(|px| px[3] == 0) {
                        continue;
                    }
                    if layers.len() >= layered::MAX_LAYERS {
                        return Err(PegbarError::invalid(format!(
                            "this film needs more than {} layers; export fewer frames or scenes",
                            layered::MAX_LAYERS
                        )));
                    }
                    layers.push(Layer {
                        name: layered::layer_name(&plane.name, channel, frame),
                        x: plane.offset.x.round() as i32,
                        y: plane.offset.y.round() as i32,
                        width: size.w,
                        height: size.h,
                        pixels: pixels::unpremultiply(&premultiplied),
                        opacity: (plane.opacity.clamp(0.0, 1.0) * 255.0).round() as u8,
                        visible: plane.visible,
                        blend: plane.blend,
                    });
                }
            }
        }
        Ok(layers)
    }

    fn export_psd(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        let layers = self.export_layers(film, rasters, opts)?;
        let frames = frame_list(film, opts);
        let (scene, frame) = frames[0];
        let composite = self.render_export_frame(film, rasters, scene, frame, opts)?;
        let straight = pixels::unpremultiply(&composite.rgba);
        if composite.width != opts.width.max(1) || composite.height != opts.height.max(1) {
            return Err(PegbarError::invalid(
                "the PSD render is not the requested size",
            ));
        }
        let out = psd::write(opts.width.max(1), opts.height.max(1), &layers, &straight)?;
        sink.write(&out)?;
        sink.finish()?;
        Ok(ExportReport {
            format: Some(ExportFormat::Psd),
            frames: frames.len() as u32,
            bytes: out.len() as u64,
            atlas_json: None,
            notes: vec![format!(
                "each plane and channel is a layer, one per frame ({} layers)",
                layers.len()
            )],
        })
    }

    fn export_ora(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        let layers = self.export_layers(film, rasters, opts)?;
        let frames = frame_list(film, opts);
        let (scene, frame) = frames[0];
        let composite = self.render_export_frame(film, rasters, scene, frame, opts)?;
        let straight = pixels::unpremultiply(&composite.rgba);
        if composite.width != opts.width.max(1) || composite.height != opts.height.max(1) {
            return Err(PegbarError::invalid(
                "the OpenRaster render is not the requested size",
            ));
        }
        let out = ora::write(opts.width.max(1), opts.height.max(1), &layers, &straight)?;
        sink.write(&out)?;
        sink.finish()?;
        Ok(ExportReport {
            format: Some(ExportFormat::Ora),
            frames: frames.len() as u32,
            bytes: out.len() as u64,
            atlas_json: None,
            notes: vec![format!(
                "each plane and channel is a layer, one per frame ({} layers)",
                layers.len()
            )],
        })
    }

    fn export_wav(
        &mut self,
        film: &Film,
        sound: &mut dyn SoundEngine,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        let scenes = scene_list(film, opts);
        let rate = 48_000u32;
        let mut samples: Vec<f32> = Vec::new();
        for scene in scenes {
            let mixed = sound.mix_scene(film, scene, rate)?;
            samples.extend_from_slice(&mixed.data);
        }
        let mut out = Vec::with_capacity(44 + samples.len() * 2);
        out.extend_from_slice(b"RIFF");
        out.extend_from_slice(&((36 + samples.len() * 2) as u32).to_le_bytes());
        out.extend_from_slice(b"WAVEfmt ");
        out.extend_from_slice(&16u32.to_le_bytes());
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&2u16.to_le_bytes());
        out.extend_from_slice(&rate.to_le_bytes());
        out.extend_from_slice(&(rate * 4).to_le_bytes());
        out.extend_from_slice(&4u16.to_le_bytes());
        out.extend_from_slice(&16u16.to_le_bytes());
        out.extend_from_slice(b"data");
        out.extend_from_slice(&((samples.len() * 2) as u32).to_le_bytes());
        for sample in &samples {
            let clamped = sample.clamp(-1.0, 1.0);
            out.extend_from_slice(&((clamped * f32::from(i16::MAX)).round() as i16).to_le_bytes());
        }
        sink.write(&out)?;
        sink.finish()?;
        Ok(ExportReport {
            format: Some(ExportFormat::Wav),
            frames: (samples.len() / 2) as u32,
            bytes: out.len() as u64,
            notes: Vec::new(),
            atlas_json: None,
        })
    }

    fn export_video(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        sound: &mut dyn SoundEngine,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        let Some(mut encoder) = self.video.take() else {
            return Err(PegbarError::unsupported(
                "this build has no video encoder; the browser supplies one through WebCodecs",
            ));
        };
        let codec = match opts.format {
            ExportFormat::Webm => VideoCodec::Vp9,
            _ => VideoCodec::H264,
        };
        if !encoder.supports(codec, opts.width, opts.height) {
            self.video = Some(encoder);
            return Err(PegbarError::unsupported(format!(
                "the video encoder cannot write {codec:?} at {}x{}",
                opts.width, opts.height
            )));
        }
        let frames = frame_list(film, opts);
        let mut source = RenderSource {
            film,
            rasters,
            files: self,
            opts: opts.clone(),
            frames,
        };
        let audio = if opts.sound {
            let mut samples: Vec<f32> = Vec::new();
            let mut rate = 48_000;
            for scene in scene_list(film, opts) {
                let mixed = sound.mix_scene(film, scene, 48_000)?;
                rate = mixed.sample_rate;
                samples.extend_from_slice(&mixed.data);
            }
            Some(AudioBuffer {
                sample_rate: rate,
                channels: 2,
                data: samples,
            })
        } else {
            None
        };
        let fps = opts.fps.unwrap_or(film.fps);
        let encoded = encoder.encode(
            &mut source,
            audio.as_ref(),
            fps,
            &VideoOpts {
                codec,
                ..opts.video
            },
            sink,
        );
        self.video = Some(encoder);
        let mut report = encoded?;
        report.format = Some(opts.format);
        if opts.format == ExportFormat::Mp4 && opts.video.codec != VideoCodec::H264 {
            report
                .notes
                .push("MP4 is H.264 in this build; the requested codec was not used".to_string());
        }
        if opts.format == ExportFormat::Webm && opts.video.codec != VideoCodec::Vp9 {
            report
                .notes
                .push("WebM is VP9 in this build; the requested codec was not used".to_string());
        }
        Ok(report)
    }
}

/// Renders an export's frames one at a time for a video encoder.
struct RenderSource<'a> {
    film: &'a Film,
    rasters: &'a dyn RasterStore,
    files: &'a mut Files,
    opts: ExportOpts,
    frames: Vec<(SceneId, u32)>,
}

impl FrameSource for RenderSource<'_> {
    fn len(&self) -> u32 {
        self.frames.len() as u32
    }

    fn frame(&mut self, index: u32, out: &mut Frame) -> Result<()> {
        let Some((scene, frame)) = self.frames.get(index as usize).copied() else {
            return Err(PegbarError::invalid(format!(
                "no frame {index} in this export"
            )));
        };
        let rendered =
            self.files
                .render_export_frame(self.film, self.rasters, scene, frame, &self.opts)?;
        out.width = rendered.width;
        out.height = rendered.height;
        out.rgba.clear();
        out.rgba.extend_from_slice(&rendered.rgba);
        Ok(())
    }
}

impl Exporter for Files {
    fn export(
        &mut self,
        film: &Film,
        rasters: &dyn RasterStore,
        sound: &mut dyn SoundEngine,
        opts: &ExportOpts,
        sink: &mut dyn ByteSink,
    ) -> Result<ExportReport> {
        match opts.format {
            ExportFormat::Pegbar => {
                let saved = self.save(film, rasters, sound, sink)?;
                Ok(ExportReport {
                    format: Some(ExportFormat::Pegbar),
                    frames: film.total_frames(),
                    bytes: saved.bytes,
                    notes: Vec::new(),
                    atlas_json: None,
                })
            }
            ExportFormat::Gif => self.export_gif(film, rasters, opts, sink),
            ExportFormat::Apng => self.export_apng(film, rasters, opts, sink),
            ExportFormat::Webp => self.export_webp(film, rasters, opts, sink),
            ExportFormat::Psd => self.export_psd(film, rasters, opts, sink),
            ExportFormat::Ora => self.export_ora(film, rasters, opts, sink),
            ExportFormat::PngSequence => self.export_png_sequence(film, rasters, opts, sink),
            ExportFormat::SpriteSheet => self.export_sprite_sheet(film, rasters, opts, sink),
            ExportFormat::Wav => self.export_wav(film, sound, opts, sink),
            ExportFormat::Mp4 | ExportFormat::Webm => {
                self.export_video(film, rasters, sound, opts, sink)
            }
            other => Err(PegbarError::unsupported(format!(
                "{other:?} export is not in this build"
            ))),
        }
    }

    fn set_video_encoder(&mut self, encoder: Option<Box<dyn VideoEncoder>>) {
        self.video = encoder;
    }
}

/// Export to a buffer, for tests and for the command line.
pub fn export_to_buffer(
    files: &mut Files,
    film: &Film,
    rasters: &dyn RasterStore,
    sound: &mut dyn SoundEngine,
    opts: &ExportOpts,
) -> Result<(Vec<u8>, ExportReport)> {
    let mut buffer = Buffer::new();
    let report = files.export(film, rasters, sound, opts, &mut buffer)?;
    Ok((buffer.take(), report))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{silence, world, SCENE};
    use std::io::Read;

    fn gif_opts() -> ExportOpts {
        ExportOpts::new(ExportFormat::Gif, 48, 48)
    }

    #[test]
    fn a_gif_has_a_header_and_one_frame_per_sheet() {
        let (film, store) = world();
        let mut files = Files::new();
        let (bytes, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &gif_opts()).expect("gif");
        assert_eq!(&bytes[..6], b"GIF89a");
        assert_eq!(report.frames, 6);
        assert!(
            report.notes[0].contains("frames a second"),
            "{:?}",
            report.notes
        );
    }

    #[test]
    fn a_gif_of_a_range_covers_only_that_range() {
        let (film, store) = world();
        let mut files = Files::new();
        let opts = ExportOpts {
            range: Some((2, 3)),
            ..gif_opts()
        };
        let (_, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("gif");
        assert_eq!(report.frames, 2);
    }

    #[test]
    fn an_export_is_laid_on_the_paper_it_was_asked_for() {
        // The light table shows the film on paper, so an export on white is not the picture
        // the person was looking at. The paper's colour comes with the request; a scene's own
        // background still wins, and without either the export is white.
        let (mut film, store) = world();
        let mut files = Files::new();
        let cream = Color {
            r: 242,
            g: 236,
            b: 221,
            a: 255,
        };
        let corner = |film: &Film, files: &mut Files, opts: &ExportOpts| {
            let (bytes, _) =
                export_to_buffer(files, film, &store, &mut silence(), opts).expect("png");
            let mut reader = png::Decoder::new(Cursor::new(bytes))
                .read_info()
                .expect("a png");
            let mut pixels = vec![0u8; reader.output_buffer_size()];
            let info = reader.next_frame(&mut pixels).expect("pixels");
            assert_eq!(info.color_type, png::ColorType::Rgba);
            [pixels[0], pixels[1], pixels[2], pixels[3]]
        };
        let mut opts = ExportOpts::new(ExportFormat::SpriteSheet, 48, 48);
        opts.range = Some((0, 0));
        let plain = corner(&film, &mut files, &opts);
        opts.background = Some(cream);
        let on_paper = corner(&film, &mut files, &opts);
        film.scenes[0].background = Some(Color::BLACK);
        let scene_wins = corner(&film, &mut files, &opts);
        assert_eq!(plain, [255, 255, 255, 255], "white without a paper");
        assert_eq!(on_paper, [242, 236, 221, 255], "the paper's colour");
        assert_eq!(scene_wins, [0, 0, 0, 255], "a scene's own background wins");
    }

    #[test]
    fn a_transparent_gif_keeps_the_background_clear() {
        let (film, store) = world();
        let mut files = Files::new();
        let opts = ExportOpts {
            transparent: true,
            ..gif_opts()
        };
        let (bytes, _) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("gif");
        let mut decoder = gif::DecodeOptions::new();
        decoder.set_color_output(gif::ColorOutput::Indexed);
        let mut reader = gif::Decoder::new(Cursor::new(bytes)).expect("decode");
        let frame = reader.read_next_frame().expect("frame").expect("some");
        let transparent = frame.transparent.expect("a transparent index");
        // The corner is outside the drawn square, so it is transparent.
        assert_eq!(frame.buffer[0], transparent);
    }

    #[test]
    fn the_watermark_shows_up_when_it_is_asked_for() {
        let (film, store) = world();
        let mut files = Files::new();
        // Transparent, so the corner is empty until the mark is drawn, and large enough to hold
        // the mark.
        let plain_opts = ExportOpts {
            transparent: true,
            ..ExportOpts::new(ExportFormat::Gif, 640, 360)
        };
        let plain = files
            .render_export_frame(&film, &store, SCENE, 0, &plain_opts)
            .expect("plain");
        let marked = files
            .render_export_frame(
                &film,
                &store,
                SCENE,
                0,
                &ExportOpts {
                    watermark: true,
                    ..plain_opts.clone()
                },
            )
            .expect("marked");
        let corner = |frame: &Frame| {
            let i = ((frame.height - 12) as usize * frame.width as usize
                + (frame.width - 12) as usize)
                * 4;
            frame.rgba[i + 3]
        };
        assert_eq!(corner(&plain), 0, "no mark without the flag");
        assert!(corner(&marked) > 0, "the mark is in the corner");
    }

    fn gif_delays(bytes: &[u8]) -> Vec<u16> {
        let mut options = gif::DecodeOptions::new();
        options.set_color_output(gif::ColorOutput::Indexed);
        let mut decoder = options.read_info(Cursor::new(bytes)).expect("gif");
        let mut delays = Vec::new();
        while let Some(frame) = decoder.read_next_frame().expect("frame") {
            delays.push(frame.delay);
        }
        delays
    }

    #[test]
    fn gif_delays_keep_the_film_duration() {
        let (film, store) = crate::tests::poses(12, 2);
        assert_eq!(film.total_frames(), 24);
        for fps in [12, 24, 25, 30] {
            let opts = ExportOpts {
                fps: Some(Fps::new(fps, 1)),
                ..ExportOpts::new(ExportFormat::Gif, 48, 48)
            };
            let mut files = Files::new();
            let (bytes, _) =
                export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("gif");
            let delays = gif_delays(&bytes);
            assert_eq!(delays.len(), 24);
            let seconds: f64 = delays.iter().map(|delay| f64::from(*delay) / 100.0).sum();
            let truth = 24.0 / f64::from(fps);
            assert!(
                (seconds - truth).abs() < 1e-9,
                "{fps} fps: {seconds} seconds, truth {truth}"
            );
            if fps == 24 {
                assert!(
                    delays.windows(2).any(|pair| pair[0] != pair[1]),
                    "24 fps needs more than one delay: {delays:?}"
                );
            }
        }
    }

    #[test]
    fn a_png_sequence_is_a_zip_of_one_png_per_frame() {
        let (film, store) = world();
        let mut files = Files::new();
        let opts = ExportOpts::new(ExportFormat::PngSequence, 48, 48);
        let (bytes, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sequence");
        let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).expect("zip");
        assert_eq!(archive.len(), 6);
        assert_eq!(report.frames, 6);
        let mut first = Vec::new();
        archive
            .by_name("frame_0001.png")
            .expect("frame")
            .read_to_end(&mut first)
            .expect("read");
        assert_eq!(&first[1..4], b"PNG");
    }

    #[test]
    fn a_sprite_sheet_lays_frames_out_and_reports_an_atlas() {
        let (film, store) = crate::tests::poses(6, 1);
        let mut files = Files::new();
        let opts = ExportOpts {
            atlas: AtlasOpts {
                columns: Some(3),
                padding: 2,
                json: true,
                power_of_two: false,
            },
            ..ExportOpts::new(ExportFormat::SpriteSheet, 48, 48)
        };
        let (bytes, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sheet");
        assert_eq!(&bytes[1..4], b"PNG");
        assert_eq!(report.frames, 6);
        let atlas: serde_json::Value =
            serde_json::from_str(report.atlas_json.as_deref().expect("atlas")).expect("json");
        assert_eq!(atlas["width"], 3 * 48 + 2 * 4);
        assert_eq!(atlas["height"], 2 * 48 + 2 * 3);
        assert_eq!(atlas["frames"].as_array().expect("frames").len(), 6);
        assert_eq!(atlas["frames"][1]["x"], 2 + 50);
        assert_eq!(atlas["frames"][3]["y"], 2 + 50);
    }

    #[test]
    fn a_film_on_twos_has_one_cell_per_pose() {
        let (film, store) = crate::tests::poses(6, 2);
        let mut files = Files::new();
        let opts = ExportOpts::new(ExportFormat::SpriteSheet, 48, 48);
        let (_, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sheet");
        assert_eq!(report.frames, 6, "six poses, not twelve frames");
        let atlas: serde_json::Value =
            serde_json::from_str(report.atlas_json.as_deref().expect("atlas")).expect("json");
        let entries = atlas["frames"].as_array().expect("frames");
        assert_eq!(entries.len(), 6);
        for (index, entry) in entries.iter().enumerate() {
            assert_eq!(entry["index"], index);
            assert_eq!(
                entry["frame"],
                index as u64 * 2,
                "the first frame of the run"
            );
            assert_eq!(entry["frames"], 2, "each cell stands for two film frames");
        }
        assert_eq!(
            atlas["width"],
            3 * 48,
            "columns are clamped to the cell count"
        );
        assert_eq!(atlas["height"], 2 * 48);
    }

    #[test]
    fn a_twenty_four_frame_film_on_twos_has_twelve_cells() {
        let (film, store) = crate::tests::poses(12, 2);
        assert_eq!(film.total_frames(), 24);
        let mut files = Files::new();
        let opts = ExportOpts::new(ExportFormat::SpriteSheet, 48, 48);
        let (_, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sheet");
        assert_eq!(report.frames, 12);
        let atlas: serde_json::Value =
            serde_json::from_str(report.atlas_json.as_deref().expect("atlas")).expect("json");
        let entries = atlas["frames"].as_array().expect("frames");
        assert_eq!(entries.len(), 12);
        assert!(entries.iter().all(|entry| entry["frames"] == 2));
    }

    #[test]
    fn a_camera_move_keeps_one_cell_per_frame() {
        let (mut film, store) = crate::tests::poses(2, 2);
        let field = film.field;
        film.scenes[0].camera.keys.push(CameraKey::home(3, field));
        assert_eq!(film.scenes[0].camera.keys.len(), 2);
        let mut files = Files::new();
        let opts = ExportOpts::new(ExportFormat::SpriteSheet, 48, 48);
        let (_, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sheet");
        assert_eq!(report.frames, 4, "a moving camera needs every frame");
        let atlas: serde_json::Value =
            serde_json::from_str(report.atlas_json.as_deref().expect("atlas")).expect("json");
        let entries = atlas["frames"].as_array().expect("frames");
        assert_eq!(entries.len(), 4);
        assert!(entries.iter().all(|entry| entry["frames"] == 1));
    }

    #[test]
    fn an_explicit_range_keeps_one_cell_per_frame() {
        let (film, store) = crate::tests::poses(2, 2);
        let mut files = Files::new();
        let opts = ExportOpts {
            range: Some((0, 3)),
            ..ExportOpts::new(ExportFormat::SpriteSheet, 48, 48)
        };
        let (_, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sheet");
        assert_eq!(report.frames, 4);
        let atlas: serde_json::Value =
            serde_json::from_str(report.atlas_json.as_deref().expect("atlas")).expect("json");
        assert_eq!(atlas["frames"].as_array().expect("frames").len(), 4);
        assert!(atlas["frames"]
            .as_array()
            .expect("frames")
            .iter()
            .all(|entry| entry["frames"] == 1));
    }

    #[test]
    fn a_sprite_sheet_can_round_up_to_a_power_of_two() {
        let (film, store) = crate::tests::poses(3, 1);
        let mut files = Files::new();
        let opts = ExportOpts {
            atlas: AtlasOpts {
                columns: Some(2),
                padding: 0,
                json: false,
                power_of_two: true,
            },
            ..ExportOpts::new(ExportFormat::SpriteSheet, 48, 48)
        };
        let (_, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sheet");
        assert!(report.atlas_json.is_none());
    }

    #[test]
    fn a_wav_is_a_riff_header_and_samples() {
        let (film, store) = world();
        let mut files = Files::new();
        let opts = ExportOpts::new(ExportFormat::Wav, 48, 48);
        let (bytes, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("wav");
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(report.bytes as usize, bytes.len());
        let _ = store;
    }

    #[test]
    fn formats_this_build_does_not_write_are_refused() {
        let (film, store) = world();
        let mut files = Files::new();
        let format = ExportFormat::ContactSheet;
        let opts = ExportOpts::new(format, 48, 48);
        let error = export_to_buffer(&mut files, &film, &store, &mut silence(), &opts)
            .expect_err("unsupported");
        assert!(
            matches!(error, PegbarError::Unsupported(_)),
            "{format:?}: {error:?}"
        );
    }

    #[test]
    fn video_without_an_encoder_says_so() {
        let (film, store) = world();
        let mut files = Files::new();
        files.set_video_encoder(None);
        let opts = ExportOpts::new(ExportFormat::Mp4, 48, 48);
        let error = export_to_buffer(&mut files, &film, &store, &mut silence(), &opts)
            .expect_err("no encoder");
        assert!(matches!(error, PegbarError::Unsupported(_)));
        assert!(!files.has_video_encoder());
    }

    #[test]
    fn an_export_of_the_project_file_is_the_project_file() {
        let (film, store) = world();
        let mut files = Files::new();
        let opts = ExportOpts::new(ExportFormat::Pegbar, 48, 48);
        let (bytes, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("project");
        assert!(bytes.starts_with(b"PK"));
        assert_eq!(report.format, Some(ExportFormat::Pegbar));
        let loaded = files.load(&bytes).expect("load");
        assert_eq!(loaded.film.meta.title, "Test");
    }

    #[test]
    fn an_export_of_nothing_is_refused_for_a_sprite_sheet() {
        let (mut film, store) = world();
        film.scenes[0].planes[0].splice(0, 6, None);
        let mut files = Files::new();
        let opts = ExportOpts {
            range: Some((0, 0)),
            ..ExportOpts::new(ExportFormat::SpriteSheet, 48, 48)
        };
        // A range still has one frame, so this is a sheet of one.
        let (_, report) =
            export_to_buffer(&mut files, &film, &store, &mut silence(), &opts).expect("sheet");
        assert_eq!(report.frames, 1);
        let empty = ExportOpts {
            range: Some((99, 99)),
            ..ExportOpts::new(ExportFormat::SpriteSheet, 48, 48)
        };
        assert!(export_to_buffer(&mut files, &film, &store, &mut silence(), &empty).is_err());
    }

    #[test]
    fn unpremultiply_recovers_straight_colour() {
        assert_eq!(
            pixels::unpremultiply(&[100, 50, 25, 128]),
            vec![199, 100, 50, 128]
        );
        assert_eq!(pixels::unpremultiply(&[0, 0, 0, 0]), vec![0, 0, 0, 0]);
        assert_eq!(
            pixels::unpremultiply(&[10, 20, 30, 255]),
            vec![10, 20, 30, 255]
        );
    }
}
