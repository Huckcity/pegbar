import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

const PORT = 12112;
const TOKEN = "proxy-test-token-0123456789abcdef";

async function start() {
  const child = spawn(process.execPath, ["tools/stripe-proxy.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, PROXY_TOKEN: TOKEN, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("proxy did not start")), 10_000);
    child.stdout.on("data", (chunk) => {
      if (String(chunk).includes(`127.0.0.1:${PORT}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", () => {
      clearTimeout(timer);
      reject(new Error("proxy exited"));
    });
  });
  return child;
}

test("the proxy authenticates before limiting and rejects @-file fields", async () => {
  const child = await start();
  try {
    // 300 unauthenticated calls are 401; the 301st is the unauthenticated bucket's
    // 429. A separate authenticated bucket must remain usable.
    let last;
    for (let index = 0; index < 300; index++) {
      last = await fetch(`http://127.0.0.1:${PORT}/v1/account`);
      assert.equal(last.status, 401, `unauth ${index + 1}`);
    }
    const limited = await fetch(`http://127.0.0.1:${PORT}/v1/account`);
    assert.equal(limited.status, 429);

    const authenticated = await fetch(`http://127.0.0.1:${PORT}/v1/not-allowed`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    assert.equal(authenticated.status, 404, "auth passed and the authenticated bucket is separate");

    const atFile = await fetch(`http://127.0.0.1:${PORT}/v1/checkout/sessions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "mode=payment&metadata[plan]=@/tmp/pegbar-upload-test",
    });
    assert.equal(atFile.status, 400);
    assert.match((await atFile.json()).error.message, /at-file/);

    const badKey = await fetch(`http://127.0.0.1:${PORT}/v1/checkout/sessions`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": "bad key!",
      },
      body: "mode=payment&metadata[plan]=pro",
    });
    assert.equal(badKey.status, 400);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.on("exit", resolve));
  }
});
