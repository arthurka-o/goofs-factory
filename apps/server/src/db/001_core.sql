CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  password_hash TEXT,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro')),
  subscription_status TEXT NOT NULL DEFAULT 'incomplete'
    CHECK (subscription_status IN ('active', 'trialing', 'past_due', 'canceled', 'incomplete')),
  stripe_customer_id TEXT UNIQUE,
  current_period_end_ms BIGINT,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_codes (
  code_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL CHECK (code_challenge_method = 'S256'),
  state TEXT,
  expires_at_ms BIGINT NOT NULL,
  created_at_ms BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_codes_expires_idx ON auth_codes (expires_at_ms);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT NOT NULL,
  revoked_at_ms BIGINT
);
CREATE INDEX IF NOT EXISTS sessions_account_idx ON sessions (account_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at_ms);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT NOT NULL,
  consumed_at_ms BIGINT,
  revoked_at_ms BIGINT
);

CREATE TABLE IF NOT EXISTS usage_ledger (
  entry_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  request_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reserve', 'settle', 'refund')),
  reservation_id TEXT,
  operation TEXT NOT NULL,
  model TEXT NOT NULL,
  units BIGINT NOT NULL CHECK (units >= 0),
  vendor_reported_units BIGINT,
  amount_micro_cents BIGINT NOT NULL CHECK (amount_micro_cents >= 0),
  reason TEXT,
  created_at_ms BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS usage_ledger_settle_once
  ON usage_ledger (reservation_id) WHERE kind = 'settle';
CREATE UNIQUE INDEX IF NOT EXISTS usage_ledger_refund_once
  ON usage_ledger (reservation_id) WHERE kind = 'refund';
CREATE INDEX IF NOT EXISTS usage_ledger_reservation_idx ON usage_ledger (reservation_id);
CREATE INDEX IF NOT EXISTS usage_ledger_account_key_idx
  ON usage_ledger (account_id, idempotency_key);

CREATE TABLE IF NOT EXISTS usage_accounts (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  spend_limit_micro_cents BIGINT,
  spend_used_micro_cents BIGINT NOT NULL DEFAULT 0,
  reserved_micro_cents BIGINT NOT NULL DEFAULT 0,
  period_started_ms BIGINT NOT NULL,
  concurrency_limit BIGINT NOT NULL,
  request_limit_per_minute BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS library_artifacts (
  artifact_id TEXT PRIMARY KEY,
  goof_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  curated_version TEXT NOT NULL,
  media_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL,
  digest TEXT NOT NULL,
  signature TEXT NOT NULL,
  release_id TEXT,
  integrations JSONB NOT NULL DEFAULT '[]'::jsonb,
  permissions_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
  extension_dependencies JSONB NOT NULL DEFAULT '[]'::jsonb,
  storage_path TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS library_artifacts_goof_idx ON library_artifacts (goof_id, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS update_releases (
  channel TEXT NOT NULL CHECK (channel IN ('stable', 'beta')),
  sequence BIGINT NOT NULL CHECK (sequence > 0),
  release_id TEXT NOT NULL,
  published_at_ms BIGINT NOT NULL,
  artifacts JSONB NOT NULL,
  signature TEXT NOT NULL,
  created_at_ms BIGINT NOT NULL,
  PRIMARY KEY (channel, sequence),
  UNIQUE (channel, release_id)
);

CREATE TABLE IF NOT EXISTS stripe_events (
  event_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  livemode BOOLEAN NOT NULL,
  created TEXT NOT NULL,
  received_at_ms BIGINT NOT NULL,
  processed_at_ms BIGINT
);

CREATE OR REPLACE FUNCTION goofs_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND TG_TABLE_NAME = 'usage_ledger'
     AND OLD.created_at_ms < (extract(epoch FROM now()) * 1000)::bigint - 34560000000 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'table % is append-only', TG_TABLE_NAME;
END;
$$;

CREATE OR REPLACE FUNCTION goofs_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table % rows are immutable', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS usage_ledger_append_only ON usage_ledger;
CREATE TRIGGER usage_ledger_append_only
  BEFORE UPDATE OR DELETE ON usage_ledger
  FOR EACH ROW EXECUTE FUNCTION goofs_append_only();

DROP TRIGGER IF EXISTS update_releases_append_only ON update_releases;
CREATE TRIGGER update_releases_append_only
  BEFORE UPDATE OR DELETE ON update_releases
  FOR EACH ROW EXECUTE FUNCTION goofs_append_only();

DROP TRIGGER IF EXISTS library_artifacts_no_update ON library_artifacts;
CREATE TRIGGER library_artifacts_no_update
  BEFORE UPDATE ON library_artifacts
  FOR EACH ROW EXECUTE FUNCTION goofs_no_update();
