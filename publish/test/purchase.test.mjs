import assert from "node:assert/strict";
import { test } from "node:test";
import { handle } from "../src/index.js";
import { verifyLicence } from "../src/licence.js";
import { DAY, decodePayload, extractKey, keysIn, makeWorld } from "./helpers.mjs";

async function accountViaCheckout(world, email, ip = "203.0.113.10") {
  const result = await world.send("/api/checkout", {
    method: "POST",
    body: { plan: "pro", email },
    ip,
  });
  assert.equal(result.status, 200, result.text);
  return world.row("SELECT * FROM accounts WHERE email = ?", email.toLowerCase());
}

test("checkout creates the account, the session and a redirect with the account in client_reference_id", async () => {
  const world = await makeWorld();
  const result = await world.send("/api/checkout", {
    method: "POST",
    body: { plan: "pro", email: "Buyer@Example.com" },
  });
  assert.equal(result.status, 200);
  assert.match(result.json.url, /^https:\/\/checkout\.stripe\.com\//);
  const account = await world.row("SELECT * FROM accounts WHERE email = ?", "buyer@example.com");
  assert.match(account.id, /^pbacct_[a-f0-9]{24}$/);
  const form = world.calls.at(-1).form;
  assert.equal(form.client_reference_id, account.id);
  assert.equal(form["metadata[account]"], account.id);
  assert.equal(form["metadata[plan]"], "pro");
  assert.equal(form.customer_email, "buyer@example.com");
});

test("checkout ignores a supplied account id and always uses the account it created", async () => {
  const world = await makeWorld();
  const result = await world.send("/api/checkout", {
    method: "POST",
    body: {
      plan: "pro",
      email: "buyer@example.com",
      client_reference_id: "pbacct_attacker000000000000",
      account_id: "pbacct_attacker000000000000",
    },
  });
  assert.equal(result.status, 200);
  const account = await world.row("SELECT * FROM accounts WHERE email = ?", "buyer@example.com");
  const form = world.calls.at(-1).form;
  assert.equal(form.client_reference_id, account.id);
  assert.notEqual(form.client_reference_id, "pbacct_attacker000000000000");
});

test("a form checkout redirects to Stripe; a bad form gets a readable page", async () => {
  const world = await makeWorld();
  const form = new URLSearchParams({ plan: "studio", email: "studio@example.com", seats: "2" });
  const result = await world.send("/api/checkout", { method: "POST", body: form });
  assert.equal(result.status, 303);
  assert.match(result.headers.get("location"), /^https:\/\/checkout\.stripe\.com\//);
  const call = world.calls.at(-1).form;
  assert.equal(call["line_items[0][quantity]"], "2");
  assert.equal(call["subscription_data[metadata][seats]"], "2");

  const bad = await world.send("/api/checkout", {
    method: "POST",
    body: new URLSearchParams({ plan: "pro", email: "not-an-email" }),
    headers: { accept: "text/html" },
  });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /valid email/);
});

test("checkout validates plan, seats, email, size and origin", async () => {
  const world = await makeWorld();
  const cases = [
    { plan: "free", email: "a@example.com" },
    { plan: "pro", email: "" },
    { plan: "pro", email: "no@" },
    { plan: "studio", email: "a@example.com", seats: 0 },
    { plan: "studio", email: "a@example.com", seats: 101 },
    { plan: "studio", email: "a@example.com", seats: 1.5 },
  ];
  for (const body of cases) {
    const result = await world.send("/api/checkout", { method: "POST", body });
    assert.equal(result.status, 400, JSON.stringify(body));
  }
  const cross = await world.send("/api/checkout", {
    method: "POST",
    body: { plan: "pro", email: "a@example.com" },
    headers: { origin: "https://evil.example" },
  });
  assert.equal(cross.status, 403);
  const big = await world.send("/api/checkout", {
    method: "POST",
    body: `{"plan":"pro","email":"${"a".repeat(17 * 1024)}"}`,
    headers: { "content-type": "application/json" },
  });
  assert.equal(big.status, 413);
});

test("a paid Pro claim shows a verifiable key once, then only its status", async () => {
  const world = await makeWorld();
  const account = await accountViaCheckout(world, "buyer@example.com");
  const { session } = world.paidSession({ email: "buyer@example.com", accountId: account.id });
  const first = await world.send(`/claim?session_id=${session.id}`);
  assert.equal(first.status, 200, first.text);
  const key = extractKey(first.text);
  assert.match(key, /^PEGBAR1\./);
  const payload = decodePayload(key);
  assert.equal(payload.tier, "pro");
  assert.equal(payload.subject, account.id);
  assert.equal(payload.expiresUnix, null);
  const verified = await verifyLicence(key, world.keys.publicKey, world.clock());
  assert.equal(verified.id, payload.id);
  const row = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(row.account_id, account.id);
  assert.equal(row.checkout_email, "buyer@example.com");
  assert.equal(row.claimed_unix, world.clock());

  const second = await world.send(`/claim?session_id=${session.id}`);
  assert.equal(second.status, 200);
  assert.equal(extractKey(second.text), "");
  assert.match(second.text, /already shown once/);
});

test("an unpaid or foreign checkout never mints a key", async () => {
  const world = await makeWorld();
  const unpaid = world.paidSession({ email: "unpaid@example.com" });
  unpaid.session.payment_status = "unpaid";
  unpaid.session.status = "open";
  const waiting = await world.send(`/claim?session_id=${unpaid.session.id}`);
  assert.equal(waiting.status, 402);
  assert.equal(extractKey(waiting.text), "");
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM licences")).n, 0);

  const foreign = world.paidSession({ email: "foreign@example.com" });
  foreign.session.line_items.data[0].price.id = "price_someone_else";
  const refused = await world.send(`/claim?session_id=${foreign.session.id}`);
  assert.equal(refused.status, 403);
  assert.equal(extractKey(refused.text), "");
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM licences")).n, 0);

  const missing = await world.send("/claim?session_id=cs_test_missing000000");
  assert.equal(missing.status, 404);
  const malformed = await world.send(`/claim?session_id=${encodeURIComponent("<script>alert(1)</script>")}`);
  assert.equal(malformed.status, 400);
  assert.equal(malformed.text.includes("<script>alert"), false);
});

test("a payment-link session without client_reference_id finds its buyer by email", async () => {
  const world = await makeWorld();
  const { session } = world.paidSession({ email: "link@example.com", accountId: "" });
  const result = await world.send(`/claim?session_id=${session.id}`);
  assert.equal(result.status, 200);
  const key = extractKey(result.text);
  assert.match(key, /^PEGBAR1\./);
  const account = await world.row("SELECT * FROM accounts WHERE email = ?", "link@example.com");
  assert.equal(decodePayload(key).subject, account.id);
  const row = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(row.account_id, account.id);
});

test("a paid session with an attacker's reference and a victim's email licenses the victim", async () => {
  const world = await makeWorld();
  const attacker = await accountViaCheckout(world, "attacker@example.com");
  const { session } = world.paidSession({ email: "victim@example.com", accountId: attacker.id });
  const result = await world.send(`/claim?session_id=${session.id}`);
  assert.equal(result.status, 200);
  const key = extractKey(result.text);
  const victim = await world.row("SELECT * FROM accounts WHERE email = ?", "victim@example.com");
  assert.ok(victim, "the payer's account exists");
  assert.equal(decodePayload(key).subject, victim.id);
  const row = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(row.account_id, victim.id);
  assert.equal(row.checkout_email, "victim@example.com");
  assert.equal(
    (await world.row("SELECT COUNT(*) AS n FROM licences WHERE account_id = ?", attacker.id)).n,
    0,
    "the attacker's reference does not own the licence",
  );
});

test("a payment-link session without client_reference_id finds its buyer by email", async () => {
  const world = await makeWorld();
  const account = await accountViaCheckout(world, "web@example.com");
  const { session } = world.paidSession({ email: "web@example.com", accountId: account.id });
  const event = { id: "evt_checkout_1" };
  const first = await world.webhook("checkout.session.completed", { id: session.id }, event);
  assert.equal(first.status, 200, first.text);
  assert.match(first.text, /^issued lic_/);
  const row = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(row.tier, "pro");
  assert.equal(row.status, "active");
  assert.equal(row.claimed_unix, null);
  assert.equal(world.sent.length, 1);
  assert.equal(world.sent[0].to, "web@example.com");
  const emailedKey = keysIn(world.sent[0])[0];
  assert.equal(decodePayload(emailedKey).id, row.id);
  assert.equal((await verifyLicence(emailedKey, world.keys.publicKey, world.clock())).tier, "pro");

  const again = await world.webhook("checkout.session.completed", { id: session.id }, event);
  assert.equal(again.status, 200);
  assert.equal(again.text, "duplicate");
  assert.equal(world.sent.length, 1);
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM licences")).n, 1);
});

test("a Studio renewal extends the key and a seat change reaches the same licence", async () => {
  const world = await makeWorld();
  const account = await accountViaCheckout(world, "studio@example.com");
  const { session, subscriptionId } = world.paidSession({
    tier: "studio",
    email: "studio@example.com",
    accountId: account.id,
    seats: 1,
  });
  await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_studio_checkout" });
  let row = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  const firstExpiry = row.expires_unix;
  assert.equal(row.tier, "studio");
  assert.equal(row.seats, 1);
  assert.equal(row.stripe_subscription_id, subscriptionId);
  assert.equal(world.sent.length, 1);

  const nextExpiry = firstExpiry + 30 * DAY;
  world.setSubscription(subscriptionId, {
    current_period_end: nextExpiry,
    items: {
      data: [
        {
          price: { id: "price_studio", object: "price" },
          quantity: 3,
          current_period_start: world.clock(),
          current_period_end: nextExpiry,
        },
      ],
    },
  });
  world.setClock(firstExpiry);
  const renewed = await world.webhook(
    "customer.subscription.updated",
    { id: subscriptionId },
    { id: "evt_studio_renewed" },
  );
  assert.equal(renewed.status, 200, renewed.text);
  row = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(row.status, "active");
  assert.equal(row.seats, 3);
  assert.equal(row.expires_unix, nextExpiry);
  assert.equal(world.sent.length, 2);
  const renewalKey = keysIn(world.sent[1])[0];
  const payload = decodePayload(renewalKey);
  assert.equal(payload.seats, 3);
  assert.equal(payload.expiresUnix, nextExpiry);
  assert.equal((await verifyLicence(renewalKey, world.keys.publicKey, world.clock())).tier, "studio");
});

test("cancellation flips the licence, the claim page and the reissued key to ended", async () => {
  const world = await makeWorld();
  const { session, subscriptionId } = world.paidSession({
    tier: "studio",
    email: "cancel@example.com",
    accountId: "",
    seats: 2,
  });
  await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_cancel_checkout" });
  const before = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(before.status, "active");

  world.setClock(before.expires_unix - DAY);
  const cancelled = await world.webhook(
    "customer.subscription.deleted",
    { id: subscriptionId },
    { id: "evt_cancel_deleted" },
  );
  assert.equal(cancelled.status, 200);
  assert.match(cancelled.text, /^cancelled/);
  const after = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(after.status, "cancelled");
  assert.equal(after.expires_unix, world.clock() - 1);

  const claim = await world.send(`/claim?session_id=${session.id}`);
  assert.equal(claim.status, 200);
  assert.equal(extractKey(claim.text), "");
  assert.match(claim.text, /cancelled/);

  world.sent.length = 0;
  const resend = await world.send("/api/licence", {
    method: "POST",
    body: { email: "cancel@example.com" },
    ip: "203.0.113.55",
  });
  assert.equal(resend.status, 202);
  assert.equal(world.sent.length, 1);
  assert.match(world.sent[0].subject, /ended/);
  const endedKey = keysIn(world.sent[0])[0];
  assert.equal(decodePayload(endedKey).id, after.id);
  await assert.rejects(verifyLicence(endedKey, world.keys.publicKey, world.clock()), /expired/);
});

test("past_due stops new active mail but keeps the key until the paid period ends", async () => {
  const world = await makeWorld();
  const { session, subscriptionId } = world.paidSession({
    tier: "studio",
    email: "late@example.com",
    accountId: "",
  });
  await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_late_checkout" });
  const row = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  world.setSubscription(subscriptionId, {
    status: "past_due",
    current_period_end: row.expires_unix,
    items: {
      data: [
        {
          price: { id: "price_studio", object: "price" },
          quantity: 1,
          current_period_start: world.clock(),
          current_period_end: row.expires_unix,
        },
      ],
    },
  });
  const sent = world.sent.length;
  const result = await world.webhook(
    "customer.subscription.updated",
    { id: subscriptionId },
    { id: "evt_late_updated" },
  );
  assert.equal(result.status, 200);
  assert.equal(world.sent.length, sent);
  const after = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(after.status, "past_due");
  assert.equal(after.expires_unix, row.expires_unix);
});

test("a webhook email failure answers 500 so Stripe retries, and the retry sends once", async () => {
  const world = await makeWorld();
  const { session } = world.paidSession({ email: "retry@example.com", accountId: "" });
  world.failEmail(1);
  const first = await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_retry" });
  assert.equal(first.status, 500);
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM webhook_events")).n, 0);
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM licences")).n, 1);
  const retry = await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_retry" });
  assert.equal(retry.status, 200);
  assert.equal(world.sent.length, 1);
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM webhook_events")).n, 1);
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM licences")).n, 1);
});

test("the webhook refuses bad signatures and other modes, and ignores unknown events", async () => {
  const world = await makeWorld();
  const raw = JSON.stringify({ id: "evt_x", type: "checkout.session.completed", livemode: false, data: { object: {} } });
  const bad = await world.send("/api/stripe", {
    method: "POST",
    body: raw,
    headers: { "stripe-signature": "t=1,v1=00", "content-type": "application/json" },
  });
  assert.equal(bad.status, 400);
  const live = await world.webhook("checkout.session.completed", { id: "cs_test_nope" }, { livemode: true });
  assert.equal(live.status, 200);
  assert.equal(live.text, "ignored: other mode");
  const unknown = await world.webhook("invoice.paid", {}, { id: "evt_unknown" });
  assert.equal(unknown.status, 200);
  assert.equal(unknown.text, "ignored");
  const otherProduct = world.paidSession({ tier: "studio", email: "other@example.com" });
  world.setSubscription(otherProduct.subscriptionId, {
    items: { data: [{ price: { id: "price_other" }, quantity: 1, current_period_start: 1, current_period_end: 2 }] },
  });
  const ignored = await world.webhook(
    "customer.subscription.updated",
    { id: otherProduct.subscriptionId },
    { id: "evt_other" },
  );
  assert.equal(ignored.status, 200);
  assert.equal(ignored.text, "ignored: other product");
});

test("a late active subscription update cannot revive a cancelled licence", async () => {
  const world = await makeWorld();
  const { session, subscriptionId } = world.paidSession({
    tier: "studio",
    email: "late-revive@example.com",
    accountId: "",
  });
  await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_revive_checkout" });
  await world.webhook("customer.subscription.deleted", { id: subscriptionId }, { id: "evt_revive_deleted" });
  const cancelled = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(cancelled.status, "cancelled");
  world.setSubscription(subscriptionId, {
    status: "active",
    current_period_end: world.clock() + 60 * DAY,
    items: {
      data: [
        {
          price: { id: "price_studio", object: "price" },
          quantity: 5,
          current_period_start: world.clock(),
          current_period_end: world.clock() + 60 * DAY,
        },
      ],
    },
  });
  const late = await world.webhook(
    "customer.subscription.updated",
    { id: subscriptionId },
    { id: "evt_revive_late" },
  );
  assert.equal(late.status, 200);
  const after = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(after.status, "cancelled");
  assert.equal(after.expires_unix, cancelled.expires_unix);
  assert.equal(after.seats, cancelled.seats);
});

test("the webhook refuses an oversized body before buffering it", async () => {
  const world = await makeWorld();
  const result = await world.send("/api/stripe", {
    method: "POST",
    body: "x".repeat(1_000_001),
    headers: { "content-type": "application/json" },
    ip: "198.51.100.99",
  });
  assert.equal(result.status, 413);
});

test("a deployment with no mailer still issues on the claim page and refuses the resend", async () => {
  const world = await makeWorld();
  world.removeEmail();
  const { session } = world.paidSession({ email: "nomail@example.com", accountId: "" });
  const result = await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_nomail" });
  assert.equal(result.status, 200);
  assert.equal(world.sent.length, 0);
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM licences")).n, 1);
  const resend = await world.send("/api/licence", {
    method: "POST",
    body: { email: "nomail@example.com" },
  });
  assert.equal(resend.status, 503);
  assert.match(resend.json.error, /Email is not set up/);
  const claim = await world.send(`/claim?session_id=${session.id}`);
  assert.equal(claim.status, 200);
  assert.match(extractKey(claim.text), /^PEGBAR1\./);
});

test("a claim when Stripe is unreachable says so instead of hanging", async () => {
  const world = await makeWorld();
  const { session } = world.paidSession({ email: "down@example.com", accountId: "" });
  const request = new Request(`https://pegbar.test/claim?session_id=${session.id}`, {
    headers: { "cf-connecting-ip": "203.0.113.90" },
  });
  const response = await handle(request, world.env, {}, {
    fetch: async () => {
      throw new Error("network down");
    },
    now: () => world.clock(),
  });
  assert.equal(response.status, 502);
  const body = await response.text();
  assert.match(body, /could not read your purchase/);
  assert.match(body, /Stripe did not answer/);
  assert.match(body, /Try again in a minute/);
});

test("a refund revokes the Pro licence and stops re-issuing its key", async () => {
  const world = await makeWorld();
  const account = await accountViaCheckout(world, "refund@example.com");
  const { session, paymentIntentId } = world.paidSession({
    email: "refund@example.com",
    accountId: account.id,
  });
  await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_refund_buy" });
  const bought = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(bought.status, "active");
  assert.equal(bought.stripe_payment_intent_id, paymentIntentId);
  world.sent.length = 0;

  const refund = await world.webhook(
    "charge.refunded",
    { id: "ch_refund_1", payment_intent: paymentIntentId, refunded: true, amount_refunded: 7900 },
    { id: "evt_refund" },
  );
  assert.equal(refund.status, 200);
  assert.match(refund.text, /^revoked/);
  const revoked = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(revoked.status, "cancelled");
  assert.equal(revoked.revoked_unix, world.clock());
  assert.equal(revoked.expires_unix, world.clock() - 1);

  const claim = await world.send(`/claim?session_id=${session.id}`);
  assert.equal(claim.status, 200);
  assert.equal(extractKey(claim.text), "");
  assert.match(claim.text, /refunded or disputed/);

  const resend = await world.send("/api/licence", {
    method: "POST",
    body: { email: "refund@example.com" },
    ip: "203.0.113.140",
  });
  assert.equal(resend.status, 202);
  assert.equal(world.sent.length, 0, "a revoked licence is never mailed again");
});

test("a chargeback revokes a Studio licence and cancels the subscription", async () => {
  const world = await makeWorld();
  const { session, subscriptionId, invoiceId } = world.paidSession({
    tier: "studio",
    email: "dispute@example.com",
    accountId: "",
    seats: 2,
  });
  await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_dispute_buy" });
  world.calls.length = 0;
  const dispute = await world.webhook(
    "charge.dispute.created",
    { id: "ch_dispute_1", invoice: invoiceId, payment_intent: null },
    { id: "evt_dispute" },
  );
  assert.equal(dispute.status, 200);
  assert.match(dispute.text, /^revoked/);
  const revoked = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(revoked.status, "cancelled");
  assert.ok(revoked.revoked_unix);
  assert.equal(revoked.stripe_subscription_id, subscriptionId);
  const cancelCall = world.calls.find(
    (call) => call.method === "DELETE" && call.path === `/v1/subscriptions/${subscriptionId}`,
  );
  assert.ok(cancelCall, "the Studio subscription was cancelled at Stripe");
  assert.equal(world.subscription(subscriptionId).status, "canceled");
});

test("a failed renewal invoice marks the Studio licence past due without extending it", async () => {
  const world = await makeWorld();
  const { session, subscriptionId } = world.paidSession({
    tier: "studio",
    email: "failed@example.com",
    accountId: "",
  });
  await world.webhook("checkout.session.completed", { id: session.id }, { id: "evt_failed_buy" });
  const before = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  const failed = await world.webhook(
    "invoice.payment_failed",
    { id: "in_failed_1", subscription: subscriptionId },
    { id: "evt_failed" },
  );
  assert.equal(failed.status, 200);
  assert.match(failed.text, /^past_due/);
  const after = await world.row("SELECT * FROM licences WHERE stripe_session_id = ?", session.id);
  assert.equal(after.status, "past_due");
  assert.equal(after.expires_unix, before.expires_unix);
});

test("two concurrent webhook deliveries send one key email", async () => {
  const world = await makeWorld();
  const { session } = world.paidSession({ email: "race@example.com", accountId: "" });
  const first = world.webhook(
    "checkout.session.completed",
    { id: session.id },
    { id: "evt_race_a" },
  );
  const second = world.webhook(
    "checkout.session.completed",
    { id: session.id },
    { id: "evt_race_b" },
  );
  const results = await Promise.all([first, second]);
  assert.deepEqual(
    results.map((result) => result.status).sort(),
    [200, 200],
  );
  assert.equal(world.sent.length, 1);
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM licences")).n, 1);
});

test("the checkout endpoint sends an idempotency key and the landing page only links Stripe", async () => {
  const world = await makeWorld();
  await world.send("/api/checkout", {
    method: "POST",
    body: { plan: "pro", email: "idem@example.com" },
  });
  const call = world.calls.at(-1);
  assert.match(call.headers["Idempotency-Key"], /^pegbar-checkout:pbacct_/);
  const landing = await world.send("/", {
    headers: {},
  });
  assert.match(landing.text, /buy\.stripe\.com/);
  const bad = await makeWorld();
  bad.env.PAYMENT_LINK_PRO = "javascript:alert(1)";
  const unsafe = await bad.send("/");
  assert.equal(unsafe.text.includes("javascript:"), false);
});

test("the claim page is a no-query boot page and /api/claim takes the session in the body", async () => {
  const world = await makeWorld();
  const boot = await world.send("/claim");
  assert.equal(boot.status, 200);
  assert.match(boot.text, /id="view"/);
  assert.match(boot.headers.get("content-security-policy"), /nonce-/);
  const { session } = world.paidSession({ email: "boot@example.com", accountId: "" });
  const claimed = await world.send("/api/claim", {
    method: "POST",
    body: { session_id: session.id },
    ip: "203.0.113.150",
  });
  assert.equal(claimed.status, 200);
  assert.match(extractKey(claimed.text), /^PEGBAR1\./);
  const again = await world.send("/api/claim", {
    method: "POST",
    body: { session_id: session.id },
    ip: "203.0.113.151",
  });
  assert.equal(again.status, 200);
  assert.equal(extractKey(again.text), "");
});

test("the health check proves database, Stripe, signing, email and prices", async () => {
  const world = await makeWorld();
  const result = await world.send("/api/health");
  assert.equal(result.status, 200, result.text);
  assert.equal(result.json.ok, true);
  assert.deepEqual(result.json.checks, {
    database: true,
    stripe_key: true,
    webhook_secret: true,
    signing: true,
    email: true,
    prices: true,
    origin: true,
    live_key_refused: true,
  });
  // Studio is optional: a deployment that does not sell it is still healthy.
  const proOnly = await makeWorld();
  proOnly.env.STRIPE_PRICE_STUDIO = "";
  assert.equal((await proOnly.send("/api/health")).status, 200);
  const broken = await makeWorld();
  broken.env.STRIPE_PRICE_PRO = "";
  const failing = await broken.send("/api/health");
  assert.equal(failing.status, 503);
  assert.equal(failing.json.ok, false);
});

test("the shop front offers Studio only when this deployment has a Studio price", async () => {
  const world = await makeWorld();
  const both = await world.send("/");
  assert.ok(both.text.includes("Buy Pro, £9 once"));
  assert.ok(both.text.includes("Buy Studio"));
  const proOnly = await makeWorld();
  proOnly.env.STRIPE_PRICE_STUDIO = "";
  proOnly.env.PAYMENT_LINK_STUDIO = "";
  const page = await proOnly.send("/");
  assert.ok(page.text.includes("Buy Pro, £9 once"));
  assert.ok(!page.text.includes("Studio <span"), "no Studio card");
  assert.ok(!page.text.includes('value="studio"'), "no Studio form");
  const refused = await proOnly.send("/api/checkout", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ plan: "studio", email: "a@example.com", seats: "1" }).toString(),
  });
  assert.equal(refused.status, 503, refused.text);
});
