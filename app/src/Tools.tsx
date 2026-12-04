/**
 * The tools beside the light table: what is in hand, and what to do with the sheet.
 */

import { useRef } from "react";
import type { Channel, Color } from "./model";
import {
  deleteFrames,
  duplicateSheet,
  exportFilm,
  holdFrames,
  importFile,
  newSheet,
  openProject,
  redo,
  saveProject,
  setBrushSize,
  setChannel,
  setColor,
  setExportScale,
  setTool,
  toggleOnion,
  togglePlay,
  undo,
  useStore,
  type Tool,
} from "./store";

const TOOLS: { id: Tool; label: string }[] = [
  { id: "pencil", label: "Pencil" },
  { id: "eraser", label: "Eraser" },
  { id: "fill", label: "Fill" },
];

const CHANNELS: { id: Channel; label: string }[] = [
  { id: "pencil", label: "Pencil" },
  { id: "ink", label: "Ink" },
  { id: "paint", label: "Paint" },
];

function hex(color: Color): string {
  const part = (value: number) => value.toString(16).padStart(2, "0");
  return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

export function Tools() {
  const state = useStore();
  const open = useRef<HTMLInputElement>(null);
  const brush = state.tool === "eraser" ? state.eraser : state.brush;

  return (
    <aside className="tools" aria-label="Tools">
      <section className="tools__group">
        <h2>In hand</h2>
        <div className="tools__row" role="radiogroup" aria-label="Tool">
          {TOOLS.map((tool) => (
            <button
              key={tool.id}
              type="button"
              role="radio"
              aria-checked={state.tool === tool.id}
              data-testid={`tool-${tool.id}`}
              className={state.tool === tool.id ? "button button--on" : "button"}
              onClick={() => setTool(tool.id)}
            >
              {tool.label}
            </button>
          ))}
        </div>
        <label className="tools__field">
          <span>Size</span>
          <input
            type="range"
            min={1}
            max={120}
            value={brush.size}
            data-testid="brush-size"
            onChange={(event) => setBrushSize(Number(event.target.value))}
          />
          <output>{Math.round(brush.size)}</output>
        </label>
        <label className="tools__field">
          <span>Colour</span>
          <input
            type="color"
            value={hex(state.color)}
            data-testid="colour"
            onChange={(event) => {
              const text = event.target.value;
              setColor({
                r: parseInt(text.slice(1, 3), 16),
                g: parseInt(text.slice(3, 5), 16),
                b: parseInt(text.slice(5, 7), 16),
                a: 255,
              });
            }}
          />
        </label>
        <div className="tools__row" role="radiogroup" aria-label="Channel">
          {CHANNELS.map((channel) => (
            <button
              key={channel.id}
              type="button"
              role="radio"
              aria-checked={state.channel === channel.id}
              data-testid={`channel-${channel.id}`}
              className={state.channel === channel.id ? "button button--on" : "button"}
              onClick={() => setChannel(channel.id)}
            >
              {channel.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={state.onion ? "button button--on" : "button"}
          data-testid="onion"
          aria-pressed={state.onion}
          onClick={toggleOnion}
        >
          Light table
        </button>
      </section>

      <section className="tools__group">
        <h2>Sheet</h2>
        <div className="tools__row">
          <button type="button" className="button" data-testid="new-sheet" onClick={newSheet}>
            New sheet
          </button>
          <button
            type="button"
            className="button"
            data-testid="duplicate-sheet"
            onClick={duplicateSheet}
          >
            Duplicate
          </button>
        </div>
        <div className="tools__row">
          <button type="button" className="button" data-testid="hold-1" onClick={() => holdFrames(1)}>
            Hold 1
          </button>
          <button
            type="button"
            className="button"
            data-testid="hold-2"
            onClick={() => holdFrames(2)}
          >
            Hold 2
          </button>
          <button
            type="button"
            className="button"
            data-testid="delete-frame"
            onClick={() => deleteFrames(1)}
          >
            Delete
          </button>
        </div>
        <div className="tools__row">
          <button
            type="button"
            className="button"
            data-testid="play"
            aria-pressed={state.playing}
            onClick={togglePlay}
          >
            {state.playing ? "Stop" : "Play"}
          </button>
          <button
            type="button"
            className="button"
            data-testid="undo"
            disabled={!state.canUndo}
            title={state.undoLabel ?? "Nothing to undo"}
            onClick={undo}
          >
            Undo
          </button>
          <button
            type="button"
            className="button"
            data-testid="redo"
            disabled={!state.canRedo}
            title={state.redoLabel ?? "Nothing to redo"}
            onClick={redo}
          >
            Redo
          </button>
        </div>
      </section>

      <section className="tools__group">
        <h2>Film</h2>
        <div className="tools__row">
          <button type="button" className="button" data-testid="save" onClick={saveProject}>
            Save
          </button>
          <button type="button" className="button" data-testid="open" onClick={() => open.current?.click()}>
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
          <button type="button" className="button" data-testid="export-gif" onClick={() => exportFilm("gif")}>
            Export GIF
          </button>
          <button
            type="button"
            className="button"
            data-testid="export-sprites"
            onClick={() => exportFilm("spriteSheet")}
          >
            Sprite sheet
          </button>
        </div>
        <label className="tools__field">
          <span>Size</span>
          <select
            data-testid="export-size"
            value={String(state.exportScale)}
            onChange={(event) => setExportScale(Number(event.target.value))}
          >
            <option value="1">Field size</option>
            <option value="0.5">Half</option>
            <option value="0.25">Quarter</option>
          </select>
        </label>
        <div className="tools__row">
          <button
            type="button"
            className="button"
            data-testid="import-image"
            onClick={() => {
              const input = document.createElement("input");
              input.type = "file";
              input.accept = "image/png";
              input.onchange = async () => {
                const file = input.files?.[0];
                if (!file) return;
                importFile(new Uint8Array(await file.arrayBuffer()), "image", file.name);
              };
              input.click();
            }}
          >
            Import PNG
          </button>
        </div>
        {state.entitlements ? (
          <p className="tools__tier" data-testid="tier">
            {state.entitlements.tier === "free"
              ? `Free: exports up to ${state.entitlements.maxExportHeight} lines, with a mark`
              : `${state.entitlements.tier}: exports up to ${state.entitlements.maxExportHeight} lines`}
          </p>
        ) : null}
      </section>
    </aside>
  );
}
