/**
 * The captions on the light table, the switch that shows them, and the download beside the film
 * export.
 *
 * The overlay carries the caption whose span contains the playhead, and nothing when no cue does;
 * it never takes a pointer, so drawing through it still reaches the paper. The text is built from
 * the film's dialogue cues by `captions.ts`; nothing is burned into the picture.
 */

import { useMemo } from "react";
import { captionAt, captionCues, frameTimeMs } from "./captions";
import { downloadCaptions, setCaptions, useStoreSelector } from "./store";

export function CaptionsOverlay() {
  const film = useStoreSelector((s) => s.film);
  const on = useStoreSelector((s) => s.captions);
  const scene = useStoreSelector((s) => s.scene);
  const frame = useStoreSelector((s) => s.frame);
  const fps = useStoreSelector((s) => s.fps);
  const cues = useMemo(() => (film ? captionCues(film, fps) : []), [film, fps]);

  if (!film || !on) return null;
  const text = scene === null ? "" : captionAt(cues, frameTimeMs(film, scene, frame, fps));
  return (
    <p className="captions-overlay" data-testid="captions-overlay">
      {text}
    </p>
  );
}

/** The switch under the light table's caption line. */
export function CaptionsToggle() {
  const on = useStoreSelector((s) => s.captions);
  return (
    <label className="check captions-toggle">
      <input
        type="checkbox"
        data-testid="captions-toggle"
        checked={on}
        onChange={(event) => setCaptions(event.target.checked)}
      />
      <span>Captions</span>
    </label>
  );
}

/** The `.vtt` download, beside the film export. */
export function CaptionsDownload() {
  const film = useStoreSelector((s) => s.film);
  if (!film) return null;
  return (
    <button
      type="button"
      className="button button--small"
      data-testid="captions-export"
      title="Download the dialogue cues as a WebVTT file"
      onClick={downloadCaptions}
    >
      Captions (.vtt)
    </button>
  );
}
