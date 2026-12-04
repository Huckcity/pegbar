import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SESSION_RE,
  createCheckoutSession,
  isLiveStripeKey,
  purchaseFromSession,
  signForTest,
  termsOf,
  verifyStripeSignature,
} from "../src/stripe.js";
import { DAY, makeWorld } from "./helpers.mjs";

const ACCOUNT = "pbacct_0123456789abcdef";
const EMAIL = "buyer@example.com";

test("Pro starts a one-off Checkout Session carrying the account and the plan", async () => {
  const world = await makeWorld();
  await createCheckoutSession(world.env, {
    plan: "pro",
    seats: 1,
    email: EMAIL,
    accountId: ACCOUNT,
    origin: "https://pegbar.test",
    fetchFn: world.fetchFn,
  });
  const call = world.calls.at(-1);
  assert.equal(call.method, "POST");
  assert.equal(call.path, "/v1/checkout/sessions");
  assert.equal(call.form.mode, "payment");
  assert.equal(call.form["line_items[0][price]"], "price_pro");
  assert.equal(call.form["line_items[0][quantity]"], "1");
  assert.equal(call.form.client_reference_id, ACCOUNT);
  assert.equal(call.form.customer_email, EMAIL);
  assert.equal(call.form["metadata[product]"], "pegbar");
  assert.equal(call.form["metadata[plan]"], "pro");
  assert.equal(call.form["metadata[account]"], ACCOUNT);
  assert.equal(call.form["payment_intent_data[metadata][account]"], ACCOUNT);
  assert.equal(call.form.success_url, "https://pegbar.test/claim#session_id={CHECKOUT_SESSION_ID}");
  assert.equal(call.form["subscription_data[metadata][account]"], undefined);
});

test("Studio starts a subscription with the seats and subscription metadata", async () => {
  const world = await makeWorld();
  await createCheckoutSession(world.env, {
    plan: "studio",
    seats: 3,
    email: EMAIL,
    accountId: ACCOUNT,
    origin: "https://pegbar.test",
    fetchFn: world.fetchFn,
  });
  const form = world.calls.at(-1).form;
  assert.equal(form.mode, "subscription");
  assert.equal(form["line_items[0][price]"], "price_studio");
  assert.equal(form["line_items[0][quantity]"], "3");
  assert.equal(form.client_reference_id, ACCOUNT);
  assert.equal(form["metadata[seats]"], "3");
  assert.equal(form["subscription_data[metadata][product]"], "pegbar");
  assert.equal(form["subscription_data[metadata][plan]"], "studio");
  assert.equal(form["subscription_data[metadata][seats]"], "3");
  assert.equal(form["subscription_data[metadata][account]"], ACCOUNT);
  assert.equal(form["subscription_data[description]"], "Pegbar Studio, 3 seats");
});

test("checkout refuses bad plans, bad seat counts and a missing price", async () => {
  const world = await makeWorld();
  const base = {
    seats: 1,
    email: EMAIL,
    accountId: ACCOUNT,
    origin: "https://pegbar.test",
    fetchFn: world.fetchFn,
  };
  await assert.rejects(createCheckoutSession(world.env, { ...base, plan: "free" }), (e) => e.status === 400);
  await assert.rejects(createCheckoutSession(world.env, { ...base, plan: "studio", seats: 0 }), (e) => e.status === 400);
  await assert.rejects(createCheckoutSession(world.env, { ...base, plan: "studio", seats: 101 }), (e) => e.status === 400);
  await assert.rejects(
    createCheckoutSession({ ...world.env, STRIPE_PRICE_PRO: "" }, { ...base, plan: "pro" }),
    (e) => e.status === 503,
  );
  assert.equal(world.calls.filter((call) => call.path === "/v1/checkout/sessions").length, 0);
});

test("every live Stripe key shape is refused outside live mode", async () => {
  for (const key of ["sk_live_x", "rk_live_x", "pk_live_x", "sk_org_live_x"]) {
    assert.equal(isLiveStripeKey(key), true, key);
    const world = await makeWorld();
    await assert.rejects(
      createCheckoutSession(
        { ...world.env, STRIPE_SECRET_KEY: key },
        {
          plan: "pro",
          seats: 1,
          email: EMAIL,
          accountId: ACCOUNT,
          origin: "https://pegbar.test",
          fetchFn: world.fetchFn,
        },
      ),
      (e) => e.status === 500,
    );
    assert.equal(world.calls.length, 0, key);
  }
  for (const key of ["sk_test_x", "rk_test_x", "via-proxy", ""]) {
    assert.equal(isLiveStripeKey(key), false, key);
  }
  const world = await makeWorld();
  await createCheckoutSession(
    { ...world.env, STRIPE_SECRET_KEY: "sk_live_x", LIVEMODE: "true" },
    {
      plan: "pro",
      seats: 1,
      email: EMAIL,
      accountId: ACCOUNT,
      origin: "https://pegbar.test",
      fetchFn: world.fetchFn,
    },
  );
  assert.equal(world.calls.at(-1).path, "/v1/checkout/sessions");
});

test("a plaintext Stripe API base and an unlisted https host are refused", async () => {
  const world = await makeWorld();
  for (const STRIPE_API of ["http://stripe.example", "https://evil.example"]) {
    await assert.rejects(
      createCheckoutSession(
        { ...world.env, STRIPE_API },
        {
          plan: "pro",
          seats: 1,
          email: EMAIL,
          accountId: ACCOUNT,
          origin: "https://pegbar.test",
          fetchFn: world.fetchFn,
        },
      ),
      (e) => e.status === 500,
    );
  }
  assert.equal(world.calls.length, 0);
});

test("a webhook signature covers the raw body and is time-limited", async () => {
  const raw = '{"id":"evt_1","type":"x"}';
  const header = await signForTest(raw, "whsec_a");
  assert.equal(await verifyStripeSignature(raw, header, "whsec_a"), true);
  assert.equal(await verifyStripeSignature(raw, header, "whsec_b"), false);
  assert.equal(await verifyStripeSignature(`${raw} `, header, "whsec_a"), false);
  assert.equal(await verifyStripeSignature(raw, header, "whsec_a", Math.floor(Date.now() / 1000) + 3600), false);
  assert.equal(await verifyStripeSignature(raw, header, "whsec_a", Math.floor(Date.now() / 1000) - 3600), false);
  assert.equal(await verifyStripeSignature(raw, null, "whsec_a"), false);
  assert.equal(await verifyStripeSignature(raw, header, ""), false);
  assert.equal(await verifyStripeSignature(raw, "t=abc,v1=00", "whsec_a"), false);
  assert.equal(await verifyStripeSignature(raw, "v1=00", "whsec_a"), false);
  const multi = `${header},v1=deadbeef`;
  assert.equal(await verifyStripeSignature(raw, multi, "whsec_a"), true);
});

test("subscription terms are read in both API shapes and refuse foreign prices", () => {
  const env = { STRIPE_PRICE_PRO: "price_pro", STRIPE_PRICE_STUDIO: "price_studio" };
  const old = {
    current_period_start: 10,
    current_period_end: 20,
    cancel_at_period_end: true,
    status: "active",
    items: { data: [{ price: { id: "price_studio" }, quantity: 2 }] },
  };
  assert.deepEqual(termsOf(old, env), {
    price: "price_studio",
    seats: 2,
    start: 10,
    end: 20,
    status: "active",
    cancelAtPeriodEnd: true,
  });
  const current = {
    status: "trialing",
    items: {
      data: [
        {
          price: "price_studio",
          quantity: 4,
          current_period_start: 30,
          current_period_end: 40,
        },
      ],
    },
  };
  assert.equal(termsOf(current, env).seats, 4);
  assert.equal(termsOf(current, env).start, 30);
  assert.equal(termsOf({ ...old, items: { data: [] } }, env), null);
  assert.equal(termsOf({ ...old, items: { data: [{ price: "price_other", quantity: 1, current_period_start: 1, current_period_end: 2 }] } }, env)?.price, "price_other");
  assert.equal(termsOf({ ...old, items: { data: [{ price: "price_studio", quantity: 0, current_period_start: 1, current_period_end: 2 }] } }, env), null);
});

test("a paid Pro session is a Pro licence, and unpaid or foreign checkouts are refused", async () => {
  const world = await makeWorld();
  const { session } = world.paidSession({ email: EMAIL, accountId: ACCOUNT });
  const purchase = await purchaseFromSession(world.env, session, world.fetchFn, world.clock());
  assert.equal(purchase.plan, "pro");
  assert.equal(purchase.seats, 1);
  assert.equal(purchase.expiresUnix, null);
  assert.equal(purchase.email, EMAIL);
  assert.equal(purchase.accountId, ACCOUNT);
  assert.equal(purchase.subscriptionId, "");

  await assert.rejects(
    purchaseFromSession(world.env, { ...session, payment_status: "unpaid", status: "open" }, world.fetchFn, world.clock()),
    (e) => e.status === 402,
  );
  await assert.rejects(
    purchaseFromSession(
      world.env,
      { ...session, line_items: { data: [{ price: { id: "price_other" }, quantity: 1 }] } },
      world.fetchFn,
      world.clock(),
    ),
    (e) => e.status === 403,
  );
  await assert.rejects(
    purchaseFromSession(
      world.env,
      { ...session, customer_details: {}, customer_email: "", customer: "" },
      world.fetchFn,
      world.clock(),
    ),
    (e) => e.status === 422,
  );
});

test("a paid Studio session reads the subscription's period and quantity", async () => {
  const world = await makeWorld();
  const { session } = world.paidSession({ tier: "studio", email: EMAIL, accountId: ACCOUNT, seats: 3 });
  const purchase = await purchaseFromSession(world.env, session, world.fetchFn, world.clock());
  assert.equal(purchase.plan, "studio");
  assert.equal(purchase.seats, 3);
  assert.equal(purchase.expiresUnix, world.clock() + 30 * DAY);
  assert.equal(purchase.subscriptionId, session.subscription);
  assert.equal(SESSION_RE.test(session.id), true);
});

test("a cancelled or trialing subscription is only issued when it is live", async () => {
  const world = await makeWorld();
  const { session, subscriptionId } = world.paidSession({ tier: "studio", email: EMAIL, accountId: ACCOUNT });
  world.setSubscription(subscriptionId, { status: "canceled" });
  await assert.rejects(
    purchaseFromSession(world.env, session, world.fetchFn, world.clock()),
    (e) => e.status === 402,
  );
  world.setSubscription(subscriptionId, { status: "trialing" });
  const purchase = await purchaseFromSession(world.env, session, world.fetchFn, world.clock());
  assert.equal(purchase.plan, "studio");
});

test("a request names the account and the API version when the key is an organisation's", async () => {
  const { stripeRequest } = await import("../src/stripe.js");
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push(init.headers);
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const base = { STRIPE_SECRET_KEY: "sk_test_x", LIVEMODE: "false" };
  await stripeRequest(base, fetchFn, "GET", "/v1/prices/price_x");
  assert.equal(seen[0]["Stripe-Context"], undefined);
  assert.equal(seen[0]["Stripe-Version"], undefined);
  await stripeRequest(
    { ...base, STRIPE_CONTEXT: "acct_123", STRIPE_VERSION: "2025-08-27.basil" },
    fetchFn,
    "GET",
    "/v1/prices/price_x",
  );
  assert.equal(seen[1]["Stripe-Context"], "acct_123");
  assert.equal(seen[1]["Stripe-Version"], "2025-08-27.basil");
});
