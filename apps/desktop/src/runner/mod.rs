//! The goof runner boundary. A runner owns one compiled logic bundle, the host bindings it may call and the durable
//! state it keeps. The host checks grants at every outward binding invocation.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

use crate::contract::fingerprint;

pub mod bindings;
pub mod checkpoint;
pub mod commands;
pub mod events;
pub mod psycho;
pub mod scene;
pub mod sim;

pub use bindings::{BINDINGS, BindingDescriptor, BindingError};
pub use checkpoint::{
    CHECKPOINT_MAGIC, CHECKPOINT_VERSION, CheckpointEnvelope, ReplayEntry, ReplayLog,
};
pub use commands::{
    CommandArgDef, CommandArgKind, CommandDef, CommandError, CommandEvent, CommandSet,
};
pub use events::{
    DeterministicRandom, EventQueue, QueuedEvent, SeededClock, TaskError, TaskInfo, TaskTable,
    TimerEntry, TimerSet,
};
pub use psycho::PsychoRunner;
pub use scene::{GfsbEntity, GfsbFrame, GfsbOp, SceneError, SceneSummary};
pub use sim::{
    Expectation, Scenario, ScenarioError, ScenarioReport, ScenarioRunner, ScenarioStep, TestHost,
};

/// Failures of the runner.
#[derive(Debug, Error)]
pub enum RunnerError {
    #[error("runner holds no loaded bundle")]
    NotLoaded,
    #[error("runner failed to load the bundle: {0}")]
    Load(String),
    #[error("runner step failed: {0}")]
    Step(String),
    #[error("runner limit exceeded: {0}")]
    Limit(String),
    #[error("runner denied the call: {0}")]
    Denied(String),
    #[error("runner snapshot does not match this build")]
    IncompatibleSnapshot,
    #[error("runner error: {0}")]
    Other(String),
}

impl RunnerError {
    /// The stable tag of the failure, the same string the program sees in a thrown error.
    pub fn tag(&self) -> &'static str {
        match self {
            Self::NotLoaded => "goofs_not_loaded",
            Self::Load(_) => "goofs_load_failed",
            Self::Step(_) => "goofs_step_failed",
            Self::Limit(_) => "goofs_limit_exceeded",
            Self::Denied(_) => "goofs_denied",
            Self::IncompatibleSnapshot => "goofs_incompatible_snapshot",
            Self::Other(_) => "goofs_internal",
        }
    }

    /// Whether the host may retry the same call.
    pub fn retryable(&self) -> bool {
        matches!(self, Self::Limit(_))
    }
}

/// The effect a permission rule or grant carries.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PermissionEffect {
    Allow,
    Ask,
    Deny,
}

/// One ordered permission rule.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionRule {
    pub action: String,
    pub resource: String,
    pub effect: PermissionEffect,
}

impl PermissionRule {
    /// Whether the rule covers an action and resource.
    pub fn matches(&self, action: &str, resource: &str) -> bool {
        matches_pattern(&self.action, action) && matches_pattern(&self.resource, resource)
    }
}

/// A saved approval for one action and resource.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PermissionGrant {
    pub action: String,
    pub resource: String,
    pub effect: PermissionEffect,
}

impl PermissionGrant {
    /// Whether the grant covers an action and resource.
    pub fn covers(&self, action: &str, resource: &str) -> bool {
        matches_pattern(&self.action, action) && matches_pattern(&self.resource, resource)
    }
}

/// The grants held for one goof, pinned to a package digest.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GrantSet {
    pub digest: Option<String>,
    pub grants: Vec<PermissionGrant>,
}

impl GrantSet {
    /// An empty grant set.
    pub fn empty() -> Self {
        Self::default()
    }

    /// A grant set for one digest.
    pub fn for_digest(digest: impl Into<String>) -> Self {
        Self {
            digest: Some(digest.into()),
            grants: Vec::new(),
        }
    }

    /// Adds a grant.
    pub fn allow(&mut self, action: impl Into<String>, resource: impl Into<String>) {
        self.grants.push(PermissionGrant {
            action: action.into(),
            resource: resource.into(),
            effect: PermissionEffect::Allow,
        });
    }

    /// Whether a grant covers an action and resource.
    pub fn covers(&self, action: &str, resource: &str) -> bool {
        self.grants
            .iter()
            .any(|grant| grant.covers(action, resource) && grant.effect == PermissionEffect::Allow)
    }
}

/// The decision of the capability gate.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GateDecision {
    Allow,
    Ask,
    Deny,
}

/// The authoritative capability gate of the host.
#[derive(Debug, Clone, Default)]
pub struct CapabilityGate {
    rules: Vec<PermissionRule>,
    grants: GrantSet,
}

impl CapabilityGate {
    /// Creates a gate from ordered rules and grants.
    pub fn new(rules: Vec<PermissionRule>, grants: GrantSet) -> Self {
        Self { rules, grants }
    }

    /// The ordered rules.
    pub fn rules(&self) -> &[PermissionRule] {
        &self.rules
    }

    /// The grants.
    pub fn grants(&self) -> &GrantSet {
        &self.grants
    }

    /// Decides an outward call. Deny wins over ask, ask wins over allow, and the default is deny.
    pub fn authorize(&self, action: &str, resource: &str) -> GateDecision {
        let mut effect = PermissionEffect::Deny;
        let mut denied = false;
        for rule in &self.rules {
            if rule.matches(action, resource) {
                denied |= rule.effect == PermissionEffect::Deny;
                effect = strongest(effect, rule.effect);
            }
        }
        if denied {
            return GateDecision::Deny;
        }
        if effect == PermissionEffect::Allow {
            return GateDecision::Allow;
        }
        if self.grants.covers(action, resource) {
            return GateDecision::Allow;
        }
        match effect {
            PermissionEffect::Ask => GateDecision::Ask,
            _ => GateDecision::Deny,
        }
    }

    /// Whether the call may run without an approval round trip.
    pub fn allows(&self, action: &str, resource: &str) -> bool {
        self.authorize(action, resource) == GateDecision::Allow
    }
}

fn strongest(left: PermissionEffect, right: PermissionEffect) -> PermissionEffect {
    let rank = |effect: PermissionEffect| match effect {
        PermissionEffect::Allow => 0,
        PermissionEffect::Ask => 1,
        PermissionEffect::Deny => 2,
    };
    if rank(right) > rank(left) {
        right
    } else {
        left
    }
}

fn matches_pattern(pattern: &str, value: &str) -> bool {
    if pattern == "*" {
        return true;
    }
    if let Some(prefix) = pattern.strip_suffix('*') {
        return value.starts_with(prefix);
    }
    pattern == value
}

/// An event the host pushes into a runner.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum HostEvent {
    Chat {
        channel: String,
        user: String,
        text: String,
        #[serde(default)]
        id: Option<String>,
        #[serde(default)]
        badges: Vec<String>,
        #[serde(default)]
        is_mod: bool,
        #[serde(default)]
        is_subscriber: bool,
        #[serde(default)]
        author_id: Option<String>,
        #[serde(default)]
        subscription_tier: Option<u8>,
    },
    Command {
        channel: String,
        user: String,
        command: CommandEvent,
    },
    Twitch {
        kind: String,
        payload: Value,
    },
    Obs {
        kind: String,
        payload: Value,
    },
    Timer {
        now_ms: i64,
        #[serde(default)]
        id: Option<String>,
    },
    Tick {
        now_ms: i64,
    },
    Control {
        id: String,
        value: Value,
    },
    Scene {
        spec: Value,
    },
    Custom {
        name: String,
        payload: Value,
    },
    Cancelled {
        task_id: String,
    },
}

impl HostEvent {
    /// The kind of the event, as the replay log and the task table name it.
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Chat { .. } => "chat",
            Self::Command { .. } => "command",
            Self::Twitch { .. } => "twitch",
            Self::Obs { .. } => "obs",
            Self::Timer { .. } => "timer",
            Self::Tick { .. } => "tick",
            Self::Control { .. } => "control",
            Self::Scene { .. } => "scene",
            Self::Custom { .. } => "custom",
            Self::Cancelled { .. } => "cancelled",
        }
    }
}

/// An effect a runner asks the host to perform.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum HostEffect {
    SetState {
        patch: Value,
    },
    Emit {
        event: String,
        payload: Value,
    },
    ChatSend {
        channel: String,
        text: String,
        #[serde(default)]
        reply_to: Option<String>,
    },
    TtsSpeak {
        text: String,
        #[serde(default)]
        voice: Option<String>,
        #[serde(default)]
        rate: Option<f64>,
        #[serde(default)]
        pitch: Option<f64>,
    },
    LlmComplete {
        prompt: String,
        #[serde(default)]
        system: Option<String>,
        #[serde(default)]
        model: Option<String>,
        #[serde(default)]
        max_tokens: Option<i64>,
        #[serde(default)]
        temperature: Option<f64>,
    },
    ObsWrite {
        target: String,
        operation: String,
        value: Value,
    },
    ObsRead {
        args: Value,
    },
    ObsStreamStop,
    Twitch {
        binding: String,
        args: Value,
    },
    SceneCommand {
        #[serde(default)]
        scene_id: String,
        command: goofs_protocol::SceneCommand,
    },
    SceneDraw {
        scene_id: String,
        spec: Value,
        #[serde(default)]
        generation: Option<i64>,
    },
    SceneBatch {
        scene_id: String,
        summary: Value,
        bytes_b64: String,
    },
    AudioPlay {
        asset: String,
        #[serde(default)]
        volume: Option<f64>,
        #[serde(default)]
        looped: Option<bool>,
        #[serde(default)]
        fade_ms: Option<i64>,
    },
    ControlUpdate {
        id: String,
        value: Value,
    },
}

impl HostEffect {
    /// The binding id the effect came from, or the host-internal name for host-owned effects.
    pub fn binding(&self) -> &'static str {
        match self {
            Self::SetState { .. } => "state.write",
            Self::Emit { .. } => "host.emit",
            Self::ChatSend { .. } => "chat.send",
            Self::TtsSpeak { .. } => "tts.speak",
            Self::LlmComplete { .. } => "llm.complete",
            Self::ObsWrite { .. } => "obs.write",
            Self::ObsRead { .. } => "obs.state.read",
            Self::ObsStreamStop => "obs.stream.stop",
            Self::Twitch { .. } => "twitch",
            Self::SceneCommand { .. } => "scene.emit",
            Self::SceneDraw { .. } => "scene.draw",
            Self::SceneBatch { .. } => "scene.batch",
            Self::AudioPlay { .. } => "audio.play",
            Self::ControlUpdate { .. } => "controls.update",
        }
    }

    /// Whether the effect leaves the process and needs the outer host to run it.
    pub fn is_outward(&self) -> bool {
        !matches!(
            self,
            Self::SetState { .. } | Self::Emit { .. } | Self::ControlUpdate { .. }
        )
    }
}

/// An effect waiting for the host, carrying its idempotency id.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingEffect {
    pub id: String,
    pub effect: HostEffect,
}

/// How the host settles an effect.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum EffectOutcome {
    Ok { value: Value },
    Error { tag: String, message: String },
}

impl EffectOutcome {
    /// A successful outcome.
    pub fn ok(value: Value) -> Self {
        Self::Ok { value }
    }

    /// A failed outcome with a stable tag.
    pub fn failed(tag: impl Into<String>, message: impl Into<String>) -> Self {
        Self::Error {
            tag: tag.into(),
            message: message.into(),
        }
    }
}

/// The limits a runner enforces.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct RunnerLimits {
    /// Host steps (events, binding calls and effects) one tick may spend.
    pub max_steps: u64,
    pub max_effects_per_tick: usize,
    pub max_string_len: usize,
    pub max_array_len: usize,
    pub max_object_fields: usize,
    /// Events one tick may deliver to the program.
    pub max_slice_len: usize,
    pub max_heap_bytes: u64,
    /// The longest a slice of program compute may run without awaiting the host.
    pub slice_ms: u64,
    pub max_queue_len: usize,
    pub max_pending_effects: usize,
    pub max_replay_entries: usize,
    pub max_source_bytes: usize,
    pub max_result_bytes: usize,
    pub max_value_depth: usize,
    pub max_batch_bytes: usize,
}

impl Default for RunnerLimits {
    fn default() -> Self {
        Self {
            max_steps: 1_000_000,
            max_effects_per_tick: 64,
            max_string_len: 65_536,
            max_array_len: 4_096,
            max_object_fields: 256,
            max_slice_len: 65_536,
            max_heap_bytes: 64 * 1024 * 1024,
            slice_ms: 1_000,
            max_queue_len: 1_024,
            max_pending_effects: 256,
            max_replay_entries: 4_096,
            max_source_bytes: 1_048_576,
            max_result_bytes: 1_048_576,
            max_value_depth: 32,
            max_batch_bytes: 4_194_304,
        }
    }
}

/// The configuration a runner is loaded with.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunnerConfig {
    pub instance_id: String,
    pub goof_id: String,
    pub build_id: String,
    pub clock_seed: u64,
    pub random_seed: u64,
    pub limits: RunnerLimits,
    pub test_mode: bool,
    #[serde(default)]
    pub(crate) pinned_arguments: Vec<String>,
    #[serde(skip)]
    pub(crate) triggers: crate::instances::setup::triggers::Gate,
    /// Bound on the concurrent event loops inside one VM.
    #[serde(default = "default_concurrency")]
    pub concurrency: u32,
}

fn default_concurrency() -> u32 {
    1
}

impl RunnerConfig {
    pub(crate) fn pin_studio(&mut self, defs: &Value, values: &Value) {
        self.pinned_arguments = crate::instances::pinned_arguments(defs);
        self.triggers = crate::instances::setup::triggers::Gate::new(defs, values);
    }

    /// A configuration with deterministic seeds.
    pub fn new(
        instance_id: impl Into<String>,
        goof_id: impl Into<String>,
        build_id: impl Into<String>,
    ) -> Self {
        Self {
            instance_id: instance_id.into(),
            goof_id: goof_id.into(),
            build_id: build_id.into(),
            clock_seed: 0,
            random_seed: 0,
            limits: RunnerLimits::default(),
            test_mode: false,
            pinned_arguments: Vec::new(),
            triggers: Default::default(),
            concurrency: 1,
        }
    }

    /// A configuration for a deterministic scenario run.
    pub fn for_test(
        instance_id: impl Into<String>,
        goof_id: impl Into<String>,
        build_id: impl Into<String>,
        seed: u64,
    ) -> Self {
        Self {
            clock_seed: 0,
            random_seed: seed,
            test_mode: true,
            ..Self::new(instance_id, goof_id, build_id)
        }
    }
}

/// The compiled logic bundle a runner executes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogicBundle {
    pub goof_id: String,
    pub build_id: String,
    pub source: String,
    pub fingerprint: String,
}

impl LogicBundle {
    /// Builds a bundle and computes its fingerprint.
    pub fn new(
        goof_id: impl Into<String>,
        build_id: impl Into<String>,
        source: impl Into<String>,
    ) -> Self {
        let source = source.into();
        let fingerprint = fingerprint(&Value::String(source.clone()));
        Self {
            goof_id: goof_id.into(),
            build_id: build_id.into(),
            source,
            fingerprint,
        }
    }
}

/// A restorable state of a runner.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub build_id: String,
    pub state: Value,
    pub clock_ms: i64,
    pub random_state: u64,
    pub fingerprint: String,
}

/// A named checkpoint of an instance.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Checkpoint {
    pub id: String,
    pub instance_id: String,
    pub goof_id: String,
    pub build_id: String,
    pub parent_id: Option<String>,
    pub snapshot: Snapshot,
    pub created_at: i64,
}

/// The outcome of one runner step.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepResult {
    pub effects: Vec<PendingEffect>,
    pub state: Value,
    pub fingerprint: String,
    pub done: bool,
    #[serde(default)]
    pub delivered: usize,
    #[serde(default)]
    pub quiescent: bool,
    #[serde(default)]
    pub task_errors: Vec<TaskError>,
}

/// One binding call the simulated host answered.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecordedCall {
    pub binding: String,
    #[serde(skip)]
    pub(crate) activity: Option<&'static str>,
    pub args: Value,
    pub at_ms: i64,
}

/// A simulated binding call that failed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SimulationError {
    pub tag: String,
    pub message: String,
}

impl SimulationError {
    /// Builds a simulation failure.
    pub fn new(tag: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            tag: tag.into(),
            message: message.into(),
        }
    }
}

/// The deterministic host a scenario run binds instead of live integrations.
pub trait SimulationHost: Send + Sync + 'static {
    /// The seed the host derives its simulated answers from.
    fn seed(&self) -> u64;
    /// Answers one outward effect without leaving the process.
    fn simulate(&self, effect: &HostEffect, at_ms: i64) -> Result<Value, SimulationError>;
    /// The calls the host answered, in order.
    fn calls(&self) -> Vec<RecordedCall>;
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum InputStatus {
    Queued,
    TriggerOff,
}

/// The runner boundary: load, run, snapshot, fork and step.
pub trait GoofRunner: Send {
    /// Loads a bundle with its configuration and grants.
    fn load(
        &mut self,
        bundle: &LogicBundle,
        config: &RunnerConfig,
        grants: &GrantSet,
    ) -> Result<(), RunnerError>;
    /// Starts the loaded logic.
    fn start(&mut self) -> Result<(), RunnerError>;
    /// Pushes a host event into the runner.
    fn push_event(&mut self, event: HostEvent) -> Result<InputStatus, RunnerError>;
    /// FIFO positions, including generated command events and host timers.
    fn input_queue(&self) -> std::ops::Range<u64>;
    /// Advances the clock and enqueues due timers without dispatching a waiting input.
    fn begin_tick(&mut self, now_ms: i64) -> Result<(), RunnerError>;
    /// Returns the kind delivered, keeping one shared budget for the tick.
    fn dispatch_one(&mut self) -> Result<Option<&'static str>, RunnerError>;
    /// Advances the runner to a point in time and returns the pending effects.
    fn tick(&mut self, now_ms: i64) -> Result<Vec<PendingEffect>, RunnerError>;
    /// Serializes the current state.
    fn snapshot(&self) -> Result<Vec<u8>, RunnerError>;
    /// Restores a serialized state.
    fn restore(&mut self, bytes: &[u8]) -> Result<(), RunnerError>;
    /// Forks a branch of the runner.
    fn fork(&mut self, label: &str) -> Result<Box<dyn GoofRunner + '_>, RunnerError>;
    /// Runs one step and reports the outcome.
    fn step(&mut self) -> Result<StepResult, RunnerError>;
    /// Stops the runner and settles pending awaits.
    fn stop(&mut self) -> Result<(), RunnerError>;

    /// Settles a pending effect with the outcome the outer host produced.
    fn settle_effect(&mut self, id: &str, outcome: EffectOutcome) -> Result<(), RunnerError>;
    /// Every effect still waiting for the outer host.
    fn pending_effects(&self) -> Vec<PendingEffect>;
    /// The durable state projection.
    fn state(&self) -> Value;
    /// The control projection.
    fn controls(&self) -> Value;
    /// Seeds the host-owned state and control projections.
    fn preset_host_state(&self, state: Value, controls: Value);
    /// Takes the custom events the logic emitted.
    fn drain_emitted(&mut self) -> Vec<HostEvent>;
    /// Schedules a host timer that fires at or after `at_ms`.
    fn schedule_timer(&mut self, id: &str, at_ms: i64) -> Result<(), RunnerError>;
    /// The earliest scheduled timer deadline, or none when no timer waits.
    fn next_timer_ms(&self) -> Option<i64>;
    /// Scheduling or cancelling a later timer need not change the first deadline.
    fn timer_revision(&self) -> (u64, usize);
    /// The ordered replay log.
    fn replay_log(&self) -> Vec<ReplayEntry>;
    /// The contained per-task errors.
    fn task_errors(&self) -> Vec<TaskError>;
    /// Whether the program ended.
    fn is_finished(&self) -> bool;
}

/// The host functions a runner exposes, in the order the driver source binds them.
pub fn host_global_names() -> &'static [&'static str] {
    bindings::GLOBAL_NAMES
}

/// A shared handle to a simulated host.
pub type SharedSimulation = Arc<dyn SimulationHost>;
