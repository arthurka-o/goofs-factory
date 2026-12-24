//! Host hooks the goof layer calls out to: the Rust test host and the confined
//! panel script validator.

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::error::GoofResult;

/// One approved scenario handed to the test host.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioSpec {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
}

/// Runs the approved scenarios of a staged candidate through the Rust runner and test host.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScenarioRunRequest {
    pub candidate_id: String,
    pub goof_id: String,
    pub dir: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logic_bundle: Option<PathBuf>,
    pub scenarios: Vec<ScenarioSpec>,
    pub state_schema: Value,
    pub initial_state: Value,
    pub controls: Value,
    pub seed: u64,
    /// Simulated bindings only: a capability-free run never reaches a live integration.
    pub capability_free: bool,
}

/// Outcome of one scenario.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScenarioResult {
    pub id: String,
    /// "passed", "failed" or "skipped".
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Report of a scenario run.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScenarioRunReport {
    pub results: Vec<ScenarioResult>,
    /// Checkpoints the host kept; preview states can be forked from them.
    pub checkpoints: Vec<String>,
}

/// Forks representative preview states from scenario checkpoints.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewForkRequest {
    pub candidate_id: String,
    pub goof_id: String,
    pub dir: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logic_bundle: Option<PathBuf>,
    pub checkpoints: Vec<String>,
    pub state_schema: Value,
    pub initial_state: Value,
    pub seed: u64,
}

/// One representative state shown in the preview.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreviewState {
    #[serde(skip)]
    pub visual: Option<crate::runner::sim::VisualCue>,
    pub label: String,
    /// "initial", "scenario" or "fork".
    pub source: String,
    pub state: Value,
}

/// Captures the browser preview of a view bundle over the representative states.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCaptureRequest {
    pub candidate_id: String,
    pub goof_id: String,
    pub dir: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_bundle: Option<PathBuf>,
    pub states: Vec<PreviewState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub panel: Option<Value>,
}

/// Alpha evidence measured from the transparent overlay screenshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewOverlayEvidence {
    /// Pixels with a non-zero alpha; zero means the overlay rendered blank.
    pub visible_pixels: u64,
    /// Pixels at fully opaque alpha.
    pub opaque_pixels: u64,
    pub total_pixels: u64,
    /// The rendered DOM carries an obvious developer or debug surface.
    pub debug_ui: bool,
}

/// What the preview captured for one state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewStateReport {
    #[serde(skip)]
    pub visual_review: Option<Result<(), String>>,
    pub label: String,
    #[serde(default)]
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screenshot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay: Option<PreviewOverlayEvidence>,
    pub console: Vec<String>,
    pub errors: Vec<String>,
}

/// Result of a preview capture.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PreviewCapture {
    pub ok: bool,
    pub states: Vec<PreviewStateReport>,
}

/// The Rust test host: scenarios, checkpoint forks and preview capture.
pub trait GoofTestHost: Send + Sync {
    /// Runs the scenarios with simulated bindings, clock, randomness and effects.
    fn run_scenarios(&self, request: &ScenarioRunRequest) -> GoofResult<ScenarioRunReport>;
    /// Forks sandboxed branches of checkpoints into representative states.
    fn fork_preview_states(&self, request: &PreviewForkRequest) -> GoofResult<Vec<PreviewState>>;
    /// Renders the preview and captures screenshots and console output.
    fn capture_preview(&self, request: &PreviewCaptureRequest) -> GoofResult<PreviewCapture>;
}

/// Validates the optional confined script of a Rune UI panel plugin.
pub trait PanelScriptValidator: Send + Sync {
    /// Checks one script against the typed panel component contract.
    fn validate(&self, source: &str) -> GoofResult<()>;
}
/// The host implementations the goof layer calls out to.
#[derive(Clone, Default)]
pub struct Hooks {
    pub test_host: Option<Arc<dyn GoofTestHost>>,
    pub panel_script_validator: Option<Arc<dyn PanelScriptValidator>>,
}
