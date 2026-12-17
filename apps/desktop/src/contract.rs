//! Cross-boundary contract helpers.
//!
//! The generated contract types live in `goofs-protocol`; this module re-exports them and
//! adds the stable error envelope, canonical JSON and fingerprint helpers the host uses.

use goofs_protocol::ContractError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

/// Version of the envelope shape produced by the desktop app.
pub const ENVELOPE_VERSION: u32 = 1;

/// Stable error shape shared by the local server, the test RPC and the sidecar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorEnvelope {
    pub tag: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<Box<str>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<Box<str>>,
    #[serde(default)]
    pub retryable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_ref: Option<Box<str>>,
}

/// Result alias carrying the stable envelope instead of a string error.
pub type ContractResult<T> = Result<T, ErrorEnvelope>;

impl ErrorEnvelope {
    pub fn new(tag: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            tag: tag.into(),
            message: message.into(),
            path: None,
            expected: None,
            retryable: false,
            log_ref: None,
        }
    }

    pub fn with_path(mut self, path: impl Into<String>) -> Self {
        self.path = Some(path.into().into_boxed_str());
        self
    }

    pub fn with_expected(mut self, expected: impl Into<String>) -> Self {
        self.expected = Some(expected.into().into_boxed_str());
        self
    }

    pub fn retryable(mut self) -> Self {
        self.retryable = true;
        self
    }

    pub fn with_log_ref(mut self, log_ref: impl Into<String>) -> Self {
        self.log_ref = Some(log_ref.into().into_boxed_str());
        self
    }

    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).unwrap_or_else(|_| Value::Null)
    }
}

impl std::fmt::Display for ErrorEnvelope {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.tag, self.message)
    }
}

impl std::error::Error for ErrorEnvelope {}

/// Canonical JSON in RFC 8785 style: sorted object keys, no insignificant whitespace.
pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&n.to_string()),
        Value::String(s) => {
            out.push('"');
            for ch in s.chars() {
                match ch {
                    '"' => out.push_str("\\\""),
                    '\\' => out.push_str("\\\\"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    c if (c as u32) < 0x20 => {
                        out.push_str(&format!("\\u{:04x}", c as u32));
                    }
                    c => out.push(c),
                }
            }
            out.push('"');
        }
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            out.push('{');
            for (index, key) in keys.into_iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push('"');
                out.push_str(key);
                out.push_str("\":");
                if let Some(child) = map.get(key) {
                    write_canonical(child, out);
                }
            }
            out.push('}');
        }
    }
}

/// Lowercase hex SHA-256 of the canonical JSON form of `value`.
pub fn fingerprint(value: &Value) -> String {
    fingerprint_bytes(canonical_json(value).as_bytes())
}

/// Lowercase hex SHA-256 of raw bytes.
pub fn fingerprint_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

/// Bounds applied to every JSON value that crosses a boundary.
#[derive(Debug, Clone, Copy)]
pub struct JsonBounds {
    pub max_depth: usize,
    pub max_string: usize,
    pub max_array_items: usize,
    pub max_object_fields: usize,
}

impl Default for JsonBounds {
    fn default() -> Self {
        Self {
            max_depth: 16,
            max_string: 8192,
            max_array_items: 512,
            max_object_fields: 128,
        }
    }
}

/// Validates a JSON value against explicit bounds: no regex, no unbounded containers.
pub fn validate_json_bounds(value: &Value, bounds: &JsonBounds) -> ContractResult<()> {
    fn walk(value: &Value, depth: usize, bounds: &JsonBounds, path: &str) -> ContractResult<()> {
        if depth > bounds.max_depth {
            return Err(
                ErrorEnvelope::new("too_deep", "json nesting exceeds the limit")
                    .with_path(path.to_string())
                    .with_expected(format!("depth <= {}", bounds.max_depth)),
            );
        }
        match value {
            Value::String(s) if s.len() > bounds.max_string => Err(ErrorEnvelope::new(
                "too_long",
                "string exceeds the length limit",
            )
            .with_path(path.to_string())
            .with_expected(format!("length <= {}", bounds.max_string))),
            Value::Array(items) if items.len() > bounds.max_array_items => Err(ErrorEnvelope::new(
                "too_many_items",
                "array exceeds the item limit",
            )
            .with_path(path.to_string())
            .with_expected(format!("items <= {}", bounds.max_array_items))),
            Value::Object(map) if map.len() > bounds.max_object_fields => Err(ErrorEnvelope::new(
                "too_many_fields",
                "object exceeds the field limit",
            )
            .with_path(path.to_string())
            .with_expected(format!("fields <= {}", bounds.max_object_fields))),
            Value::Array(items) => {
                for (index, item) in items.iter().enumerate() {
                    walk(item, depth + 1, bounds, &format!("{path}[{index}]"))?;
                }
                Ok(())
            }
            Value::Object(map) => {
                for (key, child) in map {
                    walk(child, depth + 1, bounds, &format!("{path}.{key}"))?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    walk(value, 0, bounds, "$")
}

/// Validates an identifier: non-empty, bounded and restricted to a safe character set.
pub fn validate_id(value: &str, max_len: usize) -> ContractResult<()> {
    if value.is_empty() {
        return Err(ErrorEnvelope::new(
            "missing_id",
            "identifier must not be empty",
        ));
    }
    if value.len() > max_len {
        return Err(
            ErrorEnvelope::new("too_long", "identifier exceeds the length limit")
                .with_expected(format!("length <= {max_len}")),
        );
    }
    if !value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' || c == ':')
    {
        return Err(ErrorEnvelope::new(
            "invalid_id",
            "identifier contains unsupported characters",
        ));
    }
    Ok(())
}

/// Constant-time comparison for capability keys and ticket signatures.
pub fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// The generated contract crate, re-exported so callers use one import path.
pub use goofs_protocol as protocol;

/// A generated contract type that checks itself against the contract bounds.
pub trait ContractValidatable {
    /// Checks the value and reports the stable error triple.
    fn check(&self) -> Result<(), ContractError>;
}

macro_rules! impl_validatable {
    ($($type:ty),+ $(,)?) => {
        $(impl ContractValidatable for $type {
            fn check(&self) -> Result<(), ContractError> {
                self.validate()
            }
        })+
    };
}

impl_validatable!(
    goofs_protocol::HealthResponse,
    goofs_protocol::OverlayPageConfig,
    goofs_protocol::SidecarRequest,
    goofs_protocol::SidecarProgress,
    goofs_protocol::SidecarCancel,
    goofs_protocol::SidecarResult,
    goofs_protocol::SidecarError,
);

/// Checks a contract value and reports the stable error envelope.
pub fn validate_contract<T: ContractValidatable>(value: &T) -> ContractResult<()> {
    value.check().map_err(ErrorEnvelope::from)
}

impl From<ContractError> for ErrorEnvelope {
    fn from(error: ContractError) -> Self {
        let envelope = ErrorEnvelope::new(error.tag, error.message);
        if error.path.is_empty() {
            envelope
        } else {
            envelope.with_path(error.path)
        }
    }
}
