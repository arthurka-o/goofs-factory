//! Acceptance checks derived from an approved contract: coverage and frozen digest.

use std::collections::{BTreeMap, HashSet};

use crate::contract::fingerprint_bytes;
use crate::goofs::error::{GoofError, GoofResult};
use crate::goofs::literal::parse_literal;
use crate::goofs::manifest::extract_scenarios;

use crate::integrations::obs::TRACKED_EVENTS;
use crate::integrations::twitch::TwitchEventKind;
use crate::runner::sim::{host_event_from_sdk, parse_scenarios};
use crate::runner::{GrantSet, HostEvent};
use serde_json::Value;

use super::contract::{Contract, ContractItemStatus};

/// The coverage report of one acceptance test file.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptanceReport {
    pub scenario_ids: Vec<String>,
    pub missing: Vec<String>,
}

/// Which scenario ids a revision changes, adds or removes.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionPlan {
    pub unchanged_ids: Vec<String>,
    pub changed_ids: Vec<String>,
    pub added_ids: Vec<String>,
    pub removed_ids: Vec<String>,
}

/// Computes the scenario plan between the base and next contract.
pub fn revision_plan(base: &Contract, next: &Contract) -> RevisionPlan {
    let base_active: BTreeMap<&str, &super::contract::ContractItem> = base
        .active_items()
        .into_iter()
        .map(|item| (item.id.as_str(), item))
        .collect();
    let next_active: HashSet<&str> = next
        .active_items()
        .into_iter()
        .map(|item| item.id.as_str())
        .collect();
    let mut plan = RevisionPlan::default();
    for item in next.active_items() {
        match base_active.get(item.id.as_str()) {
            Some(old)
                if old.text == item.text
                    && old.outward == item.outward
                    && old.example == item.example =>
            {
                plan.unchanged_ids.push(item.id.clone())
            }
            Some(_) => plan.changed_ids.push(item.id.clone()),
            None => plan.added_ids.push(item.id.clone()),
        }
    }
    for item in base.active_items() {
        if !next_active.contains(item.id.as_str()) {
            plan.removed_ids.push(item.id.clone());
        }
    }
    plan
}

/// One raw scenario object literal from a test source.
#[derive(Debug, Clone)]
pub struct ScenarioObject {
    pub id: String,
    pub raw: String,
    value: Value,
}

impl ScenarioObject {
    fn same_body(&self, other: &Self) -> bool {
        // Spaces inside commands and spoken lines are data, even when formatting may change.
        self.value == other.value && self.raw.split_whitespace().eq(other.raw.split_whitespace())
    }
}

/// Reads the top-level scenario object literals with their raw source.
pub fn scenario_objects(source: &str) -> GoofResult<Vec<ScenarioObject>> {
    let body = scenario_array_body(source).ok_or_else(|| {
        GoofError::new("invalid_acceptance", "no exported scenario array was found")
            .with_path("scenarios")
    })?;
    let mut objects = Vec::new();
    let mut seen = HashSet::new();
    for raw in top_level_object_literals(body) {
        let parsed = parse_literal(&raw).ok_or_else(|| {
            GoofError::new(
                "invalid_acceptance",
                "a scenario object is not a static literal",
            )
            .with_path("scenarios")
        })?;
        let id = parsed
            .get("id")
            .and_then(|value| value.as_str())
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| {
                GoofError::new("invalid_acceptance", "a scenario object needs an id")
                    .with_path("scenarios")
            })?
            .to_string();
        if !seen.insert(id.clone()) {
            return Err(GoofError::new(
                "invalid_acceptance",
                format!("duplicate acceptance scenario id: {id}"),
            )
            .with_path("scenarios"));
        }
        objects.push(ScenarioObject {
            id,
            raw,
            value: parsed,
        });
    }
    Ok(objects)
}

fn scenario_object_map(source: &str) -> GoofResult<BTreeMap<String, ScenarioObject>> {
    let mut map = BTreeMap::new();
    for object in scenario_objects(source)? {
        map.insert(object.id.clone(), object);
    }
    Ok(map)
}

pub fn needs_control_alignment(source: &str) -> bool {
    let Ok(scenarios) = parse_scenarios(source) else {
        return true;
    };
    scenarios
        .iter()
        .flat_map(|s| &s.steps)
        .filter_map(|s| s.event.as_ref())
        .any(|event| {
            event["type"] == "control" && event["id"].as_str().and_then(camel_to_snake).is_some()
        })
}

/// Only control event IDs may change; a string with the same spelling can be test data elsewhere.
pub fn align_control_ids(source: &str, controls: &Value) -> GoofResult<(String, usize)> {
    let mut count = 0;
    let mut raws = Vec::new();
    for object in scenario_objects(source)? {
        let mut value = object.value;
        let before = count;
        for step in value
            .get_mut("steps")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            if step["event"]["type"] != "control" {
                continue;
            }
            let event = &mut step["event"];
            let Some(target) = event["id"].as_str().and_then(camel_to_snake) else {
                continue;
            };
            // The harness enforces unique lowercase IDs. Mixed legacy and current events may coexist.
            if crate::instances::validate_control_update(controls, &target, &event["value"]).is_ok()
            {
                event["id"] = Value::String(target);
                count += 1;
            }
        }
        raws.push(if count == before {
            object.raw
        } else {
            serde_json::to_string(&value)?
        });
    }
    if count == 0 {
        return Ok((source.to_owned(), 0));
    }
    Ok((render_scenarios(&raws), count))
}

fn camel_to_snake(id: &str) -> Option<String> {
    if !id.is_ascii() || id.contains('_') || !id.bytes().any(|byte| byte.is_ascii_uppercase()) {
        return None;
    }
    let mut out = String::with_capacity(id.len() + 4);
    for ch in id.chars() {
        if ch.is_ascii_uppercase() {
            if out.is_empty() {
                return None;
            }
            out.push('_');
            out.push(ch.to_ascii_lowercase());
        } else if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            out.push(ch);
        } else {
            return None;
        }
    }
    Some(out)
}

/// Lists unchanged scenario bodies that differ between the base and next source.
pub fn unchanged_scenario_changes(
    base_source: &str,
    next_source: &str,
    unchanged_ids: &[String],
) -> GoofResult<Vec<String>> {
    let base = scenario_object_map(base_source)?;
    let next = scenario_object_map(next_source)?;
    let mut changes = Vec::new();
    for id in unchanged_ids {
        match (base.get(id), next.get(id)) {
            (Some(old), Some(new)) if old.same_body(new) => {}
            (Some(_), Some(_)) => changes.push(format!("unchanged scenario {id} was modified")),
            (Some(_), None) => changes.push(format!("unchanged scenario {id} is missing")),
            (None, _) => changes.push(format!("baseline scenario {id} is missing")),
        }
    }
    Ok(changes)
}

/// Merges proposed revision scenarios with the preserved base bodies of unchanged ids.
pub fn merge_revision_source(
    base_contract: &Contract,
    next_contract: &Contract,
    base_source: &str,
    proposed_source: &str,
    controls: &Value,
) -> GoofResult<(String, RevisionPlan, usize)> {
    let plan = revision_plan(base_contract, next_contract);
    let base = scenario_object_map(base_source)?;
    let proposed = scenario_object_map(proposed_source)?;
    let active: Vec<String> = next_contract
        .active_items()
        .into_iter()
        .map(|item| item.id.clone())
        .collect();
    let active_set: HashSet<&str> = active.iter().map(String::as_str).collect();
    if let Some(unknown) = proposed.keys().find(|id| !active_set.contains(id.as_str())) {
        return Err(GoofError::new(
            "invalid_acceptance",
            format!("acceptance has an unknown scenario id: {unknown}"),
        )
        .with_path("scenarios"));
    }
    let missing: Vec<&str> = active
        .iter()
        .filter(|id| !proposed.contains_key(*id))
        .map(String::as_str)
        .collect();
    if !missing.is_empty() {
        return Err(GoofError::new(
            "invalid_acceptance",
            format!(
                "acceptance is missing scenarios for: {}",
                missing.join(", ")
            ),
        )
        .with_path("scenarios"));
    }
    for id in &plan.unchanged_ids {
        let old = base.get(id).ok_or_else(|| {
            GoofError::new(
                "invalid_acceptance",
                format!("baseline acceptance is missing scenario {id}"),
            )
            .with_path("scenarios")
        })?;
        let new = proposed.get(id).ok_or_else(|| {
            GoofError::new(
                "invalid_acceptance",
                format!("acceptance is missing scenario {id}"),
            )
            .with_path("scenarios")
        })?;
        if !old.same_body(new) {
            return Err(GoofError::new(
                "invalid_acceptance",
                format!("unchanged scenario {id} was rewritten; copy it verbatim"),
            )
            .with_path("scenarios"));
        }
    }
    // Verify verbatim inheritance before migrating legacy control spellings.
    let merged = if plan.changed_ids.is_empty()
        && plan.added_ids.is_empty()
        && plan.removed_ids.is_empty()
    {
        base_source.to_owned()
    } else {
        let mut raws = Vec::new();
        for id in &active {
            if plan.unchanged_ids.contains(id) {
                raws.push(base.get(id).expect("checked unchanged").raw.clone());
            } else {
                raws.push(proposed.get(id).expect("checked coverage").raw.clone());
            }
        }
        render_scenarios(&raws)
    };
    let (source, aligned) = align_control_ids(&merged, controls)?;
    validate_detailed(next_contract, &source, Some(base_contract))?;
    Ok((source, plan, aligned))
}

// Derive a public, replayable suite only for the entire behaviour the host can prove.
// The independent verifier varies its inputs, exercises Studio and repeats with access denied.
pub(super) fn speech_source(contract: &Contract) -> Option<String> {
    let (item, input, line) = contract.fixed_speech()?;
    let first = input.event()?;
    let mut second = first.clone();
    if let super::example::Input::Chat(body) = input {
        second = super::example::chat_event(body, "viewer-2");
    }
    let test = serde_json::json!({
        "id":item.id,"description":item.text,"seed":1,
        "steps":[
            {"atMs":0,"expectSpeech":[]},
            {"atMs":1000,"event":first,"expectSpeech":[line]},
            {"atMs":2500,"expectSpeech":[]},
            {"atMs":3000,"event":second,"expectSpeech":[line]},
            {"atMs":8000,"expectSpeech":[]},
        ]
    });
    Some(render_scenarios(&[test.to_string()]))
}

fn render_scenarios(raws: &[String]) -> String {
    let mut out = String::from("export const scenarios = [\n");
    for (index, raw) in raws.iter().enumerate() {
        out.push_str("  ");
        out.push_str(raw.trim());
        if index + 1 < raws.len() {
            out.push(',');
        }
        out.push('\n');
    }
    out.push_str("];\n");
    out
}

fn scenario_array_body(source: &str) -> Option<&str> {
    let marker = ["export const scenarios", "scenarios"]
        .iter()
        .find_map(|marker| source.find(marker).map(|index| (marker, index)))?;
    let rest = &source[marker.1 + marker.0.len()..];
    let open = rest.find('[')?;
    let bytes = rest.as_bytes();
    let mut depth = 0i32;
    let mut index = open;
    let mut quote: Option<u8> = None;
    while index < bytes.len() {
        let byte = bytes[index];
        match quote {
            Some(open_quote) => {
                if byte == b'\\' {
                    index += 2;
                    continue;
                }
                if byte == open_quote {
                    quote = None;
                }
            }
            None => {
                if byte == b'/' && bytes.get(index + 1) == Some(&b'/') {
                    while index < bytes.len() && bytes[index] != b'\n' {
                        index += 1;
                    }
                    continue;
                }
                if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
                    index += 2;
                    while index + 1 < bytes.len()
                        && !(bytes[index] == b'*' && bytes[index + 1] == b'/')
                    {
                        index += 1;
                    }
                    index = (index + 2).min(bytes.len());
                    continue;
                }
                match byte {
                    b'"' | b'\'' | b'`' => quote = Some(byte),
                    b'[' => depth += 1,
                    b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return Some(&rest[open + 1..index]);
                        }
                    }
                    _ => {}
                }
            }
        }
        index += 1;
    }
    None
}

fn top_level_object_literals(body: &str) -> Vec<String> {
    let bytes = body.as_bytes();
    let mut objects = Vec::new();
    let mut index = 0usize;
    while index < bytes.len() {
        let byte = bytes[index];
        if byte == b'/' && bytes.get(index + 1) == Some(&b'/') {
            while index < bytes.len() && bytes[index] != b'\n' {
                index += 1;
            }
            continue;
        }
        if byte == b'/' && bytes.get(index + 1) == Some(&b'*') {
            index += 2;
            while index + 1 < bytes.len() && !(bytes[index] == b'*' && bytes[index + 1] == b'/') {
                index += 1;
            }
            index = (index + 2).min(bytes.len());
            continue;
        }
        if byte == b'"' || byte == b'\'' || byte == b'`' {
            let quote = byte;
            index += 1;
            while index < bytes.len() {
                if bytes[index] == b'\\' {
                    index += 2;
                    continue;
                }
                if bytes[index] == quote {
                    index += 1;
                    break;
                }
                index += 1;
            }
            continue;
        }
        if byte == b'{' {
            let start = index;
            let mut depth = 0i32;
            let mut quote: Option<u8> = None;
            while index < bytes.len() {
                let current = bytes[index];
                match quote {
                    Some(open_quote) => {
                        if current == b'\\' {
                            index += 2;
                            continue;
                        }
                        if current == open_quote {
                            quote = None;
                        }
                    }
                    None => {
                        if current == b'/' && bytes.get(index + 1) == Some(&b'/') {
                            while index < bytes.len() && bytes[index] != b'\n' {
                                index += 1;
                            }
                            continue;
                        }
                        if current == b'/' && bytes.get(index + 1) == Some(&b'*') {
                            index += 2;
                            while index + 1 < bytes.len()
                                && !(bytes[index] == b'*' && bytes[index + 1] == b'/')
                            {
                                index += 1;
                            }
                            index = (index + 2).min(bytes.len());
                            continue;
                        }
                        match current {
                            b'"' | b'\'' | b'`' => quote = Some(current),
                            b'{' => depth += 1,
                            b'}' => {
                                depth -= 1;
                                if depth == 0 {
                                    index += 1;
                                    objects.push(body[start..index].to_string());
                                    break;
                                }
                            }
                            _ => {}
                        }
                    }
                }
                index += 1;
            }
            continue;
        }
        index += 1;
    }
    objects
}

/// The digest of one acceptance source file.
pub fn digest(source: &str) -> String {
    fingerprint_bytes(source.as_bytes())
}

/// Checks that every active contract item has a scenario named with its id.
pub fn validate_source(contract: &Contract, source: &str) -> GoofResult<AcceptanceReport> {
    let scenarios = extract_scenarios(source, &digest(source));
    let mut scenario_ids = Vec::new();
    let mut seen = HashSet::new();
    for scenario in scenarios {
        if !seen.insert(scenario.id.clone()) {
            return Err(GoofError::new(
                "invalid_acceptance",
                format!("duplicate acceptance scenario id: {}", scenario.id),
            )
            .with_path("scenarios"));
        }
        scenario_ids.push(scenario.id);
    }
    let missing = contract
        .active_items()
        .into_iter()
        .map(|item| item.id.clone())
        .filter(|id| !seen.contains(id))
        .collect::<Vec<_>>();
    Ok(AcceptanceReport {
        scenario_ids,
        missing,
    })
}

/// Validates coverage, the scenario literal and the supported event shapes.
pub fn validate_detailed(
    contract: &Contract,
    source: &str,
    base: Option<&Contract>,
) -> GoofResult<AcceptanceReport> {
    if source.trim().is_empty() {
        return Err(
            GoofError::new("invalid_acceptance", "acceptance source is empty")
                .with_path("acceptance"),
        );
    }
    let report = validate_source(contract, source)?;
    if !report.missing.is_empty() {
        return Err(GoofError::new(
            "invalid_acceptance",
            format!(
                "acceptance is missing scenarios for: {}",
                report.missing.join(", ")
            ),
        )
        .with_path("scenarios"));
    }
    let active: HashSet<&str> = contract
        .active_items()
        .into_iter()
        .map(|item| item.id.as_str())
        .collect();
    if let Some(unknown) = report
        .scenario_ids
        .iter()
        .find(|id| !active.contains(id.as_str()))
    {
        return Err(GoofError::new(
            "invalid_acceptance",
            format!("acceptance has an unknown scenario id: {unknown}"),
        )
        .with_path("scenarios"));
    }
    validate_live_inputs(contract, source, base, None)?;
    Ok(report)
}

pub(super) const LIVE_TRIGGER: &str = "a live trigger";

pub fn live_input_reference() -> String {
    format!(
        "Live inputs: chat, declared controls, custom events [{}] and OBS notifications (obs.<eventType> with obs.state.read; eventType: {}). Time advances the clock and delivers the timer events the goof schedules with ctx.clock.schedule; ctx.clock.cancel drops a pending timer. Delays, countdowns and autonomous wakeups are buildable. Injected tick, timer and scene inputs are simulation-only.",
        TwitchEventKind::activity_names().join(", "),
        TRACKED_EVENTS.join(", ")
    )
}

// Use Live's own serialized events: a model and its tests can otherwise agree on a fictional field.
pub(super) fn activity_reference(contract: &Contract) -> String {
    use super::example::Input;
    let items = contract.active_items();
    let mut samples = BTreeMap::new();
    for kind in TwitchEventKind::activities() {
        let name = format!("twitch.{}", kind.wire());
        if items.iter().any(|item| {
            matches!(item.example.as_ref().map(|ex| &ex.input), Some(Input::Event(event)) if event == &name)
                || super::conversation::notification_in(&name, &item.text)
        }) {
            samples.insert(name, kind.scenario_example());
        }
    }
    if samples.is_empty() {
        return String::new();
    }
    format!(
        "\n\nExamples of Live custom event payloads. Use the actual field names and types, distinct ids, and the values in the approved rules:\n{}",
        serde_json::json!(samples)
    )
}

fn matches_payload(value: &Value, sample: &Value) -> bool {
    match sample {
        Value::Object(fields) => value.as_object().is_some_and(|object| {
            object.iter().all(|(key, v)| {
                fields
                    .get(key)
                    .is_some_and(|shape| matches_payload(v, shape))
            })
        }),
        Value::Array(values) => value.as_array().is_some_and(|array| {
            array.iter().all(|v| {
                values
                    .first()
                    .is_some_and(|shape| matches_payload(v, shape))
            })
        }),
        Value::String(_) => value.is_string(),
        Value::Number(_) => value.is_u64(),
        Value::Bool(_) => value.is_boolean(),
        Value::Null => value.is_null() || value.is_string(),
    }
}

pub(crate) fn check_activity(kind: &str, payload: &Value) -> Result<(), String> {
    let Some(event) = TwitchEventKind::activities().find(|e| e.wire() == kind) else {
        return Err(format!("unknown activity twitch.{kind}"));
    };
    let sample = event.scenario_example();
    if !matches_payload(payload, &sample) {
        return Err(format!(
            "twitch.{kind} payload fields or types differ from Live. Use this shape with your values: {sample}"
        ));
    }
    if matches!(event, TwitchEventKind::Poll | TwitchEventKind::Prediction)
        && let Some(status) = payload.get("status")
        && !matches!(status.as_str(), Some("begin" | "progress" | "end"))
        && !(event == TwitchEventKind::Prediction && status == "lock")
    {
        return Err(format!(
            "twitch.{kind} status is begin, progress or end. Predictions also have lock. Put the final result in endStatus."
        ));
    }
    Ok(())
}

// The simulator accepts injected events that a running instance never receives.
pub fn validate_live_inputs(
    contract: &Contract,
    source: &str,
    base: Option<&Contract>,
    candidate: Option<(&Value, &GrantSet)>,
) -> GoofResult<Vec<crate::runner::Scenario>> {
    let scenarios = parse_scenarios(source).map_err(|error| {
        GoofError::new("invalid_acceptance", error.to_string()).with_path("scenarios")
    })?;
    let typed = contract
        .active_items()
        .iter()
        .any(|item| item.example.is_some());
    let inherited = base
        .map(|b| revision_plan(b, contract).unchanged_ids)
        .unwrap_or_default();
    for scenario in &scenarios {
        let speech = contract
            .items
            .iter()
            .find(|item| item.id == scenario.id)
            .and_then(|item| item.example.as_ref())
            .is_some_and(|example| {
                let super::example::Effect::Speech(line) = &example.effect else {
                    return false;
                };
                example.direct
                    && scenario.steps.iter().any(|s| {
                        s.expect_speech
                            .as_ref()
                            .is_some_and(|expected| expected.contains(line))
                    })
            });
        if !speech
            && !scenario
                .steps
                .iter()
                .flat_map(|step| &step.expect)
                .any(|e| {
                    e.equals.is_some() || e.exists.is_some() || e.gt.is_some() || e.lt.is_some()
                })
        {
            return Err(GoofError::new(
                "invalid_acceptance",
                format!("scenario {} needs a state assertion", scenario.id),
            ));
        }
        for (index, step) in scenario.steps.iter().enumerate() {
            let Some(event) = &step.event else {
                continue;
            };
            let invalid = |reason: &str| {
                GoofError::new(
                    "invalid_acceptance",
                    format!("scenario {} step {}: {reason}", scenario.id, index + 1),
                )
                .with_path("scenarios")
            };
            let input = host_event_from_sdk(event, step.at_ms.unwrap_or(0))
                .map_err(|error| invalid(&error.message))?;
            match &input {
                HostEvent::Chat { .. } => {}
                HostEvent::Control { id, value } => {
                    if !goofs_protocol::valid_control_id(id) {
                        return Err(invalid(&format!(
                            "control id {id:?} cannot be declared; use a lowercase snake_case id"
                        )));
                    }
                    if let Some((defs, _)) = candidate {
                        crate::instances::validate_runtime_update(defs, id, value).map_err(
                            |error| invalid(&format!("control {id}: {}", error.message)),
                        )?;
                    }
                }
                HostEvent::Twitch { kind, payload }
                    if super::example::live_notification(&format!("twitch.{kind}")) =>
                {
                    if typed && !inherited.contains(&scenario.id) {
                        check_activity(kind, payload).map_err(|why| invalid(&why))?;
                    }
                    if let Some((_, grants)) = candidate
                        && !crate::instances::can_receive_twitch_activity(grants)
                    {
                        return Err(invalid(
                            "Twitch activity requires twitch.events.read on twitch/events",
                        ));
                    }
                }
                HostEvent::Custom { name, .. }
                    if name.starts_with("obs.") && super::example::live_notification(name) =>
                {
                    if let Some((_, grants)) = candidate
                        && !grants.covers("obs.state.read", "obs")
                    {
                        return Err(invalid("OBS events require obs.state.read on obs"));
                    }
                }
                HostEvent::Custom { .. } => {
                    return Err(invalid(
                        "the live runtime cannot deliver this custom input. Use a listed live event, a control for a panel button, or a chat message matching the approved trigger.",
                    ).with_expected(LIVE_TRIGGER));
                }
                _ => {
                    return Err(invalid(&format!(
                        "the live runtime cannot deliver this {} input",
                        input.kind()
                    )));
                }
            }
        }
    }
    for item in contract.active_items() {
        let Some(example) = &item.example else {
            continue;
        };
        let covered = scenarios.iter().any(|case| {
            case.steps
                .iter()
                .enumerate()
                .any(|(i, _)| example.input.demonstrated(case, i))
        });
        if !covered {
            use super::example::Input;
            let hint = match &example.input {
                Input::Start => "Assert the initial state at atMs: 0 with expect alone.",
                Input::Clock(_) => {
                    "Use that exact millisecond with no preceding or simultaneous events."
                }
                Input::Command(_) => "Supply the command, one space and a non-empty argument.",
                Input::Chat(body) if !body.is_empty() => {
                    "Match the complete original message body."
                }
                Input::Chat(_) => "Use a chat message with a non-empty body.",
                Input::Button(_) => "Send a control event for the panel button.",
                Input::Event(_) => "Use a custom event with that exact name and its Live payload.",
            };
            let input = serde_json::to_string(&example.input)?;
            return Err(GoofError::new(
                "invalid_acceptance",
                format!(
                    "Exercise the approved input for {} in the suite: {input}. {hint}",
                    item.id
                ),
            )
            .with_path("scenarios"));
        }
    }
    Ok(scenarios)
}

/// Freezes the acceptance source and digest on an approved contract.
pub fn freeze(contract: &Contract, source: &str, base: Option<&Contract>) -> GoofResult<Contract> {
    if !contract.is_approved() {
        return Err(GoofError::new(
            "contract_not_approved",
            "a contract must be approved before acceptance is frozen",
        ));
    }
    validate_detailed(contract, source, base)?;
    let mut frozen = contract.clone();
    frozen.acceptance_digest = Some(digest(source));
    frozen.acceptance_source = Some(source.to_string());
    for item in &mut frozen.items {
        if item.status == ContractItemStatus::Active {
            item.scenario_id = Some(item.id.clone());
        }
    }
    Ok(frozen)
}

/// Whether a source still matches the digest frozen on the contract.
pub fn matches_frozen(contract: &Contract, source: &str) -> bool {
    contract
        .acceptance_digest
        .as_deref()
        .is_some_and(|expected| expected == digest(source))
}
