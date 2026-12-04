// Server-rendered pages. No script runs on these pages, and every value is escaped.
// A key appears once in the claim page's text and is never put in a link or an attribute.

import { htmlEscape, utcDay } from "./util.js";

const STYLE = `
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #f3f1ea; color: #1c2126;
    font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 680px; margin: 0 auto; padding: 48px 22px 72px; }
  h1 { font-size: 30px; line-height: 1.15; letter-spacing: -0.02em; margin: 0 0 8px; }
  h2 { font-size: 19px; margin: 32px 0 8px; }
  p { margin: 0 0 14px; }
  .lede { color: #5d666e; font-size: 17px; }
  .card { background: #fffdf8; border: 1px solid #d8d3c7; border-radius: 10px;
    padding: 22px; margin: 22px 0; box-shadow: 0 1px 0 #fff inset; }
  .key { white-space: pre-wrap; word-break: break-all; background: #1c2126; color: #eef0ea;
    padding: 16px; border-radius: 8px; font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
    border-left: 3px solid #c8452e; margin: 10px 0 14px; }
  .muted { color: #5d666e; font-size: 14px; }
  .bad { color: #a3261b; }
  label { display: block; font-weight: 600; margin: 14px 0 4px; }
  input { width: 100%; max-width: 420px; padding: 9px 11px; border: 1px solid #b9b2a3;
    border-radius: 6px; background: #fff; font: inherit; }
  .row { display: flex; gap: 10px; flex-wrap: wrap; align-items: end; }
  .row > div { flex: 1 1 180px; }
  button { margin-top: 14px; padding: 10px 18px; border: 0; border-radius: 6px;
    background: #1c2126; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button:hover { background: #333b42; }
  a.button { display: inline-block; margin-top: 6px; padding: 10px 18px; border-radius: 6px;
    background: #1c2126; color: #fff; font-weight: 600; text-decoration: none; }
  a.button:hover { background: #333b42; }
  a { color: #9b3a2b; }
  ul { padding-left: 20px; }
  li { margin: 6px 0; }
  footer { margin-top: 38px; color: #5d666e; font-size: 12px; border-top: 1px solid #d8d3c7;
    padding-top: 14px; }
  .pill { display: inline-block; border: 1px solid #b9b2a3; border-radius: 999px;
    padding: 2px 10px; font-size: 13px; color: #5d666e; margin-left: 6px; }
`;

function page(title, body) {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${htmlEscape(title)} · Pegbar</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
<footer>Pegbar is sold by ALGD LTD, company number NI744090, 121 Glencam Road, Omagh, Tyrone, BT79 7HB, United Kingdom.</footer>
</main>
</body>
</html>`;
}

/** Only a Stripe-hosted payment link is rendered as a buy button. */
function stripeLink(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:" || url.hostname !== "buy.stripe.com") return "";
    return url.href;
  } catch {
    return "";
  }
}

/**
 * The Worker's own small shop front. The product page can link straight to the payment links.
 *
 * A plan is on sale when this deployment has a price for it. Studio unlocks nothing in the
 * application yet, so production carries no Studio price and the page does not offer it.
 */
export function landingPage(env) {
  const pro = stripeLink(env.PAYMENT_LINK_PRO);
  const studio = stripeLink(env.PAYMENT_LINK_STUDIO);
  const studioOnSale = Boolean(String(env.STRIPE_PRICE_STUDIO || ""));
  const proBuy = pro
    ? `<p><a class="button" href="${htmlEscape(pro)}">Buy Pro, £9 once</a></p>
  <p class="muted">The Stripe payment page takes the card and returns you here to show your key once.</p>`
    : `<form method="post" action="/api/checkout">
    <input type="hidden" name="plan" value="pro">
    <label for="pro-email">Email for the receipt and the key</label>
    <input id="pro-email" name="email" type="email" required autocomplete="email" maxlength="254">
    <button type="submit">Buy Pro</button>
  </form>`;
  const studioCard = studioOnSale
    ? `<div class="card">
  <h2>Studio <span class="pill">£12 per seat / month</span></h2>
  <p>Pro for every seat, billed monthly until you cancel.</p>
  ${studio ? `<p><a href="${htmlEscape(studio)}">Buy Studio on the Stripe payment page</a></p>` : ""}
  <form method="post" action="/api/checkout">
    <input type="hidden" name="plan" value="studio">
    <div class="row">
      <div>
        <label for="studio-email">Email for the receipt and the key</label>
        <input id="studio-email" name="email" type="email" required autocomplete="email" maxlength="254">
      </div>
      <div>
        <label for="studio-seats">Seats</label>
        <input id="studio-seats" name="seats" type="number" min="1" max="100" value="1" required>
      </div>
    </div>
    <button type="submit">Buy Studio</button>
  </form>
</div>`
    : "";
  return {
    title: "Buy Pegbar",
    html: page(
      "Buy Pegbar",
      `<h1>Buy Pegbar</h1>
<p class="lede">The whole studio is free. Pro is £9 once, with no subscription. The key is checked on your own machine.</p>
<div class="card">
  <h2>Pro <span class="pill">£9 once</span></h2>
  <p>Exports with no Pegbar mark, up to 2160 pixels high. The free studio exports up to 720 pixels high with the mark.</p>
  ${proBuy}
</div>
${studioCard}
<p class="muted">Already bought? <a href="/licence">Get your key again</a>.</p>`,
    ),
  };
}

function statusLine(licence) {
  if (licence.revoked_unix) return `<p class="bad">This licence was refunded or disputed on ${htmlEscape(utcDay(licence.revoked_unix))}. Its key no longer unlocks the paid features.</p>`;
  if (licence.status === "cancelled") return `<p class="bad">This licence was cancelled on ${htmlEscape(utcDay(licence.expires_unix))}. Its key no longer unlocks the paid features.</p>`;
  if (licence.status === "past_due") return `<p class="bad">The last payment did not go through. The key works until ${htmlEscape(utcDay(licence.expires_unix))}; update the card to keep it.</p>`;
  if (licence.expires_unix === null) return `<p class="muted">Pro, no expiry.</p>`;
  return `<p class="muted">Active until ${htmlEscape(utcDay(licence.expires_unix))}.</p>`;
}

/** The one-time key page. `key` is present only on the first claim. */
export function claimPage({ licence, key, claimed, message }) {
  const title = key ? "Your Pegbar licence key" : "Your Pegbar licence";
  const ended = licence.status !== "active";
  const keyBlock = key
    ? `<pre class="key" id="licence-key">${htmlEscape(key)}</pre>
<p class="muted">This key is shown once. Copy it now; if you lose it, ask for it again below.</p>`
    : ended
      ? `<p class="muted">There is no key to show because this licence has ended.</p>`
      : `<p>This key was already shown once. If you need it again, enter the email you paid with and we will send it.</p>`;
  return {
    title,
    html: page(
      title,
      `<h1>${htmlEscape(title)}</h1>
<p class="lede">${htmlEscape(licence.tier === "studio" ? "Pegbar Studio" : "Pegbar Pro")}, ${htmlEscape(String(licence.seats))} seat${Number(licence.seats) === 1 ? "" : "s"}.</p>
${statusLine(licence)}
${message ? `<p class="bad">${htmlEscape(message)}</p>` : ""}
${keyBlock}
<div class="card">
  <h2>Send it again</h2>
  <form method="post" action="/api/licence">
    <label for="email">Email you paid with</label>
    <input id="email" name="email" type="email" required autocomplete="email" maxlength="254">
    <button type="submit">Email my key</button>
  </form>
  <p class="muted">We only send to the address that bought the licence. <a href="/licence">Another address</a>.</p>
</div>
<h2>Using the key</h2>
<p>Open Pegbar, choose Licence, and paste the key. It is checked on your own machine, so it keeps working offline until the date shown.</p>`,
    ),
  };
}

/**
 * The page Stripe redirects to. The session id arrives in the fragment, which browsers
 * never send in an HTTP request, and a tiny nonce'd script POSTs it to /api/claim.
 * That keeps the bearer capability out of the Worker's request logs and tail consumer.
 */
export function claimBootPage(nonce) {
  const script = `(async () => {
  const view = document.getElementById("view");
  const match = location.hash.match(/^#session_id=(cs_(?:test|live)_[A-Za-z0-9]{10,200})$/);
  history.replaceState(null, "", "/claim");
  if (!match) {
    view.textContent = "This claim link is missing its checkout session. Open the link from your payment confirmation.";
    return;
  }
  try {
    const response = await fetch("/api/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ session_id: match[1] }),
    });
    document.open();
    document.write(await response.text());
    document.close();
  } catch (error) {
    view.textContent = "We could not read your purchase. Try again in a minute.";
  }
})();`;
  return {
    title: "Your Pegbar licence",
    csp: `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    html: page(
      "Your Pegbar licence",
      `<h1>Your Pegbar licence</h1>
<p id="view" class="lede">Reading your purchase…</p>
<noscript><p>This page needs JavaScript to read the checkout session. Open the link from your payment confirmation again, or <a href="/licence">ask for your key by email</a>.</p></noscript>
<script nonce="${htmlEscape(nonce)}">${script}</script>`,
    ),
  };
}

/** The lost-key form and its result. */
export function resendPage({ done = false, message = "" } = {}) {
  const title = "Get your key again";
  return {
    title,
    html: page(
      title,
      `<h1>${title}</h1>
${done ? `<p>If that address bought a licence, its key is on its way. It can take a minute.</p>${message ? `<p class="bad">${htmlEscape(message)}</p>` : ""}` : ""}
${!done && message ? `<p class="bad">${htmlEscape(message)}</p>` : ""}
<div class="card">
  <form method="post" action="/api/licence">
    <label for="email">Email you paid with</label>
    <input id="email" name="email" type="email" required autocomplete="email" maxlength="254">
    <button type="submit">Email my key</button>
  </form>
  <p class="muted">We send only to the address that bought the licence, and only the keys bought with it.</p>
</div>
<p><a href="/">Buy Pegbar</a></p>`,
    ),
  };
}

export function errorPage(status, title, message) {
  return {
    title,
    status,
    html: page(
      title,
      `<h1>${htmlEscape(title)}</h1>
<p class="lede">${htmlEscape(message)}</p>
<p><a href="/">Back to Pegbar</a></p>`,
    ),
  };
}
