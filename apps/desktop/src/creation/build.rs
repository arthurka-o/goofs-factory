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

fn local_reference(contract: &Contract) -> Option<Reference> {
    use super::example::{Effect, Input};

    if contract.visual_change.is_some() {
        return None;
    }
    let display = contract.viewer_overlay?;
    let mut matched = false;
    for item in contract.active_items() {
        if item.outward {
            return None;
        }
        let Some(example) = &item.example else {
            continue;
        };
        match (display, &example.input, &example.effect) {
            (false, Input::Button(_), Effect::Panel)
            | (
                true,
                Input::Button(_)
                | Input::Chat(_)
                | Input::Command(_)
                | Input::Clock(_)
                | Input::Start,
                Effect::Overlay,
            ) => matched = true,
            _ => return None,
        }
    }
    if !matched {
        return None;
    }
    let scenarios =
        crate::runner::sim::parse_scenarios(contract.acceptance_source.as_deref()?).ok()?;
    let mut control = false;
    for event in scenarios
        .iter()
        .flat_map(|case| &case.steps)
        .filter_map(|step| step.event.as_ref())
    {
        match event["type"].as_str() {
            Some("control") => control = true,
            Some("chat") if display => {}
            _ => return None,
        }
    }
    if display {
        Some(Reference::LocalDisplay)
    } else {
        control.then_some(Reference::PrivateControls)
    }
}

// A mixed revision can keep the exact grants of unannotated legacy rules.
fn check_scoped_access(
    contract: &Contract,
    inherited: &[goofs_protocol::PermissionGrant],
    manifest: &AuthoringManifest,
    scenarios: &[crate::runner::Scenario],
) -> GoofResult<()> {
    let items = contract.active_items();
    if !items.iter().any(|i| i.example.is_some()) {
        return Ok(());
    }
    let partial = items.iter().any(|i| i.outward && i.example.is_none());
    let mut allowed = std::collections::BTreeSet::new();
    for example in items.iter().filter_map(|i| i.example.as_ref()) {
        if let Some(binding) = example.effect.binding() {
            allowed.insert(binding);
        }
    }
    if contract.viewer_overlay == Some(true) {
        allowed.insert("scene.draw");
    }
    if contract.fixed_audio().is_none() {
        for event in scenarios
            .iter()
            .flat_map(|s| &s.steps)
            .filter_map(|s| s.event.as_ref())
        {
            match (event["type"].as_str(), event["name"].as_str()) {
                (Some("custom"), Some(name)) if name.starts_with("twitch.") => {
                    allowed.insert("twitch.events.read");
                }
                (Some("custom"), Some(name)) if name.starts_with("obs.") => {
                    allowed.insert("obs.state.read");
                }
                (Some("chat"), _) => {
                    allowed.insert("twitch.chat.read");
                }
                _ => {}
            }
        }
    }
    for grant in &manifest.permissions {
        if grant.effect == goofs_protocol::Effect::Deny {
            continue;
        }
        let action = serde_json::to_value(grant.action)?;
        let Some(binding) = goofs_protocol::HOST_BINDINGS
            .iter()
            .find(|b| b.action == action && b.outward)
        else {
            continue;
        };
        if partial && inherited.contains(grant) {
            continue;
        }
        if !allowed.contains(binding.action) {
            let needed = if allowed.is_empty() {
                "no external permissions".to_owned()
            } else {
                allowed.into_iter().collect::<Vec<_>>().join(", ")
            };
            return Err(GoofError::new(
                "unrequested_access",
                format!(
                    "Remove {} from goof.json. The approved plan allows {needed}.",
                    binding.action
                ),
            ));
        }
    }
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Reference {
    Viewer,
    Core,
    PrivateControls,
    Speech,
    Recording,
    LocalDisplay,
    Styling,
}

fn speech_only(contract: &Contract) -> bool {
    contract.viewer_overlay == Some(false)
        && contract.visual_change.is_none()
        && contract.active_items().iter().all(|item| {
            item.example.as_ref().is_some_and(|ex| {
                ex.input.is_discrete()
                    && matches!(&ex.effect, super::example::Effect::Speech(line) if !line.is_empty())
            })
        })
}

impl Reference {
    pub(super) fn select(contract: &Contract, base: Option<&Contract>, styling_only: bool) -> Self {
        if styling_only {
            return Self::Styling;
        }
        if let Some((_, example)) = contract.fixed_audio() {
            return match example.effect {
                super::example::Effect::Clip => Self::Recording,
                _ => Self::Speech,
            };
        }
        if speech_only(contract) && base.is_none_or(speech_only) {
            return Self::Speech;
        }
        if let Some(reference) = local_reference(contract)
            && base.is_none_or(|b| {
                reference == Self::PrivateControls && local_reference(b) == Some(reference)
            })
        {
            return reference;
        }
        if contract.viewer_overlay == Some(false) {
            Self::Core
        } else {
            Self::Viewer
        }
    }

    pub(super) fn view_sdk(self) -> &'static str {
        match self {
            Self::Viewer | Self::Styling | Self::LocalDisplay => VIEW_SDK,
            _ => "",
        }
    }

    fn focused(self, guide: &str, sdk: &str) -> String {
        let local = include_str!("../../../../packages/harness/prompts/creation/local.md");
        let view = if self == Self::LocalDisplay {
            crate::model_broker::VIEW_GUIDE
        } else {
            ""
        };
        format!(
            "{guide}\n{local}\n{sdk}\n{}\n{view}",
            crate::model_broker::PANEL_GUIDE
        )
    }

    pub(super) fn prompt(self, editable_scenarios: bool) -> String {
        let policy = include_str!("../../../../packages/harness/prompts/creation/build.md");
        let body = match self {
            Self::PrivateControls => self.focused(
                include_str!("../../../../packages/harness/prompts/creation/private.md"),
                include_str!("../../../../packages/harness/prompts/private-sdk.md"),
            ),
            Self::Speech => self.focused(
                include_str!("../../../../packages/harness/prompts/creation/speech.md"),
                include_str!("../../../../packages/harness/prompts/speech-sdk.md"),
            ),
            Self::Recording => self.focused(
                include_str!("../../../../packages/harness/prompts/creation/recording.md"),
                include_str!("../../../../packages/harness/prompts/recording-sdk.md"),
            ),
            Self::LocalDisplay => self.focused(
                include_str!("../../../../packages/harness/prompts/creation/display.md"),
                include_str!("../../../../packages/harness/prompts/display-sdk.md"),
            ),
            Self::Styling => format!(
                "{policy}\n\nOnly the approved viewer styling is editable. Preserve the existing component inputs, logic, panel, manifest, permissions and frozen scenarios.\n\n{}",
                crate::model_broker::VIEW_GUIDE
            ),
            Self::Core | Self::Viewer => format!(
                "{policy}\n\n{}",
                crate::model_broker::authoring_reference(matches!(self, Self::Viewer))
            ),
        };
        let mut prompt = format!(
            "You are the Goofs Factory goof builder.\n\n{body}{}",
            self.view_sdk()
        );
        if editable_scenarios {
            prompt.push_str(
            "\n\n# Revision rules\n\nYou are revising an existing goof. The workspace starts from its current source. Keep unchanged behaviour and unrelated files working. You may change logic.test.ts only for changed or new contract item ids; scenario objects for unchanged ids must stay verbatim, and removed ids must leave the test file. Every active contract item needs its scenario to pass.",
        );
        }
        prompt
    }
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
            "Render only the approved viewer graphics on a transparent background. Keep unused pixels transparent. Match requested colors literally in CSS; the accent token is blue and warn is gold. For a big standalone word or digit use a centered native element around 20% of the screen height. For information widgets lead with the main value, readable at half size.".to_string()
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
                "example": item.example,
            })
        })
        .collect::<Vec<_>>();
    let name = contract.name.as_deref().unwrap_or(goof_id);
    format!(
        "Implement the goof \"{goof_id}\" in the workspace. Keep the goof name \"{name}\" in goof.json and panel.tsx.\n\nViewer overlay: {}\n\nApproved contract items:\n{}\n\nFrozen logic.test.ts (complete and read-only; use this copy directly, then read only the other files you need):\n\n{acceptance_source}\n\nWhen the source is ready, call finish with a short summary and caveats.",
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
    if contract.fixed_speech().is_some() {
        return format!(
            "Revise the installed goof in place. Replace the old trigger and preserve unrelated files.\n\n{}",
            user_prompt(contract, goof_id, acceptance_source)
        );
    }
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
                "example": item.example,
                "change": kind,
            })
        })
        .collect::<Vec<_>>();
    let name = contract.name.as_deref().unwrap_or(goof_id);
    format!(
        "Revise the goof \"{goof_id}\" in the workspace. Keep the goof name \"{name}\" in goof.json and panel.tsx.\n\nViewer overlay: {} The workspace starts from the current accepted goof.\n\nApproved contract items:\n{}\n\nChanged or new scenario ids (editable): {}\nUnchanged scenario ids (keep their scenario objects verbatim): {}\nRemoved scenario ids: {}\n\nCurrent logic.test.ts (complete; read it again only after editing, and pass every active scenario):\n\n{acceptance_source}\n\nWhen the source is ready, call finish with a short summary and caveats.",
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
    #[serde(skip)]
    pub(super) tree: String,
    #[serde(skip)]
    pub(super) source: String,
    pub digest_matches: bool,
    pub checks_ok: bool,
    pub tests_ok: bool,
    pub missing: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub observations: Vec<super::observe::Observation>,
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
    contract: &Contract,
    source: &std::path::Path,
) -> GoofResult<Option<&'static str>> {
    let capture = preview
        .filter(|capture| !capture.states.is_empty())
        .ok_or_else(|| {
            GoofError::new(
                "preview_unavailable",
                "The viewer overlay could not be checked in a browser.",
            )
        })?;
    if !capture.ok {
        return Ok(Some(
            "The overlay failed to render. Fix the browser preview errors.",
        ));
    }
    let viewer_overlay = contract.viewer_overlay != Some(false);
    let mut visible = false;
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
        visible |= frame.visible_pixels > 0;
        if !viewer_overlay && visible {
            return Ok(Some(
                "No viewer graphics were approved. Return null from the view in every state and keep status in the streamer panel.",
            ));
        }
        if frame.debug_ui {
            return Ok(Some(
                "Move debug output and operator status off the broadcast into the streamer panel.",
            ));
        }
        if frame.widget_overlap {
            return Ok(Some(crate::goofs::preview::WIDGET_OVERLAP));
        }
        if frame.opaque_pixels == frame.total_pixels {
            return Ok(Some(
                "The overlay hides the entire broadcast. Remove the opaque page background and leave room for live video.",
            ));
        }
    }
    // Scene commands draw outside the view. A partial set of frames can also miss a brief effect.
    if contract.viewer_overlay == Some(true)
        && contract
            .active_items()
            .iter()
            .any(|item| item.example.is_some())
        && !visible
        && capture.omitted_steps == 0
        && AuthoringManifest::read(source)?.scenes.is_empty()
    {
        return Ok(Some(
            "The plan requests viewer graphics, but all tested states have no visible pixels. Render the approved graphic in the active state of the scenario.",
        ));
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

fn review_change(
    base: &CandidateReport,
    next: &CandidateReport,
    redesign: bool,
) -> Option<&'static str> {
    if base.checks.view_bundle.as_ref()?.digest == next.checks.view_bundle.as_ref()?.digest {
        return Some(
            "The compiled view is unchanged. Implement the approved direction in the viewer component.",
        );
    }
    let states = &next.preview.as_ref()?.states;
    let mut visible = false;
    let mut changed = false;
    let mut measured = false;
    let mut reshaped = false;
    for old in &base.preview.as_ref()?.states {
        let Some(new) = states
            .iter()
            .find(|state| state.label == old.label && state.source == old.source)
        else {
            continue;
        };
        if old.overlay.as_ref()?.visible_pixels == 0 {
            if new.overlay.as_ref()?.visible_pixels > 0 {
                return Some(
                    "A hidden state now draws graphics. Preserve the existing visibility conditions.",
                );
            }
            continue;
        }
        visible = true;
        if new.overlay.as_ref()?.visible_pixels == 0 {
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
pub fn verify_candidate_for(
    goofs: &GoofService,
    candidate_id: &str,
    contract: &Contract,
    base_contract: Option<&Contract>,
    visual_base: Option<&CandidateReport>,
) -> GoofResult<VerifyReport> {
    let candidate = goofs.candidate(candidate_id)?;
    let source = read_acceptance(&candidate.source)?;
    let mut failures = Vec::new();
    let locked = base_contract.is_none() || contract.fixed_speech().is_some();
    let mut digest_matches = !locked || super::acceptance::matches_frozen(contract, &source);
    if !digest_matches {
        failures.push(format!(
            "{ACCEPTANCE_TEST_FILE} no longer matches the frozen acceptance digest"
        ));
    }
    if let Some(base) = base_contract {
        let mut source_ok = true;
        if let Err(error) = super::acceptance::validate_detailed(contract, &source, Some(base)) {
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
        digest_matches &= source_ok;
    }
    let mut checks_ok = false;
    let mut tests_ok = false;
    let mut missing = Vec::new();
    let mut observations = Vec::new();
    let mut tree = String::new();
    if digest_matches {
        let checked = goofs.run_candidate_checks(
            candidate_id,
            StageOptions {
                approved_test: Some((
                    ACCEPTANCE_TEST_FILE.to_string(),
                    super::acceptance::digest(&source),
                )),
                // Fixed audio has a separate panel run with negative inputs. Legacy contracts keep their original wiring.
                verify_buttons: contract.fixed_audio().is_none()
                    && contract.active_items().iter().any(|i| i.example.is_some()),
                seed: 1,
                ..StageOptions::default()
            },
        )?;
        let report = &checked.report;
        tree.clone_from(&report.tree_sha256);

        let controls = report
            .controls_contract
            .as_ref()
            .unwrap_or(&serde_json::Value::Null);
        let parity = AuthoringManifest::read(&checked.source).and_then(|manifest| {
            let grants =
                crate::instances::grants_for_digest(&report.tree_sha256, &manifest.permissions)?;
            let scenarios = super::acceptance::validate_live_inputs(
                contract,
                &source,
                base_contract,
                Some((controls, &grants)),
            )?;
            check_scoped_access(contract, &candidate.base_permissions, &manifest, &scenarios)?;
            Ok(scenarios)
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
        if checks_ok && let Ok(scenarios) = &parity {
            observations =
                super::observe::check(&checked, contract, base_contract, scenarios, &mut failures)?;
            tests_ok &= observations.iter().all(|o| o.passed());
        }
        if checks_ok && tests_ok {
            let preview = report.preview.as_ref();
            // Legacy contracts may already have graphics, but still need transparency and debug checks.
            let review = review_overlay(preview, contract, &checked.source).map(|failure| {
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
                    "widgetOverlap": frames.clone().any(|frame| frame.widget_overlap),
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
        tree,
        source,
        digest_matches,
        checks_ok,
        tests_ok,
        missing,
        observations,
        failures,
    })
}
