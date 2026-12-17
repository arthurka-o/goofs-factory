//! In-app agent sessions, the workspace tools, the approvals and the codemode batch runner.
//!
//! The agent works in the user workspace: it reads and writes files, validates, tests, previews and
//! applies goofs, and asks the brokered model for completions. Every call goes through the
//! permission gate; a call that needs a decision waits for the user, and the transcript, the
//! snapshots and the pending decisions live in SQLite so a session survives a restart.

pub mod codemode;
pub mod error;
pub mod model;
pub mod permissions;
pub mod service;
pub mod session;
pub mod snapshots;
pub mod tools;

pub use codemode::{
    CodeModeBatch, CodeModeEnvelope, CodeModeOutcome, CodeModeStatus, PendingCall, build_stamp,
    tool_contract_hash,
};
pub use error::{AgentError, AgentResult};
pub use model::{
    AgentModelBroker, AgentModelRequest, AgentModelResponse, AgentModelTurn, FakeModelBroker,
    GoofBrokerAdapter, UnavailableModelBroker,
};
pub use permissions::PermissionPolicy;
#[cfg(feature = "test-tooling")]
pub use service::register_test_methods;
pub use service::{AgentService, SessionTurn};
pub use session::{
    ApprovalDecision, ApprovalOutcome, ApprovalRequest, MessageRole, PendingApproval,
    PermissionRequest, QueuedMessage, Session, SessionKind, SessionMessage, SessionStatus,
    ToolResult, TurnContext,
};
pub use snapshots::{DiffReport, SnapshotStore, UndoOutcome};
pub use tools::{ToolOutcome, WorkspaceTool, WorkspaceTools};
