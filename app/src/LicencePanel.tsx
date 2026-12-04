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

function hostedSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(0)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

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

      {tier ? (
        <ul className="entitlements">
          <li>
            <span aria-hidden="true">{tier.watermark ? "✕" : "✓"}</span>{" "}
            {tier.watermark ? "Pegbar mark on exports" : "No mark on exports"}
          </li>
          <li>
            <span aria-hidden="true">{tier.desktop ? "✓" : "✕"}</span>{" "}
            {tier.desktop ? "Desktop app with an offline key" : "Desktop app locked"}
          </li>
          <li>
            <span aria-hidden="true">{tier.scripting ? "✓" : "✕"}</span>{" "}
            {tier.scripting ? "Scripting" : "Scripting locked"}
          </li>
          <li>
            <span aria-hidden="true">{tier.studio ? "✓" : "✕"}</span>{" "}
            {tier.studio ? "Studio seats and shared library" : "Studio features locked"}
          </li>
          <li>
            <span aria-hidden="true">·</span> {hostedSize(tier.maxHostedBytes)} hosted · {tier.seats}{" "}
            {tier.seats === 1 ? "seat" : "seats"}
          </li>
        </ul>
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
