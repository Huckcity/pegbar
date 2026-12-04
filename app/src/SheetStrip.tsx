/**
 * The film strip: one cell per frame of the active plane, with a thumbnail on the frame that
 * exposes a drawing and a hold mark on the frames that continue it.
 *
 * A held drawing shows as a run of cells with the same number, which is how an exposure sheet
 * reads. The strip is the fast way to flip: click a cell and the light table is on that frame.
 */

import { memo, useEffect, useState } from "react";
import { planeCells } from "./sheet";
import { drawingName, gotoFrame, thumbnailUrl, useStoreSelector } from "./store";

function FilmThumb({
  scene,
  frame,
  drawing,
  revision,
}: {
  scene: number;
  frame: number;
  drawing: number | null;
  revision: number;
}) {
  const [src, setSrc] = useState("");

  useEffect(() => {
    // Thumbnails are an aid, not the step being acknowledged: fill them on the next frame so a
    // stroke or an undo shows its status before a dozen small composites run.
    const handle = requestAnimationFrame(() => setSrc(thumbnailUrl(scene, frame, drawing)));
    return () => cancelAnimationFrame(handle);
  }, [scene, frame, drawing, revision]);

  if (!src) return <span className="strip__thumb strip__thumb--empty" aria-hidden="true" />;
  return <img className="strip__thumb" src={src} alt="" />;
}

export const SheetStrip = memo(function SheetStrip() {
  const film = useStoreSelector((s) => s.film);
  const frame = useStoreSelector((s) => s.frame);
  const sceneId = useStoreSelector((s) => s.scene);
  const planeId = useStoreSelector((s) => s.plane);
  const thumbRevision = useStoreSelector((s) => s.thumbRevision);
  if (!film) return <div className="strip" data-testid="sheet-strip" aria-busy="true" />;

  const scene = film.scenes.find((candidate) => candidate.id === sceneId) ?? film.scenes[0]!;
  const plane = scene.planes.find((candidate) => candidate.id === planeId) ?? scene.planes[0]!;
  const cells = planeCells(plane, scene.length, (id) => drawingName(film, id));

  return (
    <div className="strip" data-testid="sheet-strip" role="listbox" aria-label="Film strip">
      {cells.map((cell) => {
        const label =
          cell.drawing === null
            ? `Frame ${cell.frame + 1}, empty`
            : `Frame ${cell.frame + 1}, drawing ${cell.name}${cell.held ? ", held" : ""}`;
        return (
          <button
            key={cell.frame}
            type="button"
            role="option"
            aria-selected={cell.frame === frame}
            aria-label={label}
            className={cell.frame === frame ? "strip__cell strip__cell--current" : "strip__cell"}
            data-testid={`sheet-${cell.frame}`}
            onClick={() => gotoFrame(cell.frame)}
          >
            <span className="strip__frame">{cell.frame + 1}</span>
            {cell.drawing !== null && !cell.held ? (
              <FilmThumb
                scene={scene.id}
                frame={cell.frame}
                drawing={cell.drawing}
                revision={thumbRevision}
              />
            ) : (
              <span
                className={cell.held ? "strip__hold" : "strip__thumb strip__thumb--empty"}
                aria-hidden="true"
              />
            )}
            <span className="strip__drawing">{cell.drawing === null ? "—" : cell.held ? "‖" : cell.name}</span>
          </button>
        );
      })}
    </div>
  );
});
