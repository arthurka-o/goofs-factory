//! Goofs Factory server: accounts, billing, the metered vendor gateway and signed feeds. It stores no
//! user goofs, state or stream content. Gateway payloads are transient.

#![allow(clippy::disallowed_types)]

pub mod auth;
pub mod config;
pub mod crypto;
pub mod db;
#[path = "../../diagnostics.rs"]
pub mod diagnostics;
pub mod gateway;
pub mod http;
pub mod library;
mod reports;
pub mod stripe;
pub mod test_mode;
pub mod updates;

use std::future::Future;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::Context;
use tokio::net::TcpListener;
use tokio::sync::watch;

use crate::config::Config;
use crate::db::Db;
use crate::http::AppState;

/// Milliseconds since the unix epoch.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

/// A random opaque identifier of 32 hex characters.
pub fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// The bound server: shared state and the listener it serves on.
pub struct Server {
    state: Arc<AppState>,
    listener: TcpListener,
}

impl Server {
    /// Connects to Postgres, creates the schema, binds the listener and loads the feeds.
    pub async fn start(config: Config) -> anyhow::Result<Self> {
        let db = Db::connect(
            &config.database_url,
            config.create_database,
            config.db_pool_size,
            config.db_connect_attempts,
            config.db_connect_retry,
        )
        .await
        .context("connecting to Postgres")?;
        db.ensure_schema().await.context("creating the schema")?;
        let listener = TcpListener::bind(config.bind_addr)
            .await
            .with_context(|| format!("binding {}", config.bind_addr))?;
        let port = listener.local_addr()?.port();
        let origin = config
            .app_public_url
            .clone()
            .unwrap_or_else(|| format!("http://127.0.0.1:{port}"));
        let signing_key = match &config.signing_key_path {
            Some(path) => Some(crypto::load_signing_key(path).context("loading the signing key")?),
            None if config.test_mode => Some(crypto::test_signing_key()),
            None => None,
        };
        if let Some(key) = &signing_key {
            let public_key = hex::encode(key.verifying_key().to_bytes());
            tracing::info!(public_key = %public_key, "signing key loaded");
        }
        let http = reqwest::Client::builder()
            .timeout(config.upstream_timeout)
            .user_agent(concat!("goofs-server/", env!("CARGO_PKG_VERSION")))
            .build()
            .context("building the HTTP client")?;
        let state = Arc::new(AppState {
            kill_switch: AtomicBool::new(config.kill_switch),
            config,
            db,
            http,
            origin,
            signing_key,
            gateway: Arc::new(gateway::GatewayRuntime::default()),
            login: auth::LoginLimiter::default(),
        });
        if state.config.test_mode {
            tracing::warn!("test mode is on: fake vendors and the control surface are mounted");
            auth::ensure_test_account(&state)
                .await
                .map_err(|error| anyhow::anyhow!("creating the test account: {error}"))?;
        }
        library::load_catalog(&state).await?;
        if state.config.test_mode {
            library::seed_test_library(&state).await?;
            updates::seed_test_releases(&state).await?;
        }
        Ok(Self { state, listener })
    }

    /// The shared state, for callers that need the origin or the database.
    pub fn state(&self) -> &Arc<AppState> {
        &self.state
    }

    /// The address the listener is bound to.
    pub fn local_addr(&self) -> std::io::Result<SocketAddr> {
        self.listener.local_addr()
    }

    /// The ready line a harness can wait for on stdout.
    pub fn ready_line(&self) -> String {
        let port = self
            .local_addr()
            .map(|addr| addr.port())
            .unwrap_or_default();
        let pid = std::process::id();
        format!(
            "{{\"event\":\"ready\",\"url\":\"{}\",\"port\":{},\"pid\":{}}}",
            self.state.origin, port, pid
        )
    }

    /// Serves until `shutdown` resolves, then drains the open requests.
    pub async fn run(
        self,
        shutdown: impl Future<Output = ()> + Send + 'static,
    ) -> anyhow::Result<()> {
        let (stop, stop_rx) = watch::channel(false);
        let sweeper = tokio::spawn(sweep(self.state.clone(), stop_rx));
        let result = axum::serve(self.listener, http::router(self.state.clone()))
            .with_graceful_shutdown(async move {
                shutdown.await;
                let _ = stop.send(true);
            })
            .await;
        let _ = sweeper.await;
        result.context("serving the HTTP API")
    }
}

/// Closes reservations abandoned by a crash and removes expired auth rows.
async fn sweep(state: Arc<AppState>, mut stop: watch::Receiver<bool>) {
    let mut ticker = tokio::time::interval(Duration::from_secs(60));
    let mut retention = tokio::time::interval(Duration::from_secs(24 * 60 * 60));
    loop {
        tokio::select! {
            _ = ticker.tick() => {
                if let Err(error) = gateway::expire_reservations(&state).await {
                    tracing::warn!(error = %error, "reservation sweep failed");
                }
                if let Err(error) = reports::purge(&state).await {
                    tracing::warn!(error = %error, "beta report purge failed");
                }
                if let Err(error) = auth::purge_expired(&state).await {
                    tracing::warn!(error = %error, "auth sweep failed");
                }
            }
            _ = retention.tick() => {
                if let Err(error) = gateway::purge_ledger(&state).await {
                    tracing::warn!(error = %error, "the ledger purge failed");
                }
            }
            _ = stop.changed() => break,
        }
    }
}
