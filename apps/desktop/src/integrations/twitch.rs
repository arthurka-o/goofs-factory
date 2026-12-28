//! Twitch integration: OAuth, Helix calls and the multiplexed EventSub socket.

mod events;

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, Write};
use std::sync::{Arc, Mutex, mpsc as std_mpsc};
use std::time::{Duration, Instant};

use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use thiserror::Error;
use tokio_tungstenite::tungstenite::Message;

use crate::integrations::keychain::{SecretStore, read_json, secret_key, write_json};
use crate::integrations::support::{
    Background, RecentIds, StopSignal, clip, encode_query, http_client, is_loopback_url, join_url,
    now_ms, run_blocking, spawn_background, url_host,
};

/// The bundled public client id of the desktop app.
pub const DEFAULT_TWITCH_CLIENT_ID: &str = "n8f90kebuwa61q70177ht8ipeohfk1";
/// Environment override of the bundled client id for development and tests.
pub const TWITCH_CLIENT_ID_ENV: &str = "GOOFS_TWITCH_CLIENT_ID";
/// EventSub websocket endpoint.
pub const EVENTSUB_URL: &str = "wss://eventsub.wss.twitch.tv/ws";
/// Default OAuth base URL; a fake endpoint may replace it through the environment.
pub const DEFAULT_OAUTH_URL: &str = "https://id.twitch.tv/oauth2";
/// Default Helix base URL; a fake endpoint may replace it through the environment.
pub const DEFAULT_HELIX_URL: &str = "https://api.twitch.tv/helix";
/// Environment override of the OAuth base URL.
pub const TWITCH_OAUTH_URL_ENV: &str = "GOOFS_TWITCH_OAUTH_URL";
/// Environment override of the Helix base URL.
pub const TWITCH_HELIX_URL_ENV: &str = "GOOFS_TWITCH_HELIX_URL";
/// Environment override of the EventSub websocket URL.
pub const TWITCH_EVENTSUB_URL_ENV: &str = "GOOFS_TWITCH_EVENTSUB_URL";
/// A token is refreshed this long before it expires.
const REFRESH_MARGIN_MS: i64 = 60_000;
/// Longest error text copied out of a Twitch answer.
const ERROR_CHARS: usize = 200;
/// How often a dropped EventSub socket is retried.
const RECONNECT_ATTEMPTS: u32 = 5;
/// The scope that permits subscription tier lookups.
const SUBSCRIPTIONS_SCOPE: &str = "channel:read:subscriptions";
/// Most subscription tiers kept in the bounded cache.
const TIER_CACHE_CAPACITY: usize = 256;
/// How long a known subscription tier stays cached.
const TIER_CACHE_TTL: Duration = Duration::from_secs(300);
/// How long an unknown or failed tier lookup stays cached.
const TIER_UNKNOWN_TTL: Duration = Duration::from_secs(60);
/// Most pending subscription tier lookups queued off the EventSub loop.
const TIER_LOOKUP_QUEUE: usize = 64;

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Failures of the Twitch integration.
#[derive(Debug, Error)]
pub enum TwitchError {
    #[error("twitch is not connected")]
    NotConnected,
    #[error("twitch scope missing: {0}")]
    ScopeMissing(String),
    #[error("twitch rate limited")]
    RateLimited,
    #[error("twitch rejected the request: {0}")]
    Rejected(String),
    #[error("the device authorization is still pending")]
    Pending,
    #[error("twitch request is not usable: {0}")]
    Invalid(String),
    #[error("twitch transport error: {0}")]
    Transport(String),
}

/// Connection configuration of one Twitch identity.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchConfig {
    pub client_id: String,
    pub identity: String,
    pub scopes: Vec<String>,
    pub eventsub_url: String,
}

pub(crate) fn twitch_setting(key: &str, fallback: &str) -> String {
    if super::server::beta_url().is_some_and(|url| url.starts_with("https://")) {
        return fallback.into();
    }
    std::env::var(key).unwrap_or_else(|_| fallback.into())
}

impl Default for TwitchConfig {
    fn default() -> Self {
        Self {
            client_id: std::env::var(TWITCH_CLIENT_ID_ENV)
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| DEFAULT_TWITCH_CLIENT_ID.to_string()),
            identity: "default".to_string(),
            scopes: Vec::new(),
            eventsub_url: twitch_setting(TWITCH_EVENTSUB_URL_ENV, EVENTSUB_URL),
        }
    }
}

impl TwitchConfig {
    /// The OAuth base URL of this install.
    pub fn oauth_url(&self) -> String {
        twitch_setting(TWITCH_OAUTH_URL_ENV, DEFAULT_OAUTH_URL)
    }

    /// The Helix base URL of this install.
    pub fn helix_url(&self) -> String {
        twitch_setting(TWITCH_HELIX_URL_ENV, DEFAULT_HELIX_URL)
    }
}

/// A token pair held in the secret store; only metadata reaches the database.
#[derive(Clone, Serialize, Deserialize)]
pub struct TwitchToken {
    pub access_token: String,
    pub refresh_token: String,
    pub scopes: Vec<String>,
    /// Expiry in milliseconds since the unix epoch.
    pub expires_at: i64,
}

impl TwitchToken {
    fn has_scopes(&self, scopes: &[&str]) -> bool {
        scopes
            .iter()
            .all(|scope| self.scopes.iter().any(|known| known == scope))
    }
}

impl std::fmt::Debug for TwitchToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TwitchToken")
            .field("access_token", &"<redacted>")
            .field("refresh_token", &"<redacted>")
            .field("scopes", &self.scopes)
            .field("expires_at", &self.expires_at)
            .finish()
    }
}

/// The non-secret half of a token; this is what the database stores.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TwitchTokenMetadata {
    pub identity: String,
    pub scopes: Vec<String>,
    pub expires_at: i64,
    pub updated_at: i64,
}

/// The event kinds the desktop subscribes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum TwitchEventKind {
    ChatMessage,
    Subscription,
    Raid,
    Cheer,
    Redemption,
    StreamOnline,
    StreamOffline,
    Follow,
    Gift,
    Poll,
    Prediction,
}

impl TwitchEventKind {
    /// The EventSub subscription types of one kind.
    pub fn subscription_types(&self) -> Vec<&'static str> {
        match self {
            TwitchEventKind::ChatMessage => vec!["channel.chat.message"],
            TwitchEventKind::Subscription => {
                vec!["channel.subscribe", "channel.subscription.message"]
            }
            TwitchEventKind::Raid => vec!["channel.raid"],
            TwitchEventKind::Cheer => vec!["channel.cheer"],
            TwitchEventKind::Redemption => {
                vec!["channel.channel_points_custom_reward_redemption.add"]
            }
            TwitchEventKind::StreamOnline => vec!["stream.online"],
            TwitchEventKind::StreamOffline => vec!["stream.offline"],
            TwitchEventKind::Follow => vec!["channel.follow"],
            TwitchEventKind::Gift => vec!["channel.subscription.gift"],
            TwitchEventKind::Poll => vec![
                "channel.poll.begin",
                "channel.poll.progress",
                "channel.poll.end",
            ],
            TwitchEventKind::Prediction => {
                vec![
                    "channel.prediction.begin",
                    "channel.prediction.progress",
                    "channel.prediction.lock",
                    "channel.prediction.end",
                ]
            }
        }
    }

    /// The minimal user scopes one kind needs.
    pub fn required_scopes(&self) -> &'static [&'static str] {
        match self {
            TwitchEventKind::ChatMessage => &["user:read:chat"],
            TwitchEventKind::Subscription | TwitchEventKind::Gift => {
                &["channel:read:subscriptions"]
            }
            TwitchEventKind::Raid => &[],
            TwitchEventKind::Cheer => &["bits:read"],
            TwitchEventKind::Redemption => &["channel:read:redemptions"],
            TwitchEventKind::StreamOnline | TwitchEventKind::StreamOffline => &[],
            TwitchEventKind::Follow => &["moderator:read:followers"],
            TwitchEventKind::Poll => &["channel:read:polls"],
            TwitchEventKind::Prediction => &["channel:read:predictions"],
        }
    }

    /// The kind of an EventSub subscription type.
    pub fn from_subscription_type(subscription_type: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|kind| kind.subscription_types().contains(&subscription_type))
    }
}

/// The minimal scopes of one host binding id.
pub fn scopes_for_binding(binding_id: &str) -> &'static [&'static str] {
    match binding_id {
        "chat.send" | "twitch.chat.send" => &["user:write:chat"],
        "twitch.chat.read" => &["user:read:chat"],
        "twitch.stream.read" => &[],
        "twitch.events.read" => &[
            "user:read:chat",
            "channel:read:subscriptions",
            "bits:read",
            "channel:read:redemptions",
            "moderator:read:followers",
            "channel:read:polls",
            "channel:read:predictions",
        ],
        "twitch.poll.manage" => &["channel:manage:polls"],
        "twitch.prediction.manage" => &["channel:manage:predictions"],
        "twitch.points.manage" => &["channel:manage:redemptions"],
        _ => &[],
    }
}

/// Every scope the desktop may ever ask for.
pub fn all_scopes() -> Vec<String> {
    let mut scopes: Vec<String> = Vec::new();
    for binding in [
        "twitch.chat.send",
        "twitch.chat.read",
        "twitch.stream.read",
        "twitch.events.read",
        "twitch.poll.manage",
        "twitch.prediction.manage",
        "twitch.points.manage",
    ] {
        for scope in scopes_for_binding(binding) {
            if !scopes.iter().any(|known| known == scope) {
                scopes.push((*scope).to_string());
            }
        }
    }
    scopes
}

/// One normalized event delivered to a running goof.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum TwitchEvent {
    ChatMessage {
        channel: String,
        user: String,
        text: String,
        badges: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        author_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        subscription_tier: Option<u8>,
    },
    Subscription {
        channel: String,
        user: String,
        tier: String,
        months: i64,
    },
    Raid {
        channel: String,
        from: String,
        viewers: i64,
    },
    Cheer {
        channel: String,
        user: String,
        bits: i64,
        message: String,
    },
    Redemption {
        #[serde(rename = "redemptionId")]
        redemption_id: String,
        #[serde(rename = "userId")]
        user_id: String,
        #[serde(rename = "userInput")]
        user_input: String,
        channel: String,
        user: String,
        reward: String,
        #[serde(default, rename = "rewardId")]
        reward_id: String,
    },
    StreamOnline {
        channel: String,
    },
    StreamOffline {
        channel: String,
    },
    Follow {
        channel: String,
        user: String,
    },
    Gift {
        channel: String,
        user: String,
        total: i64,
        tier: String,
        anonymous: bool,
    },
    Poll {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        channel: String,
        title: String,
        status: String,
        choices: Vec<String>,
        #[serde(rename = "pollId")]
        poll_id: String,
        #[serde(rename = "choiceResults")]
        choice_results: Vec<Value>,
        #[serde(rename = "totalVotes")]
        total_votes: u64,
        #[serde(rename = "endStatus")]
        end_status: Option<String>,
    },
    Prediction {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        channel: String,
        title: String,
        status: String,
        outcomes: Vec<String>,
        #[serde(rename = "predictionId")]
        prediction_id: String,
        #[serde(rename = "outcomeResults")]
        outcome_results: Vec<Value>,
        #[serde(rename = "winningOutcomeId")]
        winning_outcome_id: Option<String>,
        #[serde(rename = "endStatus")]
        end_status: Option<String>,
    },
}

/// State of the Twitch connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum TwitchStatus {
    Disconnected,
    Connecting,
    Connected { identity: String },
    Error { reason: String },
}

/// The Twitch client used by the host.
pub trait TwitchClient: Send + Sync {
    /// Current connection state.
    fn status(&self) -> TwitchStatus;
    /// Sends a chat message to the configured channel.
    fn send_chat(&self, channel: &str, message: &str) -> Result<(), TwitchError>;
    /// Subscribes to event kinds.
    fn subscribe(&self, kinds: &[TwitchEventKind]) -> Result<(), TwitchError>;
    /// Polls the viewer count of a channel.
    fn viewer_count(&self, channel: &str) -> Result<i64, TwitchError>;
}

/// The sink that receives normalized events.
pub type TwitchEventSink = Arc<dyn Fn(TwitchEvent) + Send + Sync>;

/// A PKCE verifier and its S256 challenge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PkcePair {
    pub verifier: String,
    pub challenge: String,
}

impl PkcePair {
    /// Generates a verifier of 64 random bytes and its challenge.
    pub fn generate() -> Self {
        let bytes: [u8; 48] = rand::random();
        let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
        let challenge = pkce_challenge(&verifier);
        Self {
            verifier,
            challenge,
        }
    }
}

/// The S256 challenge of a verifier.
pub fn pkce_challenge(verifier: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize())
}

/// One loopback authorization waiting for the browser callback.
pub struct LoopbackAuthorization {
    pub authorize_url: String,
    pub redirect_uri: String,
    pub state: String,
    pub verifier: String,
    receiver: std_mpsc::Receiver<Result<String, TwitchError>>,
    address: std::net::SocketAddr,
}

impl std::fmt::Debug for LoopbackAuthorization {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LoopbackAuthorization")
            .field("redirect_uri", &self.redirect_uri)
            .field("state", &self.state)
            .finish()
    }
}

impl LoopbackAuthorization {
    /// Binds a loopback listener and builds the authorize URL; port 0 picks a free port.
    pub fn begin(
        client_id: &str,
        oauth_base: &str,
        scopes: &[String],
        port: u16,
    ) -> Result<Self, TwitchError> {
        let listener = std::net::TcpListener::bind(("127.0.0.1", port)).map_err(|error| {
            TwitchError::Transport(format!("binding the loopback failed: {error}"))
        })?;
        let address = listener.local_addr().map_err(|error| {
            TwitchError::Transport(format!("reading the loopback port failed: {error}"))
        })?;
        let redirect_uri = format!("http://localhost:{}", address.port());
        let pkce = PkcePair::generate();
        let state: [u8; 16] = rand::random();
        let state = hex::encode(state);
        let authorize_url = authorize_url(
            oauth_base,
            client_id,
            &redirect_uri,
            &pkce.challenge,
            &state,
            scopes,
        );
        let (sender, receiver) = std_mpsc::channel();
        let expected_state = state.clone();
        std::thread::Builder::new()
            .name("goofs-twitch-oauth".to_string())
            .spawn(move || {
                let outcome = read_callback(listener, &expected_state);
                let _ = sender.send(outcome);
            })
            .map_err(|error| {
                TwitchError::Transport(format!("spawning the callback failed: {error}"))
            })?;
        Ok(Self {
            authorize_url,
            redirect_uri,
            state,
            verifier: pkce.verifier,
            receiver,
            address,
        })
    }

    /// Waits for the browser callback and returns the authorization code.
    pub fn wait_code(self, timeout: Duration) -> Result<String, TwitchError> {
        match self.receiver.recv_timeout(timeout) {
            Ok(result) => result,
            Err(_) => {
                let _ = std::net::TcpStream::connect(self.address);
                Err(TwitchError::Transport(
                    "the browser did not answer the authorization in time".to_string(),
                ))
            }
        }
    }

    pub(crate) fn cancel(self) {
        let _ = std::net::TcpStream::connect(self.address);
    }

    /// Checks for a browser callback without blocking.
    pub fn try_code(&self) -> Option<Result<String, TwitchError>> {
        match self.receiver.try_recv() {
            Ok(result) => Some(result),
            Err(std_mpsc::TryRecvError::Empty) => None,
            Err(std_mpsc::TryRecvError::Disconnected) => Some(Err(TwitchError::Transport(
                "the browser callback ended before answering".to_string(),
            ))),
        }
    }
}

/// Reads one callback request and answers the browser.
fn read_callback(
    listener: std::net::TcpListener,
    expected_state: &str,
) -> Result<String, TwitchError> {
    let (mut stream, _) = listener.accept().map_err(|error| {
        TwitchError::Transport(format!("accepting the callback failed: {error}"))
    })?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buffer = [0u8; 8192];
    let read = stream
        .read(&mut buffer)
        .map_err(|error| TwitchError::Transport(format!("reading the callback failed: {error}")))?;
    let request = String::from_utf8_lossy(&buffer[..read]).to_string();
    let target = request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/")
        .to_string();
    let query = target.split_once('?').map(|(_, query)| query).unwrap_or("");
    let params: HashMap<String, String> = query
        .split('&')
        .filter_map(|pair| pair.split_once('='))
        .map(|(key, value)| (key.to_string(), percent_decode(value)))
        .collect();
    let body = "<!doctype html><meta charset=utf-8><title>Goofs Factory</title><p>You can close this tab.</p>";
    let response = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
        body.len(),
        body
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
    if let Some(error) = params.get("error") {
        return Err(TwitchError::Rejected(format!(
            "twitch refused the authorization: {}",
            clip(error, ERROR_CHARS)
        )));
    }
    let state = params.get("state").cloned().unwrap_or_default();
    if state != expected_state {
        return Err(TwitchError::Rejected(
            "the callback state does not match the request".to_string(),
        ));
    }
    params
        .get("code")
        .cloned()
        .ok_or_else(|| TwitchError::Rejected("the callback carried no code".to_string()))
}

/// Encodes one form body of key and value pairs.
fn form_body(pairs: &[(String, String)]) -> String {
    pairs
        .iter()
        .map(|(key, value)| format!("{}={}", encode_query(key), encode_query(value)))
        .collect::<Vec<_>>()
        .join("&")
}

/// Decodes one percent-encoded query value.
fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'%' if index + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).unwrap_or("");
                match u8::from_str_radix(hex, 16) {
                    Ok(byte) => {
                        out.push(byte);
                        index += 3;
                    }
                    Err(_) => {
                        out.push(bytes[index]);
                        index += 1;
                    }
                }
            }
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            other => {
                out.push(other);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

/// The authorize URL of a loopback PKCE flow.
pub fn authorize_url(
    oauth_base: &str,
    client_id: &str,
    redirect_uri: &str,
    challenge: &str,
    state: &str,
    scopes: &[String],
) -> String {
    let scope = scopes.join(" ");
    format!(
        "{}/authorize?client_id={}&redirect_uri={}&response_type=code&scope={}&state={}&code_challenge={}&code_challenge_method=S256",
        oauth_base.trim_end_matches('/'),
        encode_query(client_id),
        encode_query(redirect_uri),
        encode_query(&scope),
        encode_query(state),
        encode_query(challenge),
    )
}

/// The device code answer of the OAuth endpoint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeviceAuthorization {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: i64,
    pub interval: i64,
}

/// The OAuth endpoints of one client id.
pub struct TwitchOAuth {
    base_url: String,
    client_id: String,
    http: reqwest::Client,
    allow_loopback: bool,
}

impl std::fmt::Debug for TwitchOAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TwitchOAuth")
            .field("base_url", &self.base_url)
            .field("client_id", &self.client_id)
            .finish()
    }
}

impl TwitchOAuth {
    /// Builds the OAuth client of one client id.
    pub fn new(
        base_url: impl Into<String>,
        client_id: impl Into<String>,
    ) -> Result<Self, TwitchError> {
        let http = http_client(Duration::from_secs(30)).map_err(TwitchError::Transport)?;
        Ok(Self {
            base_url: base_url.into(),
            client_id: client_id.into(),
            http,
            allow_loopback: false,
        })
    }

    /// Allows a loopback base URL; only a test mode build passes this.
    pub fn allow_loopback(mut self, allow: bool) -> Self {
        self.allow_loopback = allow;
        self
    }

    fn check_base_url(&self) -> Result<(), TwitchError> {
        let host = url_host(&self.base_url)
            .ok_or_else(|| TwitchError::Invalid("the oauth url is not a url".to_string()))?;
        if host == "id.twitch.tv" {
            return Ok(());
        }
        if self.allow_loopback && is_loopback_url(&self.base_url) {
            return Ok(());
        }
        Err(TwitchError::Invalid(format!(
            "oauth host {host} is not twitch"
        )))
    }

    fn token_url(&self) -> String {
        join_url(&self.base_url, "token")
    }

    /// Exchanges an authorization code for a token pair.
    pub fn exchange_code(
        &self,
        code: &str,
        verifier: &str,
        redirect_uri: &str,
    ) -> Result<TwitchToken, TwitchError> {
        self.check_base_url()?;
        let form = vec![
            ("client_id".to_string(), self.client_id.clone()),
            ("grant_type".to_string(), "authorization_code".to_string()),
            ("code".to_string(), code.to_string()),
            ("redirect_uri".to_string(), redirect_uri.to_string()),
            ("code_verifier".to_string(), verifier.to_string()),
        ];
        self.token_call(form)
    }

    /// Rotates a refresh token into a new token pair.
    pub fn refresh(&self, refresh_token: &str) -> Result<TwitchToken, TwitchError> {
        self.check_base_url()?;
        let form = vec![
            ("client_id".to_string(), self.client_id.clone()),
            ("grant_type".to_string(), "refresh_token".to_string()),
            ("refresh_token".to_string(), refresh_token.to_string()),
        ];
        self.token_call(form)
    }

    /// Starts the device code flow.
    pub fn begin_device_code(&self, scopes: &[String]) -> Result<DeviceAuthorization, TwitchError> {
        self.check_base_url()?;
        let url = join_url(&self.base_url, "device");
        let client = self.http.clone();
        let client_id = self.client_id.clone();
        let scope = scopes.join(" ");
        run_blocking(async move {
            let body = form_body(&[
                ("client_id".to_string(), client_id),
                ("scopes".to_string(), scope),
            ]);
            let response = client
                .post(&url)
                .header("content-type", "application/x-www-form-urlencoded")
                .body(body)
                .send()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            let status = response.status();
            let body: Value = response
                .json()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(oauth_error(status.as_u16(), &body));
            }
            Ok(DeviceAuthorization {
                device_code: string_field(&body, "device_code"),
                user_code: string_field(&body, "user_code"),
                verification_uri: string_field(&body, "verification_uri"),
                expires_in: body
                    .get("expires_in")
                    .and_then(|value| value.as_i64())
                    .unwrap_or(1800),
                interval: body
                    .get("interval")
                    .and_then(|value| value.as_i64())
                    .unwrap_or(5),
            })
        })
        .map_err(TwitchError::Transport)?
    }

    /// Polls the device code once; a pending authorization reports `Pending`.
    pub fn poll_device_code(&self, device_code: &str) -> Result<TwitchToken, TwitchError> {
        self.check_base_url()?;
        let form = vec![
            ("client_id".to_string(), self.client_id.clone()),
            (
                "grant_type".to_string(),
                "urn:ietf:params:oauth:grant-type:device_code".to_string(),
            ),
            ("device_code".to_string(), device_code.to_string()),
        ];
        self.token_call(form)
    }

    /// Revokes a token.
    pub fn revoke(&self, token: &str) -> Result<(), TwitchError> {
        self.check_base_url()?;
        let url = join_url(&self.base_url, "revoke");
        let client = self.http.clone();
        let client_id = self.client_id.clone();
        let token = token.to_string();
        run_blocking(async move {
            let body = form_body(&[
                ("client_id".to_string(), client_id),
                ("token".to_string(), token),
            ]);
            let response = client
                .post(&url)
                .header("content-type", "application/x-www-form-urlencoded")
                .body(body)
                .send()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            if response.status().is_success() {
                return Ok(());
            }
            let status = response.status().as_u16();
            let body: Value = response.json().await.unwrap_or(Value::Null);
            Err(oauth_error(status, &body))
        })
        .map_err(TwitchError::Transport)?
    }

    fn token_call(&self, form: Vec<(String, String)>) -> Result<TwitchToken, TwitchError> {
        let url = self.token_url();
        let client = self.http.clone();
        run_blocking(async move {
            let response = client
                .post(&url)
                .header("content-type", "application/x-www-form-urlencoded")
                .body(form_body(&form))
                .send()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            let status = response.status();
            let body: Value = response
                .json()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(oauth_error(status.as_u16(), &body));
            }
            Ok(token_from_body(&body))
        })
        .map_err(TwitchError::Transport)?
    }
}

/// Reads a token pair out of an OAuth answer.
fn token_from_body(body: &Value) -> TwitchToken {
    let scopes = match body.get("scope") {
        Some(Value::Array(scope)) => scope
            .iter()
            .filter_map(|value| value.as_str())
            .map(|value| value.to_string())
            .collect(),
        Some(Value::String(scope)) => scope.split_whitespace().map(str::to_string).collect(),
        _ => Vec::new(),
    };
    let expires_in = body
        .get("expires_in")
        .and_then(|value| value.as_i64())
        .unwrap_or(3600);
    TwitchToken {
        access_token: string_field(body, "access_token"),
        refresh_token: string_field(body, "refresh_token"),
        scopes,
        expires_at: now_ms() + expires_in * 1000,
    }
}

/// Maps an OAuth failure to a normalized error.
fn oauth_error(status: u16, body: &Value) -> TwitchError {
    let message = string_field(body, "message");
    let description = string_field(body, "error_description");
    if message.contains("authorization_pending") || description.contains("authorization_pending") {
        return TwitchError::Pending;
    }
    match status {
        400 | 401 => TwitchError::Rejected(format!(
            "twitch oauth refused the request: {}",
            clip(
                if message.is_empty() {
                    &description
                } else {
                    &message
                },
                ERROR_CHARS
            )
        )),
        403 => TwitchError::ScopeMissing(clip(
            if message.is_empty() {
                "the token misses a scope"
            } else {
                &message
            },
            ERROR_CHARS,
        )),
        429 => TwitchError::RateLimited,
        other => TwitchError::Transport(format!("twitch oauth returned status {other}")),
    }
}

/// Reads one string field of a JSON value.
fn string_field(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_string()
}

/// The callback that persists the non-secret half of a token.
pub type TwitchMetadataHook = Arc<dyn Fn(&TwitchTokenMetadata) + Send + Sync>;

/// The keychain side of one identity; the database only sees metadata.
pub struct TwitchTokenStore {
    secrets: Arc<dyn SecretStore>,
    identity: String,
    on_metadata: Option<TwitchMetadataHook>,
    #[cfg(feature = "rune-ui")]
    current: Mutex<Option<TwitchTokenMetadata>>,
}

impl std::fmt::Debug for TwitchTokenStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TwitchTokenStore")
            .field("identity", &self.identity)
            .field("key", &self.key())
            .finish()
    }
}

impl TwitchTokenStore {
    /// Builds a store for one identity.
    pub fn new(secrets: Arc<dyn SecretStore>, identity: impl Into<String>) -> Self {
        Self {
            secrets,
            identity: identity.into(),
            on_metadata: None,
            #[cfg(feature = "rune-ui")]
            current: Mutex::new(None),
        }
    }

    /// Registers the callback that persists non-secret metadata.
    pub fn with_metadata_hook(mut self, hook: TwitchMetadataHook) -> Self {
        self.on_metadata = Some(hook);
        self
    }

    /// The secret store key of this identity.
    pub fn key(&self) -> String {
        let namespace = if super::server::beta_url().is_some() {
            "goofs/beta/twitch"
        } else {
            "goofs/twitch"
        };
        secret_key(namespace, &self.identity, "token")
    }

    /// The stored token pair.
    pub fn load(&self) -> Result<Option<TwitchToken>, TwitchError> {
        let token = read_json(self.secrets.as_ref(), &self.key())
            .map_err(|error| TwitchError::Transport(error.to_string()))?;
        #[cfg(feature = "rune-ui")]
        if let Some(token) = &token {
            self.current
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get_or_insert_with(|| self.describe(token));
        }
        Ok(token)
    }

    fn describe(&self, token: &TwitchToken) -> TwitchTokenMetadata {
        TwitchTokenMetadata {
            identity: self.identity.clone(),
            scopes: token.scopes.clone(),
            expires_at: token.expires_at,
            updated_at: now_ms(),
        }
    }

    /// Stores a token pair and reports its metadata.
    pub fn store(&self, token: &TwitchToken) -> Result<(), TwitchError> {
        write_json(self.secrets.as_ref(), &self.key(), token)
            .map_err(|error| TwitchError::Transport(error.to_string()))?;
        let metadata = self.describe(token);
        if let Some(hook) = &self.on_metadata {
            hook(&metadata);
        }
        #[cfg(feature = "rune-ui")]
        self.current
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .replace(metadata);
        Ok(())
    }

    // RPC activation and token refresh can differ from the last UI login. Window polling stays out of the keychain.
    #[cfg(feature = "rune-ui")]
    pub(crate) fn metadata(&self) -> Option<TwitchTokenMetadata> {
        self.current
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// Removes the stored token pair.
    pub fn clear(&self) -> Result<bool, TwitchError> {
        let deleted = self
            .secrets
            .delete(&self.key())
            .map_err(|error| TwitchError::Transport(error.to_string()))?;
        #[cfg(feature = "rune-ui")]
        self.current
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        Ok(deleted)
    }

    /// The identity of this store.
    pub fn identity(&self) -> &str {
        &self.identity
    }
}

/// The Helix client: reads, writes and EventSub subscription creation.
pub struct HelixClient {
    base_url: String,
    client_id: String,
    http: reqwest::Client,
    tokens: Arc<TwitchTokenStore>,
    oauth: Arc<TwitchOAuth>,
    refresh_lock: Mutex<()>,
    user_id: Mutex<Option<String>>,
    allow_loopback: bool,
}

impl std::fmt::Debug for HelixClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HelixClient")
            .field("base_url", &self.base_url)
            .field("client_id", &self.client_id)
            .finish()
    }
}

impl HelixClient {
    /// Builds a client over one base URL, token store and OAuth client.
    pub fn new(
        base_url: impl Into<String>,
        client_id: impl Into<String>,
        tokens: Arc<TwitchTokenStore>,
        oauth: Arc<TwitchOAuth>,
    ) -> Result<Self, TwitchError> {
        let http = http_client(Duration::from_secs(30)).map_err(TwitchError::Transport)?;
        Ok(Self {
            base_url: base_url.into(),
            client_id: client_id.into(),
            http,
            tokens,
            oauth,
            refresh_lock: Mutex::new(()),
            user_id: Mutex::new(None),
            allow_loopback: false,
        })
    }

    /// Allows a loopback base URL; only a test mode build passes this.
    pub fn allow_loopback(mut self, allow: bool) -> Self {
        self.allow_loopback = allow;
        self
    }

    fn check_base_url(&self) -> Result<(), TwitchError> {
        let host = url_host(&self.base_url)
            .ok_or_else(|| TwitchError::Invalid("the helix url is not a url".to_string()))?;
        if host == "api.twitch.tv" {
            return Ok(());
        }
        if self.allow_loopback && is_loopback_url(&self.base_url) {
            return Ok(());
        }
        Err(TwitchError::Invalid(format!(
            "helix host {host} is not twitch"
        )))
    }

    /// A valid access token; an expired one is rotated and stored again.
    pub fn access_token(&self) -> Result<String, TwitchError> {
        Ok(self.current_token()?.access_token)
    }

    fn current_token(&self) -> Result<TwitchToken, TwitchError> {
        let _guard = self
            .refresh_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let token = self.tokens.load()?.ok_or(TwitchError::NotConnected)?;
        if token.expires_at - REFRESH_MARGIN_MS > now_ms() && !token.access_token.is_empty() {
            return Ok(token);
        }
        if token.refresh_token.is_empty() {
            return Err(TwitchError::NotConnected);
        }
        let refreshed = self.oauth.refresh(&token.refresh_token)?;
        self.tokens.store(&refreshed)?;
        Ok(refreshed)
    }

    pub(crate) fn forget_token(&self) -> Result<bool, TwitchError> {
        let _guard = self.refresh_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.tokens.clear()
    }

    /// The id of the authenticated user.
    pub fn user_id(&self) -> Result<String, TwitchError> {
        if let Some(known) = self
            .user_id
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
        {
            return Ok(known);
        }
        let body = self.get("users", &[])?;
        let id = body
            .get("data")
            .and_then(|data| data.as_array())
            .and_then(|data| data.first())
            .map(|user| string_field(user, "id"))
            .unwrap_or_default();
        if id.is_empty() {
            return Err(TwitchError::Rejected(
                "twitch returned no user for this token".to_string(),
            ));
        }
        *self
            .user_id
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(id.clone());
        Ok(id)
    }

    /// The id of a channel login.
    pub fn channel_id(&self, login: &str) -> Result<String, TwitchError> {
        let body = self.get("users", &[("user_login", login.to_string())])?;
        body.get("data")
            .and_then(|data| data.as_array())
            .and_then(|data| data.first())
            .map(|user| string_field(user, "id"))
            .filter(|id| !id.is_empty())
            .ok_or_else(|| TwitchError::Rejected(format!("twitch has no channel named {login}")))
    }

    /// One Helix GET.
    pub fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value, TwitchError> {
        self.call(reqwest::Method::GET, path, query, None)
    }

    /// One Helix POST.
    pub fn post(
        &self,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Value, TwitchError> {
        self.call(reqwest::Method::POST, path, query, body)
    }

    /// One Helix PATCH.
    pub fn patch(
        &self,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Value, TwitchError> {
        self.call(reqwest::Method::PATCH, path, query, body)
    }

    fn call(
        &self,
        method: reqwest::Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<Value>,
    ) -> Result<Value, TwitchError> {
        self.check_base_url()?;
        let token = self.access_token()?;
        let mut url = join_url(&self.base_url, path);
        if !query.is_empty() {
            let encoded = query
                .iter()
                .map(|(key, value)| format!("{key}={}", encode_query(value)))
                .collect::<Vec<_>>()
                .join("&");
            url = format!("{url}?{encoded}");
        }
        let client = self.http.clone();
        let client_id = self.client_id.clone();
        run_blocking(async move {
            let mut request = client
                .request(method, &url)
                .header("client-id", client_id.as_str())
                .bearer_auth(token.as_str());
            if let Some(body) = body {
                request = request.json(&body);
            }
            let response = request
                .send()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            let status = response.status();
            if status.as_u16() == 204 {
                return Ok(Value::Null);
            }
            let body: Value = response
                .json()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(helix_error(status.as_u16(), &body));
            }
            Ok(body)
        })
        .map_err(TwitchError::Transport)?
    }

    /// Sends one chat message to a channel login.
    pub fn send_chat(&self, channel: &str, message: &str) -> Result<(), TwitchError> {
        let broadcaster_id = self.channel_id(channel)?;
        let sender_id = self.user_id()?;
        self.post(
            "chat/messages",
            &[],
            Some(json!({
                "broadcaster_id": broadcaster_id,
                "sender_id": sender_id,
                "message": message,
            })),
        )?;
        Ok(())
    }

    /// The viewer count of a channel login; an offline channel reports zero.
    pub fn viewer_count(&self, channel: &str) -> Result<i64, TwitchError> {
        let body = self.get("streams", &[("user_login", channel.to_string())])?;
        Ok(body
            .get("data")
            .and_then(|data| data.as_array())
            .and_then(|data| data.first())
            .and_then(|stream| stream.get("viewer_count"))
            .and_then(|value| value.as_i64())
            .unwrap_or(0))
    }

    /// The stream of a channel login, or `None` while it is offline.
    pub fn stream(&self, channel: &str) -> Result<Option<Value>, TwitchError> {
        let body = self.get("streams", &[("user_login", channel.to_string())])?;
        Ok(body
            .get("data")
            .and_then(|data| data.as_array())
            .and_then(|data| data.first())
            .cloned())
    }

    /// The raids of a broadcaster.
    pub fn raids(&self, broadcaster_id: &str) -> Result<Value, TwitchError> {
        self.get("raids", &[("broadcaster_id", broadcaster_id.to_string())])
    }

    /// Starts a raid from one broadcaster to another.
    pub fn start_raid(&self, from: &str, to: &str) -> Result<Value, TwitchError> {
        self.post(
            "raids",
            &[],
            Some(json!({ "from_broadcaster_id": from, "to_broadcaster_id": to })),
        )
    }

    /// The followers of a broadcaster.
    pub fn followers(&self, broadcaster_id: &str) -> Result<Value, TwitchError> {
        self.get(
            "channels/followers",
            &[("broadcaster_id", broadcaster_id.to_string())],
        )
    }

    /// The subscriptions of a broadcaster.
    pub fn subscriptions(&self, broadcaster_id: &str) -> Result<Value, TwitchError> {
        self.get(
            "subscriptions",
            &[("broadcaster_id", broadcaster_id.to_string())],
        )
    }

    /// Whether the stored token carries one scope.
    pub fn has_scope(&self, scope: &str) -> Result<bool, TwitchError> {
        let token = self.tokens.load()?.ok_or(TwitchError::NotConnected)?;
        Ok(token.scopes.iter().any(|known| known == scope))
    }

    /// The tier of one subscribed user when the broadcaster granted subscription reads.
    pub fn subscription_tier(
        &self,
        broadcaster_id: &str,
        user_id: &str,
    ) -> Result<Option<u8>, TwitchError> {
        if !self.has_scope(SUBSCRIPTIONS_SCOPE)? {
            return Ok(None);
        }
        let body = self.get(
            "subscriptions",
            &[
                ("broadcaster_id", broadcaster_id.to_string()),
                ("user_id", user_id.to_string()),
            ],
        )?;
        Ok(tier_from_subscriptions(&body))
    }

    /// The cheer leaderboard of a broadcaster.
    pub fn cheers(&self, broadcaster_id: &str) -> Result<Value, TwitchError> {
        self.get(
            "bits/leaderboard",
            &[("broadcaster_id", broadcaster_id.to_string())],
        )
    }

    /// The polls of a broadcaster.
    pub fn polls(&self, broadcaster_id: &str) -> Result<Value, TwitchError> {
        self.get("polls", &[("broadcaster_id", broadcaster_id.to_string())])
    }

    /// Creates one poll.
    pub fn create_poll(
        &self,
        broadcaster_id: &str,
        title: &str,
        choices: &[String],
        duration_seconds: i64,
    ) -> Result<Value, TwitchError> {
        self.post(
            "polls",
            &[],
            Some(json!({
                "broadcaster_id": broadcaster_id,
                "title": title,
                "choices": choices
                    .iter()
                    .map(|choice| json!({ "title": choice }))
                    .collect::<Vec<_>>(),
                "duration": duration_seconds,
            })),
        )
    }

    /// Ends one poll with a status of `TERMINATED` or `ARCHIVED`.
    pub fn end_poll(
        &self,
        broadcaster_id: &str,
        poll_id: &str,
        status: &str,
    ) -> Result<Value, TwitchError> {
        self.patch(
            "polls",
            &[],
            Some(json!({
                "broadcaster_id": broadcaster_id,
                "id": poll_id,
                "status": status,
            })),
        )
    }

    /// The predictions of a broadcaster.
    pub fn predictions(&self, broadcaster_id: &str) -> Result<Value, TwitchError> {
        self.get(
            "predictions",
            &[("broadcaster_id", broadcaster_id.to_string())],
        )
    }

    /// Creates one prediction.
    pub fn create_prediction(
        &self,
        broadcaster_id: &str,
        title: &str,
        outcomes: &[String],
        window_seconds: i64,
    ) -> Result<Value, TwitchError> {
        self.post(
            "predictions",
            &[],
            Some(json!({
                "broadcaster_id": broadcaster_id,
                "title": title,
                "outcomes": outcomes
                    .iter()
                    .map(|outcome| json!({ "title": outcome }))
                    .collect::<Vec<_>>(),
                "prediction_window": window_seconds,
            })),
        )
    }

    /// Ends one prediction with a status of `RESOLVED`, `CANCELED` or `LOCKED`.
    pub fn end_prediction(
        &self,
        broadcaster_id: &str,
        prediction_id: &str,
        status: &str,
        winning_outcome_id: Option<&str>,
    ) -> Result<Value, TwitchError> {
        let mut body = json!({
            "broadcaster_id": broadcaster_id,
            "id": prediction_id,
            "status": status,
        });
        if let Some(outcome) = winning_outcome_id {
            body["winning_outcome_id"] = json!(outcome);
        }
        self.patch("predictions", &[], Some(body))
    }

    /// The custom channel point rewards of a broadcaster.
    pub fn custom_rewards(&self, broadcaster_id: &str) -> Result<Value, TwitchError> {
        self.get(
            "channel_points/custom_rewards",
            &[("broadcaster_id", broadcaster_id.to_string())],
        )
    }

    /// Updates one custom reward.
    pub fn update_custom_reward(
        &self,
        broadcaster_id: &str,
        reward_id: &str,
        patch: Value,
    ) -> Result<Value, TwitchError> {
        self.patch(
            "channel_points/custom_rewards",
            &[
                ("broadcaster_id", broadcaster_id.to_string()),
                ("id", reward_id.to_string()),
            ],
            Some(patch),
        )
    }

    /// The redemptions of one reward.
    pub fn redemptions(
        &self,
        broadcaster_id: &str,
        reward_id: &str,
        status: &str,
    ) -> Result<Value, TwitchError> {
        self.get(
            "channel_points/custom_rewards/redemptions",
            &[
                ("broadcaster_id", broadcaster_id.to_string()),
                ("reward_id", reward_id.to_string()),
                ("status", status.to_string()),
            ],
        )
    }

    /// Fulfills or cancels redemptions of one reward.
    pub fn resolve_redemptions(
        &self,
        broadcaster_id: &str,
        reward_id: &str,
        redemption_ids: &[String],
        fulfill: bool,
    ) -> Result<Value, TwitchError> {
        let status = if fulfill { "FULFILLED" } else { "CANCELED" };
        let ids = redemption_ids
            .iter()
            .map(|id| format!("id={}", encode_query(id)))
            .collect::<Vec<_>>()
            .join("&");
        let url = format!(
            "channel_points/custom_rewards/redemptions?broadcaster_id={}&reward_id={}&{ids}",
            encode_query(broadcaster_id),
            encode_query(reward_id)
        );
        let body = json!({ "status": status });
        let token = self.access_token()?;
        self.check_base_url()?;
        let full = join_url(&self.base_url, &url);
        let client = self.http.clone();
        let client_id = self.client_id.clone();
        run_blocking(async move {
            let response = client
                .patch(&full)
                .header("client-id", client_id.as_str())
                .bearer_auth(token.as_str())
                .json(&body)
                .send()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            let status = response.status();
            if status.as_u16() == 204 {
                return Ok(Value::Null);
            }
            let body: Value = response
                .json()
                .await
                .map_err(|error| TwitchError::Transport(error.to_string()))?;
            if !status.is_success() {
                return Err(helix_error(status.as_u16(), &body));
            }
            Ok(body)
        })
        .map_err(TwitchError::Transport)?
    }

    /// Creates one EventSub subscription on a websocket session.
    pub fn create_eventsub_subscription(
        &self,
        session_id: &str,
        subscription_type: &str,
        broadcaster_id: &str,
        user_id: &str,
    ) -> Result<Value, TwitchError> {
        let condition = match subscription_type {
            "channel.raid" => json!({ "to_broadcaster_user_id": broadcaster_id }),
            "channel.chat.message" => {
                json!({ "broadcaster_user_id": broadcaster_id, "user_id": user_id })
            }
            "channel.follow" => json!({
                "broadcaster_user_id": broadcaster_id,
                "moderator_user_id": user_id,
            }),
            _ => json!({ "broadcaster_user_id": broadcaster_id }),
        };
        let version = if subscription_type == "channel.follow" {
            "2"
        } else {
            "1"
        };
        self.post(
            "eventsub/subscriptions",
            &[],
            Some(json!({
                "type": subscription_type,
                "version": version,
                "condition": condition,
                "transport": { "method": "websocket", "session_id": session_id },
            })),
        )
    }
}

/// Maps a Helix failure to a normalized error without echoing content.
fn helix_error(status: u16, body: &Value) -> TwitchError {
    let message = string_field(body, "message");
    match status {
        401 => TwitchError::NotConnected,
        403 => {
            if message.contains("scope") || message.contains("Missing") {
                TwitchError::ScopeMissing(clip(&message, ERROR_CHARS))
            } else {
                TwitchError::Rejected(clip(&message, ERROR_CHARS))
            }
        }
        429 => TwitchError::RateLimited,
        400 | 404 | 409 | 422 => TwitchError::Rejected(clip(
            if message.is_empty() {
                "twitch rejected the request"
            } else {
                &message
            },
            ERROR_CHARS,
        )),
        other => TwitchError::Transport(format!("twitch returned status {other}")),
    }
}

/// Parses a Helix subscription tier string into the SDK tier number.
fn tier_from_subscriptions(body: &Value) -> Option<u8> {
    let tier = body
        .get("data")
        .and_then(|data| data.as_array())
        .and_then(|data| data.first())
        .map(|subscription| string_field(subscription, "tier"))
        .unwrap_or_default();
    match tier.trim() {
        "1000" | "1" => Some(1),
        "2000" | "2" => Some(2),
        "3000" | "3" => Some(3),
        _ => None,
    }
}

/// One cached subscription tier with its expiry.
struct TierEntry {
    tier: Option<u8>,
    expires_at: Instant,
}

/// The bounded cache and pending state of one EventSub session's tier lookups.
struct TierCache {
    entries: HashMap<String, TierEntry>,
    order: VecDeque<String>,
    in_flight: HashSet<String>,
}

/// Resolves subscription tiers off the socket loop through a bounded cache and worker.
struct TierLookup {
    cache: Arc<Mutex<TierCache>>,
    queue: std_mpsc::SyncSender<String>,
}

impl TierLookup {
    /// Starts the single lookup worker of one EventSub session.
    fn new(helix: Arc<HelixClient>, broadcaster_id: String) -> Option<Self> {
        let (queue, receiver) = std_mpsc::sync_channel::<String>(TIER_LOOKUP_QUEUE);
        let cache = Arc::new(Mutex::new(TierCache {
            entries: HashMap::new(),
            order: VecDeque::new(),
            in_flight: HashSet::new(),
        }));
        let worker_cache = Arc::downgrade(&cache);
        let worker = std::thread::Builder::new()
            .name("goofs-twitch-tier".to_string())
            .spawn(move || {
                while let Ok(user_id) = receiver.recv() {
                    // Dropping the EventSub session cancels the backlog, including after a reconnect.
                    let Some(worker_cache) = worker_cache.upgrade() else {
                        break;
                    };
                    let tier = helix
                        .subscription_tier(&broadcaster_id, &user_id)
                        .ok()
                        .flatten();
                    let mut state = worker_cache
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    state.in_flight.remove(&user_id);
                    state.order.retain(|known| known != &user_id);
                    state.order.push_back(user_id.clone());
                    let ttl = if tier.is_some() {
                        TIER_CACHE_TTL
                    } else {
                        TIER_UNKNOWN_TTL
                    };
                    state.entries.insert(
                        user_id,
                        TierEntry {
                            tier,
                            expires_at: Instant::now() + ttl,
                        },
                    );
                    while state.entries.len() > TIER_CACHE_CAPACITY {
                        let Some(oldest) = state.order.pop_front() else {
                            break;
                        };
                        state.entries.remove(&oldest);
                    }
                }
            })
            .ok()?;
        drop(worker);
        Some(Self { cache, queue })
    }

    /// Returns a fresh cached tier, queueing one nonblocking lookup on a miss.
    fn resolve(&self, user_id: &str) -> Option<u8> {
        let now = Instant::now();
        let mut state = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = state.entries.get(user_id)
            && entry.expires_at > now
        {
            return entry.tier;
        }
        if state.entries.remove(user_id).is_some() {
            state.order.retain(|known| known != user_id);
        }
        if state.in_flight.contains(user_id) {
            return None;
        }
        if self.queue.try_send(user_id.to_string()).is_ok() {
            state.in_flight.insert(user_id.to_string());
        }
        None
    }
}

#[derive(Clone, Default, Debug)]
pub(crate) struct TwitchSubscriptions {
    pub(crate) active: Vec<TwitchEventKind>,
    pub(crate) partial: bool,
    #[cfg(feature = "rune-ui")]
    pub(crate) rewards: Arc<HashMap<String, String>>,
}

#[cfg(feature = "rune-ui")]
impl TwitchSubscriptions {
    fn observe_reward(&mut self, id: &str, title: &str) {
        if id.len() > 256 || title.len() > 256 || id.trim().is_empty() || title.trim().is_empty() {
            return;
        }
        if self.rewards.len() < 128 || self.rewards.contains_key(id) {
            Arc::make_mut(&mut self.rewards).insert(id.to_owned(), title.to_owned());
        }
    }
}

/// The EventSub socket of one identity; subscriptions are multiplexed on one session.
pub struct TwitchEventSub {
    url: String,
    helix: Arc<HelixClient>,
    broadcaster_id: String,
    user_id: String,
    kinds: Vec<TwitchEventKind>,
    sink: Option<TwitchEventSink>,
    status: Arc<Mutex<TwitchStatus>>,
    subscribed: Arc<Mutex<TwitchSubscriptions>>,
    dedup: Arc<Mutex<RecentIds>>,
    tiers: Option<TierLookup>,
}

impl std::fmt::Debug for TwitchEventSub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TwitchEventSub")
            .field("url", &self.url)
            .field("kinds", &self.kinds)
            .finish()
    }
}

impl TwitchEventSub {
    /// Builds the socket description of one identity.
    pub fn new(
        url: impl Into<String>,
        helix: Arc<HelixClient>,
        broadcaster_id: impl Into<String>,
        user_id: impl Into<String>,
        kinds: Vec<TwitchEventKind>,
        sink: Option<TwitchEventSink>,
        status: Arc<Mutex<TwitchStatus>>,
    ) -> Self {
        let broadcaster_id = broadcaster_id.into();
        let tiers = if kinds.contains(&TwitchEventKind::ChatMessage)
            && helix.has_scope(SUBSCRIPTIONS_SCOPE).unwrap_or(false)
        {
            TierLookup::new(helix.clone(), broadcaster_id.clone())
        } else {
            None
        };
        Self {
            url: url.into(),
            helix,
            broadcaster_id,
            user_id: user_id.into(),
            kinds,
            sink,
            status,
            subscribed: Arc::default(),
            dedup: Arc::new(Mutex::new(RecentIds::default())),
            tiers,
        }
    }

    /// Starts the socket on its own thread; it reconnects until it is stopped.
    pub fn spawn(self) -> Result<Background, TwitchError> {
        let stop = StopSignal::new();
        let shared = Arc::new(self);
        let loop_shared = shared.clone();
        let loop_stop = stop.clone();
        spawn_background(stop, async move {
            event_sub_loop(loop_shared, loop_stop).await;
        })
        .map_err(TwitchError::Transport)
    }

    fn set_status(&self, status: TwitchStatus) {
        *self
            .status
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = status;
    }

    /// Reads a subscribed chatter's cached tier and queues a lookup on a miss.
    fn chat_tier(&self, event: &Value) -> Option<u8> {
        if !event_has_subscriber_badge(event) {
            return None;
        }
        let user_id = chat_author_id(event)?;
        self.tiers.as_ref()?.resolve(&user_id)
    }
}

enum SessionOutcome {
    Reconnect(String),
    Stopped,
    Closed,
}

async fn event_sub_loop(shared: Arc<TwitchEventSub>, stop: StopSignal) {
    let mut url = shared.url.clone();
    let mut attempts = 0u32;
    loop {
        if stop.is_stopped() {
            break;
        }
        shared.set_status(TwitchStatus::Connecting);
        match run_session(&shared, &url, &stop).await {
            Ok(SessionOutcome::Reconnect(next)) => {
                shared.set_status(TwitchStatus::Connecting);
                url = next;
                attempts = 0;
            }
            Ok(SessionOutcome::Stopped) => break,
            Ok(SessionOutcome::Closed) => {
                shared.set_status(TwitchStatus::Connecting);
                attempts += 1;
                if attempts > RECONNECT_ATTEMPTS {
                    shared.set_status(TwitchStatus::Error {
                        reason: "the eventsub socket kept closing".to_string(),
                    });
                    break;
                }
            }
            Err(error) => {
                attempts += 1;
                shared.set_status(TwitchStatus::Error {
                    reason: error.to_string(),
                });
                if attempts > RECONNECT_ATTEMPTS {
                    break;
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
    shared.set_status(TwitchStatus::Disconnected);
}

/// Reads the next text message of an EventSub socket.
async fn next_message(socket: &mut Socket) -> Result<Value, TwitchError> {
    while let Some(message) = socket.next().await {
        match message {
            Ok(Message::Text(text)) => {
                return serde_json::from_str::<Value>(text.as_str()).map_err(|error| {
                    TwitchError::Transport(format!("eventsub message is not json: {error}"))
                });
            }
            Ok(Message::Ping(payload)) => {
                let _ = socket.send(Message::Pong(payload)).await;
            }
            Ok(Message::Close(_)) => {
                return Err(TwitchError::Transport(
                    "the eventsub socket closed".to_string(),
                ));
            }
            Ok(_) => continue,
            Err(error) => {
                return Err(TwitchError::Transport(format!(
                    "the eventsub socket failed: {error}"
                )));
            }
        }
    }
    Err(TwitchError::Transport(
        "the eventsub socket ended".to_string(),
    ))
}

/// Owns one EventSub session: welcome, keepalive, reconnect, notifications.
async fn run_session(
    shared: &Arc<TwitchEventSub>,
    url: &str,
    stop: &StopSignal,
) -> Result<SessionOutcome, TwitchError> {
    let (mut socket, _) = tokio_tungstenite::connect_async(url)
        .await
        .map_err(|error| {
            TwitchError::Transport(format!("connecting to eventsub failed: {error}"))
        })?;
    let welcome = next_message(&mut socket).await?;
    let message_type = welcome
        .get("metadata")
        .and_then(|metadata| metadata.get("message_type"))
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_string();
    if message_type != "session_welcome" {
        return Err(TwitchError::Transport(format!(
            "eventsub did not welcome the client: {}",
            clip(&message_type, ERROR_CHARS)
        )));
    }
    let session = welcome
        .get("payload")
        .and_then(|payload| payload.get("session"))
        .cloned()
        .unwrap_or(Value::Null);
    let session_id = string_field(&session, "id");
    let keepalive = session
        .get("keepalive_timeout_seconds")
        .and_then(|value| value.as_u64())
        .unwrap_or(10);
    if session_id.is_empty() {
        return Err(TwitchError::Transport(
            "the eventsub welcome carried no session".to_string(),
        ));
    }
    if stop.is_stopped() {
        return Ok(SessionOutcome::Stopped);
    }
    // Refresh can change scopes, including when EventSub reconnects on its own.
    let token = shared.helix.current_token()?;
    let mut subscribed = TwitchSubscriptions::default();
    for kind in &shared.kinds {
        if !token.has_scopes(kind.required_scopes()) {
            continue;
        }
        let types = kind.subscription_types();
        let mut registered = 0;
        for &subscription_type in &types {
            if stop.is_stopped() {
                return Ok(SessionOutcome::Stopped);
            }
            if let Err(error) = shared.helix.create_eventsub_subscription(
                &session_id,
                subscription_type,
                &shared.broadcaster_id,
                &shared.user_id,
            ) {
                tracing::warn!(
                    subscription_type,
                    %error,
                    "creating an eventsub subscription failed"
                );
            } else {
                registered += 1;
            }
        }
        if registered > 0 {
            subscribed.partial |= registered < types.len();
            if !subscribed.active.contains(kind) {
                subscribed.active.push(*kind);
            }
        }
    }
    if stop.is_stopped() {
        return Ok(SessionOutcome::Stopped);
    }
    *shared.subscribed.lock().unwrap_or_else(|e| e.into_inner()) = subscribed;
    shared.set_status(TwitchStatus::Connected {
        identity: shared.broadcaster_id.clone(),
    });

    let deadline = Duration::from_secs(keepalive + 10);
    loop {
        tokio::select! {
            _ = tokio::time::sleep(deadline) => {
                return Ok(SessionOutcome::Closed);
            }
            message = socket.next() => {
                let Some(message) = message else { return Ok(SessionOutcome::Closed) };
                let text = match message {
                    Ok(Message::Text(text)) => text,
                    Ok(Message::Ping(payload)) => {
                        let _ = socket.send(Message::Pong(payload)).await;
                        continue;
                    }
                    Ok(Message::Close(_)) | Err(_) => return Ok(SessionOutcome::Closed),
                    Ok(_) => continue,
                };
                let Ok(payload) = serde_json::from_str::<Value>(text.as_str()) else { continue };
                let metadata = payload.get("metadata").cloned().unwrap_or(Value::Null);
                let message_type = metadata
                    .get("message_type")
                    .and_then(|value| value.as_str())
                    .unwrap_or_default()
                    .to_string();
                match message_type.as_str() {
                    "session_keepalive" => continue,
                    "session_reconnect" => {
                        let next = payload
                            .get("payload")
                            .and_then(|payload| payload.get("session"))
                            .map(|session| string_field(session, "reconnect_url"))
                            .unwrap_or_default();
                        if next.is_empty() {
                            return Ok(SessionOutcome::Closed);
                        }
                        return Ok(SessionOutcome::Reconnect(next));
                    }
                    "revocation" => {
                        shared.set_status(TwitchStatus::Error {
                            reason: "twitch revoked the subscription".to_string(),
                        });
                        return Ok(SessionOutcome::Stopped);
                    }
                    "notification" => {
                        let message_id = string_field(&metadata, "message_id");
                        let fresh = shared
                            .dedup
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .insert(&message_id);
                        if !fresh {
                            continue;
                        }
                        let subscription_type = payload
                            .get("payload")
                            .and_then(|payload| payload.get("subscription"))
                            .map(|subscription| string_field(subscription, "type"))
                            .unwrap_or_default();
                        let event = payload
                            .get("payload")
                            .and_then(|payload| payload.get("event"))
                            .cloned()
                            .unwrap_or(Value::Null);
                        let tier = if subscription_type == "channel.chat.message" {
                            shared.chat_tier(&event)
                        } else {
                            None
                        };
                        let stable_id = (!message_id.is_empty()).then_some(message_id.as_str());
                        if let (Some(sink), Some(normalized)) = (
                            &shared.sink,
                            normalize_event_parts(&subscription_type, &event, stable_id, tier),
                        ) {
                            if stop.is_stopped() {
                                return Ok(SessionOutcome::Stopped);
                            }
                            #[cfg(feature = "rune-ui")]
                            if let TwitchEvent::Redemption { reward_id, reward, .. } = &normalized {
                                shared.subscribed.lock().unwrap_or_else(|e| e.into_inner())
                                    .observe_reward(reward_id, reward);
                            }
                            sink(normalized);
                        }
                    }
                    _ => continue,
                }
            }
        }
    }
}

/// Whether a chat event carries a subscriber or founder badge.
fn event_has_subscriber_badge(event: &Value) -> bool {
    event
        .get("badges")
        .and_then(|badges| badges.as_array())
        .is_some_and(|badges| {
            badges.iter().any(|badge| {
                matches!(
                    string_field(badge, "set_id").as_str(),
                    "subscriber" | "founder"
                )
            })
        })
}

/// The stable user id of a chat author.
fn chat_author_id(event: &Value) -> Option<String> {
    let id = first_non_empty(event, &["chatter_user_id", "user_id"]);
    (!id.is_empty()).then_some(id)
}

/// Turns one EventSub notification into the normalized event the goofs see.
pub fn normalize_event(subscription_type: &str, event: &Value) -> Option<TwitchEvent> {
    normalize_event_parts(subscription_type, event, None, None)
}

/// Normalizes one EventSub notification with its stable id and resolved tier.
fn normalize_event_parts(
    subscription_type: &str,
    event: &Value,
    event_id: Option<&str>,
    subscription_tier: Option<u8>,
) -> Option<TwitchEvent> {
    let channel = first_non_empty(
        event,
        &["broadcaster_user_name", "to_broadcaster_user_name"],
    );
    match subscription_type {
        "channel.chat.message" => Some(TwitchEvent::ChatMessage {
            channel,
            user: first_non_empty(event, &["chatter_user_name", "chatter_user_login"]),
            text: event
                .get("message")
                .map(|message| string_field(message, "text"))
                .unwrap_or_default(),
            badges: event
                .get("badges")
                .and_then(|badges| badges.as_array())
                .map(|badges| {
                    badges
                        .iter()
                        .map(|badge| string_field(badge, "set_id"))
                        .filter(|badge| !badge.is_empty())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default(),
            id: event_id
                .map(str::to_string)
                .filter(|id| !id.is_empty())
                .or_else(|| {
                    let id = string_field(event, "message_id");
                    (!id.is_empty()).then_some(id)
                }),
            author_id: chat_author_id(event),
            subscription_tier: subscription_tier.filter(|tier| (1..=3).contains(tier)),
        }),
        "channel.subscribe" => Some(TwitchEvent::Subscription {
            channel,
            user: first_non_empty(event, &["user_name", "user_login"]),
            tier: string_field(event, "tier"),
            months: 1,
        }),
        "channel.subscription.message" => Some(TwitchEvent::Subscription {
            channel,
            user: first_non_empty(event, &["user_name", "user_login"]),
            tier: string_field(event, "tier"),
            months: event
                .get("cumulative_months")
                .and_then(|value| value.as_i64())
                .unwrap_or(1),
        }),
        "channel.subscription.gift" => {
            let anonymous = event
                .get("is_anonymous")
                .and_then(|value| value.as_bool())
                .unwrap_or(false);
            Some(TwitchEvent::Gift {
                channel,
                user: if anonymous {
                    "anonymous".to_string()
                } else {
                    first_non_empty(event, &["user_name", "user_login"])
                },
                total: event
                    .get("total")
                    .and_then(|value| value.as_i64())
                    .unwrap_or(1),
                tier: string_field(event, "tier"),
                anonymous,
            })
        }
        "channel.raid" => Some(TwitchEvent::Raid {
            channel,
            from: first_non_empty(
                event,
                &["from_broadcaster_user_name", "from_broadcaster_user_login"],
            ),
            viewers: event
                .get("viewers")
                .and_then(|value| value.as_i64())
                .unwrap_or(0),
        }),
        "channel.cheer" => {
            let anonymous = event
                .get("is_anonymous")
                .and_then(|value| value.as_bool())
                .unwrap_or(false);
            Some(TwitchEvent::Cheer {
                channel,
                user: if anonymous {
                    "anonymous".to_string()
                } else {
                    first_non_empty(event, &["user_name", "user_login"])
                },
                bits: event
                    .get("bits")
                    .and_then(|value| value.as_i64())
                    .unwrap_or(0),
                message: string_field(event, "message"),
            })
        }
        "channel.channel_points_custom_reward_redemption.add" => Some(TwitchEvent::Redemption {
            channel,
            redemption_id: event
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .or(event_id)
                .unwrap_or_default()
                .to_owned(),
            user_id: string_field(event, "user_id"),
            user_input: string_field(event, "user_input"),
            user: first_non_empty(event, &["user_name", "user_login"]),
            reward: event
                .get("reward")
                .map(|reward| string_field(reward, "title"))
                .unwrap_or_default(),
            reward_id: event
                .get("reward")
                .map(|reward| string_field(reward, "id"))
                .unwrap_or_default(),
        }),
        "stream.online" => Some(TwitchEvent::StreamOnline { channel }),
        "stream.offline" => Some(TwitchEvent::StreamOffline { channel }),
        "channel.follow" => Some(TwitchEvent::Follow {
            channel,
            user: first_non_empty(event, &["user_name", "user_login"]),
        }),
        "channel.poll.begin"
        | "channel.poll.progress"
        | "channel.poll.end"
        | "channel.prediction.begin"
        | "channel.prediction.progress"
        | "channel.prediction.lock"
        | "channel.prediction.end" => {
            let phase = subscription_type.rsplit('.').next()?;
            Some(activity_event(
                channel,
                subscription_type.starts_with("channel.poll."),
                phase,
                event,
                event_id,
            ))
        }
        _ => None,
    }
}

pub(crate) fn activity_event(
    channel: String,
    poll: bool,
    phase: &str,
    event: &Value,
    message_id: Option<&str>,
) -> TwitchEvent {
    let title = string_field(event, "title");
    let status = phase.to_owned();
    let end_status = (phase == "end")
        .then(|| first_non_empty(event, &["endStatus", "status"]))
        .filter(|s| !s.is_empty() && s != "end");
    let key = if poll { "choices" } else { "outcomes" };
    let entries = event
        .get(key)
        .and_then(Value::as_array)
        .into_iter()
        .flatten();
    let mut titles = Vec::new();
    let mut results = Vec::new();
    let mut total_votes = 0u64;
    for entry in entries {
        let title = entry
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| string_field(entry, "title"));
        let id = string_field(entry, "id");
        let count = |key: &str, alias: &str| {
            entry
                .get(key)
                .or_else(|| entry.get(alias))
                .and_then(Value::as_u64)
                .unwrap_or_default()
        };
        let result = if poll {
            let votes = entry["votes"].as_u64().unwrap_or_default();
            total_votes = total_votes.saturating_add(votes);
            json!({
                "title": title, "id": id, "votes": votes,
                "channelPointsVotes": count("channel_points_votes", "channelPointsVotes"),
            })
        } else {
            json!({
                "title": title, "id": id, "color": string_field(entry, "color"),
                "users": entry["users"].as_u64().unwrap_or_default(),
                "channelPoints": count("channel_points", "channelPoints"),
            })
        };
        results.push(result);
        titles.push(title);
    }
    let id = message_id.map(str::to_owned);
    if poll {
        TwitchEvent::Poll {
            channel,
            title,
            status,
            choices: titles,
            choice_results: results,
            total_votes,
            end_status,
            poll_id: first_non_empty(event, &["pollId", "id"]),
            id,
        }
    } else {
        let winning_outcome_id = (phase == "end")
            .then(|| first_non_empty(event, &["winning_outcome_id", "winningOutcomeId"]))
            .filter(|s| !s.is_empty());
        TwitchEvent::Prediction {
            channel,
            title,
            status,
            outcomes: titles,
            outcome_results: results,
            winning_outcome_id,
            end_status,
            prediction_id: first_non_empty(event, &["predictionId", "id"]),
            id,
        }
    }
}

/// The first non-empty string of a list of keys.
fn first_non_empty(event: &Value, keys: &[&str]) -> String {
    for key in keys {
        let value = string_field(event, key);
        if !value.is_empty() {
            return value;
        }
    }
    String::new()
}

// Each worker publishes to its own session. Dropping the handle signals stop without waiting for Helix.
struct TwitchSession {
    status: Arc<Mutex<TwitchStatus>>,
    subscribed: Arc<Mutex<TwitchSubscriptions>>,
    #[cfg(feature = "rune-ui")]
    selected: bool,
    worker: Option<Background>,
}

impl TwitchSession {
    fn new(status: TwitchStatus) -> Self {
        Self {
            #[cfg(feature = "rune-ui")]
            selected: !matches!(status, TwitchStatus::Disconnected),
            status: Arc::new(Mutex::new(status)),
            subscribed: Arc::default(),
            worker: None,
        }
    }

    fn status(&self) -> TwitchStatus {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

/// The live Twitch service: tokens in the keychain, Helix calls and one EventSub socket.
pub struct TwitchService {
    config: TwitchConfig,
    tokens: Arc<TwitchTokenStore>,
    oauth: Arc<TwitchOAuth>,
    helix: Arc<HelixClient>,
    sink: Option<TwitchEventSink>,
    session: Mutex<TwitchSession>,
}

impl std::fmt::Debug for TwitchService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TwitchService")
            .field("config", &self.config)
            .field("status", &self.status())
            .finish()
    }
}

impl TwitchService {
    /// Builds a service for one identity; tokens live in the secret store only.
    pub fn new(
        config: TwitchConfig,
        secrets: Arc<dyn SecretStore>,
        sink: Option<TwitchEventSink>,
    ) -> Result<Self, TwitchError> {
        let tokens = Arc::new(TwitchTokenStore::new(secrets, config.identity.clone()));
        Self::with_token_store(config, tokens, sink)
    }

    /// Builds a service over an existing token store.
    pub fn with_token_store(
        config: TwitchConfig,
        tokens: Arc<TwitchTokenStore>,
        sink: Option<TwitchEventSink>,
    ) -> Result<Self, TwitchError> {
        let oauth = Arc::new(TwitchOAuth::new(
            config.oauth_url(),
            config.client_id.clone(),
        )?);
        let helix = Arc::new(HelixClient::new(
            config.helix_url(),
            config.client_id.clone(),
            tokens.clone(),
            oauth.clone(),
        )?);
        Ok(Self {
            config,
            tokens,
            oauth,
            helix,
            sink,
            session: Mutex::new(TwitchSession::new(TwitchStatus::Disconnected)),
        })
    }

    /// Allows loopback OAuth and Helix endpoints; only a test mode build passes this.
    pub fn allow_loopback(mut self, allow: bool) -> Result<Self, TwitchError> {
        let oauth = Arc::new(
            TwitchOAuth::new(self.config.oauth_url(), self.config.client_id.clone())?
                .allow_loopback(allow),
        );
        let helix = Arc::new(
            HelixClient::new(
                self.config.helix_url(),
                self.config.client_id.clone(),
                self.tokens.clone(),
                oauth.clone(),
            )?
            .allow_loopback(allow),
        );
        self.oauth = oauth;
        self.helix = helix;
        Ok(self)
    }

    /// The OAuth client of this service.
    pub fn oauth(&self) -> &Arc<TwitchOAuth> {
        &self.oauth
    }

    /// The Helix client of this service.
    pub fn helix(&self) -> &Arc<HelixClient> {
        &self.helix
    }

    /// The token store of this service.
    pub fn tokens(&self) -> &Arc<TwitchTokenStore> {
        &self.tokens
    }

    /// The configuration of this service.
    pub fn config(&self) -> &TwitchConfig {
        &self.config
    }

    /// Exchanges an authorization code and stores the token pair.
    pub fn connect_with_code(
        &self,
        code: &str,
        verifier: &str,
        redirect_uri: &str,
    ) -> Result<(), TwitchError> {
        let token = self.oauth.exchange_code(code, verifier, redirect_uri)?;
        self.connect_with_token(token)
    }

    /// Stores a token pair the user brought along.
    pub fn connect_with_token(&self, token: TwitchToken) -> Result<(), TwitchError> {
        self.tokens.store(&token)?;
        *self.session() = TwitchSession::new(TwitchStatus::Connected {
            identity: self.config.identity.clone(),
        });
        Ok(())
    }

    fn session(&self) -> std::sync::MutexGuard<'_, TwitchSession> {
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn window_status(
        &self,
    ) -> (
        bool,
        Option<TwitchTokenMetadata>,
        Option<TwitchSubscriptions>,
    ) {
        let session = self.session();
        let status = session.status.lock().unwrap_or_else(|e| e.into_inner());
        let connected =
            session.worker.is_some() && matches!(*status, TwitchStatus::Connected { .. });
        // A transport failure ends delivery, not the selection of credentials for Reconnect or Disconnect.
        let metadata = if session.selected {
            self.tokens.metadata()
        } else {
            None
        };
        let subscriptions = if connected {
            session
                .subscribed
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
        } else {
            TwitchSubscriptions::default()
        };
        (connected, metadata, Some(subscriptions))
    }

    // A linked title belongs to the channel that supplied it, not to a goof that can outlive that connection.
    #[cfg(feature = "rune-ui")]
    pub(crate) fn remember_rewards(&self, broadcaster: &str, rewards: &[(String, String, u64)]) {
        let session = self.session();
        if !matches!(session.status(), TwitchStatus::Connected { identity } if identity == broadcaster)
        {
            return;
        }
        let mut current = session.subscribed.lock().unwrap_or_else(|e| e.into_inner());
        current.rewards = Arc::default();
        for (id, title, _) in rewards {
            current.observe_reward(id, title);
        }
    }

    /// Stops the EventSub socket and forgets the connection state; the token stays stored.
    pub fn disconnect(&self) {
        *self.session() = TwitchSession::new(TwitchStatus::Disconnected);
    }

    /// Whether the stored token carries every scope of a list.
    pub fn has_scopes(&self, scopes: &[&str]) -> Result<bool, TwitchError> {
        let token = self.tokens.load()?.ok_or(TwitchError::NotConnected)?;
        Ok(token.has_scopes(scopes))
    }

    fn require_scopes(&self, scopes: &[&str]) -> Result<(), TwitchError> {
        if self.has_scopes(scopes)? {
            return Ok(());
        }
        Err(TwitchError::ScopeMissing(scopes.join(" ")))
    }

    pub(crate) fn subscribe_available(&self) -> Result<(), TwitchError> {
        self.start_subscription(&TwitchEventKind::ALL)
    }

    fn start_subscription(&self, kinds: &[TwitchEventKind]) -> Result<(), TwitchError> {
        let next = TwitchSession::new(TwitchStatus::Connecting);
        let status = next.status.clone();
        *self.session() = next;
        let eventsub = self.helix.user_id().map(|user_id| {
            TwitchEventSub::new(
                self.config.eventsub_url.clone(),
                self.helix.clone(),
                user_id.clone(),
                user_id,
                kinds.to_vec(),
                self.sink.clone(),
                status.clone(),
            )
        });
        let mut session = self.session();
        if !Arc::ptr_eq(&session.status, &status) {
            return Err(TwitchError::NotConnected);
        }
        let worker = eventsub
            .and_then(|socket| {
                session.subscribed = socket.subscribed.clone();
                socket.spawn()
            })
            .inspect_err(|_| {
                *status.lock().unwrap_or_else(|e| e.into_inner()) = TwitchStatus::Disconnected;
            })?;
        session.worker = Some(worker);
        Ok(())
    }
}

impl TwitchClient for TwitchService {
    fn status(&self) -> TwitchStatus {
        self.session().status()
    }

    fn send_chat(&self, channel: &str, message: &str) -> Result<(), TwitchError> {
        self.require_scopes(scopes_for_binding("twitch.chat.send"))?;
        self.helix.send_chat(channel, message)
    }

    fn subscribe(&self, kinds: &[TwitchEventKind]) -> Result<(), TwitchError> {
        if kinds.is_empty() {
            return Ok(());
        }
        let token = self.helix.current_token()?;
        for kind in kinds {
            if !token.has_scopes(kind.required_scopes()) {
                return Err(TwitchError::ScopeMissing(kind.required_scopes().join(" ")));
            }
        }
        self.start_subscription(kinds)
    }

    fn viewer_count(&self, channel: &str) -> Result<i64, TwitchError> {
        self.helix.viewer_count(channel)
    }
}

/// A deterministic client for test mode and previews.
pub struct FakeTwitchClient {
    status: Mutex<TwitchStatus>,
    kinds: Mutex<Vec<TwitchEventKind>>,
    events: Mutex<Vec<TwitchEvent>>,
    sent: Mutex<Vec<(String, String)>>,
    viewers: i64,
}

impl std::fmt::Debug for FakeTwitchClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FakeTwitchClient")
            .field("status", &self.status())
            .field(
                "events",
                &self.events.lock().map(|events| events.len()).unwrap_or(0),
            )
            .finish()
    }
}

impl Default for FakeTwitchClient {
    fn default() -> Self {
        Self::new("fake")
    }
}

impl FakeTwitchClient {
    /// Creates a connected fake identity.
    pub fn new(identity: impl Into<String>) -> Self {
        Self {
            status: Mutex::new(TwitchStatus::Connected {
                identity: identity.into(),
            }),
            kinds: Mutex::new(Vec::new()),
            events: Mutex::new(Vec::new()),
            sent: Mutex::new(Vec::new()),
            viewers: 42,
        }
    }

    /// The event kinds this client was subscribed to.
    pub fn subscribed(&self) -> Vec<TwitchEventKind> {
        self.kinds
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Every event emitted so far.
    pub fn events(&self) -> Vec<TwitchEvent> {
        self.events
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Every chat message sent so far.
    pub fn sent(&self) -> Vec<(String, String)> {
        self.sent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    /// Emits the deterministic event of one kind.
    pub fn emit(&self, kind: TwitchEventKind) -> TwitchEvent {
        let event = deterministic_event(kind);
        self.events
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push(event.clone());
        event
    }

    /// Emits every deterministic event of a list.
    pub fn emit_all(&self, kinds: &[TwitchEventKind]) -> Vec<TwitchEvent> {
        kinds.iter().map(|kind| self.emit(*kind)).collect()
    }

    /// Sets the reported viewer count.
    pub fn set_viewers(&mut self, viewers: i64) {
        self.viewers = viewers;
    }
}

impl TwitchClient for FakeTwitchClient {
    fn status(&self) -> TwitchStatus {
        self.status
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn send_chat(&self, channel: &str, message: &str) -> Result<(), TwitchError> {
        if message.is_empty() {
            return Err(TwitchError::Invalid("the message is empty".to_string()));
        }
        self.sent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .push((channel.to_string(), message.to_string()));
        Ok(())
    }

    fn subscribe(&self, kinds: &[TwitchEventKind]) -> Result<(), TwitchError> {
        let mut stored = self
            .kinds
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for kind in kinds {
            if !stored.contains(kind) {
                stored.push(*kind);
            }
        }
        Ok(())
    }

    fn viewer_count(&self, _channel: &str) -> Result<i64, TwitchError> {
        Ok(self.viewers)
    }
}

/// The deterministic event of one kind.
pub fn deterministic_event(kind: TwitchEventKind) -> TwitchEvent {
    match kind {
        TwitchEventKind::ChatMessage => TwitchEvent::ChatMessage {
            channel: "goofs".to_string(),
            user: "viewer".to_string(),
            text: "!goof".to_string(),
            badges: vec!["subscriber".to_string()],
            id: None,
            author_id: Some("viewer-id".to_string()),
            subscription_tier: Some(1),
        },
        TwitchEventKind::Subscription => TwitchEvent::Subscription {
            channel: "goofs".to_string(),
            user: "viewer".to_string(),
            tier: "1000".to_string(),
            months: 1,
        },
        TwitchEventKind::Raid => TwitchEvent::Raid {
            channel: "goofs".to_string(),
            from: "friend".to_string(),
            viewers: 128,
        },
        TwitchEventKind::Cheer => TwitchEvent::Cheer {
            channel: "goofs".to_string(),
            user: "viewer".to_string(),
            bits: 500,
            message: "goof".to_string(),
        },
        TwitchEventKind::Redemption => TwitchEvent::Redemption {
            channel: "goofs".to_string(),
            user: "viewer".to_string(),
            redemption_id: String::new(),
            user_id: "sim:viewer".into(),
            user_input: String::new(),
            reward: "Hydrate".to_string(),
            reward_id: String::new(),
        },
        TwitchEventKind::StreamOnline => TwitchEvent::StreamOnline {
            channel: "goofs".to_string(),
        },
        TwitchEventKind::StreamOffline => TwitchEvent::StreamOffline {
            channel: "goofs".to_string(),
        },
        TwitchEventKind::Follow => TwitchEvent::Follow {
            channel: "goofs".to_string(),
            user: "viewer".to_string(),
        },
        TwitchEventKind::Gift => TwitchEvent::Gift {
            channel: "goofs".to_string(),
            user: "viewer".to_string(),
            total: 5,
            tier: "1000".to_string(),
            anonymous: false,
        },
        TwitchEventKind::Poll => activity_event(
            "goofs".into(),
            true,
            "begin",
            &json!({"id":"sim-poll","title":"Which goof?","choices":["Rock","Paper"]}),
            None,
        ),
        TwitchEventKind::Prediction => activity_event(
            "goofs".into(),
            false,
            "begin",
            &json!({"id":"sim-prediction","title":"Who wins?","outcomes":["Red","Blue"]}),
            None,
        ),
    }
}
