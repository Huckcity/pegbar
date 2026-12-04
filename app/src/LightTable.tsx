/**
 * The light table: the film field, drawn at its own size and scaled to fit.
 *
 * Pointer events become samples in film pixels. The canvas repaints whenever the store's
 * revision or the current frame changes. The peg bar above the paper is the studio's mark:
 * every sheet is registered to the same three pegs.
 */

import { memo, useEffect, useRef, type CSSProperties } from "react";
import { CaptionsOverlay } from "./CaptionsOverlay";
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
  useStoreSelector,
} from "./store";

export const LightTable = memo(function LightTable() {
  const film = useStoreSelector((s) => s.film);
  const frame = useStoreSelector((s) => s.frame);
  const ready = useStoreSelector((s) => s.ready);
  const firstRun = useStoreSelector((s) => s.firstRun);
  const onion = useStoreSelector((s) => s.onion);
  const canvas = useRef<HTMLCanvasElement>(null);
  const pointerDown = useRef(false);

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
  // A reference plane is a guide under the drawing hand. Say so on the paper itself, so a sheet
  // of construction lines is never mistaken for the film's art.
  const referenceVisible =
    film !== null &&
    activeScene(film).planes.some((plane) => plane.kind === "reference" && plane.visible);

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
          style={
            film
              ? ({
                  aspectRatio: `${film.field.w} / ${film.field.h}`,
                  "--field-ratio": String(film.field.w / film.field.h),
                } as CSSProperties)
              : undefined
          }
        >
          <canvas
            ref={canvas}
            id="light-table"
            className="table__paper"
            style={film ? { aspectRatio: `${film.field.w} / ${film.field.h}` } : undefined}
            data-testid="light-table"
            tabIndex={0}
            aria-label={`Light table. Frame ${frame + 1}, ${name ? `drawing ${name}` : "blank sheet"}. Draw with a pointer.`}
            aria-describedby="table-caption"
            aria-busy={!ready}
            onPointerDown={(event) => {
              if (!ready) return;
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
          {!ready ? (
            <p className="table__overlay">
              <span className="table__spinner" aria-hidden="true" />
              Warming up the light table…
            </p>
          ) : null}
          {ready && blank && !firstRun ? (
            <p className="table__overlay table__overlay--hint">
              Blank sheet. Put the pencil down and draw the first line.
            </p>
          ) : null}
          {referenceVisible ? (
            <p className="reference-badge" data-testid="reference-badge">
              Reference guides · they do not export
            </p>
          ) : null}
          <CaptionsOverlay />
        </div>
      </div>
      <p className="table__caption" data-testid="caption" id="table-caption">
        Frame {frame + 1} of {length} · {name ? `drawing ${name}` : "blank sheet"}
        {onion ? " · light table on" : ""}
      </p>
    </div>
  );
});
