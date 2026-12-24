//! Host-owned event queues, tasks, timers and the seeded clock and random source.

use std::collections::{BTreeMap, VecDeque};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{HostEvent, RunnerError};

/// One event waiting for the program.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QueuedEvent {
    pub seq: u64,
    pub at_ms: i64,
    pub task_id: String,
    pub event: HostEvent,
    /// The host derived the event from the clock and its timers, so replaying the clock reproduces it.
    #[serde(default)]
    pub derived: bool,
}

/// An ordered, bounded queue of host events.
#[derive(Debug, Clone)]
pub struct EventQueue {
    items: VecDeque<QueuedEvent>,
    max: usize,
    next_seq: u64,
}

impl EventQueue {
    /// An empty queue that holds at most `max` events.
    pub fn new(max: usize) -> Self {
        Self {
            items: VecDeque::new(),
            max: max.max(1),
            next_seq: 1,
        }
    }

    /// Appends an event and returns its sequence number.
    pub fn push(
        &mut self,
        at_ms: i64,
        task_id: String,
        event: HostEvent,
    ) -> Result<u64, RunnerError> {
        self.push_with(at_ms, task_id, event, false)
    }

    /// Appends an event the host derived from the clock and its timers.
    pub fn push_derived(
        &mut self,
        at_ms: i64,
        task_id: String,
        event: HostEvent,
    ) -> Result<u64, RunnerError> {
        self.push_with(at_ms, task_id, event, true)
    }

    fn push_with(
        &mut self,
        at_ms: i64,
        task_id: String,
        event: HostEvent,
        derived: bool,
    ) -> Result<u64, RunnerError> {
        if self.items.len() >= self.max {
            return Err(RunnerError::Limit(format!(
                "event queue holds its maximum of {} events",
                self.max
            )));
        }
        let seq = self.next_seq;
        self.next_seq += 1;
        self.items.push_back(QueuedEvent {
            seq,
            at_ms,
            task_id,
            event,
            derived,
        });
        Ok(seq)
    }

    /// How many more events the queue can hold.
    pub fn remaining(&self) -> usize {
        self.max - self.items.len()
    }

    /// Takes the oldest event.
    pub fn pop(&mut self) -> Option<QueuedEvent> {
        self.items.pop_front()
    }

    /// The oldest event without taking it.
    pub fn peek(&self) -> Option<&QueuedEvent> {
        self.items.front()
    }

    /// How many events wait.
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// Whether the queue is empty.
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// The queued events, oldest first.
    pub fn items(&self) -> Vec<QueuedEvent> {
        self.items.iter().cloned().collect()
    }

    /// The sequence number the next event gets.
    pub fn next_seq(&self) -> u64 {
        self.next_seq
    }

    /// Replaces the queue with saved events.
    pub fn restore(&mut self, items: Vec<QueuedEvent>, next_seq: u64) {
        self.items = items.into_iter().collect();
        self.next_seq = next_seq.max(1);
    }

    /// Drops every queued event.
    pub fn clear(&mut self) {
        self.items.clear();
    }
}

/// One scheduled host timer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TimerEntry {
    pub id: String,
    pub at_ms: i64,
    pub seq: u64,
}

/// Timers ordered by deadline, then by the sequence they were scheduled in.
#[derive(Debug, Clone)]
pub struct TimerSet {
    entries: BTreeMap<(i64, u64), TimerEntry>,
    next_seq: u64,
    max: usize,
}

impl Default for TimerSet {
    fn default() -> Self {
        Self::new(256)
    }
}

impl TimerSet {
    /// An empty set that holds at most `max` timers.
    pub fn new(max: usize) -> Self {
        Self {
            entries: BTreeMap::new(),
            next_seq: 1,
            max: max.max(1),
        }
    }

    /// Schedules a timer and returns its sequence number; the same id replaces its pending timer.
    pub fn schedule(&mut self, id: impl Into<String>, at_ms: i64) -> Result<u64, RunnerError> {
        let id = id.into();
        self.entries.retain(|_, entry| entry.id != id);
        if self.entries.len() >= self.max {
            return Err(RunnerError::Limit(format!(
                "timer set holds its maximum of {} timers",
                self.max
            )));
        }
        let seq = self.next_seq;
        self.next_seq += 1;
        self.entries
            .insert((at_ms, seq), TimerEntry { id, at_ms, seq });
        Ok(seq)
    }

    /// Cancels the pending timer with an id; returns whether one was scheduled.
    pub fn cancel(&mut self, id: &str) -> bool {
        let before = self.entries.len();
        self.entries.retain(|_, entry| entry.id != id);
        self.entries.len() != before
    }

    /// Takes every timer due at or before `now_ms`, in deadline then sequence order.
    pub fn take_due(&mut self, now_ms: i64) -> Vec<TimerEntry> {
        self.take_due_upto(now_ms, usize::MAX)
    }

    /// Takes at most `max` timers due at or before `now_ms`, in firing order.
    pub fn take_due_upto(&mut self, now_ms: i64, max: usize) -> Vec<TimerEntry> {
        let keys: Vec<(i64, u64)> = self
            .entries
            .range((i64::MIN, 0)..=(now_ms, u64::MAX))
            .map(|(key, _)| *key)
            .take(max)
            .collect();
        keys.into_iter()
            .filter_map(|key| self.entries.remove(&key))
            .collect()
    }

    /// The earliest deadline still scheduled.
    pub fn next_deadline(&self) -> Option<i64> {
        self.entries.keys().next().map(|(at_ms, _)| *at_ms)
    }

    /// How many timers are scheduled.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether no timer is scheduled.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Every scheduled timer, in firing order.
    pub fn entries(&self) -> Vec<TimerEntry> {
        self.entries.values().cloned().collect()
    }

    /// The sequence number the next timer gets.
    pub fn next_seq(&self) -> u64 {
        self.next_seq
    }

    /// Replaces the set with saved timers.
    pub fn restore(&mut self, entries: Vec<TimerEntry>, next_seq: u64) {
        self.entries = entries
            .into_iter()
            .map(|entry| ((entry.at_ms, entry.seq), entry))
            .collect();
        self.next_seq = next_seq.max(1);
    }
}

/// One task the host opened for a delivered event.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskInfo {
    pub id: String,
    pub event: String,
    pub started_ms: i64,
    pub cancelled: bool,
}

/// One contained failure of a task.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskError {
    pub task_id: String,
    pub tag: String,
    pub message: String,
    pub at_ms: i64,
}

/// The tasks a runner opened and the errors it contained.
#[derive(Debug, Clone)]
pub struct TaskTable {
    tasks: BTreeMap<String, TaskInfo>,
    errors: Vec<TaskError>,
    next: u64,
    max_tasks: usize,
    max_errors: usize,
}

impl Default for TaskTable {
    fn default() -> Self {
        Self::new(256, 256)
    }
}

impl TaskTable {
    /// An empty table bounded in tasks and errors.
    pub fn new(max_tasks: usize, max_errors: usize) -> Self {
        Self {
            tasks: BTreeMap::new(),
            errors: Vec::new(),
            next: 1,
            max_tasks: max_tasks.max(1),
            max_errors: max_errors.max(1),
        }
    }

    /// Opens a task for a delivered event and returns its id.
    pub fn open(&mut self, event: &str, at_ms: i64) -> String {
        if self.tasks.len() >= self.max_tasks {
            let oldest = self.tasks.keys().next().cloned();
            if let Some(key) = oldest {
                self.tasks.remove(&key);
            }
        }
        let id = format!("task-{}", self.next);
        self.next += 1;
        self.tasks.insert(
            id.clone(),
            TaskInfo {
                id: id.clone(),
                event: event.to_string(),
                started_ms: at_ms,
                cancelled: false,
            },
        );
        id
    }

    /// Marks a task cancelled; returns whether the task existed.
    pub fn cancel(&mut self, id: &str) -> bool {
        match self.tasks.get_mut(id) {
            Some(task) => {
                task.cancelled = true;
                true
            }
            None => false,
        }
    }

    /// Whether a task was cancelled.
    pub fn is_cancelled(&self, id: &str) -> bool {
        self.tasks
            .get(id)
            .map(|task| task.cancelled)
            .unwrap_or(true)
    }

    /// Records a contained task error, keeping the newest ones.
    pub fn record_error(
        &mut self,
        task_id: impl Into<String>,
        tag: impl Into<String>,
        message: impl Into<String>,
        at_ms: i64,
    ) {
        self.errors.push(TaskError {
            task_id: task_id.into(),
            tag: tag.into(),
            message: message.into(),
            at_ms,
        });
        if self.errors.len() > self.max_errors {
            let overflow = self.errors.len() - self.max_errors;
            self.errors.drain(0..overflow);
        }
    }

    /// The contained errors, oldest first.
    pub fn errors(&self) -> &[TaskError] {
        &self.errors
    }

    /// The open tasks.
    pub fn tasks(&self) -> Vec<TaskInfo> {
        self.tasks.values().cloned().collect()
    }

    /// Replaces the table with saved tasks and errors.
    pub fn restore(&mut self, tasks: Vec<TaskInfo>, errors: Vec<TaskError>, next: u64) {
        self.tasks = tasks
            .into_iter()
            .map(|task| (task.id.clone(), task))
            .collect();
        self.errors = errors;
        self.next = next.max(1);
    }

    /// The id the next task gets.
    pub fn next_id(&self) -> u64 {
        self.next
    }
}

/// The host clock the program reads through `Date` and `ctx.clock`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeededClock {
    start_ms: i64,
    now_ms: i64,
}

impl SeededClock {
    /// A clock that starts at `start_ms` and never runs backwards.
    pub fn new(start_ms: i64) -> Self {
        Self {
            start_ms,
            now_ms: start_ms,
        }
    }

    /// The current host time.
    pub fn now_ms(&self) -> i64 {
        self.now_ms
    }

    /// The time the clock started at.
    pub fn start_ms(&self) -> i64 {
        self.start_ms
    }

    /// Moves the clock forward; a time in the past leaves it where it is.
    pub fn advance_to(&mut self, now_ms: i64) -> i64 {
        if now_ms > self.now_ms {
            self.now_ms = now_ms;
        }
        self.now_ms
    }

    /// Sets the clock exactly, for a restore.
    pub fn set(&mut self, now_ms: i64) {
        self.now_ms = now_ms;
    }
}

/// A deterministic random source for the host and the simulated bindings.
#[derive(Debug, Clone)]
pub struct DeterministicRandom {
    state: u64,
}

impl DeterministicRandom {
    /// Creates a source with a seed.
    pub fn new(seed: u64) -> Self {
        Self { state: seed | 1 }
    }

    /// The next value in the sequence.
    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.state = x;
        x
    }

    /// The next value in the sequence as a float in `[0, 1)`.
    pub fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    /// The next value below `max_exclusive`, or zero when the bound is not positive.
    pub fn next_below(&mut self, max_exclusive: u64) -> u64 {
        if max_exclusive == 0 {
            return 0;
        }
        self.next_u64() % max_exclusive
    }

    /// Fills a buffer with deterministic bytes.
    pub fn fill_bytes(&mut self, out: &mut [u8]) {
        for chunk in out.chunks_mut(8) {
            let bytes = self.next_u64().to_le_bytes();
            chunk.copy_from_slice(&bytes[..chunk.len()]);
        }
    }

    /// The internal state, saved in snapshots.
    pub fn state(&self) -> u64 {
        self.state
    }

    /// Restores a saved state.
    pub fn restore(&mut self, state: u64) {
        self.state = state | 1;
    }

    /// A child source that is independent of this one.
    pub fn fork(&self, label: &str) -> Self {
        let mut mixed = self.state ^ 0x9e37_79b9_7f4a_7c15;
        for byte in label.as_bytes() {
            mixed = mixed
                .wrapping_mul(0x0000_0100_0000_01b3)
                .wrapping_add(u64::from(*byte) + 1);
        }
        Self::new(mixed)
    }
}

/// Reads a bounded dotted path such as `state.count`, `items[0].id` or `items.0.id`.
pub fn read_path<'a>(root: &'a Value, path: &str) -> Option<&'a Value> {
    let mut current = root;
    let trimmed = path.strip_prefix("state.").unwrap_or(path);
    if trimmed.is_empty() {
        return Some(current);
    }
    for segment in trimmed.split('.') {
        if segment.is_empty() {
            return None;
        }
        let (key, indices) = split_indices(segment)?;
        if !key.is_empty() {
            current = match current {
                Value::Array(values) => values.get(array_index(key)?)?,
                _ => current.get(key)?,
            };
        }
        for index in indices {
            current = current.get(index)?;
        }
    }
    Some(current)
}

fn split_indices(segment: &str) -> Option<(&str, Vec<usize>)> {
    let mut indices = Vec::new();
    let key_end = segment.find('[').unwrap_or(segment.len());
    let key = &segment[..key_end];
    let mut rest = &segment[key_end..];
    while !rest.is_empty() {
        if !rest.starts_with('[') {
            return None;
        }
        let close = rest.find(']')?;
        indices.push(array_index(&rest[1..close])?);
        rest = &rest[close + 1..];
    }
    Some((key, indices))
}

fn array_index(digits: &str) -> Option<usize> {
    if digits.len() > 9 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}
