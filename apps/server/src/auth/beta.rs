use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::Response;
use goofs_protocol::{BetaTwitchRequest, ProtocolErrorTag};
use serde::Deserialize;

use crate::crypto;
use crate::http::{ApiError, AppState, bearer, read_json};
use crate::now_ms;

#[derive(Deserialize)]
struct Identity {
    client_id: String,
    user_id: String,
    login: String,
    expires_in: u64,
}

fn unavailable() -> ApiError {
    ApiError::unavailable("Twitch validation is unavailable").retryable()
}

fn invalid_token() -> ApiError {
    ApiError::new(
        StatusCode::UNAUTHORIZED,
        ProtocolErrorTag::Unauthorized,
        "a valid Twitch user token is required",
    )
}

fn forbidden() -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        ProtocolErrorTag::Forbidden,
        "an active beta invitation is required",
    )
}

async fn validate(state: &AppState, client_id: &str, token: &str) -> Result<Identity, ApiError> {
    let url = match state.config.test_twitch_port {
        Some(port) if state.config.test_mode => format!("http://127.0.0.1:{port}/oauth2/validate"),
        _ => "https://id.twitch.tv/oauth2/validate".to_owned(),
    };
    let response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| unavailable())?
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| unavailable())?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::BAD_REQUEST => {
            return Err(invalid_token());
        }
        _ => return Err(unavailable()),
    }
    let identity: Identity = response.json().await.map_err(|_| invalid_token())?;
    if identity.client_id != client_id
        || identity.expires_in == 0
        || identity.user_id.starts_with('0')
        || !identity.user_id.bytes().all(|b| b.is_ascii_digit())
        || identity.user_id.parse::<u64>().is_err()
        || !(1..=25).contains(&identity.login.len())
        || !identity
            .login
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(invalid_token());
    }
    Ok(identity)
}

pub(crate) async fn twitch(
    State(state): State<Arc<AppState>>,
    req: Request,
) -> Result<Response, ApiError> {
    let client_id = state
        .config
        .beta_twitch_client_id
        .as_deref()
        .ok_or_else(|| ApiError::unavailable("beta sign-in is disabled"))?;
    let token = bearer(req.headers())
        .filter(|value| value.len() <= 4096 && value.bytes().all(|b| b.is_ascii_graphic()))
        .ok_or_else(invalid_token)?
        .to_owned();
    let body: BetaTwitchRequest = read_json(req, 4096).await?;
    let identity = validate(&state, client_id, &token).await?;
    let account_id = format!("twitch:{}", identity.user_id);
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    let now = now_ms();
    // The unique account key serializes concurrent first logins. A failed claim rolls back the insert.
    let created = tx
        .execute(
            "INSERT INTO accounts (id, plan, subscription_status, created_at_ms, updated_at_ms)
         VALUES ($1, 'pro', 'trialing', $2, $2) ON CONFLICT (id) DO NOTHING",
            &[&account_id, &now],
        )
        .await?;
    let active = if created == 1 {
        body.validate().map_err(|_| forbidden())?;
        let code = body
            .invite_code
            .as_deref()
            .map(str::trim)
            .filter(|code| !code.is_empty())
            .ok_or_else(forbidden)?;
        let hash = crypto::sha256_hex(code.to_ascii_lowercase().as_bytes());
        tx.execute(
            "UPDATE beta_invites SET account_id = $1, twitch_login = $2, claimed_at_ms = $3
             WHERE code_hash = $4 AND account_id IS NULL AND revoked_at_ms IS NULL",
            &[&account_id, &identity.login, &now, &hash],
        )
        .await?
    } else {
        tx.execute(
            "UPDATE beta_invites SET twitch_login = $2 WHERE account_id = $1 AND revoked_at_ms IS NULL",
            &[&account_id, &identity.login],
        ).await?
    };
    if active != 1 {
        return Err(forbidden());
    }
    let issued = super::issue_session(&tx, &account_id, None, &state.config).await?;
    tx.commit().await?;
    Ok(super::token_response(&account_id, issued))
}
