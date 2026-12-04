import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  LICENCE_PREFIX,
  fromBase64,
  importPrivateKey,
  signLicence,
  toBase64Url,
  verifyLicence,
} from "../src/licence.js";
import { payloadFor } from "../src/email.js";
import { testKeypair } from "./helpers.mjs";

const T0 = 1_795_000_000;

function licence(overrides = {}) {
  return {
    id: "lic_test",
    tier: "pro",
    subject: "pbacct_test",
    seats: 1,
    issuedUnix: T0,
    expiresUnix: null,
    ...overrides,
  };
}

test("a signed key is PEGBAR1.payload.signature and the Rust verifier's rule accepts it", async () => {
  const keys = await testKeypair();
  const privateKey = await importPrivateKey(keys.privateKey);
  const key = await signLicence(licence(), privateKey);
  const parts = key.split(".");
  assert.equal(parts.length, 3);
  assert.equal(parts[0], LICENCE_PREFIX);
  const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString());
  assert.deepEqual(payload, {
    id: "lic_test",
    tier: "pro",
    subject: "pbacct_test",
    seats: 1,
    issuedUnix: T0,
    expiresUnix: null,
  });
  assert.deepEqual(await verifyLicence(key, keys.publicKey, T0 + 5), payload);
});

test("the signature covers the payload alone, not the prefix and payload", async () => {
  const keys = await testKeypair();
  const key = await signLicence(licence(), await importPrivateKey(keys.privateKey));
  const [prefix, payload, signature] = key.split(".");
  const verifying = await crypto.subtle.importKey(
    "raw",
    fromBase64(keys.publicKey),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  const signatureBytes = fromBase64(signature);
  assert.equal(
    await crypto.subtle.verify(
      { name: "Ed25519" },
      verifying,
      signatureBytes,
      new TextEncoder().encode(payload),
    ),
    true,
  );
  assert.equal(
    await crypto.subtle.verify(
      { name: "Ed25519" },
      verifying,
      signatureBytes,
      new TextEncoder().encode(`${prefix}.${payload}`),
    ),
    false,
  );
});

test("a tampered payload, a tampered signature and another key pair are refused", async () => {
  const keys = await testKeypair();
  const other = await testKeypair();
  const key = await signLicence(licence(), await importPrivateKey(keys.privateKey));
  const [prefix, payload, signature] = key.split(".");
  const changedPayload = toBase64Url(
    new TextEncoder().encode(JSON.stringify({ ...licence(), tier: "studio" })),
  );
  await assert.rejects(verifyLicence(`${prefix}.${changedPayload}.${signature}`, keys.publicKey, T0));
  const changedSignature = (() => {
    const bytes = fromBase64(signature);
    bytes[0] ^= 1;
    return toBase64Url(bytes);
  })();
  await assert.rejects(verifyLicence(`${prefix}.${payload}.${changedSignature}`, keys.publicKey, T0));
  await assert.rejects(verifyLicence(key, other.publicKey, T0));
});

test("expiry is strict: the exact expiry second works, the next second does not", async () => {
  const keys = await testKeypair();
  const key = await signLicence(
    licence({ expiresUnix: T0 + 100 }),
    await importPrivateKey(keys.privateKey),
  );
  assert.equal((await verifyLicence(key, keys.publicKey, T0 + 100)).expiresUnix, T0 + 100);
  await assert.rejects(verifyLicence(key, keys.publicKey, T0 + 101), /expired/);
});

test("malformed and foreign keys are refused before any signature trust", async () => {
  const keys = await testKeypair();
  for (const key of [
    "",
    "nope",
    "PEGBAR1..",
    "PEGBAR1.abc",
    "PEGBAR2.a.b",
    "PEGBAR1.a.b.c",
    "PEGBAR1.!!!.!!!",
  ]) {
    await assert.rejects(verifyLicence(key, keys.publicKey, T0), key);
  }
});

test("the payload is deterministic and its field order is fixed", async () => {
  const keys = await testKeypair();
  const privateKey = await importPrivateKey(keys.privateKey);
  const first = await signLicence(licence({ seats: 3 }), privateKey);
  const second = await signLicence(licence({ seats: 3 }), privateKey);
  assert.equal(first, second);
  const json = Buffer.from(first.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString();
  assert.equal(
    json,
    '{"id":"lic_test","tier":"pro","subject":"pbacct_test","seats":3,"issuedUnix":1795000000,"expiresUnix":null}',
  );
});

test("random licences round-trip, including every tier and an expiring one", async () => {
  const keys = await testKeypair();
  const privateKey = await importPrivateKey(keys.privateKey);
  for (let i = 0; i < 40; i++) {
    const tier = ["pro", "studio"][i % 2];
    const seats = 1 + (i % 20);
    const expiresUnix = i % 3 === 0 ? null : T0 + i * 60;
    const signed = licence({
      id: `lic_${i}`,
      tier,
      subject: `pbacct_${i}`,
      seats,
      issuedUnix: T0 - i,
      expiresUnix,
    });
    const key = await signLicence(signed, privateKey);
    const now = expiresUnix === null ? T0 + 10_000 : expiresUnix;
    const back = await verifyLicence(key, keys.publicKey, now);
    assert.deepEqual(back, signed);
  }
});

test("base64url helpers round-trip bytes without padding", () => {
  for (let length = 0; length < 40; length++) {
    const bytes = crypto.getRandomValues(new Uint8Array(length));
    const text = toBase64Url(bytes);
    assert.equal(text.includes("="), false);
    assert.deepEqual(fromBase64(text), bytes);
  }
});

test("the application's public key is the Worker's and is a 32-byte Ed25519 key", () => {
  const app = readFileSync(new URL("../../app/src/licence-key.ts", import.meta.url), "utf8");
  const config = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const appKey = app.match(/LICENCE_PUBLIC_KEY\s*=\s*\n?\s*"([^"]+)"/)?.[1];
  const workerKey = config.match(/"LICENCE_PUBLIC_KEY":\s*"([^"]+)"/)?.[1];
  assert.match(appKey || "", /^[A-Za-z0-9_-]{43}$/);
  assert.equal(appKey, workerKey);
  assert.equal(fromBase64(appKey).length, 32);
});

test("the payload names the account, never the buyer's email", async () => {
  const keys = await testKeypair();
  const row = {
    id: "lic_abc",
    tier: "studio",
    account_id: "pbacct_0123456789abcdef",
    seats: 3,
    issued_unix: T0,
    expires_unix: T0 + 100,
  };
  const key = await signLicence(payloadFor(row), await importPrivateKey(keys.privateKey));
  const json = Buffer.from(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString();
  assert.equal(json.includes("@"), false);
  assert.equal(json.includes("buyer"), false);
  assert.equal(JSON.parse(json).subject, "pbacct_0123456789abcdef");
});
