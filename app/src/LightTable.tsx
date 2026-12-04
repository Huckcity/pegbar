/**
 * The light table: the film field, drawn at its own size and scaled to fit.
 *
 * Pointer events become samples in film pixels. The canvas repaints whenever the store's
 * revision or the current frame changes.
 */

import { useEffect, useRef } from "react";
import {
  currentDrawing,
  paint,
  strokeCancel,
  strokeEnd,
  strokeMove,
  strokeStart,
  useStore,
  type State,
} from "./store";

export function LightTable() {
  const state = useStore();
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);

  useEffect(() => {
    if (canvas.current) paint(canvas.current);
  }, [state.revision, state.frame, state.onion, state.film]);

  const toFilm = (event: PointerEvent): { x: number; y: number } | null => {
    const element = canvas.current;
    const film = state.film;
    if (!element || !film) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0) return null;
    const scale = rect.width / film.field.w;
    return {
      x: (event.clientX - rect.left) / scale,
      y: (event.clientY - rect.top) / scale,
    };
  };

  const drawingName =
    state.film?.drawings.find((candidate) => candidate.id === currentDrawing())?.name ?? "blank";

  return (
    <div className="table">
      <canvas
        ref={canvas}
        className="table__paper"
        data-testid="light-table"
        aria-label={`Light table, frame ${state.frame + 1}, drawing ${drawingName}`}
        onPointerDown={(event) => {
          const at = toFilm(event.nativeEvent);
          if (!at) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drawing.current = true;
          strokeStart(at.x, at.y, event.nativeEvent);
        }}
        onPointerMove={(event) => {
          if (!drawing.current) return;
          const at = toFilm(event.nativeEvent);
          if (!at) return;
          strokeMove(at.x, at.y, event.nativeEvent);
        }}
        onPointerUp={() => {
          if (!drawing.current) return;
          drawing.current = false;
          strokeEnd();
        }}
        onPointerCancel={() => {
          if (!drawing.current) return;
          drawing.current = false;
          strokeCancel();
        }}
      />
      <p className="table__caption" data-testid="caption">
        Frame {state.frame + 1} of {state.film ? activeLength(state) : 0} · drawing {drawingName}
      </p>
    </div>
  );
}

function activeLength(state: State): number {
  const film = state.film;
  if (!film) return 0;
  const scene = film.scenes.find((candidate) => candidate.id === film.settings.activeScene);
  return (scene ?? film.scenes[0])?.length ?? 0;
}
