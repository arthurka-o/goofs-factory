//! The durable creation service: job lifecycle, contract editing and the test-channel surface.

use std::collections::HashSet;
use std::sync::{Arc, Mutex, MutexGuard};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::core::AppCore;
use crate::goofs::error::{GoofError, GoofResult};
use crate::storage::{GoofContractRecord, now_ms};

use super::acceptance;
use super::contract::{
    Contract, ContractEdit, ContractItemInput, apply_edit, validate_description,
};
use super::interpret::{InterpretAnswer, InterpretOutcome, normalize};
use super::jobs::{CreationEvent, CreationJob, CreationRequest, JobStage};

/// The most background creation jobs the local app runs at once.
pub const MAX_CONCURRENT_JOBS: usize = 2;
/// The most platforms one request may name.
const MAX_PLATFORMS: usize = 16;

/// A request to start a new creation job.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartCreationRequest {
    pub description: String,
    #[serde(default)]
    pub platforms: Vec<String>,
}

/// The creation service of the desktop core.
#[derive(Clone)]
pub struct CreationService {
    core: AppCore,
    mutation: Arc<Mutex<()>>,
}

impl CreationService {
    /// Builds the service and marks interrupted active jobs from a previous process.
    pub fn new(core: AppCore) -> GoofResult<Self> {
        let service = Self {
            core,
            mutation: Arc::new(Mutex::new(())),
        };
        service.recover_interrupted()?;
        Ok(service)
    }

    fn lock(&self) -> MutexGuard<'_, ()> {
        match self.mutation.lock() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    fn storage(&self) -> &crate::storage::Storage {
        self.core.storage()
    }

    fn save_job(&self, job: &CreationJob) -> GoofResult<()> {
        self.storage().upsert_creation_job(&job.to_record()?)?;
        Ok(())
    }

    fn add_event(&self, job_id: &str, kind: &str, payload: Value) -> GoofResult<()> {
        self.storage().append_creation_event(
            job_id,
            kind,
            &serde_json::to_string(&payload)?,
            now_ms(),
        )?;
        Ok(())
    }

    fn load_job(&self, job_id: &str) -> GoofResult<CreationJob> {
        let record = self.storage().creation_job(job_id)?.ok_or_else(|| {
            GoofError::new("not_found", "creation job is missing").with_path(job_id)
        })?;
        CreationJob::from_record(record)
    }

    fn recover_interrupted(&self) -> GoofResult<()> {
        let _guard = self.lock();
        for record in self.storage().creation_jobs()? {
            let id = record.id.clone();
            let mut job = match CreationJob::from_record(record) {
                Ok(job) => job,
                Err(error) => {
                    tracing::warn!(job = %id, error = %error, "creation job record is invalid");
                    continue;
                }
            };
            if !job.stage.is_active() {
                continue;
            }
            let previous = job.stage.as_str().to_string();
            job.result = Some(json!({ "interruptedStage": previous }));
            job.transition(JobStage::Interrupted, now_ms())?;
            self.save_job(&job)?;
            self.add_event(&job.id, "interrupted", json!({ "previousStage": previous }))?;
        }
        Ok(())
    }

    fn normalize_platforms(platforms: Vec<String>) -> GoofResult<Vec<String>> {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for platform in platforms {
            let value = platform.trim().to_ascii_lowercase();
            if value.is_empty() || !seen.insert(value.clone()) {
                continue;
            }
            out.push(value);
            if out.len() > MAX_PLATFORMS {
                return Err(GoofError::new(
                    "invalid_request",
                    format!("at most {MAX_PLATFORMS} platforms are allowed"),
                )
                .with_path("platforms"));
            }
        }
        if out.is_empty() {
            out.push("twitch".to_string());
        }
        Ok(out)
    }

    fn active_background_jobs(&self) -> GoofResult<usize> {
        let mut count = 0usize;
        for record in self.storage().creation_jobs()? {
            if let Ok(job) = CreationJob::from_record(record)
                && job.stage.is_active()
            {
                count = count.saturating_add(1);
            }
        }
        Ok(count)
    }

    /// Starts a creation job in the interpreting stage.
    pub fn start_creation(&self, request: StartCreationRequest) -> GoofResult<CreationJob> {
        let description = validate_description(&request.description)?;
        let platforms = Self::normalize_platforms(request.platforms)?;
        let _guard = self.lock();
        if self.active_background_jobs()? >= MAX_CONCURRENT_JOBS {
            return Err(GoofError::new(
                "busy",
                "too many creation jobs are running; wait for one to finish",
            ));
        }
        let draft_id = format!("draft-{}", uuid::Uuid::new_v4());
        let job = CreationJob::new(
            draft_id,
            CreationRequest {
                description,
                platforms,
            },
        );
        self.save_job(&job)?;
        self.add_event(
            &job.id,
            "job_created",
            json!({ "stage": job.stage.as_str() }),
        )?;
        Ok(job)
    }

    /// Applies the model's interpret answer to a job in the interpreting stage.
    pub fn apply_interpret(
        &self,
        job_id: &str,
        answer: InterpretAnswer,
    ) -> GoofResult<CreationJob> {
        let _guard = self.lock();
        let mut job = self.load_job(job_id)?;
        if job.stage != JobStage::Interpreting {
            return Err(GoofError::new(
                "invalid_state",
                format!(
                    "interpret can only apply in the interpreting stage, not {}",
                    job.stage.as_str()
                ),
            )
            .with_path("stage"));
        }
        let outcome = normalize(answer)?;
        let now = now_ms();
        match outcome {
            InterpretOutcome::Contract { items } => {
                let contract = Contract::new(
                    format!("contract-{}", job.id),
                    &job.description,
                    job.platforms.clone(),
                    items,
                )?;
                let active_count = contract.active_count();
                job.contract_revision = contract.revision;
                job.contract = Some(contract);
                job.result = None;
                job.error = None;
                job.transition(JobStage::AwaitingContract, now)?;
                self.save_job(&job)?;
                self.add_event(
                    &job.id,
                    "contract_ready",
                    json!({
                        "revision": job.contract_revision,
                        "items": active_count,
                    }),
                )?;
            }
            InterpretOutcome::Narrow {
                reason,
                dropped,
                buildable,
            } => {
                job.contract = None;
                job.contract_revision = 0;
                job.result = Some(json!({
                    "outcome": "narrow",
                    "reason": reason,
                    "dropped": dropped,
                    "buildable": buildable,
                }));
                job.error = None;
                job.transition(JobStage::Blocked, now)?;
                self.save_job(&job)?;
                self.add_event(&job.id, "interpreted", json!({ "outcome": "narrow" }))?;
            }
            InterpretOutcome::Blocked { reason, missing } => {
                job.contract = None;
                job.contract_revision = 0;
                job.result = Some(json!({
                    "outcome": "blocked",
                    "reason": reason,
                    "missing": missing,
                }));
                job.error = None;
                job.transition(JobStage::Blocked, now)?;
                self.save_job(&job)?;
                self.add_event(&job.id, "interpreted", json!({ "outcome": "blocked" }))?;
            }
        }
        Ok(job)
    }

    /// Applies a contract edit while a job awaits approval.
    pub fn edit_contract(
        &self,
        job_id: &str,
        inputs: Vec<ContractItemInput>,
    ) -> GoofResult<ContractEdit> {
        let _guard = self.lock();
        let mut job = self.load_job(job_id)?;
        if job.stage != JobStage::AwaitingContract {
            return Err(GoofError::new(
                "invalid_state",
                "a contract can only be edited while it awaits approval",
            )
            .with_path("stage"));
        }
        let contract = job.contract.clone().ok_or_else(|| {
            GoofError::new("invalid_job", "the job has no contract to edit").with_path(job_id)
        })?;
        let edit = apply_edit(&contract, inputs)?;
        if edit.changed() {
            job.contract_revision = edit.contract.revision;
            job.contract = Some(edit.contract.clone());
            job.updated_at = now_ms();
            self.save_job(&job)?;
            self.add_event(
                &job.id,
                "contract_edited",
                json!({
                    "revision": edit.contract.revision,
                    "changedIds": edit.changed_ids,
                    "addedIds": edit.added_ids,
                    "removedIds": edit.removed_ids,
                }),
            )?;
        }
        Ok(edit)
    }

    /// Approves the current contract and moves the job to acceptance.
    pub fn approve_contract(&self, job_id: &str) -> GoofResult<CreationJob> {
        let _guard = self.lock();
        let mut job = self.load_job(job_id)?;
        if job.stage != JobStage::AwaitingContract {
            return Err(GoofError::new(
                "invalid_state",
                "only a contract awaiting approval can be approved",
            )
            .with_path("stage"));
        }
        let contract = job.contract.clone().ok_or_else(|| {
            GoofError::new("invalid_job", "the job has no contract to approve").with_path(job_id)
        })?;
        let now = now_ms();
        let approved = contract.approve(now)?;
        job.contract = Some(approved);
        job.transition(JobStage::Accepting, now)?;
        job.updated_at = now;
        self.save_job(&job)?;
        self.add_event(
            &job.id,
            "contract_approved",
            json!({ "revision": job.contract_revision }),
        )?;
        Ok(job)
    }

    /// Applies a narrower description from a blocked proposal and re-enters interpretation.
    pub fn choose_narrow(&self, job_id: &str) -> GoofResult<CreationJob> {
        let _guard = self.lock();
        let mut job = self.load_job(job_id)?;
        if job.stage != JobStage::Blocked {
            return Err(
                GoofError::new("invalid_state", "there is no narrower proposal to choose")
                    .with_path("stage"),
            );
        }
        let result = job.result.clone().unwrap_or(Value::Null);
        if result.get("outcome").and_then(Value::as_str) != Some("narrow") {
            return Err(GoofError::new(
                "invalid_state",
                "this job has no narrower proposal to choose",
            )
            .with_path("result"));
        }
        let buildable = result
            .get("buildable")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let description = validate_description(buildable)?;
        let now = now_ms();
        job.description = description;
        job.contract = None;
        job.contract_revision = 0;
        job.result = None;
        job.error = None;
        job.transition(JobStage::Interpreting, now)?;
        self.save_job(&job)?;
        self.add_event(&job.id, "narrowed", json!({ "stage": "interpreting" }))?;
        Ok(job)
    }

    /// Cancels a non-terminal creation job.
    pub fn cancel_job(&self, job_id: &str) -> GoofResult<CreationJob> {
        let _guard = self.lock();
        let mut job = self.load_job(job_id)?;
        if job.stage.is_terminal() {
            return Err(
                GoofError::new("conflict", "the creation job has already finished")
                    .with_path("stage"),
            );
        }
        let now = now_ms();
        job.transition(JobStage::Cancelled, now)?;
        self.save_job(&job)?;
        self.add_event(&job.id, "cancelled", json!({ "stage": "cancelled" }))?;
        Ok(job)
    }

    /// Resumes an interrupted job at its saved stage.
    pub fn resume_job(&self, job_id: &str) -> GoofResult<CreationJob> {
        let _guard = self.lock();
        let mut job = self.load_job(job_id)?;
        if job.stage != JobStage::Interrupted {
            return Err(GoofError::new(
                "invalid_state",
                "only an interrupted creation job can resume",
            )
            .with_path("stage"));
        }
        let previous = job
            .result
            .as_ref()
            .and_then(|value| value.get("interruptedStage"))
            .and_then(Value::as_str)
            .and_then(JobStage::parse)
            .filter(|stage| !stage.is_terminal())
            .unwrap_or(JobStage::Interpreting);
        let now = now_ms();
        job.result = None;
        job.error = None;
        job.transition(previous, now)?;
        self.save_job(&job)?;
        self.add_event(&job.id, "resumed", json!({ "stage": previous.as_str() }))?;
        Ok(job)
    }

    /// Reads one creation job.
    pub fn job(&self, job_id: &str) -> GoofResult<CreationJob> {
        self.load_job(job_id)
    }

    /// Lists every creation job, oldest first.
    pub fn jobs(&self) -> GoofResult<Vec<CreationJob>> {
        let mut jobs = Vec::new();
        for record in self.storage().creation_jobs()? {
            jobs.push(CreationJob::from_record(record)?);
        }
        Ok(jobs)
    }

    /// Lists one job's events, oldest first.
    pub fn events(&self, job_id: &str) -> GoofResult<Vec<CreationEvent>> {
        let records = self.storage().creation_events(job_id)?;
        let mut events = Vec::new();
        for record in records {
            events.push(CreationEvent::from_record(record)?);
        }
        Ok(events)
    }

    /// Stores a contract snapshot for an accepted goof version.
    pub fn store_contract_for_goof(
        &self,
        goof_id: &str,
        version: &str,
        contract: &Contract,
    ) -> GoofResult<()> {
        let mut stored = contract.clone();
        if stored.goof_id.is_none() {
            stored.goof_id = Some(goof_id.to_string());
        }
        let now = now_ms();
        let record = GoofContractRecord {
            goof_id: goof_id.to_string(),
            version: version.to_string(),
            revision: i64::from(stored.revision),
            contract_json: serde_json::to_string(&stored)?,
            acceptance_digest: stored.acceptance_digest.clone(),
            acceptance_source: stored.acceptance_source.clone(),
            created_at: now,
            updated_at: now,
        };
        self.storage().upsert_goof_contract(&record)?;
        Ok(())
    }

    /// Lists the contract snapshots of a goof.
    pub fn contracts_for_goof(&self, goof_id: &str) -> GoofResult<Vec<(String, Contract)>> {
        let mut out = Vec::new();
        for record in self.storage().goof_contracts(goof_id)? {
            let contract: Contract = serde_json::from_str(&record.contract_json)?;
            out.push((record.version, contract));
        }
        Ok(out)
    }

    /// Reads the latest contract snapshot of a goof.
    pub fn latest_contract_for_goof(&self, goof_id: &str) -> GoofResult<Option<Contract>> {
        let Some(record) = self.storage().latest_goof_contract(goof_id)? else {
            return Ok(None);
        };
        Ok(Some(serde_json::from_str(&record.contract_json)?))
    }

    /// Freezes acceptance on a job contract (foundation helper for the acceptance worker).
    pub fn freeze_acceptance(&self, job_id: &str, source: &str) -> GoofResult<CreationJob> {
        let _guard = self.lock();
        let mut job = self.load_job(job_id)?;
        if job.stage != JobStage::Accepting {
            return Err(GoofError::new(
                "invalid_state",
                "acceptance can only be frozen while accepting",
            )
            .with_path("stage"));
        }
        let contract = job.contract.clone().ok_or_else(|| {
            GoofError::new("invalid_job", "the job has no approved contract").with_path(job_id)
        })?;
        let frozen = acceptance::freeze(&contract, source)?;
        job.contract_revision = frozen.revision;
        job.contract = Some(frozen);
        job.updated_at = now_ms();
        self.save_job(&job)?;
        self.add_event(
            &job.id,
            "acceptance_frozen",
            json!({ "revision": job.contract_revision }),
        )?;
        Ok(job)
    }
}

/// Registers the creation methods on the test channel.
pub fn register_test_methods(
    registry: &mut crate::test_rpc::MethodRegistry,
    service: CreationService,
) {
    use crate::test_rpc::RpcError;

    fn to_rpc(error: GoofError) -> RpcError {
        RpcError {
            tag: error.tag,
            message: error.message.to_string(),
            path: error.path.map(|path| path.to_string()),
            retryable: error.retryable,
        }
    }

    fn parse<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, RpcError> {
        serde_json::from_value(value)
            .map_err(|error| RpcError::new("invalid_request", error.to_string()))
    }

    fn param_str(params: &Option<Value>, key: &str) -> Result<String, RpcError> {
        params
            .as_ref()
            .and_then(|value| value.get(key))
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| {
                let mut error = RpcError::new("invalid_request", format!("{key} is required"));
                error.path = Some(key.to_string());
                error
            })
    }

    fn param_value(params: &Option<Value>, key: &str) -> Result<Value, RpcError> {
        params
            .as_ref()
            .and_then(|value| value.get(key))
            .cloned()
            .ok_or_else(|| {
                let mut error = RpcError::new("invalid_request", format!("{key} is required"));
                error.path = Some(key.to_string());
                error
            })
    }

    {
        let service = service.clone();
        registry.register("creation.start", move |params| {
            let request: StartCreationRequest = parse(params.unwrap_or_else(|| json!({})))?;
            serde_json::to_value(service.start_creation(request).map_err(to_rpc)?)
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.get", move |params| {
            let job_id = param_str(&params, "jobId")?;
            serde_json::to_value(service.job(&job_id).map_err(to_rpc)?)
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.list", move |_params| {
            let jobs = service.jobs().map_err(to_rpc)?;
            serde_json::to_value(json!({ "jobs": jobs }))
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.events", move |params| {
            let job_id = param_str(&params, "jobId")?;
            let events = service.events(&job_id).map_err(to_rpc)?;
            serde_json::to_value(json!({ "events": events }))
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.applyInterpret", move |params| {
            let job_id = param_str(&params, "jobId")?;
            let value = params
                .as_ref()
                .and_then(|params| params.get("answer").or_else(|| params.get("result")))
                .cloned()
                .ok_or_else(|| RpcError::new("invalid_request", "answer is required"))?;
            let answer: InterpretAnswer = parse(value)?;
            serde_json::to_value(service.apply_interpret(&job_id, answer).map_err(to_rpc)?)
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.edit", move |params| {
            let job_id = param_str(&params, "jobId")?;
            let mut value = param_value(&params, "items")?;
            let items: Vec<ContractItemInput> = parse(value.take())
                .map_err(|_| RpcError::new("invalid_request", "items must be an array"))?;
            serde_json::to_value(service.edit_contract(&job_id, items).map_err(to_rpc)?)
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.approve", move |params| {
            let job_id = param_str(&params, "jobId")?;
            serde_json::to_value(service.approve_contract(&job_id).map_err(to_rpc)?)
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.narrow", move |params| {
            let job_id = param_str(&params, "jobId")?;
            serde_json::to_value(service.choose_narrow(&job_id).map_err(to_rpc)?)
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.cancel", move |params| {
            let job_id = param_str(&params, "jobId")?;
            serde_json::to_value(service.cancel_job(&job_id).map_err(to_rpc)?)
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.resume", move |params| {
            let job_id = param_str(&params, "jobId")?;
            serde_json::to_value(service.resume_job(&job_id).map_err(to_rpc)?)
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.contract", move |params| {
            let job_id = param_str(&params, "jobId")?;
            let job = service.job(&job_id).map_err(to_rpc)?;
            serde_json::to_value(json!({ "contract": job.contract }))
                .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
    {
        let service = service.clone();
        registry.register("creation.freezeAcceptance", move |params| {
            let job_id = param_str(&params, "jobId")?;
            let source = param_str(&params, "source")?;
            serde_json::to_value(
                service
                    .freeze_acceptance(&job_id, &source)
                    .map_err(to_rpc)?,
            )
            .map_err(|error| RpcError::new("invalid_json", error.to_string()))
        });
    }
}
