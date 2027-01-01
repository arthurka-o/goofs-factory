//! Exercise approved examples with the built logic and simulated, digest-scoped grants.

use goofs_protocol::PanelManifest;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::goofs::candidate::Candidate;
use crate::goofs::error::GoofResult;
use crate::goofs::manifest::AuthoringManifest;
use crate::goofs::panel::bindings::{button_label, press, resolve_event};
use crate::instances::{grants_for_digest, validate_runtime_update};
use crate::runner::{
    GoofRunner, GrantSet, HostEvent, LogicBundle, RunnerConfig, Scenario, ScenarioReport,
    ScenarioRunner, ScenarioStep,
};

use super::contract::Contract;
use super::example::{Effect, Example, Input, chat_event};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Observation {
    item: String,
    via: String,
    steps: usize,
    calls: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    without_trigger: Option<usize>,
    denied: usize,
    ok: bool,
}

impl Observation {
    pub(super) fn passed(&self) -> bool {
        self.ok
    }
}

struct Fixture<'a> {
    logic: LogicBundle,
    config: RunnerConfig,
    controls: &'a Value,
    grants: GrantSet,
    panel: Option<&'a PanelManifest>,
}

impl<'a> Fixture<'a> {
    fn load(candidate: &'a Candidate) -> GoofResult<Self> {
        let report = &candidate.report;
        let artifact = report.checks.logic_bundle.as_ref().ok_or_else(|| {
            crate::goofs::error::GoofError::new(
                "missing_bundle",
                "example needs a compiled logic bundle",
            )
        })?;
        let build = &report.tree_sha256;
        let logic = LogicBundle::new(
            &candidate.goof_id,
            build,
            std::fs::read_to_string(&artifact.out_file)?,
        );
        let config = RunnerConfig::for_test(&candidate.id, &candidate.goof_id, build, 17);
        let manifest = AuthoringManifest::read(&candidate.source)?;
        Ok(Self {
            logic,
            config,
            controls: report.controls_contract.as_ref().unwrap_or(&Value::Null),
            grants: grants_for_digest(build, &manifest.permissions)?,
            panel: report.checks.panel.as_ref(),
        })
    }

    fn rerun(&self, case: &Scenario) -> ScenarioReport {
        ScenarioRunner::new(self.config.clone(), self.controls)
            .with_grants(self.grants.clone())
            .run_resolving(&self.logic, case, |runner, event| {
                resolve_event(self.panel, self.controls, || runner.state(), event)
            })
    }

    fn run(&self, case: &Scenario, button: Option<&str>, deny: Option<&str>) -> ScenarioReport {
        let mut grants = self.grants.clone();
        if let Some(action) = deny {
            grants.grants.retain(|grant| grant.action != action);
        }
        ScenarioRunner::new(self.config.clone(), self.controls)
            .with_grants(grants)
            .run_resolving(&self.logic, case, |runner, event| {
                if let HostEvent::Control { id, value } = &event {
                    if let Some(label) = button {
                        return press(self.panel, self.controls, &runner.state(), label, id);
                    }
                    validate_runtime_update(self.controls, id, value)
                        .map_err(|e| e.message.to_string())?;
                }
                Ok(event)
            })
    }
}

fn near_matches(body: &str) -> impl Iterator<Item = (String, &'static str)> + '_ {
    let other_case = if body == body.to_lowercase() {
        body.to_uppercase()
    } else {
        body.to_lowercase()
    };
    [
        (format!("{body} extra"), "unrelated chat (extra words)"),
        (format!("{body} "), "unrelated chat (a trailing space)"),
        (format!(" {body}"), "unrelated chat (a leading space)"),
        (other_case, "unrelated chat (different case)"),
    ]
    .into_iter()
    .filter(move |(text, _)| text != body)
}

fn audio_case(
    input: &Input,
    previous: Option<&Input>,
    deny: bool,
    check_others: bool,
    controls: &Value,
) -> (Scenario, Vec<&'static str>) {
    let mut case = Scenario {
        id: "fixed_audio".into(),
        seed: None,
        description: None,
        steps: Vec::new(),
    };
    let mut labels = Vec::new();
    let mut push = |label, at_ms, event| {
        labels.push(label);
        case.steps.push(ScenarioStep {
            at_ms: Some(at_ms),
            event,
            expect: Vec::new(),
            expect_speech: None,
        });
    };
    let button = match input {
        Input::Button(label) => controls["controls"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|def| def["kind"] == "button" && def["label"] == label.as_str())
            .and_then(|def| def["id"].as_str())
            .map(str::to_owned)
            .or_else(|| input.control_id()),
        _ => None,
    };
    let event = || match &button {
        Some(id) => Some(json!({"type":"control","id":id,"value":true})),
        None => input.event(),
    };
    push("start", 0, None);
    push("wait", 317, None);
    if let Input::Chat(body) = input {
        for (index, (text, label)) in near_matches(body).enumerate() {
            push(
                label,
                501 + index as i64 * 41,
                Some(chat_event(&text, &format!("near-{index}"))),
            );
        }
    } else {
        let other = format!("!{}", button.as_deref().unwrap_or_default());
        push("unrelated chat", 501, Some(chat_event(&other, "non-match")));
    }
    if let Some(Input::Chat(old)) = previous
        && previous != Some(input)
        && !old.is_empty()
    {
        push("retired chat command", 660, Some(chat_event(old, "old")));
    }
    if !deny && check_others {
        for entry in controls["controls"].as_array().into_iter().flatten() {
            if let Some(id) = entry["id"].as_str()
                && entry["kind"] == "button"
                && Some(id) != button.as_deref()
                && validate_runtime_update(controls, id, &Value::Bool(true)).is_ok()
            {
                push(
                    "unrelated button",
                    674,
                    Some(json!({"type":"control","id":id,"value":true})),
                );
            }
        }
    }
    push("first trigger", 847, event());
    if !deny {
        let mut repeat = event();
        if let Some(v) = &mut repeat
            && v["type"] == "chat"
        {
            v["message"]["id"] = json!("rapid");
        }
        push("rapid repeat", 871, repeat);
    }
    push("wait after trigger", 4701, None);
    if !deny {
        let mut event = event();
        if let Some(v) = &mut event
            && v["type"] == "chat"
        {
            v["message"]["id"] = json!("viewer-2");
            v["message"]["authorId"] = json!("58");
        }
        push("second trigger", 4968, event);
        push("wait for late calls", 21000, None);
    }
    (case, labels)
}

fn denials(report: &ScenarioReport, action: &str) -> usize {
    report
        .errors
        .iter()
        .filter(|e| {
            matches!(e.tag.as_str(), "goofs_denied" | "goofs_ask_required")
                && e.message.split_whitespace().next() == Some(action)
        })
        .count()
}

fn check_audio(
    report: &ScenarioReport,
    labels: &[&str],
    effect: &Effect,
    slots: &[String],
    deny: bool,
) -> Result<(), String> {
    let (binding, what) = match effect {
        Effect::Speech(_) => ("tts.speak", "speech"),
        Effect::Clip => ("audio.play", "ready.audio"),
        _ => return Err("unsupported fixed audio effect".into()),
    };
    if let Some(failure) = report.failures.first() {
        return Err(failure.clone());
    }
    if report.steps.len() != labels.len() {
        return Err("the simulated run stopped early".into());
    }
    let blocked = denials(report, binding);
    if !deny && blocked > 0 {
        return Err(format!(
            "{what} denied: declare {binding} on the required resource in goof.json"
        ));
    }
    if !deny && let Some(error) = report.errors.first() {
        return Err(format!("runner task failed: {}", error.tag));
    }
    for (label, step) in labels.iter().zip(&report.steps) {
        let trigger = matches!(*label, "first trigger" | "rapid repeat" | "second trigger");
        if trigger && step.trigger_off {
            return Err(format!("{label}: the trigger is off"));
        }
        if trigger && step.after_clock != step.calls.start {
            return Err(format!(
                "{label}: unexpected request before the trigger arrived"
            ));
        }
        let calls = &report.calls[step.calls.clone()];
        let expected = usize::from(trigger && !deny);
        if calls.len() != expected {
            return Err(format!(
                "{label}: expected {expected} {what} request(s), observed {} outward call(s)",
                calls.len()
            ));
        }
        if let Some(call) = calls.first() {
            if call.binding != binding {
                return Err(format!(
                    "{label}: expected {binding}, observed {}",
                    call.binding
                ));
            }
            if !binding_matches(call, effect, slots) {
                let reason = match effect {
                    Effect::Clip => {
                        "play the unique default cue of a ready.audio select with a bundled sound, so the streamer can attach their recording in Configure"
                    }
                    _ => "speech text differs from the exact approved line",
                };
                return Err(format!("{label}: {reason}"));
            }
            if call.args["volume"]
                .as_f64()
                .is_some_and(|volume| volume <= 0.0)
            {
                return Err(format!(
                    "{label}: the recording volume must be above zero by default"
                ));
            }
            if call.args["looped"] == true {
                return Err(format!("{label}: play the recording once without looping"));
            }
            if ["voice", "pitch", "rate"]
                .into_iter()
                .any(|key| !call.args[key].is_null())
            {
                return Err(format!(
                    "{label}: use the configured voice. Pass only text to ctx.tts.speak."
                ));
            }
        }
    }
    if report.steps.last().map(|step| step.calls.end) != Some(report.calls.len()) {
        return Err("unexpected outward call on stop".into());
    }
    if deny && blocked != 1 {
        return Err(format!(
            "expected one blocked {what} attempt, observed {blocked}"
        ));
    }
    Ok(())
}

fn binding_matches(call: &crate::runner::RecordedCall, effect: &Effect, slots: &[String]) -> bool {
    let Some(binding) = effect.binding() else {
        return false;
    };
    match (call.binding.as_str(), effect) {
        ("audio.play", Effect::Clip) => {
            slots.iter().any(|slot| call.args["asset"] == slot.as_str())
        }
        ("twitch", Effect::Activity { operation, .. }) => {
            call.args["binding"] == binding && call.activity == Some(operation.as_str())
        }
        ("twitch", _) => call.args["binding"] == binding,
        ("obs.write", _) => binding
            .strip_prefix("obs.")
            .is_some_and(|op| call.args["operation"] == op),
        ("tts.speak", Effect::Speech(text)) => {
            text.is_empty() || call.args["text"] == text.as_str()
        }
        (other, _) => other == binding,
    }
}

fn count_after(
    calls: &[crate::runner::RecordedCall],
    before: &mut &[&Effect],
    effect: &Effect,
    slots: &[String],
) -> usize {
    let mut matched = 0;
    for call in calls {
        if let Some((prior, rest)) = before.split_first() {
            if binding_matches(call, prior, slots) {
                *before = rest;
            }
        } else if binding_matches(call, effect, slots) {
            matched += 1;
        }
    }
    matched
}

// A time-changing event is not itself a deadline. Inspect the other scenarios as well as the no-input clock path.
fn countdown_failure(traces: &[ScenarioReport], effect: &Effect, ms: u64) -> Option<String> {
    for run in traces {
        let mut modified = false;
        let mut stopped = false;
        for step in &run.steps {
            for index in step.calls.clone() {
                let call = &run.calls[index];
                if !binding_matches(call, effect, &[]) {
                    continue;
                }
                if index >= step.after_clock {
                    return Some(format!(
                        "requested a broadcast stop directly on {}, instead of timer expiry",
                        step.input
                    ));
                }
                if !modified && call.at_ms < ms as i64 {
                    return Some(format!(
                        "requested a broadcast stop before the {ms}ms deadline with no input"
                    ));
                }
                if stopped {
                    return Some(
                        "requested more than one broadcast stop for the same countdown".into(),
                    );
                }
                stopped = true;
            }
            modified |= step.input != "clock" && !step.trigger_off;
        }
    }
    None
}

fn matches_input(input: &Input, case: &Scenario, index: usize, controls: &Value) -> bool {
    if !input.demonstrated(case, index) {
        return false;
    }
    let Input::Button(label) = input else {
        return true;
    };
    case.steps[index]
        .event
        .as_ref()
        .and_then(|event| event["id"].as_str())
        .and_then(|id| button_label(controls, id))
        == Some(label)
}

// Read the simulated calls from the approved run, not the model's counters.
fn observe_family(
    candidate: &Candidate,
    cases: &[Scenario],
    id: &str,
    example: &Example,
    before: &[&Effect],
    slots: &[String],
    failures: &mut Vec<String>,
) -> GoofResult<Observation> {
    let controls = candidate
        .report
        .controls_contract
        .as_ref()
        .unwrap_or(&Value::Null);
    let mut observation = Observation {
        item: id.into(),
        via: match &example.input {
            Input::Button(_) => "panel",
            Input::Chat(_) | Input::Command(_) => "chat",
            Input::Clock(_) => "clock",
            Input::Event(name) if name.starts_with("twitch.") => "twitch",
            Input::Event(_) => "obs",
            Input::Start => "start",
        }
        .into(),
        steps: 0,
        calls: 0,
        without_trigger: None,
        denied: 0,
        ok: false,
    };
    let mut active = false;
    let matches =
        |call: &&crate::runner::RecordedCall| binding_matches(call, &example.effect, slots);
    for case in cases {
        if !case
            .steps
            .iter()
            .enumerate()
            .any(|(i, _)| matches_input(&example.input, case, i, controls))
        {
            continue;
        }
        let Some(run) = candidate
            .report
            .traces
            .iter()
            .find(|r| r.scenario_id == case.id)
        else {
            continue;
        };
        if let Some(error) = run
            .errors
            .iter()
            .find(|e| !matches!(e.tag.as_str(), "goofs_denied" | "goofs_ask_required"))
        {
            failures.push(format!(
                "{} via {}: runner task failed: {}",
                case.id, observation.via, error.tag
            ));
            return Ok(observation);
        }
        observation.steps += run.steps.len();
        observation.denied += run
            .errors
            .iter()
            .filter(|e| matches!(e.tag.as_str(), "goofs_denied" | "goofs_ask_required"))
            .count();
        let mut triggers = Vec::new();
        let mut remaining = before;
        let mut delayed_matches = 0;
        for (index, (step, trace)) in case.steps.iter().zip(&run.steps).enumerate() {
            if !triggers.is_empty() {
                delayed_matches += count_after(
                    &run.calls[trace.calls.start..trace.after_clock],
                    &mut remaining,
                    &example.effect,
                    slots,
                );
            }
            if trace.trigger_off || !matches_input(&example.input, case, index, controls) {
                continue;
            }
            let first = match &example.input {
                Input::Clock(ms) => {
                    if trace.last_wakeup != Some(*ms as i64) {
                        continue;
                    }
                    trace.calls.start
                        + run.calls[trace.calls.clone()]
                            .partition_point(|call| call.at_ms < *ms as i64)
                }
                Input::Start => trace.calls.start,
                _ => trace.after_clock,
            };
            active = true;
            if step.event.is_some() {
                triggers.push(index);
            }
            remaining = before;
            observation.calls += count_after(
                &run.calls[first..trace.calls.end],
                &mut remaining,
                &example.effect,
                slots,
            );
        }
        // A timer can outlive intervening messages. Only credit delayed calls that depend on the input.
        if observation.calls == 0
            && let Some(&first) = triggers.first()
        {
            let delayed = |trace: &ScenarioReport| {
                trace
                    .steps
                    .iter()
                    .skip(first + 1)
                    .map(|s| {
                        trace.calls[s.calls.start..s.after_clock]
                            .iter()
                            .filter(matches)
                            .count()
                    })
                    .sum::<usize>()
            };
            let count = delayed_matches;
            if count > 0 {
                let mut probe = case.clone();
                probe.seed = Some(run.seed);
                for i in triggers {
                    probe.steps[i].event = None;
                }
                for step in &mut probe.steps {
                    step.expect.clear();
                    step.expect_speech = None;
                }
                let without = Fixture::load(candidate)?.rerun(&probe);
                if !without.ok
                    || without.steps.len() != run.steps.len()
                    || !without.errors.is_empty()
                {
                    failures.push(format!(
                        "{id} via {}: could not isolate the delayed action without the trigger",
                        observation.via
                    ));
                    return Ok(observation);
                }
                let other = delayed(&without);
                observation.without_trigger = Some(other);
                observation.calls = count.saturating_sub(other);
            }
        }
    }
    if !active {
        let missing = match &example.input {
            Input::Button(label) => format!(
                "declare a button labelled “{label}” in controls.ts and wire the same panel action to its tested id"
            ),
            Input::Clock(ms) => {
                format!("schedule a wakeup for {ms}ms; changing state at startup is not a timer")
            }
            _ => "the approved input did not reach an active trigger".to_owned(),
        };
        failures.push(format!("{id} via {}: {missing}", observation.via));
    } else if observation.calls == 0 && observation.without_trigger.is_some() {
        failures.push(format!("{id} via {}: the same delayed request also happens without the trigger. Schedule it from the approved input.", observation.via));
    } else if example.effect == Effect::Clip && observation.calls == 0 {
        failures.push(format!("{id} via {}: play the unique default cue of a ready.audio select with a bundled sound, so the streamer can attach their recording in Configure", observation.via));
    } else if let Some(binding) = example.effect.binding()
        && observation.calls == 0
    {
        let operation = match &example.effect {
            Effect::Activity { operation, .. } => format!(" ({operation})"),
            _ => String::new(),
        };
        let order = example
            .after
            .as_ref()
            .map(|prior| format!(" following {prior} on the same trigger"))
            .unwrap_or_default();
        failures.push(format!("{id} via {}: expected a matching {binding}{operation} request{order} after the approved trigger, observed none ({} denied)",observation.via,observation.denied));
    } else {
        observation.ok = true;
    }
    Ok(observation)
}

fn named_elsewhere(contract: &Contract, body: &str, text: &str) -> bool {
    contract.active_items().iter().any(|item| {
        if let Some(Example {
            input: Input::Chat(other),
            ..
        }) = &item.example
            && other == text
        {
            return true;
        }
        // A shared rule can name both spellings. A prefix, warning or example of rejected input cannot grant one.
        let words = item
            .text
            .split(|c: char| c.is_whitespace() || ".,;:()«»“”\"'`".contains(c))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        words.windows(3).any(|w| {
            matches!(w[1], "or" | "and" | "или" | "и")
                && ((w[0] == body && w[2] == text) || (w[0] == text && w[2] == body))
        })
    })
}

// Compare individual checks: an echo must not hide a false point, and the sender can update on any message.
fn check_local_input(
    candidate: &Candidate,
    cases: &[Scenario],
    input: &Input,
    contract: &Contract,
) -> GoofResult<Option<String>> {
    let (body, variants) = match input {
        Input::Chat(s) if !s.is_empty() => (s.as_str(), near_matches(s).collect::<Vec<_>>()),
        Input::Command(s) => (
            s.as_str(),
            vec![
                (s.clone(), "a missing argument"),
                (format!("{s}  "), "a blank argument"),
                (format!("{s}x test"), "a different command"),
            ],
        ),
        Input::Button(_) | Input::Chat(_) | Input::Event(_) => ("", Vec::new()),
        Input::Clock(_) | Input::Start => return Ok(None),
    };
    let fixture = Fixture::load(candidate)?;
    let mut unchanged = false;
    for case in cases {
        let Some(run) = candidate
            .report
            .traces
            .iter()
            .find(|r| r.scenario_id == case.id && r.ok)
        else {
            continue;
        };
        let matching = (0..case.steps.len())
            .filter(|&i| matches_input(input, case, i, fixture.controls))
            .collect::<Vec<_>>();
        if matching.is_empty() {
            continue;
        }
        let probe = |replacement: Option<&str>| {
            let mut probe = case.clone();
            probe.seed = Some(run.seed);
            for &i in &matching {
                if let Some(message) = replacement {
                    if let Some(event) = &mut probe.steps[i].event {
                        event["message"]["body"] = json!(message);
                    }
                } else {
                    probe.steps[i].event = None;
                }
            }
            fixture.rerun(&probe)
        };
        let absent = probe(None);
        if absent.ok && absent.errors.is_empty() {
            unchanged = true;
            continue;
        }
        if variants.is_empty() {
            return Ok(None);
        }
        let baseline = probe(Some(if body == "hello chat" {
            "hi chat"
        } else {
            "hello chat"
        }));
        if baseline
            .steps
            .iter()
            .all(|step| step.failed_checks.is_empty())
        {
            unchanged |= baseline.ok && baseline.errors.is_empty();
            continue;
        }
        for (text, problem) in &variants {
            if named_elsewhere(contract, body, text) {
                continue;
            }
            let other = probe(Some(text));
            if baseline
                .steps
                .iter()
                .zip(&other.steps)
                .any(|(ordinary, near)| {
                    ordinary
                        .failed_checks
                        .iter()
                        .any(|id| !near.failed_checks.contains(id))
                })
            {
                return Ok(Some(format!(
                    "the approved command also passes with {problem}. Match the approved message.body syntax."
                )));
            }
        }
        return Ok(None);
    }
    Ok(unchanged.then(|| match input {
        Input::Button(label) => format!("the same checks pass without pressing “{label}”. Make the approved state change depend on that button."),
        Input::Event(name) => format!("the same checks pass without {name}. Make the approved state change depend on that event."),
        _ => "the same checks pass without any matching message. Make the approved state change depend on the chat input.".into(),
    }))
}

fn recording_slots(candidate: &Candidate) -> GoofResult<Vec<String>> {
    let Some(view) = &candidate.report.checks.view_bundle else {
        return Ok(Vec::new());
    };
    let controls = candidate
        .report
        .controls_contract
        .as_ref()
        .unwrap_or(&Value::Null);
    crate::instances::setup::recording_slots(&candidate.source, view, controls)
}

pub(super) fn check(
    candidate: &Candidate,
    contract: &Contract,
    base: Option<&Contract>,
    scenarios: &[Scenario],
    failures: &mut Vec<String>,
) -> GoofResult<Vec<Observation>> {
    let mut observations = Vec::new();
    let mut slots = Vec::new();
    let items = contract.active_items();
    if items
        .iter()
        .any(|i| i.example.as_ref().is_some_and(|e| e.effect == Effect::Clip))
    {
        slots = recording_slots(candidate)?;
    }
    for (index, item) in items.iter().enumerate() {
        let Some(example) = &item.example else {
            continue;
        };
        if example.effect == Effect::Clip && slots.is_empty() {
            let controls = candidate
                .report
                .controls_contract
                .as_ref()
                .unwrap_or(&Value::Null);
            let declared = controls["controls"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|def| crate::instances::setup::assignment(def) == Some("audio"));
            let problem = if declared {
                "Give the ready.audio select its own bundled sound. Configure cannot replace a missing or shared default cue."
            } else {
                "Declare a ready.audio select with a bundled default cue so Configure can attach the recording."
            };
            failures.push(format!("{}: {problem}", item.id));
            observations.push(Observation {
                item: item.id.clone(),
                via: "configure".into(),
                steps: 0,
                calls: 0,
                without_trigger: None,
                denied: 0,
                ok: false,
            });
            continue;
        }
        // A revision can intentionally add another trigger. Preserve the old suite, allow the new effects.
        if contract.fixed_audio().is_none() {
            let mut before = Vec::new();
            let mut prior = example.after.as_ref();
            for preceding in items[..index].iter().rev() {
                if prior != Some(&preceding.id) {
                    continue;
                }
                if let Some(ex) = &preceding.example
                    && ex.input == example.input
                {
                    before.push(&ex.effect);
                    prior = ex.after.as_ref();
                }
            }
            before.reverse();
            let mut result = observe_family(
                candidate, scenarios, &item.id, example, &before, &slots, failures,
            )?;
            if let Input::Clock(ms) = example.input
                && example.effect.binding() == Some("obs.stream.stop")
                && items
                    .iter()
                    .filter_map(|i| i.example.as_ref())
                    .all(|ex| ex.effect != example.effect || ex.input == example.input)
                && let Some(problem) =
                    countdown_failure(&candidate.report.traces, &example.effect, ms)
            {
                failures.push(format!("{} via clock: {problem}", item.id));
                result.ok = false;
            }
            if result.ok
                && matches!(example.effect, Effect::Panel | Effect::Overlay)
                && let Some(problem) =
                    check_local_input(candidate, scenarios, &example.input, contract)?
            {
                failures.push(format!("{} via {}: {problem}", item.id, result.via));
                result.ok = false;
            }
            observations.push(result);
            continue;
        }
        let fixture = Fixture::load(candidate)?;
        let input = &example.input;
        let button = if let Input::Button(label) = input {
            Some(label.as_str())
        } else {
            None
        };
        let routes = if button.is_some() {
            &["control", "panel", "denied"][..]
        } else {
            &["chat", "denied"][..]
        };
        let previous = base
            .and_then(Contract::fixed_audio)
            .map(|(_, ex)| &ex.input);
        for via in routes {
            let deny = *via == "denied";
            let (case, labels) =
                audio_case(input, previous, deny, *via != "panel", fixture.controls);
            let binding = example.effect.binding().expect("fixed audio has a binding");
            let report = fixture.run(
                &case,
                if *via == "control" { None } else { button },
                deny.then_some(binding),
            );
            let result = check_audio(&report, &labels, &example.effect, &slots, deny);
            observations.push(Observation {
                item: item.id.clone(),
                via: via.to_string(),
                steps: report.steps.len(),
                calls: report.calls.len(),
                without_trigger: None,
                denied: denials(&report, binding),
                ok: result.is_ok(),
            });
            if let Err(message) = result {
                failures.push(format!("{} via {via}: {message}", item.id));
                break;
            }
        }
    }
    Ok(observations)
}
