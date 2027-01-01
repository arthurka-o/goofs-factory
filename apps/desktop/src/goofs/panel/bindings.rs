//! Resolve generated button labels, visibility and payloads identically in Studio and the verifier.

use crate::instances::validate_runtime_update;
use crate::runner::HostEvent;
use goofs_protocol::{PanelManifest, PanelNodeKind, PanelPropValue, PanelTree, PanelUiNode};
use serde_json::{Value, json};
use std::collections::HashMap;

const MAX_PATH_SEGMENTS: usize = 8;
pub(crate) fn value_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Null => "—".to_string(),
        other => other.to_string(),
    }
}

fn prop<'a>(node: &'a PanelUiNode, name: &str) -> Option<&'a PanelPropValue> {
    node.props.get(name)
}

pub(crate) fn literal_str(node: &PanelUiNode, name: &str) -> Option<String> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember0(value) => Some(value.clone()),
        PanelPropValue::PanelPropValueMember1(value) => Some(value.to_string()),
        PanelPropValue::PanelPropValueMember2(value) => Some(value.to_string()),
        _ => None,
    }
}

#[cfg(feature = "rune-ui")]
pub(crate) fn literal_num(node: &PanelUiNode, name: &str) -> Option<f64> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember1(value) => Some(*value),
        PanelPropValue::PanelPropValueMember0(value) => value.parse().ok(),
        _ => None,
    }
}

pub(crate) fn literal_bool(node: &PanelUiNode, name: &str) -> Option<bool> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember2(value) => Some(*value),
        _ => None,
    }
}

pub(crate) fn bind_path(node: &PanelUiNode, name: &str) -> Option<String> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember3(bind) => Some(bind.bind.clone()),
        _ => None,
    }
}

fn action_prop(node: &PanelUiNode, name: &str) -> Option<String> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember4(action) => Some(action.action.clone()),
        _ => None,
    }
}

/// The action a node dispatches: its own prop first, then the node binding, then a control default.
pub(crate) fn node_action(node: &PanelUiNode) -> Option<String> {
    action_prop(node, "action")
        .or_else(|| {
            node.binding
                .as_ref()
                .and_then(|binding| binding.action_id.clone())
        })
        .or_else(|| implicit_action(node))
}

fn implicit_action(node: &PanelUiNode) -> Option<String> {
    if !matches!(
        node.kind,
        PanelNodeKind::UiToggle
            | PanelNodeKind::UiSlider
            | PanelNodeKind::UiSelect
            | PanelNodeKind::UiInput
    ) {
        return None;
    }
    let control = node_state_path(node)
        .and_then(|path| path.strip_prefix("state.").map(str::to_string))
        .and_then(|rest| rest.rsplit('.').next().map(str::to_string))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| node.id.clone());
    Some(format!("action.{control}"))
}

pub(crate) fn node_state_path(node: &PanelUiNode) -> Option<String> {
    bind_path(node, "bind").or_else(|| {
        node.binding
            .as_ref()
            .and_then(|binding| binding.state_path.clone())
    })
}

pub(crate) struct Bindings<'a> {
    pub state: &'a Value,
    pub item: Option<&'a Value>,
}

impl<'a> Bindings<'a> {
    pub(crate) fn resolve(&self, path: &str) -> Option<&'a Value> {
        let (root, rest) = path.split_once('.')?;
        let mut current = match root {
            "state" => self.state,
            "item" => self.item?,
            _ => return None,
        };
        for (depth, segment) in rest.split('.').enumerate() {
            if depth >= MAX_PATH_SEGMENTS || segment.is_empty() {
                return None;
            }
            current = match current {
                Value::Object(map) => map.get(segment)?,
                Value::Array(items) => items.get(segment.parse::<usize>().ok()?)?,
                _ => return None,
            };
        }
        Some(current)
    }

    pub(crate) fn text_value(&self, node: &PanelUiNode, name: &str) -> Option<String> {
        if let Some(path) = bind_path(node, name) {
            return self.resolve(&path).map(value_text);
        }
        literal_str(node, name)
    }

    pub(crate) fn button_payload(&self, node: &PanelUiNode) -> Option<Value> {
        let value = match prop(node, "value")? {
            PanelPropValue::PanelPropValueMember0(s) => Value::String(s.clone()),
            PanelPropValue::PanelPropValueMember1(n) => json!(n),
            PanelPropValue::PanelPropValueMember2(b) => Value::Bool(*b),
            PanelPropValue::PanelPropValueMember3(b) => self.resolve(&b.bind)?.clone(),
            _ => return None,
        };
        if !matches!(value, Value::String(_) | Value::Bool(_) | Value::Number(_)) {
            return None;
        }
        Some(json!({"value":value}))
    }

    pub(crate) fn prop_bool(&self, node: &PanelUiNode, name: &str) -> Option<bool> {
        if let Some(path) = bind_path(node, name) {
            return self.resolve(&path).and_then(|value| value.as_bool());
        }
        literal_bool(node, name)
    }

    pub(crate) fn visible(&self, node: &PanelUiNode) -> bool {
        !node.props.contains_key("visible") || self.prop_bool(node, "visible") == Some(true)
    }
    pub(crate) fn disabled(&self, node: &PanelUiNode, payload: &Option<Value>) -> bool {
        (node.props.contains_key("disabled") && self.prop_bool(node, "disabled") != Some(false))
            || (node.props.contains_key("value") && payload.is_none())
            || self
                .text_value(node, "label")
                .is_none_or(|s| s.trim().is_empty())
    }
}

pub(crate) struct Button<'a> {
    pub node: &'a PanelUiNode,
    pub action: String,
    pub payload: Option<Value>,
    pub label: String,
    pub enabled: bool,
}

// Fixed controls keep their position even when hidden. Repeated rows need an item, not just a label.
pub(crate) fn fixed_nodes<'a>(tree: &'a PanelTree, state: &Value) -> Vec<(&'a PanelUiNode, bool)> {
    let nodes: HashMap<_, _> = tree.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let bindings = Bindings { state, item: None };
    let mut stack = vec![(tree.root_id.as_str(), true)];
    let mut found = Vec::new();
    while let Some((id, parent_visible)) = stack.pop() {
        let Some(node) = nodes.get(id).copied() else {
            continue;
        };
        if node.props.contains_key("repeat") {
            continue;
        }
        let visible = parent_visible && bindings.visible(node);
        found.push((node, visible));
        stack.extend(node.children.iter().rev().map(|id| (id.as_str(), visible)));
    }
    found
}

pub(crate) fn buttons<'a>(tree: &'a PanelTree, state: &Value) -> Vec<Button<'a>> {
    let bindings = Bindings { state, item: None };
    let mut found = Vec::new();
    for (node, visible) in fixed_nodes(tree, state) {
        if node.kind != PanelNodeKind::UiButton {
            continue;
        }
        let Some(action) = node_action(node) else {
            continue;
        };
        let payload = bindings.button_payload(node);
        let enabled = visible && !bindings.disabled(node, &payload);
        found.push(Button {
            node,
            action,
            payload,
            enabled,
            label: bindings.text_value(node, "label").unwrap_or_default(),
        });
    }
    found
}

pub(crate) fn button_label<'a>(controls: &'a Value, id: &str) -> Option<&'a str> {
    controls["controls"]
        .as_array()?
        .iter()
        .find(|def| def["id"] == id && def["kind"] == "button")?["label"]
        .as_str()
}

pub(crate) fn press(
    panel: Option<&PanelManifest>,
    controls: &Value,
    state: &Value,
    label: &str,
    expected: &str,
) -> Result<HostEvent, String> {
    let panel = panel.ok_or_else(|| format!("the Studio panel needs a {label} button"))?;
    let mut found = buttons(&panel.tree, state)
        .into_iter()
        .filter(|button| button.enabled && button.label.trim() == label);
    let Some(button) = found.next() else {
        return Err(format!(
            "no visible, enabled Studio button labelled “{label}”"
        ));
    };
    if found.next().is_some() {
        return Err(format!("several Studio buttons are labelled “{label}”"));
    }
    if button_label(controls, expected) != Some(label) {
        return Err(format!(
            "declare the “{label}” button with id {expected} in controls.ts"
        ));
    }
    let action = super::check_declared_action(panel, &button.action, button.payload)
        .map_err(|e| e.message.to_string())?;
    let (id, value) = super::control(action);
    validate_runtime_update(controls, &id, &value).map_err(|e| e.message.to_string())?;
    if id != expected {
        return Err(format!(
            "the “{label}” button sends {id}, expected {expected} (node {})",
            button.node.id
        ));
    }
    Ok(HostEvent::Control { id, value })
}

pub(crate) fn resolve_event(
    panel: Option<&PanelManifest>,
    controls: &Value,
    state: impl FnOnce() -> Value,
    event: HostEvent,
) -> Result<HostEvent, String> {
    if let HostEvent::Control { id, value } = &event
        && let Some(label) = button_label(controls, id)
    {
        let actual = press(panel, controls, &state(), label, id)?;
        if let HostEvent::Control { value: sent, .. } = &actual
            && value != sent
        {
            return Err(format!(
                "the “{label}” button sends a different value than the approved test"
            ));
        }
        return Ok(actual);
    }
    Ok(event)
}
