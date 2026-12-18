//! Generation and regeneration jobs: one writer lock, one sidecar, progress persisted.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use goofs_protocol::{IntegrationId, PermissionGrant};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::contract::fingerprint_bytes;
use crate::storage::{JobRecord, Storage, now_ms};

use super::candidate::{
    ApplyOptions, Candidate, CandidateKind, CandidateStatus, CandidateStore, Pipeline,
    StageOptions, accepted_contract, apply_files,
};
use super::error::{GoofError, GoofResult};
use super::fsutil;
use super::hooks::{Hooks, ModelRequest, ModelTaskKind};
use super::locks::Locks;
use super::manifest::{
    AuthoringManifest, GoofOrigin, GoofRecord, is_goof_id, read_lineage, tree_skip, write_lineage,
};
use super::runtime::block_on;
use super::workspace::Workspace;

/// Settings prefix of the job index of one goof.
pub const JOB_INDEX_PREFIX: &str = "goof.jobs.";

/// A request for a new draft.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct GenerateRequest {
    pub goal: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default)]
    pub hints: Vec<String>,
    #[serde(default)]
    pub permissions: Vec<PermissionGrant>,
    #[serde(default)]
    pub integrations: Vec<IntegrationId>,
}

/// A request to regenerate a goof against the current host surface.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegenerateRequest {
    pub goof_id: String,
    #[serde(default)]
    pub redesign_view: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
}

/// What a job was asked to do.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum JobRequest {
    Draft(GenerateRequest),
    Regenerate(RegenerateRequest),
}

/// The last progress a job reported.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JobProgress {
    pub stage: String,
    pub message: String,
    pub percent: u8,
}

/// The state of one job.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStatus {
    pub id: String,
    pub goof_id: String,
    pub kind: String,
    pub status: String,
    pub progress: Option<JobProgress>,
    pub candidate_id: Option<String>,
    pub error: Option<GoofError>,
    pub created_at: i64,
    pub updated_at: i64,
}

type ProgressSink = Arc<dyn Fn(&str, &str, u8) + Send + Sync>;

#[derive(Clone)]
struct JobContext {
    storage: Storage,
    pipeline: Arc<Pipeline>,
    candidates: CandidateStore,
    workspace: Workspace,
    hooks: Hooks,
    test_mode: bool,
    cancel: Arc<AtomicBool>,
    progress: ProgressSink,
}

struct JobInner {
    storage: Storage,
    pipeline: Arc<Pipeline>,
    candidates: CandidateStore,
    workspace: Workspace,
    locks: Locks,
    hooks: Hooks,
    test_mode: bool,
    running: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

/// Starts jobs on their own threads and keeps their state in the database.
#[derive(Clone)]
pub struct JobRunner {
    inner: Arc<JobInner>,
}

impl JobRunner {
    /// Builds a runner over the storage, the pipeline and the workspace.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        storage: Storage,
        pipeline: Arc<Pipeline>,
        candidates: CandidateStore,
        workspace: Workspace,
        locks: Locks,
        hooks: Hooks,
        test_mode: bool,
    ) -> Self {
        Self {
            inner: Arc::new(JobInner {
                storage,
                pipeline,
                candidates,
                workspace,
                locks,
                hooks,
                test_mode,
                running: Mutex::new(HashMap::new()),
            }),
        }
    }

    fn index_key(goof_id: &str) -> String {
        format!("{JOB_INDEX_PREFIX}{goof_id}")
    }

    fn record(&self, id: &str) -> GoofResult<Option<JobRecord>> {
        Ok(self.inner.storage.job(id)?)
    }

    fn write(&self, record: &JobRecord) -> GoofResult<()> {
        self.inner.storage.upsert_job(record)?;
        let key = Self::index_key(&record.goof_id);
        let mut ids: Vec<String> = self
            .inner
            .storage
            .setting(&key)?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        if !ids.contains(&record.id) {
            ids.push(record.id.clone());
            self.inner
                .storage
                .set_setting(&key, &serde_json::to_string(&ids)?)?;
        }
        Ok(())
    }

    fn status_of(&self, record: &JobRecord) -> JobStatus {
        let result: Value = record
            .result_json
            .as_deref()
            .and_then(|raw| serde_json::from_str(raw).ok())
            .unwrap_or(Value::Null);
        JobStatus {
            id: record.id.clone(),
            goof_id: record.goof_id.clone(),
            kind: record.kind.clone(),
            status: record.status.clone(),
            progress: result
                .get("progress")
                .and_then(|value| serde_json::from_value(value.clone()).ok()),
            candidate_id: result
                .get("candidateId")
                .and_then(Value::as_str)
                .map(str::to_string),
            error: record
                .error_json
                .as_deref()
                .and_then(|raw| serde_json::from_str(raw).ok()),
            created_at: record.created_at,
            updated_at: record.updated_at,
        }
    }

    /// The state of one job.
    pub fn status(&self, id: &str) -> GoofResult<JobStatus> {
        let record = self
            .record(id)?
            .ok_or_else(|| GoofError::new("not_found", "job is missing").with_path(id))?;
        Ok(self.status_of(&record))
    }

    /// The jobs of one goof, oldest first.
    pub fn list(&self, goof_id: &str) -> GoofResult<Vec<JobStatus>> {
        let ids: Vec<String> = self
            .inner
            .storage
            .setting(&Self::index_key(goof_id))?
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default();
        let mut out = Vec::new();
        for id in ids {
            if let Some(record) = self.record(&id)? {
                out.push(self.status_of(&record));
            }
        }
        out.sort_by_key(|status| status.created_at);
        Ok(out)
    }

    /// Queues a job and returns its state; the work runs on its own thread.
    pub fn start(&self, request: JobRequest) -> GoofResult<JobStatus> {
        let (goof_id, kind) = match &request {
            JobRequest::Draft(draft) => (
                draft.id.clone().unwrap_or_else(|| slugify(&draft.goal)),
                "draft",
            ),
            JobRequest::Regenerate(regenerate) => (regenerate.goof_id.clone(), "regeneration"),
        };
        let now = now_ms();
        let record = JobRecord {
            id: uuid::Uuid::new_v4().to_string(),
            goof_id,
            kind: kind.to_string(),
            status: "queued".to_string(),
            request_json: serde_json::to_string(&request)?,
            result_json: None,
            error_json: None,
            created_at: now,
            updated_at: now,
        };
        self.write(&record)?;
        let cancel = Arc::new(AtomicBool::new(false));
        self.inner
            .running
            .lock()
            .expect("jobs mutex poisoned")
            .insert(record.id.clone(), cancel.clone());
        let runner = self.clone();
        let job_id = record.id.clone();
        let spawned = std::thread::Builder::new()
            .name(format!("goof-job-{}", &job_id[..8.min(job_id.len())]))
            .spawn(move || runner.run(job_id, request, cancel));
        if let Err(error) = spawned {
            let mut failed = record.clone();
            failed.status = "failed".to_string();
            failed.error_json = Some(
                serde_json::to_string(&GoofError::new("runtime", error.to_string()))
                    .unwrap_or_default(),
            );
            failed.updated_at = now_ms();
            self.write(&failed)?;
            return Err(GoofError::new("runtime", error.to_string()));
        }
        Ok(self.status_of(&record))
    }

    /// Cancels a queued or running job.
    pub fn cancel(&self, id: &str) -> GoofResult<JobStatus> {
        let flag = self
            .inner
            .running
            .lock()
            .expect("jobs mutex poisoned")
            .get(id)
            .cloned();
        let Some(record) = self.record(id)? else {
            return Err(GoofError::new("not_found", "job is missing").with_path(id));
        };
        if record.status != "queued" && record.status != "running" {
            return Ok(self.status_of(&record));
        }
        if let Some(flag) = flag {
            flag.store(true, Ordering::SeqCst);
        }
        let mut cancelled = record;
        cancelled.status = "cancelled".to_string();
        cancelled.updated_at = now_ms();
        self.write(&cancelled)?;
        Ok(self.status_of(&cancelled))
    }

    fn run(&self, job_id: String, request: JobRequest, cancel: Arc<AtomicBool>) {
        let lock_key = match &request {
            JobRequest::Draft(_) => "workspace".to_string(),
            JobRequest::Regenerate(regenerate) => format!("goof:{}", regenerate.goof_id),
        };
        let guard = self.inner.locks.try_acquire(&lock_key);
        let outcome = match guard {
            Err(error) => Err(error),
            Ok(_guard) => {
                self.update(&job_id, "running", None, None);
                let storage = self.inner.storage.clone();
                let job_for_progress = job_id.clone();
                let last = Arc::new(Mutex::new(None::<(String, u8)>));
                let progress: ProgressSink = Arc::new(
                    move |stage: &str, message: &str, percent: u8| {
                        let mut guard = last.lock().expect("progress mutex poisoned");
                        let key = (stage.to_string(), percent);
                        if guard.as_ref() == Some(&key) {
                            return;
                        }
                        *guard = Some(key);
                        if let Ok(Some(mut record)) = storage.job(&job_for_progress) {
                            record.result_json = Some(
                            json!({
                                "progress": { "stage": stage, "message": message, "percent": percent }
                            })
                            .to_string(),
                        );
                            record.updated_at = now_ms();
                            let _ = storage.upsert_job(&record);
                        }
                    },
                );
                let context = JobContext {
                    storage: self.inner.storage.clone(),
                    pipeline: self.inner.pipeline.clone(),
                    candidates: self.inner.candidates.clone(),
                    workspace: self.inner.workspace.clone(),
                    hooks: self.inner.hooks.clone(),
                    test_mode: self.inner.test_mode,
                    cancel,
                    progress,
                };
                block_on(run_job(context, job_id.clone(), request))
            }
        };
        self.inner
            .running
            .lock()
            .expect("jobs mutex poisoned")
            .remove(&job_id);
        match outcome {
            Ok(candidate) => {
                let status = if candidate.status == CandidateStatus::Ready {
                    "succeeded"
                } else {
                    "failed"
                };
                let error = if candidate.status == CandidateStatus::Ready {
                    None
                } else {
                    Some(
                        GoofError::new(
                            "candidate_failed",
                            "the staged candidate did not pass its checks",
                        )
                        .with_path(candidate.id.clone()),
                    )
                };
                self.update(
                    &job_id,
                    status,
                    Some(json!({ "candidateId": candidate.id, "status": candidate.status })),
                    error,
                );
            }
            Err(error) => {
                let status = if error.tag == "cancelled" {
                    "cancelled"
                } else {
                    "failed"
                };
                self.update(&job_id, status, None, Some(error));
            }
        }
    }

    fn update(&self, job_id: &str, status: &str, result: Option<Value>, error: Option<GoofError>) {
        let Ok(Some(mut record)) = self.record(job_id) else {
            return;
        };
        if record.status == "cancelled" && status != "cancelled" {
            return;
        }
        record.status = status.to_string();
        if let Some(result) = result {
            record.result_json = Some(result.to_string());
        }
        if let Some(error) = error {
            record.error_json = serde_json::to_string(&error).ok();
        }
        record.updated_at = now_ms();
        let _ = self.write(&record);
    }
}

async fn run_job(
    context: JobContext,
    job_id: String,
    request: JobRequest,
) -> GoofResult<Candidate> {
    match request {
        JobRequest::Draft(draft) => run_draft(context, job_id, draft).await,
        JobRequest::Regenerate(regenerate) => run_regeneration(context, job_id, regenerate).await,
    }
}

async fn run_draft(
    context: JobContext,
    job_id: String,
    draft: GenerateRequest,
) -> GoofResult<Candidate> {
    let id = draft.id.clone().unwrap_or_else(|| slugify(&draft.goal));
    if !is_goof_id(&id) {
        return Err(
            GoofError::new("invalid_id", "goof id must match ^[a-z0-9][a-z0-9-]{0,63}$")
                .with_path(id),
        );
    }
    if draft.goal.trim().is_empty() || draft.goal.chars().count() > 1024 {
        return Err(
            GoofError::new("invalid_request", "goal must be 1..=1024 characters").with_path("goal"),
        );
    }
    if context.workspace.goof_dir(&id)?.exists() {
        return Err(
            GoofError::new("conflict", "the workspace already holds this goof id").with_path(id),
        );
    }
    let mut candidate = context.candidates.create(&id, CandidateKind::Draft)?;
    let mut progress = |stage: &str, message: &str, percent: u8| {
        (context.progress)(stage, message, percent);
    };
    let files = if let Some(broker) = &context.hooks.model_broker {
        if context.cancel.load(Ordering::SeqCst) {
            return Err(GoofError::new("cancelled", "the job was cancelled"));
        }
        progress("draft", "asking the model for a draft", 10);
        let response = broker.complete(&ModelRequest {
            id: job_id,
            goof_id: id.clone(),
            kind: ModelTaskKind::Draft,
            goal: draft.goal.clone(),
            hints: draft.hints.clone(),
            files: BTreeMap::new(),
        })?;
        response.files
    } else if context.test_mode {
        progress("draft", "writing the starter draft", 10);
        starter_files(&draft, &id)?
    } else {
        return Err(GoofError::new(
            "model_unavailable",
            "no model broker is wired; a draft needs one",
        )
        .with_path(id));
    };
    if context.cancel.load(Ordering::SeqCst) {
        return Err(GoofError::new("cancelled", "the job was cancelled"));
    }
    apply_files(&candidate, &files, &ApplyOptions::default())?;
    let options = StageOptions {
        seed: 1,
        cancel: Some(context.cancel.clone()),
        ..StageOptions::default()
    };
    context
        .pipeline
        .run_checks(&mut candidate, &options, &mut progress)
        .await?;
    context.candidates.save(&candidate)?;
    Ok(candidate)
}

fn starter_files(draft: &GenerateRequest, id: &str) -> GoofResult<BTreeMap<String, String>> {
    let name = draft
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(id);
    starter_files_for(&draft.goal, id, name)
}

/// Builds the starter source files of a new goof with the selected display name.
pub fn starter_files_for(goal: &str, id: &str, name: &str) -> GoofResult<BTreeMap<String, String>> {
    let id_json = serde_json::to_string(id)?;
    let name_json = serde_json::to_string(name)?;
    let manifest = AuthoringManifest {
        id: id.to_string(),
        name: name.to_string(),
        description: Some(goal.to_string()),
        version: Some("0.1.0".to_string()),
        author: Some("Goofs Factory".to_string()),
        license: Some("MIT".to_string()),
        provenance: None,
        entry: Some("logic.ts".to_string()),
        state: Some("state.ts".to_string()),
        controls: Some("controls.ts".to_string()),
        view: Some("view.tsx".to_string()),
        panel: Some("panel.tsx".to_string()),
        scenes: Vec::new(),
        permissions: Vec::new(),
        integrations: Vec::new(),
        extensions: Vec::new(),
        scenarios: vec!["logic.test.ts".to_string()],
    };
    let goof = serde_json::to_string_pretty(&manifest)?;
    let state = format!(
        "export type State = {{
  score: number;
  label: string;
  active: boolean;
}};

export const stateContract = {{
  id: {id_json},
  schema: {{
    type: \"object\",
    additionalProperties: false,
    required: [\"score\", \"label\", \"active\"],
    properties: {{
      score: {{ type: \"number\", minimum: 0 }},
      label: {{ type: \"string\", maxLength: 64 }},
      active: {{ type: \"boolean\" }},
    }},
  }},
}};
"
    );
    let controls = "export const controls = [
  { id: \"intensity\", label: \"Intensity\", kind: \"slider\", min: 0, max: 10, step: 1, default: 5 },
  { id: \"enabled\", label: \"Enabled\", kind: \"toggle\", default: true },
];
";
    let logic = format!(
        "import {{ defineGoof }} from \"@goofs/goof-sdk\";
import type {{ State }} from \"./state\";

export default defineGoof<State>({{
  name: {id_json},
  initialState: {{
    score: 0,
    label: \"idle\",
    active: false,
  }},
  async run(ctx) {{
    await ctx.setState({{ label: \"listening\" }});
    const event = await ctx.nextEvent();
    if (!event) {{
      await ctx.setState({{ label: \"idle\" }});
      return;
    }}
    await ctx.setState({{ score: ctx.state.score + 1, label: \"counting\", active: true }});
  }},
}});
"
    );
    let view = "import { Stack, Stat, Text } from \"@goofs/overlay-primitives\";

import type { State } from \"./state\";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction=\"column\" gap=\"sm\">
      <Text>{state.label}</Text>
      <Stat label=\"Score\" value={state.score} />
      <Text>{state.active ? \"active\" : \"idle\"}</Text>
    </Stack>
  );
}
"
    .to_string();
    let panel = format!(
        "import {{ ui }} from \"@goofs/goof-sdk/panel\";

export default function Panel() {{
  return (
    <ui.screen>
      <ui.column>
        <ui.text value={name_json} />
        <ui.stat label=\"Score\" bind=\"state.score\" />
        <ui.button label=\"Reset\" action=\"action.reset\" />
      </ui.column>
    </ui.screen>
  );
}}
"
    );
    let test = "export const scenarios = [
  {
    id: \"initial\",
    title: \"Initial state\",
    events: [],
  },
  {
    id: \"score-updates\",
    title: \"One chat event raises the score\",
    events: [{ kind: \"chat.message\", payload: { message: \"hello\" } }],
  },
];
";
    let mut files = BTreeMap::new();
    files.insert("goof.json".to_string(), goof);
    files.insert("state.ts".to_string(), state);
    files.insert("controls.ts".to_string(), controls.to_string());
    files.insert("logic.ts".to_string(), logic);
    files.insert("view.tsx".to_string(), view);
    files.insert("panel.tsx".to_string(), panel);
    files.insert("logic.test.ts".to_string(), test.to_string());
    Ok(files)
}

async fn run_regeneration(
    context: JobContext,
    job_id: String,
    regenerate: RegenerateRequest,
) -> GoofResult<Candidate> {
    let dir = context.workspace.goof_dir(&regenerate.goof_id)?;
    if !dir.is_dir() {
        return Err(
            GoofError::new("not_found", "workspace goof is missing").with_path(regenerate.goof_id)
        );
    }
    let record = GoofRecord::load(&dir, GoofOrigin::Workspace)?;
    let mut candidate = context
        .candidates
        .create(&record.id, CandidateKind::Regeneration)?;
    candidate.base_tree_sha256 = Some(record.tree_sha256.clone());
    candidate.base_version = Some(record.version());
    fsutil::copy_tree(&record.path, &candidate.source, tree_skip())?;
    if let Some(lineage) = read_lineage(&record.path) {
        write_lineage(&candidate.source, &lineage)?;
    }
    let files = record.authoring.files();
    let approved_test_digest = match &files.test {
        Some(test) => fsutil::read_bounded(
            &fsutil::resolve_confined(&record.path, test)?,
            fsutil::MAX_FILE_BYTES,
        )
        .ok()
        .map(|bytes| fingerprint_bytes(&bytes)),
        None => None,
    };
    let mut produced: BTreeMap<String, String> = BTreeMap::new();
    if context.cancel.load(Ordering::SeqCst) {
        return Err(GoofError::new("cancelled", "the job was cancelled"));
    }
    if !context.test_mode {
        let Some(broker) = &context.hooks.model_broker else {
            return Err(GoofError::new(
                "model_unavailable",
                "no model broker is wired; a regeneration needs one",
            )
            .with_path(record.id.clone()));
        };
        let mut sources = BTreeMap::new();
        for relative in record.authoring.declared_files() {
            if let Ok(bytes) = fsutil::read_bounded(
                &fsutil::resolve_confined(&record.path, &relative)?,
                fsutil::MAX_FILE_BYTES,
            ) && let Ok(text) = String::from_utf8(bytes)
            {
                sources.insert(relative, text);
            }
        }
        let response = broker.complete(&ModelRequest {
            id: job_id,
            goof_id: record.id.clone(),
            kind: ModelTaskKind::Regenerate,
            goal: regenerate.instructions.clone().unwrap_or_default(),
            hints: Vec::new(),
            files: sources,
        })?;
        produced = response.files;
    }
    let applied = apply_files(
        &candidate,
        &produced,
        &ApplyOptions {
            preserve_view: !regenerate.redesign_view,
            view_file: Some(files.view.clone()),
            test_file: files.test.clone(),
            approved_test_digest: approved_test_digest.clone(),
        },
    )?;
    candidate.report.view_preserved = applied.view_preserved;
    candidate.report.view_changed = applied.view_changed;
    candidate.report.test_diff = applied.test_diff.clone();
    let options = StageOptions {
        base_contract: accepted_contract(&context.storage, &record.id)?
            .map(|accepted| accepted.contract),
        approved_test_digest,
        approved_test_file: files.test.clone(),
        view_file: Some(files.view.clone()),
        seed: 1,
        cancel: Some(context.cancel.clone()),
    };
    let mut progress = |stage: &str, message: &str, percent: u8| {
        (context.progress)(stage, message, percent);
    };
    context
        .pipeline
        .run_checks(&mut candidate, &options, &mut progress)
        .await?;
    context.candidates.save(&candidate)?;
    Ok(candidate)
}

/// Derives a goof id from a goal.
pub fn slugify(goal: &str) -> String {
    let mut slug = String::new();
    for ch in goal.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
        } else if !slug.ends_with('-') && !slug.is_empty() {
            slug.push('-');
        }
        if slug.len() >= 48 {
            break;
        }
    }
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() || !slug.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
    {
        format!("goof-{slug}").trim_end_matches('-').to_string()
    } else {
        slug
    }
}

/// Reads the authoring manifest of a staged candidate source.
pub fn staged_authoring(candidate: &Candidate) -> GoofResult<AuthoringManifest> {
    AuthoringManifest::read(&candidate.source)
}
