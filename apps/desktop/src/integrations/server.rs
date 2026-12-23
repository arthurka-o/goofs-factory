//! The optional Goofs Factory server: account auth, managed gateway session, library and updates.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use super::keychain::{SecretStore, secret_key};
use super::support::{http_client, is_loopback_url, join_url, now_ms, run_blocking};
use super::twitch::PkcePair;
use crate::storage::Storage;

const BETA_ORIGIN: &str = "https://goofs.arthurka.eu";
static SESSION_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn beta_url() -> Option<String> {
    #[cfg(feature = "test-tooling")]
    if let Some(port) = std::env::var("GOOFS_TEST_BETA_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
    {
        return Some(format!("http://127.0.0.1:{port}"));
    }
    option_env!("GOOFS_BETA_URL")
        .filter(|url| *url == BETA_ORIGIN)
        .map(str::to_owned)
}

fn account_namespace() -> &'static str {
    if beta_url().is_some() {
        "goofs/beta"
    } else {
        "goofs/account"
    }
}

fn account_setting() -> &'static str {
    if beta_url().is_some() {
        "beta.session"
    } else {
        ACCOUNT_SETTING
    }
}

#[cfg(feature = "rune-ui")]
pub(crate) enum BetaError {
    Invite,
    Unauthorized,
    Disabled,
    Storage,
    Unavailable,
}

/// The default server origin, matching the server's loopback bind.
pub const DEFAULT_SERVER_URL: &str = "http://127.0.0.1:8787";
/// Environment variable overriding the server origin.
pub const SERVER_URL_ENV: &str = "GOOFS_SERVER_URL";
/// Settings key of the server origin.
pub const SERVER_URL_SETTING: &str = "integration.server.url";
/// Settings key of the server connection mode.
pub const SERVER_MODE_SETTING: &str = "integration.server.mode";
/// The official Goofs Factory server.
pub const SERVER_MODE_MANAGED: &str = "managed";
/// A server the user hosts.
pub const SERVER_MODE_SELF_HOSTED: &str = "self-hosted";
/// Settings key of the cached account metadata.
pub const ACCOUNT_SETTING: &str = "account.session";
/// Settings key of the remembered update sequence per channel prefix.
pub const UPDATE_SEQUENCE_PREFIX: &str = "updates.sequence.";
/// Settings key of the newest verified update manifest.
pub const UPDATE_MANIFEST_SETTING: &str = "updates.manifest";
/// Settings key prefix of the newest verified manifest per channel.
pub const UPDATE_MANIFEST_PREFIX: &str = "updates.manifest.";
/// Settings key prefix of the newest signed publication time per channel.
pub const UPDATE_PUBLISHED_PREFIX: &str = "updates.published.";
/// Settings key prefix of the latest release id per channel.
pub const UPDATE_RELEASE_PREFIX: &str = "updates.release.";
/// Settings key of the installed update and its rollback record.
pub const UPDATE_INSTALLED_SETTING: &str = "updates.installed";
/// Longest accepted age of a signed update manifest before it looks stale.
pub const MAX_UPDATE_AGE_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// Environment variable holding the hex public key of the update/library feeds.
pub const UPDATE_PUBKEY_ENV: &str = "GOOFS_UPDATE_PUBKEY";
/// File in the profile resources holding the hex public key of the update feed.
pub const UPDATE_PUBKEY_FILE: &str = "update.pub";
/// Largest artifact one sync downloads.
const MAX_ARTIFACT_BYTES: u64 = 64 * 1024 * 1024;

/// Failures of the server client.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerError {
    NotConfigured(String),
    Unauthorized,
    Invalid(String),
    Transport(String),
    Server(String),
    InvalidSignature(String),
    NoUpdate,
}

impl std::fmt::Display for ServerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotConfigured(message) => write!(f, "the server is not configured: {message}"),
            Self::Unauthorized => write!(f, "the server rejected the session"),
            Self::Invalid(message) => write!(f, "the server answer is not valid: {message}"),
            Self::Transport(message) => write!(f, "the server could not be reached: {message}"),
            Self::Server(message) => write!(f, "the server refused the request: {message}"),
            Self::InvalidSignature(message) => write!(f, "the signature is not valid: {message}"),
            Self::NoUpdate => write!(f, "no update is available"),
        }
    }
}

impl std::error::Error for ServerError {}

impl ServerError {
    /// A stable tag for the RPC layer.
    pub fn tag(&self) -> &'static str {
        match self {
            Self::NotConfigured(_) => "not_configured",
            Self::Unauthorized => "unauthorized",
            Self::Invalid(_) => "invalid_response",
            Self::Transport(_) => "transport_error",
            Self::Server(_) => "server_error",
            Self::InvalidSignature(_) => "invalid_signature",
            Self::NoUpdate => "not_found",
        }
    }
}

/// The account metadata shown in the window; secrets stay in the secret store.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMeta {
    pub account_id: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub plan: Option<String>,
    #[serde(default)]
    pub subscription_status: Option<String>,
    pub expires_at_ms: i64,
}

/// The installed update and the release it replaced, persisted for rollback.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallState {
    pub channel: String,
    pub sequence: i64,
    pub release_id: String,
    pub path: String,
    pub installed_at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous: Option<Box<UpdateInstallState>>,
}

#[cfg(feature = "rune-ui")]
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DailyTokens {
    pub used: u64,
    pub limit: u64,
    pub shared_used: u64,
    pub shared_limit: u64,
    pub resets_at_ms: i64,
}

/// The account view reported to the UI and RPC callers.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub configured: bool,
    pub connected: bool,
    pub mode: String,
    pub base_url: String,
    pub account_id: String,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub subscription_status: Option<String>,
    pub expires_at_ms: i64,
    pub error: Option<String>,
}

/// One loopback authorization waiting for the browser callback.
pub struct ServerAuthorization {
    pub authorize_url: String,
    pub redirect_uri: String,
    pub state: String,
    pub verifier: String,
    receiver: std_mpsc::Receiver<Result<String, ServerError>>,
}

impl std::fmt::Debug for ServerAuthorization {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServerAuthorization")
            .field("redirect_uri", &self.redirect_uri)
            .field("state", &self.state)
            .finish()
    }
}

impl ServerAuthorization {
    /// Checks for a browser callback without blocking.
    pub fn try_code(&self) -> Option<Result<String, ServerError>> {
        match self.receiver.try_recv() {
            Ok(result) => Some(result),
            Err(std_mpsc::TryRecvError::Empty) => None,
            Err(std_mpsc::TryRecvError::Disconnected) => Some(Err(ServerError::Transport(
                "the browser callback ended before answering".to_string(),
            ))),
        }
    }

    /// Waits for the browser callback and returns the authorization code.
    pub fn wait_code(self, timeout: Duration) -> Result<String, ServerError> {
        match self.receiver.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => Err(ServerError::Transport(
                "the browser did not answer the authorization in time".to_string(),
            )),
        }
    }
}

/// The desktop client of the optional Goofs Factory server.
#[derive(Clone)]
pub struct ServerClient {
    storage: Storage,
    secrets: Arc<dyn SecretStore>,
    http: Result<reqwest::Client, String>,
    resources: std::path::PathBuf,
}

impl std::fmt::Debug for ServerClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ServerClient")
            .field("base_url", &self.base_url().unwrap_or_default())
            .finish()
    }
}

impl ServerClient {
    /// Builds a client over one profile's storage and secret store.
    pub fn new(
        storage: Storage,
        secrets: Arc<dyn SecretStore>,
        resources: std::path::PathBuf,
    ) -> Self {
        let http = http_client(Duration::from_secs(15));
        Self {
            storage,
            secrets,
            http,
            resources,
        }
    }

    /// The connection mode: the official server or a self-hosted one.
    pub fn mode(&self) -> String {
        if beta_url().is_some() {
            return SERVER_MODE_MANAGED.into();
        }
        self.storage
            .setting(SERVER_MODE_SETTING)
            .ok()
            .flatten()
            .map(|value| value.trim().to_ascii_lowercase())
            .filter(|value| value == SERVER_MODE_SELF_HOSTED)
            .map(|_| SERVER_MODE_SELF_HOSTED.to_string())
            .unwrap_or_else(|| SERVER_MODE_MANAGED.to_string())
    }

    /// The configured server origin from the settings or environment.
    pub fn base_url(&self) -> Result<String, ServerError> {
        if let Some(url) = beta_url() {
            return Ok(url);
        }
        let env = std::env::var(SERVER_URL_ENV)
            .ok()
            .filter(|value| !value.trim().is_empty());
        let raw = if self.mode() == SERVER_MODE_SELF_HOSTED {
            let stored = self
                .storage
                .setting(SERVER_URL_SETTING)
                .ok()
                .flatten()
                .filter(|value| !value.trim().is_empty());
            stored
                .or(env)
                .unwrap_or_else(|| DEFAULT_SERVER_URL.to_string())
        } else {
            env.unwrap_or_else(|| DEFAULT_SERVER_URL.to_string())
        };
        let trimmed = raw.trim().trim_end_matches('/').to_string();
        validate_base(&trimmed)?;
        Ok(trimmed)
    }

    /// Stores the server origin after validating it.
    pub fn set_base_url(&self, url: &str) -> Result<String, ServerError> {
        let trimmed = url.trim().trim_end_matches('/').to_string();
        validate_base(&trimmed)?;
        self.storage
            .set_setting(SERVER_URL_SETTING, &trimmed)
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        Ok(trimmed)
    }

    /// The session token secret key.
    pub fn session_key() -> String {
        secret_key(account_namespace(), "session", "token")
    }

    /// The refresh token secret key.
    pub fn refresh_key() -> String {
        secret_key(account_namespace(), "session", "refresh")
    }

    /// Whether a session token is stored.
    pub fn has_session(&self) -> bool {
        self.secrets
            .get(&Self::session_key())
            .ok()
            .flatten()
            .is_some_and(|token| !token.is_empty())
    }

    /// The cached account metadata.
    pub fn meta(&self) -> Option<AccountMeta> {
        self.storage
            .setting(account_setting())
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<AccountMeta>(&raw).ok())
    }

    fn save_meta(&self, meta: &AccountMeta) {
        if let Ok(raw) = serde_json::to_string(meta) {
            let _ = self.storage.set_setting(account_setting(), &raw);
        }
    }

    fn store_tokens(&self, token: &TokenResponse) {
        let _ = self.secrets.set(&Self::session_key(), &token.session_token);
        let _ = self.secrets.set(&Self::refresh_key(), &token.refresh_token);
        let mut meta = self.meta().unwrap_or_default();
        meta.account_id = token.account_id.clone();
        meta.expires_at_ms = token.expires_at_ms;
        self.save_meta(&meta);
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn exchange_beta(&self, access: String, invite: String) -> Result<(), BetaError> {
        let base = beta_url().ok_or(BetaError::Unavailable)?;
        let _guard = SESSION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let http = self.http.clone().map_err(|_| BetaError::Unavailable)?;
        let token = run_blocking(async move {
            let mut body = json!({});
            if !invite.trim().is_empty() {
                body["inviteCode"] = json!(invite.trim());
            }
            let response = http
                .post(format!("{base}/v1/beta/twitch"))
                .bearer_auth(access)
                .json(&body)
                .send()
                .await
                .map_err(|_| BetaError::Unavailable)?;
            match response.status().as_u16() {
                200..=299 => response
                    .json::<TokenResponse>()
                    .await
                    .map_err(|_| BetaError::Unavailable),
                401 => Err(BetaError::Unauthorized),
                403 => Err(BetaError::Invite),
                503 => Err(BetaError::Disabled),
                _ => Err(BetaError::Unavailable),
            }
        })
        .map_err(|_| BetaError::Unavailable)??;
        if !token
            .account_id
            .strip_prefix("twitch:")
            .is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(BetaError::Unavailable);
        }
        self.storage
            .set_setting("integration.llm.mode", "managed")
            .map_err(|_| BetaError::Storage)?;
        self.save_beta(&token)
            .inspect_err(|_| self.clear_tokens())
            .map_err(|_| BetaError::Storage)
    }

    fn save_beta(&self, token: &TokenResponse) -> Result<(), ServerError> {
        let fail = || ServerError::Invalid("could not save beta session".into());
        if token.session_token.is_empty()
            || token.refresh_token.is_empty()
            || token.expires_at_ms <= now_ms()
        {
            return Err(fail());
        }
        let meta = AccountMeta {
            account_id: token.account_id.clone(),
            plan: Some("pro".into()),
            subscription_status: Some("trialing".into()),
            expires_at_ms: token.expires_at_ms,
            ..Default::default()
        };
        self.storage
            .set_setting(
                account_setting(),
                &serde_json::to_string(&meta).map_err(|_| fail())?,
            )
            .map_err(|_| fail())?;
        self.secrets
            .set(&Self::refresh_key(), &token.refresh_token)
            .map_err(|_| fail())?;
        self.secrets
            .set(&Self::session_key(), &token.session_token)
            .map_err(|_| fail())
    }

    /// The cached status with no network call.
    pub fn status(&self) -> AccountStatus {
        let configured = self.base_url().is_ok();
        let base_url = self.base_url().unwrap_or_default();
        let connected = self.has_session();
        let meta = self.meta();
        AccountStatus {
            configured,
            connected,
            mode: self.mode(),
            base_url,
            account_id: meta
                .as_ref()
                .map(|meta| meta.account_id.clone())
                .unwrap_or_default(),
            email: meta.as_ref().and_then(|meta| meta.email.clone()),
            plan: meta.as_ref().and_then(|meta| meta.plan.clone()),
            subscription_status: meta
                .as_ref()
                .and_then(|meta| meta.subscription_status.clone()),
            expires_at_ms: meta.as_ref().map(|meta| meta.expires_at_ms).unwrap_or(0),
            error: None,
        }
    }

    /// Starts the loopback PKCE authorization flow.
    pub fn begin_authorization(&self) -> Result<ServerAuthorization, ServerError> {
        if beta_url().is_some() {
            return Err(ServerError::Unauthorized);
        }
        let base = self.base_url()?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|error| ServerError::Transport(format!("binding the loopback: {error}")))?;
        let address = listener
            .local_addr()
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        let redirect_uri = format!("http://127.0.0.1:{}/callback", address.port());
        let pkce = PkcePair::generate();
        let state_bytes: [u8; 16] = rand::random();
        let state = hex::encode(state_bytes);
        let query = format!(
            "redirectUri={}&codeChallenge={}&codeChallengeMethod=S256&state={}",
            super::support::encode_query(&redirect_uri),
            super::support::encode_query(&pkce.challenge),
            super::support::encode_query(&state),
        );
        let url = format!("{}/v1/auth/authorize?{query}", base);
        let http = self.http.clone().map_err(ServerError::Transport)?;
        let answer = run_blocking(async move {
            let response = http
                .get(&url)
                .send()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            let status = response.status();
            let body: Value = response
                .json()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(server_error(status.as_u16(), &body));
            }
            Ok::<_, ServerError>(body)
        })
        .map_err(ServerError::Transport)??;
        let authorize_url = answer
            .get("authorizationUrl")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the authorize answer has no URL".to_string()))?
            .to_string();
        let returned_state = answer
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or(&state);
        if returned_state != state {
            return Err(ServerError::Invalid(
                "the authorize answer returned another state".to_string(),
            ));
        }
        let expected = state.clone();
        let (sender, receiver) = std_mpsc::channel();
        std::thread::Builder::new()
            .name("goofs-server-oauth".to_string())
            .spawn(move || {
                let outcome = read_callback(listener, &expected);
                let _ = sender.send(outcome);
            })
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        Ok(ServerAuthorization {
            authorize_url,
            redirect_uri,
            state,
            verifier: pkce.verifier,
            receiver,
        })
    }

    /// Exchanges an authorization code for a session and stores the tokens.
    pub fn finish_authorization(
        &self,
        code: &str,
        verifier: &str,
        redirect_uri: &str,
    ) -> Result<AccountStatus, ServerError> {
        let base = self.base_url()?;
        let url = join_url(&base, "/v1/auth/token");
        let http = self.http.clone().map_err(ServerError::Transport)?;
        let body = json!({
            "code": code,
            "codeVerifier": verifier,
            "redirectUri": redirect_uri,
        });
        let token: TokenResponse = run_blocking(async move {
            let response = http
                .post(&url)
                .json(&body)
                .send()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            let status = response.status();
            let value: Value = response
                .json()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(server_error(status.as_u16(), &value));
            }
            parse_token(&value)
        })
        .map_err(ServerError::Transport)??;
        self.store_tokens(&token);
        Ok(self.sync_account().unwrap_or_else(|_| self.status()))
    }

    /// Refreshes the session token and rotates the refresh token.
    pub fn refresh(&self) -> Result<AccountStatus, ServerError> {
        let _guard = SESSION_LOCK
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let refresh_token = self
            .secrets
            .get(&Self::refresh_key())
            .ok()
            .flatten()
            .filter(|token| !token.is_empty())
            .ok_or_else(|| ServerError::NotConfigured("no refresh token is stored".to_string()))?;
        let base = self.base_url()?;
        let url = join_url(&base, "/v1/auth/refresh");
        let http = self.http.clone().map_err(ServerError::Transport)?;
        let body = json!({ "refreshToken": refresh_token });
        let outcome = run_blocking(async move {
            let response = http
                .post(&url)
                .json(&body)
                .send()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            let status = response.status();
            let value: Value = response
                .json()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(server_error(status.as_u16(), &value));
            }
            parse_token(&value)
        })
        .map_err(ServerError::Transport)?;
        let token = match outcome {
            Ok(token) => token,
            Err(ServerError::Unauthorized) => {
                self.clear_tokens();
                return Err(ServerError::Unauthorized);
            }
            Err(error) => return Err(error),
        };
        if beta_url().is_some() {
            if self.meta().is_none_or(|m| m.account_id != token.account_id) {
                self.clear_tokens();
                return Err(ServerError::Unauthorized);
            }
            self.save_beta(&token)
                .inspect_err(|_| self.clear_tokens())?;
        } else {
            self.store_tokens(&token);
        }
        Ok(self.status())
    }

    /// Makes sure a session token exists and is not about to expire.
    pub fn ensure_session(&self) -> Result<(), ServerError> {
        if !self.has_session() {
            return Err(ServerError::NotConfigured(
                "sign in to the server first".to_string(),
            ));
        }
        let expired = self
            .meta()
            .is_some_and(|meta| meta.expires_at_ms > 0 && meta.expires_at_ms <= now_ms() + 60_000);
        if expired {
            self.refresh()?;
        }
        Ok(())
    }

    /// Reads the account behind the current session, refreshing once if the session expired.
    pub fn sync_account(&self) -> Result<AccountStatus, ServerError> {
        if !self.has_session() {
            return Ok(self.status());
        }
        match self.fetch_account() {
            Err(ServerError::Unauthorized) => {
                self.refresh()?;
                self.fetch_account()
            }
            other => other,
        }
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn daily_tokens(&self) -> Option<DailyTokens> {
        beta_url()?;
        self.ensure_session().ok()?;
        let body = self.account_get("/v1/account?dailyTokens=true").ok()?;
        serde_json::from_value(body.get("dailyTokens")?.clone()).ok()
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn submit_report(
        &self,
        report: &goofs_protocol::BetaReportRequest,
        expected_account: &str,
    ) -> bool {
        let Some(base) = beta_url() else { return false };
        if expected_account.is_empty()
            || report.validate().is_err()
            || self.ensure_session().is_err()
        {
            return false;
        }
        let token = {
            let Ok(_guard) = SESSION_LOCK.lock() else {
                return false;
            };
            if self
                .meta()
                .is_none_or(|meta| meta.account_id != expected_account)
            {
                return false;
            }
            self.secrets.get(&Self::session_key()).ok().flatten()
        };
        let (Some(token), Ok(http)) = (token, self.http.as_ref()) else {
            return false;
        };
        let request = http
            .post(join_url(&base, "/v1/beta/reports"))
            .bearer_auth(token)
            .json(report);
        let receipt = run_blocking(async move {
            let response = request.send().await.ok()?;
            if !response.status().is_success() {
                return None;
            }
            response
                .json::<goofs_protocol::BetaReportResponse>()
                .await
                .ok()
        });
        matches!(receipt, Ok(Some(response)) if response.report_id == report.report_id)
    }

    fn account_get(&self, path: &str) -> Result<Value, ServerError> {
        let token = self
            .secrets
            .get(&Self::session_key())
            .ok()
            .flatten()
            .filter(|value| !value.is_empty())
            .ok_or(ServerError::Unauthorized)?;
        let base = self.base_url()?;
        let url = join_url(&base, path);
        let http = self.http.clone().map_err(ServerError::Transport)?;
        run_blocking(async move {
            let response = http
                .get(&url)
                .bearer_auth(token)
                .send()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            let status = response.status();
            let body: Value = response
                .json()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(server_error(status.as_u16(), &body));
            }
            Ok::<_, ServerError>(body)
        })
        .map_err(ServerError::Transport)?
    }

    fn fetch_account(&self) -> Result<AccountStatus, ServerError> {
        let value = self.account_get("/v1/auth/session")?;
        let session = value
            .get("accountId")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the session answer has no account".to_string()))?;
        let meta = AccountMeta {
            account_id: session.to_string(),
            email: value
                .get("email")
                .and_then(Value::as_str)
                .map(str::to_string),
            plan: value
                .get("plan")
                .and_then(Value::as_str)
                .map(str::to_string),
            subscription_status: value
                .get("subscriptionStatus")
                .and_then(Value::as_str)
                .map(str::to_string),
            expires_at_ms: value
                .get("expiresAtMs")
                .and_then(Value::as_i64)
                .unwrap_or(0),
        };
        self.save_meta(&meta);
        Ok(self.status())
    }

    /// Revokes the server session and clears the stored tokens.
    pub fn logout(&self) -> Result<AccountStatus, ServerError> {
        let _guard = SESSION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let token = self
            .secrets
            .get(&Self::session_key())
            .ok()
            .flatten()
            .filter(|value| !value.is_empty());
        if beta_url().is_some() {
            self.delete_beta()?;
        }
        if let Some(token) = token
            && let Ok(base) = self.base_url()
            && let Ok(http) = self.http.clone()
        {
            let url = join_url(&base, "/v1/auth/logout");
            let _ = run_blocking(async move {
                let _ = http.post(&url).bearer_auth(token).send().await;
            });
        }
        if beta_url().is_none() {
            self.clear_tokens();
        }
        Ok(self.status())
    }

    pub(crate) fn reset_beta(&self) -> Result<(), ServerError> {
        let _guard = SESSION_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        self.delete_beta()
    }

    fn delete_beta(&self) -> Result<(), ServerError> {
        for key in [Self::session_key(), Self::refresh_key()] {
            self.secrets
                .delete(&key)
                .map_err(|_| ServerError::Transport("could not clear beta session".into()))?;
        }
        let _ = self.storage.set_setting(account_setting(), "");
        Ok(())
    }

    fn clear_tokens(&self) {
        let _ = self.secrets.delete(&Self::session_key());
        let _ = self.secrets.delete(&Self::refresh_key());
        let _ = self.storage.set_setting(account_setting(), "");
    }

    /// Fetches the curated library index.
    pub fn library_index(&self) -> Result<Value, ServerError> {
        let base = self.base_url()?;
        let url = join_url(&base, "/v1/library");
        let http = self.http.clone().map_err(ServerError::Transport)?;
        let value = run_blocking(async move {
            let response = http
                .get(&url)
                .send()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            let status = response.status();
            let body: Value = response
                .json()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(server_error(status.as_u16(), &body));
            }
            Ok::<_, ServerError>(body)
        })
        .map_err(ServerError::Transport)??;
        if value.get("items").is_none_or(|items| !items.is_array()) {
            return Err(ServerError::Invalid(
                "the library index has no items".to_string(),
            ));
        }
        Ok(value)
    }

    /// Downloads one server artifact, enforcing the size, https/loopback and byte limits.
    pub fn download(&self, url: &str, max_bytes: u64) -> Result<Vec<u8>, ServerError> {
        validate_artifact_url(url)?;
        let http = self.http.clone().map_err(ServerError::Transport)?;
        let url = url.to_string();
        let limit = max_bytes.clamp(1, MAX_ARTIFACT_BYTES);
        run_blocking(async move {
            let response = http
                .get(&url)
                .send()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            let status = response.status();
            if !status.is_success() {
                return Err(ServerError::Server(format!(
                    "the artifact download returned status {}",
                    status.as_u16()
                )));
            }
            let bytes = response
                .bytes()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            if bytes.len() as u64 > limit {
                return Err(ServerError::Invalid(
                    "the artifact exceeds the size budget".to_string(),
                ));
            }
            Ok::<_, ServerError>(bytes.to_vec())
        })
        .map_err(ServerError::Transport)?
    }

    /// The installed update state, if one was installed in this profile.
    pub fn installed_update(&self) -> Option<UpdateInstallState> {
        self.storage
            .setting(UPDATE_INSTALLED_SETTING)
            .ok()
            .flatten()
            .filter(|raw| !raw.trim().is_empty())
            .and_then(|raw| serde_json::from_str::<UpdateInstallState>(&raw).ok())
    }

    fn stored_sequence(&self, channel: &str) -> i64 {
        self.storage
            .setting(&format!("{UPDATE_SEQUENCE_PREFIX}{channel}"))
            .ok()
            .flatten()
            .and_then(|raw| raw.parse::<i64>().ok())
            .unwrap_or(0)
    }

    fn installed_for_channel(&self, channel: &str) -> Option<UpdateInstallState> {
        self.installed_update()
            .filter(|state| state.channel == channel)
    }

    fn ensure_manifest_policy(
        &self,
        manifest: &Value,
        channel: &str,
        stored_manifest: Option<Value>,
    ) -> Result<(i64, i64, String), ServerError> {
        let manifest_channel = manifest
            .get("channel")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the manifest has no channel".to_string()))?;
        if manifest_channel != channel {
            return Err(ServerError::InvalidSignature(
                "the manifest belongs to another channel".to_string(),
            ));
        }
        let sequence = manifest
            .get("sequence")
            .and_then(Value::as_i64)
            .filter(|sequence| *sequence > 0)
            .ok_or_else(|| ServerError::Invalid("the manifest has no sequence".to_string()))?;
        let published = manifest
            .get("publishedAtMs")
            .and_then(Value::as_i64)
            .filter(|published| *published > 0)
            .ok_or_else(|| {
                ServerError::Invalid("the manifest has no publication time".to_string())
            })?;
        let release_id = manifest
            .get("releaseId")
            .and_then(Value::as_str)
            .filter(|release| !release.is_empty())
            .ok_or_else(|| ServerError::Invalid("the manifest has no release id".to_string()))?
            .to_string();
        let now = now_ms();
        if published > now.saturating_add(24 * 60 * 60 * 1000) {
            return Err(ServerError::InvalidSignature(
                "the release timestamp is in the future".to_string(),
            ));
        }
        if now.saturating_sub(published) > MAX_UPDATE_AGE_MS {
            return Err(ServerError::InvalidSignature(
                "the release manifest is stale (possible freeze attack)".to_string(),
            ));
        }
        let stored_sequence = self.stored_sequence(channel);
        let installed_sequence = self
            .installed_for_channel(channel)
            .map(|state| state.sequence)
            .unwrap_or(0);
        let floor = stored_sequence.max(installed_sequence);
        if sequence < floor {
            return Err(ServerError::InvalidSignature(
                "the release sequence moves backwards".to_string(),
            ));
        }
        let stored_published = self
            .storage
            .setting(&format!("{UPDATE_PUBLISHED_PREFIX}{channel}"))
            .ok()
            .flatten()
            .and_then(|raw| raw.parse::<i64>().ok())
            .unwrap_or(0);
        if stored_published > 0 && published < stored_published {
            return Err(ServerError::InvalidSignature(
                "the release publication time moves backwards".to_string(),
            ));
        }
        let stored_release = self
            .storage
            .setting(&format!("{UPDATE_RELEASE_PREFIX}{channel}"))
            .ok()
            .flatten()
            .unwrap_or_default();
        if sequence == stored_sequence && !stored_release.is_empty() && stored_release != release_id
        {
            return Err(ServerError::InvalidSignature(
                "the release sequence was reused for another release".to_string(),
            ));
        }
        if let Some(previous) = stored_manifest {
            let previous_sequence = previous
                .get("sequence")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            if sequence == previous_sequence
                && canonical_json(&previous) != canonical_json(manifest)
            {
                return Err(ServerError::InvalidSignature(
                    "the signed manifest changed for the same sequence".to_string(),
                ));
            }
        }
        Ok((sequence, published, release_id))
    }

    fn record_manifest_policy(
        &self,
        manifest: &Value,
        channel: &str,
        sequence: i64,
        published: i64,
        release_id: &str,
    ) {
        let _ = self.storage.set_setting(
            &format!("{UPDATE_SEQUENCE_PREFIX}{channel}"),
            &sequence.to_string(),
        );
        let _ = self.storage.set_setting(
            &format!("{UPDATE_PUBLISHED_PREFIX}{channel}"),
            &published.to_string(),
        );
        let _ = self
            .storage
            .set_setting(&format!("{UPDATE_RELEASE_PREFIX}{channel}"), release_id);
        if let Ok(raw) = serde_json::to_string(manifest) {
            let _ = self
                .storage
                .set_setting(&format!("{UPDATE_MANIFEST_PREFIX}{channel}"), &raw);
            let _ = self.storage.set_setting(UPDATE_MANIFEST_SETTING, &raw);
        }
    }

    /// Checks for a newer signed release and verifies its signature, channel, freshness and sequence.
    pub fn check_updates(
        &self,
        current_sequence: i64,
        channel: &str,
    ) -> Result<Value, ServerError> {
        let channel = validate_update_channel(channel)?;
        let base = self.base_url()?;
        let url = join_url(&base, "/v1/updates/check");
        let body = json!({
            "currentSequence": current_sequence.max(0),
            "platform": update_platform(),
            "arch": update_arch(),
            "channel": channel,
        });
        let http = self.http.clone().map_err(ServerError::Transport)?;
        let manifest = run_blocking(async move {
            let response = http
                .post(&url)
                .json(&body)
                .send()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            let status = response.status();
            let value: Value = response
                .json()
                .await
                .map_err(|error| ServerError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(server_error(status.as_u16(), &value));
            }
            Ok::<_, ServerError>(value)
        })
        .map_err(ServerError::Transport)??;
        verify_update_manifest(&self.resources, &manifest)?;
        let stored_manifest = self
            .storage
            .setting(&format!("{UPDATE_MANIFEST_PREFIX}{channel}"))
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        let (sequence, published, release_id) =
            self.ensure_manifest_policy(&manifest, channel, stored_manifest)?;
        if current_sequence > sequence {
            return Err(ServerError::InvalidSignature(
                "the release sequence moves backwards".to_string(),
            ));
        }
        let installed_sequence = self
            .installed_for_channel(channel)
            .map(|state| state.sequence)
            .unwrap_or(0);
        let effective_current = current_sequence.max(0).max(installed_sequence);
        self.record_manifest_policy(&manifest, channel, sequence, published, &release_id);
        if sequence <= effective_current {
            return Ok(json!({
                "updateAvailable": false,
                "sequence": sequence,
                "currentSequence": effective_current,
            }));
        }
        let artifact = manifest
            .get("artifacts")
            .and_then(Value::as_array)
            .and_then(|items| {
                items.iter().find(|item| {
                    item.get("platform").and_then(Value::as_str) == Some(update_platform())
                        && item.get("arch").and_then(Value::as_str) == Some(update_arch())
                })
            })
            .cloned()
            .ok_or_else(|| {
                ServerError::Invalid("the release has no artifact for this platform".to_string())
            })?;
        Ok(json!({
            "updateAvailable": true,
            "sequence": sequence,
            "currentSequence": effective_current,
            "releaseId": release_id,
            "channel": channel,
            "artifact": artifact,
            "manifest": manifest,
        }))
    }

    /// Downloads and verifies the platform artifact of a manifest produced by check_updates.
    pub fn download_update(
        &self,
        manifest: &Value,
        signal: Option<&crate::integrations::support::StopSignal>,
    ) -> Result<Value, ServerError> {
        if signal.is_some_and(|signal| signal.is_stopped()) {
            return Err(ServerError::Transport(
                "the update was cancelled".to_string(),
            ));
        }
        verify_update_manifest(&self.resources, manifest)?;
        let channel = manifest
            .get("channel")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the manifest has no channel".to_string()))?;
        let channel = validate_update_channel(channel)?;
        let stored_manifest = self
            .storage
            .setting(&format!("{UPDATE_MANIFEST_PREFIX}{channel}"))
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        let (sequence, published, release_id) =
            self.ensure_manifest_policy(manifest, channel, stored_manifest)?;
        let platform = update_platform();
        let arch = update_arch();
        let artifact = manifest
            .get("artifacts")
            .and_then(Value::as_array)
            .and_then(|items| {
                items.iter().find(|item| {
                    item.get("platform").and_then(Value::as_str) == Some(platform)
                        && item.get("arch").and_then(Value::as_str) == Some(arch)
                })
            })
            .ok_or(ServerError::NoUpdate)?;
        let url = artifact
            .get("url")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the artifact has no URL".to_string()))?;
        let digest = artifact
            .get("digest")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the artifact has no digest".to_string()))?;
        let signature = artifact
            .get("signature")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the artifact has no signature".to_string()))?;
        let expected_size = artifact
            .get("sizeBytes")
            .and_then(Value::as_u64)
            .ok_or_else(|| ServerError::Invalid("the artifact has no size".to_string()))?;
        let bytes = self.download(url, expected_size)?;
        if bytes.len() as u64 != expected_size {
            return Err(ServerError::Invalid(
                "the artifact size does not match the manifest".to_string(),
            ));
        }
        let actual_digest = hex::encode(Sha256::digest(&bytes));
        if actual_digest != digest.to_ascii_lowercase() {
            return Err(ServerError::InvalidSignature(
                "the artifact digest does not match".to_string(),
            ));
        }
        let key = update_public_key(&self.resources)?;
        verify_ed25519(&key, &bytes, signature)?;
        self.record_manifest_policy(manifest, channel, sequence, published, &release_id);
        let dir = self.resources.join("updates");
        std::fs::create_dir_all(&dir).map_err(|error| ServerError::Transport(error.to_string()))?;
        let name = format!("{release_id}-{platform}-{arch}.bin");
        let safe_name: String = name
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
            .collect();
        let path = dir.join(safe_name);
        let temp = path.with_extension("part");
        std::fs::write(&temp, &bytes).map_err(|error| ServerError::Transport(error.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600));
        }
        std::fs::rename(&temp, &path).map_err(|error| ServerError::Transport(error.to_string()))?;
        Ok(json!({
            "releaseId": release_id,
            "sequence": sequence,
            "channel": channel,
            "path": path.to_string_lossy(),
            "bytes": bytes.len(),
            "digest": actual_digest,
            "verified": true,
        }))
    }

    /// Installs the verified artifact of a manifest and keeps the previous release for rollback.
    pub fn install_update(&self, manifest: &Value) -> Result<Value, ServerError> {
        verify_update_manifest(&self.resources, manifest)?;
        let channel = manifest
            .get("channel")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the manifest has no channel".to_string()))?;
        let channel = validate_update_channel(channel)?;
        let stored_manifest = self
            .storage
            .setting(&format!("{UPDATE_MANIFEST_PREFIX}{channel}"))
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        let (sequence, published, release_id) =
            self.ensure_manifest_policy(manifest, channel, stored_manifest)?;
        let platform = update_platform();
        let arch = update_arch();
        let artifact = manifest
            .get("artifacts")
            .and_then(Value::as_array)
            .and_then(|items| {
                items.iter().find(|item| {
                    item.get("platform").and_then(Value::as_str) == Some(platform)
                        && item.get("arch").and_then(Value::as_str) == Some(arch)
                })
            })
            .ok_or(ServerError::NoUpdate)?;
        let digest = artifact
            .get("digest")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the artifact has no digest".to_string()))?;
        let signature = artifact
            .get("signature")
            .and_then(Value::as_str)
            .ok_or_else(|| ServerError::Invalid("the artifact has no signature".to_string()))?;
        let expected_size = artifact
            .get("sizeBytes")
            .and_then(Value::as_u64)
            .ok_or_else(|| ServerError::Invalid("the artifact has no size".to_string()))?;
        let name = format!("{release_id}-{platform}-{arch}.bin");
        let safe_name: String = name
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
            .collect();
        let artifact_path = self.resources.join("updates").join(safe_name);
        let metadata = std::fs::metadata(&artifact_path).map_err(|_| ServerError::NoUpdate)?;
        if metadata.len() != expected_size {
            return Err(ServerError::Invalid(
                "the downloaded artifact size does not match the manifest".to_string(),
            ));
        }
        let bytes = std::fs::read(&artifact_path)
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        if hex::encode(Sha256::digest(&bytes)) != digest.to_ascii_lowercase() {
            return Err(ServerError::InvalidSignature(
                "the downloaded artifact digest does not match".to_string(),
            ));
        }
        let key = update_public_key(&self.resources)?;
        verify_ed25519(&key, &bytes, signature)?;
        let current = self.installed_update();
        if let Some(state) = current.as_ref()
            && state.channel == channel
            && state.sequence == sequence
            && state.release_id == release_id
        {
            self.record_manifest_policy(manifest, channel, sequence, published, &release_id);
            return Ok(json!({
                "installed": true,
                "alreadyInstalled": true,
                "releaseId": state.release_id,
                "sequence": state.sequence,
                "channel": state.channel,
                "path": state.path,
                "previousReleaseId": state.previous.as_ref().map(|previous| previous.release_id.clone()),
                "previousSequence": state.previous.as_ref().map(|previous| previous.sequence),
                "state": state,
            }));
        }
        let root = self.resources.join("updates").join("installed");
        let bin_name = if cfg!(target_os = "windows") {
            "goofs-factory.exe"
        } else {
            "goofs-factory"
        };
        let current_dir = root.join("current");
        let previous_dir = root.join("previous");
        std::fs::create_dir_all(&current_dir)
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        let current_path = current_dir.join(bin_name);
        let previous_path = previous_dir.join(bin_name);
        let previous = match current {
            Some(state) => {
                std::fs::create_dir_all(&previous_dir)
                    .map_err(|error| ServerError::Transport(error.to_string()))?;
                let old = std::fs::read(&current_path).ok();
                if let Some(old) = old {
                    std::fs::write(&previous_path, old)
                        .map_err(|error| ServerError::Transport(error.to_string()))?;
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = std::fs::set_permissions(
                            &previous_path,
                            std::fs::Permissions::from_mode(0o755),
                        );
                    }
                    Some(Box::new(UpdateInstallState {
                        channel: state.channel,
                        sequence: state.sequence,
                        release_id: state.release_id,
                        path: previous_path.to_string_lossy().to_string(),
                        installed_at_ms: state.installed_at_ms,
                        previous: None,
                    }))
                } else {
                    None
                }
            }
            None => None,
        };
        let temp = current_path.with_extension("tmp");
        std::fs::write(&temp, &bytes).map_err(|error| ServerError::Transport(error.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o755));
        }
        std::fs::rename(&temp, &current_path)
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        let state = UpdateInstallState {
            channel: channel.to_string(),
            sequence,
            release_id: release_id.clone(),
            path: current_path.to_string_lossy().to_string(),
            installed_at_ms: now_ms(),
            previous,
        };
        self.storage
            .set_setting(
                UPDATE_INSTALLED_SETTING,
                &serde_json::to_string(&state).unwrap_or_default(),
            )
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        self.record_manifest_policy(manifest, channel, sequence, published, &release_id);
        Ok(json!({
            "installed": true,
            "alreadyInstalled": false,
            "releaseId": state.release_id,
            "sequence": state.sequence,
            "channel": state.channel,
            "path": state.path,
            "previousReleaseId": state.previous.as_ref().map(|previous| previous.release_id.clone()),
            "previousSequence": state.previous.as_ref().map(|previous| previous.sequence),
            "state": state,
        }))
    }

    /// Rolls the installed update back to the release it replaced.
    pub fn rollback_update(&self) -> Result<Value, ServerError> {
        let current = self.installed_update().ok_or(ServerError::NoUpdate)?;
        let previous = current.previous.clone().ok_or_else(|| {
            ServerError::Invalid("there is no previous update to roll back to".to_string())
        })?;
        let root = self.resources.join("updates").join("installed");
        let bin_name = if cfg!(target_os = "windows") {
            "goofs-factory.exe"
        } else {
            "goofs-factory"
        };
        let current_path = root.join("current").join(bin_name);
        let bytes = std::fs::read(&previous.path).map_err(|_| ServerError::NoUpdate)?;
        std::fs::create_dir_all(current_path.parent().unwrap_or(&root))
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        let temp = current_path.with_extension("tmp");
        std::fs::write(&temp, bytes).map_err(|error| ServerError::Transport(error.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o755));
        }
        std::fs::rename(&temp, &current_path)
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        let state = UpdateInstallState {
            channel: previous.channel,
            sequence: previous.sequence,
            release_id: previous.release_id,
            path: current_path.to_string_lossy().to_string(),
            installed_at_ms: now_ms(),
            previous: None,
        };
        self.storage
            .set_setting(
                UPDATE_INSTALLED_SETTING,
                &serde_json::to_string(&state).unwrap_or_default(),
            )
            .map_err(|error| ServerError::Transport(error.to_string()))?;
        Ok(json!({
            "rolledBack": true,
            "fromReleaseId": current.release_id,
            "fromSequence": current.sequence,
            "releaseId": state.release_id,
            "sequence": state.sequence,
            "channel": state.channel,
            "path": state.path,
            "state": state,
        }))
    }

    /// The installed update, stored channel heads and cached manifest.
    pub fn update_status(&self) -> Value {
        let installed = self.installed_update();
        let mut channels = serde_json::Map::new();
        for channel in ["stable", "beta"] {
            channels.insert(
                channel.to_string(),
                json!({
                    "sequence": self.stored_sequence(channel),
                    "publishedAtMs": self.storage
                        .setting(&format!("{UPDATE_PUBLISHED_PREFIX}{channel}"))
                        .ok()
                        .flatten()
                        .and_then(|raw| raw.parse::<i64>().ok())
                        .unwrap_or(0),
                    "releaseId": self.storage
                        .setting(&format!("{UPDATE_RELEASE_PREFIX}{channel}"))
                        .ok()
                        .flatten()
                        .unwrap_or_default(),
                }),
            );
        }
        let manifest = self
            .storage
            .setting(UPDATE_MANIFEST_SETTING)
            .ok()
            .flatten()
            .filter(|raw| !raw.trim().is_empty())
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
        json!({
            "installed": installed,
            "channels": channels,
            "manifest": manifest,
            "maxAgeMs": MAX_UPDATE_AGE_MS,
        })
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenResponse {
    account_id: String,
    session_token: String,
    refresh_token: String,
    expires_at_ms: i64,
}

fn parse_token(value: &Value) -> Result<TokenResponse, ServerError> {
    serde_json::from_value(value.clone())
        .map_err(|error| ServerError::Invalid(format!("the token answer: {error}")))
}

fn validate_base(url: &str) -> Result<(), ServerError> {
    let parsed = url::Url::parse(url)
        .map_err(|_| ServerError::Invalid("the server URL is not a URL".to_string()))?;
    if parsed.scheme() == "https" || (parsed.scheme() == "http" && is_loopback_url(url)) {
        Ok(())
    } else {
        Err(ServerError::Invalid(
            "the server URL must be https, or http on loopback".to_string(),
        ))
    }
}

fn validate_artifact_url(url: &str) -> Result<(), ServerError> {
    validate_base(url)
}

fn server_error(status: u16, body: &Value) -> ServerError {
    let message = body
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("the server refused the request");
    match status {
        401 | 403 => ServerError::Unauthorized,
        _ => ServerError::Server(format!("{message} (status {status})")),
    }
}

fn read_callback(listener: TcpListener, expected_state: &str) -> Result<String, ServerError> {
    let _ = listener.set_nonblocking(true);
    let started = Instant::now();
    loop {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buffer = [0u8; 8192];
                let read = stream.read(&mut buffer).unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let target = request
                    .lines()
                    .next()
                    .and_then(|line| line.split_whitespace().nth(1))
                    .unwrap_or("/")
                    .to_string();
                let query = target.split_once('?').map(|(_, query)| query).unwrap_or("");
                let params: HashMap<String, String> = url::form_urlencoded::parse(query.as_bytes())
                    .map(|(key, value)| (key.into_owned(), value.into_owned()))
                    .collect();
                let outcome = if let Some(error) = params.get("error") {
                    Err(ServerError::Server(format!(
                        "authorization refused: {error}"
                    )))
                } else if params.get("state").map(String::as_str) != Some(expected_state) {
                    Err(ServerError::Invalid(
                        "the callback state does not match".to_string(),
                    ))
                } else {
                    params
                        .get("code")
                        .cloned()
                        .ok_or_else(|| ServerError::Invalid("the callback has no code".to_string()))
                };
                let (status, body) = match &outcome {
                    Ok(_) => ("200 OK", "You can return to Goofs Factory."),
                    Err(_) => (
                        "400 Bad Request",
                        "The authorization failed. You can close this tab.",
                    ),
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
                let _ = stream.flush();
                return outcome;
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if started.elapsed() > Duration::from_secs(300) {
                    return Err(ServerError::Transport(
                        "the browser did not answer the authorization in time".to_string(),
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(error) => return Err(ServerError::Transport(error.to_string())),
        }
    }
}

fn validate_update_channel(channel: &str) -> Result<&'static str, ServerError> {
    match channel {
        "stable" => Ok("stable"),
        "beta" => Ok("beta"),
        _ => Err(ServerError::Invalid(
            "the update channel must be stable or beta".to_string(),
        )),
    }
}

fn update_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

fn update_arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        "x64"
    }
}

fn update_public_key(resources: &std::path::Path) -> Result<VerifyingKey, ServerError> {
    let from_env = std::env::var(UPDATE_PUBKEY_ENV)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let from_file = std::fs::read_to_string(resources.join(UPDATE_PUBKEY_FILE))
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            std::fs::read_to_string(
                resources.join(super::super::goofs::library::LIBRARY_PUBKEY_FILE),
            )
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
        });
    let raw = from_env.or(from_file).ok_or_else(|| {
        ServerError::NotConfigured("no update public key is configured".to_string())
    })?;
    let bytes = hex::decode(raw.trim())
        .map_err(|_| ServerError::InvalidSignature("the public key is not hex".to_string()))?;
    let array: [u8; 32] = bytes
        .try_into()
        .map_err(|_| ServerError::InvalidSignature("the public key is not 32 bytes".to_string()))?;
    VerifyingKey::from_bytes(&array)
        .map_err(|_| ServerError::InvalidSignature("the public key is not valid".to_string()))
}

fn verify_ed25519(key: &VerifyingKey, payload: &[u8], signature: &str) -> Result<(), ServerError> {
    let bytes = hex::decode(signature.trim())
        .map_err(|_| ServerError::InvalidSignature("the signature is not hex".to_string()))?;
    let array: [u8; 64] = bytes
        .try_into()
        .map_err(|_| ServerError::InvalidSignature("the signature is not 64 bytes".to_string()))?;
    let signature = Signature::from_bytes(&array);
    key.verify_strict(payload, &signature)
        .map_err(|_| ServerError::InvalidSignature("the signature does not verify".to_string()))
}

fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Value::Number(number) => out.push_str(&number.to_string()),
        Value::String(text) => out.push_str(&serde_json::to_string(text).unwrap_or_default()),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        Value::Object(entries) => {
            out.push('{');
            let mut keys: Vec<&String> = entries.keys().collect();
            keys.sort();
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(key).unwrap_or_default());
                out.push(':');
                write_canonical(&entries[key], out);
            }
            out.push('}');
        }
    }
}

/// Verifies the signature over the canonical JSON of the manifest without `signature`.
pub fn verify_update_manifest(
    resources: &std::path::Path,
    manifest: &Value,
) -> Result<(), ServerError> {
    let signature = manifest
        .get("signature")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            ServerError::InvalidSignature("the manifest has no signature".to_string())
        })?;
    let mut payload = manifest.clone();
    if let Some(object) = payload.as_object_mut() {
        object.remove("signature");
    }
    let canonical = canonical_json(&payload);
    let key = update_public_key(resources)?;
    verify_ed25519(&key, canonical.as_bytes(), signature)
}

/// Clears the update cache; used by tests that switch signing keys.
pub fn clear_update_cache(storage: &Storage) {
    let _ = storage.set_setting(UPDATE_MANIFEST_SETTING, "");
    let _ = storage.set_setting(UPDATE_INSTALLED_SETTING, "");
    for channel in ["stable", "beta"] {
        let _ = storage.set_setting(&format!("{UPDATE_SEQUENCE_PREFIX}{channel}"), "");
        let _ = storage.set_setting(&format!("{UPDATE_PUBLISHED_PREFIX}{channel}"), "");
        let _ = storage.set_setting(&format!("{UPDATE_RELEASE_PREFIX}{channel}"), "");
        let _ = storage.set_setting(&format!("{UPDATE_MANIFEST_PREFIX}{channel}"), "");
    }
}

/// Keeps one server client per profile when the UI needs a shared handle.
pub type SharedServerClient = Arc<Mutex<Option<ServerClient>>>;
