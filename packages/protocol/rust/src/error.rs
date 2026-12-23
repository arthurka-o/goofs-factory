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
    /// Safe metadata of the rejected bound, without the rejected value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actual: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<i64>,
}

impl ContractError {
    /// Builds an error with a tag, a path and a message.
    pub fn new(tag: &str, path: &str, message: impl Into<String>) -> Self {
        ContractError {
            tag: tag.to_string(),
            path: path.to_string(),
            message: message.into(),
            actual: None,
            min: None,
            max: None,
        }
    }

    /// Records the observed size and the allowed range of a bound failure.
    fn bounded(mut self, actual: usize, min: usize, max: usize) -> Self {
        self.actual = Some(actual as i64);
        self.min = Some(min as i64);
        self.max = Some(max as i64);
        self
    }

    /// Records the observed size and max of a collection bound failure.
    fn capped(mut self, actual: usize, max: usize) -> Self {
        self.actual = Some(actual as i64);
        self.max = Some(max as i64);
        self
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
            actual: self.actual,
            min: self.min,
            max: self.max,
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
        )
        .bounded(length, min, max));
    }
    Ok(())
}

/// Checks the range of an integer.
pub fn check_integer(value: &i64, path: &str, min: i64, max: i64) -> Result<(), ContractError> {
    if *value < min || *value > max {
        let mut error = ContractError::new(
            "constraint",
            path,
            format!("expected an integer between {min} and {max}"),
        );
        error.actual = Some(*value);
        error.min = Some(min);
        error.max = Some(max);
        return Err(error);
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
        )
        .capped(value.len(), max));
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
        )
        .capped(value.len(), max));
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
    check_json_envelope(value, path, 1, MAX_JSON_STRING)
}

pub fn check_json_envelope(
    value: &serde_json::Value,
    path: &str,
    min: usize,
    max: usize,
) -> Result<(), ContractError> {
    check_json_value_at(value, path, 0, (min, max))
}

fn check_json_value_at(
    value: &serde_json::Value,
    path: &str,
    depth: usize,
    bounds: (usize, usize),
) -> Result<(), ContractError> {
    if depth > MAX_JSON_DEPTH {
        return Err(
            ContractError::new("constraint", path, "maximum nesting depth exceeded")
                .capped(depth, MAX_JSON_DEPTH),
        );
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
        serde_json::Value::String(text) => check_string(text, path, bounds.0, bounds.1),
        serde_json::Value::Array(items) => {
            if items.len() > MAX_JSON_ITEMS {
                return Err(ContractError::new(
                    "constraint",
                    path,
                    format!("expected at most {MAX_JSON_ITEMS} items"),
                )
                .capped(items.len(), MAX_JSON_ITEMS));
            }
            for (index, item) in items.iter().enumerate() {
                check_json_value_at(item, &format!("{path}[{index}]"), depth + 1, bounds)?;
            }
            Ok(())
        }
        serde_json::Value::Object(entries) => {
            if entries.len() > MAX_JSON_ENTRIES {
                return Err(ContractError::new(
                    "constraint",
                    path,
                    format!("expected at most {MAX_JSON_ENTRIES} entries"),
                )
                .capped(entries.len(), MAX_JSON_ENTRIES));
            }
            for (key, item) in entries {
                let length = key.chars().count();
                if !(1..=MAX_JSON_KEY).contains(&length) {
                    return Err(ContractError::new(
                        "constraint",
                        path,
                        format!("expected a key of length 1..={MAX_JSON_KEY}"),
                    )
                    .bounded(length, 1, MAX_JSON_KEY));
                }
                check_json_value_at(item, &format!("{path}.{key}"), depth + 1, bounds)?;
            }
            Ok(())
        }
    }
}
