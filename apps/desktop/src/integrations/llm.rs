//! Model access: the managed gateway or a key the user owns.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use goofs_protocol::{
    GatewayError as GatewayErrorDto, GatewayErrorTag, GatewayFinishReason, GatewayInput,
    GatewayOperation, GatewayRequest, GatewayResult, GatewayTool,
};
pub use goofs_protocol::{
    GatewayMessage as LlmMessage, GatewayMessageRole as LlmRole, GatewayToolCall as LlmToolCall,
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
/// Route pin, correlation and retry context attached to one model call.
#[derive(Debug, Clone, Default)]
pub struct ModelCallContext {
    pub gateway_v2: bool,
    pub model_attempt: Option<u32>,
    pub request_id: Option<String>,
    pub job_id: Option<String>,
    pub session_id: Option<String>,
    pub stage: Option<String>,
    pub attempt: Option<u32>,
    pub refresh: bool,
}

impl ModelCallContext {
    /// Adds safe identity metadata without exposing raw values.
    pub(crate) fn attach(&self, fields: &mut serde_json::Value, request_id: Option<&str>) {
        let Some(object) = fields.as_object_mut() else {
            return;
        };
        object.insert(
            "requestId".into(),
            serde_json::json!(request_id.and_then(|value| safe_diagnostic_token(value, 64))),
        );
        object.insert(
            "jobId".into(),
            serde_json::json!(
                self.job_id
                    .as_deref()
                    .and_then(|value| safe_diagnostic_token(value, 128))
            ),
        );
        object.insert(
            "sessionId".into(),
            serde_json::json!(
                self.session_id
                    .as_deref()
                    .and_then(|value| safe_diagnostic_token(value, 128))
            ),
        );
        object.insert(
            "stage".into(),
            serde_json::json!(
                self.stage
                    .as_deref()
                    .and_then(|value| safe_diagnostic_token(value, 64))
            ),
        );
        object.insert(
            "attempt".into(),
            serde_json::json!(self.attempt.unwrap_or(1)),
        );
        object.insert("refresh".into(), serde_json::json!(self.refresh));
        if let Some(attempt) = self.model_attempt {
            object.insert("modelAttempt".into(), serde_json::json!(attempt));
        }
    }
}

fn extend_json(target: &mut serde_json::Value, extra: serde_json::Value) {
    if let (Some(target), serde_json::Value::Object(extra)) = (target.as_object_mut(), extra) {
        target.extend(extra);
    }
}

/// Keeps a diagnostic identifier or label to a safe, bounded token.
pub(crate) fn safe_diagnostic_token(raw: &str, max: usize) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > max {
        return None;
    }
    let safe = trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | ':' | '/' | '@'));
    safe.then(|| trimmed.to_string())
}

fn allowlisted_tool_names<'a>(names: impl Iterator<Item = &'a str>) -> Vec<String> {
    let allowed = crate::agent::build_tool_names();
    names
        .filter(|name| allowed.iter().any(|allowed| allowed == name))
        .map(str::to_string)
        .collect()
}

fn message_chars(message: &LlmMessage) -> u64 {
    let mut total = message.content.chars().count() as u64;
    if let Some(calls) = &message.tool_calls {
        for call in calls {
            total += call.name.chars().count() as u64;
            total += serde_json::to_string(&call.arguments)
                .map(|encoded| encoded.chars().count() as u64)
                .unwrap_or(0);
        }
    }
    total
}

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

/// One completion request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmRequest {
    pub prompt: String,
    pub system: Option<String>,
    pub max_output_tokens: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<LlmTool>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<LlmMessage>,
}

impl LlmRequest {
    /// Builds a request with the configured output limit.
    pub fn new(prompt: impl Into<String>) -> Self {
        Self {
            prompt: prompt.into(),
            system: None,
            max_output_tokens: 4096,
            tools: Vec::new(),
            history: Vec::new(),
        }
    }

    /// Builds a request with a system prompt.
    pub fn with_system(prompt: impl Into<String>, system: impl Into<String>) -> Self {
        Self {
            prompt: prompt.into(),
            system: Some(system.into()),
            max_output_tokens: 4096,
            tools: Vec::new(),
            history: Vec::new(),
        }
    }

    /// The local estimate of the input units.
    pub fn estimate(&self) -> UsageEstimate {
        let mut input = 0u64;
        if let Some(system) = &self.system {
            input += estimate_tokens(system);
        }
        for message in &self.history {
            input += estimate_message(message);
        }
        if !self.prompt.is_empty() || self.history.is_empty() {
            input += estimate_tokens(&self.prompt);
        }
        for tool in &self.tools {
            input += estimate_tokens(&tool.name);
            input += estimate_tokens(&tool.description);
            input += estimate_json(&tool.parameters);
        }
        UsageEstimate {
            input_units: input,
            output_units: 0,
        }
    }
}

/// One completion result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LlmResponse {
    pub model: String,
    pub text: String,
    pub usage: UsageEstimate,
    #[serde(skip)]
    pub estimated: bool,
    /// Provider-reported cached prompt tokens; local diagnostics only.
    #[serde(skip)]
    pub cached_input_tokens: Option<u64>,
    /// Why a provider cache figure is unusable; local diagnostics only.
    #[serde(skip)]
    pub cache_invalid: Option<&'static str>,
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
        if !self.prompt.is_empty() || self.history.is_empty() {
            messages.push(LlmMessage::new(LlmRole::User, self.prompt.clone()));
        }
        messages
    }

    /// The flat request the client trait takes.
    pub fn to_request(&self) -> LlmRequest {
        LlmRequest {
            prompt: self.prompt.clone(),
            system: self.system_prompt(),
            max_output_tokens: self.max_output_tokens,
            tools: self.tools.clone(),
            history: self.history.clone(),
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
            session_secret_key: super::server::ServerClient::session_key(),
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
    context: ModelCallContext,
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
            context: ModelCallContext::default(),
        })
    }

    /// Allows a loopback base URL; only a test mode build passes this.
    pub fn allow_loopback(mut self, allow: bool) -> Self {
        self.allow_loopback = allow;
        self
    }

    /// Attaches correlation and route pin context to this service call.
    pub fn with_context(mut self, context: ModelCallContext) -> Self {
        self.context = context;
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
        let started = Instant::now();
        let request_id = self
            .context
            .request_id
            .as_deref()
            .and_then(|value| safe_diagnostic_token(value, 64))
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let base = self.diagnostic_base(&request_id, request, messages);
        if let Err(error) = goofs_protocol::validate_conversation(messages) {
            let error = LlmError::Invalid(format!("the conversation is not valid: {error}"));
            self.emit_error(&base, &error, started);
            return Err(error);
        }
        crate::diagnostics::record("model.request", base.clone());
        if let Err(error) = self.count_call() {
            self.emit_error(&base, &error, started);
            return Err(error);
        }
        let (vendor, account) = self.usage_names();
        let idempotency_key = uuid::Uuid::new_v4().to_string();
        let reservation = match &self.usage {
            Some(ledger) => match ledger.reserve(
                &vendor,
                &account,
                "llm.complete",
                request.estimate(),
                request.max_output_tokens,
                &idempotency_key,
            ) {
                Ok(reservation) => Some(reservation),
                Err(error) => {
                    let error = match error {
                        UsageError::BudgetExceeded => LlmError::BudgetExceeded,
                        other => LlmError::Transport(other.to_string()),
                    };
                    self.emit_error(&base, &error, started);
                    return Err(error);
                }
            },
            None => None,
        };

        match self.dispatch(request, messages, &request_id) {
            Ok(response) => {
                if let Some(reservation) = reservation.as_ref()
                    && let Some(ledger) = self.usage.as_ref()
                    && let Err(error) =
                        ledger.settle_and_refund(reservation, response.usage.total_units())
                {
                    tracing::warn!(%error, "settling model usage failed");
                    let error =
                        LlmError::Vendor("the model replied but usage could not be settled".into());
                    self.emit_error(&base, &error, started);
                    return Err(error);
                }
                let mut fields = base;
                extend_json(
                    &mut fields,
                    serde_json::json!({
                        "estimated": response.estimated,
                        "inputTokens": response.usage.input_units,
                        "outputTokens": response.usage.output_units,
                        "totalTokens": response.usage.total_units(),
                        "finishReason": safe_diagnostic_token(&response.finish_reason, 32),
                        "responseChars": response.text.chars().count() as u64,
                        "responseToolCalls": response.tool_calls.len(),
                        "responseToolNames": allowlisted_tool_names(
                            response.tool_calls.iter().map(|call| call.name.as_str()),
                        ),
                        "elapsedMs": started.elapsed().as_millis() as u64,
                    }),
                );
                if let Some(cached) = response.cached_input_tokens {
                    fields["cachedInputTokens"] = serde_json::json!(cached);
                }
                if let Some(reason) = response.cache_invalid {
                    fields["cacheInvalid"] = serde_json::json!(reason);
                }
                crate::diagnostics::record("model.response", fields);
                Ok(response)
            }
            Err(error) => {
                if let Some(reservation) = reservation.as_ref()
                    && let Some(ledger) = self.usage.as_ref()
                    && let Err(release) = ledger.release(reservation)
                {
                    tracing::warn!(%release, "releasing a model reservation failed");
                }
                self.emit_error(&base, &error, started);
                Err(error)
            }
        }
    }

    fn diagnostic_mode(&self) -> &'static str {
        match &self.backend {
            LlmBackend::Managed(_) => "managed",
            LlmBackend::Byok(_) => "byok",
            LlmBackend::Fake => "fake",
        }
    }

    fn diagnostic_vendor(&self) -> &'static str {
        match &self.backend {
            LlmBackend::Managed(_) => "managed",
            LlmBackend::Byok(byok) => byok.vendor.name(),
            LlmBackend::Fake => "fake",
        }
    }

    fn diagnostic_base(
        &self,
        request_id: &str,
        request: &LlmRequest,
        messages: &[LlmMessage],
    ) -> serde_json::Value {
        let tool_results: Vec<&LlmMessage> = messages
            .iter()
            .filter(|message| message.role == LlmRole::Tool)
            .collect();
        let tool_result_chars = tool_results
            .iter()
            .map(|message| message.content.chars().count() as u64)
            .sum::<u64>();
        let tool_schema_chars = request
            .tools
            .iter()
            .map(|tool| {
                tool.description.chars().count() as u64
                    + serde_json::to_string(&tool.parameters)
                        .map(|encoded| encoded.chars().count() as u64)
                        .unwrap_or(0)
            })
            .sum::<u64>();
        let mut fields = serde_json::json!({
            "mode": self.diagnostic_mode(),
            "vendor": self.diagnostic_vendor(),
            "model": safe_diagnostic_token(&self.config.model, 128),
            "maxOutputTokens": request.max_output_tokens,
            "maxCallsPerRun": self.config.max_calls_per_run,
            "inputMessages": messages.len(),
            "inputChars": messages.iter().map(message_chars).sum::<u64>(),
            "inputTools": request.tools.len(),
            "toolNames": allowlisted_tool_names(
                request.tools.iter().map(|tool| tool.name.as_str()),
            ),
            "toolResults": tool_results.len(),
            "toolResultChars": tool_result_chars,
            "toolSchemaChars": tool_schema_chars,
            "estimatedInputTokens": request.estimate().input_units,
        });
        self.context.attach(&mut fields, Some(request_id));
        fields
    }

    fn emit_error(&self, base: &serde_json::Value, error: &LlmError, started: Instant) {
        let mut fields = base.clone();
        extend_json(
            &mut fields,
            serde_json::json!({
                "errorCategory": llm_error_category(error),
                "retryable": error.retryable(),
                "elapsedMs": started.elapsed().as_millis() as u64,
            }),
        );
        crate::diagnostics::record("model.error", fields);
    }

    fn dispatch(
        &self,
        request: &LlmRequest,
        messages: &[LlmMessage],
        request_id: &str,
    ) -> Result<LlmResponse, LlmError> {
        match &self.backend {
            LlmBackend::Fake => Ok(fake_response(&self.config.model, request, messages)),
            LlmBackend::Managed(managed) => {
                self.call_gateway(managed, request, messages, request_id)
            }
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
        request_id: &str,
    ) -> Result<LlmResponse, LlmError> {
        self.check_gateway_url(&managed.base_url)?;
        let token = self.secret(&managed.session_secret_key)?;
        let payload = gateway_request(&self.config.model, request, messages, request_id)?;
        let conversation = self
            .context
            .session_id
            .as_deref()
            .or(self.context.job_id.as_deref())
            .and_then(|id| safe_diagnostic_token(id, 128));
        // The v2 gateway pins inference settings even for text-only Workbench turns.
        let versioned = self.context.gateway_v2
            || !request.tools.is_empty()
            || messages.iter().any(uses_tool_fields);
        let route = if versioned {
            "v2/gateway/llm/complete"
        } else {
            "v1/gateway/llm/complete"
        };
        let url = join_url(&managed.base_url, route);
        let client = self.http.clone();
        let model = self.config.model.clone();
        let estimated = request.estimate();
        run_blocking(async move {
            let mut call = client.post(&url).bearer_auth(token.as_str()).json(&payload);
            if let Some(id) = conversation {
                call = call.header("x-goofs-conversation", id);
            }
            let response = call
                .send()
                .await
                .map_err(|error| LlmError::Transport(transport_message(&error)))?;
            let status = response.status();
            if versioned && status.as_u16() == 404 {
                return Err(LlmError::Vendor(
                    "the gateway does not support model requests on v2".into(),
                ));
            }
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
                    validate_tool_calls(tool_calls.unwrap_or_default(), "the gateway")?,
                ),
                _ => {
                    return Err(LlmError::Vendor(
                        "the gateway answered another operation".to_string(),
                    ));
                }
            };
            let usage = UsageEstimate {
                input_units: result
                    .usage
                    .input_tokens
                    .map_or(estimated.input_units, |n| n.max(0) as u64),
                output_units: result.usage.output_tokens.map_or_else(
                    || estimate_output(Some(&text), &tool_calls),
                    |n| n.max(0) as u64,
                ),
            };
            Ok(LlmResponse {
                model,
                text,
                usage,
                estimated: result.usage.estimated
                    || result.usage.input_tokens.is_none()
                    || result.usage.output_tokens.is_none(),
                cached_input_tokens: None,
                cache_invalid: None,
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
        let body = vendor_body(vendor, &self.config.model, request, messages)?;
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
            let tool_calls = read_vendor_tool_calls(vendor, &body)?;
            let result = read_vendor_answer(vendor, &body, model, estimated, tool_calls);
            if result.text.trim().is_empty() && result.tool_calls.is_empty() {
                return Err(LlmError::Vendor(
                    "the vendor answer carried no text or tool calls".to_string(),
                ));
            }
            Ok(result)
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
        messages.extend(request.history.iter().cloned());
        if !request.prompt.is_empty() || request.history.is_empty() {
            messages.push(LlmMessage::new(LlmRole::User, request.prompt.clone()));
        }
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
                input_units: conversation.to_request().estimate().input_units,
                output_units: estimate_tokens(&text),
            },
            estimated: true,
            cached_input_tokens: None,
            cache_invalid: None,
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
            history: request.history.clone(),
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

/// Whether a message carries structured tool fields and must stay atomic.
fn uses_tool_fields(message: &LlmMessage) -> bool {
    message.tool_calls.is_some() || message.tool_call_id.is_some() || message.role == LlmRole::Tool
}

/// Estimates the serialized size of one JSON value.
fn estimate_json(value: &serde_json::Value) -> u64 {
    estimate_tokens(&value.to_string())
}

/// Estimates one conversation message, including call ids, names and arguments.
fn estimate_message(message: &LlmMessage) -> u64 {
    let mut units = estimate_tokens(&message.content);
    if let Some(tool_call_id) = &message.tool_call_id {
        units += estimate_tokens(tool_call_id);
    }
    if let Some(calls) = &message.tool_calls {
        for call in calls {
            if let Some(id) = &call.id {
                units += estimate_tokens(id);
            }
            units += estimate_tokens(&call.name);
            units += estimate_json(&call.arguments);
        }
    }
    units
}

fn estimate_output(text: Option<&str>, calls: &[LlmToolCall]) -> u64 {
    text.map(estimate_tokens).unwrap_or(0)
        + calls
            .iter()
            .map(|call| {
                estimate_tokens(&call.name)
                    + estimate_tokens(call.id.as_deref().unwrap_or_default())
                    + estimate_json(&call.arguments)
            })
            .sum::<u64>()
}

/// Rejects missing, malformed or duplicate call ids and non-object arguments.
fn validate_tool_calls(
    calls: Vec<LlmToolCall>,
    origin: &str,
) -> Result<Vec<LlmToolCall>, LlmError> {
    let mut ids = std::collections::HashSet::new();
    for call in &calls {
        let Some(id) = call
            .id
            .as_deref()
            .filter(|id| !id.trim().is_empty() && id.chars().count() <= 256)
        else {
            return Err(LlmError::Vendor(format!(
                "{origin} returned a malformed or missing tool call id"
            )));
        };
        if !ids.insert(id.to_string()) {
            return Err(LlmError::Vendor(format!(
                "{origin} returned duplicate tool call id"
            )));
        }
        if call.name.trim().is_empty() || call.name.chars().count() > 64 {
            return Err(LlmError::Vendor(format!(
                "{origin} returned a malformed tool call name"
            )));
        }
        if !call.arguments.is_object() {
            return Err(LlmError::Vendor(format!(
                "{origin} returned tool arguments that are not an object"
            )));
        }
    }
    Ok(calls)
}

/// Builds the managed gateway request; long messages are split to fit the contract bound.
fn gateway_request(
    model: &str,
    request: &LlmRequest,
    messages: &[LlmMessage],
    request_id: &str,
) -> Result<GatewayRequest, LlmError> {
    let mut wire = Vec::new();
    for message in messages {
        if uses_tool_fields(message) {
            wire.push(message.clone());
        } else {
            for chunk in split_message(&message.content, GATEWAY_MESSAGE_CHARS) {
                wire.push(LlmMessage::new(message.role, chunk));
            }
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
        request_id: request_id.to_string(),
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

/// Maps a model error variant to a stable category without its message.
fn llm_error_category(error: &LlmError) -> &'static str {
    match error {
        LlmError::NoProvider => "no_provider",
        LlmError::NotConfigured(_) => "not_configured",
        LlmError::Denied => "denied",
        LlmError::Unauthorized => "unauthorized",
        LlmError::Vendor(_) => "vendor",
        LlmError::Retryable(_) => "retryable",
        LlmError::BudgetExceeded => "budget_exceeded",
        LlmError::RunLimitReached => "run_limit",
        LlmError::Invalid(_) => "invalid_request",
        LlmError::Transport(message) if is_certificate_failure(message) => "transport_certificate",
        LlmError::Transport(_) => "transport",
    }
}

/// Splits a text into chunks of at most `limit` characters.
fn split_message(text: &str, limit: usize) -> Vec<String> {
    if text.is_empty() {
        return vec![String::new()];
    }
    let mut chunks = Vec::new();
    let mut current = String::new();
    for (index, character) in text.chars().enumerate() {
        if index != 0 && index % limit == 0 {
            chunks.push(std::mem::take(&mut current));
        }
        current.push(character);
    }
    if !current.is_empty() {
        chunks.push(current);
    }
    chunks
}

/// Requires a usable tool call id in an outgoing structured message.
fn request_tool_id(id: Option<&str>, context: &str) -> Result<String, LlmError> {
    id.filter(|id| !id.trim().is_empty() && id.chars().count() <= 256)
        .map(str::to_string)
        .ok_or_else(|| LlmError::Invalid(format!("{context} requires a tool call id")))
}

/// Builds the vendor request body of one vendor style.
fn vendor_body(
    vendor: LlmVendor,
    model: &str,
    request: &LlmRequest,
    messages: &[LlmMessage],
) -> Result<serde_json::Value, LlmError> {
    match vendor {
        LlmVendor::Anthropic => {
            let system = messages
                .iter()
                .filter(|message| message.role == LlmRole::System)
                .map(|message| message.content.clone())
                .collect::<Vec<_>>()
                .join("\n\n");
            let mut turns: Vec<serde_json::Value> = Vec::new();
            let mut results: Vec<serde_json::Value> = Vec::new();
            for message in messages
                .iter()
                .filter(|message| message.role != LlmRole::System)
            {
                if message.role == LlmRole::Tool {
                    let id = request_tool_id(message.tool_call_id.as_deref(), "a tool result")?;
                    results.push(serde_json::json!({
                        "type": "tool_result",
                        "tool_use_id": id,
                        "content": message.content,
                    }));
                    continue;
                }
                if !results.is_empty() {
                    turns.push(serde_json::json!({
                        "role": "user",
                        "content": std::mem::take(&mut results),
                    }));
                }
                if message.role == LlmRole::Assistant {
                    let calls = message.tool_calls.as_deref().unwrap_or(&[]);
                    if calls.is_empty() {
                        turns.push(serde_json::json!({
                            "role": "assistant",
                            "content": message.content,
                        }));
                    } else {
                        let mut blocks = Vec::new();
                        if !message.content.is_empty() {
                            blocks.push(serde_json::json!({
                                "type": "text",
                                "text": message.content,
                            }));
                        }
                        for call in calls {
                            let id = request_tool_id(call.id.as_deref(), "a tool call")?;
                            if !call.arguments.is_object() {
                                return Err(LlmError::Invalid(
                                    "a tool call requires object arguments".to_string(),
                                ));
                            }
                            blocks.push(serde_json::json!({
                                "type": "tool_use",
                                "id": id,
                                "name": call.name,
                                "input": call.arguments,
                            }));
                        }
                        turns.push(serde_json::json!({
                            "role": "assistant",
                            "content": blocks,
                        }));
                    }
                } else {
                    turns.push(serde_json::json!({
                        "role": message.role.as_str(),
                        "content": message.content,
                    }));
                }
            }
            if !results.is_empty() {
                turns.push(serde_json::json!({
                    "role": "user",
                    "content": results,
                }));
            }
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
            Ok(body)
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
                    .map(goofs_protocol::openai_message)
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
            Ok(body)
        }
    }
}

/// Reads the text and the usage of one vendor answer.
fn read_vendor_answer(
    vendor: LlmVendor,
    body: &serde_json::Value,
    model: String,
    estimated: UsageEstimate,
    tool_calls: Vec<LlmToolCall>,
) -> LlmResponse {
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
    let reported_input = usage.and_then(|usage| {
        usage
            .get("prompt_tokens")
            .or_else(|| usage.get("input_tokens"))
            .and_then(|value| value.as_u64())
    });
    let input = reported_input.unwrap_or(estimated.input_units);
    let reported_output = usage.and_then(|usage| {
        usage
            .get("completion_tokens")
            .or_else(|| usage.get("output_tokens"))
            .and_then(|value| value.as_u64())
    });
    let cache_value = usage.and_then(|usage| {
        let details = usage
            .get("prompt_tokens_details")
            .and_then(|details| details.get("cached_tokens"));
        let hits = usage.get("prompt_cache_hit_tokens");
        [details, hits]
            .into_iter()
            .flatten()
            .find(|value| value.is_i64())
            .or_else(|| details.filter(|value| !value.is_null()).or(hits))
    });
    let (cached, cache_invalid) = match cache_value {
        None => (None, None),
        Some(value) if value.is_null() => (None, None),
        Some(value) => match value.as_u64() {
            Some(tokens) => match reported_input {
                Some(input) if tokens <= input => (Some(tokens), None),
                Some(_) => (Some(tokens), Some("above_prompt")),
                None => (None, None),
            },
            None if value.as_i64().is_some() => (None, Some("negative")),
            None => (None, Some("non_integer")),
        },
    };
    LlmResponse {
        model,
        usage: UsageEstimate {
            input_units: input,
            output_units: reported_output
                .unwrap_or_else(|| estimate_output(text.as_deref(), &tool_calls)),
        },
        estimated: reported_input.is_none() || reported_output.is_none(),
        cached_input_tokens: cached,
        cache_invalid,
        finish_reason: read_vendor_finish_reason(vendor, body),
        tool_calls,
        text: text.unwrap_or_default(),
    }
}

/// Reads structured tool calls from one vendor answer.
fn read_vendor_tool_calls(
    vendor: LlmVendor,
    body: &serde_json::Value,
) -> Result<Vec<LlmToolCall>, LlmError> {
    match vendor {
        LlmVendor::Anthropic => {
            let mut calls = Vec::new();
            let mut thinking = false;
            if let Some(blocks) = body.get("content").and_then(|c| c.as_array()) {
                for block in blocks {
                    match block.get("type").and_then(|kind| kind.as_str()) {
                        Some("thinking") | Some("redacted_thinking") => thinking = true,
                        Some("tool_use") => {
                            let id = block
                                .get("id")
                                .and_then(|id| id.as_str())
                                .map(str::to_string);
                            let name = block
                                .get("name")
                                .and_then(|name| name.as_str())
                                .unwrap_or_default()
                                .to_string();
                            let input = block
                                .get("input")
                                .cloned()
                                .unwrap_or(serde_json::Value::Null);
                            calls.push(LlmToolCall {
                                id,
                                name,
                                arguments: input,
                            });
                        }
                        _ => {}
                    }
                }
            }
            let calls = validate_tool_calls(calls, "anthropic")?;
            if thinking && !calls.is_empty() {
                return Err(LlmError::Vendor(
                    "thinking continuation on tool turns is not supported".to_string(),
                ));
            }
            Ok(calls)
        }
        _ => {
            let Some(message) = body
                .get("choices")
                .and_then(|choices| choices.as_array())
                .and_then(|choices| choices.first())
                .and_then(|choice| choice.get("message"))
            else {
                return Ok(Vec::new());
            };
            let has_reasoning = ["reasoning_content", "reasoning"].iter().any(|key| {
                message
                    .get(*key)
                    .and_then(|value| value.as_str())
                    .is_some_and(|text| !text.trim().is_empty())
            });
            let mut out = Vec::new();
            match message.get("tool_calls") {
                None | Some(serde_json::Value::Null) => {}
                Some(serde_json::Value::Array(calls)) => {
                    for call in calls {
                        let id = call
                            .get("id")
                            .and_then(|id| id.as_str())
                            .map(str::to_string);
                        let function = call.get("function").ok_or_else(|| {
                            LlmError::Vendor(
                                "the vendor returned a malformed tool call".to_string(),
                            )
                        })?;
                        let name = function
                            .get("name")
                            .and_then(|name| name.as_str())
                            .unwrap_or_default()
                            .to_string();
                        let raw = function.get("arguments").cloned().unwrap_or_default();
                        let arguments = match raw {
                            serde_json::Value::String(text) => serde_json::from_str::<
                                serde_json::Value,
                            >(&text)
                            .map_err(|error| {
                                LlmError::Vendor(format!("invalid tool arguments: {error}"))
                            })?,
                            other => other,
                        };
                        out.push(LlmToolCall {
                            id,
                            name,
                            arguments,
                        });
                    }
                }
                Some(_) => {
                    return Err(LlmError::Vendor(
                        "the vendor returned malformed tool calls".to_string(),
                    ));
                }
            }
            let out = validate_tool_calls(out, vendor.name())?;
            if has_reasoning && !out.is_empty() {
                return Err(LlmError::Vendor(
                    "thinking continuation on tool turns is not supported".to_string(),
                ));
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
        estimated: true,
        cached_input_tokens: None,
        cache_invalid: None,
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
        Some("tool_calls") | Some("tool_use") => "tool_calls".to_string(),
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
