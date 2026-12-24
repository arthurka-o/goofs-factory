//! Staged candidates: a draft, a regeneration or an import that has not been accepted yet. A
//! candidate lives in the profile, never in the workspace.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use goofs_protocol::{
    ControlsContract, GoofScenario, PanelManifest, StateCompatibility, StateContract,
    UsedSurfaceFingerprint,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contract::fingerprint_bytes;
use crate::storage::{Storage, now_ms};

use super::error::{GoofError, GoofResult};
use super::extensions::ExtensionStore;
use super::fingerprint::{self, HostSurfaceSource, SurfaceCheck};
use super::fsutil::{self, Skip};
use super::hooks::{
    GoofTestHost, PreviewCapture, PreviewCaptureRequest, PreviewForkRequest, PreviewState,
    ScenarioResult, ScenarioRunRequest, ScenarioSpec,
};
use super::literal;
use super::manifest::{AuthoringManifest, extract_scenarios, tree_skip};
use super::package::{INITIAL_STATE_FILE, STATE_SCHEMA_FILE};
use super::panel;
use super::sidecar_job::{
    BundleArtifact, CheckOutcome, Diagnostic, SidecarJob, SidecarLauncher, diagnostics_of,
    has_errors,
};
use super::state;

/// Settings prefix of one persisted candidate.
pub const CANDIDATE_PREFIX: &str = "goof.candidate.";
/// Settings prefix of the candidate index of one goof.
pub const CANDIDATE_INDEX_PREFIX: &str = "goof.candidates.";
/// Settings key of the accepted state contract of one goof.
pub const CONTRACT_PREFIX: &str = "goof.contract.";

/// Why a candidate was staged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateKind {
    Draft,
    Regeneration,
    Import,
    Validate,
}

/// Where a candidate stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CandidateStatus {
    Staging,
    Ready,
    Failed,
    Accepted,
    Rejected,
}

/// What the sidecar checks produced.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckSummary {
    /// "ok", "unavailable" or "failed".
    pub sidecar: String,
    pub validate: Option<CheckOutcome>,
    pub typecheck: Option<CheckOutcome>,
    pub lint: Option<CheckOutcome>,
    pub logic_bundle: Option<BundleArtifact>,
    pub view_bundle: Option<BundleArtifact>,
    pub panel: Option<PanelManifest>,
    pub errors: Vec<String>,
}

/// A test change a regeneration proposes; the approved test stays in place until it is accepted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestDiff {
    pub file: String,
    pub approved_digest: String,
    pub proposed_digest: String,
    pub proposed_path: PathBuf,
}

/// Everything the checks, the tests and the preview found.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateReport {
    pub checks: CheckSummary,
    pub tests: Vec<ScenarioResult>,
    /// "ok", "unavailable" or "failed".
    pub test_host: String,
    pub preview: Option<PreviewCapture>,
    /// "captured", "unavailable" or "failed".
    pub preview_status: String,
    pub state_compatibility: Option<StateCompatibility>,
    pub requires_reset: bool,
    pub test_diff: Option<TestDiff>,
    pub view_preserved: bool,
    pub view_changed: bool,
    pub used_surface: Option<UsedSurfaceFingerprint>,
    pub surface_check: Option<SurfaceCheck>,
    pub extension_issues: Vec<String>,
    pub scenarios: Vec<GoofScenario>,
    pub state_contract: Option<StateContract>,
    pub initial_state: Option<Value>,
    pub controls_contract: Option<Value>,
    pub extension_dependencies: Vec<goofs_protocol::ExtensionDependency>,
    pub tree_sha256: String,
    pub diagnostics: Vec<Diagnostic>,
}

/// A staged candidate and the files it was checked from.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub id: String,
    pub goof_id: String,
    pub kind: CandidateKind,
    pub status: CandidateStatus,
    pub created_at: i64,
    pub root: PathBuf,
    pub source: PathBuf,
    pub artifacts: PathBuf,
    pub scratch: PathBuf,
    pub base_tree_sha256: Option<String>,
    pub base_version: Option<String>,
    pub report: CandidateReport,
}

/// What the candidate is compared against.
#[derive(Debug, Clone, Default)]
pub struct StageOptions {
    /// Installed Studio previews render the actual view rather than capturing Workbench screenshots.
    pub(crate) studio_only: bool,
    pub base_contract: Option<StateContract>,
    pub approved_test_digest: Option<String>,
    pub approved_test_file: Option<String>,
    pub view_file: Option<String>,
    pub seed: u64,
    /// The flag of the job that owns the candidate; the sidecar stops when it is set.
    pub cancel: Option<Arc<AtomicBool>>,
}

/// How model output is applied to a staged candidate.
#[derive(Debug, Clone, Default)]
pub struct ApplyOptions {
    pub preserve_view: bool,
    pub view_file: Option<String>,
    pub test_file: Option<String>,
    pub approved_test_digest: Option<String>,
}

/// What applying model output changed.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedFiles {
    pub written: Vec<String>,
    pub view_preserved: bool,
    pub view_changed: bool,
    pub test_diff: Option<TestDiff>,
}

/// The candidate records of the profile.
#[derive(Debug, Clone)]
pub struct CandidateStore {
    root: PathBuf,
    storage: Storage,
}

impl CandidateStore {
    /// Builds a store over a profile directory.
    pub fn new(root: PathBuf, storage: Storage) -> Self {
        Self { root, storage }
    }

    fn build(&self, goof_id: &str, kind: CandidateKind) -> Candidate {
        let id = uuid::Uuid::new_v4().to_string();
        let root = self.root.join(goof_id).join(&id);
        Candidate {
            id,
            goof_id: goof_id.to_string(),
            kind,
            status: CandidateStatus::Staging,
            created_at: now_ms(),
            source: root.join("source"),
            artifacts: root.join("artifacts"),
            scratch: root.join("scratch"),
            root,
            base_tree_sha256: None,
            base_version: None,
            report: CandidateReport::default(),
        }
    }

    /// Creates and persists a candidate.
    pub fn create(&self, goof_id: &str, kind: CandidateKind) -> GoofResult<Candidate> {
        let candidate = self.build(goof_id, kind);
        fsutil::ensure_dir(&candidate.source)?;
        fsutil::ensure_dir(&candidate.artifacts)?;
        fsutil::ensure_dir(&candidate.scratch)?;
        self.save(&candidate)?;
        Ok(candidate)
    }

    /// Creates a candidate that is not persisted.
    pub fn scratch(&self, goof_id: &str, kind: CandidateKind) -> GoofResult<Candidate> {
        let candidate = self.build(goof_id, kind);
        fsutil::ensure_dir(&candidate.source)?;
        fsutil::ensure_dir(&candidate.artifacts)?;
        fsutil::ensure_dir(&candidate.scratch)?;
        Ok(candidate)
    }

    /// Persists a candidate and its place in the index of its goof.
    pub fn save(&self, candidate: &Candidate) -> GoofResult<()> {
        self.storage.set_setting(
            &format!("{CANDIDATE_PREFIX}{}", candidate.id),
            &serde_json::to_string(candidate)?,
        )?;
        let key = format!("{CANDIDATE_INDEX_PREFIX}{}", candidate.goof_id);
        let mut ids: Vec<String> = self
            .storage
            .setting(&key)?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        if !ids.contains(&candidate.id) {
            ids.push(candidate.id.clone());
            self.storage
                .set_setting(&key, &serde_json::to_string(&ids)?)?;
        }
        Ok(())
    }

    /// Reads one candidate.
    pub fn load(&self, id: &str) -> GoofResult<Option<Candidate>> {
        let Some(raw) = self.storage.setting(&format!("{CANDIDATE_PREFIX}{id}"))? else {
            return Ok(None);
        };
        if raw.is_empty() {
            return Ok(None);
        }
        let candidate: Candidate = serde_json::from_str(&raw).map_err(|error| {
            GoofError::new("invalid_candidate", error.to_string()).with_path(id)
        })?;
        Ok(Some(candidate))
    }

    /// Skip Studio's candidates before loading their reports and embedded screenshots.
    pub fn list(&self, goof_id: Option<&str>) -> GoofResult<Vec<Candidate>> {
        let mut out = Vec::new();
        let mut keys: Vec<String> = Vec::new();
        match goof_id {
            Some(id) => {
                let key = format!("{CANDIDATE_INDEX_PREFIX}{id}");
                if let Some(raw) = self.storage.setting(&key)? {
                    keys = serde_json::from_str(&raw).unwrap_or_default();
                }
            }
            None => {
                for (key, raw) in self.storage.settings()? {
                    if let Some(id) = key.strip_prefix(CANDIDATE_INDEX_PREFIX) {
                        let ids: Vec<String> = serde_json::from_str(&raw).unwrap_or_default();
                        let _ = id;
                        keys.extend(ids);
                    }
                }
            }
        }
        if keys.is_empty() {
            return Ok(out);
        }
        let owned = self.storage.creation_candidate_ids()?;
        for id in keys.into_iter().filter(|id| !owned.contains(id)) {
            if let Some(candidate) = self.load(&id)? {
                out.push(candidate);
            }
        }
        out.sort_by_key(|candidate| candidate.created_at);
        Ok(out)
    }

    /// Removes a candidate record; its files are deleted by the caller when needed.
    pub fn forget(&self, id: &str) -> GoofResult<()> {
        if let Some(candidate) = self.load(id)? {
            let key = format!("{CANDIDATE_INDEX_PREFIX}{}", candidate.goof_id);
            let ids: Vec<String> = self
                .storage
                .setting(&key)?
                .and_then(|raw| serde_json::from_str(&raw).ok())
                .unwrap_or_default();
            let kept: Vec<String> = ids.into_iter().filter(|item| item != id).collect();
            self.storage
                .set_setting(&key, &serde_json::to_string(&kept)?)?;
        }
        self.storage
            .set_setting(&format!("{CANDIDATE_PREFIX}{id}"), "")?;
        Ok(())
    }
}

/// Applies model or draft output to the staged source of a candidate.
pub fn apply_files(
    candidate: &Candidate,
    files: &BTreeMap<String, String>,
    options: &ApplyOptions,
) -> GoofResult<AppliedFiles> {
    let mut applied = AppliedFiles::default();
    for (path, content) in files {
        let relative = fsutil::normalize_relative(path)?;
        if content.len() as u64 > fsutil::MAX_FILE_BYTES {
            return Err(
                GoofError::new("too_large", "a staged file exceeds the size budget")
                    .with_path(relative),
            );
        }
        let target = fsutil::resolve_confined(&candidate.source, &relative)?;
        let digest = fingerprint_bytes(content.as_bytes());
        if options.preserve_view && options.view_file.as_deref() == Some(relative.as_str()) {
            let existing = fsutil::read_bounded(&target, fsutil::MAX_FILE_BYTES).ok();
            if existing.as_deref() != Some(content.as_bytes()) {
                applied.view_preserved = true;
            }
            continue;
        }
        if options.test_file.as_deref() == Some(relative.as_str())
            && let Some(approved) = &options.approved_test_digest
            && fingerprint::normalize_digest(approved) != digest
        {
            let proposed = candidate.root.join("proposed").join(&relative);
            fsutil::write_atomic(&proposed, content.as_bytes())?;
            applied.test_diff = Some(TestDiff {
                file: relative.clone(),
                approved_digest: fingerprint::normalize_digest(approved),
                proposed_digest: digest,
                proposed_path: proposed,
            });
            continue;
        }
        if options.view_file.as_deref() == Some(relative.as_str())
            && fsutil::read_bounded(&target, fsutil::MAX_FILE_BYTES)
                .ok()
                .as_deref()
                != Some(content.as_bytes())
        {
            applied.view_changed = true;
        }
        fsutil::write_atomic(&target, content.as_bytes())?;
        applied.written.push(relative);
    }
    applied.written.sort();
    Ok(applied)
}

/// The checks, tests and preview of staged candidates.
pub struct Pipeline {
    pub launcher: SidecarLauncher,
    pub surface: Arc<dyn HostSurfaceSource>,
    pub test_host: Option<Arc<dyn GoofTestHost>>,
    pub extensions: ExtensionStore,
}

impl Pipeline {
    /// Runs every check of a candidate and fills its report.
    pub async fn run_checks(
        &self,
        candidate: &mut Candidate,
        options: &StageOptions,
        progress: &mut (dyn FnMut(&str, &str, u8) + Send),
    ) -> GoofResult<()> {
        let started = std::time::Instant::now();
        let result = self.check_candidate(candidate, options, progress).await;
        let report = &candidate.report;
        let checks = &report.checks;
        crate::diagnostics::record(
            "checker.summary",
            serde_json::json!({
                "candidateId": candidate.id,
                "durationMs": started.elapsed().as_millis() as u64,
                "ok": result.is_ok() && candidate.status == CandidateStatus::Ready,
                "errorCount": checks.errors.len(),
                "diagnosticCount": report.diagnostics.len(),
                "validationOk": checks.validate.as_ref().map(|check| check.ok),
                "typecheckOk": checks.typecheck.as_ref().map(|check| check.ok),
                "lintOk": checks.lint.as_ref().map(|check| check.ok),
                "logicBundled": checks.logic_bundle.is_some(),
                "surfaceOk": report.surface_check.as_ref().map(|check| check.ok),
                "extensionIssues": report.extension_issues.len(),
                "testHost": report.test_host,
                "previewStatus": report.preview_status,
                "scenarioCount": report.tests.len(),
                "failedScenarios": report.tests.iter().filter(|test| test.status == "failed").count(),
            }),
        );
        result
    }

    async fn check_candidate(
        &self,
        candidate: &mut Candidate,
        options: &StageOptions,
        progress: &mut (dyn FnMut(&str, &str, u8) + Send),
    ) -> GoofResult<()> {
        let mut report = CandidateReport::default();
        report.checks.sidecar = "unavailable".to_string();
        let dir = candidate.source.clone();
        let authoring = match AuthoringManifest::read(&dir) {
            Ok(manifest) => manifest,
            Err(error) => {
                report.checks.errors.push(error.to_string());
                candidate.report = report;
                candidate.status = CandidateStatus::Failed;
                return Ok(());
            }
        };
        if authoring.id != candidate.goof_id {
            report.checks.errors.push(format!(
                "invalid_manifest at id: manifest id '{}' differs from the goof id '{}'",
                authoring.id, candidate.goof_id
            ));
            candidate.report = report;
            candidate.status = CandidateStatus::Failed;
            return Ok(());
        }
        if let Err(error) = authoring.check_files_exist(&dir) {
            report.checks.errors.push(error.to_string());
            candidate.report = report;
            candidate.status = CandidateStatus::Failed;
            return Ok(());
        }
        let files = authoring.files();
        let declared = authoring.declared_files();
        let cancel = options
            .cancel
            .clone()
            .unwrap_or_else(|| Arc::new(AtomicBool::new(false)));
        let mut job = match SidecarJob::spawn(&self.launcher, &candidate.scratch, cancel).await {
            Ok(job) => job,
            Err(error) => {
                report.checks.errors.push(error.to_string());
                candidate.report = report;
                candidate.status = CandidateStatus::Failed;
                return Ok(());
            }
        };
        report.checks.sidecar = "ok".to_string();

        let validated = match job.validate_goof(&dir, &mut *progress).await {
            Ok(value) => value,
            Err(error) => {
                report.checks.sidecar = "failed".to_string();
                report.checks.errors.push(error.to_string());
                job.shutdown().await;
                candidate.report = report;
                candidate.status = CandidateStatus::Failed;
                return Ok(());
            }
        };
        let validate_diagnostics = diagnostics_of(&validated);
        report.checks.validate = Some(CheckOutcome {
            ok: validated
                .get("ok")
                .and_then(Value::as_bool)
                .unwrap_or(false)
                && !has_errors(&validate_diagnostics),
            diagnostics: validate_diagnostics,
        });

        let schema = validated
            .get("stateContract")
            .and_then(|contract| contract.get("schema"))
            .cloned();
        let contract = match schema {
            Some(schema) => {
                let id = validated
                    .get("stateContract")
                    .and_then(|contract| contract.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("state")
                    .to_string();
                match state::state_contract(
                    &id,
                    schema,
                    STATE_SCHEMA_FILE,
                    Some(INITIAL_STATE_FILE),
                ) {
                    Ok(contract) => Some(contract),
                    Err(error) => {
                        report.checks.errors.push(error.to_string());
                        None
                    }
                }
            }
            None => Some(state::empty_contract()),
        };
        let logic_source = fsutil::read_bounded(
            &fsutil::resolve_confined(&dir, &files.logic)?,
            fsutil::MAX_FILE_BYTES,
        )
        .map(|bytes| String::from_utf8_lossy(&bytes).to_string())
        .unwrap_or_default();
        let mut initial_state = Value::Object(serde_json::Map::new());
        let mut initial_valid = true;
        if let Some(contract) = &contract {
            match literal::extract_initial_state(&logic_source) {
                Ok(value) => {
                    if let Err(error) = state::validate_value(&contract.schema, &value) {
                        initial_valid = false;
                        report.checks.errors.push(format!(
                            "invalid_initial_state at {}: {}",
                            error
                                .path
                                .map(|path| path.to_string())
                                .unwrap_or_else(|| "$".to_string()),
                            error.message
                        ));
                    }
                    initial_state = value;
                }
                Err(detail) => {
                    initial_valid = false;
                    report
                        .checks
                        .errors
                        .push(format!("initial_state_not_static: {detail}"));
                }
            }
            report.state_contract = Some(contract.clone());
            report.initial_state = Some(initial_state.clone());
            if let Some(base) = &options.base_contract {
                match state::compare_contracts(&base.schema, &contract.schema, &initial_state) {
                    Ok(compatibility) => {
                        report.requires_reset = !compatibility.compatible;
                        report.state_compatibility = Some(compatibility);
                    }
                    Err(error) => report.checks.errors.push(error.to_string()),
                }
            }
        }
        report.controls_contract = validated.get("controlsContract").cloned();

        match job.typecheck(&dir, &declared, &mut *progress).await {
            Ok(outcome) => report.checks.typecheck = Some(outcome),
            Err(error) => {
                report.checks.sidecar = "failed".to_string();
                report.checks.errors.push(error.to_string());
            }
        }
        match job.lint(&dir, &declared, &mut *progress).await {
            Ok(outcome) => report.checks.lint = Some(outcome),
            Err(error) => {
                report.checks.sidecar = "failed".to_string();
                report.checks.errors.push(error.to_string());
            }
        }

        let logic_out = candidate.artifacts.join("logic.js");
        let mut logic_code = String::new();
        match job
            .bundle_logic(&dir, &files.logic, &logic_out, &mut *progress)
            .await
        {
            Ok(artifact) => {
                logic_code =
                    fsutil::read_bounded(&artifact.out_file, super::sidecar_job::MAX_BUNDLE_BYTES)
                        .map(|bytes| String::from_utf8_lossy(&bytes).to_string())
                        .unwrap_or_default();
                report.checks.logic_bundle = Some(artifact);
            }
            Err(error) => report.checks.errors.push(error.to_string()),
        }

        let surface = self.surface.surface();
        let mut scanned = fingerprint::scan_used_bindings(&logic_source);
        scanned.extend(fingerprint::scan_used_bindings(&logic_code));
        let used = fingerprint::used_surface_of_ids(scanned, &surface);
        let surface_check = fingerprint::check_used_surface(&used, &surface);
        report.used_surface = Some(used);
        report.surface_check = Some(surface_check);

        for extension in &authoring.extensions {
            let pinned_matches = |version: &crate::goofs::extensions::ExtensionVersion| {
                extension.tree_sha256.as_ref().is_none_or(|pinned| {
                    fingerprint::normalize_digest(pinned) == version.tree_sha256
                })
            };
            match self.extensions.get(&extension.id, &extension.version) {
                Ok(Some(version)) => {
                    if version.active
                        && !version.needs_consent
                        && matches!(
                            version.status,
                            crate::goofs::extensions::ExtensionStatus::Active
                        )
                        && pinned_matches(&version)
                    {
                        report
                            .extension_dependencies
                            .push(goofs_protocol::ExtensionDependency {
                                id: extension.id.clone(),
                                version: extension.version.clone(),
                                tree_sha256: version.tree_sha256.clone(),
                            });
                    } else if extension.tree_sha256.is_some() && !pinned_matches(&version) {
                        report.extension_issues.push(format!(
                            "extension_changed:{}@{}",
                            extension.id, extension.version
                        ));
                    } else {
                        report.extension_issues.push(format!(
                            "extension_missing:{}@{}",
                            extension.id, extension.version
                        ));
                    }
                }
                _ => report.extension_issues.push(format!(
                    "extension_missing:{}@{}",
                    extension.id, extension.version
                )),
            }
        }

        if dir.join(&files.view).is_file() {
            let view_out = candidate.artifacts.join("view.js");
            let plan = self.extensions.view_plan(&report.extension_dependencies)?;
            let view_dir = if plan.is_empty() {
                dir.clone()
            } else {
                let staged = candidate.root.join("view-stage");
                if !staged.exists() {
                    fsutil::copy_tree(&dir, &staged, tree_skip())?;
                    plan.materialize(&staged)?;
                }
                staged
            };
            match job
                .bundle_view(&view_dir, &files.view, &view_out, &mut *progress)
                .await
            {
                Ok(artifact) => {
                    if let Err(error) = super::sounds::load(&dir, &artifact) {
                        report.checks.errors.push(error.to_string());
                    }
                    report.checks.view_bundle = Some(artifact);
                }
                Err(error) => report.checks.errors.push(error.to_string()),
            }
        }

        if let Some(panel_file) = &files.panel
            && dir.join(panel_file).is_file()
        {
            let panel_out = candidate.artifacts.join("panel.json");
            match job
                .compile_panel(&dir, panel_file, &panel_out, &mut *progress)
                .await
            {
                Ok(value) => {
                    let tree = value.get("tree").ok_or_else(|| {
                        GoofError::new("invalid_panel", "the compiled panel has no tree")
                    });
                    match tree.and_then(panel::parse_panel_tree).and_then(|tree| {
                        let derived = panel::validate_panel_tree(&tree)?;
                        panel::validate_panel_images(&tree, &dir)?;
                        panel::panel_manifest(&candidate.goof_id, tree, &derived)
                    }) {
                        Ok(manifest) => report.checks.panel = Some(manifest),
                        Err(error) => report.checks.errors.push(error.to_string()),
                    }
                }
                Err(error) => report.checks.errors.push(error.to_string()),
            }
        }
        job.shutdown().await;

        if let Some(test_file) = &files.test
            && let Ok(bytes) = fsutil::read_bounded(
                &fsutil::resolve_confined(&dir, test_file)?,
                fsutil::MAX_FILE_BYTES,
            )
        {
            let text = String::from_utf8_lossy(&bytes);
            report.scenarios = extract_scenarios(&text, &fingerprint_bytes(&bytes));
        }

        let specs: Vec<ScenarioSpec> = report
            .scenarios
            .iter()
            .map(|scenario| ScenarioSpec {
                id: scenario.id.clone(),
                title: scenario.title.clone(),
            })
            .collect();
        match &self.test_host {
            Some(host) => {
                let request = ScenarioRunRequest {
                    candidate_id: candidate.id.clone(),
                    goof_id: candidate.goof_id.clone(),
                    dir: dir.clone(),
                    logic_bundle: report
                        .checks
                        .logic_bundle
                        .as_ref()
                        .map(|bundle| bundle.out_file.clone()),
                    scenarios: specs.clone(),
                    state_schema: report
                        .state_contract
                        .as_ref()
                        .map(|contract| contract.schema.clone())
                        .unwrap_or(Value::Null),
                    initial_state: initial_state.clone(),
                    controls: report.controls_contract.clone().unwrap_or(Value::Null),
                    seed: options.seed,
                    capability_free: true,
                };
                match host.run_scenarios(&request) {
                    Ok(run) if options.studio_only && candidate.kind == CandidateKind::Validate => {
                        report.test_host = "ok".into();
                        report.tests = run.results;
                        report.preview_status = "not_requested".into();
                    }
                    Ok(run) => {
                        report.test_host = "ok".to_string();
                        report.tests = run.results;
                        let mut states = vec![PreviewState {
                            visual: None,
                            label: "initial".to_string(),
                            source: "initial".to_string(),
                            state: initial_state.clone(),
                        }];
                        let forks = host
                            .fork_preview_states(&PreviewForkRequest {
                                candidate_id: candidate.id.clone(),
                                goof_id: candidate.goof_id.clone(),
                                dir: dir.clone(),
                                logic_bundle: request.logic_bundle.clone(),
                                checkpoints: run.checkpoints,
                                state_schema: request.state_schema.clone(),
                                initial_state: initial_state.clone(),
                                seed: options.seed,
                            })
                            .unwrap_or_default();
                        states.extend(forks);
                        let capture = host.capture_preview(&PreviewCaptureRequest {
                            candidate_id: candidate.id.clone(),
                            goof_id: candidate.goof_id.clone(),
                            dir: dir.clone(),
                            view_bundle: report
                                .checks
                                .view_bundle
                                .as_ref()
                                .map(|bundle| bundle.out_file.clone()),
                            states,
                            panel: report
                                .checks
                                .panel
                                .as_ref()
                                .and_then(|manifest| serde_json::to_value(manifest).ok()),
                        });
                        match capture {
                            Ok(capture) => {
                                report.preview_status = if capture.ok {
                                    "captured".to_string()
                                } else {
                                    "failed".to_string()
                                };
                                report.preview = Some(capture);
                            }
                            Err(error) if error.tag == "preview_unavailable" => {
                                report.preview_status = "unavailable".to_string();
                            }
                            Err(error) => {
                                report.preview_status = "failed".to_string();
                                report.checks.errors.push(error.to_string());
                            }
                        }
                    }
                    Err(error) => {
                        report.test_host = "failed".to_string();
                        report.checks.errors.push(error.to_string());
                        report.tests = specs
                            .iter()
                            .map(|scenario| ScenarioResult {
                                id: scenario.id.clone(),
                                status: "skipped".to_string(),
                                message: Some("the test host failed".to_string()),
                            })
                            .collect();
                    }
                }
            }
            None => {
                report.test_host = "unavailable".to_string();
                report.preview_status = "unavailable".to_string();
                report.tests = specs
                    .iter()
                    .map(|scenario| ScenarioResult {
                        id: scenario.id.clone(),
                        status: "skipped".to_string(),
                        message: Some("no test host is wired".to_string()),
                    })
                    .collect();
            }
        }

        let (tree_sha256, _) = fsutil::tree_sha256_of(&dir, tree_skip())?;
        report.tree_sha256 = tree_sha256;
        let mut diagnostics = Vec::new();
        for outcome in [
            report.checks.validate.as_ref(),
            report.checks.typecheck.as_ref(),
            report.checks.lint.as_ref(),
        ]
        .into_iter()
        .flatten()
        {
            diagnostics.extend(outcome.diagnostics.iter().cloned());
        }
        report.diagnostics = diagnostics;

        let checks_ok = report.checks.sidecar == "ok"
            && report
                .checks
                .validate
                .as_ref()
                .is_some_and(|outcome| outcome.ok)
            && report
                .checks
                .typecheck
                .as_ref()
                .is_some_and(|outcome| outcome.ok)
            && report
                .checks
                .lint
                .as_ref()
                .is_some_and(|outcome| outcome.ok)
            && report.checks.logic_bundle.is_some()
            && report.checks.errors.is_empty()
            && initial_valid
            && report.surface_check.as_ref().is_some_and(|check| check.ok)
            && report.extension_issues.is_empty();
        let tests_ok = report.test_host != "failed"
            && report.preview_status != "failed"
            && report.tests.iter().all(|test| test.status != "failed");
        candidate.status = if checks_ok && tests_ok {
            CandidateStatus::Ready
        } else {
            CandidateStatus::Failed
        };
        candidate.report = report;
        Ok(())
    }
}

/// The accepted state contract and initial state of a goof.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptedContract {
    pub contract: StateContract,
    pub initial_state: Value,
    pub tree_sha256: String,
    pub accepted_at: i64,
}

/// Reads the accepted contract of a goof.
pub fn accepted_contract(storage: &Storage, goof_id: &str) -> GoofResult<Option<AcceptedContract>> {
    let Some(raw) = storage.setting(&format!("{CONTRACT_PREFIX}{goof_id}"))? else {
        return Ok(None);
    };
    if raw.is_empty() {
        return Ok(None);
    }
    let accepted: AcceptedContract = serde_json::from_str(&raw).map_err(|error| {
        GoofError::new("invalid_contract", error.to_string()).with_path(goof_id)
    })?;
    Ok(Some(accepted))
}

/// Records the accepted contract of a goof.
pub fn record_accepted_contract(
    storage: &Storage,
    goof_id: &str,
    accepted: &AcceptedContract,
) -> GoofResult<()> {
    storage.set_setting(
        &format!("{CONTRACT_PREFIX}{goof_id}"),
        &serde_json::to_string(accepted)?,
    )?;
    Ok(())
}

/// The controls contract of a report as the generated type, when it fits.
pub fn controls_contract(value: &Value) -> Option<ControlsContract> {
    serde_json::from_value(value.clone()).ok()
}

/// The tree listing of a candidate source, used by acceptance.
pub fn candidate_files(candidate: &Candidate) -> GoofResult<Vec<(String, Vec<u8>)>> {
    fsutil::read_tree(&candidate.source, Skip::TREE)
}
