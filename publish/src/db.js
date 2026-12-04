// D1 access. Every read and write is scoped by a licence, session, subscription or
// account id; no query accepts raw SQL from a request.

import { normalizeEmail } from "./util.js";

/** A 128-bit random id with a readable prefix. Never derived from a request. */
export function newId(prefix) {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const text = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${text}`;
}

export async function findOrCreateAccount(db, email, now) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const row = await db
    .prepare(
      `INSERT INTO accounts (id, email, created_unix, updated_unix)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (email) DO UPDATE SET updated_unix = excluded.updated_unix
       RETURNING *`,
    )
    .bind(newId("pbacct"), normalized, now, now)
    .first();
  return row || null;
}

export function accountById(db, id) {
  return db.prepare("SELECT * FROM accounts WHERE id = ?").bind(id).first();
}

export function accountByEmail(db, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return Promise.resolve(null);
  return db.prepare("SELECT * FROM accounts WHERE email = ?").bind(normalized).first();
}

export function licenceById(db, id) {
  return db.prepare("SELECT * FROM licences WHERE id = ?").bind(id).first();
}

export function licenceBySession(db, sessionId) {
  return db
    .prepare("SELECT * FROM licences WHERE stripe_session_id = ?")
    .bind(sessionId)
    .first();
}

export function licenceBySubscription(db, subscriptionId) {
  return db
    .prepare("SELECT * FROM licences WHERE stripe_subscription_id = ?")
    .bind(subscriptionId)
    .first();
}

export function licencesForAccount(db, accountId) {
  return db
    .prepare("SELECT * FROM licences WHERE account_id = ? ORDER BY issued_unix DESC, id DESC")
    .bind(accountId)
    .all()
    .then((result) => result.results || []);
}

/**
 * Insert the licence a paid checkout bought, or bring an existing one up to date.
 * A cancelled licence is never revived by a duplicate checkout event, and an expiry
 * only ever moves forward here: renewals handle backward movement explicitly.
 */
export async function recordPurchase(db, purchase, accountId, now) {
  const row = await db
    .prepare(
      `INSERT INTO licences (
         id, account_id, tier, seats, status, issued_unix, expires_unix,
         stripe_session_id, stripe_subscription_id, stripe_customer_id,
         stripe_payment_intent_id, stripe_invoice_id, revoked_unix,
         checkout_email, claimed_unix, emailed_revision, last_email_id,
         cancel_at_period_end, updated_unix
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, NULL, ?, ?)
       ON CONFLICT (stripe_session_id) DO UPDATE SET
         seats = CASE WHEN licences.status = 'cancelled' THEN licences.seats ELSE excluded.seats END,
         status = CASE WHEN licences.status = 'cancelled' THEN 'cancelled' ELSE excluded.status END,
         expires_unix = CASE
           WHEN licences.status = 'cancelled' THEN licences.expires_unix
           WHEN excluded.expires_unix IS NULL THEN licences.expires_unix
           WHEN licences.expires_unix IS NULL THEN excluded.expires_unix
           WHEN excluded.expires_unix > licences.expires_unix THEN excluded.expires_unix
           ELSE licences.expires_unix
         END,
         stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, licences.stripe_subscription_id),
         stripe_customer_id = COALESCE(excluded.stripe_customer_id, licences.stripe_customer_id),
         stripe_payment_intent_id = COALESCE(licences.stripe_payment_intent_id, excluded.stripe_payment_intent_id),
         stripe_invoice_id = COALESCE(licences.stripe_invoice_id, excluded.stripe_invoice_id),
         cancel_at_period_end = CASE WHEN licences.status = 'cancelled' THEN 0 ELSE excluded.cancel_at_period_end END,
         updated_unix = excluded.updated_unix
       RETURNING *`,
    )
    .bind(
      newId("lic"),
      accountId,
      purchase.plan,
      purchase.seats,
      purchase.status,
      purchase.issuedUnix || now,
      purchase.expiresUnix,
      purchase.sessionId,
      purchase.subscriptionId || null,
      purchase.customerId || null,
      purchase.paymentIntentId || null,
      purchase.invoiceId || null,
      purchase.email,
      purchase.cancelAtPeriodEnd ? 1 : 0,
      now,
    )
    .first();
  return row || null;
}

/** Map a Stripe subscription status to the licence status we store. */
export function licenceStatusFor(subscriptionStatus) {
  if (subscriptionStatus === "active" || subscriptionStatus === "trialing") return "active";
  if (subscriptionStatus === "canceled" || subscriptionStatus === "incomplete_expired") return "cancelled";
  return "past_due";
}

/**
 * Bring a studio licence in line with the subscription Stripe has now. Returns the
 * updated row, or null when no licence has been attached to that subscription yet.
 */
export async function applySubscription(db, subscriptionId, terms, subscriptionStatus, now) {
  const status = licenceStatusFor(subscriptionStatus);
  const expiresNow = now - 1;
  const expiresNew = terms.end;
  return db
    .prepare(
      `UPDATE licences
       SET tier = 'studio',
           seats = CASE WHEN licences.status = 'cancelled' THEN licences.seats ELSE ? END,
           status = CASE WHEN licences.status = 'cancelled' THEN 'cancelled' ELSE ? END,
           expires_unix = CASE
             WHEN licences.status = 'cancelled' THEN licences.expires_unix
             WHEN ? = 'cancelled' THEN ?
             WHEN licences.expires_unix IS NULL THEN ?
             WHEN ? > licences.expires_unix THEN ?
             ELSE licences.expires_unix
           END,
           cancel_at_period_end = CASE WHEN licences.status = 'cancelled' THEN 0 ELSE ? END,
           updated_unix = ?
       WHERE stripe_subscription_id = ?
       RETURNING *`,
    )
    .bind(
      terms.seats,
      status,
      status,
      expiresNow,
      expiresNew,
      expiresNew,
      expiresNew,
      status === "cancelled" ? 0 : terms.cancelAtPeriodEnd ? 1 : 0,
      now,
      subscriptionId,
    )
    .first();
}

/** Cancellation: the licence stops now. Any key signed after this is already expired. */
export async function cancelSubscription(db, subscriptionId, now) {
  return db
    .prepare(
      `UPDATE licences
       SET status = 'cancelled', expires_unix = ?, cancel_at_period_end = 0, updated_unix = ?
       WHERE stripe_subscription_id = ?
       RETURNING *`,
    )
    .bind(now - 1, now, subscriptionId)
    .first();
}

/**
 * A refund or chargeback. The row is marked revoked and any key signed from it from
 * now on is already expired. An already-issued perpetual key cannot be recalled
 * offline; the README records that residual risk.
 */
export async function revokeLicenceByPaymentIntent(db, paymentIntentId, now) {
  if (!paymentIntentId) return null;
  return db
    .prepare(
      `UPDATE licences
       SET status = 'cancelled', revoked_unix = ?,
           expires_unix = CASE
             WHEN expires_unix IS NULL OR expires_unix > ? THEN ?
             ELSE expires_unix
           END,
           cancel_at_period_end = 0, updated_unix = ?
       WHERE stripe_payment_intent_id = ? AND revoked_unix IS NULL
       RETURNING *`,
    )
    .bind(now, now - 1, now - 1, now, paymentIntentId)
    .first();
}

export async function revokeLicenceBySubscription(db, subscriptionId, now) {
  if (!subscriptionId) return null;
  return db
    .prepare(
      `UPDATE licences
       SET status = 'cancelled', revoked_unix = ?,
           expires_unix = CASE
             WHEN expires_unix IS NULL OR expires_unix > ? THEN ?
             ELSE expires_unix
           END,
           cancel_at_period_end = 0, updated_unix = ?
       WHERE stripe_subscription_id = ? AND revoked_unix IS NULL
       RETURNING *`,
    )
    .bind(now, now - 1, now - 1, now, subscriptionId)
    .first();
}

/** A failed renewal: the key still runs to its signed period end, then stops. */
export async function markInvoiceFailed(db, subscriptionId, now) {
  if (!subscriptionId) return null;
  return db
    .prepare(
      `UPDATE licences
       SET status = CASE WHEN status = 'cancelled' THEN 'cancelled' ELSE 'past_due' END,
           updated_unix = ?
       WHERE stripe_subscription_id = ?
       RETURNING *`,
    )
    .bind(now, subscriptionId)
    .first();
}

/** Claim the one-time display. Returns false when someone already claimed it. */
export async function claimLicence(db, licenceId, now) {
  const row = await db
    .prepare(
      `UPDATE licences SET claimed_unix = ?
       WHERE id = ? AND claimed_unix IS NULL
       RETURNING id`,
    )
    .bind(now, licenceId)
    .first();
  return Boolean(row);
}

/** What this licence's key says. Used to avoid emailing the same key twice. */
export function revisionOf(licence) {
  return `${licence.tier}:${licence.seats}:${licence.expires_unix ?? "none"}:${licence.status}`;
}

/**
 * Atomically take the right to email this revision. Two concurrent webhook deliveries
 * see the same licence; only the one whose UPDATE matches sends the message.
 */
export async function claimEmailRevision(db, licenceId, revision, now) {
  const row = await db
    .prepare(
      `UPDATE licences SET emailed_revision = ?, updated_unix = ?
       WHERE id = ? AND (emailed_revision IS NULL OR emailed_revision <> ?)
       RETURNING *`,
    )
    .bind(revision, now, licenceId, revision)
    .first();
  return row || null;
}

/** Give the claim back when the provider refused the message, so a retry can send. */
export async function releaseEmailRevision(db, licenceId, revision, now) {
  await db
    .prepare(
      `UPDATE licences SET emailed_revision = NULL, updated_unix = ?
       WHERE id = ? AND emailed_revision = ?`,
    )
    .bind(now, licenceId, revision)
    .run();
}

export async function recordEmailMessage(db, licenceId, messageId, now) {
  await db
    .prepare(`UPDATE licences SET last_email_id = ?, updated_unix = ? WHERE id = ?`)
    .bind(messageId || null, now, licenceId)
    .run();
}

/** Used by the resend path, which deliberately sends a new copy of an existing key. */
export async function markEmailed(db, licenceId, revision, messageId, now) {
  await db
    .prepare(
      `UPDATE licences SET emailed_revision = ?, last_email_id = ?, updated_unix = ?
       WHERE id = ?`,
    )
    .bind(revision, messageId || null, now, licenceId)
    .run();
}

/**
 * Count one call in a fixed window. `bucket` names the route and caller; the window is
 * part of the key so a new minute or hour starts at one. Returns
 * { limited, retryAfter }.
 */
export async function rateLimit(db, bucket, limit, windowSeconds, now) {
  const row = await rateLimitHit(db, bucket, windowSeconds, now);
  return { limited: row.count > limit, retryAfter: row.retryAfter };
}

/** Increment one fixed-window bucket and return its new count. */
export async function rateLimitHit(db, bucket, windowSeconds, now) {
  const window = Math.floor(now / windowSeconds);
  const key = `${bucket}:${window}`;
  const expires = (window + 1) * windowSeconds;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, count, expires_unix)
       VALUES (?, 1, ?)
       ON CONFLICT (bucket) DO UPDATE SET count = count + 1
       RETURNING count, expires_unix`,
    )
    .bind(key, expires)
    .first();
  const retryAfter = Math.max(1, Number(row?.expires_unix || expires) - now);
  // Keep the table from growing forever without a cron. A rare delete is enough.
  const chance = crypto.getRandomValues(new Uint8Array(1))[0];
  if (chance < 3) {
    await db.prepare("DELETE FROM rate_limits WHERE expires_unix < ?").bind(now).run();
  }
  return { count: Number(row?.count || 1), retryAfter };
}

/** Read the current window's count without counting an attempt. */
export async function rateLimitCount(db, bucket, windowSeconds, now) {
  const key = `${bucket}:${Math.floor(now / windowSeconds)}`;
  const row = await db.prepare("SELECT count FROM rate_limits WHERE bucket = ?").bind(key).first();
  return Number(row?.count || 0);
}

/**
 * Remember a successfully handled Stripe event. Returns false when this event id was
 * already recorded, so a Stripe retry cannot send a second email.
 */
export async function recordEvent(db, event, outcome, now) {
  const row = await db
    .prepare(
      `INSERT INTO webhook_events (id, type, outcome, received_unix)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
    )
    .bind(String(event.id), String(event.type), String(outcome).slice(0, 200), now)
    .first();
  return Boolean(row);
}

export function databaseOk(db) {
  return db
    .prepare("SELECT 1 AS ok")
    .first()
    .then((row) => row?.ok === 1)
    .catch(() => false);
}
