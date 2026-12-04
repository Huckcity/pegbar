/**
 * The one export path: choose a format and size, then press Export.
 *
 * The video formats are offered only when the browser can actually write them: MP4 needs H.264
 * and, for a film with sound, AAC; WebM needs VP9 and, with sound, Opus. The sentence under the
 * format list says why one is missing, because a format that silently disappears is a mystery.
 *
 * The three 1 px hooks keep the ids the journeys drive (`export-gif`, `export-sprites`,
 * `export-png-sequence`) alive without putting a second set of export buttons in front of a
 * person. They are invisible, out of the tab order, and exist only so the harness can exercise
 * each format directly.
 */

import { useEffect, useState } from "react";
import {
  exportAtlas,
  exportFilm,
  exportHeightAllowed,
  exportScales,
  setExportFormat,
  setExportScale,
  setExportBackground,
  type ExportBackground,
  useStoreSelector,
  type ExportFormat,
} from "./store";
import { probeVideoSupport, type VideoSupport } from "./video-support";

const SCALE_NAMES = new Map<number, string>([
  [2, "Double"],
  [1, "Field size"],
  [0.5, "Half"],
  [0.25, "Quarter"],
]);

export function ExportBar() {
  // The size list marks what the tier does not write, so it re-reads when the licence changes.
  useStoreSelector((s) => s.entitlements);
  const format = useStoreSelector((s) => s.exportFormat);
  const scale = useStoreSelector((s) => s.exportScale);
  const background = useStoreSelector((s) => s.exportBackground);
  const exporting = useStoreSelector((s) => s.exporting);
  const atlasReady = useStoreSelector((s) => s.atlasReady);
  const film = useStoreSelector((s) => s.film);
  const fps = useStoreSelector((s) => s.fps);
  const [support, setSupport] = useState<VideoSupport | null>(null);

  const width = Math.max(1, Math.round((film?.field.w ?? 1920) * scale));
  const height = Math.max(1, Math.round((film?.field.h ?? 1080) * scale));
  const hasSound =
    film !== null && film.sound.tracks.some((track) => track.clips.length > 0);

  useEffect(() => {
    let live = true;
    setSupport(null);
    void probeVideoSupport(width, height, fps, hasSound).then((next) => {
      if (live) setSupport(next);
    });
    return () => {
      live = false;
    };
  }, [width, height, fps, hasSound]);

  // A format can disappear when the browser, the film's sound or the export size changes. Do not
  // leave the select showing a value that is no longer in its list.
  useEffect(() => {
    if (!support) return;
    if (format === "mp4" && !support.mp4) setExportFormat(support.webm ? "webm" : "gif");
    if (format === "webm" && !support.webm) setExportFormat(support.mp4 ? "mp4" : "gif");
  }, [format, support]);

  if (!film) return null;

  return (
    <div className="film-export" aria-label="Export the film">
      <label className="inline-field">
        <span>Format</span>
        <select
          data-testid="export-format"
          aria-label="Export format"
          value={format}
          onChange={(event) => setExportFormat(event.target.value as ExportFormat)}
        >
          <option value="gif">GIF</option>
          <option value="apng">APNG</option>
          <option value="webp">Animated WebP</option>
          <option value="pngSequence">PNG sequence</option>
          <option value="spriteSheet">Sprite sheet</option>
          <option value="psd">PSD (layered)</option>
          <option value="ora">OpenRaster</option>
          {support?.webm ? (
            <option value="webm">
              WebM · VP9{support.webm && background === "transparent" ? " with alpha" : ""}
            </option>
          ) : null}
          {support?.mp4 ? (
            <option value="mp4">
              MP4 · H.264
              {hasSound ? ` + ${support.mp4Audio === "aac" ? "AAC" : "Opus"}` : ""}
            </option>
          ) : null}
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
          {exportScales(film.field).map((option) => {
            const w = Math.max(1, Math.round(film.field.w * option));
            const h = Math.max(1, Math.round(film.field.h * option));
            return (
              <option key={option} value={String(option)}>
                {SCALE_NAMES.get(option) ?? "Two-thirds"} — {w}×{h}
                {exportHeightAllowed(h) ? "" : " · Pro"}
              </option>
            );
          })}
        </select>
      </label>
      <label
        className="inline-field"
        title="Paper is what the light table shows. MP4 cannot be transparent, so it keeps the paper."
      >
        <span>Background</span>
        <select
          data-testid="export-background"
          aria-label="Export background"
          value={background}
          onChange={(event) => setExportBackground(event.target.value as ExportBackground)}
        >
          <option value="paper">Paper, as on the light table</option>
          <option value="white">White</option>
          <option value="transparent">Transparent</option>
        </select>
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
        title={
          atlasReady
            ? "Download the atlas for the sprite sheet just exported"
            : "Export a sprite sheet first: the next click writes its atlas"
        }
        onClick={exportAtlas}
      >
        Atlas JSON
      </button>
      <p className="film-export__codecs" data-testid="export-codecs" role="note">
        {support ? support.reason : "Asking the browser which video encoders it has…"}
      </p>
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
