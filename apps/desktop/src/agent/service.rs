//! The public face of the agent: one service the UI, the core
//! and the test channel call.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::core::AppCore;
use crate::goofs::locks::Locks;
use crate::goofs::service::GoofService;
use crate::storage::{
    MessageRecord, SessionRecord, insert_message, now_ms, upsert_session_record, upsert_setting,
};

use super::codemode::{
    self, CodeModeBatch, CodeModeContext, CodeModeEnvelope, CodeModeOutcome, CodeModeStatus,
    Verdict, build_stamp,
};
use super::error::{AgentError, AgentResult};
use super::model::{
    AgentModelBroker, AgentModelRequest, AgentModelResponse, AgentModelTurn, FakeModelBroker,
};
use super::permissions::{ACTION_FINISH, PermissionPolicy};
use super::session::{
    ApprovalDecision, MessageRole, PendingApproval, QueuedMessage, Session, SessionKind,
    SessionMessage, SessionStatus, TurnContext,
};
use super::snapshots::{DiffReport, SnapshotStore, UndoOutcome};
use super::tools::{
    BuildScope, MAX_TOOL_OUTPUT_BYTES, ToolContext, ToolOutcome, WorkspaceTool, WorkspaceTools,
    truncate_tool_output,
};

/// The settings prefix of a pending decision.
pub const PENDING_PREFIX: &str = "agent.approval.";
/// The settings prefix of the queue of a session.
pub const QUEUE_PREFIX: &str = "agent.queue.";
/// The settings prefix of the turn state of a session.
pub const TURN_PREFIX: &str = "agent.turn.";
/// The label prefix of a codemode snapshot.
pub const CODEMODE_LABEL: &str = "codemode:";
/// The settings prefix of a build session budget.
pub const BUDGET_PREFIX: &str = "agent.budget.";
/// The settings prefix of a build session finish report.
pub const FINISH_PREFIX: &str = "agent.finish.";
/// The retryable model failures one call may retry.
const AGENT_MODEL_RETRIES: u32 = 2;
/// The pause before a model retry, multiplied by the attempt.
const AGENT_RETRY_DELAY_MS: u64 = 50;
/// The guidance sent after a response cut off by the output limit.
const CONTINUE_AFTER_OUTPUT_LIMIT: &str = "Your last response hit the output token limit (stop reason: length). Do not apologize, recap, or repeat yourself. Break the remaining work into smaller pieces.";

/// Metadata about the model request context recorded with each call.
struct ModelCallMeta {
    history_messages: usize,
    history_chars: usize,
    system_chars: usize,
    tools_count: usize,
}

/// The step and output-token limits of one budgeted build session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnLimits {
    pub max_steps: u32,
    pub max_output_tokens: u64,
}

/// The durable counters of a budgeted session.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BudgetState {
    pub steps: u32,
    pub output_tokens: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped: Option<String>,
}

/// How a scoped build session is confined.
pub struct BuildConfig {
    pub root: PathBuf,
    pub scope: BuildScope,
    pub locked_paths: Vec<String>,
    pub allowed_tools: Vec<String>,
    pub limits: TurnLimits,
    pub system_prompt: Option<String>,
}

/// What one turn of a session produced.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionTurn {
    pub session_id: String,
    pub status: SessionStatus,
    /// The messages the turn appended.
    pub messages: Vec<SessionMessage>,
    /// The decisions the turn waits for.
    pub pending: Vec<PendingApproval>,
    /// The codemode batches the turn started.
    pub codemodes: Vec<CodeModeBatch>,
    /// Why a budgeted turn stopped early: "step_budget" or "token_budget".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped: Option<String>,
}

/// One pending decision as it is stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingRecord {
    pending: PendingApproval,
    #[serde(default)]
    decided: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    decision: Option<String>,
}

/// One codemode batch as it is stored.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct CodeModeRecord {
    status: CodeModeStatus,
    envelope: CodeModeEnvelope,
    #[serde(default)]
    created_at: i64,
}

// Only a scoped draft's deterministic failures are reusable. Delivery always runs its own verifier.
struct FailedCheck {
    tree: String,
    report: Value,
    repeats: u32,
}

impl FailedCheck {
    fn new(tree: String, outcome: &ToolOutcome) -> Option<Self> {
        let value = outcome.value.as_ref()?;
        let checks = &value["checks"];
        if !outcome.ok || value["ok"] != false || checks["sidecar"] != "ok" {
            return None;
        }
        let diagnostic = ["validate", "typecheck", "lint"].iter().find_map(|name| {
            let check = &checks[*name];
            (check["ok"] == false)
                .then(|| json!({"check":name,"diagnostic":check["diagnostics"].get(0)}))
        });
        let test = value["tests"].as_array().and_then(|tests| {
            tests
                .iter()
                .find(|test| test["status"] == "failed" && value["testHost"] == "ok")
        });
        let initial = value["errors"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .any(|e| {
                e.starts_with("state_schema_type at ")
                    || e.starts_with("initial_state_not_static:")
                    || e.starts_with("invalid_initial_state at ")
            });
        if !initial && diagnostic.is_none() && test.is_none() {
            return None;
        }
        let report = json!({
            "ok":false,"status":value["status"],"goofId":value["goofId"],"candidateId":value["candidateId"],
            "diagnostic":diagnostic,"failedScenario":test,"errors":value["errors"].as_array().into_iter().flatten().take(2).collect::<Vec<_>>(),
            "next":"The source is unchanged. Fix this failure before checking again. Another unchanged check stops the build.",
        });
        Some(Self {
            tree,
            report,
            repeats: 0,
        })
    }

    fn reuse(&mut self, tree: &str) -> Option<ToolOutcome> {
        if self.tree != tree {
            return None;
        }
        self.repeats += 1;
        self.report["reused"] = json!(self.repeats);
        Some(ToolOutcome::ok(self.report.clone()))
    }
}

/// The in-memory state of the sessions.
#[derive(Default)]
struct AgentState {
    failed_check: Option<FailedCheck>,
    cancelled: HashMap<String, bool>,
    steers: HashMap<String, String>,
    codemodes: HashMap<String, Arc<CodeModeContext>>,
}

/// The workspace and goof writer locks shared by every agent service in this process.
fn shared_locks() -> Locks {
    static LOCKS: OnceLock<Locks> = OnceLock::new();
    LOCKS.get_or_init(Locks::default).clone()
}

/// The agent: sessions, the workspace tools, the approvals and the codemode batches.
#[derive(Clone)]
pub struct AgentService {
    inner: Arc<Inner>,
}

struct Inner {
    core: AppCore,
    storage: crate::storage::Storage,
    tools: WorkspaceTools,
    snapshots: SnapshotStore,
    policy: PermissionPolicy,
    locks: Locks,
    model: Arc<dyn AgentModelBroker>,
    goofs: Option<GoofService>,
    scope: Option<BuildScope>,
    allowed_tools: Option<Vec<String>>,
    limits: Option<TurnLimits>,
    locked_paths: Vec<String>,
    system_prompt: Option<String>,
    state: Mutex<AgentState>,
}

impl AgentService {
    /// Opens the agent of a core with the deterministic model broker.
    pub fn new(core: &AppCore) -> AgentResult<Self> {
        Self::with_model(core, Arc::new(FakeModelBroker::new()))
    }

    /// Opens the agent with the model broker it calls out to.
    pub fn with_model(core: &AppCore, model: Arc<dyn AgentModelBroker>) -> AgentResult<Self> {
        Self::build(core, model, PermissionPolicy::standard(), None)
    }

    /// Opens the agent with the goof layer it calls out to.
    pub fn with_goofs(core: &AppCore, goofs: GoofService) -> AgentResult<Self> {
        Self::build(
            core,
            Arc::new(FakeModelBroker::new()),
            PermissionPolicy::standard(),
            Some(goofs),
        )
    }

    /// Opens the agent with every part it needs.
    pub fn build(
        core: &AppCore,
        model: Arc<dyn AgentModelBroker>,
        policy: PermissionPolicy,
        goofs: Option<GoofService>,
    ) -> AgentResult<Self> {
        let paths = core.paths().clone();
        let builtin = crate::goofs::workspace::resolve_builtin(None, &paths.resources);
        let tools = WorkspaceTools::new(&paths.workspace, &paths.root, builtin)?;
        let snapshots = SnapshotStore::new(core.storage().clone());
        Ok(Self {
            inner: Arc::new(Inner {
                core: core.clone(),
                storage: core.storage().clone(),
                tools,
                snapshots,
                policy,
                locks: shared_locks(),
                model,
                goofs,
                scope: None,
                allowed_tools: None,
                limits: None,
                locked_paths: Vec::new(),
                system_prompt: None,
                state: Mutex::new(AgentState::default()),
            }),
        })
    }

    /// Opens a build session confined to a staged candidate source.
    pub fn build_scoped(
        core: &AppCore,
        model: Arc<dyn AgentModelBroker>,
        policy: PermissionPolicy,
        goofs: Option<GoofService>,
        config: BuildConfig,
    ) -> AgentResult<Self> {
        let paths = core.paths().clone();
        let tools = WorkspaceTools::new(&config.root, &paths.root, None)?;
        let snapshots = SnapshotStore::new(core.storage().clone());
        Ok(Self {
            inner: Arc::new(Inner {
                core: core.clone(),
                storage: core.storage().clone(),
                tools,
                snapshots,
                policy,
                locks: shared_locks(),
                model,
                goofs,
                scope: Some(config.scope),
                allowed_tools: Some(config.allowed_tools),
                limits: Some(config.limits),
                locked_paths: config.locked_paths,
                system_prompt: config.system_prompt,
                state: Mutex::new(AgentState::default()),
            }),
        })
    }

    fn load_budget(&self, session_id: &str) -> AgentResult<BudgetState> {
        let key = format!("{BUDGET_PREFIX}{session_id}");
        let Some(raw) = self.inner.storage.setting(&key)? else {
            return Ok(BudgetState::default());
        };
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    fn save_budget(&self, session_id: &str, state: &BudgetState) -> AgentResult<()> {
        self.inner.storage.set_setting(
            &format!("{BUDGET_PREFIX}{session_id}"),
            &serde_json::to_string(state)?,
        )?;
        Ok(())
    }

    /// Whether a budgeted build session has no model budget left.
    pub fn budget_exhausted(&self, session_id: &str) -> AgentResult<bool> {
        let Some(limits) = &self.inner.limits else {
            return Ok(false);
        };
        let state = self.load_budget(session_id)?;
        Ok(state.steps >= limits.max_steps || state.output_tokens >= limits.max_output_tokens)
    }

    /// The finish report of the current turn, when it called finish.
    pub fn finish_of(&self, session_id: &str) -> AgentResult<Option<Value>> {
        let key = format!("{FINISH_PREFIX}{session_id}");
        let Some(raw) = self.inner.storage.setting(&key)? else {
            return Ok(None);
        };
        let session = self.session(session_id)?;
        let Some(value) = current_finish_value(&session.messages) else {
            return Ok(None);
        };
        if value.is_null() {
            return Ok(serde_json::from_str(&raw).ok());
        }
        Ok(Some(value))
    }

    /// The core the agent runs in.
    pub fn core(&self) -> &AppCore {
        &self.inner.core
    }

    /// The workspace the tools work on.
    pub fn tools(&self) -> &WorkspaceTools {
        &self.inner.tools
    }

    /// The rules the tools ask.
    pub fn policy(&self) -> &PermissionPolicy {
        &self.inner.policy
    }

    /// The goof layer the tools call.
    pub fn goofs(&self) -> Option<&GoofService> {
        self.inner.goofs.as_ref()
    }

    fn lock(&self) -> MutexGuard<'_, AgentState> {
        self.inner.state.lock().expect("agent state mutex poisoned")
    }

    fn ensure_session_scope(&self, session: &Session) -> AgentResult<()> {
        if session.kind != SessionKind::Build {
            return Ok(());
        }
        let Some(scope) = &self.inner.scope else {
            return Err(AgentError::new(
                "scope_mismatch",
                "a build session can only run in its scoped agent",
            )
            .with_path(session.id.clone()));
        };
        if session.goof_id.as_deref() != Some(scope.goof_id.as_str()) {
            return Err(AgentError::new(
                "scope_mismatch",
                "the build session belongs to another goof scope",
            )
            .with_path(session.id.clone()));
        }
        Ok(())
    }

    // ----- sessions -------------------------------------------------------

    /// Creates a session and stores it.
    pub fn create_session(
        &self,
        kind: SessionKind,
        title: Option<String>,
        model: Option<String>,
    ) -> AgentResult<Session> {
        let id = uuid::Uuid::new_v4().to_string();
        let now = now_ms();
        let session = Session {
            id: id.clone(),
            kind,
            title,
            status: SessionStatus::Idle,
            model,
            goof_id: None,
            messages: Vec::new(),
            created_at: now,
            updated_at: now,
        };
        self.store_session(&session)?;
        Ok(session)
    }

    /// Reads a session with its transcript.
    pub fn session(&self, id: &str) -> AgentResult<Session> {
        let record = self.inner.storage.session(id)?.ok_or_else(|| {
            AgentError::new("not_found", "the session does not exist").with_path(id)
        })?;
        let messages = self
            .inner
            .storage
            .messages(id)?
            .into_iter()
            .map(|message| SessionMessage {
                calls_json: message.calls_json,
                call_id: message.call_id,
                id: message.id,
                session_id: message.session_id,
                role: MessageRole::parse(&message.role).unwrap_or(MessageRole::System),
                content: message.content,
                created_at: message.created_at,
            })
            .collect();
        Ok(Session {
            id: record.id,
            kind: SessionKind::parse(&record.kind).unwrap_or(SessionKind::App),
            title: record.title,
            status: SessionStatus::parse(&record.status).unwrap_or(SessionStatus::Idle),
            model: record.model,
            goof_id: record.goof_id,
            messages,
            created_at: record.created_at,
            updated_at: record.updated_at,
        })
    }

    /// Every session of the profile.
    pub fn list_sessions(&self) -> AgentResult<Vec<Session>> {
        let mut sessions = Vec::new();
        for record in self.session_records()? {
            sessions.push(self.session(&record.id)?);
        }
        Ok(sessions)
    }

    fn session_records(&self) -> AgentResult<Vec<SessionRecord>> {
        let records = self.inner.storage.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, kind, title, status, model, goof_id, created_at, updated_at FROM sessions ORDER BY created_at, id",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(SessionRecord {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    title: row.get(2)?,
                    status: row.get(3)?,
                    model: row.get(4)?,
                    goof_id: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })?;
        Ok(records)
    }

    fn store_session(&self, session: &Session) -> AgentResult<()> {
        self.inner
            .storage
            .upsert_session(&session_record(session))?;
        Ok(())
    }

    /// Binds one session to the goof it creates or changes.
    pub fn bind_session_goof(&self, session_id: &str, goof_id: &str) -> AgentResult<Session> {
        let mut session = self.session(session_id)?;
        session.goof_id = Some(goof_id.to_string());
        self.store_session(&session)?;
        Ok(session)
    }

    fn diagnostic_fields(&self, session_id: &str) -> Value {
        let mut fields = json!({ "sessionId": session_id });
        if let Some(scope) = &self.inner.scope {
            fields["candidateId"] = json!(scope.candidate_id);
        }
        fields
    }

    /// Records one metric or trace step; metrics never fail the turn.
    fn record_step(&self, session_id: &str, kind: &str, payload: Value) {
        if let Ok(json) = serde_json::to_string(&payload) {
            let _ = self
                .inner
                .storage
                .append_agent_step(session_id, kind, &json, now_ms());
        }
    }

    fn append_message(
        &self,
        session_id: &str,
        role: MessageRole,
        content: impl Into<String>,
    ) -> AgentResult<SessionMessage> {
        self.append_turn_message(session_id, role, content.into(), None, None)
    }

    fn prepare_turn_message(
        &self,
        session_id: &str,
        role: MessageRole,
        content: String,
        calls_json: Option<String>,
        call_id: Option<String>,
    ) -> AgentResult<(SessionMessage, MessageRecord)> {
        let mut created_at = now_ms();
        if let Some(last) = self.inner.storage.messages(session_id)?.last()
            && last.created_at >= created_at
        {
            created_at = last.created_at + 1;
        }
        let message = SessionMessage {
            calls_json,
            call_id,
            id: uuid::Uuid::new_v4().to_string(),
            session_id: session_id.to_string(),
            role,
            content,
            created_at,
        };
        let record = MessageRecord {
            calls_json: message.calls_json.clone(),
            call_id: message.call_id.clone(),
            id: message.id.clone(),
            session_id: message.session_id.clone(),
            role: role.as_str().to_string(),
            content: message.content.clone(),
            created_at: message.created_at,
        };
        Ok((message, record))
    }

    fn append_turn_message(
        &self,
        session_id: &str,
        role: MessageRole,
        content: String,
        calls_json: Option<String>,
        call_id: Option<String>,
    ) -> AgentResult<SessionMessage> {
        let (message, record) =
            self.prepare_turn_message(session_id, role, content, calls_json, call_id)?;
        self.inner.storage.append_message(&record)?;
        Ok(message)
    }

    fn append_turn_message_with_turn(
        &self,
        session_id: &str,
        role: MessageRole,
        content: String,
        calls_json: Option<String>,
        call_id: Option<String>,
        turn: &TurnContext,
    ) -> AgentResult<SessionMessage> {
        let (message, record) =
            self.prepare_turn_message(session_id, role, content, calls_json, call_id)?;
        let (key, value) = turn_entry(session_id, turn)?;
        self.inner.storage.with_transaction(|conn| {
            insert_message(conn, &record)?;
            upsert_setting(conn, &key, &value)?;
            Ok(())
        })?;
        Ok(message)
    }

    fn set_status(&self, session_id: &str, status: SessionStatus) -> AgentResult<()> {
        let mut session = self.session(session_id)?;
        session.status = status;
        session.updated_at = now_ms();
        self.store_session(&session)
    }

    fn clear_turn(&self, session_id: &str) -> AgentResult<()> {
        self.save_turn(session_id, &empty_turn(session_id))
    }

    fn commit_terminal_finish(
        &self,
        session_id: &str,
        message: Option<&MessageRecord>,
        finish_value: Option<&Value>,
    ) -> AgentResult<()> {
        let mut session = self.session(session_id)?;
        session.status = SessionStatus::Completed;
        session.updated_at = now_ms();
        let session_record = session_record(&session);
        let (finish_key, finish_json) = finish_entry(session_id, finish_value)?;
        let (turn_key, turn_json) = turn_entry(session_id, &empty_turn(session_id))?;
        let (queue_key, queue_json) = queue_entry(session_id, &[])?;
        self.inner.storage.with_transaction(|conn| {
            if let Some(record) = message {
                insert_message(conn, record)?;
            }
            if let Some(value) = &finish_json {
                upsert_setting(conn, &finish_key, value)?;
            }
            upsert_session_record(conn, &session_record)?;
            upsert_setting(conn, &turn_key, &turn_json)?;
            upsert_setting(conn, &queue_key, &queue_json)?;
            Ok(())
        })?;
        Ok(())
    }

    fn restore_linked_finish(
        &self,
        session_id: &str,
        session: &Session,
    ) -> AgentResult<Option<SessionTurn>> {
        if !matches!(
            session.status,
            SessionStatus::Running | SessionStatus::Completed
        ) {
            return Ok(None);
        }
        let Some(finish_value) = linked_finish_value(&session.messages) else {
            return Ok(None);
        };
        self.commit_terminal_finish(session_id, None, Some(&finish_value))?;
        Ok(Some(SessionTurn {
            session_id: session_id.to_string(),
            status: SessionStatus::Completed,
            messages: Vec::new(),
            pending: Vec::new(),
            codemodes: Vec::new(),
            stopped: None,
        }))
    }

    // ----- messages -------------------------------------------------------

    /// Sends a message to a session and runs the turn it starts.
    pub fn send_message(&self, session_id: &str, content: &str) -> AgentResult<SessionTurn> {
        let session = self.session(session_id)?;
        self.ensure_session_scope(&session)?;
        self.lock().cancelled.remove(session_id);
        self.append_message(session_id, MessageRole::User, content)?;
        self.set_status(session_id, SessionStatus::Running)?;
        self.run_turn_checked(session_id, content.to_string(), Vec::new(), 0)
    }

    /// Queues a message; a queued message runs when the session is free again.
    pub fn queue_message(&self, session_id: &str, content: &str) -> AgentResult<QueuedMessage> {
        let session = self.session(session_id)?;
        self.ensure_session_scope(&session)?;
        let message = QueuedMessage {
            id: uuid::Uuid::new_v4().to_string(),
            session_id: session_id.to_string(),
            content: content.to_string(),
            queued_at: now_ms(),
        };
        let free = matches!(
            session.status,
            SessionStatus::Idle
                | SessionStatus::Completed
                | SessionStatus::Cancelled
                | SessionStatus::Failed
        );
        if free {
            self.lock().cancelled.remove(session_id);
            self.append_message(session_id, MessageRole::User, content)?;
            self.set_status(session_id, SessionStatus::Running)?;
            self.run_turn_checked(session_id, content.to_string(), Vec::new(), 0)?;
            return Ok(message);
        }
        let mut queue = self.queue(session_id)?;
        queue.push(message.clone());
        self.store_queue(session_id, &queue)?;
        Ok(message)
    }

    /// Cancels a session: the queue is dropped and the turn stops at the next boundary.
    pub fn cancel_session(&self, session_id: &str) -> AgentResult<SessionStatus> {
        let _ = self.session(session_id)?;
        self.lock().cancelled.insert(session_id.to_string(), true);
        if let Some(context) = self.lock().codemodes.get(session_id).cloned() {
            context.cancel();
        }
        self.store_queue(session_id, &[])?;
        self.clear_turn(session_id)?;
        self.cancel_pending_for_session(session_id)?;
        for (codemode_id, status, _, _) in self.codemode_records(session_id)? {
            if matches!(
                status,
                CodeModeStatus::AwaitingApproval | CodeModeStatus::Running
            ) {
                self.cancel_codemode(&codemode_id)?;
            }
        }
        self.set_status(session_id, SessionStatus::Cancelled)?;
        Ok(SessionStatus::Cancelled)
    }

    /// Steers a running session: the text joins the transcript and the next model call.
    pub fn steer_session(&self, session_id: &str, content: &str) -> AgentResult<()> {
        let session = self.session(session_id)?;
        self.ensure_session_scope(&session)?;
        self.append_message(session_id, MessageRole::User, content)?;
        self.lock()
            .steers
            .insert(session_id.to_string(), content.to_string());
        Ok(())
    }

    /// Resumes a session at its saved turn boundary; pending decisions stay pending until decided.
    pub fn resume(&self, session_id: &str) -> AgentResult<SessionTurn> {
        let started = Instant::now();
        let result = self.resume_inner(session_id);
        let mut fields = self.diagnostic_fields(session_id);
        if let Some(object) = fields.as_object_mut() {
            object.insert(
                "durationMs".to_string(),
                json!(started.elapsed().as_millis() as u64),
            );
            match &result {
                Ok(turn) => {
                    object.insert("outcome".to_string(), json!("ok"));
                    let category = if turn.status == SessionStatus::WaitingApproval {
                        "waiting_approval"
                    } else if !turn.messages.is_empty() {
                        "resumed"
                    } else {
                        turn.status.as_str()
                    };
                    object.insert("category".to_string(), json!(category));
                    object.insert("status".to_string(), json!(turn.status.as_str()));
                    if let Some(stopped) = &turn.stopped {
                        let stopped = match stopped.as_str() {
                            "step_budget" => "step_budget",
                            "token_budget" => "token_budget",
                            _ => "other",
                        };
                        object.insert("stopped".to_string(), json!(stopped));
                    }
                }
                Err(error) => {
                    object.insert("outcome".to_string(), json!("error"));
                    object.insert(
                        "category".to_string(),
                        json!(safe_error_label(error.tag.as_str())),
                    );
                }
            }
        }
        crate::diagnostics::record("agent.recovery", fields);
        result
    }

    fn resume_inner(&self, session_id: &str) -> AgentResult<SessionTurn> {
        let session = self.session(session_id)?;
        self.ensure_session_scope(&session)?;
        let pending = self.pending_approvals(Some(session_id))?;
        if let Some(first) = pending.first() {
            if let Some(codemode_id) = &first.codemode_id {
                if let Some((_, _, _, envelope)) = self
                    .codemode_records_all()?
                    .into_iter()
                    .find(|(id, _, _, _)| id == codemode_id)
                    && !envelope.is_current()
                {
                    self.expire_codemode(session_id, codemode_id, &envelope)?;
                    return Err(AgentError::new(
                        "codemode_expired",
                        "the codemode snapshot belongs to another build and does not resume",
                    )
                    .with_path(codemode_id.clone()));
                }
                let codemodes = self
                    .codemode_list(Some(session_id))?
                    .into_iter()
                    .filter(|batch| &batch.id == codemode_id)
                    .collect();
                return Ok(SessionTurn {
                    session_id: session_id.to_string(),
                    status: SessionStatus::WaitingApproval,
                    messages: Vec::new(),
                    pending,
                    codemodes,
                    stopped: None,
                });
            }
            let turn = self.load_turn(session_id)?;
            if turn.approval_id.as_ref() != Some(&first.id)
                || turn.batch.get(turn.index) != Some(&first.tool)
            {
                return Err(AgentError::new(
                    "invalid_turn",
                    "the saved turn does not match the pending decision",
                ));
            }
            Ok(SessionTurn {
                session_id: session_id.into(),
                status: SessionStatus::WaitingApproval,
                messages: Vec::new(),
                pending,
                codemodes: Vec::new(),
                stopped: None,
            })
        } else {
            if let Some(turn) = self.restore_linked_finish(session_id, &session)? {
                return Ok(turn);
            }
            let turn = self.load_turn(session_id)?;
            if turn.executing {
                let Some(last) = session.messages.last() else {
                    return Err(AgentError::new("invalid_turn", "missing session history"));
                };
                if last.call_id.is_none()
                    || last.call_id.as_ref() != turn.native_ids.get(turn.index)
                {
                    return Err(AgentError::new(
                        "uncertain_tool_result",
                        "check the workspace before continuing; the interrupted action may have completed",
                    ));
                }
                let index = turn.index + 1;
                return if index < turn.batch.len() {
                    self.run_turn_checked(session_id, String::new(), turn.batch, index)
                } else {
                    self.clear_turn(session_id)?;
                    self.run_turn_checked(session_id, String::new(), Vec::new(), 0)
                };
            }
            if !turn.batch.is_empty() && turn.index < turn.batch.len() {
                self.lock().cancelled.remove(session_id);
                self.set_status(session_id, SessionStatus::Running)?;
                self.run_turn_checked(session_id, String::new(), turn.batch, turn.index)
            } else if let Some(next) = self.take_queued_head(session_id)? {
                self.lock().cancelled.remove(session_id);
                self.append_message(session_id, MessageRole::User, &next.content)?;
                self.set_status(session_id, SessionStatus::Running)?;
                self.run_turn_checked(session_id, next.content, Vec::new(), 0)
            } else {
                Ok(SessionTurn {
                    session_id: session_id.to_string(),
                    status: session.status,
                    messages: Vec::new(),
                    pending: Vec::new(),
                    codemodes: Vec::new(),
                    stopped: None,
                })
            }
        }
    }

    fn take_queued_head(&self, session_id: &str) -> AgentResult<Option<QueuedMessage>> {
        let mut queue = self.queue(session_id)?;
        if queue.is_empty() {
            return Ok(None);
        }
        let next = queue.remove(0);
        self.store_queue(session_id, &queue)?;
        Ok(Some(next))
    }

    // ----- the turn -------------------------------------------------------

    fn run_turn(
        &self,
        session_id: &str,
        prompt: String,
        batch: Vec<WorkspaceTool>,
        index: usize,
    ) -> AgentResult<SessionTurn> {
        let mut messages = Vec::new();
        let mut pending = Vec::new();
        let mut codemodes = Vec::new();
        let mut native_ids = if batch.is_empty() {
            Vec::new()
        } else {
            self.load_turn(session_id)?.native_ids
        };
        let mut batch = batch;
        let mut index = index;
        let mut prompt = prompt;
        let mut length_continuations = 0u32;
        let mut model_calls = 0u32;
        let turn_started = Instant::now();
        loop {
            if self.take_cancel(session_id) {
                self.set_status(session_id, SessionStatus::Cancelled)?;
                self.clear_turn(session_id)?;
                return Ok(SessionTurn {
                    session_id: session_id.to_string(),
                    status: SessionStatus::Cancelled,
                    messages,
                    pending,
                    codemodes,
                    stopped: None,
                });
            }
            if let Some(steer) = self.take_steer(session_id) {
                prompt = steer;
            }
            if !batch.is_empty() {
                let tool = batch
                    .get(index)
                    .ok_or_else(|| AgentError::new("invalid_turn", "invalid saved tool index"))?
                    .clone();
                let call_id = native_ids.get(index).cloned();
                if !native_ids.is_empty() {
                    if native_ids.len() != batch.len() {
                        return Err(AgentError::new(
                            "invalid_turn",
                            "tool batch does not match stored IDs",
                        ));
                    }
                    self.save_turn(
                        session_id,
                        &TurnContext {
                            session_id: session_id.into(),
                            batch: batch.clone(),
                            index,
                            native_ids: native_ids.clone(),
                            executing: true,
                            approval_id: None,
                            cancelled: false,
                        },
                    )?;
                }
                let tool_started = Instant::now();
                match self.run_tool(session_id, &tool)? {
                    ToolFlow::Done(outcome) => {
                        let result_text = tool_result_json(&tool, &outcome);
                        self.record_step(
                            session_id,
                            "tool_call",
                            tool_trace(
                                &tool,
                                &outcome,
                                tool_started.elapsed().as_millis() as u64,
                                result_text.len(),
                            ),
                        );
                        if matches!(tool, WorkspaceTool::Finish { .. }) && outcome.ok {
                            let (message, record) = self.prepare_turn_message(
                                session_id,
                                MessageRole::Tool,
                                result_text,
                                None,
                                call_id,
                            )?;
                            self.commit_terminal_finish(
                                session_id,
                                Some(&record),
                                outcome.value.as_ref(),
                            )?;
                            messages.push(message);
                            return Ok(SessionTurn {
                                session_id: session_id.to_string(),
                                status: SessionStatus::Completed,
                                messages,
                                pending,
                                codemodes,
                                stopped: None,
                            });
                        }
                        messages.push(self.append_turn_message(
                            session_id,
                            MessageRole::Tool,
                            result_text,
                            None,
                            call_id,
                        )?);
                        index += 1;
                        if index >= batch.len() {
                            batch = Vec::new();
                            index = 0;
                            prompt = String::new();
                        }
                        continue;
                    }
                    ToolFlow::Waiting(approval) => {
                        self.record_step(
                            session_id,
                            "tool_waiting",
                            json!({
                                "tool": tool.action(),
                                "resource": tool.resource(),
                                "durationMs": tool_started.elapsed().as_millis() as u64,
                            }),
                        );
                        pending.push(approval.clone());
                        self.save_turn(
                            session_id,
                            &TurnContext {
                                session_id: session_id.to_string(),
                                batch: batch.clone(),
                                native_ids: native_ids.clone(),
                                executing: false,
                                index,
                                approval_id: Some(approval.id.clone()),
                                cancelled: false,
                            },
                        )?;
                        self.set_status(session_id, SessionStatus::WaitingApproval)?;
                        return Ok(SessionTurn {
                            session_id: session_id.to_string(),
                            status: SessionStatus::WaitingApproval,
                            messages,
                            pending,
                            codemodes,
                            stopped: None,
                        });
                    }
                    ToolFlow::Denied(outcome) => {
                        let result_text = tool_result_json(&tool, &outcome);
                        self.record_step(
                            session_id,
                            "tool_call",
                            tool_trace(
                                &tool,
                                &outcome,
                                tool_started.elapsed().as_millis() as u64,
                                result_text.len(),
                            ),
                        );
                        messages.push(self.append_turn_message(
                            session_id,
                            MessageRole::Tool,
                            result_text,
                            None,
                            call_id,
                        )?);
                        index += 1;
                        if index >= batch.len() {
                            batch = Vec::new();
                            index = 0;
                            prompt = String::new();
                        }
                        continue;
                    }
                }
            }
            // Close every native tool/result pair before stopping a stalled batch.
            self.stop_if_stalled()?;
            let mut tools_enabled = true;
            let mut call_prompt = prompt.clone();
            if let Some(limits) = self.inner.limits.clone() {
                let state = self.load_budget(session_id)?;
                if state.steps >= limits.max_steps
                    || state.output_tokens >= limits.max_output_tokens
                {
                    let reason = state.stopped.clone().unwrap_or_else(|| {
                        if state.output_tokens >= limits.max_output_tokens {
                            "token_budget".to_string()
                        } else {
                            "step_budget".to_string()
                        }
                    });
                    self.save_budget(
                        session_id,
                        &BudgetState {
                            steps: state.steps,
                            output_tokens: state.output_tokens,
                            stopped: Some(reason.clone()),
                        },
                    )?;
                    self.set_status(session_id, SessionStatus::Completed)?;
                    self.clear_turn(session_id)?;
                    return Ok(SessionTurn {
                        session_id: session_id.to_string(),
                        status: SessionStatus::Completed,
                        messages,
                        pending,
                        codemodes,
                        stopped: Some(reason),
                    });
                }
                if state.steps + 1 >= limits.max_steps {
                    tools_enabled = false;
                    let final_note = "This is the final allowed step. Reply with a brief summary of what you did and any caveats. Do not call tools.";
                    if call_prompt.trim().is_empty() {
                        call_prompt = final_note.to_string();
                    } else {
                        call_prompt.push_str("\n\n");
                        call_prompt.push_str(final_note);
                    }
                }
            }
            let model_started = Instant::now();
            if self.inner.limits.is_none() && model_calls >= 24 {
                return Err(AgentError::new(
                    "step_budget",
                    "the session reached its turn limit",
                ));
            }
            let (response, meta) = self.complete(session_id, &call_prompt, tools_enabled)?;
            model_calls = model_calls.saturating_add(1);
            let mut step = json!({
                "step": model_calls,
                "model": response.model.as_deref(),
                "promptChars": call_prompt.chars().count(),
                "historyMessages": meta.history_messages,
                "toolProtocol": if tools_enabled { "native" } else { "none" },
                "historyChars": meta.history_chars,
                "systemChars": meta.system_chars,
                "toolsCount": meta.tools_count,
                "toolsEnabled": tools_enabled,
                "turnElapsedMs": turn_started.elapsed().as_millis() as u64,
                "estimated": response.estimated,
                "inputTokens": response.input_tokens,
                "outputTokens": response.output_tokens,
                "durationMs": model_started.elapsed().as_millis() as u64,
                "finishReason": response.finish_reason.as_deref(),
                "messageChars": response.message.as_deref().map(str::len).unwrap_or(0),
                "responseChars": response.message.as_deref().map(str::len).unwrap_or(0)
                    + response.tool_calls.iter().map(|tool| serde_json::to_string(tool).map(|text| text.len()).unwrap_or(0)).sum::<usize>(),
                "toolCallCount": response.tool_calls.len(),
                "tools": response.tool_calls.iter().map(|tool| tool.action()).collect::<Vec<_>>(),
                "codemode": response.codemode.is_some(),
            });
            if let Some(cached) = response.cached_input_tokens {
                step["cachedInputTokens"] = json!(cached);
            }
            if let Some(reason) = &response.cache_invalid {
                step["cacheInvalid"] = json!(reason);
            }
            self.record_step(session_id, "model_call", step);
            if let Some(limits) = self.inner.limits.clone() {
                let mut state = self.load_budget(session_id)?;
                state.steps = state.steps.saturating_add(1);
                state.output_tokens = state.output_tokens.saturating_add(response.output_tokens);
                let step_exhausted = state.steps >= limits.max_steps;
                let token_exhausted = state.output_tokens >= limits.max_output_tokens;
                if !tools_enabled || step_exhausted || token_exhausted {
                    let reason = if token_exhausted {
                        "token_budget"
                    } else {
                        "step_budget"
                    };
                    state.stopped = Some(reason.to_string());
                    self.save_budget(session_id, &state)?;
                    if let Some(content) = response.message.filter(|text| !text.is_empty()) {
                        messages.push(self.append_message(
                            session_id,
                            MessageRole::Assistant,
                            content,
                        )?);
                    }
                    self.set_status(session_id, SessionStatus::Completed)?;
                    self.clear_turn(session_id)?;
                    return Ok(SessionTurn {
                        session_id: session_id.to_string(),
                        status: SessionStatus::Completed,
                        messages,
                        pending,
                        codemodes,
                        stopped: Some(reason.to_string()),
                    });
                }
                self.save_budget(session_id, &state)?;
            }
            if response.finish_reason.as_deref() == Some("length") {
                length_continuations += 1;
                if length_continuations > 2 {
                    return Err(AgentError::new(
                        "output_limit",
                        "the model response was still cut off after two continuations",
                    ));
                }
                if let Some(content) = response.message.clone().filter(|text| !text.is_empty()) {
                    messages.push(self.append_message(
                        session_id,
                        MessageRole::Assistant,
                        content,
                    )?);
                }
                prompt = CONTINUE_AFTER_OUTPUT_LIMIT.to_string();
                batch = Vec::new();
                index = 0;
                continue;
            }
            length_continuations = 0;
            if let Some(program) = &response.codemode {
                let batch_outcome = self.start_codemode_inner(session_id, program)?;
                codemodes.push(batch_outcome.clone());
                if batch_outcome.status == CodeModeStatus::AwaitingApproval {
                    pending.extend(self.pending_approvals(Some(session_id))?);
                    self.set_status(session_id, SessionStatus::WaitingApproval)?;
                    return Ok(SessionTurn {
                        session_id: session_id.to_string(),
                        status: SessionStatus::WaitingApproval,
                        messages,
                        pending,
                        codemodes,
                        stopped: None,
                    });
                }
                if batch_outcome.status == CodeModeStatus::Failed {
                    self.set_status(session_id, SessionStatus::Failed)?;
                    self.clear_turn(session_id)?;
                    return Ok(SessionTurn {
                        session_id: session_id.to_string(),
                        status: SessionStatus::Failed,
                        messages,
                        pending,
                        codemodes,
                        stopped: None,
                    });
                }
                if batch_outcome.status == CodeModeStatus::Cancelled {
                    self.set_status(session_id, SessionStatus::Cancelled)?;
                    self.clear_turn(session_id)?;
                    return Ok(SessionTurn {
                        session_id: session_id.to_string(),
                        status: SessionStatus::Cancelled,
                        messages,
                        pending,
                        codemodes,
                        stopped: None,
                    });
                }
                continue;
            }
            if response.tool_calls.is_empty() {
                let content = response.message.unwrap_or_default();
                messages.push(self.append_message(session_id, MessageRole::Assistant, content)?);
                self.lock().cancelled.remove(session_id);
                if let Some(next) = self.take_queued_head(session_id)? {
                    self.append_message(session_id, MessageRole::User, &next.content)?;
                    self.set_status(session_id, SessionStatus::Running)?;
                    let mut turn = self.run_turn(session_id, next.content, Vec::new(), 0)?;
                    turn.messages.append(&mut messages);
                    return Ok(turn);
                }
                self.set_status(session_id, SessionStatus::Completed)?;
                self.clear_turn(session_id)?;
                self.store_queue(session_id, &[])?;
                return Ok(SessionTurn {
                    session_id: session_id.to_string(),
                    status: SessionStatus::Completed,
                    messages,
                    pending,
                    codemodes,
                    stopped: None,
                });
            }
            native_ids = response
                .native_calls
                .iter()
                .map(|call| {
                    call.id
                        .clone()
                        .ok_or_else(|| AgentError::new("model_output", "missing call ID"))
                })
                .collect::<AgentResult<Vec<_>>>()?;
            batch = response.tool_calls;
            index = 0;
            prompt = String::new();
            if !native_ids.is_empty() {
                let turn = TurnContext {
                    session_id: session_id.to_string(),
                    batch: batch.clone(),
                    native_ids: native_ids.clone(),
                    executing: false,
                    index: 0,
                    approval_id: None,
                    cancelled: false,
                };
                messages.push(self.append_turn_message_with_turn(
                    session_id,
                    MessageRole::Assistant,
                    response.message.unwrap_or_default(),
                    Some(serde_json::to_string(&response.native_calls)?),
                    None,
                    &turn,
                )?);
            }
        }
    }

    fn run_turn_checked(
        &self,
        session_id: &str,
        prompt: String,
        batch: Vec<WorkspaceTool>,
        index: usize,
    ) -> AgentResult<SessionTurn> {
        match self.run_turn(session_id, prompt, batch, index) {
            Ok(turn) => Ok(turn),
            Err(error) => {
                let _ = self.append_message(
                    session_id,
                    MessageRole::System,
                    format!("The turn failed: {error}"),
                );
                let _ = self.set_status(session_id, SessionStatus::Failed);
                let _ = self.clear_turn(session_id);
                Err(error)
            }
        }
    }

    fn complete(
        &self,
        session_id: &str,
        prompt: &str,
        tools_enabled: bool,
    ) -> AgentResult<(AgentModelResponse, ModelCallMeta)> {
        let session = self.session(session_id)?;
        let history = model_history(&session.messages)?;
        let history_messages = history.len();
        let history_chars = serde_json::to_string(&history)?.chars().count();
        let tools = if tools_enabled {
            self.inner
                .allowed_tools
                .clone()
                .unwrap_or_else(super::app_tool_names)
        } else {
            Vec::new()
        };
        let tools_count = tools.len();
        let system_chars = self
            .inner
            .system_prompt
            .as_deref()
            .map(|system| system.chars().count())
            .unwrap_or(0);
        let request = AgentModelRequest {
            model_attempt: 1,
            session_id: session_id.to_string(),
            prompt: prompt.to_string(),
            history,
            tools,
            system: self.inner.system_prompt.clone(),
        };
        let mut response = self.complete_model(request)?;
        if response.output_tokens == 0 {
            let estimate = response
                .message
                .as_deref()
                .map(|text| text.chars().count())
                .unwrap_or(0)
                + response
                    .tool_calls
                    .iter()
                    .map(|tool| {
                        serde_json::to_string(tool)
                            .map(|text| text.len())
                            .unwrap_or(0)
                    })
                    .sum::<usize>();
            response.output_tokens = (estimate as u64).div_ceil(4);
            response.estimated |= response.output_tokens > 0;
        }
        Ok((
            response,
            ModelCallMeta {
                history_messages,
                history_chars,
                system_chars,
                tools_count,
            },
        ))
    }

    fn complete_model(&self, mut request: AgentModelRequest) -> AgentResult<AgentModelResponse> {
        let mut attempt = 0u32;
        loop {
            let started = Instant::now();
            let current_attempt = attempt + 1;
            request.model_attempt = current_attempt;
            match self.inner.model.complete(&request) {
                Ok(response) => {
                    let mut fields = self.diagnostic_fields(&request.session_id);
                    if let Some(object) = fields.as_object_mut() {
                        object.insert("attempt".to_string(), json!(current_attempt));
                        object.insert(
                            "durationMs".to_string(),
                            json!(started.elapsed().as_millis() as u64),
                        );
                        let finish_reason = safe_finish_reason(response.finish_reason.as_deref());
                        object.insert("outcome".to_string(), json!("ok"));
                        object.insert("category".to_string(), json!(finish_reason));
                        object.insert("finishReason".to_string(), json!(finish_reason));
                    }
                    crate::diagnostics::record("agent.model.attempt", fields);
                    return Ok(response);
                }
                Err(error) if error.retryable && attempt < AGENT_MODEL_RETRIES => {
                    let duration_ms = started.elapsed().as_millis() as u64;
                    let mut fields = self.diagnostic_fields(&request.session_id);
                    if let Some(object) = fields.as_object_mut() {
                        object.insert("attempt".to_string(), json!(current_attempt));
                        object.insert("durationMs".to_string(), json!(duration_ms));
                        object.insert("outcome".to_string(), json!("error"));
                        object.insert(
                            "category".to_string(),
                            json!(safe_error_label(error.tag.as_str())),
                        );
                        object.insert("retryable".to_string(), json!(error.retryable));
                    }
                    crate::diagnostics::record("agent.model.attempt", fields);
                    attempt += 1;
                    let delay_ms = AGENT_RETRY_DELAY_MS * u64::from(attempt);
                    let mut retry_fields = self.diagnostic_fields(&request.session_id);
                    if let Some(object) = retry_fields.as_object_mut() {
                        object.insert("attempt".to_string(), json!(current_attempt));
                        object.insert("retry".to_string(), json!(attempt));
                        object.insert(
                            "category".to_string(),
                            json!(safe_error_label(error.tag.as_str())),
                        );
                        object.insert("retryable".to_string(), json!(error.retryable));
                        object.insert("delayMs".to_string(), json!(delay_ms));
                        object.insert("durationMs".to_string(), json!(duration_ms));
                    }
                    crate::diagnostics::record("agent.model.retry", retry_fields);
                    self.record_step(
                        &request.session_id,
                        "model_retry",
                        json!({
                            "attempt": attempt,
                            "tag": error.tag,
                            "message": error.message.to_string(),
                            "durationMs": duration_ms,
                        }),
                    );
                    std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                }
                Err(error) => {
                    let duration_ms = started.elapsed().as_millis() as u64;
                    let mut fields = self.diagnostic_fields(&request.session_id);
                    if let Some(object) = fields.as_object_mut() {
                        object.insert("attempt".to_string(), json!(current_attempt));
                        object.insert("durationMs".to_string(), json!(duration_ms));
                        object.insert("outcome".to_string(), json!("error"));
                        object.insert(
                            "category".to_string(),
                            json!(safe_error_label(error.tag.as_str())),
                        );
                        object.insert("retryable".to_string(), json!(error.retryable));
                    }
                    crate::diagnostics::record("agent.model.attempt", fields);
                    self.record_step(
                        &request.session_id,
                        "model_error",
                        json!({
                            "attempt": current_attempt,
                            "tag": error.tag,
                            "message": error.message.to_string(),
                            "retryable": error.retryable,
                            "durationMs": duration_ms,
                        }),
                    );
                    return Err(error);
                }
            }
        }
    }

    fn take_cancel(&self, session_id: &str) -> bool {
        let mut state = self.lock();
        state.cancelled.remove(session_id).is_some()
    }

    fn take_steer(&self, session_id: &str) -> Option<String> {
        let mut state = self.lock();
        state.steers.remove(session_id)
    }

    // ----- the tools ------------------------------------------------------

    fn locked_path(&self, tool: &WorkspaceTool) -> Option<&str> {
        if self.inner.locked_paths.is_empty() {
            return None;
        }
        let paths: Vec<&str> = match tool {
            WorkspaceTool::WriteFile { path, .. }
            | WorkspaceTool::EditFile { path, .. }
            | WorkspaceTool::Delete { path } => {
                vec![path.as_str()]
            }
            WorkspaceTool::Move { from, to } => vec![from.as_str(), to.as_str()],
            _ => Vec::new(),
        };
        paths.into_iter().find_map(|path| {
            let normalized = path.trim_start_matches("./");
            self.inner
                .locked_paths
                .iter()
                .map(String::as_str)
                .find(|locked| {
                    let locked = locked.trim_start_matches("./");
                    locked == normalized
                        || locked
                            .strip_prefix(normalized)
                            .is_some_and(|rest| rest.starts_with('/'))
                })
        })
    }

    fn run_tool(&self, session_id: &str, tool: &WorkspaceTool) -> AgentResult<ToolFlow> {
        let started = Instant::now();
        let result = self.run_tool_inner(session_id, tool);
        let mut fields = self.diagnostic_fields(session_id);
        if let Some(object) = fields.as_object_mut() {
            object.insert("tool".to_string(), json!(tool.action()));
            object.insert(
                "durationMs".to_string(),
                json!(started.elapsed().as_millis() as u64),
            );
            match &result {
                Ok(ToolFlow::Done(outcome)) => {
                    object.insert(
                        "outcome".to_string(),
                        json!(if outcome.ok { "ok" } else { "error" }),
                    );
                    let category = match outcome.tag.as_deref() {
                        Some(tag) => safe_error_label(tag),
                        None if outcome.ok => "ok",
                        None => "tool",
                    };
                    object.insert("category".to_string(), json!(category));
                }
                Ok(ToolFlow::Waiting(_)) => {
                    object.insert("outcome".to_string(), json!("waiting"));
                    object.insert("category".to_string(), json!("approval"));
                }
                Ok(ToolFlow::Denied(outcome)) => {
                    object.insert("outcome".to_string(), json!("denied"));
                    let category = match outcome.tag.as_deref() {
                        Some(tag) => safe_error_label(tag),
                        None => "permission",
                    };
                    object.insert("category".to_string(), json!(category));
                }
                Err(error) => {
                    object.insert("outcome".to_string(), json!("error"));
                    object.insert(
                        "category".to_string(),
                        json!(safe_error_label(error.tag.as_str())),
                    );
                }
            }
        }
        crate::diagnostics::record("agent.tool", fields);
        result
    }

    fn run_tool_inner(&self, session_id: &str, tool: &WorkspaceTool) -> AgentResult<ToolFlow> {
        if let Some(path) = self.locked_path(tool) {
            return Ok(ToolFlow::Denied(ToolOutcome::failed(
                "denied",
                format!("{path} is locked for this build"),
            )));
        }
        let decision = self.inner.policy.decide(tool.action(), &tool.resource());
        match decision {
            crate::runner::GateDecision::Deny => Ok(ToolFlow::Denied(ToolOutcome::failed(
                "denied",
                format!("the permission rules deny {}", tool.action()),
            ))),
            crate::runner::GateDecision::Allow => Ok(ToolFlow::Done(self.run_execute(tool))),
            crate::runner::GateDecision::Ask => {
                let digest = self.inner.tools.digest()?;
                match self.saved_decision(session_id, tool, &digest)? {
                    Some(ApprovalDecision::Allow) => {
                        return Ok(ToolFlow::Done(self.run_execute(tool)));
                    }
                    Some(ApprovalDecision::Deny) => {
                        return Ok(ToolFlow::Denied(ToolOutcome::failed(
                            "denied",
                            format!("the permission rules deny {}", tool.action()),
                        )));
                    }
                    None => {}
                }
                if let Some(existing) =
                    self.pending_approvals(Some(session_id))?
                        .into_iter()
                        .find(|pending| {
                            pending.codemode_id.is_none()
                                && pending.tool == *tool
                                && pending.workspace_digest == digest
                        })
                {
                    return Ok(ToolFlow::Waiting(existing));
                }
                for stale in self.pending_approvals(Some(session_id))? {
                    if stale.codemode_id.is_none()
                        && stale.action == tool.action()
                        && stale.resource == tool.resource()
                    {
                        self.dismiss_pending(&stale.id)?;
                    }
                }
                let approval = PendingApproval {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: session_id.to_string(),
                    action: tool.action().to_string(),
                    resource: tool.resource(),
                    effect: tool.effect().to_string(),
                    reason: None,
                    tool: tool.clone(),
                    batch: Vec::new(),
                    index: 0,
                    workspace_digest: digest,
                    codemode_id: None,
                    effect_id: uuid::Uuid::new_v4().to_string(),
                    requested_at: now_ms(),
                };
                self.save_pending(&approval)?;
                Ok(ToolFlow::Waiting(approval))
            }
        }
    }

    fn run_execute(&self, tool: &WorkspaceTool) -> ToolOutcome {
        match self.execute_tool(tool) {
            Ok(outcome) => outcome,
            Err(error) => ToolOutcome::failed(error.tag, error.message.to_string()),
        }
    }

    /// Runs one tool under the writer lock; a mutating tool is snapshotted first.
    pub fn execute_tool(&self, tool: &WorkspaceTool) -> AgentResult<ToolOutcome> {
        let lock_key = self.inner.tools.lock_key(tool);
        let _guard = self
            .inner
            .locks
            .try_acquire(&lock_key)
            .map_err(AgentError::from)?;
        if tool.mutates() {
            for path in tool.paths() {
                let _ = self.inner.snapshots.capture_file(&self.inner.tools, &path);
            }
        }
        let context = ToolContext {
            tools: &self.inner.tools,
            goofs: self.inner.goofs.as_ref(),
            model: self.inner.model.as_ref(),
            scope: self.inner.scope.as_ref(),
        };
        if matches!(tool, WorkspaceTool::Finish { .. }) {
            self.stop_if_stalled()?;
        }
        if context.scope.is_some()
            && matches!(
                tool,
                WorkspaceTool::ValidateGoof { .. } | WorkspaceTool::TestGoof { .. }
            )
        {
            let tree = self.check_tree()?;
            if let Some(reply) = self
                .lock()
                .failed_check
                .as_mut()
                .and_then(|memo| memo.reuse(&tree))
            {
                return Ok(reply);
            }
            self.lock().failed_check = None;
            let outcome = self.inner.tools.execute(tool, &context)?;
            if let Some(memo) = FailedCheck::new(tree, &outcome)
                && self.check_tree()? == memo.tree
            {
                self.lock().failed_check = Some(memo);
            }
            return Ok(outcome);
        }
        self.inner.tools.execute(tool, &context)
    }

    fn check_tree(&self) -> AgentResult<String> {
        let (tree, _) = crate::goofs::fsutil::tree_sha256_of(
            self.inner.tools.root(),
            crate::goofs::manifest::tree_skip(),
        )?;
        Ok(tree)
    }

    fn stop_if_stalled(&self) -> AgentResult<()> {
        let stalled = self
            .lock()
            .failed_check
            .as_ref()
            .filter(|memo| memo.repeats >= 2)
            .map(|memo| memo.tree.clone());
        if let Some(tree) = stalled
            && self.check_tree()? == tree
        {
            return Err(AgentError::new(
                "stuck",
                "The builder checked the same failing files three times without a change. The draft is saved.",
            ));
        }
        Ok(())
    }

    // ----- the decisions --------------------------------------------------

    /// The decisions a session waits for.
    pub fn pending_approvals(&self, session_id: Option<&str>) -> AgentResult<Vec<PendingApproval>> {
        let mut pending = Vec::new();
        for (key, value) in self.inner.storage.settings()? {
            if !key.starts_with(PENDING_PREFIX) {
                continue;
            }
            let Ok(record) = serde_json::from_str::<PendingRecord>(&value) else {
                continue;
            };
            if record.decided {
                continue;
            }
            if let Some(session_id) = session_id
                && record.pending.session_id != session_id
            {
                continue;
            }
            pending.push(record.pending);
        }
        pending.sort_by(|left, right| {
            left.requested_at
                .cmp(&right.requested_at)
                .then(left.id.cmp(&right.id))
        });
        Ok(pending)
    }

    /// Takes a decision and continues the session that waits for it.
    pub fn approve(
        &self,
        approval_id: &str,
        allow: bool,
        decided_by: Option<String>,
    ) -> AgentResult<SessionTurn> {
        let pending = self
            .pending_approvals(None)?
            .into_iter()
            .find(|approval| approval.id == approval_id)
            .ok_or_else(|| {
                AgentError::new("not_found", "the decision does not exist")
                    .with_path(approval_id.to_string())
            })?;
        let session = self.session(&pending.session_id)?;
        self.ensure_session_scope(&session)?;
        if let Some(codemode_id) = &pending.codemode_id {
            let batch = self.approve_codemode(codemode_id, allow, decided_by)?;
            return Ok(SessionTurn {
                session_id: pending.session_id.clone(),
                status: self.session(&pending.session_id)?.status,
                messages: Vec::new(),
                pending: self.pending_approvals(Some(&pending.session_id))?,
                codemodes: vec![batch],
                stopped: None,
            });
        }
        let turn = self.load_turn(&pending.session_id)?;
        if turn.approval_id.as_deref() != Some(approval_id)
            || turn.batch.get(turn.index) != Some(&pending.tool)
        {
            return Err(AgentError::new(
                "invalid_turn",
                "the approval no longer matches the saved tool batch",
            ));
        }
        let digest = self.inner.tools.digest()?;
        let stale = digest != pending.workspace_digest;
        self.inner
            .storage
            .record_approval(&crate::storage::ApprovalRecord {
                id: pending.id.clone(),
                session_id: Some(pending.session_id.clone()),
                action: pending.action.clone(),
                resource: pending.resource.clone(),
                effect: pending.effect.clone(),
                decision: if allow { "allow" } else { "deny" }.to_string(),
                decided_by: decided_by.clone(),
                decided_at: now_ms(),
            })?;
        if allow && !stale {
            self.inner
                .storage
                .record_consent(&crate::storage::ConsentRecord {
                    id: pending.id.clone(),
                    subject_type: "agent.approval".to_string(),
                    subject_id: pending.session_id.clone(),
                    digest: digest.clone(),
                    action: pending.action.clone(),
                    resource: pending.resource.clone(),
                    effect: pending.effect.clone(),
                    granted_at: now_ms(),
                })?;
        }
        self.mark_pending_decided(&pending.id, allow)?;
        let (batch, index) = (turn.batch, turn.index);
        self.set_status(&pending.session_id, SessionStatus::Running)?;
        self.run_turn_checked(&pending.session_id, String::new(), batch, index)
    }

    /// The decision a session already took for a call. A grant requires the exact pending
    /// tool, the current workspace digest and its consent.
    fn saved_decision(
        &self,
        session_id: &str,
        tool: &WorkspaceTool,
        digest: &str,
    ) -> AgentResult<Option<ApprovalDecision>> {
        let mut latest: Option<(i64, PendingRecord)> = None;
        for approval in self.inner.storage.approvals(Some(session_id))? {
            if approval.action != tool.action() || approval.resource != tool.resource() {
                continue;
            }
            let Some(value) = self
                .inner
                .storage
                .setting(&format!("{PENDING_PREFIX}{}", approval.id))?
            else {
                continue;
            };
            let Ok(mut record) = serde_json::from_str::<PendingRecord>(&value) else {
                continue;
            };
            if record.pending.codemode_id.is_some() {
                continue;
            }
            record.decision = record.decision.or(Some(approval.decision.clone()));
            if latest
                .as_ref()
                .map(|(at, _)| approval.decided_at >= *at)
                .unwrap_or(true)
            {
                latest = Some((approval.decided_at, record));
            }
        }
        let Some((_, record)) = latest else {
            return Ok(None);
        };
        match record.decision.as_deref() {
            Some("deny") => Ok(Some(ApprovalDecision::Deny)),
            Some("allow") => {
                if record.pending.tool != *tool || record.pending.workspace_digest != digest {
                    return Ok(None);
                }
                let granted = self
                    .inner
                    .storage
                    .consents(session_id)?
                    .iter()
                    .any(|consent| {
                        consent.id == record.pending.id
                            && consent.subject_type == "agent.approval"
                            && consent.action == tool.action()
                            && consent.resource == tool.resource()
                            && consent.digest == digest
                    });
                Ok(if granted {
                    Some(ApprovalDecision::Allow)
                } else {
                    None
                })
            }
            _ => Ok(None),
        }
    }

    fn save_pending(&self, pending: &PendingApproval) -> AgentResult<()> {
        let record = PendingRecord {
            pending: pending.clone(),
            decided: false,
            decision: None,
        };
        self.inner.storage.set_setting(
            &format!("{PENDING_PREFIX}{}", pending.id),
            &serde_json::to_string(&record)?,
        )?;
        Ok(())
    }

    fn mark_pending_decided(&self, id: &str, allow: bool) -> AgentResult<()> {
        let key = format!("{PENDING_PREFIX}{id}");
        let Some(value) = self.inner.storage.setting(&key)? else {
            return Ok(());
        };
        let Ok(mut record) = serde_json::from_str::<PendingRecord>(&value) else {
            return Ok(());
        };
        record.decided = true;
        record.decision = Some(if allow { "allow" } else { "deny" }.to_string());
        self.inner
            .storage
            .set_setting(&key, &serde_json::to_string(&record)?)?;
        Ok(())
    }

    fn cancel_pending_for_session(&self, session_id: &str) -> AgentResult<()> {
        for pending in self.pending_approvals(Some(session_id))? {
            self.dismiss_pending(&pending.id)?;
        }
        Ok(())
    }

    fn dismiss_pending(&self, id: &str) -> AgentResult<()> {
        let key = format!("{PENDING_PREFIX}{id}");
        let Some(value) = self.inner.storage.setting(&key)? else {
            return Ok(());
        };
        let Ok(mut record) = serde_json::from_str::<PendingRecord>(&value) else {
            return Ok(());
        };
        record.decided = true;
        record.decision = None;
        self.inner
            .storage
            .set_setting(&key, &serde_json::to_string(&record)?)?;
        Ok(())
    }

    fn mark_codemode_pending_decided(&self, codemode_id: &str, allow: bool) -> AgentResult<()> {
        for pending in self.pending_approvals(None)? {
            if pending.codemode_id.as_deref() == Some(codemode_id) {
                self.mark_pending_decided(&pending.id, allow)?;
            }
        }
        Ok(())
    }

    fn dismiss_codemode_pending(&self, codemode_id: &str) -> AgentResult<()> {
        for pending in self.pending_approvals(None)? {
            if pending.codemode_id.as_deref() == Some(codemode_id) {
                self.dismiss_pending(&pending.id)?;
            }
        }
        Ok(())
    }

    fn lock_workspace(&self) -> AgentResult<crate::goofs::locks::LockGuard> {
        let key = format!("workspace:{}", self.inner.tools.root().display());
        self.inner.locks.try_acquire(&key).map_err(AgentError::from)
    }

    fn load_turn(&self, session_id: &str) -> AgentResult<TurnContext> {
        let started = Instant::now();
        let result = self.load_turn_inner(session_id);
        let mut fields = self.diagnostic_fields(session_id);
        if let Some(object) = fields.as_object_mut() {
            object.insert("operation".to_string(), json!("load"));
            object.insert(
                "durationMs".to_string(),
                json!(started.elapsed().as_millis() as u64),
            );
            match &result {
                Ok(turn) => {
                    object.insert("outcome".to_string(), json!("ok"));
                    let category = if turn.executing {
                        "executing"
                    } else if !turn.batch.is_empty() {
                        "pending_batch"
                    } else {
                        "empty"
                    };
                    object.insert("category".to_string(), json!(category));
                    object.insert("executing".to_string(), json!(turn.executing));
                    object.insert("batchSize".to_string(), json!(turn.batch.len()));
                    object.insert("index".to_string(), json!(turn.index));
                }
                Err(error) => {
                    object.insert("outcome".to_string(), json!("error"));
                    object.insert(
                        "category".to_string(),
                        json!(safe_error_label(error.tag.as_str())),
                    );
                }
            }
        }
        crate::diagnostics::record("agent.checkpoint", fields);
        result
    }

    fn load_turn_inner(&self, session_id: &str) -> AgentResult<TurnContext> {
        let Some(value) = self
            .inner
            .storage
            .setting(&format!("{TURN_PREFIX}{session_id}"))?
        else {
            return Ok(TurnContext {
                session_id: session_id.to_string(),
                batch: Vec::new(),
                native_ids: Vec::new(),
                executing: false,
                index: 0,
                approval_id: None,
                cancelled: false,
            });
        };
        Ok(serde_json::from_str(&value).unwrap_or(TurnContext {
            session_id: session_id.to_string(),
            batch: Vec::new(),
            native_ids: Vec::new(),
            executing: false,
            index: 0,
            approval_id: None,
            cancelled: false,
        }))
    }

    fn save_turn(&self, session_id: &str, turn: &TurnContext) -> AgentResult<()> {
        let started = Instant::now();
        let result = self.save_turn_inner(session_id, turn);
        let mut fields = self.diagnostic_fields(session_id);
        if let Some(object) = fields.as_object_mut() {
            object.insert("operation".to_string(), json!("save"));
            object.insert(
                "durationMs".to_string(),
                json!(started.elapsed().as_millis() as u64),
            );
            match &result {
                Ok(()) => {
                    object.insert("outcome".to_string(), json!("ok"));
                    let category = if turn.executing {
                        "executing"
                    } else if !turn.batch.is_empty() {
                        "pending_batch"
                    } else {
                        "empty"
                    };
                    object.insert("category".to_string(), json!(category));
                    object.insert("executing".to_string(), json!(turn.executing));
                    object.insert("batchSize".to_string(), json!(turn.batch.len()));
                    object.insert("index".to_string(), json!(turn.index));
                }
                Err(error) => {
                    object.insert("outcome".to_string(), json!("error"));
                    object.insert(
                        "category".to_string(),
                        json!(safe_error_label(error.tag.as_str())),
                    );
                }
            }
        }
        crate::diagnostics::record("agent.checkpoint", fields);
        result
    }

    fn save_turn_inner(&self, session_id: &str, turn: &TurnContext) -> AgentResult<()> {
        let (key, value) = turn_entry(session_id, turn)?;
        self.inner.storage.set_setting(&key, &value)?;
        Ok(())
    }

    fn queue(&self, session_id: &str) -> AgentResult<Vec<QueuedMessage>> {
        let Some(value) = self
            .inner
            .storage
            .setting(&format!("{QUEUE_PREFIX}{session_id}"))?
        else {
            return Ok(Vec::new());
        };
        Ok(serde_json::from_str(&value).unwrap_or_default())
    }

    fn store_queue(&self, session_id: &str, queue: &[QueuedMessage]) -> AgentResult<()> {
        let (key, value) = queue_entry(session_id, queue)?;
        self.inner.storage.set_setting(&key, &value)?;
        Ok(())
    }

    // ----- the workspace --------------------------------------------------

    /// The files of the workspace.
    pub fn workspace_tree(&self) -> AgentResult<Vec<Value>> {
        self.inner.tools.list("")
    }

    /// Reads one file of the workspace.
    pub fn workspace_read(&self, path: &str) -> AgentResult<Value> {
        let bytes = self.inner.tools.read(path)?;
        let content = String::from_utf8(bytes).map_err(|_| {
            AgentError::new("not_text", "the file is not text").with_path(path.to_string())
        })?;
        Ok(json!({ "path": path, "content": content }))
    }

    /// Writes one file of the workspace after a snapshot.
    pub fn workspace_write(&self, path: &str, content: &str) -> AgentResult<Value> {
        let tool = WorkspaceTool::WriteFile {
            path: path.to_string(),
            content: content.to_string(),
        };
        let outcome = self.execute_tool(&tool)?;
        if !outcome.ok {
            return Err(AgentError::new(
                outcome.tag.unwrap_or_else(|| "write_failed".to_string()),
                outcome
                    .message
                    .unwrap_or_else(|| "the file was not written".to_string()),
            )
            .with_path(path.to_string()));
        }
        Ok(outcome.value.unwrap_or(Value::Null))
    }

    /// The diff between the last snapshot and the file on disk.
    pub fn workspace_diff(&self, path: &str) -> AgentResult<DiffReport> {
        self.inner.snapshots.diff(&self.inner.tools, path)
    }

    /// Restores the content a file held before the last change.
    pub fn workspace_undo(&self, path: &str) -> AgentResult<UndoOutcome> {
        let _guard = self.lock_workspace()?;
        self.inner.snapshots.undo(&self.inner.tools, path)
    }

    /// Runs one tool through the gate. Without a session the call runs as the user asked for it; with
    /// one the call waits for a decision when the rules ask for it.
    pub fn workspace_apply(
        &self,
        session_id: Option<&str>,
        tool: WorkspaceTool,
    ) -> AgentResult<Value> {
        if let Some(session_id) = session_id {
            let session = self.session(session_id)?;
            self.ensure_session_scope(&session)?;
        }
        match self.inner.policy.decide(tool.action(), &tool.resource()) {
            crate::runner::GateDecision::Deny => Err(AgentError::new(
                "denied",
                format!("the permission rules deny {}", tool.action()),
            )),
            crate::runner::GateDecision::Allow => {
                let outcome = self.execute_tool(&tool)?;
                Ok(json!({ "outcome": outcome.to_json() }))
            }
            crate::runner::GateDecision::Ask => {
                let session_id = session_id.ok_or_else(|| {
                    AgentError::new(
                        "approval_required",
                        "the call needs a decision; name the session it belongs to",
                    )
                })?;
                match self.run_tool(session_id, &tool)? {
                    ToolFlow::Waiting(approval) => Ok(json!({ "pending": approval })),
                    ToolFlow::Done(outcome) | ToolFlow::Denied(outcome) => {
                        Ok(json!({ "outcome": outcome.to_json() }))
                    }
                }
            }
        }
    }

    // ----- the codemode ---------------------------------------------------

    /// Starts a codemode batch in a session.
    pub fn start_codemode(&self, session_id: &str, program: &str) -> AgentResult<CodeModeBatch> {
        let session = self.session(session_id)?;
        self.ensure_session_scope(&session)?;
        codemode::validate_program(program)?;
        self.lock().cancelled.remove(session_id);
        let id = uuid::Uuid::new_v4().to_string();
        let envelope = CodeModeEnvelope::new(program);
        if session.status != SessionStatus::Running {
            self.set_status(session_id, SessionStatus::Running)?;
        }
        let batch = self.run_codemode(session_id, &id, program, envelope)?;
        match batch.status {
            CodeModeStatus::AwaitingApproval => {
                self.set_status(session_id, SessionStatus::WaitingApproval)?
            }
            CodeModeStatus::Completed => self.set_status(session_id, SessionStatus::Completed)?,
            CodeModeStatus::Failed => self.set_status(session_id, SessionStatus::Failed)?,
            CodeModeStatus::Cancelled => self.set_status(session_id, SessionStatus::Cancelled)?,
            _ => {}
        }
        Ok(batch)
    }

    fn start_codemode_inner(&self, session_id: &str, program: &str) -> AgentResult<CodeModeBatch> {
        let _ = self.session(session_id)?;
        codemode::validate_program(program)?;
        let id = uuid::Uuid::new_v4().to_string();
        let envelope = CodeModeEnvelope::new(program);
        self.run_codemode(session_id, &id, program, envelope)
    }

    fn run_codemode(
        &self,
        session_id: &str,
        codemode_id: &str,
        program: &str,
        mut envelope: CodeModeEnvelope,
    ) -> AgentResult<CodeModeBatch> {
        let context = Arc::new(
            CodeModeContext::new(
                self.inner.tools.clone(),
                self.inner.policy.clone(),
                self.inner.goofs.clone(),
                self.inner.model.clone(),
                self.inner.snapshots.clone(),
            )
            .with_locks(self.inner.locks.clone()),
        );
        self.lock()
            .codemodes
            .insert(session_id.to_string(), context.clone());
        let outcome = codemode::execute(&context, codemode_id, program, &envelope);
        self.lock().codemodes.remove(session_id);
        let outcome = outcome?;
        let ledger = context.ledger();
        let context_logs = context.logs();
        envelope.calls = ledger;
        let status = match outcome {
            CodeModeOutcome::Completed { result, logs } => {
                envelope.result = result;
                envelope.logs = logs;
                envelope.pending = None;
                envelope.vm_b64 = None;
                self.append_message(
                    session_id,
                    MessageRole::Tool,
                    json!({
                        "codemode": codemode_id,
                        "status": CodeModeStatus::Completed.as_str(),
                        "result": envelope.result,
                    })
                    .to_string(),
                )?;
                CodeModeStatus::Completed
            }
            CodeModeOutcome::Suspended { pending, vm_b64 } => {
                envelope.logs = context_logs;
                envelope.pending = Some(pending.clone());
                envelope.vm_b64 = Some(vm_b64);
                envelope.workspace_digest = pending.workspace_digest.clone();
                let approval = PendingApproval {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: session_id.to_string(),
                    action: pending.action.clone(),
                    resource: pending.resource.clone(),
                    effect: pending.action.clone(),
                    reason: pending.reason.clone(),
                    tool: pending.tool.clone(),
                    batch: Vec::new(),
                    index: 0,
                    workspace_digest: pending.workspace_digest.clone(),
                    codemode_id: Some(codemode_id.to_string()),
                    effect_id: pending.effect_id.clone(),
                    requested_at: now_ms(),
                };
                self.save_pending(&approval)?;
                CodeModeStatus::AwaitingApproval
            }
            CodeModeOutcome::Failed { tag, message } => {
                envelope.logs = context_logs;
                envelope.pending = None;
                envelope.vm_b64 = None;
                let status = if tag == "codemode_cancelled" {
                    CodeModeStatus::Cancelled
                } else {
                    CodeModeStatus::Failed
                };
                self.append_message(
                    session_id,
                    MessageRole::Tool,
                    json!({
                        "codemode": codemode_id,
                        "status": status.as_str(),
                        "tag": tag,
                        "message": message,
                    })
                    .to_string(),
                )?;
                status
            }
        };
        self.store_codemode(session_id, codemode_id, status, &envelope)?;
        Ok(CodeModeBatch {
            id: codemode_id.to_string(),
            session_id: session_id.to_string(),
            program: program.to_string(),
            capability_scope: codemode::TOOL_CONTRACT_ACTIONS
                .iter()
                .map(|action| action.to_string())
                .collect(),
            status,
            created_at: now_ms(),
        })
    }

    /// The codemode batches of the profile.
    pub fn codemode_list(&self, session_id: Option<&str>) -> AgentResult<Vec<CodeModeBatch>> {
        let sessions = match session_id {
            Some(id) => vec![self.session(id)?],
            None => self.list_sessions()?,
        };
        let mut batches = Vec::new();
        for session in sessions {
            self.expire_stale_codemodes(&session.id)?;
            for (id, status, envelope, created_at) in self.codemode_records(&session.id)? {
                batches.push(CodeModeBatch {
                    id,
                    session_id: session.id.clone(),
                    program: envelope.program,
                    capability_scope: codemode::TOOL_CONTRACT_ACTIONS
                        .iter()
                        .map(|action| action.to_string())
                        .collect(),
                    status,
                    created_at,
                });
            }
        }
        batches.sort_by(|left, right| {
            left.created_at
                .cmp(&right.created_at)
                .then(left.id.cmp(&right.id))
        });
        Ok(batches)
    }

    fn expire_stale_codemodes(&self, session_id: &str) -> AgentResult<()> {
        for (id, status, envelope, _) in self.codemode_records(session_id)? {
            if matches!(
                status,
                CodeModeStatus::Draft | CodeModeStatus::AwaitingApproval | CodeModeStatus::Running
            ) && !envelope.is_current()
            {
                self.expire_codemode(session_id, &id, &envelope)?;
            }
        }
        Ok(())
    }

    fn codemode_records(
        &self,
        session_id: &str,
    ) -> AgentResult<Vec<(String, CodeModeStatus, CodeModeEnvelope, i64)>> {
        let mut latest: HashMap<String, (CodeModeStatus, CodeModeEnvelope, i64, i64)> =
            HashMap::new();
        for snapshot in self.inner.storage.codemode_snapshots(session_id)? {
            let Some(rest) = snapshot.label.strip_prefix(CODEMODE_LABEL) else {
                continue;
            };
            let Some((id, seq)) = rest.rsplit_once(':') else {
                continue;
            };
            let Ok(seq) = seq.parse::<i64>() else {
                continue;
            };
            let Ok(record) = serde_json::from_str::<CodeModeRecord>(&snapshot.files_json) else {
                continue;
            };
            let created_at = record.created_at;
            let entry = latest.entry(id.to_string()).or_insert((
                record.status,
                record.envelope.clone(),
                seq,
                created_at,
            ));
            if seq >= entry.2 {
                *entry = (record.status, record.envelope, seq, created_at);
            }
        }
        Ok(latest
            .into_iter()
            .map(|(id, (status, envelope, _, created_at))| (id, status, envelope, created_at))
            .collect())
    }

    fn store_codemode(
        &self,
        session_id: &str,
        codemode_id: &str,
        status: CodeModeStatus,
        envelope: &CodeModeEnvelope,
    ) -> AgentResult<()> {
        let prefix = format!("{CODEMODE_LABEL}{codemode_id}:");
        let seq = self
            .inner
            .storage
            .codemode_snapshots(session_id)?
            .iter()
            .filter(|snapshot| snapshot.label.starts_with(&prefix))
            .count() as i64;
        let record = CodeModeRecord {
            status,
            envelope: envelope.clone(),
            created_at: now_ms(),
        };
        self.inner
            .storage
            .insert_codemode_snapshot(&crate::storage::CodeModeSnapshotRecord {
                id: uuid::Uuid::new_v4().to_string(),
                session_id: session_id.to_string(),
                label: format!("{CODEMODE_LABEL}{codemode_id}:{seq:08}"),
                files_json: serde_json::to_string(&record)?,
                created_at: now_ms(),
            })?;
        Ok(())
    }

    /// Takes the decision of a codemode batch and resumes it.
    pub fn approve_codemode(
        &self,
        codemode_id: &str,
        allow: bool,
        decided_by: Option<String>,
    ) -> AgentResult<CodeModeBatch> {
        let records = self.codemode_records_all()?;
        let (_, session_id, status, envelope) = records
            .into_iter()
            .find(|(id, _, _, _)| id == codemode_id)
            .ok_or_else(|| {
                AgentError::new("not_found", "the codemode batch does not exist")
                    .with_path(codemode_id.to_string())
            })?;
        let session = self.session(&session_id)?;
        self.ensure_session_scope(&session)?;
        if !envelope.is_current() {
            if status != CodeModeStatus::Expired {
                self.expire_codemode(&session_id, codemode_id, &envelope)?;
            }
            return Err(AgentError::new(
                "codemode_expired",
                "the codemode snapshot belongs to another build and does not resume",
            )
            .with_path(codemode_id.to_string()));
        }
        if matches!(
            status,
            CodeModeStatus::Completed
                | CodeModeStatus::Failed
                | CodeModeStatus::Cancelled
                | CodeModeStatus::Expired
        ) {
            return Err(AgentError::new(
                "nothing_to_resume",
                "the codemode batch is not waiting for a decision",
            )
            .with_path(codemode_id.to_string()));
        }
        let pending = envelope.pending.clone().ok_or_else(|| {
            AgentError::new(
                "nothing_to_resume",
                "the codemode batch does not wait for a decision",
            )
            .with_path(codemode_id.to_string())
        })?;
        let digest = self.inner.tools.digest()?;
        let stale = pending.workspace_digest != digest;
        let effective_allow = allow && !stale;
        if !allow {
            self.inner
                .storage
                .record_approval(&crate::storage::ApprovalRecord {
                    id: pending.effect_id.clone(),
                    session_id: Some(session_id.clone()),
                    action: pending.action.clone(),
                    resource: pending.resource.clone(),
                    effect: pending.action.clone(),
                    decision: "deny".to_string(),
                    decided_by: decided_by.clone(),
                    decided_at: now_ms(),
                })?;
        } else if effective_allow {
            self.inner
                .storage
                .record_approval(&crate::storage::ApprovalRecord {
                    id: pending.effect_id.clone(),
                    session_id: Some(session_id.clone()),
                    action: pending.action.clone(),
                    resource: pending.resource.clone(),
                    effect: pending.action.clone(),
                    decision: "allow".to_string(),
                    decided_by: decided_by.clone(),
                    decided_at: now_ms(),
                })?;
            self.inner
                .storage
                .record_consent(&crate::storage::ConsentRecord {
                    id: pending.effect_id.clone(),
                    subject_type: "agent.approval".to_string(),
                    subject_id: session_id.clone(),
                    digest: digest.clone(),
                    action: pending.action.clone(),
                    resource: pending.resource.clone(),
                    effect: pending.action.clone(),
                    granted_at: now_ms(),
                })?;
        }
        self.mark_codemode_pending_decided(codemode_id, allow)?;
        let context = Arc::new(
            CodeModeContext::new(
                self.inner.tools.clone(),
                self.inner.policy.clone(),
                self.inner.goofs.clone(),
                self.inner.model.clone(),
                self.inner.snapshots.clone(),
            )
            .with_locks(self.inner.locks.clone()),
        );
        if effective_allow {
            context.set_verdict(&pending.effect_id, Verdict::Allow);
        } else if !allow {
            context.set_verdict(&pending.effect_id, Verdict::Deny);
        }
        let program = envelope.program.clone();
        let mut next = envelope.clone();
        next.pending = None;
        self.lock()
            .codemodes
            .insert(session_id.clone(), context.clone());
        let outcome = codemode::execute(&context, codemode_id, &program, &envelope);
        self.lock().codemodes.remove(&session_id);
        let outcome = outcome?;
        let ledger = context.ledger();
        let context_logs = context.logs();
        next.calls = ledger;
        let status = match outcome {
            CodeModeOutcome::Completed { result, logs } => {
                next.result = result;
                next.logs = logs;
                next.pending = None;
                next.vm_b64 = None;
                self.append_message(
                    &session_id,
                    MessageRole::Tool,
                    json!({
                        "codemode": codemode_id,
                        "status": CodeModeStatus::Completed.as_str(),
                        "result": next.result,
                    })
                    .to_string(),
                )?;
                CodeModeStatus::Completed
            }
            CodeModeOutcome::Suspended {
                pending: next_pending,
                vm_b64,
            } => {
                next.logs = context_logs;
                next.pending = Some(next_pending.clone());
                next.vm_b64 = Some(vm_b64);
                next.workspace_digest = next_pending.workspace_digest.clone();
                let approval = PendingApproval {
                    id: uuid::Uuid::new_v4().to_string(),
                    session_id: session_id.clone(),
                    action: next_pending.action.clone(),
                    resource: next_pending.resource.clone(),
                    effect: next_pending.action.clone(),
                    reason: next_pending.reason.clone(),
                    tool: next_pending.tool.clone(),
                    batch: Vec::new(),
                    index: 0,
                    workspace_digest: next_pending.workspace_digest.clone(),
                    codemode_id: Some(codemode_id.to_string()),
                    effect_id: next_pending.effect_id.clone(),
                    requested_at: now_ms(),
                };
                self.save_pending(&approval)?;
                CodeModeStatus::AwaitingApproval
            }
            CodeModeOutcome::Failed { tag, message } => {
                next.logs = context_logs;
                next.pending = None;
                next.vm_b64 = None;
                let status = if tag == "codemode_cancelled" {
                    CodeModeStatus::Cancelled
                } else {
                    CodeModeStatus::Failed
                };
                self.append_message(
                    &session_id,
                    MessageRole::Tool,
                    json!({
                        "codemode": codemode_id,
                        "status": status.as_str(),
                        "tag": tag,
                        "message": message,
                    })
                    .to_string(),
                )?;
                status
            }
        };
        self.store_codemode(&session_id, codemode_id, status, &next)?;
        match status {
            CodeModeStatus::AwaitingApproval => {
                self.set_status(&session_id, SessionStatus::WaitingApproval)?
            }
            CodeModeStatus::Completed => self.set_status(&session_id, SessionStatus::Completed)?,
            CodeModeStatus::Failed => self.set_status(&session_id, SessionStatus::Failed)?,
            CodeModeStatus::Cancelled => self.set_status(&session_id, SessionStatus::Cancelled)?,
            _ => {}
        }
        Ok(CodeModeBatch {
            id: codemode_id.to_string(),
            session_id,
            program,
            capability_scope: codemode::TOOL_CONTRACT_ACTIONS
                .iter()
                .map(|action| action.to_string())
                .collect(),
            status,
            created_at: now_ms(),
        })
    }

    fn codemode_records_all(
        &self,
    ) -> AgentResult<Vec<(String, String, CodeModeStatus, CodeModeEnvelope)>> {
        let mut out = Vec::new();
        for session in self.list_sessions()? {
            for (id, status, envelope, _) in self.codemode_records(&session.id)? {
                out.push((id, session.id.clone(), status, envelope));
            }
        }
        Ok(out)
    }

    fn expire_codemode(
        &self,
        session_id: &str,
        codemode_id: &str,
        envelope: &CodeModeEnvelope,
    ) -> AgentResult<()> {
        let mut next = envelope.clone();
        next.pending = None;
        next.vm_b64 = None;
        self.store_codemode(session_id, codemode_id, CodeModeStatus::Expired, &next)?;
        self.dismiss_codemode_pending(codemode_id)?;
        self.append_message(
            session_id,
            MessageRole::System,
            json!({
                "codemode": codemode_id,
                "status": CodeModeStatus::Expired.as_str(),
                "message": "the snapshot belongs to another build; the remaining execution is cancelled",
            })
            .to_string(),
        )?;
        let session = self.session(session_id)?;
        if session.status == SessionStatus::WaitingApproval
            || session.status == SessionStatus::Running
        {
            self.set_status(session_id, SessionStatus::Idle)?;
        }
        Ok(())
    }

    /// Cancels a codemode batch and the decisions it waits for.
    pub fn cancel_codemode(&self, codemode_id: &str) -> AgentResult<CodeModeBatch> {
        let records = self.codemode_records_all()?;
        let (_, session_id, _, envelope) = records
            .into_iter()
            .find(|(id, _, _, _)| id == codemode_id)
            .ok_or_else(|| {
                AgentError::new("not_found", "the codemode batch does not exist")
                    .with_path(codemode_id.to_string())
            })?;
        let session = self.session(&session_id)?;
        self.ensure_session_scope(&session)?;
        let mut next = envelope.clone();
        next.pending = None;
        next.vm_b64 = None;
        self.store_codemode(&session_id, codemode_id, CodeModeStatus::Cancelled, &next)?;
        self.dismiss_codemode_pending(codemode_id)?;
        let session = self.session(&session_id)?;
        if session.status == SessionStatus::WaitingApproval {
            self.set_status(&session_id, SessionStatus::Idle)?;
        }
        Ok(CodeModeBatch {
            id: codemode_id.to_string(),
            session_id,
            program: envelope.program,
            capability_scope: codemode::TOOL_CONTRACT_ACTIONS
                .iter()
                .map(|action| action.to_string())
                .collect(),
            status: CodeModeStatus::Cancelled,
            created_at: now_ms(),
        })
    }

    /// The stamp the snapshots of this build carry.
    pub fn build_stamp(&self) -> String {
        build_stamp()
    }
}

pub(crate) fn safe_error_label(tag: &str) -> &'static str {
    match tag {
        "cancelled" => "cancelled",
        "sidecar_timeout" => "timeout",
        "sidecar_unavailable" => "unavailable",
        "sidecar_failed" | "io_error" | "storage_error" | "transport_error" => "transport",
        "model_unavailable" | "model_output" | "model_error" | "vendor_error"
        | "script_exhausted" => "model",
        "route_changed" | "not_configured" => "configuration",
        "unauthorized" => "auth",
        "budget_exceeded" | "budget_exhausted" | "step_budget" | "token_budget"
        | "output_limit" | "run_limit_reached" => "budget",
        "codemode_expired"
        | "codemode_snapshot_invalid"
        | "nothing_to_resume"
        | "uncertain_tool_result"
        | "stuck"
        | "invalid_turn" => "recovery",
        "denied" | "goofs_denied" | "approval_required" | "locked" => "permission",
        "invalid_job" | "invalid_state" | "invalid_contract" | "invalid_request"
        | "invalid_transition" | "invalid_interpret" | "acceptance_invalid"
        | "incomplete_build" | "not_found" | "conflict" | "busy" => "validation",
        _ => "other",
    }
}

pub(crate) fn safe_finish_reason(reason: Option<&str>) -> &'static str {
    match reason {
        Some(value) if value.eq_ignore_ascii_case("stop") => "stop",
        Some(value)
            if value.eq_ignore_ascii_case("length") || value.eq_ignore_ascii_case("max_tokens") =>
        {
            "length"
        }
        Some(value)
            if value.eq_ignore_ascii_case("tool_calls")
                || value.eq_ignore_ascii_case("function_call") =>
        {
            "tool_calls"
        }
        Some(value) if value.eq_ignore_ascii_case("content_filter") => "content_filter",
        _ => "other",
    }
}

/// What one tool call did to a turn.
enum ToolFlow {
    Done(ToolOutcome),
    Denied(ToolOutcome),
    Waiting(PendingApproval),
}

fn tool_errors(outcome: &ToolOutcome) -> Vec<Value> {
    let Some(value) = &outcome.value else {
        return Vec::new();
    };
    let list = value.get("errors").and_then(Value::as_array).or_else(|| {
        value
            .get("checks")
            .and_then(|checks| checks.get("errors"))
            .and_then(Value::as_array)
    });
    list.map(|items| items.iter().take(8).cloned().collect())
        .unwrap_or_default()
}

fn tool_trace(
    tool: &WorkspaceTool,
    outcome: &ToolOutcome,
    duration_ms: u64,
    result_bytes: usize,
) -> Value {
    let errors = tool_errors(outcome);
    let value = outcome.value.as_ref();
    let status = value
        .and_then(|value| value.get("status"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let tests = value
        .and_then(|value| value.get("tests"))
        .and_then(Value::as_array);
    let tests_total = tests.map(Vec::len).unwrap_or(0);
    let tests_passed = tests
        .map(|items| {
            items
                .iter()
                .filter(|test| test.get("status").and_then(Value::as_str) == Some("passed"))
                .count()
        })
        .unwrap_or(0);
    let checks = value
        .and_then(|value| value.get("checks"))
        .unwrap_or(&Value::Null);
    let mut trace = json!({
        "tool": tool.action(),
        "resource": tool.resource(),
        "inputBytes": serde_json::to_string(tool).map(|text| text.len()).unwrap_or(0),
        "ok": outcome.ok,
        "tag": outcome.tag,
        "message": outcome.message,
        "status": status,
        "durationMs": duration_ms,
        "resultBytes": result_bytes,
        "reused": value.and_then(|v|v.get("reused")).and_then(Value::as_u64),
        "errors": errors,
        "errorCount": errors.len(),
        "contentChars": value.and_then(|value| value.get("content")).and_then(Value::as_str).map(|text| text.chars().count()),
        "truncated": value.and_then(|value| value.get("truncated")).and_then(Value::as_bool),
        "entries": value.and_then(|value| value.get("entries")).and_then(Value::as_array).map(Vec::len),
        "bytes": value.and_then(|value| value.get("bytes")).and_then(Value::as_u64),
        "testsTotal": tests_total,
        "testsPassed": tests_passed,
        "testsFailed": tests_total.saturating_sub(tests_passed),
        "validateOk": checks.get("validate").and_then(|value| value.get("ok")).and_then(Value::as_bool),
        "typecheckOk": checks.get("typecheck").and_then(|value| value.get("ok")).and_then(Value::as_bool),
        "lintOk": checks.get("lint").and_then(|value| value.get("ok")).and_then(Value::as_bool),
        "previewStatus": value.and_then(|value| value.get("preview")).and_then(|preview| preview.get("status")),
        "previewOk": value.and_then(|value| value.get("preview")).and_then(|preview| preview.get("ok")),
    });
    if let WorkspaceTool::EditFile {
        path,
        old_string,
        new_string,
    } = tool
    {
        trace["editDigest"] = json!(crate::contract::fingerprint_bytes(
            json!([path, old_string, new_string]).to_string().as_bytes()
        ));
    }
    trace
}

fn model_history(messages: &[SessionMessage]) -> AgentResult<Vec<AgentModelTurn>> {
    use goofs_protocol::GatewayMessageRole as Role;
    let mut history = Vec::new();
    let mut exchange: Option<(AgentModelTurn, Vec<AgentModelTurn>)> = None;
    for message in messages {
        let role = match message.role {
            MessageRole::User => Role::User,
            MessageRole::Assistant => Role::Assistant,
            MessageRole::Tool => Role::Tool,
            // Internal errors are diagnostics, not model instructions.
            MessageRole::System => continue,
        };
        let mut turn = AgentModelTurn::new(role, message.content.clone());
        if let Some(raw) = &message.calls_json {
            turn.tool_calls = Some(serde_json::from_str(raw)?);
            exchange = Some((turn, Vec::new()));
        } else if role == Role::Tool {
            // Legacy tool rows lack the original IDs. Never invent them for replay.
            if let Some((assistant, results)) = &mut exchange
                && message.call_id.is_some()
            {
                turn.tool_call_id = message.call_id.clone();
                results.push(turn);
                if assistant
                    .tool_calls
                    .as_ref()
                    .is_some_and(|calls| calls.len() == results.len())
                {
                    let (assistant, results) = exchange.take().expect("active exchange");
                    history.push(assistant);
                    history.extend(results);
                }
            }
        } else if !turn.content.trim().is_empty() {
            history.push(turn);
        }
    }
    // Retain the initiating request, latest user intent and complete exchanges.
    let sizes = history
        .iter()
        .map(|m| serde_json::to_vec(m).map(|v| v.len()))
        .collect::<Result<Vec<_>, _>>()?;
    let mut bytes: usize = sizes.iter().sum();
    let mut count = history.len();
    let latest = history.iter().rposition(|m| m.role == Role::User);
    let mut keep = vec![true; count];
    let mut start = 0;
    while count > 252 || bytes > 256 * 1024 {
        let mut end = start + 1;
        while end < history.len() && history[end].role == Role::Tool {
            end += 1;
        }
        if end >= history.len() {
            return Err(AgentError::new(
                "context_limit",
                "the required conversation exceeds the model context budget",
            ));
        }
        if Some(start) != latest && !(start == 0 && history[start].role == Role::User) {
            keep[start..end].fill(false);
            count -= end - start;
            bytes -= sizes[start..end].iter().sum::<usize>();
        }
        start = end;
    }
    Ok(history
        .into_iter()
        .zip(keep)
        .filter_map(|(m, k)| k.then_some(m))
        .collect())
}

fn empty_turn(session_id: &str) -> TurnContext {
    TurnContext {
        session_id: session_id.to_string(),
        batch: Vec::new(),
        native_ids: Vec::new(),
        executing: false,
        index: 0,
        approval_id: None,
        cancelled: false,
    }
}

fn session_record(session: &Session) -> SessionRecord {
    SessionRecord {
        id: session.id.clone(),
        kind: session.kind.as_str().to_string(),
        title: session.title.clone(),
        status: session.status.as_str().to_string(),
        model: session.model.clone(),
        goof_id: session.goof_id.clone(),
        created_at: session.created_at,
        updated_at: session.updated_at,
    }
}

fn turn_entry(session_id: &str, turn: &TurnContext) -> AgentResult<(String, String)> {
    Ok((
        format!("{TURN_PREFIX}{session_id}"),
        serde_json::to_string(turn)?,
    ))
}

fn queue_entry(session_id: &str, queue: &[QueuedMessage]) -> AgentResult<(String, String)> {
    Ok((
        format!("{QUEUE_PREFIX}{session_id}"),
        serde_json::to_string(queue)?,
    ))
}

fn finish_entry(session_id: &str, value: Option<&Value>) -> AgentResult<(String, Option<String>)> {
    Ok((
        format!("{FINISH_PREFIX}{session_id}"),
        value.filter(|value| !value.is_null()).map(Value::to_string),
    ))
}

fn current_turn_messages(messages: &[SessionMessage]) -> &[SessionMessage] {
    let start = messages
        .iter()
        .rposition(|message| message.role == MessageRole::User)
        .map_or(0, |index| index + 1);
    &messages[start..]
}

fn successful_finish_result(message: &SessionMessage) -> Option<Value> {
    if message.role != MessageRole::Tool {
        return None;
    }
    let result = serde_json::from_str::<Value>(&message.content).ok()?;
    if result.get("tool").and_then(Value::as_str) != Some(ACTION_FINISH)
        || result.get("ok").and_then(Value::as_bool) != Some(true)
    {
        return None;
    }
    Some(
        result
            .get("value")
            .filter(|value| !value.is_null())
            .cloned()
            .unwrap_or(Value::Null),
    )
}

fn current_finish_value(messages: &[SessionMessage]) -> Option<Value> {
    current_turn_messages(messages)
        .iter()
        .rev()
        .find_map(successful_finish_result)
}

fn linked_finish_value(messages: &[SessionMessage]) -> Option<Value> {
    let mut calls: HashMap<String, Value> = HashMap::new();
    let mut finish = None;
    for message in current_turn_messages(messages) {
        match message.role {
            MessageRole::System => continue,
            MessageRole::User => {
                calls.clear();
                finish = None;
            }
            MessageRole::Assistant => {
                finish = None;
                calls.clear();
                if let Some(raw) = &message.calls_json
                    && let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw)
                {
                    for item in items {
                        if item.get("name").and_then(Value::as_str) == Some("finish")
                            && let Some(id) = item.get("id").and_then(Value::as_str)
                        {
                            calls.insert(
                                id.to_string(),
                                item.get("arguments").cloned().unwrap_or(Value::Null),
                            );
                        }
                    }
                }
            }
            MessageRole::Tool => {
                let Some(call_id) = message.call_id.as_deref() else {
                    continue;
                };
                let Some(arguments) = calls.get(call_id) else {
                    continue;
                };
                let Ok(result) = serde_json::from_str::<Value>(&message.content) else {
                    continue;
                };
                if result.get("tool").and_then(Value::as_str) == Some(ACTION_FINISH)
                    && result.get("ok").and_then(Value::as_bool) == Some(true)
                {
                    let value = result
                        .get("value")
                        .filter(|value| !value.is_null())
                        .cloned()
                        .or_else(|| Some(arguments.clone()).filter(|value| !value.is_null()))
                        .unwrap_or(Value::Null);
                    finish = Some(value);
                } else {
                    finish = None;
                }
            }
        }
    }
    finish
}

fn tool_result_json(tool: &WorkspaceTool, outcome: &ToolOutcome) -> String {
    let raw = json!({
        "tool": tool.action(),
        "resource": tool.resource(),
        "ok": outcome.ok,
        "tag": outcome.tag,
        "message": outcome.message,
        "value": outcome.value,
    })
    .to_string();
    if raw.len() <= MAX_TOOL_OUTPUT_BYTES {
        return raw;
    }
    let (preview, _) = truncate_tool_output(&raw);
    json!({
        "tool": tool.action(),
        "resource": tool.resource(),
        "ok": outcome.ok,
        "truncated": true,
        "preview": preview,
    })
    .to_string()
}

/// Registers the agent methods on the test channel.
#[cfg(feature = "test-tooling")]
pub fn register_test_methods(
    registry: &mut crate::test_rpc::MethodRegistry,
    service: AgentService,
) {
    use crate::test_rpc::RpcError;

    fn to_rpc(error: AgentError) -> RpcError {
        RpcError {
            tag: error.tag,
            message: error.message.to_string(),
            path: error.path.map(|path| path.to_string()),
            retryable: error.retryable,
        }
    }

    fn register(
        registry: &mut crate::test_rpc::MethodRegistry,
        service: &AgentService,
        method: &str,
        handler: impl Fn(&AgentService, Option<Value>) -> AgentResult<Value> + Send + Sync + 'static,
    ) {
        let owned = service.clone();
        registry.register(method, move |params| {
            handler(&owned, params).map_err(to_rpc)
        });
    }

    fn snake(key: &str) -> String {
        let mut out = String::new();
        for ch in key.chars() {
            if ch.is_ascii_uppercase() {
                out.push('_');
                out.push(ch.to_ascii_lowercase());
            } else {
                out.push(ch);
            }
        }
        out
    }

    fn param_value<'a>(params: &'a Option<Value>, key: &str) -> Option<&'a Value> {
        let map = params.as_ref()?;
        map.get(key).or_else(|| map.get(snake(key)))
    }

    fn param_str(params: &Option<Value>, key: &str) -> AgentResult<String> {
        param_opt_str(params, key).ok_or_else(|| {
            AgentError::new("invalid_request", "a string parameter is missing").with_path(key)
        })
    }

    fn param_opt_str(params: &Option<Value>, key: &str) -> Option<String> {
        param_value(params, key)
            .and_then(Value::as_str)
            .map(str::to_string)
    }

    fn param_bool(params: &Option<Value>, key: &str) -> bool {
        match param_value(params, key) {
            Some(Value::Bool(value)) => *value,
            Some(Value::String(value)) => value.eq_ignore_ascii_case("allow"),
            _ => false,
        }
    }

    register(
        registry,
        &service,
        "agent.session.create",
        |service, params| {
            let kind = match param_opt_str(&params, "kind").as_deref() {
                Some("codemode") => SessionKind::CodeMode,
                _ => SessionKind::App,
            };
            let session = service.create_session(
                kind,
                param_opt_str(&params, "title"),
                param_opt_str(&params, "model"),
            )?;
            Ok(serde_json::to_value(session)?)
        },
    );
    register(registry, &service, "agent.session.list", |service, _| {
        Ok(serde_json::to_value(service.list_sessions()?)?)
    });
    register(
        registry,
        &service,
        "agent.session.get",
        |service, params| {
            let session = service.session(&param_str(&params, "sessionId")?)?;
            Ok(serde_json::to_value(session)?)
        },
    );
    register(
        registry,
        &service,
        "agent.session.message",
        |service, params| {
            let session_id = param_str(&params, "sessionId")?;
            let content = param_opt_str(&params, "content")
                .or_else(|| param_opt_str(&params, "text"))
                .ok_or_else(|| {
                    AgentError::new("invalid_request", "a string parameter is missing")
                        .with_path("content")
                })?;
            let turn = service.send_message(&session_id, &content)?;
            Ok(serde_json::to_value(turn)?)
        },
    );
    register(
        registry,
        &service,
        "agent.session.queue",
        |service, params| {
            let session_id = param_str(&params, "sessionId")?;
            let content = param_opt_str(&params, "content")
                .or_else(|| param_opt_str(&params, "text"))
                .ok_or_else(|| {
                    AgentError::new("invalid_request", "a string parameter is missing")
                        .with_path("content")
                })?;
            Ok(serde_json::to_value(
                service.queue_message(&session_id, &content)?,
            )?)
        },
    );
    register(
        registry,
        &service,
        "agent.session.cancel",
        |service, params| {
            let session_id = param_str(&params, "sessionId")?;
            Ok(serde_json::to_value(service.cancel_session(&session_id)?)?)
        },
    );
    register(
        registry,
        &service,
        "agent.session.steer",
        |service, params| {
            let session_id = param_str(&params, "sessionId")?;
            let content = param_str(&params, "content")?;
            service.steer_session(&session_id, &content)?;
            Ok(json!({ "steered": true }))
        },
    );
    register(
        registry,
        &service,
        "agent.session.resume",
        |service, params| {
            let session_id = param_str(&params, "sessionId")?;
            Ok(serde_json::to_value(service.resume(&session_id)?)?)
        },
    );
    register(
        registry,
        &service,
        "agent.approvals.list",
        |service, params| {
            let session_id = param_opt_str(&params, "sessionId");
            Ok(serde_json::to_value(
                service.pending_approvals(session_id.as_deref())?,
            )?)
        },
    );
    register(
        registry,
        &service,
        "agent.approvals.decide",
        |service, params| {
            let id = param_opt_str(&params, "approvalId")
                .or_else(|| param_opt_str(&params, "id"))
                .ok_or_else(|| {
                    AgentError::new("invalid_request", "a string parameter is missing")
                        .with_path("approvalId")
                })?;
            let decision = param_opt_str(&params, "decision");
            let allow = match decision.as_deref() {
                Some("allow") => true,
                Some("deny") => false,
                _ => param_bool(&params, "allow"),
            };
            let turn = service.approve(&id, allow, param_opt_str(&params, "decidedBy"))?;
            Ok(serde_json::to_value(turn)?)
        },
    );
    register(
        registry,
        &service,
        "agent.session.approve",
        |service, params| {
            let id = param_opt_str(&params, "approvalId")
                .or_else(|| param_opt_str(&params, "id"))
                .ok_or_else(|| {
                    AgentError::new("invalid_request", "a string parameter is missing")
                        .with_path("approvalId")
                })?;
            let decision = param_opt_str(&params, "decision");
            let allow = match decision.as_deref() {
                Some("allow") => true,
                Some("deny") => false,
                _ => param_bool(&params, "allow"),
            };
            let turn = service.approve(&id, allow, param_opt_str(&params, "decidedBy"))?;
            Ok(serde_json::to_value(turn)?)
        },
    );
    register(registry, &service, "agent.workspace.tree", |service, _| {
        Ok(json!({ "entries": service.workspace_tree()? }))
    });
    register(
        registry,
        &service,
        "agent.workspace.read",
        |service, params| service.workspace_read(&param_str(&params, "path")?),
    );
    register(
        registry,
        &service,
        "agent.workspace.write",
        |service, params| {
            let path = param_str(&params, "path")?;
            let content = param_str(&params, "content")?;
            service.workspace_write(&path, &content)
        },
    );
    register(
        registry,
        &service,
        "agent.workspace.diff",
        |service, params| {
            Ok(serde_json::to_value(
                service.workspace_diff(&param_str(&params, "path")?)?,
            )?)
        },
    );
    register(
        registry,
        &service,
        "agent.workspace.undo",
        |service, params| {
            Ok(serde_json::to_value(
                service.workspace_undo(&param_str(&params, "path")?)?,
            )?)
        },
    );
    register(
        registry,
        &service,
        "agent.workspace.apply",
        |service, params| {
            let session_id = param_opt_str(&params, "sessionId");
            let source = params
                .as_ref()
                .and_then(|value| value.get("tool"))
                .filter(|value| value.is_object())
                .cloned()
                .unwrap_or_else(|| params.clone().unwrap_or(Value::Null));
            let tool: WorkspaceTool = serde_json::from_value(source)
                .map_err(|error| AgentError::new("invalid_request", error.to_string()))?;
            service.workspace_apply(session_id.as_deref(), tool)
        },
    );
    register(
        registry,
        &service,
        "agent.codemode.start",
        |service, params| {
            let session_id = param_str(&params, "sessionId")?;
            let program = param_str(&params, "program")?;
            Ok(serde_json::to_value(
                service.start_codemode(&session_id, &program)?,
            )?)
        },
    );
    register(
        registry,
        &service,
        "agent.codemode.list",
        |service, params| {
            let session_id = param_opt_str(&params, "sessionId");
            Ok(serde_json::to_value(
                service.codemode_list(session_id.as_deref())?,
            )?)
        },
    );
    register(
        registry,
        &service,
        "agent.codemode.approve",
        |service, params| {
            let id = param_str(&params, "codemodeId")?;
            let decision = param_opt_str(&params, "decision");
            let allow = match decision.as_deref() {
                Some("allow") => true,
                Some("deny") => false,
                _ => param_bool(&params, "allow"),
            };
            let batch =
                service.approve_codemode(&id, allow, param_opt_str(&params, "decidedBy"))?;
            Ok(serde_json::to_value(batch)?)
        },
    );
    register(
        registry,
        &service,
        "agent.codemode.cancel",
        |service, params| {
            let id = param_str(&params, "codemodeId")?;
            Ok(serde_json::to_value(service.cancel_codemode(&id)?)?)
        },
    );
}
