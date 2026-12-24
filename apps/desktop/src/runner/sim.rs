//! The deterministic test host and the scenario runner. A scenario run binds a simulated host instead of live
//! integrations: seeded clock, seeded randomness and simulated binding answers.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::events::{DeterministicRandom, read_path};
use super::{
    GoofRunner, GrantSet, HostEffect, HostEvent, LogicBundle, PsychoRunner, RecordedCall,
    RunnerConfig, RunnerError, SimulationError, SimulationHost,
};

/// A refusal of the scenario layer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScenarioError {
    pub tag: String,
    pub message: String,
}

impl ScenarioError {
    /// Builds a refusal with a stable tag.
    pub fn new(tag: &str, message: impl Into<String>) -> Self {
        Self {
            tag: tag.to_string(),
            message: message.into(),
        }
    }
}

impl std::fmt::Display for ScenarioError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.tag, self.message)
    }
}

impl std::error::Error for ScenarioError {}

/// One assertion on a state path.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Expectation {
    pub path: String,
    #[serde(default)]
    pub equals: Option<Value>,
    #[serde(default)]
    pub exists: Option<bool>,
    #[serde(default)]
    pub gt: Option<f64>,
    #[serde(default)]
    pub lt: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VisualCue {
    pub text: String,
    pub color: Option<String>,
    #[serde(default)]
    pub bar: bool,
    #[serde(default)]
    pub pop: bool,
    #[serde(default)]
    pub large: bool,
}

impl Scenario {
    pub fn visual_cues(&self) -> impl Iterator<Item = (String, &VisualCue)> {
        self.steps.iter().enumerate().filter_map(|(i, step)| {
            Some((format!("{}:step{}", self.id, i + 1), step.visual.as_ref()?))
        })
    }
}

/// One step of a scenario: a time, an event and the expectations after it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScenarioStep {
    #[serde(default)]
    pub at_ms: Option<i64>,
    #[serde(default)]
    pub event: Option<Value>,
    #[serde(default)]
    pub expect: Vec<Expectation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual: Option<VisualCue>,
}

/// One approved scenario with a stable id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Scenario {
    pub id: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub seed: Option<u64>,
    pub steps: Vec<ScenarioStep>,
}

/// What one scenario run produced.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScenarioReport {
    pub scenario_id: String,
    pub ok: bool,
    pub failures: Vec<String>,
    pub calls: Vec<RecordedCall>,
    pub final_state: Value,
    /// States seen after each scenario step, used to fork preview states.
    #[serde(skip)]
    pub states: Vec<(String, Value)>,
}

/// The simulated host: seeded answers, no process boundary.
pub struct TestHost {
    seed: u64,
    random: Mutex<DeterministicRandom>,
    calls: Mutex<Vec<RecordedCall>>,
    counters: Mutex<BTreeMap<String, u64>>,
    events: Mutex<std::collections::VecDeque<Value>>,
    polls: Mutex<Vec<Value>>,
    predictions: Mutex<Vec<Value>>,
}

impl TestHost {
    /// A host whose answers depend only on `seed`.
    pub fn new(seed: u64) -> Self {
        Self {
            seed,
            random: Mutex::new(DeterministicRandom::new(seed)),
            calls: Mutex::new(Vec::new()),
            counters: Mutex::new(BTreeMap::new()),
            events: Mutex::default(),
            polls: Mutex::default(),
            predictions: Mutex::default(),
        }
    }

    pub(crate) fn remember_twitch(&self, kind: &str, payload: &Value) {
        let mut events = self.events.lock().unwrap_or_else(|e| e.into_inner());
        if events.len() >= 40 {
            events.pop_front();
        }
        let mut event = json!({"kind": kind, "payload": payload});
        for key in ["id", "userId", "userName", "amount", "atMs"] {
            if let Some(value) = payload.get(key) {
                event[key] = value.clone();
            }
        }
        events.push_back(event);
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn take_calls(&self) -> Vec<RecordedCall> {
        std::mem::take(&mut *self.calls.lock().unwrap_or_else(|e| e.into_inner()))
    }

    fn next_id(&self, prefix: &str) -> String {
        let mut counters = self
            .counters
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let entry = counters.entry(prefix.to_string()).or_insert(0);
        *entry += 1;
        format!("sim-{prefix}-{entry}")
    }

    fn next_f64(&self) -> f64 {
        self.random
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .next_f64()
    }
}

impl SimulationHost for TestHost {
    fn seed(&self) -> u64 {
        self.seed
    }

    fn simulate(&self, effect: &HostEffect, at_ms: i64) -> Result<Value, SimulationError> {
        let binding = effect.binding().to_string();
        let args = serde_json::to_value(effect).unwrap_or(Value::Null);
        self.calls
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .push(RecordedCall {
                binding: binding.clone(),
                args,
                at_ms,
            });

        let answer = match effect {
            HostEffect::ChatSend { text, .. } => json!({
                "sent": true,
                "messageId": self.next_id("chat"),
                "length": text.chars().count(),
            }),
            HostEffect::TtsSpeak { text, .. } => json!({
                "spoken": true,
                "clipId": self.next_id("clip"),
                "durationMs": text.chars().count() as i64 * 60,
            }),
            HostEffect::LlmComplete { prompt, .. } => json!({
                "text": format!("simulated completion {}", self.next_id("llm")),
                "finishReason": "stop",
                "usage": {
                    "promptTokens": prompt.chars().count() as i64,
                    "completionTokens": 8,
                },
            }),
            HostEffect::ObsRead { .. } => json!({
                "connected": false,
                "scene": "simulated",
                "scenes": ["simulated"],
                "inputs": [],
            }),
            HostEffect::ObsWrite {
                target, operation, ..
            } => json!({
                "ok": true,
                "target": target,
                "operation": operation,
            }),
            HostEffect::ObsStreamStop => json!({ "ok": true }),
            HostEffect::SceneCommand { .. } => json!({ "accepted": true }),
            HostEffect::SceneDraw { scene_id, .. } => json!({
                "accepted": true,
                "generation": self.next_id("scene"),
                "sceneId": scene_id,
            }),
            HostEffect::SceneBatch { summary, .. } => json!({
                "accepted": true,
                "summary": summary,
            }),
            HostEffect::AudioPlay { asset, .. } => json!({
                "played": true,
                "code": "played",
                "cue": asset,
            }),
            HostEffect::Twitch { binding, args }
                if binding == "twitch.poll.manage" || binding == "twitch.prediction.manage" =>
            {
                return self.manage_activity(binding, args);
            }
            HostEffect::Twitch { binding, args } => self.simulate_twitch(binding, args),
            HostEffect::SetState { .. }
            | HostEffect::Emit { .. }
            | HostEffect::ControlUpdate { .. } => Value::Null,
        };
        Ok(answer)
    }

    fn calls(&self) -> Vec<RecordedCall> {
        self.calls
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone()
    }
}

impl TestHost {
    fn manage_activity(&self, binding: &str, args: &Value) -> Result<Value, SimulationError> {
        let poll = binding == "twitch.poll.manage";
        let mut records = if poll { &self.polls } else { &self.predictions }
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let invalid = |message: &str| SimulationError::new("invalid_request", message);
        let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
        let action = text("action").to_ascii_lowercase();
        if matches!(action.as_str(), "read" | "list") {
            return Ok(if poll {
                json!({"polls":*records})
            } else {
                json!({"predictions":*records})
            });
        }
        let id = text(if poll { "pollId" } else { "predictionId" });
        if id.is_empty() && matches!(action.as_str(), "" | "create") {
            let title = if poll || !text("title").is_empty() {
                text("title")
            } else {
                text("question")
            };
            let names = args[if poll { "options" } else { "outcomes" }]
                .as_array()
                .ok_or_else(|| invalid("missing choices"))?;
            if title.trim().is_empty()
                || names.len() < 2
                || names
                    .iter()
                    .any(|name| name.as_str().is_none_or(|s| s.trim().is_empty()))
            {
                return Err(invalid("a title and at least two choices are required"));
            }
            let id = self.next_id(if poll { "poll" } else { "prediction" });
            let choices: Vec<_> = names
                .iter()
                .enumerate()
                .map(|(i, name)| json!({"id":format!("{id}-{}",i+1),"title":name}))
                .collect();
            let mut record = json!({"id":id,"title":title,"status":"ACTIVE"});
            record[if poll { "choices" } else { "outcomes" }] = json!(choices);
            records.push(record);
            let mut result = json!({"id":id,"state":"open","status":"ACTIVE"});
            if !poll {
                result["outcomes"] = json!(choices);
            }
            return Ok(result);
        }
        let record = records
            .iter_mut()
            .find(|r| r["id"] == id)
            .ok_or_else(|| invalid("unknown poll or prediction id"))?;
        let status = text("status").to_ascii_lowercase();
        let op = if status.is_empty() {
            action.as_str()
        } else {
            status.as_str()
        };
        let (status, state) = match (poll, op) {
            (true, "archive" | "archived") => ("ARCHIVED", "archived"),
            (true, "" | "end" | "terminate" | "terminated") => ("TERMINATED", "closed"),
            (false, "lock" | "locked") => ("LOCKED", "locked"),
            (false, "cancel" | "canceled" | "cancelled") => ("CANCELED", "closed"),
            (false, "" | "end" | "resolve" | "resolved") => ("RESOLVED", "closed"),
            _ => return Err(invalid("unknown activity action")),
        };
        if record["status"] != "ACTIVE"
            && !(record["status"] == "LOCKED" && status != "LOCKED"
                || record["status"] == "TERMINATED" && status == "ARCHIVED")
        {
            return Err(invalid("invalid activity transition"));
        }
        let mut result = json!({"id":id,"status":status,"state":state});
        if status == "RESOLVED" {
            let winner = text("winningOutcomeId");
            if !record["outcomes"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["id"] == winner))
            {
                return Err(invalid(
                    "winningOutcomeId must identify a prediction outcome",
                ));
            }
            record["winning_outcome_id"] = json!(winner);
            result["winningOutcomeId"] = json!(winner);
        }
        record["status"] = json!(status);
        Ok(result)
    }

    fn simulate_twitch(&self, binding: &str, args: &Value) -> Value {
        match binding {
            "twitch.chat.read" => {
                let limit = args
                    .get("limit")
                    .and_then(Value::as_i64)
                    .unwrap_or(1)
                    .clamp(0, 32);
                let messages: Vec<Value> = (0..limit)
                    .map(|index| {
                        json!({
                            "id": self.next_id("twitch-chat"),
                            "author": format!("sim-viewer-{index}"),
                            "authorId": format!("sim-viewer-{index}"),
                            "body": "simulated message",
                            "atMs": 0,
                        })
                    })
                    .collect();
                json!({ "messages": messages })
            }
            "twitch.chat.send" => json!({
                "sent": true,
                "messageId": self.next_id("twitch-send"),
            }),
            "twitch.stream.read" => json!({
                "online": false,
                "title": "simulated stream",
                "viewers": self.next_f64() * 100.0,
            }),
            "twitch.events.read" => {
                let kind = args
                    .get("kind")
                    .and_then(Value::as_str)
                    .or_else(|| args.as_str());
                let events = self.events.lock().unwrap_or_else(|e| e.into_inner());
                Value::Array(
                    events
                        .iter()
                        .filter(|event| {
                            kind.is_none_or(|filter| {
                                event["kind"]
                                    .as_str()
                                    .is_some_and(|k| k.eq_ignore_ascii_case(filter))
                            })
                        })
                        .cloned()
                        .collect(),
                )
            }
            "twitch.points.manage" => json!({
                "granted": true,
                "balance": 0,
            }),
            _ => Value::Null,
        }
    }
}

/// Runs approved scenarios against a bundled logic script.
pub struct ScenarioRunner {
    config: RunnerConfig,
    grants: GrantSet,
}

impl ScenarioRunner {
    /// A runner without grants; callers pass the manifest permissions explicitly.
    pub fn new(config: RunnerConfig) -> Self {
        Self {
            config,
            grants: GrantSet::empty(),
        }
    }

    /// Uses an explicit grant set instead of the permissive default.
    pub fn with_grants(mut self, grants: GrantSet) -> Self {
        self.grants = grants;
        self
    }

    /// Parses `logic.test.ts` and runs every scenario it declares.
    pub fn run_source(
        &self,
        bundle: &LogicBundle,
        source: &str,
    ) -> Result<Vec<ScenarioReport>, ScenarioError> {
        let scenarios = parse_scenarios(source)?;
        Ok(self.run_bundle(bundle, &scenarios))
    }

    /// Runs scenarios against a bundle, one fresh runner per scenario.
    pub fn run_bundle(&self, bundle: &LogicBundle, scenarios: &[Scenario]) -> Vec<ScenarioReport> {
        scenarios
            .iter()
            .map(|scenario| self.run_one(bundle, scenario))
            .collect()
    }

    fn run_one(&self, bundle: &LogicBundle, scenario: &Scenario) -> ScenarioReport {
        let seed = scenario.seed.unwrap_or(self.config.random_seed);
        let mut config = self.config.clone();
        config.instance_id = format!("{}-{}", self.config.instance_id, scenario.id);
        config.clock_seed = 0;
        config.random_seed = seed;
        config.test_mode = true;

        let host = Arc::new(TestHost::new(seed));
        let mut runner = PsychoRunner::new().with_simulation_host(host.clone());
        let mut failures: Vec<String> = Vec::new();

        if let Err(error) = runner.load(bundle, &config, &self.grants) {
            failures.push(format!("load failed: {}", error.tag()));
            return ScenarioReport {
                scenario_id: scenario.id.clone(),
                ok: false,
                failures,
                calls: host.calls(),
                final_state: Value::Null,
                states: Vec::new(),
            };
        }
        if let Err(error) = runner.start() {
            failures.push(format!("start failed: {}", error.tag()));
            let _ = runner.stop();
            return ScenarioReport {
                scenario_id: scenario.id.clone(),
                ok: false,
                failures,
                calls: host.calls(),
                final_state: runner.state(),
                states: Vec::new(),
            };
        }

        let mut clock = config.clock_seed as i64;
        let mut states: Vec<(String, Value)> = Vec::new();
        for (index, step) in scenario.steps.iter().enumerate() {
            if let Some(at_ms) = step.at_ms {
                clock = at_ms;
                if !advance_clock(&mut runner, at_ms, index, &mut failures) {
                    break;
                }
            }
            if let Some(event) = &step.event {
                match host_event_from_sdk(event, clock) {
                    Ok(host_event) => {
                        if let HostEvent::Twitch { kind, payload } = &host_event {
                            host.remember_twitch(kind, payload);
                        }
                        if let Err(error) = runner.push_event(host_event) {
                            failures.push(format!("step {index}: {}", error.tag()));
                            break;
                        }
                    }
                    Err(error) => {
                        failures.push(format!("step {index}: {}", error.message));
                        break;
                    }
                }
            }
            if let Err(error) = runner.tick(clock) {
                failures.push(format!("step {index}: tick failed: {}", error.tag()));
                break;
            }
            let state = runner.state();
            if !state.is_null() {
                states.push((format!("{}:step{}", scenario.id, index + 1), state.clone()));
            }
            for expectation in &step.expect {
                if let Some(failure) = check_expectation(&state, expectation) {
                    failures.push(format!("step {index}: {failure}"));
                }
            }
        }

        let final_state = runner.state();
        if !final_state.is_null() && !states.last().is_some_and(|(_, last)| last == &final_state) {
            states.push((format!("{}:final", scenario.id), final_state.clone()));
        }
        let _ = runner.stop();
        ScenarioReport {
            scenario_id: scenario.id.clone(),
            ok: failures.is_empty(),
            failures,
            calls: host.calls(),
            final_state,
            states,
        }
    }
}

/// The most timer wakeups one scenario step may run before the logic is treated as looping.
const MAX_TIMER_WAKEUPS: usize = 4_096;

pub(crate) fn advance_clock(
    runner: &mut PsychoRunner,
    target_ms: i64,
    step: usize,
    failures: &mut Vec<String>,
) -> bool {
    let mut wakeups = 0usize;
    while let Some(deadline) = runner.next_timer_ms() {
        if deadline > target_ms {
            break;
        }
        if wakeups >= MAX_TIMER_WAKEUPS {
            failures.push(format!(
                "step {step}: the logic scheduled more than {MAX_TIMER_WAKEUPS} timer wakeups before {target_ms}ms"
            ));
            return false;
        }
        wakeups += 1;
        if let Err(error) = runner.tick(deadline) {
            failures.push(format!(
                "step {step}: tick at {deadline}ms failed: {}",
                error.tag()
            ));
            return false;
        }
    }
    if let Err(error) = runner.tick(target_ms) {
        failures.push(format!("step {step}: tick failed: {}", error.tag()));
        return false;
    }
    true
}

pub(crate) fn check_expectation(state: &Value, expectation: &Expectation) -> Option<String> {
    let found = read_path(state, &expectation.path);
    if let Some(exists) = expectation.exists
        && found.is_some() != exists
    {
        return Some(format!("expected {} to exist = {exists}", expectation.path));
    }
    if let Some(expected) = &expectation.equals {
        match found {
            Some(actual) if actual == expected => {}
            Some(actual) => {
                return Some(format!(
                    "expected {} to equal {expected} but it was {actual}",
                    expectation.path
                ));
            }
            None => {
                return Some(format!(
                    "expected {} to equal {expected} but the path is missing",
                    expectation.path
                ));
            }
        }
    }
    if let Some(gt) = expectation.gt {
        match found.and_then(Value::as_f64) {
            Some(actual) if actual > gt => {}
            Some(actual) => {
                return Some(format!(
                    "expected {} to be greater than {gt} but it was {actual}",
                    expectation.path
                ));
            }
            None => {
                return Some(format!(
                    "expected {} to be a number greater than {gt}",
                    expectation.path
                ));
            }
        }
    }
    if let Some(lt) = expectation.lt {
        match found.and_then(Value::as_f64) {
            Some(actual) if actual < lt => {}
            Some(actual) => {
                return Some(format!(
                    "expected {} to be less than {lt} but it was {actual}",
                    expectation.path
                ));
            }
            None => {
                return Some(format!(
                    "expected {} to be a number less than {lt}",
                    expectation.path
                ));
            }
        }
    }
    None
}

/// Converts an authored event into the host event the runner queues.
pub fn host_event_from_sdk(value: &Value, at_ms: i64) -> Result<HostEvent, ScenarioError> {
    let kind = value
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| ScenarioError::new("goofs_scenario_event", "an event needs a type"))?;
    match kind {
        "chat" => {
            let message = value.get("message").ok_or_else(|| {
                ScenarioError::new("goofs_scenario_event", "a chat event needs a message")
            })?;
            Ok(HostEvent::Chat {
                channel: message
                    .get("channel")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                user: message
                    .get("author")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                text: message
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                id: message
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                badges: message
                    .get("badges")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default(),
                is_mod: message
                    .get("isMod")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                is_subscriber: message
                    .get("isSubscriber")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                author_id: message
                    .get("authorId")
                    .or_else(|| message.get("author_id"))
                    .and_then(Value::as_str)
                    .filter(|value| !value.is_empty())
                    .map(str::to_string),
                subscription_tier: message
                    .get("subscriptionTier")
                    .or_else(|| message.get("subscription_tier"))
                    .and_then(Value::as_u64)
                    .and_then(|tier| u8::try_from(tier).ok())
                    .filter(|tier| (1..=3).contains(tier)),
            })
        }
        "control" => Ok(HostEvent::Control {
            id: value
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ScenarioError::new("goofs_scenario_event", "a control event needs an id")
                })?
                .to_string(),
            value: value.get("value").cloned().unwrap_or(Value::Null),
        }),
        "timer" => Ok(HostEvent::Timer {
            now_ms: at_ms,
            id: value.get("id").and_then(Value::as_str).map(str::to_string),
        }),
        "tick" => Ok(HostEvent::Tick { now_ms: at_ms }),
        "scene" => Ok(HostEvent::Scene {
            spec: json!({
                "sceneId": value.get("sceneId").cloned().unwrap_or(Value::Null),
                "generation": value.get("generation").cloned().unwrap_or(json!(0)),
            }),
        }),
        "custom"
            if value["name"]
                .as_str()
                .is_some_and(|name| name.starts_with("twitch.")) =>
        {
            let kind = value["name"]
                .as_str()
                .unwrap_or_default()
                .trim_start_matches("twitch.")
                .to_owned();
            let mut payload = value["payload"].clone();
            if let Some(fields) = payload.as_object_mut() {
                fields.entry("atMs").or_insert(json!(at_ms));
                fields
                    .entry("id")
                    .or_insert_with(|| json!(format!("sim-{kind}-{at_ms}")));
                if kind == "redemption" {
                    let id = fields.get("redemptionId").unwrap_or(&fields["id"]).clone();
                    fields.insert("id".into(), id.clone());
                    fields.insert("redemptionId".into(), id);
                    fields.entry("userInput").or_insert(json!(""));
                }
            }
            Ok(HostEvent::Twitch { kind, payload })
        }
        "custom" => Ok(HostEvent::Custom {
            name: value
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ScenarioError::new("goofs_scenario_event", "a custom event needs a name")
                })?
                .to_string(),
            payload: value.get("payload").cloned().unwrap_or(Value::Null),
        }),
        other => Err(ScenarioError::new(
            "goofs_scenario_event",
            format!("unsupported event type {other}"),
        )),
    }
}

/// Reads scenarios from a JSON value.
pub fn scenarios_from_json(value: &Value) -> Result<Vec<Scenario>, ScenarioError> {
    let items = value
        .as_array()
        .ok_or_else(|| ScenarioError::new("goofs_scenario_shape", "scenarios must be an array"))?;
    items.iter().map(scenario_from_value).collect()
}

fn scenario_from_value(value: &Value) -> Result<Scenario, ScenarioError> {
    let object = value.as_object().ok_or_else(|| {
        ScenarioError::new("goofs_scenario_shape", "a scenario must be an object")
    })?;
    let id = object
        .get("id")
        .or_else(|| object.get("name"))
        .and_then(Value::as_str)
        .ok_or_else(|| ScenarioError::new("goofs_scenario_shape", "a scenario needs an id"))?
        .to_string();
    if id.is_empty() || id.chars().count() > 64 {
        return Err(ScenarioError::new(
            "goofs_scenario_shape",
            "a scenario id must be 1..=64 characters",
        ));
    }
    let description = object
        .get("description")
        .or_else(|| object.get("title"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let seed = object.get("seed").and_then(Value::as_u64);

    let raw_steps = object
        .get("steps")
        .or_else(|| object.get("events"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut steps = Vec::with_capacity(raw_steps.len());
    for raw in &raw_steps {
        steps.push(step_from_value(raw)?);
    }
    Ok(Scenario {
        id,
        description,
        seed,
        steps,
    })
}

fn step_from_value(value: &Value) -> Result<ScenarioStep, ScenarioError> {
    let object = value
        .as_object()
        .ok_or_else(|| ScenarioError::new("goofs_scenario_shape", "a step must be an object"))?;
    let at_ms = object
        .get("atMs")
        .or_else(|| object.get("at_ms"))
        .and_then(Value::as_i64);
    let event = if object.contains_key("event") {
        object.get("event").cloned()
    } else if object.contains_key("type") {
        Some(value.clone())
    } else {
        None
    };
    let mut expect = Vec::new();
    if let Some(items) = object.get("expect").and_then(Value::as_array) {
        for item in items {
            let expectation = item.as_object().ok_or_else(|| {
                ScenarioError::new("goofs_scenario_shape", "an expectation must be an object")
            })?;
            let path = expectation
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ScenarioError::new("goofs_scenario_shape", "an expectation needs a path")
                })?
                .to_string();
            expect.push(Expectation {
                path,
                equals: expectation.get("equals").cloned(),
                exists: expectation.get("exists").and_then(Value::as_bool),
                gt: expectation.get("gt").and_then(Value::as_f64),
                lt: expectation.get("lt").and_then(Value::as_f64),
            });
        }
    }
    let visual = object
        .get("visual")
        .map(|value| {
            let cue: VisualCue = serde_json::from_value(value.clone()).map_err(|e| {
                ScenarioError::new("goofs_scenario_shape", format!("invalid visual cue: {e}"))
            })?;
            if cue.text.trim().is_empty()
                || cue.text.len() > 256
                || cue.color.as_ref().is_some_and(|s| {
                    s.len() != 7
                        || !s.starts_with('#')
                        || !s.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
                })
            {
                return Err(ScenarioError::new(
                    "goofs_scenario_shape",
                    "visual needs short visible text and optional #RRGGBB color",
                ));
            }
            Ok(cue)
        })
        .transpose()?;
    Ok(ScenarioStep {
        visual,
        at_ms,
        event,
        expect,
    })
}

/// Parses the scenarios a `logic.test.ts` exports as a bounded literal.
pub fn parse_scenarios(source: &str) -> Result<Vec<Scenario>, ScenarioError> {
    let start = find_literal_start(source)?;
    let mut parser = LiteralParser::new(&source[start..]);
    let value = parser.parse_value()?;
    scenarios_from_json(&value)
}

fn find_literal_start(source: &str) -> Result<usize, ScenarioError> {
    for marker in ["export const scenarios", "export default", "scenarios"] {
        if let Some(index) = source.find(marker) {
            let rest = &source[index + marker.len()..];
            if let Some(offset) = rest.find('[') {
                return Ok(index + marker.len() + offset);
            }
        }
    }
    Err(ScenarioError::new(
        "goofs_scenario_shape",
        "no exported scenario array was found",
    ))
}

struct LiteralParser {
    chars: Vec<char>,
    pos: usize,
    depth: usize,
}

const MAX_LITERAL_DEPTH: usize = 16;
const MAX_LITERAL_ITEMS: usize = 4_096;

impl LiteralParser {
    fn new(text: &str) -> Self {
        Self {
            chars: text.chars().collect(),
            pos: 0,
            depth: 0,
        }
    }

    fn peek(&self) -> Option<char> {
        self.chars.get(self.pos).copied()
    }

    fn bump(&mut self) -> Option<char> {
        let ch = self.peek();
        if ch.is_some() {
            self.pos += 1;
        }
        ch
    }

    fn skip_trivia(&mut self) {
        loop {
            match self.peek() {
                Some(ch) if ch.is_whitespace() => {
                    self.pos += 1;
                }
                Some('/') if self.chars.get(self.pos + 1) == Some(&'/') => {
                    while let Some(ch) = self.bump() {
                        if ch == '\n' {
                            break;
                        }
                    }
                }
                Some('/') if self.chars.get(self.pos + 1) == Some(&'*') => {
                    self.pos += 2;
                    while self.pos < self.chars.len() {
                        if self.chars[self.pos] == '*' && self.chars.get(self.pos + 1) == Some(&'/')
                        {
                            self.pos += 2;
                            break;
                        }
                        self.pos += 1;
                    }
                }
                _ => return,
            }
        }
    }

    fn parse_value(&mut self) -> Result<Value, ScenarioError> {
        self.skip_trivia();
        if self.depth > MAX_LITERAL_DEPTH {
            return Err(ScenarioError::new(
                "goofs_scenario_shape",
                "the scenario literal is nested too deeply",
            ));
        }
        match self.peek() {
            Some('{') => self.parse_object(),
            Some('[') => self.parse_array(),
            Some('"') | Some('\'') | Some('`') => {
                let quote = self.bump().unwrap_or('"');
                Ok(Value::String(self.parse_string(quote)?))
            }
            Some(ch) if ch == '-' || ch.is_ascii_digit() => self.parse_number(),
            Some(ch) if ch.is_ascii_alphabetic() || ch == '_' || ch == '$' => {
                let ident = self.parse_identifier();
                match ident.as_str() {
                    "true" => Ok(Value::Bool(true)),
                    "false" => Ok(Value::Bool(false)),
                    "null" | "undefined" => Ok(Value::Null),
                    other => Err(ScenarioError::new(
                        "goofs_scenario_shape",
                        format!("the scenario literal uses an unsupported expression: {other}"),
                    )),
                }
            }
            Some(ch) => Err(ScenarioError::new(
                "goofs_scenario_shape",
                format!("the scenario literal uses an unsupported token: {ch}"),
            )),
            None => Err(ScenarioError::new(
                "goofs_scenario_shape",
                "the scenario literal ends early",
            )),
        }
    }

    fn parse_object(&mut self) -> Result<Value, ScenarioError> {
        self.bump();
        self.depth += 1;
        let mut map = serde_json::Map::new();
        let mut items = 0usize;
        loop {
            self.skip_trivia();
            match self.peek() {
                Some('}') => {
                    self.bump();
                    break;
                }
                None => {
                    return Err(ScenarioError::new(
                        "goofs_scenario_shape",
                        "an object literal is not closed",
                    ));
                }
                _ => {}
            }
            let key = match self.peek() {
                Some('"') | Some('\'') | Some('`') => {
                    let quote = self.bump().unwrap_or('"');
                    self.parse_string(quote)?
                }
                Some(ch) if ch.is_ascii_alphanumeric() || ch == '_' || ch == '$' => {
                    self.parse_identifier()
                }
                _ => {
                    return Err(ScenarioError::new(
                        "goofs_scenario_shape",
                        "an object key must be an identifier or a string",
                    ));
                }
            };
            self.skip_trivia();
            if self.bump() != Some(':') {
                return Err(ScenarioError::new(
                    "goofs_scenario_shape",
                    "an object key needs a colon",
                ));
            }
            let value = self.parse_value()?;
            map.insert(key, value);
            items += 1;
            if items > MAX_LITERAL_ITEMS {
                return Err(ScenarioError::new(
                    "goofs_scenario_shape",
                    "the scenario literal has too many fields",
                ));
            }
            self.skip_type_clause()?;
            self.skip_trivia();
            match self.peek() {
                Some(',') => {
                    self.bump();
                }
                Some('}') => {
                    self.bump();
                    break;
                }
                _ => {
                    return Err(ScenarioError::new(
                        "goofs_scenario_shape",
                        "an object literal needs a comma or a closing brace",
                    ));
                }
            }
        }
        self.depth -= 1;
        Ok(Value::Object(map))
    }

    fn parse_array(&mut self) -> Result<Value, ScenarioError> {
        self.bump();
        self.depth += 1;
        let mut items = Vec::new();
        loop {
            self.skip_trivia();
            match self.peek() {
                Some(']') => {
                    self.bump();
                    break;
                }
                None => {
                    return Err(ScenarioError::new(
                        "goofs_scenario_shape",
                        "an array literal is not closed",
                    ));
                }
                _ => {}
            }
            items.push(self.parse_value()?);
            if items.len() > MAX_LITERAL_ITEMS {
                return Err(ScenarioError::new(
                    "goofs_scenario_shape",
                    "the scenario literal has too many items",
                ));
            }
            self.skip_type_clause()?;
            self.skip_trivia();
            match self.peek() {
                Some(',') => {
                    self.bump();
                }
                Some(']') => {
                    self.bump();
                    break;
                }
                _ => {
                    return Err(ScenarioError::new(
                        "goofs_scenario_shape",
                        "an array literal needs a comma or a closing bracket",
                    ));
                }
            }
        }
        self.depth -= 1;
        Ok(Value::Array(items))
    }

    fn skip_type_clause(&mut self) -> Result<(), ScenarioError> {
        let save = self.pos;
        self.skip_trivia();
        let ident = match self.peek() {
            Some(ch) if ch.is_ascii_alphabetic() => self.parse_identifier(),
            _ => {
                self.pos = save;
                return Ok(());
            }
        };
        if ident != "as" && ident != "satisfies" {
            self.pos = save;
            return Ok(());
        }
        let mut depth = 0i32;
        while let Some(ch) = self.peek() {
            match ch {
                '<' | '(' | '[' | '{' => {
                    depth += 1;
                    self.bump();
                }
                '>' | ')' | ']' | '}' => {
                    if depth == 0 {
                        break;
                    }
                    depth -= 1;
                    self.bump();
                }
                ',' if depth == 0 => break,
                _ => {
                    self.bump();
                }
            }
        }
        Ok(())
    }

    fn parse_string(&mut self, quote: char) -> Result<String, ScenarioError> {
        let mut out = String::new();
        loop {
            match self.bump() {
                None => {
                    return Err(ScenarioError::new(
                        "goofs_scenario_shape",
                        "a string literal is not closed",
                    ));
                }
                Some(ch) if ch == quote => break,
                Some('\\') => match self.bump() {
                    Some('n') => out.push('\n'),
                    Some('t') => out.push('\t'),
                    Some('r') => out.push('\r'),
                    Some('b') => out.push('\u{8}'),
                    Some('f') => out.push('\u{c}'),
                    Some('u') => {
                        let mut code = String::new();
                        for _ in 0..4 {
                            if let Some(digit) = self.bump() {
                                code.push(digit);
                            }
                        }
                        let value = u32::from_str_radix(&code, 16).map_err(|_| {
                            ScenarioError::new(
                                "goofs_scenario_shape",
                                "a string escape is not valid",
                            )
                        })?;
                        if let Some(ch) = char::from_u32(value) {
                            out.push(ch);
                        }
                    }
                    Some(other) => out.push(other),
                    None => {
                        return Err(ScenarioError::new(
                            "goofs_scenario_shape",
                            "a string literal ends inside an escape",
                        ));
                    }
                },
                Some('$') if quote == '`' && self.peek() == Some('{') => {
                    return Err(ScenarioError::new(
                        "goofs_scenario_shape",
                        "a scenario literal may not interpolate",
                    ));
                }
                Some(ch) => out.push(ch),
            }
            if out.chars().count() > 8_192 {
                return Err(ScenarioError::new(
                    "goofs_scenario_shape",
                    "a string literal is too long",
                ));
            }
        }
        Ok(out)
    }

    fn parse_number(&mut self) -> Result<Value, ScenarioError> {
        let start = self.pos;
        if self.peek() == Some('-') {
            self.bump();
        }
        let mut seen_digit = false;
        while let Some(ch) = self.peek() {
            if ch.is_ascii_digit() {
                seen_digit = true;
                self.bump();
            } else if ch == '.' || ch == 'e' || ch == 'E' || ch == '+' || ch == '-' {
                self.bump();
            } else {
                break;
            }
        }
        if !seen_digit {
            return Err(ScenarioError::new(
                "goofs_scenario_shape",
                "a number literal is not valid",
            ));
        }
        let text: String = self.chars[start..self.pos].iter().collect();
        if let Ok(parsed) = text.parse::<i64>() {
            return Ok(Value::Number(parsed.into()));
        }
        let parsed: f64 = text.parse().map_err(|_| {
            ScenarioError::new("goofs_scenario_shape", "a number literal is not valid")
        })?;
        serde_json::Number::from_f64(parsed)
            .map(Value::Number)
            .ok_or_else(|| {
                ScenarioError::new("goofs_scenario_shape", "a number literal is not finite")
            })
    }

    fn parse_identifier(&mut self) -> String {
        let start = self.pos;
        while let Some(ch) = self.peek() {
            if ch.is_ascii_alphanumeric() || ch == '_' || ch == '$' {
                self.bump();
            } else {
                break;
            }
        }
        self.chars[start..self.pos].iter().collect()
    }
}

/// The error a scenario run reports when the runner itself fails.
pub fn runner_failure(error: &RunnerError) -> String {
    error.tag().to_string()
}
