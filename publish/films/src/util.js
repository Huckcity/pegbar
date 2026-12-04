// Small shared helpers. Nothing here reaches the network or the database.

/** An error the router turns into a response; `status` is HTTP. */
export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    Object.assign(this, extra);
  }
}

export const nowUnix = () => Math.floor(Date.now() / 1000);

/** Cloudflare sets cf-connecting-ip; tests pass it too. */
export const callerIp = (request) => request.headers.get("cf-connecting-ip") || "local";

export function htmlEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** base64url of a byte array, without padding. */
export function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** An unguessable URL-safe token of `size` random bytes. */
export function randomToken(size) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A fixed-length comparison that does not stop at the first differing byte. */
export function safeEqual(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  let different = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    different |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return different === 0;
}

/** Text as we store and show it: controls are spaces, trimmed, capped. */
export function cleanText(value, maximum) {
  return String(value ?? "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, maximum);
}

/** A readable slug from a title; a random suffix is added by the caller. */
export function slugify(title) {
  return (
    String(title)
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/g, "") || "film"
  );
}

/** Milliseconds as a running time a person reads: 0:12, 1:02:03. */
export function formatDuration(durationMs) {
  const total = Math.max(0, Math.round(Number(durationMs || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  if (hours) return `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`;
  return `${minutes}:${seconds}`;
}
