/**
 * The brush editor: the brush in hand's parameters, a live picture of what they do, and a name
 * to keep them under.
 *
 * Every control is a range, so the parameters can be set from a keyboard, a pen that only taps
 * or a journey that writes the value and dispatches an input event. The preview is drawn in the
 * page rather than the engine: it is a picture of the brush's shape and pressure, not a mark on
 * the film, and changing it never touches the document.
 */

import { useEffect, useRef, useState } from "react";
import { saveOwnBrush, type SavedBrush } from "./library";
import type { Brush, Color } from "./model";
import { setBrush, useStoreSelector } from "./store";

type NumericBrushKey = {
  [Key in keyof Brush]: Brush[Key] extends number ? Key : never;
}[keyof Brush];

interface BrushParam {
  key: NumericBrushKey;
  label: string;
  min: number;
  max: number;
  step: number;
  /** A slider value divided by this is the brush value; opacity is stored from 0 to 1. */
  scale: number;
  unit: string;
}

const PARAMS: BrushParam[] = [
  { key: "size", label: "Size", min: 1, max: 120, step: 1, scale: 1, unit: " px" },
  { key: "minSize", label: "Minimum size", min: 0, max: 40, step: 0.1, scale: 1, unit: " px" },
  { key: "opacity", label: "Opacity", min: 5, max: 100, step: 1, scale: 100, unit: "%" },
  { key: "flow", label: "Flow", min: 5, max: 100, step: 1, scale: 100, unit: "%" },
  { key: "hardness", label: "Hardness", min: 0, max: 100, step: 1, scale: 100, unit: "%" },
  { key: "spacing", label: "Spacing", min: 1, max: 100, step: 1, scale: 100, unit: "%" },
  { key: "scatter", label: "Scatter", min: 0, max: 200, step: 1, scale: 100, unit: "%" },
  { key: "jitter", label: "Jitter", min: 0, max: 100, step: 1, scale: 100, unit: "%" },
  { key: "grain", label: "Grain", min: 0, max: 100, step: 1, scale: 100, unit: "%" },
  { key: "stabiliser", label: "Stabiliser", min: 0, max: 100, step: 1, scale: 100, unit: "%" },
  { key: "wet", label: "Wet edge", min: 0, max: 100, step: 1, scale: 100, unit: "%" },
  { key: "angle", label: "Angle", min: 0, max: 180, step: 1, scale: 1, unit: "°" },
  { key: "aspect", label: "Aspect", min: 20, max: 400, step: 5, scale: 100, unit: "" },
  {
    key: "sizeFromPressure",
    label: "Size from pressure",
    min: 0,
    max: 100,
    step: 1,
    scale: 100,
    unit: "%",
  },
  {
    key: "opacityFromPressure",
    label: "Opacity from pressure",
    min: 0,
    max: 100,
    step: 1,
    scale: 100,
    unit: "%",
  },
  { key: "sizeFromTilt", label: "Size from tilt", min: 0, max: 100, step: 1, scale: 100, unit: "%" },
];

function readParam(brush: Brush, key: NumericBrushKey): number {
  return brush[key];
}

/** A deterministic wobble for scatter and jitter, so the preview does not shimmer while typing. */
function noise(seed: number): number {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function paintPreview(canvas: HTMLCanvasElement, brush: Brush, color: Color): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const width = canvas.width;
  const height = canvas.height;
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#f4efe3";
  context.fillRect(0, 0, width, height);
  context.strokeStyle = "rgb(70 62 50 / 12%)";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(0, height / 2);
  context.lineTo(width, height / 2);
  context.stroke();

  const ink: Color =
    brush.mode === "erase" ? { r: 244, g: 239, b: 227, a: 255 } : color;
  const rgba = (alpha: number) =>
    `rgba(${Math.round(ink.r)}, ${Math.round(ink.g)}, ${Math.round(ink.b)}, ${Math.max(0, Math.min(1, alpha))})`;

  const points: { x: number; y: number }[] = [];
  for (let index = 0; index <= 240; index += 1) {
    const t = index / 240;
    points.push({
      x: 16 + t * (width - 32),
      y: height / 2 + Math.sin(t * Math.PI * 2) * height * 0.2,
    });
  }

  const radiusBase = Math.max(0.5, brush.size / 2);
  const step = Math.max(0.7, radiusBase * brush.spacing * 2);
  let travelled = 0;
  let stamp = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const point = points[index]!;
    travelled += Math.hypot(point.x - previous.x, point.y - previous.y);
    if (travelled < step) continue;
    travelled = 0;
    stamp += 1;
    const t = index / points.length;
    const pressure = 0.5 + 0.5 * Math.sin(Math.PI * Math.min(1, t * 1.08));
    const fromPressure = 1 - brush.sizeFromPressure * (1 - pressure);
    const radius = Math.max(brush.minSize / 2, radiusBase * fromPressure);
    const scatter = brush.scatter * brush.size;
    const jitter = brush.jitter * brush.size;
    const x = point.x + (noise(stamp * 1.7) - 0.5) * 2 * (scatter + jitter * 0.5);
    const y = point.y + (noise(stamp * 3.3 + 8) - 0.5) * 2 * (scatter + jitter * 0.5);
    const alpha = brush.opacity * brush.flow * (1 - brush.grain * noise(stamp * 5.1) * 0.55);

    context.save();
    context.translate(x, y);
    context.rotate((brush.angle * Math.PI) / 180);
    context.scale(Math.max(0.05, brush.aspect), 1);
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, radius);
    gradient.addColorStop(0, rgba(alpha));
    gradient.addColorStop(Math.min(0.99, brush.hardness), rgba(alpha));
    gradient.addColorStop(1, rgba(0));
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(0, 0, radius, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  context.fillStyle = "rgb(70 62 50 / 55%)";
  context.font = "10px ui-monospace, monospace";
  context.fillText(
    `${brush.mode} · ${Math.round(brush.size)} px · ${Math.round(brush.opacity * 100)}%`,
    8,
    height - 8,
  );
}

export function BrushEditor({ onSaved }: { onSaved?: (brush: SavedBrush) => void }) {
  const tool = useStoreSelector((state) => state.tool);
  const brush = useStoreSelector((state) => (state.tool === "eraser" ? state.eraser : state.brush));
  const color = useStoreSelector((state) => state.color);
  const [name, setName] = useState("My brush");
  const [notice, setNotice] = useState<string | null>(null);
  const preview = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (preview.current) paintPreview(preview.current, brush, color);
  }, [brush, color]);

  return (
    <section className="panel brush-editor" aria-labelledby="brush-editor-title" data-testid="brush-editor">
      <header className="panel__head">
        <h2 id="brush-editor-title">Brush editor</h2>
        <span className="panel__hint">{tool === "eraser" ? "Eraser" : "Pencil"}</span>
      </header>

      <canvas
        ref={preview}
        className="brush-editor__preview"
        width={300}
        height={92}
        role="img"
        aria-label={`Live preview of ${brush.name}: a stroke drawn with its size, pressure, scatter and spacing`}
      />

      <div className="brush-editor__params">
        {PARAMS.map((param) => {
          const value = readParam(brush, param.key) * param.scale;
          return (
            <label className="field" key={param.key}>
              <span className="field__label">
                {param.label}
                <output>
                  {param.step < 1 ? value.toFixed(1) : Math.round(value)}
                  {param.unit}
                </output>
              </span>
              <input
                type="range"
                min={param.min}
                max={param.max}
                step={param.step}
                value={value}
                data-testid={`brush-param-${param.key}`}
                aria-label={param.label}
                onChange={(event) => {
                  const raw = Number(event.target.value);
                  setBrush({ [param.key]: raw / param.scale } as Partial<Brush>);
                }}
                onInput={(event) => {
                  const raw = Number(event.currentTarget.value);
                  setBrush({ [param.key]: raw / param.scale } as Partial<Brush>);
                }}
              />
            </label>
          );
        })}
      </div>

      <div className="brush-editor__save">
        <label className="field">
          <span className="field__label">Name</span>
          <input
            type="text"
            value={name}
            spellCheck={false}
            data-testid="brush-name"
            aria-label="Name for the saved brush"
            onChange={(event) => {
              setName(event.target.value);
              setNotice(null);
            }}
          />
        </label>
        <button
          type="button"
          className="button"
          data-testid="brush-save"
          onClick={() => {
            const saved = saveOwnBrush(name, brush);
            setNotice(`Saved “${saved.name}” to your brushes`);
            onSaved?.(saved);
          }}
        >
          Save brush
        </button>
      </div>
      <p className="panel__note" aria-live="polite" data-testid="brush-editor-status">
        {notice ??
          "Saved brushes stay in this browser and are listed with the library's. Export them as a pack to take them to another project."}
      </p>
    </section>
  );
}
