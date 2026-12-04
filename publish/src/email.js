// The key email. The key is signed from the licence row each time, so no key is ever
// stored. The address is the one Stripe took at checkout; nothing in the message can
// redirect it.

import { importPrivateKey, signLicence } from "./licence.js";
import { htmlEscape, utcDay } from "./util.js";

export class MailError extends Error {
  constructor(message, status = 503) {
    super(message);
    this.name = "MailError";
    this.status = status;
  }
}

const TIER_NAMES = { pro: "Pro", studio: "Studio" };

/** The payload `crates/pegbar-core/src/licence.rs` verifies. Subject is the account id. */
export function payloadFor(licence) {
  return {
    id: licence.id,
    tier: licence.tier,
    subject: licence.account_id,
    seats: Number(licence.seats),
    issuedUnix: Number(licence.issued_unix),
    expiresUnix: licence.expires_unix === null ? null : Number(licence.expires_unix),
  };
}

export async function keyFor(env, licence) {
  const privateKey = String(env.LICENCE_PRIVATE_KEY || "");
  if (!privateKey) throw new MailError("The licence service is not configured yet.", 500);
  return signLicence(payloadFor(licence), await importPrivateKey(privateKey));
}

function describe(licence) {
  const name = TIER_NAMES[licence.tier] || licence.tier;
  const seats = `${licence.seats} seat${Number(licence.seats) === 1 ? "" : "s"}`;
  if (licence.status === "cancelled") {
    return `${name}, ${seats}, ended ${utcDay(licence.expires_unix)}`;
  }
  if (licence.expires_unix === null) return `${name}, ${seats}, no expiry`;
  return `${name}, ${seats}, valid until ${utcDay(licence.expires_unix)}`;
}

/**
 * Send one or more signed keys to the address that bought them. Throws MailError when
 * the deployment has no mailer or the provider refuses; the caller decides how much of
 * that to show.
 */
export async function sendKeysEmail(env, to, items, { again = false } = {}) {
  if (!env.EMAIL) throw new MailError("Email is not set up on this deployment yet.", 503);
  const from = String(env.EMAIL_FROM || "").trim();
  if (!from) throw new MailError("The licence service is not configured yet.", 500);
  const origin = String(env.PUBLIC_ORIGIN || "").replace(/\/+$/, "");
  const anyActive = items.some(({ licence }) => licence.status === "active");
  const many = items.length > 1;
  const subject = !anyActive
    ? "Your Pegbar licence has ended"
    : many
      ? "Your Pegbar licence keys"
      : again
        ? "Your Pegbar licence key, sent again"
        : "Your Pegbar licence key";
  const lines = items.flatMap(({ licence, key }) => [
    key,
    `(${describe(licence)})`,
    "",
  ]);
  const text = [
    !anyActive
      ? "Your Pegbar licence has ended. Here is the last key for your records; it no longer unlocks the paid features."
      : many
        ? "Here are the Pegbar licence keys bought with this address."
        : again
          ? "Here is your Pegbar licence key again."
          : "Thank you for buying Pegbar. Here is your licence key.",
    "",
    ...lines,
    "Open Pegbar, choose Licence, and paste the key. The key is checked on your own machine,",
    "so it keeps working without an internet connection until the date shown.",
    "",
    origin ? `Lost this email? Get it again at ${origin}/licence` : "",
    "Questions: reply to this email or write to adam@algd.store.",
    "",
    "Pegbar is sold by ALGD LTD, company number NI744090,",
    "121 Glencam Road, Omagh, Tyrone, BT79 7HB, United Kingdom.",
  ]
    .join("\n");
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:16px;line-height:1.55;color:#1c2126;max-width:640px">
<p>${htmlEscape(
    !anyActive
      ? "Your Pegbar licence has ended. Here is the last key for your records; it no longer unlocks the paid features."
      : many
        ? "Here are the Pegbar licence keys bought with this address."
        : again
          ? "Here is your Pegbar licence key again."
          : "Thank you for buying Pegbar. Here is your licence key.",
  )}</p>
${items
  .map(
    ({ licence, key }) => `<pre style="white-space:pre-wrap;word-break:break-all;background:#1c2126;color:#eef0ea;padding:14px 16px;border-radius:8px;font-size:13px">${htmlEscape(key)}</pre><p style="color:#5d666e;font-size:13px;margin-top:-6px">${htmlEscape(describe(licence))}</p>`,
  )
  .join("")}
<p>Open Pegbar, choose Licence, and paste the key. The key is checked on your own machine, so it keeps working without an internet connection until the date shown.</p>
${origin ? `<p>Lost this email? <a href="${htmlEscape(origin)}/licence">Get it again</a>.</p>` : ""}
<p>Questions: reply to this email or write to <a href="mailto:adam@algd.store">adam@algd.store</a>.</p>
<p style="color:#5d666e;font-size:13px">Pegbar is sold by ALGD LTD, company number NI744090, 121 Glencam Road, Omagh, Tyrone, BT79 7HB, United Kingdom.</p>
</div>`;
  let result;
  try {
    result = await env.EMAIL.send({
      to,
      from,
      ...(env.EMAIL_REPLY_TO ? { replyTo: String(env.EMAIL_REPLY_TO) } : {}),
      subject,
      text,
      html,
    });
  } catch (error) {
    const detail = error && typeof error === "object" && "message" in error ? error.message : String(error);
    const refused = new MailError("We could not send the email. Try again shortly.", 502);
    refused.detail = String(detail).slice(0, 300);
    throw refused;
  }
  return result?.messageId || "";
}

export { describe };
