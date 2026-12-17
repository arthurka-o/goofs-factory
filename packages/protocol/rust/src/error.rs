//! The stable contract error and the bound checks shared by the generated validators.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// The stable error triple every boundary validator reports.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error("{tag} at {path}: {message}")]
pub struct ContractError {
    /// Machine readable error tag.
    pub tag: String,
    /// Path of the offending field inside the decoded value.
    pub path: String,
    /// Human readable reason. It never contains the rejected value.
    pub message: String,
}

impl ContractError {
    /// Builds an error with a tag, a path and a message.
    pub fn new(tag: &str, path: &str, message: impl Into<String>) -> Self {
        ContractError {
            tag: tag.to_string(),
            path: path.to_string(),
            message: message.into(),
        }
    }

    /// Prefixes the path of the error with the path of the parent field.
    pub fn prefix(self, prefix: &str) -> Self {
        let path = if self.path.is_empty() {
            prefix.to_string()
        } else {
            format!("{prefix}.{}", self.path)
        };
        ContractError {
            tag: self.tag,
            path,
            message: self.message,
        }
    }
}

/// Checks the length of a string.
pub fn check_string(value: &str, path: &str, min: usize, max: usize) -> Result<(), ContractError> {
    let length = value.chars().count();
    if length < min || length > max {
        return Err(ContractError::new(
            "constraint",
            path,
            format!("expected a string of length {min}..={max}"),
        ));
    }
    Ok(())
}

/// Checks the range of an integer.
pub fn check_integer(value: &i64, path: &str, min: i64, max: i64) -> Result<(), ContractError> {
    if *value < min || *value > max {
        return Err(ContractError::new(
            "constraint",
            path,
            format!("expected an integer between {min} and {max}"),
        ));
    }
    Ok(())
}

/// Checks the range of a number.
pub fn check_number(value: &f64, path: &str, min: f64, max: f64) -> Result<(), ContractError> {
    if !value.is_finite() || *value < min || *value > max {
        return Err(ContractError::new(
            "constraint",
            path,
            format!("expected a number between {min} and {max}"),
        ));
    }
    Ok(())
}

/// Checks that a string carries the expected literal value.
pub fn check_literal(value: &str, path: &str, expected: &str) -> Result<(), ContractError> {
    if value != expected {
        return Err(ContractError::new(
            "constraint",
            path,
            format!("expected the literal {expected}"),
        ));
    }
    Ok(())
}

/// Checks that an integer carries the expected literal value.
pub fn check_literal_integer(value: &i64, path: &str, expected: i64) -> Result<(), ContractError> {
    if *value != expected {
        return Err(ContractError::new(
            "constraint",
            path,
            format!("expected the literal {expected}"),
        ));
    }
    Ok(())
}

/// Checks that a boolean carries the expected literal value.
pub fn check_literal_bool(value: &bool, path: &str, expected: bool) -> Result<(), ContractError> {
    if *value != expected {
        return Err(ContractError::new(
            "constraint",
            path,
            format!("expected the literal {expected}"),
        ));
    }
    Ok(())
}

/// Checks the length of an array.
pub fn check_array_len<T>(value: &[T], path: &str, max: usize) -> Result<(), ContractError> {
    if value.len() > max {
        return Err(ContractError::new(
            "constraint",
            path,
            format!("expected at most {max} items"),
        ));
    }
    Ok(())
}

/// Checks the length of a record.
pub fn check_record_len<K, V>(
    value: &BTreeMap<K, V>,
    path: &str,
    max: usize,
) -> Result<(), ContractError> {
    if value.len() > max {
        return Err(ContractError::new(
            "constraint",
            path,
            format!("expected at most {max} entries"),
        ));
    }
    Ok(())
}

const MAX_JSON_DEPTH: usize = 16;
const MAX_JSON_STRING: usize = 256;
const MAX_JSON_ITEMS: usize = 32;
const MAX_JSON_ENTRIES: usize = 64;
const MAX_JSON_KEY: usize = 64;

/// Checks that a JSON value stays inside the bounded state envelope.
pub fn check_json_value(value: &serde_json::Value, path: &str) -> Result<(), ContractError> {
    check_json_value_at(value, path, 0)
}

fn check_json_value_at(
    value: &serde_json::Value,
    path: &str,
    depth: usize,
) -> Result<(), ContractError> {
    if depth > MAX_JSON_DEPTH {
        return Err(ContractError::new(
            "constraint",
            path,
            "maximum nesting depth exceeded",
        ));
    }
    match value {
        serde_json::Value::Null => Ok(()),
        serde_json::Value::Bool(_) => Ok(()),
        serde_json::Value::Number(number) => {
            if number.as_f64().is_some_and(|value| !value.is_finite()) {
                return Err(ContractError::new(
                    "constraint",
                    path,
                    "expected a finite number",
                ));
            }
            Ok(())
        }
        serde_json::Value::String(text) => {
            let length = text.chars().count();
            if !(1..=MAX_JSON_STRING).contains(&length) {
                return Err(ContractError::new(
                    "constraint",
                    path,
                    format!("expected a string of length 1..={MAX_JSON_STRING}"),
                ));
            }
            Ok(())
        }
        serde_json::Value::Array(items) => {
            if items.len() > MAX_JSON_ITEMS {
                return Err(ContractError::new(
                    "constraint",
                    path,
                    format!("expected at most {MAX_JSON_ITEMS} items"),
                ));
            }
            for (index, item) in items.iter().enumerate() {
                check_json_value_at(item, &format!("{path}[{index}]"), depth + 1)?;
            }
            Ok(())
        }
        serde_json::Value::Object(entries) => {
            if entries.len() > MAX_JSON_ENTRIES {
                return Err(ContractError::new(
                    "constraint",
                    path,
                    format!("expected at most {MAX_JSON_ENTRIES} entries"),
                ));
            }
            for (key, item) in entries {
                let length = key.chars().count();
                if !(1..=MAX_JSON_KEY).contains(&length) {
                    return Err(ContractError::new(
                        "constraint",
                        path,
                        format!("expected a key of length 1..={MAX_JSON_KEY}"),
                    ));
                }
                check_json_value_at(item, &format!("{path}.{key}"), depth + 1)?;
            }
            Ok(())
        }
    }
}
