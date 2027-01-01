//! The public face of the goof layer: one service the core, the agent and the test channel call.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

#[cfg(feature = "test-tooling")]
use base64::Engine as _;
#[cfg(feature = "test-tooling")]
use base64::engine::general_purpose::STANDARD as BASE64;
use goofs_protocol::{
    GoofConsentCheck, GoofImportDecision, GoofManifest, PanelManifest, PanelTree, PermissionGrant,
    SignatureStatus, StateCompatibility,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::contract::fingerprint;
use crate::core::AppCore;
use crate::storage::{
    ConsentRecord, GoofWorkspaceRecord, InstanceRecord, ProfileWriter, ScenarioRecord,
    StorageResult, now_ms,
};

use super::candidate::{
    AcceptedContract, ApplyOptions, Candidate, CandidateKind, CandidateReport, CandidateStatus,
    CandidateStore, Pipeline, StageOptions, accepted_contract, apply_files,
    record_accepted_contract,
};
use super::error::{GoofError, GoofResult};
use super::extensions::{ExtensionStore, ExtensionVersion};
use super::fingerprint::{self, resolve_surface};
use super::fsutil::{self, Skip};
use super::hooks::Hooks;

use super::library::LibraryStore;
use super::locks::Locks;
use super::manifest::{
    AuthoringManifest, GENERATED_FILE, GoofOrigin, GoofRecord, LINEAGE_FILE, Lineage,
    ManifestInputs, build_generated, is_goof_id, provenance_for, read_lineage, tree_skip,
    write_lineage,
};
use super::package::{
    self, ExportInput, ExportResult, ImportLimits, required_permissions_from_grants,
    required_permissions_with_panel,
};
use super::panel::{self, PanelOffer, PanelStatus, PanelStore};
use super::records::{
    ImportDecisionRequest, ImportOutcome, ImportSession, ImportStatus, InstallState, Records,
    accepted_consents, build_preview, missing_consents, needs_consent, package_tests,
};
use super::runtime::block_on;
use super::sidecar_job::SidecarLauncher;
use super::sidecar_job::{SidecarJob, has_errors};
use super::state;
use super::workspace::{ForkOutcome, Workspace, resolve_builtin};

/// What a validation found.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationReport {
    pub id: String,
    pub origin: GoofOrigin,
    pub read_only: bool,
    pub stale: bool,
    pub ok: bool,
    pub status: CandidateStatus,
    pub tree_sha256: String,
    pub manifest: Option<GoofManifest>,
    pub report: CandidateReport,
}

/// Keeps the agent-facing validation result small and free of embedded preview images.
pub fn compact_validation_report(value: &Value) -> Value {
    let report = value.get("report");
    let checks = report.and_then(|report| report.get("checks"));
    let errors = checks
        .and_then(|checks| checks.get("errors"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let tests = report
        .and_then(|report| report.get("tests"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let preview = report.and_then(|report| report.get("preview"));
    let preview_states: Vec<Value> = preview
        .and_then(|capture| capture.get("states"))
        .and_then(Value::as_array)
        .map(|states| {
            states
                .iter()
                .filter_map(|state| {
                    let errors = state.get("errors").and_then(Value::as_array)?;
                    (!errors.is_empty() || state.get("overlay").is_some()).then(|| {
                        json!({
                            "label": state.get("label"),
                            "errors": errors,
                            "overlay": state.get("overlay"),
                        })
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let status = value.get("status").cloned().unwrap_or(Value::Null);
    let ok = value
        .get("ok")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| status.as_str() == Some("ready"));
    json!({
        "ok": ok,
        "candidateId": value.get("candidateId"),
        "goofId": value.get("goofId").or_else(|| value.get("id")),
        "status": status,
        "errors": errors,
        "checks": {
            "sidecar": checks.and_then(|checks| checks.get("sidecar")),
            "validate": checks.and_then(|checks| checks.get("validate")),
            "typecheck": checks.and_then(|checks| checks.get("typecheck")),
            "lint": checks.and_then(|checks| checks.get("lint")),
            "errors": checks.and_then(|checks| checks.get("errors")),
        },
        "testHost": report.and_then(|report| report.get("testHost")),
        "tests": tests,
        "preview": {
            "status": report.and_then(|report| report.get("previewStatus")),
            "ok": preview.and_then(|capture| capture.get("ok")).and_then(Value::as_bool),
            "states": preview_states,
        },
    })
}

/// What an acceptance is allowed to change.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptOptions {
    #[serde(default)]
    pub accept_test_changes: bool,
    #[serde(default)]
    pub accept_view_change: bool,
    #[serde(default)]
    pub skip_preview: bool,
    #[serde(default)]
    pub reset_state: bool,
}

/// What an acceptance produced.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptOutcome {
    pub candidate_id: String,
    pub goof_id: String,
    pub tree_sha256: String,
    pub version: String,
    pub backup: Option<PathBuf>,
    pub accepted_test_changes: bool,
    pub view_changed: bool,
    pub state_compatibility: Option<StateCompatibility>,
    pub reset_instances: Vec<String>,
}

/// What a state reset produced.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetOutcome {
    pub instance_id: String,
    pub goof_id: String,
    pub reset: bool,
    pub requires_confirmation: bool,
    pub compatibility: StateCompatibility,
    pub backup_id: Option<String>,
    pub state: Value,
}

struct ResetPlan {
    instance: InstanceRecord,
    stored: Value,
    revision: Option<i64>,
    outcome: ResetOutcome,
}

/// Whether an instance may start.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceReadiness {
    pub instance_id: String,
    pub goof_id: String,
    /// "ready", "needs_regeneration", "needs_reset" or "blocked".
    pub status: String,
    pub reasons: Vec<String>,
}

struct Inner {
    workspace: Workspace,
    pipeline: Arc<Pipeline>,
    candidates: CandidateStore,
    extensions: ExtensionStore,
    panels: PanelStore,
    #[cfg(feature = "rune-ui")]
    panel_reloads: std::sync::Mutex<std::collections::HashMap<String, panel::PanelBuild>>,
    records: Records,
    locks: Locks,
    hooks: Hooks,
    library: LibraryStore,
    imports: PathBuf,
    backups: PathBuf,
}

/// The goof service: workspace, manifests, staged regeneration, sharing, extensions and panels.
#[derive(Clone)]
pub struct GoofService {
    inner: Arc<Inner>,
}

impl GoofService {
    /// Opens the workspace of a core, seeds the built-in goofs and wires the default hooks.
    pub fn new(core: &AppCore) -> GoofResult<Self> {
        Self::with_hooks(core, Hooks::default())
    }

    /// Opens the service with the host implementations it calls out to.
    pub fn with_hooks(core: &AppCore, hooks: Hooks) -> GoofResult<Self> {
        let paths = core.paths().clone();
        let builtin = resolve_builtin(None, &paths.resources);
        let workspace = Workspace::open(&paths.workspace, builtin)?;
        let refreshed = if (core.mode().test_mode || cfg!(debug_assertions))
            && std::env::var("GOOFS_REFRESH_CURATED").as_deref() == Ok("1")
        {
            workspace.refresh_curated_copies()?
        } else {
            Vec::new()
        };
        let storage = core.storage().clone();
        let extensions = ExtensionStore::new(
            workspace.layout().extensions.clone(),
            paths.root.join("extensions"),
            storage.clone(),
        );
        let candidates = CandidateStore::new(paths.root.join("candidates"), storage.clone());
        let panels = PanelStore::new(storage.clone());
        let locks = Locks::default();
        let pipeline = Arc::new(Pipeline {
            launcher: SidecarLauncher::resolve(&paths),
            surface: resolve_surface(&paths.resources),
            test_host: hooks.test_host.clone(),
            extensions: extensions.clone(),
        });
        let service = Self {
            inner: Arc::new(Inner {
                workspace,
                pipeline,
                candidates,
                extensions,
                panels,
                #[cfg(feature = "rune-ui")]
                panel_reloads: Default::default(),
                records: Records::new(storage.clone()),
                locks,
                hooks,
                library: LibraryStore::new(storage, &paths.resources),
                imports: paths.root.join("imports"),
                backups: paths.root.join("backups"),
            }),
        };
        for id in refreshed {
            if let Ok(record) = service.record(&id) {
                service.record_pin(
                    &id,
                    &record.version(),
                    &record.tree_sha256,
                    record.lineage.as_ref(),
                    &record.path,
                )?;
            }
        }
        service.ensure_panel_files();
        Ok(service)
    }

    fn ensure_panel_files(&self) {
        let goofs = self.inner.workspace.layout().goofs.clone();
        let Ok(entries) = std::fs::read_dir(&goofs) else {
            return;
        };
        for entry in entries.flatten() {
            let id = entry.file_name().to_string_lossy().to_string();
            if !entry.path().is_dir() || !super::manifest::is_goof_id(&id) {
                continue;
            }
            let Ok(record) = GoofRecord::load(&entry.path(), GoofOrigin::Workspace) else {
                continue;
            };
            if !self.panel_allowed(&record) {
                let _ = self.inner.panels.withdraw(&id);
                continue;
            }
            let Some(panel_file) = record.authoring.files().panel else {
                let _ = self.inner.panels.withdraw(&id);
                continue;
            };
            let panel_path = record.path.join(&panel_file);
            if !panel_path.is_file() {
                continue;
            }
            let compiled = record.path.join(panel::PANEL_FILE);
            let installed = if compiled.is_file() {
                self.read_installed_panel(&record)
            } else {
                None
            };
            let manifest = match installed {
                Some(manifest) => Some(manifest),
                None => match self.compile_goof_panel(&record) {
                    Ok(manifest) => {
                        if let Err(error) = panel::install_panel_file(&record.path, Some(&manifest))
                        {
                            tracing::warn!(goof = %id, error = %error, "panel file was not installed");
                        }
                        Some(manifest)
                    }
                    Err(error) => {
                        tracing::warn!(goof = %id, error = %error, "panel file was not compiled");
                        None
                    }
                },
            };
            if let Some(manifest) = manifest {
                let _ = self.inner.panels.activate(&manifest);
            }
        }
    }

    fn installation(&self, record: &GoofRecord) -> GoofResult<Option<InstallState>> {
        // Older profiles can retain the deleted workspace replacement's consent.
        if record.origin == GoofOrigin::Builtin {
            return Ok(None);
        }
        self.inner.records.install_state(&record.id)
    }

    fn panel_allowed(&self, record: &GoofRecord) -> bool {
        match self.installation(record) {
            Ok(Some(state)) => state.enabled && state.tree_sha256 == record.tree_sha256,
            _ => true,
        }
    }

    fn read_installed_panel(&self, record: &GoofRecord) -> Option<PanelManifest> {
        if record.stale() {
            return None;
        }
        let bytes =
            fsutil::read_bounded(&record.path.join(panel::PANEL_FILE), fsutil::MAX_FILE_BYTES)
                .ok()?;
        let value: Value = serde_json::from_slice(&bytes).ok()?;
        let tree = panel::parse_panel_tree(&value).ok()?;
        let derived = panel::validate_panel_tree(&tree).ok()?;
        panel::validate_panel_images(&tree, &record.path).ok()?;
        let manifest = panel::panel_manifest(&record.id, tree, &derived).ok()?;
        if let Some(expected) = record
            .generated
            .as_ref()
            .and_then(|generated| generated.fingerprints.panel_tree_sha256.as_deref())
            && super::fingerprint::normalize_digest(expected) != manifest.tree_fingerprint
        {
            return None;
        }
        Some(manifest)
    }

    fn sync_goof_panel(
        &self,
        goof_id: &str,
        panel: Option<&PanelManifest>,
        active: bool,
    ) -> GoofResult<()> {
        match (active, panel) {
            (true, Some(panel)) => self.inner.panels.activate(panel),
            _ => {
                self.inner.panels.withdraw(goof_id)?;
                Ok(())
            }
        }
    }

    fn required_permissions(
        &self,
        permissions: &[PermissionGrant],
        panel: Option<&PanelManifest>,
    ) -> Vec<PermissionGrant> {
        required_permissions_with_panel(permissions, panel)
    }

    /// One staged import session.
    pub fn import_session(&self, session_id: &str) -> GoofResult<ImportSession> {
        self.inner.records.session(session_id)?.ok_or_else(|| {
            GoofError::new("not_found", "import session is missing").with_path(session_id)
        })
    }

    /// Whether a goof id exists in the workspace or the built-in sources.
    pub fn goof_exists(&self, goof_id: &str) -> bool {
        self.inner
            .workspace
            .goof_dir(goof_id)
            .map(|dir| dir.exists())
            .unwrap_or(false)
            || self.inner.workspace.builtin_goof_dir(goof_id).is_some()
    }

    /// The workspace the service owns.
    pub fn workspace(&self) -> &Workspace {
        &self.inner.workspace
    }

    /// The extension store of the workspace.
    pub fn extensions(&self) -> &ExtensionStore {
        &self.inner.extensions
    }

    /// Loads a goof from the workspace, or from the built-in sources when it is not there.
    pub fn record(&self, goof_id: &str) -> GoofResult<GoofRecord> {
        let dir = self.inner.workspace.goof_dir(goof_id)?;
        if dir.is_dir() {
            return GoofRecord::load(&dir, GoofOrigin::Workspace);
        }
        if let Some(dir) = self.inner.workspace.builtin_goof_dir(goof_id) {
            return GoofRecord::load(&dir, GoofOrigin::Builtin);
        }
        Err(GoofError::new("not_found", "goof is missing").with_path(goof_id))
    }

    /// Lists the goofs of the workspace and the read-only built-ins it does not shadow.
    pub fn list(&self) -> GoofResult<Value> {
        let mut goofs = Vec::new();
        let mut seen = Vec::new();
        for id in self.inner.workspace.workspace_ids() {
            seen.push(id.clone());
            let dir = self.inner.workspace.goof_dir(&id)?;
            if let Ok(record) = GoofRecord::load(&dir, GoofOrigin::Workspace) {
                goofs.push(record.summary());
            }
        }
        for id in self.inner.workspace.builtin_ids() {
            if seen.contains(&id) {
                continue;
            }
            if let Some(dir) = self.inner.workspace.builtin_goof_dir(&id)
                && let Ok(record) = GoofRecord::load(&dir, GoofOrigin::Builtin)
            {
                goofs.push(record.summary());
            }
        }
        Ok(json!({
            "goofs": goofs,
            "workspace": self.inner.workspace.root().to_string_lossy(),
            "builtin": self.inner.workspace.builtin_dir().map(|dir| dir.to_string_lossy().to_string()),
        }))
    }

    fn run_checks(&self, mut candidate: Candidate, options: StageOptions) -> GoofResult<Candidate> {
        let pipeline = self.inner.pipeline.clone();
        block_on(async move {
            let mut progress = |_: &str, _: &str, _: u8| {};
            pipeline
                .run_checks(&mut candidate, &options, &mut progress)
                .await?;
            Ok(candidate)
        })
    }

    fn check_scratch(
        &self,
        record: &GoofRecord,
        studio_only: bool,
        seed: u64,
    ) -> GoofResult<Candidate> {
        let candidate = self
            .inner
            .candidates
            .scratch(&record.id, CandidateKind::Validate)?;
        let root = candidate.root.clone();
        let prepared = (|| -> GoofResult<()> {
            fsutil::copy_tree(&record.path, &candidate.source, tree_skip())?;
            if let Some(lineage) = read_lineage(&record.path) {
                write_lineage(&candidate.source, &lineage)?;
            }
            Ok(())
        })();
        if let Err(error) = prepared {
            let _ = fsutil::remove_tree(&root);
            return Err(error);
        }
        let options = StageOptions {
            studio_only,
            seed,
            base_contract: accepted_contract(self.inner.records_storage(), &record.id)?
                .map(|accepted| accepted.contract),
            ..StageOptions::default()
        };
        match self.run_checks(candidate, options) {
            Ok(candidate) => Ok(candidate),
            Err(error) => {
                let _ = fsutil::remove_tree(&root);
                Err(error)
            }
        }
    }

    /// Checks that an installed goof is enabled with every required permission consented.
    pub fn runtime_consent(&self, goof_id: &str) -> GoofResult<Option<Vec<PermissionGrant>>> {
        self.runtime_consent_for(&self.record(goof_id)?)
    }

    pub(crate) fn runtime_consent_for(
        &self,
        record: &GoofRecord,
    ) -> GoofResult<Option<Vec<PermissionGrant>>> {
        let goof_id = &record.id;
        let Some(state) = self.installation(record)? else {
            if !record.path.is_dir() {
                return Err(GoofError::new("tree_changed", "The goof was removed."));
            }
            return Ok(None);
        };
        if state.tree_sha256 != record.tree_sha256 {
            return Err(GoofError::new(
                "tree_changed",
                "The installed goof differs from the consented version. Review its permissions.",
            )
            .with_path(goof_id.to_string()));
        }
        if !state.enabled {
            return Err(GoofError::new(
                "consent_required",
                "the imported goof is disabled until its permissions are consented",
            )
            .with_path(goof_id.to_string()));
        }
        let required = if state.required_capabilities.is_empty() {
            required_permissions_from_grants(&record.authoring.permissions)
        } else {
            state.required_capabilities.clone()
        };
        if !missing_consents(&required, &state.capabilities).is_empty() {
            return Err(GoofError::new(
                "consent_required",
                "the imported goof needs fresh consent for its current permissions",
            )
            .with_path(goof_id.to_string()));
        }
        Ok(Some(state.capabilities))
    }

    pub(crate) fn with_checked_artifacts<T>(
        &self,
        record: &GoofRecord,
        studio_only: bool,
        read: impl FnOnce(&Candidate, GoofManifest) -> GoofResult<T>,
    ) -> GoofResult<T> {
        let candidate = self.check_scratch(record, studio_only, 0)?;
        let result = (|| {
            if candidate.status != CandidateStatus::Ready
                || candidate.report.tree_sha256 != record.tree_sha256
            {
                return Err(GoofError::new(
                    if studio_only {
                        "setup"
                    } else {
                        "validation_failed"
                    },
                    "Check the installed goof before running it.",
                ));
            }
            read(&candidate, self.generated_manifest(&candidate)?)
        })();
        let _ = fsutil::remove_tree(&candidate.root);
        result
    }

    /// Validates a goof without touching it.
    pub fn validate(&self, goof_id: &str) -> GoofResult<ValidationReport> {
        self.validate_with_seed(goof_id, 0)
    }

    pub(crate) fn validate_with_seed(
        &self,
        goof_id: &str,
        seed: u64,
    ) -> GoofResult<ValidationReport> {
        self.runtime_consent(goof_id)?;
        let record = self.record(goof_id)?;
        let candidate = self.check_scratch(&record, false, seed)?;
        let mut report_data = candidate.report.clone();
        let mut status = candidate.status;
        let manifest = match self.generated_manifest(&candidate) {
            Ok(manifest) => Some(manifest),
            Err(error) => {
                report_data.checks.errors.push(error.to_string());
                status = CandidateStatus::Failed;
                None
            }
        };
        let report = ValidationReport {
            id: record.id.clone(),
            origin: record.origin,
            read_only: record.read_only,
            stale: record.stale(),
            ok: status == CandidateStatus::Ready && manifest.is_some(),
            status,
            tree_sha256: record.tree_sha256.clone(),
            manifest,
            report: report_data,
        };
        let _ = fsutil::remove_tree(&candidate.root);
        Ok(report)
    }

    fn generated_manifest(&self, candidate: &Candidate) -> GoofResult<GoofManifest> {
        let authoring = AuthoringManifest::read(&candidate.source)?;
        let report = &candidate.report;
        let lineage = read_lineage(&candidate.source);
        let inputs = ManifestInputs {
            tree_sha256: report.tree_sha256.clone(),
            state_contract: report.state_contract.clone(),
            controls_contract: None,
            panel_tree_sha256: report
                .checks
                .panel
                .as_ref()
                .map(|panel| panel.tree_fingerprint.clone()),
            view_bundle_sha256: report
                .checks
                .view_bundle
                .as_ref()
                .map(|bundle| bundle.digest.clone()),
            used_surface: report.used_surface.clone().ok_or_else(|| {
                GoofError::new("candidate_incomplete", "the candidate has no used surface")
            })?,
            scenarios: report.scenarios.clone(),
            provenance: provenance_for(lineage.as_ref(), candidate.kind == CandidateKind::Draft),
            extension_dependencies: report.extension_dependencies.clone(),
        };
        build_generated(&authoring, inputs)
    }

    /// Renames a workspace goof without changing its id, files or behaviour.
    pub fn rename_goof(&self, goof_id: &str, name: &str) -> GoofResult<GoofRecord> {
        let record = self.record(goof_id)?;
        if record.read_only || record.origin != GoofOrigin::Workspace {
            return Err(
                GoofError::new("read_only", "a curated goof cannot be renamed")
                    .with_path(goof_id.to_string()),
            );
        }
        let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
        if name.is_empty() || name.chars().count() > 128 {
            return Err(
                GoofError::new("invalid_request", "name must be 1..=128 characters")
                    .with_path("name"),
            );
        }
        if name == record.authoring.name {
            return Ok(record);
        }
        let _guard = self
            .inner
            .locks
            .try_acquire(&format!("goof:{}", record.id))?;
        if (record.generated.is_some() || record.generated_error.is_some()) && record.stale() {
            return Err(GoofError::new(
                "tree_changed",
                "Review the changed goof before renaming it.",
            ));
        }
        let previous_tree = record.tree_sha256.clone();
        AuthoringManifest::set_name(&record.path, &name)?;
        let (tree, _) = fsutil::tree_sha256_of(&record.path, tree_skip())?;
        AuthoringManifest::set_generated_name(&record.path, &name, &tree)?;
        self.record_pin(
            &record.id,
            &record.version(),
            &tree,
            record.lineage.as_ref(),
            &record.path,
        )?;
        if let Some(mut state) = self.inner.records.install_state(&record.id)?
            && state.tree_sha256 != tree
        {
            state.tree_sha256 = tree.clone();
            if state.package_digest == previous_tree {
                state.package_digest = tree;
            }
            self.inner.records.set_install_state(&state)?;
        }
        self.record(&record.id)
    }

    /// Copies a goof into the workspace under its own id and records the lineage of the copy. The source
    /// keeps its bytes and its pin; the copy starts from the same tree.
    pub fn fork_goof(&self, goof_id: &str, new_id: Option<&str>) -> GoofResult<ForkOutcome> {
        let record = self.record(goof_id)?;
        let target_id = match new_id {
            Some(id) => id.to_string(),
            None => self.unique_id(&record.id, "fork")?,
        };
        if target_id == goof_id {
            return Err(GoofError::new("invalid_request", "a fork needs its own id")
                .with_path(goof_id.to_string()));
        }
        let lineage = Lineage {
            kind: "fork".to_string(),
            parent_id: record.authoring.id.clone(),
            parent_version: Some(record.version()),
            parent_digest: Some(record.tree_sha256.clone()),
            created_at_ms: now_ms(),
        };
        let outcome = self
            .inner
            .workspace
            .fork(&record.path, &target_id, lineage)?;
        let authoring = AuthoringManifest::read(&outcome.path)?;
        self.record_pin(
            &outcome.id,
            &authoring.version_or_default(),
            &outcome.tree_sha256,
            Some(&outcome.lineage),
            &outcome.path,
        )?;
        Ok(outcome)
    }

    fn retire_workspace(&self, goof_id: &str) -> GoofResult<()> {
        let key = format!("{}{goof_id}", super::records::INSTALL_PREFIX);
        self.inner
            .records_storage()
            .delete_goof_workspace(goof_id, &key)?;
        Ok(())
    }

    /// Removes a workspace goof and its pin; built-in sources are never touched.
    pub fn delete_goof(&self, goof_id: &str) -> GoofResult<()> {
        let _guard = self.inner.locks.try_acquire(&format!("goof:{goof_id}"))?;
        let dir = self.inner.workspace.goof_dir(goof_id)?;
        if !dir.is_dir() {
            return Err(
                GoofError::new("invalid_request", "built-in goofs cannot be deleted")
                    .with_path(goof_id.to_string()),
            );
        }
        self.inner.workspace.remove_goof(goof_id)?;
        self.retire_workspace(goof_id)
    }

    pub(crate) fn lock_goof(&self, goof_id: &str) -> GoofResult<super::locks::LockGuard> {
        self.inner.locks.try_acquire(&format!("goof:{goof_id}"))
    }

    /// Makes a curated goof editable by copying it into the workspace on its first edit.
    pub fn prepare_edit(&self, goof_id: &str) -> GoofResult<GoofRecord> {
        self.prepare_edit_locked(goof_id).map(|(record, _)| record)
    }

    pub(crate) fn prepare_edit_locked(
        &self,
        goof_id: &str,
    ) -> GoofResult<(GoofRecord, super::locks::LockGuard)> {
        let guard = self.lock_goof(goof_id)?;
        let dir = self.inner.workspace.goof_dir(goof_id)?;
        if !dir.try_exists()? {
            self.inner
                .workspace
                .builtin_goof_dir(goof_id)
                .ok_or_else(|| GoofError::new("not_found", "goof is missing").with_path(goof_id))?;
            if self.inner.records.install_state(goof_id)?.is_some() {
                self.retire_workspace(goof_id)?;
            }
            let outcome = self
                .inner
                .workspace
                .import_builtin(goof_id, None, "curated")?;
            let authoring = AuthoringManifest::read(&outcome.path)?;
            self.record_pin(
                &outcome.id,
                &authoring.version_or_default(),
                &outcome.tree_sha256,
                Some(&outcome.lineage),
                &outcome.path,
            )?;
        }
        Ok((GoofRecord::load(&dir, GoofOrigin::Workspace)?, guard))
    }

    /// Exports a goof as a deterministic `.goof` archive.
    pub fn export(&self, goof_id: &str, out: Option<&Path>) -> GoofResult<ExportResult> {
        let record = self.record(goof_id)?;
        let candidate = self.check_scratch(&record, false, 0)?;
        let result = (|| -> GoofResult<ExportResult> {
            let report = &candidate.report;
            let contract = report.state_contract.clone().ok_or_else(|| {
                GoofError::new("export_blocked", "the goof has no valid state contract")
                    .with_path(record.id.clone())
            })?;
            let initial = report.initial_state.clone().unwrap_or(Value::Null);
            let used_surface = report
                .used_surface
                .clone()
                .ok_or_else(|| GoofError::new("export_blocked", "the goof has no used surface"))?;
            if candidate.status != CandidateStatus::Ready {
                return Err(
                    GoofError::new("export_blocked", "the goof does not pass its checks")
                        .with_path(record.id.clone()),
                );
            }
            package::export(ExportInput {
                record: &record,
                state_contract: &contract,
                initial_state: &initial,
                controls_contract: report.controls_contract.as_ref(),
                scenarios: report.scenarios.clone(),
                used_surface,
                extension_dependencies: report.extension_dependencies.clone(),
                provenance: package::export_provenance(&record),
            })
        })();
        let _ = fsutil::remove_tree(&candidate.root);
        let result = result?;
        if let Some(path) = out {
            fsutil::write_atomic(path, &result.bytes)?;
        }
        Ok(result)
    }

    /// Stages an untrusted package: bounded unpack, digest check, confined checks and tests.
    pub fn import(&self, bytes: &[u8], signature: SignatureStatus) -> GoofResult<ImportSession> {
        let package = package::unpack(bytes, &ImportLimits::default())?;
        let id = uuid::Uuid::new_v4().to_string();
        let root = self.inner.imports.join(&id);
        let source = root.join("source");
        package::write_unpacked(&package, &source)?;
        let mut candidate = self
            .inner
            .candidates
            .scratch(&package.manifest.id, CandidateKind::Import)?;
        let scratch_root = candidate.root.clone();
        candidate.id = id.clone();
        candidate.root = root.clone();
        candidate.source = source.clone();
        candidate.artifacts = root.join("artifacts");
        candidate.scratch = root.join("scratch");
        let _ = fsutil::remove_tree(&scratch_root);
        fsutil::ensure_dir(&candidate.artifacts)?;
        fsutil::ensure_dir(&candidate.scratch)?;
        let candidate = self.run_checks(candidate, StageOptions::default())?;
        let mut warnings = Vec::new();
        if signature != SignatureStatus::Curated {
            warnings.push("the package is not a signed curated artifact".to_string());
        }
        for dependency in &package.manifest.extension_dependencies {
            warnings.push(format!(
                "extension {}@{} is declared only and is not installed",
                dependency.id, dependency.version
            ));
        }
        if candidate.report.test_host == "unavailable" {
            warnings.push("no test host is wired; the scenarios were not run".to_string());
        }
        for error in &candidate.report.checks.errors {
            warnings.push(error.clone());
        }
        let preview = build_preview(
            &package,
            package_tests(&candidate.report),
            signature,
            warnings,
            candidate.report.checks.panel.as_ref(),
        )?;
        let ok = candidate.status == CandidateStatus::Ready;
        let session = ImportSession {
            id,
            package_digest: package.package_digest,
            archive_sha256: package.archive_sha256,
            source_dir: source,
            manifest: package.manifest,
            preview,
            report: candidate.report,
            status: if ok {
                ImportStatus::Staged
            } else {
                ImportStatus::Failed
            },
            ok,
            signature,
            created_at: now_ms(),
            installed_id: None,
        };
        self.inner.records.save_session(&session)?;
        Ok(session)
    }

    fn require_consents(
        &self,
        required: &[PermissionGrant],
        granted: &[PermissionGrant],
    ) -> GoofResult<()> {
        let missing = missing_consents(required, granted);
        if missing.is_empty() {
            return Ok(());
        }
        let names: Vec<String> = missing
            .iter()
            .map(|grant| {
                format!(
                    "{}:{}",
                    serde_json::to_value(grant.action)
                        .ok()
                        .and_then(|value| value.as_str().map(str::to_string))
                        .unwrap_or_default(),
                    grant.resource
                )
            })
            .collect();
        Err(GoofError::new(
            "consent_required",
            "every permission needs an explicit consent",
        )
        .with_path(names.join(", ")))
    }

    fn unique_id(&self, base: &str, suffix: &str) -> GoofResult<String> {
        let sanitized_suffix: String = suffix
            .chars()
            .map(|ch| {
                if ch.is_ascii_alphanumeric() {
                    ch.to_ascii_lowercase()
                } else {
                    '-'
                }
            })
            .collect();
        let suffix = sanitized_suffix.trim_matches('-');
        let suffix = if suffix.is_empty() { "copy" } else { suffix };
        let base: String = base.chars().take(64).collect();
        let base = base.trim_matches('-');
        let base = if base.is_empty() { "goof" } else { base };
        for counter in 1..1000u32 {
            let tail = if counter == 1 {
                format!("-{suffix}")
            } else {
                format!("-{suffix}-{counter}")
            };
            let room = 64usize.saturating_sub(tail.len());
            let head_str: String = base.chars().take(room).collect();
            let head = head_str.trim_matches('-');
            let head = if head.is_empty() { "goof" } else { head };
            let candidate = format!("{head}{tail}");
            if is_goof_id(&candidate) && !self.inner.workspace.goof_dir(&candidate)?.exists() {
                return Ok(candidate);
            }
        }
        Err(GoofError::new("conflict", "no free id for the second copy")
            .with_path(base.to_string()))
    }

    fn archive_goof(&self, goof_id: &str) -> GoofResult<PathBuf> {
        let record = self.record(goof_id)?;
        let dir = record.path;
        let (tree, _) = fsutil::tree_sha256_of(&dir, tree_skip())?;
        let backup = self.inner.backups.join("goofs").join(goof_id).join(format!(
            "{}-{}",
            now_ms(),
            &tree[..12.min(tree.len())]
        ));
        fsutil::copy_tree(&dir, &backup, Skip::TREE)?;
        let storage = self.inner.records_storage();
        for instance in storage.instances()? {
            if instance.goof_id != goof_id {
                continue;
            }
            if let Some((state, _, _)) = storage.durable_state(&instance.id)? {
                self.inner.records.backup_state(&instance.id, &state)?;
            }
        }
        Ok(backup)
    }

    fn record_pin(
        &self,
        goof_id: &str,
        version: &str,
        digest: &str,
        lineage: Option<&Lineage>,
        path: &Path,
    ) -> GoofResult<()> {
        self.inner
            .records_storage()
            .write_profile(|tx| Self::write_pin(tx, goof_id, version, digest, lineage, path))?;
        Ok(())
    }

    fn write_pin(
        tx: &ProfileWriter<'_>,
        goof_id: &str,
        version: &str,
        digest: &str,
        lineage: Option<&Lineage>,
        path: &Path,
    ) -> StorageResult<()> {
        tx.upsert_goof_workspace(&GoofWorkspaceRecord {
            goof_id: goof_id.to_string(),
            version: version.to_string(),
            digest: digest.to_string(),
            lineage: lineage.map(|lineage| {
                format!(
                    "{}:{}@{}",
                    lineage.kind,
                    lineage.parent_id,
                    lineage
                        .parent_version
                        .clone()
                        .unwrap_or_else(|| "0.0.0".to_string())
                )
            }),
            path: path.to_string_lossy().to_string(),
            updated_at: now_ms(),
        })?;
        Ok(())
    }

    fn write_scenarios(
        tx: &ProfileWriter<'_>,
        goof_id: &str,
        report: &CandidateReport,
    ) -> StorageResult<()> {
        for scenario in &report.scenarios {
            tx.upsert_scenario(&ScenarioRecord {
                id: format!("{goof_id}:{}", scenario.id),
                goof_id: goof_id.to_string(),
                name: scenario
                    .title
                    .clone()
                    .unwrap_or_else(|| scenario.id.clone()),
                definition_json: serde_json::to_string(scenario)?,
                updated_at: now_ms(),
            })?;
        }
        Ok(())
    }

    fn record_consents(
        &self,
        goof_id: &str,
        digest: &str,
        granted: &[PermissionGrant],
    ) -> GoofResult<()> {
        self.inner
            .records_storage()
            .write_profile(|tx| Self::write_consents(tx, goof_id, digest, granted))?;
        Ok(())
    }

    fn write_consents(
        tx: &ProfileWriter<'_>,
        goof_id: &str,
        digest: &str,
        granted: &[PermissionGrant],
    ) -> StorageResult<()> {
        for grant in granted {
            tx.record_consent(&ConsentRecord {
                id: uuid::Uuid::new_v4().to_string(),
                subject_type: "goof".to_string(),
                subject_id: goof_id.to_string(),
                digest: digest.to_string(),
                action: serde_json::to_value(grant.action)
                    .ok()
                    .and_then(|value| value.as_str().map(str::to_string))
                    .unwrap_or_default(),
                resource: grant.resource.clone(),
                effect: "allow".to_string(),
                granted_at: now_ms(),
            })?;
        }
        Ok(())
    }

    /// Applies the user's decision to a staged import.
    pub fn decide_import(&self, request: ImportDecisionRequest) -> GoofResult<ImportOutcome> {
        let mut session = self
            .inner
            .records
            .session(&request.session_id)?
            .ok_or_else(|| {
                GoofError::new("not_found", "import session is missing")
                    .with_path(request.session_id.clone())
            })?;
        if session.status != ImportStatus::Staged {
            return Err(
                GoofError::new("import_not_staged", "the import was already decided")
                    .with_path(session.id),
            );
        }
        if matches!(request.decision, GoofImportDecision::Decline) {
            let _ = fsutil::remove_tree(&self.inner.imports.join(&session.id));
            session.status = ImportStatus::Declined;
            self.inner.records.save_session(&session)?;
            return Ok(ImportOutcome {
                session_id: session.id,
                status: session.status,
                goof_id: String::new(),
                path: PathBuf::new(),
                tree_sha256: String::new(),
                enabled: false,
                consent: GoofConsentCheck {
                    needs_consent: false,
                    changes: Vec::new(),
                },
                backup: None,
            });
        }
        let manifest_id = session.manifest.id.clone();
        let existing = self.goof_exists(&manifest_id);
        let required = self.required_permissions(
            &session.manifest.permissions,
            session.report.checks.panel.as_ref(),
        );
        let mut enabled = false;
        let chosen_id = |service: &Self| -> GoofResult<String> {
            match &request.new_id {
                Some(new_id) => {
                    if !is_goof_id(new_id) {
                        return Err(GoofError::new(
                            "invalid_id",
                            "goof id must match ^[a-z0-9][a-z0-9-]{0,63}$",
                        )
                        .with_path(new_id.clone()));
                    }
                    if service.inner.workspace.goof_dir(new_id)?.exists() {
                        return Err(GoofError::new(
                            "conflict",
                            "the workspace already holds this goof",
                        )
                        .with_path(new_id.clone()));
                    }
                    Ok(new_id.clone())
                }
                None => {
                    if existing {
                        return Err(GoofError::new(
                            "conflict",
                            "the workspace already holds this goof",
                        )
                        .with_path(manifest_id.clone()));
                    }
                    Ok(manifest_id.clone())
                }
            }
        };
        let target_id = match request.decision {
            GoofImportDecision::InstallDisabled => chosen_id(self)?,
            GoofImportDecision::InstallEnabled => {
                let id = chosen_id(self)?;
                self.require_consents(&required, &request.consents)?;
                enabled = true;
                id
            }
            GoofImportDecision::ReplaceArchive => {
                if !existing {
                    return Err(GoofError::new("not_found", "there is nothing to replace")
                        .with_path(manifest_id));
                }
                let current = self.record(&manifest_id)?;
                if session.signature == SignatureStatus::Curated
                    && current
                        .lineage
                        .as_ref()
                        .is_some_and(|lineage| lineage.kind == "fork")
                {
                    return Err(GoofError::new(
                        "fork_protected",
                        "a curated update never overwrites a fork",
                    )
                    .with_path(manifest_id));
                }
                let previous = self.inner.records.install_state(&manifest_id)?;
                let consent = needs_consent(
                    previous.as_ref(),
                    &session.package_digest,
                    &session.report.tree_sha256,
                    &required,
                );
                if consent.needs_consent {
                    self.require_consents(&required, &request.consents)?;
                }
                enabled = true;
                manifest_id.clone()
            }
            GoofImportDecision::Decline => unreachable!("the decline decision returns early"),
            GoofImportDecision::KeepBoth | GoofImportDecision::Fork => {
                let suffix =
                    session.package_digest[..8.min(session.package_digest.len())].to_string();
                match &request.new_id {
                    Some(new_id) => {
                        if !is_goof_id(new_id) {
                            return Err(GoofError::new(
                                "invalid_id",
                                "goof id must match ^[a-z0-9][a-z0-9-]{0,63}$",
                            )
                            .with_path(new_id.clone()));
                        }
                        if self.inner.workspace.goof_dir(new_id)?.exists() {
                            return Err(GoofError::new(
                                "conflict",
                                "the workspace already holds this goof",
                            )
                            .with_path(new_id.clone()));
                        }
                        new_id.clone()
                    }
                    None => self.unique_id(&manifest_id, &suffix)?,
                }
            }
        };
        let _guard = self.inner.locks.try_acquire(&format!("goof:{target_id}"))?;
        let target = self.inner.workspace.goof_dir(&target_id)?;
        let goofs_dir = self.inner.workspace.layout().goofs.clone();
        let token = uuid::Uuid::new_v4().to_string();
        let staging = goofs_dir.join(format!(".{target_id}.{token}.new"));
        let retired = goofs_dir.join(format!(".{target_id}.{token}.old"));
        let prepared = (|| -> GoofResult<(Lineage, String, AuthoringManifest)> {
            fsutil::copy_tree(
                &session.source_dir,
                &staging,
                Skip::new(&[".git", "node_modules"], &[GENERATED_FILE, LINEAGE_FILE]),
            )?;
            let staged_authoring = AuthoringManifest::read(&session.source_dir)?;
            if target_id != manifest_id {
                AuthoringManifest::set_id(&staging, &target_id)?;
            }
            let lineage = Lineage {
                kind: if request.decision == GoofImportDecision::Fork {
                    "fork".to_string()
                } else {
                    "imported".to_string()
                },
                parent_id: manifest_id.clone(),
                parent_version: Some(staged_authoring.version_or_default()),
                parent_digest: Some(session.package_digest.clone()),
                created_at_ms: now_ms(),
            };
            write_lineage(&staging, &lineage)?;
            let authoring = AuthoringManifest::read(&staging)?;
            let (tree, _) = fsutil::tree_sha256_of(&staging, tree_skip())?;
            let generated = build_generated(
                &authoring,
                ManifestInputs {
                    tree_sha256: tree.clone(),
                    state_contract: session.report.state_contract.clone(),
                    controls_contract: None,
                    panel_tree_sha256: session
                        .report
                        .checks
                        .panel
                        .as_ref()
                        .map(|panel| panel.tree_fingerprint.clone()),
                    view_bundle_sha256: session
                        .report
                        .checks
                        .view_bundle
                        .as_ref()
                        .map(|bundle| bundle.digest.clone()),
                    used_surface: session.report.used_surface.clone().ok_or_else(|| {
                        GoofError::new(
                            "candidate_incomplete",
                            "the staged package has no used surface",
                        )
                    })?,
                    scenarios: session.report.scenarios.clone(),
                    provenance: provenance_for(Some(&lineage), false),
                    extension_dependencies: session.manifest.extension_dependencies.clone(),
                },
            )?;
            fsutil::write_atomic(
                &staging.join(GENERATED_FILE),
                &serde_json::to_vec_pretty(&generated)?,
            )?;
            Ok((lineage, tree, authoring))
        })();
        let (lineage, tree, authoring) = match prepared {
            Ok(prepared) => prepared,
            Err(error) => {
                let _ = fsutil::remove_tree(&staging);
                return Err(error);
            }
        };
        let backup = if request.decision == GoofImportDecision::ReplaceArchive {
            match self.archive_goof(&target_id) {
                Ok(path) => Some(path),
                Err(error) => {
                    let _ = fsutil::remove_tree(&staging);
                    return Err(error);
                }
            }
        } else {
            None
        };
        if target.exists() {
            let _ = fsutil::remove_tree(&retired);
            if let Err(error) = std::fs::rename(&target, &retired) {
                let _ = fsutil::remove_tree(&staging);
                return Err(GoofError::new(
                    "io_error",
                    format!("retiring the old goof: {error}"),
                ));
            }
            if let Err(error) = std::fs::rename(&staging, &target) {
                let _ = std::fs::rename(&retired, &target);
                let _ = fsutil::remove_tree(&staging);
                return Err(GoofError::new(
                    "io_error",
                    format!("installing the imported goof: {error}"),
                ));
            }
            let _ = fsutil::remove_tree(&retired);
        } else if let Err(error) = std::fs::rename(&staging, &target) {
            let _ = fsutil::remove_tree(&staging);
            return Err(GoofError::new(
                "io_error",
                format!("installing the imported goof: {error}"),
            ));
        }
        panel::install_panel_file(&target, session.report.checks.panel.as_ref())?;
        self.sync_goof_panel(&target_id, session.report.checks.panel.as_ref(), enabled)?;
        self.record_pin(
            &target_id,
            &authoring.version_or_default(),
            &tree,
            Some(&lineage),
            &target,
        )?;
        self.inner
            .records_storage()
            .write_profile(|tx| Self::write_scenarios(tx, &target_id, &session.report))?;
        if let (Some(contract), Some(initial)) = (
            session.report.state_contract.clone(),
            session.report.initial_state.clone(),
        ) {
            record_accepted_contract(
                self.inner.records_storage(),
                &target_id,
                &AcceptedContract {
                    contract,
                    initial_state: initial,
                    tree_sha256: tree.clone(),
                    accepted_at: now_ms(),
                },
            )?;
        }
        // The consent is compared with the state before this decision: changed bytes are
        // reported, and an install without consents stays disabled.
        let previous_state = self.inner.records.install_state(&target_id)?;
        let mut consent = needs_consent(
            previous_state.as_ref(),
            &session.package_digest,
            &tree,
            &required,
        );
        consent.needs_consent = !enabled;
        let capabilities = if enabled {
            let from_request = accepted_consents(&required, &request.consents);
            if from_request.len() == required.len() {
                from_request
            } else if let Some(previous) = previous_state.as_ref() {
                accepted_consents(&required, &previous.capabilities)
            } else {
                from_request
            }
        } else {
            Vec::new()
        };
        self.inner.records.set_install_state(&InstallState {
            goof_id: target_id.clone(),
            package_digest: session.package_digest.clone(),
            tree_sha256: tree.clone(),
            enabled,
            required_capabilities: required.clone(),
            capabilities: capabilities.clone(),
            signature: session.signature,
            accepted_at: enabled.then(now_ms),
        })?;
        if enabled {
            self.record_consents(&target_id, &session.package_digest, &capabilities)?;
        }
        session.status = match request.decision {
            GoofImportDecision::ReplaceArchive => ImportStatus::Replaced,
            GoofImportDecision::InstallEnabled => ImportStatus::InstalledEnabled,
            GoofImportDecision::Decline => ImportStatus::Declined,
            _ => ImportStatus::InstalledDisabled,
        };
        session.installed_id = Some(target_id.clone());
        self.inner.records.save_session(&session)?;
        Ok(ImportOutcome {
            session_id: session.id,
            status: session.status,
            goof_id: target_id,
            path: target,
            tree_sha256: tree,
            enabled,
            consent,
            backup,
        })
    }

    /// Enables a disabled install once the user consents to its permissions.
    pub fn consent_install(
        &self,
        goof_id: &str,
        package_digest: &str,
        consents: &[PermissionGrant],
    ) -> GoofResult<InstallState> {
        let record = self.record(goof_id)?;
        let mut state = self.inner.records.install_state(goof_id)?.ok_or_else(|| {
            GoofError::new("not_found", "the goof was not installed from a package")
                .with_path(goof_id)
        })?;
        if state.package_digest != package_digest || state.tree_sha256 != record.tree_sha256 {
            return Err(GoofError::new(
                "consent_mismatch",
                "the goof changed since it was offered; review the new bytes",
            )
            .with_path(goof_id));
        }
        let panel = if record.authoring.files().panel.is_some() {
            self.compile_goof_panel(&record).ok()
        } else {
            None
        };
        let mut required = self.required_permissions(&record.authoring.permissions, panel.as_ref());
        if required.is_empty() && !state.required_capabilities.is_empty() {
            required = state.required_capabilities.clone();
        }
        self.require_consents(&required, consents)?;
        let accepted = accepted_consents(&required, consents);
        state.required_capabilities = required;
        state.enabled = true;
        state.capabilities = accepted.clone();
        state.accepted_at = Some(now_ms());
        self.inner.records.set_install_state(&state)?;
        self.record_consents(goof_id, package_digest, &accepted)?;
        if !record.read_only {
            panel::install_panel_file(&record.path, panel.as_ref())?;
        }
        self.sync_goof_panel(goof_id, panel.as_ref(), true)?;
        Ok(state)
    }

    /// Manual review excludes Studio builds, whose generic checks can pass before verification.
    pub fn candidates(&self, goof_id: Option<&str>) -> GoofResult<Vec<Candidate>> {
        self.inner.candidates.list(goof_id)
    }

    /// Reads one staged candidate.
    pub fn candidate(&self, candidate_id: &str) -> GoofResult<Candidate> {
        self.inner.candidates.load(candidate_id)?.ok_or_else(|| {
            GoofError::new("not_found", "candidate is missing").with_path(candidate_id)
        })
    }

    /// Allocates a workspace-unused goof id derived from a base slug.
    pub fn unique_goof_id(&self, base: &str) -> GoofResult<String> {
        let base = base.trim_matches('-');
        let base = if base.is_empty() { "goof" } else { base };
        let base: String = base.chars().take(56).collect();
        let taken = |id: &str| -> GoofResult<bool> {
            Ok(self.inner.workspace.goof_dir(id)?.exists()
                || self
                    .inner
                    .workspace
                    .builtin_ids()
                    .iter()
                    .any(|item| item == id))
        };
        if !taken(&base)? {
            return Ok(base.to_string());
        }
        for index in 2..10_000u32 {
            let candidate = format!("{base}-{index}");
            if !taken(&candidate)? {
                return Ok(candidate);
            }
        }
        Err(GoofError::new("conflict", "no free goof id is left"))
    }

    /// Creates a staged draft candidate from a file map.
    pub fn create_candidate_from_files(
        &self,
        goof_id: &str,
        files: &std::collections::BTreeMap<String, String>,
    ) -> GoofResult<Candidate> {
        let candidate = self
            .inner
            .candidates
            .create(goof_id, CandidateKind::Draft)?;
        apply_files(&candidate, files, &ApplyOptions::default())?;
        self.inner.candidates.save(&candidate)?;
        Ok(candidate)
    }

    /// Copies a workspace goof into a staged revision candidate.
    pub fn create_revision_candidate(&self, goof_id: &str) -> GoofResult<Candidate> {
        let _guard = self.inner.locks.try_acquire(&format!("goof:{goof_id}"))?;
        let dir = self.inner.workspace.goof_dir(goof_id)?;
        if !dir.is_dir() {
            return Err(GoofError::new("not_found", "workspace goof is missing").with_path(goof_id));
        }
        let record = GoofRecord::load(&dir, GoofOrigin::Workspace)?;
        let mut candidate = self
            .inner
            .candidates
            .create(goof_id, CandidateKind::Regeneration)?;
        candidate.base_tree_sha256 = Some(record.tree_sha256.clone());
        candidate.base_version = Some(record.version());
        candidate.base_permissions = record.authoring.permissions;
        fsutil::copy_tree(&record.path, &candidate.source, tree_skip())?;
        if let Some(lineage) = read_lineage(&record.path) {
            write_lineage(&candidate.source, &lineage)?;
        }
        self.inner.candidates.save(&candidate)?;
        Ok(candidate)
    }

    /// Reads the controls contract of a workspace goof with the static sidecar validator.
    pub fn revision_controls(&self, goof_id: &str) -> GoofResult<serde_json::Value> {
        let dir = self.inner.workspace.goof_dir(goof_id)?;
        if !dir.is_dir() {
            return Err(GoofError::new("not_found", "workspace goof is missing").with_path(goof_id));
        }
        let record = GoofRecord::load(&dir, GoofOrigin::Workspace)?;
        self.controls_for_record(&record)
    }

    pub(crate) fn controls_for_record(&self, record: &GoofRecord) -> GoofResult<Value> {
        let candidate = self
            .inner
            .candidates
            .scratch(&record.id, CandidateKind::Validate)?;
        let root = candidate.root.clone();
        if let Err(error) = fsutil::copy_tree(&record.path, &candidate.source, tree_skip()) {
            let _ = fsutil::remove_tree(&root);
            return Err(error);
        }
        let launcher = self.inner.pipeline.launcher.clone();
        let source = candidate.source.clone();
        let scratch = candidate.scratch.clone();
        let value = block_on(async move {
            let mut job =
                SidecarJob::spawn(&launcher, &scratch, Arc::new(AtomicBool::new(false))).await?;
            let mut progress = |_: &str, _: &str, _: u8| {};
            let result = job.validate_goof(&source, &mut progress).await;
            job.shutdown().await;
            result
        });
        let _ = fsutil::remove_tree(&root);
        let validated = value?;
        Ok(validated
            .get("controlsContract")
            .filter(|controls| !controls.is_null())
            .cloned()
            .unwrap_or_else(|| json!({ "controls": [] })))
    }

    /// Overwrites one file in the staged source of a candidate.
    pub fn write_candidate_file(
        &self,
        candidate_id: &str,
        relative: &str,
        content: &str,
    ) -> GoofResult<()> {
        let candidate = self.candidate(candidate_id)?;
        let relative = fsutil::normalize_relative(relative)?;
        let target = fsutil::resolve_confined(&candidate.source, &relative)?;
        fsutil::write_atomic(&target, content.as_bytes())?;
        Ok(())
    }

    /// Runs validate, typecheck and lint of a staged candidate without executing its logic.
    pub fn check_candidate_static(&self, candidate_id: &str) -> GoofResult<Vec<String>> {
        let candidate = self.candidate(candidate_id)?;
        let dir = candidate.source.clone();
        let authoring = AuthoringManifest::read(&dir)?;
        let declared = authoring.declared_files();
        let launcher = self.inner.pipeline.launcher.clone();
        let scratch = candidate.scratch.clone();
        let started = std::time::Instant::now();
        let result = block_on(async move {
            let mut job =
                SidecarJob::spawn(&launcher, &scratch, Arc::new(AtomicBool::new(false))).await?;
            let result: GoofResult<Vec<String>> = async {
                let mut errors = Vec::new();
                let mut progress = |_: &str, _: &str, _: u8| {};
                match job.validate_goof(&dir, &mut progress).await {
                    Ok(value) => {
                        let ok = value.get("ok").and_then(Value::as_bool).unwrap_or(false);
                        if !ok {
                            let diagnostics = value
                                .get("diagnostics")
                                .and_then(Value::as_array)
                                .cloned()
                                .unwrap_or_default();
                            for diagnostic in diagnostics {
                                let message = diagnostic
                                    .get("message")
                                    .and_then(Value::as_str)
                                    .unwrap_or("validation failed");
                                errors.push(format!("validate: {message}"));
                            }
                            if errors.is_empty() {
                                errors.push(
                                    "validate: the goof manifest did not validate".to_string(),
                                );
                            }
                        }
                    }
                    Err(error) if Self::is_sidecar_transport_error(&error) => return Err(error),
                    Err(error) => errors.push(error.to_string()),
                }
                match job.typecheck(&dir, &declared, &mut progress).await {
                    Ok(outcome) => {
                        for diagnostic in outcome
                            .diagnostics
                            .iter()
                            .filter(|item| item.severity == "error")
                        {
                            errors.push(format!("typecheck: {}", diagnostic.message));
                        }
                        if !outcome.ok && !has_errors(&outcome.diagnostics) {
                            errors.push("typecheck: the test file did not typecheck".to_string());
                        }
                    }
                    Err(error) if Self::is_sidecar_transport_error(&error) => return Err(error),
                    Err(error) => errors.push(error.to_string()),
                }
                match job.lint(&dir, &declared, &mut progress).await {
                    Ok(outcome) => {
                        for diagnostic in outcome
                            .diagnostics
                            .iter()
                            .filter(|item| item.severity == "error")
                        {
                            errors.push(format!("lint: {}", diagnostic.message));
                        }
                        if !outcome.ok && !has_errors(&outcome.diagnostics) {
                            errors.push("lint: the test file did not lint".to_string());
                        }
                    }
                    Err(error) if Self::is_sidecar_transport_error(&error) => return Err(error),
                    Err(error) => errors.push(error.to_string()),
                }
                Ok(errors)
            }
            .await;
            job.shutdown().await;
            result
        });
        let mut fields = json!({
            "candidateId": candidate_id,
            "durationMs": started.elapsed().as_millis() as u64,
        });
        match &result {
            Ok(errors) => {
                let ok = errors.is_empty();
                fields["outcome"] = json!(if ok { "ok" } else { "invalid" });
                fields["category"] = json!(if ok { "ok" } else { "static_errors" });
                fields["errorCount"] = json!(errors.len());
            }
            Err(error) => {
                fields["outcome"] = json!("error");
                fields["category"] =
                    json!(super::sidecar_job::safe_error_label(error.tag.as_str()));
            }
        }
        crate::diagnostics::record("checker.static", fields);
        result
    }

    fn is_sidecar_transport_error(error: &GoofError) -> bool {
        matches!(
            error.tag.as_str(),
            "sidecar_unavailable" | "sidecar_failed" | "sidecar_timeout" | "cancelled"
        )
    }

    /// Runs the full deterministic candidate checks on a staged candidate and saves the report.
    pub fn run_candidate_checks(
        &self,
        candidate_id: &str,
        options: StageOptions,
    ) -> GoofResult<Candidate> {
        let mut candidate = self.candidate(candidate_id)?;
        let pipeline = self.inner.pipeline.clone();
        let candidate = block_on(async move {
            let mut progress = |_: &str, _: &str, _: u8| {};
            pipeline
                .run_checks(&mut candidate, &options, &mut progress)
                .await?;
            Ok(candidate)
        })?;
        self.inner.candidates.save(&candidate)?;
        Ok(candidate)
    }

    /// Validates one staged candidate source and returns its report.
    pub fn validate_candidate(&self, candidate_id: &str) -> GoofResult<Value> {
        let candidate = self.run_candidate_checks(
            candidate_id,
            StageOptions {
                seed: 1,
                ..StageOptions::default()
            },
        )?;
        Ok(json!({
            "candidateId": candidate.id,
            "goofId": candidate.goof_id,
            "status": candidate.status,
            "report": candidate.report,
        }))
    }

    /// Validates one staged candidate and returns the compact agent-facing result.
    pub fn validate_candidate_summary(&self, candidate_id: &str) -> GoofResult<Value> {
        Ok(compact_validation_report(
            &self.validate_candidate(candidate_id)?,
        ))
    }

    /// Runs the scenario tests of one staged candidate and returns the test results.
    pub fn test_candidate(&self, candidate_id: &str) -> GoofResult<Value> {
        let candidate = self.run_candidate_checks(
            candidate_id,
            StageOptions {
                seed: 1,
                ..StageOptions::default()
            },
        )?;
        Ok(json!({
            "candidateId": candidate.id,
            "goofId": candidate.goof_id,
            "status": candidate.status,
            "testHost": candidate.report.test_host,
            "tests": candidate.report.tests,
        }))
    }

    /// Accepts a staged candidate and repins the goof atomically.
    pub fn accept(&self, candidate_id: &str, options: AcceptOptions) -> GoofResult<AcceptOutcome> {
        if self
            .inner
            .records_storage()
            .creation_candidate_ids()?
            .contains(candidate_id)
        {
            return Err(GoofError::new(
                "creation_managed",
                "Only Studio can install this build after verification.",
            ));
        }
        self.install_candidate(candidate_id, options, None, |_, _| Ok(()))
    }

    pub(crate) fn accept_verified_creation(
        &self,
        candidate_id: &str,
        verified_tree: &str,
        finish: impl FnOnce(&ProfileWriter<'_>, &AcceptOutcome) -> StorageResult<()>,
    ) -> GoofResult<AcceptOutcome> {
        self.install_candidate(
            candidate_id,
            AcceptOptions::default(),
            Some(verified_tree),
            finish,
        )
    }

    fn install_candidate(
        &self,
        candidate_id: &str,
        options: AcceptOptions,
        verified_tree: Option<&str>,
        finish: impl FnOnce(&ProfileWriter<'_>, &AcceptOutcome) -> StorageResult<()>,
    ) -> GoofResult<AcceptOutcome> {
        let mut candidate = self.inner.candidates.load(candidate_id)?.ok_or_else(|| {
            GoofError::new("not_found", "candidate is missing").with_path(candidate_id)
        })?;
        if candidate.status != CandidateStatus::Ready {
            return Err(GoofError::new(
                "candidate_not_ready",
                "the candidate did not pass its checks",
            )
            .with_path(candidate.id));
        }
        if candidate.report.test_diff.is_some() && !options.accept_test_changes {
            return Err(GoofError::new(
                "test_changes_need_acceptance",
                "the candidate proposes a test change that was not accepted",
            )
            .with_path(candidate.id));
        }
        if candidate.report.view_changed && !options.accept_view_change {
            return Err(GoofError::new(
                "view_change_needs_acceptance",
                "the candidate changes the view and the change was not accepted",
            )
            .with_path(candidate.id));
        }
        let preview_ok = candidate.report.preview.as_ref().is_some_and(|capture| {
            capture.ok
                && !capture.states.is_empty()
                && capture.states.iter().all(|state| {
                    state
                        .screenshot
                        .as_deref()
                        .is_some_and(|shot| !shot.is_empty())
                        && state.errors.is_empty()
                })
        });
        if !options.skip_preview && (candidate.report.preview_status != "captured" || !preview_ok) {
            return Err(GoofError::new(
                "preview_required",
                "a clean browser preview must be captured before accepting the candidate",
            )
            .with_path(candidate.id));
        }
        if candidate.report.requires_reset && !options.reset_state {
            return Err(GoofError::new(
                "reset_required",
                "the state contract changed in a way that needs an explicit reset",
            )
            .with_path(candidate.id));
        }
        let _guard = self.lock_goof(&candidate.goof_id)?;
        let mut reset_targets = Vec::new();
        if options.reset_state {
            for instance in self.inner.records_storage().instances()? {
                if instance.goof_id == candidate.goof_id {
                    Self::require_stopped(&instance)?;
                    reset_targets.push(instance);
                }
            }
        }

        let mut accepted_test_changes = false;
        if options.accept_test_changes
            && let Some(diff) = candidate.report.test_diff.clone()
        {
            let original_report = candidate.report.clone();
            let target = fsutil::resolve_confined(&candidate.source, &diff.file)?;
            let approved = fsutil::read_bounded(&target, fsutil::MAX_FILE_BYTES)?;
            let keep = candidate.root.join("approved").join(&diff.file);
            fsutil::write_atomic(&keep, &approved)?;
            let proposed = fsutil::read_bounded(&diff.proposed_path, fsutil::MAX_FILE_BYTES)?;
            fsutil::write_atomic(&target, &proposed)?;
            let options_for_recheck = StageOptions {
                studio_only: false,
                verify_buttons: false,
                base_contract: accepted_contract(self.inner.records_storage(), &candidate.goof_id)?
                    .map(|accepted| accepted.contract),
                approved_test: Some((diff.file.clone(), diff.proposed_digest.clone())),
                seed: 1,
                cancel: None,
            };
            let mut rechecked = self.run_checks(candidate.clone(), options_for_recheck)?;
            if rechecked.status != CandidateStatus::Ready {
                fsutil::write_atomic(&target, &approved)?;
                return Err(GoofError::new(
                    "test_change_failed",
                    "the proposed tests did not pass; the approved tests are kept",
                )
                .with_path(candidate.id));
            }
            rechecked.report.view_preserved = original_report.view_preserved;
            rechecked.report.view_changed = original_report.view_changed;
            rechecked.report.test_diff = None;
            candidate = rechecked;
            accepted_test_changes = true;
        }

        let (tree, _) = fsutil::tree_sha256_of(&candidate.source, tree_skip())?;
        if verified_tree.is_some_and(|verified| verified != tree)
            || (!candidate.report.tree_sha256.is_empty() && candidate.report.tree_sha256 != tree)
        {
            return Err(GoofError::new(
                "candidate_changed",
                "the staged files changed after the checks",
            )
            .with_path(candidate.id));
        }
        let target = self.inner.workspace.goof_dir(&candidate.goof_id)?;
        let existing = target.is_dir();
        let target_matches = match candidate.kind {
            CandidateKind::Draft => !target.try_exists()?,
            CandidateKind::Regeneration if existing => {
                let (current, _) = fsutil::tree_sha256_of(&target, tree_skip())?;
                candidate.base_tree_sha256.as_ref() == Some(&current)
            }
            CandidateKind::Regeneration => false,
            _ => true,
        };
        if !target_matches {
            return Err(GoofError::new(
                "tree_changed",
                "The goof changed while this build was running. Review the current version and try again.",
            ).with_path(candidate.goof_id));
        }
        let contract = candidate
            .report
            .state_contract
            .clone()
            .zip(candidate.report.initial_state.clone())
            .map(|(contract, initial_state)| AcceptedContract {
                contract,
                initial_state,
                tree_sha256: tree.clone(),
                accepted_at: now_ms(),
            });
        let mut resets = Vec::new();
        if options.reset_state {
            let current = contract.as_ref().ok_or_else(|| {
                GoofError::new(
                    "contract_unknown",
                    "The candidate is missing its checked state contract.",
                )
            })?;
            for instance in reset_targets {
                resets.push(self.plan_reset(instance, current, true)?);
            }
        }
        let backup = if existing {
            Some(self.archive_goof(&candidate.goof_id)?)
        } else {
            None
        };
        for plan in &resets {
            if plan.outcome.reset && (!existing || plan.revision.is_none()) {
                self.inner
                    .records
                    .backup_state(&plan.instance.id, &plan.stored)?;
            }
        }
        let lineage = if existing {
            read_lineage(&target)
        } else {
            None
        };
        if let Some(lineage) = &lineage {
            write_lineage(&candidate.source, lineage)?;
        }
        let mut for_manifest = candidate.clone();
        for_manifest.report.tree_sha256 = tree.clone();
        let generated = self.generated_manifest(&for_manifest)?;
        fsutil::write_atomic(
            &candidate.source.join(GENERATED_FILE),
            &serde_json::to_vec_pretty(&generated)?,
        )?;
        let goofs = self.inner.workspace.layout().goofs.clone();
        let staging = goofs.join(format!(".{}.{}.new", candidate.goof_id, candidate.id));
        // A failed restore can leave the user's only copy here across retries.
        let retired = goofs.join(format!(
            ".{}.{}.old",
            candidate.goof_id,
            uuid::Uuid::new_v4()
        ));
        fsutil::remove_tree(&staging)?;
        fsutil::copy_tree(
            &candidate.source,
            &staging,
            Skip::new(&[".git", "node_modules"], &[]),
        )?;
        // Stage every file before retiring the installed copy. A failed database write can still restore it.
        let authoring = AuthoringManifest::read(&staging)?;
        let panel = candidate.report.checks.panel.as_ref();
        panel::install_panel_file(&staging, panel)?;
        let panel_change = self.inner.panels.change(&candidate.goof_id, panel)?;
        let required = self.required_permissions(&authoring.permissions, panel);
        let previous_install = self.inner.records.install_state(&candidate.goof_id)?;
        let (package_digest, signature) = previous_install
            .map(|state| (state.package_digest, state.signature))
            .unwrap_or_else(|| (tree.clone(), SignatureStatus::Unsigned));
        let installation = InstallState {
            goof_id: candidate.goof_id.clone(),
            package_digest,
            tree_sha256: tree.clone(),
            enabled: true,
            required_capabilities: required.clone(),
            capabilities: required,
            signature,
            accepted_at: Some(now_ms()),
        };
        let reset_instances = resets.iter().map(|plan| plan.instance.id.clone()).collect();
        let outcome = AcceptOutcome {
            candidate_id: candidate.id.clone(),
            goof_id: candidate.goof_id.clone(),
            tree_sha256: tree.clone(),
            version: authoring.version_or_default(),
            backup,
            accepted_test_changes,
            view_changed: candidate.report.view_changed,
            state_compatibility: candidate.report.state_compatibility.clone(),
            reset_instances,
        };
        candidate.status = CandidateStatus::Accepted;
        let record = |tx: &ProfileWriter<'_>| -> StorageResult<()> {
            let id = &candidate.goof_id;
            Self::write_pin(
                tx,
                id,
                &authoring.version_or_default(),
                &tree,
                lineage.as_ref(),
                &target,
            )?;
            Self::write_scenarios(tx, id, &candidate.report)?;
            if let Some(current) = &contract {
                tx.set_setting(
                    &format!("{}{id}", super::candidate::CONTRACT_PREFIX),
                    &serde_json::to_string(current)?,
                )?;
            }
            if let Some((key, value)) = &panel_change {
                tx.set_setting(key, value)?;
            }
            tx.set_setting(
                &format!("{}{id}", super::records::INSTALL_PREFIX),
                &serde_json::to_string(&installation)?,
            )?;
            Self::write_consents(
                tx,
                id,
                &installation.package_digest,
                &installation.capabilities,
            )?;
            CandidateStore::write(tx, &candidate)?;
            finish(tx, &outcome)
        };
        // Let the test editor finish a real write in the gap between backup and retirement.
        #[cfg(feature = "test-tooling")]
        if let Some(barrier) = std::env::var_os("GOOFS_TEST_INSTALL_BARRIER") {
            let start = std::time::Instant::now();
            while Path::new(&barrier).exists() {
                if start.elapsed().as_secs() >= 10 {
                    return Err(GoofError::new("timeout", "waiting for the test editor"));
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        }
        if existing {
            std::fs::rename(&target, &retired).map_err(|error| {
                GoofError::new("io_error", format!("retiring the old goof: {error}"))
            })?;
        }
        let install = (|| -> GoofResult<()> {
            if let Some(verified) = verified_tree
                && fsutil::tree_sha256_of(&staging, tree_skip())?.0 != verified
            {
                return Err(GoofError::new(
                    "candidate_changed",
                    "The installation copy differs from the verified goof.",
                ));
            }
            if candidate.kind == CandidateKind::Regeneration {
                let (current, _) = fsutil::tree_sha256_of(&retired, tree_skip())?;
                if candidate.base_tree_sha256.as_ref() != Some(&current) {
                    return Err(GoofError::new(
                        "tree_changed",
                        "The goof changed during installation. Review the current version and try again.",
                    ).with_path(candidate.goof_id.clone()));
                }
            }
            std::fs::rename(&staging, &target).map_err(|error| {
                GoofError::new("io_error", format!("installing the candidate: {error}"))
            })?;
            let saved = match &contract {
                Some(current) if !resets.is_empty() => self.commit_resets(current, &resets, record),
                _ => self
                    .inner
                    .records_storage()
                    .write_profile(record)
                    .map_err(GoofError::from),
            };
            if let Err(error) = saved {
                std::fs::rename(&target, &staging)?;
                return Err(error);
            }
            Ok(())
        })();
        if let Err(error) = install {
            if existing
                && (target.try_exists().unwrap_or(true)
                    || std::fs::rename(&retired, &target).is_err())
            {
                return Err(GoofError::new(
                    "restore_failed",
                    format!(
                        "Installation stopped. Recover your previous goof from {}.",
                        retired.display()
                    ),
                )
                .with_path(retired.display().to_string()));
            }
            let _ = fsutil::remove_tree(&staging);
            return Err(error);
        }
        if existing && let Err(error) = fsutil::remove_tree(&retired) {
            tracing::warn!(%error, "The new goof was installed but its retired files could not be removed");
        }

        Ok(outcome)
    }

    /// Rejects a staged candidate and removes its files.
    pub fn reject(&self, candidate_id: &str) -> GoofResult<()> {
        let mut candidate = self.inner.candidates.load(candidate_id)?.ok_or_else(|| {
            GoofError::new("not_found", "candidate is missing").with_path(candidate_id)
        })?;
        if candidate.status == CandidateStatus::Accepted {
            return Err(
                GoofError::new("conflict", "an accepted candidate cannot be rejected")
                    .with_path(candidate.id),
            );
        }
        candidate.status = CandidateStatus::Rejected;
        self.inner.candidates.save(&candidate)?;
        fsutil::remove_tree(&candidate.root)?;
        Ok(())
    }

    /// Resets the durable state of an instance to the initial state of its contract.
    pub fn reset_state(&self, instance_id: &str, confirm: bool) -> GoofResult<ResetOutcome> {
        let instance = self.reset_target(instance_id)?;
        let _guard = self.lock_goof(&instance.goof_id)?;
        let current = self.reset_contract(&instance.goof_id)?;
        let mut plan = self.plan_reset(instance, &current, confirm)?;
        if !plan.outcome.requires_confirmation {
            Self::require_stopped(&plan.instance)?;
            if plan.outcome.reset {
                plan.outcome.backup_id =
                    Some(self.inner.records.backup_state(instance_id, &plan.stored)?);
            }
            self.commit_resets(&current, std::slice::from_ref(&plan), |_| Ok(()))?;
        }
        Ok(plan.outcome)
    }

    /// Reports what a reset would do without changing state or the contract pin.
    pub fn reset_preview(&self, instance_id: &str) -> GoofResult<ResetOutcome> {
        let instance = self.reset_target(instance_id)?;
        let current = self.reset_contract(&instance.goof_id)?;
        Ok(self.plan_reset(instance, &current, false)?.outcome)
    }

    fn reset_target(&self, instance_id: &str) -> GoofResult<InstanceRecord> {
        self.inner
            .records_storage()
            .instance(instance_id)?
            .ok_or_else(|| {
                GoofError::new("not_found", "instance is missing").with_path(instance_id)
            })
    }

    fn reset_contract(&self, goof_id: &str) -> GoofResult<AcceptedContract> {
        accepted_contract(self.inner.records_storage(), goof_id)?.ok_or_else(|| {
            GoofError::new(
                "contract_unknown",
                "the goof has no accepted state contract",
            )
            .with_path(goof_id)
        })
    }

    fn require_stopped(instance: &InstanceRecord) -> GoofResult<()> {
        // A running row can also belong to a stopped runner with an outstanding final save.
        if instance.status == "running" {
            return Err(GoofError::new(
                "instance_running",
                "Stop every running copy of this goof and finish saving before resetting progress.",
            )
            .with_path(instance.id.clone())
            .retryable());
        }
        Ok(())
    }

    fn plan_reset(
        &self,
        instance: InstanceRecord,
        current: &AcceptedContract,
        confirm: bool,
    ) -> GoofResult<ResetPlan> {
        let base = self.inner.records.instance_contract(&instance.id)?;
        let durable = self.inner.records_storage().durable_state(&instance.id)?;
        let revision = durable.as_ref().map(|(_, _, rev)| *rev);
        let stored = match durable {
            Some((state, _, _)) => state,
            None => serde_json::from_str(&instance.state_json)?,
        };
        let comparison = state::compare(
            &base.as_ref().unwrap_or(current).contract.schema,
            &current.contract.schema,
            &stored,
            &current.initial_state,
        )?;
        let incompatible = !comparison.report.compatible;
        let outcome = ResetOutcome {
            instance_id: instance.id.clone(),
            goof_id: instance.goof_id.clone(),
            reset: incompatible && confirm,
            requires_confirmation: incompatible && !confirm,
            compatibility: comparison.report,
            backup_id: None,
            state: if !incompatible {
                comparison.filled
            } else if confirm {
                current.initial_state.clone()
            } else {
                stored.clone()
            },
        };
        Ok(ResetPlan {
            instance,
            stored,
            revision,
            outcome,
        })
    }

    fn commit_resets(
        &self,
        current: &AcceptedContract,
        plans: &[ResetPlan],
        finish: impl FnOnce(&ProfileWriter<'_>) -> StorageResult<()>,
    ) -> GoofResult<()> {
        let pin = serde_json::to_string(current)?;
        let saved = self.inner.records_storage().write_profile(|tx| {
            // Validate every selected copy first. A revision can change within one millisecond.
            for plan in plans {
                if !tx.still_stopped(&plan.instance, plan.revision)? {
                    return Ok(false);
                }
            }
            for plan in plans {
                let row = &plan.instance;
                let state = &plan.outcome.state;
                if plan.outcome.reset || plan.revision.is_none() || *state != plan.stored {
                    tx.reset_progress(
                        row,
                        &serde_json::to_string(state)?,
                        &fingerprint(state),
                        &current.contract.fingerprint,
                    )?;
                }
                let key = format!("{}{}", super::records::INSTANCE_CONTRACT_PREFIX, row.id);
                tx.set_setting(&key, &pin)?;
            }
            finish(tx)?;
            Ok(true)
        })?;
        if !saved {
            return Err(GoofError::new(
                "instance_changed",
                "The selected instance changed. Reopen it and try again.",
            )
            .retryable());
        }
        Ok(())
    }

    /// Pins an instance to the accepted contract of its goof.
    pub fn pin_instance(&self, instance_id: &str) -> GoofResult<()> {
        let storage = self.inner.records_storage();
        let instance = storage.instance(instance_id)?.ok_or_else(|| {
            GoofError::new("not_found", "instance is missing").with_path(instance_id)
        })?;
        let current = accepted_contract(storage, &instance.goof_id)?.ok_or_else(|| {
            GoofError::new(
                "contract_unknown",
                "the goof has no accepted state contract",
            )
            .with_path(instance.goof_id.clone())
        })?;
        self.inner
            .records
            .set_instance_contract(instance_id, &current)
    }

    /// Decides whether an instance may start; a mismatch pauses it and never calls a model.
    pub fn evaluate_instance(&self, instance_id: &str) -> GoofResult<InstanceReadiness> {
        let storage = self.inner.records_storage();
        let instance = storage.instance(instance_id)?.ok_or_else(|| {
            GoofError::new("not_found", "instance is missing").with_path(instance_id)
        })?;
        let mut reasons = Vec::new();
        let mut status = "ready".to_string();
        let set_status = |next: &str, current: &mut String| {
            if severity(next) > severity(current) {
                *current = next.to_string();
            }
        };
        if let Err(error) = self.runtime_consent(&instance.goof_id) {
            set_status("blocked", &mut status);
            reasons.push(error.tag.clone());
        }
        let loaded = self.record(&instance.goof_id).and_then(|record| {
            if record.origin == GoofOrigin::Builtin && record.generated.is_none() {
                let report = self.validate(&instance.goof_id)?;
                let mut ready = record;
                ready.generated = report.manifest;
                ready.generated_error = report.report.checks.errors.first().cloned();
                Ok(ready)
            } else {
                Ok(record)
            }
        });
        match loaded {
            Err(error) if error.tag == "unsupported_goof_api" => {
                set_status("blocked", &mut status);
                reasons.retain(|reason| reason != &error.tag);
                reasons.push(error.message.into());
            }
            Err(error) => {
                set_status("needs_regeneration", &mut status);
                reasons.push(format!("load_failed: {}", error.tag));
            }
            Ok(record) => match &record.generated {
                None => {
                    if let Some(error) = &record.generated_error {
                        set_status("needs_regeneration", &mut status);
                        reasons.push(format!("load_failed: {error}"));
                    } else if record.unchanged_curated_copy() {
                        // Refresh replaces the source without copying generated artifacts. Start fresh verifies it against the bundle.
                        set_status("needs_regeneration", &mut status);
                        reasons.push("tree_changed".to_string());
                    } else {
                        set_status("blocked", &mut status);
                        reasons.push("unvalidated: the goof has no generated manifest".to_string());
                    }
                }
                Some(generated) => {
                    if record.stale() {
                        set_status("needs_regeneration", &mut status);
                        reasons.push("tree_changed".to_string());
                    }
                    let surface = self.inner.pipeline.surface.surface();
                    let check = fingerprint::check_used_surface(&generated.used_surface, &surface);
                    if !check.ok {
                        set_status("needs_regeneration", &mut status);
                        for binding in &check.missing {
                            reasons.push(format!("surface_missing:{binding}"));
                        }
                        for binding in &check.changed {
                            reasons.push(format!("surface_changed:{binding}"));
                        }
                        if check.malformed {
                            reasons.push("surface_malformed".to_string());
                        }
                    }
                    let dependencies = self
                        .inner
                        .extensions
                        .resolve_dependencies(&generated.extension_dependencies)?;
                    if !dependencies.ok {
                        set_status("needs_regeneration", &mut status);
                        for missing in &dependencies.missing {
                            reasons.push(format!("extension_missing:{missing}"));
                        }
                        for mismatched in &dependencies.mismatched {
                            reasons.push(format!("extension_changed:{mismatched}"));
                        }
                    }
                    if let Some(current) = accepted_contract(storage, &instance.goof_id)? {
                        if let Some(base) = self.inner.records.instance_contract(instance_id)? {
                            // Another instance can rebuild the shared manifest while this saved run still has old controls.
                            if !record.stale()
                                && record.unchanged_curated_copy()
                                && base.tree_sha256 != record.tree_sha256
                            {
                                set_status("needs_reset", &mut status);
                                reasons.push("example_updated".into());
                            }
                            if let Ok(comparison) = state::compare_contracts(
                                &base.contract.schema,
                                &current.contract.schema,
                                &current.initial_state,
                            ) && !comparison.compatible
                            {
                                set_status("needs_reset", &mut status);
                                reasons.extend(
                                    comparison
                                        .reset_reasons
                                        .iter()
                                        .map(|reason| format!("state:{reason}")),
                                );
                            }
                        } else if let Some((stored, _, _)) = storage.durable_state(instance_id)?
                            && let Err(error) =
                                state::validate_value(&current.contract.schema, &stored)
                        {
                            set_status("needs_reset", &mut status);
                            reasons.push(format!(
                                "state:stored_invalid:{}",
                                error
                                    .path
                                    .map(|path| path.to_string())
                                    .unwrap_or_else(|| "$".to_string())
                            ));
                        }
                    }
                }
            },
        }
        // Readiness describes the next start. A live runner still owns its checked build.
        if status == "needs_regeneration"
            && instance.status != "running"
            && instance.status != status
        {
            storage.set_checked_status(&instance, &status)?;
        }
        Ok(InstanceReadiness {
            instance_id: instance_id.to_string(),
            goof_id: instance.goof_id,
            status,
            reasons,
        })
    }

    /// Pauses an instance after a load failure; no model is called.
    pub fn mark_needs_regeneration(&self, instance_id: &str, reason: &str) -> GoofResult<()> {
        let storage = self.inner.records_storage();
        let mut instance = storage.instance(instance_id)?.ok_or_else(|| {
            GoofError::new("not_found", "instance is missing").with_path(instance_id)
        })?;
        instance.status = "needs_regeneration".to_string();
        instance.updated_at = now_ms();
        storage.upsert_instance(&instance)?;
        tracing::warn!(
            instance = instance_id,
            reason,
            "instance paused: needs regeneration"
        );
        Ok(())
    }

    /// The panel file of an extension pack: the declared panel entry or the only component.
    fn pack_panel_file(&self, source: &Path) -> GoofResult<Option<String>> {
        let manifest_path = source.join(super::extensions::EXTENSION_FILE);
        if !manifest_path.is_file() {
            return Ok(None);
        }
        let raw = fsutil::read_bounded(&manifest_path, fsutil::MAX_FILE_BYTES)?;
        let value: Value = serde_json::from_slice(&raw)?;
        if let Some(declared) = value.get("contributions").and_then(Value::as_array) {
            for entry in declared {
                let id = entry.get("id").and_then(Value::as_str).unwrap_or_default();
                if !id.starts_with("panel:") {
                    continue;
                }
                let path = entry
                    .get("path")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                return Ok(Some(fsutil::normalize_relative(path)?));
            }
            return Ok(None);
        }
        let files = fsutil::list_files(source, Skip::TREE)?;
        let panels: Vec<String> = files
            .iter()
            .filter(|file| file.path.ends_with(".tsx"))
            .map(|file| file.path.clone())
            .collect();
        Ok(if panels.len() == 1 {
            Some(panels[0].clone())
        } else {
            None
        })
    }

    /// Compiles the panel of an extension pack with the sidecar.
    fn compile_pack_panel(&self, source: &Path, id: &str) -> GoofResult<Option<PanelTree>> {
        let Some(relative) = self.pack_panel_file(source)? else {
            return Ok(None);
        };
        if relative.ends_with(".json") {
            return Ok(None);
        }
        let stage = self.inner.candidates.scratch(id, CandidateKind::Validate)?;
        fsutil::copy_tree(source, &stage.source, Skip::TREE)?;
        let authoring = json!({
            "id": panel_slug(id),
            "name": id,
            "panel": relative,
        });
        fsutil::write_atomic(
            &stage.source.join(super::manifest::AUTHORING_FILE),
            &serde_json::to_vec_pretty(&authoring)?,
        )?;
        let launcher = self.inner.pipeline.launcher.clone();
        let panel_file = relative;
        let dir = stage.source.clone();
        let scratch = stage.scratch.clone();
        let out = stage.artifacts.join("panel.json");
        let value = block_on(async move {
            let mut job = super::sidecar_job::SidecarJob::spawn(
                &launcher,
                &scratch,
                Arc::new(AtomicBool::new(false)),
            )
            .await?;
            let mut progress = |_: &str, _: &str, _: u8| {};
            let result = job
                .compile_panel(&dir, &panel_file, &out, &mut progress)
                .await;
            job.shutdown().await;
            result
        });
        let _ = fsutil::remove_tree(&stage.root);
        let value = value?;
        let tree = value
            .get("tree")
            .ok_or_else(|| GoofError::new("invalid_panel", "the compiled panel has no tree"))?;
        Ok(Some(panel::parse_panel_tree(tree)?))
    }

    /// Installs a local extension pack; nothing contributes before its consent.
    pub fn extensions_install(&self, source: &Path) -> GoofResult<ExtensionVersion> {
        let validator = self.inner.hooks.panel_script_validator.as_deref();
        let inspected = match super::extensions::inspect(source, None, validator) {
            Ok(inspected) => inspected,
            Err(error) if error.tag == "panel_not_compiled" => {
                let manifest: Value = serde_json::from_slice(&fsutil::read_bounded(
                    &source.join(super::extensions::EXTENSION_FILE),
                    fsutil::MAX_FILE_BYTES,
                )?)?;
                let id = manifest
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("extension")
                    .to_string();
                let tree = self.compile_pack_panel(source, &id)?;
                super::extensions::inspect(source, tree.as_ref(), validator)?
            }
            Err(error) => return Err(error),
        };
        let tree = inspected.panel.as_ref().map(|panel| panel.tree.clone());
        self.inner
            .extensions
            .install(source, tree.as_ref(), validator)
    }

    /// Lists the installed extension versions.
    pub fn extensions_list(&self) -> GoofResult<Vec<ExtensionVersion>> {
        self.inner.extensions.list()
    }

    /// Reloads one extension version after its files were edited.
    pub fn extensions_reload(&self, id: &str, version: &str) -> GoofResult<ExtensionVersion> {
        let validator = self.inner.hooks.panel_script_validator.as_deref();
        let dir = self
            .inner
            .workspace
            .layout()
            .extensions
            .join(id)
            .join(version);
        let tree = if dir.is_dir() {
            self.compile_pack_panel(&dir, id)?
        } else {
            None
        };
        self.inner
            .extensions
            .reload(id, version, tree.as_ref(), validator)
    }

    /// Records a consent decision for one extension version.
    pub fn extensions_consent(
        &self,
        id: &str,
        version: &str,
        tree_sha256: &str,
        granted: bool,
    ) -> GoofResult<ExtensionVersion> {
        let validator = self.inner.hooks.panel_script_validator.as_deref();
        let dir = self
            .inner
            .workspace
            .layout()
            .extensions
            .join(id)
            .join(version);
        let tree = if dir.is_dir() {
            self.compile_pack_panel(&dir, id)?
        } else {
            None
        };
        self.inner.extensions.consent_to(
            id,
            version,
            tree_sha256,
            granted,
            tree.as_ref(),
            validator,
        )
    }

    fn compile_goof_panel(&self, record: &GoofRecord) -> GoofResult<goofs_protocol::PanelManifest> {
        let panel_file = record.authoring.files().panel.ok_or_else(|| {
            GoofError::new("missing_file", "the goof declares no panel")
                .with_path(record.id.clone())
        })?;
        let candidate = self
            .inner
            .candidates
            .scratch(&record.id, CandidateKind::Validate)?;
        fsutil::copy_tree(&record.path, &candidate.source, tree_skip())?;
        let launcher = self.inner.pipeline.launcher.clone();
        let dir = candidate.source.clone();
        let scratch = candidate.scratch.clone();
        let out = candidate.artifacts.join("panel.json");
        let files = record.files.clone();
        let value = block_on(async move {
            if fsutil::list_files(&dir, tree_skip())? != files {
                return Err(GoofError::new("goof_changed", "Reload the changed goof."));
            }
            let mut job = super::sidecar_job::SidecarJob::spawn(
                &launcher,
                &scratch,
                Arc::new(AtomicBool::new(false)),
            )
            .await?;
            let mut progress = |_: &str, _: &str, _: u8| {};
            let result = job
                .compile_panel(&dir, &panel_file, &out, &mut progress)
                .await;
            job.shutdown().await;
            result
        });
        let _ = fsutil::remove_tree(&candidate.root);
        let value = value?;
        let tree = value
            .get("tree")
            .ok_or_else(|| GoofError::new("invalid_panel", "the compiled panel has no tree"))?;
        let tree = panel::parse_panel_tree(tree)?;
        let derived = panel::validate_panel_tree(&tree)?;
        panel::validate_panel_images(&tree, &record.path)?;
        panel::panel_manifest(&record.id, tree, &derived)
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn panel_reload(&self, id: &str) -> Option<panel::PanelBuild> {
        self.inner.panel_reloads.lock().ok()?.get(id).cloned()
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn live_panel(
        &self,
        id: &str,
        build: Option<&panel::PanelBuild>,
    ) -> GoofResult<PanelManifest> {
        let reload = self.panel_reload(id);
        self.inner
            .panels
            .active(id)?
            .filter(|active| build.is_some_and(|b| b.accepts(active, reload.as_ref())))
            .ok_or_else(|| {
                GoofError::new(
                    "panel_inactive",
                    "The panel changed. Check the live controls.",
                )
            })
    }

    /// Compiles the panel of an accepted goof and makes it contribute. A failed compile
    /// never replaces the panel that currently contributes.
    pub fn panel_compile(&self, goof_id: &str) -> GoofResult<PanelOffer> {
        let record = self.record(goof_id)?;
        if !self.panel_allowed(&record) {
            return Err(GoofError::new(
                "consent_required",
                "the goof must be enabled before its panel contributes",
            )
            .with_path(goof_id));
        }
        let manifest = self.compile_goof_panel(&record)?;
        if !record.read_only {
            panel::install_panel_file(&record.path, Some(&manifest))?;
        }
        self.inner.panels.activate(&manifest)?;
        #[cfg(feature = "rune-ui")]
        if let Ok(mut reloads) = self.inner.panel_reloads.lock() {
            reloads.insert(
                goof_id.to_owned(),
                panel::PanelBuild::new(&record, &manifest.tree_fingerprint),
            );
        }
        Ok(PanelOffer {
            status: PanelStatus::Active,
            manifest: manifest.clone(),
            active: Some(manifest),
            needs_consent: false,
            changes: Vec::new(),
        })
    }

    /// Lists the cached curated artifacts.
    pub fn library_list(&self) -> GoofResult<Vec<Value>> {
        self.inner.library.list()
    }

    /// Caches one curated artifact after verifying its digest and signature.
    pub fn library_cache(
        &self,
        id: &str,
        channel: &str,
        version: &str,
        digest: &str,
        body: Vec<u8>,
        signature: Option<&str>,
    ) -> GoofResult<Value> {
        self.inner
            .library
            .cache(id, channel, version, digest, body, signature)
    }

    /// Stages a cached curated artifact through the import pipeline.
    pub fn library_install(&self, id: &str) -> GoofResult<ImportSession> {
        let artifact = self.inner.library.get(id)?.ok_or_else(|| {
            GoofError::new("not_found", "library artifact is not cached").with_path(id)
        })?;
        if artifact.signature != SignatureStatus::Curated {
            return Err(GoofError::new(
                "invalid_signature",
                "the cached artifact fails verification",
            )
            .with_path(id));
        }
        self.import(&artifact.record.body, artifact.signature)
    }

    /// The consent a package needs compared with what was accepted before. A disabled install
    /// always needs the user, even when its bytes did not change.
    pub fn consent_check(&self, goof_id: &str) -> GoofResult<GoofConsentCheck> {
        let record = self.record(goof_id)?;
        Ok(match self.installation(&record)? {
            Some(state) => {
                let required = if state.required_capabilities.is_empty() {
                    required_permissions_from_grants(&record.authoring.permissions)
                } else {
                    state.required_capabilities.clone()
                };
                let mut check = needs_consent(
                    Some(&state),
                    &state.package_digest,
                    &record.tree_sha256,
                    &required,
                );
                if !state.enabled {
                    check.needs_consent = true;
                }
                if !missing_consents(&required, &state.capabilities).is_empty() {
                    check.needs_consent = true;
                    if !check
                        .changes
                        .contains(&goofs_protocol::GoofConsentChange::Capabilities)
                    {
                        check
                            .changes
                            .push(goofs_protocol::GoofConsentChange::Capabilities);
                    }
                }
                check
            }
            None => GoofConsentCheck {
                needs_consent: false,
                changes: Vec::new(),
            },
        })
    }
}

impl Inner {
    fn records_storage(&self) -> &crate::storage::Storage {
        self.records.storage()
    }
}

/// Builds a service for a core with the default hooks.
pub fn service(core: &AppCore) -> GoofResult<GoofService> {
    GoofService::new(core)
}

#[cfg(feature = "test-tooling")]
fn param_str(params: &Option<Value>, key: &str) -> GoofResult<String> {
    params
        .as_ref()
        .and_then(|value| value.get(key))
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| {
            GoofError::new("invalid_request", "a string parameter is missing").with_path(key)
        })
}

#[cfg(feature = "test-tooling")]
fn param_opt_str(params: &Option<Value>, key: &str) -> Option<String> {
    params
        .as_ref()
        .and_then(|value| value.get(key))
        .and_then(Value::as_str)
        .map(str::to_string)
}

#[cfg(feature = "test-tooling")]
fn param_bool(params: &Option<Value>, key: &str) -> bool {
    params
        .as_ref()
        .and_then(|value| value.get(key))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

#[cfg(feature = "test-tooling")]
fn param_value(params: &Option<Value>, key: &str) -> Option<Value> {
    params.as_ref().and_then(|value| value.get(key)).cloned()
}

/// How urgent a readiness status is: the first one that blocks a start wins.
fn severity(status: &str) -> u8 {
    match status {
        "needs_regeneration" => 3,
        "blocked" => 2,
        "needs_reset" => 1,
        _ => 0,
    }
}

/// A slug the harness accepts as a goof id: lowercase letters, digits and dashes.
fn panel_slug(id: &str) -> String {
    let mut slug: String = id
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() {
                ch.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        "panel".to_string()
    } else {
        slug.chars().take(64).collect()
    }
}

#[cfg(feature = "test-tooling")]
fn decode_base64(text: &str) -> GoofResult<Vec<u8>> {
    BASE64.decode(text.trim()).map_err(|error| {
        GoofError::new("invalid_request", error.to_string()).with_path("bytesBase64")
    })
}

/// Registers the goof methods on the test channel.
#[cfg(feature = "test-tooling")]
pub fn register_test_methods(registry: &mut crate::test_rpc::MethodRegistry, service: GoofService) {
    use crate::test_rpc::RpcError;

    fn to_rpc(error: GoofError) -> RpcError {
        RpcError {
            tag: error.tag,
            message: error.message.to_string(),
            path: error.path.map(|path| path.to_string()),
            retryable: error.retryable,
        }
    }

    fn register(
        registry: &mut crate::test_rpc::MethodRegistry,
        service: &GoofService,
        method: &str,
        handler: impl Fn(&GoofService, Option<Value>) -> GoofResult<Value> + Send + Sync + 'static,
    ) {
        let owned = service.clone();
        registry.register(method, move |params| {
            handler(&owned, params).map_err(to_rpc)
        });
    }

    register(registry, &service, "goofs.list", |service, _| {
        service.list()
    });
    register(registry, &service, "goofs.validate", |service, params| {
        let id = param_str(&params, "goofId")?;
        Ok(serde_json::to_value(service.validate(&id)?)?)
    });
    register(
        registry,
        &service,
        "goofs.validateCandidate",
        |service, params| {
            let id = param_str(&params, "candidateId")?;
            service.validate_candidate_summary(&id)
        },
    );
    register(registry, &service, "goofs.fork", |service, params| {
        let id = param_str(&params, "goofId")?;
        let new_id = param_opt_str(&params, "newId");
        let outcome = service.fork_goof(&id, new_id.as_deref())?;
        Ok(json!({
            "id": outcome.id,
            "path": outcome.path.to_string_lossy(),
            "treeSha256": outcome.tree_sha256,
            "lineage": outcome.lineage,
        }))
    });
    register(registry, &service, "goofs.edit", |service, params| {
        let id = param_str(&params, "goofId")?;
        service.prepare_edit(&id).map(|record| record.summary())
    });
    register(registry, &service, "goofs.export", |service, params| {
        let id = param_str(&params, "goofId")?;
        let out = param_opt_str(&params, "outPath").map(PathBuf::from);
        let result = service.export(&id, out.as_deref())?;
        Ok(json!({
            "id": result.id,
            "version": result.version,
            "packageDigest": result.package_digest,
            "archiveSha256": result.archive_sha256,
            "files": result.files,
            "warnings": result.warnings,
            "path": out.as_ref().map(|path| path.to_string_lossy().to_string()),
            "bytesBase64": if out.is_some() { Value::Null } else { Value::String(BASE64.encode(&result.bytes)) },
        }))
    });
    register(registry, &service, "goofs.import", |service, params| {
        let bytes = match param_opt_str(&params, "bytesBase64") {
            Some(encoded) => decode_base64(&encoded)?,
            None => {
                let path = param_str(&params, "path")?;
                fsutil::read_bounded(Path::new(&path), ImportLimits::default().max_archive_bytes)?
            }
        };
        let signature = match param_opt_str(&params, "signature").as_deref() {
            Some("curated") => SignatureStatus::Curated,
            Some("invalid") => SignatureStatus::Invalid,
            _ => SignatureStatus::Unsigned,
        };
        Ok(serde_json::to_value(service.import(&bytes, signature)?)?)
    });
    register(
        registry,
        &service,
        "goofs.importDecide",
        |service, params| {
            let request: ImportDecisionRequest =
                serde_json::from_value(params.clone().unwrap_or(Value::Null))
                    .map_err(|error| GoofError::new("invalid_request", error.to_string()))?;
            Ok(serde_json::to_value(service.decide_import(request)?)?)
        },
    );
    register(registry, &service, "goofs.consent", |service, params| {
        let id = param_str(&params, "goofId")?;
        let digest = param_str(&params, "packageDigest")?;
        let consents: Vec<PermissionGrant> = param_value(&params, "consents")
            .map(serde_json::from_value)
            .transpose()
            .map_err(|error| GoofError::new("invalid_request", error.to_string()))?
            .unwrap_or_default();
        Ok(serde_json::to_value(
            service.consent_install(&id, &digest, &consents)?,
        )?)
    });
    register(registry, &service, "goofs.candidates", |service, params| {
        let goof_id = param_opt_str(&params, "goofId");
        Ok(serde_json::to_value(
            service.candidates(goof_id.as_deref())?,
        )?)
    });
    register(registry, &service, "goofs.rename", |service, params| {
        let goof_id = param_str(&params, "goofId")?;
        let name = param_str(&params, "name")?;
        let record = service.rename_goof(&goof_id, &name)?;
        Ok(record.summary())
    });
    register(registry, &service, "goofs.accept", |service, params| {
        let id = param_str(&params, "candidateId")?;
        let options: AcceptOptions = serde_json::from_value(params.clone().unwrap_or(Value::Null))
            .map_err(|error| GoofError::new("invalid_request", error.to_string()))?;
        Ok(serde_json::to_value(service.accept(&id, options)?)?)
    });
    register(registry, &service, "goofs.reject", |service, params| {
        service.reject(&param_str(&params, "candidateId")?)?;
        Ok(json!({ "rejected": true }))
    });
    register(registry, &service, "goofs.resetState", |service, params| {
        let id = param_str(&params, "instanceId")?;
        Ok(serde_json::to_value(
            service.reset_state(&id, param_bool(&params, "confirm"))?,
        )?)
    });
    register(registry, &service, "goofs.readiness", |service, params| {
        Ok(serde_json::to_value(
            service.evaluate_instance(&param_str(&params, "instanceId")?)?,
        )?)
    });
    register(
        registry,
        &service,
        "extensions.install",
        |service, params| {
            let path = param_str(&params, "path")?;
            Ok(serde_json::to_value(
                service.extensions_install(Path::new(&path))?,
            )?)
        },
    );
    register(registry, &service, "extensions.list", |service, _| {
        Ok(serde_json::to_value(service.extensions_list()?)?)
    });
    register(
        registry,
        &service,
        "extensions.reload",
        |service, params| {
            let id = param_str(&params, "id")?;
            let version = param_str(&params, "version")?;
            Ok(serde_json::to_value(
                service.extensions_reload(&id, &version)?,
            )?)
        },
    );
    register(
        registry,
        &service,
        "extensions.consent",
        |service, params| {
            let id = param_str(&params, "id")?;
            let version = param_str(&params, "version")?;
            let tree = param_str(&params, "treeSha256")?;
            Ok(serde_json::to_value(service.extensions_consent(
                &id,
                &version,
                &tree,
                param_bool(&params, "granted"),
            )?)?)
        },
    );
    register(registry, &service, "panel.compile", |service, params| {
        Ok(serde_json::to_value(
            service.panel_compile(&param_str(&params, "goofId")?)?,
        )?)
    });
    register(registry, &service, "panel.dispatch", |service, params| {
        let panel_id = param_str(&params, "panelId").or_else(|_| param_str(&params, "goofId"))?;
        let action_id = param_str(&params, "actionId")?;
        panel::dispatch_panel_action(
            service.inner.records_storage(),
            &panel_id,
            &action_id,
            param_value(&params, "payload"),
        )?;
        Ok(json!({ "queued": true, "panelId": panel_id, "actionId": action_id }))
    });
    register(registry, &service, "library.list", |service, _| {
        Ok(serde_json::to_value(service.library_list()?)?)
    });
    register(registry, &service, "library.cache", |service, params| {
        let id = param_str(&params, "id")?;
        let channel = param_opt_str(&params, "channel").unwrap_or_else(|| "stable".to_string());
        let version = param_str(&params, "version")?;
        let digest = param_str(&params, "digest")?;
        let body = decode_base64(&param_str(&params, "bodyBase64")?)?;
        let signature = param_opt_str(&params, "signature");
        service.library_cache(&id, &channel, &version, &digest, body, signature.as_deref())
    });
    register(registry, &service, "library.install", |service, params| {
        Ok(serde_json::to_value(
            service.library_install(&param_str(&params, "id")?)?,
        )?)
    });
}
