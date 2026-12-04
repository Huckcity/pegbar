import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePayload, keysIn, makeWorld } from "./helpers.mjs";

async function accountViaCheckout(world, email, ip = "203.0.113.10") {
  const result = await world.send("/api/checkout", {
    method: "POST",
    body: { plan: "pro", email },
    ip,
  });
  assert.equal(result.status, 200, result.text);
  return world.row("SELECT * FROM accounts WHERE email = ?", email.toLowerCase());
}

async function buy(world, account, email, eventId) {
  const purchase = world.paidSession({ email, accountId: account.id });
  const result = await world.webhook(
    "checkout.session.completed",
    { id: purchase.session.id },
    { id: eventId },
  );
  assert.equal(result.status, 200, result.text);
  return purchase;
}

test("an attacker cannot poison the checkout account limit with a victim's address", async () => {
  const world = await makeWorld();
  for (let index = 0; index < 5; index++) {
    const result = await world.send("/api/checkout", {
      method: "POST",
      body: { plan: "pro", email: "victim@example.com" },
      ip: `203.0.113.${160 + index}`,
    });
    assert.equal(result.status, 200);
  }
  const victim = await world.send("/api/checkout", {
    method: "POST",
    body: { plan: "pro", email: "victim@example.com" },
    ip: "203.0.113.170",
  });
  assert.equal(victim.status, 200, "the victim's own checkout is not locked out");
});

test("resend caps messages to three an hour but does not answer the fourth with 429", async () => {
  const world = await makeWorld();
  const account = await accountViaCheckout(world, "mail@example.com");
  await buy(world, account, "mail@example.com", "evt_mail");
  world.sent.length = 0;
  for (let index = 0; index < 3; index++) {
    const result = await world.send("/api/licence", {
      method: "POST",
      body: { email: "mail@example.com" },
      ip: `203.0.113.${180 + index}`,
    });
    assert.equal(result.status, 202);
  }
  assert.equal(world.sent.length, 3);
  const fourth = await world.send("/api/licence", {
    method: "POST",
    body: { email: "mail@example.com" },
    ip: "203.0.113.190",
  });
  assert.equal(fourth.status, 202);
  assert.equal(world.sent.length, 3);
});

test("provider error text is not reflected to the caller", async () => {
  const world = await makeWorld();
  const account = await accountViaCheckout(world, "provider@example.com");
  await buy(world, account, "provider@example.com", "evt_provider");
  world.failEmail(1);
  const result = await world.send("/api/licence", {
    method: "POST",
    body: { email: "provider@example.com" },
    ip: "203.0.113.200",
  });
  assert.equal(result.status, 502);
  assert.match(result.json.error, /could not send/);
  assert.equal(result.text.includes("mailbox full"), false);
});

test("a resend for one buyer never contains or mails another buyer's key", async () => {
  const world = await makeWorld();
  const a = await accountViaCheckout(world, "alice@example.com");
  const b = await accountViaCheckout(world, "bob@example.com");
  await buy(world, a, "alice@example.com", "evt_tenant_a");
  await buy(world, b, "bob@example.com", "evt_tenant_b");
  world.sent.length = 0;

  const resendA = await world.send("/api/licence", {
    method: "POST",
    body: { email: "alice@example.com", account_id: b.id, client_reference_id: b.id },
    ip: "203.0.113.101",
  });
  assert.equal(resendA.status, 202);
  assert.equal(world.sent.length, 1);
  assert.equal(world.sent[0].to, "alice@example.com");
  const aKeys = keysIn(world.sent[0]);
  assert.equal(aKeys.length, 1);
  assert.equal(decodePayload(aKeys[0]).subject, a.id);
  assert.equal(aKeys[0].includes(b.id), false);
  assert.equal(world.sent[0].text.includes("bob@"), false);

  world.sent.length = 0;
  const resendB = await world.send("/api/licence", {
    method: "POST",
    body: { email: "bob@example.com" },
    ip: "203.0.113.102",
  });
  assert.equal(resendB.status, 202);
  assert.equal(world.sent.length, 1);
  assert.equal(world.sent[0].to, "bob@example.com");
  const bKeys = keysIn(world.sent[0]);
  assert.equal(bKeys.length, 1);
  assert.equal(decodePayload(bKeys[0]).subject, b.id);
  assert.notEqual(bKeys[0], aKeys[0]);
});

test("an unknown address gets the same answer and no mail; SQL text is only data", async () => {
  const world = await makeWorld();
  const account = await accountViaCheckout(world, "real@example.com");
  await buy(world, account, "real@example.com", "evt_unknown_address");
  world.sent.length = 0;

  for (const [index, email] of [
    "nobody@example.com",
    "x'OR'1'='1@example.com",
    "a'b@example.com",
  ].entries()) {
    const result = await world.send("/api/licence", {
      method: "POST",
      body: { email },
      ip: `203.0.113.${110 + index}`,
    });
    assert.equal(result.status, 202, email);
    assert.equal(world.sent.length, 0, email);
  }
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM licences")).n, 1);
  assert.equal((await world.row("SELECT COUNT(*) AS n FROM accounts")).n, 1);
});

test("a resend that would be cross-site is refused", async () => {
  const world = await makeWorld();
  const result = await world.send("/api/licence", {
    method: "POST",
    body: { email: "a@example.com" },
    headers: { origin: "https://evil.example" },
  });
  assert.equal(result.status, 403);
  assert.equal(world.sent.length, 0);
});

test("a form resend redirects to the sent page and a bad address shows the form again", async () => {
  const world = await makeWorld();
  const good = await world.send("/api/licence", {
    method: "POST",
    body: new URLSearchParams({ email: "nobody@example.com" }),
    ip: "203.0.113.120",
  });
  assert.equal(good.status, 303);
  assert.equal(good.headers.get("location"), "/licence?sent=1");
  const bad = await world.send("/api/licence", {
    method: "POST",
    body: new URLSearchParams({ email: "not-an-address" }),
    ip: "203.0.113.121",
  });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /valid email/);
});

test("every endpoint has a rate limit that answers 429 with a retry window", async () => {
  const world = await makeWorld();
  const checks = [
    {
      name: "landing",
      max: 120,
      ip: "198.18.0.1",
      call: () => world.send("/", { ip: "198.18.0.1" }),
    },
    {
      name: "lost form",
      max: 60,
      ip: "198.18.0.2",
      call: () => world.send("/licence", { ip: "198.18.0.2" }),
    },
    {
      name: "checkout",
      max: 10,
      ip: "198.18.0.3",
      call: (index) =>
        world.send("/api/checkout", {
          method: "POST",
          body: { plan: "pro", email: `limit-${index}@example.com` },
          ip: "198.18.0.3",
        }),
    },
    {
      name: "resend",
      max: 10,
      ip: "198.18.0.4",
      call: (index) =>
        world.send("/api/licence", {
          method: "POST",
          body: { email: `nobody-${index}@example.com` },
          ip: "198.18.0.4",
        }),
    },
    {
      name: "claim",
      max: 30,
      ip: "198.18.0.5",
      call: () => world.send("/claim?session_id=cs_test_missing000000", { ip: "198.18.0.5" }),
    },
    {
      name: "health",
      max: 30,
      ip: "198.18.0.6",
      call: () => world.send("/api/health", { ip: "198.18.0.6" }),
    },
    {
      name: "stripe",
      max: 600,
      ip: "198.18.0.7",
      call: () =>
        world.send("/api/stripe", {
          method: "POST",
          body: "{}",
          headers: { "content-type": "application/json" },
          ip: "198.18.0.7",
        }),
    },
  ];
  for (const check of checks) {
    let last;
    for (let index = 0; index < check.max; index++) {
      last = await check.call(index);
      assert.notEqual(last.status, 429, `${check.name} ${index + 1}/${check.max} came too early`);
    }
    const over = await check.call(check.max);
    assert.equal(over.status, 429, `${check.name} did not limit`);
    assert.match(over.headers.get("retry-after") || "", /^\d+$/);
  }
});
