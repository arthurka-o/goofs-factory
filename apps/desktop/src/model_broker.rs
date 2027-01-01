//! Model brokers over the managed gateway or BYOK path, with prompts from the harness docs.

use goofs_protocol::{GatewayMessageRole, GatewayToolCall};
use serde_json::{Value, json};

use crate::agent::error::{AgentError, AgentResult};
use crate::agent::model::{AgentModelBroker, AgentModelRequest, AgentModelResponse};
use crate::agent::tools::WorkspaceTool;
use crate::core::AppCore;
use crate::desktop::{ModelCallOutcome, complete_with_context};
use crate::integrations::llm::{ModelCallContext, safe_diagnostic_token};
use crate::integrations::usage::UsageLedger;

pub(crate) const VIEW_GUIDE: &str = include_str!("../../../packages/harness/prompts/view.md");

pub(crate) const PANEL_GUIDE: &str = include_str!("../../../packages/harness/prompts/panel.md");

const PROMPT_FILES: &[(&str, &str)] = &[
    (
        "surface.md",
        include_str!("../../../packages/harness/prompts/surface.md"),
    ),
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
    ("view.md", VIEW_GUIDE),
    ("panel.md", PANEL_GUIDE),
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
}

pub(crate) fn authoring_reference(include_view: bool) -> String {
    let mut out = String::from(
        "Manifest actions, resources and integrations (replace <fields> with actual targets):\n",
    );
    for binding in goofs_protocol::HOST_BINDINGS
        .iter()
        .filter(|b| b.surface && b.outward)
    {
        let path = crate::runner::bindings::resource_pattern(binding.id);
        out.push_str(&format!(
            "- {}: {} ({})\n",
            binding.action, path, binding.integration
        ));
    }
    for &(name, text) in PROMPT_FILES {
        if !include_view && name == "view.md" {
            continue;
        }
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
                    authoring_reference(true)
                )
            }
        };
        let history = request.history.clone();
        // The user turn is already durable. Only transient budget/continuation notes need adding.
        let mut prompt = request.prompt.clone();
        if let Some(last) = history.last()
            && last.role == GatewayMessageRole::User
            && let Some(suffix) = prompt.strip_prefix(&last.content)
        {
            prompt = suffix.trim().to_owned();
        }
        let started = std::time::Instant::now();
        let context = ModelCallContext {
            model_attempt: Some(request.model_attempt),
            session_id: Some(request.session_id.clone()),
            stage: Some("agent".to_string()),
            ..Default::default()
        };
        let ModelCallOutcome { response, context } = complete_with_context(
            &self.core,
            &self.usage,
            &llm_params(
                system,
                prompt,
                32_768,
                crate::agent::tool_definitions(&request.tools),
            ),
            history,
            context,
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
        let native_calls: Vec<GatewayToolCall> = match response.get("toolCalls") {
            None | Some(Value::Null) => Vec::new(),
            Some(value) => match serde_json::from_value(value.clone()) {
                Ok(calls) => calls,
                Err(_) => {
                    record_agent_model_error(&context, started, "model_output", Some(&response));
                    return Err(AgentError::new(
                        "model_output",
                        "invalid native tool response",
                    ));
                }
            },
        };
        if matches!(finish_reason.as_deref(), Some("cancelled" | "error")) {
            record_agent_model_error(&context, started, "model_output", Some(&response));
            return Err(AgentError::new(
                "model_output",
                "the gateway did not complete the turn",
            ));
        }
        let tool_calls = match parse_native_tool_calls(&native_calls, &request.tools) {
            Ok(calls) => calls,
            Err(error) => {
                record_agent_model_error(&context, started, &error.tag, Some(&response));
                return Err(error);
            }
        };
        if tool_calls.is_empty()
            && (text.trim().is_empty() || finish_reason.as_deref() == Some("tool_calls"))
        {
            record_agent_model_error(&context, started, "model_output", Some(&response));
            return Err(AgentError::new(
                "model_output",
                "the provider returned no usable text or tool calls",
            ));
        }
        let mut parsed = AgentModelResponse {
            message: (!text.trim().is_empty()).then(|| text.to_owned()),
            native_calls,
            tool_calls,
            ..Default::default()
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
        parsed.estimated = response["estimated"] == true;
        parsed.input_tokens = input_tokens;
        parsed.output_tokens = output_tokens;
        parsed.cached_input_tokens = response.get("cachedInputTokens").and_then(Value::as_u64);
        parsed.cache_invalid = response
            .get("cacheInvalid")
            .and_then(Value::as_str)
            .map(str::to_string);
        parsed.model = model;
        parsed.finish_reason = finish_reason;
        Ok(parsed)
    }
}

fn record_agent_model_error(
    context: &ModelCallContext,
    started: std::time::Instant,
    category: &str,
    response: Option<&Value>,
) {
    let safe_meta = |key: &str, max: usize| {
        response
            .and_then(|value| value.get(key))
            .and_then(Value::as_str)
            .and_then(|value| safe_diagnostic_token(value, max))
    };
    let mut fields = json!({
        "model": safe_meta("model", 128),
        "vendor": safe_meta("vendor", 64),
        "mode": safe_meta("mode", 32),
        "finishReason": safe_meta("finishReason", 32),
        "errorCategory": safe_diagnostic_token(category, 64).unwrap_or_else(|| "model_output".to_string()),
        "elapsedMs": started.elapsed().as_millis() as u64,
    });
    context.attach(&mut fields, context.request_id.as_deref());
    crate::diagnostics::record("model.error", fields);
}

fn parse_native_tool_calls(
    calls: &[GatewayToolCall],
    allowed: &[String],
) -> AgentResult<Vec<WorkspaceTool>> {
    if calls.len() > 64 {
        return Err(AgentError::new("model_output", "too many tool calls"));
    }
    let mut ids = std::collections::HashSet::new();
    calls
        .iter()
        .enumerate()
        .map(|(i, call)| {
            let id = call.id.as_deref().unwrap_or_default();
            if id.trim().is_empty() || !ids.insert(id) || call.validate().is_err() {
                return Err(AgentError::new(
                    "model_output",
                    "invalid or duplicate tool call ID",
                ));
            }
            // Some providers abbreviate edit_file. Authorize the canonical tool; history retains the original call.
            let name = match call.name.as_str() {
                "edit" => "edit_file",
                name => name,
            };
            if !allowed.iter().any(|allowed| allowed == name) {
                return Err(AgentError::new(
                    "tool_unavailable",
                    "the model requested a tool outside this session",
                ));
            }
            let mut args = call.arguments.as_object().cloned().ok_or_else(|| {
                AgentError::new("model_output", "expected tool arguments to be an object")
            })?;
            if args.insert("tool".into(), json!(name)).is_some() {
                return Err(AgentError::new("model_output", "unexpected tool argument"));
            }
            let tool: WorkspaceTool = serde_json::from_value(Value::Object(args))
                .map_err(|_| AgentError::new("model_output", "invalid native tool arguments"))?;
            if matches!(tool, WorkspaceTool::Finish { .. }) && i + 1 != calls.len() {
                return Err(AgentError::new(
                    "model_output",
                    "finish must be last in the batch",
                ));
            }
            Ok(tool)
        })
        .collect()
}
