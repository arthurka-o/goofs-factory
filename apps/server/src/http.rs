//! Router, shared state, JSON errors and sanitized request tracing.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use axum::extract::{DefaultBodyLimit, MatchedPath, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use ed25519_dalek::SigningKey;
use goofs_protocol::{ContractError, ProtocolError, ProtocolErrorTag, ServerHealthResponse};
use serde::de::DeserializeOwned;

use crate::auth::{self, LoginLimiter};
use crate::config::Config;
use crate::crypto;
use crate::db::{Db, DbError};
use crate::gateway::{self, GatewayRuntime};
use crate::library;
use crate::stripe;
use crate::updates;

/// Body limit of the small JSON routes.
pub const MAX_JSON_BODY: usize = 16 * 1024;

/// Everything a handler needs. It is shared behind an `Arc` and never mutated after boot,
/// except for the kill switch.
pub struct AppState {
    pub config: Config,
    pub db: Db,
    pub http: reqwest::Client,
    /// Public base URL without a trailing slash; artifact URLs are built from it.
    pub origin: String,
    pub signing_key: Option<SigningKey>,
    pub kill_switch: AtomicBool,
    pub gateway: Arc<GatewayRuntime>,
    pub login: LoginLimiter,
}

/// A JSON error carrying the generated protocol envelope. The body is boxed to keep results small.
#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    body: Box<ProtocolError>,
}

impl ApiError {
    /// Builds an error with a status, a stable tag and a message that never carries content.
    pub fn new(status: StatusCode, tag: ProtocolErrorTag, message: impl Into<String>) -> Self {
        Self {
            status,
            body: Box::new(ProtocolError {
                tag,
                message: message.into(),
                field_path: None,
                expected: None,
                retryable: false,
                log_ref: None,
                request_id: None,
            }),
        }
    }

    pub fn unauthorized() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            ProtocolErrorTag::Unauthorized,
            "a valid session is required",
        )
    }

    /// The status of the error.
    pub fn status(&self) -> StatusCode {
        self.status
    }

    /// The stable tag of the error.
    pub fn tag(&self) -> ProtocolErrorTag {
        self.body.tag
    }

    /// The static message of the error. It never carries request content.
    pub fn message(&self) -> &str {
        &self.body.message
    }

    /// Whether the caller may repeat the request.
    pub fn is_retryable(&self) -> bool {
        self.body.retryable
    }

    /// The log reference of the error, when the failure was logged.
    pub fn log_ref(&self) -> Option<&str> {
        self.body.log_ref.as_deref()
    }

    pub fn invalid_request(message: impl Into<String>) -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            ProtocolErrorTag::InvalidRequest,
            message,
        )
    }

    /// A contract violation: the field path and the expected shape are reported, never the value.
    pub fn contract(error: &ContractError) -> Self {
        let mut api = Self::invalid_request("the request does not match the contract");
        api.body.field_path = Some(error.path.clone());
        api.body.expected = Some(error.message.clone());
        api
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, ProtocolErrorTag::NotFound, message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, ProtocolErrorTag::Conflict, message)
    }

    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            ProtocolErrorTag::Unavailable,
            message,
        )
    }

    /// An internal failure. The reason is static; a log reference ties the response to the log line.
    pub fn internal(reason: &'static str) -> Self {
        let log_ref = crypto::random_token()[..32].to_string();
        tracing::error!(log_ref = %log_ref, reason, "internal error");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            ProtocolErrorTag::Internal,
            reason,
        )
        .with_log_ref(log_ref)
    }

    pub fn retryable(mut self) -> Self {
        self.body.retryable = true;
        self
    }

    pub fn with_log_ref(mut self, log_ref: impl Into<String>) -> Self {
        self.body.log_ref = Some(log_ref.into());
        self
    }
}

impl std::error::Error for ApiError {}

impl From<tokio_postgres::Error> for ApiError {
    fn from(error: tokio_postgres::Error) -> Self {
        Self::from(DbError::from(error))
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} {}", self.status, self.body.message)
    }
}

impl From<DbError> for ApiError {
    fn from(error: DbError) -> Self {
        // The database error text can carry a rejected value, so only the code is logged.
        let reason = match &error {
            DbError::Postgres(error) => error
                .code()
                .map(|code| format!("{code:?}"))
                .unwrap_or_else(|| "unknown".to_string()),
            DbError::Closed => "closed".to_string(),
            DbError::InvalidUrl => "invalid_url".to_string(),
        };
        tracing::error!(reason = %reason, "database error");
        Self::internal("database error")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = self.status;
        (
            status,
            [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
            Json(*self.body),
        )
            .into_response()
    }
}

/// The bearer token of the `Authorization` header, if there is one.
pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = value.split_once(' ')?;
    scheme
        .eq_ignore_ascii_case("bearer")
        .then(|| token.trim())
        .filter(|token| !token.is_empty())
}

/// Checks the admin token. The route is closed when no token is configured.
pub fn require_admin(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    let expected = state
        .config
        .admin_token
        .as_deref()
        .ok_or_else(|| ApiError::unavailable("the admin token is not configured"))?;
    let provided = bearer(headers).unwrap_or("");
    if crypto::constant_time_eq(provided.as_bytes(), expected.as_bytes()) {
        Ok(())
    } else {
        Err(ApiError::unauthorized())
    }
}

/// Reads a bounded body. Anything above the limit is refused before it is buffered.
pub async fn read_body(req: Request, limit: usize) -> Result<axum::body::Bytes, ApiError> {
    let declared = req
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit as u64) {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            ProtocolErrorTag::PayloadTooLarge,
            "the request body exceeds the route limit",
        ));
    }
    axum::body::to_bytes(req.into_body(), limit)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                ProtocolErrorTag::PayloadTooLarge,
                "the request body exceeds the route limit",
            )
        })
}

/// Reads and decodes a bounded JSON body.
pub async fn read_json<T: DeserializeOwned>(req: Request, limit: usize) -> Result<T, ApiError> {
    let bytes = read_body(req, limit).await?;
    serde_json::from_slice(&bytes)
        .map_err(|_| ApiError::invalid_request("the request body is not valid JSON for this route"))
}

/// The router. The `/v1` routes are the frozen contract; the rest are extensions.
pub fn router(state: Arc<AppState>) -> Router {
    let mut app = Router::new()
        .route("/healthz", get(health))
        .route("/v1/beta/reports", post(crate::reports::submit))
        .route("/v1/beta/twitch", post(auth::beta::twitch))
        .route("/v1/auth/token", post(auth::token))
        .route("/auth/token", post(auth::token_any))
        .route("/v1/auth/refresh", post(auth::refresh))
        .route("/v1/auth/revoke", post(auth::revoke))
        .route("/v1/auth/session", get(auth::session))
        .route("/v1/auth/logout", post(auth::logout))
        .route("/v1/account", get(auth::account))
        .route("/v1/gateway", post(gateway::gateway))
        .route("/v1/gateway/llm/complete", post(gateway::complete))
        .route("/v2/gateway/llm/complete", post(gateway::complete))
        .route("/v1/gateway/tts/speak", post(gateway::speak))
        .route("/v1/gateway/cancel", post(gateway::cancel))
        .route("/v1/usage/reserve", post(gateway::usage_reserve))
        .route("/v1/usage/settle", post(gateway::usage_settle))
        .route("/v1/usage/refund", post(gateway::usage_refund))
        .route("/v1/quota", get(gateway::quota))
        .route("/v1/library", get(library::index))
        .route("/v1/library/artifact/{id}", get(library::artifact))
        .route("/v1/updates/check", post(updates::check))
        .route("/v1/updates/{channel}/manifest", get(updates::manifest))
        .route(
            "/v1/updates/{channel}/releases",
            post(updates::publish_release),
        )
        // Aliases of the contract routes, kept for clients of the first draft.
        .route("/v1/me", get(auth::session))
        .route("/v1/sessions", get(auth::sessions))
        .route("/v1/gateway/quota", get(gateway::quota))
        .route("/v1/gateway/usage", get(gateway::usage))
        .route("/v1/library/index", get(library::index));
    if state.config.beta_twitch_client_id.is_none() {
        app = app
            // The browser step of the PKCE flow: the page and its form.
            .route(
                "/auth/authorize",
                get(auth::authorize_page).post(auth::authorize_submit),
            )
            .route("/v1/auth/authorize", get(auth::authorize_start))
            .route("/v1/billing/checkout", post(stripe::checkout))
            .route("/v1/billing/portal", post(stripe::portal))
            .route("/v1/billing/subscription", get(stripe::subscription))
            .route("/v1/billing/webhook", post(stripe::webhook))
            .route("/webhooks/stripe", post(stripe::webhook));
    }
    app = app
        .fallback(not_found)
        .method_not_allowed_fallback(method_not_allowed)
        .layer(DefaultBodyLimit::disable())
        .layer(middleware::from_fn(trace));
    if state.config.test_mode {
        app = app.merge(crate::test_mode::router());
    }
    app.with_state(state)
}

async fn health(State(state): State<Arc<AppState>>) -> Response {
    let ok = state.db.ping().await;
    let body = ServerHealthResponse {
        version: env!("CARGO_PKG_VERSION").to_string(),
        ok,
        kill_switch: state.kill_switch.load(Ordering::Relaxed),
    };
    let status = if ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, Json(body)).into_response()
}

async fn not_found() -> ApiError {
    ApiError::not_found("no route matches this request")
}

async fn method_not_allowed() -> ApiError {
    ApiError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        ProtocolErrorTag::InvalidRequest,
        "the route does not accept this method",
    )
}

/// Logs the route template, never the raw path, query, headers or body.
async fn trace(req: Request, next: Next) -> Response {
    let request_id = crypto::random_token()[..16].to_string();
    let method = req.method().clone();
    let route = req
        .extensions()
        .get::<MatchedPath>()
        .map(|path| path.as_str().to_string())
        .unwrap_or_else(|| "unmatched".to_string());
    let started = Instant::now();
    let mut response = next.run(req).await;
    tracing::info!(
        request_id = %request_id,
        method = %method,
        route = %route,
        status = response.status().as_u16(),
        latency_ms = started.elapsed().as_millis() as u64,
        "request"
    );
    let headers = response.headers_mut();
    if let Ok(value) = HeaderValue::from_str(&request_id) {
        headers.insert("x-request-id", value);
    }
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    headers.insert("x-frame-options", HeaderValue::from_static("DENY"));
    if !headers.contains_key(header::CACHE_CONTROL) {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    response
}
