//! The shareable `.goof` package: a deterministic ZIP export and a bounded, verified unpack.

use std::collections::BTreeMap;
use std::io::{Cursor, Read, Write};
use std::path::Path;

use goofs_protocol::{
    GoofPackageFile, GoofPackageManifest, GoofProvenance, GoofProvenanceKind, GoofScenario,
    IntegrationId, PanelManifest, PermissionGrant, StateContract, UsedSurfaceFingerprint,
};
use serde_json::Value;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, DateTime, System, ZipArchive, ZipWriter};

use crate::contract::{canonical_json, fingerprint, fingerprint_bytes};

use super::error::{GoofError, GoofResult};
use super::fsutil;
use super::manifest::{AuthoringManifest, GENERATED_FILE, GoofRecord, tree_skip};
use super::state;

/// The manifest entry of a package.
pub const PACKAGE_MANIFEST: &str = "manifest.json";
/// The generated state schema inside a package.
pub const STATE_SCHEMA_FILE: &str = "state.schema.json";
/// The generated initial state inside a package.
pub const INITIAL_STATE_FILE: &str = "state.initial.json";
/// The generated controls contract inside a package.
pub const CONTROLS_CONTRACT_FILE: &str = "controls.contract.json";

const EXCLUDED_DIRS: &[&str] = &[
    "node_modules",
    ".git",
    "snapshots",
    "checkpoints",
    "replay",
    "instances",
    "state",
    "logs",
    "secrets",
    "voice",
    "dist",
    "build",
    "artifacts",
    ".goofs",
    ".cache",
    "__pycache__",
];

const EXCLUDED_NAMES: &[&str] = &[
    "credentials.json",
    "secrets.json",
    "tokens.json",
    "voice-bindings.json",
    "chat.log",
    "overlay-token",
    "token.json",
];

const EXCLUDED_SUFFIXES: &[&str] = &[
    ".log",
    ".snapshot",
    ".replay",
    ".db",
    ".sqlite",
    ".sqlite3",
    ".pem",
    ".key",
    ".p12",
    ".jsonl",
];

const ASSET_SUFFIXES: &[&str] = &[
    ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp", ".avif", ".mp3", ".ogg", ".wav", ".m4a",
    ".mp4", ".webm", ".woff", ".woff2", ".ttf", ".otf",
];

/// Bounds applied to an incoming package.
#[derive(Debug, Clone, Copy)]
pub struct ImportLimits {
    pub max_archive_bytes: u64,
    pub max_entries: usize,
    pub max_unpacked_bytes: u64,
    pub max_entry_bytes: u64,
    pub max_ratio: u64,
}

impl Default for ImportLimits {
    fn default() -> Self {
        Self {
            max_archive_bytes: 64 * 1024 * 1024,
            max_entries: 4096,
            max_unpacked_bytes: 64 * 1024 * 1024,
            max_entry_bytes: 16 * 1024 * 1024,
            max_ratio: 200,
        }
    }
}

/// What an export produced.
#[derive(Debug, Clone)]
pub struct ExportResult {
    pub id: String,
    pub version: String,
    pub package_digest: String,
    pub archive_sha256: String,
    pub bytes: Vec<u8>,
    pub files: Vec<String>,
    pub warnings: Vec<String>,
}

/// A verified package in memory.
#[derive(Debug, Clone)]
pub struct UnpackedPackage {
    pub package_digest: String,
    pub archive_sha256: String,
    pub manifest: GoofPackageManifest,
    pub files: BTreeMap<String, Vec<u8>>,
}

/// Everything an export needs besides the files on disk.
pub struct ExportInput<'a> {
    pub record: &'a GoofRecord,
    pub state_contract: &'a StateContract,
    pub initial_state: &'a Value,
    pub controls_contract: Option<&'a Value>,
    pub scenarios: Vec<GoofScenario>,
    pub used_surface: UsedSurfaceFingerprint,
    pub extension_dependencies: Vec<goofs_protocol::ExtensionDependency>,
    pub provenance: GoofProvenance,
}

/// Whether a path is instance data, a secret or a build output that never leaves the machine.
pub fn is_excluded(relative: &str) -> bool {
    let lower = relative.to_ascii_lowercase();
    if lower.split('/').any(|part| EXCLUDED_DIRS.contains(&part)) {
        return true;
    }
    let name = lower.rsplit('/').next().unwrap_or(&lower);
    if EXCLUDED_NAMES.contains(&name) || name.starts_with(".env") {
        return true;
    }
    EXCLUDED_SUFFIXES
        .iter()
        .any(|suffix| lower.ends_with(suffix))
}

fn is_asset(relative: &str) -> bool {
    let lower = relative.to_ascii_lowercase();
    lower.starts_with("assets/") || ASSET_SUFFIXES.iter().any(|suffix| lower.ends_with(suffix))
}

/// Checks a package manifest, validating the state schema with the schema bounds rather than
/// the runtime JSON-value bounds.
pub fn validate_package_manifest(manifest: &GoofPackageManifest) -> GoofResult<()> {
    super::manifest::check_goof_api(manifest.goof_api)?;
    let mut probe = manifest.clone();
    probe.state_contract.schema = serde_json::json!({"type": "object"});
    probe.validate()?;
    state::validate_contract(&manifest.state_contract)
}

/// Checks an import preview, validating the embedded state schema with schema bounds.
pub fn validate_import_preview(preview: &goofs_protocol::GoofImportPreview) -> GoofResult<()> {
    let mut probe = preview.clone();
    probe.manifest.state_contract.schema = serde_json::json!({"type": "object"});
    probe.manifest.validate()?;
    state::validate_contract(&preview.manifest.state_contract)
}

/// The digest of a package: the fingerprint of its canonical manifest.
pub fn package_digest(manifest: &GoofPackageManifest) -> String {
    let payload = serde_json::to_value(manifest).unwrap_or(Value::Null);
    fingerprint(&payload)
}

/// Builds a deterministic `.goof` archive.
pub fn export(input: ExportInput<'_>) -> GoofResult<ExportResult> {
    let record = input.record;
    let dir = &record.path;
    if fsutil::has_symlinks(dir, tree_skip()) {
        return Err(
            GoofError::new("symlink_not_allowed", "a package holds no symbolic links")
                .with_path(record.id.clone()),
        );
    }
    state::validate_value(&input.state_contract.schema, input.initial_state).map_err(|error| {
        GoofError::new(
            "invalid_initial_state",
            "the initial state does not satisfy the state contract",
        )
        .with_path(
            error
                .path
                .map(|path| path.to_string())
                .unwrap_or_else(|| "$".to_string()),
        )
    })?;
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut warnings = Vec::new();
    for (relative, content) in fsutil::read_tree(dir, tree_skip())? {
        if relative == GENERATED_FILE {
            continue;
        }
        if is_excluded(&relative) {
            warnings.push(format!("excluded {relative}"));
            continue;
        }
        if fsutil::is_text_path(&relative) {
            let text = String::from_utf8_lossy(&content);
            if let Some(url) = fsutil::find_remote_url(&text) {
                return Err(
                    GoofError::new("remote_url", "a package references a remote URL")
                        .with_path(relative)
                        .with_expected(format!("no {url}")),
                );
            }
        }
        files.insert(relative, content);
    }
    let contract = state::state_contract(
        &input.state_contract.contract_id,
        input.state_contract.schema.clone(),
        STATE_SCHEMA_FILE,
        Some(INITIAL_STATE_FILE),
    )?;
    files.insert(
        STATE_SCHEMA_FILE.to_string(),
        canonical_json(&contract.schema).into_bytes(),
    );
    files.insert(
        INITIAL_STATE_FILE.to_string(),
        canonical_json(input.initial_state).into_bytes(),
    );
    if let Some(controls) = input.controls_contract {
        files.insert(
            CONTROLS_CONTRACT_FILE.to_string(),
            canonical_json(controls).into_bytes(),
        );
    }
    if !files.contains_key(super::manifest::AUTHORING_FILE) {
        let authoring = serde_json::to_vec_pretty(&record.authoring)?;
        files.insert(super::manifest::AUTHORING_FILE.to_string(), authoring);
    }
    let view_file = record.authoring.files().view;
    if !files.contains_key(&view_file) {
        return Err(
            GoofError::new("view_missing", "the goof has no view file to share")
                .with_path(view_file),
        );
    }
    let listing = |files: &BTreeMap<String, Vec<u8>>, asset: bool| -> Vec<GoofPackageFile> {
        files
            .iter()
            .filter(|(path, _)| is_asset(path) == asset)
            .map(|(path, content)| GoofPackageFile {
                path: path.clone(),
                digest: fingerprint_bytes(content),
                size_bytes: content.len() as i64,
            })
            .collect()
    };
    let manifest = GoofPackageManifest {
        format: "goof".to_string(),
        goof_api: record.authoring.goof_api,
        id: record.authoring.id.clone(),
        name: record.authoring.name.clone(),
        description: record.authoring.description.clone(),
        license: record.authoring.license_or_default(),
        provenance: Some(input.provenance),
        files: listing(&files, false),
        scenarios: input.scenarios,
        state_contract: contract,
        controls_contract_file: files
            .contains_key(CONTROLS_CONTRACT_FILE)
            .then(|| CONTROLS_CONTRACT_FILE.to_string()),
        view_file,
        panel_file: record.authoring.files().panel,
        scene_specs: record.authoring.scenes.clone(),
        assets: listing(&files, true),
        integrations: record.authoring.integrations.clone(),
        permissions: record.authoring.permissions.clone(),
        used_surface: input.used_surface,
        extension_dependencies: input.extension_dependencies,
    };
    validate_package_manifest(&manifest)?;
    let digest = package_digest(&manifest);
    let manifest_bytes = canonical_json(&serde_json::to_value(&manifest).unwrap_or(Value::Null));
    files.insert(PACKAGE_MANIFEST.to_string(), manifest_bytes.into_bytes());
    let mut names: Vec<String> = files.keys().cloned().collect();
    names.sort();
    let bytes = write_zip(&files)?;
    Ok(ExportResult {
        id: manifest.id.clone(),
        version: record.version(),
        package_digest: digest,
        archive_sha256: fingerprint_bytes(&bytes),
        files: names,
        bytes,
        warnings,
    })
}

fn write_zip(files: &BTreeMap<String, Vec<u8>>) -> GoofResult<Vec<u8>> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .compression_level(Some(6))
        .last_modified_time(DateTime::default())
        .unix_permissions(0o644)
        .system(System::Unix);
    for (name, content) in files {
        writer.start_file(name.as_str(), options)?;
        writer.write_all(content)?;
    }
    let cursor = writer.finish()?;
    Ok(cursor.into_inner())
}

/// Unpacks a `.goof` archive with bounds and verifies it against its manifest.
pub fn unpack(bytes: &[u8], limits: &ImportLimits) -> GoofResult<UnpackedPackage> {
    if bytes.is_empty() {
        return Err(GoofError::new("invalid_package", "the package is empty"));
    }
    if bytes.len() as u64 > limits.max_archive_bytes {
        return Err(
            GoofError::new("too_large", "the package exceeds the archive budget")
                .with_expected(format!("<= {} bytes", limits.max_archive_bytes)),
        );
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    if archive.len() > limits.max_entries {
        return Err(
            GoofError::new("too_many_entries", "the package holds too many entries")
                .with_expected(format!("<= {}", limits.max_entries)),
        );
    }
    let mut files: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let mut total = 0u64;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        let raw_name = entry.name()?.to_string();
        let name = fsutil::normalize_relative(&raw_name)
            .map_err(|error| error.with_path(raw_name.clone()))?;
        if entry.is_dir() {
            continue;
        }
        if entry.is_symlink() {
            return Err(
                GoofError::new("symlink_not_allowed", "a package holds no symbolic links")
                    .with_path(name),
            );
        }
        if entry.encrypted() {
            return Err(
                GoofError::new("invalid_package", "encrypted packages are not accepted")
                    .with_path(name),
            );
        }
        if files.contains_key(&name) {
            return Err(
                GoofError::new("invalid_package", "the package repeats an entry").with_path(name),
            );
        }
        let declared = entry.size();
        if declared > limits.max_entry_bytes {
            return Err(
                GoofError::new("too_large", "an entry exceeds the size budget").with_path(name),
            );
        }
        let compressed = entry.compressed_size();
        if declared > 64 * 1024 && compressed == 0 {
            return Err(GoofError::new("zip_bomb", "an entry expands from nothing").with_path(name));
        }
        if declared > 1024 * 1024 && declared / compressed.max(1) > limits.max_ratio {
            return Err(
                GoofError::new("zip_bomb", "an entry expands beyond the ratio budget")
                    .with_path(name)
                    .with_expected(format!("ratio <= {}", limits.max_ratio)),
            );
        }
        let remaining = limits.max_unpacked_bytes.saturating_sub(total);
        let budget = remaining.min(limits.max_entry_bytes);
        let mut content = Vec::with_capacity(declared.min(1024 * 1024) as usize);
        let read = (&mut entry)
            .take(budget.saturating_add(1))
            .read_to_end(&mut content)?;
        if read as u64 > budget {
            return Err(
                GoofError::new("too_large", "the package expands beyond the budget")
                    .with_path(name),
            );
        }
        total = total.saturating_add(read as u64);
        files.insert(name, content);
    }
    let manifest_bytes = files
        .get(PACKAGE_MANIFEST)
        .ok_or_else(|| GoofError::new("invalid_package", "manifest.json is missing"))?;
    let manifest: GoofPackageManifest =
        serde_json::from_slice(manifest_bytes).map_err(|error| {
            GoofError::new("invalid_package", error.to_string()).with_path(PACKAGE_MANIFEST)
        })?;
    validate_package_manifest(&manifest)?;
    if manifest.format != "goof" {
        return Err(
            GoofError::new("invalid_package", "the manifest is not a goof package")
                .with_path("format"),
        );
    }
    for name in files.keys() {
        if name != PACKAGE_MANIFEST && is_excluded(name) {
            return Err(
                GoofError::new("invalid_package", "a package holds an excluded file")
                    .with_path(name.clone()),
            );
        }
    }
    let mut declared_paths = std::collections::BTreeSet::new();
    for declared in manifest.files.iter().chain(manifest.assets.iter()) {
        let normalized = fsutil::normalize_relative(&declared.path)
            .map_err(|error| error.with_path(declared.path.clone()))?;
        if normalized != declared.path || declared.path == PACKAGE_MANIFEST {
            return Err(
                GoofError::new("invalid_package", "a declared path is not normalized")
                    .with_path(declared.path.clone()),
            );
        }
        if !declared_paths.insert(normalized.clone()) {
            return Err(
                GoofError::new("invalid_package", "the manifest declares a path twice")
                    .with_path(declared.path.clone()),
            );
        }
        let content = files.get(&normalized).ok_or_else(|| {
            GoofError::new("invalid_package", "a declared file is missing")
                .with_path(declared.path.clone())
        })?;
        if fingerprint_bytes(content) != super::fingerprint::normalize_digest(&declared.digest)
            || content.len() as i64 != declared.size_bytes
        {
            return Err(
                GoofError::new("digest_mismatch", "a file does not match its digest")
                    .with_path(declared.path.clone()),
            );
        }
    }
    for name in files.keys() {
        if name == PACKAGE_MANIFEST {
            continue;
        }
        if !declared_paths.contains(name) {
            return Err(
                GoofError::new("invalid_package", "the package holds an undeclared file")
                    .with_path(name.clone()),
            );
        }
    }
    let authoring_bytes = files.get(super::manifest::AUTHORING_FILE).ok_or_else(|| {
        GoofError::new("invalid_package", "goof.json is missing").with_path("goof.json")
    })?;
    let authoring: AuthoringManifest =
        serde_json::from_slice(authoring_bytes).map_err(|error| {
            GoofError::new("invalid_package", error.to_string()).with_path("goof.json")
        })?;
    authoring.validate()?;
    if authoring.goof_api != manifest.goof_api {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json require different Goof APIs",
        )
        .with_path("goofApi"));
    }
    if authoring.id != manifest.id {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json name different ids",
        )
        .with_path("goof.json"));
    }
    if authoring.name != manifest.name {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json name different goofs",
        )
        .with_path("goof.json"));
    }
    if authoring.description != manifest.description {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json descriptions differ",
        )
        .with_path("goof.json"));
    }
    if authoring.license_or_default() != manifest.license {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json licenses differ",
        )
        .with_path("goof.json"));
    }
    if !same_permissions(&authoring.permissions, &manifest.permissions) {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json permissions differ",
        )
        .with_path("goof.json"));
    }
    if authoring.integrations != manifest.integrations {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json integrations differ",
        )
        .with_path("goof.json"));
    }
    let authoring_files = authoring.files();
    if authoring_files.view != manifest.view_file
        || authoring_files.panel != manifest.panel_file
        || authoring.scenes != manifest.scene_specs
    {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json files differ",
        )
        .with_path("goof.json"));
    }
    if authoring.extensions.len() != manifest.extension_dependencies.len()
        || authoring
            .extensions
            .iter()
            .zip(manifest.extension_dependencies.iter())
            .any(|(left, right)| left.id != right.id || left.version != right.version)
    {
        return Err(GoofError::new(
            "invalid_package",
            "goof.json and manifest.json extension dependencies differ",
        )
        .with_path("goof.json"));
    }
    if let Some(panel) = &manifest.panel_file
        && !files.contains_key(panel)
    {
        return Err(
            GoofError::new("invalid_package", "the panel file is missing").with_path(panel.clone()),
        );
    }
    if let Some(controls) = &manifest.controls_contract_file
        && !files.contains_key(controls)
    {
        return Err(
            GoofError::new("invalid_package", "the controls contract file is missing")
                .with_path(controls.clone()),
        );
    }
    let schema_bytes = files
        .get(&manifest.state_contract.schema_file)
        .ok_or_else(|| {
            GoofError::new("invalid_package", "the state schema file is missing")
                .with_path(manifest.state_contract.schema_file.clone())
        })?;
    let schema: Value = serde_json::from_slice(schema_bytes).map_err(|error| {
        GoofError::new("invalid_package", error.to_string())
            .with_path(manifest.state_contract.schema_file.clone())
    })?;
    if schema != manifest.state_contract.schema {
        return Err(GoofError::new(
            "invalid_package",
            "the state schema file differs from the contract",
        )
        .with_path(manifest.state_contract.schema_file.clone()));
    }
    if fingerprint(&schema)
        != super::fingerprint::normalize_digest(&manifest.state_contract.fingerprint)
    {
        return Err(GoofError::new(
            "digest_mismatch",
            "the state contract fingerprint does not match",
        )
        .with_path("stateContract.fingerprint"));
    }
    state::validate_schema(&schema)?;
    if let Some(initial_file) = &manifest.state_contract.initial_state_file {
        let initial_bytes = files.get(initial_file).ok_or_else(|| {
            GoofError::new("invalid_package", "the initial state file is missing")
                .with_path(initial_file.clone())
        })?;
        let initial: Value = serde_json::from_slice(initial_bytes).map_err(|error| {
            GoofError::new("invalid_package", error.to_string()).with_path(initial_file.clone())
        })?;
        state::validate_value(&schema, &initial).map_err(|error| {
            GoofError::new(
                "invalid_initial_state",
                "the initial state does not satisfy the state contract",
            )
            .with_path(
                error
                    .path
                    .map(|path| path.to_string())
                    .unwrap_or_else(|| "$".to_string()),
            )
        })?;
    }
    if !files.contains_key(&manifest.view_file) {
        return Err(
            GoofError::new("invalid_package", "the view file is missing")
                .with_path(manifest.view_file.clone()),
        );
    }
    for scenario in &manifest.scenarios {
        let known = manifest.files.iter().any(|file| {
            super::fingerprint::normalize_digest(&file.digest)
                == super::fingerprint::normalize_digest(&scenario.test_digest)
        });
        if !known {
            return Err(GoofError::new(
                "invalid_package",
                "a scenario names no test file in the package",
            )
            .with_path(scenario.id.clone()));
        }
    }
    for (name, content) in &files {
        if name == PACKAGE_MANIFEST || !fsutil::is_text_path(name) {
            continue;
        }
        let text = String::from_utf8_lossy(content);
        if let Some(url) = fsutil::find_remote_url(&text) {
            return Err(
                GoofError::new("remote_url", "a package references a remote URL")
                    .with_path(name.clone())
                    .with_expected(format!("no {url}")),
            );
        }
    }
    let digest = package_digest(&manifest);
    Ok(UnpackedPackage {
        package_digest: digest,
        archive_sha256: fingerprint_bytes(bytes),
        manifest,
        files,
    })
}

/// Writes a verified package into a directory; every path stays inside it.
pub fn write_unpacked(package: &UnpackedPackage, dir: &Path) -> GoofResult<()> {
    fsutil::ensure_dir(dir)?;
    for (name, content) in &package.files {
        let target = fsutil::resolve_confined(dir, name)?;
        fsutil::write_atomic(&target, content)?;
    }
    Ok(())
}

/// The provenance an export records for a workspace copy.
pub fn export_provenance(record: &GoofRecord) -> GoofProvenance {
    let kind = match record.origin {
        super::manifest::GoofOrigin::Builtin => GoofProvenanceKind::Curated,
        super::manifest::GoofOrigin::Workspace => {
            match record.lineage.as_ref().map(|lineage| lineage.kind.as_str()) {
                Some("curated") => GoofProvenanceKind::Curated,
                Some("imported") => GoofProvenanceKind::Imported,
                _ => GoofProvenanceKind::Local,
            }
        }
    };
    GoofProvenance {
        kind,
        source: record.lineage.as_ref().map(|lineage| {
            format!(
                "{}@{}",
                lineage.parent_id,
                lineage
                    .parent_version
                    .clone()
                    .unwrap_or_else(|| "0.0.0".to_string())
            )
        }),
        generator: None,
    }
}

/// The permissions a package asks for: everything that is not an explicit deny.
pub fn required_permissions(manifest: &GoofPackageManifest) -> Vec<PermissionGrant> {
    required_permissions_from_grants(&manifest.permissions)
}

/// The permissions an authoring manifest asks for: everything that is not an explicit deny.
pub fn required_permissions_from_grants(permissions: &[PermissionGrant]) -> Vec<PermissionGrant> {
    permissions
        .iter()
        .filter(|grant| grant.effect != goofs_protocol::Effect::Deny)
        .cloned()
        .collect()
}

/// The full capabilities of one goof: logic permissions plus the panel's own binds and actions.
pub fn required_permissions_with_panel(
    permissions: &[PermissionGrant],
    panel: Option<&PanelManifest>,
) -> Vec<PermissionGrant> {
    let mut out = required_permissions_from_grants(permissions);
    let Some(panel) = panel else {
        return out;
    };
    for capability in &panel.capabilities {
        let present = out.iter().any(|grant| {
            grant.action == capability.action
                && grant.resource == capability.resource
                && grant.effect != goofs_protocol::Effect::Deny
        });
        if !present {
            out.push(capability.clone());
        }
    }
    out
}

fn permission_keys(permissions: &[PermissionGrant]) -> Vec<String> {
    let mut keys: Vec<String> = permissions
        .iter()
        .map(|grant| {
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
                    .unwrap_or_default()
            )
        })
        .collect();
    keys.sort();
    keys
}

fn same_permissions(left: &[PermissionGrant], right: &[PermissionGrant]) -> bool {
    permission_keys(left) == permission_keys(right)
}

/// The integrations a package declares, as strings.
pub fn integration_names(integrations: &[IntegrationId]) -> Vec<String> {
    integrations
        .iter()
        .filter_map(|integration| {
            serde_json::to_value(integration)
                .ok()
                .and_then(|value| value.as_str().map(str::to_string))
        })
        .collect()
}
