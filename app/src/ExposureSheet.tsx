/**
 * The exposure sheet: one row per frame, one column per plane, and a cue column for dialogue and
 * sound.
 *
 * A drawing's number is written on the frame that exposes it; the frames it is held for show a
 * hold mark, not the number again. That is the paper habit the whole product is built on, and it
 * is why a hold, a slip and a renumber live here rather than in a layer list.
 */

import { memo, useState } from "react";
import { Fold } from "./Fold";
import { cueLetter, exposureRuns, holdCount, runAt, sheetRows } from "./sheet";
import {
  addCue,
  addPlane,
  deleteFrames,
  gotoFrame,
  holdFrames,
  lipSyncCue,
  movePlane,
  removeCue,
  removePlane,
  renumberDrawings,
  selectPlane,
  slipPlane,
  useStoreSelector,
} from "./store";
import type { CueKind, Film, Plane, Scene } from "./model";

function planeLetter(index: number): string {
  return String.fromCharCode(65 + (index % 26));
}

/**
 * A plane's name as a person needs to read it. A reference plane is a guide, not content: it
 * draws over the paper while you trace but every export leaves it out, so the sheet says so
 * wherever it names the column.
 */
function planeLabel(plane: Plane): string {
  return plane.kind === "reference"
    ? `${plane.name}, a reference plane of guides that never export`
    : plane.name;
}

/**
 * The rows are the expensive part of the sheet, and a pixel change does not touch them. The
 * film object is replaced only by a structural change, so an undo or a stroke leaves this memo
 * alone while the status and the canvas update.
 */
const SheetRows = memo(function SheetRows({
  scene,
  film,
  frame,
  lipPace,
}: {
  scene: Scene;
  film: Film;
  frame: number;
  lipPace: number;
}) {
  const rows = sheetRows(scene, film);
  return (
    <tbody>
      {rows.map((row) => {
        const current = row.frame === frame;
        return (
          <tr key={row.frame} className={current ? "sheet__row sheet__row--current" : "sheet__row"}>
            <th scope="row" className="sheet__frame-cell">
              <button
                type="button"
                className="sheet__frame"
                aria-current={current ? "true" : undefined}
                aria-label={`Go to frame ${row.frame + 1}`}
                onClick={() => gotoFrame(row.frame)}
              >
                {current ? <span aria-hidden="true">▶</span> : null}
                {row.frame + 1}
              </button>
            </th>
            <td className="sheet__cue-cell">
              {row.cues.map((cue) => (
                <span className="cue" key={cue.id}>
                  <span className="cue__letter" aria-hidden="true">
                    {cueLetter(cue.kind)}
                  </span>
                  <span
                    className="cue__text"
                    title={
                      cue.kind === "viseme" && cue.viseme
                        ? `Mouth shape: ${cue.viseme}`
                        : cue.text
                    }
                  >
                    {cue.text}
                  </span>
                  {cue.kind === "dialogue" ? (
                    <button
                      type="button"
                      className="cue__lip"
                      data-testid="lipsync"
                      aria-label={`Lip-sync this line: ${cue.text}`}
                      title="Lip-sync this line"
                      onClick={() => lipSyncCue(cue, lipPace)}
                    >
                      Lip-sync
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="cue__remove"
                    aria-label={`Remove cue: ${cue.text}`}
                    onClick={() => removeCue(cue.id)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </td>
            {row.cells.map((cell, index) => {
              const plane = scene.planes[index]!;
              const name = planeLabel(plane);
              const label =
                cell.drawing === null
                  ? `Frame ${row.frame + 1}, ${name}: empty`
                  : cell.held
                    ? `Frame ${row.frame + 1}, ${name}: ${cell.name} held from frame ${cell.runStart + 1}`
                    : `Frame ${row.frame + 1}, ${name}: drawing ${cell.name}`;
              return (
                <td key={plane.id} className="sheet__cell">
                  <button
                    type="button"
                    className={
                      cell.drawing === null
                        ? "sheet__drawing sheet__drawing--empty"
                        : cell.held
                          ? "sheet__drawing sheet__drawing--held"
                          : "sheet__drawing"
                    }
                    aria-label={label}
                    title={label}
                    onClick={() => {
                      selectPlane(plane.id);
                      gotoFrame(row.frame);
                    }}
                  >
                    {cell.drawing === null ? "·" : cell.held ? "‖" : cell.name}
                  </button>
                </td>
              );
            })}
          </tr>
        );
      })}
    </tbody>
  );
});

export const ExposureSheet = memo(function ExposureSheet() {
  const film = useStoreSelector((s) => s.film);
  const frame = useStoreSelector((s) => s.frame);
  const sceneId = useStoreSelector((s) => s.scene);
  const planeId = useStoreSelector((s) => s.plane);
  const [holdText, setHoldText] = useState("2");
  const [cueKind, setCueKind] = useState<CueKind>("dialogue");
  const [cueText, setCueText] = useState("");
  const [lipPace, setLipPace] = useState(2);

  if (!film) {
    return (
      <section className="sheet" aria-labelledby="sheet-title">
        <header className="panel__head">
          <h2 id="sheet-title">Exposure sheet</h2>
        </header>
        <p className="panel__empty">The sheet appears when the engine is ready.</p>
      </section>
    );
  }

  const scene = film.scenes.find((candidate) => candidate.id === sceneId) ?? film.scenes[0]!;
  const active = scene.planes.find((plane) => plane.id === planeId) ?? scene.planes[0]!;
  const activeIndex = scene.planes.findIndex((plane) => plane.id === active.id);
  const hasCues = scene.cues.length > 0;
  const requested = Number.parseInt(holdText, 10);
  // A negative is not a smaller hold: it is a request to delete frames, which lives on another
  // button. Say so rather than quietly turning it into one frame.
  const negative = Number.isFinite(requested) && requested < 0;
  const addCount = negative ? 0 : holdCount(holdText);
  const run = runAt(exposureRuns(active), frame);
  const runAfter = (run?.len ?? 0) + addCount;

  return (
    <section className="sheet" aria-labelledby="sheet-title">
      <header className="panel__head">
        <div>
          <h2 id="sheet-title">Exposure sheet</h2>
          <p className="panel__sub">
            {scene.name} · {scene.length} {scene.length === 1 ? "frame" : "frames"} · {active.name}
            {active.kind === "reference" ? " (guides: they do not export)" : ""}
          </p>
        </div>
      </header>

      <div className="sheet__scroll" tabIndex={0} role="region" aria-label="Exposure sheet, scrollable">
        <table className="sheet__table">
          <caption className="visually-hidden">
            Exposure sheet for {scene.name}: frames down the side, planes across, cues beside the
            frame numbers.
          </caption>
          <thead>
            <tr>
              <th scope="col" className="sheet__frame-head">
                Frame
              </th>
              <th scope="col" className="sheet__cue-head">
                Cue
              </th>
              {scene.planes.map((plane, index) => (
                <th scope="col" key={plane.id}>
                  <button
                    type="button"
                    className={
                      (plane.id === active.id
                        ? "sheet__plane sheet__plane--active"
                        : "sheet__plane") +
                      (plane.kind === "reference" ? " sheet__plane--reference" : "")
                    }
                    aria-pressed={plane.id === active.id}
                    aria-label={`Work on sheet column ${planeLetter(index)}, ${planeLabel(plane)}`}
                    onClick={() => selectPlane(plane.id)}
                  >
                    <span className="sheet__plane-letter" aria-hidden="true">
                      {planeLetter(index)}
                    </span>
                    {plane.name}
                    {plane.kind === "reference" ? (
                      <span
                        className="sheet__plane-tag"
                        aria-hidden="true"
                        title="A reference plane is a guide: it draws over the paper but never exports"
                      >
                        guides · no export
                      </span>
                    ) : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <SheetRows scene={scene} film={film} frame={frame} lipPace={lipPace} />
        </table>
      </div>

      <div className="sheet__tools" role="group" aria-label="Sheet timing">
        <label className="inline-field">
          <span>Add frames</span>
          <input
            type="number"
            min={1}
            max={10000}
            step={1}
            value={holdText}
            data-testid="hold-count"
            aria-label="Frames to add to this drawing's hold"
            onChange={(event) => setHoldText(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="button"
          data-testid="hold-apply"
          disabled={negative}
          onClick={() => holdFrames(addCount)}
        >
          {negative ? "Add frames" : `Add ${addCount} ${addCount === 1 ? "frame" : "frames"}`}
        </button>
        <button
          type="button"
          className="button"
          data-testid="hold-1"
          aria-label="Hold this drawing for one more frame"
          onClick={() => holdFrames(1)}
        >
          +1
        </button>
        <button
          type="button"
          className="button"
          data-testid="hold-2"
          aria-label="Hold this drawing for two more frames"
          onClick={() => holdFrames(2)}
        >
          +2
        </button>
        {negative ? (
          <span className="sheet__result sheet__result--error" role="alert" data-testid="hold-error">
            A hold cannot be negative. Use Delete frame to take frames away.
          </span>
        ) : (
          <span className="sheet__result" aria-live="polite">
            {run
              ? `Held for ${run.len}; adding ${addCount} makes it ${runAfter}`
              : `Adds ${addCount} blank ${addCount === 1 ? "frame" : "frames"}`}
          </span>
        )}
        <button
          type="button"
          className="button"
          aria-label="Slip the plane one frame earlier"
          onClick={() => slipPlane(-1)}
        >
          Slip back
        </button>
        <button
          type="button"
          className="button"
          aria-label="Slip the plane one frame later"
          onClick={() => slipPlane(1)}
        >
          Slip forward
        </button>
        <button
          type="button"
          className="button"
          aria-label="Delete this frame"
          data-testid="delete-frame"
          onClick={() => deleteFrames(1)}
        >
          Delete frame
        </button>
      </div>

      <Fold id="planes" title="Planes" note={`${scene.planes.length} on this scene`}>
      <div className="sheet__tools" role="group" aria-label="Planes">
        <button
          type="button"
          className="button"
          data-testid="add-plane"
          aria-label="Add a plane behind the current one"
          onClick={addPlane}
        >
          Add plane behind
        </button>
        <button
          type="button"
          className="button"
          data-testid="remove-plane"
          disabled={scene.planes.length <= 1}
          aria-label={`Remove plane ${active.name}`}
          onClick={removePlane}
        >
          Remove plane
        </button>
        <button
          type="button"
          className="button"
          disabled={activeIndex <= 0}
          aria-label={`Send ${active.name} back one place in the stack`}
          onClick={() => movePlane(-1)}
        >
          Send back
        </button>
        <button
          type="button"
          className="button"
          disabled={activeIndex < 0 || activeIndex >= scene.planes.length - 1}
          aria-label={`Bring ${active.name} forward one place in the stack`}
          onClick={() => movePlane(1)}
        >
          Bring forward
        </button>
        <button
          type="button"
          className="button"
          data-testid="renumber"
          aria-label={`Renumber the drawings on ${active.name}`}
          onClick={renumberDrawings}
        >
          Renumber
        </button>
      </div>
      </Fold>

      <Fold
        id="cues"
        title="Cues and lip-sync"
        note={hasCues ? `${scene.cues.length} on this scene` : "dialogue, sound, notes"}
        openWhen={hasCues}
      >
      <form
        className="cue-form"
        aria-label="Add a cue at the current frame"
        onSubmit={(event) => {
          event.preventDefault();
          if (addCue(cueKind, cueText)) setCueText("");
        }}
      >
        <div className="cue-form__row">
          <label className="inline-field">
            <span>Cue</span>
            <select
              value={cueKind}
              aria-label="Cue kind"
              onChange={(event) => setCueKind(event.target.value as CueKind)}
            >
              <option value="dialogue">Dialogue</option>
              <option value="sfx">Sound</option>
              <option value="music">Music</option>
              <option value="note">Note</option>
            </select>
          </label>
          <label className="inline-field inline-field--grow">
            <span>At the playhead, frame {frame + 1}</span>
            <input
              type="text"
              value={cueText}
              placeholder="A line, a sound, a note"
              aria-label="Cue text"
              onChange={(event) => setCueText(event.target.value)}
            />
          </label>
          <label className="inline-field">
            <span>Mouth pace</span>
            <select
              data-testid="lipsync-pace"
              aria-label="Frames per syllable for lip-sync"
              value={lipPace}
              onChange={(event) => setLipPace(Number(event.target.value))}
            >
              <option value="1">1 frame</option>
              <option value="2">2 frames</option>
              <option value="3">3 frames</option>
              <option value="4">4 frames</option>
            </select>
          </label>
          <button type="submit" className="button">
            Add cue
          </button>
        </div>
        {!hasCues ? (
          <p className="panel__empty">
            No dialogue or sound cues yet. Put the playhead on a frame and write one above.
          </p>
        ) : null}
        <p className="panel__note cue-form__note">
          A dialogue cue can be lip-synced: it becomes one mouth shape per sound, marked V on the
          sheet (rest, ah, ee, oh, oo, closed, teeth, tongue), with one frame between words. The
          mouths themselves are drawn by hand, on the frames the shapes land on.
        </p>
      </form>
      </Fold>

      <p className="sheet__foot">
        Column {planeLetter(activeIndex)} · {active.name}
        {active.kind === "reference" ? " (guides: they do not export)" : ""}. Select a column to
        time that plane.
      </p>
    </section>
  );
});
