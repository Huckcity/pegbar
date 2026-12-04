/**
 * The brush panel: the pencil or eraser in hand, with the numbers that change how it feels.
 *
 * These are the studio's brush settings, passed to the engine at the start of every stroke. The
 * pressure curve is a cubic Bézier: the four numbers are its control points, and the little
 * graph shows what the pencil will do under a hand.
 */

import { memo } from "react";
import { capFor } from "./shortcuts";
import { setBrush, setBrushSize, useStoreSelector } from "./store";
import type { Brush } from "./model";

interface CurvePreset {
  name: string;
  curve: [number, number, number, number];
}

const CURVES: CurvePreset[] = [
  { name: "Natural", curve: [0.25, 0.25, 0.75, 0.75] },
  { name: "Soft start", curve: [0.42, 0.0, 0.58, 0.55] },
  { name: "Firm", curve: [0.2, 0.6, 0.4, 1.0] },
  { name: "Tapered", curve: [0.1, 0.75, 0.3, 1.0] },
  { name: "Linear", curve: [0.33, 0.33, 0.67, 0.67] },
];

/** Sample the Bézier for the preview; the engine solves the same curve for pressure. */
export function curvePath(curve: [number, number, number, number], width = 76, height = 44): string {
  const [x1, y1, x2, y2] = curve;
  const points: string[] = [];
  for (let step = 0; step <= 20; step += 1) {
    const t = step / 20;
    const u = 1 - t;
    const x = 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t;
    const y = 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t;
    points.push(`${(2 + x * (width - 4)).toFixed(1)},${(height - 2 - y * (height - 4)).toFixed(1)}`);
  }
  return points.join(" ");
}

function curveName(curve: [number, number, number, number]): string {
  return CURVES.find((preset) => preset.curve.every((value, i) => value === curve[i]))?.name ?? "Custom";
}

export const BrushPanel = memo(function BrushPanel() {
  const tool = useStoreSelector((s) => s.tool);
  const brushInHand = useStoreSelector((s) => s.brush);
  const eraser = useStoreSelector((s) => s.eraser);
  const brush: Brush = tool === "eraser" ? eraser : brushInHand;
  const isEraser = tool === "eraser";

  return (
    <section className="panel" aria-labelledby="brush-title">
      <header className="panel__head">
        <h2 id="brush-title">{isEraser ? "Eraser" : "Pencil"}</h2>
        <span className="panel__hint">{capFor(isEraser ? "eraser" : "pencil")}</span>
      </header>

      <label className="field">
        <span className="field__label">
          Size <output>{Math.round(brush.size)} px</output>
        </span>
        <input
          type="range"
          min={1}
          max={120}
          value={brush.size}
          data-testid="brush-size"
          aria-label="Brush size"
          onChange={(event) => setBrushSize(Number(event.target.value))}
        />
      </label>

      <label className="field">
        <span className="field__label">
          Opacity <output>{Math.round(brush.opacity * 100)}%</output>
        </span>
        <input
          type="range"
          min={5}
          max={100}
          value={Math.round(brush.opacity * 100)}
          aria-label="Brush opacity"
          onChange={(event) => setBrush({ opacity: Number(event.target.value) / 100 })}
        />
      </label>

      <label className="field">
        <span className="field__label">
          Hardness <output>{Math.round(brush.hardness * 100)}%</output>
        </span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(brush.hardness * 100)}
          aria-label="Brush hardness"
          onChange={(event) => setBrush({ hardness: Number(event.target.value) / 100 })}
        />
      </label>

      <label className="field">
        <span className="field__label">
          Spacing <output>{Math.round(brush.spacing * 100)}%</output>
        </span>
        <input
          type="range"
          min={1}
          max={100}
          value={Math.round(brush.spacing * 100)}
          aria-label="Distance between stamps"
          onChange={(event) => setBrush({ spacing: Number(event.target.value) / 100 })}
        />
      </label>

      <label className="field">
        <span className="field__label">Pressure</span>
        <select
          value={curveName(brush.pressureCurve)}
          aria-label="Pressure curve"
          onChange={(event) => {
            const preset = CURVES.find((candidate) => candidate.name === event.target.value);
            if (preset) setBrush({ pressureCurve: preset.curve });
          }}
        >
          {curveName(brush.pressureCurve) === "Custom" ? (
            <option value="Custom">Custom</option>
          ) : null}
          {CURVES.map((preset) => (
            <option key={preset.name} value={preset.name}>
              {preset.name}
            </option>
          ))}
        </select>
      </label>

      <svg
        className="curve"
        viewBox="0 0 76 44"
        role="img"
        aria-label={`Pressure curve ${curveName(brush.pressureCurve)}: light pressure at the bottom left, full pressure at the top right`}
      >
        <rect x="1" y="1" width="74" height="42" rx="3" className="curve__field" />
        <polyline points={curvePath(brush.pressureCurve)} className="curve__line" />
      </svg>
      <p className="panel__note">
        {isEraser
          ? "The eraser takes pixels back to paper. Its size is its own."
          : "Pressure, tilt and speed are read from the pen; a mouse draws at half pressure."}
      </p>
    </section>
  );
});
