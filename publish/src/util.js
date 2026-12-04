// Small shared helpers. Nothing here reaches the network or the database.

const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** The address as we store and compare it, or "" when it is not a usable address. */
export function normalizeEmail(address) {
  const email = String(address || "").trim().toLowerCase();
  if (!email || email.length > 254 || !EMAIL.test(email)) return "";
  return email;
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

/** The date part of a Unix timestamp, for a person to read. */
export function utcDay(unix) {
  if (unix === null || unix === undefined) return "";
  return new Date(unix * 1000).toISOString().slice(0, 10);
}

export function htmlEscape(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Today, in Unix seconds. */
export const nowUnix = () => Math.floor(Date.now() / 1000);
