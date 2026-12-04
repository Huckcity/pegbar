/**
 * The Ed25519 public key the studio checks licence keys against.
 *
 * `LICENCE_PUBLIC_KEY` is the wire form: 32 raw bytes as base64url with no padding. The publish
 * workstream's proof reads that string; the studio verifies with the decoded bytes.
 *
 * Until the publish workstream issues keys, the key is 32 zero bytes (43 `A`s). No key can
 * verify against it, so the studio runs on the free tier and the licence panel says so.
 */

function decodeBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export const LICENCE_PUBLIC_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export const LICENCE_PUBLIC_KEY_BYTES = decodeBase64Url(LICENCE_PUBLIC_KEY);
