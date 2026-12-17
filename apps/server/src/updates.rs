//! Signed update manifests: one immutable release per channel sequence, always moving forward.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, RawQuery, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use ed25519_dalek::SigningKey;
use goofs_protocol::{
    UpdateArch, UpdateArtifact, UpdateChannel, UpdateCheckRequest, UpdateManifest, UpdatePlatform,
};
use serde::Deserialize;
use serde_json::Value;

use crate::crypto;
use crate::http::{ApiError, AppState, MAX_JSON_BODY, read_json, require_admin};
use crate::now_ms;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PublishRequest {
    release_id: String,
    #[serde(default)]
    published_at_ms: Option<i64>,
    artifacts: Vec<UpdateArtifact>,
}

/// `POST /v1/updates/check`: the newest signed manifest of a channel.
pub async fn check(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let outcome = async {
        let body: UpdateCheckRequest = read_json(req, MAX_JSON_BODY).await?;
        body.validate()
            .map_err(|error| ApiError::contract(&error))?;
        let channel = body.channel.unwrap_or(UpdateChannel::Stable);
        let manifest = newest_manifest(&state, channel).await?;
        Ok::<_, ApiError>(Json(manifest).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// `GET /v1/updates/{channel}/manifest`: the newest release, or 204 when the client is current.
pub async fn manifest(
    State(state): State<Arc<AppState>>,
    Path(channel): Path<String>,
    RawQuery(raw): RawQuery,
) -> Response {
    let outcome = async {
        let channel = parse_channel(&channel)?;
        let current = url::form_urlencoded::parse(raw.as_deref().unwrap_or("").as_bytes())
            .find(|(key, _)| key == "currentSequence")
            .and_then(|(_, value)| value.parse::<i64>().ok());
        let manifest = newest_manifest(&state, channel).await?;
        if current.is_some_and(|current| manifest.sequence <= current) {
            return Ok(StatusCode::NO_CONTENT.into_response());
        }
        Ok::<_, ApiError>(Json(manifest).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// The newest stored manifest of a channel. It is signed over every artifact it holds.
async fn newest_manifest(
    state: &AppState,
    channel: UpdateChannel,
) -> Result<UpdateManifest, ApiError> {
    let conn = state.db.conn().await?;
    let row = conn
        .client()
        .query_opt(
            "SELECT sequence, release_id, published_at_ms, artifacts, signature
             FROM update_releases WHERE channel = $1 ORDER BY sequence DESC LIMIT 1",
            &[&channel_name(channel)],
        )
        .await?
        .ok_or_else(|| ApiError::not_found("the channel has no release"))?;
    let artifacts: Vec<UpdateArtifact> = serde_json::from_value(row.get(3))
        .map_err(|_| ApiError::internal("the stored release artifacts are unreadable"))?;
    let manifest = UpdateManifest {
        sequence: row.get(0),
        release_id: row.get(1),
        channel,
        published_at_ms: row.get(2),
        artifacts,
        signature: row.get(4),
    };
    if manifest.validate().is_err() {
        return Err(ApiError::internal(
            "the stored manifest is outside the contract",
        ));
    }
    Ok(manifest)
}

/// `POST /v1/updates/{channel}/releases`: publish a release. It needs the admin token and a key.
pub async fn publish_release(
    State(state): State<Arc<AppState>>,
    Path(channel): Path<String>,
    headers: HeaderMap,
    req: Request,
) -> Response {
    let outcome = async {
        require_admin(&state, &headers)?;
        let channel = parse_channel(&channel)?;
        let body: PublishRequest = read_json(req, MAX_JSON_BODY).await?;
        let published_at_ms = body.published_at_ms.unwrap_or_else(now_ms);
        let manifest = publish(
            &state,
            channel,
            body.release_id,
            published_at_ms,
            body.artifacts,
        )
        .await?;
        Ok::<_, ApiError>((StatusCode::CREATED, Json(manifest)).into_response())
    }
    .await;
    match outcome {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// Appends a release with the next sequence of the channel and signs the manifest.
pub async fn publish(
    state: &AppState,
    channel: UpdateChannel,
    release_id: String,
    published_at_ms: i64,
    artifacts: Vec<UpdateArtifact>,
) -> Result<UpdateManifest, ApiError> {
    let signing_key = state
        .signing_key
        .as_ref()
        .ok_or_else(|| ApiError::unavailable("no signing key is configured for publishing"))?;
    let name = channel_name(channel);
    let mut conn = state.db.conn().await?;
    let tx = conn.transaction().await?;
    // One publisher at a time per channel: the sequence is read and written under this lock.
    tx.query_one("SELECT pg_advisory_xact_lock($1)", &[&channel_lock(name)])
        .await?;
    let previous = tx
        .query_opt(
            "SELECT sequence, published_at_ms FROM update_releases
             WHERE channel = $1 ORDER BY sequence DESC LIMIT 1",
            &[&name],
        )
        .await?;
    let sequence = match &previous {
        Some(row) => row.get::<_, i64>(0) + 1,
        None => 1,
    };
    if previous.is_some_and(|row| published_at_ms < row.get::<_, i64>(1)) {
        return Err(ApiError::conflict(
            "the release is older than the current release of the channel",
        ));
    }
    let mut manifest = UpdateManifest {
        sequence,
        release_id,
        channel,
        published_at_ms,
        artifacts,
        signature: String::new(),
    };
    manifest.signature = sign_manifest(signing_key, &manifest)?;
    manifest
        .validate()
        .map_err(|error| ApiError::contract(&error))?;
    let artifacts = serde_json::to_value(&manifest.artifacts)
        .map_err(|_| ApiError::internal("the release artifacts are not serializable"))?;
    let inserted = tx
        .execute(
            "INSERT INTO update_releases (channel, sequence, release_id, published_at_ms, artifacts, signature, created_at_ms)
             VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING",
            &[
                &name,
                &manifest.sequence,
                &manifest.release_id,
                &manifest.published_at_ms,
                &artifacts,
                &manifest.signature,
                &now_ms(),
            ],
        )
        .await?;
    if inserted == 0 {
        return Err(ApiError::conflict("the release already exists"));
    }
    tx.commit().await?;
    Ok(manifest)
}

/// The exact bytes a desktop verifies: the canonical JSON of the manifest without `signature`.
pub fn manifest_payload(manifest: &UpdateManifest) -> Result<Vec<u8>, ApiError> {
    let mut value = serde_json::to_value(manifest)
        .map_err(|_| ApiError::internal("the manifest is not serializable"))?;
    if let Value::Object(entries) = &mut value {
        entries.remove("signature");
    }
    Ok(crypto::canonical_json(&value).into_bytes())
}

fn sign_manifest(key: &SigningKey, manifest: &UpdateManifest) -> Result<String, ApiError> {
    Ok(crypto::sign_hex(key, &manifest_payload(manifest)?))
}

/// Seeds one release per channel in test mode, each with downloadable signed artifacts.
pub async fn seed_test_releases(state: &AppState) -> anyhow::Result<()> {
    for (channel, release_id) in [
        (UpdateChannel::Stable, "0.1.0"),
        (UpdateChannel::Beta, "0.2.0-beta.1"),
    ] {
        let conn = state.db.conn().await?;
        let exists = conn
            .client()
            .query_opt(
                "SELECT 1 FROM update_releases WHERE channel = $1 LIMIT 1",
                &[&channel_name(channel)],
            )
            .await?
            .is_some();
        if exists {
            continue;
        }
        let artifacts = test_artifacts(state, release_id)?;
        publish(state, channel, release_id.to_string(), now_ms(), artifacts)
            .await
            .map_err(|error| anyhow::anyhow!("seeding the {release_id} release: {error}"))?;
    }
    Ok(())
}

/// The six signed test artifacts of a release, served by the test update route.
pub fn test_artifacts(state: &AppState, release_id: &str) -> Result<Vec<UpdateArtifact>, ApiError> {
    let key = state
        .signing_key
        .as_ref()
        .ok_or_else(|| ApiError::unavailable("test artifacts need a signing key"))?;
    let mut artifacts = Vec::new();
    for (platform, platform_name) in [
        (UpdatePlatform::Linux, "linux"),
        (UpdatePlatform::Windows, "windows"),
        (UpdatePlatform::Macos, "macos"),
    ] {
        for (arch, arch_name) in [(UpdateArch::X64, "x64"), (UpdateArch::Arm64, "arm64")] {
            let name = format!("{platform_name}-{arch_name}.bin");
            let bytes = test_update_bytes(release_id, &name);
            artifacts.push(UpdateArtifact {
                platform,
                arch,
                url: format!("{}/test/update/{release_id}/{name}", state.origin),
                digest: crypto::sha256_hex(&bytes),
                signature: crypto::sign_hex(key, &bytes),
                size_bytes: bytes.len() as i64,
            });
        }
    }
    Ok(artifacts)
}

/// The deterministic bytes of a test update artifact.
pub fn test_update_bytes(release_id: &str, name: &str) -> Vec<u8> {
    format!("goofs-factory test update\nrelease={release_id}\nartifact={name}\n").into_bytes()
}

pub fn parse_channel(value: &str) -> Result<UpdateChannel, ApiError> {
    match value {
        "stable" => Ok(UpdateChannel::Stable),
        "beta" => Ok(UpdateChannel::Beta),
        _ => Err(ApiError::not_found("unknown update channel")),
    }
}

fn channel_name(channel: UpdateChannel) -> &'static str {
    match channel {
        UpdateChannel::Stable => "stable",
        UpdateChannel::Beta => "beta",
    }
}

fn channel_lock(name: &str) -> i64 {
    let digest = crypto::sha256(name.as_bytes());
    i64::from_le_bytes([
        digest[0], digest[1], digest[2], digest[3], digest[4], digest[5], digest[6], digest[7],
    ])
}
