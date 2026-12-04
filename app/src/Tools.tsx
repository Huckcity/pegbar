/**
 * The tools rail and the transport.
 *
 * The rail is tabbed so that what is in hand while drawing fits on one screen: Draw (tool, brush,
 * channel, colour, light table), Film (files, imports, licence), Sound and Library. A closed tab
 * stays mounted and hidden, so its state survives a visit to another tab; `data-reveal-by` names
 * the control that opens it, which is how the journeys find their way to a hidden control.
 *
 * The transport sits under the paper: stepping, playing and the sheet actions belong beside the
 * drawing, not in a column to its left.
 */

import { memo, useRef, useState, type ReactNode } from "react";
import { BrushPanel } from "./BrushPanel";
import { LicencePanel } from "./LicencePanel";
import { LightTablePanel } from "./LightTablePanel";
import { PalettePanel } from "./PalettePanel";
import { SoundPanel } from "./SoundPanel";
import { capFor } from "./shortcuts";
import {
  addReferencePlane,
  duplicateSheet,
  holdFrames,
  importFile,
  importVideoFile,
  newSheet,
  openProject,
  redo,
  saveProject,
  setChannel,
  setTool,
  stepFrames,
  togglePlay,
  undo,
  useStoreSelector,
  type Tool,
} from "./store";

const TOOLS: { id: Tool; label: string; action: "pencil" | "eraser" | "fill" }[] = [
  { id: "pencil", label: "Pencil", action: "pencil" },
  { id: "eraser", label: "Eraser", action: "eraser" },
  { id: "fill", label: "Fill", action: "fill" },
];

async function bytesOf(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

export type RailTab = "draw" | "film" | "sound" | "library";

const TABS: { id: RailTab; label: string }[] = [
  { id: "draw", label: "Draw" },
  { id: "film", label: "Film" },
  { id: "sound", label: "Sound" },
  { id: "library", label: "Library" },
];

/** The tabbed rail. Each tab's content is passed in so the studio decides what lives where. */
export function Rail({
  draw,
  film,
  sound,
  library,
}: {
  draw: ReactNode;
  film: ReactNode;
  sound: ReactNode;
  library: ReactNode;
}) {
  const [tab, setTab] = useState<RailTab>("draw");
  const panels: Record<RailTab, ReactNode> = { draw, film, sound, library };
  return (
    <div className="rail">
      <div className="rail__tabs" role="tablist" aria-label="Studio panels">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`rail-tab-${entry.id}`}
            aria-selected={tab === entry.id}
            aria-controls={`rail-panel-${entry.id}`}
            data-testid={`tab-${entry.id}`}
            className={tab === entry.id ? "rail__tab rail__tab--on" : "rail__tab"}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      {TABS.map((entry) => (
        <div
          key={entry.id}
          role="tabpanel"
          id={`rail-panel-${entry.id}`}
          aria-labelledby={`rail-tab-${entry.id}`}
          className="rail__panel"
          hidden={tab !== entry.id}
          data-reveal-by={`tab-${entry.id}`}
        >
          {panels[entry.id]}
        </div>
      ))}
    </div>
  );
}

/** What is in hand: the tool, its brush, the channel, the colour and the light table. */
export const DrawTools = memo(function DrawTools() {
  const selectedTool = useStoreSelector((s) => s.tool);
  const selectedChannel = useStoreSelector((s) => s.channel);

  return (
    <aside className="tools" aria-label="Drawing tools">
      <section className="panel" aria-labelledby="hand-title">
        <header className="panel__head">
          <h2 id="hand-title">In hand</h2>
        </header>
        <div className="tools__row tools__row--three" role="radiogroup" aria-label="Tool">
          {TOOLS.map((tool) => (
            <button
              key={tool.id}
              type="button"
              role="radio"
              aria-checked={selectedTool === tool.id}
              data-testid={`tool-${tool.id}`}
              className={selectedTool === tool.id ? "button button--on" : "button"}
              onClick={() => setTool(tool.id)}
            >
              {tool.label} <kbd>{capFor(tool.action)}</kbd>
            </button>
          ))}
        </div>
      </section>

      <BrushPanel />

      <section className="panel" aria-labelledby="channel-title">
        <header className="panel__head">
          <h2 id="channel-title">Channel</h2>
          <span className="panel__hint">1 · 2 · 3</span>
        </header>
        <div className="tools__row" role="radiogroup" aria-label="Channel">
          {(["pencil", "ink", "paint"] as const).map((channel, index) => (
            <button
              key={channel}
              type="button"
              role="radio"
              aria-checked={selectedChannel === channel}
              data-testid={`channel-${channel}`}
              className={selectedChannel === channel ? "button button--on" : "button"}
              onClick={() => setChannel(channel)}
            >
              {channel[0]!.toUpperCase() + channel.slice(1)} <kbd>{index + 1}</kbd>
            </button>
          ))}
        </div>
        <p className="panel__note">
          Pencil is the drawing, ink the cleaned line, paint the colour underneath.
        </p>
      </section>

      <PalettePanel />
      <LightTablePanel />
    </aside>
  );
});

/** The film's files: save and open, the imports, and the licence. */
export const FilmTools = memo(function FilmTools({ onOpenTemplates }: { onOpenTemplates: () => void }) {
  const videoImporting = useStoreSelector((s) => s.videoImporting);
  const open = useRef<HTMLInputElement>(null);
  const sequence = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLInputElement>(null);

  return (
    <aside className="tools" aria-label="Film files">
      <section className="panel" aria-labelledby="film-title">
        <header className="panel__head">
          <h2 id="film-title">Film</h2>
        </header>
        <div className="tools__row">
          <button type="button" className="button" data-testid="save" onClick={() => void saveProject()}>
            Save .pegbar
          </button>
          <button
            type="button"
            className="button"
            data-testid="open"
            onClick={() => open.current?.click()}
          >
            Open
          </button>
          <input
            ref={open}
            type="file"
            accept=".pegbar,application/octet-stream"
            data-testid="open-input"
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              openProject(new Uint8Array(await file.arrayBuffer()));
              event.target.value = "";
            }}
          />
        </div>

        <div className="tools__row">
          <button
            type="button"
            className="button"
            data-testid="import-image"
            onClick={() => {
              const input = document.createElement("input");
              input.type = "file";
              input.accept = "image/png,.psd,.ora,image/vnd.adobe.photoshop,image/openraster";
              input.onchange = async () => {
                const file = input.files?.[0];
                if (!file) return;
                importFile(await bytesOf(file), "auto", file.name);
              };
              input.click();
            }}
          >
            Import image
          </button>
          <button type="button" className="button" onClick={() => sequence.current?.click()}>
            Import sequence
          </button>
          <input
            ref={sequence}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            data-testid="import-sequence"
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              importFile(await bytesOf(file), "pngSequence", file.name);
              event.target.value = "";
            }}
          />
        </div>
        <div className="tools__row">
          <button
            type="button"
            className="button"
            disabled={videoImporting}
            onClick={() => video.current?.click()}
          >
            {videoImporting ? "Reading video…" : "Import video"}
          </button>
          <input
            ref={video}
            type="file"
            accept="video/webm,video/mp4,video/ogg,.webm,.mp4,.mov,.ogv"
            data-testid="import-video"
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              event.target.value = "";
              await importVideoFile(file);
            }}
          />
          <button
            type="button"
            className="button"
            data-testid="add-reference-plane"
            onClick={addReferencePlane}
          >
            Reference plane
          </button>
        </div>
        <p className="panel__note">
          Import a PNG, a layered PSD or an OpenRaster; a Pegbar PSD or ORA comes back with its
          planes. Import a video to trace over it: its frames go on a reference plane that draws
          under the working plane and stays out of exports. A PNG sequence is a .zip of frames,
          each held for two frames.
        </p>
      </section>

      <section className="panel" aria-labelledby="film-new-title">
        <header className="panel__head">
          <h2 id="film-new-title">New film</h2>
        </header>
        <button type="button" className="button button--wide" onClick={onOpenTemplates}>
          Start from a template
        </button>
        <p className="panel__note">
          A logo sting, a card, a comic, a walk cycle and more. A template replaces the film on
          the table, so save first.
        </p>
      </section>

      <LicencePanel />
    </aside>
  );
});

/** Sound has a tab of its own: tracks, clips, recording and levels. */
export const SoundTools = memo(function SoundTools() {
  return (
    <aside className="tools" aria-label="Sound">
      <SoundPanel />
    </aside>
  );
});

/**
 * The transport, under the paper: step, play, the sheet actions and undo. Every button here has a
 * key, and the key is on the button.
 */
export const Transport = memo(function Transport() {
  const playing = useStoreSelector((s) => s.playing);
  const canUndo = useStoreSelector((s) => s.canUndo);
  const canRedo = useStoreSelector((s) => s.canRedo);
  const undoLabel = useStoreSelector((s) => s.undoLabel);
  const redoLabel = useStoreSelector((s) => s.redoLabel);

  return (
    <div className="transport" role="toolbar" aria-label="Transport and sheet actions">
      <div className="transport__group">
        <button
          type="button"
          className="button transport__step"
          data-testid="prev-frame"
          aria-label="Previous frame"
          title={`Previous frame (${capFor("prevFrame")})`}
          onClick={() => stepFrames(-1)}
        >
          <span aria-hidden="true">◀</span>
        </button>
        <button
          type="button"
          className={playing ? "button button--on transport__play" : "button transport__play"}
          data-testid="play"
          aria-pressed={playing}
          onClick={togglePlay}
        >
          {playing ? "Stop" : "Play"} <kbd>{capFor("play")}</kbd>
        </button>
        <button
          type="button"
          className="button transport__step"
          data-testid="next-frame"
          aria-label="Next frame"
          title={`Next frame (${capFor("nextFrame")})`}
          onClick={() => stepFrames(1)}
        >
          <span aria-hidden="true">▶</span>
        </button>
      </div>
      <div className="transport__group">
        <button type="button" className="button" data-testid="new-sheet" onClick={newSheet}>
          New sheet <kbd>{capFor("newSheet")}</kbd>
        </button>
        <button
          type="button"
          className="button"
          data-testid="duplicate-sheet"
          onClick={duplicateSheet}
        >
          Duplicate <kbd>{capFor("duplicateSheet")}</kbd>
        </button>
        <button
          type="button"
          className="button"
          data-testid="hold-one"
          title="Hold this drawing for one more frame"
          onClick={() => holdFrames(1)}
        >
          Hold <kbd>{capFor("hold")}</kbd>
        </button>
      </div>
      <div className="transport__group">
        <button
          type="button"
          className="button"
          data-testid="undo"
          disabled={!canUndo}
          title={undoLabel ?? "Nothing to undo"}
          onClick={undo}
        >
          Undo <kbd>{capFor("undo")}</kbd>
        </button>
        <button
          type="button"
          className="button"
          data-testid="redo"
          disabled={!canRedo}
          title={redoLabel ?? "Nothing to redo"}
          onClick={redo}
        >
          Redo <kbd>{capFor("redo")}</kbd>
        </button>
      </div>
    </div>
  );
});
