# Wave 2: camera, sound and film (M2)

The briefs for the two workstreams M2 needs on top of what wave 1 delivered. Wave 1 merged
`paper`, `camera`, `files`, `ink`, `library`, `site`; `studio` and `publish` land with M1. This
file is written before the M1 gate, so the gate may move a piece: read `docs/STATUS.md` first and
adjust the briefs rather than following them blindly.

## The M2 gate

`docs/CHARTER.md`: the camera moves over a multiplane stack; sound sits under the frames; films
export as MP4 with sound; line art gets inked and painted; paper drawings and video come in.
Release `v0.2.0`. Showcase pieces 9 to 16:

| # | Piece | Needs |
|---|---|---|
| 9 | A thirty-second title sequence with a camera push-in over three planes | camera UI, three planes |
| 10 | A sixty-second short film with a sound track, exported as 1080p MP4 | sound, MP4 with audio |
| 11 | A character saying one line, with the mouth shapes on the exposure sheet | sound, lip-sync on the sheet |
| 12 | A paper cut-out scene: a background painted once and held, a camera pan across it | camera pan, per-plane palette |
| 13 | A looping hand-drawn pattern that boils, exported at 4K | 4K export |
| 14 | A rotoscope: a video of a hand traced over twenty-four frames | video import, rotoscope UI |
| 15 | A film exported as a layered PSD that opens with its planes intact | files (done) |
| 16 | A 1080p WebM with alpha for a game cutscene | files (done) |

Already in place from wave 1: the camera engine (keys, easing, tile caches, 136 MiB ceiling), the
ink and paint set, every export format except audio muxing, video and PSD/OpenRaster import.

## Landed since this file was written

- **Piece 9 is made** (`journeys/pieces/pushin.mjs`, `good`): three planes at different depths, one
  drawing each held for 720 frames, the camera keyed home and pushed in, and a thirty-second GIF.
- **The boundary exposes the video muxers.** `WasmMp4Muxer` (H.264 from an `avcC` description, or
  VP9) and `WasmWebmMuxer` (VP9 with an alpha plane) take encoded frames and audio packets and
  return the finished file. The browser has no ffmpeg, so the studio encodes with WebCodecs and
  the engine owns the container; that is pieces 10 and 16.
- **A plane kind on `SheetOps::add_plane`**, with `addReferencePlane` on the boundary, so the
  studio can add a reference plane to trace over; that is piece 14.
- **The camera lane has zoom, rotation and a scrubbable playhead**; a pan needs the two centre
  sliders the studio workstream is adding, which is what piece 12 waits for.
- **The studio is adding** APNG, WebP, PSD and OpenRaster export, a 4K export size, PSD and
  OpenRaster import, and a contrast audit; those are pieces 13 and 15.

## Still to schedule for M2

- **The sound interface**: waveform, tracks, recording, and mouth shapes on the exposure sheet's cue
  column, once the sound workstream lands. Pieces 10 and 11.
- **Video in the browser**: decode a video to frames and import them onto a reference plane
  (piece 14), and WebCodecs encoding for MP4 and WebM (pieces 10 and 16).
- **A session setter for the film title and the active scene**, so both are saved with the
  project.

## Interface passes for M2

### Pass A — formats, sizes and contrast (in flight)

APNG, animated WebP, layered PSD and OpenRaster in the format select with the engine's own names
(`apng`, `webp`, `psd`, `ora`); a double (4K) export size that the free tier refuses and Pro
allows; PSD and OpenRaster import; a machine contrast audit at 1280×900 and 380×800; and the two
camera centre sliders (`Camera centre across`, `Camera centre down`) that piece 12 needs.

### Pass B — sound (after the sound workstream lands)

**Goal:** pieces 10 and 11. The engine and the boundary are done; this is the interface.

The boundary's methods, all on `engine` (the wasm session):

| Method | What it does |
| --- | --- |
| `peaks(soundId, buckets)` | the waveform |
| `startPlayback(sceneId, sampleRate)` | rebuild the chunked playback after an edit or a seek |
| `playbackChunk(frames)` | `{ sampleRate, channels, data }` or `null` at the scene's end |
| `mixSceneLevels(sceneId, sampleRate)` | the whole mix with its `peak` and `rms`, for the export meter |
| `lipSyncWith(sceneId, startFrame, text, framesPerSyllable, wordGap, closeMouth, dialogueCue, replace)` | viseme cues for a line |
| `startRecording(sceneId, startFrame, sampleRate, channels, maxSeconds)` | opens a take and mints the gesture |
| `pushRecording(samples)` | one block of interleaved `f32`, returns how many were kept |
| `finishRecording()` | `{ track, clip }`, the take placed on the scratch track as one undo |

1. A sound panel: tracks (add, rename, gain, pan, mute), clips placed against the exposure sheet,
   and a waveform drawn from the engine's `peaks`.
2. Playback of the scene's mix in time with the frames: `startPlayback` when the film changes or
   the playhead jumps, then `playbackChunk` on a Web Audio schedule so sound and picture hold
   together.
3. Recording: a Record control that captures the microphone while the film plays. The app opens
   the device with `getUserMedia` inside the Record press handler and calls `startRecording`
   there — the gesture is minted at the boundary, so nothing else can start a take. Feed the
   capture blocks to `pushRecording` and end with `finishRecording`. No automated run may open a
   real microphone: the rig passes `--use-fake-device-for-media-stream` for a piece that exports
   `mic: true`.
4. Import: hand the file's bytes to the engine's `importInto` and let it detect the kind. WAV,
   MP3 and Ogg Vorbis all decode inside the engine now; there is no browser-side decoder to write.
5. Mouth shapes: the exposure sheet's cue column shows viseme cues (`CueKind::Viseme`), and a
   "Lip-sync this line" action calls `lipSyncWith` for a dialogue cue.
6. Export with sound: the export panel's MP4 and WebM carry the mix (the encoders are pass C).
7. The two session setters this milestone owes: the film title and the active scene, so both are
   saved with the project.

Test ids to provide: `sound-panel`, `track-add`, `track-remove`, `clip-add`, `record`,
`sound-import`, `waveform`, `lipsync`, `film-title`, `active-scene`.

The rig's fixture for piece 10 is `journeys/fixtures/bed.mp3` (sixty seconds, mono MP3), which
the journey imports through `importInto`.

### Pass C — video (the boundary is ready)

**Goal:** pieces 10, 14 and 16.

1. MP4 export: encode each rendered frame with WebCodecs `VideoEncoder` (H.264), collect the
   chunks, and hand them to `WasmMp4Muxer` with the `avcC` description from the first chunk's
   metadata. Audio goes through `AudioEncoder` (AAC) when the film has sound.
   **Codecs:** this machine's Chrome has no AAC encoder, and neither does Playwright's bundled
   Chromium: `AudioEncoder.isConfigSupported` for `mp4a.40.2` is false in both, while H.264, VP9
   and Opus are available. So the MP4's audio track is AAC where the browser has an AAC encoder
   and Opus where it does not; `WasmMp4Muxer` carries both (`setAudio` for AAC, `setOpusAudio`
   for Opus). Leave `mp4` out of the format list only when H.264 itself is missing, and say why
   next to it. The MP4 journey launches the installed Chrome (`channel: "chrome"`) so the H.264
   picture path is the one proven.
2. WebM with alpha: encode the colour frames and the alpha frames as two VP9 streams and hand both
   to `WasmWebmMuxer.addFrameWithAlpha`.
3. Video reference import: decode a video file in the browser to frames, add a reference plane
   with `engine.addReferencePlane`, and import the frames onto it as a sequence. A reference is
   drawn under the working plane and never in an export. The rig's fixture is
   `journeys/fixtures/rotoscope.webm` (VP9, 320×180, 12 fps, 24 frames): Chromium decodes VP9
   without proprietary codecs, so that journey needs no special browser.
4. The export panel offers `mp4` and `webm`; the import panel accepts a video file.

Test ids to provide: `export-format` values `mp4` and `webm`, `import-video`,
`add-reference-plane`.

## Brief: sound

**Target:** `crates/sound` only, plus `docs/PROPOSALS.md` for anything it needs from the contract.
The interface is the studio workstream's; the sound pack is the library workstream's.

**Goal:** a person can put sound under a film and hear it in time with the frames, record a
scratch track, and export a film with its sound. That is pieces 10 and 11.

**Contract (frozen):** `SoundEngine` in `crates/pegbar-core/src/traits.rs` — `load`, `unload`,
`info`, `pcm`, `peaks`, `placements`, `mix_frame`, `mix_scene`, `add_track`, `remove_track`,
`set_track`, `add_clip`, `remove_clip`, `set_clip`, `add_cue`, `remove_cue`, `viseme_at`,
`lip_sync`, `invalidate`. `AudioBuffer`, `SoundInfo`, `ClipPlacement`, `SoundClip`, `Cue`,
`Viseme`, `SoundTrack` in `model.rs`. A change goes in `docs/PROPOSALS.md` with the signature and
the reason, and the orchestrator applies it.

**What exists:** `Mixer` implements the whole trait: tracks with gain, pan, mute and fades; clips
placed against the exposure sheet; cues; `mix_frame` for one video frame and `mix_scene` for a
whole scene; `peaks` for the waveform; `lip_sync` and `viseme_at`. 818 lines, spine tests.

**Change:**

1. **Playback that does not drift.** The browser path: render the scene's mix in chunks ahead of
   the playhead and hand them to Web Audio, so memory stays bounded on a long film and playback
   starts at once. Decide and document whether that is a chunked `mix_scene` or a streaming
   `mix_frame` loop; the engine must not allocate per frame. Mixing must be sample-accurate
   against the exposure sheet: a clip that starts on frame 12 starts at 12/fps seconds, whatever
   the chunk boundaries are.
2. **Recording.** Capture from the microphone into an `AudioBuffer` and `load` it as a clip on a
   scratch track, with the film playing underneath so the person can perform to picture. Nothing
   may record without a user gesture, and no automated run may open a microphone.
3. **Import.** WAV through `files`; MP3 and OGG through a decoder you choose, with the licence of
   that decoder recorded in `NOTICE.md`. Reject a file that is not audio with a clear error.
4. **Levels.** No clipping out of `mix_scene` for a film whose tracks are all at or below unity:
   state the limiter or headroom rule and test it. Peak and RMS for the mix, reported in
   `SoundInfo`.
5. **Lip-sync.** `lip_sync` exists; make it usable for piece 11: a line of dialogue becomes viseme
   cues across frames, and `viseme_at` answers for any frame. Keep the syllable pacing
   configurable.

**Acceptance:**

- `mix_scene` for a 60-second scene at 48 kHz stereo renders in under 200 ms, with no allocation
  per frame; say what you measured.
- A clip starting on frame 12 lands at 12/fps seconds in the mix, across a chunk boundary.
- Recording round-trips: 1 second of captured audio comes back with the same length and no
  clipping.
- Tests for mixing (gain, pan, mute, fades, cue timing), chunk boundaries, levels, peaks,
  lip-sync and viseme lookup, import rejection and undo of every op.
- `cargo test -p pegbar-sound`, `cargo clippy -p pegbar-sound --all-targets -- -D warnings` and
  `cargo fmt -p pegbar-sound -- --check` pass.

**Machine budget:** `export CARGO_TARGET_DIR=target-dev CARGO_BUILD_JOBS=4`. Do not run the whole
workspace test suite.

**Sound:** nothing you run may make sound.

**Report:** what works with its numbers, what is left, which pieces it unblocks, and anything you
could not verify.

## Brief: sheet

**Target:** `crates/sheet` only, plus `docs/PROPOSALS.md` for contract changes.

**Goal:** the exposure sheet becomes a timing tool rather than a list: drawings are numbered the
way an animator numbers them, a run can be slipped, merged and split without breaking the film,
and every edit leaves the sheet valid. That supports pieces 6, 8 and 11.

**What exists:** exposures, holds, slips, planes, scenes, renumbering, validation and the playback
clock, 1134 lines.

**Change:**

1. **Numbering schemes.** A film chooses how drawings are numbered: `1, 2, 3`, `A1, A2, A3` or
   `001, 002`. Renumbering keeps drawings in exposure order and never reuses a number that a
   removed drawing still holds in the undo history.
2. **Per-plane timing.** Slip a run by whole frames, merge two adjacent runs into one hold, split
   a run at a frame, and move a run to another plane, each as one undoable op that leaves the
   scene's length unchanged unless the operation says otherwise.
3. **Scene cuts.** Insert a cut at a frame: the scene splits, later frames move to the new scene,
   and playback across the cut is continuous.
4. **Validation that names the sheet.** Every issue carries the scene, plane, frame and drawing it
   is about, and `Issue` stays serialisable.

**Acceptance:**

- Tests for each numbering scheme and each timing operation, including undo and redo across a
  merge and a split, and a property test that the scene length and the exposure sheet stay
  consistent through a random sequence of edits.
- `cargo test -p pegbar-sheet`, clippy with `-D warnings` and fmt pass.

**Machine budget:** `export CARGO_TARGET_DIR=target-dev CARGO_BUILD_JOBS=4`.

**Report:** as above.
