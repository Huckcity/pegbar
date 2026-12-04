#!/usr/bin/env node
// Verify a licence key with the real engine: the same WebAssembly module the browser
// loads from app/static/wasm. This is the sandbox proof's last step, not a mock.
//
//   node tools/verify-engine.mjs "<PEGBAR1....>" [--now <unix>] [--expect-expired]
//
// Exit 0 when the engine grants Pro/Studio (or refuses an expired key when asked to);
// exit 1 otherwise. Nothing here is imported by the browser.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { initSync, WasmSession } from "../../app/static/wasm/pegbar_wasm.js";

const args = process.argv.slice(2);
const key = args.find((arg) => arg.startsWith("PEGBAR1."));
const expectExpired = args.includes("--expect-expired");
const nowIndex = args.indexOf("--now");
const now = nowIndex >= 0 ? Number(args[nowIndex + 1]) : Math.floor(Date.now() / 1000);
if (!key || !Number.isSafeInteger(now) || now <= 0) {
  console.error("usage: node tools/verify-engine.mjs <key> [--now <unix>] [--expect-expired]");
  process.exit(2);
}

const wasmPath = fileURLToPath(new URL("../../app/static/wasm/pegbar_wasm_bg.wasm", import.meta.url));
const appKeyPath = fileURLToPath(new URL("../../app/src/licence-key.ts", import.meta.url));
const appKeySource = await readFile(appKeyPath, "utf8");
const publicText = appKeySource.match(/LICENCE_PUBLIC_KEY\s*=\s*\n?\s*"([^"]+)"/)?.[1];
if (!publicText) {
  console.error("cannot read the public key from app/src/licence-key.ts");
  process.exit(2);
}
const publicKey = Buffer.from(
  publicText.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (publicText.length % 4)) % 4),
  "base64",
);
if (publicKey.length !== 32) {
  console.error(`the public key is ${publicKey.length} bytes, not 32`);
  process.exit(2);
}

initSync({ module: await readFile(wasmPath) });
const session = new WasmSession(24, 1, 320, 180, 1);
try {
  const entitlements = session.setLicence(key, new Uint8Array(publicKey), now);
  if (expectExpired) {
    console.error(`expected the engine to refuse an ended key, but it granted ${entitlements.tier}`);
    process.exit(1);
  }
  if (!["pro", "studio"].includes(entitlements.tier) || entitlements.watermark !== false || entitlements.desktop !== true) {
    console.error(`the engine did not grant the paid tier: ${JSON.stringify(entitlements)}`);
    process.exit(1);
  }
  console.log(JSON.stringify({ ok: true, now, entitlements }, null, 2));
} catch (error) {
  const kind = error?.kind || "unknown";
  const message = error?.message || String(error);
  if (expectExpired && kind === "licence" && /expired/.test(message)) {
    session.free();
    console.log(JSON.stringify({ ok: true, now, refused: true, kind, message }, null, 2));
    process.exit(0);
  }
  session.free();
  console.error(JSON.stringify({ ok: false, now, kind, message }, null, 2));
  process.exit(1);
}
session.free();
