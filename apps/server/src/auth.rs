//! Account authorization-code PKCE over loopback redirects, rotating sessions and revocation.

pub(crate) mod beta;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use axum::Json;
use axum::extract::{RawQuery, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use goofs_protocol::{
    AccountResponse, AccountResponsePlan, AccountResponseSubscriptionStatus, AuthAuthorizeQuery,
    AuthAuthorizeResponse, AuthSession, AuthSessionPlan, AuthSessionSubscriptionStatus,
    AuthTokenRequest, AuthTokenResponse, ProtocolErrorTag, SessionRevokeRequest,
    SessionRevokeResponse,
};
use serde::{Deserialize, Serialize};
use tokio_postgres::Transaction;
use tokio_postgres::error::SqlState;
use url::{Host, Url};

use crate::config::Config;
use crate::crypto::{self, constant_time_eq};
use crate::db::DbError;
use crate::http::{ApiError, AppState, MAX_JSON_BODY, bearer, read_body, read_json};
use crate::{new_id, now_ms};

/// The only public client. It has no secret: PKCE is what binds the code to the desktop.
pub const CLIENT_ID: &str = "goofs-desktop";
const MAX_AUTH_BODY: usize = MAX_JSON_BODY;
const PASSWORD_ITERATIONS: u32 = 600_000;
const LOGIN_WINDOW_MS: i64 = 300_000;
const LOGIN_MAX_FAILURES: u32 = 5;
const LOGIN_MAP_LIMIT: usize = 10_000;

/// The account behind a session.
#[derive(Debug, Clone)]
pub struct Session {
    pub session_id: String,
    pub account_id: String,
    pub email: Option<String>,
    pub plan: AuthSessionPlan,
    pub subscription_status: AuthSessionSubscriptionStatus,
    pub expires_at_ms: i64,
}

impl Session {
    /// Whether the account may use the managed gateway.
    pub fn is_subscribed(&self) -> bool {
        matches!(
            self.subscription_status,
            AuthSessionSubscriptionStatus::Active | AuthSessionSubscriptionStatus::Trialing
        )
    }

    fn view(&self) -> AuthSession {
        AuthSession {
            account_id: self.account_id.clone(),
            email: self.email.clone(),
            plan: self.plan,
            subscription_status: self.subscription_status,
            expires_at_ms: self.expires_at_ms,
        }
    }
}

/// The account row fields other modules need.
#[derive(Debug, Clone)]
pub struct Account {
    pub id: String,
    pub email: Option<String>,
    pub stripe_customer_id: Option<String>,
}

/// Failed sign-in attempts per email, so a password cannot be guessed at speed.
#[derive(Default)]
pub struct LoginLimiter {
    failures: Mutex<HashMap<String, (i64, u32)>>,
}

impl LoginLimiter {
    fn blocked(&self, email: &str) -> bool {
        let now = now_ms();
        self.failures
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(email)
            .is_some_and(|(started, count)| {
                now - started < LOGIN_WINDOW_MS && *count >= LOGIN_MAX_FAILURES
            })
    }

    fn record_failure(&self, email: &str) {
        let now = now_ms();
        let mut map = self.failures.lock().unwrap_or_else(PoisonError::into_inner);
        if map.len() >= LOGIN_MAP_LIMIT {
            map.clear();
        }
        let entry = map.entry(email.to_string()).or_insert((now, 0));
        if now - entry.0 >= LOGIN_WINDOW_MS {
            *entry = (now, 0);
        }
        entry.1 += 1;
    }

    fn clear(&self, email: &str) {
        self.failures
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(email);
    }
}

struct AuthorizeParams {
    query: AuthAuthorizeQuery,
    client_id: String,
}

struct Issued {
    session_token: String,
    refresh_token: String,
    expires_at_ms: i64,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum TokenBody {
    Code(AuthTokenRequest),
    Refresh {
        #[serde(rename = "refreshToken")]
        refresh_token: String,
    },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RefreshBody {
    Token {
        #[serde(rename = "refreshToken")]
        refresh_token: String,
    },
    Snake {
        #[serde(rename = "refresh_token")]
        refresh_token: String,
    },
    Code {
        code: String,
    },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum RevokeBody {
    Session(SessionRevokeRequest),
    Refresh {
        #[serde(rename = "refreshToken")]
        refresh_token: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionView {
    session_id: String,
    created_at_ms: i64,
    expires_at_ms: i64,
    current: bool,
}

#[derive(Serialize)]
struct SessionList {
    sessions: Vec<SessionView>,
}

/// Resolves the bearer token to a live session and its account.
pub async fn require_session(state: &AppState, headers: &HeaderMap) -> Result<Session, ApiError> {
    let session = require_completion_session(state, headers).await?;
    if session.account_id == crate::gateway::beta::RELEASE_NOTES {
        return Err(ApiError::unauthorized());
    }
    Ok(session)
}

/// The v2 completion route also accepts the release job's bearer.
pub(crate) async fn require_completion_session(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Session, ApiError> {
    let token = bearer(headers).ok_or_else(ApiError::unauthorized)?;
    if !is_token(token) {
        return Err(ApiError::unauthorized());
    }
    let token_hash = crypto::sha256_hex(token.as_bytes());
    let now = now_ms();
    let conn = state.db.conn().await?;
    let row = conn
        .client()
        .query_opt(
            "SELECT s.id, s.expires_at_ms, a.id, a.email, a.plan, a.subscription_status
             FROM sessions s JOIN accounts a ON a.id = s.account_id
             WHERE s.token_hash = $1 AND s.revoked_at_ms IS NULL AND s.expires_at_ms > $2
               AND (s.account_id NOT LIKE 'twitch:%' OR EXISTS (
                 SELECT 1 FROM beta_invites WHERE account_id = s.account_id AND revoked_at_ms IS NULL
               ))",
            &[&token_hash, &now],
        )
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    Ok(Session {
        session_id: row.get(0),
        expires_at_ms: row.get(1),
        account_id: row.get(2),
        email: row.get(3),
        plan: decode_enum(row.get(4)),
        subscription_status: decode_enum(row.get(5)),
    })
}

/// Loads the account row fields used by billing.
pub async fn load_account(state: &AppState, account_id: &str) -> Result<Account, ApiError> {
    let conn = state.db.conn().await?;
    let row = conn
        .client()
        .query_opt(
            "SELECT id, email, stripe_customer_id FROM accounts WHERE id = $1",
            &[&account_id],
        )
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    Ok(Account {
        id: row.get(0),
        email: row.get(1),
        stripe_customer_id: row.get(2),
    })
}

/// Creates the test account on demand and returns its id.
pub async fn ensure_test_account(state: &AppState) -> Result<String, ApiError> {
    let email = state.config.test_account_email.trim().to_ascii_lowercase();
    let id = format!("test-{}", &crypto::sha256_hex(email.as_bytes())[..24]);
    let now = now_ms();
    let conn = state.db.conn().await?;
    conn.client()
        .execute(
            "INSERT INTO accounts (id, email, plan, subscription_status, created_at_ms, updated_at_ms)
             VALUES ($1, $2, 'pro', 'active', $3, $3) ON CONFLICT DO NOTHING",
            &[&id, &email, &now],
        )
        .await?;
    let row = conn
        .client()
        .query_one(
            "SELECT id FROM accounts WHERE id = $1 OR email = $2 ORDER BY (id = $1) DESC LIMIT 1",
            &[&id, &email],
        )
        .await?;
    Ok(row.get(0))
}

/// Accepts only `http` URLs on a loopback host, the redirect target of a native client.
pub fn validate_loopback_url(value: &str) -> Result<Url, ApiError> {
    let invalid = || ApiError::invalid_request("the URL must be an absolute http loopback URL");
    let url = Url::parse(value).map_err(|_| invalid())?;
    let loopback = match url.host() {
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        Some(Host::Domain("localhost")) => true,
        _ => false,
    };
    if url.scheme() != "http"
        || !loopback
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

/// `GET /v1/auth/authorize`: the URL the desktop opens in the system browser.
pub async fn authorize_start(
    State(state): State<Arc<AppState>>,
    RawQuery(raw): RawQuery,
) -> Response {
    let outcome = async {
        let params = authorize_params(form_pairs(raw.as_deref().unwrap_or("").as_bytes()))?;
        // A client that sends no state gets one back, so it can check the redirect.
        let flow_state = params
            .query
            .state
            .clone()
            .unwrap_or_else(|| crypto::random_token()[..32].to_string());
        let mut url = url::Url::parse(&format!("{}/auth/authorize", state.origin))
            .map_err(|_| ApiError::internal("the public origin is not a URL"))?;
        {
            let mut query = url.query_pairs_mut();
            query.append_pair("client_id", &params.client_id);
            query.append_pair("redirect_uri", &params.query.redirect_uri);
            query.append_pair("code_challenge", &params.query.code_challenge);
            query.append_pair("code_challenge_method", &params.query.code_challenge_method);
            query.append_pair("state", &flow_state);
        }
        let body = AuthAuthorizeResponse {
            authorization_url: url.to_string(),
            state: flow_state,
            code_challenge: params.query.code_challenge.clone(),
        };
        if body.validate().is_err() {
            return Err(ApiError::internal(
                "the authorization answer is outside the contract",
            ));
        }
        Ok::<_, ApiError>(Json(body).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `GET /auth/authorize`: the browser step. Test mode issues a code for the test account.
pub async fn authorize_page(
    State(state): State<Arc<AppState>>,
    RawQuery(raw): RawQuery,
) -> Response {
    let outcome = async {
        let params = authorize_params(form_pairs(raw.as_deref().unwrap_or("").as_bytes()))?;
        if state.config.test_mode {
            let account_id = ensure_test_account(&state).await?;
            return finish_authorization(&state, &account_id, &params).await;
        }
        Ok(login_page(&params))
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /auth/authorize`: the sign-in form. An unknown email creates the account.
pub async fn authorize_submit(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let outcome = async {
        let body = read_body(req, MAX_AUTH_BODY).await?;
        let form: HashMap<String, String> = form_pairs(&body).collect();
        let params = authorize_params(form.clone().into_iter())?;
        if state.config.test_mode {
            let account_id = ensure_test_account(&state).await?;
            return finish_authorization(&state, &account_id, &params).await;
        }
        let email = normalize_email(form.get("email"))?;
        let password = form.get("password").cloned().unwrap_or_default();
        if !(12..=256).contains(&password.chars().count()) {
            return Err(ApiError::invalid_request(
                "the password must be 12 to 256 characters",
            ));
        }
        if state.login.blocked(&email) {
            return Err(ApiError::new(
                StatusCode::TOO_MANY_REQUESTS,
                ProtocolErrorTag::RateLimited,
                "too many sign-in attempts; try again in a few minutes",
            ));
        }
        let account_id = match authenticate(&state, &email, &password).await? {
            Some(account_id) => {
                state.login.clear(&email);
                account_id
            }
            None => {
                state.login.record_failure(&email);
                return Err(ApiError::new(
                    StatusCode::UNAUTHORIZED,
                    ProtocolErrorTag::Unauthorized,
                    "the email or the password is wrong",
                ));
            }
        };
        finish_authorization(&state, &account_id, &params).await
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /v1/auth/token`: exchange an authorization code for a session.
pub async fn token(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let outcome = async {
        let request: AuthTokenRequest = read_json(req, MAX_AUTH_BODY).await?;
        exchange_code(&state, request).await
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /auth/token`: the alias that takes a code or a refresh token.
pub async fn token_any(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let outcome = async {
        let body: TokenBody = read_json(req, MAX_AUTH_BODY).await?;
        match body {
            TokenBody::Code(request) => exchange_code(&state, request).await,
            TokenBody::Refresh { refresh_token } => rotate(&state, &refresh_token).await,
        }
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /v1/auth/refresh`: rotate a refresh token into a new session and refresh token.
pub async fn refresh(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let outcome = async {
        let body: RefreshBody = read_json(req, MAX_AUTH_BODY).await?;
        let token = match body {
            RefreshBody::Token { refresh_token } | RefreshBody::Snake { refresh_token } => {
                refresh_token
            }
            // The contract carries the refresh token in the code field of a token request.
            RefreshBody::Code { code } => code,
        };
        rotate(&state, &token).await
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /auth/logout`: revoke the bearer session and its refresh tokens.
pub async fn logout(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let outcome = async {
        let session = require_session(&state, &headers).await?;
        let now = now_ms();
        let mut conn = state.db.conn().await?;
        let tx = conn.transaction().await?;
        revoke_session(&tx, &session.session_id, now).await?;
        tx.commit().await?;
        Ok::<_, ApiError>(Json(SessionRevokeResponse { revoked: true }).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /auth/revoke`: revoke one session of the account, by id or by refresh token.
pub async fn revoke(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        let session = require_session(&state, &headers).await?;
        let body: RevokeBody = read_json(req, MAX_AUTH_BODY).await?;
        let now = now_ms();
        let mut conn = state.db.conn().await?;
        let tx = conn.transaction().await?;
        let revoked = match body {
            RevokeBody::Session(request) => {
                request
                    .validate()
                    .map_err(|error| ApiError::contract(&error))?;
                tx.execute(
                    "UPDATE sessions SET revoked_at_ms = $3
                     WHERE id = $1 AND account_id = $2 AND revoked_at_ms IS NULL",
                    &[&request.session_id, &session.account_id, &now],
                )
                .await?
            }
            RevokeBody::Refresh { refresh_token } => {
                let hash = crypto::sha256_hex(refresh_token.as_bytes());
                tx.execute(
                    "UPDATE sessions SET revoked_at_ms = $3
                     WHERE account_id = $1 AND revoked_at_ms IS NULL
                       AND id = (SELECT session_id FROM refresh_tokens WHERE token_hash = $2)",
                    &[&session.account_id, &hash, &now],
                )
                .await?
            }
        };
        tx.commit().await?;
        Ok::<_, ApiError>(
            Json(SessionRevokeResponse {
                revoked: revoked > 0,
            })
            .into_response(),
        )
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `GET /v1/auth/session`: the account behind the bearer session.
pub async fn session(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    match require_session(&state, &headers).await {
        Ok(session) => Json(session.view()).into_response(),
        Err(error) => error.into_response(),
    }
}

/// `GET /v1/account`: the account behind the bearer session.
pub async fn account(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    RawQuery(raw): RawQuery,
) -> Response {
    let outcome = async {
        let session = require_session(&state, &headers).await?;
        if form_pairs(raw.as_deref().unwrap_or_default().as_bytes())
            .any(|(key, value)| key == "dailyTokens" && value == "true")
        {
            if !crate::gateway::beta::account(&session.account_id) {
                return Err(ApiError::new(
                    StatusCode::FORBIDDEN,
                    ProtocolErrorTag::Forbidden,
                    "beta account required",
                ));
            }
            let conn = state.db.conn().await?;
            let tokens =
                crate::gateway::beta::daily_tokens(conn.client(), &session.account_id, now_ms())
                    .await?;
            return Ok(Json(serde_json::json!({ "dailyTokens": tokens })).into_response());
        }
        let body = AccountResponse {
            account_id: session.account_id.clone(),
            email: session.email.clone(),
            plan: match session.plan {
                AuthSessionPlan::Pro => AccountResponsePlan::Pro,
                AuthSessionPlan::Free => AccountResponsePlan::Free,
            },
            subscription_status: match session.subscription_status {
                AuthSessionSubscriptionStatus::Active => AccountResponseSubscriptionStatus::Active,
                AuthSessionSubscriptionStatus::Trialing => {
                    AccountResponseSubscriptionStatus::Trialing
                }
                AuthSessionSubscriptionStatus::PastDue => {
                    AccountResponseSubscriptionStatus::PastDue
                }
                AuthSessionSubscriptionStatus::Canceled => {
                    AccountResponseSubscriptionStatus::Canceled
                }
                AuthSessionSubscriptionStatus::Incomplete => {
                    AccountResponseSubscriptionStatus::Incomplete
                }
            },
        };
        if body.validate().is_err() {
            return Err(ApiError::internal("the account is outside the contract"));
        }
        Ok::<_, ApiError>(Json(body).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `GET /v1/sessions`: the live sessions of the account.
pub async fn sessions(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let outcome = async {
        let session = require_session(&state, &headers).await?;
        let now = now_ms();
        let conn = state.db.conn().await?;
        let rows = conn
            .client()
            .query(
                "SELECT id, created_at_ms, expires_at_ms FROM sessions
                 WHERE account_id = $1 AND revoked_at_ms IS NULL AND expires_at_ms > $2
                 ORDER BY created_at_ms DESC LIMIT 100",
                &[&session.account_id, &now],
            )
            .await?;
        let sessions = rows
            .iter()
            .map(|row| SessionView {
                session_id: row.get(0),
                created_at_ms: row.get(1),
                expires_at_ms: row.get(2),
                current: row.get::<_, String>(0) == session.session_id,
            })
            .collect();
        Ok::<_, ApiError>(Json(SessionList { sessions }).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// Removes expired codes, sessions and refresh tokens. The usage ledger is never touched.
pub async fn purge_expired(state: &AppState) -> Result<(), DbError> {
    let now = now_ms();
    let conn = state.db.conn().await?;
    conn.client()
        .execute("DELETE FROM auth_codes WHERE expires_at_ms < $1", &[&now])
        .await?;
    conn.client()
        .execute(
            "DELETE FROM refresh_tokens WHERE expires_at_ms < $1 OR revoked_at_ms IS NOT NULL",
            &[&now],
        )
        .await?;
    // An expired session can still be refreshed by a live refresh token.
    conn.client()
        .execute(
            "DELETE FROM sessions s WHERE s.expires_at_ms < $1
             AND NOT EXISTS (SELECT 1 FROM refresh_tokens rt WHERE rt.session_id = s.id)",
            &[&now],
        )
        .await?;
    Ok(())
}

fn form_pairs(raw: &[u8]) -> impl Iterator<Item = (String, String)> + '_ {
    url::form_urlencoded::parse(raw).map(|(key, value)| (key.into_owned(), value.into_owned()))
}

fn decode_enum<T: serde::de::DeserializeOwned>(value: &str) -> T {
    serde_json::from_value(serde_json::Value::String(value.to_string()))
        .unwrap_or_else(|_| unreachable!("the database check constraint allows only known values"))
}

fn is_token(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn authorize_params(
    pairs: impl Iterator<Item = (String, String)>,
) -> Result<AuthorizeParams, ApiError> {
    let mut params: HashMap<String, String> = HashMap::new();
    for (key, value) in pairs {
        params.insert(key, value);
    }
    // The contract spells the query in camel case, the browser form in snake case.
    let get = |camel: &str, snake: &str| params.get(camel).or_else(|| params.get(snake)).cloned();
    let query = AuthAuthorizeQuery {
        redirect_uri: get("redirectUri", "redirect_uri")
            .ok_or_else(|| ApiError::invalid_request("redirectUri is required"))?,
        code_challenge: get("codeChallenge", "code_challenge")
            .ok_or_else(|| ApiError::invalid_request("codeChallenge is required"))?,
        code_challenge_method: get("codeChallengeMethod", "code_challenge_method")
            .ok_or_else(|| ApiError::invalid_request("codeChallengeMethod is required"))?,
        state: get("state", "state"),
    };
    query
        .validate()
        .map_err(|error| ApiError::contract(&error))?;
    let client_id = get("clientId", "client_id").unwrap_or_else(|| CLIENT_ID.to_string());
    if client_id != CLIENT_ID {
        return Err(ApiError::invalid_request(
            "client_id is not an allowed public client",
        ));
    }
    validate_loopback_url(&query.redirect_uri)?;
    let challenge = base64::Engine::decode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        &query.code_challenge,
    )
    .map_err(|_| ApiError::invalid_request("code_challenge must be base64url without padding"))?;
    if challenge.len() != 32 {
        return Err(ApiError::invalid_request(
            "code_challenge must be a SHA-256 digest",
        ));
    }
    Ok(AuthorizeParams { query, client_id })
}

fn normalize_email(value: Option<&String>) -> Result<String, ApiError> {
    let email = value
        .map(|email| email.trim().to_ascii_lowercase())
        .filter(|email| {
            let (local, domain) = email.split_once('@').unwrap_or(("", ""));
            (3..=320).contains(&email.chars().count())
                && !local.is_empty()
                && domain.contains('.')
                && !email.chars().any(|c| c.is_whitespace() || c.is_control())
        })
        .ok_or_else(|| ApiError::invalid_request("a valid email address is required"))?;
    Ok(email)
}

async fn authenticate(
    state: &AppState,
    email: &str,
    password: &str,
) -> Result<Option<String>, ApiError> {
    let conn = state.db.conn().await?;
    let row = conn
        .client()
        .query_opt(
            "SELECT id, password_hash FROM accounts WHERE email = $1",
            &[&email],
        )
        .await?;
    if let Some(row) = row {
        let account_id: String = row.get(0);
        let stored: Option<String> = row.get(1);
        let password = password.to_string();
        let matches = match stored {
            Some(stored) => {
                tokio::task::spawn_blocking(move || verify_password(&password, &stored))
                    .await
                    .map_err(|_| ApiError::internal("password verification failed"))?
            }
            None => false,
        };
        return Ok(matches.then_some(account_id));
    }
    let password = password.to_string();
    let hash = tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .map_err(|_| ApiError::internal("password hashing failed"))?;
    let now = now_ms();
    let inserted = conn
        .client()
        .execute(
            "INSERT INTO accounts (id, email, password_hash, created_at_ms, updated_at_ms)
             VALUES ($1, $2, $3, $4, $4)",
            &[&new_id(), &email, &hash, &now],
        )
        .await;
    match inserted {
        Ok(_) => Ok(Some(
            conn.client()
                .query_one("SELECT id FROM accounts WHERE email = $1", &[&email])
                .await?
                .get(0),
        )),
        Err(error) if error.code() == Some(&SqlState::UNIQUE_VIOLATION) => Ok(None),
        Err(error) => Err(DbError::from(error).into()),
    }
}

fn hash_password(password: &str) -> String {
    let salt = rand::random::<[u8; 16]>();
    let hash = crypto::pbkdf2_sha256(password.as_bytes(), &salt, PASSWORD_ITERATIONS);
    format!(
        "pbkdf2-sha256${PASSWORD_ITERATIONS}${}${}",
        hex::encode(salt),
        hex::encode(hash)
    )
}

fn verify_password(password: &str, stored: &str) -> bool {
    let mut parts = stored.split('$');
    let (Some("pbkdf2-sha256"), Some(iterations), Some(salt), Some(hash)) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    let (Ok(iterations), Ok(salt), Ok(hash)) = (
        iterations.parse::<u32>(),
        hex::decode(salt),
        hex::decode(hash),
    ) else {
        return false;
    };
    if iterations == 0 || iterations > 10_000_000 {
        return false;
    }
    let derived = crypto::pbkdf2_sha256(password.as_bytes(), &salt, iterations);
    constant_time_eq(&derived, &hash)
}

async fn finish_authorization(
    state: &AppState,
    account_id: &str,
    params: &AuthorizeParams,
) -> Result<Response, ApiError> {
    let code = crypto::random_token();
    let code_hash = crypto::sha256_hex(code.as_bytes());
    let now = now_ms();
    let expires_at_ms = now + state.config.auth_code_ttl_ms;
    let conn = state.db.conn().await?;
    conn.client()
        .execute(
            "INSERT INTO auth_codes (code_hash, account_id, client_id, redirect_uri, code_challenge,
               code_challenge_method, state, expires_at_ms, created_at_ms)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
            &[
                &code_hash,
                &account_id,
                &params.client_id,
                &params.query.redirect_uri,
                &params.query.code_challenge,
                &params.query.code_challenge_method,
                &params.query.state,
                &expires_at_ms,
                &now,
            ],
        )
        .await?;
    let mut target = validate_loopback_url(&params.query.redirect_uri)?;
    {
        let mut query = target.query_pairs_mut();
        query.append_pair("code", &code);
        if let Some(state) = &params.query.state {
            query.append_pair("state", state);
        }
    }
    let location = HeaderValue::from_str(target.as_str())
        .map_err(|_| ApiError::internal("the redirect target is not a header value"))?;
    Ok((
        StatusCode::FOUND,
        [
            (header::LOCATION, location),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
    )
        .into_response())
}

fn login_page(params: &AuthorizeParams) -> Response {
    let hidden: String = [
        ("client_id", params.client_id.as_str()),
        ("redirect_uri", params.query.redirect_uri.as_str()),
        ("code_challenge", params.query.code_challenge.as_str()),
        (
            "code_challenge_method",
            params.query.code_challenge_method.as_str(),
        ),
        ("state", params.query.state.as_deref().unwrap_or("")),
    ]
    .iter()
    .map(|(name, value)| {
        format!(
            "<input type=\"hidden\" name=\"{name}\" value=\"{}\">",
            escape_html(value)
        )
    })
    .collect();
    let html = format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
         <title>Sign in to Goofs Factory</title>\n\
         <style>body{{font:16px system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh}}\
         main{{width:min(22rem,90vw)}}label{{display:block;margin:.75rem 0}}\
         input{{display:block;width:100%;padding:.5rem;box-sizing:border-box}}\
         button{{width:100%;padding:.6rem}}p{{color:#555}}</style>\n</head>\n<body>\n<main>\n\
         <h1>Sign in to Goofs Factory</h1>\n\
         <form method=\"post\" action=\"/auth/authorize\">\n{hidden}\n\
         <label>Email<input type=\"email\" name=\"email\" autocomplete=\"username\" required></label>\n\
         <label>Password<input type=\"password\" name=\"password\" autocomplete=\"current-password\" \
         minlength=\"12\" required></label>\n\
         <button type=\"submit\">Continue</button>\n</form>\n\
         <p>A new email creates the account.</p>\n</main>\n</body>\n</html>\n"
    );
    (
        [
            (
                header::CONTENT_SECURITY_POLICY,
                HeaderValue::from_static(
                    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
                ),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        Html(html),
    )
        .into_response()
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

async fn exchange_code(state: &AppState, request: AuthTokenRequest) -> Result<Response, ApiError> {
    if state.config.beta_twitch_client_id.is_some() {
        return Err(ApiError::unavailable("password login is disabled"));
    }
    request
        .validate()
        .map_err(|error| ApiError::contract(&error))?;
    let verifier = request.code_verifier.as_str();
    if !(43..=128).contains(&verifier.len())
        || !verifier
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._~".contains(&byte))
    {
        return Err(ApiError::invalid_request(
            "codeVerifier must be 43 to 128 unreserved characters",
        ));
    }
    let code_hash = crypto::sha256_hex(request.code.as_bytes());
    let now = now_ms();
    let mut conn = state.db.conn().await?;
    // The code is single use: consume it before verifying PKCE so a failed exchange burns it.
    let row = conn
        .client()
        .query_opt(
            "DELETE FROM auth_codes WHERE code_hash = $1 AND expires_at_ms > $2
             RETURNING account_id, redirect_uri, code_challenge, code_challenge_method",
            &[&code_hash, &now],
        )
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let account_id: String = row.get(0);
    let redirect_uri: String = row.get(1);
    let challenge: String = row.get(2);
    let method: String = row.get(3);
    let expected = crypto::pkce_challenge(verifier);
    if redirect_uri != request.redirect_uri
        || method != "S256"
        || !constant_time_eq(expected.as_bytes(), challenge.as_bytes())
    {
        return Err(ApiError::unauthorized());
    }
    let tx = conn.transaction().await?;
    let issued = issue_session(&tx, &account_id, None, &state.config).await?;
    tx.commit().await?;
    Ok(token_response(&account_id, issued))
}

async fn rotate(state: &AppState, refresh_token: &str) -> Result<Response, ApiError> {
    if !is_token(refresh_token) {
        return Err(ApiError::unauthorized());
    }
    let token_hash = crypto::sha256_hex(refresh_token.as_bytes());
    let now = now_ms();
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    let row = tx
        .query_opt(
            "SELECT rt.id, rt.session_id, rt.account_id, rt.expires_at_ms, rt.consumed_at_ms,
                    rt.revoked_at_ms, s.revoked_at_ms
             FROM refresh_tokens rt JOIN sessions s ON s.id = rt.session_id
             WHERE rt.token_hash = $1
               AND (s.account_id NOT LIKE 'twitch:%' OR EXISTS (
                 SELECT 1 FROM beta_invites WHERE account_id = s.account_id AND revoked_at_ms IS NULL
               ))
             FOR UPDATE OF rt, s",
            &[&token_hash],
        )
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let token_id: String = row.get(0);
    let session_id: String = row.get(1);
    let account_id: String = row.get(2);
    let expires_at_ms: i64 = row.get(3);
    let consumed_at_ms: Option<i64> = row.get(4);
    let revoked_at_ms: Option<i64> = row.get(5);
    let session_revoked_at_ms: Option<i64> = row.get(6);
    if revoked_at_ms.is_some() || session_revoked_at_ms.is_some() || expires_at_ms <= now {
        return Err(ApiError::unauthorized());
    }
    if consumed_at_ms.is_some() {
        // A consumed token presented again means the copy was stolen: drop the whole session.
        revoke_session(&tx, &session_id, now).await?;
        tx.commit().await?;
        return Err(ApiError::unauthorized());
    }
    tx.execute(
        "UPDATE refresh_tokens SET consumed_at_ms = $2 WHERE id = $1",
        &[&token_id, &now],
    )
    .await?;
    let issued = issue_session(&tx, &account_id, Some(&session_id), &state.config).await?;
    tx.commit().await?;
    Ok(token_response(&account_id, issued))
}

async fn issue_session(
    tx: &Transaction<'_>,
    account_id: &str,
    session_id: Option<&str>,
    config: &Config,
) -> Result<Issued, DbError> {
    let now = now_ms();
    let session_token = crypto::random_token();
    let refresh_token = crypto::random_token();
    let session_hash = crypto::sha256_hex(session_token.as_bytes());
    let refresh_hash = crypto::sha256_hex(refresh_token.as_bytes());
    let expires_at_ms = now + config.session_ttl_ms;
    let session_id =
        match session_id {
            Some(session_id) => {
                tx.execute(
                    "UPDATE sessions SET token_hash = $2, expires_at_ms = $3 WHERE id = $1",
                    &[&session_id, &session_hash, &expires_at_ms],
                )
                .await?;
                session_id.to_string()
            }
            None => {
                let session_id = new_id();
                tx.execute(
                "INSERT INTO sessions (id, account_id, token_hash, created_at_ms, expires_at_ms)
                 VALUES ($1, $2, $3, $4, $5)",
                &[&session_id, &account_id, &session_hash, &now, &expires_at_ms],
            )
            .await?;
                session_id
            }
        };
    tx.execute(
        "INSERT INTO refresh_tokens (id, session_id, account_id, token_hash, created_at_ms, expires_at_ms)
         VALUES ($1, $2, $3, $4, $5, $6)",
        &[
            &new_id(),
            &session_id,
            &account_id,
            &refresh_hash,
            &now,
            &(now + config.refresh_ttl_ms),
        ],
    )
    .await?;
    Ok(Issued {
        session_token,
        refresh_token,
        expires_at_ms,
    })
}

async fn revoke_session(tx: &Transaction<'_>, session_id: &str, now: i64) -> Result<(), DbError> {
    tx.execute(
        "UPDATE sessions SET revoked_at_ms = $2 WHERE id = $1 AND revoked_at_ms IS NULL",
        &[&session_id, &now],
    )
    .await?;
    tx.execute(
        "UPDATE refresh_tokens SET revoked_at_ms = $2 WHERE session_id = $1 AND revoked_at_ms IS NULL",
        &[&session_id, &now],
    )
    .await?;
    Ok(())
}

fn token_response(account_id: &str, issued: Issued) -> Response {
    let body = AuthTokenResponse {
        account_id: account_id.to_string(),
        session_token: issued.session_token,
        refresh_token: issued.refresh_token,
        expires_at_ms: issued.expires_at_ms,
    };
    (
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
        Json(body),
    )
        .into_response()
}
