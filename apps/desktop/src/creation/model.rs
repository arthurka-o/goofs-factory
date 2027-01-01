//! Creation model calls over the desktop LLM path, plus the deterministic test script.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::core::AppCore;
use crate::desktop::{ModelCallOutcome, complete_llm_with_context};
use crate::goofs::error::{GoofError, GoofResult};
use crate::integrations::llm::ModelCallContext;
use crate::integrations::usage::UsageLedger;

/// The model stage that is asking.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CreationModelKind {
    Interpret,
    Conversation,
    Delta,
    Acceptance,
}

impl CreationModelKind {
    /// Stable stage name of the model kind.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Interpret => "interpret",
            Self::Conversation => "conversation",
            Self::Delta => "delta",
            Self::Acceptance => "acceptance",
        }
    }
}

/// One creation model call.
#[derive(Debug, Clone)]
pub struct CreationModelRequest {
    pub model_attempt: u32,
    pub job_id: String,
    pub kind: CreationModelKind,
    pub system: String,
    pub prompt: String,
    pub max_output_tokens: u32,
}

/// The answer and vendor usage of one creation model call.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreationModelReply {
    pub text: String,
    #[serde(default)]
    pub input_units: f64,
    #[serde(default)]
    pub output_units: f64,
    #[serde(default)]
    pub estimated: bool,
    #[serde(default)]
    pub finish_reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// Provider-reported cached prompt tokens, when the vendor measured them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached_input_tokens: Option<u64>,
    /// Why a provider cache figure is unusable, when reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_invalid: Option<String>,
}

/// The model seam of the creation workers.
pub trait CreationModelBroker: Send + Sync {
    fn conversation(&self) -> Option<super::jobs::Conversation> {
        Some(super::jobs::Conversation::BriefV1)
    }
    /// Completes one creation request.
    fn complete(&self, request: &CreationModelRequest) -> GoofResult<CreationModelReply>;
}

/// The production broker over the configured desktop LLM.
pub struct DesktopCreationModelBroker {
    core: AppCore,
    usage: UsageLedger,
}

impl DesktopCreationModelBroker {
    /// Builds the broker over the desktop LLM path.
    pub fn new(core: AppCore, usage: UsageLedger) -> Self {
        Self { core, usage }
    }
}

impl CreationModelBroker for DesktopCreationModelBroker {
    fn complete(&self, request: &CreationModelRequest) -> GoofResult<CreationModelReply> {
        let started = std::time::Instant::now();
        let params = json!({
            "system": request.system,
            "prompt": request.prompt,
            "maxOutputTokens": request.max_output_tokens,
        });
        let context = ModelCallContext {
            gateway_v2: request.kind == CreationModelKind::Conversation,
            model_attempt: Some(request.model_attempt),
            job_id: Some(request.job_id.clone()),
            stage: Some(request.kind.as_str().to_string()),
            ..Default::default()
        };
        let ModelCallOutcome { response, context } =
            complete_llm_with_context(&self.core, &self.usage, &params, context)?;
        let text = if request.kind == CreationModelKind::Conversation
            && response["toolCalls"]
                .as_array()
                .is_some_and(|calls| !calls.is_empty())
        {
            String::new()
        } else if let Some(text) = response.get("text").and_then(Value::as_str) {
            text.to_owned()
        } else {
            let mut fields = json!({
                "errorCategory": "model_output",
                "elapsedMs": started.elapsed().as_millis() as u64,
            });
            context.attach(&mut fields, context.request_id.as_deref());
            crate::diagnostics::record("model.error", fields);
            return Err(GoofError::new("model_output", "the model returned no text"));
        };
        let usage = response.get("usage").cloned().unwrap_or(Value::Null);
        let finish_reason = response
            .get("finishReason")
            .or_else(|| response.get("finish_reason"))
            .and_then(Value::as_str)
            .unwrap_or("stop")
            .to_string();
        Ok(CreationModelReply {
            text,
            input_units: usage
                .get("input_units")
                .or_else(|| usage.get("inputUnits"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            output_units: usage
                .get("output_units")
                .or_else(|| usage.get("outputUnits"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            finish_reason,
            model: response
                .get("model")
                .and_then(Value::as_str)
                .map(str::to_string),
            estimated: response["estimated"] == true,
            cached_input_tokens: response.get("cachedInputTokens").and_then(Value::as_u64),
            cache_invalid: response
                .get("cacheInvalid")
                .and_then(Value::as_str)
                .map(str::to_string),
        })
    }
}

/// A deterministic broker driven by a JSON script file for the e2e build.
pub struct ScriptedCreationModelBroker {
    queues: Mutex<HashMap<String, Vec<Value>>>,
    conversation: bool,
}

impl ScriptedCreationModelBroker {
    /// Reads the script named by `GOOFS_TEST_CREATION_SCRIPT`, when set.
    pub fn from_env() -> Option<Self> {
        let path = std::env::var("GOOFS_TEST_CREATION_SCRIPT").ok()?;
        let raw = std::fs::read_to_string(&path).ok()?;
        let value: Value = serde_json::from_str(&raw).ok()?;
        let mut queues = HashMap::new();
        if let Some(object) = value.as_object() {
            for (key, list) in object {
                if let Some(items) = list.as_array() {
                    queues.insert(key.clone(), items.clone());
                }
            }
        }
        Some(Self {
            conversation: queues.contains_key("conversation"),
            queues: Mutex::new(queues),
        })
    }
}

impl CreationModelBroker for ScriptedCreationModelBroker {
    fn conversation(&self) -> Option<super::jobs::Conversation> {
        self.conversation
            .then_some(super::jobs::Conversation::BriefV1)
    }

    fn complete(&self, request: &CreationModelRequest) -> GoofResult<CreationModelReply> {
        let key = request.kind.as_str().to_string();
        let entry = {
            let mut guard = self
                .queues
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let queue = guard.get_mut(&key);
            match queue {
                Some(queue) if !queue.is_empty() => Some(queue.remove(0)),
                _ => None,
            }
        };
        let Some(mut entry) = entry else {
            return Err(GoofError::new(
                "script_exhausted",
                format!("the scripted creation broker has no {key} answer left"),
            ));
        };
        for (key, source, include) in [
            ("expectPrompt", &request.prompt, true),
            ("expectSystem", &request.system, true),
            ("excludeSystem", &request.system, false),
        ] {
            let Some(expected) = entry.as_object_mut().and_then(|object| object.remove(key)) else {
                continue;
            };
            for part in expected
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if source.contains(part) != include {
                    return Err(GoofError::new(
                        "script_mismatch",
                        format!("unexpected creation context: {key}"),
                    ));
                }
            }
        }
        if let Some(delay) = entry.get("delayMs").and_then(Value::as_u64) {
            std::thread::sleep(std::time::Duration::from_millis(delay));
        }
        if let Some(error) = entry.get("error") {
            return Err(GoofError {
                cause: None,
                origin: None,
                tag: error
                    .get("tag")
                    .and_then(Value::as_str)
                    .unwrap_or("model_error")
                    .to_string(),
                message: error
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("scripted model failure")
                    .into(),
                path: error.get("path").and_then(Value::as_str).map(Into::into),
                expected: None,
                retryable: error
                    .get("retryable")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                log_ref: None,
            });
        }
        let cached_input_tokens = entry
            .get("cachedInputTokens")
            .or_else(|| entry.get("cached_input_tokens"))
            .and_then(Value::as_u64);
        let cache_invalid = entry
            .get("cacheInvalid")
            .or_else(|| entry.get("cache_invalid"))
            .and_then(Value::as_str)
            .map(str::to_string);
        if let Some(object) = entry.as_object_mut() {
            object.remove("cachedInputTokens");
            object.remove("cached_input_tokens");
            object.remove("cacheInvalid");
            object.remove("cache_invalid");
        }
        let text = match &entry {
            Value::Object(object) if object.contains_key("toolCalls") => String::new(),
            Value::String(text) => text.clone(),
            Value::Object(object) if object.contains_key("text") => object
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            other => serde_json::to_string(other)?,
        };
        let finish_reason = entry
            .get("finishReason")
            .or_else(|| entry.get("finish_reason"))
            .and_then(Value::as_str)
            .unwrap_or("stop")
            .to_string();
        Ok(CreationModelReply {
            text,
            input_units: 100.0,
            output_units: 200.0,
            finish_reason,
            model: Some("scripted".to_string()),
            estimated: false,
            cached_input_tokens,
            cache_invalid,
        })
    }
}

pub fn interpret_system(kind: super::interpret::AnswerKind) -> String {
    use super::interpret::AnswerKind;
    let policy = include_str!("../../../../packages/harness/prompts/creation/interpret.md");
    let question = include_str!("../../../../packages/harness/prompts/creation/question.md");
    let visual = include_str!("../../../../packages/harness/prompts/creation/visual-change.md");
    let (mode, questions, styling) = match kind {
        AnswerKind::Create => (
            include_str!("../../../../packages/harness/prompts/creation/brainstorm.md"),
            question,
            "",
        ),
        AnswerKind::Review => (
            include_str!("../../../../packages/harness/prompts/creation/review.md"),
            question,
            visual,
        ),
        AnswerKind::Revise => (
            include_str!("../../../../packages/harness/prompts/creation/revise.md"),
            "",
            visual,
        ),
        AnswerKind::Delta => (
            "Judge only edited or added ids. Return one item per id. Set problem on each unclear, unsafe or unbuildable item.",
            "",
            "",
        ),
    };
    let schema = super::interpret::answer_schema(kind);
    format!(
        "You are the Goofs Factory creation interpreter.\n\n{policy}\n\n{mode}\n{questions}\n{styling}\n{}\n\nReturn only one JSON object. Include outcome at the top level and match this schema:\n{schema}",
        super::acceptance::live_input_reference()
    )
}

pub fn acceptance_system() -> String {
    let policy = include_str!("../../../../packages/harness/prompts/creation/acceptance.md");
    let testing = include_str!("../../../../packages/harness/prompts/testing.md");
    format!(
        "You author the frozen acceptance tests of a goof.\n\n{policy}\n\n{testing}\n\n{}",
        super::acceptance::live_input_reference()
    )
}

/// Extracts the first JSON object from a model reply.
pub fn parse_json_object(text: &str) -> Option<Value> {
    let trimmed = text.trim();
    let stripped = strip_fences(trimmed);
    if let Ok(value) = serde_json::from_str::<Value>(stripped)
        && value.is_object()
    {
        return Some(value);
    }
    let start = stripped.find('{')?;
    let end = stripped.rfind('}')?;
    if end <= start {
        return None;
    }
    let value: Value = serde_json::from_str(&stripped[start..=end]).ok()?;
    value.is_object().then_some(value)
}

/// Strips a surrounding markdown fence from a model reply.
pub fn strip_fences(text: &str) -> &str {
    if !text.starts_with("```") {
        return text;
    }
    let body = text
        .split_once('\n')
        .map(|(_, rest)| rest)
        .unwrap_or_default();
    body.strip_suffix("```").unwrap_or(body).trim_end()
}

/// Reads either a JSON source envelope or a raw test source reply.
pub fn extract_acceptance_source(text: &str) -> String {
    if let Some(value) = parse_json_object(text) {
        if let Some(source) = value.get("source").and_then(Value::as_str) {
            return source.trim().to_string();
        }
        if let Some(source) = value.get("text").and_then(Value::as_str) {
            return source.trim().to_string();
        }
    }
    strip_fences(text.trim()).trim().to_string()
}

/// A shared handle used by the service.
pub type SharedCreationModel = Arc<dyn CreationModelBroker>;
