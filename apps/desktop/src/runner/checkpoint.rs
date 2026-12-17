//! Checkpoints: the suspend/restore envelope, the replay log and the same-build checks.
//!
//! A checkpoint carries the VM bytes psychoscript produced plus every piece of host state the run
//! depends on, so a restore or a fork rebuilds the same sequence. Checkpoints never leave the
//! profile directory and never travel in a `.goof` package.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::events::{QueuedEvent, TaskError, TaskInfo, TimerEntry};
use super::{HostEffect, HostEvent, RunnerError};

/// The bytes every checkpoint starts with.
pub const CHECKPOINT_MAGIC: &[u8] = b"GFSNAP1";
/// The envelope format version; a different version is never resumed.
pub const CHECKPOINT_VERSION: u32 = 1;
/// The version of the host global set; a different set cannot resume a snapshot.
pub const HOST_GLOBALS_VERSION: u32 = 2;
/// The pinned VM the checkpoint was produced by.
pub const VM_PIN: &str = "psychoscript-0.10.0";

/// One entry of the ordered replay log.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ReplayEntry {
    Event {
        seq: u64,
        at_ms: i64,
        task_id: String,
        event: HostEvent,
    },
    Effect {
        seq: u64,
        at_ms: i64,
        id: String,
        effect: HostEffect,
    },
    Settle {
        seq: u64,
        at_ms: i64,
        id: String,
        outcome: super::EffectOutcome,
    },
    Clock {
        seq: u64,
        at_ms: i64,
    },
    Random {
        seq: u64,
        state: u64,
    },
    TaskError {
        seq: u64,
        at_ms: i64,
        task_id: String,
        tag: String,
        message: String,
    },
    Fault {
        seq: u64,
        at_ms: i64,
        tag: String,
        message: String,
    },
}

impl ReplayEntry {
    /// The sequence number of the entry.
    pub fn seq(&self) -> u64 {
        match self {
            Self::Event { seq, .. }
            | Self::Effect { seq, .. }
            | Self::Settle { seq, .. }
            | Self::Clock { seq, .. }
            | Self::Random { seq, .. }
            | Self::TaskError { seq, .. }
            | Self::Fault { seq, .. } => *seq,
        }
    }
}

/// The ordered log of everything the host did to a run.
#[derive(Debug, Clone)]
pub struct ReplayLog {
    entries: Vec<ReplayEntry>,
    max: usize,
    seq: u64,
}

impl Default for ReplayLog {
    fn default() -> Self {
        Self::new(4_096)
    }
}

impl ReplayLog {
    /// An empty log that keeps at most `max` entries.
    pub fn new(max: usize) -> Self {
        Self {
            entries: Vec::new(),
            max: max.max(1),
            seq: 1,
        }
    }

    /// Appends an entry and returns its sequence number.
    pub fn push(&mut self, mut entry: ReplayEntry) -> u64 {
        let seq = self.seq;
        self.seq += 1;
        set_seq(&mut entry, seq);
        self.entries.push(entry);
        if self.entries.len() > self.max {
            let overflow = self.entries.len() - self.max;
            self.entries.drain(0..overflow);
        }
        seq
    }

    /// The entries, oldest first.
    pub fn entries(&self) -> &[ReplayEntry] {
        &self.entries
    }

    /// The sequence number the next entry gets.
    pub fn next_seq(&self) -> u64 {
        self.seq
    }

    /// Replaces the log with saved entries.
    pub fn restore(&mut self, entries: Vec<ReplayEntry>, seq: u64) {
        self.entries = entries;
        self.seq = seq.max(1);
    }

    /// Drops every entry.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.seq = 1;
    }
}

fn set_seq(entry: &mut ReplayEntry, value: u64) {
    match entry {
        ReplayEntry::Event { seq, .. }
        | ReplayEntry::Effect { seq, .. }
        | ReplayEntry::Settle { seq, .. }
        | ReplayEntry::Clock { seq, .. }
        | ReplayEntry::Random { seq, .. }
        | ReplayEntry::TaskError { seq, .. }
        | ReplayEntry::Fault { seq, .. } => *seq = value,
    }
}

/// One saved waiter of a suspended run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WaiterState {
    pub key: String,
    pub kind: String,
    pub order: u64,
    pub ready: Option<ReadyState>,
}

/// The settled value of a waiter.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum ReadyState {
    Value {
        value: Value,
    },
    Error {
        name: String,
        tag: String,
        message: String,
    },
}

/// One saved effect of a suspended run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EffectState {
    pub id: String,
    pub effect: HostEffect,
    pub task_id: Option<String>,
    pub at_ms: i64,
    pub status: String,
    pub value: Option<Value>,
    pub tag: Option<String>,
    pub message: Option<String>,
    pub reported: bool,
}

/// Everything a checkpoint carries.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckpointEnvelope {
    pub version: u32,
    pub host_globals_version: u32,
    pub vm_pin: String,
    pub build_id: String,
    pub goof_id: String,
    pub instance_id: String,
    pub bundle_fingerprint: String,
    pub vm_b64: String,
    pub state: Value,
    pub controls: Value,
    pub clock_ms: i64,
    pub random_state: u64,
    pub queue: Vec<QueuedEvent>,
    pub queue_next_seq: u64,
    pub timers: Vec<TimerEntry>,
    pub timers_next_seq: u64,
    pub tasks: Vec<TaskInfo>,
    pub task_errors: Vec<TaskError>,
    pub tasks_next: u64,
    pub effects: Vec<EffectState>,
    pub effect_order: Vec<String>,
    pub waiters: Vec<WaiterState>,
    pub replay: Vec<ReplayEntry>,
    pub replay_seq: u64,
    pub host_calls: u64,
    pub emitted: Vec<HostEvent>,
    pub current_task: Option<String>,
}

/// Serializes a checkpoint.
pub fn encode(envelope: &CheckpointEnvelope) -> Result<Vec<u8>, RunnerError> {
    let body = serde_json::to_vec(envelope)
        .map_err(|error| RunnerError::Other(format!("checkpoint encode: {error}")))?;
    let mut out = Vec::with_capacity(CHECKPOINT_MAGIC.len() + body.len());
    out.extend_from_slice(CHECKPOINT_MAGIC);
    out.extend_from_slice(&body);
    Ok(out)
}

/// Reads a checkpoint and checks its format version.
pub fn decode(bytes: &[u8]) -> Result<CheckpointEnvelope, RunnerError> {
    if bytes.len() <= CHECKPOINT_MAGIC.len() || !bytes.starts_with(CHECKPOINT_MAGIC) {
        return Err(RunnerError::IncompatibleSnapshot);
    }
    let envelope: CheckpointEnvelope = serde_json::from_slice(&bytes[CHECKPOINT_MAGIC.len()..])
        .map_err(|_| RunnerError::IncompatibleSnapshot)?;
    if envelope.version != CHECKPOINT_VERSION
        || envelope.host_globals_version != HOST_GLOBALS_VERSION
        || envelope.vm_pin != VM_PIN
    {
        return Err(RunnerError::IncompatibleSnapshot);
    }
    Ok(envelope)
}

/// Encodes VM bytes for the envelope.
pub fn encode_vm(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Decodes VM bytes from the envelope.
pub fn decode_vm(text: &str) -> Result<Vec<u8>, RunnerError> {
    base64::engine::general_purpose::STANDARD
        .decode(text)
        .map_err(|_| RunnerError::IncompatibleSnapshot)
}

/// Checks that a checkpoint belongs to this build and this bundle.
pub fn check_same_build(
    envelope: &CheckpointEnvelope,
    build_id: &str,
    bundle_fingerprint: &str,
) -> Result<(), RunnerError> {
    if envelope.build_id != build_id {
        return Err(RunnerError::IncompatibleSnapshot);
    }
    if envelope.bundle_fingerprint != bundle_fingerprint {
        return Err(RunnerError::IncompatibleSnapshot);
    }
    Ok(())
}
