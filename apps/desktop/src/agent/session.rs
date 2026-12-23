//! Sessions, their messages and the approvals they wait for.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::storage::now_ms;

use super::tools::WorkspaceTool;

/// The kind of an agent session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SessionKind {
    App,
    CodeMode,
    Build,
}

impl SessionKind {
    /// The stable name of the kind.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::App => "app",
            Self::CodeMode => "codemode",
            Self::Build => "build",
        }
    }

    /// Parses a stored kind.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "app" => Some(Self::App),
            "codemode" => Some(Self::CodeMode),
            "build" => Some(Self::Build),
            _ => None,
        }
    }
}

/// The state of an agent session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    Idle,
    Running,
    WaitingApproval,
    Completed,
    Cancelled,
    Failed,
}

impl SessionStatus {
    /// The stable name of the status.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Running => "running",
            Self::WaitingApproval => "waiting_approval",
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::Failed => "failed",
        }
    }

    /// Parses a stored status.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "idle" => Some(Self::Idle),
            "running" => Some(Self::Running),
            "waiting_approval" => Some(Self::WaitingApproval),
            "completed" => Some(Self::Completed),
            "cancelled" => Some(Self::Cancelled),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }

    /// Whether the session waits for a decision.
    pub fn is_waiting(&self) -> bool {
        matches!(self, Self::WaitingApproval)
    }
}

/// The author of a message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MessageRole {
    User,
    Assistant,
    System,
    Tool,
}

impl MessageRole {
    /// The stable name of the role.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::System => "system",
            Self::Tool => "tool",
        }
    }

    /// Parses a stored role.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "user" => Some(Self::User),
            "assistant" => Some(Self::Assistant),
            "system" => Some(Self::System),
            "tool" => Some(Self::Tool),
            _ => None,
        }
    }
}

/// One message of a session.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionMessage {
    #[serde(skip)]
    pub(crate) calls_json: Option<String>,
    #[serde(skip)]
    pub(crate) call_id: Option<String>,
    pub id: String,
    pub session_id: String,
    pub role: MessageRole,
    pub content: String,
    pub created_at: i64,
}

/// An agent session.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub id: String,
    pub kind: SessionKind,
    pub title: Option<String>,
    pub status: SessionStatus,
    pub model: Option<String>,
    pub goof_id: Option<String>,
    pub messages: Vec<SessionMessage>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl Session {
    /// Creates an empty session.
    pub fn new(id: impl Into<String>, kind: SessionKind) -> Self {
        let now = now_ms();
        Self {
            id: id.into(),
            kind,
            title: None,
            status: SessionStatus::Idle,
            model: None,
            goof_id: None,
            messages: Vec::new(),
            created_at: now,
            updated_at: now,
        }
    }

    /// Appends a message and refreshes the update time.
    pub fn push_message(&mut self, role: MessageRole, content: impl Into<String>) {
        let now = now_ms();
        self.messages.push(SessionMessage {
            calls_json: None,
            call_id: None,
            id: uuid::Uuid::new_v4().to_string(),
            session_id: self.id.clone(),
            role,
            content: content.into(),
            created_at: now,
        });
        self.updated_at = now;
    }
}

/// A permission the agent asks for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionRequest {
    pub action: String,
    pub resource: String,
    pub effect: String,
    pub reason: Option<String>,
}

/// A request waiting for a decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovalRequest {
    pub id: String,
    pub session_id: String,
    pub request: PermissionRequest,
    pub requested_at: i64,
}

/// The decision taken for an approval request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalDecision {
    Allow,
    Deny,
}

impl ApprovalDecision {
    /// The stable name of the decision.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Deny => "deny",
        }
    }
}

/// The outcome of an approval request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApprovalOutcome {
    pub id: String,
    pub session_id: String,
    pub decision: ApprovalDecision,
    pub decided_by: Option<String>,
    pub decided_at: i64,
}

/// One action of a model turn that waits for a decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingApproval {
    pub id: String,
    pub session_id: String,
    pub action: String,
    pub resource: String,
    pub effect: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The exact tool the decision is about.
    pub tool: WorkspaceTool,
    /// The whole tool batch of the model turn, so the turn continues where it stopped.
    #[serde(default)]
    pub batch: Vec<WorkspaceTool>,
    /// The index of the tool inside the batch.
    #[serde(default)]
    pub index: usize,
    /// The workspace digest the decision is bound to.
    pub workspace_digest: String,
    /// The codemode batch the decision belongs to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codemode_id: Option<String>,
    /// The effect id the approved call runs under.
    pub effect_id: String,
    pub requested_at: i64,
}

impl PendingApproval {
    /// The request shape the UI shows.
    pub fn request(&self) -> PermissionRequest {
        PermissionRequest {
            action: self.action.clone(),
            resource: self.resource.clone(),
            effect: self.effect.clone(),
            reason: self.reason.clone(),
        }
    }
}

/// One queued message of a session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedMessage {
    pub id: String,
    pub session_id: String,
    pub content: String,
    pub queued_at: i64,
}

/// The transcript of a turn, kept for the UI and the model context.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TurnContext {
    #[serde(default)]
    pub(crate) native_ids: Vec<String>,
    #[serde(default)]
    pub(crate) executing: bool,
    pub session_id: String,
    /// The tool batch of the model turn that is being executed.
    #[serde(default)]
    pub batch: Vec<WorkspaceTool>,
    /// The index of the tool inside the batch.
    #[serde(default)]
    pub index: usize,
    /// The pending decision that stopped the turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval_id: Option<String>,
    /// Whether the turn was cancelled.
    #[serde(default)]
    pub cancelled: bool,
}

/// The JSON shape of a tool result the transcript carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolResult {
    pub tool: String,
    pub resource: String,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
}
