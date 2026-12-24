CREATE TABLE IF NOT EXISTS beta_invites (
  code_hash TEXT PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  account_id TEXT UNIQUE REFERENCES accounts(id),
  twitch_login TEXT,
  claimed_at_ms BIGINT,
  revoked_at_ms BIGINT,
  CHECK ((account_id IS NULL) = (claimed_at_ms IS NULL)),
  CHECK ((account_id IS NULL) = (twitch_login IS NULL))
);
