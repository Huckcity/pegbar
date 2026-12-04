# Pegbar licence Worker

Sells Pegbar Pro and Studio, mints the offline Ed25519 keys the engine verifies, and
keeps subscriptions and refunds in step with Stripe. Deployed at
`https://pegbar-licence.adam-p-gibbons.workers.dev` for the sandbox.

## Endpoints

| Route | What it does |
|---|---|
| `GET /` | shop front; the product page can link the Stripe payment links directly |
| `POST /api/checkout` | Pro (one-off) or Studio (per-seat monthly) Checkout Session |
| `GET /claim` | claim page; the session id arrives in the fragment and is POSTed |
| `POST /api/claim` | one-time key display for a paid session |
| `POST /api/licence` | email the keys bought with an address |
| `POST /api/stripe` | signed webhooks: issue, renew, cancel, refund, dispute, failed invoice |
| `GET /api/health` | configuration and signing self-check |

Every endpoint has a fixed-window limit in D1. Checkout and resend add a global cap;
the resend address cap counts messages actually sent, not attempts by a stranger.

## Configuration

Worker secrets:

- `STRIPE_SECRET_KEY` — a live/test secret key in production. In the sandbox this is
  the bearer token for `tools/stripe-proxy.mjs`.
- `STRIPE_WEBHOOK_SECRET` — the signing secret of the webhook endpoint.
- `LICENCE_PRIVATE_KEY` — base64 PKCS#8 Ed25519 private key. Never commit it.

Vars: `LIVEMODE`, `PUBLIC_ORIGIN`, `STRIPE_PRICE_PRO`, `STRIPE_PRICE_STUDIO`,
`PAYMENT_LINK_PRO`, `PAYMENT_LINK_STUDIO`, `LICENCE_PUBLIC_KEY`, `EMAIL_FROM`,
`EMAIL_REPLY_TO`. `STRIPE_API` is empty in production and only points at a
`*.trycloudflare.com` bridge in the sandbox.

Production deploy: `npx wrangler deploy` after setting the three secrets, with
`LIVEMODE=true`, live price ids, a real `STRIPE_SECRET_KEY`, and `STRIPE_API` empty.
Apply `schema.sql` with `wrangler d1 execute <db> --remote --file=schema.sql`.

## The key

`PEGBAR1.<base64url camelCase JSON>.<base64url Ed25519 signature over the payload>`,
fixed by `crates/pegbar-core/src/licence.rs`. `app/src/licence-key.ts` holds the
matching public key. The Worker signs from the D1 row on every display or resend; D1
never stores a key.

## Sandbox proof

```sh
tools/sandbox-tunnel.sh up       # prints the tunnel URL; token stays in .sandbox/
npx wrangler deploy --var STRIPE_API:<url>
tools/sandbox-tunnel.sh down     # nothing public remains
node tools/sandbox-pay.mjs --link <payment link> --email <buyer> --out .sandbox/pro.key
node tools/verify-engine.mjs "$(cat .sandbox/pro.key)"
```

The claim page must be the thing that mints a proof key. `tools/sandbox-pay.mjs`
writes the key file `0600`, prints no session id or claim URL, and takes no screenshot
of a page that shows a key.

## Residual risk: offline refunds

A refund or chargeback marks the licence revoked in D1 and stops new keys or resends
from being issued; a Studio refund also cancels the subscription at Stripe. **An
already-issued perpetual Pro key still verifies**, because Ed25519 verification is
offline and nothing can recall it. Making refunds fully enforceable needs either a
finite Pro expiry (with reissue/renewal) or an online revocation check in the app.
That is a product decision, not something this Worker can code around without changing
the key format.

## Claim URLs and logs

New Checkout Sessions and payment links use `/claim#session_id=…`; the fragment never
reaches the Worker, the tail consumer, Workers Logs or the proxy. A legacy
`GET /claim?session_id=…` remains for old links. `observability.redact_query_string`
is on, and the proxy logs ids as `:id`, never the value. `lookout-tail` still receives
the request line for legacy links.
