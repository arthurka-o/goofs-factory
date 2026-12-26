//! Stable errors of the goof layer: a tag, a message and an optional field path.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contract::ErrorEnvelope;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Cause {
    FileNotFound,
    PermissionDenied,
    NotRegularFile,
    FileReadFailed,
    IoFailure,
    InputExceeds8Mib,
    OutputExceeds8Mib,
    UnsupportedImageFormat,
    PngConversionFailed,
    JpegConversionFailed,
    WavConversionFailed,
    Mp3ConversionFailed,
    UnsupportedAudioFormat,
    LibraryFull,
    InvalidLibrary,
    InvalidSlot,
    SetupVersionChanged,
    InstalledGoofFailedChecks,
    MissingCheckedLogic,
    DuplicateChatTrigger,
    BudgetExceeded,
    RequestTimedOut,
    ConnectionRefused,
    InvalidResponse,
    AccessDenied,
    NotConfigured,
    VerificationFailed,
    ServiceUnavailable,
    DatabaseLocked,
}

impl Cause {
    pub(crate) fn io(kind: std::io::ErrorKind) -> Self {
        match kind {
            std::io::ErrorKind::NotFound => Self::FileNotFound,
            std::io::ErrorKind::PermissionDenied => Self::PermissionDenied,
            std::io::ErrorKind::ConnectionRefused => Self::ConnectionRefused,
            std::io::ErrorKind::TimedOut => Self::RequestTimedOut,
            _ => Self::IoFailure,
        }
    }
}

/// A failure with a stable tag the UI and the test channel can branch on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoofError {
    #[serde(skip)]
    pub(crate) origin: Option<&'static std::panic::Location<'static>>,
    #[serde(skip)]
    pub(crate) cause: Option<Cause>,
    pub tag: String,
    pub message: Box<str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<Box<str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected: Option<Box<str>>,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_ref: Option<Box<str>>,
}

/// Result alias of the goof layer.
pub type GoofResult<T> = Result<T, GoofError>;

impl GoofError {
    /// Builds an error with a tag and a message.
    #[track_caller]
    pub fn new(tag: impl Into<String>, message: impl Into<Box<str>>) -> Self {
        Self {
            origin: Some(std::panic::Location::caller()),
            cause: None,
            tag: tag.into(),
            message: message.into(),
            path: None,
            expected: None,
            retryable: false,
            log_ref: None,
        }
    }

    pub(crate) fn with_cause(mut self, cause: Cause) -> Self {
        self.cause = Some(cause);
        self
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

    /// Adds a log reference.
    pub fn with_log_ref(mut self, log_ref: impl Into<Box<str>>) -> Self {
        self.log_ref = Some(log_ref.into());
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
        if let Some(log_ref) = &self.log_ref {
            envelope = envelope.with_log_ref(log_ref.to_string());
        }
        envelope
    }

    /// The JSON form of the error.
    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }
}

impl std::fmt::Display for GoofError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.path {
            Some(path) => write!(f, "{} at {}: {}", self.tag, path, self.message),
            None => write!(f, "{}: {}", self.tag, self.message),
        }
    }
}

impl std::error::Error for GoofError {}

impl From<ErrorEnvelope> for GoofError {
    fn from(envelope: ErrorEnvelope) -> Self {
        Self {
            origin: None,
            cause: None,
            tag: envelope.tag,
            message: envelope.message.into_boxed_str(),
            path: envelope.path,
            expected: envelope.expected,
            retryable: envelope.retryable,
            log_ref: envelope.log_ref,
        }
    }
}

impl From<goofs_protocol::ContractError> for GoofError {
    fn from(error: goofs_protocol::ContractError) -> Self {
        let mut out = Self::new("contract_violation", error.message);
        if !error.path.is_empty() {
            out = out.with_path(error.path);
        }
        out
    }
}

impl From<std::io::Error> for GoofError {
    fn from(error: std::io::Error) -> Self {
        Self::new("io_error", error.to_string()).with_cause(Cause::io(error.kind()))
    }
}

impl From<serde_json::Error> for GoofError {
    fn from(error: serde_json::Error) -> Self {
        Self::new("invalid_json", error.to_string())
    }
}

impl From<crate::storage::StorageError> for GoofError {
    fn from(error: crate::storage::StorageError) -> Self {
        Self::new("storage_error", error.to_string())
    }
}

impl From<crate::sidecar::SidecarError> for GoofError {
    fn from(error: crate::sidecar::SidecarError) -> Self {
        match error {
            crate::sidecar::SidecarError::ScriptMissing(path) => Self::new(
                "sidecar_unavailable",
                format!("sidecar script not found: {path}"),
            ),
            crate::sidecar::SidecarError::Timeout(id) => {
                Self::new("sidecar_timeout", format!("sidecar request {id} timed out")).retryable()
            }
            other => Self::new("sidecar_failed", other.to_string()),
        }
    }
}

impl From<zip::result::ZipError> for GoofError {
    fn from(error: zip::result::ZipError) -> Self {
        Self::new("invalid_package", error.to_string())
    }
}
