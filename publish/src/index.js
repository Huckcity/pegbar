// Pegbar's licence Worker.
//
//   GET  /                 a small shop front (the product page links to the payment links)
//   POST /api/checkout     start a Stripe Checkout Session for Pro or Studio
//   GET  /claim            show a paid licence's key once, then its status
//   POST /api/stripe       signed Stripe webhooks: issue, renew, cancel
//   POST /api/licence      email the keys bought with an address
//   GET  /licence          the lost-key form
//   GET  /api/health       configuration and signing self-check
//
// Every endpoint has a fixed-window rate limit in D1. The key is signed on demand from
// the licence row; D1 never stores a key.

import {
  accountById,
  accountByEmail,
  applySubscription,
  cancelSubscription,
  claimEmailRevision,
  claimLicence,
  databaseOk,
  findOrCreateAccount,
  licenceBySession,
  licencesForAccount,
  markEmailed,
  markInvoiceFailed,
  rateLimit,
  rateLimitCount,
  rateLimitHit,
  recordEmailMessage,
  recordEvent,
  recordPurchase,
  releaseEmailRevision,
  revisionOf,
  revokeLicenceByPaymentIntent,
  revokeLicenceBySubscription,
} from "./db.js";
import { keyFor, MailError, sendKeysEmail } from "./email.js";
import { importPrivateKey, signLicence, toBase64Url, verifyLicence } from "./licence.js";
import { claimBootPage, claimPage, errorPage, landingPage, resendPage } from "./pages.js";
import {
  cancelRemoteSubscription,
  createCheckoutSession,
  getInvoice,
  getSession,
  getSubscription,
  idOf,
  isLiveStripeKey,
  plansFrom,
  purchaseFromSession,
  SESSION_RE,
  termsOf,
  verifyStripeSignature,
} from "./stripe.js";
import { nowUnix, normalizeEmail } from "./util.js";

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

const MAX_BODY = 16 * 1024;
const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "permissions-policy": "interest-cohort=()",
};

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" },
  });

const html = (result) =>
  new Response(result.html, {
    status: result.status || 200,
    headers: {
      ...SECURITY_HEADERS,
      ...(result.csp ? { "content-security-policy": result.csp } : {}),
      "content-type": "text/html; charset=utf-8",
    },
  });

const redirect = (location) =>
  new Response(null, { status: 303, headers: { ...SECURITY_HEADERS, location } });

const text = (body, status = 200) =>
  new Response(body, {
    status,
    headers: { ...SECURITY_HEADERS, "content-type": "text/plain; charset=utf-8" },
  });

function methodNotAllowed(allow) {
  return new Response("Method not allowed", {
    status: 405,
    headers: { ...SECURITY_HEADERS, allow, "content-type": "text/plain; charset=utf-8" },
  });
}

const callerIp = (request) => request.headers.get("cf-connecting-ip") || "local";

async function limit(env, bucket, maximum, windowSeconds, now) {
  const result = await rateLimit(env.DB, bucket, maximum, windowSeconds, now);
  if (result.limited) {
    throw Object.assign(new HttpError(429, "Too many requests. Wait a moment and try again."), {
      retryAfter: result.retryAfter,
    });
  }
}

async function emailBucket(email) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`pegbar-resend:${email}`),
  );
  return toBase64Url(new Uint8Array(digest)).slice(0, 22);
}

function crossOrigin(request, url) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin !== url.origin;
  } catch {
    return true;
  }
}

async function readLimited(request, maximum) {
  const size = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(size) && size > maximum) {
    throw new HttpError(413, "That request is too large.");
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maximum) {
      await reader.cancel();
      throw new HttpError(413, "That request is too large.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

const readBody = (request) => readLimited(request, MAX_BODY);

async function submission(request) {
  const type = String(request.headers.get("content-type") || "");
  const isJson = type.includes("application/json");
  const isForm = type.includes("application/x-www-form-urlencoded");
  if (!isJson && !isForm) {
    throw new HttpError(415, "Send a form or JSON.");
  }
  const raw = await readBody(request);
  if (isJson) {
    try {
      return { data: JSON.parse(raw), json: true };
    } catch {
      throw new HttpError(400, "That request was not valid JSON.");
    }
  }
  const data = {};
  for (const [name, value] of new URLSearchParams(raw)) data[name] = value;
  return { data, json: false };
}

const wantsJson = (request, parsed) =>
  parsed?.json || String(request.headers.get("accept") || "").includes("application/json");

function failure(error, wantsJson) {
  const status = Number(error?.status) || 500;
  const message =
    error?.name === "MailError"
      ? status === 503
        ? String(error.message)
        : "We could not send the email. Try again shortly."
      : error?.name === "StripeError" && status === 502
        ? String(error.message)
        : status >= 500
          ? "Something went wrong on our side. Try again in a moment."
          : String(error?.message || "That request could not be answered.");
  let response;
  const exposeStripe = error?.name === "StripeError" && status === 502;
  const title =
    status === 404
      ? "Not found"
      : status === 429
        ? "Slow down"
        : exposeStripe
          ? "We could not read your purchase"
          : status >= 500
            ? "Something went wrong"
            : "That did not work";
  if (wantsJson) response = json({ ok: false, error: message }, status);
  else response = html(errorPage(status, title, message));
  if (error?.retryAfter) response.headers.set("retry-after", String(error.retryAfter));
  return response;
}

/**
 * The account a paid checkout belongs to is the address Stripe collected at payment.
 * A client_reference_id is only a hint: it may be honoured when it names an existing
 * account with the same email. An appended reference on a payment link cannot send a
 * victim's licence to the attacker because the payer's email decides the account.
 */
async function accountForPurchase(env, purchase, now) {
  let account = null;
  if (purchase.accountId) {
    const referenced = await accountById(env.DB, purchase.accountId);
    if (referenced && referenced.email === purchase.email) account = referenced;
  }
  if (!account) account = await findOrCreateAccount(env.DB, purchase.email, now);
  if (!account) throw new HttpError(422, "The buyer's email address is missing from this checkout.");
  purchase.email = account.email;
  return account;
}

/** Fetch the session from Stripe, check it is paid, and store its licence. */
async function fulfilCheckout(env, sessionId, now, fetchFn) {
  const session = await getSession(env, sessionId, fetchFn);
  const purchase = await purchaseFromSession(env, session, fetchFn, now);
  const account = await accountForPurchase(env, purchase, now);
  const licence = await recordPurchase(env.DB, purchase, account.id, now);
  if (!licence) throw new HttpError(500, "The licence could not be stored.");
  return { session, purchase, account, licence };
}

/**
 * Email a key when this exact revision has not been emailed. Returns a message id, or
 * null when there is nothing to send. A provider failure is thrown so the webhook
 * answers 500 and Stripe retries; the licence row is already stored, so a retry is safe.
 */
async function emailLicence(env, licence) {
  if (!env.EMAIL || licence.status !== "active" || licence.revoked_unix) return null;
  const revision = revisionOf(licence);
  const claimed = await claimEmailRevision(env.DB, licence.id, revision, nowUnix());
  if (!claimed) return null;
  try {
    const key = await keyFor(env, claimed);
    const messageId = await sendKeysEmail(env, claimed.checkout_email, [{ licence: claimed, key }]);
    await recordEmailMessage(env.DB, claimed.id, messageId, nowUnix());
    return messageId;
  } catch (error) {
    await releaseEmailRevision(env.DB, licence.id, revision, nowUnix());
    throw error;
  }
}

/** The buyer-readable status of a licence after a claim. */
async function claimResult(env, sessionId, now, fetchFn) {
  // A licence that has already been minted is answered from D1. That keeps a
  // cancellation's status page working after Stripe stops calling the subscription
  // active, and avoids one Stripe read per refresh.
  let licence = await licenceBySession(env.DB, sessionId);
  if (!licence) {
    licence = (await fulfilCheckout(env, sessionId, now, fetchFn)).licence;
  }
  if (licence.status !== "active") {
    return { licence, key: "", claimed: false, message: "" };
  }
  const claimed = await claimLicence(env.DB, licence.id, now);
  if (!claimed) return { licence, key: "", claimed: true, message: "" };
  return { licence, key: await keyFor(env, licence), claimed: true, message: "" };
}

async function checkout(request, env, url, now, fetchFn, parsed) {
  if (crossOrigin(request, url)) throw new HttpError(403, "This form must come from Pegbar.");
  await limit(env, `checkout:${callerIp(request)}`, 10, 60, now);
  await limit(env, "checkout-global", 120, 60, now);
  const data = parsed.data || {};
  const plan = String(data.plan || "");
  const email = normalizeEmail(data.email);
  if (!email) throw new HttpError(400, "Enter a valid email address.");
  const seats = plan === "studio" ? Number(data.seats ?? 1) : 1;
  if (!Number.isInteger(seats) || seats < 1 || seats > 100) {
    throw new HttpError(400, "Studio seats must be a whole number from 1 to 100.");
  }
  if (!["pro", "studio"].includes(plan)) throw new HttpError(400, "Choose Pro or Studio.");
  const account = await findOrCreateAccount(env.DB, email, now);
  if (!account) throw new HttpError(400, "Enter a valid email address.");
  const idempotencyKey = `pegbar-checkout:${account.id}:${plan}:${seats}:${Math.floor(now / 300)}`;
  const session = await createCheckoutSession(env, {
    plan,
    seats,
    email,
    accountId: account.id,
    origin: url.origin,
    fetchFn,
    idempotencyKey,
  });
  if (!session?.url) throw new HttpError(502, "Stripe did not return a checkout page.");
  if (parsed.json) return json({ ok: true, url: session.url });
  return redirect(session.url);
}

async function licenceResend(request, env, url, now, parsed) {
  if (crossOrigin(request, url)) throw new HttpError(403, "This form must come from Pegbar.");
  const data = parsed.data || {};
  const email = normalizeEmail(data.email);
  if (!email) throw new HttpError(400, "Enter a valid email address.");
  await limit(env, `resend-ip:${callerIp(request)}`, 10, 3600, now);
  await limit(env, "resend-global", 100, 3600, now);
  if (!env.EMAIL) throw new MailError("Email is not set up on this deployment yet.", 503);
  const account = await accountByEmail(env.DB, email);
  const licences = account ? await licencesForAccount(env.DB, account.id) : [];
  const eligible = licences.filter((licence) => !licence.revoked_unix);
  if (!account || !eligible.length) {
    if (parsed.json) return json({ ok: true }, 202);
    return redirect("/licence?sent=1");
  }
  // Anti-spam is a ceiling on messages actually sent to one address, not on attempts
  // by anyone who knows the address. The per-IP and global buckets above are the
  // request limits; this one never makes a first request fail.
  const emailLimit = `resend-email:${await emailBucket(email)}`;
  if ((await rateLimitCount(env.DB, emailLimit, 3600, now)) >= 3) {
    if (parsed.json) return json({ ok: true }, 202);
    return redirect("/licence?sent=1");
  }
  const items = [];
  for (const licence of eligible) items.push({ licence, key: await keyFor(env, licence) });
  const messageId = await sendKeysEmail(env, account.email, items, { again: true });
  await rateLimitHit(env.DB, emailLimit, 3600, now);
  for (const licence of eligible) {
    await markEmailed(env.DB, licence.id, revisionOf(licence), messageId, now);
  }
  if (parsed.json) return json({ ok: true }, 202);
  return redirect("/licence?sent=1");
}

/** Revoke the licence a refunded or disputed charge paid for, and cancel Studio there. */
async function revokeForCharge(env, charge, now, fetchFn) {
  const paymentIntent = idOf(charge.payment_intent);
  let licence = await revokeLicenceByPaymentIntent(env.DB, paymentIntent, now);
  let subscriptionId = licence?.stripe_subscription_id || "";
  if (!licence) {
    const invoiceId = idOf(charge.invoice);
    if (invoiceId) {
      const invoice = await getInvoice(env, invoiceId, fetchFn);
      subscriptionId = idOf(invoice.subscription);
      licence = await revokeLicenceBySubscription(env.DB, subscriptionId, now);
    }
  }
  if (licence?.stripe_subscription_id) subscriptionId = licence.stripe_subscription_id;
  if (subscriptionId) {
    try {
      await cancelRemoteSubscription(env, subscriptionId, fetchFn);
    } catch (error) {
      if (error?.status !== 404) throw error;
    }
  }
  return licence;
}

async function webhook(request, env, now, fetchFn) {
  await limit(env, `stripe:${callerIp(request)}`, 600, 60, now);
  let raw;
  try {
    raw = await readLimited(request, 1_000_000);
  } catch (error) {
    if (error?.status === 413) return text("too large", 413);
    throw error;
  }
  const secret = String(env.STRIPE_WEBHOOK_SECRET || "");
  if (!(await verifyStripeSignature(raw, request.headers.get("stripe-signature"), secret, now))) {
    return text("bad signature", 400);
  }
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return text("bad event", 400);
  }
  if (!event || typeof event.id !== "string" || typeof event.type !== "string") {
    return text("bad event", 400);
  }
  const live = String(env.LIVEMODE) === "true";
  if (Boolean(event.livemode) !== live) return text("ignored: other mode", 200);
  const object = event.data?.object || {};
  let outcome = "ignored";

  try {
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      if (!object.id || typeof object.id !== "string") {
        outcome = "ignored: no session";
      } else {
        try {
          const result = await fulfilCheckout(env, object.id, now, fetchFn);
          await emailLicence(env, result.licence);
          outcome = `issued ${result.licence.id}`;
        } catch (error) {
          if (error?.status === 402) outcome = "ignored: not paid yet";
          else if (error?.status === 403 || error?.status === 404 || error?.status === 422) {
            outcome = `ignored: ${error.message}`;
          } else throw error;
        }
      }
    } else if (event.type === "customer.subscription.updated") {
      const subscriptionId = idOf(object);
      if (!subscriptionId) {
        outcome = "ignored: no subscription";
      } else {
        const subscription = await getSubscription(env, subscriptionId, fetchFn);
        const terms = termsOf(subscription, env);
        const plans = plansFrom(env);
        if (!terms || !plans.studio.price || terms.price !== plans.studio.price) {
          outcome = "ignored: other product";
        } else {
          const licence = await applySubscription(env.DB, subscriptionId, terms, terms.status, now);
          if (!licence) outcome = "ignored: no licence yet";
          else {
            await emailLicence(env, licence);
            outcome = `${licence.status} ${licence.id}`;
          }
        }
      }
    } else if (event.type === "customer.subscription.deleted") {
      const subscriptionId = idOf(object);
      const licence = subscriptionId ? await cancelSubscription(env.DB, subscriptionId, now) : null;
      outcome = licence ? `cancelled ${licence.id}` : "ignored: no licence";
    } else if (event.type === "charge.refunded" || event.type === "charge.dispute.created") {
      if (event.type === "charge.refunded" && !object.refunded && !(Number(object.amount_refunded) > 0)) {
        outcome = "ignored: not refunded";
      } else {
        const licence = await revokeForCharge(env, object, now, fetchFn);
        outcome = licence ? `revoked ${licence.id}` : "ignored: no licence for that payment";
      }
    } else if (event.type === "invoice.payment_failed") {
      const subscriptionId = idOf(object.subscription);
      const licence = subscriptionId ? await markInvoiceFailed(env.DB, subscriptionId, now) : null;
      outcome = licence ? `past_due ${licence.id}` : "ignored: no licence";
    }
  } catch (error) {
    console.error(`webhook ${event.type} failed: ${error?.detail || error?.message || error}`);
    return text("error", error?.status && error.status < 500 ? 400 : 500);
  }

  const fresh = await recordEvent(env.DB, event, outcome, now);
  if (!fresh) return text("duplicate", 200);
  return text(outcome, 200);
}

async function health(env, now, ip) {
  await limit(env, `health:${ip}`, 30, 60, now);
  const checks = {
    database: await databaseOk(env.DB),
    stripe_key: Boolean(env.STRIPE_SECRET_KEY),
    webhook_secret: Boolean(env.STRIPE_WEBHOOK_SECRET),
    signing: false,
    email: Boolean(env.EMAIL),
    // Pro is the plan on sale; a Studio price is optional until Studio unlocks something.
    prices: Boolean(env.STRIPE_PRICE_PRO),
    origin: Boolean(env.PUBLIC_ORIGIN),
    live_key_refused: !(isLiveStripeKey(env.STRIPE_SECRET_KEY) && String(env.LIVEMODE) !== "true"),
  };
  try {
    const privateKey = String(env.LICENCE_PRIVATE_KEY || "");
    const publicKey = String(env.LICENCE_PUBLIC_KEY || "");
    if (privateKey && publicKey) {
      const sample = {
        id: "lic_health",
        tier: "pro",
        subject: "health",
        seats: 1,
        issuedUnix: 0,
        expiresUnix: null,
      };
      const key = await signLicence(sample, await importPrivateKey(privateKey));
      const back = await verifyLicence(key, publicKey, 0);
      checks.signing = back.id === "lic_health";
    }
  } catch {
    checks.signing = false;
  }
  const ok = Object.values(checks).every(Boolean);
  return json({ ok, checks }, ok ? 200 : 503);
}

export async function handle(request, env, ctx = {}, deps = {}) {
  const now = (deps.now || nowUnix)();
  const fetchFn = deps.fetch || fetch;
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  try {
    if (path === "/") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      await limit(env, `landing:${callerIp(request)}`, 120, 60, now);
      return html(landingPage(env));
    }
    if (path === "/licence") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      await limit(env, `lost:${callerIp(request)}`, 60, 60, now);
      return html(resendPage({ done: url.searchParams.get("sent") === "1" }));
    }
    if (path === "/api/checkout") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      let parsed;
      try {
        parsed = await submission(request);
        return await checkout(request, env, url, now, fetchFn, parsed);
      } catch (error) {
        return failure(error, wantsJson(request, parsed));
      }
    }
    if (path === "/api/licence") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      let parsed;
      try {
        parsed = await submission(request);
        return await licenceResend(request, env, url, now, parsed);
      } catch (error) {
        const asJson = wantsJson(request, parsed);
        if (!asJson) {
          const message =
            error?.name === "MailError"
              ? Number(error.status) === 503
                ? String(error.message)
                : "We could not send the email. Try again shortly."
              : error?.message || "Try again.";
          const result = resendPage({ done: Boolean(parsed), message });
          result.status = Number(error?.status) || 500;
          return html(result);
        }
        return failure(error, true);
      }
    }
    if (path === "/claim") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      await limit(env, `claim:${callerIp(request)}`, 30, 60, now);
      const sessionId = url.searchParams.get("session_id") || "";
      if (!sessionId) {
        const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
        return html(claimBootPage(nonce));
      }
      if (!SESSION_RE.test(sessionId)) throw new HttpError(400, "That claim link is not valid.");
      try {
        const result = await claimResult(env, sessionId, now, fetchFn);
        return html(claimPage(result));
      } catch (error) {
        return failure(error, false);
      }
    }
    if (path === "/api/claim") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      await limit(env, `claim:${callerIp(request)}`, 30, 60, now);
      let parsed;
      try {
        parsed = await submission(request);
        const sessionId = String(parsed.data?.session_id || "");
        if (!SESSION_RE.test(sessionId)) throw new HttpError(400, "That claim link is not valid.");
        const result = await claimResult(env, sessionId, now, fetchFn);
        return html(claimPage(result));
      } catch (error) {
        return failure(error, false);
      }
    }
    if (path === "/api/stripe") {
      if (request.method !== "POST") return methodNotAllowed("POST");
      return await webhook(request, env, now, fetchFn);
    }
    if (path === "/api/health") {
      if (request.method !== "GET") return methodNotAllowed("GET");
      return await health(env, now, callerIp(request));
    }
    return html(errorPage(404, "Not found", "There is nothing at that address."));
  } catch (error) {
    console.error(`request ${path} failed: ${error?.detail || error?.message || error}`);
    const response = failure(
      error,
      String(request.headers.get("accept") || "").includes("application/json"),
    );
    if (error?.retryAfter) response.headers.set("retry-after", String(error.retryAfter));
    return response;
  }
}

export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx);
  },
};
