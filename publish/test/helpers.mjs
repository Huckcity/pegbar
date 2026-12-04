// A test world: a real in-memory SQLite database wearing the D1 interface, a fake
// Stripe that speaks just the endpoints this Worker uses, and a mailer that records
// messages instead of sending them.

import { readFileSync } from "node:fs";
import { handle } from "../src/index.js";
import { toBase64Url } from "../src/licence.js";
import { signForTest } from "../src/stripe.js";
import { newD1 } from "./d1.mjs";

export const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
export const T0 = 1_795_000_000;
export const DAY = 86_400;

export async function testKeypair() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return {
    privateKey: Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64"),
    publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
  };
}

const clone = (value) => JSON.parse(JSON.stringify(value));

export async function makeWorld(options = {}) {
  const keys = options.keys || (await testKeypair());
  const db = newD1(SCHEMA);
  const sent = [];
  const calls = [];
  const sessions = new Map();
  const subscriptions = new Map();
  const invoices = new Map();
  let clock = options.clock ?? T0;
  let emailFailures = 0;
  let sequence = 0;
  const suffix = () => String(++sequence).padStart(12, "0");

  const env = {
    DB: db,
    LICENCE_PRIVATE_KEY: keys.privateKey,
    LICENCE_PUBLIC_KEY: keys.publicKey,
    STRIPE_SECRET_KEY: "sk_test_fake",
    STRIPE_WEBHOOK_SECRET: "whsec_test",
    STRIPE_API: "https://api.stripe.com",
    STRIPE_PRICE_PRO: "price_pro",
    STRIPE_PRICE_STUDIO: "price_studio",
    LIVEMODE: "false",
    PUBLIC_ORIGIN: "https://pegbar.test",
    EMAIL_FROM: "Pegbar <licence@pegbar.algd.store>",
    EMAIL_REPLY_TO: "adam@algd.store",
    EMAIL: {
      async send(message) {
        if (emailFailures > 0) {
          emailFailures--;
          throw new Error("mailbox full");
        }
        sent.push(clone(message));
        return { messageId: `msg_${sent.length}` };
      },
    },
    PAYMENT_LINK_PRO: "https://buy.stripe.com/test_pro",
    PAYMENT_LINK_STUDIO: "https://buy.stripe.com/test_studio",
  };

  const jsonResponse = (body, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const fetchFn = async (url, init = {}) => {
    const parsed = new URL(url);
    const path = parsed.pathname;
    const method = init.method || "GET";
    const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : null;
    calls.push({ method, path, form, headers: init.headers || {} });
    if (method === "GET" && path === "/v1/account") {
      return jsonResponse({ id: "acct_test", object: "account" });
    }
    if (method === "POST" && path === "/v1/checkout/sessions") {
      const id = `cs_test_${suffix()}`;
      const mode = form.mode;
      const quantity = Number(form["line_items[0][quantity]"] || 1);
      const price = form["line_items[0][price]"];
      const subscriptionId = mode === "subscription" ? `sub_test_${suffix()}` : null;
      if (subscriptionId) {
        subscriptions.set(subscriptionId, {
          id: subscriptionId,
          object: "subscription",
          status: "active",
          customer: `cus_test_${suffix()}`,
          cancel_at_period_end: false,
          current_period_start: clock,
          current_period_end: clock + 30 * DAY,
          metadata: {
            product: form["subscription_data[metadata][product]"] || "",
            plan: form["subscription_data[metadata][plan]"] || "",
            account: form["subscription_data[metadata][account]"] || "",
          },
          items: {
            data: [
              {
                price: { id: price, object: "price" },
                quantity,
                current_period_start: clock,
                current_period_end: clock + 30 * DAY,
              },
            ],
          },
        });
      }
      const metadata = {};
      for (const [key, value] of Object.entries(form)) {
        const match = key.match(/^metadata\[(.+)\]$/);
        if (match) metadata[match[1]] = value;
      }
      const session = {
        id,
        object: "checkout.session",
        mode,
        status: "open",
        payment_status: "unpaid",
        created: clock,
        customer: `cus_test_${suffix()}`,
        customer_details: { email: form.customer_email },
        customer_email: form.customer_email,
        client_reference_id: form.client_reference_id || null,
        metadata,
        subscription: subscriptionId,
        line_items: { data: [{ price: { id: price, object: "price" }, quantity }] },
      };
      sessions.set(id, session);
      return jsonResponse({ ...session, url: `https://checkout.stripe.com/c/pay/${id}` });
    }
    const sessionMatch = path.match(/^\/v1\/checkout\/sessions\/([^/]+)$/);
    if (method === "GET" && sessionMatch) {
      const session = sessions.get(decodeURIComponent(sessionMatch[1]));
      return session
        ? jsonResponse(clone(session))
        : jsonResponse({ error: { message: "No such checkout.session" } }, 404);
    }
    const subMatch = path.match(/^\/v1\/subscriptions\/([^/]+)$/);
    if (method === "GET" && subMatch) {
      const subscription = subscriptions.get(decodeURIComponent(subMatch[1]));
      return subscription
        ? jsonResponse(clone(subscription))
        : jsonResponse({ error: { message: "No such subscription" } }, 404);
    }
    if (method === "DELETE" && subMatch) {
      const id = decodeURIComponent(subMatch[1]);
      const subscription = subscriptions.get(id);
      if (!subscription) return jsonResponse({ error: { message: "No such subscription" } }, 404);
      const cancelled = { ...subscription, status: "canceled", cancel_at_period_end: false };
      subscriptions.set(id, cancelled);
      return jsonResponse(clone(cancelled));
    }
    const invoiceMatch = path.match(/^\/v1\/invoices\/([^/]+)$/);
    if (method === "GET" && invoiceMatch) {
      const invoice = invoices.get(decodeURIComponent(invoiceMatch[1]));
      return invoice
        ? jsonResponse(clone(invoice))
        : jsonResponse({ error: { message: "No such invoice" } }, 404);
    }
    return jsonResponse({ error: { message: `unhandled ${method} ${path}` } }, 404);
  };

  async function send(path, { method = "GET", body, headers = {}, ip = "203.0.113.10" } = {}) {
    let payload;
    const finalHeaders = { "cf-connecting-ip": ip, ...headers };
    if (body instanceof URLSearchParams) {
      payload = body.toString();
      finalHeaders["content-type"] = "application/x-www-form-urlencoded";
    } else if (body !== undefined) {
      payload = typeof body === "string" ? body : JSON.stringify(body);
      if (!finalHeaders["content-type"]) finalHeaders["content-type"] = "application/json";
    }
    const request = new Request(`https://pegbar.test${path}`, {
      method,
      headers: finalHeaders,
      ...(payload !== undefined ? { body: payload } : {}),
    });
    const response = await handle(request, env, {}, { fetch: fetchFn, now: () => clock });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* html or text */
    }
    return { status: response.status, headers: response.headers, text, json };
  }

  function paidSession({ tier = "pro", email = "buyer@example.com", accountId = "", seats = 1, sessionId, subscriptionId } = {}) {
    const id = sessionId || `cs_test_${suffix()}`;
    const customer = `cus_test_${suffix()}`;
    const paymentIntentId = tier === "pro" ? `pi_test_${suffix()}` : "";
    const invoiceId = tier === "studio" ? `in_test_${suffix()}` : "";
    let subscription = null;
    if (tier === "studio") {
      subscription = subscriptionId || `sub_test_${suffix()}`;
      subscriptions.set(subscription, {
        id: subscription,
        object: "subscription",
        status: "active",
        customer,
        cancel_at_period_end: false,
        current_period_start: clock,
        current_period_end: clock + 30 * DAY,
        metadata: { product: "pegbar", plan: "studio", account: accountId },
        items: {
          data: [
            {
              price: { id: "price_studio", object: "price" },
              quantity: seats,
              current_period_start: clock,
              current_period_end: clock + 30 * DAY,
            },
          ],
        },
      });
      invoices.set(invoiceId, {
        id: invoiceId,
        object: "invoice",
        subscription,
        customer,
        status: "paid",
      });
    }
    const session = {
      id,
      object: "checkout.session",
      mode: tier === "studio" ? "subscription" : "payment",
      status: "complete",
      payment_status: "paid",
      created: clock,
      customer,
      customer_details: { email },
      customer_email: email,
      client_reference_id: accountId || null,
      payment_intent: paymentIntentId || null,
      invoice: invoiceId || null,
      metadata: {
        product: "pegbar",
        plan: tier,
        seats: String(seats),
        ...(accountId ? { account: accountId } : {}),
      },
      subscription,
      line_items: {
        data: [
          {
            price: { id: tier === "studio" ? "price_studio" : "price_pro", object: "price" },
            quantity: tier === "studio" ? seats : 1,
          },
        ],
      },
    };
    sessions.set(id, session);
    return { session, subscriptionId: subscription, paymentIntentId, invoiceId };
  }

  function subscription(id) {
    return subscriptions.get(id);
  }

  function setSubscription(id, patch) {
    const current = subscriptions.get(id);
    if (!current) throw new Error(`no subscription ${id}`);
    const next = { ...current, ...patch };
    subscriptions.set(id, next);
    return next;
  }

  async function webhook(type, object, { id = `evt_test_${suffix()}`, livemode = false } = {}) {
    const raw = JSON.stringify({ id, type, livemode, data: { object } });
    const signature = await signForTest(raw, env.STRIPE_WEBHOOK_SECRET, clock);
    return send("/api/stripe", {
      method: "POST",
      body: raw,
      headers: { "stripe-signature": signature, "content-type": "application/json" },
      ip: "198.51.100.7",
    });
  }

  return {
    env,
    keys,
    db,
    sent,
    calls,
    sessions,
    subscriptions,
    send,
    fetchFn,
    webhook,
    paidSession,
    subscription,
    setSubscription,
    setClock: (value) => {
      clock = value;
    },
    clock: () => clock,
    failEmail: (times = 1) => {
      emailFailures = times;
    },
    removeEmail: () => {
      delete env.EMAIL;
    },
    row: async (sql, ...args) => db.prepare(sql).bind(...args).first(),
    rows: async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results,
  };
}

export const keyPattern = /PEGBAR1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;
export const extractKey = (html) => (String(html).match(keyPattern) || [])[0] || "";

export function decodePayload(key) {
  const payload = String(key).split(".")[1];
  return JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
}

export const keysIn = (message) => [...String(message.text).matchAll(new RegExp(keyPattern, "g"))].map((match) => match[0]);
