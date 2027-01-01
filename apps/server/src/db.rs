//! Postgres access: a small pool with connect retry and transactional schema migrations.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, ensure};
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

    /// Serializes startup across servers and commits all pending versions together.
    pub async fn ensure_schema(&self) -> anyhow::Result<()> {
        let mut conn = self.conn().await?;
        let tx = conn.transaction().await?;
        tx.batch_execute(
            "SELECT pg_advisory_xact_lock(1735356262, 1);
             CREATE TABLE IF NOT EXISTS goofs_schema_migrations (
               version INTEGER PRIMARY KEY CHECK (version > 0),
               applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
             );",
        )
        .await
        .context("cannot initialize PostgreSQL migrations; check schema permissions and retry")?;
        let history = tx
            .query(
                "SELECT version FROM goofs_schema_migrations ORDER BY version",
                &[],
            )
            .await
            .context(
                "cannot read goofs_schema_migrations; check the database and server version",
            )?;
        for (expected, row) in (1_i32..).zip(&history) {
            let version: i32 = row.try_get(0)?;
            ensure!(
                version <= MIGRATIONS.len() as i32,
                "PostgreSQL schema version {version} is newer than this server supports ({}); upgrade the server",
                MIGRATIONS.len()
            );
            ensure!(
                version == expected,
                "missing PostgreSQL migration {expected}; verify migration history against a backup before retrying"
            );
        }
        for (version, &sql) in (1_i32..).zip(MIGRATIONS).skip(history.len()) {
            tx.batch_execute(sql).await.with_context(|| format!(
                "PostgreSQL migration {version} failed; correct the schema or permissions and restart"
            ))?;
            tx.execute(
                "INSERT INTO goofs_schema_migrations (version) VALUES ($1)",
                &[&version],
            )
            .await
            .with_context(|| format!(
                "cannot record PostgreSQL migration {version}; check history and permissions before retrying"
            ))?;
        }
        tx.commit()
            .await
            .context("cannot confirm PostgreSQL migrations; check connectivity and restart")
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

// Append only: the first four steps also adopt unversioned installations.
const MIGRATIONS: &[&str] = &[
    include_str!("db/001_core.sql"),
    include_str!("db/002_invites.sql"),
    include_str!("db/003_limits.sql"),
    include_str!("db/004_reports.sql"),
    include_str!("db/005_goof_ratings.sql"),
];
