// The licence key format is fixed by crates/pegbar-core/src/licence.rs:
//
//   PEGBAR1.<payload>.<signature>
//
// payload   = base64url (no padding) of the camelCase JSON Licence
// signature = base64url (no padding) of the Ed25519 signature over the payload's ASCII bytes
//
// The Worker only ever signs. Verification lives here too so the health check and the
// tests run the same code the Rust engine does; the browser verifies with the public key.

export const LICENCE_PREFIX = "PEGBAR1";
export const TIERS = ["free", "pro", "studio"];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** base64url without padding, from bytes. */
export function toBase64Url(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Bytes from base64 or base64url, with or without padding. */
export function fromBase64(text) {
  const clean = String(text || "").replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
  const padded = clean + "=".repeat((4 - (clean.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** A PKCS#8 Ed25519 private key, base64, as held in the Worker secret. */
export async function importPrivateKey(pkcs8Base64) {
  return crypto.subtle.importKey("pkcs8", fromBase64(pkcs8Base64), { name: "Ed25519" }, false, ["sign"]);
}

/** A raw 32-byte Ed25519 public key, base64url, as shipped in the application. */
export async function importPublicKey(rawBase64Url) {
  return crypto.subtle.importKey("raw", fromBase64(rawBase64Url), { name: "Ed25519" }, false, ["verify"]);
}

/**
 * The payload string. The field order is fixed so the same licence always signs the
 * same bytes, which makes a resend identical to the first issue.
 */
export function encodePayload(licence) {
  const json = JSON.stringify({
    id: licence.id,
    tier: licence.tier,
    subject: licence.subject,
    seats: licence.seats,
    issuedUnix: licence.issuedUnix,
    expiresUnix: licence.expiresUnix ?? null,
  });
  return toBase64Url(encoder.encode(json));
}

/** Sign a licence and return a complete `PEGBAR1.<payload>.<signature>` key. */
export async function signLicence(licence, privateKey) {
  const payload = encodePayload(licence);
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "Ed25519" }, privateKey, encoder.encode(payload)),
  );
  return `${LICENCE_PREFIX}.${payload}.${toBase64Url(signature)}`;
}

/** The error the Rust engine gives for a licence that is no longer valid. */
export class LicenceError extends Error {}

/**
 * Verify a key exactly as `pegbar_core::licence::verify` does, including the strict
 * "expired once now is greater than expiresUnix" rule. Used by tests and health.
 */
export async function verifyLicence(key, publicKey, nowUnix) {
  const parts = String(key || "").trim().split(".");
  if (parts.length !== 3 || parts[0] !== LICENCE_PREFIX || !parts[1] || !parts[2]) {
    throw new LicenceError("this is not a Pegbar licence key");
  }
  const [prefix, payload, signature] = parts;
  let signatureBytes;
  let payloadBytes;
  try {
    signatureBytes = fromBase64(signature);
    payloadBytes = fromBase64(payload);
  } catch {
    throw new LicenceError("the licence key is damaged");
  }
  const verifying = await importPublicKey(publicKey);
  const valid = await crypto.subtle.verify(
    { name: "Ed25519" },
    verifying,
    signatureBytes,
    encoder.encode(payload),
  );
  if (!valid) throw new LicenceError("this licence key is not valid");
  const licence = JSON.parse(decoder.decode(payloadBytes));
  if (prefix !== LICENCE_PREFIX || !licence || typeof licence !== "object") {
    throw new LicenceError("the licence key is damaged");
  }
  if (!TIERS.includes(licence.tier) || typeof licence.id !== "string" || !licence.id) {
    throw new LicenceError("the licence key is damaged");
  }
  if (licence.expiresUnix !== null && !Number.isSafeInteger(licence.expiresUnix)) {
    throw new LicenceError("the licence key is damaged");
  }
  if (licence.expiresUnix !== null && nowUnix > licence.expiresUnix) {
    throw new LicenceError("this licence has expired; renew it to keep Pro features");
  }
  return licence;
}

/** Strip what terminals and email clients add around a pasted key. */
export function cleanLicenceKey(key) {
  return String(key || "").trim();
}
