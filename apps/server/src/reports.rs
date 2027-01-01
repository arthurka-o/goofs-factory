use std::io::Cursor;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use goofs_protocol::{BetaReportRequest, BetaReportResponse, ProtocolErrorTag};
use serde_json::Value;
use tokio::sync::Semaphore;

use crate::db::DbError;
use crate::http::{ApiError, AppState, read_json};
use crate::{auth, gateway, now_ms};

const HOUR_MS: i64 = 3_600_000;
const REPORTS_PER_HOUR: i64 = 10;
static UPLOADS: Semaphore = Semaphore::const_new(8);

fn invalid() -> ApiError {
    ApiError::invalid_request("invalid beta report")
}

fn forbidden() -> ApiError {
    ApiError::new(
        StatusCode::FORBIDDEN,
        ProtocolErrorTag::Forbidden,
        "active beta account required",
    )
}

fn limited() -> ApiError {
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        ProtocolErrorTag::RateLimited,
        "beta report limit reached",
    )
    .retryable()
}

fn slug(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
}

fn valid_rating(r: &goofs_protocol::BetaGoofRating) -> bool {
    let mut paths = std::collections::HashSet::new();
    matches!(
        r.verdict.as_str(),
        "loved" | "changes" | "missed" | "broken"
    ) && matches!(r.context.as_str(), "rehearsal" | "live")
        && uuid::Uuid::parse_str(&r.job_id).is_ok()
        && slug(&r.goof_id)
        && r.tree_sha256.len() == 64
        && r.tree_sha256.bytes().all(|b| b.is_ascii_hexdigit())
        && r.failures <= r.interactions
        && !r.approved.is_empty()
        && r.conversation
            .iter()
            .all(|t| matches!(t.role.as_str(), "assistant" | "user"))
        && r.stages.iter().all(|s| slug(s))
        && r.calls.iter().all(|c| {
            slug(&c.stage)
                && c.cached_input_tokens
                    .zip(c.input_tokens)
                    .is_none_or(|(cached, input)| cached <= input)
        })
        && r.checks
            .iter()
            .all(|c| c.kind.split('.').all(|part| !part.is_empty() && slug(part)))
        && (r.partial || !r.source.is_empty())
        && r.source.iter().all(|f| {
            paths.insert(&f.path)
                && f.path.split('/').all(|s| {
                    !s.is_empty()
                        && !s.starts_with('.')
                        && s.bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-'))
                })
                && (f.path.ends_with(".ts")
                    || f.path.ends_with(".tsx")
                    || matches!(f.path.as_str(), "goof.json" | "sounds.json"))
        })
}

fn parse(value: Value) -> Result<BetaReportRequest, ApiError> {
    if !value.is_object()
        || value.get("diagnostics").is_some_and(|d| !d.is_object())
        || ["message", "screenshotPng", "rating"]
            .iter()
            .any(|key| value.get(key).is_some_and(Value::is_null))
    {
        return Err(invalid());
    }
    let report: BetaReportRequest = serde_json::from_value(value).map_err(|_| invalid())?;
    report.validate().map_err(|_| invalid())?;
    if report.report_id.len() != 36 || uuid::Uuid::parse_str(&report.report_id).is_err() {
        return Err(invalid());
    }
    if let Some(rating) = &report.rating
        && (report.kind != "feedback"
            || report.screenshot_png.is_some()
            || report.diagnostics.is_none()
            || !valid_rating(rating))
    {
        return Err(invalid());
    }
    match report.kind.as_str() {
        "feedback" if report.message.as_ref().is_some_and(|s| !s.contains('\0')) => {}
        "crash" | "error"
            if report.diagnostics.is_some()
                && report.message.is_none()
                && report.screenshot_png.is_none() => {}
        _ => return Err(invalid()),
    }
    if let Some(d) = &report.diagnostics
        && (d.version.contains('\0')
            || !matches!(d.platform.as_str(), "windows" | "linux" | "macos")
            || !slug(&d.screen)
            || !d.events.iter().all(|s| slug(s)))
    {
        return Err(invalid());
    }
    Ok(report)
}

fn screenshot(chunks: Vec<String>) -> Result<Vec<u8>, ApiError> {
    let encoded = chunks.concat();
    if encoded.len() > 2_800_000 {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    let mut cursor = Cursor::new(bytes);
    let mut decoder = png::Decoder::new(&mut cursor);
    decoder.set_ignore_text_chunk(true);
    decoder.set_ignore_iccp_chunk(true);
    let mut reader = decoder.read_info().map_err(|_| invalid())?;
    let info = reader.info();
    if info.animation_control.is_some()
        || info.width > 8192
        || info.height > 8192
        || info.width * info.height > 16_777_216
    {
        return Err(invalid());
    }
    while reader.next_row().map_err(|_| invalid())?.is_some() {}
    reader.finish().map_err(|_| invalid())?;
    if cursor.position() != cursor.get_ref().len() as u64 {
        return Err(invalid());
    }
    Ok(cursor.into_inner())
}

pub(crate) async fn submit(
    State(state): State<Arc<AppState>>,
    req: Request,
) -> Result<Json<BetaReportResponse>, ApiError> {
    let session = auth::require_session(&state, req.headers()).await?;
    let account = session.account_id;
    if state.config.beta_twitch_client_id.is_none() || !gateway::beta::account(&account) {
        return Err(forbidden());
    }
    let _permit = UPLOADS.try_acquire().map_err(|_| limited())?;
    let value = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        read_json(req, 2_900_000),
    )
    .await
    .map_err(|_| ApiError::unavailable("report upload timed out").retryable())??;
    let report = parse(value)?;
    let image = match report.screenshot_png {
        Some(chunks) => Some(
            tokio::task::spawn_blocking(move || screenshot(chunks))
                .await
                .map_err(|_| ApiError::internal("PNG validation failed"))??,
        ),
        None => None,
    };
    let rating = report
        .rating
        .map(serde_json::to_value)
        .transpose()
        .map_err(|_| invalid())?;
    if let Some(value) = &rating
        && serde_json::to_string(value)
            .map_err(|_| invalid())?
            .contains("\\u0000")
    {
        return Err(invalid());
    }
    let diagnostics = report
        .diagnostics
        .map(serde_json::to_value)
        .transpose()
        .map_err(|_| invalid())?;
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    // Serialize the quota and retry decisions across servers, and recheck revocation after upload.
    tx.query_opt(
        "SELECT 1 FROM beta_invites WHERE account_id = $1 AND revoked_at_ms IS NULL FOR UPDATE",
        &[&account],
    )
    .await?
    .ok_or_else(forbidden)?;
    let id = &report.report_id;
    let now = now_ms();
    let previous = tx
        .query_opt(
            "SELECT kind = $3 AND message IS NOT DISTINCT FROM $4
            AND screenshot_png IS NOT DISTINCT FROM $5 AND diagnostics IS NOT DISTINCT FROM $6
            AND rating IS NOT DISTINCT FROM $7
         FROM beta_reports WHERE account_id = $1 AND report_id = $2::text::uuid",
            &[
                &account,
                id,
                &report.kind,
                &report.message,
                &image,
                &diagnostics,
                &rating,
            ],
        )
        .await?;
    if let Some(row) = previous {
        if !row.get::<_, bool>(0) {
            return Err(ApiError::conflict("report ID already used"));
        }
    } else {
        let count = tx
            .query_one(
                "SELECT count(*) FROM beta_reports WHERE account_id = $1 AND created_at_ms > $2",
                &[&account, &(now - HOUR_MS)],
            )
            .await?
            .get::<_, i64>(0);
        if count >= REPORTS_PER_HOUR {
            return Err(limited());
        }
        tx.execute(
            "INSERT INTO beta_reports (account_id, report_id, kind, message, screenshot_png, diagnostics, created_at_ms, rating)
             VALUES ($1, $2::text::uuid, $3, $4, $5, $6, $7, $8)",
            &[&account, id, &report.kind, &report.message, &image, &diagnostics, &now, &rating],
        ).await?;
    }
    tx.commit().await?;
    Ok(Json(BetaReportResponse {
        report_id: report.report_id,
    }))
}

pub(crate) async fn purge(state: &AppState) -> Result<(), DbError> {
    let conn = state.db.conn().await?;
    conn.client()
        .execute(
            "DELETE FROM beta_reports WHERE created_at_ms <= $1",
            &[&(now_ms() - 30 * 24 * HOUR_MS)],
        )
        .await?;
    Ok(())
}
