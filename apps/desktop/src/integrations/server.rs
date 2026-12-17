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

/// The default server origin, matching the server's loopback bind.
pub const DEFAULT_SERVER_URL: &str = "http://127.0.0.1:8787";
/// Environment variable overriding the server origin.
pub const SERVER_URL_ENV: &str = "GOOFS_SERVER_URL";
/// Settings key of the server origin.
pub const SERVER_URL_SETTING: &str = "integration.server.url";
/// Settings key of the cached account metadata.
pub const ACCOUNT_SETTING: &str = "account.session";
/// Settings key of the remembered update sequence per channel prefix.
pub const UPDATE_SEQUENCE_PREFIX: &str = "updates.sequence.";
/// Settings key of the newest verified update manifest.
pub const UPDATE_MANIFEST_SETTING: &str = "updates.manifest";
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

/// The account view reported to the UI and RPC callers.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub configured: bool,
    pub connected: bool,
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
    http: reqwest::Client,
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
        let http = http_client(Duration::from_secs(15)).unwrap_or_else(|_| reqwest::Client::new());
        Self {
            storage,
            secrets,
            http,
            resources,
        }
    }

    /// The configured server origin from the settings or environment.
    pub fn base_url(&self) -> Result<String, ServerError> {
        let stored = self
            .storage
            .setting(SERVER_URL_SETTING)
            .ok()
            .flatten()
            .filter(|value| !value.trim().is_empty());
        let env = std::env::var(SERVER_URL_ENV)
            .ok()
            .filter(|value| !value.trim().is_empty());
        let raw = stored
            .or(env)
            .unwrap_or_else(|| DEFAULT_SERVER_URL.to_string());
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
        secret_key("goofs/account", "session", "token")
    }

    /// The refresh token secret key.
    pub fn refresh_key() -> String {
        secret_key("goofs/account", "session", "refresh")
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
            .setting(ACCOUNT_SETTING)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<AccountMeta>(&raw).ok())
    }

    fn save_meta(&self, meta: &AccountMeta) {
        if let Ok(raw) = serde_json::to_string(meta) {
            let _ = self.storage.set_setting(ACCOUNT_SETTING, &raw);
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

    /// The cached status with no network call.
    pub fn status(&self) -> AccountStatus {
        let configured = self.base_url().is_ok();
        let base_url = self.base_url().unwrap_or_default();
        let connected = self.has_session();
        let meta = self.meta();
        AccountStatus {
            configured,
            connected,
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
        let http = self.http.clone();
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
        let http = self.http.clone();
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
        let refresh_token = self
            .secrets
            .get(&Self::refresh_key())
            .ok()
            .flatten()
            .filter(|token| !token.is_empty())
            .ok_or_else(|| ServerError::NotConfigured("no refresh token is stored".to_string()))?;
        let base = self.base_url()?;
        let url = join_url(&base, "/v1/auth/refresh");
        let http = self.http.clone();
        let body = json!({ "refreshToken": refresh_token });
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

    fn fetch_account(&self) -> Result<AccountStatus, ServerError> {
        let token = self
            .secrets
            .get(&Self::session_key())
            .ok()
            .flatten()
            .filter(|value| !value.is_empty())
            .ok_or(ServerError::Unauthorized)?;
        let base = self.base_url()?;
        let url = join_url(&base, "/v1/auth/session");
        let http = self.http.clone();
        let value = run_blocking(async move {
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
        .map_err(ServerError::Transport)??;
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
        if let Some(token) = self
            .secrets
            .get(&Self::session_key())
            .ok()
            .flatten()
            .filter(|value| !value.is_empty())
            && let Ok(base) = self.base_url()
        {
            let url = join_url(&base, "/v1/auth/logout");
            let http = self.http.clone();
            let _ = run_blocking(async move {
                let _ = http.post(&url).bearer_auth(token).send().await;
            });
        }
        let _ = self.secrets.delete(&Self::session_key());
        let _ = self.secrets.delete(&Self::refresh_key());
        let _ = self.storage.set_setting(ACCOUNT_SETTING, "");
        Ok(self.status())
    }

    /// Fetches the curated library index.
    pub fn library_index(&self) -> Result<Value, ServerError> {
        let base = self.base_url()?;
        let url = join_url(&base, "/v1/library");
        let http = self.http.clone();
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
        let http = self.http.clone();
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

    /// Checks for a newer signed release and verifies its signature and sequence.
    pub fn check_updates(
        &self,
        current_sequence: i64,
        channel: &str,
    ) -> Result<Value, ServerError> {
        let base = self.base_url()?;
        let url = join_url(&base, "/v1/updates/check");
        let body = json!({
            "currentSequence": current_sequence.max(0),
            "platform": update_platform(),
            "arch": update_arch(),
            "channel": channel,
        });
        let http = self.http.clone();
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
        let sequence = manifest
            .get("sequence")
            .and_then(Value::as_i64)
            .ok_or_else(|| ServerError::Invalid("the manifest has no sequence".to_string()))?;
        let key = format!("{UPDATE_SEQUENCE_PREFIX}{channel}");
        let stored = self
            .storage
            .setting(&key)
            .ok()
            .flatten()
            .and_then(|raw| raw.parse::<i64>().ok())
            .unwrap_or(0);
        if sequence < stored || sequence < current_sequence {
            return Err(ServerError::InvalidSignature(
                "the release sequence moves backwards".to_string(),
            ));
        }
        if sequence == current_sequence {
            return Ok(json!({
                "updateAvailable": false,
                "sequence": sequence,
                "currentSequence": current_sequence,
            }));
        }
        let _ = self.storage.set_setting(&key, &sequence.to_string());
        let _ = self.storage.set_setting(
            UPDATE_MANIFEST_SETTING,
            &serde_json::to_string(&manifest).unwrap_or_default(),
        );
        let release_id = manifest
            .get("releaseId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let artifact = manifest
            .get("artifacts")
            .and_then(Value::as_array)
            .and_then(|items| {
                items.iter().find(|item| {
                    item.get("platform").and_then(Value::as_str) == Some(update_platform())
                        && item.get("arch").and_then(Value::as_str) == Some(update_arch())
                })
            })
            .cloned();
        Ok(json!({
            "updateAvailable": true,
            "sequence": sequence,
            "currentSequence": current_sequence,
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
            .unwrap_or(MAX_ARTIFACT_BYTES);
        let bytes = self.download(url, expected_size.saturating_add(1))?;
        let actual_digest = hex::encode(Sha256::digest(&bytes));
        if actual_digest != digest.to_ascii_lowercase() {
            return Err(ServerError::InvalidSignature(
                "the artifact digest does not match".to_string(),
            ));
        }
        let key = update_public_key(&self.resources)?;
        verify_ed25519(&key, &bytes, signature)?;
        let release = manifest
            .get("releaseId")
            .and_then(Value::as_str)
            .unwrap_or("release");
        let dir = self.resources.join("updates");
        std::fs::create_dir_all(&dir).map_err(|error| ServerError::Transport(error.to_string()))?;
        let name = format!("{release}-{platform}-{arch}.bin");
        let safe_name: String = name
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_'))
            .collect();
        let path = dir.join(safe_name);
        std::fs::write(&path, &bytes).map_err(|error| ServerError::Transport(error.to_string()))?;
        Ok(json!({
            "releaseId": release,
            "path": path.to_string_lossy(),
            "bytes": bytes.len(),
            "digest": actual_digest,
            "verified": true,
        }))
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
    let _ = storage.set_setting("updates.sequence.stable", "");
    let _ = storage.set_setting("updates.sequence.beta", "");
}

/// Keeps one server client per profile when the UI needs a shared handle.
pub type SharedServerClient = Arc<Mutex<Option<ServerClient>>>;
