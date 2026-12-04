//! The browser boundary.
//!
//! One `WasmSession` wraps a [`session::Session`] and exposes it to JavaScript. Model objects
//! cross as JSON (so every number is a plain JavaScript number), pixels as `Uint8Array`, audio as
//! `Float32Array`, and errors as `{ kind, message }`.
//!
//! Ids cross as `u32`: they are small counters, and a JavaScript number is the natural shape.
//! The rules are in `docs/API.md`.

#![warn(missing_docs)]

use js_sys::{Float32Array, Object, Reflect, Uint8Array};
use pegbar_core::prelude::*;
use serde::de::DeserializeOwned;
use serde::Serialize;
use session::Session;
use wasm_bindgen::prelude::*;

/// An open film and its engines, as the browser sees them.
#[wasm_bindgen]
pub struct WasmSession {
    inner: Session,
}

fn kind_of(error: &PegbarError) -> &'static str {
    match error {
        PegbarError::Invalid(_) => "invalid",
        PegbarError::Unsupported(_) => "unsupported",
        PegbarError::Io(_) => "io",
        PegbarError::Format(_) => "format",
        PegbarError::Licence(_) => "licence",
        PegbarError::OutOfMemory(_) => "memory",
        PegbarError::NoSuchDrawing(_)
        | PegbarError::NoSuchScene(_)
        | PegbarError::NoSuchPlane(_)
        | PegbarError::NoSuchStroke(_)
        | PegbarError::NoSuchSound(_) => "missing",
        PegbarError::FrameOutOfRange { .. } => "range",
        PegbarError::Internal(_) => "internal",
    }
}

/// Turn an engine error into `{ kind, message }` for the application to show.
fn err(error: PegbarError) -> JsValue {
    let object = Object::new();
    let _ = Reflect::set(&object, &"kind".into(), &kind_of(&error).into());
    let _ = Reflect::set(&object, &"message".into(), &error.to_string().into());
    object.into()
}

fn to_js<T: Serialize>(value: &T) -> Result<JsValue, JsValue> {
    let json = serde_json::to_string(value)
        .map_err(|e| err(PegbarError::internal(format!("could not serialise: {e}"))))?;
    js_sys::JSON::parse(&json).map_err(|e| {
        err(PegbarError::internal(format!(
            "could not build a value: {e:?}"
        )))
    })
}

fn from_js<T: DeserializeOwned>(value: JsValue) -> Result<T, JsValue> {
    let json = js_sys::JSON::stringify(&value).map_err(|e| {
        err(PegbarError::invalid(format!(
            "could not read a value: {e:?}"
        )))
    })?;
    let text: String = json.into();
    serde_json::from_str(&text).map_err(|e| {
        err(PegbarError::invalid(format!(
            "a value was the wrong shape: {e}"
        )))
    })
}

fn id(value: u32) -> u64 {
    u64::from(value)
}

fn drawing(value: u32) -> DrawingId {
    DrawingId(id(value))
}

fn scene(value: u32) -> SceneId {
    SceneId(id(value))
}

fn plane(value: u32) -> PlaneId {
    PlaneId(id(value))
}

fn optional_drawing(value: Option<u32>) -> Option<DrawingId> {
    value.map(drawing)
}

#[wasm_bindgen]
impl WasmSession {
    /// A new film of `frames` frames at `fps_num`/`fps_den`, `width` by `height` pixels.
    #[wasm_bindgen(constructor)]
    pub fn new(fps_num: u32, fps_den: u32, width: u32, height: u32, frames: u32) -> Self {
        WasmSession {
            inner: Session::new(
                Fps::new(fps_num.max(1), fps_den.max(1)),
                Field::new(width.max(1), height.max(1), 96.0),
                frames,
            ),
        }
    }

    /// Open a project file.
    #[wasm_bindgen(js_name = fromProject)]
    pub fn from_project(bytes: &[u8]) -> Result<WasmSession, JsValue> {
        let (inner, warnings) = Session::from_project(bytes).map_err(err)?;
        let session = WasmSession { inner };
        let _ = warnings;
        Ok(session)
    }

    /// The warnings from opening a project file.
    #[wasm_bindgen(js_name = openProject)]
    pub fn open_project(&mut self, bytes: &[u8]) -> Result<JsValue, JsValue> {
        let warnings = self.inner.load(bytes).map_err(err)?;
        to_js(&warnings)
    }

    // ------------------------------------------------------------ document

    /// The document, as JSON.
    #[wasm_bindgen(js_name = film)]
    pub fn film(&self) -> Result<JsValue, JsValue> {
        to_js(self.inner.film())
    }

    /// Replace the document.
    #[wasm_bindgen(js_name = setFilm)]
    pub fn set_film(&mut self, film: JsValue) -> Result<(), JsValue> {
        let film: Film = from_js(film)?;
        self.inner.set_film(film).map_err(err)
    }

    /// Rename the film. The title is saved with the project.
    #[wasm_bindgen(js_name = setTitle)]
    pub fn set_title(&mut self, title: String) -> Result<(), JsValue> {
        self.inner.set_title(title).map_err(err)
    }

    /// Choose the scene the studio is working on. It is saved with the project.
    #[wasm_bindgen(js_name = setActiveScene)]
    pub fn set_active_scene(&mut self, scene_id: u32) -> Result<(), JsValue> {
        self.inner.set_active_scene(scene(scene_id)).map_err(err)
    }

    /// What is wrong with the film.
    #[wasm_bindgen(js_name = validate)]
    pub fn validate(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.validate())
    }

    /// Render one frame the way an export writes it: with the free tier's mark when the licence
    /// asks for one. The light table uses `renderFrame`, which never carries the mark.
    #[wasm_bindgen(js_name = renderFrameForExport)]
    pub fn render_frame_for_export(
        &mut self,
        scene_id: u32,
        frame: u32,
        opts: JsValue,
    ) -> Result<Uint8Array, JsValue> {
        let opts: RenderOpts = from_js(opts)?;
        let pixels = self
            .inner
            .render_frame_for_export(scene(scene_id), frame, &opts)
            .map_err(err)?;
        // SAFETY: as renderFrame: the slice points into the session's frame buffer, which lives
        // as long as the session; the application must copy or upload it before rendering again.
        Ok(unsafe { Uint8Array::view(pixels) })
    }

    /// Bytes of memory the session holds.
    #[wasm_bindgen(js_name = memoryBytes)]
    pub fn memory_bytes(&self) -> usize {
        self.inner.memory_bytes()
    }

    /// Bytes the drawings hold, without the frame cache.
    #[wasm_bindgen(js_name = drawingBytes)]
    pub fn drawing_bytes(&self) -> usize {
        self.inner.drawing_bytes()
    }

    // ------------------------------------------------------------ paper

    /// Start a stroke. `target`, `brush`, `color` and `sample` are JSON objects.
    #[wasm_bindgen(js_name = strokeBegin)]
    pub fn stroke_begin(
        &mut self,
        target: JsValue,
        brush: JsValue,
        color: JsValue,
        sample: JsValue,
    ) -> Result<u32, JsValue> {
        let target: RasterTarget = from_js(target)?;
        let brush: Brush = from_js(brush)?;
        let color: Color = from_js(color)?;
        let sample: Sample = from_js(sample)?;
        let stroke = self
            .inner
            .stroke_begin(target, &brush, color, &sample)
            .map_err(err)?;
        Ok(stroke.0 as u32)
    }

    /// Add a sample to the stroke in progress.
    #[wasm_bindgen(js_name = strokeExtend)]
    pub fn stroke_extend(&mut self, stroke: u32, sample: JsValue) -> Result<(), JsValue> {
        let sample: Sample = from_js(sample)?;
        self.inner
            .stroke_extend(StrokeId(id(stroke)), &sample)
            .map_err(err)
    }

    /// Finish the stroke.
    #[wasm_bindgen(js_name = strokeEnd)]
    pub fn stroke_end(&mut self, stroke: u32) -> Result<(), JsValue> {
        self.inner.stroke_end(StrokeId(id(stroke))).map_err(err)
    }

    /// Abandon the stroke.
    #[wasm_bindgen(js_name = strokeCancel)]
    pub fn stroke_cancel(&mut self, stroke: u32) -> Result<(), JsValue> {
        self.inner.stroke_cancel(StrokeId(id(stroke))).map_err(err)
    }

    // ------------------------------------------------------------ sheet

    /// Create a blank drawing on the active channel.
    #[wasm_bindgen(js_name = newDrawing)]
    pub fn new_drawing(&mut self, name: Option<String>) -> Result<u32, JsValue> {
        Ok(self.inner.new_drawing(name).map_err(err)?.0 as u32)
    }

    /// Create a channel on a drawing if it does not exist.
    #[wasm_bindgen(js_name = ensureChannel)]
    pub fn ensure_channel(&mut self, drawing_id: u32, channel: JsValue) -> Result<(), JsValue> {
        let channel: Channel = from_js(channel)?;
        self.inner
            .ensure_channel(drawing(drawing_id), channel)
            .map_err(err)
    }

    /// Copy a drawing, pixels included.
    #[wasm_bindgen(js_name = duplicateDrawing)]
    pub fn duplicate_drawing(&mut self, drawing_id: u32) -> Result<u32, JsValue> {
        Ok(self
            .inner
            .duplicate_drawing(drawing(drawing_id))
            .map_err(err)?
            .0 as u32)
    }

    /// Remove a drawing and every exposure that shows it.
    #[wasm_bindgen(js_name = removeDrawing)]
    pub fn remove_drawing(&mut self, drawing_id: u32) -> Result<(), JsValue> {
        self.inner.remove_drawing(drawing(drawing_id)).map_err(err)
    }

    /// Rename a drawing.
    #[wasm_bindgen(js_name = renameDrawing)]
    pub fn rename_drawing(&mut self, drawing_id: u32, name: String) -> Result<(), JsValue> {
        self.inner
            .rename_drawing(drawing(drawing_id), name)
            .map_err(err)
    }

    /// Show a drawing on a run of frames.
    #[wasm_bindgen(js_name = setExposure)]
    pub fn set_exposure(
        &mut self,
        scene_id: u32,
        plane_id: u32,
        start: u32,
        len: u32,
        drawing_id: Option<u32>,
    ) -> Result<(), JsValue> {
        self.inner
            .set_exposure(
                scene(scene_id),
                plane(plane_id),
                start,
                len,
                optional_drawing(drawing_id),
            )
            .map_err(err)
    }

    /// Insert frames on every plane of a scene.
    #[wasm_bindgen(js_name = insertFrames)]
    pub fn insert_frames(
        &mut self,
        scene_id: u32,
        plane_id: u32,
        start: u32,
        len: u32,
        drawing_id: Option<u32>,
    ) -> Result<(), JsValue> {
        self.inner
            .insert_frames(
                scene(scene_id),
                plane(plane_id),
                start,
                len,
                optional_drawing(drawing_id),
            )
            .map_err(err)
    }

    /// Remove frames from every plane of a scene.
    #[wasm_bindgen(js_name = removeFrames)]
    pub fn remove_frames(&mut self, scene_id: u32, start: u32, len: u32) -> Result<(), JsValue> {
        self.inner
            .remove_frames(scene(scene_id), start, len)
            .map_err(err)
    }

    /// Change a scene's length.
    #[wasm_bindgen(js_name = setSceneLength)]
    pub fn set_scene_length(&mut self, scene_id: u32, length: u32) -> Result<(), JsValue> {
        self.inner
            .set_scene_length(scene(scene_id), length)
            .map_err(err)
    }

    /// Slide a plane's exposures.
    #[wasm_bindgen(js_name = slipPlane)]
    pub fn slip_plane(&mut self, scene_id: u32, plane_id: u32, by: i32) -> Result<(), JsValue> {
        self.inner
            .slip_plane(scene(scene_id), plane(plane_id), by)
            .map_err(err)
    }

    /// Add a plane to a scene.
    #[wasm_bindgen(js_name = addPlane)]
    pub fn add_plane(
        &mut self,
        scene_id: u32,
        name: String,
        index: Option<usize>,
    ) -> Result<u32, JsValue> {
        Ok(self
            .inner
            .add_plane(scene(scene_id), name, PlaneKind::Character, index)
            .map_err(err)?
            .0 as u32)
    }

    /// Add a reference plane: a guide to draw over, never rendered in the film.
    #[wasm_bindgen(js_name = addReferencePlane)]
    pub fn add_reference_plane(
        &mut self,
        scene_id: u32,
        name: String,
        index: Option<usize>,
    ) -> Result<u32, JsValue> {
        Ok(self
            .inner
            .add_plane(scene(scene_id), name, PlaneKind::Reference, index)
            .map_err(err)?
            .0 as u32)
    }

    /// Remove a plane.
    #[wasm_bindgen(js_name = removePlane)]
    pub fn remove_plane(&mut self, scene_id: u32, plane_id: u32) -> Result<(), JsValue> {
        self.inner
            .remove_plane(scene(scene_id), plane(plane_id))
            .map_err(err)
    }

    /// Move a plane in the stack.
    #[wasm_bindgen(js_name = movePlane)]
    pub fn move_plane(
        &mut self,
        scene_id: u32,
        plane_id: u32,
        index: usize,
    ) -> Result<(), JsValue> {
        self.inner
            .move_plane(scene(scene_id), plane(plane_id), index)
            .map_err(err)
    }

    /// Change a plane's properties.
    #[wasm_bindgen(js_name = setPlane)]
    pub fn set_plane(
        &mut self,
        scene_id: u32,
        plane_id: u32,
        change: JsValue,
    ) -> Result<(), JsValue> {
        let change: PlaneChange = from_js(change)?;
        self.inner
            .set_plane(scene(scene_id), plane(plane_id), change)
            .map_err(err)
    }

    /// Add a scene.
    #[wasm_bindgen(js_name = addScene)]
    pub fn add_scene(
        &mut self,
        name: String,
        length: u32,
        after: Option<u32>,
    ) -> Result<u32, JsValue> {
        Ok(self
            .inner
            .add_scene(name, length, after.map(scene))
            .map_err(err)?
            .0 as u32)
    }

    /// Remove a scene and the drawings only it used.
    #[wasm_bindgen(js_name = removeScene)]
    pub fn remove_scene(&mut self, scene_id: u32) -> Result<(), JsValue> {
        self.inner.remove_scene(scene(scene_id)).map_err(err)
    }

    /// Move a scene in the film.
    #[wasm_bindgen(js_name = moveScene)]
    pub fn move_scene(&mut self, scene_id: u32, index: usize) -> Result<(), JsValue> {
        self.inner.move_scene(scene(scene_id), index).map_err(err)
    }

    /// Rename a scene.
    #[wasm_bindgen(js_name = renameScene)]
    pub fn rename_scene(&mut self, scene_id: u32, name: String) -> Result<(), JsValue> {
        self.inner.rename_scene(scene(scene_id), name).map_err(err)
    }

    /// Renumber a plane's drawings in exposure order.
    #[wasm_bindgen(js_name = renumberDrawings)]
    pub fn renumber_drawings(&mut self, scene_id: u32, plane_id: u32) -> Result<(), JsValue> {
        self.inner
            .renumber_drawings(scene(scene_id), plane(plane_id))
            .map_err(err)
    }

    /// The drawing shown on a frame of a plane, or `undefined`.
    #[wasm_bindgen(js_name = drawingAt)]
    pub fn drawing_at(&self, scene_id: u32, plane_id: u32, frame: u32) -> Option<u32> {
        self.inner
            .drawing_at(scene(scene_id), plane(plane_id), frame)
            .map(|d| d.0 as u32)
    }

    /// The exposure runs of a plane.
    #[wasm_bindgen(js_name = exposures)]
    pub fn exposures(&self, scene_id: u32, plane_id: u32) -> Result<JsValue, JsValue> {
        to_js(&self.inner.exposures(scene(scene_id), plane(plane_id)))
    }

    /// Change the film's frame rate.
    #[wasm_bindgen(js_name = setFps)]
    pub fn set_fps(&mut self, fps: JsValue) -> Result<(), JsValue> {
        let fps: Fps = from_js(fps)?;
        self.inner.set_fps(fps).map_err(err)
    }

    // ------------------------------------------------------------ ink

    /// Flood a region with a colour.
    #[wasm_bindgen(js_name = fill)]
    pub fn fill(
        &mut self,
        target: JsValue,
        at: JsValue,
        color: JsValue,
        opts: JsValue,
    ) -> Result<(), JsValue> {
        let target: RasterTarget = from_js(target)?;
        let at: Point = from_js(at)?;
        let color: Color = from_js(color)?;
        let opts: FillOpts = from_js(opts)?;
        self.inner.fill(target, at, color, &opts).map_err(err)
    }

    /// Replace one colour with another across a scope.
    #[wasm_bindgen(js_name = recolour)]
    pub fn recolour(&mut self, from: JsValue, to: JsValue, scope: JsValue) -> Result<(), JsValue> {
        let from: Color = from_js(from)?;
        let to: Color = from_js(to)?;
        let scope: RecolourScope = from_js(scope)?;
        self.inner.recolour(from, to, scope).map_err(err)
    }

    /// Fill the same point on every distinct drawing an exposure run shows.
    #[wasm_bindgen(js_name = fillRun)]
    pub fn fill_run(
        &mut self,
        run: JsValue,
        at: JsValue,
        color: JsValue,
        opts: JsValue,
    ) -> Result<(), JsValue> {
        let run: FillRun = from_js(run)?;
        let at: Point = from_js(at)?;
        let color: Color = from_js(color)?;
        let opts: FillOpts = from_js(opts)?;
        self.inner.fill_run(&run, at, color, &opts).map_err(err)
    }

    /// Replace every colour within `tolerance` ΔE of `from` with `to`.
    #[wasm_bindgen(js_name = recolourNear)]
    pub fn recolour_near(
        &mut self,
        from: JsValue,
        to: JsValue,
        tolerance: f32,
        scope: JsValue,
    ) -> Result<(), JsValue> {
        let from: Color = from_js(from)?;
        let to: Color = from_js(to)?;
        let scope: RecolourScope = from_js(scope)?;
        self.inner
            .recolour_near(from, to, tolerance, scope)
            .map_err(err)
    }

    /// Replace the palette.
    #[wasm_bindgen(js_name = setPalette)]
    pub fn set_palette(&mut self, palette: JsValue) -> Result<(), JsValue> {
        let palette: Palette = from_js(palette)?;
        self.inner.set_palette(palette).map_err(err)
    }

    /// Add a swatch.
    #[wasm_bindgen(js_name = addSwatch)]
    pub fn add_swatch(&mut self, name: String, color: JsValue) -> Result<(), JsValue> {
        let color: Color = from_js(color)?;
        self.inner.add_swatch(name, color).map_err(err)
    }

    /// Remove a swatch.
    #[wasm_bindgen(js_name = removeSwatch)]
    pub fn remove_swatch(&mut self, index: usize) -> Result<(), JsValue> {
        self.inner.remove_swatch(index).map_err(err)
    }

    /// The colour under a point.
    #[wasm_bindgen(js_name = pick)]
    pub fn pick(&self, drawing_id: u32, at: JsValue) -> Result<JsValue, JsValue> {
        let at: Point = from_js(at)?;
        to_js(&self.inner.pick(drawing(drawing_id), at).map_err(err)?)
    }

    // ------------------------------------------------------------ camera

    /// Add or replace a camera key.
    #[wasm_bindgen(js_name = setKey)]
    pub fn set_key(&mut self, scene_id: u32, key: JsValue) -> Result<(), JsValue> {
        let key: CameraKey = from_js(key)?;
        self.inner.set_key(scene(scene_id), key).map_err(err)
    }

    /// Remove a camera key.
    #[wasm_bindgen(js_name = removeKey)]
    pub fn remove_key(&mut self, scene_id: u32, frame: u32) -> Result<(), JsValue> {
        self.inner.remove_key(scene(scene_id), frame).map_err(err)
    }

    /// Change how the camera travels into a key.
    #[wasm_bindgen(js_name = setEase)]
    pub fn set_ease(&mut self, scene_id: u32, frame: u32, ease: JsValue) -> Result<(), JsValue> {
        let ease: Ease = from_js(ease)?;
        self.inner
            .set_ease(scene(scene_id), frame, ease)
            .map_err(err)
    }

    /// Change a scene's guides.
    #[wasm_bindgen(js_name = setGuides)]
    pub fn set_guides(
        &mut self,
        scene_id: u32,
        fields: u8,
        safe_action: f32,
        safe_title: f32,
        show: bool,
    ) -> Result<(), JsValue> {
        self.inner
            .set_guides(scene(scene_id), fields, safe_action, safe_title, show)
            .map_err(err)
    }

    /// Where the camera is on a frame.
    #[wasm_bindgen(js_name = poseAt)]
    pub fn pose_at(&self, scene_id: u32, frame: u32) -> Result<JsValue, JsValue> {
        to_js(&self.inner.pose_at(scene(scene_id), frame).map_err(err)?)
    }

    /// The transform from a plane's drawing pixels to output pixels.
    #[wasm_bindgen(js_name = planeTransform)]
    pub fn plane_transform(
        &self,
        scene_id: u32,
        plane_id: u32,
        frame: u32,
        width: u32,
        height: u32,
    ) -> Result<JsValue, JsValue> {
        to_js(
            &self
                .inner
                .plane_transform(
                    scene(scene_id),
                    plane(plane_id),
                    frame,
                    Size::new(width, height),
                )
                .map_err(err)?,
        )
    }

    // ------------------------------------------------------------ render

    /// Render a frame. The returned array is a view into the engine's memory and is valid until
    /// the next call that renders.
    #[wasm_bindgen(js_name = renderFrame)]
    pub fn render_frame(
        &mut self,
        scene_id: u32,
        frame: u32,
        opts: JsValue,
    ) -> Result<Uint8Array, JsValue> {
        let opts: RenderOpts = from_js(opts)?;
        let pixels = self
            .inner
            .render_frame(scene(scene_id), frame, &opts)
            .map_err(err)?;
        // SAFETY: the slice points into the session's frame buffer, which lives as long as the
        // session; the application must copy or upload it before rendering again, which
        // docs/API.md says.
        Ok(unsafe { Uint8Array::view(pixels) })
    }

    /// The last rendered frame's size, as `[width, height]`.
    #[wasm_bindgen(js_name = frameSize)]
    pub fn frame_size(&self) -> Vec<u32> {
        let size = self.inner.frame_size();
        vec![size.w, size.h]
    }

    /// What the compositor's cache holds.
    #[wasm_bindgen(js_name = cacheStats)]
    pub fn cache_stats(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.cache_stats())
    }

    // ------------------------------------------------------------ history

    /// Undo the latest step. Returns its label, or `undefined`.
    #[wasm_bindgen(js_name = undo)]
    pub fn undo(&mut self) -> Result<Option<String>, JsValue> {
        self.inner.undo().map_err(err)
    }

    /// Redo the latest undone step. Returns its label, or `undefined`.
    #[wasm_bindgen(js_name = redo)]
    pub fn redo(&mut self) -> Result<Option<String>, JsValue> {
        self.inner.redo().map_err(err)
    }

    /// True when there is a step to undo.
    #[wasm_bindgen(js_name = canUndo)]
    pub fn can_undo(&self) -> bool {
        self.inner.can_undo()
    }

    /// True when there is a step to redo.
    #[wasm_bindgen(js_name = canRedo)]
    pub fn can_redo(&self) -> bool {
        self.inner.can_redo()
    }

    /// The label of the step undo would revert.
    #[wasm_bindgen(js_name = undoLabel)]
    pub fn undo_label(&self) -> Option<String> {
        self.inner.undo_label().map(str::to_string)
    }

    /// The label of the step redo would apply.
    #[wasm_bindgen(js_name = redoLabel)]
    pub fn redo_label(&self) -> Option<String> {
        self.inner.redo_label().map(str::to_string)
    }

    /// How many steps can be undone.
    #[wasm_bindgen(js_name = undoDepth)]
    pub fn undo_depth(&self) -> usize {
        self.inner.undo_depth()
    }

    /// The steps taken since the last checkpoint.
    #[wasm_bindgen(js_name = journal)]
    pub fn journal(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.journal().to_vec())
    }

    /// Call after a full save.
    #[wasm_bindgen(js_name = checkpoint)]
    pub fn checkpoint(&mut self) {
        self.inner.checkpoint();
    }

    /// Replay journal entries, as crash recovery does.
    #[wasm_bindgen(js_name = replayJournal)]
    pub fn replay_journal(&mut self, entries: JsValue) -> Result<u32, JsValue> {
        let entries: Vec<JournalEntry> = from_js(entries)?;
        self.inner.replay_journal(&entries).map_err(err)
    }

    // ------------------------------------------------------------ files

    /// Write the project file.
    #[wasm_bindgen(js_name = save)]
    pub fn save(&mut self) -> Result<Uint8Array, JsValue> {
        let bytes = self.inner.save().map_err(err)?;
        Ok(Uint8Array::from(&bytes[..]))
    }

    /// Export the film. Returns `{ bytes, report }`.
    #[wasm_bindgen(js_name = export)]
    pub fn export(&mut self, opts: JsValue) -> Result<JsValue, JsValue> {
        let opts: ExportOpts = from_js(opts)?;
        let (bytes, report) = self.inner.export(&opts).map_err(err)?;
        let object = Object::new();
        let _ = Reflect::set(
            &object,
            &"bytes".into(),
            &Uint8Array::from(&bytes[..]).into(),
        );
        let _ = Reflect::set(&object, &"report".into(), &to_js(&report)?);
        Ok(object.into())
    }

    /// Merge a file into the open film.
    #[wasm_bindgen(js_name = importInto)]
    pub fn import_into(&mut self, bytes: &[u8], opts: JsValue) -> Result<JsValue, JsValue> {
        let opts: ImportOpts = from_js(opts)?;
        to_js(&self.inner.import_into(bytes, &opts).map_err(err)?)
    }

    // ------------------------------------------------------------ licence

    /// Verify a licence key and apply what it allows. Returns the entitlements. `now_unix` is a
    /// plain number of seconds, so the application can pass `Date.now() / 1000`.
    #[wasm_bindgen(js_name = setLicence)]
    pub fn set_licence(
        &mut self,
        key: String,
        public_key: &[u8],
        now_unix: f64,
    ) -> Result<JsValue, JsValue> {
        let key_bytes: [u8; 32] = public_key
            .try_into()
            .map_err(|_| err(PegbarError::invalid("a public key is 32 bytes")))?;
        to_js(
            &self
                .inner
                .set_licence(&key, &key_bytes, now_unix as i64)
                .map_err(err)?,
        )
    }

    /// What the current tier allows.
    #[wasm_bindgen(js_name = entitlements)]
    pub fn entitlements(&self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.entitlements())
    }

    /// Drop to the free tier.
    #[wasm_bindgen(js_name = clearLicence)]
    pub fn clear_licence(&mut self) {
        self.inner.clear_licence();
    }

    // ------------------------------------------------------------ sound

    /// Load decoded audio.
    #[wasm_bindgen(js_name = loadSound)]
    pub fn load_sound(
        &mut self,
        sound_id: u32,
        sample_rate: u32,
        channels: u16,
        data: &[f32],
    ) -> Result<JsValue, JsValue> {
        let info = self
            .inner
            .load_sound(
                SoundId(id(sound_id)),
                AudioBuffer {
                    sample_rate,
                    channels,
                    data: data.to_vec(),
                },
            )
            .map_err(err)?;
        to_js(&info)
    }

    /// Forget a sound.
    #[wasm_bindgen(js_name = unloadSound)]
    pub fn unload_sound(&mut self, sound_id: u32) {
        self.inner.unload_sound(SoundId(id(sound_id)));
    }

    /// Peak values across a sound, for the waveform.
    #[wasm_bindgen(js_name = peaks)]
    pub fn peaks(&self, sound_id: u32, buckets: usize) -> Float32Array {
        Float32Array::from(&self.inner.peaks(SoundId(id(sound_id)), buckets)[..])
    }

    /// Mix a whole scene.
    #[wasm_bindgen(js_name = mixScene)]
    pub fn mix_scene(&mut self, scene_id: u32, sample_rate: u32) -> Result<JsValue, JsValue> {
        let mixed = self
            .inner
            .mix_scene(scene(scene_id), sample_rate)
            .map_err(err)?;
        let object = Object::new();
        let _ = Reflect::set(&object, &"sampleRate".into(), &mixed.sample_rate.into());
        let _ = Reflect::set(&object, &"channels".into(), &mixed.channels.into());
        let _ = Reflect::set(
            &object,
            &"data".into(),
            &Float32Array::from(&mixed.data[..]).into(),
        );
        Ok(object.into())
    }

    /// Rebuild the chunked playback for a scene. Call it after an edit or a seek.
    #[wasm_bindgen(js_name = startPlayback)]
    pub fn start_playback(&mut self, scene_id: u32, sample_rate: u32) -> Result<(), JsValue> {
        self.inner
            .start_playback(scene(scene_id), sample_rate)
            .map_err(err)
    }

    /// The next bounded chunk of the playing scene's mix as `{ sampleRate, channels, data }`,
    /// or `null` at the end of the scene.
    #[wasm_bindgen(js_name = playbackChunk)]
    pub fn playback_chunk(&mut self, frames: usize) -> Result<JsValue, JsValue> {
        let Some(chunk) = self.inner.playback_chunk(frames).map_err(err)? else {
            return Ok(JsValue::NULL);
        };
        let object = Object::new();
        let _ = Reflect::set(&object, &"sampleRate".into(), &chunk.sample_rate.into());
        let _ = Reflect::set(&object, &"channels".into(), &chunk.channels.into());
        let _ = Reflect::set(
            &object,
            &"data".into(),
            &Float32Array::from(&chunk.data[..]).into(),
        );
        Ok(object.into())
    }

    /// Mix a whole scene and report it as `{ sampleRate, channels, data, peak, rms }`.
    #[wasm_bindgen(js_name = mixSceneLevels)]
    pub fn mix_scene_levels(
        &mut self,
        scene_id: u32,
        sample_rate: u32,
    ) -> Result<JsValue, JsValue> {
        let (mixed, levels) = self
            .inner
            .mix_scene_levels(scene(scene_id), sample_rate)
            .map_err(err)?;
        let object = Object::new();
        let _ = Reflect::set(&object, &"sampleRate".into(), &mixed.sample_rate.into());
        let _ = Reflect::set(&object, &"channels".into(), &mixed.channels.into());
        let _ = Reflect::set(
            &object,
            &"data".into(),
            &Float32Array::from(&mixed.data[..]).into(),
        );
        let _ = Reflect::set(&object, &"peak".into(), &levels.peak.into());
        let _ = Reflect::set(&object, &"rms".into(), &levels.rms.into());
        Ok(object.into())
    }

    /// Turn a line of dialogue into viseme cues on the exposure sheet.
    #[wasm_bindgen(js_name = lipSyncWith)]
    #[allow(clippy::too_many_arguments)]
    pub fn lip_sync_with(
        &mut self,
        scene_id: u32,
        start_frame: u32,
        text: &str,
        frames_per_syllable: f32,
        word_gap: u32,
        close_mouth: bool,
        dialogue_cue: bool,
        replace: bool,
    ) -> Result<(), JsValue> {
        let options = sound::LipSyncOptions {
            frames_per_syllable,
            word_gap,
            close_mouth,
            dialogue_cue,
            replace,
        };
        self.inner
            .lip_sync_with(scene(scene_id), start_frame, text, &options)
            .map_err(err)
    }

    /// Start a take. The studio calls this from the Record control's own press handler: the
    /// gesture is minted here, so nothing else can open a microphone.
    #[wasm_bindgen(js_name = startRecording)]
    pub fn start_recording(
        &mut self,
        scene_id: u32,
        start_frame: u32,
        sample_rate: u32,
        channels: u16,
        max_seconds: f64,
    ) -> Result<(), JsValue> {
        let capture = sound::CaptureOptions::new(sample_rate, channels, max_seconds);
        self.inner
            .start_recording(
                scene(scene_id),
                start_frame,
                capture,
                sound::UserGesture::granted_by_user_event(),
            )
            .map_err(err)
    }

    /// Feed one block of interleaved microphone samples to the take. Returns how many were kept.
    #[wasm_bindgen(js_name = pushRecording)]
    pub fn push_recording(&mut self, samples: &[f32]) -> Result<usize, JsValue> {
        self.inner.push_recording(samples).map_err(err)
    }

    /// End the take and place it on the scratch track as `{ track, clip }`.
    #[wasm_bindgen(js_name = finishRecording)]
    pub fn finish_recording(&mut self) -> Result<JsValue, JsValue> {
        let (track, clip) = self.inner.finish_recording().map_err(err)?;
        let object = Object::new();
        let _ = Reflect::set(&object, &"track".into(), &(track.0 as u32).into());
        let _ = Reflect::set(&object, &"clip".into(), &(clip.0 as u32).into());
        Ok(object.into())
    }

    /// Add a sound track.
    #[wasm_bindgen(js_name = addTrack)]
    pub fn add_track(&mut self, name: String) -> Result<u32, JsValue> {
        Ok(self.inner.add_track(name).map_err(err)?.0 as u32)
    }

    /// Remove a sound track.
    #[wasm_bindgen(js_name = removeTrack)]
    pub fn remove_track(&mut self, track: u32) -> Result<(), JsValue> {
        self.inner.remove_track(TrackId(id(track))).map_err(err)
    }

    /// Change a sound track. Pass `undefined` to leave a property alone.
    #[wasm_bindgen(js_name = setTrack)]
    pub fn set_track(
        &mut self,
        track: u32,
        name: Option<String>,
        gain: Option<f32>,
        pan: Option<f32>,
        muted: Option<bool>,
    ) -> Result<(), JsValue> {
        self.inner
            .set_track(TrackId(id(track)), name, gain, pan, muted)
            .map_err(err)
    }

    /// Add a clip to a track.
    #[wasm_bindgen(js_name = addClip)]
    pub fn add_clip(&mut self, track: u32, clip: JsValue) -> Result<(), JsValue> {
        let clip: SoundClip = from_js(clip)?;
        self.inner.add_clip(TrackId(id(track)), clip).map_err(err)
    }

    /// Remove a clip.
    #[wasm_bindgen(js_name = removeClip)]
    pub fn remove_clip(&mut self, track: u32, clip: u32) -> Result<(), JsValue> {
        self.inner
            .remove_clip(TrackId(id(track)), ClipId(id(clip)))
            .map_err(err)
    }

    /// Change a clip.
    #[wasm_bindgen(js_name = setClip)]
    pub fn set_clip(&mut self, track: u32, clip: JsValue) -> Result<(), JsValue> {
        let clip: SoundClip = from_js(clip)?;
        self.inner.set_clip(TrackId(id(track)), clip).map_err(err)
    }

    /// Add a cue to a scene.
    #[wasm_bindgen(js_name = addCue)]
    pub fn add_cue(&mut self, scene_id: u32, cue: JsValue) -> Result<(), JsValue> {
        let cue: Cue = from_js(cue)?;
        self.inner.add_cue(scene(scene_id), cue).map_err(err)
    }

    /// Remove a cue.
    #[wasm_bindgen(js_name = removeCue)]
    pub fn remove_cue(&mut self, scene_id: u32, cue: u32) -> Result<(), JsValue> {
        self.inner
            .remove_cue(scene(scene_id), CueId(id(cue)))
            .map_err(err)
    }

    /// The mouth shape on a frame.
    #[wasm_bindgen(js_name = visemeAt)]
    pub fn viseme_at(&self, scene_id: u32, frame: u32) -> Result<JsValue, JsValue> {
        to_js(&self.inner.viseme_at(scene(scene_id), frame))
    }

    /// Turn a line of dialogue into mouth-shape cues.
    #[wasm_bindgen(js_name = lipSync)]
    pub fn lip_sync(
        &mut self,
        scene_id: u32,
        start_frame: u32,
        text: String,
        frames_per_syllable: f32,
    ) -> Result<(), JsValue> {
        self.inner
            .lip_sync(scene(scene_id), start_frame, &text, frames_per_syllable)
            .map_err(err)
    }

    // ------------------------------------------------------------ events and clock

    /// Take the events queued since the last call.
    #[wasm_bindgen(js_name = drainEvents)]
    pub fn drain_events(&mut self) -> Result<JsValue, JsValue> {
        to_js(&self.inner.drain_events())
    }

    /// The frame showing `elapsed_s` seconds into the active scene.
    #[wasm_bindgen(js_name = frameAt)]
    pub fn frame_at(&self, elapsed_s: f64, looping: bool) -> u32 {
        self.inner.frame_at(elapsed_s, looping)
    }

    /// The play range of the active scene, as `[from, to]`.
    #[wasm_bindgen(js_name = playRange)]
    pub fn play_range(&self) -> Vec<u32> {
        let (from, to) = self.inner.play_range();
        vec![from, to]
    }
}

/// The engine's format version, for the application to check.
#[wasm_bindgen(js_name = formatVersion)]
pub fn format_version() -> u32 {
    pegbar_core::FORMAT_VERSION
}

// ---------------------------------------------------------------------------------------------
// video muxers
// ---------------------------------------------------------------------------------------------

/// The SPS and PPS inside an `avcC` decoder configuration record, which is what WebCodecs reports
/// for an H.264 stream.
fn split_avcc(description: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let short = || "this is not an avcC decoder configuration record".to_string();
    // version, profile, compatibility, level, length size, 0xE0 | SPS count.
    if description.len() < 7 || description[0] != 1 {
        return Err(short());
    }
    let mut at = 6;
    let mut sps = Vec::new();
    for _ in 0..usize::from(description[5] & 0x1f) {
        if at + 2 > description.len() {
            return Err(short());
        }
        let len = usize::from(u16::from_be_bytes([description[at], description[at + 1]]));
        at += 2;
        if at + len > description.len() {
            return Err(short());
        }
        if sps.is_empty() {
            sps = description[at..at + len].to_vec();
        }
        at += len;
    }
    if at >= description.len() {
        return Err(short());
    }
    let count = usize::from(description[at]);
    at += 1;
    let mut pps = Vec::new();
    for _ in 0..count {
        if at + 2 > description.len() {
            return Err(short());
        }
        let len = usize::from(u16::from_be_bytes([description[at], description[at + 1]]));
        at += 2;
        if at + len > description.len() {
            return Err(short());
        }
        if pps.is_empty() {
            pps = description[at..at + len].to_vec();
        }
        at += len;
    }
    if sps.is_empty() || pps.is_empty() {
        return Err("the avcC record holds no sequence or picture parameter set".to_string());
    }
    Ok((sps, pps))
}

/// Split a buffer of packets that arrive one after another, by their lengths.
fn split_packets(packets: &[u8], lengths: &[u32]) -> Result<Vec<Vec<u8>>, String> {
    let mut out = Vec::with_capacity(lengths.len());
    let mut at = 0usize;
    for length in lengths {
        let end = at + *length as usize;
        if end > packets.len() {
            return Err("a packet runs past the buffer".to_string());
        }
        out.push(packets[at..end].to_vec());
        at = end;
    }
    if at != packets.len() {
        return Err("the packet lengths do not cover the buffer".to_string());
    }
    Ok(out)
}

/// Muxes H.264 or VP9 video, and AAC audio, into an MP4 file.
///
/// The browser has no ffmpeg, so the studio encodes with WebCodecs and hands the chunks here; the
/// engine owns the container.
#[wasm_bindgen]
pub struct WasmMp4Muxer {
    inner: files::Mp4Muxer,
}

#[wasm_bindgen]
impl WasmMp4Muxer {
    /// An H.264 muxer. `description` is the `avcC` decoder configuration WebCodecs reports for the
    /// stream.
    #[wasm_bindgen(js_name = h264)]
    pub fn h264(
        width: u32,
        height: u32,
        fps_num: u32,
        fps_den: u32,
        description: &[u8],
    ) -> Result<WasmMp4Muxer, JsValue> {
        let (sps, pps) = split_avcc(description).map_err(|m| JsValue::from_str(&m))?;
        let inner = files::Mp4Muxer::h264(width, height, Fps::new(fps_num, fps_den), &sps, &pps)
            .map_err(err)?;
        Ok(WasmMp4Muxer { inner })
    }

    /// A VP9 muxer.
    #[wasm_bindgen(js_name = vp9)]
    pub fn vp9(
        width: u32,
        height: u32,
        fps_num: u32,
        fps_den: u32,
    ) -> Result<WasmMp4Muxer, JsValue> {
        let inner = files::Mp4Muxer::vp9(width, height, Fps::new(fps_num, fps_den)).map_err(err)?;
        Ok(WasmMp4Muxer { inner })
    }

    /// Add one encoded frame.
    #[wasm_bindgen(js_name = addFrame)]
    pub fn add_frame(&mut self, data: &[u8], keyframe: bool) -> Result<(), JsValue> {
        self.inner.add_frame(data, keyframe).map_err(err)
    }

    /// Add an AAC track. `description` is the AudioSpecificConfig, `packets` the AAC frames one
    /// after another, and `packet_lengths` how long each one is.
    #[wasm_bindgen(js_name = setAudio)]
    pub fn set_audio(
        &mut self,
        sample_rate: u32,
        channels: u16,
        description: &[u8],
        packets: &[u8],
        packet_lengths: &[u32],
        delta: u32,
    ) -> Result<(), JsValue> {
        let frames = split_packets(packets, packet_lengths).map_err(|m| JsValue::from_str(&m))?;
        self.inner
            .set_aac_audio(sample_rate, channels, description.to_vec(), frames, delta)
            .map_err(err)
    }

    /// Add an Opus track, for a browser with no AAC encoder. `head` is the OpusHead
    /// identification header, `packets` the Opus packets one after another, `packet_lengths` how
    /// long each one is, and `packet_ms` how long each packet lasts.
    #[wasm_bindgen(js_name = setOpusAudio)]
    pub fn set_opus_audio(
        &mut self,
        sample_rate: u32,
        channels: u16,
        head: &[u8],
        packets: &[u8],
        packet_lengths: &[u32],
        packet_ms: u32,
    ) -> Result<(), JsValue> {
        let frames = split_packets(packets, packet_lengths).map_err(|m| JsValue::from_str(&m))?;
        self.inner
            .set_opus_audio(sample_rate, channels, head.to_vec(), frames, packet_ms)
            .map_err(err)
    }

    /// The finished file.
    pub fn finish(self) -> Result<Vec<u8>, JsValue> {
        self.inner.finish().map_err(err)
    }
}

/// Muxes VP9 video, with an optional alpha plane, and Opus audio, into a WebM file.
#[wasm_bindgen]
pub struct WasmWebmMuxer {
    inner: files::WebmMuxer,
}

#[wasm_bindgen]
impl WasmWebmMuxer {
    /// A VP9 muxer.
    #[wasm_bindgen(constructor)]
    pub fn new(
        width: u32,
        height: u32,
        fps_num: u32,
        fps_den: u32,
    ) -> Result<WasmWebmMuxer, JsValue> {
        let inner =
            files::WebmMuxer::vp9(width, height, Fps::new(fps_num, fps_den)).map_err(err)?;
        Ok(WasmWebmMuxer { inner })
    }

    /// Add one encoded frame.
    #[wasm_bindgen(js_name = addFrame)]
    pub fn add_frame(&mut self, data: &[u8], keyframe: bool) -> Result<(), JsValue> {
        self.inner.add_frame(data, keyframe).map_err(err)
    }

    /// Add one encoded frame and its alpha plane, which is also an encoded VP9 frame.
    #[wasm_bindgen(js_name = addFrameWithAlpha)]
    pub fn add_frame_with_alpha(
        &mut self,
        data: &[u8],
        alpha: &[u8],
        keyframe: bool,
    ) -> Result<(), JsValue> {
        self.inner
            .add_frame_with_alpha(data, alpha, keyframe)
            .map_err(err)
    }

    /// Add an Opus track. `head` is the OpusHead identification header, `packets` the audio
    /// packets one after another, and `packet_lengths` how long each one is.
    #[wasm_bindgen(js_name = setAudio)]
    pub fn set_audio(
        &mut self,
        sample_rate: u32,
        channels: u16,
        head: &[u8],
        packets: &[u8],
        packet_lengths: &[u32],
        packet_ms: u32,
    ) -> Result<(), JsValue> {
        let frames = split_packets(packets, packet_lengths).map_err(|m| JsValue::from_str(&m))?;
        self.inner
            .set_opus_audio(sample_rate, channels, head.to_vec(), frames, packet_ms)
            .map_err(err)
    }

    /// The finished file.
    pub fn finish(self) -> Result<Vec<u8>, JsValue> {
        self.inner.finish().map_err(err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A minimal avcC record: version 1, one SPS of three bytes, one PPS of two.
    fn avcc() -> Vec<u8> {
        vec![
            1, 0x64, 0, 0x28, 0xff, 0xe1, 0x00, 0x03, 0x67, 0x64, 0x00, 0x01, 0x00, 0x02, 0x68,
            0xee,
        ]
    }

    #[test]
    fn an_avcc_record_yields_its_first_sps_and_pps() {
        let (sps, pps) = split_avcc(&avcc()).expect("avcc");
        assert_eq!(sps, vec![0x67, 0x64, 0x00]);
        assert_eq!(pps, vec![0x68, 0xee]);
    }

    #[test]
    fn a_record_that_is_not_avcc_is_refused() {
        assert!(split_avcc(&[]).is_err());
        assert!(split_avcc(&[2, 0, 0, 0, 0xff, 0xe1, 0, 3, 1, 2, 3, 1, 0, 2, 4, 5]).is_err());
        // A record with no PPS is refused too.
        assert!(split_avcc(&[1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 3, 0x67, 0x64, 0, 0]).is_err());
    }

    #[test]
    fn packets_split_by_their_lengths() {
        let packets = [1u8, 2, 3, 4, 5];
        assert_eq!(
            split_packets(&packets, &[2, 3]).expect("packets"),
            vec![vec![1, 2], vec![3, 4, 5]]
        );
        assert!(
            split_packets(&packets, &[2, 4]).is_err(),
            "runs past the end"
        );
        assert!(split_packets(&packets, &[2]).is_err(), "leaves bytes over");
    }
}
