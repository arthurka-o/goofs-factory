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
    Title,
    Interpret,
    Delta,
    Acceptance,
}

impl CreationModelKind {
    /// Stable stage name of the model kind.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Title => "title",
            Self::Interpret => "interpret",
            Self::Delta => "delta",
            Self::Acceptance => "acceptance",
        }
    }

    fn script_key(self) -> &'static str {
        match self {
            Self::Title => "title",
            Self::Interpret => "interpret",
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
    pub finish_reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// The model seam of the creation workers.
pub trait CreationModelBroker: Send + Sync {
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
            model_attempt: Some(request.model_attempt),
            job_id: Some(request.job_id.clone()),
            stage: Some(request.kind.as_str().to_string()),
            ..Default::default()
        };
        let ModelCallOutcome { response, context } =
            complete_llm_with_context(&self.core, &self.usage, &params, context)?;
        let Some(text) = response.get("text").and_then(Value::as_str) else {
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
            text: text.to_string(),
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
        })
    }
}

/// A deterministic broker driven by a JSON script file for the e2e build.
pub struct ScriptedCreationModelBroker {
    queues: Mutex<HashMap<String, Vec<Value>>>,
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
            queues: Mutex::new(queues),
        })
    }
}

impl CreationModelBroker for ScriptedCreationModelBroker {
    fn complete(&self, request: &CreationModelRequest) -> GoofResult<CreationModelReply> {
        let key = request.kind.script_key().to_string();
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
            if request.kind == CreationModelKind::Title {
                return Ok(CreationModelReply {
                    text: scripted_title(&request.prompt),
                    input_units: 10.0,
                    output_units: 4.0,
                    finish_reason: "stop".to_string(),
                    model: Some("scripted".to_string()),
                });
            }
            return Err(GoofError::new(
                "script_exhausted",
                format!("the scripted creation broker has no {key} answer left"),
            ));
        };
        if let Some(expected) = entry
            .as_object_mut()
            .and_then(|object| object.remove("expectPrompt"))
        {
            for part in expected
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if !request.prompt.contains(part) {
                    return Err(GoofError::new(
                        "script_mismatch",
                        "missing conversation context",
                    ));
                }
            }
        }
        if let Some(delay) = entry.get("delayMs").and_then(Value::as_u64) {
            std::thread::sleep(std::time::Duration::from_millis(delay));
        }
        if let Some(error) = entry.get("error") {
            return Err(GoofError {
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
        let text = match &entry {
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
        })
    }
}

fn scripted_title(prompt: &str) -> String {
    let idea = prompt
        .split("Streamer idea:\n")
        .nth(1)
        .unwrap_or(prompt)
        .lines()
        .next()
        .unwrap_or("")
        .trim();
    let words = idea
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(4)
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>();
    if words.is_empty() {
        "New Goof".to_string()
    } else {
        words.join(" ")
    }
}

pub fn interpret_system(kind: super::interpret::AnswerKind) -> String {
    let policy = include_str!("../../../../packages/harness/prompts/creation/interpret.md");
    let creative = if matches!(kind, super::interpret::AnswerKind::Create) {
        include_str!("../../../../packages/harness/prompts/creation/brainstorm.md")
    } else {
        ""
    };
    let schema = super::interpret::answer_schema(kind);
    format!(
        "You are the Goofs Factory creation interpreter.\n\n{policy}\n\n{creative}\n{}\n\nReturn a JSON object matching this schema:\n{schema}",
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
