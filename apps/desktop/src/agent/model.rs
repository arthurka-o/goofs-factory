//! The model broker of the agent sessions: the desktop calls the vendor, the agent never sees a key.

use serde::{Deserialize, Serialize};

use super::error::{AgentError, AgentResult};
use super::tools::WorkspaceTool;

pub type AgentModelTurn = goofs_protocol::GatewayMessage;

/// What the agent asks the model for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AgentModelRequest {
    #[serde(skip)]
    pub model_attempt: u32,
    pub session_id: String,
    pub prompt: String,
    pub history: Vec<AgentModelTurn>,
    /// The tools the model may call.
    pub tools: Vec<String>,
    /// An optional session system prompt override.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system: Option<String>,
}

/// What the model answered.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct AgentModelResponse {
    #[serde(skip)]
    pub native_calls: Vec<goofs_protocol::GatewayToolCall>,
    /// The text the assistant says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// The tools the model wants to run, in order.
    #[serde(default)]
    pub tool_calls: Vec<WorkspaceTool>,
    /// A codemode program the model wants to run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codemode: Option<String>,
    /// The input tokens the vendor reported or the broker estimated.
    #[serde(default)]
    pub input_tokens: u64,
    /// The output tokens the vendor reported or the broker estimated.
    #[serde(default)]
    pub output_tokens: u64,
    #[serde(default)]
    pub estimated: bool,
    /// The vendor model name, when the broker knows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Provider-reported cached prompt tokens, when the vendor measured them.
    #[serde(
        default,
        alias = "cachedInputTokens",
        skip_serializing_if = "Option::is_none"
    )]
    pub cached_input_tokens: Option<u64>,
    /// Why a provider cache figure is unusable, when reported.
    #[serde(
        default,
        alias = "cacheInvalid",
        skip_serializing_if = "Option::is_none"
    )]
    pub cache_invalid: Option<String>,
    /// The vendor finish reason, such as stop or length.
    #[serde(
        default,
        alias = "finishReason",
        skip_serializing_if = "Option::is_none"
    )]
    pub finish_reason: Option<String>,
}

/// The model seam of the agent: the managed gateway and the BYOK path both sit behind it.
pub trait AgentModelBroker: Send + Sync {
    /// Completes one request.
    fn complete(&self, request: &AgentModelRequest) -> AgentResult<AgentModelResponse>;
}

/// A broker that answers without a vendor: the deterministic model of the test build.
#[derive(Debug, Clone, Default)]
pub struct FakeModelBroker {
    /// The answer every prompt gets when it carries no directive.
    pub fallback: Option<String>,
}

impl FakeModelBroker {
    /// A broker that answers every prompt with a fixed text.
    pub fn new() -> Self {
        Self::default()
    }

    /// A broker that answers with the given text.
    pub fn with_fallback(fallback: impl Into<String>) -> Self {
        Self {
            fallback: Some(fallback.into()),
        }
    }

    /// Reads the directives of a prompt.
    fn parse(&self, prompt: &str) -> AgentModelResponse {
        let mut response = AgentModelResponse::default();
        let mut program = String::new();
        let mut in_program = false;
        let mut in_codemode = false;
        for line in prompt.lines() {
            let trimmed = line.trim();
            if trimmed.starts_with("```") {
                in_program = !in_program;
                if !in_program {
                    in_codemode = false;
                }
                continue;
            }
            if in_program {
                program.push_str(line);
                program.push('\n');
                continue;
            }
            if in_codemode {
                if trimmed.is_empty() {
                    in_codemode = false;
                    continue;
                }
                if trimmed.starts_with("say ") || trimmed.starts_with("tool ") {
                    in_codemode = false;
                } else {
                    program.push_str(line);
                    program.push('\n');
                    continue;
                }
            }
            if let Some(rest) = trimmed.strip_prefix("tool ") {
                match serde_json::from_str::<WorkspaceTool>(rest.trim()) {
                    Ok(tool) => response.tool_calls.push(tool),
                    Err(error) => {
                        response.tool_calls.push(WorkspaceTool::ModelComplete {
                            prompt: format!("invalid tool directive: {error}"),
                        });
                    }
                }
                continue;
            }
            if let Some(rest) = trimmed.strip_prefix("codemode") {
                let rest = rest.trim_start();
                if rest.is_empty() {
                    in_codemode = true;
                } else {
                    program.push_str(rest);
                    program.push('\n');
                }
                continue;
            }
            if let Some(rest) = trimmed.strip_prefix("say ") {
                response.message = Some(rest.to_string());
            }
        }
        if !program.trim().is_empty() {
            response.codemode = Some(program);
        }
        if response.message.is_none()
            && response.tool_calls.is_empty()
            && response.codemode.is_none()
        {
            response.message = Some(
                self.fallback
                    .clone()
                    .unwrap_or_else(|| format!("ack: {}", prompt.trim())),
            );
        }
        response
    }
}

impl AgentModelBroker for FakeModelBroker {
    fn complete(&self, request: &AgentModelRequest) -> AgentResult<AgentModelResponse> {
        Ok(self.parse(&request.prompt))
    }
}

/// A deterministic agent broker driven by a JSON script file for the e2e build.
pub struct ScriptedAgentModelBroker {
    queue: std::sync::Mutex<std::collections::VecDeque<serde_json::Value>>,
}

impl ScriptedAgentModelBroker {
    /// Reads the script named by `GOOFS_TEST_AGENT_SCRIPT`, when set.
    pub fn from_env() -> Option<Self> {
        let path = std::env::var("GOOFS_TEST_AGENT_SCRIPT").ok()?;
        let raw = std::fs::read_to_string(&path).ok()?;
        let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
        let items = value
            .as_array()
            .cloned()
            .or_else(|| {
                value
                    .get("responses")
                    .and_then(serde_json::Value::as_array)
                    .cloned()
            })
            .unwrap_or_default();
        Some(Self {
            queue: std::sync::Mutex::new(items.into_iter().collect()),
        })
    }
}

impl AgentModelBroker for ScriptedAgentModelBroker {
    fn complete(&self, request: &AgentModelRequest) -> AgentResult<AgentModelResponse> {
        let entry = {
            let mut guard = self
                .queue
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.pop_front()
        };
        let Some(entry) = entry else {
            return Err(AgentError::new(
                "script_exhausted",
                format!(
                    "the scripted agent broker has no answer left for {}",
                    request.session_id
                ),
            ));
        };
        for (key, include) in [("expectSystem", true), ("excludeSystem", false)] {
            let system = request.system.as_deref().unwrap_or_default();
            if entry[key]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|part| part.as_str())
                .any(|part| system.contains(part) != include)
            {
                return Err(AgentError::new(
                    "script_mismatch",
                    format!("unexpected builder context: {key}"),
                ));
            }
        }
        if let Some(expected) = entry.get("expectTools")
            && *expected != serde_json::json!(request.tools)
        {
            return Err(AgentError::new(
                "script_mismatch",
                "unexpected workspace tools",
            ));
        }
        if let Some(delay) = entry.get("delayMs").and_then(serde_json::Value::as_u64) {
            std::thread::sleep(std::time::Duration::from_millis(delay));
        }
        if let Some(error) = entry.get("error") {
            let mut failure = AgentError::new(
                error
                    .get("tag")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("model_error"),
                error
                    .get("message")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("scripted agent failure"),
            );
            if error
                .get("retryable")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false)
            {
                failure = failure.retryable();
            }
            return Err(failure);
        }
        let mut response: AgentModelResponse = serde_json::from_value(entry).map_err(|error| {
            AgentError::new(
                "script_invalid",
                format!("invalid scripted agent answer: {error}"),
            )
        })?;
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
        }
        Ok(response)
    }
}

/// A broker that never answers; the release build without a configured vendor.
#[derive(Debug, Clone, Copy, Default)]
pub struct UnavailableModelBroker;

impl AgentModelBroker for UnavailableModelBroker {
    fn complete(&self, _request: &AgentModelRequest) -> AgentResult<AgentModelResponse> {
        Err(AgentError::new(
            "model_unavailable",
            "no model broker is configured for this profile",
        ))
    }
}
