//! Text to speech: the managed gateway, a vendor the user keys, or the deterministic fake.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use goofs_protocol::{
    GatewayError as GatewayErrorDto, GatewayErrorTag, GatewayInput, GatewayOperation,
    GatewayRequest, GatewayResult,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

use crate::integrations::keychain::{SecretStore, secret_key};
use crate::integrations::support::{
    clip, http_client, is_loopback_url, join_url, run_blocking, url_host, url_scheme,
};
use crate::integrations::usage::{UsageError, UsageEstimate, UsageLedger, count_chars};

pub(crate) const KEY_VENDOR: &str = "integration.tts.vendor";
pub(crate) const KEY_ACCOUNT: &str = "integration.tts.account";

pub(crate) fn managed_supported() -> bool {
    super::server::beta_url().is_none()
}

pub(crate) fn selected_mode(
    storage: &crate::storage::Storage,
    requested: Option<String>,
) -> &'static str {
    let mode = requested
        .or_else(|| {
            storage
                .setting(super::local_tts::KEY_TTS_MODE)
                .ok()
                .flatten()
        })
        .unwrap_or_default();
    if mode.eq_ignore_ascii_case("local") {
        "local"
    } else if mode.is_empty() || mode.eq_ignore_ascii_case("managed") {
        "managed"
    } else {
        "byok"
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Setup {
    #[default]
    ChooseEngine,
    InstallVoice,
    AddKey,
    SignIn,
    Ready,
}

pub(crate) struct Selection {
    pub mode: &'static str,
    pub vendor: String,
    pub account: String,
    pub active: Option<&'static super::TtsModelSpec>,
}

impl Selection {
    pub fn read(storage: &crate::storage::Storage, root: &std::path::Path) -> Self {
        let setting = |key, fallback: &str| {
            storage
                .setting(key)
                .ok()
                .flatten()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| fallback.to_string())
        };
        Self {
            mode: selected_mode(storage, None),
            vendor: setting(KEY_VENDOR, super::DEFAULT_TTS_VENDOR),
            account: setting(KEY_ACCOUNT, super::DEFAULT_BYOK_ACCOUNT),
            active: super::local_tts::resolve_active_model(storage, root, None).ok(),
        }
    }

    pub fn setup(&self, secrets: &dyn SecretStore, connected: Option<bool>) -> Setup {
        let present = |key: &str| {
            secrets
                .get(key)
                .ok()
                .flatten()
                .is_some_and(|s| !s.is_empty())
        };
        match self.mode {
            "managed" if !managed_supported() => Setup::ChooseEngine,
            "managed"
                if !connected.unwrap_or_else(|| present(&super::ServerClient::session_key())) =>
            {
                Setup::SignIn
            }
            "local" if self.active.is_none() => Setup::InstallVoice,
            "byok" if !present(&self.vendor_key()) => Setup::AddKey,
            _ => Setup::Ready,
        }
    }

    fn vendor_key(&self) -> String {
        secret_key(
            "goofs/byok",
            &format!("{}/{}", self.vendor, self.account),
            "key",
        )
    }
}

/// Longest text one managed gateway call accepts.
const GATEWAY_TEXT_CHARS: usize = 1024;
/// Longest text one vendor call accepts.
const VENDOR_TEXT_CHARS: usize = 2000;
/// Phrases one queue holds before it refuses more.
const QUEUE_CAPACITY: usize = 32;
/// Longest error text copied out of a gateway answer.
const ERROR_CHARS: usize = 200;

/// Failures of the text to speech integration.
#[derive(Debug, Error)]
pub enum TtsError {
    #[error("no text to speech vendor is configured")]
    NoVendor,
    #[error("text to speech vendor is not configured: {0}")]
    NotConfigured(String),
    #[error("text to speech vendor failed: {0}")]
    Vendor(String),
    #[error("text to speech rate limit reached")]
    RateLimited,
    #[error("text to speech budget exhausted")]
    BudgetExceeded,
    #[error("the text to speech queue is full")]
    QueueFull,
    #[error("text to speech transport error: {0}")]
    Transport(String),
}

/// The vendor that renders speech.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TtsVendor {
    System,
    External,
}

/// The vendor APIs a key may talk to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TtsVendorKind {
    ElevenLabs,
    OpenAiSpeech,
}

impl TtsVendorKind {
    /// The vendor name used in usage entries and secret keys.
    pub fn name(&self) -> &'static str {
        match self {
            TtsVendorKind::ElevenLabs => "elevenlabs",
            TtsVendorKind::OpenAiSpeech => "openai-speech",
        }
    }

    /// The base URL used when the user configures none.
    pub fn default_base_url(&self) -> &'static str {
        match self {
            TtsVendorKind::ElevenLabs => "https://api.elevenlabs.io",
            TtsVendorKind::OpenAiSpeech => "https://api.openai.com/v1",
        }
    }

    /// The hosts this vendor answers on.
    pub fn allowed_hosts(&self) -> &'static [&'static str] {
        match self {
            TtsVendorKind::ElevenLabs => &["api.elevenlabs.io"],
            TtsVendorKind::OpenAiSpeech => &["api.openai.com"],
        }
    }

    /// The path of one speech call below the base URL.
    pub fn path(&self, voice: &str) -> String {
        match self {
            TtsVendorKind::ElevenLabs => format!("v1/text-to-speech/{voice}"),
            TtsVendorKind::OpenAiSpeech => "audio/speech".to_string(),
        }
    }

    /// The default model of the vendor.
    pub fn default_model(&self) -> &'static str {
        match self {
            TtsVendorKind::ElevenLabs => "eleven_multilingual_v2",
            TtsVendorKind::OpenAiSpeech => "tts-1",
        }
    }
}

/// Configuration of the speech renderer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TtsConfig {
    pub vendor: TtsVendor,
    pub voice: String,
    pub rate_limit_per_minute: u32,
}

impl Default for TtsConfig {
    fn default() -> Self {
        Self {
            vendor: TtsVendor::System,
            voice: "default".to_string(),
            rate_limit_per_minute: 30,
        }
    }
}

/// The result of one spoken phrase.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TtsOutcome {
    pub vendor: TtsVendor,
    pub voice: String,
    pub audio_bytes: usize,
}

/// One rendered phrase with its audio.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TtsAudio {
    pub outcome: TtsOutcome,
    pub bytes: Vec<u8>,
}

/// The speech client used by the host.
pub trait TtsClient: Send + Sync {
    /// Renders speech for a phrase.
    fn speak(&self, text: &str) -> Result<TtsOutcome, TtsError>;
    /// The voice currently selected.
    fn voice(&self) -> String;
}

/// The friendly voice names of one install and the vendor ids behind them.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TtsVoiceMap {
    pub default_voice: String,
    pub aliases: BTreeMap<String, String>,
}

impl TtsVoiceMap {
    /// Builds a map with one default voice.
    pub fn new(default_voice: impl Into<String>) -> Self {
        Self {
            default_voice: default_voice.into(),
            aliases: BTreeMap::new(),
        }
    }

    /// Adds one alias.
    pub fn with_alias(mut self, alias: impl Into<String>, voice: impl Into<String>) -> Self {
        self.aliases.insert(alias.into(), voice.into());
        self
    }

    /// The vendor voice id of an alias; unknown aliases pass through unchanged.
    pub fn resolve(&self, alias: Option<&str>) -> String {
        match alias {
            Some(alias) => self
                .aliases
                .get(alias)
                .cloned()
                .unwrap_or_else(|| alias.to_string()),
            None => self
                .aliases
                .get(&self.default_voice)
                .cloned()
                .unwrap_or_else(|| self.default_voice.clone()),
        }
    }
}

/// The managed gateway: our server holds the vendor key and counts characters.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GatewayTtsConfig {
    pub base_url: String,
    pub session_secret_key: String,
}

impl GatewayTtsConfig {
    /// Builds a gateway config with the default session secret key.
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            session_secret_key: super::server::ServerClient::session_key(),
        }
    }
}

/// A vendor the user keys; the call goes straight to the vendor.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VendorTtsConfig {
    pub vendor: TtsVendorKind,
    pub base_url: String,
    pub account: String,
    pub secret_key: String,
    pub model: String,
}

impl VendorTtsConfig {
    /// Builds a vendor config with the vendor defaults.
    pub fn new(vendor: TtsVendorKind, account: impl Into<String>) -> Self {
        let account = account.into();
        Self {
            vendor,
            base_url: vendor.default_base_url().to_string(),
            secret_key: secret_key(
                "goofs/byok",
                &format!("{}/{}", vendor.name(), account),
                "key",
            ),
            model: vendor.default_model().to_string(),
            account,
        }
    }

    /// Overrides the base URL; the host still has to allow it.
    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }
}

/// Where one service renders speech.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum TtsBackend {
    Gateway(GatewayTtsConfig),
    Vendor(VendorTtsConfig),
    /// Deterministic audio for test mode and previews.
    Fake,
}

/// The speech service behind the host binding.
pub struct TtsService {
    config: TtsConfig,
    backend: TtsBackend,
    voices: TtsVoiceMap,
    secrets: Option<Arc<dyn SecretStore>>,
    usage: Option<Arc<UsageLedger>>,
    http: reqwest::Client,
    limiter: crate::integrations::support::RateLimiter,
    allow_loopback: bool,
}

impl std::fmt::Debug for TtsService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TtsService")
            .field("config", &self.config)
            .field("backend", &self.backend)
            .field("voices", &self.voices)
            .finish()
    }
}

impl TtsService {
    /// Builds a service that renders through the managed gateway.
    pub fn gateway(
        config: TtsConfig,
        gateway: GatewayTtsConfig,
        secrets: Arc<dyn SecretStore>,
        usage: Option<Arc<UsageLedger>>,
    ) -> Result<Self, TtsError> {
        Self::build(config, TtsBackend::Gateway(gateway), Some(secrets), usage)
    }

    /// Builds a service that renders through a vendor the user keys.
    pub fn vendor(
        config: TtsConfig,
        vendor: VendorTtsConfig,
        secrets: Arc<dyn SecretStore>,
        usage: Option<Arc<UsageLedger>>,
    ) -> Result<Self, TtsError> {
        Self::build(config, TtsBackend::Vendor(vendor), Some(secrets), usage)
    }

    /// Builds the deterministic service used by test mode.
    pub fn fake(config: TtsConfig) -> Result<Self, TtsError> {
        Self::build(config, TtsBackend::Fake, None, None)
    }

    fn build(
        config: TtsConfig,
        backend: TtsBackend,
        secrets: Option<Arc<dyn SecretStore>>,
        usage: Option<Arc<UsageLedger>>,
    ) -> Result<Self, TtsError> {
        let http = http_client(Duration::from_secs(60)).map_err(TtsError::Transport)?;
        let limiter =
            crate::integrations::support::RateLimiter::per_minute(config.rate_limit_per_minute);
        let voices = TtsVoiceMap::new(config.voice.clone());
        Ok(Self {
            config,
            backend,
            voices,
            secrets,
            usage,
            http,
            limiter,
            allow_loopback: false,
        })
    }

    /// Replaces the voice alias map.
    pub fn with_voices(mut self, voices: TtsVoiceMap) -> Self {
        self.voices = voices;
        self
    }

    /// Allows a loopback base URL; only a test mode build passes this.
    pub fn allow_loopback(mut self, allow: bool) -> Self {
        self.allow_loopback = allow;
        self
    }

    /// The configuration of this service.
    pub fn config(&self) -> &TtsConfig {
        &self.config
    }

    /// The vendor voice id an alias resolves to.
    pub fn resolve_voice(&self, alias: Option<&str>) -> String {
        self.voices.resolve(alias)
    }

    /// Renders one phrase and returns the audio.
    pub fn speak_bytes(&self, text: &str, alias: Option<&str>) -> Result<TtsAudio, TtsError> {
        if text.trim().is_empty() {
            return Err(TtsError::Vendor("the phrase is empty".to_string()));
        }
        if !self.limiter.try_acquire() {
            return Err(TtsError::RateLimited);
        }
        let voice = self.resolve_voice(alias);
        let chars = count_chars(text);
        let (vendor, account) = self.usage_names();
        let reservation = match &self.usage {
            Some(ledger) => Some(
                ledger
                    .reserve(
                        &vendor,
                        &account,
                        "tts.speak",
                        UsageEstimate {
                            input_units: chars,
                            output_units: 0,
                        },
                        0,
                        &uuid::Uuid::new_v4().to_string(),
                    )
                    .map_err(|error| match error {
                        UsageError::BudgetExceeded => TtsError::BudgetExceeded,
                        other => TtsError::Transport(other.to_string()),
                    })?,
            ),
            None => None,
        };

        let rendered = self.render(text, &voice);
        match rendered {
            Ok(bytes) => {
                if let Some(reservation) = reservation.as_ref()
                    && let Some(ledger) = self.usage.as_ref()
                    && let Err(error) = ledger.settle_and_refund(reservation, chars as f64)
                {
                    tracing::warn!(%error, "settling speech usage failed");
                }
                Ok(TtsAudio {
                    outcome: TtsOutcome {
                        vendor: self.config.vendor,
                        voice,
                        audio_bytes: bytes.len(),
                    },
                    bytes,
                })
            }
            Err(error) => {
                if let Some(reservation) = reservation.as_ref()
                    && let Some(ledger) = self.usage.as_ref()
                    && let Err(release) = ledger.release(reservation)
                {
                    tracing::warn!(%release, "releasing a speech reservation failed");
                }
                Err(error)
            }
        }
    }

    fn usage_names(&self) -> (String, String) {
        match &self.backend {
            TtsBackend::Gateway(_) => ("managed".to_string(), "gateway".to_string()),
            TtsBackend::Vendor(vendor) => {
                (vendor.vendor.name().to_string(), vendor.account.clone())
            }
            TtsBackend::Fake => ("fake".to_string(), "local".to_string()),
        }
    }

    fn render(&self, text: &str, voice: &str) -> Result<Vec<u8>, TtsError> {
        match &self.backend {
            TtsBackend::Fake => Ok(fake_audio(text, voice)),
            TtsBackend::Gateway(gateway) => self.render_gateway(gateway, text, voice),
            TtsBackend::Vendor(vendor) => self.render_vendor(vendor, text, voice),
        }
    }

    fn secret(&self, key: &str) -> Result<String, TtsError> {
        let store = self
            .secrets
            .as_ref()
            .ok_or_else(|| TtsError::NotConfigured("no secret store is attached".to_string()))?;
        store
            .get(key)
            .map_err(|error| TtsError::NotConfigured(error.to_string()))?
            .ok_or_else(|| TtsError::NotConfigured(format!("no secret is stored under {key}")))
    }

    fn check_gateway_url(&self, base_url: &str) -> Result<(), TtsError> {
        let scheme = url_scheme(base_url)
            .ok_or_else(|| TtsError::NotConfigured("the gateway url is not a url".to_string()))?;
        if scheme == "https" {
            return Ok(());
        }
        if self.allow_loopback && is_loopback_url(base_url) {
            return Ok(());
        }
        Err(TtsError::NotConfigured(
            "the gateway url must be https".to_string(),
        ))
    }

    fn check_vendor_url(&self, base_url: &str, allowed: &[&str]) -> Result<(), TtsError> {
        let host = url_host(base_url)
            .ok_or_else(|| TtsError::NotConfigured("the base url is not a url".to_string()))?;
        if allowed.contains(&host.as_str()) {
            return Ok(());
        }
        if self.allow_loopback && is_loopback_url(base_url) {
            return Ok(());
        }
        Err(TtsError::NotConfigured(format!(
            "speech host {host} is not an allowed vendor"
        )))
    }

    fn render_gateway(
        &self,
        gateway: &GatewayTtsConfig,
        text: &str,
        voice: &str,
    ) -> Result<Vec<u8>, TtsError> {
        self.check_gateway_url(&gateway.base_url)?;
        let token = self.secret(&gateway.session_secret_key)?;
        let url = join_url(&gateway.base_url, "v1/gateway/tts/speak");
        let client = self.http.clone();
        let chunks = split_text(text, GATEWAY_TEXT_CHARS);
        let voice = voice.to_string();
        run_blocking(async move {
            let mut audio = Vec::new();
            for chunk in chunks {
                let payload = GatewayRequest {
                    request_id: uuid::Uuid::new_v4().to_string(),
                    idempotency_key: uuid::Uuid::new_v4().to_string(),
                    operation: GatewayOperation::TtsSpeak,
                    model: "tts".to_string(),
                    input: GatewayInput::TtsSpeak {
                        text: chunk,
                        voice: Some(voice.clone()),
                    },
                    max_tokens: None,
                };
                payload.validate().map_err(|error| {
                    TtsError::Vendor(format!("the gateway request is not valid: {error}"))
                })?;
                let response = client
                    .post(&url)
                    .bearer_auth(token.as_str())
                    .json(&payload)
                    .send()
                    .await
                    .map_err(|error| TtsError::Transport(error.to_string()))?;
                let status = response.status();
                let body: serde_json::Value = response.json().await.map_err(|error| {
                    TtsError::Transport(format!("the gateway answer is not json: {error}"))
                })?;
                if !status.is_success() {
                    return Err(gateway_status_error(status.as_u16(), &body));
                }
                if body.get("tag").is_some() {
                    return Err(gateway_error(&body));
                }
                let result: GatewayResult = serde_json::from_value(body).map_err(|error| {
                    TtsError::Vendor(format!("the gateway answer is not a result: {error}"))
                })?;
                let audio_url = match result.output {
                    goofs_protocol::GatewayOutput::TtsSpeak { audio_url, .. } => audio_url,
                    _ => {
                        return Err(TtsError::Vendor(
                            "the gateway answered another operation".to_string(),
                        ));
                    }
                };
                if let Some(audio_url) = audio_url {
                    audio.extend(fetch_audio(&client, &audio_url).await?);
                }
            }
            Ok(audio)
        })
        .map_err(TtsError::Transport)?
    }

    fn render_vendor(
        &self,
        vendor: &VendorTtsConfig,
        text: &str,
        voice: &str,
    ) -> Result<Vec<u8>, TtsError> {
        self.check_vendor_url(&vendor.base_url, vendor.vendor.allowed_hosts())?;
        let key = self.secret(&vendor.secret_key)?;
        let kind = vendor.vendor;
        let url = join_url(&vendor.base_url, &kind.path(voice));
        let client = self.http.clone();
        let model = vendor.model.clone();
        let voice = voice.to_string();
        let chunks = split_text(text, VENDOR_TEXT_CHARS);
        run_blocking(async move {
            let mut audio = Vec::new();
            for chunk in chunks {
                let mut call = match kind {
                    TtsVendorKind::ElevenLabs => client
                        .post(&url)
                        .header("xi-api-key", key.as_str())
                        .json(&serde_json::json!({
                            "text": chunk,
                            "model_id": model,
                        })),
                    TtsVendorKind::OpenAiSpeech => client
                        .post(&url)
                        .bearer_auth(key.as_str())
                        .json(&serde_json::json!({
                            "model": model,
                            "input": chunk,
                            "voice": voice,
                            "response_format": "mp3",
                        })),
                };
                call = call.header("accept", "audio/mpeg");
                let response = call
                    .send()
                    .await
                    .map_err(|error| TtsError::Transport(error.to_string()))?;
                let status = response.status();
                if !status.is_success() {
                    return Err(match status.as_u16() {
                        401 | 403 => {
                            TtsError::NotConfigured("the vendor rejected the key".to_string())
                        }
                        429 => TtsError::RateLimited,
                        other => TtsError::Vendor(format!("the vendor returned status {other}")),
                    });
                }
                let bytes = response
                    .bytes()
                    .await
                    .map_err(|error| TtsError::Transport(error.to_string()))?;
                audio.extend_from_slice(&bytes);
            }
            Ok(audio)
        })
        .map_err(TtsError::Transport)?
    }
}

impl TtsClient for TtsService {
    fn speak(&self, text: &str) -> Result<TtsOutcome, TtsError> {
        self.speak_bytes(text, None).map(|audio| audio.outcome)
    }

    fn voice(&self) -> String {
        self.resolve_voice(None)
    }
}

/// A deterministic client for test mode and previews.
#[derive(Debug, Clone)]
pub struct FakeTtsClient {
    config: TtsConfig,
}

impl FakeTtsClient {
    /// Creates a client with one voice.
    pub fn new(config: TtsConfig) -> Self {
        Self { config }
    }

    /// Renders deterministic audio bytes.
    pub fn speak_bytes(&self, text: &str, alias: Option<&str>) -> Result<TtsAudio, TtsError> {
        if text.trim().is_empty() {
            return Err(TtsError::Vendor("the phrase is empty".to_string()));
        }
        let voice = alias.unwrap_or(&self.config.voice).to_string();
        let bytes = fake_audio(text, &voice);
        Ok(TtsAudio {
            outcome: TtsOutcome {
                vendor: self.config.vendor,
                voice,
                audio_bytes: bytes.len(),
            },
            bytes,
        })
    }
}

impl TtsClient for FakeTtsClient {
    fn speak(&self, text: &str) -> Result<TtsOutcome, TtsError> {
        self.speak_bytes(text, None).map(|audio| audio.outcome)
    }

    fn voice(&self) -> String {
        self.config.voice.clone()
    }
}

/// One finished phrase of the queue.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TtsPlayback {
    pub ticket: u64,
    pub voice: String,
    pub chars: u64,
    pub audio_bytes: usize,
    pub error: Option<String>,
}

/// The hook the host calls when a phrase finished playing.
pub type TtsCompleteHook = Arc<dyn Fn(&TtsPlayback) + Send + Sync>;

struct TtsPhrase {
    ticket: u64,
    text: String,
    voice: Option<String>,
}

/// A queue that speaks phrases in order and reports every finished phrase.
pub struct TtsQueue {
    service: Arc<TtsService>,
    sender: Mutex<Option<std::sync::mpsc::Sender<TtsPhrase>>>,
    worker: Mutex<Option<std::thread::JoinHandle<()>>>,
    pending: Arc<AtomicUsize>,
    tickets: AtomicU64,
}

impl std::fmt::Debug for TtsQueue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TtsQueue")
            .field("pending", &self.pending())
            .finish()
    }
}

impl TtsQueue {
    /// Starts a worker that speaks queued phrases in order.
    pub fn new(service: Arc<TtsService>, hook: Option<TtsCompleteHook>) -> Self {
        let (sender, receiver) = std::sync::mpsc::channel::<TtsPhrase>();
        let pending = Arc::new(AtomicUsize::new(0));
        let worker_pending = pending.clone();
        let worker_service = service.clone();
        let worker_hook = hook.clone();
        let worker = std::thread::Builder::new()
            .name("goofs-tts-queue".to_string())
            .spawn(move || {
                for phrase in receiver {
                    let chars = count_chars(&phrase.text);
                    let result = worker_service.speak_bytes(&phrase.text, phrase.voice.as_deref());
                    let playback = match result {
                        Ok(audio) => TtsPlayback {
                            ticket: phrase.ticket,
                            voice: audio.outcome.voice,
                            chars,
                            audio_bytes: audio.bytes.len(),
                            error: None,
                        },
                        Err(error) => TtsPlayback {
                            ticket: phrase.ticket,
                            voice: phrase.voice.unwrap_or_default(),
                            chars,
                            audio_bytes: 0,
                            error: Some(error.to_string()),
                        },
                    };
                    if let Some(hook) = &worker_hook {
                        hook(&playback);
                    }
                    worker_pending.fetch_sub(1, Ordering::SeqCst);
                }
            })
            .ok();
        Self {
            service,
            sender: Mutex::new(Some(sender)),
            worker: Mutex::new(worker),
            pending,
            tickets: AtomicU64::new(1),
        }
    }

    /// The service behind the queue.
    pub fn service(&self) -> &Arc<TtsService> {
        &self.service
    }

    /// Queues one phrase and returns its ticket.
    pub fn enqueue(&self, text: impl Into<String>, voice: Option<String>) -> Result<u64, TtsError> {
        let text = text.into();
        if text.trim().is_empty() {
            return Err(TtsError::Vendor("the phrase is empty".to_string()));
        }
        if self.pending.load(Ordering::SeqCst) >= QUEUE_CAPACITY {
            return Err(TtsError::QueueFull);
        }
        let ticket = self.tickets.fetch_add(1, Ordering::SeqCst);
        let guard = self
            .sender
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let sender = guard
            .as_ref()
            .ok_or_else(|| TtsError::Vendor("the queue is closed".to_string()))?;
        self.pending.fetch_add(1, Ordering::SeqCst);
        if sender
            .send(TtsPhrase {
                ticket,
                text,
                voice,
            })
            .is_err()
        {
            self.pending.fetch_sub(1, Ordering::SeqCst);
            return Err(TtsError::Vendor("the queue is closed".to_string()));
        }
        Ok(ticket)
    }

    /// Phrases waiting or speaking.
    pub fn pending(&self) -> usize {
        self.pending.load(Ordering::SeqCst)
    }

    /// Waits until the queue drained or the timeout passed.
    pub fn wait_idle(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while self.pending() > 0 {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        true
    }

    /// Stops the worker after the phrases already queued.
    pub fn shutdown(&self) {
        let sender = self
            .sender
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        drop(sender);
        let worker = self
            .worker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(worker) = worker {
            let _ = worker.join();
        }
    }
}

impl Drop for TtsQueue {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Splits a text into chunks of at most `limit` characters.
fn split_text(text: &str, limit: usize) -> Vec<String> {
    if text.chars().count() <= limit {
        return vec![text.to_string()];
    }
    let mut chunks = Vec::new();
    let mut current = String::new();
    for character in text.chars() {
        if current.chars().count() >= limit {
            chunks.push(std::mem::take(&mut current));
        }
        current.push(character);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Deterministic audio bytes: a short header plus the digest of the phrase and the voice.
fn fake_audio(text: &str, voice: &str) -> Vec<u8> {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hasher.update(b"|");
    hasher.update(voice.as_bytes());
    let digest = hasher.finalize();
    let mut bytes = b"GOOFS-FAKE-AUDIO".to_vec();
    bytes.extend_from_slice(&digest);
    bytes
}

/// Reads the audio behind a gateway audio url; only https and loopback are fetched.
async fn fetch_audio(client: &reqwest::Client, audio_url: &str) -> Result<Vec<u8>, TtsError> {
    let scheme = url_scheme(audio_url)
        .ok_or_else(|| TtsError::Vendor("the audio url is not a url".to_string()))?;
    if scheme != "https" && !is_loopback_url(audio_url) {
        return Err(TtsError::Vendor(
            "the audio url is neither https nor local".to_string(),
        ));
    }
    let response = client
        .get(audio_url)
        .send()
        .await
        .map_err(|error| TtsError::Transport(error.to_string()))?;
    if !response.status().is_success() {
        return Err(TtsError::Vendor(format!(
            "the audio url returned status {}",
            response.status().as_u16()
        )));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| TtsError::Transport(error.to_string()))?;
    Ok(bytes.to_vec())
}

/// Maps a gateway status to a speech error without echoing the payload.
fn gateway_status_error(status: u16, body: &serde_json::Value) -> TtsError {
    if body.get("tag").is_some() {
        return gateway_error(body);
    }
    match status {
        401 | 403 => TtsError::NotConfigured("the gateway rejected the session".to_string()),
        402 | 429 => TtsError::BudgetExceeded,
        _ => TtsError::Vendor(format!("the gateway returned status {status}")),
    }
}

/// Maps a gateway error body to a speech error.
fn gateway_error(body: &serde_json::Value) -> TtsError {
    match serde_json::from_value::<GatewayErrorDto>(body.clone()) {
        Ok(error) => match error.tag {
            GatewayErrorTag::Unauthorized => {
                TtsError::NotConfigured("the gateway rejected the session".to_string())
            }
            GatewayErrorTag::QuotaExceeded => TtsError::BudgetExceeded,
            GatewayErrorTag::RateLimited => TtsError::RateLimited,
            other => TtsError::Vendor(format!(
                "the gateway failed ({other:?}): {}",
                clip(&error.message, ERROR_CHARS)
            )),
        },
        Err(_) => TtsError::Vendor("the gateway returned an unknown error".to_string()),
    }
}
