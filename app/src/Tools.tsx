/**
 * The tools rail: what is in hand, the sheet actions, the film's files and the panels that make
 * the studio a studio.
 */

import { memo, useRef } from "react";
import { BrushPanel } from "./BrushPanel";
import { LicencePanel } from "./LicencePanel";
import { LightTablePanel } from "./LightTablePanel";
import { PalettePanel } from "./PalettePanel";
import { SoundPanel } from "./SoundPanel";
import { capFor } from "./shortcuts";
import {
  addReferencePlane,
  duplicateSheet,
  importFile,
  importVideoFile,
  newSheet,
  openProject,
  redo,
  saveProject,
  setChannel,
  setTool,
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

export const Tools = memo(function Tools() {
  const selectedTool = useStoreSelector((s) => s.tool);
  const selectedChannel = useStoreSelector((s) => s.channel);
  const playing = useStoreSelector((s) => s.playing);
  const canUndo = useStoreSelector((s) => s.canUndo);
  const canRedo = useStoreSelector((s) => s.canRedo);
  const undoLabel = useStoreSelector((s) => s.undoLabel);
  const redoLabel = useStoreSelector((s) => s.redoLabel);
  const videoImporting = useStoreSelector((s) => s.videoImporting);
  const open = useRef<HTMLInputElement>(null);
  const sequence = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLInputElement>(null);

  return (
    <aside className="tools" aria-label="Tools">
      <section className="panel" aria-labelledby="hand-title">
        <header className="panel__head">
          <h2 id="hand-title">In hand</h2>
        </header>
        <div className="tools__row tools__row--stack" role="radiogroup" aria-label="Tool">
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

      <section className="panel" aria-labelledby="sheet-actions-title">
        <header className="panel__head">
          <h2 id="sheet-actions-title">Sheet</h2>
        </header>
        <div className="tools__row">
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
        </div>
        <div className="tools__row">
          <button
            type="button"
            className="button"
            data-testid="play"
            aria-pressed={playing}
            onClick={togglePlay}
          >
            {playing ? "Stop" : "Play"} <kbd>{capFor("play")}</kbd>
          </button>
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
      </section>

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

      <SoundPanel />

      <LicencePanel />
    </aside>
  );
});
