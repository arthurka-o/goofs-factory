//! In-app agent sessions, the workspace tools, the approvals and
//! the codemode batch runner.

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
    ScriptedAgentModelBroker, UnavailableModelBroker,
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
pub use tools::{
    BuildScope, ToolOutcome, WorkspaceTool, WorkspaceTools, app_tool_names, build_tool_names,
    tool_definitions, truncate_tool_output,
};
