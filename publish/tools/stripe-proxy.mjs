#!/usr/bin/env node
// A tiny, allowlisted Stripe API proxy for the sandbox deployment. The Stripe CLI is
// logged into the ALGD Tests sandbox with an OAuth session, not a secret key, so this
// process answers the Worker's reads and the Checkout Session create by running the
// CLI. It listens on loopback; tools/sandbox-tunnel.sh exposes it through a quick
// Cloudflare Tunnel. The Worker sends a bearer token from its STRIPE_SECRET_KEY secret.
//
//   PROXY_TOKEN=... node tools/stripe-proxy.mjs
//
// Only the endpoints this Worker actually uses are reachable. A path, method or field
// outside the allowlist is a 404 before the CLI is started. No body or token is logged.

import { createServer } from "node:http";
import { spawn } from "node:child_process";

const PORT = Number(process.env.PORT || 12111);
const TOKEN = String(process.env.PROXY_TOKEN || "");
if (!TOKEN || TOKEN.length < 24) {
  console.error("stripe-proxy: PROXY_TOKEN must be set to at least 24 characters");
  process.exit(2);
}

const ALLOW = [
  { method: "GET", re: /^\/v1\/account$/ },
  { method: "POST", re: /^\/v1\/checkout\/sessions$/ },
  { method: "GET", re: /^\/v1\/checkout\/sessions\/[A-Za-z0-9_]{3,255}$/ },
  { method: "GET", re: /^\/v1\/subscriptions\/[A-Za-z0-9_]{3,255}$/ },
  { method: "DELETE", re: /^\/v1\/subscriptions\/[A-Za-z0-9_]{3,255}$/ },
  { method: "GET", re: /^\/v1\/invoices\/[A-Za-z0-9_]{3,255}$/ },
];
const FIELD = /^(mode|success_url|cancel_url|client_reference_id|customer_email|billing_address_collection|line_items\[0\]\[price\]|line_items\[0\]\[quantity\]|metadata\[(product|plan|seats|account)\]|subscription_data\[description\]|subscription_data\[metadata\]\[(product|plan|seats|account)\]|payment_intent_data\[metadata\]\[(product|plan|account)\])$/;

/** Never log a session, subscription, invoice or customer id. */
function safePath(path) {
  return path
    .replace(/\/v1\/checkout\/sessions\/[^/]+/, "/v1/checkout/sessions/:id")
    .replace(/\/v1\/subscriptions\/[^/]+/, "/v1/subscriptions/:id")
    .replace(/\/v1\/invoices\/[^/]+/, "/v1/invoices/:id");
}

const buckets = new Map();
function overLimit(bucket) {
  const minute = Math.floor(Date.now() / 60000);
  const key = `${bucket}:${minute}`;
  const count = (buckets.get(key) || 0) + 1;
  buckets.set(key, count);
  if (buckets.size > 5000) {
    for (const name of buckets.keys()) if (!name.endsWith(`:${minute}`)) buckets.delete(name);
  }
  return count > 300;
}

function same(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  let different = 0;
  for (let i = 0; i < left.length; i++) different |= left[i] ^ right[i];
  return different === 0;
}

function childEnvironment() {
  const env = { STRIPE_API_KEY: "" };
  for (const name of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "XDG_CONFIG_HOME",
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}

function run(args) {
  return new Promise((resolve) => {
    const child = spawn("stripe", args, {
      env: childEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const cap = 2 * 1024 * 1024;
    child.stdout.on("data", (chunk) => {
      if (stdout.length < cap) stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < cap) stderr += chunk;
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), 20_000);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function reply(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

const server = createServer(async (request, response) => {
  const ip = request.socket.remoteAddress || "local";
  const header = String(request.headers.authorization || "");
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!same(token, TOKEN)) {
    if (overLimit(`unauth:${ip}`)) return reply(response, 429, { error: { message: "rate limited" } });
    return reply(response, 401, { error: { message: "unauthorized" } });
  }
  if (overLimit("authenticated")) return reply(response, 429, { error: { message: "rate limited" } });
  const url = new URL(request.url || "/", "http://127.0.0.1");
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method || "GET";
  const allowed = ALLOW.some((entry) => entry.method === method && entry.re.test(path));
  if (!allowed) {
    console.error(`proxy: refused ${method} ${safePath(path)}`);
    return reply(response, 404, { error: { message: "not found" } });
  }
  const onlyExpand = [...url.searchParams.keys()].every((key) => key === "expand[]");
  if (!onlyExpand || url.searchParams.getAll("expand[]").some((value) => value !== "line_items")) {
    return reply(response, 400, { error: { message: "only expand[]=line_items is allowed" } });
  }

  let args;
  if (method === "POST") {
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 16 * 1024) return reply(response, 413, { error: { message: "too large" } });
      chunks.push(chunk);
    }
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    if (form.toString().length > 8 * 1024) return reply(response, 413, { error: { message: "too large" } });
    for (const [name, value] of form) {
      if (!FIELD.test(name)) return reply(response, 400, { error: { message: `field not allowed: ${name}` } });
      if (/[\r\n\0]/.test(value)) return reply(response, 400, { error: { message: "newline in a field" } });
      if (value.startsWith("@")) return reply(response, 400, { error: { message: "at-file fields are not allowed" } });
      if (name === "success_url" || name === "cancel_url") {
        if (!/^https:\/\/[^?#]+/.test(value)) return reply(response, 400, { error: { message: "checkout URL must be https" } });
      }
      if (name === "line_items[0][price]" && !/^price_[A-Za-z0-9]+$/.test(value)) {
        return reply(response, 400, { error: { message: "not a price id" } });
      }
      if (name === "line_items[0][quantity]" && !/^\d{1,3}$/.test(value)) {
        return reply(response, 400, { error: { message: "not a quantity" } });
      }
      if (name === "client_reference_id" && !/^pbacct_[A-Za-z0-9_-]{10,64}$/.test(value)) {
        return reply(response, 400, { error: { message: "not an account id" } });
      }
    }
    args = ["post", path];
    const idempotency = String(request.headers["idempotency-key"] || "");
    if (idempotency) {
      if (!/^[A-Za-z0-9._:-]{1,255}$/.test(idempotency)) {
        return reply(response, 400, { error: { message: "bad idempotency key" } });
      }
      args.push("-i", idempotency);
    }
    for (const [name, value] of form) args.push("-d", `${name}=${value}`);
  } else if (method === "DELETE") {
    args = ["delete", path, "--confirm"];
  } else {
    args = ["get", path];
    if (url.searchParams.getAll("expand[]").length) args.push("-e", "line_items");
  }

  const result = await run(args);
  console.log(`proxy: ${method} ${safePath(path)} -> ${result.code === 0 ? 200 : 502}`);
  if (result.code !== 0) {
    const message = result.stderr.split("\n").filter(Boolean).slice(-1)[0] || "stripe CLI failed";
    return reply(response, 502, { error: { message: message.slice(0, 300) } });
  }
  let value;
  try {
    value = JSON.parse(result.stdout);
  } catch {
    return reply(response, 502, { error: { message: "stripe CLI returned no JSON" } });
  }
  return reply(response, 200, value);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`stripe-proxy: http://127.0.0.1:${PORT}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
