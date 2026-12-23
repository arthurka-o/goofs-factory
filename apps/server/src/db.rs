//! Postgres access: a small pool with connect retry and the fresh idempotent schema.

use std::sync::Arc;
use std::time::Duration;

use thiserror::Error;
use tokio::sync::{Mutex, OwnedSemaphorePermit, Semaphore};
use tokio_postgres::error::SqlState;
use tokio_postgres::{Client, NoTls, Transaction};
use url::Url;

/// Failures of the database layer.
#[derive(Debug, Error)]
pub enum DbError {
    #[error("database error: {0}")]
    Postgres(#[from] tokio_postgres::Error),
    #[error("the database pool is closed")]
    Closed,
    #[error("the database URL is not a valid postgres URL")]
    InvalidUrl,
}

impl DbError {
    fn is_missing_database(&self) -> bool {
        matches!(self, DbError::Postgres(error) if error.code() == Some(&SqlState::INVALID_CATALOG_NAME))
    }
}

/// The pool. Every connection is a tokio-postgres client driven by its own task.
#[derive(Clone)]
pub struct Db {
    inner: Arc<Inner>,
}

struct Inner {
    url: String,
    idle: Mutex<Vec<Client>>,
    permits: Arc<Semaphore>,
}

/// A checked-out connection. It returns to the pool unless it is closed.
pub struct Conn {
    inner: Arc<Inner>,
    client: Option<Client>,
    _permit: OwnedSemaphorePermit,
}

impl Conn {
    /// The client behind this checkout.
    pub fn client(&self) -> &Client {
        self.client.as_ref().expect("a checked-out connection")
    }

    /// Starts a transaction on this connection.
    pub async fn transaction(&mut self) -> Result<Transaction<'_>, DbError> {
        Ok(self
            .client
            .as_mut()
            .expect("a checked-out connection")
            .transaction()
            .await?)
    }
}

impl Drop for Conn {
    fn drop(&mut self) {
        let Some(client) = self.client.take() else {
            return;
        };
        if client.is_closed() {
            return;
        }
        let inner = self.inner.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                inner.idle.lock().await.push(client);
            });
        }
    }
}

impl Db {
    /// Connects with retry. With `create_if_missing` the named database is created when absent.
    pub async fn connect(
        url: &str,
        create_if_missing: bool,
        pool_size: usize,
        attempts: u32,
        retry: Duration,
    ) -> Result<Self, DbError> {
        let db = Db {
            inner: Arc::new(Inner {
                url: url.to_string(),
                idle: Mutex::new(Vec::new()),
                permits: Arc::new(Semaphore::new(pool_size.max(1))),
            }),
        };
        let mut last = DbError::Closed;
        for attempt in 1..=attempts.max(1) {
            match db.open().await {
                Ok(client) => {
                    db.inner.idle.lock().await.push(client);
                    return Ok(db);
                }
                Err(error) => {
                    tracing::warn!(attempt, error = %error, "database connection failed");
                    let missing = error.is_missing_database();
                    last = error;
                    if missing && create_if_missing {
                        if let Err(error) = create_database(url).await {
                            tracing::warn!(error = %error, "cannot create the database");
                        }
                        continue;
                    }
                    tokio::time::sleep(retry).await;
                }
            }
        }
        Err(last)
    }

    async fn open(&self) -> Result<Client, DbError> {
        let (client, connection) = tokio_postgres::connect(&self.inner.url, NoTls).await?;
        tokio::spawn(async move {
            if let Err(error) = connection.await {
                tracing::warn!(error = %error, "database connection ended");
            }
        });
        Ok(client)
    }

    /// Checks out a connection, replacing an idle one that the server closed.
    pub async fn conn(&self) -> Result<Conn, DbError> {
        let permit = self
            .inner
            .permits
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| DbError::Closed)?;
        let client = match self.inner.idle.lock().await.pop() {
            Some(client) if !client.is_closed() => client,
            _ => self.open().await?,
        };
        Ok(Conn {
            inner: self.inner.clone(),
            client: Some(client),
            _permit: permit,
        })
    }

    /// Creates the schema when it is absent. Existing tables are left alone.
    pub async fn ensure_schema(&self) -> Result<(), DbError> {
        let conn = self.conn().await?;
        conn.client().batch_execute(SCHEMA).await?;
        Ok(())
    }

    /// Whether the database answers a trivial query.
    pub async fn ping(&self) -> bool {
        match self.conn().await {
            Ok(conn) => conn.client().query_one("SELECT 1", &[]).await.is_ok(),
            Err(_) => false,
        }
    }
}

async fn create_database(url: &str) -> Result<(), DbError> {
    let mut parsed = Url::parse(url).map_err(|_| DbError::InvalidUrl)?;
    let name = parsed.path().trim_start_matches('/').to_string();
    let plain = !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !plain || name.len() > 63 {
        return Err(DbError::InvalidUrl);
    }
    parsed.set_path("/postgres");
    let (client, connection) = tokio_postgres::connect(parsed.as_str(), NoTls).await?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    let exists = client
        .query_opt("SELECT 1 FROM pg_database WHERE datname = $1", &[&name])
        .await?
        .is_some();
    if !exists {
        client
            .batch_execute(&format!("CREATE DATABASE \"{name}\""))
            .await?;
        tracing::info!(database = %name, "database created");
    }
    Ok(())
}

const SCHEMA: &str = r#"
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

CREATE TABLE IF NOT EXISTS beta_invites (
  code_hash TEXT PRIMARY KEY CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  account_id TEXT UNIQUE REFERENCES accounts(id),
  twitch_login TEXT,
  claimed_at_ms BIGINT,
  revoked_at_ms BIGINT,
  CHECK ((account_id IS NULL) = (claimed_at_ms IS NULL)),
  CHECK ((account_id IS NULL) = (twitch_login IS NULL))
);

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
CREATE INDEX IF NOT EXISTS usage_ledger_llm_day_idx
  ON usage_ledger (created_at_ms) WHERE kind = 'reserve' AND operation = 'llm.complete';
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
"#;
