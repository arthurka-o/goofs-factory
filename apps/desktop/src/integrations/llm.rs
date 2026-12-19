//! Model access: the managed gateway or a key the user owns.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use goofs_protocol::{
    GatewayError as GatewayErrorDto, GatewayErrorTag, GatewayFinishReason, GatewayInput,
    GatewayMessage, GatewayMessageRole, GatewayOperation, GatewayRequest, GatewayResult,
    GatewayTool,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::integrations::keychain::{SecretStore, secret_key};
use crate::integrations::support::{
    clip, http_client, is_loopback_url, join_url, run_blocking, url_host, url_scheme,
};
use crate::integrations::usage::{UsageError, UsageEstimate, UsageLedger, estimate_tokens};

/// Chunk size used when a message exceeds the gateway contract bound.
const GATEWAY_MESSAGE_CHARS: usize = 64_000;
/// Longest error text copied out of a gateway answer.
const ERROR_CHARS: usize = 200;

/// Failures of the model integration.
#[derive(Debug, Error)]
pub enum LlmError {
    #[error("no model provider is configured")]
    NoProvider,
    #[error("model provider is not configured: {0}")]
    NotConfigured(String),
    #[error("model call was denied by the capability gate")]
    Denied,
    #[error("model provider rejected the credential")]
    Unauthorized,
    #[error("model vendor failed: {0}")]
    Vendor(String),
    #[error("model vendor failed (retryable): {0}")]
    Retryable(String),
    #[error("model budget exhausted")]
    BudgetExceeded,
    #[error("model call limit for this run is reached")]
    RunLimitReached,
    #[error("model request is not usable: {0}")]
    Invalid(String),
    #[error("model transport error: {0}")]
    Transport(String),
}

impl LlmError {
    /// Whether another attempt can plausibly succeed.
    pub fn retryable(&self) -> bool {
        match self {
            Self::Retryable(_) => true,
            Self::Transport(message) => !is_certificate_failure(message),
            _ => false,
        }
    }
}

/// Whether a transport failure is permanent certificate validation.
pub fn is_certificate_failure(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    [
        "certificate",
        "self signed",
        "self-signed",
        "unknown ca",
        "cert_has_expired",
        "cert_not_yet_valid",
        "hostname mismatch",
        "hostname_mismatch",
        "unable to verify",
        "unable to get issuer",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

/// Where the model call goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LlmProvider {
    /// The desktop app session and the managed gateway.
    Managed,
    /// A key the user stored themselves.
    Byok,
}

/// The vendors a BYOK key may talk to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LlmVendor {
    OpenAi,
    Anthropic,
    OpenRouter,
    MiniMax,
}

/// The default model of a vendor name, used when the user stores none.
pub fn default_model_for(vendor: &str) -> &'static str {
    match vendor.trim().to_ascii_lowercase().as_str() {
        "anthropic" => "claude-3-5-haiku-latest",
        "openrouter" => "openai/gpt-4o-mini",
        "minimax" => "DeepSeek-Flash",
        _ => "gpt-4o-mini",
    }
}

impl LlmVendor {
    /// The vendor name used in usage entries and secret keys.
    pub fn name(&self) -> &'static str {
        match self {
            LlmVendor::OpenAi => "openai",
            LlmVendor::Anthropic => "anthropic",
            LlmVendor::OpenRouter => "openrouter",
            LlmVendor::MiniMax => "minimax",
        }
    }

    /// The model used when the user configures none.
    pub fn default_model(&self) -> &'static str {
        default_model_for(self.name())
    }

    /// The vendor base URL used when the user configures none.
    pub fn default_base_url(&self) -> &'static str {
        match self {
            LlmVendor::OpenAi => "https://api.openai.com/v1",
            LlmVendor::Anthropic => "https://api.anthropic.com/v1",
            LlmVendor::OpenRouter => "https://openrouter.ai/api/v1",
            LlmVendor::MiniMax => "https://api.minimax.io/v1",
        }
    }

    /// The path of the completion call below the base URL.
    pub fn path(&self) -> &'static str {
        match self {
            LlmVendor::Anthropic => "messages",
            _ => "chat/completions",
        }
    }

    /// The hosts this vendor answers on.
    pub fn allowed_hosts(&self) -> &'static [&'static str] {
        match self {
            LlmVendor::OpenAi => &["api.openai.com"],
            LlmVendor::Anthropic => &["api.anthropic.com"],
            LlmVendor::OpenRouter => &["openrouter.ai"],
            LlmVendor::MiniMax => &["api.minimax.io", "api-us.minimax.io"],
        }
    }
}

/// Configuration of the model client.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmConfig {
    pub provider: LlmProvider,
    pub model: String,
    pub max_output_tokens: u32,
    pub max_calls_per_run: u32,
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            provider: LlmProvider::Managed,
            model: "default".to_string(),
            max_output_tokens: 4096,
            max_calls_per_run: 64,
        }
    }
}

/// One structured tool the model may call.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LlmTool {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub parameters: serde_json::Value,
}

/// One structured tool call returned by the model.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LlmToolCall {
    pub name: String,
    #[serde(default)]
    pub arguments: serde_json::Value,
}

/// One completion request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmRequest {
    pub prompt: String,
    pub system: Option<String>,
    pub max_output_tokens: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<LlmTool>,
}

impl LlmRequest {
    /// Builds a request with the configured output limit.
    pub fn new(prompt: impl Into<String>) -> Self {
        Self {
            prompt: prompt.into(),
            system: None,
            max_output_tokens: 4096,
            tools: Vec::new(),
        }
    }

    /// Builds a request with a system prompt.
    pub fn with_system(prompt: impl Into<String>, system: impl Into<String>) -> Self {
        Self {
            prompt: prompt.into(),
            system: Some(system.into()),
            max_output_tokens: 4096,
            tools: Vec::new(),
        }
    }

    /// The local estimate of the input units.
    pub fn estimate(&self) -> UsageEstimate {
        UsageEstimate::from_request(&self.prompt, self.system.as_deref())
    }
}

/// One completion result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmResponse {
    pub model: String,
    pub text: String,
    pub usage: UsageEstimate,
    #[serde(default)]
    pub finish_reason: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<LlmToolCall>,
}

/// The model client used by the host.
pub trait LlmClient: Send + Sync {
    /// Runs a completion.
    fn complete(&self, request: &LlmRequest) -> Result<LlmResponse, LlmError>;
    /// The model this client talks to.
    fn model(&self) -> &str;
}

/// The author of one conversation message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum LlmRole {
    System,
    User,
    Assistant,
}

impl LlmRole {
    /// The wire name of the role.
    pub fn as_str(&self) -> &'static str {
        match self {
            LlmRole::System => "system",
            LlmRole::User => "user",
            LlmRole::Assistant => "assistant",
        }
    }

    /// The gateway contract role of this message.
    pub fn gateway_role(&self) -> GatewayMessageRole {
        match self {
            LlmRole::System => GatewayMessageRole::System,
            LlmRole::User => GatewayMessageRole::User,
            LlmRole::Assistant => GatewayMessageRole::Assistant,
        }
    }
}

/// One message of a conversation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LlmMessage {
    pub role: LlmRole,
    pub content: String,
}

impl LlmMessage {
    /// Builds one message.
    pub fn new(role: LlmRole, content: impl Into<String>) -> Self {
        Self {
            role,
            content: content.into(),
        }
    }
}

/// A persona, a history and a prompt; the helpers turn it into one request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmConversation {
    pub persona: Option<String>,
    pub system: Option<String>,
    pub history: Vec<LlmMessage>,
    pub prompt: String,
    pub json_schema: Option<String>,
    pub max_output_tokens: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<LlmTool>,
}

impl LlmConversation {
    /// Starts a conversation with one prompt.
    pub fn new(prompt: impl Into<String>) -> Self {
        Self {
            persona: None,
            system: None,
            history: Vec::new(),
            prompt: prompt.into(),
            json_schema: None,
            max_output_tokens: 4096,
            tools: Vec::new(),
        }
    }

    /// Adds the persona the model plays.
    pub fn with_persona(mut self, persona: impl Into<String>) -> Self {
        self.persona = Some(persona.into());
        self
    }

    /// Adds system instructions.
    pub fn with_system(mut self, system: impl Into<String>) -> Self {
        self.system = Some(system.into());
        self
    }

    /// Adds earlier turns.
    pub fn with_history(mut self, history: Vec<LlmMessage>) -> Self {
        self.history = history;
        self
    }

    /// Asks for JSON that matches a schema.
    pub fn with_json_schema(mut self, schema: impl Into<String>) -> Self {
        self.json_schema = Some(schema.into());
        self
    }

    /// Sets the output limit.
    pub fn with_max_output_tokens(mut self, max_output_tokens: u32) -> Self {
        self.max_output_tokens = max_output_tokens.max(1);
        self
    }

    /// Adds the structured tools the model may call.
    pub fn with_tools(mut self, tools: Vec<LlmTool>) -> Self {
        self.tools = tools;
        self
    }

    /// The system text: instructions, persona and the structured output rule.
    pub fn system_prompt(&self) -> Option<String> {
        let mut parts: Vec<String> = Vec::new();
        if let Some(system) = &self.system {
            parts.push(system.clone());
        }
        if let Some(persona) = &self.persona {
            parts.push(format!("You are {persona}."));
        }
        if let Some(schema) = &self.json_schema {
            parts.push(format!(
                "Answer with one JSON value and nothing else. It must match this schema: {schema}"
            ));
        }
        if parts.is_empty() {
            None
        } else {
            Some(parts.join("\n\n"))
        }
    }

    /// Every message of the conversation in order.
    pub fn messages(&self) -> Vec<LlmMessage> {
        let mut messages = Vec::new();
        if let Some(system) = self.system_prompt() {
            messages.push(LlmMessage::new(LlmRole::System, system));
        }
        messages.extend(self.history.iter().cloned());
        messages.push(LlmMessage::new(LlmRole::User, self.prompt.clone()));
        messages
    }

    /// The flat request the client trait takes.
    pub fn to_request(&self) -> LlmRequest {
        LlmRequest {
            prompt: self.prompt.clone(),
            system: self.system_prompt(),
            max_output_tokens: self.max_output_tokens,
            tools: self.tools.clone(),
        }
    }
}

/// The managed gateway: our server holds the vendor key and meters the call.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManagedLlmConfig {
    pub base_url: String,
    pub session_secret_key: String,
}

impl ManagedLlmConfig {
    /// Builds a gateway config with the default session secret key.
    pub fn new(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            session_secret_key: secret_key("goofs/account", "session", "token"),
        }
    }
}

/// A key the user stored; the call goes straight to the vendor.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ByokLlmConfig {
    pub vendor: LlmVendor,
    pub base_url: String,
    pub account: String,
    pub secret_key: String,
}

impl ByokLlmConfig {
    /// Builds a BYOK config with the vendor default base URL and key name.
    pub fn new(vendor: LlmVendor, account: impl Into<String>) -> Self {
        let account = account.into();
        Self {
            vendor,
            base_url: vendor.default_base_url().to_string(),
            secret_key: secret_key(
                "goofs/byok",
                &format!("{}/{}", vendor.name(), account),
                "key",
            ),
            account,
        }
    }

    /// Overrides the base URL; the host still has to allow it.
    pub fn with_base_url(mut self, base_url: impl Into<String>) -> Self {
        self.base_url = base_url.into();
        self
    }
}

/// Where one service sends its calls.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum LlmBackend {
    Managed(ManagedLlmConfig),
    Byok(ByokLlmConfig),
    /// Deterministic answers for test mode and previews.
    Fake,
}

/// The model service: managed gateway, BYOK vendor or the deterministic fake.
pub struct LlmService {
    config: LlmConfig,
    backend: LlmBackend,
    secrets: Option<Arc<dyn SecretStore>>,
    usage: Option<Arc<UsageLedger>>,
    http: reqwest::Client,
    calls: Arc<Mutex<u32>>,
    allow_loopback: bool,
}

impl std::fmt::Debug for LlmService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LlmService")
            .field("config", &self.config)
            .field("backend", &self.backend)
            .field("allow_loopback", &self.allow_loopback)
            .finish()
    }
}

impl LlmService {
    /// Builds a managed service; the session token is read from the secret store per call.
    pub fn managed(
        config: LlmConfig,
        managed: ManagedLlmConfig,
        secrets: Arc<dyn SecretStore>,
        usage: Option<Arc<UsageLedger>>,
    ) -> Result<Self, LlmError> {
        Self::build(config, LlmBackend::Managed(managed), Some(secrets), usage)
    }

    /// Builds a BYOK service; the key stays in the secret store and never reaches our server.
    pub fn byok(
        config: LlmConfig,
        byok: ByokLlmConfig,
        secrets: Arc<dyn SecretStore>,
        usage: Option<Arc<UsageLedger>>,
    ) -> Result<Self, LlmError> {
        Self::build(config, LlmBackend::Byok(byok), Some(secrets), usage)
    }

    /// Builds the deterministic service used by test mode.
    pub fn fake(config: LlmConfig) -> Result<Self, LlmError> {
        Self::build(config, LlmBackend::Fake, None, None)
    }

    fn build(
        config: LlmConfig,
        backend: LlmBackend,
        secrets: Option<Arc<dyn SecretStore>>,
        usage: Option<Arc<UsageLedger>>,
    ) -> Result<Self, LlmError> {
        let http = http_client(Duration::from_secs(300)).map_err(LlmError::Transport)?;
        Ok(Self {
            config,
            backend,
            secrets,
            usage,
            http,
            calls: Arc::new(Mutex::new(0)),
            allow_loopback: false,
        })
    }

    /// Allows a loopback base URL; only a test mode build passes this.
    pub fn allow_loopback(mut self, allow: bool) -> Self {
        self.allow_loopback = allow;
        self
    }

    /// The configuration of this service.
    pub fn config(&self) -> &LlmConfig {
        &self.config
    }

    /// The backend of this service.
    pub fn backend(&self) -> &LlmBackend {
        &self.backend
    }

    /// Starts a new run; the call counter goes back to zero.
    pub fn begin_run(&self) {
        *self.lock() = 0;
        if let Some(usage) = &self.usage {
            usage.begin_run();
        }
    }

    /// Calls made in the current run.
    pub fn calls_this_run(&self) -> u32 {
        *self.lock()
    }

    /// Runs one conversation.
    pub fn complete_conversation(
        &self,
        conversation: &LlmConversation,
    ) -> Result<LlmResponse, LlmError> {
        let request = conversation.to_request();
        let mut response = self.complete_messages(&request, &conversation.messages())?;
        if conversation.json_schema.is_some() {
            let value = extract_json(&response.text)?.to_string();
            response.text = value;
        }
        Ok(response)
    }

    /// Runs one conversation and parses a structured answer.
    pub fn complete_structured<T: DeserializeOwned>(
        &self,
        conversation: &LlmConversation,
    ) -> Result<T, LlmError> {
        let response = self.complete_conversation(conversation)?;
        serde_json::from_str(&response.text).map_err(|error| {
            LlmError::Invalid(format!(
                "the model answer is not the requested json: {error}"
            ))
        })
    }

    fn complete_messages(
        &self,
        request: &LlmRequest,
        messages: &[LlmMessage],
    ) -> Result<LlmResponse, LlmError> {
        self.count_call()?;
        let (vendor, account) = self.usage_names();
        let idempotency_key = uuid::Uuid::new_v4().to_string();
        let reservation = match &self.usage {
            Some(ledger) => Some(
                ledger
                    .reserve(
                        &vendor,
                        &account,
                        "llm.complete",
                        request.estimate(),
                        request.max_output_tokens,
                        &idempotency_key,
                    )
                    .map_err(|error| match error {
                        UsageError::BudgetExceeded => LlmError::BudgetExceeded,
                        other => LlmError::Transport(other.to_string()),
                    })?,
            ),
            None => None,
        };

        match self.dispatch(request, messages) {
            Ok(response) => {
                if let Some(reservation) = reservation.as_ref()
                    && let Some(ledger) = self.usage.as_ref()
                    && let Err(error) =
                        ledger.settle_and_refund(reservation, response.usage.total_units())
                {
                    tracing::warn!(%error, "settling model usage failed");
                }
                Ok(response)
            }
            Err(error) => {
                if let Some(reservation) = reservation.as_ref()
                    && let Some(ledger) = self.usage.as_ref()
                    && let Err(release) = ledger.release(reservation)
                {
                    tracing::warn!(%release, "releasing a model reservation failed");
                }
                Err(error)
            }
        }
    }

    fn dispatch(
        &self,
        request: &LlmRequest,
        messages: &[LlmMessage],
    ) -> Result<LlmResponse, LlmError> {
        match &self.backend {
            LlmBackend::Fake => Ok(fake_response(&self.config.model, request, messages)),
            LlmBackend::Managed(managed) => self.call_gateway(managed, request, messages),
            LlmBackend::Byok(byok) => self.call_vendor(byok, request, messages),
        }
    }

    fn count_call(&self) -> Result<(), LlmError> {
        let mut calls = self.lock();
        if *calls >= self.config.max_calls_per_run {
            return Err(LlmError::RunLimitReached);
        }
        *calls += 1;
        Ok(())
    }

    fn usage_names(&self) -> (String, String) {
        match &self.backend {
            LlmBackend::Managed(_) => ("managed".to_string(), "gateway".to_string()),
            LlmBackend::Byok(byok) => (byok.vendor.name().to_string(), byok.account.clone()),
            LlmBackend::Fake => ("fake".to_string(), "local".to_string()),
        }
    }

    fn secret(&self, key: &str) -> Result<String, LlmError> {
        let store = self
            .secrets
            .as_ref()
            .ok_or_else(|| LlmError::NotConfigured("no secret store is attached".to_string()))?;
        store
            .get(key)
            .map_err(|error| LlmError::NotConfigured(error.to_string()))?
            .ok_or_else(|| LlmError::NotConfigured(format!("no secret is stored under {key}")))
    }

    fn check_vendor_url(&self, base_url: &str, allowed: &[&str]) -> Result<(), LlmError> {
        let host = url_host(base_url)
            .ok_or_else(|| LlmError::NotConfigured("the base url is not a url".to_string()))?;
        if allowed.contains(&host.as_str()) {
            return Ok(());
        }
        if self.allow_loopback && is_loopback_url(base_url) {
            return Ok(());
        }
        Err(LlmError::NotConfigured(format!(
            "model host {host} is not an allowed vendor"
        )))
    }

    fn check_gateway_url(&self, base_url: &str) -> Result<(), LlmError> {
        let scheme = url_scheme(base_url)
            .ok_or_else(|| LlmError::NotConfigured("the gateway url is not a url".to_string()))?;
        if scheme == "https" {
            return Ok(());
        }
        if self.allow_loopback && is_loopback_url(base_url) {
            return Ok(());
        }
        Err(LlmError::NotConfigured(
            "the gateway url must be https".to_string(),
        ))
    }

    fn call_gateway(
        &self,
        managed: &ManagedLlmConfig,
        request: &LlmRequest,
        messages: &[LlmMessage],
    ) -> Result<LlmResponse, LlmError> {
        self.check_gateway_url(&managed.base_url)?;
        let token = self.secret(&managed.session_secret_key)?;
        let payload = gateway_request(&self.config.model, request, messages)?;
        let url = join_url(&managed.base_url, "v1/gateway/llm/complete");
        let client = self.http.clone();
        let model = self.config.model.clone();
        let estimated = request.estimate();
        run_blocking(async move {
            let response = client
                .post(&url)
                .bearer_auth(token.as_str())
                .json(&payload)
                .send()
                .await
                .map_err(|error| LlmError::Transport(transport_message(&error)))?;
            let status = response.status();
            let body: serde_json::Value = response.json().await.map_err(|error| {
                LlmError::Transport(format!("the gateway answer is not json: {error}"))
            })?;
            if !status.is_success() {
                return Err(gateway_status_error(status.as_u16(), &body));
            }
            if body.get("tag").is_some() {
                return Err(gateway_error(&body));
            }
            let result: GatewayResult = serde_json::from_value(body).map_err(|error| {
                LlmError::Vendor(format!("the gateway answer is not a result: {error}"))
            })?;
            let finish_reason = match result.finish_reason {
                GatewayFinishReason::Length => "length",
                GatewayFinishReason::Stop => "stop",
                GatewayFinishReason::Cancelled => "cancelled",
                GatewayFinishReason::Error => "error",
            };
            let (text, tool_calls) = match result.output {
                goofs_protocol::GatewayOutput::LlmComplete { text, tool_calls } => (
                    text,
                    tool_calls
                        .unwrap_or_default()
                        .into_iter()
                        .map(|call| LlmToolCall {
                            name: call.name,
                            arguments: call.arguments,
                        })
                        .collect::<Vec<_>>(),
                ),
                _ => {
                    return Err(LlmError::Vendor(
                        "the gateway answered another operation".to_string(),
                    ));
                }
            };
            let usage = match (result.usage.input_tokens, result.usage.output_tokens) {
                (Some(input), Some(output)) => UsageEstimate {
                    input_units: input.max(0) as u64,
                    output_units: output.max(0) as u64,
                },
                _ => UsageEstimate {
                    input_units: estimated.input_units,
                    output_units: estimate_tokens(&text),
                },
            };
            Ok(LlmResponse {
                model,
                text,
                usage,
                finish_reason: finish_reason.to_string(),
                tool_calls,
            })
        })
        .map_err(LlmError::Transport)?
    }

    fn call_vendor(
        &self,
        byok: &ByokLlmConfig,
        request: &LlmRequest,
        messages: &[LlmMessage],
    ) -> Result<LlmResponse, LlmError> {
        self.check_vendor_url(&byok.base_url, byok.vendor.allowed_hosts())?;
        let key = self.secret(&byok.secret_key)?;
        let url = join_url(&byok.base_url, byok.vendor.path());
        let vendor = byok.vendor;
        let body = vendor_body(vendor, &self.config.model, request, messages);
        let client = self.http.clone();
        let model = self.config.model.clone();
        let estimated = request.estimate();
        run_blocking(async move {
            let mut call = client.post(&url).json(&body);
            call = match vendor {
                LlmVendor::Anthropic => call
                    .header("x-api-key", key.as_str())
                    .header("anthropic-version", "2023-06-01"),
                _ => call.bearer_auth(key.as_str()),
            };
            let response = call
                .send()
                .await
                .map_err(|error| LlmError::Transport(transport_message(&error)))?;
            let status = response.status();
            if !status.is_success() {
                return Err(vendor_status_error(status.as_u16()));
            }
            let body: serde_json::Value = response.json().await.map_err(|error| {
                LlmError::Vendor(format!("the vendor answer is not json: {error}"))
            })?;
            let finish_reason = read_vendor_finish_reason(vendor, &body);
            let (text, usage) = read_vendor_answer(vendor, &body, estimated);
            let tool_calls = read_vendor_tool_calls(vendor, &body)?;
            let text = text.unwrap_or_default();
            if text.trim().is_empty() && tool_calls.is_empty() {
                return Err(LlmError::Vendor(
                    "the vendor answer carried no text or tool calls".to_string(),
                ));
            }
            Ok(LlmResponse {
                model,
                text,
                usage,
                finish_reason,
                tool_calls,
            })
        })
        .map_err(LlmError::Transport)?
    }

    fn lock(&self) -> MutexGuard<'_, u32> {
        self.calls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl LlmClient for LlmService {
    fn complete(&self, request: &LlmRequest) -> Result<LlmResponse, LlmError> {
        let mut messages = Vec::new();
        if let Some(system) = &request.system {
            messages.push(LlmMessage::new(LlmRole::System, system.clone()));
        }
        messages.push(LlmMessage::new(LlmRole::User, request.prompt.clone()));
        self.complete_messages(request, &messages)
    }

    fn model(&self) -> &str {
        &self.config.model
    }
}

/// A deterministic client for test mode and previews.
pub struct FakeLlmClient {
    model: String,
    responses: Mutex<VecDeque<String>>,
    calls: Mutex<u32>,
}

impl std::fmt::Debug for FakeLlmClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FakeLlmClient")
            .field("model", &self.model)
            .finish()
    }
}

impl FakeLlmClient {
    /// Creates a client that echoes the prompt deterministically.
    pub fn new(model: impl Into<String>) -> Self {
        Self {
            model: model.into(),
            responses: Mutex::new(VecDeque::new()),
            calls: Mutex::new(0),
        }
    }

    /// Creates a client that answers with the given texts in order.
    pub fn with_responses(model: impl Into<String>, responses: Vec<String>) -> Self {
        Self {
            model: model.into(),
            responses: Mutex::new(responses.into()),
            calls: Mutex::new(0),
        }
    }

    /// Calls made so far.
    pub fn calls(&self) -> u32 {
        *self
            .calls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Runs one conversation deterministically.
    pub fn complete_conversation(
        &self,
        conversation: &LlmConversation,
    ) -> Result<LlmResponse, LlmError> {
        let text = {
            let mut responses = self
                .responses
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            match responses.pop_front() {
                Some(text) => text,
                None => {
                    if conversation.json_schema.is_some() {
                        "{\"ok\":true}".to_string()
                    } else {
                        format!("fake:{}", clip(&conversation.prompt, 512))
                    }
                }
            }
        };
        *self
            .calls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) += 1;
        Ok(LlmResponse {
            model: self.model.clone(),
            usage: UsageEstimate {
                input_units: estimate_tokens(&conversation.prompt),
                output_units: estimate_tokens(&text),
            },
            text,
            finish_reason: "stop".to_string(),
            tool_calls: Vec::new(),
        })
    }
}

impl LlmClient for FakeLlmClient {
    fn complete(&self, request: &LlmRequest) -> Result<LlmResponse, LlmError> {
        let conversation = LlmConversation {
            persona: None,
            system: request.system.clone(),
            history: Vec::new(),
            prompt: request.prompt.clone(),
            json_schema: None,
            max_output_tokens: request.max_output_tokens,
            tools: request.tools.clone(),
        };
        self.complete_conversation(&conversation)
    }

    fn model(&self) -> &str {
        &self.model
    }
}

/// Builds the managed gateway request; long messages are split to fit the contract bound.
fn gateway_request(
    model: &str,
    request: &LlmRequest,
    messages: &[LlmMessage],
) -> Result<GatewayRequest, LlmError> {
    let mut wire = Vec::new();
    for message in messages {
        for chunk in split_message(&message.content, GATEWAY_MESSAGE_CHARS) {
            wire.push(GatewayMessage {
                role: message.role.gateway_role(),
                content: chunk,
            });
        }
    }
    let tools = if request.tools.is_empty() {
        None
    } else {
        Some(
            request
                .tools
                .iter()
                .map(|tool| GatewayTool {
                    name: tool.name.clone(),
                    description: (!tool.description.trim().is_empty())
                        .then(|| tool.description.clone()),
                    parameters: tool.parameters.clone(),
                })
                .collect::<Vec<_>>(),
        )
    };
    let payload = GatewayRequest {
        request_id: uuid::Uuid::new_v4().to_string(),
        idempotency_key: uuid::Uuid::new_v4().to_string(),
        operation: GatewayOperation::LlmComplete,
        model: model.to_string(),
        input: GatewayInput::LlmComplete {
            messages: wire,
            tools,
        },
        max_tokens: Some(i64::from(request.max_output_tokens.max(1))),
    };
    payload
        .validate()
        .map_err(|error| LlmError::Invalid(format!("the gateway request is not valid: {error}")))?;
    Ok(payload)
}

/// Splits a text into chunks of at most `limit` characters.
fn split_message(text: &str, limit: usize) -> Vec<String> {
    if text.is_empty() {
        return vec![String::new()];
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

/// Builds the vendor request body of one vendor style.
fn vendor_body(
    vendor: LlmVendor,
    model: &str,
    request: &LlmRequest,
    messages: &[LlmMessage],
) -> serde_json::Value {
    match vendor {
        LlmVendor::Anthropic => {
            let system = messages
                .iter()
                .filter(|message| message.role == LlmRole::System)
                .map(|message| message.content.clone())
                .collect::<Vec<_>>()
                .join("\n\n");
            let turns: Vec<serde_json::Value> = messages
                .iter()
                .filter(|message| message.role != LlmRole::System)
                .map(|message| {
                    serde_json::json!({
                        "role": message.role.as_str(),
                        "content": message.content,
                    })
                })
                .collect();
            let mut body = serde_json::json!({
                "model": model,
                "max_tokens": request.max_output_tokens.max(1),
                "messages": turns,
            });
            if !system.is_empty() {
                body["system"] = serde_json::Value::String(system);
            }
            if !request.tools.is_empty() {
                body["tools"] = serde_json::Value::Array(
                    request
                        .tools
                        .iter()
                        .map(|tool| {
                            serde_json::json!({
                                "name": tool.name,
                                "description": tool.description,
                                "input_schema": tool.parameters,
                            })
                        })
                        .collect(),
                );
            }
            body
        }
        _ => {
            let limit_field = if vendor == LlmVendor::MiniMax {
                "max_completion_tokens"
            } else {
                "max_tokens"
            };
            let mut body = serde_json::json!({
                "model": model,
                "messages": messages
                    .iter()
                    .map(|message| serde_json::json!({
                        "role": message.role.as_str(),
                        "content": message.content,
                    }))
                    .collect::<Vec<_>>(),
            });
            body[limit_field] = serde_json::Value::from(request.max_output_tokens.max(1));
            if vendor == LlmVendor::MiniMax && model.to_ascii_lowercase().contains("deepseek") {
                body["reasoning_effort"] = serde_json::Value::String("none".to_string());
            }
            if !request.tools.is_empty() {
                body["tools"] = serde_json::Value::Array(
                    request
                        .tools
                        .iter()
                        .map(|tool| {
                            serde_json::json!({
                                "type": "function",
                                "function": {
                                    "name": tool.name,
                                    "description": tool.description,
                                    "parameters": tool.parameters,
                                }
                            })
                        })
                        .collect(),
                );
            }
            body
        }
    }
}

/// Reads the text and the usage of one vendor answer.
fn read_vendor_answer(
    vendor: LlmVendor,
    body: &serde_json::Value,
    estimated: UsageEstimate,
) -> (Option<String>, UsageEstimate) {
    let text = match vendor {
        LlmVendor::Anthropic => body
            .get("content")
            .and_then(|content| content.as_array())
            .map(|blocks| {
                blocks
                    .iter()
                    .filter_map(|block| block.get("text").and_then(|text| text.as_str()))
                    .collect::<Vec<_>>()
                    .join("")
            })
            .filter(|text| !text.is_empty()),
        _ => body
            .get("choices")
            .and_then(|choices| choices.as_array())
            .and_then(|choices| choices.first())
            .and_then(|choice| choice.get("message"))
            .and_then(|message| message.get("content"))
            .and_then(|content| content.as_str())
            .map(|content| content.to_string()),
    };
    let usage = body.get("usage");
    let input = usage
        .and_then(|usage| {
            usage
                .get("prompt_tokens")
                .or_else(|| usage.get("input_tokens"))
                .and_then(|value| value.as_u64())
        })
        .unwrap_or(estimated.input_units);
    let output = usage
        .and_then(|usage| {
            usage
                .get("completion_tokens")
                .or_else(|| usage.get("output_tokens"))
                .and_then(|value| value.as_u64())
        })
        .unwrap_or_else(|| text.as_deref().map(estimate_tokens).unwrap_or(0));
    (
        text,
        UsageEstimate {
            input_units: input,
            output_units: output,
        },
    )
}

/// Reads structured tool calls from one vendor answer.
fn read_vendor_tool_calls(
    vendor: LlmVendor,
    body: &serde_json::Value,
) -> Result<Vec<LlmToolCall>, LlmError> {
    match vendor {
        LlmVendor::Anthropic => Ok(body
            .get("content")
            .and_then(|content| content.as_array())
            .map(|blocks| {
                blocks
                    .iter()
                    .filter(|block| {
                        block.get("type").and_then(|kind| kind.as_str()) == Some("tool_use")
                    })
                    .filter_map(|block| {
                        let name = block.get("name").and_then(|name| name.as_str())?;
                        Some(LlmToolCall {
                            name: name.to_string(),
                            arguments: block.get("input").cloned().unwrap_or(serde_json::json!({})),
                        })
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()),
        _ => {
            let Some(calls) = body
                .get("choices")
                .and_then(|choices| choices.as_array())
                .and_then(|choices| choices.first())
                .and_then(|choice| choice.get("message"))
                .and_then(|message| message.get("tool_calls"))
                .and_then(|calls| calls.as_array())
            else {
                return Ok(Vec::new());
            };
            let mut out = Vec::new();
            for call in calls {
                let Some(name) = call
                    .get("function")
                    .and_then(|function| function.get("name"))
                    .and_then(|name| name.as_str())
                else {
                    continue;
                };
                let raw = call
                    .get("function")
                    .and_then(|function| function.get("arguments"))
                    .cloned()
                    .unwrap_or(serde_json::json!({}));
                let arguments = match raw {
                    serde_json::Value::String(text) if text.trim().is_empty() => {
                        serde_json::json!({})
                    }
                    serde_json::Value::String(text) => {
                        serde_json::from_str::<serde_json::Value>(&text).map_err(|error| {
                            LlmError::Vendor(format!("invalid tool arguments: {error}"))
                        })?
                    }
                    other => other,
                };
                out.push(LlmToolCall {
                    name: name.to_string(),
                    arguments,
                });
            }
            Ok(out)
        }
    }
}

/// The deterministic answer of the fake backend.
fn fake_response(model: &str, request: &LlmRequest, messages: &[LlmMessage]) -> LlmResponse {
    let wants_json = messages.iter().any(|message| {
        message.role == LlmRole::System && message.content.contains("one JSON value")
    });
    let text = if wants_json {
        "{\"ok\":true}".to_string()
    } else {
        format!("fake:{}", clip(&request.prompt, 512))
    };
    LlmResponse {
        model: model.to_string(),
        usage: UsageEstimate {
            input_units: request.estimate().input_units,
            output_units: estimate_tokens(&text),
        },
        text,
        finish_reason: "stop".to_string(),
        tool_calls: Vec::new(),
    }
}

/// Formats a transport error with its source chain so certificate failures stay visible.
fn transport_message(error: &reqwest::Error) -> String {
    let mut message = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        message.push_str(": ");
        message.push_str(&cause.to_string());
        source = cause.source();
    }
    message
}

fn read_vendor_finish_reason(vendor: LlmVendor, body: &serde_json::Value) -> String {
    let raw = match vendor {
        LlmVendor::Anthropic => body.get("stop_reason").and_then(|value| value.as_str()),
        _ => body
            .get("choices")
            .and_then(|choices| choices.as_array())
            .and_then(|choices| choices.first())
            .and_then(|choice| choice.get("finish_reason"))
            .and_then(|value| value.as_str()),
    };
    match raw {
        Some("length") | Some("max_tokens") => "length".to_string(),
        _ => "stop".to_string(),
    }
}

/// Maps a gateway status to a model error without echoing the payload.
fn gateway_status_error(status: u16, body: &serde_json::Value) -> LlmError {
    if body.get("tag").is_some() {
        return gateway_error(body);
    }
    match status {
        401 | 403 => LlmError::Unauthorized,
        402 | 429 => LlmError::BudgetExceeded,
        408 | 500..=599 => LlmError::Retryable(format!("the gateway returned status {status}")),
        _ => LlmError::Vendor(format!("the gateway returned status {status}")),
    }
}

/// Maps a gateway error body to a model error.
fn gateway_error(body: &serde_json::Value) -> LlmError {
    match serde_json::from_value::<GatewayErrorDto>(body.clone()) {
        Ok(error) => {
            let retryable = error.retryable;
            let log_ref = error
                .log_ref
                .as_deref()
                .map(|value| format!(" [log ref {value}]"))
                .unwrap_or_default();
            let message = clip(&error.message, ERROR_CHARS);
            match error.tag {
                GatewayErrorTag::Unauthorized => LlmError::Unauthorized,
                GatewayErrorTag::QuotaExceeded => LlmError::BudgetExceeded,
                GatewayErrorTag::RateLimited => {
                    let text = "the gateway rate limited the call".to_string();
                    if retryable {
                        LlmError::Retryable(text)
                    } else {
                        LlmError::Vendor(text)
                    }
                }
                GatewayErrorTag::KillSwitch => {
                    LlmError::Vendor("the gateway kill switch is on".to_string())
                }
                other => {
                    let text = format!("the gateway failed ({other:?}): {message}{log_ref}");
                    if retryable {
                        LlmError::Retryable(text)
                    } else {
                        LlmError::Vendor(text)
                    }
                }
            }
        }
        Err(_) => LlmError::Vendor("the gateway returned an unknown error".to_string()),
    }
}

/// Maps a vendor status to a model error; vendor bodies may carry the prompt, so they stay out.
fn vendor_status_error(status: u16) -> LlmError {
    match status {
        401 | 403 => LlmError::Unauthorized,
        408 => LlmError::Retryable(format!("the vendor returned status {status}")),
        429 => LlmError::Retryable("the vendor rate limited the call".to_string()),
        500..=599 => LlmError::Retryable(format!("the vendor returned status {status}")),
        _ => LlmError::Vendor(format!("the vendor returned status {status}")),
    }
}

/// Takes the JSON value out of an answer that may be wrapped in a code fence.
pub fn extract_json(text: &str) -> Result<&str, LlmError> {
    let trimmed = text.trim();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        return Ok(trimmed);
    }
    if let Some(start) = trimmed.find("```") {
        let rest = &trimmed[start + 3..];
        let rest = rest.strip_prefix("json").unwrap_or(rest).trim_start();
        if let Some(end) = rest.find("```") {
            let value = rest[..end].trim();
            if !value.is_empty() {
                return Ok(value);
            }
        }
    }
    let first = trimmed.find(['{', '[']);
    let last = trimmed.rfind(['}', ']']);
    if let (Some(first), Some(last)) = (first, last)
        && last > first
    {
        return Ok(&trimmed[first..=last]);
    }
    Err(LlmError::Invalid(
        "the model answer carries no json value".to_string(),
    ))
}
