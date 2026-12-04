/**
 * The studio: the light table in the middle with its transport under it, the tabbed rail on the
 * left, the exposure sheet on the right, the scene list and the film strip along the bottom.
 * The header is one row: the film's name and state, then Templates, Keyboard, Export and Publish.
 *
 * Keys are handled here, from the same shortcut table the keyboard dialog renders.
 */

import { memo, useEffect, useRef, useState } from "react";
import { CameraLane } from "./CameraLane";
import {
  CaptionsDownload as CaptionsDownloadInner,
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
import { DrawTools, FilmTools, Rail, SoundTools, Transport } from "./Tools";
import { libraryTemplates, readLibraryBytes } from "./library";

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
const CaptionsToggle = memo(CaptionsToggleInner);
const CaptionsDownload = memo(CaptionsDownloadInner);
const TemplatesDialog = memo(
  TemplatesDialogInner,
  (before, after) => before.open === after.open && before.wanted === after.wanted,
);
import { isTypingTarget, shortcutFor } from "./shortcuts";
import {
  autosaveNow,
  cancelExport,
  duplicateSheet,
  getState,
  holdFrames,
  init,
  newSheet,
  openProject,
  redo,
  setChannel,
  commitFilmTitle,
  dismissError,
  dismissNotice,
  setFilmTitle,
  setFps,
  setTool,
  stepDrawings,
  stepFrames,
  toggleOnion,
  togglePlay,
  undo,
  useStore,
  useStoreSelector,
  type State,
} from "./store";

declare global {
  interface Window {
    /** A read-only view of the application state, for automated journeys to assert on. */
    __pegbar?: { state: () => State };
  }
}

/**
 * The export's progress, where the Export menu was a moment ago: over the desk, not in the
 * header's row, so it neither moves the paper nor sits under another button.
 */
function ExportProgress() {
  const exporting = useStoreSelector((s) => s.exporting);
  const progress = useStoreSelector((s) => s.exportProgress);
  if (!exporting) return null;
  return (
    <div className="export-bar export-menu__progress" role="status" data-testid="export-progress">
      {progress ? (
        <div
          className="export-bar__meter"
          role="progressbar"
          aria-label="Export progress"
          aria-valuemin={0}
          aria-valuemax={Math.max(1, progress.total)}
          aria-valuenow={progress.done}
        >
          <span
            className="export-bar__fill"
            style={{ width: `${Math.round((100 * progress.done) / Math.max(1, progress.total))}%` }}
          />
        </div>
      ) : (
        <span className="export-bar__pulse" aria-hidden="true" />
      )}
      <span>
        {progress
          ? progress.phase === "sound"
            ? "Mixing the sound…"
            : `Encoding frame ${progress.done} of ${progress.total}…`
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
  );
}

/**
 * Export, behind one button. The panel stays mounted while it is closed so the format and size a
 * person chose are still there the next time; `data-reveal-by` names the button that opens it.
 * It closes on Escape, on a press anywhere outside it, and when an export starts.
 */
function ExportMenu() {
  const [open, setOpen] = useState(false);
  const exporting = useStoreSelector((s) => s.exporting);
  const film = useStoreSelector((s) => s.film);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (exporting) setOpen(false);
  }, [exporting]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (root.current && event.target instanceof Node && !root.current.contains(event.target)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="export-menu" ref={root}>
      <button
        type="button"
        className="button button--on"
        data-testid="export-menu"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls="export-panel"
        disabled={!film}
        onClick={() => setOpen((was) => !was)}
      >
        Export <span aria-hidden="true">▾</span>
      </button>
      <div
        id="export-panel"
        className="export-menu__panel"
        role="group"
        aria-label="Export the film"
        hidden={!open}
        data-reveal-by="export-menu"
      >
        <ExportBar />
        <div className="export-menu__extras">
          <CaptionsDownload />
          <span className="export-menu__note">The dialogue cues as a WebVTT file.</span>
        </div>
      </div>
      <ExportProgress />
    </div>
  );
}

/** The template named in `?template=<id>`, read once and then taken out of the address. */
function templateFromAddress(): string | null {
  const url = new URL(window.location.href);
  const id = url.searchParams.get("template");
  if (id === null) return null;
  url.searchParams.delete("template");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  return /^[a-z0-9-]{1,64}$/.test(id) ? id : null;
}

export function App() {
  const state = useStore();
  const [keysOpen, setKeysOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [templateWanted, setTemplateWanted] = useState<string | null>(null);
  const linked = useRef(false);

  // A link from the product site can name a template. On a fresh studio it opens straight away;
  // where there is already work on the table the dialog opens with it chosen, so nothing is
  // replaced without a person saying so.
  useEffect(() => {
    if (!state.ready || linked.current) return;
    linked.current = true;
    const id = templateFromAddress();
    if (id === null) return;
    const current = getState();
    const untouched = current.firstRun && !current.canUndo;
    if (!untouched) {
      setTemplateWanted(id);
      setTemplatesOpen(true);
      return;
    }
    void libraryTemplates()
      .then((list) => {
        const entry = list.find((candidate) => candidate.id === id);
        if (!entry) return;
        return readLibraryBytes(entry).then((bytes) => openProject(bytes));
      })
      .catch(() => {
        setTemplateWanted(id);
        setTemplatesOpen(true);
      });
  }, [state.ready]);

  // A button pressed with the pointer keeps the focus, and Space then presses it again instead of
  // playing the film. Give the focus back to the page after a pointer click; a button reached
  // with Tab keeps it, so the keyboard still works the way it should.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.detail === 0) return;
      const target = event.target instanceof Element ? event.target.closest("button") : null;
      if (!target || target.closest("dialog")) return;
      if (document.activeElement === target) target.blur();
    };
    window.addEventListener("click", onClick);
    return () => window.removeEventListener("click", onClick);
  }, []);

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
        </div>
        <div className="studio__actions">
          <button
            type="button"
            className="button"
            data-testid="templates-open"
            onClick={() => setTemplatesOpen(true)}
          >
            Templates
          </button>
          <button type="button" className="button" onClick={() => setKeysOpen(true)}>
            Keyboard <kbd>?</kbd>
          </button>
          <ExportMenu />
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

      {/* One banner at a time: an error is the more urgent, and the notice waits behind it. */}
      {state.notice && !state.error ? (
        <div className="studio__error studio__error--notice" data-testid="notice" role="alert">
          <span>{state.notice}</span>
          <button type="button" className="button button--small" onClick={dismissNotice}>
            Dismiss
          </button>
        </div>
      ) : null}

      <main className="studio__body">
        <div className="studio__tools">
          <Rail
            draw={<DrawTools />}
            film={<FilmTools onOpenTemplates={() => setTemplatesOpen(true)} />}
            sound={<SoundTools />}
            library={<LibraryPanel onOpenTemplates={() => setTemplatesOpen(true)} />}
          />
        </div>
        <section className="stage" aria-label="Light table and camera">
          {state.firstRun && state.ready ? (
            <FirstRun
              onShowKeys={() => setKeysOpen(true)}
              onOpenTemplates={() => setTemplatesOpen(true)}
            />
          ) : null}
          <div className="stage__table">
            <LightTable />
          </div>
          <div className="stage__controls">
            <Transport />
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
      <TemplatesDialog
        open={templatesOpen}
        wanted={templateWanted}
        onClose={() => {
          setTemplatesOpen(false);
          setTemplateWanted(null);
        }}
      />
    </div>
  );
}
