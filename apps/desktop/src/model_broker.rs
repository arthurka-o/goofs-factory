//! Model brokers over the managed gateway or BYOK path, with prompts from the harness docs.

mod deepseek;

use serde_json::{Map, Value, json};
use std::path::Path;

use crate::agent::error::{AgentError, AgentResult};
use crate::agent::model::{AgentModelBroker, AgentModelRequest, AgentModelResponse};
use crate::agent::tools::WorkspaceTool;
use crate::core::AppCore;
use crate::desktop::complete_llm_with;
use crate::integrations::usage::UsageLedger;

const PROMPT_FILES: &[(&str, &str)] = &[
    (
        "manifest.md",
        include_str!("../../../packages/harness/prompts/manifest.md"),
    ),
    (
        "state-controls.md",
        include_str!("../../../packages/harness/prompts/state-controls.md"),
    ),
    (
        "logic.md",
        include_str!("../../../packages/harness/prompts/logic.md"),
    ),
    (
        "view.md",
        include_str!("../../../packages/harness/prompts/view.md"),
    ),
    (
        "panel.md",
        include_str!("../../../packages/harness/prompts/panel.md"),
    ),
];

/// The agent broker: asks the configured LLM for an agent turn.
pub struct DesktopAgentModelBroker {
    core: AppCore,
    usage: UsageLedger,
}

impl DesktopAgentModelBroker {
    /// Builds the broker over the desktop LLM path.
    pub fn new(core: AppCore, usage: UsageLedger) -> Self {
        Self { core, usage }
    }

    fn prompt_reference(&self) -> String {
        let dir = self.core.paths().resources.join("prompts");
        reference_from(Some(&dir))
    }
}

pub(crate) fn authoring_reference(core: &AppCore) -> String {
    reference_from(Some(&core.paths().resources.join("prompts")))
}

fn reference_from(resources: Option<&Path>) -> String {
    let mut out = String::new();
    for (name, bundled) in PROMPT_FILES {
        let text = resources
            .map(|dir| dir.join(name))
            .filter(|path| path.is_file())
            .and_then(|path| std::fs::read_to_string(path).ok())
            .unwrap_or_else(|| (*bundled).to_string());
        out.push_str(&format!("\n## {name}\n\n{text}\n"));
    }
    out
}

fn llm_params(system: String, prompt: String, max_tokens: u64, tools: Vec<Value>) -> Value {
    json!({
        "system": system,
        "prompt": prompt,
        "maxOutputTokens": max_tokens,
        "tools": tools,
    })
}

impl AgentModelBroker for DesktopAgentModelBroker {
    fn complete(&self, request: &AgentModelRequest) -> AgentResult<AgentModelResponse> {
        let system = match &request.system {
            Some(system) => system.clone(),
            None => {
                let tools = if request.tools.is_empty() {
                    ""
                } else {
                    " Use the provided workspace tools when you need to inspect or change files."
                };
                format!(
                    "You are the Goofs Factory agent.{tools} Reply with a short message when finished.\n\nAuthoring reference:\n{}",
                    self.prompt_reference()
                )
            }
        };
        let mut prompt = String::new();
        if !request.history.is_empty() {
            prompt.push_str("Earlier messages (context only):\n");
            for turn in &request.history {
                prompt.push_str(&format!("{}: {}\n", turn.role, turn.content));
            }
        }
        if !request.tools.is_empty() {
            prompt.push_str(&format!("Tools allowed: {}\n", request.tools.join(", ")));
        }
        prompt.push_str(&format!("\nUser: {}\n", request.prompt));
        if !request.tools.is_empty() {
            prompt.push('\n');
            prompt.push_str(&crate::agent::tool_schema_reference(&request.tools));
        }
        let response = complete_llm_with(
            &self.core,
            &self.usage,
            &llm_params(
                system,
                prompt,
                32_768,
                crate::agent::tool_definitions(&request.tools),
            ),
        )
        .map_err(AgentError::from)?;
        let finish_reason = response
            .get("finishReason")
            .and_then(Value::as_str)
            .map(str::to_string);
        let model = response
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string);
        let text = response.get("text").and_then(Value::as_str).unwrap_or("");
        let native = parse_native_tool_calls(response.get("toolCalls"))?;
        let mut parsed = if native.is_empty() {
            parse_agent_response(text, model.as_deref())?
        } else {
            let message = text.trim();
            AgentModelResponse {
                message: (!message.is_empty()).then(|| message.to_string()),
                tool_calls: native,
                ..Default::default()
            }
        };
        let usage = response.get("usage").cloned().unwrap_or(Value::Null);
        let input_tokens = usage
            .get("input_units")
            .or_else(|| usage.get("inputUnits"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let output_tokens = usage
            .get("output_units")
            .or_else(|| usage.get("outputUnits"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        parsed.input_tokens = input_tokens;
        parsed.output_tokens = output_tokens;
        parsed.model = model;
        parsed.finish_reason = finish_reason;
        Ok(parsed)
    }
}

fn parse_native_tool_calls(value: Option<&Value>) -> AgentResult<Vec<WorkspaceTool>> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    let mut calls = Vec::new();
    for item in items {
        let Some(name) = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|name| !name.is_empty())
        else {
            return Err(AgentError::new(
                "model_output",
                "a tool call is missing its name",
            ));
        };
        let arguments = item.get("arguments").cloned().unwrap_or_else(|| json!({}));
        let mut object: Map<String, Value> = match arguments {
            Value::Object(map) => map,
            Value::Null => Map::new(),
            _ => {
                return Err(AgentError::new(
                    "model_output",
                    format!("tool {name} arguments must be an object"),
                ));
            }
        };
        object.insert("tool".to_string(), Value::String(name.to_string()));
        calls.push(
            serde_json::from_value::<WorkspaceTool>(Value::Object(object)).map_err(|error| {
                AgentError::new("model_output", format!("invalid tool call {name}: {error}"))
            })?,
        );
    }
    Ok(calls)
}

fn parse_json_value(text: &str) -> Option<Value> {
    let stripped = strip_fences(text.trim());
    if let Ok(value) = serde_json::from_str::<Value>(stripped)
        && (value.is_object() || value.is_array())
    {
        return Some(value);
    }
    let object_start = stripped.find('{');
    let array_start = stripped.find('[');
    let (start, close) = match (object_start, array_start) {
        (Some(object), Some(array)) if array < object => (array, ']'),
        (Some(object), _) => (object, '}'),
        (None, Some(array)) => (array, ']'),
        (None, None) => return None,
    };
    let end = stripped.rfind(close)?;
    if end <= start {
        return None;
    }
    let value: Value = serde_json::from_str(&stripped[start..=end]).ok()?;
    (value.is_object() || value.is_array()).then_some(value)
}

fn strip_fences(text: &str) -> &str {
    if !text.starts_with("```") {
        return text;
    }
    let body = text
        .split_once('\n')
        .map(|(_, rest)| rest)
        .unwrap_or_default();
    body.strip_suffix("```").unwrap_or(body).trim_end()
}

fn tool_only_response(tool_calls: Vec<WorkspaceTool>) -> AgentModelResponse {
    AgentModelResponse {
        tool_calls,
        ..Default::default()
    }
}

fn parse_textual_tool_calls(text: &str) -> Option<Vec<WorkspaceTool>> {
    let mut calls = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut cursor = 0;
    while let Some(relative) = text[cursor..].find("tool_calls") {
        let after = cursor + relative + "tool_calls".len();
        let Some(bracket) = text[after..].find('[') else {
            break;
        };
        let start = after + bracket;
        let mut stream = serde_json::Deserializer::from_str(&text[start..]).into_iter::<Value>();
        if let Some(Ok(Value::Array(items))) = stream.next() {
            for item in items {
                if let Ok(call) = serde_json::from_value::<WorkspaceTool>(item) {
                    let key = serde_json::to_string(&call).unwrap_or_default();
                    if seen.insert(key) {
                        calls.push(call);
                    }
                }
            }
        }
        cursor = start + 1;
    }
    (!calls.is_empty()).then_some(calls)
}

fn parse_agent_response(text: &str, model: Option<&str>) -> AgentResult<AgentModelResponse> {
    let trimmed = text.trim();
    let json_first =
        trimmed.starts_with('{') || trimmed.starts_with('[') || trimmed.starts_with("```");
    if !json_first
        && deepseek::is_model(model)
        && let Some(tool_calls) = deepseek::parse_tool_calls(text)?
    {
        return Ok(tool_only_response(tool_calls));
    }
    let Some(value) = parse_json_value(text) else {
        if deepseek::is_model(model)
            && let Some(tool_calls) = deepseek::parse_tool_calls(text)?
        {
            return Ok(tool_only_response(tool_calls));
        }
        if let Some(tool_calls) = parse_textual_tool_calls(text) {
            return Ok(tool_only_response(tool_calls));
        }
        let message = text.trim();
        if message.is_empty() {
            return Err(AgentError::new(
                "model_output",
                "the model returned an empty reply",
            ));
        }
        return Ok(AgentModelResponse {
            message: Some(message.to_string()),
            ..Default::default()
        });
    };
    if let Some(array) = value.as_array() {
        let mut tool_calls = Vec::new();
        for entry in array {
            let call: WorkspaceTool = serde_json::from_value(entry.clone()).map_err(|error| {
                AgentError::new("model_output", format!("invalid tool_calls entry: {error}"))
            })?;
            tool_calls.push(call);
        }
        if !tool_calls.is_empty() {
            return Ok(tool_only_response(tool_calls));
        }
    }
    if value.get("tool_calls").is_none() && value.get("tool").and_then(Value::as_str).is_some() {
        let call: WorkspaceTool = serde_json::from_value(value.clone()).map_err(|error| {
            AgentError::new("model_output", format!("invalid tool call: {error}"))
        })?;
        return Ok(tool_only_response(vec![call]));
    }
    let message = value
        .get("message")
        .and_then(Value::as_str)
        .map(str::to_string);
    let tool_calls = match value.get("tool_calls") {
        None | Some(Value::Null) => Vec::new(),
        Some(raw) => serde_json::from_value(raw.clone()).map_err(|error| {
            AgentError::new("model_output", format!("invalid tool_calls: {error}"))
        })?,
    };
    let codemode = value
        .get("codemode")
        .and_then(Value::as_str)
        .map(str::to_string);
    Ok(AgentModelResponse {
        message,
        tool_calls,
        codemode,
        ..Default::default()
    })
}
