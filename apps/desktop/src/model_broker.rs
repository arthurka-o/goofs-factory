//! Model brokers over the managed gateway or BYOK path, with prompts from the harness docs.

use serde_json::{Value, json};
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

fn llm_params(system: String, prompt: String, max_tokens: u64) -> Value {
    json!({
        "system": system,
        "prompt": prompt,
        "maxOutputTokens": max_tokens,
    })
}

impl AgentModelBroker for DesktopAgentModelBroker {
    fn complete(&self, request: &AgentModelRequest) -> AgentResult<AgentModelResponse> {
        let tool_section = if request.tools.is_empty() {
            String::new()
        } else {
            format!(
                "\n\n{}",
                crate::agent::tool_schema_reference(&request.tools)
            )
        };
        let system = match &request.system {
            Some(system) => system.clone(),
            None => format!(
                "You are the Goofs Factory agent. Answer with ONLY a JSON object with optional keys \
                 \"message\" (string), \"tool_calls\" (array of workspace tool objects) and \"codemode\" \
                 (string program). Use message for a final answer.{tool_section}\n\nAuthoring reference:\n{}",
                self.prompt_reference()
            ),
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
        prompt.push_str(
            "\nReply with one JSON object for the next assistant turn. Put every tool call in its tool_calls array.",
        );
        let response =
            complete_llm_with(&self.core, &self.usage, &llm_params(system, prompt, 32_768))
                .map_err(AgentError::from)?;
        let finish_reason = response
            .get("finishReason")
            .and_then(Value::as_str)
            .map(str::to_string);
        let text = response
            .get("text")
            .and_then(Value::as_str)
            .ok_or_else(|| AgentError::new("model_output", "the model returned no text"))?;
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
        let mut parsed = parse_agent_response(text)?;
        parsed.input_tokens = input_tokens;
        parsed.output_tokens = output_tokens;
        parsed.model = response
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string);
        parsed.finish_reason = finish_reason;
        Ok(parsed)
    }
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

fn invalid_dsml(message: &str) -> AgentError {
    AgentError::new("model_output", format!("invalid DSML tool call: {message}"))
}

fn parse_dsml_parameters(
    body: &str,
    prefix: &str,
    close_prefix: &str,
) -> AgentResult<Vec<(String, Value)>> {
    let open = format!("{prefix} parameter name=\"");
    let close = format!("{close_prefix} parameter>");
    let mut out = Vec::new();
    let mut cursor = 0;
    while let Some(relative) = body[cursor..].find(&open) {
        let name_start = cursor + relative + open.len();
        let name_len = body[name_start..]
            .find('"')
            .ok_or_else(|| invalid_dsml("a parameter name is not closed"))?;
        let name = body[name_start..name_start + name_len].to_string();
        let after_name = name_start + name_len + 1;
        let open_len = body[after_name..]
            .find('>')
            .ok_or_else(|| invalid_dsml("a parameter tag is not closed"))?;
        let attributes = &body[after_name..after_name + open_len];
        let value_start = after_name + open_len + 1;
        let value_len = body[value_start..]
            .find(&close)
            .ok_or_else(|| invalid_dsml("a parameter value is not closed"))?;
        let raw = &body[value_start..value_start + value_len];
        let string_typed =
            attributes.contains("string=\"true\"") || attributes.contains("string='true'");
        let value = if string_typed {
            Value::String(raw.to_string())
        } else {
            serde_json::from_str::<Value>(raw).unwrap_or_else(|_| Value::String(raw.to_string()))
        };
        out.push((name, value));
        cursor = value_start + value_len + close.len();
    }
    Ok(out)
}

fn tool_calls_from_value(value: &Value) -> AgentResult<Vec<WorkspaceTool>> {
    let items = match value {
        Value::Array(items) => items.clone(),
        Value::String(raw) => match serde_json::from_str::<Value>(raw) {
            Ok(parsed) => return tool_calls_from_value(&parsed),
            Err(error) => {
                return Err(invalid_dsml(&format!(
                    "invalid tool_calls payload: {error}"
                )));
            }
        },
        Value::Object(map) => {
            if let Some(inner) = map.get("tool_calls").or_else(|| map.get("calls")) {
                return tool_calls_from_value(inner);
            }
            vec![value.clone()]
        }
        _ => Vec::new(),
    };
    items
        .into_iter()
        .map(|item| {
            serde_json::from_value::<WorkspaceTool>(item)
                .map_err(|error| invalid_dsml(&format!("invalid tool_calls entry: {error}")))
        })
        .collect()
}

fn parse_dsml_tool_calls(text: &str) -> AgentResult<Option<Vec<WorkspaceTool>>> {
    let (prefix, close_prefix) = if text.contains("<｜DSML｜") {
        ("<｜DSML｜", "</｜DSML｜")
    } else if text.contains("<|DSML|") {
        ("<|DSML|", "</|DSML|")
    } else {
        return Ok(None);
    };
    let invoke_open = format!("{prefix} invoke name=\"");
    let invoke_close = format!("{close_prefix} invoke>");
    let mut calls = Vec::new();
    let mut cursor = 0;
    while let Some(relative) = text[cursor..].find(&invoke_open) {
        let name_start = cursor + relative + invoke_open.len();
        let name_len = text[name_start..]
            .find('"')
            .ok_or_else(|| invalid_dsml("an invoke name is not closed"))?;
        let name = &text[name_start..name_start + name_len];
        let after_name = name_start + name_len + 1;
        let open_len = text[after_name..]
            .find('>')
            .ok_or_else(|| invalid_dsml("an invoke tag is not closed"))?;
        let body_start = after_name + open_len + 1;
        let body_len = text[body_start..]
            .find(&invoke_close)
            .ok_or_else(|| invalid_dsml("an invoke body is not closed"))?;
        let body = &text[body_start..body_start + body_len];
        if name == "tool_calls" || name == "calls" {
            if let Ok(Some(nested)) = parse_dsml_tool_calls(body) {
                calls.extend(nested);
                cursor = body_start + body_len + invoke_close.len();
                continue;
            }
            let mut found = None;
            for (key, value) in parse_dsml_parameters(body, prefix, close_prefix)? {
                if key == "tool_calls" || key == "calls" {
                    found = Some(tool_calls_from_value(&value)?);
                }
            }
            if found.is_none()
                && let Ok(value) = serde_json::from_str::<Value>(body.trim())
            {
                let parsed = tool_calls_from_value(&value)?;
                if !parsed.is_empty() {
                    found = Some(parsed);
                }
            }
            if let Some(parsed) = found {
                calls.extend(parsed);
                cursor = body_start + body_len + invoke_close.len();
                continue;
            }
        }
        let params = parse_dsml_parameters(body, prefix, close_prefix)?;
        let mut object = serde_json::Map::new();
        object.insert("tool".to_string(), Value::String(name.to_string()));
        for (key, value) in params {
            object.insert(key, value);
        }
        let call = serde_json::from_value::<WorkspaceTool>(Value::Object(object))
            .map_err(|error| invalid_dsml(&format!("invalid {name} call: {error}")))?;
        calls.push(call);
        cursor = body_start + body_len + invoke_close.len();
    }
    if calls.is_empty() {
        return Err(invalid_dsml("no invoke element was found"));
    }
    Ok(Some(calls))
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

fn parse_agent_response(text: &str) -> AgentResult<AgentModelResponse> {
    let trimmed = text.trim();
    let json_first =
        trimmed.starts_with('{') || trimmed.starts_with('[') || trimmed.starts_with("```");
    if !json_first && let Some(tool_calls) = parse_dsml_tool_calls(text)? {
        return Ok(tool_only_response(tool_calls));
    }
    let Some(value) = parse_json_value(text) else {
        if let Some(tool_calls) = parse_dsml_tool_calls(text)? {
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
