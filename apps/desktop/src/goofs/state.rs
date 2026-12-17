//! State contracts: bounded schema validation and canonical compatibility comparison.

use goofs_protocol::{StateCompatibility, StateContract};
use serde_json::{Map, Value};

use crate::contract::{canonical_json, fingerprint};

use super::error::{GoofError, GoofResult};
use super::fsutil::truncate_chars;

/// Keywords the bounded state schema subset allows.
pub const SCHEMA_KEYWORDS: &[&str] = &[
    "type",
    "properties",
    "required",
    "additionalProperties",
    "items",
    "enum",
    "const",
    "default",
    "description",
    "title",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "minLength",
    "maxLength",
    "nullable",
];

/// Types the bounded state schema subset allows.
pub const SCHEMA_TYPES: [&str; 7] = [
    "object", "array", "string", "number", "integer", "boolean", "null",
];

/// Deepest schema node.
pub const MAX_SCHEMA_DEPTH: usize = 12;
/// Most properties of one schema node.
pub const MAX_SCHEMA_PROPERTIES: usize = 128;
/// Most entries of one enum.
pub const MAX_ENUM_ITEMS: usize = 64;
/// Longest description or title.
pub const MAX_SCHEMA_TEXT: usize = 4096;
/// Most reasons or additions one comparison reports.
const MAX_REPORT_ITEMS: usize = 64;

/// A stored property the new contract no longer has.
#[derive(Debug, Clone, PartialEq)]
pub struct RemovedField {
    pub path: String,
    pub value: Value,
}

/// The outcome of comparing a stored state against a new contract.
#[derive(Debug, Clone, PartialEq)]
pub struct Compatibility {
    pub report: StateCompatibility,
    /// The stored state with compatible optional additions filled from the initial state.
    pub filled: Value,
    pub removed: Vec<RemovedField>,
}

/// A contract for a goof without state: one empty closed object.
pub fn empty_contract() -> StateContract {
    let schema = serde_json::json!({
        "type": "object",
        "additionalProperties": false,
        "properties": {},
    });
    let digest = fingerprint(&schema);
    StateContract {
        contract_id: "state".to_string(),
        fingerprint: digest,
        schema_file: "state.schema.json".to_string(),
        initial_state_file: Some("state.initial.json".to_string()),
        schema,
    }
}

/// Builds a state contract from a schema and checks it.
pub fn state_contract(
    contract_id: &str,
    schema: Value,
    schema_file: &str,
    initial_state_file: Option<&str>,
) -> GoofResult<StateContract> {
    validate_schema(&schema)?;
    let digest = fingerprint(&schema);
    let contract = StateContract {
        contract_id: truncate_chars(contract_id, 64),
        fingerprint: digest,
        schema_file: schema_file.to_string(),
        initial_state_file: initial_state_file.map(str::to_string),
        schema,
    };
    validate_contract(&contract)?;
    Ok(contract)
}

/// Checks one state contract in this layer's bounds.
///
/// The generated JSON-value bounds are meant for runtime payloads, not for the schema itself;
/// schema bounds live in validate_schema.
pub fn validate_contract(contract: &StateContract) -> GoofResult<()> {
    if contract.contract_id.is_empty() || contract.contract_id.chars().count() > 64 {
        return Err(
            GoofError::new("invalid_contract", "contract id must be 1..=64 characters")
                .with_path("contractId"),
        );
    }
    if contract.fingerprint.is_empty() || contract.fingerprint.chars().count() > 64 {
        return Err(
            GoofError::new("invalid_contract", "contract fingerprint is malformed")
                .with_path("fingerprint"),
        );
    }
    super::fsutil::normalize_relative(&contract.schema_file)
        .map_err(|error| error.with_path("schemaFile"))?;
    if let Some(initial) = &contract.initial_state_file {
        super::fsutil::normalize_relative(initial)
            .map_err(|error| error.with_path("initialStateFile"))?;
    }
    validate_schema(&contract.schema)
}

/// Checks a schema against the bounded subset: no regex, no unknown keywords.
pub fn validate_schema(schema: &Value) -> GoofResult<()> {
    validate_schema_node(schema, "$", 0)
}

fn validate_schema_node(node: &Value, path: &str, depth: usize) -> GoofResult<()> {
    if depth > MAX_SCHEMA_DEPTH {
        return Err(
            GoofError::new("state_schema_depth", "state schema is nested too deeply")
                .with_path(path),
        );
    }
    let object = node.as_object().ok_or_else(|| {
        GoofError::new("state_schema_shape", "schema nodes must be objects").with_path(path)
    })?;
    for key in object.keys() {
        if !SCHEMA_KEYWORDS.contains(&key.as_str()) {
            return Err(
                GoofError::new("state_schema_keyword", "unknown state schema keyword")
                    .with_path(path)
                    .with_expected(SCHEMA_KEYWORDS.join(", ")),
            );
        }
    }
    if let Some(declared) = object.get("type") {
        let declared = declared.as_str().ok_or_else(|| {
            GoofError::new("state_schema_type", "type must be a string").with_path(path)
        })?;
        if !SCHEMA_TYPES.contains(&declared) {
            return Err(GoofError::new("state_schema_type", "unknown schema type")
                .with_path(path)
                .with_expected(SCHEMA_TYPES.join(", ")));
        }
    }
    if let Some(properties) = object.get("properties") {
        let properties = properties.as_object().ok_or_else(|| {
            GoofError::new("state_schema_shape", "properties must be an object").with_path(path)
        })?;
        if properties.len() > MAX_SCHEMA_PROPERTIES {
            return Err(
                GoofError::new("state_schema_size", "too many schema properties").with_path(path),
            );
        }
        for (key, child) in properties {
            validate_schema_node(child, &format!("{path}.{key}"), depth + 1)?;
        }
    }
    if let Some(required) = object.get("required") {
        let list = required.as_array().ok_or_else(|| {
            GoofError::new("state_schema_shape", "required must be an array").with_path(path)
        })?;
        if list.iter().any(|item| !item.is_string()) {
            return Err(
                GoofError::new("state_schema_shape", "required must hold strings").with_path(path),
            );
        }
    }
    if let Some(additional) = object.get("additionalProperties")
        && additional != &Value::Bool(false)
    {
        return Err(GoofError::new(
            "state_schema_additional",
            "additionalProperties must be false",
        )
        .with_path(path));
    }
    if let Some(items) = object.get("items") {
        validate_schema_node(items, &format!("{path}[]"), depth + 1)?;
    }
    if let Some(enumeration) = object.get("enum") {
        let list = enumeration.as_array().ok_or_else(|| {
            GoofError::new("state_schema_shape", "enum must be an array").with_path(path)
        })?;
        if list.len() > MAX_ENUM_ITEMS {
            return Err(
                GoofError::new("state_schema_size", "enum has too many items").with_path(path),
            );
        }
    }
    for key in ["description", "title"] {
        if let Some(text) = object.get(key) {
            let text = text.as_str().ok_or_else(|| {
                GoofError::new("state_schema_shape", "text keyword must be a string")
                    .with_path(path)
            })?;
            if text.chars().count() > MAX_SCHEMA_TEXT {
                return Err(
                    GoofError::new("state_schema_size", "schema text is too long").with_path(path),
                );
            }
        }
    }
    Ok(())
}

/// Checks a value against a validated schema.
pub fn validate_value(schema: &Value, value: &Value) -> GoofResult<()> {
    validate_at(schema, value, "$", 0)
}

fn type_error(path: &str, expected: &str) -> GoofError {
    GoofError::new("state_type", format!("value must be of type {expected}")).with_path(path)
}

fn validate_at(schema: &Value, value: &Value, path: &str, depth: usize) -> GoofResult<()> {
    if depth > MAX_SCHEMA_DEPTH + 4 {
        return Err(
            GoofError::new("state_depth", "state value is nested too deeply").with_path(path),
        );
    }
    let Some(node) = schema.as_object() else {
        return Ok(());
    };
    if node.get("nullable") == Some(&Value::Bool(true)) && value.is_null() {
        return Ok(());
    }
    if let Some(constant) = node.get("const")
        && constant != value
    {
        return Err(
            GoofError::new("state_const", "value must equal the declared constant").with_path(path),
        );
    }
    if let Some(enumeration) = node.get("enum").and_then(Value::as_array)
        && !enumeration.iter().any(|item| item == value)
    {
        return Err(
            GoofError::new("state_enum", "value is not one of the declared entries")
                .with_path(path),
        );
    }
    let declared = node.get("type").and_then(Value::as_str);
    let kind = declared.or_else(|| {
        if node.contains_key("properties") {
            Some("object")
        } else if node.contains_key("items") {
            Some("array")
        } else {
            None
        }
    });
    match kind {
        Some("object") => {
            let object = value
                .as_object()
                .ok_or_else(|| type_error(path, "object"))?;
            let properties = node.get("properties").and_then(Value::as_object);
            if let Some(required) = node.get("required").and_then(Value::as_array) {
                for name in required.iter().filter_map(Value::as_str) {
                    if !object.contains_key(name) {
                        return Err(GoofError::new(
                            "state_required",
                            "required property is missing",
                        )
                        .with_path(format!("{path}.{name}")));
                    }
                }
            }
            let closed = node.get("additionalProperties") != Some(&Value::Bool(true));
            for (key, child) in object {
                match properties.and_then(|properties| properties.get(key)) {
                    Some(child_schema) => {
                        validate_at(child_schema, child, &format!("{path}.{key}"), depth + 1)?
                    }
                    None if closed => {
                        return Err(GoofError::new(
                            "unknown_property",
                            "stored property is not declared by the state contract",
                        )
                        .with_path(format!("{path}.{key}")));
                    }
                    None => {}
                }
            }
            Ok(())
        }
        Some("array") => {
            let items = value.as_array().ok_or_else(|| type_error(path, "array"))?;
            match node.get("items") {
                Some(item_schema) => {
                    for (index, item) in items.iter().enumerate() {
                        validate_at(item_schema, item, &format!("{path}[{index}]"), depth + 1)?;
                    }
                    Ok(())
                }
                None => Ok(()),
            }
        }
        Some("string") => {
            let text = value.as_str().ok_or_else(|| type_error(path, "string"))?;
            let length = text.chars().count() as f64;
            check_min(node, "minLength", length, path)?;
            check_max(node, "maxLength", length, path)
        }
        Some("number") | Some("integer") => {
            let number = value.as_f64().ok_or_else(|| type_error(path, "number"))?;
            if !number.is_finite() {
                return Err(type_error(path, "number"));
            }
            if kind == Some("integer") && number.fract() != 0.0 {
                return Err(type_error(path, "integer"));
            }
            check_min(node, "minimum", number, path)?;
            check_max(node, "maximum", number, path)?;
            check_min(node, "exclusiveMinimum", number, path)?;
            check_max(node, "exclusiveMaximum", number, path)
        }
        Some("boolean") => {
            if value.is_boolean() {
                Ok(())
            } else {
                Err(type_error(path, "boolean"))
            }
        }
        Some("null") => {
            if value.is_null() {
                Ok(())
            } else {
                Err(type_error(path, "null"))
            }
        }
        _ => Ok(()),
    }
}

fn check_min(node: &Map<String, Value>, key: &str, value: f64, path: &str) -> GoofResult<()> {
    if let Some(bound) = node.get(key).and_then(Value::as_f64) {
        let ok = if key.starts_with("exclusive") {
            value > bound
        } else {
            value >= bound
        };
        if !ok {
            return Err(
                GoofError::new("state_bound", "value is below the declared bound").with_path(path),
            );
        }
    }
    Ok(())
}

fn check_max(node: &Map<String, Value>, key: &str, value: f64, path: &str) -> GoofResult<()> {
    if let Some(bound) = node.get(key).and_then(Value::as_f64) {
        let ok = if key.starts_with("exclusive") {
            value < bound
        } else {
            value <= bound
        };
        if !ok {
            return Err(
                GoofError::new("state_bound", "value is above the declared bound").with_path(path),
            );
        }
    }
    Ok(())
}

fn properties_of(schema: &Value) -> Map<String, Value> {
    schema
        .get("properties")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

fn required_of(schema: &Value) -> Vec<String> {
    schema
        .get("required")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn number_of(schema: &Value, key: &str) -> Option<f64> {
    schema.get(key).and_then(Value::as_f64)
}

fn schema_kind(schema: &Value) -> Option<&'static str> {
    match schema.get("type").and_then(Value::as_str) {
        Some("object") => Some("object"),
        Some("array") => Some("array"),
        Some("string") => Some("string"),
        Some("number") => Some("number"),
        Some("integer") => Some("integer"),
        Some("boolean") => Some("boolean"),
        Some("null") => Some("null"),
        Some(_) => None,
        None if schema.get("properties").is_some() => Some("object"),
        None if schema.get("items").is_some() => Some("array"),
        None => None,
    }
}

fn push_reason(reasons: &mut Vec<String>, reason: String) {
    if reasons.len() < MAX_REPORT_ITEMS && !reasons.contains(&reason) {
        reasons.push(truncate_chars(&reason, 256));
    }
}

fn tighter_min(old: Option<f64>, new: Option<f64>) -> bool {
    match (old, new) {
        (None, Some(_)) => true,
        (Some(old), Some(new)) => new > old,
        _ => false,
    }
}

fn tighter_max(old: Option<f64>, new: Option<f64>) -> bool {
    match (old, new) {
        (None, Some(_)) => true,
        (Some(old), Some(new)) => new < old,
        _ => false,
    }
}

fn compare_node(
    old: &Value,
    new: &Value,
    path: &str,
    reasons: &mut Vec<String>,
    additions: &mut Vec<String>,
    removed: &mut Vec<RemovedField>,
    depth: usize,
) {
    if depth > MAX_SCHEMA_DEPTH + 2 {
        return;
    }
    let old_type = schema_kind(old);
    let new_type = schema_kind(new);
    match (old_type, new_type) {
        (Some(left), Some(right)) if left != right => {
            push_reason(reasons, format!("type_change:{path}"));
            return;
        }
        (Some(_), None) | (None, Some(_)) => {
            push_reason(reasons, format!("type_change:{path}"));
            return;
        }
        _ => {}
    }
    let old_nullable = old.get("nullable") == Some(&Value::Bool(true));
    let new_nullable = new.get("nullable") == Some(&Value::Bool(true));
    if old_nullable && !new_nullable {
        push_reason(reasons, format!("narrowing:{path}"));
    }
    match (
        old.get("enum").and_then(Value::as_array),
        new.get("enum").and_then(Value::as_array),
    ) {
        (Some(old_enum), Some(new_enum)) => {
            if old_enum.iter().any(|item| !new_enum.contains(item)) {
                push_reason(reasons, format!("narrowing:{path}"));
            }
        }
        (None, Some(_)) => push_reason(reasons, format!("narrowing:{path}")),
        _ => {}
    }
    match (old.get("const"), new.get("const")) {
        (Some(left), Some(right)) if left != right => {
            push_reason(reasons, format!("narrowing:{path}"))
        }
        (None, Some(_)) => push_reason(reasons, format!("narrowing:{path}")),
        _ => {}
    }
    let mut constrained = false;
    for (key, is_min) in [
        ("minimum", true),
        ("exclusiveMinimum", true),
        ("minLength", true),
        ("maximum", false),
        ("exclusiveMaximum", false),
        ("maxLength", false),
    ] {
        let old_bound = number_of(old, key);
        let new_bound = number_of(new, key);
        let tighter = if is_min {
            tighter_min(old_bound, new_bound)
        } else {
            tighter_max(old_bound, new_bound)
        };
        constrained |= tighter;
    }
    if constrained {
        push_reason(reasons, format!("constraint:{path}"));
    }
    if old.get("properties").is_some() || new.get("properties").is_some() {
        compare_object(old, new, path, reasons, additions, removed, depth + 1);
    }
    match (old.get("items"), new.get("items")) {
        (Some(left), Some(right)) => compare_node(
            left,
            right,
            &format!("{path}[]"),
            reasons,
            additions,
            removed,
            depth + 1,
        ),
        (None, Some(_)) => push_reason(reasons, format!("narrowing:{path}[]")),
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
fn compare_object(
    old: &Value,
    new: &Value,
    path: &str,
    reasons: &mut Vec<String>,
    additions: &mut Vec<String>,
    removed: &mut Vec<RemovedField>,
    depth: usize,
) {
    let old_properties = properties_of(old);
    let new_properties = properties_of(new);
    let old_required = required_of(old);
    let new_required = required_of(new);
    for name in &new_required {
        if new_properties.contains_key(name)
            && old_properties.contains_key(name)
            && !old_required.contains(name)
        {
            let child_path = format!("{path}.{name}");
            push_reason(reasons, format!("required_addition:{child_path}"));
        }
    }
    let removed_names: Vec<String> = old_properties
        .keys()
        .filter(|name| !new_properties.contains_key(*name))
        .cloned()
        .collect();
    let added_names: Vec<String> = new_properties
        .keys()
        .filter(|name| !old_properties.contains_key(*name))
        .cloned()
        .collect();
    let mut renames: Vec<(String, String)> = Vec::new();
    for removed_name in &removed_names {
        if renames.iter().any(|(left, _)| left == removed_name) {
            continue;
        }
        let old_schema = canonical_json(&old_properties[removed_name]);
        if let Some(added_name) = added_names.iter().find(|added_name| {
            !renames.iter().any(|(_, right)| right == *added_name)
                && canonical_json(&new_properties[*added_name]) == old_schema
        }) {
            renames.push((removed_name.clone(), added_name.clone()));
        }
    }
    for (name, new_schema) in &new_properties {
        let child_path = format!("{path}.{name}");
        match old_properties.get(name) {
            Some(old_schema) => compare_node(
                old_schema,
                new_schema,
                &child_path,
                reasons,
                additions,
                removed,
                depth + 1,
            ),
            None => {
                if renames.iter().any(|(_, added)| added == name) {
                    continue;
                }
                if new_required.contains(name) {
                    push_reason(reasons, format!("required_addition:{child_path}"));
                } else if additions.len() < MAX_REPORT_ITEMS {
                    additions.push(truncate_chars(&child_path, 256));
                }
            }
        }
    }
    for name in &removed_names {
        let child_path = format!("{path}.{name}");
        match renames.iter().find(|(left, _)| left == name) {
            Some((left, right)) => {
                push_reason(reasons, format!("rename:{path}.{left}->{path}.{right}"))
            }
            None => push_reason(reasons, format!("removal:{child_path}")),
        }
        removed.push(RemovedField {
            path: truncate_chars(&child_path, 256),
            value: Value::Null,
        });
    }
}

/// Compares a stored state with a new contract.
///
/// Additive optional fields are compatible and fill from the initial state; everything else
/// needs an explicit reset. An initial state that does not satisfy the new contract is rejected
/// before the comparison.
pub fn compare(
    old: &Value,
    new: &Value,
    stored: &Value,
    initial: &Value,
) -> GoofResult<Compatibility> {
    compare_inner(old, new, Some(stored), initial)
}

/// Compares two contracts without a stored state; the result reports the schema-level reasons.
pub fn compare_contracts(
    old: &Value,
    new: &Value,
    initial: &Value,
) -> GoofResult<StateCompatibility> {
    Ok(compare_inner(old, new, None, initial)?.report)
}

fn compare_inner(
    old: &Value,
    new: &Value,
    stored: Option<&Value>,
    initial: &Value,
) -> GoofResult<Compatibility> {
    validate_schema(new)?;
    validate_value(new, initial).map_err(|error| {
        GoofError::new(
            "invalid_initial_state",
            "the initial state does not satisfy the state contract",
        )
        .with_path(
            error
                .path
                .map(|path| path.to_string())
                .unwrap_or_else(|| "$".to_string()),
        )
    })?;
    let mut reasons = Vec::new();
    let mut additions = Vec::new();
    let mut removed = Vec::new();
    compare_object(old, new, "$", &mut reasons, &mut additions, &mut removed, 0);
    if let Some(stored) = stored
        && let Err(error) = validate_value(new, stored)
    {
        let path = error
            .path
            .map(|path| path.to_string())
            .unwrap_or_else(|| "$".to_string());
        let reason = if error.tag == "unknown_property" {
            format!("unknown_property:{path}")
        } else {
            format!("stored_invalid:{path}")
        };
        push_reason(&mut reasons, reason);
    }
    let compatible = reasons.is_empty();
    let filled = match stored {
        Some(stored) if compatible => fill_optional(new, stored, initial),
        Some(stored) => stored.clone(),
        None => Value::Null,
    };
    for field in &mut removed {
        field.value = stored
            .map(|state| pointer_value(state, &field.path))
            .unwrap_or(Value::Null);
    }
    let mut report = StateCompatibility {
        compatible,
        optional_additions: additions,
        reset_reasons: reasons.clone(),
        loss_preview: Some(loss_preview(&removed, initial, &reasons)),
    };
    if report.validate().is_err() {
        report.loss_preview = Some(reduced_loss_preview(&removed, initial, &reasons));
        if report.validate().is_err() {
            report.loss_preview = None;
        }
    }
    Ok(Compatibility {
        report,
        filled,
        removed,
    })
}

fn pointer_value(stored: &Value, path: &str) -> Value {
    let mut current = stored;
    for segment in path.trim_start_matches("$.").split('.') {
        match current.get(segment) {
            Some(next) => current = next,
            None => return Value::Null,
        }
    }
    current.clone()
}

fn fill_optional(schema: &Value, stored: &Value, initial: &Value) -> Value {
    let mut result = stored.clone();
    let Some(object) = result.as_object_mut() else {
        return result;
    };
    let properties = properties_of(schema);
    for (name, child_schema) in &properties {
        match object.get(name) {
            Some(_) => {
                if let (Some(child), Some(initial_child)) =
                    (object.get(name).cloned(), initial.get(name))
                    && child_schema.get("properties").is_some()
                {
                    object.insert(
                        name.clone(),
                        fill_optional(child_schema, &child, initial_child),
                    );
                }
            }
            None => {
                if let Some(value) = initial.get(name) {
                    object.insert(name.clone(), value.clone());
                }
            }
        }
    }
    result
}

fn loss_preview(removed: &[RemovedField], initial: &Value, reasons: &[String]) -> Value {
    let entries: Vec<Value> = removed
        .iter()
        .take(16)
        .map(|field| serde_json::json!({ "path": field.path, "value": field.value }))
        .collect();
    serde_json::json!({
        "removed": entries,
        "reasons": reasons.iter().take(MAX_REPORT_ITEMS).cloned().collect::<Vec<_>>(),
        "initial": initial,
    })
}

fn reduced_loss_preview(removed: &[RemovedField], initial: &Value, reasons: &[String]) -> Value {
    let entries: Vec<Value> = removed
        .iter()
        .take(16)
        .map(|field| serde_json::json!({ "path": field.path }))
        .collect();
    serde_json::json!({
        "removed": entries,
        "reasons": reasons.iter().take(MAX_REPORT_ITEMS).cloned().collect::<Vec<_>>(),
        "initial": sanitize(initial),
    })
}

/// Replaces every string with a short marker so a preview always fits the bounded envelope.
fn sanitize(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(truncate_chars(text, 64)),
        Value::Array(items) => Value::Array(items.iter().take(16).map(sanitize).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .take(32)
                .map(|(key, child)| (truncate_chars(key, 64), sanitize(child)))
                .collect(),
        ),
        other => other.clone(),
    }
}
