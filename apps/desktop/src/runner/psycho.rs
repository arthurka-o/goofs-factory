//! The psychoscript VM driver: compilation, host functions, limits, the pump and suspend/resume. One
//! runner owns one runtime, one long-lived program and one host state.

use std::collections::BTreeMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::task::{Context, Poll, Waker};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use psychoscript::{
    ClockProvider, Compiled, HostError, HostResult, HostValue, Limits, Program, ProgramOptions,
    RandomProvider, RunOutcome, Runtime, Suspender, to_bytes,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::bindings;
use super::checkpoint::{
    CheckpointEnvelope, EffectState, ReadyState, ReplayEntry, ReplayLog, WaiterState,
    check_same_build, decode, decode_vm, encode, encode_vm,
};
use super::commands::CommandSet;
use super::events::{
    DeterministicRandom, EventQueue, QueuedEvent, SeededClock, TaskTable, TimerSet,
};
use super::{
    CapabilityGate, EffectOutcome, GoofRunner, GrantSet, HostEffect, HostEvent, InputStatus,
    LogicBundle, PendingEffect, RunnerConfig, RunnerError, RunnerLimits, SimulationHost,
    StepResult, TaskError,
};

/// Which host call a waiter belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WaiterKind {
    Event,
    Effect,
}

/// The settled answer of a host call.
#[derive(Debug, Clone)]
pub(crate) enum Ready {
    Value(Value),
    Error {
        name: String,
        tag: String,
        message: String,
    },
}

impl Ready {
    fn into_host_result(self) -> HostResult {
        match self {
            Self::Value(value) => Ok(HostValue::from_json(&value)),
            Self::Error { name, tag, message } => Err(host_error(&name, &tag, &message)),
        }
    }

    fn to_state(&self) -> ReadyState {
        match self {
            Self::Value(value) => ReadyState::Value {
                value: value.clone(),
            },
            Self::Error { name, tag, message } => ReadyState::Error {
                name: name.clone(),
                tag: tag.clone(),
                message: message.clone(),
            },
        }
    }

    fn from_state(state: &ReadyState) -> Self {
        match state {
            ReadyState::Value { value } => Self::Value(value.clone()),
            ReadyState::Error { name, tag, message } => Self::Error {
                name: name.clone(),
                tag: tag.clone(),
                message: message.clone(),
            },
        }
    }
}

/// One parked host call.
#[derive(Debug, Clone)]
pub(crate) struct Waiter {
    pub(crate) kind: WaiterKind,
    pub(crate) order: u64,
    pub(crate) waker: Option<Waker>,
    pub(crate) ready: Option<Ready>,
    pub(crate) consumed: bool,
}

impl Waiter {
    fn new(kind: WaiterKind, order: u64) -> Self {
        Self {
            kind,
            order,
            waker: None,
            ready: None,
            consumed: false,
        }
    }
}

/// How an effect ended.
#[derive(Debug, Clone)]
pub(crate) enum EffectStatus {
    Pending,
    Settled(Value),
    Failed { tag: String, message: String },
    Cancelled,
}

/// One effect the program asked for, keyed by its idempotency id.
#[derive(Debug, Clone)]
pub(crate) struct EffectEntry {
    pub(crate) id: String,
    pub(crate) effect: HostEffect,
    pub(crate) task_id: Option<String>,
    pub(crate) at_ms: i64,
    pub(crate) status: EffectStatus,
    pub(crate) reported: bool,
}

impl EffectEntry {
    fn to_state(&self) -> EffectState {
        let (status, value, tag, message) = match &self.status {
            EffectStatus::Pending => ("pending", None, None, None),
            EffectStatus::Settled(value) => ("settled", Some(value.clone()), None, None),
            EffectStatus::Failed { tag, message } => {
                ("failed", None, Some(tag.clone()), Some(message.clone()))
            }
            EffectStatus::Cancelled => ("cancelled", None, None, None),
        };
        EffectState {
            id: self.id.clone(),
            effect: self.effect.clone(),
            task_id: self.task_id.clone(),
            at_ms: self.at_ms,
            status: status.to_string(),
            value,
            tag,
            message,
            reported: self.reported,
        }
    }

    fn from_state(state: &EffectState) -> Self {
        let status = match state.status.as_str() {
            "settled" => EffectStatus::Settled(state.value.clone().unwrap_or(Value::Null)),
            "failed" => EffectStatus::Failed {
                tag: state
                    .tag
                    .clone()
                    .unwrap_or_else(|| "goofs_internal".to_string()),
                message: state.message.clone().unwrap_or_default(),
            },
            "cancelled" => EffectStatus::Cancelled,
            _ => EffectStatus::Pending,
        };
        Self {
            id: state.id.clone(),
            effect: state.effect.clone(),
            task_id: state.task_id.clone(),
            at_ms: state.at_ms,
            status,
            reported: state.reported,
        }
    }
}

/// How a run ended.
#[derive(Debug, Clone)]
pub(crate) enum RunEnd {
    Done,
    Fault { tag: String, message: String },
    Interrupted(String),
    Suspended,
}

/// The host state one runner shares with its host functions.
pub(crate) struct Inner {
    pub(crate) config: RunnerConfig,
    pub(crate) gate: CapabilityGate,
    pub(crate) sim: Option<Arc<dyn SimulationHost>>,
    pub(crate) commands: Option<CommandSet>,
    pub(crate) state: Value,
    pub(crate) controls: Value,
    pub(crate) clock: SeededClock,
    pub(crate) random: DeterministicRandom,
    pub(crate) queue: EventQueue,
    pub(crate) timers: TimerSet,
    pub(crate) tasks: TaskTable,
    pub(crate) waiters: BTreeMap<String, Waiter>,
    pub(crate) waiter_order: u64,
    pub(crate) effects: BTreeMap<String, EffectEntry>,
    pub(crate) effect_order: Vec<String>,
    pub(crate) replay: ReplayLog,
    pub(crate) emitted: Vec<HostEvent>,
    pub(crate) current_task: Option<String>,
    pub(crate) host_calls: u64,
    pub(crate) tick_effects: usize,
    pub(crate) tick_steps: u64,
    pub(crate) vm_parked: bool,
    pub(crate) started: bool,
    pub(crate) finished: Option<RunEnd>,
    pub(crate) stop_requested: bool,
    pub(crate) host_state_preset: bool,
}

impl Inner {
    fn new(
        config: RunnerConfig,
        gate: CapabilityGate,
        sim: Option<Arc<dyn SimulationHost>>,
    ) -> Self {
        let mut inner = Self {
            state: Value::Object(serde_json::Map::new()),
            controls: Value::Object(serde_json::Map::new()),
            clock: SeededClock::new(0),
            random: DeterministicRandom::new(0),
            queue: EventQueue::new(1),
            timers: TimerSet::new(1),
            tasks: TaskTable::default(),
            waiters: BTreeMap::new(),
            waiter_order: 0,
            effects: BTreeMap::new(),
            effect_order: Vec::new(),
            replay: ReplayLog::default(),
            emitted: Vec::new(),
            current_task: None,
            host_calls: 0,
            tick_effects: 0,
            tick_steps: 0,
            vm_parked: false,
            started: false,
            finished: None,
            stop_requested: false,
            host_state_preset: false,
            commands: None,
            config,
            gate,
            sim,
        };
        inner.reset_counters();
        inner
    }

    fn reset_counters(&mut self) {
        self.state = Value::Object(serde_json::Map::new());
        self.controls = Value::Object(serde_json::Map::new());
        self.clock = SeededClock::new(self.config.clock_seed as i64);
        self.random = DeterministicRandom::new(self.config.random_seed);
        self.queue = EventQueue::new(self.config.limits.max_queue_len);
        self.timers = TimerSet::new(self.config.limits.max_queue_len);
        self.tasks = TaskTable::new(256, 256);
        self.waiters.clear();
        self.waiter_order = 0;
        self.effects.clear();
        self.effect_order.clear();
        self.replay = ReplayLog::new(self.config.limits.max_replay_entries);
        self.emitted.clear();
        self.current_task = None;
        self.host_calls = 0;
        self.tick_effects = 0;
        self.tick_steps = 0;
        self.vm_parked = false;
        self.started = false;
        self.finished = None;
        self.stop_requested = false;
        self.host_state_preset = false;
    }

    /// The bounds every value crossing the boundary must respect.
    pub(crate) fn bounds(&self) -> crate::contract::JsonBounds {
        crate::contract::JsonBounds {
            max_depth: self.config.limits.max_value_depth,
            max_string: self.config.limits.max_string_len,
            max_array_items: self.config.limits.max_array_len,
            max_object_fields: self.config.limits.max_object_fields,
        }
    }

    /// Whether the program is parked and nothing is left to run.
    pub(crate) fn is_idle(&self) -> bool {
        self.finished.is_none()
            && self.vm_parked
            && self.waiters.values().all(|w| w.ready.is_none())
            && self.waiters.values().any(|w| w.waker.is_some())
    }

    /// Registers a host call, keeping the waiter if the run already made it.
    pub(crate) fn register_waiter(&mut self, key: &str, kind: WaiterKind) {
        self.host_calls += 1;
        self.tick_steps += 1;
        self.waiters.retain(|_, waiter| !waiter.consumed);
        if !self.waiters.contains_key(key) {
            self.waiter_order += 1;
            let order = self.waiter_order;
            self.waiters
                .insert(key.to_string(), Waiter::new(kind, order));
        }
    }

    /// The oldest event waiter that has no answer yet.
    pub(crate) fn next_event_waiter(&self) -> Option<String> {
        self.waiters
            .iter()
            .filter(|(_, waiter)| {
                waiter.kind == WaiterKind::Event && !waiter.consumed && waiter.ready.is_none()
            })
            .min_by_key(|(_, waiter)| waiter.order)
            .map(|(key, _)| key.clone())
    }

    /// Answers a parked call.
    pub(crate) fn resolve(&mut self, key: &str, ready: Ready) -> bool {
        let Some(waiter) = self.waiters.get_mut(key) else {
            return false;
        };
        if waiter.ready.is_some() {
            return false;
        }
        waiter.ready = Some(ready);
        self.vm_parked = false;
        if let Some(waker) = waiter.waker.take() {
            waker.wake();
        }
        true
    }

    /// Records a contained failure against the current task.
    pub(crate) fn record_task_error(&mut self, tag: &str, message: &str) {
        let task_id = self
            .current_task
            .clone()
            .unwrap_or_else(|| "task-unknown".to_string());
        let at_ms = self.clock.now_ms();
        self.tasks
            .record_error(task_id.clone(), tag, message, at_ms);
        self.replay.push(ReplayEntry::TaskError {
            seq: 0,
            at_ms,
            task_id,
            tag: tag.to_string(),
            message: message.to_string(),
        });
    }

    /// Delivers one queued event to a parked call.
    pub(crate) fn deliver(&mut self, key: &str, queued: QueuedEvent) {
        let task_id = self.tasks.open(queued.event.kind(), queued.at_ms);
        self.current_task = Some(task_id.clone());
        let json = event_json(&queued.event, queued.at_ms, &task_id);
        if !queued.derived {
            self.replay.push(ReplayEntry::Event {
                seq: 0,
                at_ms: queued.at_ms,
                task_id: task_id.clone(),
                event: queued.event.clone(),
            });
        }
        self.tick_steps += 1;
        self.resolve(key, Ready::Value(json));
    }

    /// Settles one effect with the outcome the host produced.
    pub(crate) fn settle(&mut self, key: &str, outcome: EffectOutcome) -> bool {
        let Some(entry) = self.effects.get_mut(key) else {
            return false;
        };
        if !matches!(entry.status, EffectStatus::Pending) {
            return false;
        }
        let at_ms = entry.at_ms;
        let (ready, status) = match &outcome {
            EffectOutcome::Ok { value } => (
                Ready::Value(value.clone()),
                EffectStatus::Settled(value.clone()),
            ),
            EffectOutcome::Error { tag, message } => (
                Ready::Error {
                    name: "Error".to_string(),
                    tag: tag.clone(),
                    message: message.clone(),
                },
                EffectStatus::Failed {
                    tag: tag.clone(),
                    message: message.clone(),
                },
            ),
        };
        entry.status = status;
        self.replay.push(ReplayEntry::Settle {
            seq: 0,
            at_ms,
            id: key.to_string(),
            outcome,
        });
        self.resolve(key, ready);
        true
    }

    /// Cancels one pending effect.
    pub(crate) fn cancel_effect(&mut self, key: &str) {
        if let Some(entry) = self.effects.get_mut(key)
            && matches!(entry.status, EffectStatus::Pending)
        {
            entry.status = EffectStatus::Cancelled;
        }
        self.resolve(
            key,
            Ready::Error {
                name: "Error".to_string(),
                tag: "goofs_cancelled".to_string(),
                message: "the effect was cancelled".to_string(),
            },
        );
    }

    /// Answers every outward effect the simulated host can answer.
    pub(crate) fn settle_simulated(&mut self) {
        let Some(sim) = self.sim.clone() else {
            return;
        };
        let keys: Vec<String> = self
            .effect_order
            .iter()
            .filter(|key| {
                self.effects
                    .get(*key)
                    .map(|entry| {
                        matches!(entry.status, EffectStatus::Pending) && entry.effect.is_outward()
                    })
                    .unwrap_or(false)
            })
            .cloned()
            .collect();
        for key in keys {
            let Some(entry) = self.effects.get(&key) else {
                continue;
            };
            let effect = entry.effect.clone();
            let at_ms = entry.at_ms;
            let outcome = match sim.simulate(&effect, at_ms) {
                Ok(value) => EffectOutcome::ok(value),
                Err(error) => EffectOutcome::failed(error.tag, error.message),
            };
            self.settle(&key, outcome);
        }
    }

    /// The effects still waiting for the outer host.
    pub(crate) fn pending(&self) -> Vec<PendingEffect> {
        self.effect_order
            .iter()
            .filter_map(|key| self.effects.get(key))
            .filter(|entry| matches!(entry.status, EffectStatus::Pending))
            .map(|entry| PendingEffect {
                id: entry.id.clone(),
                effect: entry.effect.clone(),
            })
            .collect()
    }

    /// Drops settled effects once the table grows past its bound.
    pub(crate) fn prune_effects(&mut self) {
        let max = self
            .config
            .limits
            .max_pending_effects
            .saturating_mul(4)
            .max(16);
        if self.effects.len() <= max {
            return;
        }
        let mut droppable: Vec<String> = self
            .effect_order
            .iter()
            .filter(|key| {
                self.effects
                    .get(*key)
                    .map(|entry| !matches!(entry.status, EffectStatus::Pending))
                    .unwrap_or(false)
            })
            .cloned()
            .collect();
        droppable.truncate(self.effects.len().saturating_sub(max));
        for key in droppable {
            self.effects.remove(&key);
            self.effect_order.retain(|item| item != &key);
        }
    }

    fn to_envelope(
        &self,
        build_id: &str,
        goof_id: &str,
        instance_id: &str,
        bundle_fingerprint: &str,
        vm_b64: String,
    ) -> CheckpointEnvelope {
        CheckpointEnvelope {
            version: super::checkpoint::CHECKPOINT_VERSION,
            host_globals_version: super::checkpoint::HOST_GLOBALS_VERSION,
            vm_pin: super::checkpoint::VM_PIN.to_string(),
            build_id: build_id.to_string(),
            goof_id: goof_id.to_string(),
            instance_id: instance_id.to_string(),
            bundle_fingerprint: bundle_fingerprint.to_string(),
            vm_b64,
            state: self.state.clone(),
            controls: self.controls.clone(),
            clock_ms: self.clock.now_ms(),
            random_state: self.random.state(),
            queue: self.queue.items(),
            queue_next_seq: self.queue.next_seq(),
            timers: self.timers.entries(),
            timers_next_seq: self.timers.next_seq(),
            tasks: self.tasks.tasks(),
            task_errors: self.tasks.errors().to_vec(),
            tasks_next: self.tasks.next_id(),
            effects: self.effects.values().map(EffectEntry::to_state).collect(),
            effect_order: self.effect_order.clone(),
            waiters: self
                .waiters
                .iter()
                .filter(|(_, waiter)| !waiter.consumed)
                .map(|(key, waiter)| WaiterState {
                    key: key.clone(),
                    kind: match waiter.kind {
                        WaiterKind::Event => "event".to_string(),
                        WaiterKind::Effect => "effect".to_string(),
                    },
                    order: waiter.order,
                    ready: waiter.ready.as_ref().map(Ready::to_state),
                })
                .collect(),
            replay: self.replay.entries().to_vec(),
            replay_seq: self.replay.next_seq(),
            host_calls: self.host_calls,
            emitted: self.emitted.clone(),
            current_task: self.current_task.clone(),
        }
    }

    fn apply_envelope(&mut self, envelope: &CheckpointEnvelope) {
        self.state = envelope.state.clone();
        self.controls = envelope.controls.clone();
        self.clock = SeededClock::new(envelope.clock_ms);
        self.random = DeterministicRandom::new(envelope.random_state);
        self.queue
            .restore(envelope.queue.clone(), envelope.queue_next_seq);
        self.timers
            .restore(envelope.timers.clone(), envelope.timers_next_seq);
        self.tasks.restore(
            envelope.tasks.clone(),
            envelope.task_errors.clone(),
            envelope.tasks_next,
        );
        self.effects = envelope
            .effects
            .iter()
            .map(|state| (state.id.clone(), EffectEntry::from_state(state)))
            .collect();
        self.effect_order = envelope.effect_order.clone();
        self.waiters = envelope
            .waiters
            .iter()
            .map(|state| {
                (
                    state.key.clone(),
                    Waiter {
                        kind: if state.kind == "effect" {
                            WaiterKind::Effect
                        } else {
                            WaiterKind::Event
                        },
                        order: state.order,
                        waker: None,
                        ready: state.ready.as_ref().map(Ready::from_state),
                        consumed: false,
                    },
                )
            })
            .collect();
        self.waiter_order = envelope
            .waiters
            .iter()
            .map(|state| state.order)
            .max()
            .unwrap_or(0);
        self.replay
            .restore(envelope.replay.clone(), envelope.replay_seq);
        self.emitted = envelope.emitted.clone();
        self.current_task = envelope.current_task.clone();
        self.host_calls = envelope.host_calls;
        self.tick_effects = 0;
        self.tick_steps = 0;
        self.vm_parked = false;
        self.finished = None;
        self.stop_requested = false;
        self.host_state_preset = false;
    }
}

/// The state one runner shares with the host functions it installs.
pub(crate) struct Shared {
    inner: Mutex<Inner>,
    changed: Condvar,
}

impl Shared {
    fn new(
        config: RunnerConfig,
        gate: CapabilityGate,
        sim: Option<Arc<dyn SimulationHost>>,
    ) -> Self {
        Self {
            inner: Mutex::new(Inner::new(config, gate, sim)),
            changed: Condvar::new(),
        }
    }

    /// Locks the host state, taking a poisoned lock rather than panicking.
    pub(crate) fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// Wakes everything waiting on a host state change.
    pub(crate) fn notify(&self) {
        self.changed.notify_all();
    }

    /// Waits for a host state change or the timeout.
    pub(crate) fn wait(&self, guard: MutexGuard<'_, Inner>, timeout: Duration) {
        let _ = self
            .changed
            .wait_timeout(guard, timeout)
            .unwrap_or_else(|error| error.into_inner());
    }
}

/// A parked host call: the future a host function returns to the program.
pub(crate) struct HostWait {
    pub(crate) shared: Arc<Shared>,
    pub(crate) key: String,
    pub(crate) kind: WaiterKind,
}

impl Future for HostWait {
    type Output = HostResult;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut inner = self.shared.lock();
        let key = self.key.clone();
        let kind = self.kind;
        if !inner.waiters.contains_key(&key) {
            inner.waiter_order += 1;
            let order = inner.waiter_order;
            inner.waiters.insert(key.clone(), Waiter::new(kind, order));
        }
        let waiter = inner
            .waiters
            .get_mut(&key)
            .expect("the waiter was just inserted");
        if let Some(ready) = waiter.ready.take() {
            waiter.consumed = true;
            waiter.waker = None;
            inner.vm_parked = false;
            Poll::Ready(ready.into_host_result())
        } else {
            waiter.waker = Some(cx.waker().clone());
            Poll::Pending
        }
    }
}

/// The error a host function throws: a standard class, a stable tag and a message.
pub(crate) fn host_error(name: &str, tag: &str, message: &str) -> HostValue {
    HostValue::Located(Box::new(
        HostError::named(name, format!("{tag}: {message}"))
            .with_field("tag", tag)
            .with_field("goofsTag", tag),
    ))
}

struct HostClock {
    shared: Arc<Shared>,
}

impl ClockProvider for HostClock {
    fn now_ms(&self) -> Result<f64, String> {
        Ok(self.shared.lock().clock.now_ms() as f64)
    }
}

struct HostRandom {
    shared: Arc<Shared>,
}

impl RandomProvider for HostRandom {
    fn fill_bytes(&self, out: &mut [u8]) -> Result<(), String> {
        self.shared.lock().random.fill_bytes(out);
        Ok(())
    }

    fn next_f64(&self) -> Result<f64, String> {
        Ok(self.shared.lock().random.next_f64())
    }
}

/// Maps the runner limits onto the VM limits, keeping every value the VM accepts.
fn vm_limits(limits: &RunnerLimits) -> Limits {
    Limits {
        timeout_ms: None,
        max_output_bytes: Some(limits.max_result_bytes.max(1)),
        max_result_bytes: Some(limits.max_result_bytes.max(1)),
        max_heap_bytes: Some(limits.max_heap_bytes.max(1)),
        max_value_depth: Some(
            limits
                .max_value_depth
                .clamp(1, psychoscript::MAX_VALUE_DEPTH_LIMIT),
        ),
        max_source_bytes: Some(limits.max_source_bytes.max(1)),
        clock: psychoscript::Clock::Wall,
        slice_ms: Some(limits.slice_ms.max(1)),
        max_steps: None,
        max_array_length: Some(limits.max_array_len.clamp(1, psychoscript::LIMIT_CEILING)),
        ..Default::default()
    }
}

/// The driver the host appends to a bundled logic script.
const DRIVER_EPILOGUE: &str = r#"
const __goofs_logic = globalThis.__goofsLogic;
if (!__goofs_logic || typeof __goofs_logic.run !== "function") {
  throw new Error("goofs_missing_logic: the bundle must define globalThis.__goofsLogic = { name, initialState, run }");
}
__goofs_init(
  __goofs_logic.name === undefined ? null : __goofs_logic.name,
  __goofs_logic.initialState === undefined ? null : __goofs_logic.initialState,
);
const __goofs_worker_limit = __GOOFS_WORKER_LIMIT__;
const __goofs_ctx = {
  get state() { return __goofs_state(); },
  get controls() { return __goofs_controls(); },
  setState: (patch) => (typeof patch === "function" ? __goofs_set_state(patch(__goofs_state())) : __goofs_set_state(patch)),
  nextEvent: () => __goofs_next_event(),
  emit: (event) => __goofs_emit(event),
  requestPermission: (request) => __goofs_request_permission(request),
  updateControl: (id, value) => __goofs_controls_update(id, value),
  clock: {
    now: () => __goofs_clock_now(),
    schedule: (id, delayMs) => __goofs_clock_schedule(id, delayMs),
    cancel: (id) => __goofs_clock_cancel(id),
  },
  random: {
    float: () => __goofs_random_float(),
    int: (max) => __goofs_random_int(max),
    pick: (items) => __goofs_random_pick(items),
  },
  chat: { send: (request) => __goofs_chat_send(request) },
  twitch: {
    chat: {
      read: (options) => __goofs_twitch_chat_read(options),
      send: (request) => __goofs_twitch_chat_send(request),
    },
    stream: { read: () => __goofs_twitch_stream_read() },
    events: { read: (kind) => __goofs_twitch_events_read(kind) },
    poll: { manage: (input) => __goofs_twitch_poll_manage(input) },
    prediction: { manage: (input) => __goofs_twitch_prediction_manage(input) },
    points: { manage: (input) => __goofs_twitch_points_manage(input) },
  },
  llm: { complete: (request) => __goofs_llm_complete(request) },
  tts: { speak: (request) => __goofs_tts_speak(request) },
  obs: {
    state: { read: () => __goofs_obs_state_read() },
    scene: { switch: (request) => __goofs_obs_scene_switch(request) },
    input: { write: (request) => __goofs_obs_input_write(request) },
    filter: { write: (request) => __goofs_obs_filter_write(request) },
    stopStream: () => __goofs_obs_stream_stop(),
  },
  scene: {
    draw: (spec) => __goofs_scene_draw(spec),
    emit: (command) => __goofs_scene_emit(command),
    batch: (sceneId, bytes) => __goofs_scene_batch(sceneId, bytes),
  },
  audio: { play: (request) => __goofs_audio_play(request) },
  integration: "host",
};
const __goofs_workers =
  typeof __goofs_logic.concurrency === "number"
    ? Math.max(1, Math.min(16, Math.trunc(__goofs_logic.concurrency)))
    : __goofs_worker_limit;
const __goofs_loops = [];
for (let __goofs_worker = 0; __goofs_worker < __goofs_workers; __goofs_worker++) {
  __goofs_loops.push((async () => {
    try {
      await __goofs_logic.run(__goofs_ctx);
    } catch (error) {
      const tag =
        error && (error.goofsTag || error.tag)
          ? String(error.goofsTag || error.tag)
          : "goofs_task_error";
      const message = error && error.message ? String(error.message) : String(error);
      __goofs_task_failed(tag, message);
    }
  })());
}
await Promise.all(__goofs_loops);
return true;
"#;

/// Builds the program source: the global shim, the bundle and the host driver.
pub(crate) fn driver_source(bundle_source: &str, concurrency: u32) -> String {
    let shim = psychoscript::global_names()
        .iter()
        .copied()
        .filter(|name| *name != "require")
        .collect::<Vec<_>>()
        .join(", ");
    let workers = concurrency.clamp(1, 16);
    let epilogue = DRIVER_EPILOGUE.replace("__GOOFS_WORKER_LIMIT__", &workers.to_string());
    format!(
        "const globalThis = {{ {shim} }};
{bundle_source}
{epilogue}"
    )
}

/// The event the program sees for a host event.
pub(crate) fn event_json(event: &HostEvent, at_ms: i64, task_id: &str) -> Value {
    match event {
        HostEvent::Chat {
            channel,
            user,
            text,
            id,
            badges,
            is_mod,
            is_subscriber,
            author_id,
            subscription_tier,
        } => {
            let mut message = json!({
                "id": id.clone().unwrap_or_else(|| format!("chat-{task_id}")),
                "author": user,
                "authorId": author_id.clone().unwrap_or_else(|| user.clone()),
                "body": text,
                "atMs": at_ms,
                "badges": badges,
                "isMod": is_mod,
                "isSubscriber": is_subscriber,
                "channel": channel,
            });
            if let Some(tier) = (*subscription_tier).filter(|tier| (1..=3).contains(tier))
                && let Some(object) = message.as_object_mut()
            {
                object.insert("subscriptionTier".to_string(), json!(tier));
            }
            json!({
                "type": "chat",
                "atMs": at_ms,
                "message": message,
            })
        }
        HostEvent::Command {
            channel,
            user,
            command,
        } => json!({
            "type": "custom",
            "atMs": at_ms,
            "name": "command",
            "payload": {
                "name": command.name,
                "alias": command.alias,
                "args": command.args,
                "raw": command.raw,
                "channel": channel,
                "user": user,
            }
        }),
        HostEvent::Twitch { kind, payload } => json!({
            "type": "custom",
            "atMs": at_ms,
            "name": format!("twitch.{kind}"),
            "payload": payload,
        }),
        HostEvent::Obs { kind, payload } => json!({
            "type": "custom",
            "atMs": at_ms,
            "name": format!("obs.{kind}"),
            "payload": payload,
        }),
        HostEvent::Timer { now_ms, id } => json!({
            "type": "timer",
            "atMs": at_ms,
            "id": id.clone().unwrap_or_default(),
            "nowMs": now_ms,
        }),
        HostEvent::Tick { now_ms } => json!({
            "type": "tick",
            "atMs": at_ms,
            "nowMs": now_ms,
        }),
        HostEvent::Control { id, value } => json!({
            "type": "control",
            "atMs": at_ms,
            "id": id,
            "value": value,
        }),
        HostEvent::Scene { spec } => json!({
            "type": "scene",
            "atMs": at_ms,
            "sceneId": spec.get("sceneId").cloned().unwrap_or(Value::Null),
            "generation": spec.get("generation").cloned().unwrap_or(json!(0)),
        }),
        HostEvent::Custom { name, payload } => json!({
            "type": "custom",
            "atMs": at_ms,
            "name": name,
            "payload": payload,
        }),
        HostEvent::Cancelled { task_id } => json!({
            "type": "custom",
            "atMs": at_ms,
            "name": "task.cancelled",
            "payload": { "taskId": task_id },
        }),
    }
}

struct Driver {
    suspender: Suspender,
    handle: Option<JoinHandle<()>>,
}

/// One goof instance: a runtime, a long-lived program and the host state it shares.
pub struct PsychoRunner {
    bundle: Option<LogicBundle>,
    config: Option<RunnerConfig>,
    gate: CapabilityGate,
    shared: Arc<Shared>,
    runtime: Option<Runtime>,
    compiled: Option<Compiled>,
    driver: Mutex<Option<Driver>>,
    suspended: Mutex<Option<Vec<u8>>>,
    sim: Option<Arc<dyn SimulationHost>>,
    commands: Option<CommandSet>,
}

impl Default for PsychoRunner {
    fn default() -> Self {
        Self::new()
    }
}

impl PsychoRunner {
    /// A runner with no bundle loaded.
    pub fn new() -> Self {
        let config = RunnerConfig::new("", "", "");
        let shared = Arc::new(Shared::new(config, CapabilityGate::default(), None));
        Self {
            bundle: None,
            config: None,
            gate: CapabilityGate::default(),
            shared,
            runtime: None,
            compiled: None,
            driver: Mutex::new(None),
            suspended: Mutex::new(None),
            sim: None,
            commands: None,
        }
    }

    /// Uses a simulated host for outward effects.
    pub fn with_simulation_host(mut self, host: Arc<dyn SimulationHost>) -> Self {
        self.sim = Some(host);
        self
    }

    /// Parses chat commands with a declared set.
    pub fn with_commands(mut self, commands: CommandSet) -> Self {
        self.commands = Some(commands);
        self
    }

    /// The configuration the runner was loaded with.
    pub fn config(&self) -> Option<&RunnerConfig> {
        self.config.as_ref()
    }

    // Scenarios use the bundle's own initialState, with the same control defaults as Live.
    pub(super) fn preset_controls(&self, controls: Value) {
        self.shared.lock().controls = controls;
    }

    /// Seeds the host-owned state and controls before the program starts.
    pub fn preset_host_state(&self, state: Value, controls: Value) {
        let mut inner = self.shared.lock();
        inner.state = state;
        inner.controls = controls;
        inner.host_state_preset = true;
    }

    fn instance_id(&self) -> String {
        self.config
            .as_ref()
            .map(|config| config.instance_id.clone())
            .unwrap_or_else(|| "goof".to_string())
    }

    fn budget(&self) -> Duration {
        Duration::from_millis(
            self.config
                .as_ref()
                .map(|config| config.limits.slice_ms.max(1))
                .unwrap_or(1_000),
        )
    }

    fn spawn(&self, program: Program) -> Result<(), RunnerError> {
        {
            let mut inner = self.shared.lock();
            inner.finished = None;
            inner.vm_parked = false;
            for waiter in inner.waiters.values_mut() {
                waiter.waker = None;
            }
        }
        let executor = tokio::runtime::Builder::new_current_thread()
            .build()
            .map_err(|error| RunnerError::Other(format!("vm executor: {error}")))?;
        let suspender = program.suspender();
        let shared = self.shared.clone();
        let handle = std::thread::Builder::new()
            .name(format!("goof-vm-{}", self.instance_id()))
            .spawn(move || {
                let mut vm = std::pin::pin!(program.run_resumable_async());
                let outcome = executor.block_on(std::future::poll_fn(|cx| {
                    let poll = vm.as_mut().poll(cx);
                    // One worker can park while another still has work, especially after resuming a checkpoint.
                    if poll.is_pending() {
                        shared.lock().vm_parked = true;
                        shared.notify();
                    }
                    poll
                }));
                let end = match outcome {
                    Ok(RunOutcome::Done(outcome)) => match outcome.result {
                        Ok(_) => RunEnd::Done,
                        Err(diagnostic) => RunEnd::Fault {
                            tag: diagnostic.kind.name().to_string(),
                            message: diagnostic.message_lossy().to_string(),
                        },
                    },
                    Ok(RunOutcome::Suspended(_)) => RunEnd::Suspended,
                    Err(interrupted) => RunEnd::Interrupted(interrupted.to_string()),
                };
                let mut inner = shared.lock();
                inner.vm_parked = false;
                let at_ms = inner.clock.now_ms();
                match &end {
                    RunEnd::Fault { tag, message } => {
                        inner.tasks.record_error("task-run", tag, message, at_ms);
                        inner.replay.push(ReplayEntry::Fault {
                            seq: 0,
                            at_ms,
                            tag: tag.clone(),
                            message: message.clone(),
                        });
                    }
                    RunEnd::Interrupted(reason) => {
                        inner
                            .tasks
                            .record_error("task-run", "goofs_interrupted", reason, at_ms);
                        inner.replay.push(ReplayEntry::Fault {
                            seq: 0,
                            at_ms,
                            tag: "goofs_interrupted".to_string(),
                            message: reason.clone(),
                        });
                    }
                    RunEnd::Done | RunEnd::Suspended => {}
                }
                inner.finished = Some(end);
                drop(inner);
                shared.notify();
            })
            .map_err(|error| RunnerError::Other(format!("vm thread: {error}")))?;
        let mut guard = self
            .driver
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *guard = Some(Driver {
            suspender,
            handle: Some(handle),
        });
        Ok(())
    }

    fn ensure_running(&self) -> Result<(), RunnerError> {
        let has_driver = self
            .driver
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .is_some();
        if has_driver {
            return Ok(());
        }
        let bytes = self
            .suspended
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .clone();
        let Some(bytes) = bytes else {
            return Err(RunnerError::NotLoaded);
        };
        let runtime = self.runtime.as_ref().ok_or(RunnerError::NotLoaded)?;
        let program = runtime
            .resume_bytes(&bytes)
            .map_err(|_| RunnerError::IncompatibleSnapshot)?;
        // A resumed VM must park its saved waiters again before the host can deliver another input.
        self.spawn(program)?;
        self.pump(0).map(|_| ())
    }

    fn suspend_now(&self) -> Result<Option<Vec<u8>>, RunnerError> {
        let driver = self
            .driver
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        let Some(mut driver) = driver else {
            return Ok(None);
        };
        let mut attempts = 0u32;
        loop {
            match driver.suspender.suspend(None) {
                Ok(RunOutcome::Suspended(suspended)) => {
                    let bytes = to_bytes(&suspended.state);
                    if let Some(handle) = driver.handle.take() {
                        let _ = handle.join();
                    }
                    return Ok(Some(bytes));
                }
                Ok(RunOutcome::Done(_)) => {
                    if let Some(handle) = driver.handle.take() {
                        let _ = handle.join();
                    }
                    return Ok(None);
                }
                Err(error) => {
                    attempts += 1;
                    if attempts >= 64 || error.running.is_empty() {
                        let mut guard = self
                            .driver
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        *guard = Some(driver);
                        return Err(RunnerError::Other(format!("suspend refused: {error}")));
                    }
                    std::thread::sleep(Duration::from_millis(2));
                }
            }
        }
    }

    fn pump(&self, max_inputs: usize) -> Result<usize, RunnerError> {
        let deadline = Instant::now() + self.budget();
        let mut delivered = 0usize;
        loop {
            let mut inner = self.shared.lock();
            inner.settle_simulated();
            if delivered < max_inputs
                && let Some(key) = inner.next_event_waiter()
                && let Some(queued) = inner.queue.pop()
            {
                inner.deliver(&key, queued);
                delivered += 1;
                drop(inner);
                self.shared.notify();
                continue;
            }
            if inner.tick_steps > inner.config.limits.max_steps {
                return Err(RunnerError::Limit(
                    "the tick exceeded its host step budget".to_string(),
                ));
            }
            if inner.finished.is_some() || inner.is_idle() {
                return Ok(delivered);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(RunnerError::Limit(
                    "the program did not reach a host await inside the slice budget".to_string(),
                ));
            }
            self.shared.wait(inner, deadline - now);
        }
    }

    fn fire_timers(&self) -> Result<(), RunnerError> {
        let mut inner = self.shared.lock();
        let now = inner.clock.now_ms();
        let room = inner.queue.remaining();
        let due = inner.timers.take_due_upto(now, room);
        for timer in due {
            inner.queue.push_derived(
                timer.at_ms,
                String::new(),
                HostEvent::Timer {
                    now_ms: timer.at_ms,
                    id: Some(timer.id),
                },
            )?;
        }
        Ok(())
    }

    fn collect_pending(&self) -> Vec<PendingEffect> {
        let mut inner = self.shared.lock();
        let pending = inner.pending();
        for effect in &pending {
            if let Some(entry) = inner.effects.get_mut(&effect.id) {
                entry.reported = true;
            }
        }
        inner.prune_effects();
        pending
    }
}

impl GoofRunner for PsychoRunner {
    fn load(
        &mut self,
        bundle: &LogicBundle,
        config: &RunnerConfig,
        grants: &GrantSet,
    ) -> Result<(), RunnerError> {
        if bundle.source.trim().is_empty() {
            return Err(RunnerError::Load("the bundle source is empty".to_string()));
        }
        let source = driver_source(&bundle.source, config.concurrency);
        if source.len() > config.limits.max_source_bytes.max(1) {
            return Err(RunnerError::Limit(
                "the bundle source exceeds the source limit".to_string(),
            ));
        }
        let gate = CapabilityGate::new(Vec::new(), grants.clone());
        {
            let mut inner = self.shared.lock();
            inner.config = config.clone();
            inner.gate = gate.clone();
            inner.sim = self.sim.clone();
            inner.commands = self.commands.clone();
            inner.reset_counters();
        }
        let shared = self.shared.clone();
        let runtime = Runtime::make()
            .limits(vm_limits(&config.limits))
            .offload(false)
            .clock(HostClock {
                shared: shared.clone(),
            })
            .random(HostRandom {
                shared: shared.clone(),
            })
            .globals(move |_run| bindings::globals(shared.clone()));
        let compiled = runtime.compile(&source).map_err(|diagnostic| {
            RunnerError::Load(format!(
                "{}: {}",
                diagnostic.kind.name(),
                diagnostic.message_lossy()
            ))
        })?;
        self.runtime = Some(runtime);
        self.compiled = Some(compiled);
        self.bundle = Some(bundle.clone());
        self.config = Some(config.clone());
        self.gate = gate;
        *self
            .suspended
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = None;
        Ok(())
    }

    fn start(&mut self) -> Result<(), RunnerError> {
        let runtime = self.runtime.clone().ok_or(RunnerError::NotLoaded)?;
        let compiled = self.compiled.clone().ok_or(RunnerError::NotLoaded)?;
        let config = self.config.clone().ok_or(RunnerError::NotLoaded)?;
        if self
            .driver
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .is_some()
        {
            return Err(RunnerError::Other("the runner already started".to_string()));
        }
        let program = runtime.program(
            &compiled,
            &ProgramOptions::new().run_id(config.instance_id.clone()),
        );
        self.spawn(program)?;
        {
            let mut inner = self.shared.lock();
            inner.started = true;
        }
        self.pump(0)?;
        Ok(())
    }

    fn push_event(&mut self, event: HostEvent) -> Result<InputStatus, RunnerError> {
        let mut inner = self.shared.lock();
        if inner.config.triggers.blocked(&event) {
            return Ok(InputStatus::TriggerOff);
        }
        let now = inner.clock.now_ms();
        if let HostEvent::Cancelled { task_id } = &event {
            let task_id = task_id.clone();
            inner.queue.push(
                now,
                String::new(),
                HostEvent::Custom {
                    name: "task.cancelled".to_string(),
                    payload: json!({ "taskId": task_id }),
                },
            )?;
            inner.tasks.cancel(&task_id);
            let keys: Vec<String> = inner
                .effect_order
                .iter()
                .filter(|key| {
                    inner
                        .effects
                        .get(*key)
                        .map(|entry| {
                            entry.task_id.as_deref() == Some(task_id.as_str())
                                && matches!(entry.status, EffectStatus::Pending)
                        })
                        .unwrap_or(false)
                })
                .cloned()
                .collect();
            for key in keys {
                inner.cancel_effect(&key);
            }
            drop(inner);
            self.shared.notify();
            // Unblocking a cancelled await can start recovery work before a worker can take the cancellation event.
            self.pump(0)?;
            return Ok(InputStatus::Queued);
        }

        if let HostEvent::Chat {
            channel,
            user,
            text,
            ..
        } = &event
            && let Some(commands) = inner.commands.clone()
        {
            match commands.parse(channel, user, text, now) {
                Ok(Some(command)) => {
                    inner.queue.push(now, String::new(), event.clone())?;
                    inner.queue.push(
                        now,
                        String::new(),
                        HostEvent::Command {
                            channel: channel.clone(),
                            user: user.clone(),
                            command,
                        },
                    )?;
                    drop(inner);
                    self.shared.notify();
                    return Ok(InputStatus::Queued);
                }
                Ok(None) => {}
                Err(error) => inner.record_task_error(&error.tag, &error.message),
            }
        }

        if let HostEvent::Control { id, value } = &event {
            inner.queue.push(now, String::new(), event.clone())?;
            inner.controls[id] = value.clone();
        } else {
            inner.queue.push(now, String::new(), event)?;
        }
        drop(inner);
        self.shared.notify();
        Ok(InputStatus::Queued)
    }

    fn input_queue(&self) -> std::ops::Range<u64> {
        let inner = self.shared.lock();
        let next = inner.queue.next_seq();
        inner.queue.peek().map_or(next, |q| q.seq)..next
    }

    fn begin_tick(&mut self, now_ms: i64) -> Result<(), RunnerError> {
        self.ensure_running()?;
        {
            let mut inner = self.shared.lock();
            inner.clock.advance_to(now_ms);
            inner.tick_effects = 0;
            inner.tick_steps = 0;
            inner.prune_effects();
            let now = inner.clock.now_ms();
            inner.replay.push(ReplayEntry::Clock { seq: 0, at_ms: now });
        }
        self.fire_timers()
    }

    fn dispatch_one(&mut self) -> Result<Option<&'static str>, RunnerError> {
        let kind = self.shared.lock().queue.peek().map(|q| q.event.kind());
        Ok(if self.pump(1)? == 0 { None } else { kind })
    }

    fn tick(&mut self, now_ms: i64) -> Result<Vec<PendingEffect>, RunnerError> {
        self.begin_tick(now_ms)?;
        let max_inputs = self
            .config
            .as_ref()
            .map(|config| config.limits.max_slice_len)
            .unwrap_or(1_024);
        self.pump(max_inputs)?;
        Ok(self.collect_pending())
    }

    fn snapshot(&self) -> Result<Vec<u8>, RunnerError> {
        let bundle = self.bundle.as_ref().ok_or(RunnerError::NotLoaded)?;
        let config = self.config.as_ref().ok_or(RunnerError::NotLoaded)?;
        let vm = match self.suspend_now()? {
            Some(bytes) => {
                *self
                    .suspended
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()) = Some(bytes.clone());
                bytes
            }
            None => {
                let stored = self
                    .suspended
                    .lock()
                    .unwrap_or_else(|error| error.into_inner())
                    .clone();
                match stored {
                    Some(bytes) => bytes,
                    None => {
                        return Err(RunnerError::Step(
                            "the program ended; there is no vm state to checkpoint".to_string(),
                        ));
                    }
                }
            }
        };
        let inner = self.shared.lock();
        let envelope = inner.to_envelope(
            &config.build_id,
            &bundle.goof_id,
            &config.instance_id,
            &bundle.fingerprint,
            encode_vm(&vm),
        );
        encode(&envelope)
    }

    fn restore(&mut self, bytes: &[u8]) -> Result<(), RunnerError> {
        let envelope = decode(bytes)?;
        let bundle = self.bundle.as_ref().ok_or(RunnerError::NotLoaded)?;
        let config = self.config.as_ref().ok_or(RunnerError::NotLoaded)?;
        check_same_build(&envelope, &config.build_id, &bundle.fingerprint)?;
        let vm = decode_vm(&envelope.vm_b64)?;
        self.stop()?;
        {
            let mut inner = self.shared.lock();
            inner.apply_envelope(&envelope);
            inner.started = true;
        }
        *self
            .suspended
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(vm);
        self.ensure_running()?;
        Ok(())
    }

    fn fork(&mut self, label: &str) -> Result<Box<dyn GoofRunner + '_>, RunnerError> {
        let bytes = self.snapshot()?;
        let bundle = self.bundle.clone().ok_or(RunnerError::NotLoaded)?;
        let mut config = self.config.clone().ok_or(RunnerError::NotLoaded)?;
        config.instance_id = format!("{}-fork-{}", config.instance_id, sanitize_label(label));
        let mut branch = PsychoRunner::new();
        if let Some(sim) = self.sim.clone() {
            branch = branch.with_simulation_host(sim);
        }
        if let Some(commands) = self.commands.clone() {
            branch = branch.with_commands(commands);
        }
        branch.load(&bundle, &config, self.gate.grants())?;
        branch.restore(&bytes)?;
        {
            let mut inner = branch.shared.lock();
            let forked = inner.random.fork(label);
            inner.random = forked;
        }
        Ok(Box::new(branch))
    }

    fn step(&mut self) -> Result<StepResult, RunnerError> {
        self.ensure_running()?;
        {
            let mut inner = self.shared.lock();
            inner.tick_effects = 0;
            inner.tick_steps = 0;
        }
        self.fire_timers()?;
        let delivered = self.pump(1)?;
        let effects = self.collect_pending();
        let inner = self.shared.lock();
        Ok(StepResult {
            effects,
            state: inner.state.clone(),
            fingerprint: crate::contract::fingerprint(&inner.state),
            done: inner.finished.is_some(),
            delivered,
            quiescent: inner.is_idle(),
            task_errors: inner.tasks.errors().to_vec(),
        })
    }

    fn stop(&mut self) -> Result<(), RunnerError> {
        let running = self
            .driver
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .is_some();
        if !running {
            let mut inner = self.shared.lock();
            inner.started = false;
            return Ok(());
        }
        {
            let mut inner = self.shared.lock();
            inner.stop_requested = true;
            let keys: Vec<String> = inner.waiters.keys().cloned().collect();
            for key in keys {
                let kind = inner
                    .waiters
                    .get(&key)
                    .map(|waiter| waiter.kind)
                    .unwrap_or(WaiterKind::Event);
                let ready = match kind {
                    WaiterKind::Event => Ready::Value(Value::Null),
                    WaiterKind::Effect => Ready::Error {
                        name: "Error".to_string(),
                        tag: "goofs_cancelled".to_string(),
                        message: "the runner stopped".to_string(),
                    },
                };
                inner.resolve(&key, ready);
            }
            let pending: Vec<String> = inner
                .effect_order
                .iter()
                .filter(|key| {
                    inner
                        .effects
                        .get(*key)
                        .map(|entry| matches!(entry.status, EffectStatus::Pending))
                        .unwrap_or(false)
                })
                .cloned()
                .collect();
            for key in pending {
                inner.cancel_effect(&key);
            }
        }
        self.shared.notify();

        let deadline = Instant::now() + self.budget().saturating_mul(4);
        loop {
            {
                let inner = self.shared.lock();
                if inner.finished.is_some() {
                    break;
                }
            }
            if Instant::now() >= deadline {
                let _ = self.suspend_now();
                break;
            }
            std::thread::sleep(Duration::from_millis(2));
        }

        let driver = self
            .driver
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        if let Some(mut driver) = driver
            && let Some(handle) = driver.handle.take()
        {
            let _ = handle.join();
        }
        {
            let mut inner = self.shared.lock();
            inner.started = false;
        }
        Ok(())
    }

    fn settle_effect(&mut self, id: &str, outcome: EffectOutcome) -> Result<(), RunnerError> {
        {
            let mut inner = self.shared.lock();
            if !inner.effects.contains_key(id) {
                return Err(RunnerError::Other(format!("unknown effect {id}")));
            }
            if !inner.settle(id, outcome) {
                return Ok(());
            }
        }
        self.shared.notify();
        self.ensure_running()?;
        self.pump(0)?;
        Ok(())
    }

    fn pending_effects(&self) -> Vec<PendingEffect> {
        self.shared.lock().pending()
    }

    fn state(&self) -> Value {
        self.shared.lock().state.clone()
    }

    fn controls(&self) -> Value {
        self.shared.lock().controls.clone()
    }

    fn preset_host_state(&self, state: Value, controls: Value) {
        PsychoRunner::preset_host_state(self, state, controls)
    }

    fn drain_emitted(&mut self) -> Vec<HostEvent> {
        let mut inner = self.shared.lock();
        std::mem::take(&mut inner.emitted)
    }

    fn schedule_timer(&mut self, id: &str, at_ms: i64) -> Result<(), RunnerError> {
        let mut inner = self.shared.lock();
        inner.timers.schedule(id.to_string(), at_ms)?;
        Ok(())
    }

    fn next_timer_ms(&self) -> Option<i64> {
        self.shared.lock().timers.next_deadline()
    }

    fn timer_revision(&self) -> (u64, usize) {
        let inner = self.shared.lock();
        (inner.timers.next_seq(), inner.timers.len())
    }

    fn replay_log(&self) -> Vec<ReplayEntry> {
        self.shared.lock().replay.entries().to_vec()
    }

    fn task_errors(&self) -> Vec<TaskError> {
        self.shared.lock().tasks.errors().to_vec()
    }

    fn is_finished(&self) -> bool {
        self.shared.lock().finished.is_some()
    }
}

fn sanitize_label(label: &str) -> String {
    label
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '-'
            }
        })
        .take(32)
        .collect()
}

/// Replays saved entries into a restored runner, in order.
pub fn replay_entries(
    runner: &mut dyn GoofRunner,
    entries: &[ReplayEntry],
) -> Result<(), RunnerError> {
    for entry in entries {
        match entry {
            ReplayEntry::Event { event, .. } => {
                runner.push_event(event.clone())?;
            }
            ReplayEntry::Clock { at_ms, .. } => {
                runner.tick(*at_ms)?;
            }
            ReplayEntry::Settle { id, outcome, .. } => {
                runner.settle_effect(id, outcome.clone())?;
            }
            ReplayEntry::Effect { .. }
            | ReplayEntry::Random { .. }
            | ReplayEntry::TaskError { .. }
            | ReplayEntry::Fault { .. } => {}
        }
    }
    Ok(())
}

/// A serializable view of the host state, for tooling that inspects a checkpoint.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostStateView {
    pub state: Value,
    pub controls: Value,
    pub clock_ms: i64,
    pub random_state: u64,
    pub queued: usize,
    pub pending_effects: usize,
}

impl PsychoRunner {
    /// The fault that ended the run, if a program error did.
    pub fn fault(&self) -> Option<(String, String)> {
        let inner = self.shared.lock();
        match &inner.finished {
            Some(RunEnd::Fault { tag, message }) => Some((tag.clone(), message.clone())),
            Some(RunEnd::Interrupted(reason)) => {
                Some(("goofs_interrupted".to_string(), reason.clone()))
            }
            _ => None,
        }
    }

    /// The host state as one serializable value.
    pub fn host_state_view(&self) -> HostStateView {
        let inner = self.shared.lock();
        HostStateView {
            state: inner.state.clone(),
            controls: inner.controls.clone(),
            clock_ms: inner.clock.now_ms(),
            random_state: inner.random.state(),
            queued: inner.queue.len(),
            pending_effects: inner.pending().len(),
        }
    }
}
