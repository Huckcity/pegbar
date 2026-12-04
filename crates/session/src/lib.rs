//! One open film with every engine attached.
//!
//! The browser application and the command line both drive a `Session`, so a film exported from
//! the page and the same film exported from the terminal go through the same code. Every
//! mutating method applies its change, records the op in the history, and leaves the caller to
//! drain events.
//!
//! Entitlements are enforced here: an export above the tier's height is refused, and the free
//! tier's mark is added to every export whether or not the caller asked for it.

#![warn(missing_docs)]

use pegbar_core::prelude::*;

/// An open film and its engines.
pub struct Session {
    film: Film,
    rasters: paper::Store,
    brush: paper::Engine,
    selection: paper::Selection,
    sheet: sheet::Sheet,
    track: camera::Track,
    painter: ink::Painter,
    mixer: sound::Mixer,
    /// The chunked playback, once a scene is playing. Rebuilt on every `start_playback`.
    playback: Option<sound::Playback>,
    /// The microphone take in progress, between `start_recording` and `finish_recording`.
    recorder: Option<sound::Recorder>,
    compositor: camera::Compositor,
    files: files::Files,
    history: History,
    events: EventBus,
    frame: Frame,
    licence: Option<Licence>,
    entitlements: Entitlements,
    /// The drawing the stroke in progress is laid into.
    stroke_drawing: Option<DrawingId>,
}

impl std::fmt::Debug for Session {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Session")
            .field("title", &self.film.meta.title)
            .field("frames", &self.film.total_frames())
            .field("drawings", &self.film.drawings.len())
            .field("tier", &self.entitlements.tier)
            .field("undo", &self.history.len())
            .finish()
    }
}

impl Session {
    /// A new film of `frames` frames with one scene and one plane, on the free tier.
    pub fn new(fps: Fps, field: Field, frames: u32) -> Self {
        Session::with_film(Film::new("Untitled", fps, field, frames))
    }

    /// A session around an existing film.
    pub fn with_film(film: Film) -> Self {
        let field = film.field;
        Session {
            film,
            rasters: paper::store(),
            brush: paper::engine(),
            selection: paper::selection(),
            sheet: sheet::Sheet::new(),
            track: camera::Track::new(),
            painter: ink::painter(),
            mixer: sound::mixer(),
            playback: None,
            stroke_drawing: None,
            recorder: None,
            compositor: camera::compositor(),
            files: files::files(),
            history: History::default(),
            events: EventBus::new(),
            frame: Frame::new(field.w, field.h),
            licence: None,
            entitlements: Entitlements::free(),
        }
    }

    /// A session opened from a project file.
    pub fn from_project(bytes: &[u8]) -> Result<(Self, Vec<String>)> {
        let mut files = files::files();
        let loaded = files.load_film(bytes)?;
        let mut session = Session::with_film(loaded.film);
        session.rasters = loaded.rasters;
        for (id, pcm) in loaded.sounds {
            session.mixer.load(id, pcm)?;
        }
        session.files = files;
        Ok((session, loaded.warnings))
    }

    fn record(&mut self, op: Op) {
        if matches!(&op, Op::Compound(ops) if ops.is_empty()) {
            return;
        }
        // The subsystem applied the change itself, so the session does what applying the op
        // would have done: queue the events and drop what the compositor cached.
        for event in op.events() {
            self.events.push(event);
        }
        if let Some(what) = op.invalidation() {
            self.compositor.invalidate(&what);
        }
        self.history.record(op, None);
        self.events.push(Event::HistoryChanged);
    }

    // ---------------------------------------------------------------- document

    /// The document.
    pub fn film(&self) -> &Film {
        &self.film
    }

    /// Replace the document. The history is cleared: the old film is gone.
    pub fn set_film(&mut self, film: Film) -> Result<()> {
        let issues = film.validate();
        if issues.iter().any(|i| i.severity == Severity::Error) {
            return Err(PegbarError::invalid(format!(
                "this film has {} problems and was not opened",
                issues.len()
            )));
        }
        self.film = film;
        self.history.clear();
        self.compositor.invalidate(&Invalidate::All);
        self.events.push(Event::SceneOrderChanged);
        Ok(())
    }

    /// The raster store, for tools that need pixels directly.
    pub fn rasters(&self) -> &dyn RasterStore {
        &self.rasters
    }

    /// The raster store, mutably.
    pub fn rasters_mut(&mut self) -> &mut dyn RasterStore {
        &mut self.rasters
    }

    /// The sound engine.
    pub fn sound(&self) -> &dyn SoundEngine {
        &self.mixer
    }

    /// The sound engine, mutably.
    pub fn sound_mut(&mut self) -> &mut dyn SoundEngine {
        &mut self.mixer
    }

    /// The selection tool.
    pub fn selection(&mut self) -> &mut dyn SelectionTool {
        &mut self.selection
    }

    /// Bytes of memory the session holds, for the memory budget.
    pub fn memory_bytes(&self) -> usize {
        self.rasters.memory_bytes() + self.compositor.cache_stats().bytes
    }

    /// Bytes the drawings themselves hold, without the frame cache. This is the figure a saved
    /// film is measured by when it is opened again.
    pub fn drawing_bytes(&self) -> usize {
        self.rasters.memory_bytes()
    }

    // ---------------------------------------------------------------- paper

    /// Start a stroke.
    pub fn stroke_begin(
        &mut self,
        target: RasterTarget,
        brush: &Brush,
        color: Color,
        first: &Sample,
    ) -> Result<StrokeId> {
        let stroke = self
            .brush
            .begin(&mut self.rasters, target, brush, color, first)?;
        self.stroke_drawing = Some(target.drawing);
        self.stroke_changed_pixels();
        Ok(stroke)
    }

    /// Add a sample to the stroke in progress.
    pub fn stroke_extend(&mut self, stroke: StrokeId, sample: &Sample) -> Result<()> {
        self.brush.extend(&mut self.rasters, stroke, sample)?;
        self.stroke_changed_pixels();
        Ok(())
    }

    /// Finish the stroke and record it.
    pub fn stroke_end(&mut self, stroke: StrokeId) -> Result<()> {
        let op = self.brush.finish(&mut self.rasters, stroke)?;
        self.stroke_drawing = None;
        self.record(op);
        Ok(())
    }

    /// Abandon the stroke.
    pub fn stroke_cancel(&mut self, stroke: StrokeId) -> Result<()> {
        self.brush.cancel(&mut self.rasters, stroke)?;
        self.stroke_changed_pixels();
        self.stroke_drawing = None;
        Ok(())
    }

    /// A stroke in progress has no operation yet, so nothing tells the compositor its drawing
    /// changed. Drop what is cached for that drawing, or the light table shows the frame from
    /// before the pointer went down until the stroke ends.
    fn stroke_changed_pixels(&mut self) {
        use pegbar_core::traits::Compositor as _;
        if let Some(drawing) = self.stroke_drawing {
            self.compositor.invalidate(&Invalidate::Drawing(drawing));
        }
    }

    /// The stroke in progress, if any.
    pub fn active_stroke(&self) -> Option<StrokeId> {
        self.brush.active()
    }

    // ---------------------------------------------------------------- sheet

    /// Create a blank drawing on the active channel.
    pub fn new_drawing(&mut self, name: Option<String>) -> Result<DrawingId> {
        let (id, op) = self
            .sheet
            .new_drawing(&mut self.film, &mut self.rasters, name)?;
        self.record(op);
        Ok(id)
    }

    /// Create a channel on a drawing if it does not exist.
    pub fn ensure_channel(&mut self, drawing: DrawingId, channel: Channel) -> Result<()> {
        let op = self
            .sheet
            .ensure_channel(&mut self.film, &mut self.rasters, drawing, channel)?;
        self.record(op);
        Ok(())
    }

    /// Copy a drawing, pixels included.
    pub fn duplicate_drawing(&mut self, drawing: DrawingId) -> Result<DrawingId> {
        let (id, op) = self
            .sheet
            .duplicate_drawing(&mut self.film, &mut self.rasters, drawing)?;
        self.record(op);
        Ok(id)
    }

    /// Remove a drawing and every exposure that shows it.
    pub fn remove_drawing(&mut self, drawing: DrawingId) -> Result<()> {
        let op = self
            .sheet
            .remove_drawing(&mut self.film, &mut self.rasters, drawing)?;
        self.record(op);
        Ok(())
    }

    /// Rename a drawing.
    pub fn rename_drawing(&mut self, drawing: DrawingId, name: String) -> Result<()> {
        let op = self.sheet.rename_drawing(&mut self.film, drawing, name)?;
        self.record(op);
        Ok(())
    }

    /// Show a drawing on a run of frames.
    pub fn set_exposure(
        &mut self,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        len: u32,
        drawing: Option<DrawingId>,
    ) -> Result<()> {
        let op = self
            .sheet
            .set_exposure(&mut self.film, scene, plane, start, len, drawing)?;
        self.record(op);
        Ok(())
    }

    /// Insert frames on every plane of a scene.
    pub fn insert_frames(
        &mut self,
        scene: SceneId,
        plane: PlaneId,
        start: u32,
        len: u32,
        drawing: Option<DrawingId>,
    ) -> Result<()> {
        let op = self
            .sheet
            .insert_frames(&mut self.film, scene, plane, start, len, drawing)?;
        self.record(op);
        Ok(())
    }

    /// Remove frames from every plane of a scene.
    pub fn remove_frames(&mut self, scene: SceneId, start: u32, len: u32) -> Result<()> {
        let op = self
            .sheet
            .remove_frames(&mut self.film, scene, start, len)?;
        self.record(op);
        Ok(())
    }

    /// Change the film's frame rate. The rate is part of the document, so it is saved with the
    /// project and undone in one step.
    pub fn set_fps(&mut self, fps: Fps) -> Result<()> {
        if self.film.fps == fps {
            return Ok(());
        }
        let op = Op::Fps {
            before: self.film.fps,
            after: fps,
        };
        self.film.fps = fps;
        self.record(op);
        Ok(())
    }

    /// Rename the film. The title is part of the document, so it is saved with the project and
    /// undone in one step.
    pub fn set_title(&mut self, title: String) -> Result<()> {
        if self.film.meta.title == title {
            return Ok(());
        }
        let before = self.film.meta.clone();
        self.film.meta.title = title;
        let op = Op::Meta {
            before,
            after: self.film.meta.clone(),
        };
        self.record(op);
        Ok(())
    }

    /// Choose the scene the studio is working on. It is saved with the project, so a reopened
    /// film opens on the scene it was left on.
    pub fn set_active_scene(&mut self, scene: SceneId) -> Result<()> {
        if self.film.scene(scene).is_none() {
            return Err(PegbarError::NoSuchScene(scene));
        }
        if self.film.settings.active_scene == scene {
            return Ok(());
        }
        let before = self.film.settings.clone();
        self.film.settings.active_scene = scene;
        let op = Op::Settings {
            before,
            after: self.film.settings.clone(),
        };
        self.record(op);
        Ok(())
    }

    /// Change a scene's length.
    pub fn set_scene_length(&mut self, scene: SceneId, length: u32) -> Result<()> {
        let op = self.sheet.set_scene_length(&mut self.film, scene, length)?;
        self.record(op);
        Ok(())
    }

    /// Slide a plane's exposures.
    pub fn slip_plane(&mut self, scene: SceneId, plane: PlaneId, by: i32) -> Result<()> {
        let op = self.sheet.slip_plane(&mut self.film, scene, plane, by)?;
        self.record(op);
        Ok(())
    }

    /// Add a plane to a scene.
    pub fn add_plane(
        &mut self,
        scene: SceneId,
        name: String,
        kind: PlaneKind,
        index: Option<usize>,
    ) -> Result<PlaneId> {
        let (id, op) = self
            .sheet
            .add_plane(&mut self.film, scene, name, kind, index)?;
        self.record(op);
        Ok(id)
    }

    /// Remove a plane.
    pub fn remove_plane(&mut self, scene: SceneId, plane: PlaneId) -> Result<()> {
        let op = self.sheet.remove_plane(&mut self.film, scene, plane)?;
        self.record(op);
        Ok(())
    }

    /// Move a plane in the stack.
    pub fn move_plane(&mut self, scene: SceneId, plane: PlaneId, index: usize) -> Result<()> {
        let op = self.sheet.move_plane(&mut self.film, scene, plane, index)?;
        self.record(op);
        Ok(())
    }

    /// Change a plane's properties.
    pub fn set_plane(&mut self, scene: SceneId, plane: PlaneId, change: PlaneChange) -> Result<()> {
        let op = self.sheet.set_plane(&mut self.film, scene, plane, change)?;
        self.record(op);
        Ok(())
    }

    /// Add a scene.
    pub fn add_scene(
        &mut self,
        name: String,
        length: u32,
        after: Option<SceneId>,
    ) -> Result<SceneId> {
        let (id, op) = self.sheet.add_scene(&mut self.film, name, length, after)?;
        self.record(op);
        Ok(id)
    }

    /// Remove a scene and the drawings only it used.
    pub fn remove_scene(&mut self, scene: SceneId) -> Result<()> {
        let op = self
            .sheet
            .remove_scene(&mut self.film, &mut self.rasters, scene)?;
        self.record(op);
        Ok(())
    }

    /// Move a scene in the film.
    pub fn move_scene(&mut self, scene: SceneId, index: usize) -> Result<()> {
        let op = self.sheet.move_scene(&mut self.film, scene, index)?;
        self.record(op);
        Ok(())
    }

    /// Rename a scene.
    pub fn rename_scene(&mut self, scene: SceneId, name: String) -> Result<()> {
        let op = self.sheet.rename_scene(&mut self.film, scene, name)?;
        self.record(op);
        Ok(())
    }

    /// Renumber a plane's drawings in exposure order.
    pub fn renumber_drawings(&mut self, scene: SceneId, plane: PlaneId) -> Result<()> {
        let op = self.sheet.renumber_drawings(&mut self.film, scene, plane)?;
        self.record(op);
        Ok(())
    }

    /// The drawing shown on a frame of a plane.
    pub fn drawing_at(&self, scene: SceneId, plane: PlaneId, frame: u32) -> Option<DrawingId> {
        self.sheet.drawing_at(&self.film, scene, plane, frame)
    }

    /// The exposure runs of a plane.
    pub fn exposures(&self, scene: SceneId, plane: PlaneId) -> Vec<ExposureView> {
        self.sheet.exposures(&self.film, scene, plane)
    }

    /// What is wrong with the film.
    pub fn validate(&self) -> Vec<Issue> {
        self.sheet.validate(&self.film)
    }

    // ---------------------------------------------------------------- ink

    /// Flood a region with a colour.
    pub fn fill(
        &mut self,
        target: RasterTarget,
        at: Point,
        color: Color,
        opts: &FillOpts,
    ) -> Result<()> {
        let op = self
            .painter
            .fill(&mut self.rasters, target, at, color, opts)?;
        self.record(op);
        Ok(())
    }

    /// Replace one colour with another across a scope.
    pub fn recolour(&mut self, from: Color, to: Color, scope: RecolourScope) -> Result<()> {
        let op = self
            .painter
            .recolour(&mut self.film, &mut self.rasters, from, to, scope)?;
        self.record(op);
        Ok(())
    }

    /// Fill the same point on every distinct drawing an exposure run shows.
    pub fn fill_run(
        &mut self,
        run: &FillRun,
        at: Point,
        color: Color,
        opts: &FillOpts,
    ) -> Result<()> {
        let op = self
            .painter
            .fill_run(&self.film, &mut self.rasters, run, at, color, opts)?;
        self.record(op);
        Ok(())
    }

    /// Replace every colour within `tolerance` ΔE of `from` with `to`.
    pub fn recolour_near(
        &mut self,
        from: Color,
        to: Color,
        tolerance: f32,
        scope: RecolourScope,
    ) -> Result<()> {
        let op = self.painter.recolour_near(
            &mut self.film,
            &mut self.rasters,
            from,
            to,
            tolerance,
            scope,
        )?;
        self.record(op);
        Ok(())
    }

    /// Replace the palette.
    pub fn set_palette(&mut self, palette: Palette) -> Result<()> {
        let op = self.painter.set_palette(&mut self.film, palette)?;
        self.record(op);
        Ok(())
    }

    /// Add a swatch.
    pub fn add_swatch(&mut self, name: String, color: Color) -> Result<()> {
        let op = self.painter.add_swatch(&mut self.film, name, color)?;
        self.record(op);
        Ok(())
    }

    /// Remove a swatch.
    pub fn remove_swatch(&mut self, index: usize) -> Result<()> {
        let op = self.painter.remove_swatch(&mut self.film, index)?;
        self.record(op);
        Ok(())
    }

    /// The colour under a point.
    pub fn pick(&self, drawing: DrawingId, at: Point) -> Result<Color> {
        self.painter.pick(&self.rasters, drawing, at)
    }

    // ---------------------------------------------------------------- camera

    /// Add or replace a camera key.
    pub fn set_key(&mut self, scene: SceneId, key: CameraKey) -> Result<()> {
        let op = self.track.set_key(&mut self.film, scene, key)?;
        self.record(op);
        Ok(())
    }

    /// Remove a camera key.
    pub fn remove_key(&mut self, scene: SceneId, frame: u32) -> Result<()> {
        let op = self.track.remove_key(&mut self.film, scene, frame)?;
        self.record(op);
        Ok(())
    }

    /// Change how the camera travels into a key.
    pub fn set_ease(&mut self, scene: SceneId, frame: u32, ease: Ease) -> Result<()> {
        let op = self.track.set_ease(&mut self.film, scene, frame, ease)?;
        self.record(op);
        Ok(())
    }

    /// Change a scene's guides.
    pub fn set_guides(
        &mut self,
        scene: SceneId,
        fields: u8,
        safe_action: f32,
        safe_title: f32,
        show: bool,
    ) -> Result<()> {
        let op =
            self.track
                .set_guides(&mut self.film, scene, fields, safe_action, safe_title, show)?;
        self.record(op);
        Ok(())
    }

    /// Where the camera is on a frame.
    pub fn pose_at(&self, scene: SceneId, frame: u32) -> Result<CameraPose> {
        self.track.pose_at(&self.film, scene, frame)
    }

    /// The transform from a plane's drawing pixels to output pixels.
    pub fn plane_transform(
        &self,
        scene: SceneId,
        plane: PlaneId,
        frame: u32,
        out_size: Size,
    ) -> Result<Transform> {
        self.track
            .plane_transform(&self.film, scene, plane, frame, out_size)
    }

    // ---------------------------------------------------------------- render

    /// Render a frame into the session's buffer and return its pixels. The slice is valid until
    /// the next call that renders.
    pub fn render_frame(&mut self, scene: SceneId, frame: u32, opts: &RenderOpts) -> Result<&[u8]> {
        use pegbar_core::traits::Compositor as _;
        self.compositor.render_into(
            &self.film,
            &self.rasters,
            scene,
            frame,
            opts,
            &mut self.frame,
        )?;
        Ok(&self.frame.rgba)
    }

    /// Render one frame the way an export writes it: the frame itself, and the free tier's mark
    /// when this session's licence asks for one. A video export renders frame by frame in a
    /// worker and cannot borrow the exporter's marked frames, so it asks for them here; the
    /// light table keeps using `render_frame`, which never carries the mark.
    pub fn render_frame_for_export(
        &mut self,
        scene: SceneId,
        frame: u32,
        opts: &RenderOpts,
    ) -> Result<&[u8]> {
        use pegbar_core::traits::Compositor as _;
        self.compositor.render_into(
            &self.film,
            &self.rasters,
            scene,
            frame,
            opts,
            &mut self.frame,
        )?;
        if self.entitlements.watermark {
            files::draw_mark(&mut self.frame);
        }
        Ok(&self.frame.rgba)
    }

    /// The last rendered frame's pixels.
    pub fn frame_pixels(&self) -> &[u8] {
        &self.frame.rgba
    }

    /// The last rendered frame's size.
    pub fn frame_size(&self) -> Size {
        self.frame.size()
    }

    /// Render every frame of the film, or of `scenes`, calling `sink` for each.
    pub fn render_all(
        &mut self,
        scenes: Option<&[SceneId]>,
        opts: &RenderOpts,
        sink: &mut dyn FrameSink,
    ) -> Result<RenderReport> {
        use pegbar_core::traits::Compositor as _;
        self.compositor
            .render_all(&self.film, &self.rasters, scenes, opts, sink)
    }

    /// What the compositor's cache holds.
    pub fn cache_stats(&self) -> CacheStats {
        use pegbar_core::traits::Compositor as _;
        self.compositor.cache_stats()
    }

    // ---------------------------------------------------------------- history

    /// Undo the latest step.
    pub fn undo(&mut self) -> Result<Option<String>> {
        let label = {
            let mut cx = Cx {
                film: &mut self.film,
                rasters: &mut self.rasters,
                compositor: &mut self.compositor,
                sound: &mut self.mixer,
                events: &mut self.events,
            };
            self.history.undo(&mut cx)?
        };
        if label.is_some() {
            self.events.push(Event::HistoryChanged);
        }
        Ok(label)
    }

    /// Redo the latest undone step.
    pub fn redo(&mut self) -> Result<Option<String>> {
        let label = {
            let mut cx = Cx {
                film: &mut self.film,
                rasters: &mut self.rasters,
                compositor: &mut self.compositor,
                sound: &mut self.mixer,
                events: &mut self.events,
            };
            self.history.redo(&mut cx)?
        };
        if label.is_some() {
            self.events.push(Event::HistoryChanged);
        }
        Ok(label)
    }

    /// True when there is a step to undo.
    pub fn can_undo(&self) -> bool {
        self.history.can_undo()
    }

    /// True when there is a step to redo.
    pub fn can_redo(&self) -> bool {
        self.history.can_redo()
    }

    /// The label of the step undo would revert.
    pub fn undo_label(&self) -> Option<&str> {
        self.history.undo_label()
    }

    /// The label of the step redo would apply.
    pub fn redo_label(&self) -> Option<&str> {
        self.history.redo_label()
    }

    /// How many steps can be undone.
    pub fn undo_depth(&self) -> usize {
        self.history.len()
    }

    /// The steps taken since the last checkpoint.
    pub fn journal(&self) -> &[JournalEntry] {
        self.history.journal()
    }

    /// Call after a full save.
    pub fn checkpoint(&mut self) {
        self.history.checkpoint();
    }

    /// Replay journal entries, as crash recovery does.
    pub fn replay_journal(&mut self, entries: &[JournalEntry]) -> Result<u32> {
        let replayed = {
            let mut cx = Cx {
                film: &mut self.film,
                rasters: &mut self.rasters,
                compositor: &mut self.compositor,
                sound: &mut self.mixer,
                events: &mut self.events,
            };
            self.history.replay(&mut cx, entries)?
        };
        self.compositor.invalidate(&Invalidate::All);
        Ok(replayed)
    }

    // ---------------------------------------------------------------- files

    /// Write the project file.
    pub fn save(&mut self) -> Result<Vec<u8>> {
        let mut buffer = files::Buffer::new();
        self.files
            .save(&self.film, &self.rasters, &self.mixer, &mut buffer)?;
        Ok(buffer.take())
    }

    /// Open a project file, replacing the open film.
    pub fn load(&mut self, bytes: &[u8]) -> Result<Vec<String>> {
        let loaded = self.files.load_film(bytes)?;
        self.film = loaded.film;
        self.rasters = loaded.rasters;
        self.mixer = sound::Mixer::default();
        for (id, pcm) in loaded.sounds {
            self.mixer.load(id, pcm)?;
        }
        self.history.clear();
        self.compositor.invalidate(&Invalidate::All);
        self.events.push(Event::SceneOrderChanged);
        Ok(loaded.warnings)
    }

    /// Export the film. The tier's limits are applied here: a taller export is refused and the
    /// free tier's mark is added.
    pub fn export(&mut self, opts: &ExportOpts) -> Result<(Vec<u8>, ExportReport)> {
        self.entitlements.check_height(opts.height)?;
        let mut opts = opts.clone();
        opts.watermark |= self.entitlements.watermark;
        let mut buffer = files::Buffer::new();
        let report = self.files.export(
            &self.film,
            &self.rasters,
            &mut self.mixer,
            &opts,
            &mut buffer,
        )?;
        Ok((buffer.take(), report))
    }

    /// Merge a file into the open film.
    pub fn import_into(&mut self, bytes: &[u8], opts: &ImportOpts) -> Result<ImportReport> {
        let (report, op) = self.files.import_into_with_op(
            &mut self.film,
            &mut self.rasters,
            &mut self.mixer,
            bytes,
            opts,
        )?;
        self.record(op);
        Ok(report)
    }

    /// Supply the host's video encoder.
    pub fn set_video_encoder(&mut self, encoder: Option<Box<dyn VideoEncoder>>) {
        self.files.set_video_encoder(encoder);
    }

    // ---------------------------------------------------------------- licence

    /// Verify a licence key and apply what it allows.
    pub fn set_licence(
        &mut self,
        key: &str,
        public_key: &[u8; 32],
        now_unix: i64,
    ) -> Result<Entitlements> {
        let licence = pegbar_core::licence::verify(key, public_key, now_unix)?;
        self.entitlements = Entitlements::for_licence(&licence, now_unix);
        self.licence = Some(licence);
        Ok(self.entitlements)
    }

    /// What the current tier allows.
    pub fn entitlements(&self) -> Entitlements {
        self.entitlements
    }

    /// The licence in force, if any.
    pub fn licence(&self) -> Option<&Licence> {
        self.licence.as_ref()
    }

    /// Drop to the free tier.
    pub fn clear_licence(&mut self) {
        self.licence = None;
        self.entitlements = Entitlements::free();
    }

    // ---------------------------------------------------------------- sound

    /// Load decoded audio.
    pub fn load_sound(&mut self, id: SoundId, pcm: AudioBuffer) -> Result<SoundInfo> {
        self.mixer.load(id, pcm)
    }

    /// Forget a sound.
    pub fn unload_sound(&mut self, id: SoundId) {
        self.mixer.unload(id);
    }

    /// Peak values across a sound, for the waveform.
    pub fn peaks(&self, id: SoundId, buckets: usize) -> Vec<f32> {
        self.mixer.peaks(id, buckets)
    }

    /// Mix a whole scene.
    pub fn mix_scene(&mut self, scene: SceneId, sample_rate: u32) -> Result<AudioBuffer> {
        self.mixer.mix_scene(&self.film, scene, sample_rate)
    }

    /// Rebuild the chunked playback for a scene. Call it after an edit or a seek, then draw
    /// the mix from `playback_chunk`.
    pub fn start_playback(&mut self, scene: SceneId, sample_rate: u32) -> Result<()> {
        self.playback = Some(self.mixer.playback(&self.film, scene, sample_rate)?);
        Ok(())
    }

    /// The next bounded chunk of the playing scene's mix, or `None` at its end. Allocates one
    /// buffer per call.
    pub fn playback_chunk(&mut self, frames: usize) -> Result<Option<AudioBuffer>> {
        let Some(playback) = self.playback.as_mut() else {
            return Ok(None);
        };
        if playback.position() >= playback.total_samples() {
            return Ok(None);
        }
        Ok(Some(playback.next_chunk(frames)?))
    }

    /// Mix a whole scene and report the mix's peak and RMS.
    pub fn mix_scene_levels(
        &mut self,
        scene: SceneId,
        sample_rate: u32,
    ) -> Result<(AudioBuffer, sound::Levels)> {
        self.mixer.mix_scene_levels(&self.film, scene, sample_rate)
    }

    /// Turn a line of dialogue into viseme cues with the pacing and placement the studio sets.
    pub fn lip_sync_with(
        &mut self,
        scene: SceneId,
        start_frame: u32,
        text: &str,
        options: &sound::LipSyncOptions,
    ) -> Result<()> {
        let op = self
            .mixer
            .lip_sync_with(&mut self.film, scene, start_frame, text, options)?;
        self.record(op);
        Ok(())
    }

    /// Start a take: the playback runs from `start_frame` and the microphone samples go to a
    /// clip on the scratch track. `gesture` is the proof that a person pressed Record; only the
    /// handler for that control should construct one.
    pub fn start_recording(
        &mut self,
        scene: SceneId,
        start_frame: u32,
        capture: sound::CaptureOptions,
        gesture: sound::UserGesture,
    ) -> Result<()> {
        let (playback, recorder) =
            self.mixer
                .record_to_picture(&self.film, scene, start_frame, capture, gesture)?;
        self.playback = Some(playback);
        self.recorder = Some(recorder);
        Ok(())
    }

    /// Feed one block of interleaved microphone samples to the take. Returns how many samples
    /// were kept.
    pub fn push_recording(&mut self, samples: &[f32]) -> Result<usize> {
        let Some(recorder) = self.recorder.as_mut() else {
            return Err(PegbarError::invalid("no recording is in progress"));
        };
        recorder.push_interleaved(samples)
    }

    /// End the take and place it on the scratch track as one undoable op.
    pub fn finish_recording(&mut self) -> Result<(TrackId, ClipId)> {
        let recorder = self
            .recorder
            .take()
            .ok_or_else(|| PegbarError::invalid("no recording is in progress"))?;
        let recording = recorder.finish()?;
        let sound_id = self.film.next_sound_id();
        let (track, clip, op) = self
            .mixer
            .place_recording(&mut self.film, sound_id, recording)?;
        self.record(op);
        Ok((track, clip))
    }

    /// Add a sound track.
    pub fn add_track(&mut self, name: String) -> Result<TrackId> {
        let (id, op) = self.mixer.add_track(&mut self.film, name)?;
        self.record(op);
        Ok(id)
    }

    /// Remove a sound track.
    pub fn remove_track(&mut self, track: TrackId) -> Result<()> {
        let op = self.mixer.remove_track(&mut self.film, track)?;
        self.record(op);
        Ok(())
    }

    /// Change a sound track.
    pub fn set_track(
        &mut self,
        track: TrackId,
        name: Option<String>,
        gain: Option<f32>,
        pan: Option<f32>,
        muted: Option<bool>,
    ) -> Result<()> {
        let op = self
            .mixer
            .set_track(&mut self.film, track, name, gain, pan, muted)?;
        self.record(op);
        Ok(())
    }

    /// Add a clip to a track.
    pub fn add_clip(&mut self, track: TrackId, clip: SoundClip) -> Result<()> {
        let op = self.mixer.add_clip(&mut self.film, track, clip)?;
        self.record(op);
        Ok(())
    }

    /// Remove a clip.
    pub fn remove_clip(&mut self, track: TrackId, clip: ClipId) -> Result<()> {
        let op = self.mixer.remove_clip(&mut self.film, track, clip)?;
        self.record(op);
        Ok(())
    }

    /// Change a clip.
    pub fn set_clip(&mut self, track: TrackId, clip: SoundClip) -> Result<()> {
        let op = self.mixer.set_clip(&mut self.film, track, clip)?;
        self.record(op);
        Ok(())
    }

    /// Add a cue to a scene.
    pub fn add_cue(&mut self, scene: SceneId, cue: Cue) -> Result<()> {
        let op = self.mixer.add_cue(&mut self.film, scene, cue)?;
        self.record(op);
        Ok(())
    }

    /// Remove a cue.
    pub fn remove_cue(&mut self, scene: SceneId, cue: CueId) -> Result<()> {
        let op = self.mixer.remove_cue(&mut self.film, scene, cue)?;
        self.record(op);
        Ok(())
    }

    /// The mouth shape on a frame.
    pub fn viseme_at(&self, scene: SceneId, frame: u32) -> Viseme {
        self.mixer.viseme_at(&self.film, scene, frame)
    }

    /// Turn a line of dialogue into mouth-shape cues.
    pub fn lip_sync(
        &mut self,
        scene: SceneId,
        start_frame: u32,
        text: &str,
        frames_per_syllable: f32,
    ) -> Result<()> {
        let op = self.mixer.lip_sync(
            &mut self.film,
            scene,
            start_frame,
            text,
            frames_per_syllable,
        )?;
        self.record(op);
        Ok(())
    }

    // ---------------------------------------------------------------- events and clock

    /// Take the events queued since the last call.
    pub fn drain_events(&mut self) -> Vec<Event> {
        self.events.drain()
    }

    /// The frame showing `elapsed_s` seconds into the active scene.
    pub fn frame_at(&self, elapsed_s: f64, looping: bool) -> u32 {
        let scene = self.film.settings.active_scene;
        let length = self.film.scene_len(scene);
        sheet::frame_at(self.film.fps, elapsed_s, length, looping)
    }

    /// The play range of the active scene.
    pub fn play_range(&self) -> (u32, u32) {
        sheet::play_range(&self.film, self.film.settings.active_scene)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCENE: SceneId = SceneId(1);
    const PLANE: PlaneId = PlaneId(1);

    fn session() -> Session {
        Session::new(Fps::new(12, 1), Field::new(64, 64, 96.0), 12)
    }

    fn pencil() -> Brush {
        Brush::pencil(BrushId(1))
    }

    fn draw(session: &mut Session, drawing: DrawingId, points: &[(f32, f32)]) {
        let target = RasterTarget {
            drawing,
            channel: Channel::Pencil,
        };
        let (x, y) = points[0];
        let stroke = session
            .stroke_begin(target, &pencil(), Color::BLACK, &Sample::mouse(x, y, 0.0))
            .expect("begin");
        for (i, (x, y)) in points.iter().enumerate().skip(1) {
            session
                .stroke_extend(stroke, &Sample::mouse(*x, *y, i as f64 * 8.0))
                .expect("extend");
        }
        session.stroke_end(stroke).expect("end");
    }

    #[test]
    fn the_frame_rate_is_part_of_the_document_and_undoes() {
        let mut session = session();
        let before = session.film().fps;
        session.set_fps(Fps::new(25, 1)).expect("fps");
        assert_eq!(session.film().fps, Fps::new(25, 1));
        assert_eq!(
            session.undo().expect("undo").as_deref(),
            Some("Change frame rate")
        );
        assert_eq!(session.film().fps, before);
        session.redo().expect("redo");
        assert_eq!(session.film().fps, Fps::new(25, 1));
        // Setting the rate it already has records nothing.
        let depth = session.undo_depth();
        session.set_fps(Fps::new(25, 1)).expect("fps again");
        assert_eq!(session.undo_depth(), depth);
    }

    #[test]
    fn a_stroke_is_recorded_and_can_be_undone() {
        let mut session = session();
        let id = session.new_drawing(None).expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 12, Some(id))
            .expect("expose");
        draw(&mut session, id, &[(8.0, 8.0), (40.0, 40.0)]);
        assert!(session.can_undo());
        assert_eq!(
            session.undo_depth(),
            3,
            "the drawing, the exposure and the stroke"
        );

        let opts = RenderOpts::export(64, 64);
        let pixels = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        assert!(
            pixels.chunks_exact(4).any(|p| p[3] > 0),
            "the stroke is in the frame"
        );

        session.undo().expect("undo");
        let after = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        assert!(
            after.chunks_exact(4).all(|p| p[3] == 0),
            "the stroke is gone"
        );
        session.redo().expect("redo");
        let redone = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        assert_eq!(redone, pixels, "redo restores the same pixels");
    }

    #[test]
    fn a_stroke_shows_in_the_frame_while_it_is_being_drawn() {
        let mut session = session();
        let id = session.new_drawing(None).expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 12, Some(id))
            .expect("expose");
        let opts = RenderOpts::export(64, 64);
        let inked = |session: &mut Session| {
            session
                .render_frame(SCENE, 0, &opts)
                .expect("render")
                .chunks_exact(4)
                .filter(|p| p[3] > 0)
                .count()
        };
        // The frame is rendered, and so cached, before the pointer goes down: that is the light
        // table at rest.
        assert_eq!(inked(&mut session), 0);

        let target = RasterTarget {
            drawing: id,
            channel: Channel::Pencil,
        };
        let stroke = session
            .stroke_begin(
                target,
                &pencil(),
                Color::BLACK,
                &Sample::mouse(8.0, 8.0, 0.0),
            )
            .expect("begin");
        let first = inked(&mut session);
        assert!(first > 0, "the first dab shows while the pointer is down");
        session
            .stroke_extend(stroke, &Sample::mouse(30.0, 30.0, 8.0))
            .expect("extend");
        let second = inked(&mut session);
        assert!(second > first, "the line grows under the pointer");
        session
            .stroke_extend(stroke, &Sample::mouse(56.0, 56.0, 16.0))
            .expect("extend");
        let third = inked(&mut session);
        assert!(third > second, "and keeps growing");

        session.stroke_cancel(stroke).expect("cancel");
        assert_eq!(
            inked(&mut session),
            0,
            "a cancelled stroke leaves the frame"
        );
    }

    #[test]
    fn events_tell_the_application_what_changed() {
        let mut session = session();
        session.drain_events();
        let id = session.new_drawing(None).expect("drawing");
        let events = session.drain_events();
        assert!(
            events.contains(&Event::DrawingChanged { drawing: id }),
            "{events:?}"
        );
        assert!(events.contains(&Event::HistoryChanged));
        assert!(session.drain_events().is_empty());
    }

    #[test]
    fn the_journal_replays_onto_a_saved_project() {
        let mut session = session();
        let id = session.new_drawing(None).expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 12, Some(id))
            .expect("expose");
        draw(&mut session, id, &[(8.0, 8.0), (40.0, 40.0)]);
        let saved = session.save().expect("save");
        session.checkpoint();
        assert!(
            session.journal().is_empty(),
            "a checkpoint empties the journal"
        );

        draw(&mut session, id, &[(8.0, 50.0), (40.0, 50.0)]);
        let journal: Vec<JournalEntry> = session.journal().to_vec();
        assert_eq!(journal.len(), 1);

        // A crash: reopen the save and replay the journal.
        let (mut recovered, warnings) = Session::from_project(&saved).expect("reopen");
        assert!(warnings.is_empty());
        assert_eq!(recovered.replay_journal(&journal).expect("replay"), 1);
        let opts = RenderOpts::export(64, 64);
        let before = recovered
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        let after = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        assert_eq!(
            before, after,
            "the recovered film matches the one that was open"
        );
    }

    #[test]
    fn a_project_round_trips_through_save_and_load() {
        let mut session = session();
        let id = session
            .new_drawing(Some("A1".to_string()))
            .expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 12, Some(id))
            .expect("expose");
        draw(&mut session, id, &[(10.0, 10.0), (30.0, 30.0)]);
        let bytes = session.save().expect("save");

        let mut other = session_with_other_film();
        let warnings = other.load(&bytes).expect("load");
        assert!(warnings.is_empty());
        assert_eq!(other.film().meta.title, "Untitled");
        assert_eq!(other.film().drawings.len(), 1);
        assert!(!other.can_undo(), "loading clears the history");
        let opts = RenderOpts::export(64, 64);
        assert_eq!(
            other.render_frame(SCENE, 0, &opts).expect("render"),
            session.render_frame(SCENE, 0, &opts).expect("render")
        );
    }

    fn session_with_other_film() -> Session {
        Session::new(Fps::new(24, 1), Field::new(32, 32, 96.0), 4)
    }

    #[test]
    fn the_free_tier_caps_export_height_and_marks_the_export() {
        let mut session = Session::new(Fps::new(12, 1), Field::new(64, 64, 96.0), 4);
        let id = session.new_drawing(None).expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 4, Some(id))
            .expect("expose");
        draw(&mut session, id, &[(8.0, 8.0), (40.0, 40.0)]);

        let too_tall = ExportOpts::new(ExportFormat::Gif, 1920, 1080);
        let error = session.export(&too_tall).expect_err("free tier");
        assert!(matches!(error, PegbarError::Licence(_)), "{error:?}");

        let allowed = ExportOpts::new(ExportFormat::Gif, 320, 180);
        let (bytes, report) = session.export(&allowed).expect("export");
        assert_eq!(&bytes[..6], b"GIF89a");
        assert_eq!(report.frames, 4);
    }

    #[test]
    fn a_pro_licence_lifts_the_cap_and_drops_the_mark() {
        use ed25519_dalek::{Signer, SigningKey};
        let signing = SigningKey::from_bytes(&[3u8; 32]);
        let public = signing.verifying_key().to_bytes();
        let licence = Licence {
            id: "lic_1".to_string(),
            tier: Tier::Pro,
            subject: "buyer@example.com".to_string(),
            seats: 1,
            issued_unix: 1_800_000_000,
            expires_unix: None,
        };
        let payload = pegbar_core::licence::encode_payload(&licence).expect("payload");
        let signature = signing.sign(payload.as_bytes());
        let key = format!(
            "{}.{}.{}",
            pegbar_core::licence::LICENCE_PREFIX,
            payload,
            base64_encode(&signature.to_bytes())
        );

        let mut session = Session::new(Fps::new(12, 1), Field::new(64, 64, 96.0), 2);
        assert!(matches!(
            session.export(&ExportOpts::new(ExportFormat::Gif, 1920, 1080)),
            Err(PegbarError::Licence(_))
        ));
        let entitlements = session
            .set_licence(&key, &public, 1_800_000_100)
            .expect("licence");
        assert_eq!(entitlements.tier, Tier::Pro);
        assert!(!entitlements.watermark);
        assert_eq!(
            session.licence().map(|l| l.subject.as_str()),
            Some("buyer@example.com")
        );

        let id = session.new_drawing(None).expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 2, Some(id))
            .expect("expose");
        let (bytes, _) = session
            .export(&ExportOpts::new(ExportFormat::Gif, 1920, 1080))
            .expect("pro export");
        assert_eq!(&bytes[..6], b"GIF89a");

        session.clear_licence();
        assert_eq!(session.entitlements().tier, Tier::Free);
    }

    fn base64_encode(bytes: &[u8]) -> String {
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use base64::Engine as _;
        URL_SAFE_NO_PAD.encode(bytes)
    }

    #[test]
    fn a_bad_licence_key_leaves_the_free_tier_in_place() {
        let mut session = session();
        assert!(session.set_licence("nonsense", &[0u8; 32], 0).is_err());
        assert_eq!(session.entitlements().tier, Tier::Free);
        assert!(session.licence().is_none());
    }

    #[test]
    fn filling_a_drawing_shows_up_in_the_frame_and_undoes() {
        let mut session = session();
        let id = session.new_drawing(None).expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 12, Some(id))
            .expect("expose");
        draw(
            &mut session,
            id,
            &[
                (10.0, 10.0),
                (10.0, 50.0),
                (50.0, 50.0),
                (50.0, 10.0),
                (10.0, 10.0),
            ],
        );
        session
            .fill(
                RasterTarget {
                    drawing: id,
                    channel: Channel::Pencil,
                },
                Point::new(30.0, 30.0),
                Color::rgb(255, 0, 0),
                &FillOpts::default(),
            )
            .expect("fill");
        let opts = RenderOpts::export(64, 64);
        let filled = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        let i = (30 * 64 + 30) * 4;
        assert_eq!(&filled[i..i + 3], &[255, 0, 0], "the fill is red");
        session.undo().expect("undo");
        let after = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        assert_ne!(after[i..i + 3], [255, 0, 0]);
    }

    #[test]
    fn a_fill_stays_inside_a_closed_outline() {
        let mut session = session();
        let id = session.new_drawing(None).expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 12, Some(id))
            .expect("expose");
        // A stroke is a path of samples, so a square is four dense sides rather than five points:
        // five samples are five dots, and a fill walks straight between them.
        let mut path: Vec<(f32, f32)> = Vec::new();
        for x in (10..=50).step_by(2) {
            path.push((x as f32, 10.0));
        }
        for y in (10..=50).step_by(2) {
            path.push((50.0, y as f32));
        }
        for x in (10..=50).rev().step_by(2) {
            path.push((x as f32, 50.0));
        }
        for y in (10..=50).rev().step_by(2) {
            path.push((10.0, y as f32));
        }
        path.push((10.0, 10.0));
        draw(&mut session, id, &path);
        // Is the outline really closed in the raster? Count the perimeter pixels that carry ink.
        let outline = session
            .render_frame(SCENE, 0, &RenderOpts::export(64, 64))
            .expect("render")
            .to_vec();
        let mut inked = 0;
        let mut perimeter = 0;
        for (x, y) in (10..=50)
            .flat_map(|x| [(x, 10u32), (x, 50u32)])
            .chain((10..=50).flat_map(|y| [(10u32, y), (50u32, y)]))
        {
            perimeter += 1;
            let i = (y as usize * 64 + x as usize) * 4;
            if outline[i + 3] >= 32 {
                inked += 1;
            }
        }
        assert_eq!(
            inked, perimeter,
            "the outline is closed before the fill ({inked} of {perimeter} perimeter pixels carry ink)"
        );
        session
            .fill(
                RasterTarget {
                    drawing: id,
                    channel: Channel::Pencil,
                },
                Point::new(30.0, 30.0),
                Color::rgb(255, 0, 0),
                &FillOpts::default(),
            )
            .expect("fill");
        let opts = RenderOpts::export(64, 64);
        let filled = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        let inside = (30 * 64 + 30) * 4;
        assert_eq!(
            &filled[inside..inside + 3],
            &[255, 0, 0],
            "the fill is red inside"
        );
        // The corner of the field is outside the outline: a fill that reaches it has flooded.
        let outside = (2 * 64 + 2) * 4;
        assert_ne!(
            &filled[outside..outside + 3],
            &[255, 0, 0],
            "the fill left the outline and flooded the sheet"
        );
    }

    #[test]
    fn a_scene_can_be_added_and_removed_and_the_film_stays_valid() {
        let mut session = session();
        let second = session
            .add_scene("Scene 2".to_string(), 6, None)
            .expect("scene");
        assert_eq!(session.film().scenes.len(), 2);
        assert_eq!(session.film().total_frames(), 18);
        session.remove_scene(second).expect("remove");
        assert_eq!(session.film().scenes.len(), 1);
        assert!(session.validate().is_empty(), "{:?}", session.validate());
    }

    #[test]
    fn a_camera_key_changes_the_rendered_frame() {
        let mut session = session();
        let id = session.new_drawing(None).expect("drawing");
        session
            .set_exposure(SCENE, PLANE, 0, 12, Some(id))
            .expect("expose");
        draw(&mut session, id, &[(28.0, 28.0), (36.0, 36.0)]);
        let opts = RenderOpts::export(64, 64);
        let before = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        session
            .set_key(
                SCENE,
                CameraKey {
                    zoom: 3.0,
                    ..CameraKey::home(0, session.film().field)
                },
            )
            .expect("key");
        let after = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        assert_ne!(before, after, "the camera moved");
        assert!(session
            .drain_events()
            .contains(&Event::CameraChanged { scene: SCENE }));
    }

    #[test]
    fn the_clock_follows_the_active_scene() {
        let session = session();
        assert_eq!(session.frame_at(0.0, true), 0);
        assert_eq!(
            session.frame_at(1.0, true),
            0,
            "twelve frames at twelve a second"
        );
        assert_eq!(session.frame_at(0.5, true), 6);
        assert_eq!(session.play_range(), (0, 11));
    }

    #[test]
    fn a_frame_rendered_for_export_carries_the_free_tier_mark() {
        let mut session = session();
        // The mark is about 108 pixels wide at its smallest, so a 64-pixel frame would not hold it.
        let opts = RenderOpts::export(360, 360);
        let plain = session
            .render_frame(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        let marked = session
            .render_frame_for_export(SCENE, 0, &opts)
            .expect("render")
            .to_vec();
        assert_eq!(plain.len(), marked.len());
        assert_ne!(plain, marked, "the free tier's mark is on the export frame");
        assert_eq!(
            &plain[..360 * 4],
            &marked[..360 * 4],
            "the mark sits in the bottom-right corner, so the top row is untouched"
        );
    }

    #[test]
    fn the_title_and_the_active_scene_are_document_state_and_undo_in_one_step() {
        let mut session = session();
        let second = session
            .add_scene("Second".to_string(), 12, Some(SCENE))
            .expect("scene");
        session.set_title("Hill".to_string()).expect("title");
        session.set_active_scene(second).expect("active scene");
        assert_eq!(session.film().meta.title, "Hill");
        assert_eq!(session.film().settings.active_scene, second);

        // Setting the same values again records nothing.
        let depth = session.undo_depth();
        session.set_title("Hill".to_string()).expect("title again");
        session.set_active_scene(second).expect("scene again");
        assert_eq!(session.undo_depth(), depth);

        // A scene that is not in the film is refused.
        assert!(session.set_active_scene(SceneId(99)).is_err());

        session.undo().expect("undo");
        assert_eq!(session.film().settings.active_scene, SCENE);
        session.undo().expect("undo");
        assert_eq!(session.film().meta.title, "Untitled");
    }

    #[test]
    fn importing_a_png_adds_a_drawing_the_frame_shows() {
        let mut session = session();
        // A 4x4 red PNG.
        let mut png = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png, 4, 4);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().expect("header");
            writer
                .write_image_data(&[255, 0, 0, 255].repeat(16))
                .expect("pixels");
        }
        let report = session
            .import_into(
                &png,
                &ImportOpts {
                    kind: ImportKind::Image,
                    hold: 2,
                    ..ImportOpts::default()
                },
            )
            .expect("import");
        assert_eq!(report.drawings, 1);
        assert!(session.validate().is_empty(), "{:?}", session.validate());
        let opts = RenderOpts::export(64, 64);
        let frame = session.render_frame(SCENE, 0, &opts).expect("render");
        assert!(
            frame.chunks_exact(4).any(|p| p[0] > 200 && p[3] > 0),
            "red pixels are in the frame"
        );
    }

    #[test]
    fn memory_is_reported_for_the_budget() {
        let mut session = session();
        let before = session.memory_bytes();
        let id = session.new_drawing(None).expect("drawing");
        assert!(session.memory_bytes() > before, "a drawing costs memory");
        session.remove_drawing(id).expect("remove");
        assert_eq!(session.memory_bytes(), before);
    }
}
