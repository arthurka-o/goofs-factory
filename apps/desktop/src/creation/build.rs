//! The scoped build session: tool allow-list, verifier and verifier feedback.

use serde::{Deserialize, Serialize};

use crate::contract::fingerprint_bytes;
use crate::goofs::candidate::{CandidateReport, StageOptions};
use crate::goofs::error::{GoofError, GoofResult};
use crate::goofs::fsutil;
use crate::goofs::hooks::PreviewCapture;
use crate::goofs::jobs::EMPTY_VIEW;
use crate::goofs::manifest::AuthoringManifest;
use crate::goofs::panel;
use crate::goofs::service::GoofService;

use super::contract::Contract;

/// The acceptance test file name frozen after approval.
pub const ACCEPTANCE_TEST_FILE: &str = "logic.test.ts";
/// The model-step budget of one build session.
pub const BUILD_MAX_STEPS: u32 = 40;
/// The total output-token budget of one build session.
pub const BUILD_MAX_OUTPUT_TOKENS: u64 = 96_000;

pub const VIEW_SDK: &str = include_str!("../../../../packages/harness/prompts/view-sdk.md");

/// The staged workspace and the binary use the same release's authoring surface.
pub fn system_prompt(revision: bool, view_sdk: &str, styling_only: bool) -> String {
    let policy = include_str!("../../../../packages/harness/prompts/creation/build.md");
    let reference = if styling_only {
        format!(
            "Only the approved viewer styling is editable. Preserve the existing component inputs, logic, panel, manifest, permissions and frozen scenarios.\n\n{}",
            crate::model_broker::VIEW_GUIDE
        )
    } else {
        crate::model_broker::authoring_reference(!view_sdk.is_empty())
    };
    let mut prompt = format!("You are the Goofs Factory goof builder.\n\n{policy}\n\n{reference}");
    prompt.push_str(view_sdk);
    if revision {
        prompt.push_str(
            "\n\n# Revision rules\n\nYou are revising an existing goof. The workspace starts from its current source. Keep unchanged behaviour and unrelated files working. You may change logic.test.ts only for changed or new contract item ids; scenario objects for unchanged ids must stay verbatim, and removed ids must leave the test file. Every active contract item needs its scenario to pass.",
        );
    }
    prompt
}

fn overlay_brief(contract: &Contract) -> String {
    if let Some(change) = &contract.visual_change {
        let scope = if change.redesign {
            "Redesign the composition. Read the current view, identify the main viewer cue and rebuild its shape, hierarchy and supporting details around the approved motif. Make the difference obvious at stream scale across relevant states; a palette swap alone is insufficient."
        } else {
            "Apply the precise requested edit and retain the surrounding composition."
        };
        return format!(
            "Approved art direction: {}\n{scope} Preserve transparency, participation instructions, timing, privacy and every existing interaction unless explicitly changed below. For styling alone edit the viewer presentation only.",
            change.direction
        );
    }
    match contract.viewer_overlay {
        Some(false) => {
            format!("No viewer graphics. Put controls and status in the streamer panel only. Keep the entire view module exactly:\n{EMPTY_VIEW}")
        }
        Some(true) => {
            "Render only the approved viewer graphics on a transparent background. Keep unused pixels transparent.".to_string()
        }
        None => {
            "Preserve the existing viewer presentation unless the approved changes specify otherwise.".to_string()
        }
    }
}

/// The build user prompt: the contract, the goof id and the frozen acceptance source.
pub fn user_prompt(contract: &Contract, goof_id: &str, acceptance_source: &str) -> String {
    let items = contract
        .active_items()
        .into_iter()
        .map(|item| {
            serde_json::json!({
                "id": item.id,
                "text": item.text,
                "outward": item.outward,
            })
        })
        .collect::<Vec<_>>();
    let name = contract.name.as_deref().unwrap_or(goof_id);
    format!(
        "Implement the goof \"{goof_id}\" in the workspace. Keep the goof name \"{name}\" in goof.json and panel.tsx.\n\nViewer overlay: {}\n\nApproved contract items:\n{}\n\nFrozen logic.test.ts (read-only; every scenario must pass):\n\n{acceptance_source}\n\nWhen the source is ready, call finish with a short summary and caveats.",
        overlay_brief(contract),
        serde_json::to_string_pretty(&items).unwrap_or_default()
    )
}

/// The build user prompt of a target-goof revision.
pub fn revision_user_prompt(
    contract: &Contract,
    base_contract: &Contract,
    goof_id: &str,
    acceptance_source: &str,
) -> String {
    let plan = super::acceptance::revision_plan(base_contract, contract);
    let items = contract
        .active_items()
        .into_iter()
        .map(|item| {
            let kind = if plan.added_ids.contains(&item.id) {
                "new"
            } else if plan.changed_ids.contains(&item.id) {
                "changed"
            } else {
                "unchanged"
            };
            serde_json::json!({
                "id": item.id,
                "text": item.text,
                "outward": item.outward,
                "change": kind,
            })
        })
        .collect::<Vec<_>>();
    let name = contract.name.as_deref().unwrap_or(goof_id);
    format!(
        "Revise the goof \"{goof_id}\" in the workspace. Keep the goof name \"{name}\" in goof.json and panel.tsx.\n\nViewer overlay: {} The workspace starts from the current accepted goof.\n\nApproved contract items:\n{}\n\nChanged or new scenario ids (editable): {}\nUnchanged scenario ids (keep their scenario objects verbatim): {}\nRemoved scenario ids: {}\n\nlogic.test.ts (every active scenario must pass):\n\n{acceptance_source}\n\nWhen the source is ready, call finish with a short summary and caveats.",
        overlay_brief(contract),
        serde_json::to_string_pretty(&items).unwrap_or_default(),
        serde_json::to_string(
            &plan
                .changed_ids
                .iter()
                .chain(plan.added_ids.iter())
                .collect::<Vec<_>>()
        )
        .unwrap_or_default(),
        serde_json::to_string(&plan.unchanged_ids).unwrap_or_default(),
        serde_json::to_string(&plan.removed_ids).unwrap_or_default()
    )
}

/// The deterministic verification result of one build attempt.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyReport {
    pub ok: bool,
    pub signature: String,
    pub digest_matches: bool,
    pub checks_ok: bool,
    pub tests_ok: bool,
    pub missing: Vec<String>,
    pub failures: Vec<String>,
}

impl VerifyReport {
    /// The structured failure message appended to the build session.
    pub fn feedback(&self) -> String {
        let mut out = String::from(
            "The deterministic verifier did not accept the candidate. Fix these failures and call finish again:\n",
        );
        for failure in &self.failures {
            out.push_str("- ");
            out.push_str(failure);
            out.push('\n');
        }
        out.push_str(&format!("Failure signature: {}\n", self.signature));
        out
    }
}

/// Reads the frozen acceptance source of a candidate.
pub fn read_acceptance(candidate_source: &std::path::Path) -> GoofResult<String> {
    let path = candidate_source.join(ACCEPTANCE_TEST_FILE);
    let bytes = fsutil::read_bounded(&path, fsutil::MAX_FILE_BYTES).map_err(|error| {
        GoofError::new(
            "acceptance_missing",
            format!("the candidate has no readable {ACCEPTANCE_TEST_FILE}: {error}"),
        )
    })?;
    String::from_utf8(bytes).map_err(|_| {
        GoofError::new(
            "acceptance_invalid",
            format!("{ACCEPTANCE_TEST_FILE} is not valid UTF-8"),
        )
    })
}

fn review_overlay(
    preview: Option<&PreviewCapture>,
    viewer_overlay: bool,
    source: &std::path::Path,
) -> GoofResult<Option<&'static str>> {
    let capture = preview
        .filter(|capture| !capture.states.is_empty())
        .ok_or_else(crate::goofs::preview::unavailable)?;
    if !capture.ok {
        return Ok(Some(
            "The overlay failed to render. Fix the browser preview errors.",
        ));
    }
    for state in &capture.states {
        let frame = state
            .overlay
            .as_ref()
            .filter(|frame| frame.total_pixels > 0)
            .ok_or_else(|| {
                GoofError::new(
                    "preview_unavailable",
                    "The browser could not measure overlay transparency.",
                )
            })?;
        if !viewer_overlay && frame.visible_pixels > 0 {
            return Ok(Some(
                "No viewer graphics were approved. Return null from the view in every state and keep status in the streamer panel.",
            ));
        }
        if frame.debug_ui {
            return Ok(Some(
                "Move debug output and operator status off the broadcast into the streamer panel.",
            ));
        }
        if frame.opaque_pixels == frame.total_pixels {
            return Ok(Some(
                "The overlay hides the entire broadcast. Remove the opaque page background and leave room for live video.",
            ));
        }
    }
    if !viewer_overlay {
        let manifest = AuthoringManifest::read(source)?;
        if !manifest.scenes.is_empty()
            || manifest.permissions.iter().any(|grant| {
                grant.action == goofs_protocol::PermissionAction::SceneDraw
                    && grant.effect != goofs_protocol::Effect::Deny
            })
        {
            return Ok(Some(
                "No viewer graphics were approved. Remove the scene and its drawing permission.",
            ));
        }
        // A conditional view could draw only in states the browser never sampled.
        let path = fsutil::resolve_confined(source, &manifest.files().view)?;
        let view = fsutil::read_bounded(&path, fsutil::MAX_FILE_BYTES)?;
        let compact = |byte: &u8| !byte.is_ascii_whitespace();
        if !view
            .into_iter()
            .filter(compact)
            .eq(EMPTY_VIEW.bytes().filter(compact))
        {
            return Ok(Some(
                "Use only the supplied empty view module. Conditional views can draw in untested states.",
            ));
        }
    }
    Ok(None)
}

pub(super) struct VisualBaseline {
    digest: String,
    preview: PreviewCapture,
}

pub(super) fn visual_baseline(goofs: &GoofService, goof_id: &str) -> GoofResult<VisualBaseline> {
    let report = goofs.validate_with_seed(goof_id, 1)?.report;
    if report.preview_status == "unavailable" && report.checks.view_bundle.is_some() {
        return Err(crate::goofs::preview::unavailable());
    }
    let failed = || {
        GoofError::new(
            "visual_baseline_failed",
            "Couldn’t preview the current overlay",
        )
        .with_cause(crate::goofs::error::Cause::VerificationFailed)
        .retryable()
    };
    let bundle = report.checks.view_bundle.ok_or_else(failed)?;
    let preview = report.preview.ok_or_else(failed)?;
    if !preview.ok
        || preview.states.is_empty()
        || preview.states.iter().any(|state| {
            state.screenshot.is_none() || state.overlay.as_ref().is_none_or(|o| o.total_pixels == 0)
        })
    {
        return Err(failed());
    }
    Ok(VisualBaseline {
        digest: bundle.digest,
        preview,
    })
}

fn review_change(
    base: &VisualBaseline,
    next: &CandidateReport,
    redesign: bool,
) -> Option<&'static str> {
    let (Some(bundle), Some(preview)) = (&next.checks.view_bundle, &next.preview) else {
        return Some("The new overlay has no rendered preview to compare.");
    };
    if base.digest == bundle.digest {
        return Some(
            "The compiled view is unchanged. Implement the approved direction in the viewer component.",
        );
    }
    let states = &preview.states;
    let mut visible = false;
    let mut changed = false;
    let mut measured = false;
    let mut reshaped = false;
    for old in &base.preview.states {
        let Some(new) = states
            .iter()
            .find(|state| state.label == old.label && state.source == old.source)
        else {
            return Some(
                "A preview state is missing. Preserve the existing visibility conditions.",
            );
        };
        let (Some(before), Some(after)) = (&old.overlay, &new.overlay) else {
            return Some("The overlay previews have no visibility measurements to compare.");
        };
        if before.visible_pixels == 0 {
            if after.visible_pixels > 0 {
                return Some(
                    "A hidden state now draws graphics. Preserve the existing visibility conditions.",
                );
            }
            continue;
        }
        visible = true;
        if after.visible_pixels == 0 {
            return Some(
                "A previously visible preview became empty. Restore its content and visibility conditions.",
            );
        }
        if old.screenshot != new.screenshot {
            changed = true;
            if redesign
                && let Some((different, total)) = crate::goofs::preview::changed_edges(old, new)
            {
                measured = true;
                // Ignore small accent edits when the brief calls for a new composition.
                reshaped |= different * 10 >= total && different > 0;
            }
        }
    }
    if redesign && visible && !changed {
        return Some(
            "The visible previews still look identical. Apply the approved direction to the rendered states.",
        );
    }
    if measured && !reshaped {
        return Some(
            "The preview retains nearly all original edges. Recompose the focal graphic, type scale and spacing around the approved motif; preserve behaviour.",
        );
    }
    None
}

/// Verifies one candidate against the frozen acceptance and the contract items.
pub fn verify_candidate(
    goofs: &GoofService,
    candidate_id: &str,
    contract: &Contract,
) -> GoofResult<VerifyReport> {
    verify_candidate_for(goofs, candidate_id, contract, None, None)
}

/// Verifies a candidate, guarding unchanged scenarios when revising a target goof.
pub(super) fn verify_candidate_for(
    goofs: &GoofService,
    candidate_id: &str,
    contract: &Contract,
    base_contract: Option<&Contract>,
    visual_base: Option<&VisualBaseline>,
) -> GoofResult<VerifyReport> {
    let candidate = goofs.candidate(candidate_id)?;
    let source = read_acceptance(&candidate.source)?;
    let mut failures = Vec::new();
    let digest_matches = match base_contract {
        None => {
            let matches = super::acceptance::matches_frozen(contract, &source);
            if !matches {
                failures.push(format!(
                    "{ACCEPTANCE_TEST_FILE} no longer matches the frozen acceptance digest"
                ));
            }
            matches
        }
        Some(base) => {
            let mut source_ok = true;
            if let Err(error) = super::acceptance::validate_detailed(contract, &source) {
                failures.push(format!("acceptance: {}", error.message));
                source_ok = false;
            }
            let plan = super::acceptance::revision_plan(base, contract);
            let base_source = base.acceptance_source.as_deref().ok_or_else(|| {
                GoofError::new(
                    "invalid_acceptance",
                    "the base contract has no frozen acceptance source",
                )
            })?;
            match super::acceptance::unchanged_scenario_changes(
                base_source,
                &source,
                &plan.unchanged_ids,
            ) {
                Ok(changes) => {
                    for change in changes {
                        failures.push(change);
                        source_ok = false;
                    }
                }
                Err(error) => {
                    failures.push(format!("acceptance: {}", error.message));
                    source_ok = false;
                }
            }
            source_ok
        }
    };
    let mut checks_ok = false;
    let mut tests_ok = false;
    let mut missing = Vec::new();
    if digest_matches {
        let checked = goofs.run_candidate_checks(
            candidate_id,
            StageOptions {
                approved_test: Some((
                    ACCEPTANCE_TEST_FILE.to_string(),
                    super::acceptance::digest(&source),
                )),
                seed: 1,
                ..StageOptions::default()
            },
        )?;
        let report = &checked.report;

        let controls = report
            .controls_contract
            .as_ref()
            .unwrap_or(&serde_json::Value::Null);
        let parity = AuthoringManifest::read(&checked.source)
            .and_then(|manifest| {
                crate::instances::grants_for_digest(&report.tree_sha256, &manifest.permissions)
            })
            .and_then(|grants| {
                super::acceptance::validate_live_inputs(&source, Some((controls, &grants)))
            });
        if let Err(error) = &parity {
            failures.push(format!("runtime parity: {}", error.message));
        }
        if let Some(manifest) = &report.checks.panel {
            let declared = crate::instances::controls_map(controls);
            for action in panel::validate_panel_tree(&manifest.tree)?.actions {
                let id = panel::control_id(&action);
                if declared.get(id).is_none() {
                    failures.push(format!(
                        "runtime parity: panel {action} needs control {id} in controls.ts. Declare it and handle event.id {id} or remove the action."
                    ));
                }
            }
        }
        let validate_ok = report
            .checks
            .validate
            .as_ref()
            .is_some_and(|outcome| outcome.ok);
        let typecheck_ok = report
            .checks
            .typecheck
            .as_ref()
            .is_some_and(|outcome| outcome.ok);
        let lint_ok = report
            .checks
            .lint
            .as_ref()
            .is_some_and(|outcome| outcome.ok);
        checks_ok = report.checks.sidecar == "ok"
            && report.checks.errors.is_empty()
            && validate_ok
            && typecheck_ok
            && lint_ok
            && report.checks.logic_bundle.is_some()
            && report.surface_check.as_ref().is_some_and(|check| check.ok);
        if !checks_ok {
            for error in &report.checks.errors {
                failures.push(format!("check: {error}"));
            }
            for diagnostic in &report.diagnostics {
                if diagnostic.severity == "error" {
                    failures.push(format!("{}: {}", diagnostic.code, diagnostic.message));
                }
            }
            if failures.is_empty() {
                failures.push("the candidate checks did not pass".to_string());
            }
        }
        for item in contract.active_items() {
            let scenario = report
                .scenarios
                .iter()
                .find(|scenario| scenario.id == item.id);
            if scenario.is_none() {
                missing.push(item.id.clone());
                failures.push(format!("contract item {} has no scenario", item.id));
            }
            let result = report.tests.iter().find(|test| test.id == item.id);
            match result {
                Some(test) if test.status == "passed" => {}
                Some(test) => {
                    failures.push(format!(
                        "scenario {} {}: {}",
                        item.id,
                        test.status,
                        test.message.as_deref().unwrap_or("")
                    ));
                }
                None => {
                    if !missing.contains(&item.id) {
                        missing.push(item.id.clone());
                    }
                    failures.push(format!("scenario {} did not run", item.id));
                }
            }
        }
        for test in report.tests.iter().filter(|test| test.status == "failed") {
            if !contract
                .active_items()
                .into_iter()
                .any(|item| item.id == test.id)
            {
                failures.push(format!(
                    "extra scenario {} failed: {}",
                    test.id,
                    test.message.as_deref().unwrap_or("")
                ));
            }
        }
        tests_ok = parity.is_ok()
            && report.test_host == "ok"
            && missing.is_empty()
            && report.tests.iter().all(|test| test.status == "passed");
        if !tests_ok && failures.is_empty() {
            failures.push("the scenario tests did not pass".to_string());
        }
        if checks_ok && tests_ok {
            let preview = report.preview.as_ref();
            // Legacy contracts may already have graphics, but still need transparency and debug checks.
            let review = review_overlay(
                preview,
                contract.viewer_overlay != Some(false),
                &checked.source,
            )
            .map(|failure| {
                failure.or_else(|| {
                    review_change(
                        visual_base?,
                        report,
                        contract.visual_change.as_ref()?.redesign,
                    )
                })
            });
            let mut frames = preview
                .into_iter()
                .flat_map(|capture| &capture.states)
                .filter_map(|state| state.overlay.as_ref());
            crate::diagnostics::record(
                "overlay.review",
                serde_json::json!({
                    "candidateId": candidate_id,
                    "viewerOverlay": contract.viewer_overlay,
                    "ok": matches!(review, Ok(None)),
                    "count": frames.clone().count(),
                    "visiblePixels": frames.clone().map(|frame| frame.visible_pixels).max(),
                    "opaquePixels": frames.clone().map(|frame| frame.opaque_pixels).max(),
                    "totalPixels": frames.clone().map(|frame| frame.total_pixels).max(),
                    "debugUi": frames.any(|frame| frame.debug_ui),
                }),
            );
            if let Some(failure) = review? {
                checks_ok = false;
                failures.push(format!("overlay: {failure}"));
            }
        }
    }
    let signature = fingerprint_bytes(failures.join("\n").as_bytes());
    let ok = digest_matches && checks_ok && tests_ok && failures.is_empty();
    Ok(VerifyReport {
        ok,
        signature,
        digest_matches,
        checks_ok,
        tests_ok,
        missing,
        failures,
    })
}
