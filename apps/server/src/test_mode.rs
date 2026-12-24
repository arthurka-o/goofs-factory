//! Test-mode-only routes: the control surface behind TEST_CONTROL_KEY and the fake vendors.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Deserializer};
use serde_json::json;

use crate::auth;
use crate::crypto;
use crate::gateway;
use crate::http::{ApiError, AppState, MAX_JSON_BODY, read_body, read_json};
use crate::updates;
use crate::{new_id, now_ms};

const MAX_FAKE_BODY: usize = 1024 * 1024;

/// The routes mounted only when test mode is on.
pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/test/beta/invites", post(beta_invites))
        .route("/test/kill-switch", post(kill_switch))
        .route("/test/usage/caps", post(usage_caps))
        .route("/test/auth/sessions/expire", post(expire_sessions))
        .route("/test/updates/{channel}/releases", post(publish_release))
        .route("/test/upstream/llm/v1/chat/completions", post(fake_llm))
        .route("/test/upstream/tts/v1/tts/speak", post(fake_tts))
        .route("/test/upstream/tts/audio/{id}", get(fake_audio))
        .route("/test/update/{release_id}/{name}", get(test_update))
        .route("/test/stripe/v1/checkout/sessions", post(fake_checkout))
        .route("/test/stripe/v1/billing_portal/sessions", post(fake_portal))
        .route("/test/stripe/page/{kind}/{id}", get(fake_billing_page))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KillSwitchRequest {
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CapsRequest {
    #[serde(default)]
    account_id: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    spend_limit_cents: Option<Option<i64>>,
    #[serde(default)]
    concurrency_limit: Option<i64>,
    #[serde(default)]
    request_limit_per_minute: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct TestReleaseRequest {
    release_id: String,
    #[serde(default)]
    published_at_ms: Option<i64>,
}

#[derive(Deserialize)]
struct FakeLlmRequest {
    model: String,
    #[serde(default)]
    messages: Vec<FakeMessage>,
    #[serde(default)]
    max_tokens: Option<i64>,
}

#[derive(Deserialize)]
struct FakeMessage {
    content: String,
}

#[derive(Deserialize)]
struct FakeTtsRequest {
    model: String,
    text: String,
}

#[derive(Default)]
struct FakeBehavior {
    fail: bool,
    no_usage: bool,
    empty: bool,
    overuse: bool,
    delay: Option<Duration>,
}

impl FakeBehavior {
    fn from_model(model: &str, state: &AppState) -> Self {
        Self {
            fail: model.contains("fail"),
            no_usage: model.contains("no-usage"),
            empty: model.contains("empty"),
            overuse: model.contains("overuse"),
            delay: if model.contains("timeout") {
                Some(state.config.upstream_timeout + Duration::from_secs(1))
            } else if model.contains("slow") {
                Some(state.config.fake_delay)
            } else {
                None
            },
        }
    }
}

fn double_option<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

fn require_test_key(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    let expected = state
        .config
        .test_control_key
        .as_deref()
        .ok_or_else(|| ApiError::unavailable("the test control key is not configured"))?;
    let provided = headers
        .get("x-test-key")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    if crypto::constant_time_eq(provided.as_bytes(), expected.as_bytes()) {
        Ok(())
    } else {
        Err(ApiError::unauthorized())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum BetaControl {
    Seed(String),
    Revoke(String),
}

async fn beta_invites(
    State(state): State<Arc<AppState>>,
    req: Request,
) -> Result<Json<u64>, ApiError> {
    require_test_key(&state, req.headers())?;
    let control = read_json(req, 512).await?;
    let conn = state.db.conn().await?;
    let count = match control {
        BetaControl::Seed(hash) => conn.client().execute(
            "INSERT INTO beta_invites (code_hash) VALUES ($1)", &[&hash],
        ).await?,
        BetaControl::Revoke(id) => conn.client().execute(
            "UPDATE beta_invites SET revoked_at_ms = $2 WHERE account_id = $1 AND revoked_at_ms IS NULL",
            &[&id, &now_ms()],
        ).await?,
    };
    Ok(Json(count))
}

async fn expire_sessions(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let outcome = async {
        require_test_key(&state, &headers)?;
        let conn = state.db.conn().await?;
        conn.client()
            .execute("UPDATE sessions SET expires_at_ms = 0", &[])
            .await?;
        drop(conn);
        auth::purge_expired(&state).await?;
        Ok::<_, ApiError>(Json(json!({ "expired": true })).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

fn safe_segment(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_.".contains(&byte))
}

async fn kill_switch(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        require_test_key(&state, &headers)?;
        let body: KillSwitchRequest = read_json(req, MAX_JSON_BODY).await?;
        state.kill_switch.store(body.enabled, Ordering::Relaxed);
        tracing::warn!(enabled = body.enabled, "kill switch toggled");
        let body = json!({ "killSwitch": body.enabled });
        Ok::<_, ApiError>(Json(body).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

async fn usage_caps(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        require_test_key(&state, &headers)?;
        let body: CapsRequest = read_json(req, MAX_JSON_BODY).await?;
        let account_id = match body.account_id {
            Some(account_id) => account_id,
            None => auth::ensure_test_account(&state).await?,
        };
        let spend_limit = body
            .spend_limit_cents
            .map(|limit| limit.map(|cents| cents.clamp(0, 100_000_000) * 1_000_000));
        let concurrency = body.concurrency_limit.map(|limit| limit.clamp(1, 10_000));
        let rate = body
            .request_limit_per_minute
            .map(|limit| limit.clamp(1, 1_000_000));
        let now = now_ms();
        let conn = state.db.conn().await?;
        let known = conn
            .client()
            .query_opt("SELECT 1 FROM accounts WHERE id = $1", &[&account_id])
            .await?
            .is_some();
        if !known {
            return Err(ApiError::not_found("unknown account"));
        }
        conn.client()
            .execute(
                "INSERT INTO usage_accounts (account_id, spend_limit_micro_cents, period_started_ms,
                   concurrency_limit, request_limit_per_minute, updated_at_ms)
                 VALUES ($1, $2, $3, $4, $5, $3) ON CONFLICT (account_id) DO NOTHING",
                &[
                    &account_id,
                    &state.config.spend_limit_micro_cents,
                    &now,
                    &state.config.concurrency_limit,
                    &state.config.request_limit_per_minute,
                ],
            )
            .await?;
        conn.client()
            .execute(
                "UPDATE usage_accounts SET
                   spend_limit_micro_cents = CASE WHEN $2 THEN $3 ELSE spend_limit_micro_cents END,
                   concurrency_limit = COALESCE($4, concurrency_limit),
                   request_limit_per_minute = COALESCE($5, request_limit_per_minute),
                   updated_at_ms = $6
                 WHERE account_id = $1",
                &[
                    &account_id,
                    &spend_limit.is_some(),
                    &spend_limit.flatten(),
                    &concurrency,
                    &rate,
                    &now,
                ],
            )
            .await?;
        state.gateway.reset_rate(&account_id);
        let quota = gateway::quota_status(&state, &account_id).await?;
        Ok::<_, ApiError>(Json(quota).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

async fn publish_release(
    State(state): State<Arc<AppState>>,
    Path(channel): Path<String>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        require_test_key(&state, &headers)?;
        let body: TestReleaseRequest = read_json(req, MAX_JSON_BODY).await?;
        let channel = updates::parse_channel(&channel)?;
        let artifacts = updates::test_artifacts(&state, &body.release_id)?;
        let published_at_ms = body.published_at_ms.unwrap_or_else(now_ms);
        let manifest =
            updates::publish(&state, channel, body.release_id, published_at_ms, artifacts).await?;
        Ok::<_, ApiError>((StatusCode::CREATED, Json(manifest)).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

async fn fake_llm(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let headers = req.headers().clone();
    let Ok(body) = read_body(req, MAX_FAKE_BODY).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Ok(request) = serde_json::from_slice::<FakeLlmRequest>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if let Ok(wire) = serde_json::from_slice::<serde_json::Value>(&body)
        && wire
            .pointer("/tools/0/function/name")
            .and_then(|v| v.as_str())
            == Some("fixture_write")
    {
        let messages = &wire["messages"];
        if state.config.opencode_go {
            let tag = headers
                .get("x-opencode-session")
                .and_then(|v| v.to_str().ok());
            let agent = headers.get("user-agent").and_then(|v| v.to_str().ok());
            if request.model != crate::config::GO_MODEL
                || wire["thinking"]["type"] != "disabled"
                || wire.get("reasoning_effort").is_some()
                || !agent.is_some_and(|s| s.starts_with("goofs-server/"))
                || tag.is_none()
                || tag != messages[0]["content"].as_str()
                || headers.contains_key("authorization")
            {
                return StatusCode::BAD_REQUEST.into_response();
            }
        }
        if request.model == "DeepSeek-Flash" && wire["reasoning_effort"] != "none" {
            return Json(json!({"choices":[{"message":{"role":"assistant","content":"unpaired","reasoning_content":"fixture"},"finish_reason":"stop"}]})).into_response();
        }
        let content = if messages[0]["content"] == "fixture_oversized_response" {
            "x".repeat(65_537)
        } else {
            "// source line\n".repeat(300)
        };
        let arguments = json!({"path":"logic.ts","content":content});
        let call = json!({"id":"fixture_call","type":"function","function":{"name":"fixture_write","arguments":arguments.to_string()}});
        if request.messages.len() == 1 {
            let mut response = json!({"choices":[{"message":{"role":"assistant","content":null,"tool_calls":[call]},"finish_reason":"tool_calls"}]});
            if state.config.opencode_go {
                response["usage"] = json!({"prompt_tokens": 80, "completion_tokens": 40, "prompt_tokens_details": {"cached_tokens": 60}});
            }
            return Json(response).into_response();
        }
        if request.messages.len() != 3
            || messages[1]["role"] != "assistant"
            || messages[1]["tool_calls"] != json!([call])
            || messages[2]
                != json!({"role":"tool","tool_call_id":"fixture_call","content":"listed"})
        {
            return StatusCode::BAD_REQUEST.into_response();
        }
        return Json(json!({"choices":[{"message":{"role":"assistant","content":"paired"},"finish_reason":"stop"}]})).into_response();
    }
    let behavior = FakeBehavior::from_model(&request.model, &state);
    if behavior.fail
        || request
            .messages
            .iter()
            .any(|message| message.content == "fixture_vendor_500")
    {
        let body = json!({ "error": { "message": "fake vendor failure" } });
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(body)).into_response();
    }
    if let Some(delay) = behavior.delay {
        tokio::time::sleep(delay).await;
    }
    let prompt_text = request
        .messages
        .iter()
        .map(|message| message.content.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if prompt_text == "fixture_delayed_completion" {
        tokio::time::sleep(state.config.fake_delay).await;
    }
    let prompt_tokens: i64 = request
        .messages
        .iter()
        .map(|message| gateway::estimate_tokens(&message.content))
        .sum();
    let text = if behavior.empty {
        String::new()
    } else {
        format!(
            "fake completion from {} for {} messages",
            request.model,
            request.messages.len()
        )
    };
    let completion_tokens = gateway::estimate_tokens(&text)
        .min(request.max_tokens.unwrap_or(i64::MAX))
        .max(0);
    let mut body = json!({
        "choices": [ { "message": { "role": "assistant", "content": text }, "finish_reason": "stop" } ]
    });
    if behavior.overuse {
        body["usage"] =
            json!({ "prompt_tokens": prompt_tokens + 1_000_000, "completion_tokens": 1_000_000 });
    } else if !behavior.no_usage {
        let mut usage =
            json!({ "prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens });
        if prompt_text.contains("cache_no_prompt") {
            usage = json!({
                "completion_tokens": completion_tokens,
                "prompt_tokens_details": { "cached_tokens": prompt_tokens },
            });
        } else if prompt_text.contains("cache_malformed") {
            usage["prompt_tokens_details"] = json!({ "cached_tokens": "not-a-count" });
        } else if prompt_text.contains("cache_above_prompt") {
            usage["prompt_tokens_details"] = json!({ "cached_tokens": prompt_tokens + 100 });
        } else if prompt_text.contains("cache_negative") {
            usage["prompt_tokens_details"] = json!({ "cached_tokens": -5 });
        } else if request.model.eq_ignore_ascii_case("DeepSeek-Flash") {
            usage["prompt_cache_hit_tokens"] = json!(prompt_tokens / 3);
        } else {
            usage["prompt_tokens_details"] = json!({ "cached_tokens": prompt_tokens / 2 });
        }
        body["usage"] = usage;
    }
    Json(body).into_response()
}

async fn fake_tts(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let Ok(body) = read_body(req, MAX_FAKE_BODY).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Ok(request) = serde_json::from_slice::<FakeTtsRequest>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let behavior = FakeBehavior::from_model(&request.model, &state);
    if behavior.fail {
        let body = json!({ "error": { "message": "fake vendor failure" } });
        return (StatusCode::INTERNAL_SERVER_ERROR, Json(body)).into_response();
    }
    if let Some(delay) = behavior.delay {
        tokio::time::sleep(delay).await;
    }
    let characters = request.text.chars().count() as i64;
    let mut body = json!({
        "audio_url": format!("{}/test/upstream/tts/audio/{}.mp3", state.origin, new_id()),
        "duration_ms": characters * 60,
    });
    if behavior.overuse {
        body["characters"] = json!(characters + 1_000_000);
    } else if !behavior.no_usage {
        body["characters"] = json!(characters);
    }
    Json(body).into_response()
}

/// The fake Stripe checkout session. It never leaves the server.
async fn fake_checkout(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let Ok(body) = read_body(req, MAX_FAKE_BODY).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let form: std::collections::HashMap<String, String> =
        url::form_urlencoded::parse(&body).into_owned().collect();
    let id = format!("cs_test_{}", new_id());
    let body = json!({
        "id": id,
        "url": format!("{}/test/stripe/page/checkout/{id}", state.origin),
        "object": "checkout.session",
        "client_reference_id": form.get("client_reference_id"),
        "customer": form.get("customer"),
    });
    Json(body).into_response()
}

/// The fake Stripe billing portal session.
async fn fake_portal(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let Ok(body) = read_body(req, MAX_FAKE_BODY).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let form: std::collections::HashMap<String, String> =
        url::form_urlencoded::parse(&body).into_owned().collect();
    let id = format!("bps_test_{}", new_id());
    let body = json!({
        "id": id,
        "url": format!("{}/test/stripe/page/portal/{id}", state.origin),
        "object": "billing_portal.session",
        "customer": form.get("customer"),
    });
    Json(body).into_response()
}

/// The page the fake billing sessions point at.
async fn fake_billing_page(Path((kind, id)): Path<(String, String)>) -> Response {
    if !safe_segment(&kind) || !safe_segment(&id) {
        return ApiError::not_found("unknown billing page").into_response();
    }
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Fake billing</title></head>\
         <body><h1>Fake Stripe</h1><p>{kind} session {id}</p></body></html>\n"
    );
    ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], html).into_response()
}

async fn fake_audio(Path(id): Path<String>) -> Response {
    if !safe_segment(&id) {
        return ApiError::not_found("unknown fake audio").into_response();
    }
    let bytes = format!("FAKE-AUDIO {id}\n").repeat(16).into_bytes();
    ([(header::CONTENT_TYPE, "audio/mpeg")], bytes).into_response()
}

async fn test_update(Path((release_id, name)): Path<(String, String)>) -> Response {
    if !safe_segment(&release_id) || !safe_segment(&name) {
        return ApiError::not_found("unknown test update").into_response();
    }
    let bytes = updates::test_update_bytes(&release_id, &name);
    ([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response()
}
