#!/usr/bin/env node
// Pay a Stripe sandbox payment link in a real headless Chromium and save the key the
// claim page shows once. Playwright lives outside this package on the workstation;
// point PLAYWRIGHT_PATH at its index.mjs if it is elsewhere.
//
//   node tools/sandbox-pay.mjs --link https://buy.stripe.com/test_... \
//     --email adam@algd.store --out .sandbox/pro.key --label pro
//
// The key is written with mode 0600. It is never printed in full.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const value = (name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : "";
};
const link = value("link");
const email = value("email");
const out = value("out");
const label = value("label") || "licence";
if (!link || !email || !out) {
  console.error("usage: node tools/sandbox-pay.mjs --link <url> --email <address> --out <file> [--label <name>]");
  process.exit(2);
}

const playwrightPath =
  process.env.PLAYWRIGHT_PATH ||
  "/home/adam/dev/nw-e2e/node_modules/playwright/index.mjs";
const { chromium } = await import(playwrightPath);
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.setDefaultTimeout(20_000);

try {
  await page.goto(link, { waitUntil: "domcontentloaded", timeout: 60_000 });
  const emailField = page.locator("#email");
  await emailField.waitFor({ state: "visible", timeout: 30_000 });
  const current = await emailField.inputValue().catch(() => "");
  if (!current) {
    await emailField.click();
    await emailField.fill(email);
  }
  if ((await emailField.inputValue()) !== email) {
    throw new Error("the email field did not keep the address");
  }

  // The card accordion is often already open; only open it when the fields are not.
  if (!(await page.locator("#cardNumber").isVisible().catch(() => false))) {
    await page.locator('[data-testid="card-accordion-item"]').click({ force: true });
  }
  await page.locator("#cardNumber").pressSequentially("4242424242424242");
  await page.locator("#cardExpiry").pressSequentially("1234");
  await page.locator("#cardCvc").pressSequentially("123");
  for (const [selector, text] of [
    ["#billingName", "Sandbox Buyer"],
    ["#billingPostalCode", "BT79 7HB"],
  ]) {
    const field = page.locator(selector);
    if (await field.isVisible().catch(() => false)) {
      const current = await field.inputValue().catch(() => "");
      if (!current) await field.pressSequentially(text);
    }
  }

  const submit = page.locator("button[type=submit]").first();
  await submit.click();
  await page.waitForURL(/\/claim\?session_id=cs_(test|live)_/, { timeout: 90_000 });
  const claimUrl = page.url();
  const keyNode = page.locator("#licence-key");
  await keyNode.waitFor({ state: "attached", timeout: 30_000 });
  const key = (await keyNode.innerText()).trim();
  if (!/^PEGBAR1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error(`the claim page did not show a key: ${key.slice(0, 40)}`);
  }
  const sessionId = new URL(claimUrl).searchParams.get("session_id");
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, key, { mode: 0o600 });
  await page.screenshot({ path: `${out}.png`, fullPage: true });
  console.log(
    JSON.stringify(
      {
        ok: true,
        label,
        sessionId,
        keyPrefix: `${key.slice(0, 18)}…`,
        keyLength: key.length,
        claimUrl,
        savedTo: out,
      },
      null,
      2,
    ),
  );
} catch (error) {
  await page.screenshot({ path: `${out}.failure.png`, fullPage: true }).catch(() => {});
  console.error(`sandbox payment failed for ${label}: ${error.message}`);
  console.error(`page: ${page.url()}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
