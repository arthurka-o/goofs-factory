//! Stripe billing: typed REST calls for checkout and portal, and a verified webhook receiver.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use goofs_protocol::{
    CheckoutSessionRequest, CheckoutSessionResponse, PortalSessionRequest, PortalSessionResponse,
    ProtocolErrorTag, SubscriptionStatusResponse, SubscriptionStatusResponsePlan,
    SubscriptionStatusResponseStatus, WebhookAck,
};
use serde::Deserialize;
use serde_json::Value;
use tokio_postgres::Transaction;

use crate::auth;
use crate::config::STRIPE_API_BASE_URL;
use crate::crypto;
use crate::http::{ApiError, AppState, MAX_JSON_BODY, read_body, read_json};
use crate::now_ms;

const MAX_WEBHOOK_BYTES: usize = 1024 * 1024;

/// `POST /v1/billing/checkout`: start a subscription checkout for the bearer account.
pub async fn checkout(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        let body: CheckoutSessionRequest = read_json(req, MAX_JSON_BODY).await?;
        body.validate()
            .map_err(|error| ApiError::contract(&error))?;
        let target = billing(&state)?;
        let price = match body.plan_id.as_str() {
            "pro" => state
                .config
                .stripe
                .price_pro
                .as_deref()
                .ok_or_else(|| ApiError::unavailable("the pro plan is not configured"))?,
            _ => return Err(ApiError::invalid_request("planId is not an offered plan")),
        };
        auth::validate_loopback_url(&body.return_url)?;
        let account = auth::load_account(&state, &session.account_id).await?;
        let mut pairs = vec![
            ("mode", "subscription"),
            ("line_items[0][price]", price),
            ("line_items[0][quantity]", "1"),
            ("success_url", body.return_url.as_str()),
            ("cancel_url", body.return_url.as_str()),
            ("client_reference_id", account.id.as_str()),
            ("metadata[account_id]", account.id.as_str()),
        ];
        if let Some(customer) = &account.stripe_customer_id {
            pairs.push(("customer", customer));
        } else if let Some(email) = &account.email {
            pairs.push(("customer_email", email));
        }
        let response = post(&state, &target, "/v1/checkout/sessions", &pairs).await?;
        let value = decode_response(response).await?;
        let result = CheckoutSessionResponse {
            url: text_field(&value, "url")?,
            session_id: text_field(&value, "id")?,
        };
        if result.validate().is_err() {
            return Err(ApiError::internal(
                "the checkout session is outside the contract",
            ));
        }
        Ok::<_, ApiError>(Json(result).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /v1/billing/portal`: open the billing portal of the account's Stripe customer.
pub async fn portal(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        let body: PortalSessionRequest = read_json(req, MAX_JSON_BODY).await?;
        body.validate()
            .map_err(|error| ApiError::contract(&error))?;
        let target = billing(&state)?;
        auth::validate_loopback_url(&body.return_url)?;
        let account = auth::load_account(&state, &session.account_id).await?;
        let customer = account
            .stripe_customer_id
            .as_deref()
            .ok_or_else(|| ApiError::conflict("the account has no billing profile yet"))?;
        let pairs = [
            ("customer", customer),
            ("return_url", body.return_url.as_str()),
        ];
        let response = post(&state, &target, "/v1/billing_portal/sessions", &pairs).await?;
        let value = decode_response(response).await?;
        let result = PortalSessionResponse {
            url: text_field(&value, "url")?,
            session_id: text_field(&value, "id")?,
        };
        if result.validate().is_err() {
            return Err(ApiError::internal(
                "the portal session is outside the contract",
            ));
        }
        Ok::<_, ApiError>(Json(result).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `GET /v1/billing/subscription`: the stored subscription state of the account.
pub async fn subscription(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let outcome = async {
        let session = auth::require_session(&state, &headers).await?;
        let conn = state.db.conn().await?;
        let row = conn
            .client()
            .query_one(
                "SELECT plan, subscription_status, current_period_end_ms, cancel_at_period_end
                 FROM accounts WHERE id = $1",
                &[&session.account_id],
            )
            .await?;
        let body = SubscriptionStatusResponse {
            plan: decode_enum(row.get(0)).unwrap_or(SubscriptionStatusResponsePlan::Free),
            status: decode_enum(row.get(1)).unwrap_or(SubscriptionStatusResponseStatus::Incomplete),
            current_period_end_ms: row.get(2),
            cancel_at_period_end: row.get(3),
        };
        Ok::<_, ApiError>(Json(body).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `POST /webhooks/stripe`: the raw body is authenticated by HMAC before it is parsed.
pub async fn webhook(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        let secret = state
            .config
            .stripe
            .webhook_secret
            .as_deref()
            .ok_or_else(|| ApiError::unavailable("the billing webhook secret is not configured"))?;
        let body = read_body(req, MAX_WEBHOOK_BYTES).await?;
        let signature = headers
            .get("stripe-signature")
            .and_then(|value| value.to_str().ok())
            .ok_or_else(invalid_signature)?;
        let now_seconds = now_ms() / 1000;
        verify_signature(
            secret,
            signature,
            &body,
            now_seconds,
            state.config.stripe.tolerance_seconds,
        )?;
        let event: StripeEvent =
            serde_json::from_slice(&body).map_err(|_| ApiError::invalid_request("the body is not a Stripe event"))?;
        if !(1..=128).contains(&event.id.chars().count())
            || !(1..=128).contains(&event.kind.chars().count())
        {
            return Err(ApiError::invalid_request("the Stripe event envelope is out of bounds"));
        }
        if event.livemode && !state.config.stripe.allow_live {
            return Err(ApiError::invalid_request("live-mode events are not accepted"));
        }
        let created: String = match &event.created {
            Value::String(text) => text.clone(),
            other => other.to_string(),
        };
        let created: String = created.chars().take(40).collect();
        let now = now_ms();
        let mut conn = state.db.conn().await?;
        let tx = conn.transaction().await?;
        let inserted = tx
            .execute(
                "INSERT INTO stripe_events (event_id, type, livemode, created, received_at_ms)
                 VALUES ($1, $2, $3, $4, $5) ON CONFLICT (event_id) DO NOTHING",
                &[&event.id, &event.kind, &event.livemode, &created, &now],
            )
            .await?;
        if inserted > 0 {
            apply_event(&tx, &event).await?;
            tx.execute(
                "UPDATE stripe_events SET processed_at_ms = $2 WHERE event_id = $1",
                &[&event.id, &now],
            )
            .await?;
        }
        tx.commit().await?;
        tracing::info!(event_id = %event.id, event_type = %event.kind, duplicate = inserted == 0, "billing event received");
        Ok::<_, ApiError>(Json(WebhookAck { received: true }).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

// Real Stripe events carry more top-level fields than the generated envelope allows.
#[derive(Deserialize)]
struct StripeEvent {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    created: Value,
    #[serde(default)]
    livemode: bool,
    data: StripeEventData,
}

#[derive(Deserialize)]
struct StripeEventData {
    object: Value,
}

/// The billing endpoint of a request: the real Stripe API or the built-in fake.
struct BillingTarget {
    base_url: String,
    secret_key: String,
}

/// The endpoint to bill at. Test mode without a key bills at the built-in fake.
fn billing(state: &AppState) -> Result<BillingTarget, ApiError> {
    let config = &state.config.stripe;
    if let Some(key) = config.secret_key.as_deref() {
        let live_key = !key.starts_with("sk_test_");
        if live_key && !config.allow_live && config.base_url == STRIPE_API_BASE_URL {
            return Err(ApiError::unavailable(
                "billing accepts Stripe test keys only",
            ));
        }
        return Ok(BillingTarget {
            base_url: config.base_url.clone(),
            secret_key: key.to_string(),
        });
    }
    if state.config.test_mode {
        return Ok(BillingTarget {
            base_url: format!("{}/test/stripe", state.origin),
            secret_key: "sk_test_fake".to_string(),
        });
    }
    Err(ApiError::unavailable("billing is not configured"))
}

async fn post(
    state: &AppState,
    target: &BillingTarget,
    path: &str,
    pairs: &[(&str, &str)],
) -> Result<reqwest::Response, ApiError> {
    let url = format!("{}{path}", target.base_url);
    state
        .http
        .post(url)
        .bearer_auth(&target.secret_key)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(form_body(pairs))
        .send()
        .await
        .map_err(|error| {
            tracing::error!(error = %error, "the billing provider is unreachable");
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                ProtocolErrorTag::Unavailable,
                "the billing provider is unreachable",
            )
        })
}

async fn decode_response(response: reqwest::Response) -> Result<Value, ApiError> {
    let status = response.status();
    let bytes = response.bytes().await.map_err(|error| {
        tracing::error!(error = %error, "the billing response could not be read");
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            ProtocolErrorTag::Unavailable,
            "the billing provider returned an unreadable response",
        )
    })?;
    let value: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if !status.is_success() {
        let kind = value
            .get("error")
            .and_then(|error| error.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        tracing::warn!(
            status = status.as_u16(),
            kind,
            "the billing provider rejected a request"
        );
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            ProtocolErrorTag::Unavailable,
            "the billing provider rejected the request",
        ));
    }
    Ok(value)
}

fn form_body(pairs: &[(&str, &str)]) -> String {
    let mut form = url::form_urlencoded::Serializer::new(String::new());
    for (name, value) in pairs {
        form.append_pair(name, value);
    }
    form.finish()
}

fn text_field(value: &Value, name: &str) -> Result<String, ApiError> {
    value
        .get(name)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| ApiError::internal("the billing response is missing a field"))
}

fn decode_enum<T: serde::de::DeserializeOwned>(value: &str) -> Option<T> {
    serde_json::from_value(Value::String(value.to_string())).ok()
}

fn invalid_signature() -> ApiError {
    ApiError::invalid_request("the webhook signature is invalid")
}

/// Stripe signs `{timestamp}.{raw body}` with HMAC-SHA256 and sends hex digests as `v1`.
fn verify_signature(
    secret: &str,
    header: &str,
    body: &[u8],
    now_seconds: i64,
    tolerance_seconds: i64,
) -> Result<(), ApiError> {
    let mut timestamp: Option<i64> = None;
    let mut signatures: Vec<Vec<u8>> = Vec::new();
    for part in header.split(',') {
        let Some((key, value)) = part.trim().split_once('=') else {
            continue;
        };
        match key {
            "t" => timestamp = value.parse::<i64>().ok(),
            "v1" => {
                if let Ok(bytes) = hex::decode(value) {
                    signatures.push(bytes);
                }
            }
            _ => {}
        }
    }
    let timestamp = timestamp.ok_or_else(invalid_signature)?;
    if (now_seconds - timestamp).abs() > tolerance_seconds {
        return Err(invalid_signature());
    }
    let mut signed = format!("{timestamp}.").into_bytes();
    signed.extend_from_slice(body);
    let expected = crypto::hmac_sha256(secret.as_bytes(), &signed);
    if signatures
        .iter()
        .any(|candidate| crypto::constant_time_eq(candidate, &expected))
    {
        Ok(())
    } else {
        Err(invalid_signature())
    }
}

async fn apply_event(tx: &Transaction<'_>, event: &StripeEvent) -> Result<(), ApiError> {
    let object = &event.data.object;
    let text = |name: &str| object.get(name).and_then(Value::as_str);
    let now = now_ms();
    match event.kind.as_str() {
        "checkout.session.completed" => {
            let account_id = text("client_reference_id").or_else(|| {
                object
                    .get("metadata")
                    .and_then(|metadata| metadata.get("account_id"))
                    .and_then(Value::as_str)
            });
            if let (Some(account_id), Some(customer)) = (account_id, text("customer")) {
                tx.execute(
                    "UPDATE accounts SET stripe_customer_id = $2, plan = 'pro',
                       subscription_status = 'active', updated_at_ms = $3 WHERE id = $1",
                    &[&account_id, &customer, &now],
                )
                .await?;
            }
        }
        "customer.subscription.created"
        | "customer.subscription.updated"
        | "customer.subscription.deleted" => {
            if let Some(customer) = text("customer") {
                let deleted = event.kind.ends_with(".deleted");
                let status = if deleted {
                    "canceled"
                } else {
                    subscription_status(text("status").unwrap_or(""))
                };
                let plan = if matches!(status, "active" | "trialing" | "past_due") {
                    "pro"
                } else {
                    "free"
                };
                let cancel = object
                    .get("cancel_at_period_end")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let period_end = object
                    .get("current_period_end")
                    .and_then(Value::as_i64)
                    .or_else(|| {
                        object
                            .get("items")
                            .and_then(|items| items.get("data"))
                            .and_then(Value::as_array)
                            .and_then(|items| items.first())
                            .and_then(|item| item.get("current_period_end"))
                            .and_then(Value::as_i64)
                    })
                    .map(|seconds| seconds * 1000);
                tx.execute(
                    "UPDATE accounts SET plan = $2, subscription_status = $3, cancel_at_period_end = $4,
                       current_period_end_ms = $5, updated_at_ms = $6 WHERE stripe_customer_id = $1",
                    &[&customer, &plan, &status, &cancel, &period_end, &now],
                )
                .await?;
            }
        }
        "invoice.payment_failed" => {
            if let Some(customer) = text("customer") {
                tx.execute(
                    "UPDATE accounts SET subscription_status = 'past_due', updated_at_ms = $2
                     WHERE stripe_customer_id = $1 AND subscription_status IN ('active', 'trialing')",
                    &[&customer, &now],
                )
                .await?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn subscription_status(stripe_status: &str) -> &'static str {
    match stripe_status {
        "active" => "active",
        "trialing" => "trialing",
        "past_due" => "past_due",
        "canceled" => "canceled",
        "incomplete" => "incomplete",
        _ => "past_due",
    }
}
