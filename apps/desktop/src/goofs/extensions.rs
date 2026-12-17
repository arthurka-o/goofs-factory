//! Local versioned extension packs: manifests, tree hashes, hash-bound consent and hot reload.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use goofs_protocol::{
    ExtensionPackEntry, ExtensionPackKind, ExtensionPackManifest, GoofConsentChange,
    PermissionAction, PermissionGrant,
};
use serde::{Deserialize, Serialize};

use crate::contract::fingerprint_bytes;
use crate::storage::{ConsentRecord, ExtensionInstallRecord, Storage, now_ms};

use super::error::{GoofError, GoofResult};
use super::fsutil::{self, Skip, truncate_chars};
use super::hooks::PanelScriptValidator;
use super::manifest::is_goof_id;
use super::panel::{self, PanelStore, parse_panel_tree, validate_panel_tree};

/// The authoring manifest of an extension pack.
pub const EXTENSION_FILE: &str = "extension.json";
/// Settings prefix of the active version of an extension.
pub const EXTENSION_ACTIVE_PREFIX: &str = "extension.active.";
/// Settings prefix of the consent of one extension version.
pub const EXTENSION_CONSENT_PREFIX: &str = "extension.consent.";
/// Settings prefix of the install record of one extension version.
pub const EXTENSION_RECORD_PREFIX: &str = "extension.install.";
/// The optional confined script of a panel plugin.
pub const PANEL_SCRIPT_FILE: &str = "panel.logic.js";

const NATIVE_EXTENSIONS: &[&str] = &[
    "so", "dylib", "dll", "exe", "node", "wasm", "o", "a", "lib", "pdb", "bin", "sys",
];

const SECRET_NAMES: &[&str] = &[
    "credentials.json",
    "secrets.json",
    "tokens.json",
    "voice-bindings.json",
    "id_rsa",
    "id_ed25519",
];

const SECRET_EXTENSIONS: &[&str] = &["pem", "key", "p12", "pfx", "env"];

const BANNED_SOURCE: &[&str] = &[
    "fetch(",
    "XMLHttpRequest",
    "WebSocket",
    "EventSource",
    "sendBeacon",
    "import(",
    "require(",
    "eval(",
    "new Function",
    "process.",
    "localStorage",
    "sessionStorage",
    "indexedDB",
    "document.cookie",
    "serviceWorker",
];

/// One entry of the authoring manifest of a pack.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthoringContribution {
    pub id: String,
    pub path: String,
}

/// The authoring manifest of a pack.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AuthoringExtensionManifest {
    pub api: i64,
    pub id: String,
    pub version: String,
    pub kind: ExtensionPackKind,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub capabilities: Vec<PermissionGrant>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contributions: Vec<AuthoringContribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// What one entry of a pack contributes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Contribution {
    pub kind: String,
    pub name: String,
    pub path: String,
}

/// Whether a pack version contributes, waits for consent or was rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionStatus {
    Active,
    Installed,
    PendingConsent,
    Rejected,
}

/// A consent pinned to the bytes and the capabilities of one pack version.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionConsent {
    pub extension_id: String,
    pub version: String,
    pub tree_sha256: String,
    pub capabilities: Vec<PermissionGrant>,
    pub granted: bool,
    pub granted_at: Option<i64>,
}

/// The record of one installed pack version.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionRecord {
    pub id: String,
    pub version: String,
    pub tree_sha256: String,
    pub capabilities: Vec<PermissionGrant>,
    pub installed_at: i64,
    /// The manifest of the pack, kept so a failed reload still reports the real one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manifest: Option<ExtensionPackManifest>,
    /// The compiled panel of the pack, kept so the accepted copy can contribute it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub panel: Option<goofs_protocol::PanelManifest>,
}

/// One version of an installed extension pack.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionVersion {
    pub id: String,
    pub version: String,
    pub path: PathBuf,
    pub manifest: ExtensionPackManifest,
    pub tree_sha256: String,
    pub status: ExtensionStatus,
    pub active: bool,
    pub needs_consent: bool,
    pub changes: Vec<GoofConsentChange>,
    pub contributions: Vec<Contribution>,
    pub rejected: Option<String>,
}

/// The result of inspecting a pack directory.
#[derive(Debug, Clone)]
pub struct Inspected {
    pub manifest: ExtensionPackManifest,
    pub tree_sha256: String,
    pub contributions: Vec<Contribution>,
    pub panel: Option<goofs_protocol::PanelManifest>,
    pub panel_source: Option<String>,
    pub component_exports: Vec<String>,
    pub files: Vec<(String, Vec<u8>)>,
}

/// How the dependencies of a goof resolve against the installed packs.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct DependencyReport {
    pub ok: bool,
    pub missing: Vec<String>,
    pub mismatched: Vec<String>,
}

/// One extension package a view bundle needs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct StagedPackage {
    pub specifier: String,
    pub files: Vec<(String, Vec<u8>)>,
}

/// The overlay component packages a view bundle is built with.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ViewExtensionPlan {
    pub packages: Vec<StagedPackage>,
}

fn extension_id_ok(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && id
            .chars()
            .next()
            .is_some_and(|ch| ch.is_ascii_alphanumeric())
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | ':'))
        && crate::contract::validate_id(id, 64).is_ok()
}

fn extension_version_ok(version: &str) -> bool {
    !version.is_empty()
        && version != "."
        && version != ".."
        && !version.contains("..")
        && !version.contains('/')
        && !version.contains('\\')
        && version.len() <= 32
        && version
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '+'))
}

fn allowed_capability(kind: ExtensionPackKind, grant: &PermissionGrant) -> bool {
    match kind {
        ExtensionPackKind::Data | ExtensionPackKind::OverlayComponents => false,
        ExtensionPackKind::RunePanel => matches!(
            grant.action,
            PermissionAction::StateRead | PermissionAction::ControlsUpdate
        ),
    }
}

fn is_native(bytes: &[u8]) -> bool {
    bytes.starts_with(b"\x7fELF")
        || bytes.starts_with(b"MZ")
        || bytes.starts_with(b"\0asm")
        || bytes.starts_with(&[0xfe, 0xed, 0xfa, 0xce])
        || bytes.starts_with(&[0xce, 0xfa, 0xed, 0xfe])
        || bytes.starts_with(&[0xca, 0xfe, 0xba, 0xbe])
}

fn rejected_path(relative: &str) -> Option<&'static str> {
    let lower = relative.to_ascii_lowercase();
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    if lower.split('/').any(|part| part == "node_modules") {
        return Some("npm plugins are not supported");
    }
    if name == "package.json" || name == "package-lock.json" || name == "pnpm-lock.yaml" {
        return Some("npm plugins are not supported");
    }
    if lower
        .split('/')
        .any(|part| part == "migrations" || part == "state")
    {
        return Some("extensions own no durable state or migrations");
    }
    let extension = name.rsplit('.').next().unwrap_or("");
    if NATIVE_EXTENSIONS.contains(&extension) {
        return Some("native and WebAssembly plugins are not supported");
    }
    if SECRET_NAMES.contains(&name)
        || SECRET_EXTENSIONS.contains(&extension)
        || name.starts_with(".env")
    {
        return Some("secret material is not accepted");
    }
    if extension == "sqlite" || extension == "db" {
        return Some("extensions own no durable state or migrations");
    }
    None
}

/// Reads, validates and hashes a pack directory without writing anything.
pub fn inspect(
    dir: &Path,
    panel_tree: Option<&goofs_protocol::PanelTree>,
    script_validator: Option<&dyn PanelScriptValidator>,
) -> GoofResult<Inspected> {
    let manifest_path = dir.join(EXTENSION_FILE);
    if !manifest_path.is_file() {
        return Err(
            GoofError::new("missing_manifest", "extension.json is missing")
                .with_path(EXTENSION_FILE),
        );
    }
    let bytes = fsutil::read_bounded(&manifest_path, fsutil::MAX_FILE_BYTES)?;
    let authoring: AuthoringExtensionManifest =
        serde_json::from_slice(&bytes).map_err(|error| {
            GoofError::new("invalid_manifest", error.to_string()).with_path(EXTENSION_FILE)
        })?;
    if authoring.api != 1 {
        return Err(GoofError::new("unsupported_api", "extension api must be 1")
            .with_path("api")
            .with_expected("1"));
    }
    if !extension_id_ok(&authoring.id) {
        return Err(
            GoofError::new("invalid_id", "extension id has unsupported characters").with_path("id"),
        );
    }
    if !extension_version_ok(&authoring.version) {
        return Err(
            GoofError::new("invalid_manifest", "version must be 1..=32 safe characters")
                .with_path("version"),
        );
    }
    if authoring.capabilities.len() > 64 {
        return Err(
            GoofError::new("invalid_manifest", "too many capabilities").with_path("capabilities")
        );
    }
    for capability in &authoring.capabilities {
        capability.validate()?;
        if !allowed_capability(authoring.kind, capability) {
            return Err(GoofError::new(
                "capability_not_allowed",
                "this kind of pack cannot request that capability",
            )
            .with_path("capabilities"));
        }
    }
    if fsutil::has_symlinks(dir, Skip::TREE) {
        return Err(GoofError::new(
            "symlink_not_allowed",
            "an extension pack holds no symbolic links",
        ));
    }
    let files = fsutil::read_tree(dir, Skip::TREE)?;
    let tree_sha256 = fsutil::tree_sha256(&files);
    let mut by_path: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    for (relative, content) in &files {
        if relative == EXTENSION_FILE {
            continue;
        }
        if let Some(reason) = rejected_path(relative) {
            return Err(GoofError::new("rejected_content", reason).with_path(relative.clone()));
        }
        if is_native(content) {
            return Err(GoofError::new(
                "rejected_content",
                "native and WebAssembly plugins are not supported",
            )
            .with_path(relative.clone()));
        }
        if fsutil::is_text_path(relative) {
            let text = String::from_utf8_lossy(content);
            if let Some(url) = fsutil::find_remote_url(&text) {
                return Err(GoofError::new(
                    "remote_url",
                    "extension files must not reference remote URLs",
                )
                .with_path(relative.clone())
                .with_expected(format!("no {url}")));
            }
            if authoring.kind != ExtensionPackKind::Data
                && let Some(token) = BANNED_SOURCE.iter().find(|token| text.contains(**token))
            {
                return Err(GoofError::new(
                    "rejected_content",
                    "extension code uses a network, dynamic or durable API",
                )
                .with_path(relative.clone())
                .with_expected(format!("no {token}")));
            }
        }
        by_path.insert(relative.clone(), content.clone());
    }
    let declared: Vec<AuthoringContribution> = if authoring.contributions.is_empty() {
        by_path
            .keys()
            .map(|path| AuthoringContribution {
                id: default_entry_id(authoring.kind, path),
                path: path.clone(),
            })
            .collect()
    } else {
        authoring.contributions.clone()
    };
    if declared.len() > 4096 {
        return Err(
            GoofError::new("invalid_manifest", "too many entries").with_path("contributions")
        );
    }
    let mut entries = Vec::new();
    let mut contributions = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for contribution in &declared {
        let path = fsutil::normalize_relative(&contribution.path)?;
        let content = by_path.get(&path).ok_or_else(|| {
            GoofError::new("missing_file", "declared entry is missing").with_path(path.clone())
        })?;
        if contribution.id.is_empty()
            || contribution.id.len() > 64
            || seen.contains(&contribution.id)
        {
            return Err(
                GoofError::new("invalid_manifest", "entry ids must be unique and bounded")
                    .with_path("contributions"),
            );
        }
        seen.push(contribution.id.clone());
        let (kind, name) = match contribution.id.split_once(':') {
            Some((kind, name)) => (kind.to_string(), name.to_string()),
            None => (
                default_kind(authoring.kind).to_string(),
                contribution.id.clone(),
            ),
        };
        entries.push(ExtensionPackEntry {
            id: contribution.id.clone(),
            path: path.clone(),
            digest: fingerprint_bytes(content),
            size_bytes: content.len() as i64,
        });
        contributions.push(Contribution { kind, name, path });
    }
    let mut panel_manifest = None;
    let mut panel_source = None;
    let mut component_exports = Vec::new();
    match authoring.kind {
        ExtensionPackKind::Data => {
            for contribution in &contributions {
                if !is_data_path(&contribution.path) {
                    return Err(GoofError::new(
                        "rejected_content",
                        "data packs hold data files only",
                    )
                    .with_path(contribution.path.clone()));
                }
            }
        }
        ExtensionPackKind::OverlayComponents => {
            for contribution in &contributions {
                if !(contribution.path.ends_with(".tsx") || contribution.path.ends_with(".ts")) {
                    return Err(GoofError::new(
                        "rejected_content",
                        "component packs hold TypeScript components only",
                    )
                    .with_path(contribution.path.clone()));
                }
                component_exports.push(contribution.name.clone());
            }
            if component_exports.is_empty() {
                return Err(GoofError::new(
                    "invalid_manifest",
                    "component pack has no components",
                ));
            }
        }
        ExtensionPackKind::RunePanel => {
            let panel_entries: Vec<&Contribution> = contributions
                .iter()
                .filter(|contribution| contribution.kind == "panel")
                .collect();
            if panel_entries.len() != 1 {
                return Err(GoofError::new(
                    "invalid_manifest",
                    "a panel plugin declares exactly one panel entry",
                )
                .with_path("contributions"));
            }
            let entry = panel_entries[0];
            let tree = if entry.path.ends_with(".json") {
                let content = by_path.get(&entry.path).ok_or_else(|| {
                    GoofError::new("missing_file", "panel entry is missing")
                        .with_path(entry.path.clone())
                })?;
                let value: serde_json::Value =
                    serde_json::from_slice(content).map_err(|error| {
                        GoofError::new("invalid_panel", error.to_string())
                            .with_path(entry.path.clone())
                    })?;
                parse_panel_tree(&value)?
            } else if entry.path.ends_with(".tsx") {
                panel_source = Some(entry.path.clone());
                panel_tree.cloned().ok_or_else(|| {
                    GoofError::new("panel_not_compiled", "the panel was not compiled")
                        .with_path(entry.path.clone())
                })?
            } else {
                return Err(GoofError::new(
                    "invalid_panel",
                    "panel entry must be panel.json or panel.tsx",
                )
                .with_path(entry.path.clone()));
            };
            let derived = validate_panel_tree(&tree)?;
            panel_manifest = Some(panel::panel_manifest(&authoring.id, tree, &derived)?);
            let script = by_path.get(PANEL_SCRIPT_FILE);
            if let Some(source) = script {
                let text = String::from_utf8_lossy(source);
                match script_validator {
                    Some(validator) => validator.validate(&text)?,
                    None => {
                        return Err(GoofError::new(
                            "script_unsupported",
                            "no confined script validator is registered for panel plugins",
                        )
                        .with_path(PANEL_SCRIPT_FILE));
                    }
                }
            }
        }
    }
    let manifest = ExtensionPackManifest {
        api: 1,
        id: authoring.id.clone(),
        version: authoring.version.clone(),
        tree_sha256: tree_sha256.clone(),
        kind: authoring.kind,
        capabilities: authoring.capabilities.clone(),
        entries,
    };
    manifest.validate()?;
    Ok(Inspected {
        manifest,
        tree_sha256,
        contributions,
        panel: panel_manifest,
        panel_source,
        component_exports,
        files,
    })
}

fn default_kind(kind: ExtensionPackKind) -> &'static str {
    match kind {
        ExtensionPackKind::Data => "data",
        ExtensionPackKind::OverlayComponents => "component",
        ExtensionPackKind::RunePanel => "panel",
    }
}

fn default_entry_id(kind: ExtensionPackKind, path: &str) -> String {
    let stem = path
        .rsplit('/')
        .next()
        .unwrap_or(path)
        .split('.')
        .next()
        .unwrap_or("entry")
        .to_string();
    let prefix = match kind {
        ExtensionPackKind::Data => match path.split('/').next().unwrap_or("") {
            "themes" => "theme",
            "tokens" => "tokens",
            "prompts" => "prompt",
            "skills" => "skill",
            "agents" => "agent",
            "scenes" => "scene",
            _ => "data",
        },
        ExtensionPackKind::OverlayComponents => "component",
        ExtensionPackKind::RunePanel => "panel",
    };
    format!("{prefix}:{stem}")
}

fn is_data_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [
        ".json", ".jsonc", ".md", ".txt", ".css", ".yaml", ".yml", ".svg", ".toml",
    ]
    .iter()
    .any(|suffix| lower.ends_with(suffix))
}

/// The installed packs of the workspace, with the accepted copies that actually contribute.
#[derive(Debug, Clone)]
pub struct ExtensionStore {
    root: PathBuf,
    accepted_root: PathBuf,
    storage: Storage,
    panels: PanelStore,
}

impl ExtensionStore {
    /// Builds a store over the workspace extension directory and the profile copies.
    pub fn new(root: PathBuf, accepted_root: PathBuf, storage: Storage) -> Self {
        Self {
            root,
            accepted_root,
            panels: PanelStore::new(storage.clone()),
            storage,
        }
    }

    fn version_dir(&self, id: &str, version: &str) -> GoofResult<PathBuf> {
        if !extension_id_ok(id) {
            return Err(
                GoofError::new("invalid_id", "extension id has unsupported characters")
                    .with_path(id.to_string()),
            );
        }
        if !extension_version_ok(version) {
            return Err(
                GoofError::new("invalid_version", "extension version is malformed")
                    .with_path(version.to_string()),
            );
        }
        Ok(self.root.join(id).join(version))
    }

    fn record_key(id: &str, version: &str) -> String {
        format!("{EXTENSION_RECORD_PREFIX}{id}@{version}")
    }

    fn consent_key(id: &str, version: &str) -> String {
        format!("{EXTENSION_CONSENT_PREFIX}{id}@{version}")
    }

    fn record(&self, id: &str, version: &str) -> GoofResult<Option<ExtensionRecord>> {
        let Some(raw) = self.storage.setting(&Self::record_key(id, version))? else {
            return Ok(None);
        };
        Ok(serde_json::from_str(&raw).ok())
    }

    fn consent(&self, id: &str, version: &str) -> GoofResult<Option<ExtensionConsent>> {
        let Some(raw) = self.storage.setting(&Self::consent_key(id, version))? else {
            return Ok(None);
        };
        Ok(serde_json::from_str(&raw).ok())
    }

    /// The active version of an extension.
    pub fn active_version(&self, id: &str) -> GoofResult<Option<String>> {
        Ok(self
            .storage
            .setting(&format!("{EXTENSION_ACTIVE_PREFIX}{id}"))?
            .filter(|value| !value.is_empty()))
    }

    fn accepted_dir(&self, id: &str, version: &str, tree_sha256: &str) -> PathBuf {
        self.accepted_root
            .join(id)
            .join(format!("{version}-{tree_sha256}"))
    }

    /// Installs a pack directory as a new version; an existing version is never overwritten.
    pub fn install(
        &self,
        source: &Path,
        panel_tree: Option<&goofs_protocol::PanelTree>,
        script_validator: Option<&dyn PanelScriptValidator>,
    ) -> GoofResult<ExtensionVersion> {
        let inspected = inspect(source, panel_tree, script_validator)?;
        let id = inspected.manifest.id.clone();
        let version = inspected.manifest.version.clone();
        let target = self.version_dir(&id, &version)?;
        if target.exists() {
            let (existing, _) = fsutil::tree_sha256_of(&target, Skip::TREE)?;
            if existing != inspected.tree_sha256 {
                return Err(GoofError::new(
                    "version_exists",
                    "this version is already installed with other bytes; bump the version",
                )
                .with_path(format!("{id}@{version}")));
            }
        } else {
            fsutil::copy_tree(source, &target, Skip::TREE)?;
        }
        let record = ExtensionRecord {
            id: id.clone(),
            version: version.clone(),
            tree_sha256: inspected.tree_sha256.clone(),
            capabilities: inspected.manifest.capabilities.clone(),
            installed_at: now_ms(),
            manifest: Some(inspected.manifest.clone()),
            panel: inspected.panel.clone(),
        };
        self.storage.set_setting(
            &Self::record_key(&id, &version),
            &serde_json::to_string(&record)?,
        )?;
        self.settle(&inspected, None)
    }

    fn settle(
        &self,
        inspected: &Inspected,
        rejected: Option<String>,
    ) -> GoofResult<ExtensionVersion> {
        let id = inspected.manifest.id.clone();
        let version = inspected.manifest.version.clone();
        let consent = self.consent(&id, &version)?;
        let covered = consent.as_ref().is_some_and(|consent| {
            consent.granted
                && consent.tree_sha256 == inspected.tree_sha256
                && consent.capabilities == inspected.manifest.capabilities
        });
        let active_version = self.active_version(&id)?;
        let mut changes = Vec::new();
        if let Some(consent) = &consent {
            if consent.tree_sha256 != inspected.tree_sha256 {
                changes.push(GoofConsentChange::Bytes);
            }
            if consent.capabilities != inspected.manifest.capabilities {
                changes.push(GoofConsentChange::Capabilities);
            }
        }
        if covered {
            let accepted = self.accepted_dir(&id, &version, &inspected.tree_sha256);
            if !accepted.exists() {
                let live = self.version_dir(&id, &version)?;
                fsutil::copy_tree(&live, &accepted, Skip::TREE)?;
            }
            if active_version.as_deref() != Some(version.as_str()) {
                self.activate(
                    &id,
                    &version,
                    &inspected.tree_sha256,
                    &inspected.manifest.capabilities,
                )?;
            }
            return Ok(ExtensionVersion {
                id,
                version,
                path: self.version_dir(&inspected.manifest.id, &inspected.manifest.version)?,
                manifest: inspected.manifest.clone(),
                tree_sha256: inspected.tree_sha256.clone(),
                status: ExtensionStatus::Active,
                active: true,
                needs_consent: false,
                changes,
                contributions: inspected.contributions.clone(),
                rejected,
            });
        }
        let active = active_version.as_deref() == Some(version.as_str());
        Ok(ExtensionVersion {
            id,
            version,
            path: self.version_dir(&inspected.manifest.id, &inspected.manifest.version)?,
            manifest: inspected.manifest.clone(),
            tree_sha256: inspected.tree_sha256.clone(),
            status: if rejected.is_some() {
                ExtensionStatus::Rejected
            } else {
                ExtensionStatus::PendingConsent
            },
            active,
            needs_consent: true,
            changes,
            contributions: inspected.contributions.clone(),
            rejected,
        })
    }

    fn activate(
        &self,
        id: &str,
        version: &str,
        tree_sha256: &str,
        capabilities: &[PermissionGrant],
    ) -> GoofResult<()> {
        self.storage
            .set_setting(&format!("{EXTENSION_ACTIVE_PREFIX}{id}"), version)?;
        self.storage.upsert_extension(&ExtensionInstallRecord {
            id: id.to_string(),
            version: version.to_string(),
            tree_sha256: tree_sha256.to_string(),
            capabilities_json: serde_json::to_string(capabilities)?,
            installed_at: now_ms(),
        })?;
        if let Some(panel) = self.accepted_panel(id, version)? {
            self.panels.offer(&panel)?;
        }
        Ok(())
    }

    /// The panel the accepted copy of a pack contributes.
    ///
    /// The compiled tree is kept with the install record: a pack whose panel is a `.tsx` file
    /// cannot be compiled again from the accepted copy without the sidecar.
    fn accepted_panel(
        &self,
        id: &str,
        version: &str,
    ) -> GoofResult<Option<goofs_protocol::PanelManifest>> {
        let Some(record) = self.record(id, version)? else {
            return Ok(None);
        };
        if let Some(panel) = record.panel.clone() {
            return Ok(Some(panel));
        }
        let dir = self.accepted_dir(id, version, &record.tree_sha256);
        if !dir.is_dir() {
            return Ok(None);
        }
        match inspect(&dir, None, None) {
            Ok(inspected) => Ok(inspected.panel),
            Err(_) => Ok(None),
        }
    }

    /// Records a consent decision pinned to the tree hash of one version.
    pub fn consent_to(
        &self,
        id: &str,
        version: &str,
        tree_sha256: &str,
        granted: bool,
        panel_tree: Option<&goofs_protocol::PanelTree>,
        script_validator: Option<&dyn PanelScriptValidator>,
    ) -> GoofResult<ExtensionVersion> {
        let dir = self.version_dir(id, version)?;
        if !dir.is_dir() {
            return Err(
                GoofError::new("not_found", "extension version is not installed")
                    .with_path(format!("{id}@{version}")),
            );
        }
        let inspected = inspect(&dir, panel_tree, script_validator)?;
        if inspected.tree_sha256 != tree_sha256 {
            return Err(GoofError::new(
                "consent_mismatch",
                "the pack changed since it was offered; review the new bytes",
            )
            .with_path(format!("{id}@{version}"))
            .with_expected(inspected.tree_sha256));
        }
        let consent = ExtensionConsent {
            extension_id: id.to_string(),
            version: version.to_string(),
            tree_sha256: tree_sha256.to_string(),
            capabilities: inspected.manifest.capabilities.clone(),
            granted,
            granted_at: Some(now_ms()),
        };
        self.storage.set_setting(
            &Self::consent_key(id, version),
            &serde_json::to_string(&consent)?,
        )?;
        let previous_record = self.record(id, version)?;
        let record = ExtensionRecord {
            id: id.to_string(),
            version: version.to_string(),
            tree_sha256: inspected.tree_sha256.clone(),
            capabilities: inspected.manifest.capabilities.clone(),
            installed_at: previous_record
                .as_ref()
                .map(|record| record.installed_at)
                .unwrap_or_else(now_ms),
            manifest: Some(inspected.manifest.clone()),
            panel: inspected.panel.clone(),
        };
        self.storage.set_setting(
            &Self::record_key(id, version),
            &serde_json::to_string(&record)?,
        )?;
        if granted {
            for capability in &inspected.manifest.capabilities {
                self.storage.record_consent(&ConsentRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    subject_type: "extension".to_string(),
                    subject_id: id.to_string(),
                    digest: tree_sha256.to_string(),
                    action: serde_json::to_value(capability.action)
                        .ok()
                        .and_then(|value| value.as_str().map(str::to_string))
                        .unwrap_or_default(),
                    resource: capability.resource.clone(),
                    effect: "allow".to_string(),
                    granted_at: consent.granted_at.unwrap_or_default(),
                })?;
            }
            // The panel of the pack is part of the consented bytes, so it contributes with them.
            if let Some(panel) = &inspected.panel {
                self.panels.decide(panel, true)?;
            }
        } else if self.active_version(id)?.as_deref() == Some(version) {
            self.withdraw(id)?;
        }
        self.settle(&inspected, None)
    }

    /// Withdraws the contribution of an extension; the installed files stay.
    pub fn withdraw(&self, id: &str) -> GoofResult<Option<String>> {
        let previous = self.active_version(id)?;
        self.storage
            .set_setting(&format!("{EXTENSION_ACTIVE_PREFIX}{id}"), "")?;
        if previous.is_some() {
            self.panels.withdraw(id)?;
        }
        Ok(previous)
    }

    /// Reloads one version after its files were edited.
    ///
    /// A candidate that fails validation never replaces the accepted copy; changed bytes or
    /// capabilities wait for a new consent while the accepted copy keeps contributing.
    pub fn reload(
        &self,
        id: &str,
        version: &str,
        panel_tree: Option<&goofs_protocol::PanelTree>,
        script_validator: Option<&dyn PanelScriptValidator>,
    ) -> GoofResult<ExtensionVersion> {
        let dir = self.version_dir(id, version)?;
        if !dir.is_dir() {
            return Err(
                GoofError::new("not_found", "extension version is not installed")
                    .with_path(format!("{id}@{version}")),
            );
        }
        let record = self.record(id, version)?;
        let tree_override = record.as_ref().map(|record| record.tree_sha256.clone());
        match inspect(&dir, panel_tree, script_validator) {
            Ok(inspected) => self.settle(&inspected, None),
            Err(error) => {
                let Some(fallback) = record else {
                    return Err(error);
                };
                let active = self.active_version(id)?.as_deref() == Some(version);
                let manifest = fallback
                    .manifest
                    .clone()
                    .unwrap_or_else(|| ExtensionPackManifest {
                        api: 1,
                        id: fallback.id.clone(),
                        version: fallback.version.clone(),
                        tree_sha256: fallback.tree_sha256.clone(),
                        kind: ExtensionPackKind::Data,
                        capabilities: fallback.capabilities.clone(),
                        entries: Vec::new(),
                    });
                if error.tag == "panel_not_compiled" {
                    let (current_tree, _) = fsutil::tree_sha256_of(&dir, Skip::TREE)?;
                    let consent = self.consent(id, version)?;
                    let covered = consent.as_ref().is_some_and(|consent| {
                        consent.granted
                            && consent.tree_sha256 == current_tree
                            && consent.capabilities == fallback.capabilities
                    });
                    let mut changes = Vec::new();
                    if let Some(consent) = &consent {
                        if consent.tree_sha256 != current_tree {
                            changes.push(GoofConsentChange::Bytes);
                        }
                        if consent.capabilities != fallback.capabilities {
                            changes.push(GoofConsentChange::Capabilities);
                        }
                    }
                    return Ok(ExtensionVersion {
                        id: fallback.id,
                        version: fallback.version,
                        path: dir,
                        manifest: manifest.clone(),
                        tree_sha256: current_tree,
                        status: if covered {
                            if active {
                                ExtensionStatus::Active
                            } else {
                                ExtensionStatus::Installed
                            }
                        } else {
                            ExtensionStatus::PendingConsent
                        },
                        active,
                        needs_consent: !covered,
                        changes,
                        contributions: contributions_of(&manifest),
                        rejected: None,
                    });
                }
                Ok(ExtensionVersion {
                    id: fallback.id,
                    version: fallback.version,
                    path: dir,
                    manifest,
                    tree_sha256: tree_override.unwrap_or_default(),
                    status: ExtensionStatus::Rejected,
                    active,
                    needs_consent: false,
                    changes: Vec::new(),
                    contributions: Vec::new(),
                    rejected: Some(
                        "the candidate failed validation; the accepted copy is kept".to_string(),
                    ),
                })
            }
        }
    }

    /// Lists every installed version.
    pub fn list(&self) -> GoofResult<Vec<ExtensionVersion>> {
        let mut out = Vec::new();
        let Ok(ids) = std::fs::read_dir(&self.root) else {
            return Ok(out);
        };
        let mut names: Vec<String> = ids
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        for id in names {
            let Ok(versions) = std::fs::read_dir(self.root.join(&id)) else {
                continue;
            };
            let mut version_names: Vec<String> = versions
                .flatten()
                .filter(|entry| entry.path().is_dir())
                .map(|entry| entry.file_name().to_string_lossy().to_string())
                .collect();
            version_names.sort();
            for version in version_names {
                if let Ok(item) = self.reload(&id, &version, None, None) {
                    out.push(item);
                }
            }
        }
        Ok(out)
    }

    /// One installed version.
    pub fn get(&self, id: &str, version: &str) -> GoofResult<Option<ExtensionVersion>> {
        let dir = self.version_dir(id, version)?;
        if !dir.is_dir() {
            return Ok(None);
        }
        Ok(Some(self.reload(id, version, None, None)?))
    }

    /// Removes one version and withdraws its contribution.
    pub fn remove(&self, id: &str, version: &str) -> GoofResult<bool> {
        let dir = self.version_dir(id, version)?;
        if !dir.is_dir() {
            return Ok(false);
        }
        if self.active_version(id)?.as_deref() == Some(version) {
            self.withdraw(id)?;
        }
        if let Some(record) = self.record(id, version)? {
            let accepted = self.accepted_dir(id, version, &record.tree_sha256);
            fsutil::remove_tree(&accepted)?;
        }
        fsutil::remove_tree(&dir)?;
        self.storage
            .set_setting(&Self::record_key(id, version), "")?;
        self.storage
            .set_setting(&Self::consent_key(id, version), "")?;
        Ok(true)
    }

    /// Checks that every dependency resolves to the active, consented bytes it pins.
    pub fn resolve_dependencies(
        &self,
        dependencies: &[goofs_protocol::ExtensionDependency],
    ) -> GoofResult<DependencyReport> {
        let mut report = DependencyReport {
            ok: true,
            missing: Vec::new(),
            mismatched: Vec::new(),
        };
        for dependency in dependencies {
            let active = self.active_version(&dependency.id)?;
            if active.as_deref() != Some(dependency.version.as_str()) {
                report
                    .missing
                    .push(format!("{}@{}", dependency.id, dependency.version));
                continue;
            }
            let consent = self.consent(&dependency.id, &dependency.version)?;
            let matches = consent.as_ref().is_some_and(|consent| {
                consent.granted && consent.tree_sha256 == dependency.tree_sha256
            });
            if !matches {
                report
                    .mismatched
                    .push(format!("{}@{}", dependency.id, dependency.version));
            }
        }
        report.ok = report.missing.is_empty() && report.mismatched.is_empty();
        Ok(report)
    }

    /// The overlay component packages a view bundle is built with, from the accepted copies.
    pub fn view_plan(
        &self,
        dependencies: &[goofs_protocol::ExtensionDependency],
    ) -> GoofResult<ViewExtensionPlan> {
        let mut plan = ViewExtensionPlan::default();
        for dependency in dependencies {
            let Some(record) = self.record(&dependency.id, &dependency.version)? else {
                continue;
            };
            if record.tree_sha256 != dependency.tree_sha256 {
                continue;
            }
            let dir = self.accepted_dir(&dependency.id, &dependency.version, &record.tree_sha256);
            if !dir.is_dir() {
                continue;
            }
            let Ok(inspected) = inspect(&dir, None, None) else {
                continue;
            };
            if inspected.manifest.kind != ExtensionPackKind::OverlayComponents {
                continue;
            }
            let files: Vec<(String, Vec<u8>)> = inspected
                .files
                .iter()
                .filter(|(path, _)| path != EXTENSION_FILE)
                .cloned()
                .collect();
            plan.packages.push(StagedPackage {
                specifier: format!("@goofs/ext/{}", dependency.id),
                files,
            });
        }
        Ok(plan)
    }
}

impl ViewExtensionPlan {
    /// Whether the plan holds anything to stage.
    pub fn is_empty(&self) -> bool {
        self.packages.is_empty()
    }

    /// Writes the packages into `node_modules` below a staged view directory.
    pub fn materialize(&self, dir: &Path) -> GoofResult<()> {
        for package in &self.packages {
            let Some(name) = package.specifier.rsplit('/').next() else {
                continue;
            };
            let base = dir
                .join("node_modules")
                .join("@goofs")
                .join("ext")
                .join(name);
            fsutil::ensure_dir(&base)?;
            for (path, content) in &package.files {
                let normalized = fsutil::normalize_relative(path)?;
                let target = fsutil::resolve_confined(&base, &normalized)?;
                fsutil::write_atomic(&target, content)?;
            }
            let mut index = String::new();
            for (path, content) in &package.files {
                let normalized = fsutil::normalize_relative(path)?;
                if !normalized.ends_with(".tsx") && !normalized.ends_with(".ts") {
                    continue;
                }
                let stem = normalized
                    .rsplit('/')
                    .next()
                    .unwrap_or(&normalized)
                    .split('.')
                    .next()
                    .unwrap_or("Component")
                    .to_string();
                let export = identifier(&stem);
                index.push_str(&format!("export * from \"./{normalized}\";\n"));
                if String::from_utf8_lossy(content).contains("export default") {
                    index.push_str(&format!(
                        "export {{ default as {export} }} from \"./{normalized}\";\n"
                    ));
                }
            }
            let entry = if index.is_empty() {
                "index.ts".to_string()
            } else {
                "index.tsx".to_string()
            };
            fsutil::write_atomic(&base.join(&entry), index.as_bytes())?;
            let manifest = serde_json::json!({
                "name": package.specifier,
                "private": true,
                "version": "0.0.0",
                "main": entry,
                "types": entry,
                "sideEffects": false,
            });
            fsutil::write_atomic(
                &base.join("package.json"),
                serde_json::to_vec_pretty(&manifest)?.as_slice(),
            )?;
        }
        Ok(())
    }
}

fn identifier(stem: &str) -> String {
    let mut out = String::new();
    for (index, ch) in stem.chars().enumerate() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            if index == 0 && ch.is_ascii_digit() {
                out.push('_');
            }
            out.push(ch);
        } else if !out.ends_with('_') {
            out.push('_');
        }
    }
    if out.is_empty() {
        out.push_str("Component");
    }
    truncate_chars(&out, 64)
}

fn contributions_of(manifest: &ExtensionPackManifest) -> Vec<Contribution> {
    manifest
        .entries
        .iter()
        .map(|entry| {
            let (kind, name) = match entry.id.split_once(':') {
                Some((kind, name)) => (kind.to_string(), name.to_string()),
                None => ("entry".to_string(), entry.id.clone()),
            };
            Contribution {
                kind,
                name,
                path: entry.path.clone(),
            }
        })
        .collect()
}

/// Whether an id can name a goof or an extension directory.
pub fn is_safe_id(value: &str) -> bool {
    is_goof_id(value) || extension_id_ok(value)
}
