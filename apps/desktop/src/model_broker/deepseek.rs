//! DeepSeek-family text tool-call fallback for providers that leak DSML in content.

use serde_json::Value;

use crate::agent::error::{AgentError, AgentResult};
use crate::agent::tools::WorkspaceTool;

fn invalid(message: &str) -> AgentError {
    AgentError::new("model_output", format!("invalid DSML tool call: {message}"))
}

pub(super) fn is_model(model: Option<&str>) -> bool {
    match model {
        None => true,
        Some(name) => {
            let lower = name.trim().to_ascii_lowercase();
            lower.is_empty() || lower == "default" || lower.contains("deepseek")
        }
    }
}

fn tool_calls_from_value(value: &Value) -> AgentResult<Vec<WorkspaceTool>> {
    let items = match value {
        Value::Array(items) => items.clone(),
        Value::String(raw) => match serde_json::from_str::<Value>(raw) {
            Ok(parsed) => return tool_calls_from_value(&parsed),
            Err(error) => {
                return Err(invalid(&format!("invalid tool_calls payload: {error}")));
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
                .map_err(|error| invalid(&format!("invalid tool_calls entry: {error}")))
        })
        .collect()
}

fn parse_parameters(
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
            .ok_or_else(|| invalid("a parameter name is not closed"))?;
        let name = body[name_start..name_start + name_len].to_string();
        let after_name = name_start + name_len + 1;
        let open_len = body[after_name..]
            .find('>')
            .ok_or_else(|| invalid("a parameter tag is not closed"))?;
        let attributes = &body[after_name..after_name + open_len];
        let value_start = after_name + open_len + 1;
        let value_len = body[value_start..]
            .find(&close)
            .ok_or_else(|| invalid("a parameter value is not closed"))?;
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

pub(super) fn parse_tool_calls(text: &str) -> AgentResult<Option<Vec<WorkspaceTool>>> {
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
            .ok_or_else(|| invalid("an invoke name is not closed"))?;
        let name = &text[name_start..name_start + name_len];
        let after_name = name_start + name_len + 1;
        let open_len = text[after_name..]
            .find('>')
            .ok_or_else(|| invalid("an invoke tag is not closed"))?;
        let body_start = after_name + open_len + 1;
        let body_len = text[body_start..]
            .find(&invoke_close)
            .ok_or_else(|| invalid("an invoke body is not closed"))?;
        let body = &text[body_start..body_start + body_len];
        if name == "tool_calls" || name == "calls" || name == "function_calls" {
            if let Ok(Some(nested)) = parse_tool_calls(body) {
                calls.extend(nested);
                cursor = body_start + body_len + invoke_close.len();
                continue;
            }
            let mut found = None;
            for (key, value) in parse_parameters(body, prefix, close_prefix)? {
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
        let params = parse_parameters(body, prefix, close_prefix)?;
        let mut object = serde_json::Map::new();
        object.insert("tool".to_string(), Value::String(name.to_string()));
        for (key, value) in params {
            object.insert(key, value);
        }
        let call = serde_json::from_value::<WorkspaceTool>(Value::Object(object))
            .map_err(|error| invalid(&format!("invalid {name} call: {error}")))?;
        calls.push(call);
        cursor = body_start + body_len + invoke_close.len();
    }
    if calls.is_empty() {
        return Err(invalid("no invoke element was found"));
    }
    Ok(Some(calls))
}
