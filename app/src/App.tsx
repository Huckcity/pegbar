/**
 * The studio: the light table in the middle, the tools on the left, the exposure sheet on the
 * right, the scene list and the film strip along the bottom.
 *
 * Keys are handled here, from the same shortcut table the keyboard dialog renders.
 */

import { memo, useEffect, useState } from "react";
import { CameraLane } from "./CameraLane";
import {
  CaptionsDownload as CaptionsDownloadInner,
  CaptionsOverlay as CaptionsOverlayInner,
  CaptionsToggle as CaptionsToggleInner,
} from "./CaptionsOverlay";
import { ExportBar } from "./ExportBar";
import { ExposureSheet } from "./ExposureSheet";
import { FirstRun } from "./FirstRun";
import { LightTable } from "./LightTable";
import { LibraryPanel as LibraryPanelInner } from "./LibraryPanel";
import { PublishPanel as PublishPanelInner } from "./PublishPanel";
import { SceneList } from "./SceneList";
import { SheetStrip } from "./SheetStrip";
import { Shortcuts } from "./Shortcuts";
import { TemplatesDialog as TemplatesDialogInner } from "./TemplatesDialog";
import { Tools } from "./Tools";

// The studio re-renders its whole tree on every state change, and adding a sheet is a state
// change. These panels read what they show from the store and re-render themselves when that
// changes, so they are memoised here: without it, New sheet repaints sixteen brushes, six
// palettes and a live brush preview before the status line changes, and the feel budget for it
// slips from 54 ms to 188 ms.
//
// The two callbacks are deliberately left out of the comparisons: each one only calls a state
// setter, which React keeps stable, so a new arrow function on every render says nothing about
// whether the panel needs to repaint.
const LibraryPanel = memo(LibraryPanelInner, () => true);
const PublishPanel = memo(PublishPanelInner);
const CaptionsOverlay = memo(CaptionsOverlayInner);
const CaptionsToggle = memo(CaptionsToggleInner);
const CaptionsDownload = memo(CaptionsDownloadInner);
const TemplatesDialog = memo(TemplatesDialogInner, (before, after) => before.open === after.open);
import { isTypingTarget, shortcutFor } from "./shortcuts";
import {
  autosaveNow,
  cancelExport,
  duplicateSheet,
  getState,
  holdFrames,
  init,
  newSheet,
  redo,
  setChannel,
  commitFilmTitle,
  dismissError,
  setFilmTitle,
  setFps,
  setTool,
  stepDrawings,
  stepFrames,
  toggleOnion,
  togglePlay,
  undo,
  useStore,
  type State,
} from "./store";

declare global {
  interface Window {
    /** A read-only view of the application state, for automated journeys to assert on. */
    __pegbar?: { state: () => State };
  }
}

export function App() {
  const state = useStore();
  const [keysOpen, setKeysOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);

  useEffect(() => {
    window.__pegbar = { state: getState };
    void init();
  }, []);

  useEffect(() => {
    if (!state.ready) return;
    const handle = window.setInterval(autosaveNow, 30_000);
    return () => window.clearInterval(handle);
  }, [state.ready]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      // A modal owns the keyboard while it is open (Escape closes it in the dialog itself).
      if (document.querySelector("dialog[open]")) return;
      if (isTypingTarget(event.target)) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement &&
        (event.key === " " || event.key.startsWith("Arrow"))
      ) {
        return;
      }
      if (target instanceof HTMLButtonElement && (event.key === " " || event.key === "Enter")) {
        return;
      }
      const action = shortcutFor(event);
      if (!action) return;
      event.preventDefault();
      switch (action) {
        case "play":
          togglePlay();
          break;
        case "prevFrame":
          stepFrames(-1);
          break;
        case "nextFrame":
          stepFrames(1);
          break;
        case "prevDrawing":
          stepDrawings(-1);
          break;
        case "nextDrawing":
          stepDrawings(1);
          break;
        case "undo":
          undo();
          break;
        case "redo":
          redo();
          break;
        case "newSheet":
          newSheet();
          break;
        case "duplicateSheet":
          duplicateSheet();
          break;
        case "hold":
          holdFrames(1);
          break;
        case "pencil":
          setTool("pencil");
          break;
        case "eraser":
          setTool("eraser");
          break;
        case "fill":
          setTool("fill");
          break;
        case "channelPencil":
          setChannel("pencil");
          break;
        case "channelInk":
          setChannel("ink");
          break;
        case "channelPaint":
          setChannel("paint");
          break;
        case "lightTable":
          toggleOnion();
          break;
        case "shortcuts":
          setKeysOpen((open) => !open);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const scene = state.film
    ? (state.film.scenes.find((candidate) => candidate.id === state.scene) ??
      state.film.scenes[0])
    : null;
  const autosave = state.sessionCleared
    ? "Saved to file"
    : !state.ready
      ? "Autosave ready"
      : state.autosave === "writing"
        ? "Saving…"
        : state.autosave === "error"
          ? "Autosave off"
          : state.autosaveAt !== null
            ? `Autosaved ${new Date(state.autosaveAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })}`
            : "Autosave ready";

  return (
    <div className="studio">
      <a className="skip-link" href="#light-table">
        Skip to the light table
      </a>

      <header className="studio__head">
        <div className="wordmark">
          <span className="wordmark__pegs" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <h1>Pegbar</h1>
          <p className="studio__tagline">Draw on paper. Time it on the sheet.</p>
        </div>
        <div className="studio__meta">
          {state.film ? (
            <input
              className="studio__title"
              type="text"
              value={state.title}
              aria-label="Film title"
              data-testid="film-title"
              spellCheck={false}
              onChange={(event) => setFilmTitle(event.target.value)}
              onBlur={commitFilmTitle}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
                if (event.key === "Escape") {
                  setFilmTitle(state.film?.meta.title ?? "Untitled film");
                  event.currentTarget.blur();
                }
              }}
            />
          ) : null}
          {scene ? (
            <span className="studio__film">
              {scene.name} · {scene.length} {scene.length === 1 ? "frame" : "frames"}
            </span>
          ) : null}
          {state.recovered > 0 ? (
            <span className="studio__recovered">
              {state.recovered} {state.recovered === 1 ? "step" : "steps"} recovered
            </span>
          ) : null}
          <p className={`save-chip save-chip--${state.autosave}`} title="Written to this browser after every step">
            {autosave}
          </p>
          <p className="studio__status" data-testid="status" role="status" aria-live="polite">
            {state.status}
          </p>
          <button type="button" className="button" onClick={() => setKeysOpen(true)}>
            Keyboard <kbd>?</kbd>
          </button>
          {state.exporting ? (
            <div className="export-bar" role="status" data-testid="export-progress">
              {state.exportProgress ? (
                <div
                  className="export-bar__meter"
                  role="progressbar"
                  aria-label="Export progress"
                  aria-valuemin={0}
                  aria-valuemax={Math.max(1, state.exportProgress.total)}
                  aria-valuenow={state.exportProgress.done}
                >
                  <span
                    className="export-bar__fill"
                    style={{
                      width: `${Math.round(
                        (100 * state.exportProgress.done) /
                          Math.max(1, state.exportProgress.total),
                      )}%`,
                    }}
                  />
                </div>
              ) : (
                <span className="export-bar__pulse" aria-hidden="true" />
              )}
              <span>
                {state.exportProgress
                  ? state.exportProgress.phase === "sound"
                    ? "Mixing the sound…"
                    : `Encoding frame ${state.exportProgress.done} of ${state.exportProgress.total}…`
                  : "Exporting the film… the studio still works."}
              </span>
              <button
                type="button"
                className="button button--small"
                data-testid="export-cancel"
                onClick={cancelExport}
              >
                Cancel
              </button>
            </div>
          ) : null}
        </div>
        <ExportBar />
        <div className="studio__share">
          <CaptionsDownload />
          <PublishPanel />
        </div>
      </header>

      {state.error ? (
        <div className="studio__error" data-testid="error" role="alert">
          <span>{state.error}</span>
          {state.errorFatal ? (
            <button
              type="button"
              className="button button--small"
              onClick={() => window.location.reload()}
            >
              Reload the studio
            </button>
          ) : (
            <button type="button" className="button button--small" onClick={dismissError}>
              Dismiss
            </button>
          )}
        </div>
      ) : null}

      <main className="studio__body">
        <div className="studio__tools">
          <Tools />
          <LibraryPanel onOpenTemplates={() => setTemplatesOpen(true)} />
        </div>
        <section className="stage" aria-label="Light table and camera">
          {state.firstRun && state.ready ? <FirstRun onShowKeys={() => setKeysOpen(true)} /> : null}
          <div className="stage__table">
            <LightTable />
            <CaptionsOverlay />
            <CaptionsToggle />
          </div>
          <CameraLane />
        </section>
        <ExposureSheet />
      </main>

      <footer className="studio__foot">
        <SceneList />
        <section className="strip-wrap" aria-labelledby="strip-title">
          <header className="strip-head">
            <h2 id="strip-title">Film strip</h2>
            <p>
              {scene ? `${scene.planes.length} ${scene.planes.length === 1 ? "plane" : "planes"}` : ""}
              {" · "}click a frame to flip to it
            </p>
            <label className="fps">
              <span className="visually-hidden">Frame rate</span>
              <select
                aria-label="Frame rate"
                value={state.fps}
                onChange={(event) => setFps(Number(event.target.value))}
              >
                {[12, 24, 25, 30].map((rate) => (
                  <option key={rate} value={rate}>
                    {rate} fps
                  </option>
                ))}
                {[12, 24, 25, 30].includes(state.fps) ? null : (
                  <option value={state.fps}>{state.fps} fps</option>
                )}
              </select>
              <span className="fps__time">
                {state.fps} fps · {((scene?.length ?? 0) / state.fps).toFixed(1)} s
              </span>
            </label>
          </header>
          <SheetStrip />
        </section>
      </footer>

      <Shortcuts open={keysOpen} onClose={() => setKeysOpen(false)} />
      <TemplatesDialog open={templatesOpen} onClose={() => setTemplatesOpen(false)} />
    </div>
  );
}
