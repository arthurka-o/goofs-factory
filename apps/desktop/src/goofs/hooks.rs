//! Host hooks the goof layer calls out to: the Rust test host and the confined
//! panel script validator.

use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::error::{GoofError, GoofResult};
use super::panel::bindings::resolve_event;
use crate::runner::{GoofRunner, LogicBundle, RunnerConfig, ScenarioRunner};

/// One confined candidate run, using the same source that supplied the scenario IDs.
pub struct ScenarioRunRequest<'a> {
    pub candidate_id: &'a str,
    pub goof_id: &'a str,
    pub logic_bundle: Option<&'a std::path::Path>,
    pub source: Option<&'a str>,
    pub controls: &'a Value,
    pub panel: Option<&'a goofs_protocol::PanelManifest>,
    pub verify_buttons: bool,
    pub permissions: &'a [goofs_protocol::PermissionGrant],
    pub scenarios: &'a [goofs_protocol::GoofScenario],
    pub initial_state: &'a Value,
    pub seed: u64,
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
    #[serde(skip)]
    pub(crate) traces: Vec<crate::runner::ScenarioReport>,
    pub preview_states: Vec<PreviewState>,
    pub omitted_steps: usize,
}

// Keep only the nine rendered snapshots, even when a large scenario repeatedly changes state.
impl ScenarioRunReport {
    fn link(&mut self, step: FrameStep, state: Value, controls: Value) {
        if let Some(frame) = self
            .preview_states
            .iter_mut()
            .find(|frame| frame.state == state && frame.controls == controls)
        {
            frame.steps.push(step);
        } else if self.preview_states.len() < 9 {
            self.preview_states.push(PreviewState {
                label: format!("{}:step{}", step.scenario, step.step),
                source: "fork".to_string(),
                state,
                controls,
                steps: vec![step],
            });
        } else {
            self.omitted_steps += 1;
        }
    }
}

/// Several steps can return to the same rendered state, including the initial one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameStep {
    pub scenario: String,
    pub step: usize,
    pub at_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_wakeup: Option<i64>,
    pub input: String,
    pub trigger_off: bool,
    pub calls: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelReading {
    pub node: String,
    pub path: String,
    pub resolved: bool,
    // Text overlap is a review hint, not proof that the value is rendered correctly.
    pub viewer_match: Option<bool>,
}

/// One representative state shown in the preview.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PreviewState {
    pub label: String,
    /// "initial", "scenario" or "fork".
    pub source: String,
    pub state: Value,
    pub controls: Value,
    pub steps: Vec<FrameStep>,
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
    pub panel: Option<goofs_protocol::PanelManifest>,
    pub omitted_steps: usize,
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
    #[serde(default)]
    pub widget_overlap: bool,
}

/// What the preview captured for one state.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewStateReport {
    pub label: String,
    #[serde(default)]
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screenshot: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overlay: Option<PreviewOverlayEvidence>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<FrameStep>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub panel: Vec<PanelReading>,
    pub console: Vec<String>,
    pub errors: Vec<String>,
}

/// Result of a preview capture.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PreviewCapture {
    pub ok: bool,
    pub states: Vec<PreviewStateReport>,
    #[serde(default, rename = "omittedSteps")]
    pub omitted_steps: usize,
}

/// The Rust test host: scenarios and preview capture.
pub trait GoofTestHost: Send + Sync {
    /// Runs the scenarios with simulated bindings, clock, randomness and effects.
    fn run_scenarios(&self, request: &ScenarioRunRequest<'_>) -> GoofResult<ScenarioRunReport>;
    /// Renders the preview and captures screenshots and console output.
    fn capture_preview(&self, request: &PreviewCaptureRequest) -> GoofResult<PreviewCapture>;
}

#[derive(Debug, Default)]
pub struct RunnerTestHost;

impl GoofTestHost for RunnerTestHost {
    fn run_scenarios(&self, request: &ScenarioRunRequest<'_>) -> GoofResult<ScenarioRunReport> {
        let bundle_path = request.logic_bundle.ok_or_else(|| {
            GoofError::new("missing_bundle", "the scenario run has no logic bundle")
        })?;
        let mut run = ScenarioRunReport::default();
        run.preview_states.push(PreviewState {
            label: "initial".into(),
            source: "initial".into(),
            state: request.initial_state.clone(),
            controls: crate::instances::controls_map(request.controls),
            steps: Vec::new(),
        });
        if let Some(source) = request.source {
            let bundle = LogicBundle::new(
                request.goof_id,
                request.candidate_id,
                std::fs::read_to_string(bundle_path)?,
            );
            let config = RunnerConfig::for_test(
                request.candidate_id,
                request.goof_id,
                request.candidate_id,
                request.seed,
            );
            let grants =
                crate::instances::grants_for_digest(request.candidate_id, request.permissions)?;
            let runner = ScenarioRunner::new(config, request.controls).with_grants(grants);
            let scenarios = crate::runner::sim::parse_scenarios(source)
                .map_err(|error| GoofError::new(error.tag, error.message))?;
            for case in scenarios {
                let report = runner.run_traced(
                    &bundle,
                    &case,
                    |runner, event| {
                        if request.verify_buttons {
                            resolve_event(request.panel, request.controls, || runner.state(), event)
                        } else {
                            Ok(event)
                        }
                    },
                    |index, step, state, host| {
                        if state.is_null() {
                            run.omitted_steps += 1;
                            return;
                        }
                        let link = FrameStep {
                            scenario: case.id.clone(),
                            step: index + 1,
                            at_ms: step.at_ms,
                            last_wakeup: step.last_wakeup,
                            input: step.input.clone(),
                            trigger_off: step.trigger_off,
                            calls: step.calls.len(),
                        };
                        run.link(link, state, host.controls());
                    },
                );
                run.results.push(ScenarioResult {
                    id: report.scenario_id.clone(),
                    status: if report.ok { "passed" } else { "failed" }.to_string(),
                    message: (!report.failures.is_empty()).then(|| report.failures.join("; ")),
                });
                run.traces.push(report);
            }
        }
        if run.results.is_empty() {
            for scenario in request.scenarios {
                run.results.push(ScenarioResult {
                    id: scenario.id.clone(),
                    status: "skipped".to_string(),
                    message: Some("no scenario source was found".to_string()),
                });
            }
        }
        Ok(run)
    }

    fn capture_preview(&self, request: &PreviewCaptureRequest) -> GoofResult<PreviewCapture> {
        super::preview::capture(request)
    }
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
