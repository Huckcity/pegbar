/**
 * The light table's settings: how many sheets show through, how faint they are and what colour
 * the earlier and later sheets are tinted.
 *
 * These are the editor's own view settings, not marks on the film: changing them never changes a
 * drawing and never enters the undo trail.
 */

import { memo } from "react";
import { colorToHex, hexToColor } from "./colour";
import { capFor } from "./shortcuts";
import { resetOnionSkin, setOnionSkin, toggleOnion, useStoreSelector } from "./store";

export const LightTablePanel = memo(function LightTablePanel() {
  const onion = useStoreSelector((s) => s.onion);
  const skin = useStoreSelector((s) => s.onionSkin);

  return (
    <section className="panel" aria-labelledby="light-title">
      <header className="panel__head">
        <h2 id="light-title">Light table</h2>
        <span className="panel__hint">{capFor("lightTable")}</span>
      </header>

      <button
        type="button"
        className={onion ? "button button--on button--wide" : "button button--wide"}
        data-testid="onion"
        aria-pressed={onion}
        onClick={toggleOnion}
      >
        <span aria-hidden="true">{onion ? "◉" : "○"}</span>{" "}
        {onion ? "Light table on" : "Light table off"}
      </button>
      <p className="panel__note">
        Shows the sheets before and after this one through the paper, tinted and faint.
      </p>

      <div className="two-up">
        <label className="inline-field">
          <span>Before</span>
          <select
            value={skin.before}
            aria-label="Sheets before the current one"
            onChange={(event) => setOnionSkin({ before: Number(event.target.value) })}
          >
            {[0, 1, 2, 3].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>After</span>
          <select
            value={skin.after}
            aria-label="Sheets after the current one"
            onChange={(event) => setOnionSkin({ after: Number(event.target.value) })}
          >
            {[0, 1, 2, 3].map((count) => (
              <option key={count} value={count}>
                {count}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="field">
        <span className="field__label">
          Faintness <output>{Math.round(skin.opacity * 100)}%</output>
        </span>
        <input
          type="range"
          min={5}
          max={90}
          value={Math.round(skin.opacity * 100)}
          aria-label="How faint the sheets around this one are"
          onChange={(event) => setOnionSkin({ opacity: Number(event.target.value) / 100 })}
        />
      </label>

      <div className="two-up">
        <label className="tint">
          <span>Earlier sheets</span>
          <input
            type="color"
            value={colorToHex(skin.previous)}
            aria-label="Tint for earlier sheets"
            onChange={(event) => {
              const parsed = hexToColor(event.target.value);
              if (parsed) setOnionSkin({ previous: parsed });
            }}
          />
        </label>
        <label className="tint">
          <span>Later sheets</span>
          <input
            type="color"
            value={colorToHex(skin.next)}
            aria-label="Tint for later sheets"
            onChange={(event) => {
              const parsed = hexToColor(event.target.value);
              if (parsed) setOnionSkin({ next: parsed });
            }}
          />
        </label>
      </div>

      <button type="button" className="button button--small" onClick={resetOnionSkin}>
        Reset to the film's setting
      </button>
    </section>
  );
});
