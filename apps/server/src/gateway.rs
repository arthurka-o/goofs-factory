//! The metered vendor gateway: allowlists, worst-case reserve, upstream call, settle and
//! refund. Prompts and TTS text pass through in memory only.

pub(crate) mod beta;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::Json;
use axum::extract::{RawQuery, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use goofs_protocol::{
    ContractError, GatewayError, GatewayErrorTag, GatewayFinishReason, GatewayInput,
    GatewayMessage, GatewayOperation, GatewayOutput, GatewayRequest, GatewayResult, GatewayTool,
    GatewayToolCall, GatewayUsage, ProtocolErrorTag, QuotaStatusResponse, UsageLedgerEntry,
    UsageLedgerKind, UsageRefundRequest, UsageReserveRequest, UsageReserveResponse,
    UsageSettleRequest, check_string, openai_message, validate_conversation,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio::sync::{oneshot, watch};

use crate::auth;
use crate::config::{Config, MAX_UPSTREAM_TIMEOUT_MS, VendorConfig};
use crate::diagnostics;
use crate::http::{ApiError, AppState, MAX_JSON_BODY, read_body, read_json};
use crate::{new_id, now_ms};

const MAX_UPSTREAM_BYTES: u64 = 2 * 1024 * 1024;
const MAX_LLM_OUTPUT_CHARS: usize = 65_536;
const PERIOD_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const REPLAY_TTL_MS: i64 = 15 * 60 * 1000;
const REPLAY_LIMIT: usize = 10_000;
/// The retention window of the ledger rows, in milliseconds. It matches the database trigger.
const LEDGER_RETENTION_MS: i64 = 400 * 24 * 60 * 60 * 1000;
const RATE_MAP_LIMIT: usize = 10_000;
const RATE_WINDOW_MS: i64 = 60_000;

/// Per-process gateway state: concurrency, rate windows, cancellation and the replay cache.
#[derive(Default)]
pub struct GatewayRuntime {
    in_flight: Mutex<HashSet<String>>,
    reservations: Mutex<HashSet<String>>,
    replay: Mutex<HashMap<String, Replay>>,
    rate: Mutex<HashMap<String, RateWindow>>,
    concurrency: Mutex<HashMap<String, i64>>,
    cancel: Mutex<HashMap<String, watch::Sender<bool>>>,
}

struct Replay {
    result: GatewayResult,
    expires_at_ms: i64,
}

struct RateWindow {
    started_ms: i64,
    count: i64,
}

struct InFlightGuard {
    runtime: Arc<GatewayRuntime>,
    key: String,
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        lock(&self.runtime.in_flight).remove(&self.key);
    }
}

struct ReservationGuard {
    runtime: Arc<GatewayRuntime>,
    id: String,
}

impl Drop for ReservationGuard {
    fn drop(&mut self) {
        lock(&self.runtime.reservations).remove(&self.id);
    }
}

struct ConcurrencyGuard {
    runtime: Arc<GatewayRuntime>,
    account_id: String,
}

impl Drop for ConcurrencyGuard {
    fn drop(&mut self) {
        let mut map = lock(&self.runtime.concurrency);
        if let Some(count) = map.get_mut(&self.account_id) {
            *count -= 1;
            if *count <= 0 {
                map.remove(&self.account_id);
            }
        }
    }
}

impl GatewayRuntime {
    fn replayed(&self, key: &str) -> Option<GatewayResult> {
        let now = now_ms();
        let mut map = lock(&self.replay);
        if map.len() > REPLAY_LIMIT {
            map.retain(|_, entry| entry.expires_at_ms > now);
        }
        map.get(key)
            .filter(|entry| entry.expires_at_ms > now)
            .map(|entry| entry.result.clone())
    }

    fn remember(&self, key: String, result: &GatewayResult) {
        let mut map = lock(&self.replay);
        if map.len() >= REPLAY_LIMIT {
            map.clear();
        }
        map.insert(
            key,
            Replay {
                result: result.clone(),
                expires_at_ms: now_ms() + REPLAY_TTL_MS,
            },
        );
    }

    fn allow_rate(&self, account_id: &str, limit: i64) -> bool {
        let now = now_ms();
        let mut map = lock(&self.rate);
        if map.len() > RATE_MAP_LIMIT {
            map.clear();
        }
        let window = map.entry(account_id.to_string()).or_insert(RateWindow {
            started_ms: now,
            count: 0,
        });
        if now - window.started_ms >= RATE_WINDOW_MS {
            *window = RateWindow {
                started_ms: now,
                count: 0,
            };
        }
        if window.count >= limit {
            return false;
        }
        window.count += 1;
        true
    }

    /// Forgets the rate window of an account, after its limit changed.
    pub fn reset_rate(&self, account_id: &str) {
        lock(&self.rate).remove(account_id);
    }

    fn acquire(self: &Arc<Self>, account_id: &str, limit: i64) -> Option<ConcurrencyGuard> {
        let mut map = lock(&self.concurrency);
        let count = map.entry(account_id.to_string()).or_insert(0);
        if *count >= limit {
            return None;
        }
        *count += 1;
        drop(map);
        Some(ConcurrencyGuard {
            runtime: self.clone(),
            account_id: account_id.to_string(),
        })
    }

    fn cancel_sender(&self, key: &str) -> Option<watch::Sender<bool>> {
        lock(&self.cancel).get(key).cloned()
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A failure of a gateway call. The gateway envelope is the only answer of the gateway routes.
pub enum GatewayFailure {
    Gateway {
        status: StatusCode,
        body: GatewayError,
    },
}

impl GatewayFailure {
    /// A gateway outcome. The message is static: it never carries content.
    pub fn gateway(
        status: StatusCode,
        tag: GatewayErrorTag,
        message: impl Into<String>,
        retryable: bool,
        charged: bool,
    ) -> Self {
        Self::Gateway {
            status,
            body: GatewayError {
                tag,
                message: message.into(),
                retryable,
                charged,
                log_ref: None,
            },
        }
    }

    pub fn with_log_ref(mut self, reference: impl Into<String>) -> Self {
        let Self::Gateway { body, .. } = &mut self;
        body.log_ref = Some(reference.into());
        self
    }

    /// Maps a protocol error to a gateway error. The message stays static.
    pub fn from_api(error: ApiError) -> Self {
        let status = error.status();
        let tag = match status {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => GatewayErrorTag::Unauthorized,
            StatusCode::PAYLOAD_TOO_LARGE => GatewayErrorTag::PayloadTooLarge,
            StatusCode::PAYMENT_REQUIRED => GatewayErrorTag::QuotaExceeded,
            StatusCode::TOO_MANY_REQUESTS => GatewayErrorTag::RateLimited,
            StatusCode::SERVICE_UNAVAILABLE => GatewayErrorTag::KillSwitch,
            _ => GatewayErrorTag::Internal,
        };
        let message = error.message().chars().take(512).collect::<String>();
        let log_ref = error.log_ref().map(str::to_string);
        Self::Gateway {
            status,
            body: GatewayError {
                tag,
                message,
                retryable: error.is_retryable(),
                charged: false,
                log_ref,
            },
        }
    }
}

impl From<ApiError> for GatewayFailure {
    fn from(error: ApiError) -> Self {
        Self::from_api(error)
    }
}

impl IntoResponse for GatewayFailure {
    fn into_response(self) -> Response {
        match self {
            Self::Gateway { status, body } => {
                (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response()
            }
        }
    }
}

const TOOL_NAMES: &str = "|read_file|write_file|list_files|delete|move|validate_goof|test_goof|preview_goof|apply_goof|model_complete|finish|fixture_write|fixture_list|";
const FIELD_NAMES: &str = "|requestId|idempotencyKey|operation|model|input|maxTokens|output|usage|finishReason|messages|role|content|toolCalls|toolCallId|id|name|arguments|tools|description|parameters|text|voice|audioUrl|durationMs|inputTokens|outputTokens|characters|estimated|";
const ARG_NAMES: &str = "|arguments|parameters|path|content|from|to|";

#[derive(Clone, Copy)]
struct DiagCtx {
    route: &'static str,
    native: bool,
    started_ms: i64,
}

fn listed(list: &str, value: &str) -> bool {
    !value.is_empty() && list.split('|').any(|item| item == value)
}

fn safe_id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && (uuid::Uuid::parse_str(value).is_ok()
            || (value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit()))
            || value.strip_prefix("req-").is_some_and(|rest| {
                !rest.is_empty()
                    && rest
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
            }))
}

fn safe_tool_name(value: &str) -> String {
    if listed(TOOL_NAMES, value) {
        value.to_string()
    } else {
        "redacted".to_string()
    }
}

fn safe_model(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-:/".contains(&byte))
}

fn effective_effort<'a>(config: &'a Config, model: Option<&str>, native: bool) -> &'a str {
    if config.opencode_go
        || native && model.is_some_and(|model| model.eq_ignore_ascii_case("DeepSeek-Flash"))
    {
        "none"
    } else {
        config.llm_reasoning_effort.as_deref().unwrap_or("default")
    }
}

fn diag_base(
    state: &AppState,
    ctx: DiagCtx,
    request: Option<&GatewayRequest>,
    log_ref: Option<&str>,
) -> Map<String, Value> {
    let config = &state.config;
    let max_tokens = request.and_then(|request| match &request.input {
        GatewayInput::LlmComplete { .. } => Some(
            request
                .max_tokens
                .unwrap_or(config.llm_max_output_tokens)
                .clamp(1, config.llm_max_output_tokens),
        ),
        GatewayInput::TtsSpeak { .. } => None,
    });
    let effort = effective_effort(
        config,
        request.map(|request| request.model.as_str()),
        ctx.native,
    );
    let mut fields = json!({
        "route": ctx.route,
        "native": ctx.native,
        "effort": effort,
        "maxTokens": max_tokens,
        "requestedMaxTokens": request.and_then(|request| request.max_tokens),
        "configuredMaxOutputTokens": config.llm_max_output_tokens,
        "maxRequestBytes": config.gateway_max_request_bytes,
        "upstreamTimeoutMs": config.upstream_timeout.as_millis() as u64,
        "elapsedMs": now_ms().saturating_sub(ctx.started_ms),
    })
    .as_object()
    .cloned()
    .unwrap_or_default();
    if let Some(request) = request {
        fields.insert(
            "operation".to_string(),
            json!(operation_name(request.operation)),
        );
        if safe_id(&request.request_id) {
            fields.insert("requestId".to_string(), json!(request.request_id));
        }
        if safe_model(&request.model)
            && vendor(config, request.operation)
                .models
                .iter()
                .any(|model| model == &request.model)
        {
            fields.insert("model".to_string(), json!(request.model));
        }
    }
    if let Some(log_ref) = log_ref.filter(|value| safe_id(value)) {
        fields.insert("logRef".to_string(), json!(log_ref));
    }
    fields
}

fn emit_response(
    state: &AppState,
    ctx: DiagCtx,
    request: &GatewayRequest,
    result: &GatewayResult,
    log_ref: Option<&str>,
    extra: Map<String, Value>,
) {
    let mut fields = diag_base(state, ctx, Some(request), log_ref);
    let (output_tag, output_shape, text_chars, tool_names, argument_lengths) = match &result.output
    {
        GatewayOutput::LlmComplete { text, tool_calls } => {
            let calls = tool_calls.as_deref().unwrap_or_default();
            let shape = match (text.is_empty(), calls.is_empty()) {
                (false, false) => "text_and_tool_calls",
                (false, true) => "text",
                (true, false) => "toolCalls",
                (true, true) => "empty",
            };
            let names = calls
                .iter()
                .map(|call| safe_tool_name(&call.name))
                .collect::<Vec<_>>();
            let lengths = calls
                .iter()
                .map(|call| json_chars(&call.arguments))
                .collect::<Vec<_>>();
            ("llm.complete", shape, text.chars().count(), names, lengths)
        }
        GatewayOutput::TtsSpeak { .. } => ("tts.speak", "tts", 0, Vec::new(), Vec::new()),
    };
    let finish = match result.finish_reason {
        GatewayFinishReason::Stop => "stop",
        GatewayFinishReason::Length => "length",
        GatewayFinishReason::Cancelled => "cancelled",
        GatewayFinishReason::Error => "error",
    };
    fields.insert("outputTag".to_string(), json!(output_tag));
    fields.insert("outputShape".to_string(), json!(output_shape));
    fields.insert("textChars".to_string(), json!(text_chars));
    fields.insert("toolNames".to_string(), json!(tool_names));
    fields.insert("argumentLengths".to_string(), json!(argument_lengths));
    fields.insert("finishReason".to_string(), json!(finish));
    fields.insert(
        "responseBytes".to_string(),
        json!(
            serde_json::to_vec(result)
                .map(|bytes| bytes.len())
                .unwrap_or_default()
        ),
    );
    fields.insert("inputTokens".into(), json!(result.usage.input_tokens));
    fields.insert("outputTokens".into(), json!(result.usage.output_tokens));
    fields.insert("characters".into(), json!(result.usage.characters));
    fields.insert("estimated".into(), json!(result.usage.estimated));
    fields.extend(extra);
    diagnostics::record("gateway.response", Value::Object(fields));
}

fn emit_error(
    state: &AppState,
    ctx: DiagCtx,
    request: Option<&GatewayRequest>,
    failure: &GatewayFailure,
    category: &'static str,
    reason: &'static str,
    extra: Map<String, Value>,
) {
    let GatewayFailure::Gateway { status, body } = failure;
    let mut fields = diag_base(state, ctx, request, body.log_ref.as_deref());
    fields.insert("category".to_string(), json!(category));
    fields.insert("reasonCode".to_string(), json!(reason));
    fields.insert("status".to_string(), json!(status.as_u16()));
    fields.insert("tag".to_string(), json!(body.tag));
    fields.insert("retryable".to_string(), json!(body.retryable));
    fields.insert("charged".to_string(), json!(body.charged));
    fields.extend(extra);
    diagnostics::record("gateway.error", Value::Object(fields));
}

fn fail(
    state: &AppState,
    ctx: DiagCtx,
    request: Option<&GatewayRequest>,
    failure: GatewayFailure,
    category: &'static str,
    reason: &'static str,
) -> GatewayFailure {
    emit_error(state, ctx, request, &failure, category, reason, Map::new());
    failure
}

fn safe_validation_path(path: &str) -> String {
    let mut dynamic = false;
    let parts = path
        .split('.')
        .filter(|segment| !segment.is_empty())
        .map(|segment| {
            let field_end = segment.find('[').unwrap_or(segment.len());
            let field = &segment[..field_end];
            if field == "arguments" || field == "parameters" {
                dynamic = true;
            }
            let keep = listed(if dynamic { ARG_NAMES } else { FIELD_NAMES }, field);
            let suffix = &segment[field_end..];
            let suffix = if suffix
                .bytes()
                .all(|byte| byte.is_ascii_digit() || byte == b'[' || byte == b']')
            {
                suffix
            } else {
                ""
            };
            format!("{}{}", if keep { field } else { "redacted" }, suffix)
        })
        .collect::<Vec<_>>();
    if parts.is_empty() {
        "redacted".to_string()
    } else {
        parts.join(".")
    }
}

fn path_index(path: &str, marker: &str) -> Option<usize> {
    let start = path.find(marker)? + marker.len();
    let end = path[start..].find(']')? + start;
    path[start..end].parse().ok()
}

fn validation_tool(
    request: Option<&GatewayRequest>,
    result: Option<&GatewayResult>,
    path: &str,
) -> Option<String> {
    if let Some(index) = path_index(path, "toolCalls[") {
        if let Some(result) = result
            && let GatewayOutput::LlmComplete {
                tool_calls: Some(calls),
                ..
            } = &result.output
        {
            return calls.get(index).map(|call| safe_tool_name(&call.name));
        }
        let GatewayInput::LlmComplete { messages, .. } = &request?.input else {
            return None;
        };
        let message = messages.get(path_index(path, "messages[")?)?;
        return message
            .tool_calls
            .as_ref()?
            .get(index)
            .map(|call| safe_tool_name(&call.name));
    }
    let GatewayInput::LlmComplete { tools, .. } = &request?.input else {
        return None;
    };
    tools
        .as_ref()?
        .get(path_index(path, "tools[")?)
        .map(|tool| safe_tool_name(&tool.name))
}

fn validation_extra(
    error: &ContractError,
    request: Option<&GatewayRequest>,
    result: Option<&GatewayResult>,
) -> Map<String, Value> {
    let field = safe_validation_path(&error.path);
    let tool = validation_tool(request, result, &field);
    json!({
        "field": field,
        "actual": error.actual,
        "min": error.min,
        "max": error.max,
        "tool": tool,
        "code": error.tag,
    })
    .as_object()
    .cloned()
    .unwrap_or_default()
}

struct BuildError {
    category: &'static str,
    reason: &'static str,
    validation: Option<Map<String, Value>>,
}

struct Reservation {
    id: String,
    units: i64,
}

struct LedgerMeta {
    account_id: String,
    request_id: String,
    idempotency_key: String,
    operation: String,
    model: String,
}

impl LedgerMeta {
    fn from_request(account_id: &str, request: &GatewayRequest) -> Self {
        Self {
            account_id: account_id.to_string(),
            request_id: request.request_id.clone(),
            idempotency_key: request.idempotency_key.clone(),
            operation: operation_name(request.operation).to_string(),
            model: request.model.clone(),
        }
    }
}

enum ReserveOutcome {
    Reserved(Reservation),
    Duplicate { reservation_id: String },
    OverQuota,
    DailyLimit,
}

enum Outcome {
    NotDispatched,
    Finished(Result<UpstreamOutput, UpstreamError>),
    ClientGone,
    Cancelled,
}

enum UpstreamOutput {
    Llm {
        text: String,
        tool_calls: Vec<GatewayToolCall>,
        finish: GatewayFinishReason,
        input_tokens: Option<i64>,
        output_tokens: Option<i64>,
        cache: CacheReport,
    },
    Tts {
        audio_url: String,
        duration_ms: Option<i64>,
        characters: Option<i64>,
    },
}

struct UpstreamError {
    status: StatusCode,
    retryable: bool,
    category: &'static str,
    reason: &'static str,
    upstream_status: Option<u16>,
    bytes: Option<usize>,
}

impl UpstreamError {
    fn not_configured() -> Self {
        Self {
            status: StatusCode::SERVICE_UNAVAILABLE,
            retryable: false,
            category: "config",
            reason: "vendor_not_configured",
            upstream_status: None,
            bytes: None,
        }
    }

    fn transport(error: &reqwest::Error) -> Self {
        let timeout = error.is_timeout();
        Self {
            status: StatusCode::BAD_GATEWAY,
            retryable: timeout || error.is_connect(),
            category: "transport",
            reason: if timeout { "timeout" } else { "transport" },
            upstream_status: None,
            bytes: None,
        }
    }

    fn rejected(code: StatusCode) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            retryable: code.is_server_error() || code == StatusCode::TOO_MANY_REQUESTS,
            category: "transport",
            reason: "vendor_rejected",
            upstream_status: Some(code.as_u16()),
            bytes: None,
        }
    }

    fn invalid(category: &'static str, bytes: Option<usize>) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            retryable: false,
            category,
            reason: "invalid_vendor_response",
            upstream_status: None,
            bytes,
        }
    }

    fn unsupported_continuation(bytes: Option<usize>) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            retryable: false,
            category: "reasoning",
            reason: "unsupported_continuation",
            upstream_status: None,
            bytes,
        }
    }
}

#[derive(Deserialize)]
struct LlmResponse {
    #[serde(default)]
    choices: Vec<LlmChoice>,
    #[serde(default)]
    usage: Option<LlmUsage>,
}

#[derive(Deserialize)]
struct LlmChoice {
    #[serde(default)]
    message: Option<LlmMessage>,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct LlmMessage {
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    reasoning_content: Option<String>,
    #[serde(default)]
    tool_calls: Vec<LlmRawToolCall>,
}

#[derive(Deserialize)]
struct LlmRawToolCall {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: Option<LlmRawFunction>,
}

#[derive(Deserialize)]
struct LlmRawFunction {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    arguments: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct LlmUsage {
    #[serde(default)]
    prompt_tokens: Option<i64>,
    #[serde(default)]
    completion_tokens: Option<i64>,
    #[serde(default)]
    prompt_tokens_details: Option<Value>,
    #[serde(default)]
    prompt_cache_hit_tokens: Option<Value>,
}

enum CacheReport {
    Absent,
    Tokens(i64),
    Invalid(&'static str),
}

impl LlmUsage {
    /// Reads optional cache metadata without failing the answer on a malformed field.
    fn cache_report(&self) -> CacheReport {
        let details = self
            .prompt_tokens_details
            .as_ref()
            .and_then(|details| details.get("cached_tokens"));
        let mut malformed = false;
        for value in [details, self.prompt_cache_hit_tokens.as_ref()]
            .into_iter()
            .flatten()
        {
            if value.is_null() {
                continue;
            }
            match value.as_i64() {
                Some(tokens) => return CacheReport::Tokens(tokens),
                None => malformed = true,
            }
        }
        if malformed {
            CacheReport::Invalid("non_integer")
        } else {
            CacheReport::Absent
        }
    }
}

#[derive(Deserialize)]
struct TtsResponse {
    #[serde(default, alias = "audioUrl")]
    audio_url: Option<String>,
    #[serde(default, alias = "durationMs")]
    duration_ms: Option<i64>,
    #[serde(default)]
    characters: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CancelRequest {
    request_id: String,
}

/// `POST /v1/gateway`: the managed gateway. The operation is in the request.
pub async fn gateway(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    handle(&state, &headers, req, None, false).await
}

/// `POST /v1/gateway/llm/complete` and `POST /v2/gateway/llm/complete`
pub async fn complete(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let native = req.uri().path() == "/v2/gateway/llm/complete";
    handle(
        &state,
        &headers,
        req,
        Some(GatewayOperation::LlmComplete),
        native,
    )
    .await
}

/// `POST /v1/gateway/tts/speak`
pub async fn speak(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    handle(
        &state,
        &headers,
        req,
        Some(GatewayOperation::TtsSpeak),
        false,
    )
    .await
}

/// `POST /v1/gateway/cancel`: abort an in-flight call of this account by request id.
pub async fn cancel(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        let body: CancelRequest = read_json(req, MAX_JSON_BODY).await?;
        check_string(&body.request_id, "requestId", 1, 64)
            .map_err(|error| ApiError::contract(&error))?;
        let key = format!("{}\n{}", session.account_id, body.request_id);
        let cancelled = state
            .gateway
            .cancel_sender(&key)
            .is_some_and(|sender| sender.send(true).is_ok());
        let body = serde_json::json!({ "cancelled": cancelled });
        Ok::<_, ApiError>((StatusCode::ACCEPTED, Json(body)).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `GET /v1/gateway/quota`: spend, caps and the kill switch of the account.
pub async fn quota(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        let quota = quota_status(&state, &session.account_id).await?;
        Ok::<_, ApiError>(Json(quota).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `GET /v1/gateway/usage?requestId=&limit=`: the ledger entries of the account, oldest first.
pub async fn usage(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        let mut request_id: Option<String> = None;
        let mut limit = 100i64;
        for (key, value) in url::form_urlencoded::parse(raw.as_deref().unwrap_or("").as_bytes()) {
            match key.as_ref() {
                "requestId" => request_id = Some(value.into_owned()),
                "limit" => limit = value.parse::<i64>().unwrap_or(100).clamp(1, 1000),
                _ => {}
            }
        }
        let conn = state.db.conn().await?;
        let rows = conn
            .client()
            .query(
                "SELECT entry_id, account_id, request_id, idempotency_key, kind, reservation_id,
                        units, vendor_reported_units, created_at_ms, amount_micro_cents
                 FROM usage_ledger
                 WHERE account_id = $1 AND ($2::text IS NULL OR request_id = $2)
                 ORDER BY created_at_ms DESC, entry_id LIMIT $3",
                &[&session.account_id, &request_id, &limit],
            )
            .await?;
        let mut spend_micro_cents = 0i64;
        let mut entries: Vec<UsageLedgerEntry> = Vec::with_capacity(rows.len());
        for row in &rows {
            let kind: String = row.get(4);
            if kind == "settle" {
                spend_micro_cents += row.get::<_, i64>(9);
            }
            entries.push(UsageLedgerEntry {
                entry_id: row.get(0),
                account_id: row.get(1),
                request_id: row.get(2),
                idempotency_key: row.get(3),
                kind: decode_kind(&kind),
                reservation_id: row.get(5),
                units: row.get(6),
                vendor_reported_units: row.get(7),
                created_at_ms: row.get(8),
            });
        }
        entries.reverse();
        let body = serde_json::json!({ "entries": entries, "spendMicroCents": spend_micro_cents });
        Ok::<_, ApiError>(Json(body).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /v1/usage/reserve`: reserve the worst case usage of a call.
pub async fn usage_reserve(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        if beta::account(&session.account_id) {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                ProtocolErrorTag::Unauthorized,
                "beta usage is managed by the gateway",
            ));
        }
        let body: UsageReserveRequest = read_json(req, MAX_JSON_BODY).await?;
        body.validate()
            .map_err(|error| ApiError::contract(&error))?;
        if state.kill_switch.load(Ordering::Relaxed) {
            return Err(ApiError::unavailable("the managed gateway is paused"));
        }
        let reservation = reserve_usage(&state, &session.account_id, &body).await?;
        Ok::<_, ApiError>(Json(reservation).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /v1/usage/settle`: settle a reservation against the vendor usage.
pub async fn usage_settle(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        if beta::account(&session.account_id) {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                ProtocolErrorTag::Unauthorized,
                "beta usage is managed by the gateway",
            ));
        }
        let body: UsageSettleRequest = read_json(req, MAX_JSON_BODY).await?;
        body.validate()
            .map_err(|error| ApiError::contract(&error))?;
        let entry = settle_reservation(
            &state,
            &session.account_id,
            &body.reservation_id,
            body.actual_units,
            body.vendor_reported,
            "settled",
        )
        .await?;
        Ok::<_, ApiError>(Json(entry).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /v1/usage/refund`: refund the difference of a reservation.
pub async fn usage_refund(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        if beta::account(&session.account_id) {
            return Err(ApiError::new(
                StatusCode::FORBIDDEN,
                ProtocolErrorTag::Unauthorized,
                "beta usage is managed by the gateway",
            ));
        }
        let body: UsageRefundRequest = read_json(req, MAX_JSON_BODY).await?;
        body.validate()
            .map_err(|error| ApiError::contract(&error))?;
        let entry = refund_reservation(
            &state,
            &session.account_id,
            &body.reservation_id,
            "refunded",
        )
        .await?;
        Ok::<_, ApiError>(Json(entry).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// Removes the ledger rows that ran out of their retention window.
pub async fn purge_ledger(state: &AppState) -> Result<(), ApiError> {
    let cutoff = now_ms() - LEDGER_RETENTION_MS;
    let conn = state.db.conn().await?;
    let removed = conn
        .client()
        .execute(
            "DELETE FROM usage_ledger WHERE created_at_ms < $1",
            &[&cutoff],
        )
        .await?;
    if removed > 0 {
        tracing::info!(removed, "the ledger rows of the retention window are gone");
    }
    Ok(())
}

/// Settles reservations no call is working on any more, so a crash cannot hold spend forever.
pub async fn expire_reservations(state: &AppState) -> Result<(), ApiError> {
    let cutoff = now_ms() - state.config.reservation_ttl_ms;
    // Allow every replica its entire upstream deadline plus a minute to settle.
    let beta_ttl = state
        .config
        .reservation_ttl_ms
        .max(MAX_UPSTREAM_TIMEOUT_MS + 60_000);
    let conn = state.db.conn().await?;
    let rows = conn
        .client()
        .query(
            "SELECT r.reservation_id, r.account_id, r.request_id, r.idempotency_key, r.operation,
                    r.model, r.units, r.amount_micro_cents
             FROM usage_ledger r
             WHERE r.kind = 'reserve' AND r.created_at_ms < CASE WHEN r.reason = 'beta_go'
               THEN floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint - $2::bigint
               ELSE $1::bigint END
               AND NOT EXISTS (
                 SELECT 1 FROM usage_ledger s WHERE s.reservation_id = r.reservation_id AND s.kind = 'settle'
               )
             ORDER BY r.created_at_ms LIMIT 200",
            &[&cutoff, &beta_ttl],
        )
        .await?;
    drop(conn);
    let active = lock(&state.gateway.reservations).clone();
    for row in &rows {
        let reservation = Reservation {
            id: row.get(0),
            units: row.get(6),
        };
        if active.contains(&reservation.id) {
            continue;
        }
        let meta = LedgerMeta {
            account_id: row.get(1),
            request_id: row.get(2),
            idempotency_key: row.get(3),
            operation: row.get(4),
            model: row.get(5),
        };
        settle(state, &reservation, &meta, 0, None, "expired").await?;
    }
    Ok(())
}

fn route_name(path: &str) -> &'static str {
    match path {
        "/v1/gateway" => "/v1/gateway",
        "/v1/gateway/llm/complete" => "/v1/gateway/llm/complete",
        "/v2/gateway/llm/complete" => "/v2/gateway/llm/complete",
        "/v1/gateway/tts/speak" => "/v1/gateway/tts/speak",
        _ => "gateway",
    }
}

async fn handle(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    req: Request,
    expected: Option<GatewayOperation>,
    native: bool,
) -> Response {
    let ctx = DiagCtx {
        route: route_name(req.uri().path()),
        native,
        started_ms: now_ms(),
    };
    match run(state, headers, req, expected, ctx).await {
        Ok(result) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(result),
        )
            .into_response(),
        Err(failure) => failure.into_response(),
    }
}

async fn run(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    req: Request,
    expected: Option<GatewayOperation>,
    ctx: DiagCtx,
) -> Result<GatewayResult, GatewayFailure> {
    let body = match read_body(req, state.config.gateway_max_request_bytes).await {
        Ok(body) => body,
        Err(_) => {
            let failure = GatewayFailure::gateway(
                StatusCode::PAYLOAD_TOO_LARGE,
                GatewayErrorTag::PayloadTooLarge,
                "the request body exceeds the gateway limit",
                false,
                false,
            );
            return Err(fail(
                state,
                ctx,
                None,
                failure,
                "size",
                "request_body_limit",
            ));
        }
    };
    let session = if ctx.native {
        auth::require_completion_session(state, headers).await
    } else {
        auth::require_session(state, headers).await
    };
    let session = match session {
        Ok(session) => session,
        Err(_) => {
            let failure = GatewayFailure::gateway(
                StatusCode::UNAUTHORIZED,
                GatewayErrorTag::Unauthorized,
                "a valid session is required",
                false,
                false,
            );
            return Err(fail(state, ctx, None, failure, "auth", "unauthorized"));
        }
    };
    let beta = beta::account(&session.account_id);
    if state.kill_switch.load(Ordering::Relaxed) || (beta && !state.config.beta_inference_enabled) {
        let failure = GatewayFailure::gateway(
            StatusCode::SERVICE_UNAVAILABLE,
            GatewayErrorTag::KillSwitch,
            "the managed gateway is paused",
            true,
            false,
        );
        return Err(fail(state, ctx, None, failure, "kill_switch", "paused"));
    }
    let mut request: GatewayRequest = match serde_json::from_slice(&body) {
        Ok(request) => request,
        Err(_) => {
            let failure: GatewayFailure =
                ApiError::invalid_request("the request body is not a gateway request").into();
            return Err(fail(state, ctx, None, failure, "parse", "request_json"));
        }
    };
    if let Err(error) = request.validate() {
        let extra = validation_extra(&error, Some(&request), None);
        let failure: GatewayFailure = ApiError::contract(&error).into();
        emit_error(
            state,
            ctx,
            Some(&request),
            &failure,
            "validation",
            "request_contract",
            extra,
        );
        return Err(failure);
    }
    let input_matches = matches!(
        (&request.operation, &request.input),
        (
            GatewayOperation::LlmComplete,
            GatewayInput::LlmComplete { .. }
        ) | (GatewayOperation::TtsSpeak, GatewayInput::TtsSpeak { .. })
    );
    if !input_matches || expected.is_some_and(|expected| request.operation != expected) {
        let failure: GatewayFailure =
            ApiError::invalid_request("the operation does not match the route").into();
        return Err(fail(
            state,
            ctx,
            Some(&request),
            failure,
            "route",
            "operation_mismatch",
        ));
    }
    if session.account_id == beta::RELEASE_NOTES && !beta::release_request(&request) {
        let failure = ApiError::invalid_request(
            "release notes require a system and user message, no tools and maxTokens up to 4096",
        )
        .into();
        return Err(fail(
            state,
            ctx,
            Some(&request),
            failure,
            "validation",
            "release_notes",
        ));
    }
    if request.operation == GatewayOperation::LlmComplete
        && let Some(model) = &state.config.llm_model
    {
        request.model = model.clone();
    }
    if (beta
        && (request.operation != GatewayOperation::LlmComplete
            || request.model != crate::config::GO_MODEL))
        || !vendor(&state.config, request.operation)
            .models
            .iter()
            .any(|model| model == &request.model)
    {
        let failure = GatewayFailure::gateway(
            StatusCode::FORBIDDEN,
            GatewayErrorTag::ModelNotAllowed,
            "the model is not allowed for this operation",
            false,
            false,
        );
        return Err(fail(
            state,
            ctx,
            Some(&request),
            failure,
            "model",
            "model_not_allowed",
        ));
    }
    if let GatewayInput::LlmComplete { messages, .. } = &request.input
        && let Err(reason) = validate_conversation(messages)
    {
        let mut extra = Map::new();
        extra.insert("field".to_string(), json!("input.messages"));

        let failure: GatewayFailure = ApiError::invalid_request(reason).into();
        emit_error(
            state,
            ctx,
            Some(&request),
            &failure,
            "validation",
            "conversation",
            extra,
        );
        return Err(failure);
    }
    diagnostics::record(
        "gateway.request",
        Value::Object(diag_base(state, ctx, Some(&request), None)),
    );
    let key = format!("{}\n{}", session.account_id, request.idempotency_key);
    if let Some(result) = state.gateway.replayed(&key) {
        emit_response(
            state,
            ctx,
            &request,
            &result,
            None,
            Map::from_iter([("replayed".into(), json!(true))]),
        );
        return Ok(result);
    }
    if !session.is_subscribed() {
        let failure = GatewayFailure::gateway(
            StatusCode::PAYMENT_REQUIRED,
            GatewayErrorTag::QuotaExceeded,
            "the account has no active subscription",
            false,
            false,
        );
        return Err(fail(
            state,
            ctx,
            Some(&request),
            failure,
            "quota",
            "subscription_inactive",
        ));
    }
    let (concurrency_limit, request_limit) = match account_limits(state, &session.account_id).await
    {
        Ok(limits) => limits,
        Err(error) => {
            let failure: GatewayFailure = error.into();
            return Err(fail(
                state,
                ctx,
                Some(&request),
                failure,
                "internal",
                "account_limits",
            ));
        }
    };
    if !state.gateway.allow_rate(&session.account_id, request_limit) {
        let failure = GatewayFailure::gateway(
            StatusCode::TOO_MANY_REQUESTS,
            GatewayErrorTag::RateLimited,
            "the per-minute request limit is reached",
            true,
            false,
        );
        return Err(fail(
            state,
            ctx,
            Some(&request),
            failure,
            "rate_limit",
            "request_limit_per_minute",
        ));
    }
    let Some(concurrency) = state
        .gateway
        .acquire(&session.account_id, concurrency_limit)
    else {
        let failure = GatewayFailure::gateway(
            StatusCode::TOO_MANY_REQUESTS,
            GatewayErrorTag::RateLimited,
            "the concurrent request limit is reached",
            true,
            false,
        );
        return Err(fail(
            state,
            ctx,
            Some(&request),
            failure,
            "rate_limit",
            "concurrency_limit",
        ));
    };
    if !lock(&state.gateway.in_flight).insert(key.clone()) {
        let failure: GatewayFailure =
            ApiError::conflict("a request with this idempotency key is in flight")
                .retryable()
                .into();
        return Err(fail(
            state,
            ctx,
            Some(&request),
            failure,
            "conflict",
            "idempotency_in_flight",
        ));
    }
    let in_flight = InFlightGuard {
        runtime: state.gateway.clone(),
        key,
    };
    let conversation = headers
        .get("x-goofs-conversation")
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .unwrap_or(&request.request_id);
    let session_tag =
        crate::crypto::sha256_hex(format!("{}\n{conversation}", session.account_id).as_bytes());
    execute(
        state,
        &session.account_id,
        request,
        session_tag,
        ctx,
        in_flight,
        concurrency,
    )
    .await
}

async fn execute(
    state: &Arc<AppState>,
    account_id: &str,
    request: GatewayRequest,
    session_tag: String,
    ctx: DiagCtx,
    in_flight: InFlightGuard,
    concurrency: ConcurrencyGuard,
) -> Result<GatewayResult, GatewayFailure> {
    // Include dispatch delays: a task suspended after reservation must not start an expired call.
    let budget = if state.config.test_mode {
        state.config.upstream_timeout
    } else {
        std::time::Duration::from_millis(MAX_UPSTREAM_TIMEOUT_MS as u64)
    };
    let deadline = tokio::time::Instant::now() + budget;
    let beta = beta::account(account_id);
    let outcome = if beta {
        beta::reserve(state, account_id, &request, ctx.native, deadline).await
    } else {
        let (units, amount) = estimate_units(&request, &state.config);
        reserve(state, account_id, &request, units, amount).await
    };
    let reservation = match outcome {
        Ok(ReserveOutcome::Reserved(reservation)) => reservation,
        Ok(ReserveOutcome::Duplicate { reservation_id }) => {
            let failure: GatewayFailure =
                ApiError::conflict("this idempotency key was already charged")
                    .with_log_ref(reservation_id)
                    .into();
            return Err(fail(
                state,
                ctx,
                Some(&request),
                failure,
                "duplicate",
                "already_charged",
            ));
        }
        Ok(limit @ (ReserveOutcome::OverQuota | ReserveOutcome::DailyLimit)) => {
            let (message, reason) = if matches!(limit, ReserveOutcome::DailyLimit) {
                (
                    "this request exceeds the daily token limit",
                    "daily_token_limit",
                )
            } else {
                ("the account spend limit is reached", "spend_limit")
            };
            let failure = GatewayFailure::gateway(
                StatusCode::PAYMENT_REQUIRED,
                GatewayErrorTag::QuotaExceeded,
                message,
                false,
                false,
            );
            return Err(fail(state, ctx, Some(&request), failure, "quota", reason));
        }
        Err(error) => {
            let failure: GatewayFailure = error.into();
            return Err(fail(
                state,
                ctx,
                Some(&request),
                failure,
                "internal",
                "reserve_failed",
            ));
        }
    };
    lock(&state.gateway.reservations).insert(reservation.id.clone());
    let reservation_guard = ReservationGuard {
        runtime: state.gateway.clone(),
        id: reservation.id.clone(),
    };
    let (mut result_tx, result_rx) = oneshot::channel();
    let (cancel_tx, cancel_rx) = watch::channel(false);
    let cancel_key = format!("{account_id}\n{}", request.request_id);
    lock(&state.gateway.cancel).insert(cancel_key.clone(), cancel_tx.clone());

    // The call and its settlement outlive the request: a dropped client must not skip the ledger.
    let task_state = state.clone();
    let task_account = account_id.to_string();
    let native = ctx.native;
    tokio::spawn(async move {
        let mut cancel_rx = cancel_rx;
        let mut dispatched = false;
        let outcome = tokio::select! {
            biased;
            _ = tokio::time::sleep_until(deadline), if beta => {
                if dispatched {
                    Outcome::Finished(Err(UpstreamError {
                        status: StatusCode::BAD_GATEWAY,
                        retryable: false,
                        category: "transport",
                        reason: "timeout",
                        upstream_status: None,
                        bytes: None,
                    }))
                } else {
                    Outcome::NotDispatched
                }
            },
            result = async {
                dispatched = true;
                call_upstream(&task_state, &request, native, &session_tag).await
            } => Outcome::Finished(result),
            _ = result_tx.closed() => Outcome::ClientGone,
            signal = cancel_rx.changed() => if signal.is_ok() { Outcome::Cancelled } else { Outcome::ClientGone },
        };
        let response = finish_call(
            &task_state,
            &task_account,
            &request,
            &reservation,
            outcome,
            ctx,
        )
        .await;
        lock(&task_state.gateway.cancel).remove(&cancel_key);
        drop(reservation_guard);
        let key = in_flight.key.clone();
        drop(in_flight);
        if let Ok(result) = &response {
            task_state.gateway.remember(key, result);
        }
        drop(concurrency);
        let _ = result_tx.send(response);
    });

    match result_rx.await {
        Ok(Ok(result)) => Ok(result),
        Ok(Err(failure)) => Err(failure),
        Err(_) => {
            let failure: GatewayFailure =
                ApiError::internal("the gateway call ended without a result").into();
            emit_error(
                state,
                ctx,
                None,
                &failure,
                "internal",
                "task_lost",
                Map::new(),
            );
            Err(failure)
        }
    }
}

async fn finish_call(
    state: &AppState,
    account_id: &str,
    request: &GatewayRequest,
    reservation: &Reservation,
    outcome: Outcome,
    ctx: DiagCtx,
) -> Result<GatewayResult, GatewayFailure> {
    let meta = LedgerMeta::from_request(account_id, request);
    let beta = beta::account(account_id);
    let settled = match outcome {
        Outcome::Finished(Ok(upstream)) => match build_result(request, upstream, ctx.native) {
            Ok(BuiltResult {
                result,
                units,
                vendor_reported,
                cached_input_tokens,
                cache_invalid,
            }) => {
                let units = if beta {
                    beta::settle(state, reservation, &meta, Some(&result.usage), "completed")
                        .await?
                } else {
                    settle(
                        state,
                        reservation,
                        &meta,
                        units,
                        vendor_reported,
                        "completed",
                    )
                    .await?;
                    units
                };
                let mut extra = Map::new();
                extra.insert("reservedUnits".to_string(), json!(reservation.units));
                extra.insert("settledUnits".to_string(), json!(units));
                extra.insert(
                    "vendorReported".to_string(),
                    json!(vendor_reported.is_some()),
                );
                if let Some(cached) = cached_input_tokens {
                    extra.insert("cachedInputTokens".to_string(), json!(cached));
                }
                if let Some(reason) = cache_invalid {
                    extra.insert("cacheInvalid".to_string(), json!(reason));
                }
                emit_response(state, ctx, request, &result, Some(&reservation.id), extra);
                return Ok(result);
            }
            Err(error) => {
                settle(
                    state,
                    reservation,
                    &meta,
                    0,
                    None,
                    "invalid_vendor_response",
                )
                .await?;
                let failure = GatewayFailure::gateway(
                    StatusCode::BAD_GATEWAY,
                    GatewayErrorTag::UpstreamFailed,
                    "the vendor returned an unusable response (invalid_vendor_response)",
                    false,
                    false,
                )
                .with_log_ref(reservation.id.clone());
                let mut extra = error.validation.unwrap_or_default();
                extra.insert("reservedUnits".to_string(), json!(reservation.units));
                emit_error(
                    state,
                    ctx,
                    Some(request),
                    &failure,
                    error.category,
                    error.reason,
                    extra,
                );
                failure
            }
        },
        Outcome::NotDispatched => {
            let units = beta::settle(state, reservation, &meta, None, "not_dispatched").await?;
            let failure = GatewayFailure::gateway(
                StatusCode::SERVICE_UNAVAILABLE,
                GatewayErrorTag::UpstreamFailed,
                "The gateway timed out before dispatch.",
                false,
                units != 0,
            )
            .with_log_ref(reservation.id.clone());
            return Err(fail(
                state,
                ctx,
                Some(request),
                failure,
                "transport",
                "not_dispatched",
            ));
        }
        Outcome::Finished(Err(error)) => {
            let reason = error.reason;
            let upstream_status = error.upstream_status;
            let retryable = error.retryable;
            let status = error.status;
            settle(state, reservation, &meta, 0, None, reason).await?;
            let message = match (reason, upstream_status) {
                ("vendor_not_configured", _) => "the vendor is not configured".to_string(),
                (reason, Some(upstream_status)) => {
                    format!("the vendor call failed ({reason}, status {upstream_status})")
                }
                (reason, None) => format!("the vendor call failed ({reason})"),
            };
            let failure = GatewayFailure::gateway(
                status,
                GatewayErrorTag::UpstreamFailed,
                message,
                retryable,
                false,
            )
            .with_log_ref(reservation.id.clone());
            let mut extra = Map::new();
            extra.insert("reservedUnits".to_string(), json!(reservation.units));
            extra.insert("upstreamStatus".to_string(), json!(upstream_status));
            extra.insert("bytes".to_string(), json!(error.bytes));
            emit_error(
                state,
                ctx,
                Some(request),
                &failure,
                error.category,
                reason,
                extra,
            );
            failure
        }
        Outcome::ClientGone | Outcome::Cancelled => {
            settle(state, reservation, &meta, 0, None, "cancelled").await?;
            let failure = GatewayFailure::gateway(
                StatusCode::from_u16(499).unwrap_or(StatusCode::BAD_REQUEST),
                GatewayErrorTag::Cancelled,
                "the call was cancelled before the vendor answered",
                false,
                false,
            )
            .with_log_ref(reservation.id.clone());
            let mut extra = Map::new();
            extra.insert("reservedUnits".to_string(), json!(reservation.units));
            emit_error(
                state,
                ctx,
                Some(request),
                &failure,
                "cancelled",
                "cancelled",
                extra,
            );
            failure
        }
    };
    let mut failure = settled.with_log_ref(reservation.id.clone());
    if beta {
        let GatewayFailure::Gateway { body, .. } = &mut failure;
        body.charged = true;
        body.retryable = false;
    }
    Err(failure)
}

async fn reserve(
    state: &AppState,
    account_id: &str,
    request: &GatewayRequest,
    units: i64,
    amount: i64,
) -> Result<ReserveOutcome, ApiError> {
    let now = now_ms();
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    ensure_usage_account(&tx, &state.config, account_id, now).await?;
    let (limit, used, reserved) = lock_usage_account(&tx, account_id, now).await?;
    // A key that was already charged is never charged again, even across a restart.
    let charged = tx
        .query_opt(
            "SELECT r.reservation_id FROM usage_ledger r
             JOIN usage_ledger s ON s.reservation_id = r.reservation_id AND s.kind = 'settle'
             WHERE r.account_id = $1 AND r.idempotency_key = $2 AND r.kind = 'reserve' AND s.units > 0
             LIMIT 1",
            &[&account_id, &request.idempotency_key],
        )
        .await?;
    if let Some(row) = charged {
        return Ok(ReserveOutcome::Duplicate {
            reservation_id: row.get(0),
        });
    }
    if limit.is_some_and(|limit| used + reserved + amount > limit) {
        return Ok(ReserveOutcome::OverQuota);
    }
    let meta = LedgerMeta::from_request(account_id, request);
    let reservation_id = new_id();
    insert_entry(
        &tx,
        "reserve",
        &reservation_id,
        &meta,
        units,
        None,
        amount,
        "worst_case",
        now,
    )
    .await?;
    tx.execute(
        "UPDATE usage_accounts SET reserved_micro_cents = reserved_micro_cents + $2, updated_at_ms = $3
         WHERE account_id = $1",
        &[&account_id, &amount, &now],
    )
    .await?;
    tx.commit().await?;
    Ok(ReserveOutcome::Reserved(Reservation {
        id: reservation_id,
        units,
    }))
}

/// The price of one unit of an operation, in microcents.
fn price_per_unit(config: &Config, operation: GatewayOperation) -> i64 {
    match operation {
        GatewayOperation::LlmComplete => config.llm.price_micro_cents_per_unit,
        GatewayOperation::TtsSpeak => config.tts.price_micro_cents_per_unit,
    }
}

/// Creates the usage row of an account when it is missing.
async fn ensure_usage_account(
    tx: &tokio_postgres::Transaction<'_>,
    config: &Config,
    account_id: &str,
    now: i64,
) -> Result<(), tokio_postgres::Error> {
    tx.execute(
        "INSERT INTO usage_accounts (account_id, spend_limit_micro_cents, period_started_ms,
           concurrency_limit, request_limit_per_minute, updated_at_ms)
         VALUES ($1, $2, $3, $4, $5, $3) ON CONFLICT (account_id) DO NOTHING",
        &[
            &account_id,
            &config.spend_limit_micro_cents,
            &now,
            &config.concurrency_limit,
            &config.request_limit_per_minute,
        ],
    )
    .await?;
    Ok(())
}

/// Locks the usage row of an account and starts a new period when the old one ran out.
async fn lock_usage_account(
    tx: &tokio_postgres::Transaction<'_>,
    account_id: &str,
    now: i64,
) -> Result<(Option<i64>, i64, i64), tokio_postgres::Error> {
    let row = tx
        .query_one(
            "SELECT spend_limit_micro_cents, spend_used_micro_cents, reserved_micro_cents, period_started_ms
             FROM usage_accounts WHERE account_id = $1 FOR UPDATE",
            &[&account_id],
        )
        .await?;
    let limit: Option<i64> = row.get(0);
    let mut used: i64 = row.get(1);
    let reserved: i64 = row.get(2);
    let period_started_ms: i64 = row.get(3);
    if now - period_started_ms >= PERIOD_MS {
        used = 0;
        tx.execute(
            "UPDATE usage_accounts SET spend_used_micro_cents = 0, period_started_ms = $2 WHERE account_id = $1",
            &[&account_id, &now],
        )
        .await?;
    }
    Ok((limit, used, reserved))
}

/// Reserves the worst case of a call. The same idempotency key reserves once.
async fn reserve_usage(
    state: &AppState,
    account_id: &str,
    request: &UsageReserveRequest,
) -> Result<UsageReserveResponse, ApiError> {
    let now = now_ms();
    let units = request.estimated_units.clamp(0, 100_000_000);
    let amount = units.saturating_mul(price_per_unit(&state.config, request.operation));
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    ensure_usage_account(&tx, &state.config, account_id, now).await?;
    let existing = tx
        .query_opt(
            "SELECT entry_id, units FROM usage_ledger
             WHERE account_id = $1 AND idempotency_key = $2 AND kind = 'reserve'
             ORDER BY created_at_ms LIMIT 1",
            &[&account_id, &request.idempotency_key],
        )
        .await?;
    if let Some(row) = existing {
        let reservation_id: String = row.get(0);
        let reserved_units: i64 = row.get(1);
        tx.commit().await?;
        return Ok(UsageReserveResponse {
            reservation_id,
            reserved_units,
            expires_at_ms: now + state.config.reservation_ttl_ms,
        });
    }
    let (limit, used, reserved) = lock_usage_account(&tx, account_id, now).await?;
    if limit.is_some_and(|limit| used + reserved + amount > limit) {
        return Err(ApiError::new(
            StatusCode::PAYMENT_REQUIRED,
            ProtocolErrorTag::QuotaExceeded,
            "the account spend limit is reached",
        ));
    }
    let meta = LedgerMeta {
        account_id: account_id.to_string(),
        request_id: request.request_id.clone(),
        idempotency_key: request.idempotency_key.clone(),
        operation: operation_name(request.operation).to_string(),
        model: "unspecified".to_string(),
    };
    let reservation_id = new_id();
    insert_entry(
        &tx,
        "reserve",
        &reservation_id,
        &meta,
        units,
        None,
        amount,
        "worst_case",
        now,
    )
    .await?;
    tx.execute(
        "UPDATE usage_accounts SET reserved_micro_cents = reserved_micro_cents + $2, updated_at_ms = $3
         WHERE account_id = $1",
        &[&account_id, &amount, &now],
    )
    .await?;
    tx.commit().await?;
    Ok(UsageReserveResponse {
        reservation_id,
        reserved_units: units,
        expires_at_ms: now + state.config.reservation_ttl_ms,
    })
}

/// Closes a reservation with the units actually charged and refunds the rest, in one transaction.
async fn settle(
    state: &AppState,
    reservation: &Reservation,
    meta: &LedgerMeta,
    units: i64,
    vendor_reported: Option<i64>,
    reason: &'static str,
) -> Result<(), ApiError> {
    if beta::account(&meta.account_id) {
        return beta::settle(state, reservation, meta, None, reason)
            .await
            .map(|_| ());
    }
    match settle_reservation(
        state,
        &meta.account_id,
        &reservation.id,
        units,
        vendor_reported,
        reason,
    )
    .await
    {
        Ok(_) => Ok(()),
        // A reservation that is gone was settled or swept before.
        Err(error) if error.status() == StatusCode::NOT_FOUND => Ok(()),
        Err(error) => Err(error),
    }
}

/// A reservation row of the ledger, locked for the transaction.
struct LockedReservation {
    meta: LedgerMeta,
    units: i64,
    amount: i64,
}

/// Locks the reserve entry of a reservation and checks that the account owns it.
async fn lock_reservation(
    tx: &tokio_postgres::Transaction<'_>,
    account_id: &str,
    reservation_id: &str,
) -> Result<LockedReservation, ApiError> {
    let row = tx
        .query_opt(
            "SELECT account_id, request_id, idempotency_key, operation, model, units, amount_micro_cents
             FROM usage_ledger WHERE reservation_id = $1 AND kind = 'reserve' FOR UPDATE",
            &[&reservation_id],
        )
        .await?;
    let Some(row) = row else {
        return Err(ApiError::not_found("unknown reservation"));
    };
    let owner: String = row.get(0);
    if owner != account_id {
        return Err(ApiError::not_found("unknown reservation"));
    }
    Ok(LockedReservation {
        meta: LedgerMeta {
            account_id: owner,
            request_id: row.get(1),
            idempotency_key: row.get(2),
            operation: row.get(3),
            model: row.get(4),
        },
        units: row.get(5),
        amount: row.get(6),
    })
}

/// The share of a reserved amount that belongs to some units of the reservation.
fn share(amount: i64, total: i64, units: i64) -> i64 {
    if total > 0 {
        (i128::from(amount) * i128::from(units) / i128::from(total)) as i64
    } else {
        0
    }
}

/// Builds the contract entry of a ledger row.
fn ledger_entry(
    meta: &LedgerMeta,
    row: &tokio_postgres::Row,
    kind: UsageLedgerKind,
) -> UsageLedgerEntry {
    UsageLedgerEntry {
        entry_id: row.get(0),
        account_id: meta.account_id.clone(),
        request_id: meta.request_id.clone(),
        idempotency_key: meta.idempotency_key.clone(),
        kind,
        reservation_id: Some(row.get::<_, String>(4)),
        units: row.get(1),
        vendor_reported_units: row.get(2),
        created_at_ms: row.get(3),
    }
}

/// Settles a reservation of the account. A settled reservation is never settled twice.
async fn settle_reservation(
    state: &AppState,
    account_id: &str,
    reservation_id: &str,
    units: i64,
    vendor_reported: Option<i64>,
    reason: &'static str,
) -> Result<UsageLedgerEntry, ApiError> {
    let now = now_ms();
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    let reservation = lock_reservation(&tx, account_id, reservation_id).await?;
    let existing = tx
        .query_opt(
            "SELECT entry_id, units, vendor_reported_units, created_at_ms, reservation_id
             FROM usage_ledger WHERE reservation_id = $1 AND kind = 'settle'",
            &[&reservation_id],
        )
        .await?;
    if let Some(row) = existing {
        let entry = ledger_entry(&reservation.meta, &row, UsageLedgerKind::Settle);
        tx.commit().await?;
        return Ok(entry);
    }
    let actual = units.clamp(0, reservation.units);
    let actual_amount = share(reservation.amount, reservation.units, actual);
    insert_entry(
        &tx,
        "settle",
        reservation_id,
        &reservation.meta,
        actual,
        vendor_reported,
        actual_amount,
        reason,
        now,
    )
    .await?;
    if reservation.units > actual {
        insert_entry(
            &tx,
            "refund",
            reservation_id,
            &reservation.meta,
            reservation.units - actual,
            None,
            reservation.amount - actual_amount,
            reason,
            now,
        )
        .await?;
    }
    tx.execute(
        "UPDATE usage_accounts
         SET reserved_micro_cents = reserved_micro_cents - $2,
             spend_used_micro_cents = spend_used_micro_cents + $3,
             updated_at_ms = $4
         WHERE account_id = $1",
        &[
            &reservation.meta.account_id,
            &reservation.amount,
            &actual_amount,
            &now,
        ],
    )
    .await?;
    let row = tx
        .query_one(
            "SELECT entry_id, units, vendor_reported_units, created_at_ms, reservation_id
             FROM usage_ledger WHERE reservation_id = $1 AND kind = 'settle'",
            &[&reservation_id],
        )
        .await?;
    let entry = ledger_entry(&reservation.meta, &row, UsageLedgerKind::Settle);
    tx.commit().await?;
    Ok(entry)
}

/// Refunds a reservation: the whole reservation when nothing was settled, the rest otherwise.
async fn refund_reservation(
    state: &AppState,
    account_id: &str,
    reservation_id: &str,
    reason: &'static str,
) -> Result<UsageLedgerEntry, ApiError> {
    let now = now_ms();
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    let reservation = lock_reservation(&tx, account_id, reservation_id).await?;
    let existing = tx
        .query_opt(
            "SELECT entry_id, units, vendor_reported_units, created_at_ms, reservation_id
             FROM usage_ledger WHERE reservation_id = $1 AND kind = 'refund'",
            &[&reservation_id],
        )
        .await?;
    if let Some(row) = existing {
        let entry = ledger_entry(&reservation.meta, &row, UsageLedgerKind::Refund);
        tx.commit().await?;
        return Ok(entry);
    }
    let settled = tx
        .query_opt(
            "SELECT units FROM usage_ledger WHERE reservation_id = $1 AND kind = 'settle'",
            &[&reservation_id],
        )
        .await?;
    let Some(settled) = settled else {
        // Nothing was charged yet: the whole reservation goes back.
        insert_entry(
            &tx,
            "settle",
            reservation_id,
            &reservation.meta,
            0,
            None,
            0,
            reason,
            now,
        )
        .await?;
        insert_entry(
            &tx,
            "refund",
            reservation_id,
            &reservation.meta,
            reservation.units,
            None,
            reservation.amount,
            reason,
            now,
        )
        .await?;
        tx.execute(
            "UPDATE usage_accounts
             SET reserved_micro_cents = reserved_micro_cents - $2,
                 updated_at_ms = $3
             WHERE account_id = $1",
            &[&reservation.meta.account_id, &reservation.amount, &now],
        )
        .await?;
        let row = tx
            .query_one(
                "SELECT entry_id, units, vendor_reported_units, created_at_ms, reservation_id
                 FROM usage_ledger WHERE reservation_id = $1 AND kind = 'refund'",
                &[&reservation_id],
            )
            .await?;
        let entry = ledger_entry(&reservation.meta, &row, UsageLedgerKind::Refund);
        tx.commit().await?;
        return Ok(entry);
    };
    let settled_units: i64 = settled.get(0);
    let refunded_units = reservation.units - settled_units;
    if refunded_units <= 0 {
        return Err(ApiError::conflict("the reservation has nothing to refund"));
    }
    let refunded_amount =
        reservation.amount - share(reservation.amount, reservation.units, settled_units);
    insert_entry(
        &tx,
        "refund",
        reservation_id,
        &reservation.meta,
        refunded_units,
        None,
        refunded_amount,
        reason,
        now,
    )
    .await?;
    tx.execute(
        "UPDATE usage_accounts
         SET reserved_micro_cents = reserved_micro_cents - $2,
             updated_at_ms = $3
         WHERE account_id = $1",
        &[&reservation.meta.account_id, &refunded_amount, &now],
    )
    .await?;
    let row = tx
        .query_one(
            "SELECT entry_id, units, vendor_reported_units, created_at_ms, reservation_id
             FROM usage_ledger WHERE reservation_id = $1 AND kind = 'refund'",
            &[&reservation_id],
        )
        .await?;
    let entry = ledger_entry(&reservation.meta, &row, UsageLedgerKind::Refund);
    tx.commit().await?;
    Ok(entry)
}

#[allow(clippy::too_many_arguments)]
async fn insert_entry(
    tx: &tokio_postgres::Transaction<'_>,
    kind: &str,
    reservation_id: &str,
    meta: &LedgerMeta,
    units: i64,
    vendor_reported: Option<i64>,
    amount: i64,
    reason: &str,
    now: i64,
) -> Result<(), tokio_postgres::Error> {
    tx.execute(
        "INSERT INTO usage_ledger (entry_id, account_id, request_id, idempotency_key, kind,
           reservation_id, operation, model, units, vendor_reported_units, amount_micro_cents, reason, created_at_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)",
        &[
            &new_id(),
            &meta.account_id,
            &meta.request_id,
            &meta.idempotency_key,
            &kind,
            &reservation_id,
            &meta.operation,
            &meta.model,
            &units,
            &vendor_reported,
            &amount,
            &reason,
            &now,
        ],
    )
    .await?;
    Ok(())
}

pub(crate) async fn quota_status(
    state: &AppState,
    account_id: &str,
) -> Result<QuotaStatusResponse, ApiError> {
    let now = now_ms();
    let conn = state.db.conn().await?;
    let row = conn
        .client()
        .query_opt(
            "SELECT spend_limit_micro_cents, spend_used_micro_cents, period_started_ms,
                    concurrency_limit, request_limit_per_minute
             FROM usage_accounts WHERE account_id = $1",
            &[&account_id],
        )
        .await?;
    let (limit, used, period_started_ms, concurrency, rate) = match row {
        Some(row) => (
            row.get::<_, Option<i64>>(0),
            row.get::<_, i64>(1),
            row.get::<_, i64>(2),
            row.get::<_, i64>(3),
            row.get::<_, i64>(4),
        ),
        None => (
            Some(state.config.spend_limit_micro_cents),
            0,
            now,
            state.config.concurrency_limit,
            state.config.request_limit_per_minute,
        ),
    };
    let used = if now - period_started_ms >= PERIOD_MS {
        0
    } else {
        used
    };
    let beta = beta::account(account_id);
    let (limit, used) = if beta {
        let spend = beta::spend(conn.client(), &state.config, account_id, now).await?;
        (Some(beta::monthly_limit(account_id)), spend.user)
    } else {
        (limit, used)
    };
    let quota = QuotaStatusResponse {
        spend_limit_cents: limit.map(|micro| micro.div_euclid(1_000_000)),
        spend_used_cents: (used + 999_999).div_euclid(1_000_000).min(100_000_000),
        concurrency_limit: concurrency,
        request_limit_per_minute: rate,
        kill_switch: state.kill_switch.load(Ordering::Relaxed)
            || (beta && !state.config.beta_inference_enabled),
    };
    if quota.validate().is_err() {
        return Err(ApiError::internal(
            "the quota status is outside the contract",
        ));
    }
    Ok(quota)
}

/// The effective concurrency and per-minute request caps of an account.
async fn account_limits(state: &AppState, account_id: &str) -> Result<(i64, i64), ApiError> {
    let conn = state.db.conn().await?;
    let row = conn
        .client()
        .query_opt(
            "SELECT concurrency_limit, request_limit_per_minute
             FROM usage_accounts WHERE account_id = $1",
            &[&account_id],
        )
        .await?;
    Ok(match row {
        Some(row) => (row.get(0), row.get(1)),
        None => (
            state.config.concurrency_limit,
            state.config.request_limit_per_minute,
        ),
    })
}

fn vendor(config: &Config, operation: GatewayOperation) -> &VendorConfig {
    match operation {
        GatewayOperation::LlmComplete => &config.llm,
        GatewayOperation::TtsSpeak => &config.tts,
    }
}

fn operation_name(operation: GatewayOperation) -> &'static str {
    match operation {
        GatewayOperation::LlmComplete => "llm.complete",
        GatewayOperation::TtsSpeak => "tts.speak",
    }
}

fn decode_kind(value: &str) -> UsageLedgerKind {
    serde_json::from_value(serde_json::Value::String(value.to_string()))
        .unwrap_or(UsageLedgerKind::Reserve)
}

pub(crate) fn estimate_tokens(text: &str) -> i64 {
    (text.chars().count() as i64 + 2) / 3 + 4
}

fn json_chars(value: &serde_json::Value) -> usize {
    serde_json::to_string(value)
        .map(|text| text.chars().count())
        .unwrap_or(0)
}

fn tool_call_chars(call: &GatewayToolCall) -> usize {
    call.id.as_deref().map_or(0, |id| id.chars().count())
        + call.name.chars().count()
        + json_chars(&call.arguments)
}

fn tool_schema_chars(tools: &[GatewayTool]) -> usize {
    tools
        .iter()
        .map(|tool| {
            tool.name.chars().count()
                + tool.description.as_deref().unwrap_or("").chars().count()
                + json_chars(&tool.parameters)
        })
        .sum()
}

fn estimate_llm_input(messages: &[GatewayMessage], tools: &[GatewayTool]) -> i64 {
    let message_tokens: i64 = messages
        .iter()
        .map(|message| {
            let linkage: usize = message
                .tool_call_id
                .as_deref()
                .map_or(0, |id| id.chars().count())
                + message
                    .tool_calls
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .map(tool_call_chars)
                    .sum::<usize>();
            estimate_tokens(&message.content) + (linkage as i64 + 2) / 3
        })
        .sum();
    message_tokens + (tool_schema_chars(tools) as i64 + 2) / 3
}

/// Worst-case units of a call and their price. Input tokens are over-estimated on purpose.
fn estimate_units(request: &GatewayRequest, config: &Config) -> (i64, i64) {
    let (units, price) = match &request.input {
        GatewayInput::LlmComplete { messages, tools } => {
            let input = estimate_llm_input(messages, tools.as_deref().unwrap_or_default());
            let output = request
                .max_tokens
                .unwrap_or(config.llm_max_output_tokens)
                .clamp(1, config.llm_max_output_tokens);
            (input + output, config.llm.price_micro_cents_per_unit)
        }
        GatewayInput::TtsSpeak { text, .. } => (
            text.chars().count() as i64,
            config.tts.price_micro_cents_per_unit,
        ),
    };
    (units, units * price)
}

fn build_error(category: &'static str, reason: &'static str) -> BuildError {
    BuildError {
        category,
        reason,
        validation: None,
    }
}

struct BuiltResult {
    result: GatewayResult,
    units: i64,
    vendor_reported: Option<i64>,
    cached_input_tokens: Option<i64>,
    cache_invalid: Option<&'static str>,
}

struct VendorFigure {
    units: Option<i64>,
    cached_input_tokens: Option<i64>,
    cache_invalid: Option<&'static str>,
}

/// Turns a vendor response into the contract result, the units to charge and the vendor figure.
fn build_result(
    request: &GatewayRequest,
    upstream: UpstreamOutput,
    native: bool,
) -> Result<BuiltResult, BuildError> {
    let (output, usage, units, vendor, finish_reason) = match (upstream, &request.input) {
        (
            UpstreamOutput::Llm {
                text,
                tool_calls,
                finish,
                input_tokens,
                output_tokens,
                cache,
            },
            GatewayInput::LlmComplete { messages, tools },
        ) => {
            let estimated = input_tokens.is_none() || output_tokens.is_none();
            let input = input_tokens.unwrap_or_else(|| {
                estimate_llm_input(messages, tools.as_deref().unwrap_or_default())
            });
            let (cached_input_tokens, cache_invalid) = match cache {
                CacheReport::Tokens(tokens) if tokens < 0 => (Some(tokens), Some("negative")),
                CacheReport::Tokens(_) if input_tokens.is_none() => (None, None),
                CacheReport::Tokens(tokens) if tokens > input => {
                    (Some(tokens), Some("above_prompt"))
                }
                CacheReport::Tokens(tokens) => (Some(tokens), None),
                CacheReport::Invalid(reason) => (None, Some(reason)),
                CacheReport::Absent => (None, None),
            };
            let output_tokens = output_tokens.unwrap_or_else(|| {
                let tool_chars: usize = tool_calls.iter().map(tool_call_chars).sum();
                estimate_tokens(&text) + (tool_chars as i64 + 2) / 3
            });
            let (text, finish) = if text.chars().count() > MAX_LLM_OUTPUT_CHARS {
                (
                    text.chars().take(MAX_LLM_OUTPUT_CHARS).collect::<String>(),
                    GatewayFinishReason::Length,
                )
            } else {
                (text, finish)
            };
            let mut tool_calls = tool_calls;
            if !native {
                for call in &mut tool_calls {
                    call.id = None;
                }
            }
            if input < 0 || output_tokens < 0 {
                return Err(build_error("usage", "negative_usage"));
            }
            let Some(units) = input.checked_add(output_tokens) else {
                return Err(build_error("usage", "usage_overflow"));
            };
            (
                GatewayOutput::LlmComplete {
                    text,
                    tool_calls: (!tool_calls.is_empty()).then_some(tool_calls),
                },
                GatewayUsage {
                    input_tokens: Some(input),
                    output_tokens: Some(output_tokens),
                    characters: None,
                    estimated,
                },
                units,
                VendorFigure {
                    units: (!estimated).then_some(units),
                    cached_input_tokens,
                    cache_invalid,
                },
                finish,
            )
        }
        (
            UpstreamOutput::Tts {
                audio_url,
                duration_ms,
                characters,
            },
            GatewayInput::TtsSpeak { text, .. },
        ) => {
            let (units, estimated) = match characters {
                Some(characters) => (characters, false),
                None => (text.chars().count() as i64, true),
            };
            (
                GatewayOutput::TtsSpeak {
                    audio_url: Some(audio_url),
                    duration_ms,
                },
                GatewayUsage {
                    input_tokens: None,
                    output_tokens: None,
                    characters: Some(units),
                    estimated,
                },
                units,
                VendorFigure {
                    units: (!estimated).then_some(units),
                    cached_input_tokens: None,
                    cache_invalid: None,
                },
                GatewayFinishReason::Stop,
            )
        }
        _ => return Err(build_error("invalid_response", "operation_mismatch")),
    };
    let result = GatewayResult {
        request_id: request.request_id.clone(),
        output,
        usage,
        finish_reason,
    };
    if let Err(error) = result.validate() {
        let category = if error.path.starts_with("usage") {
            "usage"
        } else {
            "validation"
        };
        let reason = if category == "usage" {
            "invalid_usage"
        } else {
            "result_contract"
        };
        return Err(BuildError {
            category,
            reason,
            validation: Some(validation_extra(&error, Some(request), Some(&result))),
        });
    }
    Ok(BuiltResult {
        result,
        units,
        vendor_reported: vendor.units,
        cached_input_tokens: vendor.cached_input_tokens,
        cache_invalid: vendor.cache_invalid,
    })
}

fn vendor_url(
    vendor: &VendorConfig,
    state: &AppState,
    fake_path: &str,
    path: &str,
) -> Result<String, UpstreamError> {
    let base = match (&vendor.base_url, state.config.fake_upstream) {
        (Some(base), _) => base.clone(),
        (None, true) => format!("{}{fake_path}", state.origin),
        (None, false) => return Err(UpstreamError::not_configured()),
    };
    let base = base.trim_end_matches('/');
    if base.ends_with("/v1")
        && let Some(rest) = path.strip_prefix("/v1")
    {
        return Ok(format!("{base}{rest}"));
    }
    Ok(format!("{base}{path}"))
}

async fn call_upstream(
    state: &AppState,
    request: &GatewayRequest,
    native: bool,
    session_tag: &str,
) -> Result<UpstreamOutput, UpstreamError> {
    match &request.input {
        GatewayInput::LlmComplete { messages, tools } => {
            call_llm(
                state,
                request,
                messages,
                tools.as_deref().unwrap_or_default(),
                native,
                session_tag,
            )
            .await
        }
        GatewayInput::TtsSpeak { text, voice } => {
            call_tts(state, request, text, voice.as_deref()).await
        }
    }
}

fn llm_body(
    state: &AppState,
    request: &GatewayRequest,
    messages: &[GatewayMessage],
    tools: &[GatewayTool],
    native: bool,
) -> (Value, i64) {
    let max_tokens = request
        .max_tokens
        .unwrap_or(state.config.llm_max_output_tokens)
        .clamp(1, state.config.llm_max_output_tokens);
    let mut body = serde_json::json!({
        "model": request.model,
        "messages": messages.iter().map(openai_message).collect::<Vec<_>>(),
        "max_tokens": max_tokens,
        "stream": false,
    });
    // DeepSeek-Flash defaults to thinking, but v2 cannot replay reasoning across tool turns.
    if state.config.opencode_go {
        body["thinking"] = json!({"type": "disabled"});
    } else if native && request.model.eq_ignore_ascii_case("DeepSeek-Flash") {
        body["reasoning_effort"] = serde_json::json!("none");
    } else if let Some(effort) = &state.config.llm_reasoning_effort {
        body["reasoning_effort"] = serde_json::Value::String(effort.clone());
    }
    if !tools.is_empty() {
        body["tools"] = serde_json::Value::Array(
            tools
                .iter()
                .map(|tool| {
                    serde_json::json!({
                        "type": "function",
                        "function": {
                            "name": tool.name,
                            "description": tool.description.clone().unwrap_or_default(),
                            "parameters": tool.parameters,
                        }
                    })
                })
                .collect(),
        );
    }
    (body, max_tokens)
}

async fn call_llm(
    state: &AppState,
    request: &GatewayRequest,
    messages: &[GatewayMessage],
    tools: &[GatewayTool],
    native: bool,
    session_tag: &str,
) -> Result<UpstreamOutput, UpstreamError> {
    let vendor = &state.config.llm;
    let url = vendor_url(vendor, state, "/test/upstream/llm", "/v1/chat/completions")?;
    let (body, _) = llm_body(state, request, messages, tools, native);
    let mut call = state.http.post(url).json(&body);
    if state.config.opencode_go {
        call = call
            .header(
                "user-agent",
                concat!("goofs-server/", env!("CARGO_PKG_VERSION")),
            )
            .header("x-opencode-session", session_tag);
    }
    if let Some(key) = &vendor.api_key {
        call = call.bearer_auth(key);
    }
    let response = call
        .send()
        .await
        .map_err(|error| UpstreamError::transport(&error))?;
    if !response.status().is_success() {
        return Err(UpstreamError::rejected(response.status()));
    }
    let bytes = read_upstream(response).await?;
    let parsed: LlmResponse = serde_json::from_slice(&bytes)
        .map_err(|_| UpstreamError::invalid("parse", Some(bytes.len())))?;
    let LlmResponse { choices, usage } = parsed;
    let Some(choice) = choices.into_iter().next() else {
        return Err(UpstreamError::invalid("envelope", Some(bytes.len())));
    };
    let finish_reason = choice.finish_reason;
    let reasoning_chars = choice
        .message
        .as_ref()
        .and_then(|message| message.reasoning_content.as_deref())
        .map(|text| text.chars().count())
        .unwrap_or(0);
    if native && reasoning_chars > 0 {
        return Err(UpstreamError::unsupported_continuation(Some(bytes.len())));
    }
    let mut tool_calls = Vec::new();
    let mut seen_ids = HashSet::new();
    if let Some(message) = choice.message.as_ref() {
        for raw in &message.tool_calls {
            if tool_calls.len() >= 64 {
                return Err(UpstreamError::invalid("invalid_tool", Some(bytes.len())));
            }
            let id = match raw.id.as_deref() {
                Some(id) if !id.trim().is_empty() && id.chars().count() <= 256 => {
                    Some(id.to_string())
                }
                Some(_) => return Err(UpstreamError::invalid("invalid_tool", Some(bytes.len()))),
                None => None,
            };
            if native && id.is_none() {
                return Err(UpstreamError::invalid("invalid_tool", Some(bytes.len())));
            }
            if let Some(id) = id.as_deref()
                && !seen_ids.insert(id.to_string())
            {
                return Err(UpstreamError::invalid("invalid_tool", Some(bytes.len())));
            }
            let Some(name) = raw
                .function
                .as_ref()
                .and_then(|function| function.name.as_deref())
                .filter(|name| !name.trim().is_empty())
            else {
                return Err(UpstreamError::invalid("invalid_tool", Some(bytes.len())));
            };
            let arguments = match raw
                .function
                .as_ref()
                .and_then(|function| function.arguments.as_ref())
            {
                None => return Err(UpstreamError::invalid("invalid_tool", Some(bytes.len()))),
                Some(serde_json::Value::String(text)) => {
                    serde_json::from_str::<serde_json::Value>(text)
                        .map_err(|_| UpstreamError::invalid("invalid_tool", Some(bytes.len())))?
                }
                Some(other) => other.clone(),
            };
            if !arguments.is_object() {
                return Err(UpstreamError::invalid("invalid_tool", Some(bytes.len())));
            }
            tool_calls.push(GatewayToolCall {
                id,
                name: name.to_string(),
                arguments,
            });
        }
    }
    let text = choice
        .message
        .and_then(|message| message.content)
        .unwrap_or_default();
    if native && finish_reason.as_deref() == Some("tool_calls") && tool_calls.is_empty() {
        return Err(UpstreamError::invalid("invalid_tool", Some(bytes.len())));
    }
    if text.trim().is_empty() && tool_calls.is_empty() {
        return Err(UpstreamError::invalid(
            "invalid_response",
            Some(bytes.len()),
        ));
    }
    let finish = match finish_reason.as_deref() {
        Some("length") => GatewayFinishReason::Length,
        _ => GatewayFinishReason::Stop,
    };
    let (input_tokens, output_tokens, cache) = match usage {
        Some(usage) => (
            usage.prompt_tokens,
            usage.completion_tokens,
            usage.cache_report(),
        ),
        None => (None, None, CacheReport::Absent),
    };
    Ok(UpstreamOutput::Llm {
        text,
        tool_calls,
        finish,
        input_tokens,
        output_tokens,
        cache,
    })
}

async fn call_tts(
    state: &AppState,
    request: &GatewayRequest,
    text: &str,
    voice: Option<&str>,
) -> Result<UpstreamOutput, UpstreamError> {
    let vendor = &state.config.tts;
    let url = vendor_url(vendor, state, "/test/upstream/tts", "/v1/tts/speak")?;
    let mut body = serde_json::json!({ "model": request.model, "text": text });
    if let Some(voice) = voice {
        body["voice"] = serde_json::Value::String(voice.to_string());
    }
    let mut call = state.http.post(url).json(&body);
    if let Some(key) = &vendor.api_key {
        call = call.bearer_auth(key);
    }
    let response = call
        .send()
        .await
        .map_err(|error| UpstreamError::transport(&error))?;
    if !response.status().is_success() {
        return Err(UpstreamError::rejected(response.status()));
    }
    let bytes = read_upstream(response).await?;
    let parsed: TtsResponse = serde_json::from_slice(&bytes)
        .map_err(|_| UpstreamError::invalid("parse", Some(bytes.len())))?;
    let audio_url = parsed
        .audio_url
        .filter(|url| {
            url.chars().count() <= 512
                && url::Url::parse(url)
                    .is_ok_and(|parsed| matches!(parsed.scheme(), "http" | "https"))
        })
        .ok_or_else(|| UpstreamError::invalid("invalid_response", Some(bytes.len())))?;
    Ok(UpstreamOutput::Tts {
        audio_url,
        duration_ms: parsed.duration_ms,
        characters: parsed.characters,
    })
}

async fn read_upstream(response: reqwest::Response) -> Result<axum::body::Bytes, UpstreamError> {
    if let Some(length) = response.content_length()
        && length > MAX_UPSTREAM_BYTES
    {
        return Err(UpstreamError::invalid(
            "size",
            Some(usize::try_from(length).unwrap_or(usize::MAX)),
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|error| UpstreamError::transport(&error))?;
    if bytes.len() as u64 > MAX_UPSTREAM_BYTES {
        return Err(UpstreamError::invalid("size", Some(bytes.len())));
    }
    Ok(bytes)
}
