/**
 * The public half of Pegbar's licence signing key.
 *
 * The private half is a Worker secret (`LICENCE_PRIVATE_KEY`) and is never in this
 * repository. The key format is fixed by `crates/pegbar-core/src/licence.rs`:
 * `PEGBAR1.<base64url payload>.<base64url Ed25519 signature over the payload>`.
 *
 * This is the production key, generated 4 December 2026 when sales went live; the sandbox key
 * that came before it no longer unlocks anything. If it is ever rotated, replace this constant and the
 * Worker's `LICENCE_PUBLIC_KEY` together; keys already sold stop verifying otherwise.
 */
export const LICENCE_PUBLIC_KEY =
  "IDKiDYwdz0SttSeTWeo1JJ3RwRLXVVe-fdpGG75_38Q";

/** The same key as the 32 bytes `session.setLicence` expects. */
export const LICENCE_PUBLIC_KEY_BYTES: Uint8Array = (() => {
  const text = LICENCE_PUBLIC_KEY.replace(/-/g, "+").replace(/_/g, "/");
  const padded = text + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
})();
