//! Stable errors of the agent layer: a tag, a message and an optional field path.

use serde::{Deserialize, Serialize};

use crate::contract::ErrorEnvelope;

/// A failure with a stable tag the UI and the test channel branch on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentError {
    pub tag: String,
    pub message: Box<str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<Box<str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<Box<str>>,
    pub retryable: bool,
}

/// Result alias of the agent layer.
pub type AgentResult<T> = Result<T, AgentError>;

impl AgentError {
    /// Builds an error with a tag and a message.
    pub fn new(tag: impl Into<String>, message: impl Into<Box<str>>) -> Self {
        Self {
            tag: tag.into(),
            message: message.into(),
            path: None,
            expected: None,
            retryable: false,
        }
    }

    /// Adds the field path the error refers to.
    pub fn with_path(mut self, path: impl Into<Box<str>>) -> Self {
        self.path = Some(path.into());
        self
    }

    /// Adds what was expected at the path.
    pub fn with_expected(mut self, expected: impl Into<Box<str>>) -> Self {
        self.expected = Some(expected.into());
        self
    }

    /// Marks the error as retryable.
    pub fn retryable(mut self) -> Self {
        self.retryable = true;
        self
    }

    /// The shared error envelope of the app.
    pub fn to_envelope(&self) -> ErrorEnvelope {
        let mut envelope = ErrorEnvelope::new(self.tag.clone(), self.message.to_string());
        if let Some(path) = &self.path {
            envelope = envelope.with_path(path.to_string());
        }
        if let Some(expected) = &self.expected {
            envelope = envelope.with_expected(expected.to_string());
        }
        if self.retryable {
            envelope = envelope.retryable();
        }
        envelope
    }
}

impl std::fmt::Display for AgentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.path {
            Some(path) => write!(f, "{} at {}: {}", self.tag, path, self.message),
            None => write!(f, "{}: {}", self.tag, self.message),
        }
    }
}

impl std::error::Error for AgentError {}

impl From<ErrorEnvelope> for AgentError {
    fn from(envelope: ErrorEnvelope) -> Self {
        Self {
            tag: envelope.tag,
            message: envelope.message.into_boxed_str(),
            path: envelope.path,
            expected: envelope.expected,
            retryable: envelope.retryable,
        }
    }
}

impl From<crate::storage::StorageError> for AgentError {
    fn from(error: crate::storage::StorageError) -> Self {
        Self::new("storage_error", error.to_string())
    }
}

impl From<crate::goofs::error::GoofError> for AgentError {
    fn from(error: crate::goofs::error::GoofError) -> Self {
        let mut out = Self::new(error.tag, error.message);
        out.path = error.path;
        out.expected = error.expected;
        out.retryable = error.retryable;
        out
    }
}

impl From<serde_json::Error> for AgentError {
    fn from(error: serde_json::Error) -> Self {
        Self::new("invalid_json", error.to_string())
    }
}

impl From<std::io::Error> for AgentError {
    fn from(error: std::io::Error) -> Self {
        Self::new("io_error", error.to_string())
    }
}
