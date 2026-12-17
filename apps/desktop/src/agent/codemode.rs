//! Resumable codemode: a model authored Psychoscript program that batches the workspace tools.
//!
//! The program runs in a confined VM with no ambient file, network or timer access: every tool is
//! a host function the Rust gate checks. A call that needs a decision suspends the run to bytes,
//! the bytes and the pending call go to SQLite, and the session waits.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use psychoscript::{
    HostFunction, HostValue, Limits, ProgramOptions, RunOutcome, Runtime, to_bytes,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::goofs::locks::Locks;
use crate::goofs::service::GoofService;

use super::error::{AgentError, AgentResult};
use super::model::AgentModelBroker;
use super::permissions::PermissionPolicy;
use super::snapshots::SnapshotStore;
use super::tools::{ToolContext, ToolOutcome, WorkspaceTool, WorkspaceTools};

/// The version of the tool contract the snapshots are bound to.
pub const TOOL_CONTRACT_VERSION: u32 = 1;
/// The version of the envelope format the snapshots use.
pub const CODEMODE_ENVELOPE_VERSION: u32 = 1;
/// The largest program the VM compiles.
pub const MAX_PROGRAM_BYTES: usize = 64 * 1024;
/// The most log lines a run keeps.
pub const MAX_LOGS: usize = 200;
/// The longest log line a run keeps.
pub const MAX_LOG_LINE: usize = 2_000;
/// The longest a run may take.
pub const RUN_TIMEOUT_MS: u64 = 30_000;
/// The longest a run may compute between two host calls.
pub const RUN_SLICE_MS: u64 = 5_000;
/// The most steps a run may take.
pub const RUN_MAX_STEPS: u64 = 200_000;

/// The tool contract the snapshots are bound to.
pub const TOOL_CONTRACT_ACTIONS: &[&str] = &[
    "workspace.read",
    "workspace.write",
    "workspace.list",
    "workspace.delete",
    "workspace.move",
    "goof.validate",
    "goof.test",
    "goof.preview",
    "goof.apply",
    "model.complete",
];

/// The pinned VM the snapshot bytes belong to.
pub const VM_PIN: &str = "psychoscript-0.10.0";

/// The digest of the tool contract; a change of the contract expires the snapshots.
pub fn tool_contract_hash() -> String {
    let mut actions = TOOL_CONTRACT_ACTIONS.to_vec();
    actions.sort_unstable();
    let mut globals = TOOL_NAMES.to_vec();
    globals.sort_unstable();
    let payload = format!("{}|{}|{}", VM_PIN, actions.join(","), globals.join(","));
    crate::contract::fingerprint_bytes(payload.as_bytes())
}

/// The stamp of the build and the tool contract a snapshot belongs to.
pub fn build_stamp() -> String {
    format!(
        "{}|{}|{}|{}",
        env!("CARGO_PKG_VERSION"),
        TOOL_CONTRACT_VERSION,
        tool_contract_hash(),
        VM_PIN
    )
}

/// The state of a codemode batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CodeModeStatus {
    Draft,
    AwaitingApproval,
    Running,
    Completed,
    Failed,
    Cancelled,
    Expired,
}

impl CodeModeStatus {
    /// The stable name of the status.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::AwaitingApproval => "awaiting_approval",
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Expired => "expired",
        }
    }

    /// Parses a stored status.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "draft" => Some(Self::Draft),
            "awaiting_approval" => Some(Self::AwaitingApproval),
            "running" => Some(Self::Running),
            "completed" => Some(Self::Completed),
            "failed" => Some(Self::Failed),
            "cancelled" => Some(Self::Cancelled),
            "expired" => Some(Self::Expired),
            _ => None,
        }
    }
}

/// One tool call the program made.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallRecord {
    pub effect_id: String,
    pub action: String,
    pub resource: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
}

/// The call that waits for a decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingCall {
    pub effect_id: String,
    pub action: String,
    pub resource: String,
    pub tool: WorkspaceTool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The workspace digest the decision is bound to.
    pub workspace_digest: String,
}

/// The persisted state of a codemode batch.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CodeModeEnvelope {
    pub version: u32,
    pub tool_contract: u32,
    pub build: String,
    pub program: String,
    pub program_sha256: String,
    /// The VM bytes a suspended run resumes from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vm_b64: Option<String>,
    /// The workspace digest of the last suspend.
    pub workspace_digest: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending: Option<PendingCall>,
    /// The calls that already ran; an approved call never runs twice.
    #[serde(default)]
    pub calls: Vec<CallRecord>,
    #[serde(default)]
    pub logs: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
}

impl CodeModeEnvelope {
    /// A fresh envelope for a program.
    pub fn new(program: &str) -> Self {
        Self {
            version: CODEMODE_ENVELOPE_VERSION,
            tool_contract: TOOL_CONTRACT_VERSION,
            build: build_stamp(),
            program: program.to_string(),
            program_sha256: crate::contract::fingerprint_bytes(program.as_bytes()),
            vm_b64: None,
            workspace_digest: String::new(),
            pending: None,
            calls: Vec::new(),
            logs: Vec::new(),
            result: None,
        }
    }

    /// Whether the envelope belongs to this build and this tool contract.
    pub fn is_current(&self) -> bool {
        self.version == CODEMODE_ENVELOPE_VERSION
            && self.tool_contract == TOOL_CONTRACT_VERSION
            && self.build == build_stamp()
    }
}

/// A model authored program run over the gated workspace tools.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CodeModeBatch {
    pub id: String,
    pub session_id: String,
    pub program: String,
    pub capability_scope: Vec<String>,
    pub status: CodeModeStatus,
    pub created_at: i64,
}

/// What a run ended with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodeModeOutcome {
    /// The program finished.
    Completed {
        result: Option<Value>,
        logs: Vec<String>,
    },
    /// The program waits for a decision; the bytes resume it.
    Suspended {
        pending: PendingCall,
        vm_b64: String,
    },
    /// The program failed.
    Failed { tag: String, message: String },
}

/// The decision the host took for one effect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Allow,
    Deny,
}

struct RunState {
    verdicts: HashMap<String, Verdict>,
    ledger: Vec<CallRecord>,
    pending: Option<PendingCall>,
    expected: Option<PendingCall>,
    finished: Option<CodeModeOutcome>,
    logs: Vec<String>,
}

impl RunState {
    fn new() -> Self {
        Self {
            verdicts: HashMap::new(),
            ledger: Vec::new(),
            pending: None,
            expected: None,
            finished: None,
            logs: Vec::new(),
        }
    }
}

fn cap_logs(lines: impl IntoIterator<Item = String>) -> Vec<String> {
    lines
        .into_iter()
        .take(MAX_LOGS)
        .map(|line| line.chars().take(MAX_LOG_LINE).collect())
        .collect()
}

/// Everything a codemode run needs besides the program.
pub struct CodeModeContext {
    pub tools: WorkspaceTools,
    pub policy: PermissionPolicy,
    pub goofs: Option<GoofService>,
    pub model: Arc<dyn AgentModelBroker>,
    pub snapshots: SnapshotStore,
    locks: Locks,
    state: Mutex<RunState>,
    signal: Condvar,
    cancelled: AtomicBool,
}

impl CodeModeContext {
    /// Builds the context of one run.
    pub fn new(
        tools: WorkspaceTools,
        policy: PermissionPolicy,
        goofs: Option<GoofService>,
        model: Arc<dyn AgentModelBroker>,
        snapshots: SnapshotStore,
    ) -> Self {
        Self {
            tools,
            policy,
            goofs,
            model,
            snapshots,
            locks: Locks::default(),
            state: Mutex::new(RunState::new()),
            signal: Condvar::new(),
            cancelled: AtomicBool::new(false),
        }
    }

    /// Shares the writer lock of the session that owns the run.
    pub fn with_locks(mut self, locks: Locks) -> Self {
        self.locks = locks;
        self
    }

    /// Restores the ledger and the bounded logs of a suspended run.
    pub fn restore(&self, envelope: &CodeModeEnvelope) {
        let mut state = self.state.lock().expect("codemode mutex poisoned");
        state.ledger = envelope.calls.clone();
        state.logs = cap_logs(envelope.logs.clone());
        state.pending = None;
        state.expected = envelope.pending.clone();
    }

    /// The calls the run completed, oldest first.
    pub fn ledger(&self) -> Vec<CallRecord> {
        self.lock().ledger.clone()
    }

    /// The bounded logs the run emitted.
    pub fn logs(&self) -> Vec<String> {
        cap_logs(self.lock().logs.clone())
    }

    fn push_log(&self, message: impl AsRef<str>) {
        let mut state = self.lock();
        if state.logs.len() < MAX_LOGS {
            let line: String = message.as_ref().chars().take(MAX_LOG_LINE).collect();
            state.logs.push(line);
        }
    }

    /// The decision the host took for one effect.
    pub fn set_verdict(&self, effect_id: &str, verdict: Verdict) {
        let mut state = self.state.lock().expect("codemode mutex poisoned");
        state.verdicts.insert(effect_id.to_string(), verdict);
    }

    /// Stops the run at the next tool call.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.signal.notify_all();
    }

    fn lock(&self) -> MutexGuard<'_, RunState> {
        self.state.lock().expect("codemode mutex poisoned")
    }

    fn recorded(&self, effect_id: &str) -> Option<CallRecord> {
        self.lock()
            .ledger
            .iter()
            .find(|record| record.effect_id == effect_id)
            .cloned()
    }

    fn record(&self, record: CallRecord) {
        let mut state = self.lock();
        if !state
            .ledger
            .iter()
            .any(|entry| entry.effect_id == record.effect_id)
        {
            state.ledger.push(record);
        }
    }

    fn verdict(&self, effect_id: &str) -> Option<Verdict> {
        self.lock().verdicts.get(effect_id).copied()
    }

    fn expected(&self, effect_id: &str) -> Option<PendingCall> {
        self.lock()
            .expected
            .clone()
            .filter(|pending| pending.effect_id == effect_id)
    }

    /// Registers the call that waits for a decision.
    fn register_pending(&self, pending: PendingCall) {
        let mut state = self.lock();
        state.pending = Some(pending);
    }
}

/// The tools the program may call; the names are the globals of the VM.
const TOOL_NAMES: &[&str] = &[
    "readFile",
    "writeFile",
    "listFiles",
    "deleteFile",
    "moveFile",
    "validateGoof",
    "testGoof",
    "previewGoof",
    "applyGoof",
    "modelComplete",
];

/// The tokens a program may not use; the VM has no ambient file, network or timer access.
const BANNED_TOKENS: &[&str] = &[
    "require(",
    "import ",
    "process",
    "fetch(",
    "XMLHttpRequest",
    "WebSocket",
    "eval(",
    "new Function",
    "globalThis",
    "window",
    "document",
    "setTimeout",
    "setInterval",
    "setImmediate",
    "queueMicrotask",
    "WebAssembly",
    "Deno",
    "Bun",
    "localStorage",
    "indexedDB",
    "__proto__",
    "constructor",
    "Reflect",
    "Proxy",
    "Atomics",
    "SharedArrayBuffer",
];

/// Checks a program before the VM sees it.
pub fn validate_program(program: &str) -> AgentResult<()> {
    if program.trim().is_empty() {
        return Err(AgentError::new("codemode_empty", "the program is empty"));
    }
    if program.len() > MAX_PROGRAM_BYTES {
        return Err(AgentError::new(
            "codemode_too_large",
            "the program exceeds the source budget",
        ));
    }
    for token in BANNED_TOKENS {
        if program.contains(token) {
            return Err(AgentError::new(
                "codemode_forbidden",
                format!("the program may not use {token}"),
            ));
        }
    }
    Ok(())
}

/// Runs a program, or resumes a suspended one, over the gated tools.
pub fn execute(
    ctx: &Arc<CodeModeContext>,
    codemode_id: &str,
    program: &str,
    envelope: &CodeModeEnvelope,
) -> AgentResult<CodeModeOutcome> {
    validate_program(program)?;
    ctx.restore(envelope);
    let runtime = build_runtime(ctx.clone())?;
    let handle = match &envelope.vm_b64 {
        Some(encoded) => {
            let bytes = BASE64.decode(encoded.as_bytes()).map_err(|_| {
                AgentError::new("codemode_snapshot_invalid", "the snapshot is corrupt")
            })?;
            runtime.resume_bytes(&bytes).map_err(|error| {
                AgentError::new(
                    "codemode_snapshot_invalid",
                    format!("the snapshot cannot be resumed: {error}"),
                )
            })?
        }
        None => {
            let compiled = runtime.compile(program).map_err(|diagnostic| {
                AgentError::new(
                    "codemode_compile_failed",
                    format!("{}: {}", diagnostic.kind.name(), diagnostic.message_lossy()),
                )
            })?;
            runtime.program(
                psychoscript::Code::from(&compiled),
                &ProgramOptions::new().run_id(codemode_id.to_string()),
            )
        }
    };
    run_program(ctx, handle)
}

/// Runs the program on its own thread and waits for the end or a pending call.
fn merged_logs(ctx: &CodeModeContext, vm_logs: Vec<String>) -> Vec<String> {
    let mut logs = ctx.logs();
    logs.extend(vm_logs);
    cap_logs(logs)
}

fn run_program(
    ctx: &Arc<CodeModeContext>,
    program: psychoscript::Program,
) -> AgentResult<CodeModeOutcome> {
    let suspender = program.suspender();
    let shared = ctx.clone();
    let handle = std::thread::Builder::new()
        .name(format!("codemode-{}", ctx.tools.root().display()))
        .spawn(move || {
            let outcome = program.run_resumable();
            let end = match outcome {
                Ok(RunOutcome::Done(outcome)) => {
                    let logs = merged_logs(&shared, outcome.log_lines());
                    match outcome.result {
                        Ok(data) => CodeModeOutcome::Completed {
                            result: Some(data.to_json()),
                            logs,
                        },
                        Err(diagnostic) => CodeModeOutcome::Failed {
                            tag: diagnostic.kind.name().to_string(),
                            message: diagnostic.message_lossy().to_string(),
                        },
                    }
                }
                Ok(RunOutcome::Suspended(_)) => CodeModeOutcome::Failed {
                    tag: "codemode_suspended".to_string(),
                    message: "the run was suspended".to_string(),
                },
                Err(interrupted) => CodeModeOutcome::Failed {
                    tag: "codemode_interrupted".to_string(),
                    message: interrupted.to_string(),
                },
            };
            let mut state = shared.lock();
            state.finished = Some(end);
            drop(state);
            shared.signal.notify_all();
        })
        .map_err(|error| AgentError::new("codemode_thread", error.to_string()))?;

    let deadline = Instant::now() + Duration::from_millis(RUN_TIMEOUT_MS + 5_000);
    let pending = loop {
        let mut state = ctx.lock();
        if let Some(pending) = state.pending.clone() {
            break pending;
        }
        if let Some(finished) = state.finished.clone() {
            drop(state);
            let _ = handle.join();
            return Ok(finished);
        }
        if ctx.cancelled.load(Ordering::SeqCst) {
            drop(state);
            let _ = handle.join();
            return Ok(CodeModeOutcome::Failed {
                tag: "codemode_cancelled".to_string(),
                message: "the run was cancelled".to_string(),
            });
        }
        let (guard, _) = ctx
            .signal
            .wait_timeout(state, Duration::from_millis(25))
            .expect("codemode mutex poisoned");
        state = guard;
        if Instant::now() > deadline {
            drop(state);
            ctx.cancel();
            let _ = handle.join();
            return Ok(CodeModeOutcome::Failed {
                tag: "codemode_timeout".to_string(),
                message: "the program did not finish inside the time budget".to_string(),
            });
        }
    };

    let mut attempts = 0u32;
    loop {
        match suspender.suspend(None) {
            Ok(RunOutcome::Suspended(suspended)) => {
                let bytes = to_bytes(&suspended.state);
                let encoded = BASE64.encode(&bytes);
                let mut state = ctx.lock();
                state.pending = None;
                drop(state);
                let _ = handle.join();
                return Ok(CodeModeOutcome::Suspended {
                    pending: PendingCall {
                        effect_id: pending.effect_id,
                        action: pending.action,
                        resource: pending.resource,
                        tool: pending.tool,
                        reason: pending.reason,
                        workspace_digest: pending.workspace_digest,
                    },
                    vm_b64: encoded,
                });
            }
            Ok(RunOutcome::Done(outcome)) => {
                let _ = handle.join();
                let logs = merged_logs(ctx, outcome.log_lines());
                return Ok(match outcome.result {
                    Ok(data) => CodeModeOutcome::Completed {
                        result: Some(data.to_json()),
                        logs,
                    },
                    Err(diagnostic) => CodeModeOutcome::Failed {
                        tag: diagnostic.kind.name().to_string(),
                        message: diagnostic.message_lossy().to_string(),
                    },
                });
            }
            Err(error) => {
                attempts += 1;
                if attempts >= 64 {
                    let _ = handle.join();
                    return Ok(CodeModeOutcome::Failed {
                        tag: "codemode_suspend_refused".to_string(),
                        message: error.message,
                    });
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }
}

/// Builds the runtime of a run: the tools are globals, everything else is missing.
fn build_runtime(ctx: Arc<CodeModeContext>) -> AgentResult<Runtime> {
    let limits = Limits {
        timeout_ms: Some(RUN_TIMEOUT_MS),
        max_output_bytes: Some(256 * 1024),
        max_result_bytes: Some(256 * 1024),
        max_heap_bytes: Some(32 * 1024 * 1024),
        max_value_depth: Some(32),
        max_source_bytes: Some(MAX_PROGRAM_BYTES),
        clock: psychoscript::Clock::Wall,
        slice_ms: Some(RUN_SLICE_MS),
        max_steps: Some(RUN_MAX_STEPS),
        max_objects: Some(100_000),
        max_strings: Some(200_000),
        max_array_length: Some(100_000),
        ..Default::default()
    };
    let owner = Arc::clone(&ctx);
    Ok(Runtime::make().limits(limits).globals(move |_run| {
        let ctx = Arc::clone(&owner);
        let mut globals: Vec<(&str, HostFunction)> = Vec::new();
        for (index, name) in TOOL_NAMES.iter().enumerate() {
            let kind = ToolKind::from_index(index);
            globals.push((*name, host_function(ctx.clone(), kind, name)));
        }
        let log_ctx = ctx.clone();
        globals.push((
            "log",
            HostFunction::new(move |args: Vec<HostValue>, _call: &psychoscript::Call| {
                let message = match args.first() {
                    Some(value) => value
                        .as_str()
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("{value:?}")),
                    None => String::new(),
                };
                log_ctx.push_log(message);
                Ok(HostValue::Undefined)
            })
            .named("log"),
        ));
        globals
    }))
}

/// The tools the program may call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ToolKind {
    ReadFile,
    WriteFile,
    ListFiles,
    Delete,
    Move,
    ValidateGoof,
    TestGoof,
    PreviewGoof,
    ApplyGoof,
    ModelComplete,
}

impl ToolKind {
    fn from_index(index: usize) -> Self {
        match index {
            0 => Self::ReadFile,
            1 => Self::WriteFile,
            2 => Self::ListFiles,
            3 => Self::Delete,
            4 => Self::Move,
            5 => Self::ValidateGoof,
            6 => Self::TestGoof,
            7 => Self::PreviewGoof,
            8 => Self::ApplyGoof,
            _ => Self::ModelComplete,
        }
    }
}

/// Builds the host function of one tool.
fn host_function(ctx: Arc<CodeModeContext>, kind: ToolKind, name: &'static str) -> HostFunction {
    HostFunction::new_async(move |args: Vec<HostValue>, call| {
        let ctx = ctx.clone();
        async move {
            let tool = match build_tool(kind, &args) {
                Ok(tool) => tool,
                Err(error) => {
                    return Ok(HostValue::from_json(&json!({
                        "ok": false,
                        "tag": error.tag,
                        "message": error.message,
                    })));
                }
            };
            let effect_id = call.key();
            if let Some(record) = ctx.recorded(&effect_id) {
                return Ok(HostValue::from_json(
                    &record
                        .value
                        .clone()
                        .unwrap_or_else(|| json!({ "ok": record.ok })),
                ));
            }
            let decision = ctx.policy.decide(tool.action(), &tool.resource());
            let approved = match decision {
                crate::runner::GateDecision::Ask => match ctx.verdict(&effect_id) {
                    Some(Verdict::Deny) => Some(Verdict::Deny),
                    Some(Verdict::Allow) => {
                        let bound = ctx.expected(&effect_id).is_some_and(|expected| {
                            expected.action == tool.action()
                                && expected.resource == tool.resource()
                                && expected.tool == tool
                                && ctx
                                    .tools
                                    .digest()
                                    .map(|digest| digest == expected.workspace_digest)
                                    .unwrap_or(false)
                        });
                        if bound { Some(Verdict::Allow) } else { None }
                    }
                    None => None,
                },
                _ => None,
            };
            let verdict = match decision {
                crate::runner::GateDecision::Deny => Some(Verdict::Deny),
                crate::runner::GateDecision::Allow => None,
                crate::runner::GateDecision::Ask => match approved {
                    Some(verdict) => Some(verdict),
                    None => {
                        let digest = match ctx.tools.digest() {
                            Ok(digest) => digest,
                            Err(error) => {
                                let outcome =
                                    ToolOutcome::failed(error.tag, error.message.to_string());
                                ctx.record(CallRecord {
                                    effect_id,
                                    action: tool.action().to_string(),
                                    resource: tool.resource(),
                                    ok: false,
                                    value: Some(outcome.to_json()),
                                });
                                return Ok(HostValue::from_json(&outcome.to_json()));
                            }
                        };
                        ctx.register_pending(PendingCall {
                            effect_id: effect_id.clone(),
                            action: tool.action().to_string(),
                            resource: tool.resource(),
                            tool: tool.clone(),
                            reason: None,
                            workspace_digest: digest,
                        });
                        ctx.signal.notify_all();
                        std::future::pending::<()>().await;
                        return Ok(HostValue::Undefined);
                    }
                },
            };
            if verdict == Some(Verdict::Deny) {
                let outcome = ToolOutcome::failed("denied", "the permission rules deny this call");
                ctx.record(CallRecord {
                    effect_id,
                    action: tool.action().to_string(),
                    resource: tool.resource(),
                    ok: false,
                    value: Some(outcome.to_json()),
                });
                return Ok(HostValue::from_json(&outcome.to_json()));
            }
            let outcome = run_tool(&ctx, &tool);
            ctx.record(CallRecord {
                effect_id,
                action: tool.action().to_string(),
                resource: tool.resource(),
                ok: outcome.ok,
                value: Some(outcome.to_json()),
            });
            Ok(HostValue::from_json(&outcome.to_json()))
        }
    })
    .idempotent()
    .named(name)
}

/// Runs one tool inside the VM: the gate was checked before this call.
fn run_tool(ctx: &Arc<CodeModeContext>, tool: &WorkspaceTool) -> ToolOutcome {
    let lock_key = ctx.tools.lock_key(tool);
    let _guard = match ctx.locks.try_acquire(&lock_key) {
        Ok(guard) => guard,
        Err(error) => return ToolOutcome::failed("locked", error.to_string()),
    };
    if tool.mutates() {
        for path in tool.paths() {
            let _ = ctx.snapshots.capture_file(&ctx.tools, &path);
        }
    }
    let context = ToolContext {
        tools: &ctx.tools,
        goofs: ctx.goofs.as_ref(),
        model: ctx.model.as_ref(),
    };
    match ctx.tools.execute(tool, &context) {
        Ok(outcome) => outcome,
        Err(error) => ToolOutcome::failed(error.tag, error.message.to_string()),
    }
}

/// Reads the arguments of one call.
fn build_tool(kind: ToolKind, args: &[HostValue]) -> AgentResult<WorkspaceTool> {
    let text = |index: usize| -> Option<String> {
        args.get(index)
            .and_then(|value| value.as_str().map(str::to_string))
    };
    let required = |index: usize, name: &str| -> AgentResult<String> {
        text(index).ok_or_else(|| {
            AgentError::new("invalid_request", format!("the {name} argument is missing"))
                .with_path(name.to_string())
        })
    };
    Ok(match kind {
        ToolKind::ReadFile => WorkspaceTool::ReadFile {
            path: required(0, "path")?,
        },
        ToolKind::WriteFile => WorkspaceTool::WriteFile {
            path: required(0, "path")?,
            content: required(1, "content")?,
        },
        ToolKind::ListFiles => WorkspaceTool::ListFiles {
            path: text(0).unwrap_or_default(),
        },
        ToolKind::Delete => WorkspaceTool::Delete {
            path: required(0, "path")?,
        },
        ToolKind::Move => WorkspaceTool::Move {
            from: required(0, "from")?,
            to: required(1, "to")?,
        },
        ToolKind::ValidateGoof => WorkspaceTool::ValidateGoof {
            goof_id: required(0, "goofId")?,
        },
        ToolKind::TestGoof => WorkspaceTool::TestGoof {
            goof_id: required(0, "goofId")?,
        },
        ToolKind::PreviewGoof => WorkspaceTool::PreviewGoof {
            goof_id: required(0, "goofId")?,
        },
        ToolKind::ApplyGoof => WorkspaceTool::ApplyGoof {
            goof_id: required(0, "goofId")?,
            candidate_id: text(1),
        },
        ToolKind::ModelComplete => WorkspaceTool::ModelComplete {
            prompt: required(0, "prompt")?,
        },
    })
}
