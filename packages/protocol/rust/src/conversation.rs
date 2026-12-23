//! Cross-message rules shared by the managed gateway and direct clients.

use crate::{GatewayMessage, GatewayMessageRole};
use serde_json::{Value, json};
use std::collections::HashSet;

impl GatewayMessage {
    pub fn new(role: GatewayMessageRole, content: impl Into<String>) -> Self {
        Self {
            role,
            content: content.into(),
            tool_calls: None,
            tool_call_id: None,
        }
    }
}

impl GatewayMessageRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::System => "system",
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::Tool => "tool",
        }
    }
}

pub fn validate_conversation(messages: &[GatewayMessage]) -> Result<(), &'static str> {
    use GatewayMessageRole::*;
    if messages.is_empty() || messages.len() > 256 {
        return Err("invalid conversation length");
    }
    let mut pending = HashSet::new();
    for message in messages {
        if message.tool_calls.is_some() || message.tool_call_id.is_some() {
            message.validate().map_err(|_| "invalid message bounds")?;
        }
        if message.role == Tool {
            let id = message
                .tool_call_id
                .as_deref()
                .ok_or("missing tool result ID")?;
            if message.tool_calls.is_some() || !pending.remove(id) {
                return Err("unmatched tool result");
            }
            continue;
        }
        if !pending.is_empty() || message.tool_call_id.is_some() {
            return Err("incomplete tool exchange");
        }
        if let Some(calls) = &message.tool_calls {
            if message.role != Assistant || calls.is_empty() {
                return Err("invalid tool call role or count");
            }
            for call in calls {
                let id = call.id.as_deref().ok_or("missing tool call ID")?;
                if id.trim().is_empty()
                    || !pending.insert(id)
                    || call.name.trim().is_empty()
                    || !call.arguments.is_object()
                {
                    return Err("invalid or duplicate tool call");
                }
            }
        } else if message.content.trim().is_empty() {
            return Err("empty conversation message");
        }
    }
    if !pending.is_empty() {
        return Err("missing tool results");
    }
    Ok(())
}

pub fn openai_message(message: &GatewayMessage) -> Value {
    let mut value = json!({"role": message.role.as_str(), "content": message.content});
    if let Some(calls) = &message.tool_calls {
        value["tool_calls"] = Value::Array(
            calls
                .iter()
                .map(|call| {
                    json!({
                        "id": call.id, "type": "function",
                        "function": {"name": call.name, "arguments": call.arguments.to_string()}
                    })
                })
                .collect(),
        );
    }
    if let Some(id) = &message.tool_call_id {
        value["tool_call_id"] = json!(id);
    }
    value
}
