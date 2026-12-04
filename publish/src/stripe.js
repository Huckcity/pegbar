// The Stripe side: starting Checkout Sessions, reading sessions and subscriptions, and
// checking webhook signatures. Production uses a real secret key; a sandbox deployment
// can point STRIPE_API at the CLI-backed proxy in tools/stripe-proxy.mjs and put the
// proxy token in STRIPE_SECRET_KEY. Nothing here ever returns a Stripe error body to a
// buyer: the message is kept for the log.

import { normalizeEmail, safeEqual } from "./util.js";

export const SESSION_RE = /^cs_(test|live)_[A-Za-z0-9]{10,200}$/;
const ID_RE = /^[A-Za-z0-9_]{3,255}$/;
const ACCOUNT_RE = /^pbacct_[A-Za-z0-9_-]{10,64}$/;

/** Every shape of live Stripe key, including the restricted and organisation forms. */
export const isLiveStripeKey = (key) =>
  /^(sk|rk|pk|sk_org)_live_/.test(String(key || ""));

export class StripeError extends Error {
  constructor(message, status = 502, detail = "") {
    super(message);
    this.name = "StripeError";
    this.status = status;
    this.detail = detail;
  }
}

const configured = (env) => String(env.STRIPE_SECRET_KEY || "").trim();

function apiBase(env) {
  return String(env.STRIPE_API || "https://api.stripe.com").replace(/\/+$/, "");
}

/**
 * One Stripe API request. `path` starts with /v1/. `form` is a plain object of
 * bracket-notation fields for a POST. A 404 stays a 404 so the claim page can say the
 * checkout session does not exist; every other upstream failure is a 502.
 */
export async function stripeRequest(env, fetchFn, method, path, { form = null, idempotencyKey = "" } = {}) {
  const key = configured(env);
  if (!key) throw new StripeError("The licence service is not configured yet.", 500);
  if (isLiveStripeKey(key) && String(env.LIVEMODE) !== "true") {
    throw new StripeError("The licence service is not configured yet.", 500);
  }
  const headers = {
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
  };
  const base = apiBase(env);
  if (!/^https:\/\//i.test(base) && !/^http:\/\/127\.0\.0\.1(?::\d+)?$/i.test(base)) {
    throw new StripeError("The licence service is not configured yet.", 500);
  }
  let host;
  try {
    host = new URL(base).hostname;
  } catch {
    throw new StripeError("The licence service is not configured yet.", 500);
  }
  if (!(host === "api.stripe.com" || host.endsWith(".trycloudflare.com") || host === "127.0.0.1" || host === "localhost")) {
    throw new StripeError("The licence service is not configured yet.", 500);
  }
  if (idempotencyKey) headers["Idempotency-Key"] = String(idempotencyKey).slice(0, 255);
  if (env.STRIPE_CONTEXT) headers["Stripe-Context"] = String(env.STRIPE_CONTEXT);
  // An organisation key has no account default to fall back on: Stripe refuses a request from
  // one that names no API version.
  if (env.STRIPE_VERSION) headers["Stripe-Version"] = String(env.STRIPE_VERSION);
  let body;
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form).toString();
  }
  let response;
  try {
    response = await fetchFn(`${base}${path}`, {
      method,
      headers,
      ...(body ? { body } : {}),
      ...(typeof AbortSignal !== "undefined" && AbortSignal.timeout
        ? { signal: AbortSignal.timeout(10_000) }
        : {}),
    });
  } catch (error) {
    throw new StripeError("Stripe did not answer. Try again in a minute.", 502, String(error));
  }
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* leave json null; the status and a shortened body are the evidence */
  }
  if (response.status === 404) {
    throw new StripeError("We could not find that checkout session.", 404, text.slice(0, 300));
  }
  if (!response.ok) {
    const detail = json?.error?.message || text;
    throw new StripeError("Stripe did not answer. Try again in a minute.", 502, String(detail).slice(0, 300));
  }
  if (!json) throw new StripeError("Stripe sent an answer we could not read.", 502, text.slice(0, 300));
  return json;
}

const idOf = (value) => (value && typeof value === "object" ? value.id : value) || "";

/** A Checkout Session, with its line items expanded so the price can be checked. */
export function getSession(env, sessionId, fetchFn = fetch) {
  if (!SESSION_RE.test(String(sessionId || ""))) {
    throw new StripeError("We could not find that checkout session.", 404);
  }
  return stripeRequest(
    env,
    fetchFn,
    "GET",
    `/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=line_items`,
  );
}

export function getSubscription(env, subscriptionId, fetchFn = fetch) {
  if (!ID_RE.test(String(subscriptionId || ""))) {
    throw new StripeError("We could not find that subscription.", 404);
  }
  return stripeRequest(env, fetchFn, "GET", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
}

export function getInvoice(env, invoiceId, fetchFn = fetch) {
  if (!ID_RE.test(String(invoiceId || ""))) {
    throw new StripeError("We could not find that invoice.", 404);
  }
  return stripeRequest(env, fetchFn, "GET", `/v1/invoices/${encodeURIComponent(invoiceId)}`);
}

/** Cancel a subscription at Stripe; used when a Studio payment is refunded. */
export function cancelRemoteSubscription(env, subscriptionId, fetchFn = fetch) {
  if (!ID_RE.test(String(subscriptionId || ""))) {
    throw new StripeError("We could not find that subscription.", 404);
  }
  return stripeRequest(env, fetchFn, "DELETE", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`);
}

/** The plan names and prices this deployment sells. */
export function plansFrom(env) {
  return {
    pro: {
      name: "Pro",
      mode: "payment",
      price: String(env.STRIPE_PRICE_PRO || ""),
      seats: 1,
    },
    studio: {
      name: "Studio",
      mode: "subscription",
      price: String(env.STRIPE_PRICE_STUDIO || ""),
      seats: 1,
    },
  };
}

/**
 * Start a Checkout Session for one plan. The account id is generated by this service,
 * never accepted from the caller, and is carried in client_reference_id and metadata.
 * For Studio the same facts go on subscription_data[metadata] because Checkout metadata
 * is not copied to the subscription.
 */
export async function createCheckoutSession(
  env,
  { plan, seats, email, accountId, origin, fetchFn = fetch, idempotencyKey = "" },
) {
  const plans = plansFrom(env);
  const choice = plans[plan];
  if (!choice) throw new StripeError("There is no such plan.", 400);
  if (!choice.price) throw new StripeError("Buying is not open yet.", 503);
  const quantity = plan === "studio" ? Number(seats) : 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
    throw new StripeError("Studio seats must be a whole number from 1 to 100.", 400);
  }
  const base = String(env.PUBLIC_ORIGIN || origin || "").replace(/\/+$/, "");
  if (!base) throw new StripeError("The licence service is not configured yet.", 500);
  const metadata = {
    product: "pegbar",
    plan,
    seats: String(quantity),
    account: accountId,
  };
  const form = {
    mode: choice.mode,
    "line_items[0][price]": choice.price,
    "line_items[0][quantity]": String(quantity),
    success_url: `${base}/claim#session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/#pricing`,
    client_reference_id: accountId,
    customer_email: email,
    "metadata[product]": "pegbar",
    "metadata[plan]": plan,
    "metadata[seats]": String(quantity),
    "metadata[account]": accountId,
    "billing_address_collection": "auto",
  };
  if (plan === "studio") {
    form["subscription_data[metadata][product]"] = "pegbar";
    form["subscription_data[metadata][plan]"] = "studio";
    form["subscription_data[metadata][seats]"] = String(quantity);
    form["subscription_data[metadata][account]"] = accountId;
    form["subscription_data[description]"] = `Pegbar Studio, ${quantity} seat${quantity === 1 ? "" : "s"}`;
  } else {
    form["payment_intent_data[metadata][product]"] = "pegbar";
    form["payment_intent_data[metadata][plan]"] = "pro";
    form["payment_intent_data[metadata][account]"] = accountId;
  }
  return stripeRequest(env, fetchFn, "POST", "/v1/checkout/sessions", { form, idempotencyKey });
}

/** The price id on a Checkout Session's first line item, or "". */
export function sessionPrice(session) {
  const item = session?.line_items?.data?.[0];
  return idOf(item?.price) || "";
}

export function buyerEmail(session) {
  return normalizeEmail(session?.customer_details?.email || session?.customer_email || "");
}

/** A subscription's price, quantity and period, in either shape Stripe sends. */
export function termsOf(subscription, env) {
  const item = subscription?.items?.data?.[0];
  const price = idOf(item?.price);
  if (!price) return null;
  const start = Number(subscription.current_period_start ?? item.current_period_start);
  const end = Number(subscription.current_period_end ?? item.current_period_end);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= 0) return null;
  const quantity = Number(item.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100) return null;
  return {
    price,
    seats: quantity,
    start,
    end,
    status: String(subscription.status || ""),
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
  };
}

/**
 * What a paid Checkout Session bought. Throws a StripeError with a buyer-readable
 * message when it did not buy a Pegbar licence. The caller fetches the session with
 * line items expanded; subscriptions are read back from Stripe so the period and
 * quantity are the authoritative ones.
 */
export async function purchaseFromSession(env, session, fetchFn = fetch, now = Math.floor(Date.now() / 1000)) {
  if (!session || session.object !== "checkout.session") {
    throw new StripeError("This was not a Pegbar checkout.", 403);
  }
  if (session.status !== "complete" || !["paid", "no_payment_required"].includes(session.payment_status)) {
    throw new StripeError("This payment has not completed yet. If you were charged, refresh in a minute.", 402);
  }
  const product = String(session.metadata?.product || "");
  if (product && product !== "pegbar") {
    throw new StripeError("This checkout is not for a Pegbar licence.", 403);
  }
  const plans = plansFrom(env);
  const mode = session.mode;
  if (mode === "payment") {
    const price = sessionPrice(session);
    if (!plans.pro.price || price !== plans.pro.price) {
      throw new StripeError("This checkout is not for a Pegbar licence.", 403);
    }
    const email = buyerEmail(session);
    if (!email) throw new StripeError("The buyer's email address is missing from this checkout.", 422);
    const reference = String(session.client_reference_id || session.metadata?.account || "");
    if (reference && !ACCOUNT_RE.test(reference)) {
      throw new StripeError("This checkout is not for a Pegbar account.", 403);
    }
    return {
      sessionId: String(session.id),
      plan: "pro",
      seats: 1,
      expiresUnix: null,
      email,
      accountId: reference || "",
      subscriptionId: "",
      customerId: idOf(session.customer),
      paymentIntentId: idOf(session.payment_intent),
      invoiceId: idOf(session.invoice),
      issuedUnix: Number(session.created) || now,
      status: "active",
      cancelAtPeriodEnd: false,
    };
  }
  if (mode === "subscription") {
    const subscriptionId = idOf(session.subscription);
    if (!subscriptionId) throw new StripeError("This subscription has not started yet. Refresh in a minute.", 402);
    const subscription = await getSubscription(env, subscriptionId, fetchFn);
    const terms = termsOf(subscription, env);
    if (!terms || !plans.studio.price || terms.price !== plans.studio.price) {
      throw new StripeError("This checkout is not for a Pegbar licence.", 403);
    }
    if (!["active", "trialing"].includes(terms.status)) {
      throw new StripeError("This subscription is not active. If you were charged, refresh in a minute.", 402);
    }
    const email =
      normalizeEmail(subscription.metadata?.email || "") || buyerEmail(session) || "";
    if (!email) throw new StripeError("The buyer's email address is missing from this checkout.", 422);
    const reference = String(
      session.client_reference_id || session.metadata?.account || subscription.metadata?.account || "",
    );
    if (reference && !ACCOUNT_RE.test(reference)) {
      throw new StripeError("This checkout is not for a Pegbar account.", 403);
    }
    return {
      sessionId: String(session.id),
      plan: "studio",
      seats: terms.seats,
      expiresUnix: terms.end,
      email,
      accountId: reference || "",
      subscriptionId,
      customerId: idOf(session.customer) || idOf(subscription.customer),
      paymentIntentId: idOf(session.payment_intent),
      invoiceId: idOf(session.invoice),
      issuedUnix: Number(session.created) || now,
      status: "active",
      cancelAtPeriodEnd: terms.cancelAtPeriodEnd,
    };
  }
  throw new StripeError("This checkout is not for a Pegbar licence.", 403);
}

const hex = (buffer) =>
  [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Verify a Stripe-Signature header over the raw request body. Fails closed: a missing
 * secret, missing header, stale timestamp or wrong signature all return false.
 */
export async function verifyStripeSignature(raw, header, secret, now = Math.floor(Date.now() / 1000), tolerance = 300) {
  if (!secret || !header) return false;
  const parts = {};
  const signatures = [];
  for (const piece of String(header).split(",")) {
    const at = piece.indexOf("=");
    if (at < 0) continue;
    const name = piece.slice(0, at).trim();
    const value = piece.slice(at + 1).trim();
    if (name === "v1") signatures.push(value);
    else parts[name] = value;
  }
  const timestamp = Number(parts.t);
  if (!Number.isInteger(timestamp) || !signatures.length) return false;
  if (Math.abs(now - timestamp) > tolerance) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = hex(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${raw}`)),
  );
  return signatures.some((signature) => safeEqual(signature, expected));
}

/** Tests and local development: a valid Stripe-Signature header. */
export async function signForTest(raw, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = hex(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${raw}`)),
  );
  return `t=${timestamp},v1=${signature}`;
}

export { idOf, ACCOUNT_RE };
