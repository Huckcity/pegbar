/**
 * The camera lane: where the rostrum camera sits on each frame of the scene.
 *
 * Keys are diamonds on the frame ruler. The camera is keyed where it already is, so adding a key
 * does not move the shot; zoom and rotation then belong to the key on the current frame, and the
 * ease chooses how the camera travels into it. Zoom 100% frames the whole field.
 */

import { memo, useEffect, useState } from "react";
import { activeScene, cameraPoseNow, gotoFrame, keyCamera, removeCameraKey, setCameraEase, setCameraRotation, setCameraX, setCameraY, setCameraZoom, useStoreSelector } from "./store";
import type { CameraKey, Ease } from "./model";

const EASES: Ease[] = [
  "linear",
  "hold",
  "inQuad",
  "outQuad",
  "inOutQuad",
  "inCubic",
  "outCubic",
  "inOutCubic",
  "inOutSine",
];

const EASE_NAMES: Record<Ease, string> = {
  linear: "Linear",
  hold: "Hold",
  inQuad: "Ease in",
  outQuad: "Ease out",
  inOutQuad: "Ease in and out",
  inCubic: "Slow in",
  outCubic: "Slow out",
  inOutCubic: "Slow both ends",
  inOutSine: "Sine in and out",
};

export const CameraLane = memo(function CameraLane() {
  const film = useStoreSelector((s) => s.film);
  const frame = useStoreSelector((s) => s.frame);
  // The lane is folded until there is a move to look at: most films never move the camera, and
  // the room it takes is the paper's. A scene that already has a move opens it.
  const [open, setOpen] = useState(false);
  const moves = film ? activeScene(film).camera.keys.length : 0;
  useEffect(() => {
    if (moves > 1) setOpen(true);
  }, [moves]);
  if (!film) return <section className="camera" aria-label="Camera lane" aria-busy="true" />;

  const scene = activeScene(film);
  const keys: CameraKey[] = [...scene.camera.keys].sort((a, b) => a.frame - b.frame);
  const key = keys.find((candidate) => candidate.frame === frame) ?? null;
  const pose = cameraPoseNow();
  const zoom = pose?.zoom ?? 1;
  const rotation = pose?.rotation ?? 0;
  const fieldW = film.field.w;
  const fieldH = film.field.h;
  const centreX = Math.min(fieldW, Math.max(0, pose?.x ?? fieldW / 2));
  const centreY = Math.min(fieldH, Math.max(0, pose?.y ?? fieldH / 2));
  const length = Math.max(1, scene.length);

  return (
    <section className="camera" aria-labelledby="camera-title">
      <header className="camera__head">
        <h2 id="camera-title">
          <button
            type="button"
            className="camera__toggle"
            data-testid="camera-toggle"
            aria-expanded={open}
            aria-controls="camera-body"
            onClick={() => setOpen((was) => !was)}
          >
            <span aria-hidden="true">{open ? "▾" : "▸"}</span> Camera
          </button>
        </h2>
        <p className="camera__sub">
          {keys.length <= 1
            ? "No camera move on this scene. Open the lane to pan, zoom or turn."
            : `${keys.length} keys on this scene.`}
        </p>
      </header>

      <div id="camera-body" className="camera__body" hidden={!open} data-reveal-by="camera-toggle">

      <div className="camera__lane-wrap">
        <div className="camera__lane" data-testid="camera-lane">
          <span
            className="camera__playhead"
            aria-hidden="true"
            style={{ left: `${((frame + 0.5) / length) * 100}%` }}
          />
          {keys.map((candidate) => (
            <span
              key={candidate.frame}
              aria-hidden="true"
              className={
                candidate.frame === frame ? "camera__key camera__key--current" : "camera__key"
              }
              style={{ left: `${((candidate.frame + 0.5) / length) * 100}%` }}
            />
          ))}
          <input
            className="camera__scrub"
            type="range"
            min={0}
            max={Math.max(0, length - 1)}
            step={1}
            value={Math.min(frame, Math.max(0, length - 1))}
            aria-label={`Camera lane playhead, frame ${frame + 1} of ${length}`}
            onChange={(event) => gotoFrame(Number(event.target.value))}
          />
        </div>
        <div className="camera__key-list" role="group" aria-label="Camera keys">
          {keys.map((candidate) => (
            <button
              key={candidate.frame}
              type="button"
              className="button button--small"
              aria-pressed={candidate.frame === frame}
              aria-label={`Go to camera key at frame ${candidate.frame + 1}, zoom ${Math.round(candidate.zoom * 100)} percent`}
              onClick={() => gotoFrame(candidate.frame)}
            >
              {candidate.frame + 1}
            </button>
          ))}
        </div>
      </div>

      <div className="camera__tools">
        <button type="button" className="button" data-testid="camera-key" onClick={keyCamera}>
          Key camera here
        </button>
        <button
          type="button"
          className="button"
          data-testid="camera-remove"
          disabled={!key}
          aria-label="Remove the camera key on this frame"
          onClick={removeCameraKey}
        >
          Remove key
        </button>
        <label className="inline-field">
          <span>Ease</span>
          <select
            value={key?.ease ?? "inOutSine"}
            disabled={!key}
            aria-label="How the camera travels into this key"
            onChange={(event) => setCameraEase(event.target.value as Ease)}
          >
            {EASES.map((ease) => (
              <option key={ease} value={ease}>
                {EASE_NAMES[ease]}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>Zoom</span>
          <input
            type="range"
            min={0.25}
            max={4}
            step={0.05}
            value={zoom}
            aria-label="Camera zoom on this frame"
            onChange={(event) => setCameraZoom(Number(event.target.value))}
          />
          <output>{Math.round(zoom * 100)}%</output>
        </label>
        <label className="inline-field">
          <span>Turn</span>
          <input
            type="range"
            min={-180}
            max={180}
            step={1}
            value={rotation}
            aria-label="Camera rotation on this frame"
            onChange={(event) => setCameraRotation(Number(event.target.value))}
          />
          <output>{Math.round(rotation)}°</output>
        </label>
        <label className="inline-field">
          <span>Centre across</span>
          <input
            type="range"
            min={0}
            max={fieldW}
            step={1}
            value={centreX}
            aria-label="Camera centre across"
            aria-describedby="camera-centre-hint"
            onChange={(event) => setCameraX(Number(event.target.value))}
          />
          <output>{Math.round(centreX)} px</output>
        </label>
        <label className="inline-field">
          <span>Centre down</span>
          <input
            type="range"
            min={0}
            max={fieldH}
            step={1}
            value={centreY}
            aria-label="Camera centre down"
            aria-describedby="camera-centre-hint"
            onChange={(event) => setCameraY(Number(event.target.value))}
          />
          <output>{Math.round(centreY)} px</output>
        </label>
      </div>
      <p className="camera__hint" id="camera-centre-hint">
        The camera centre is in field pixels; 0 is the left or top edge. Moving any camera control
        writes a key at the playhead, so the lane changes as you drag.
      </p>
      </div>
    </section>
  );
});
