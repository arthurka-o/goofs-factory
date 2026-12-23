//! The curated library: an index of immutable, content-hashed, Ed25519-signed artifacts.

use std::path::Path;
use std::sync::Arc;

use anyhow::{Context, bail};
use axum::Json;
use axum::extract::{Path as AxumPath, State};
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use goofs_protocol::{
    Effect, ExtensionDependency, IntegrationId, LibraryGoofEntry, LibraryIndex, PermissionAction,
    PermissionGrant, SignedArtifact,
};
use serde::Deserialize;
use tokio_postgres::Row;

use crate::crypto;
use crate::http::{ApiError, AppState};
use crate::now_ms;

const MAX_ARTIFACT_BYTES: u64 = 16 * 1024 * 1024;
const SEED_PREFIX: &str = "seed:";
const COLUMNS: &str = "artifact_id, goof_id, name, description, curated_version, digest, signature,
  size_bytes, media_type, integrations, permissions_summary, extension_dependencies";
const INDEX_SQL: &str = "SELECT DISTINCT ON (goof_id) artifact_id, goof_id, name, description,
  curated_version, digest, signature, size_bytes, media_type, integrations, permissions_summary,
  extension_dependencies FROM library_artifacts ORDER BY goof_id, created_at_ms DESC, artifact_id";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CatalogFile {
    #[serde(default)]
    release_id: Option<String>,
    items: Vec<CatalogItem>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct CatalogItem {
    goof_id: String,
    name: String,
    #[serde(default)]
    description: Option<String>,
    curated_version: String,
    file: String,
    #[serde(default = "default_media_type")]
    media_type: String,
    #[serde(default)]
    integrations: Vec<IntegrationId>,
    #[serde(default)]
    permissions_summary: Vec<PermissionGrant>,
    #[serde(default)]
    extension_dependencies: Vec<ExtensionDependency>,
}

fn default_media_type() -> String {
    "application/zip".to_string()
}

/// `GET /v1/library/index`: the newest curated artifact of every goof.
pub async fn index(State(state): State<Arc<AppState>>) -> Response {
    match index_inner(&state).await {
        Ok(index) => Json(index).into_response(),
        Err(error) => error.into_response(),
    }
}

/// `GET /v1/library/artifact/{id}`: the bytes, checked against the stored digest on every read.
pub async fn artifact(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match artifact_inner(&state, &id).await {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// Ingests `catalog.json` and the files next to it. A file already in the table is left alone.
pub async fn load_catalog(state: &AppState) -> anyhow::Result<()> {
    let Some(dir) = state.config.library_dir.clone() else {
        return Ok(());
    };
    let text = match tokio::fs::read_to_string(dir.join("catalog.json")).await {
        Ok(text) => text,
        Err(error) => {
            tracing::warn!(error = %error, "no library catalog.json; nothing ingested");
            return Ok(());
        }
    };
    let catalog: CatalogFile =
        serde_json::from_str(&text).context("parsing the library catalog")?;
    for item in &catalog.items {
        if let Err(error) = ingest(state, &dir, item, catalog.release_id.as_deref()).await {
            tracing::warn!(goof_id = %item.goof_id, error = %format!("{error:#}"), "library entry skipped");
        }
    }
    Ok(())
}

/// Publishes the built-in fixture of test mode. It is JSON, not a `.goof` package.
pub async fn seed_test_library(state: &AppState) -> anyhow::Result<()> {
    let Some(key) = &state.signing_key else {
        return Ok(());
    };
    let bytes = seed_bytes("test-goof");
    let digest = crypto::sha256_hex(&bytes);
    let signature = crypto::sign_hex(key, &bytes);
    let entry = LibraryGoofEntry {
        goof_id: "test-goof".to_string(),
        name: "Test Goof".to_string(),
        description: Some("Deterministic server fixture; it is not a .goof package.".to_string()),
        curated_version: "1.0.0".to_string(),
        artifact: SignedArtifact {
            url: format!("{}/v1/library/artifact/{digest}", state.origin),
            digest: digest.clone(),
            signature: signature.clone(),
            size_bytes: bytes.len() as i64,
            media_type: "application/json".to_string(),
        },
        integrations: vec![IntegrationId::Twitch],
        permissions_summary: vec![PermissionGrant {
            action: PermissionAction::TwitchChatRead,
            resource: "*".to_string(),
            effect: Effect::Allow,
        }],
        extension_dependencies: Vec::new(),
    };
    entry
        .validate()
        .map_err(|error| anyhow::anyhow!("the test fixture is outside the contract: {error}"))?;
    insert(
        state,
        &entry,
        &digest,
        "test-goof",
        Some("0.1.0"),
        &format!("{SEED_PREFIX}test-goof"),
    )
    .await?;
    Ok(())
}

async fn index_inner(state: &AppState) -> Result<LibraryIndex, ApiError> {
    let conn = state.db.conn().await?;
    let rows = conn.client().query(INDEX_SQL, &[]).await?;
    let mut items = Vec::with_capacity(rows.len());
    for row in &rows {
        match entry_from_row(&state.origin, row) {
            Some(entry) if entry.validate().is_ok() => items.push(entry),
            _ => tracing::warn!(artifact_id = %row.get::<_, String>(0), "library entry skipped"),
        }
    }
    let release_id = match &state.config.library_release_id {
        Some(release_id) => Some(release_id.clone()),
        None => conn
            .client()
            .query_opt(
                "SELECT release_id FROM library_artifacts WHERE release_id IS NOT NULL
                 ORDER BY created_at_ms DESC LIMIT 1",
                &[],
            )
            .await?
            .and_then(|row| row.get::<_, Option<String>>(0)),
    };
    let index = LibraryIndex { release_id, items };
    if index.validate().is_err() {
        return Err(ApiError::internal(
            "the library index is outside the contract",
        ));
    }
    Ok(index)
}

async fn artifact_inner(state: &AppState, id: &str) -> Result<Response, ApiError> {
    if id.len() != 64 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(ApiError::not_found("unknown artifact"));
    }
    let conn = state.db.conn().await?;
    let row = conn
        .client()
        .query_opt(
            "SELECT digest, signature, size_bytes, media_type, storage_path
             FROM library_artifacts WHERE artifact_id = $1",
            &[&id],
        )
        .await?
        .ok_or_else(|| ApiError::not_found("unknown artifact"))?;
    let digest: String = row.get(0);
    let signature: String = row.get(1);
    let size_bytes: i64 = row.get(2);
    let media_type: String = row.get(3);
    let storage_path: String = row.get(4);
    let bytes = read_artifact(state, &storage_path).await?;
    if bytes.len() as i64 != size_bytes || crypto::sha256_hex(&bytes) != digest {
        return Err(ApiError::internal(
            "the artifact failed its integrity check",
        ));
    }
    let header_value = |value: String| {
        HeaderValue::from_str(&value)
            .map_err(|_| ApiError::internal("an artifact header is not a header value"))
    };
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, header_value(media_type)?);
    headers.insert(header::ETAG, header_value(format!("\"sha256:{digest}\""))?);
    headers.insert("x-content-sha256", header_value(digest)?);
    headers.insert("x-content-signature", header_value(signature)?);
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=31536000, immutable"),
    );
    Ok((headers, bytes).into_response())
}

async fn read_artifact(state: &AppState, storage_path: &str) -> Result<Vec<u8>, ApiError> {
    if let Some(goof_id) = storage_path.strip_prefix(SEED_PREFIX) {
        return Ok(seed_bytes(goof_id));
    }
    let dir = state
        .config
        .library_dir
        .as_ref()
        .ok_or_else(|| ApiError::internal("the artifact storage is not configured"))?;
    tokio::fs::read(dir.join(storage_path))
        .await
        .map_err(|_| ApiError::internal("the artifact bytes are unavailable"))
}

fn seed_bytes(goof_id: &str) -> Vec<u8> {
    format!(
        "{{\"format\":\"goofs-library-fixture\",\"goofId\":\"{goof_id}\",\"curatedVersion\":\"1.0.0\"}}\n"
    )
    .into_bytes()
}

fn entry_from_row(origin: &str, row: &Row) -> Option<LibraryGoofEntry> {
    let artifact_id: String = row.get(0);
    Some(LibraryGoofEntry {
        goof_id: row.get(1),
        name: row.get(2),
        description: row.get(3),
        curated_version: row.get(4),
        artifact: SignedArtifact {
            url: format!("{origin}/v1/library/artifact/{artifact_id}"),
            digest: row.get(5),
            signature: row.get(6),
            size_bytes: row.get(7),
            media_type: row.get(8),
        },
        integrations: serde_json::from_value(row.get(9)).ok()?,
        permissions_summary: serde_json::from_value(row.get(10)).ok()?,
        extension_dependencies: serde_json::from_value(row.get(11)).ok()?,
    })
}

async fn ingest(
    state: &AppState,
    dir: &Path,
    item: &CatalogItem,
    release_id: Option<&str>,
) -> anyhow::Result<()> {
    if !safe_file_name(&item.file) {
        bail!("the artifact file must be a plain file name");
    }
    let bytes = tokio::fs::read(dir.join(&item.file))
        .await
        .with_context(|| format!("reading {}", item.file))?;
    if bytes.len() as u64 > MAX_ARTIFACT_BYTES {
        bail!("the artifact is larger than the library limit");
    }
    let digest = crypto::sha256_hex(&bytes);
    let conn = state.db.conn().await?;
    let known = conn
        .client()
        .query_opt(
            "SELECT 1 FROM library_artifacts WHERE artifact_id = $1",
            &[&digest],
        )
        .await?
        .is_some();
    if known {
        return Ok(());
    }
    // Without a key the server only hosts what a protected environment already published.
    let Some(key) = &state.signing_key else {
        bail!("the artifact is not published yet and no signing key is configured");
    };
    let signature = crypto::sign_hex(key, &bytes);
    let entry = LibraryGoofEntry {
        goof_id: item.goof_id.clone(),
        name: item.name.clone(),
        description: item.description.clone(),
        curated_version: item.curated_version.clone(),
        artifact: SignedArtifact {
            url: format!("{}/v1/library/artifact/{digest}", state.origin),
            digest: digest.clone(),
            signature,
            size_bytes: bytes.len() as i64,
            media_type: item.media_type.clone(),
        },
        integrations: item.integrations.clone(),
        permissions_summary: item.permissions_summary.clone(),
        extension_dependencies: item.extension_dependencies.clone(),
    };
    entry
        .validate()
        .map_err(|error| anyhow::anyhow!("the catalog entry is outside the contract: {error}"))?;
    insert(
        state,
        &entry,
        &digest,
        &item.goof_id,
        release_id,
        &item.file,
    )
    .await?;
    Ok(())
}

async fn insert(
    state: &AppState,
    entry: &LibraryGoofEntry,
    digest: &str,
    goof_id: &str,
    release_id: Option<&str>,
    storage_path: &str,
) -> anyhow::Result<()> {
    let conn = state.db.conn().await?;
    conn.client()
        .execute(
            &format!(
                "INSERT INTO library_artifacts ({COLUMNS}, release_id, storage_path, created_at_ms)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
                 ON CONFLICT (artifact_id) DO NOTHING"
            ),
            &[
                &digest,
                &goof_id,
                &entry.name,
                &entry.description,
                &entry.curated_version,
                &entry.artifact.digest,
                &entry.artifact.signature,
                &entry.artifact.size_bytes,
                &entry.artifact.media_type,
                &serde_json::to_value(&entry.integrations)?,
                &serde_json::to_value(&entry.permissions_summary)?,
                &serde_json::to_value(&entry.extension_dependencies)?,
                &release_id,
                &storage_path,
                &now_ms(),
            ],
        )
        .await?;
    Ok(())
}

fn safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.contains(['/', '\\', '\0'])
        && name != "."
        && name != ".."
}
