CREATE TABLE IF NOT EXISTS beta_daily_limits (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  user_limit BIGINT NOT NULL DEFAULT 2000000 CHECK (user_limit BETWEEN 0 AND 9007199254740991),
  shared_limit BIGINT NOT NULL DEFAULT 8000000 CHECK (shared_limit BETWEEN 0 AND 9007199254740991)
);
INSERT INTO beta_daily_limits DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS beta_daily_overrides (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  token_limit BIGINT NOT NULL CHECK (token_limit BETWEEN 0 AND 9007199254740991)
);

CREATE INDEX IF NOT EXISTS usage_ledger_llm_day_idx
  ON usage_ledger (created_at_ms) WHERE kind = 'reserve' AND operation = 'llm.complete';
