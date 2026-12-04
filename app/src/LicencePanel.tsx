/**
 * The licence panel: where a bought key goes in, and what the studio is allowed to do.
 *
 * The engine verifies the key against the public key in `licence-key.ts`; the interface only
 * shows the entitlements it reads back. A build without a public key says so instead of
 * pretending a key could work.
 */

import { memo, useState } from "react";
import { LICENCE_PUBLIC_KEY_BYTES } from "./licence-key";
import { applyLicence, clearLicence, useStoreSelector } from "./store";

const NO_PUBLIC_KEY = LICENCE_PUBLIC_KEY_BYTES.every((byte) => byte === 0);

export const LicencePanel = memo(function LicencePanel() {
  const entitlements = useStoreSelector((s) => s.entitlements);
  const licenceError = useStoreSelector((s) => s.licenceError);
  const [key, setKey] = useState("");
  const tier = entitlements;

  return (
    <section className="panel" aria-labelledby="licence-title">
      <header className="panel__head">
        <h2 id="licence-title">Licence</h2>
        <span className="panel__hint">Ed25519 key</span>
      </header>

      {tier ? (
        <p className="tier" data-testid="tier">
          <strong>{tier.tier === "free" ? "Free tier" : `${tier.tier[0]!.toUpperCase()}${tier.tier.slice(1)}`}</strong>
          {" · "}
          exports up to {tier.maxExportHeight} pixels high
          {tier.watermark ? ", with the Pegbar mark" : ", no mark"}
        </p>
      ) : (
        <p className="panel__empty">The tier appears when the engine is ready.</p>
      )}

      {tier && tier.tier === "free" ? (
        <p className="panel__note" data-testid="tier-note">
          Every tool and every export format is in the free studio. Pro is one payment: it takes
          the mark off and exports up to 2160 pixels high.
        </p>
      ) : null}

      <form
        className="licence-form"
        onSubmit={(event) => {
          event.preventDefault();
          applyLicence(key);
        }}
      >
        <label className="field">
          <span className="field__label">Licence key</span>
          <input
            type="text"
            value={key}
            spellCheck={false}
            autoComplete="off"
            placeholder="Paste the key from your receipt"
            aria-label="Licence key"
            aria-describedby={NO_PUBLIC_KEY ? "licence-note" : undefined}
            onChange={(event) => setKey(event.target.value)}
          />
        </label>
        <div className="tools__row">
          <button type="submit" className="button">
            Apply key
          </button>
          {tier && tier.tier !== "free" ? (
            <button type="button" className="button" onClick={clearLicence}>
              Remove key
            </button>
          ) : null}
        </div>
      </form>

      {licenceError ? (
        <p className="field__error" role="alert">
          {licenceError}
        </p>
      ) : null}

      {NO_PUBLIC_KEY ? (
        <p className="panel__note" id="licence-note">
          This build has no licence public key installed yet. Keys cannot verify and the studio
          stays on the free tier.
        </p>
      ) : null}
    </section>
  );
});
