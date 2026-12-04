/**
 * The light table: the film field, drawn at its own size and scaled to fit.
 *
 * Pointer events become samples in film pixels. The canvas repaints whenever the store's
 * revision or the current frame changes. The peg bar above the paper is the studio's mark:
 * every sheet is registered to the same three pegs.
 */

import { useEffect, useRef } from "react";
import {
  activeScene,
  currentDrawing,
  drawingName,
  onRepaint,
  paint,
  strokeCancel,
  strokeEnd,
  strokeMove,
  strokeStart,
  useStore,
} from "./store";

export function LightTable() {
  const state = useStore();
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointerDown = useRef(false);
  const film = state.film;

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let frame = 0;
    const repaint = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => paint(element));
    };
    paint(element);
    const stop = onRepaint(repaint);
    const observer = new ResizeObserver(repaint);
    observer.observe(element);
    return () => {
      stop();
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, []);

  const toFilm = (event: PointerEvent): { x: number; y: number } | null => {
    const element = canvas.current;
    if (!element || !film) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0) return null;
    const scale = rect.width / film.field.w;
    return {
      x: (event.clientX - rect.left) / scale,
      y: (event.clientY - rect.top) / scale,
    };
  };

  const drawingId = currentDrawing();
  const name = drawingName(film, drawingId);
  const length = film ? activeScene(film).length : 0;
  const blank = film !== null && drawingId === null;

  return (
    <div className="table">
      <div className="table__stand">
        <div className="table__pegbar" aria-hidden="true">
          <span className="table__peg" />
          <span className="table__peg" />
          <span className="table__peg" />
        </div>
        <div
          className="table__paper-frame"
          style={film ? { aspectRatio: `${film.field.w} / ${film.field.h}` } : undefined}
        >
          <canvas
            ref={canvas}
            id="light-table"
            className="table__paper"
            style={film ? { aspectRatio: `${film.field.w} / ${film.field.h}` } : undefined}
            data-testid="light-table"
            tabIndex={0}
            aria-label={`Light table. Frame ${state.frame + 1}, ${name ? `drawing ${name}` : "blank sheet"}. Draw with a pointer.`}
            aria-describedby="table-caption"
            aria-busy={!state.ready}
            onPointerDown={(event) => {
              if (!state.ready) return;
              const at = toFilm(event.nativeEvent);
              if (!at) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              pointerDown.current = true;
              strokeStart(at.x, at.y, event.nativeEvent);
            }}
            onPointerMove={(event) => {
              if (!pointerDown.current) return;
              const at = toFilm(event.nativeEvent);
              if (!at) return;
              strokeMove(at.x, at.y, event.nativeEvent);
            }}
            onPointerUp={() => {
              if (!pointerDown.current) return;
              pointerDown.current = false;
              strokeEnd();
            }}
            onPointerCancel={() => {
              if (!pointerDown.current) return;
              pointerDown.current = false;
              strokeCancel();
            }}
          />
          {!state.ready ? (
            <p className="table__overlay">
              <span className="table__spinner" aria-hidden="true" />
              Warming up the light table…
            </p>
          ) : null}
          {state.ready && blank && !state.firstRun ? (
            <p className="table__overlay table__overlay--hint">
              Blank sheet. Put the pencil down and draw the first line.
            </p>
          ) : null}
        </div>
      </div>
      <p className="table__caption" data-testid="caption" id="table-caption">
        Frame {state.frame + 1} of {length} · {name ? `drawing ${name}` : "blank sheet"}
        {state.onion ? " · light table on" : ""}
      </p>
    </div>
  );
}
