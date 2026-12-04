#!/usr/bin/env node
// Mint a Pro key for the release proof, signed with the production key, without a purchase.
//
//   secrets run LICENCE_PRIVATE_KEY=PEGBAR_LICENCE_SIGNING_KEY -- \
//     node tools/mint-proof-key.mjs --out .sandbox/pro-live.key
//
// The journeys and `journeys/licence-proof.mjs` need a key the deployed studio accepts, and a
// live charge is not how a release is proved. The key is written 0600 and never printed; its
// subject marks it as the operator's own, and no licence row exists for it.

import { writeFile } from "node:fs/promises";
import { importPrivateKey, importPublicKey, signLicence, verifyLicence } from "../src/licence.js";

const args = process.argv.slice(2);
const out = args[args.indexOf("--out") + 1];
const privateKey = String(process.env.LICENCE_PRIVATE_KEY || "");
if (!args.includes("--out") || !out || !privateKey) {
  console.error("usage: LICENCE_PRIVATE_KEY=… node tools/mint-proof-key.mjs --out <file>");
  process.exit(2);
}
const now = Math.floor(Date.now() / 1000);
const licence = { id: "lic_proof", tier: "pro", subject: "operator-proof", seats: 1, issuedUnix: now, expiresUnix: null };
const key = await signLicence(licence, await importPrivateKey(privateKey));
const publicKey = (await import("node:fs")).readFileSync(new URL("../../app/src/licence-key.ts", import.meta.url), "utf8")
  .match(/LICENCE_PUBLIC_KEY\s*=\s*\n?\s*"([^"]+)"/)?.[1];
await verifyLicence(key, publicKey, now);
await writeFile(out, `${key}\n`, { mode: 0o600 });
console.log(`a Pro proof key that the studio's public key verifies is in ${out}`);
