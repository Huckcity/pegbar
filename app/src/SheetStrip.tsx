/**
 * The film strip: one cell per frame of the active plane, with the drawing's number in it.
 *
 * A held drawing shows as a run of cells with the same number, which is how an exposure sheet
 * reads.
 */

import { activeScene, exposures, gotoFrame, useStore } from "./store";

export function SheetStrip() {
  const state = useStore();
  const film = state.film;
  if (!film) return <div className="strip" data-testid="sheet-strip" />;

  const scene = activeScene(film);
  const runs = exposures();
  const cells: { frame: number; drawing: number | null }[] = [];
  for (const run of runs) {
    for (let offset = 0; offset < run.len; offset += 1) {
      cells.push({ frame: run.start + offset, drawing: run.drawing });
    }
  }
  const nameOf = (id: number | null) =>
    id === null ? "" : (film.drawings.find((drawing) => drawing.id === id)?.name ?? "");

  return (
    <div className="strip" data-testid="sheet-strip" role="listbox" aria-label="Film strip">
      {cells.map((cell) => (
        <button
          key={cell.frame}
          type="button"
          role="option"
          aria-selected={cell.frame === state.frame}
          className={cell.frame === state.frame ? "strip__cell strip__cell--current" : "strip__cell"}
          data-testid={`sheet-${cell.frame}`}
          onClick={() => gotoFrame(cell.frame)}
        >
          <span className="strip__frame">{cell.frame + 1}</span>
          <span className="strip__drawing">{nameOf(cell.drawing) || "·"}</span>
        </button>
      ))}
      <span className="strip__length">
        {scene.length} {scene.length === 1 ? "frame" : "frames"}
      </span>
    </div>
  );
}
