//! Goof manifests: the authoring `goof.json`, the generated protocol manifest and lineage.

use std::path::{Path, PathBuf};

use goofs_protocol::{
    ControlsContract, ExtensionDependency, GoofFingerprints, GoofManifest, GoofProvenance,
    GoofProvenanceKind, GoofScenario, IntegrationId, PermissionGrant, StateContract,
    UsedSurfaceFingerprint,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contract::fingerprint_bytes;
use crate::storage::now_ms;

use super::error::{GoofError, GoofResult};
use super::fsutil::{self, FileEntry, Skip};

/// The authoring manifest of a goof.
pub const AUTHORING_FILE: &str = "goof.json";
/// The generated protocol manifest of a goof.
pub const GENERATED_FILE: &str = "manifest.json";
/// The lineage file of a workspace goof.
pub const LINEAGE_FILE: &str = "lineage.json";

/// The files a goof tree hash never covers. The generated manifest names the hash of the rest, and the
/// lineage describes the copy of a goof rather than its behavior.
pub fn tree_skip() -> Skip<'static> {
    Skip::new(
        &[".git", "node_modules"],
        &[GENERATED_FILE, LINEAGE_FILE, super::panel::PANEL_FILE],
    )
}

/// Whether a string is a goof id: lowercase, digits and dashes, at most 64 characters.
pub fn is_goof_id(value: &str) -> bool {
    let mut chars = value.chars();
    match chars.next() {
        Some(first) if first.is_ascii_lowercase() || first.is_ascii_digit() => {}
        _ => return false,
    }
    value.len() <= 64 && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// An extension a goof declares; the tree hash is filled from the installed pack.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthoringExtension {
    pub id: String,
    pub version: String,
    #[serde(
        default,
        rename = "treeSha256",
        skip_serializing_if = "Option::is_none"
    )]
    pub tree_sha256: Option<String>,
}

/// The authoring manifest, in the shape the harness reads.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AuthoringManifest {
    #[serde(rename = "goofApi")]
    pub goof_api: i64,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provenance: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controls: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub panel: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scenes: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub permissions: Vec<PermissionGrant>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub integrations: Vec<IntegrationId>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extensions: Vec<AuthoringExtension>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub scenarios: Vec<String>,
}

/// The source files of a goof.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GoofFiles {
    pub logic: String,
    pub state: String,
    pub controls: String,
    pub view: String,
    pub panel: Option<String>,
    pub test: Option<String>,
}

/// Where a workspace copy came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lineage {
    /// "curated", "imported" or "fork".
    pub kind: String,
    pub parent_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_digest: Option<String>,
    pub created_at_ms: i64,
}

/// Where a goof record was loaded from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoofOrigin {
    Workspace,
    Builtin,
}

/// A goof on disk: its authoring manifest, its generated manifest and its tree hash.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoofRecord {
    pub id: String,
    pub path: PathBuf,
    pub origin: GoofOrigin,
    pub read_only: bool,
    pub authoring: AuthoringManifest,
    pub generated: Option<GoofManifest>,
    pub generated_error: Option<String>,
    pub lineage: Option<Lineage>,
    pub tree_sha256: String,
    pub files: Vec<FileEntry>,
}

/// Inputs the generated manifest is built from after a successful validation.
pub struct ManifestInputs {
    pub tree_sha256: String,
    pub state_contract: Option<StateContract>,
    pub controls_contract: Option<ControlsContract>,
    pub panel_tree_sha256: Option<String>,
    pub view_bundle_sha256: Option<String>,
    pub used_surface: UsedSurfaceFingerprint,
    pub scenarios: Vec<GoofScenario>,
    pub provenance: GoofProvenance,
    pub extension_dependencies: Vec<ExtensionDependency>,
}

pub(super) fn check_goof_api(api: i64) -> GoofResult<()> {
    if api != goofs_protocol::GOOF_API {
        let message = format!(
            "This goof requires Goof API {api}. Open it in a compatible version of Goofs Factory."
        );
        return Err(GoofError::new("unsupported_goof_api", message).with_path("goofApi"));
    }
    Ok(())
}

impl AuthoringManifest {
    /// Reads `goof.json`, or the generated manifest when no authoring file exists.
    pub fn read(dir: &Path) -> GoofResult<Self> {
        let authoring = dir.join(AUTHORING_FILE);
        if authoring.is_file() {
            let bytes = fsutil::read_bounded(&authoring, fsutil::MAX_FILE_BYTES)?;
            let manifest: Self = serde_json::from_slice(&bytes).map_err(|error| {
                GoofError::new("invalid_manifest", error.to_string()).with_path(AUTHORING_FILE)
            })?;
            manifest.validate()?;
            return Ok(manifest);
        }
        let generated = dir.join(GENERATED_FILE);
        if generated.is_file() {
            let bytes = fsutil::read_bounded(&generated, fsutil::MAX_FILE_BYTES)?;
            let manifest: GoofManifest = serde_json::from_slice(&bytes).map_err(|error| {
                GoofError::new("invalid_manifest", error.to_string()).with_path(GENERATED_FILE)
            })?;
            manifest.validate()?;
            return Ok(Self::from_generated(&manifest));
        }
        Err(GoofError::new("missing_manifest", "goof.json is missing").with_path(AUTHORING_FILE))
    }

    /// Derives an authoring manifest from a generated one.
    pub fn from_generated(generated: &GoofManifest) -> Self {
        Self {
            goof_api: generated.goof_api,
            id: generated.id.clone(),
            name: generated.name.clone(),
            description: generated.description.clone(),
            version: Some(generated.version.clone()),
            author: generated.author.clone(),
            license: Some(generated.license.clone()),
            provenance: generated
                .provenance
                .as_ref()
                .and_then(|provenance| provenance.source.clone()),
            entry: Some(generated.entry_file.clone()),
            state: generated.state_file.clone(),
            controls: generated.controls_file.clone(),
            view: generated.view_file.clone(),
            panel: generated.panel_file.clone(),
            scenes: generated.scene_spec_files.clone(),
            permissions: generated.permissions.clone(),
            integrations: generated.integrations.clone(),
            extensions: generated
                .extension_dependencies
                .iter()
                .map(|dependency| AuthoringExtension {
                    id: dependency.id.clone(),
                    version: dependency.version.clone(),
                    tree_sha256: Some(dependency.tree_sha256.clone()),
                })
                .collect(),
            scenarios: generated.spec_files.clone(),
        }
    }

    /// Rewrites the id of `goof.json`; every other field is left as it was.
    pub fn set_id(dir: &Path, new_id: &str) -> GoofResult<()> {
        if !is_goof_id(new_id) {
            return Err(GoofError::new(
                "invalid_id",
                "goof id must match ^[a-z0-9][a-z0-9-]{0,63}$",
            )
            .with_path(new_id.to_string()));
        }
        Self::set_text(dir, "id", new_id)
    }

    /// Rewrites the display name of `goof.json`; every other field is left as it was.
    pub fn set_name(dir: &Path, new_name: &str) -> GoofResult<()> {
        let name = new_name.split_whitespace().collect::<Vec<_>>().join(" ");
        if name.is_empty() || name.chars().count() > 128 {
            return Err(
                GoofError::new("invalid_request", "name must be 1..=128 characters")
                    .with_path("name"),
            );
        }
        Self::set_text(dir, "name", &name)
    }

    pub fn set_description(dir: &Path, description: &str) -> GoofResult<()> {
        Self::set_text(dir, "description", description)
    }

    fn set_text(dir: &Path, key: &str, text: &str) -> GoofResult<()> {
        let path = fsutil::resolve_confined(dir, AUTHORING_FILE)?;
        let bytes = fsutil::read_bounded(&path, fsutil::MAX_FILE_BYTES)?;
        let mut value: Value = serde_json::from_slice(&bytes).map_err(|error| {
            GoofError::new("invalid_manifest", error.to_string()).with_path(AUTHORING_FILE)
        })?;
        let object = value.as_object_mut().ok_or_else(|| {
            GoofError::new("invalid_manifest", "goof.json must be an object")
                .with_path(AUTHORING_FILE)
        })?;
        if object.get(key).and_then(Value::as_str) == Some(text) {
            return Ok(());
        }
        object.insert(key.to_string(), Value::String(text.to_owned()));
        fsutil::write_atomic(&path, &serde_json::to_vec_pretty(&value)?)
    }

    /// Updates the name and tree hash of the generated `manifest.json` after a rename.
    pub fn set_generated_name(dir: &Path, name: &str, tree_sha256: &str) -> GoofResult<()> {
        let path = dir.join(GENERATED_FILE);
        if !path.is_file() {
            return Ok(());
        }
        let bytes = fsutil::read_bounded(&path, fsutil::MAX_FILE_BYTES)?;
        let mut value: Value = serde_json::from_slice(&bytes).map_err(|error| {
            GoofError::new("invalid_manifest", error.to_string()).with_path(GENERATED_FILE)
        })?;
        let Some(object) = value.as_object_mut() else {
            return Err(
                GoofError::new("invalid_manifest", "manifest.json must be an object")
                    .with_path(GENERATED_FILE),
            );
        };
        object.insert("name".to_string(), Value::String(name.to_string()));
        if let Some(fingerprints) = object
            .get_mut("fingerprints")
            .and_then(Value::as_object_mut)
        {
            fingerprints.insert(
                "treeSha256".to_string(),
                Value::String(tree_sha256.to_string()),
            );
        }
        fsutil::write_atomic(&path, &serde_json::to_vec_pretty(&value)?)
    }

    /// Checks the manifest against the contract bounds and the harness rules.
    pub fn validate(&self) -> GoofResult<()> {
        check_goof_api(self.goof_api)?;
        if !is_goof_id(&self.id) {
            return Err(GoofError::new(
                "invalid_id",
                "goof id must match ^[a-z0-9][a-z0-9-]{0,63}$",
            )
            .with_path("id"));
        }
        let bounded = |value: &Option<String>, field: &str, max: usize| -> GoofResult<()> {
            if let Some(text) = value
                && (text.is_empty() || text.chars().count() > max)
            {
                return Err(
                    GoofError::new("invalid_manifest", "field is empty or too long")
                        .with_path(field)
                        .with_expected(format!("1..={max} characters")),
                );
            }
            Ok(())
        };
        if self.name.trim().is_empty() || self.name.chars().count() > 128 {
            return Err(
                GoofError::new("invalid_manifest", "name must be 1..=128 characters")
                    .with_path("name"),
            );
        }
        bounded(&self.description, "description", 1024)?;
        bounded(&self.version, "version", 32)?;
        bounded(&self.author, "author", 256)?;
        bounded(&self.license, "license", 64)?;
        bounded(&self.provenance, "provenance", 256)?;
        for (field, value) in [
            ("entry", &self.entry),
            ("state", &self.state),
            ("controls", &self.controls),
            ("view", &self.view),
            ("panel", &self.panel),
        ] {
            if let Some(path) = value {
                fsutil::normalize_relative(path).map_err(|error| error.with_path(field))?;
            }
        }
        for path in self.scenes.iter().chain(self.scenarios.iter()) {
            fsutil::normalize_relative(path)?;
        }
        if self.scenes.len() > 16 {
            return Err(
                GoofError::new("invalid_manifest", "too many scene spec files").with_path("scenes"),
            );
        }
        if self.scenarios.len() > 32 {
            return Err(
                GoofError::new("invalid_manifest", "too many scenario files")
                    .with_path("scenarios"),
            );
        }
        if self.permissions.len() > 64 {
            return Err(
                GoofError::new("invalid_manifest", "too many permissions").with_path("permissions")
            );
        }
        for grant in &self.permissions {
            grant.validate()?;
        }
        if self.integrations.len() > 16 {
            return Err(GoofError::new("invalid_manifest", "too many integrations")
                .with_path("integrations"));
        }
        if self.extensions.len() > 16 {
            return Err(
                GoofError::new("invalid_manifest", "too many extension dependencies")
                    .with_path("extensions"),
            );
        }
        for extension in &self.extensions {
            if extension.id.is_empty()
                || extension.id.len() > 64
                || extension.version.is_empty()
                || extension.version.len() > 32
                || extension.tree_sha256.as_ref().is_some_and(|digest| {
                    !super::fingerprint::is_sha256_hex(&super::fingerprint::normalize_digest(
                        digest,
                    ))
                })
            {
                return Err(GoofError::new(
                    "invalid_manifest",
                    "extension dependency is malformed",
                )
                .with_path("extensions"));
            }
        }
        Ok(())
    }

    /// The version of the goof, or `0.0.0`.
    pub fn version_or_default(&self) -> String {
        self.version.clone().unwrap_or_else(|| "0.0.0".to_string())
    }

    /// The license of the goof, or `MIT`.
    pub fn license_or_default(&self) -> String {
        self.license.clone().unwrap_or_else(|| "MIT".to_string())
    }

    /// The source files the manifest declares, with the harness defaults.
    pub fn files(&self) -> GoofFiles {
        GoofFiles {
            logic: self.entry.clone().unwrap_or_else(|| "logic.ts".to_string()),
            state: self.state.clone().unwrap_or_else(|| "state.ts".to_string()),
            controls: self
                .controls
                .clone()
                .unwrap_or_else(|| "controls.ts".to_string()),
            view: self.view.clone().unwrap_or_else(|| "view.tsx".to_string()),
            panel: self.panel.clone(),
            test: self.scenarios.first().cloned(),
        }
    }

    /// Every file the manifest names, normalized and without duplicates.
    pub fn declared_files(&self) -> Vec<String> {
        let files = self.files();
        let mut all = vec![files.logic, files.state, files.controls, files.view];
        all.extend(files.panel);
        all.extend(files.test);
        all.extend(self.scenes.iter().cloned());
        all.extend(self.scenarios.iter().cloned());
        let mut unique: Vec<String> = Vec::new();
        for path in all {
            if let Ok(normalized) = fsutil::normalize_relative(&path)
                && !unique.contains(&normalized)
            {
                unique.push(normalized);
            }
        }
        unique
    }

    /// Checks that every declared file exists inside the goof directory.
    pub fn check_files_exist(&self, dir: &Path) -> GoofResult<()> {
        for relative in self.declared_files() {
            let path = fsutil::resolve_confined(dir, &relative)?;
            if !path.is_file() {
                return Err(
                    GoofError::new("missing_file", "declared goof file is missing")
                        .with_path(relative),
                );
            }
        }
        Ok(())
    }
}

impl GoofRecord {
    /// Loads a goof directory.
    pub fn load(dir: &Path, origin: GoofOrigin) -> GoofResult<Self> {
        let authoring = AuthoringManifest::read(dir)?;
        let generated_path = dir.join(GENERATED_FILE);
        let mut generated = None;
        let mut generated_error = None;
        if generated_path.is_file() {
            match fsutil::read_bounded(&generated_path, fsutil::MAX_FILE_BYTES)
                .and_then(|bytes| {
                    serde_json::from_slice::<GoofManifest>(&bytes).map_err(|error| {
                        GoofError::new("invalid_manifest", error.to_string())
                            .with_path(GENERATED_FILE)
                    })
                })
                .and_then(|manifest| {
                    manifest.validate()?;
                    Ok(manifest)
                }) {
                Ok(manifest) => generated = Some(manifest),
                Err(error) => generated_error = Some(error.to_string()),
            }
        }
        let (tree_sha256, files) = fsutil::tree_sha256_of(dir, tree_skip())?;
        let id = dir
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| authoring.id.clone());
        Ok(Self {
            id,
            path: dir.to_path_buf(),
            origin,
            read_only: origin == GoofOrigin::Builtin,
            authoring,
            generated,
            generated_error,
            lineage: read_lineage(dir),
            tree_sha256,
            files,
        })
    }

    /// The version of the goof.
    pub fn version(&self) -> String {
        self.authoring.version_or_default()
    }

    /// Whether the generated manifest is missing or names another tree.
    pub fn stale(&self) -> bool {
        match &self.generated {
            Some(generated) => {
                super::fingerprint::normalize_digest(&generated.fingerprints.tree_sha256)
                    != self.tree_sha256
            }
            None => true,
        }
    }

    /// Whether the goof has an overlay: known once its view file or generated manifest is read.
    #[cfg(feature = "rune-ui")]
    pub(crate) fn visual(&self) -> Option<bool> {
        let view = self.authoring.files().view;
        if let Some(file) = self.files.iter().find(|file| file.path == view) {
            use crate::goofs::fsutil::{read_bounded, resolve_confined};
            let empty = file.size <= 256
                && resolve_confined(&self.path, &view)
                    .and_then(|path| read_bounded(&path, 256))
                    .is_ok_and(|bytes| {
                        String::from_utf8_lossy(&bytes)
                            .split_whitespace()
                            .eq(crate::goofs::jobs::EMPTY_VIEW.split_whitespace())
                    });
            Some(!empty)
        } else if self.generated.is_some() {
            Some(false)
        } else {
            None
        }
    }

    pub(crate) fn bundled_content(&self) -> bool {
        self.read_only || self.unchanged_curated_copy()
    }

    pub(crate) fn unchanged_curated_copy(&self) -> bool {
        self.origin == GoofOrigin::Workspace
            && self.lineage.as_ref().is_some_and(|parent| {
                parent.kind == "curated"
                    && parent.parent_id == self.id
                    && parent.parent_digest.as_ref() == Some(&self.tree_sha256)
            })
    }

    /// The JSON summary the list call returns.
    pub fn summary(&self) -> Value {
        serde_json::json!({
            "id": self.id,
            "manifestId": self.authoring.id,
            "goofApi": self.authoring.goof_api,
            "name": self.authoring.name,
            "description": self.authoring.description,
            "version": self.version(),
            "origin": self.origin,
            "readOnly": self.read_only,
            "path": self.path.to_string_lossy(),
            "treeSha256": self.tree_sha256,
            "stale": self.stale(),
            "lineage": self.lineage,
            "permissions": self.authoring.permissions,
            "integrations": self.authoring.integrations,
            "extensions": self.authoring.extensions,
            "scenarios": self.authoring.scenarios,
            "files": self.files.iter().map(|file| file.path.clone()).collect::<Vec<_>>(),
        })
    }
}

/// Reads the lineage file of a goof directory.
pub fn read_lineage(dir: &Path) -> Option<Lineage> {
    let path = dir.join(LINEAGE_FILE);
    let bytes = std::fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Writes the lineage file of a goof directory.
pub fn write_lineage(dir: &Path, lineage: &Lineage) -> GoofResult<()> {
    let payload = serde_json::to_vec_pretty(lineage)?;
    fsutil::write_atomic(&dir.join(LINEAGE_FILE), &payload)
}

/// Builds the generated protocol manifest and checks it against the contract.
pub fn build_generated(
    authoring: &AuthoringManifest,
    inputs: ManifestInputs,
) -> GoofResult<GoofManifest> {
    let files = authoring.files();
    let manifest = GoofManifest {
        goof_api: authoring.goof_api,
        id: authoring.id.clone(),
        name: authoring.name.clone(),
        description: authoring.description.clone(),
        version: authoring.version_or_default(),
        author: authoring.author.clone(),
        license: authoring.license_or_default(),
        provenance: Some(inputs.provenance),
        entry_file: files.logic,
        state_file: Some(files.state),
        controls_file: Some(files.controls),
        view_file: Some(files.view),
        panel_file: files.panel,
        scene_spec_files: authoring.scenes.clone(),
        spec_files: authoring.scenarios.clone(),
        permissions: authoring.permissions.clone(),
        integrations: authoring.integrations.clone(),
        extension_dependencies: inputs.extension_dependencies,
        used_surface: inputs.used_surface,
        fingerprints: GoofFingerprints {
            tree_sha256: inputs.tree_sha256,
            state_contract_sha256: inputs
                .state_contract
                .as_ref()
                .map(|contract| super::fingerprint::normalize_digest(&contract.fingerprint)),
            panel_tree_sha256: inputs.panel_tree_sha256,
            view_bundle_sha256: inputs.view_bundle_sha256,
        },
        scenarios: inputs.scenarios,
    };
    manifest.validate()?;
    let _ = inputs.state_contract;
    let _ = inputs.controls_contract;
    Ok(manifest)
}

/// The provenance of a goof derived from its lineage.
pub fn provenance_for(lineage: Option<&Lineage>, generated: bool) -> GoofProvenance {
    let kind = match lineage.map(|lineage| lineage.kind.as_str()) {
        Some("curated") => GoofProvenanceKind::Curated,
        Some("imported") => GoofProvenanceKind::Imported,
        _ if generated => GoofProvenanceKind::Generated,
        _ => GoofProvenanceKind::Local,
    };
    GoofProvenance {
        kind,
        source: lineage.map(|lineage| {
            format!(
                "{}@{}",
                lineage.parent_id,
                lineage
                    .parent_version
                    .clone()
                    .unwrap_or_else(|| "0.0.0".to_string())
            )
        }),
        generator: generated.then(|| "goofs-factory".to_string()),
    }
}

/// The approved scenarios declared in a test file, with the digest of that file.
pub fn extract_scenarios(source: &str, test_digest: &str) -> Vec<GoofScenario> {
    let digest = super::fingerprint::normalize_digest(test_digest);
    let Some(body) = array_after(source, "scenarios") else {
        return Vec::new();
    };
    let mut scenarios = Vec::new();
    for object in top_level_objects(body) {
        let fields = object_fields(&object);
        let Some((_, id)) = fields.iter().find(|(key, _)| key == "id") else {
            continue;
        };
        if id.is_empty() || id.chars().count() > 64 || scenarios.len() >= 64 {
            continue;
        }
        let title = fields
            .iter()
            .find(|(key, _)| key == "title")
            .map(|(_, value)| fsutil::truncate_chars(value, 256))
            .filter(|value| !value.is_empty());
        scenarios.push(GoofScenario {
            id: id.clone(),
            title,
            test_digest: digest.clone(),
        });
    }
    scenarios
}

/// The digest of a file's bytes.
pub fn file_digest(bytes: &[u8]) -> String {
    fingerprint_bytes(bytes)
}

/// The current time in milliseconds, used for lineage stamps.
pub fn now() -> i64 {
    now_ms()
}

fn array_after<'a>(source: &'a str, marker: &str) -> Option<&'a str> {
    let start = source.find(marker)? + marker.len();
    let rest = &source[start..];
    let open = rest.find('[')?;
    let bytes = rest.as_bytes();
    let mut depth = 0i32;
    let mut index = open;
    let mut quote: Option<u8> = None;
    while index < bytes.len() {
        let byte = bytes[index];
        match quote {
            Some(open_quote) => {
                if byte == b'\\' {
                    index += 2;
                    continue;
                }
                if byte == open_quote {
                    quote = None;
                }
            }
            None => match byte {
                b'"' | b'\'' | b'`' => quote = Some(byte),
                b'[' => depth += 1,
                b']' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(&rest[open + 1..index]);
                    }
                }
                _ => {}
            },
        }
        index += 1;
    }
    None
}

fn top_level_objects(body: &str) -> Vec<String> {
    let bytes = body.as_bytes();
    let mut objects = Vec::new();
    let mut depth = 0usize;
    let mut start = 0usize;
    let mut index = 0usize;
    let mut quote: Option<u8> = None;
    while index < bytes.len() {
        let byte = bytes[index];
        match quote {
            Some(open_quote) => {
                if byte == b'\\' {
                    index += 2;
                    continue;
                }
                if byte == open_quote {
                    quote = None;
                }
            }
            None => match byte {
                b'"' | b'\'' | b'`' => quote = Some(byte),
                b'{' => {
                    if depth == 0 {
                        start = index;
                    }
                    depth += 1;
                }
                b'}' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        objects.push(body[start..=index].to_string());
                    }
                }
                _ => {}
            },
        }
        index += 1;
    }
    objects
}

fn object_fields(object: &str) -> Vec<(String, String)> {
    let bytes = object.as_bytes();
    let mut fields = Vec::new();
    let mut depth = 0usize;
    let mut index = 0usize;
    let mut pending: Option<String> = None;
    let mut expect_value = false;
    while index < bytes.len() {
        let byte = bytes[index];
        match byte {
            b'/' if index + 1 < bytes.len() && bytes[index + 1] == b'/' => {
                while index < bytes.len() && bytes[index] != b'\n' {
                    index += 1;
                }
                continue;
            }
            b'/' if index + 1 < bytes.len() && bytes[index + 1] == b'*' => {
                index += 2;
                while index + 1 < bytes.len() && !(bytes[index] == b'*' && bytes[index + 1] == b'/')
                {
                    index += 1;
                }
                index += 2;
                continue;
            }
            b'"' | b'\'' | b'`' => {
                let (text, next) = read_literal(object, index);
                if depth == 1 {
                    if expect_value {
                        if let Some(key) = pending.take() {
                            fields.push((key, text));
                        }
                        expect_value = false;
                    } else {
                        pending = Some(text);
                    }
                }
                index = next;
                continue;
            }
            b'{' | b'[' | b'(' => {
                depth += 1;
                if depth > 1 {
                    pending = None;
                    expect_value = false;
                }
            }
            b'}' | b']' | b')' => {
                depth = depth.saturating_sub(1);
                if depth <= 1 {
                    pending = None;
                    expect_value = false;
                }
            }
            b':' if depth == 1 && pending.is_some() => expect_value = true,
            b',' if depth == 1 => {
                pending = None;
                expect_value = false;
            }
            b'0'..=b'9' | b'-' | b'+' | b'.' if depth == 1 && expect_value => {
                pending = None;
                expect_value = false;
            }
            _ if depth == 1 && (byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$') => {
                let start = index;
                while index < bytes.len()
                    && (bytes[index].is_ascii_alphanumeric()
                        || bytes[index] == b'_'
                        || bytes[index] == b'$')
                {
                    index += 1;
                }
                let identifier = object[start..index].to_string();
                let previous = if start > 0 { bytes[start - 1] } else { b' ' };
                if expect_value {
                    pending = None;
                    expect_value = false;
                } else if previous != b'.' {
                    pending = Some(identifier);
                }
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    fields
}

fn read_literal(text: &str, start: usize) -> (String, usize) {
    let mut chars = text[start..].char_indices();
    let Some((_, quote)) = chars.next() else {
        return (String::new(), text.len());
    };
    let mut out = String::new();
    while let Some((offset, ch)) = chars.next() {
        if ch == '\\' {
            if let Some((_, escaped)) = chars.next() {
                out.push(match escaped {
                    'n' => '\n',
                    't' => '\t',
                    'r' => '\r',
                    other => other,
                });
            }
            continue;
        }
        if ch == quote {
            return (out, start + offset + ch.len_utf8());
        }
        out.push(ch);
    }
    (out, text.len())
}
