/**
 * The palette: the colours on the film, the colour in hand and a picker.
 *
 * A swatch is a button, not a chip you have to guess at: its accessible name is the colour's
 * name and hex, and the one in hand carries a tick as well as a stronger border.
 */

import { memo, useEffect, useState } from "react";
import { colorToHex, hexToColor } from "./colour";
import { addSwatch, removeSwatch, selectSwatch, setColor, setColourHex, useStoreSelector } from "./store";

export const PalettePanel = memo(function PalettePanel() {
  const film = useStoreSelector((s) => s.film);
  const color = useStoreSelector((s) => s.color);
  const [draft, setDraft] = useState(colorToHex(color));
  const [badHex, setBadHex] = useState(false);

  useEffect(() => {
    setDraft(colorToHex(color));
    setBadHex(false);
  }, [color]);

  const swatches = film?.palette.swatches ?? [];
  const hex = colorToHex(color);
  const selected = swatches.findIndex((swatch) => colorToHex(swatch.color) === hex);

  return (
    <section className="panel" aria-labelledby="palette-title">
      <header className="panel__head">
        <h2 id="palette-title">Palette</h2>
        <span className="panel__hint">{hex}</span>
      </header>

      <div className="swatches" role="group" aria-label="Colour swatches">
        {swatches.map((swatch, index) => {
          const swatchHex = colorToHex(swatch.color);
          const active = index === selected;
          return (
            <button
              key={`${swatch.name}-${index}`}
              type="button"
              className={active ? "swatch swatch--active" : "swatch"}
              style={{ background: swatchHex }}
              aria-pressed={active}
              aria-label={`${swatch.name}, ${swatchHex}${active ? ", in hand" : ""}`}
              title={`${swatch.name} ${swatchHex}`}
              onClick={() => selectSwatch(index)}
            >
              {active ? <span aria-hidden="true">✓</span> : null}
            </button>
          );
        })}
      </div>

      <div className="tools__row">
        <button
          type="button"
          className="button"
          data-testid="swatch-add"
          onClick={addSwatch}
          aria-label="Add the colour in hand to the palette"
        >
          Add colour
        </button>
        <button
          type="button"
          className="button"
          data-testid="swatch-remove"
          disabled={selected < 0}
          aria-label={selected >= 0 ? `Remove ${swatches[selected]?.name ?? "swatch"}` : "Remove swatch"}
          onClick={() => {
            if (selected >= 0) removeSwatch(selected);
          }}
        >
          Remove
        </button>
      </div>

      <div className="colour-row">
        <label className="colour-row__pick">
          <span>Colour</span>
          <input
            type="color"
            value={hex}
            data-testid="colour"
            aria-label="Colour in hand"
            onChange={(event) => {
              const parsed = hexToColor(event.target.value);
              if (parsed) setColor(parsed);
            }}
          />
        </label>
        <form
          className="colour-row__hex"
          onSubmit={(event) => {
            event.preventDefault();
            if (setColourHex(draft)) setBadHex(false);
            else setBadHex(true);
          }}
        >
          <label>
            <span>Hex</span>
            <input
              type="text"
              value={draft}
              spellCheck={false}
              aria-label="Colour as a hex value"
              aria-invalid={badHex}
              aria-describedby={badHex ? "hex-error" : undefined}
              onChange={(event) => {
                setDraft(event.target.value);
                setBadHex(false);
              }}
            />
          </label>
          <button type="submit" className="button button--small">
            Set
          </button>
        </form>
      </div>
      {badHex ? (
        <p className="field__error" id="hex-error" role="alert">
          Use a hex colour like #d9773f.
        </p>
      ) : null}
    </section>
  );
});
