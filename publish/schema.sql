-- Pegbar's paid tier. One account per buyer email; one licence per Stripe Checkout
-- Session. A licence is minted only after Stripe says the session is paid. The key
-- itself is never stored: it is signed again from the row when it is shown or resent.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  created_unix INTEGER NOT NULL,
  updated_unix INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS licences (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  tier TEXT NOT NULL CHECK (tier IN ('pro', 'studio')),
  seats INTEGER NOT NULL CHECK (seats BETWEEN 1 AND 100),
  status TEXT NOT NULL CHECK (status IN ('active', 'past_due', 'cancelled')),
  issued_unix INTEGER NOT NULL,
  expires_unix INTEGER,
  stripe_session_id TEXT NOT NULL UNIQUE,
  stripe_subscription_id TEXT UNIQUE,
  stripe_customer_id TEXT,
  stripe_payment_intent_id TEXT,
  stripe_invoice_id TEXT,
  revoked_unix INTEGER,
  checkout_email TEXT NOT NULL,
  claimed_unix INTEGER,
  emailed_revision TEXT,
  last_email_id TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  updated_unix INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS licences_account ON licences (account_id);
CREATE INDEX IF NOT EXISTS licences_email ON licences (checkout_email);
CREATE INDEX IF NOT EXISTS licences_subscription ON licences (stripe_subscription_id);
CREATE INDEX IF NOT EXISTS licences_payment_intent ON licences (stripe_payment_intent_id);
CREATE INDEX IF NOT EXISTS licences_invoice ON licences (stripe_invoice_id);
CREATE INDEX IF NOT EXISTS licences_revoked ON licences (revoked_unix);

-- Fixed-window counters. One row per route + caller, reset when the window ends.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_unix INTEGER NOT NULL
);

-- Stripe retries; a successfully handled event id is recorded so a retry cannot
-- issue a second key or send a second email.
CREATE TABLE IF NOT EXISTS webhook_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  outcome TEXT NOT NULL,
  received_unix INTEGER NOT NULL
);
