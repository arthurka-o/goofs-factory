//! Model brokers over the managed gateway or BYOK path, with prompts from the harness docs.

use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;

use crate::agent::error::{AgentError, AgentResult};
use crate::agent::model::{AgentModelBroker, AgentModelRequest, AgentModelResponse};
use crate::core::AppCore;
use crate::desktop::complete_llm_with;
use crate::goofs::error::{GoofError, GoofResult};
use crate::goofs::hooks::{ModelBroker, ModelRequest, ModelResponse};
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

/// The goof generator broker: asks the configured LLM and parses the JSON file map.
pub struct DesktopModelBroker {
    core: AppCore,
    usage: UsageLedger,
}

impl DesktopModelBroker {
    /// Builds the broker over the desktop LLM path.
    pub fn new(core: AppCore, usage: UsageLedger) -> Self {
        Self { core, usage }
    }

    fn prompt_reference(&self) -> String {
        let dir = self.core.paths().resources.join("prompts");
        reference_from(Some(&dir))
    }
}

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

impl ModelBroker for DesktopModelBroker {
    fn complete(&self, request: &ModelRequest) -> GoofResult<ModelResponse> {
        let system = format!(
            "You are the Goofs Factory goof generator. Produce complete, valid goof source files. \
             Reply with ONLY a JSON object mapping relative file paths to file contents; no prose \
             and no markdown fences. Include goof.json, state.ts, controls.ts, logic.ts, view.tsx, \
             panel.tsx and logic.test.ts.\n{}",
            self.prompt_reference()
        );
        let mut prompt = String::new();
        prompt.push_str(&format!(
            "Goof id: {}\nGoal: {}\n",
            request.goof_id, request.goal
        ));
        if !request.hints.is_empty() {
            prompt.push_str("Hints:\n");
            for hint in &request.hints {
                prompt.push_str(&format!("- {hint}\n"));
            }
        }
        if !request.files.is_empty() {
            prompt.push_str("\nExisting files:\n");
            for (path, content) in &request.files {
                prompt.push_str(&format!("\n--- {path} ---\n{content}\n"));
            }
        }
        let response =
            complete_llm_with(&self.core, &self.usage, &llm_params(system, prompt, 32_768))?;
        let text = response
            .get("text")
            .and_then(Value::as_str)
            .ok_or_else(|| GoofError::new("model_output", "the model returned no text"))?;
        let files = parse_file_map(text)?;
        Ok(ModelResponse { files })
    }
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
            prompt.push_str("Conversation:\n");
            for turn in &request.history {
                prompt.push_str(&format!("[{}] {}\n", turn.role, turn.content));
            }
        }
        if !request.tools.is_empty() {
            prompt.push_str(&format!("Tools allowed: {}\n", request.tools.join(", ")));
        }
        prompt.push_str(&format!("\nUser: {}\n", request.prompt));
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
        let output_tokens = usage
            .get("output_units")
            .or_else(|| usage.get("outputUnits"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let mut parsed = parse_agent_response(text)?;
        parsed.output_tokens = output_tokens;
        parsed.finish_reason = finish_reason;
        Ok(parsed)
    }
}

fn parse_json_object(text: &str) -> Option<Value> {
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

fn parse_file_map(text: &str) -> GoofResult<BTreeMap<String, String>> {
    let value = parse_json_object(text)
        .ok_or_else(|| GoofError::new("model_output", "the model reply is not a JSON object"))?;
    let object = value
        .get("files")
        .and_then(Value::as_object)
        .or_else(|| value.as_object())
        .ok_or_else(|| GoofError::new("model_output", "the model reply holds no file map"))?;
    let mut files = BTreeMap::new();
    for (path, content) in object {
        if let Some(text) = content.as_str() {
            files.insert(path.clone(), text.to_string());
        }
    }
    if files.is_empty() {
        return Err(GoofError::new(
            "model_output",
            "the model reply holds no string file contents",
        ));
    }
    Ok(files)
}

fn parse_agent_response(text: &str) -> AgentResult<AgentModelResponse> {
    let Some(value) = parse_json_object(text) else {
        let message = text.trim();
        if message.is_empty() {
            return Err(AgentError::new(
                "model_output",
                "the model returned an empty reply",
            ));
        }
        return Ok(AgentModelResponse {
            message: Some(message.to_string()),
            tool_calls: Vec::new(),
            codemode: None,
            output_tokens: 0,
            finish_reason: None,
        });
    };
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
        output_tokens: 0,
        finish_reason: None,
    })
}
