# The application boundary

How `app/` talks to the engines. The contract is `crates/pegbar-core/src/traits.rs`; this file says
how it crosses into the browser. Only the orchestrator changes `crates/pegbar-wasm`.

## One session object

The browser holds one `Session`, created with `Session.create({ fps, width, height, frames })`. It
owns a `Film`, a raster store, a brush engine, a selection tool, the sheet, camera, ink and sound
engines, a compositor, an exporter, an importer, a project reader and writer, a history and an event
bus. Every method mirrors one trait method, named in camelCase:

| Trait method | Session method |
|---|---|
| `SheetOps::set_exposure` | `session.setExposure(scene, plane, start, len, drawing)` |
| `BrushEngine::begin` | `session.strokeBegin(target, brush, sample)` |
| `Compositor::render` | `session.renderFrame(scene, frame, opts)` |
| `Exporter::export` | `session.export(opts)` |
| `History::undo` | `session.undo()` |

Nothing in the application reimplements engine behaviour. Timing arithmetic, pixel work, colour
maths, encoding and file parsing live in Rust; the application draws the interface and forwards
input.

## Values

- **Model objects** (`Film`, `Scene`, `Plane`, `Exposure`, `Drawing`, `Brush`, `Palette`,
  `CameraKey`, `SoundClip`, `Cue`) cross as plain JSON objects with camelCase keys, exactly the
  shape `pegbar-core` serialises. `session.film()` returns a snapshot; `session.setFilm(film)`
  replaces the document. Enum variants are camelCase strings (`"pencil"`, `"inOutSine"`).
- **Ids** are numbers. They are small counters, so JavaScript precision is not a concern.
- **Pixels** cross as `Uint8Array` of premultiplied RGBA8, row-major, tight rows.
- **Audio** crosses as `{ sampleRate, channels, data: Float32Array }`, interleaved.
- **Errors** are thrown as `PegbarError` with a `kind` (`invalid`, `unsupported`, `io`, `format`,
  `licence`, …) and a `message` written for a person to read.

## Buffers

`renderFrame` returns a `Uint8Array` that is a view into the engine's memory. It is valid until the
next call into the session. Upload it to a texture or copy it out before calling anything else.
`session.renderFrameInto(scene, frame, opts)` reuses the engine's frame buffer and is the right
call for playback.

## Events

After every call, the application calls `session.drainEvents()` and reacts:

| Event | What the application does |
|---|---|
| `rasterDirty` | Re-upload the raster's dirty rectangles; repaint the canvas. |
| `drawingChanged`, `sceneChanged`, `planeChanged` | Rebuild the exposure sheet and film strip. |
| `cameraChanged` | Rebuild the camera lane. |
| `paletteChanged`, `soundChanged`, `settingsChanged`, `metaChanged`, `fieldChanged` | Update the matching panel. |
| `historyChanged` | Update the undo and redo buttons. |

## Coordinates

Everything is in film pixels: the origin is the field's top-left corner, `x` grows right, `y` grows
down. The application converts pointer positions to film pixels with the plane transform the camera
gives it (`cameraOps.planeTransform`) and converts film pixels to screen pixels with the same
transform and the canvas's zoom and pan. The application never computes a camera matrix itself.

## Undo, autosave and recovery

- A mutating call applies its change inside the engine and records it; the application does not
  push ops by hand except where a call returns one.
- `session.journal()` returns the journal entries since the last checkpoint as JSON. The application
  writes them beside the last full save after every step.
- `session.checkpoint()` is called after a full save.
- On start, if a journal exists beside the save, the application calls `session.replayJournal(json)`.

## Licences

The application reads a licence key from the user, calls `session.setLicence(key)`, and reads back
`session.entitlements()`. The engine enforces them: export height, the watermark, the desktop
application, scripting. The application shows what is locked and why, and never decides for itself.

## What the application owns

Layout, input, rendering the engine's frames to the screen, panels and dialogs, keyboard shortcuts,
onboarding, accessibility, localisation, and the autosave schedule. Everything else is an engine.
