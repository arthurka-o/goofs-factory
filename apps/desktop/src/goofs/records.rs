//! Persisted records of the goof layer: import sessions, install states, instance contracts and
//! state backups. They live in the database, outside the workspace.

use std::path::PathBuf;

use goofs_protocol::{
    GoofConsentChange, GoofConsentCheck, GoofImportPreview, GoofPackageTest, GoofPackageTestStatus,
    PermissionGrant, SignatureStatus,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contract::fingerprint;
use crate::storage::{Storage, WorkspaceSnapshotRecord, now_ms};

use super::candidate::{AcceptedContract, CandidateReport};
use super::error::{GoofError, GoofResult};
use super::fsutil::truncate_chars;
use super::package::{UnpackedPackage, required_permissions_with_panel};

/// Settings prefix of one import session.
pub const IMPORT_PREFIX: &str = "goof.import.";
/// Settings key of the import session index.
pub const IMPORT_INDEX: &str = "goof.imports";
/// Settings prefix of the install state of one goof.
pub const INSTALL_PREFIX: &str = "goof.install.";
/// Settings prefix of the state contract an instance was pinned to.
pub const INSTANCE_CONTRACT_PREFIX: &str = "goof.instance-contract.";
/// Path prefix of a durable state backup.
pub const STATE_BACKUP_PREFIX: &str = "state-backup/";

/// Where an import stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportStatus {
    Staged,
    Failed,
    InstalledDisabled,
    InstalledEnabled,
    Replaced,
    Declined,
}

/// An untrusted package that was unpacked, checked and previewed.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSession {
    pub id: String,
    pub package_digest: String,
    pub archive_sha256: String,
    pub source_dir: PathBuf,
    pub manifest: goofs_protocol::GoofPackageManifest,
    pub preview: GoofImportPreview,
    pub report: CandidateReport,
    pub status: ImportStatus,
    pub ok: bool,
    pub signature: SignatureStatus,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub installed_id: Option<String>,
}

/// What a user decided about an import.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDecisionRequest {
    pub session_id: String,
    pub decision: goofs_protocol::GoofImportDecision,
    #[serde(default)]
    pub consents: Vec<PermissionGrant>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_id: Option<String>,
}

/// What an import decision produced.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome {
    pub session_id: String,
    pub status: ImportStatus,
    pub goof_id: String,
    pub path: PathBuf,
    pub tree_sha256: String,
    pub enabled: bool,
    pub consent: GoofConsentCheck,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup: Option<PathBuf>,
}

/// The install state of one goof: disabled until the user consents to its permissions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallState {
    pub goof_id: String,
    pub package_digest: String,
    pub tree_sha256: String,
    pub enabled: bool,
    pub capabilities: Vec<PermissionGrant>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required_capabilities: Vec<PermissionGrant>,
    pub signature: SignatureStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accepted_at: Option<i64>,
}

/// The database records of the goof layer.
#[derive(Debug, Clone)]
pub struct Records {
    storage: Storage,
}

impl Records {
    /// Builds the records over the local database.
    pub fn new(storage: Storage) -> Self {
        Self { storage }
    }

    /// The database the records live in.
    pub fn storage(&self) -> &Storage {
        &self.storage
    }

    /// Persists an import session.
    pub fn save_session(&self, session: &ImportSession) -> GoofResult<()> {
        self.storage.set_setting(
            &format!("{IMPORT_PREFIX}{}", session.id),
            &serde_json::to_string(session)?,
        )?;
        let mut ids: Vec<String> = self
            .storage
            .setting(IMPORT_INDEX)?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        if !ids.contains(&session.id) {
            ids.push(session.id.clone());
            self.storage
                .set_setting(IMPORT_INDEX, &serde_json::to_string(&ids)?)?;
        }
        Ok(())
    }

    /// Reads an import session.
    pub fn session(&self, id: &str) -> GoofResult<Option<ImportSession>> {
        let Some(raw) = self.storage.setting(&format!("{IMPORT_PREFIX}{id}"))? else {
            return Ok(None);
        };
        if raw.is_empty() {
            return Ok(None);
        }
        let session: ImportSession = serde_json::from_str(&raw)
            .map_err(|error| GoofError::new("invalid_session", error.to_string()).with_path(id))?;
        Ok(Some(session))
    }

    /// Lists the import sessions, oldest first.
    pub fn sessions(&self) -> GoofResult<Vec<ImportSession>> {
        let ids: Vec<String> = self
            .storage
            .setting(IMPORT_INDEX)?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        let mut out = Vec::new();
        for id in ids {
            if let Some(session) = self.session(&id)? {
                out.push(session);
            }
        }
        out.sort_by_key(|session| session.created_at);
        Ok(out)
    }

    /// The install state of a goof.
    pub fn install_state(&self, goof_id: &str) -> GoofResult<Option<InstallState>> {
        let Some(raw) = self
            .storage
            .setting(&format!("{INSTALL_PREFIX}{goof_id}"))?
        else {
            return Ok(None);
        };
        if raw.is_empty() {
            return Ok(None);
        }
        Ok(serde_json::from_str(&raw).ok())
    }

    /// Records the install state of a goof.
    pub fn set_install_state(&self, state: &InstallState) -> GoofResult<()> {
        self.storage.set_setting(
            &format!("{INSTALL_PREFIX}{}", state.goof_id),
            &serde_json::to_string(state)?,
        )?;
        Ok(())
    }

    /// The state contract an instance was pinned to.
    pub fn instance_contract(&self, instance_id: &str) -> GoofResult<Option<AcceptedContract>> {
        let Some(raw) = self
            .storage
            .setting(&format!("{INSTANCE_CONTRACT_PREFIX}{instance_id}"))?
        else {
            return Ok(None);
        };
        if raw.is_empty() {
            return Ok(None);
        }
        Ok(serde_json::from_str(&raw).ok())
    }

    /// Pins an instance to a state contract.
    pub fn set_instance_contract(
        &self,
        instance_id: &str,
        accepted: &AcceptedContract,
    ) -> GoofResult<()> {
        self.storage.set_setting(
            &format!("{INSTANCE_CONTRACT_PREFIX}{instance_id}"),
            &serde_json::to_string(accepted)?,
        )?;
        Ok(())
    }

    /// Keeps a copy of a durable state before it is reset or replaced.
    pub fn backup_state(&self, instance_id: &str, state: &Value) -> GoofResult<String> {
        let id = uuid::Uuid::new_v4().to_string();
        let content = serde_json::to_vec(state)?;
        self.storage
            .insert_workspace_snapshot(&WorkspaceSnapshotRecord {
                id: id.clone(),
                path: format!("{STATE_BACKUP_PREFIX}{instance_id}"),
                digest: fingerprint(state),
                content,
                created_at: now_ms(),
            })?;
        Ok(id)
    }

    /// The state backups of an instance, oldest first.
    pub fn state_backups(&self, instance_id: &str) -> GoofResult<Vec<WorkspaceSnapshotRecord>> {
        Ok(self
            .storage
            .workspace_snapshots(&format!("{STATE_BACKUP_PREFIX}{instance_id}"))?)
    }
}

/// Whether a package needs a new consent compared with what was accepted before.
pub fn needs_consent(
    previous: Option<&InstallState>,
    package_digest: &str,
    tree_sha256: &str,
    capabilities: &[PermissionGrant],
) -> GoofConsentCheck {
    let mut changes = Vec::new();
    match previous {
        None => {}
        Some(state) => {
            if state.package_digest != package_digest || state.tree_sha256 != tree_sha256 {
                changes.push(GoofConsentChange::Bytes);
            }
            if !same_capabilities(&state.capabilities, capabilities) {
                changes.push(GoofConsentChange::Capabilities);
            }
        }
    }
    GoofConsentCheck {
        needs_consent: previous.is_none() || !changes.is_empty(),
        changes,
    }
}

/// The grants of a consent that cover the required permissions, in required order.
pub fn accepted_consents(
    required: &[PermissionGrant],
    granted: &[PermissionGrant],
) -> Vec<PermissionGrant> {
    required
        .iter()
        .filter(|grant| grant.effect != goofs_protocol::Effect::Deny)
        .filter_map(|grant| {
            granted
                .iter()
                .find(|consent| {
                    consent.action == grant.action
                        && consent.resource == grant.resource
                        && consent.effect == goofs_protocol::Effect::Allow
                })
                .map(|_| PermissionGrant {
                    action: grant.action,
                    resource: grant.resource.clone(),
                    effect: goofs_protocol::Effect::Allow,
                })
        })
        .collect()
}

fn same_capabilities(left: &[PermissionGrant], right: &[PermissionGrant]) -> bool {
    let key = |grant: &PermissionGrant| {
        format!(
            "{}|{}|{}",
            serde_json::to_value(grant.action)
                .ok()
                .and_then(|value| value.as_str().map(str::to_string))
                .unwrap_or_default(),
            grant.resource,
            serde_json::to_value(grant.effect)
                .ok()
                .and_then(|value| value.as_str().map(str::to_string))
                .unwrap_or_default(),
        )
    };
    let mut left: Vec<String> = left.iter().map(key).collect();
    let mut right: Vec<String> = right.iter().map(key).collect();
    left.sort();
    right.sort();
    left == right
}

/// The permissions the user has not consented to yet.
pub fn missing_consents(
    required: &[PermissionGrant],
    granted: &[PermissionGrant],
) -> Vec<PermissionGrant> {
    required
        .iter()
        .filter(|grant| grant.effect != goofs_protocol::Effect::Deny)
        .filter(|grant| {
            !granted.iter().any(|consent| {
                consent.action == grant.action
                    && consent.resource == grant.resource
                    && consent.effect == goofs_protocol::Effect::Allow
            })
        })
        .cloned()
        .collect()
}

/// The scenario results of a checked package.
pub fn package_tests(report: &CandidateReport) -> Vec<GoofPackageTest> {
    report
        .tests
        .iter()
        .filter_map(|result| {
            let scenario = report
                .scenarios
                .iter()
                .find(|scenario| scenario.id == result.id)?
                .clone();
            let status = match result.status.as_str() {
                "passed" => GoofPackageTestStatus::Passed,
                "failed" => GoofPackageTestStatus::Failed,
                _ => GoofPackageTestStatus::Skipped,
            };
            Some(GoofPackageTest {
                scenario,
                status,
                message: result
                    .message
                    .as_ref()
                    .filter(|message| !message.is_empty())
                    .map(|message| truncate_chars(message, 256)),
            })
        })
        .collect()
}

/// Builds the preview the user sees before anything is installed.
pub fn build_preview(
    package: &UnpackedPackage,
    tests: Vec<GoofPackageTest>,
    signature: SignatureStatus,
    warnings: Vec<String>,
    panel: Option<&goofs_protocol::PanelManifest>,
) -> GoofResult<GoofImportPreview> {
    let preview = GoofImportPreview {
        package_digest: package.package_digest.clone(),
        manifest: package.manifest.clone(),
        signature_status: signature,
        tests,
        required_permissions: required_permissions_with_panel(&package.manifest.permissions, panel),
        warnings: warnings
            .into_iter()
            .filter(|warning| !warning.is_empty())
            .map(|warning| truncate_chars(&warning, 256))
            .take(64)
            .collect(),
    };
    super::package::validate_import_preview(&preview)?;
    Ok(preview)
}
