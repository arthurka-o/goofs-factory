CREATE TABLE IF NOT EXISTS beta_reports (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  report_id UUID NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('feedback', 'crash', 'error')),
  message TEXT,
  screenshot_png BYTEA,
  diagnostics JSONB,
  created_at_ms BIGINT NOT NULL,
  PRIMARY KEY (account_id, report_id)
);
CREATE INDEX IF NOT EXISTS beta_reports_created ON beta_reports (created_at_ms);
