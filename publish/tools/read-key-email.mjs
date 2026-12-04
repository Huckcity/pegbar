#!/usr/bin/env node
// Read the latest Pegbar licence email in the estate's Fastmail inbox, pick one key,
// and save it to a 0600 file. This is the sandbox proof's delivery check: the Worker
// sends the mail through Cloudflare Email Service, the mailbox is the buyer's, and the
// key is extracted from the message body rather than from a log.
//
//   secrets run FASTMAIL_API -- node tools/read-key-email.mjs \
//     --to adam@algd.store --tier studio --out .sandbox/studio-renewed.key
//
// Add --request --worker https://... to POST /api/licence first and then wait for the
// message. The key is never printed in full.

import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

const args = process.argv.slice(2);
const value = (name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : "";
};
const to = value("to");
const tier = value("tier");
const out = value("out");
const worker = value("worker");
const requestFirst = args.includes("--request");
if (!to || !tier || !out || (requestFirst && !worker)) {
  console.error("usage: node tools/read-key-email.mjs --to <address> --tier pro|studio --out <file> [--request --worker <origin>]");
  process.exit(2);
}
const token = process.env.FASTMAIL_API;
if (!token) {
  console.error("FASTMAIL_API is not set; run under `secrets run FASTMAIL_API -- ...`");
  process.exit(2);
}
const auth = { authorization: `Bearer ${token}` };
const session = await (await fetch("https://api.fastmail.com/jmap/session", { headers: auth })).json();
const accountId = session.primaryAccounts["urn:ietf:params:jmap:mail"];
const using = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];
const call = async (methodCalls) => {
  const response = await fetch(session.apiUrl, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ using, methodCalls }),
  });
  const body = await response.json();
  return body.methodResponses;
};
const boxes = await call([["Mailbox/get", { accountId, properties: ["name", "role"] }, "0"]]);
const inbox = boxes[0][1].list.find((box) => box.role === "inbox");
if (!inbox) throw new Error("no inbox");

let requested = null;
const startedAt = Date.now();
if (requestFirst) {
  const response = await fetch(`${worker.replace(/\/+$/, "")}/api/licence`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ email: to }),
  });
  requested = { status: response.status, body: await response.json().catch(() => null) };
}

const deadline = Date.now() + 30_000;
let chosen = null;
while (Date.now() < deadline) {
  const query = await call([
    [
      "Email/query",
      {
        accountId,
        filter: { inMailbox: inbox.id, subject: "Pegbar" },
        sort: [{ property: "receivedAt", isAscending: false }],
        limit: 5,
      },
      "q",
    ],
  ]);
  const ids = query[0][1].ids || [];
  if (ids.length) {
    const got = await call([
      [
        "Email/get",
        {
          accountId,
          ids,
          properties: ["subject", "from", "to", "receivedAt", "textBody", "bodyValues"],
          fetchTextBodyValues: true,
          maxBodyValueBytes: 200_000,
        },
        "g",
      ],
    ]);
    for (const message of got[0][1].list || []) {
      if (!(message.to || []).some((address) => address.email === to)) continue;
      if (requestFirst && Date.parse(message.receivedAt) < startedAt - 10_000) continue;
      const text = message.bodyValues ? Object.values(message.bodyValues).map((part) => part.value).join("\n") : "";
      const keys = [...text.matchAll(/PEGBAR1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g)].map((match) => match[0]);
      for (const key of keys) {
        const payload = JSON.parse(
          Buffer.from(key.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"),
        );
        if (payload.tier === tier) {
          chosen = { key, payload, message };
          break;
        }
      }
      if (chosen) break;
    }
  }
  if (chosen) break;
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
if (!chosen) {
  console.error(JSON.stringify({ ok: false, requested, reason: `no Pegbar ${tier} email for ${to}` }, null, 2));
  process.exit(1);
}
await mkdir(dirname(out), { recursive: true });
await writeFile(out, chosen.key, { mode: 0o600 });
console.log(
  JSON.stringify(
    {
      ok: true,
      requested,
      to,
      subject: chosen.message.subject,
      from: chosen.message.from,
      receivedAt: chosen.message.receivedAt,
      tier: chosen.payload.tier,
      seats: chosen.payload.seats,
      expiresUnix: chosen.payload.expiresUnix,
      keyPrefix: `${chosen.key.slice(0, 18)}…`,
      savedTo: out,
    },
    null,
    2,
  ),
);
