//! The cached curated library: signed artifacts the desktop verified once.

use std::path::Path;

use ed25519_dalek::{Signature, VerifyingKey};
use goofs_protocol::SignatureStatus;
use serde_json::{Value, json};

use crate::contract::fingerprint_bytes;
use crate::storage::{LibraryEntryRecord, Storage, now_ms};

use super::error::{GoofError, GoofResult};

/// Settings key of the cached artifact index.
pub const LIBRARY_INDEX: &str = "library.index";
/// Settings key prefix of the signature of one cached artifact.
pub const LIBRARY_SIGNATURE_PREFIX: &str = "library.signature.";
/// Environment variable holding the hex public key of the curated library.
pub const LIBRARY_PUBKEY_ENV: &str = "GOOFS_LIBRARY_PUBKEY";
/// File in the profile resources holding the hex public key of the curated library.
pub const LIBRARY_PUBKEY_FILE: &str = "library.pub";

/// One cached artifact.
#[derive(Debug, Clone)]
pub struct LibraryArtifact {
    pub record: LibraryEntryRecord,
    pub signature: SignatureStatus,
}

/// The local cache of curated artifacts.
#[derive(Debug, Clone)]
pub struct LibraryStore {
    storage: Storage,
    public_key: Option<VerifyingKey>,
}

impl LibraryStore {
    /// Builds a store; the public key comes from the environment or the profile resources.
    pub fn new(storage: Storage, resources: &Path) -> Self {
        let hex_key = std::env::var(LIBRARY_PUBKEY_ENV)
            .ok()
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                std::fs::read_to_string(resources.join(LIBRARY_PUBKEY_FILE))
                    .ok()
                    .map(|text| text.trim().to_string())
            });
        let public_key = hex_key.and_then(|text| {
            let bytes = hex::decode(text.trim()).ok()?;
            let array: [u8; 32] = bytes.try_into().ok()?;
            VerifyingKey::from_bytes(&array).ok()
        });
        Self {
            storage,
            public_key,
        }
    }

    fn signature_key(id: &str) -> String {
        format!("{LIBRARY_SIGNATURE_PREFIX}{id}")
    }

    fn index(&self) -> GoofResult<Vec<String>> {
        Ok(self
            .storage
            .setting(LIBRARY_INDEX)?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default())
    }

    fn verify(&self, body: &[u8], digest: &str, signature: Option<&str>) -> SignatureStatus {
        if fingerprint_bytes(body) != super::fingerprint::normalize_digest(digest) {
            return SignatureStatus::Invalid;
        }
        match (&self.public_key, signature) {
            (Some(key), Some(signature)) => {
                let Ok(bytes) = hex::decode(signature.trim()) else {
                    return SignatureStatus::Invalid;
                };
                let Ok(array) = <[u8; 64]>::try_from(bytes.as_slice()) else {
                    return SignatureStatus::Invalid;
                };
                let signature = Signature::from_bytes(&array);
                if key.verify_strict(body, &signature).is_ok() {
                    SignatureStatus::Curated
                } else {
                    SignatureStatus::Invalid
                }
            }
            (Some(_), None) => SignatureStatus::Invalid,
            // Curated artifacts are only accepted with a pinned key: fail closed.
            (None, _) => SignatureStatus::Invalid,
        }
    }

    /// Caches one artifact after checking its digest and, when a key is configured, its signature.
    ///
    /// The signature is an Ed25519 signature over the artifact bytes, hex encoded.
    pub fn cache(
        &self,
        id: &str,
        channel: &str,
        version: &str,
        digest: &str,
        body: Vec<u8>,
        signature: Option<&str>,
    ) -> GoofResult<Value> {
        crate::contract::validate_id(id, 64)?;
        crate::contract::validate_id(channel, 32)?;
        crate::contract::validate_id(version, 32)?;
        if version.contains("..") || version.contains('/') || version.contains('\\') {
            return Err(GoofError::new("invalid_request", "version is malformed").with_path(id));
        }
        if body.len() as u64 > super::package::ImportLimits::default().max_archive_bytes {
            return Err(
                GoofError::new("too_large", "the artifact exceeds the archive budget")
                    .with_path(id.to_string()),
            );
        }
        let status = self.verify(&body, digest, signature);
        if status != SignatureStatus::Curated {
            return Err(
                GoofError::new("invalid_signature", "the artifact failed verification")
                    .with_path(id.to_string()),
            );
        }
        let record = LibraryEntryRecord {
            id: id.to_string(),
            channel: channel.to_string(),
            version: version.to_string(),
            digest: super::fingerprint::normalize_digest(digest),
            body,
            fetched_at: now_ms(),
        };
        self.storage.upsert_library(&record)?;
        self.storage.set_setting(
            &Self::signature_key(id),
            signature.unwrap_or_default().trim(),
        )?;
        let mut ids = self.index()?;
        if !ids.contains(&record.id) {
            ids.push(record.id.clone());
            self.storage
                .set_setting(LIBRARY_INDEX, &serde_json::to_string(&ids)?)?;
        }
        Ok(json!({
            "id": record.id,
            "channel": record.channel,
            "version": record.version,
            "digest": record.digest,
            "bytes": record.body.len(),
            "signature": status,
        }))
    }

    /// Reads one cached artifact.
    ///
    /// The signature is kept beside the artifact so a cached download is verified again on
    /// every read instead of once at fetch time.
    pub fn get(&self, id: &str) -> GoofResult<Option<LibraryArtifact>> {
        let Some(record) = self.storage.library(id)? else {
            return Ok(None);
        };
        let stored = self
            .storage
            .setting(&Self::signature_key(id))?
            .map(|raw| raw.trim().to_string())
            .filter(|raw| !raw.is_empty());
        let signature = self.verify(&record.body, &record.digest, stored.as_deref());
        Ok(Some(LibraryArtifact { record, signature }))
    }

    /// Lists the cached artifacts.
    pub fn list(&self) -> GoofResult<Vec<Value>> {
        let mut out = Vec::new();
        for id in self.index()? {
            if let Some(record) = self.storage.library(&id)? {
                out.push(json!({
                    "id": record.id,
                    "channel": record.channel,
                    "version": record.version,
                    "digest": record.digest,
                    "bytes": record.body.len(),
                    "fetchedAt": record.fetched_at,
                }));
            }
        }
        Ok(out)
    }
}
