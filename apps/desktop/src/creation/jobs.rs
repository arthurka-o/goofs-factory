//! Creation job stages, records and transitions.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::goofs::error::{GoofError, GoofResult};
use crate::storage::{CreationEventRecord, CreationJobRecord, now_ms};

use super::contract::Contract;

/// One creation job stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobStage {
    Interpreting,
    Brainstorming,
    AwaitingContract,
    Accepting,
    Building,
    Verifying,
    Done,
    Answered,
    Blocked,
    Failed,
    Cancelled,
    Interrupted,
}

impl JobStage {
    /// Stable string form of a stage.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Interpreting => "interpreting",
            Self::Brainstorming => "brainstorming",
            Self::AwaitingContract => "awaiting_contract",
            Self::Accepting => "accepting",
            Self::Building => "building",
            Self::Verifying => "verifying",
            Self::Done => "done",
            Self::Answered => "answered",
            Self::Blocked => "blocked",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
            Self::Interrupted => "interrupted",
        }
    }

    /// Parses a stored stage name.
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "interpreting" => Some(Self::Interpreting),
            "brainstorming" => Some(Self::Brainstorming),
            "awaiting_contract" => Some(Self::AwaitingContract),
            "accepting" => Some(Self::Accepting),
            "building" => Some(Self::Building),
            "verifying" => Some(Self::Verifying),
            "done" => Some(Self::Done),
            "answered" => Some(Self::Answered),
            "blocked" => Some(Self::Blocked),
            "failed" => Some(Self::Failed),
            "cancelled" => Some(Self::Cancelled),
            "interrupted" => Some(Self::Interrupted),
            _ => None,
        }
    }

    /// Terminal stages cannot transition further.
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Done | Self::Answered | Self::Failed | Self::Cancelled
        )
    }

    /// Whether a job in this stage holds the lock of its target.
    pub fn holds_target_lock(self) -> bool {
        !self.is_terminal()
    }

    /// Whether this stage is a live background stage that becomes interrupted on restart.
    pub fn is_active(self) -> bool {
        matches!(
            self,
            Self::Interpreting | Self::Accepting | Self::Building | Self::Verifying
        )
    }
}

/// Whether a stage transition is allowed.
pub fn can_transition(from: JobStage, to: JobStage) -> bool {
    if from == to {
        return true;
    }
    match from {
        JobStage::Interpreting => matches!(
            to,
            JobStage::Brainstorming
                | JobStage::AwaitingContract
                | JobStage::Answered
                | JobStage::Blocked
                | JobStage::Failed
                | JobStage::Cancelled
                | JobStage::Interrupted
        ),
        JobStage::AwaitingContract => matches!(
            to,
            JobStage::Interpreting
                | JobStage::Accepting
                | JobStage::Failed
                | JobStage::Cancelled
                | JobStage::Interrupted
        ),
        JobStage::Accepting => matches!(
            to,
            JobStage::AwaitingContract
                | JobStage::Building
                | JobStage::Failed
                | JobStage::Cancelled
                | JobStage::Interrupted
        ),
        JobStage::Building => matches!(
            to,
            JobStage::Verifying | JobStage::Failed | JobStage::Cancelled | JobStage::Interrupted
        ),
        JobStage::Verifying => matches!(
            to,
            JobStage::Building
                | JobStage::Done
                | JobStage::Failed
                | JobStage::Cancelled
                | JobStage::Interrupted
        ),
        JobStage::Brainstorming | JobStage::Blocked => {
            matches!(to, JobStage::Interpreting | JobStage::Cancelled)
        }
        JobStage::Interrupted => matches!(
            to,
            JobStage::Interpreting
                | JobStage::AwaitingContract
                | JobStage::Accepting
                | JobStage::Building
                | JobStage::Verifying
                | JobStage::Failed
                | JobStage::Cancelled
        ),
        JobStage::Done | JobStage::Answered | JobStage::Failed | JobStage::Cancelled => false,
    }
}

/// Whether a job creates a new goof or revises one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CreationMode {
    #[default]
    Create,
    Revise,
}

// Absence pins an existing job to its original reply format, including on resume.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Conversation {
    BriefV1,
}

/// The request a creation job was started from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreationRequest {
    pub description: String,
    pub platforms: Vec<String>,
    #[serde(default)]
    pub mode: CreationMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<Conversation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_tree: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_contract: Option<Contract>,
}

/// A durable creation job in its public JSON form.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreationJob {
    pub id: String,
    pub draft_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goof_id: Option<String>,
    #[serde(default)]
    pub mode: CreationMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conversation: Option<Conversation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_tree: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_contract: Option<Contract>,
    pub stage: JobStage,
    pub contract_revision: u32,
    pub description: String,
    pub platforms: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contract: Option<Contract>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<crate::goofs::error::GoofError>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl CreationJob {
    /// Builds a fresh job in the interpreting stage.
    pub fn new(draft_id: String, request: CreationRequest) -> Self {
        let now = now_ms();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            draft_id,
            goof_id: None,
            mode: request.mode,
            conversation: request.conversation,
            base_tree: request.base_tree,
            base_contract: request.base_contract,
            stage: JobStage::Interpreting,
            contract_revision: 0,
            description: request.description,
            platforms: request.platforms,
            contract: None,
            result: None,
            error: None,
            created_at: now,
            updated_at: now,
        }
    }

    /// Parses a stored creation job record.
    pub fn from_record(record: CreationJobRecord) -> GoofResult<Self> {
        let stage = JobStage::parse(&record.stage).ok_or_else(|| {
            GoofError::new(
                "invalid_job",
                format!("unknown creation stage: {}", record.stage),
            )
            .with_path(record.id.clone())
        })?;
        let request: CreationRequest = serde_json::from_str(&record.request_json)?;
        let contract = record
            .contract_json
            .as_deref()
            .map(serde_json::from_str::<Contract>)
            .transpose()?;
        let result = record
            .result_json
            .as_deref()
            .map(serde_json::from_str::<Value>)
            .transpose()?;
        let error = record
            .error_json
            .as_deref()
            .map(serde_json::from_str::<crate::goofs::error::GoofError>)
            .transpose()?;
        Ok(Self {
            id: record.id,
            draft_id: record.draft_id,
            goof_id: record.goof_id,
            mode: request.mode,
            conversation: request.conversation,
            base_tree: request.base_tree,
            base_contract: request.base_contract,
            stage,
            contract_revision: u32::try_from(record.contract_revision).unwrap_or(0),
            description: request.description,
            platforms: request.platforms,
            contract,
            result,
            error,
            created_at: record.created_at,
            updated_at: record.updated_at,
        })
    }

    /// Serializes the job into its storage record.
    pub fn to_record(&self) -> serde_json::Result<CreationJobRecord> {
        let request = CreationRequest {
            description: self.description.clone(),
            platforms: self.platforms.clone(),
            mode: self.mode,
            conversation: self.conversation,
            base_tree: self.base_tree.clone(),
            base_contract: self.base_contract.clone(),
        };
        Ok(CreationJobRecord {
            id: self.id.clone(),
            draft_id: self.draft_id.clone(),
            goof_id: self.goof_id.clone(),
            stage: self.stage.as_str().to_string(),
            contract_revision: i64::from(self.contract_revision),
            request_json: serde_json::to_string(&request)?,
            contract_json: self
                .contract
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            result_json: self
                .result
                .as_ref()
                .map(serde_json::to_string)
                .transpose()?,
            error_json: self.error.as_ref().map(serde_json::to_string).transpose()?,
            created_at: self.created_at,
            updated_at: self.updated_at,
        })
    }

    /// Metadata fields shared by creation diagnostic events.
    pub fn diagnostic_fields(&self) -> Value {
        let mode = match self.mode {
            CreationMode::Create => "create",
            CreationMode::Revise => "revise",
        };
        let mut fields = serde_json::Map::new();
        fields.insert("jobId".to_string(), json!(self.id));
        fields.insert("mode".to_string(), json!(mode));
        if let Some(version) = self.conversation {
            fields.insert("interface".into(), json!(version));
        }
        fields.insert("stage".to_string(), json!(self.stage.as_str()));
        fields.insert(
            "elapsedMs".to_string(),
            json!(now_ms().saturating_sub(self.created_at)),
        );
        if let Some(result) = &self.result {
            for key in ["candidateId", "sessionId"] {
                if let Some(value) = result.get(key).and_then(Value::as_str) {
                    fields.insert(key.to_string(), json!(value));
                }
            }
        }
        Value::Object(fields)
    }

    // Two replies can land in the same millisecond. A rendered action belongs to just one turn.
    pub fn touch(&mut self, now: i64) {
        self.updated_at = now.max(self.updated_at.saturating_add(1));
    }

    /// Moves the job to another stage when the transition is allowed.
    pub fn transition(&mut self, next: JobStage, now: i64) -> GoofResult<()> {
        if !can_transition(self.stage, next) {
            return Err(GoofError::new(
                "invalid_transition",
                format!(
                    "cannot move a creation job from {} to {}",
                    self.stage.as_str(),
                    next.as_str()
                ),
            )
            .with_path("stage"));
        }
        let previous = self.stage.as_str();
        self.stage = next;
        self.touch(now);
        let mut fields = self.diagnostic_fields();
        if let Some(object) = fields.as_object_mut() {
            object.insert("previousStage".to_string(), json!(previous));
            object.insert(
                "elapsedMs".to_string(),
                json!(now.saturating_sub(self.created_at)),
            );
        }
        crate::diagnostics::record("creation.stage", fields);
        Ok(())
    }

    /// The stable identifier this job locks and targets.
    pub fn target_id(&self) -> &str {
        self.goof_id.as_deref().unwrap_or(self.draft_id.as_str())
    }
}

/// One append-only event of a creation job.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreationEvent {
    pub seq: i64,
    pub kind: String,
    pub payload: Value,
    pub created_at: i64,
}

impl CreationEvent {
    /// Parses a stored event record.
    pub fn from_record(record: CreationEventRecord) -> GoofResult<Self> {
        Ok(Self {
            seq: record.seq,
            kind: record.kind,
            payload: serde_json::from_str(&record.payload_json)?,
            created_at: record.created_at,
        })
    }
}
