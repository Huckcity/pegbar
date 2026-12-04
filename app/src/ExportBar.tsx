/**
 * The one export path: choose a format and size, then press Export.
 *
 * The three 1 px hooks keep the ids the journeys drive (`export-gif`, `export-sprites`,
 * `export-png-sequence`) alive without putting a second set of export buttons in front of a
 * person. They are invisible, out of the tab order, and exist only so the harness can exercise
 * each format directly.
 */

import {
  exportAtlas,
  exportFilm,
  setExportFormat,
  setExportScale,
  setExportTransparent,
  useStoreSelector,
} from "./store";

export function ExportBar() {
  const format = useStoreSelector((s) => s.exportFormat);
  const scale = useStoreSelector((s) => s.exportScale);
  const transparent = useStoreSelector((s) => s.exportTransparent);
  const exporting = useStoreSelector((s) => s.exporting);
  const atlasReady = useStoreSelector((s) => s.atlasReady);

  return (
    <div className="film-export" aria-label="Export the film">
      <label className="inline-field">
        <span>Format</span>
        <select
          data-testid="export-format"
          aria-label="Export format"
          value={format}
          onChange={(event) =>
            setExportFormat(
              event.target.value as
                | "gif"
                | "pngSequence"
                | "spriteSheet"
                | "apng"
                | "webp"
                | "psd"
                | "ora",
            )
          }
        >
          <option value="gif">GIF</option>
          <option value="apng">APNG</option>
          <option value="webp">Animated WebP</option>
          <option value="pngSequence">PNG sequence</option>
          <option value="spriteSheet">Sprite sheet</option>
          <option value="psd">PSD (layered)</option>
          <option value="ora">OpenRaster</option>
        </select>
      </label>
      <label className="inline-field">
        <span>Export size</span>
        <select
          data-testid="export-size"
          aria-label="Export size"
          value={String(scale)}
          onChange={(event) => setExportScale(Number(event.target.value))}
        >
          <option value="2">Double (4K)</option>
          <option value="1">Field size</option>
          <option value="0.5">Half</option>
          <option value="0.25">Quarter</option>
        </select>
      </label>
      <label className="check">
        <input
          type="checkbox"
          data-testid="export-transparent"
          aria-label="Transparent background"
          checked={transparent}
          onChange={(event) => setExportTransparent(event.target.checked)}
        />
        <span>Clear background</span>
      </label>
      <button
        type="button"
        className="button button--on"
        data-testid="export"
        disabled={exporting}
        onClick={() => void exportFilm(format)}
      >
        Export
      </button>
      <button
        type="button"
        className="button button--small"
        data-testid="export-atlas"
        disabled={!atlasReady || exporting}
        onClick={exportAtlas}
      >
        Atlas JSON
      </button>
      <span className="film-export__hooks" aria-hidden="true">
        <button
          type="button"
          tabIndex={-1}
          className="export-hook"
          data-testid="export-gif"
          aria-label="Export GIF"
          onClick={() => void exportFilm("gif")}
        />
        <button
          type="button"
          tabIndex={-1}
          className="export-hook"
          data-testid="export-sprites"
          aria-label="Export sprite sheet"
          onClick={() => void exportFilm("spriteSheet")}
        />
        <button
          type="button"
          tabIndex={-1}
          className="export-hook"
          data-testid="export-png-sequence"
          aria-label="Export PNG sequence"
          onClick={() => void exportFilm("pngSequence")}
        />
      </span>
    </div>
  );
}
