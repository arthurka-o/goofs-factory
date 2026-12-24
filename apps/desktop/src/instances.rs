//! Instance lifecycle and the local control loop for running goofs.

#[cfg(feature = "rune-ui")]
pub(crate) mod audition;
mod live_feed;
pub mod media;
#[cfg(feature = "rune-ui")]
pub mod rehearsal;
pub mod setup;

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, RwLock, Weak};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::contract::{fingerprint, fingerprint_bytes};
use crate::core::AppCore;
use crate::goofs::candidate::{AcceptedContract, record_accepted_contract};
use crate::goofs::error::{GoofError, GoofResult};
use crate::goofs::manifest::GoofRecord;
use crate::goofs::runtime::block_on;
use crate::goofs::service::GoofService;
use crate::goofs::sidecar_job::{SidecarJob, SidecarLauncher};
use crate::goofs::state;
use crate::overlay::{AssetCatalog, OverlayBus};
use crate::runner::sim::TestHost;
use crate::runner::{
    CommandEvent, EffectOutcome, GoofRunner, GrantSet, HostEffect, HostEvent, LogicBundle,
    PendingEffect, PsychoRunner, RunnerConfig, RunnerError, SimulationHost, StepResult,
};
use crate::storage::{CheckpointRecord, InstanceRecord, now_ms};

/// One manifest-listed view asset served to a running instance.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootAsset {
    pub mime: String,
    pub bytes: u64,
    pub sha256: String,
    pub hash: String,
}

/// The boot metadata of one instance, persisted so the server can render its page.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootInfo {
    pub instance_id: String,
    pub goof_id: String,
    pub name: String,
    #[serde(default)]
    pub view_hash: Option<String>,
    pub initial_state: Value,
    pub controls: Value,
    #[serde(default)]
    pub control_defs: Value,
    #[serde(default)]
    pub scene_spec: Option<Value>,
    pub theme: Value,
    #[serde(default)]
    pub audio_cues: Vec<String>,
    #[serde(default)]
    pub assets: BTreeMap<String, BootAsset>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub media: BTreeMap<String, BootAsset>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub setup_tree: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub local_voices: BTreeMap<String, String>,
}

/// One live integration call: JSON params in, JSON value out.
pub type IntegrationCall = Arc<dyn Fn(&Value) -> GoofResult<Value> + Send + Sync>;

/// The live services a running instance reaches through its effect bindings.
#[derive(Clone)]
pub struct LiveIntegrations {
    pub obs: Arc<crate::desktop::ObsRuntime>,
    pub twitch: Arc<crate::desktop::TwitchRuntime>,
    pub llm: IntegrationCall,
    pub tts: IntegrationCall,
}

#[derive(Clone, Debug)]
pub struct LiveEntry {
    pub actor: String,
    pub summary: String,
    pub outcome: String,
    pub replay: Option<uuid::Uuid>,
}

#[derive(Clone, Debug, Default)]
pub struct LiveFeedback {
    pub input: Option<&'static str>,
    pub action: Option<(&'static str, &'static str)>,
    pub feed: VecDeque<LiveEntry>,
    originals: HashMap<uuid::Uuid, HostEvent>,
}

impl LiveFeedback {
    fn push(
        &mut self,
        actor: String,
        summary: String,
        outcome: String,
        replay: Option<uuid::Uuid>,
    ) {
        if self.feed.len() >= live_feed::FEED_LIMIT
            && let Some(id) = self.feed.pop_front().and_then(|row| row.replay)
        {
            self.originals.remove(&id);
        }
        self.feed.push_back(LiveEntry {
            actor,
            summary,
            outcome,
            replay,
        });
    }

    fn record_input(
        &mut self,
        pending: live_feed::PendingEntry,
        event: HostEvent,
    ) -> Option<uuid::Uuid> {
        let (actor, summary, outcome) = match pending {
            live_feed::PendingEntry::Chat { actor, body } => (actor, body, String::new()),
            live_feed::PendingEntry::Command {
                actor,
                summary,
                raw,
            } => {
                if let Some(last) = self.feed.back()
                    && last.actor == actor
                    && last.summary == raw
                    && last.outcome.is_empty()
                    && let Some(id) = self.feed.pop_back().and_then(|row| row.replay)
                {
                    self.originals.remove(&id);
                }
                (actor, summary, "Command".into())
            }
            live_feed::PendingEntry::Entry {
                actor,
                summary,
                outcome,
            } => (actor, summary, outcome),
        };
        let replay = if live_feed::replayable(&event) {
            let id = uuid::Uuid::new_v4();
            self.originals.insert(id, event);
            Some(id)
        } else {
            None
        };
        let summary = if replay.is_none() && outcome.is_empty() {
            "Chat message".into()
        } else {
            summary
        };
        self.push(actor, summary, outcome, replay);
        replay
    }

    fn record_outcome(&mut self, label: &'static str, status: &'static str) {
        if status != "Pending"
            && let Some(entry) = self.feed.iter_mut().rev().find(|entry| {
                entry.actor == "Goof" && entry.summary == label && entry.outcome == "Pending"
            })
        {
            entry.outcome = status.to_string();
            return;
        }
        self.push("Goof".into(), label.into(), status.into(), None);
    }

    fn finish_input(&mut self, id: uuid::Uuid, changed: bool, emitted: &[HostEvent]) {
        let Some(row) = self
            .feed
            .iter_mut()
            .rev()
            .find(|row| row.replay == Some(id))
        else {
            return;
        };
        let reason = live_feed::ignored(emitted);
        if row.outcome.is_empty() {
            if !changed && reason.is_none() {
                return;
            }
            row.summary = "Chat message".into();
        }
        row.outcome = reason
            .unwrap_or(if changed {
                "Triggered"
            } else {
                "No immediate change"
            })
            .into();
    }

    fn observe(&mut self, effect: &HostEffect, outcome: Option<&EffectOutcome>) {
        let label = match effect {
            HostEffect::ChatSend { .. } => "Chat reply",
            HostEffect::TtsSpeak { .. } => "Speech request",
            HostEffect::LlmComplete { .. } => "AI request",
            HostEffect::ObsWrite { .. } => "OBS change",
            HostEffect::ObsRead { .. } => "OBS lookup",
            HostEffect::ObsStreamStop => "Stop OBS stream",
            HostEffect::Twitch { .. } => "Twitch request",
            HostEffect::AudioPlay { .. } => "Audio cue",
            _ => return,
        };
        let status = match outcome {
            None => "Pending",
            Some(EffectOutcome::Error { tag, .. }) => match tag.as_str() {
                "goofs_denied" | "permission_denied" => "Permission denied",
                "integration_unavailable" => "Unavailable",
                _ => "Failed",
            },
            Some(EffectOutcome::Ok { value }) if value["pendingId"].is_string() => {
                "Awaiting approval"
            }
            Some(EffectOutcome::Ok { value })
                if value["result"]["Rejected"]["reason"] == "the stream stop is not armed" =>
            {
                "Not armed"
            }
            Some(EffectOutcome::Ok { value })
                if value["result"]["Rejected"]["reason"] == "the instance is read only" =>
            {
                "Read only"
            }
            Some(EffectOutcome::Ok { value })
                if value["ok"] == false || value["played"] == false =>
            {
                "Not applied"
            }
            Some(EffectOutcome::Ok { .. }) => "Accepted",
        };
        self.action = Some((label, status));
        self.record_outcome(label, status);
    }
}

struct Active {
    runner: Box<dyn GoofRunner>,
    config: RunnerConfig,
    grants: GrantSet,
    bundle: LogicBundle,
    goof_id: String,
    build_id: String,
    boot: BootInfo,
    rev: i64,
    state: Value,
    controls: Value,
    state_schema: Value,
    control_defs: Value,
    status: String,
    in_flight: HashSet<String>,
    feedback: LiveFeedback,
    stream_stop_arm: Arc<StreamStopArm>,
    clock_ms: i64,
    timer_wake: Arc<TimerWake>,
}

impl Drop for Active {
    fn drop(&mut self) {
        self.timer_wake.stop();
    }
}

/// One running-lifetime wake token for an instance's timer thread.
struct TimerWake {
    state: Mutex<TimerWakeState>,
    changed: Condvar,
    stopped: AtomicBool,
}

#[derive(Default)]
struct TimerWakeState {
    version: u64,
}

impl TimerWake {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(TimerWakeState::default()),
            changed: Condvar::new(),
            stopped: AtomicBool::new(false),
        })
    }

    fn lock(&self) -> MutexGuard<'_, TimerWakeState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn version(&self) -> u64 {
        self.lock().version
    }

    fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    fn notify(&self) {
        let mut state = self.lock();
        state.version = state.version.wrapping_add(1);
        drop(state);
        self.changed.notify_all();
    }

    fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.notify();
    }

    /// Waits until a notification arrives after the given version, or the slot stops.
    fn wait_for_change<'a>(
        &self,
        mut state: MutexGuard<'a, TimerWakeState>,
        version: u64,
    ) -> MutexGuard<'a, TimerWakeState> {
        while state.version == version && !self.is_stopped() {
            state = self
                .changed
                .wait(state)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        state
    }
}

/// The services a timer thread needs, holding the active instances only weakly.
struct SchedulerHost {
    core: AppCore,
    goofs: GoofService,
    bus: OverlayBus,
    assets: Arc<RwLock<AssetCatalog>>,
    active: Weak<Mutex<HashMap<String, Active>>>,
    media_pins: Arc<RwLock<()>>,
    sim: Arc<TestHost>,
    test_mode: bool,
    live: Weak<Mutex<Option<LiveIntegrations>>>,
}

impl SchedulerHost {
    fn from_manager(manager: &InstanceManager) -> Self {
        Self {
            core: manager.core.clone(),
            goofs: manager.goofs.clone(),
            bus: manager.bus.clone(),
            assets: manager.assets.clone(),
            active: Arc::downgrade(&manager.active),
            media_pins: manager.media_pins.clone(),
            sim: manager.sim.clone(),
            test_mode: manager.test_mode,
            live: Arc::downgrade(&manager.live),
        }
    }

    fn manager(&self) -> Option<InstanceManager> {
        Some(InstanceManager {
            core: self.core.clone(),
            goofs: self.goofs.clone(),
            bus: self.bus.clone(),
            assets: self.assets.clone(),
            active: self.active.upgrade()?,
            studio: Default::default(),
            media_pins: self.media_pins.clone(),
            sim: self.sim.clone(),
            test_mode: self.test_mode,
            live: self.live.upgrade()?,
        })
    }
}

enum TimerOutcome {
    Fired,
    NoProgress,
    Failed,
    Stale,
}

/// Runner clocks at or above this are wall-clock epochs, not synthetic test times.
const EPOCH_FLOOR_MS: i64 = 1_000_000_000_000;

/// Sleeps until the runner's next timer, then ticks the instance at that deadline.
fn timer_loop(host: SchedulerHost, instance_id: String, slot: Arc<TimerWake>) {
    // Maps one synthetic runner deadline to a monotonic instant so a notified
    // wait does not restart its full delay when no event moved the clock.
    let mut anchor: Option<(i64, i64, Instant)> = None;
    loop {
        if slot.is_stopped() {
            break;
        }
        let Some(manager) = host.manager() else {
            break;
        };
        let snapshot = manager.timer_snapshot(&instance_id, &slot);
        drop(manager);
        let Some((next, clock, version)) = snapshot else {
            break;
        };
        let mut state = slot.lock();
        if state.version != version || slot.is_stopped() {
            drop(state);
            continue;
        }
        match next {
            None => {
                anchor = None;
                state = slot.wait_for_change(state, version);
                drop(state);
            }
            Some(at) => {
                let epoch = clock >= EPOCH_FLOOR_MS;
                let delay = if epoch {
                    // Wall-clock deadlines catch up when event handling ran long.
                    Duration::from_millis(at.saturating_sub(now_ms().max(clock)).max(0) as u64)
                } else {
                    let full = at.saturating_sub(clock).max(0);
                    let now = Instant::now();
                    match anchor {
                        Some((anchor_clock, anchor_deadline, anchor_instant))
                            if anchor_clock == clock && anchor_deadline == at =>
                        {
                            Duration::from_millis(full as u64)
                                .saturating_sub(now.saturating_duration_since(anchor_instant))
                        }
                        _ => {
                            anchor = Some((clock, at, now));
                            Duration::from_millis(full as u64)
                        }
                    }
                };
                if delay.is_zero() {
                    drop(state);
                } else {
                    let (guard, timeout) = slot
                        .changed
                        .wait_timeout(state, delay)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    drop(guard);
                    if !timeout.timed_out() {
                        continue;
                    }
                }
                // The manager is dropped before any wait below, so a waiting
                // scheduler never keeps the instance map alive.
                let outcome = {
                    let Some(manager) = host.manager() else {
                        break;
                    };
                    let wake_at = if epoch { at.max(now_ms()) } else { at };
                    manager.run_timer(&instance_id, &slot, wake_at)
                };
                match outcome {
                    TimerOutcome::Fired => {}
                    TimerOutcome::NoProgress => {
                        // Due timers can outnumber the queue room; retry after the
                        // program has had a chance to consume what is already queued.
                        let state = slot.lock();
                        if state.version == version && !slot.is_stopped() {
                            let (state, _) = slot
                                .changed
                                .wait_timeout(state, Duration::from_millis(50))
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
                            drop(state);
                        } else {
                            drop(state);
                        }
                    }
                    TimerOutcome::Failed => {
                        let state = slot.lock();
                        let state = slot.wait_for_change(state, version);
                        drop(state);
                    }
                    TimerOutcome::Stale => break,
                }
            }
        }
    }
}

/// One running-lifetime arming token for the irreversible stream stop.
#[derive(Debug)]
pub(crate) struct StreamStopArm {
    state: Mutex<StreamStopArmState>,
}

#[derive(Debug, Clone, Copy)]
struct StreamStopArmState {
    generation: u64,
    armed: bool,
}

impl StreamStopArm {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(StreamStopArmState {
                generation: 1,
                armed: false,
            }),
        })
    }

    fn lock(&self) -> MutexGuard<'_, StreamStopArmState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub(crate) fn set_armed(&self, armed: bool) {
        let mut state = self.lock();
        if state.armed != armed {
            state.armed = armed;
            state.generation = state.generation.saturating_add(1);
        }
    }

    pub(crate) fn is_armed(&self) -> bool {
        self.lock().armed
    }

    pub(crate) fn armed_generation(&self) -> Option<u64> {
        let state = self.lock();
        state.armed.then_some(state.generation)
    }

    pub(crate) fn consume_generation(&self, generation: u64) -> bool {
        let mut state = self.lock();
        if !state.armed || state.generation != generation {
            return false;
        }
        state.armed = false;
        state.generation = state.generation.saturating_add(1);
        true
    }

    pub(crate) fn consume(&self) -> bool {
        let mut state = self.lock();
        if !state.armed {
            return false;
        }
        state.armed = false;
        state.generation = state.generation.saturating_add(1);
        true
    }

    fn revoke(&self) {
        let mut state = self.lock();
        state.armed = false;
        state.generation = state.generation.saturating_add(1);
    }
}

struct ActiveOutput {
    state: Value,
    controls: Value,
    rev: i64,
    goof_id: String,
    theme: Value,
    effects: Vec<Value>,
    emitted: Vec<HostEvent>,
}

/// The lifecycle and control loop of the running instances.
#[derive(Clone)]
pub struct InstanceManager {
    core: AppCore,
    goofs: GoofService,
    bus: OverlayBus,
    assets: Arc<RwLock<AssetCatalog>>,
    active: Arc<Mutex<HashMap<String, Active>>>,
    media_pins: Arc<RwLock<()>>,
    studio: Arc<Mutex<Option<Arc<setup::StudioBuild>>>>,
    sim: Arc<TestHost>,
    test_mode: bool,
    live: Arc<Mutex<Option<LiveIntegrations>>>,
}

impl std::fmt::Debug for InstanceManager {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let active = self.active.lock().map(|map| map.len()).unwrap_or(0);
        f.debug_struct("InstanceManager")
            .field("active", &active)
            .field("test_mode", &self.test_mode)
            .finish()
    }
}

impl InstanceManager {
    /// Builds the manager around the core services.
    pub fn new(
        core: AppCore,
        goofs: GoofService,
        bus: OverlayBus,
        assets: Arc<RwLock<AssetCatalog>>,
    ) -> Self {
        let test_mode = core.mode().test_mode;
        Self {
            core,
            goofs,
            bus,
            assets,
            active: Arc::new(Mutex::new(HashMap::new())),
            media_pins: Default::default(),
            studio: Default::default(),
            sim: Arc::new(TestHost::new(1)),
            test_mode,
            live: Arc::new(Mutex::new(None)),
        }
    }

    /// Attaches the live integration runtimes after they are built.
    pub fn attach_integrations(&self, live: LiveIntegrations) {
        *self
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(live);
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Active>> {
        self.active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn boot_key(instance_id: &str) -> String {
        format!("instance.boot.{instance_id}")
    }

    fn load_boot(&self, instance_id: &str) -> GoofResult<Option<BootInfo>> {
        let Some(raw) = self.core.storage().setting(&Self::boot_key(instance_id))? else {
            return Ok(None);
        };
        if raw.trim().is_empty() {
            return Ok(None);
        }
        let boot: BootInfo = serde_json::from_str(&raw)
            .map_err(|error| GoofError::new("invalid_instance", error.to_string()))?;
        Ok(Some(boot))
    }

    fn store_boot(&self, boot: &BootInfo) -> GoofResult<()> {
        self.core.storage().set_setting(
            &Self::boot_key(&boot.instance_id),
            &serde_json::to_string(boot)?,
        )?;
        Ok(())
    }

    /// Returns the boot metadata of one instance.
    pub fn boot_info(&self, instance_id: &str) -> Option<BootInfo> {
        if let Some(active) = self.lock().get(instance_id) {
            return Some(active.boot.clone());
        }
        self.load_boot(instance_id).ok().flatten()
    }

    /// Boot metadata for an overlay page, re-registering the view bundle after a restart.
    pub fn overlay_boot(&self, instance_id: &str) -> Option<BootInfo> {
        let mut boot = self.boot_info(instance_id)?;
        if let Err(error) = self.ensure_view_asset(instance_id, &mut boot) {
            tracing::warn!(instance = %instance_id, error = %error, "overlay view asset could not be restored");
        }
        Some(boot)
    }

    fn ensure_view_asset(&self, instance_id: &str, boot: &mut BootInfo) -> GoofResult<()> {
        let Some(view_hash) = boot.view_hash.clone() else {
            return Ok(());
        };
        {
            let assets = self
                .assets
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if assets.get(&view_hash).is_some()
                && boot
                    .assets
                    .values()
                    .all(|asset| assets.get(&asset.hash).is_some())
            {
                return Ok(());
            }
        }
        let identities = boot_asset_identities(boot)?;
        if self.restore_pinned_view_assets(instance_id, &view_hash, &identities)? {
            self.prune_staged_assets(instance_id, boot);
            return Ok(());
        }
        let record = self.goofs.record(&boot.goof_id)?;
        let built = self.bundle_view(instance_id, &record)?;
        if !bundled_matches_boot(&built, boot) {
            return Err(GoofError::new(
                "invalid_asset",
                "the live view does not match the pinned boot assets",
            ));
        }
        self.stage_bundled_view(instance_id, &built)?;
        self.prune_staged_assets(instance_id, boot);
        Ok(())
    }

    fn prune_staged_assets(&self, instance_id: &str, boot: &BootInfo) {
        if let Err(error) = self.prune_staged_assets_inner(instance_id, boot) {
            tracing::warn!(instance = %instance_id, error = %error, "staged assets could not be pruned");
        }
    }

    fn prune_staged_assets_inner(&self, instance_id: &str, boot: &BootInfo) -> GoofResult<()> {
        let assets_dir = self
            .core
            .paths()
            .root
            .join("instances")
            .join(instance_id)
            .join("assets");
        let entries = match std::fs::read_dir(&assets_dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error.into()),
        };
        let mut referenced = HashSet::new();
        for asset in boot.assets.values() {
            referenced.insert(asset.hash.clone());
        }
        for (key, raw) in self.core.storage().settings()? {
            if !key.starts_with("instance.boot.") || raw.trim().is_empty() {
                continue;
            }
            let stored: BootInfo = serde_json::from_str(&raw)
                .map_err(|error| GoofError::new("invalid_instance", error.to_string()))?;
            for asset in stored.assets.values() {
                referenced.insert(asset.hash.clone());
            }
        }
        for entry in entries {
            let entry = entry?;
            let file_type = entry.file_type()?;
            if !file_type.is_file() {
                continue;
            }
            let file_name = entry.file_name();
            let Some(name) = file_name.to_str() else {
                continue;
            };
            if !is_sha256_digest(name) || referenced.contains(name) {
                continue;
            }
            let path = entry.path();
            let catalog_references = {
                let assets = self
                    .assets
                    .read()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                assets
                    .get(name)
                    .is_some_and(|entry| entry.file.as_path() == path.as_path())
            };
            if catalog_references {
                continue;
            }
            if let Err(error) = std::fs::remove_file(&path)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                return Err(error.into());
            }
        }
        Ok(())
    }

    fn restore_pinned_view_assets(
        &self,
        instance_id: &str,
        view_hash: &str,
        identities: &BTreeMap<String, (String, u64)>,
    ) -> GoofResult<bool> {
        if !is_sha256_digest(view_hash) {
            return Err(GoofError::new(
                "invalid_asset",
                "the pinned view hash is not safe",
            ));
        }
        let out_dir = self.core.paths().root.join("instances").join(instance_id);
        let view_path = out_dir.join("view.js");
        let view_bytes = match std::fs::read(&view_path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        if fingerprint_bytes(&view_bytes) != view_hash {
            return Ok(false);
        }
        let mut staged_assets = Vec::with_capacity(identities.len());
        for (hash, (mime, bytes)) in identities {
            if !is_sha256_digest(hash) {
                return Err(GoofError::new(
                    "invalid_asset",
                    "the pinned asset hash is not safe",
                ));
            }
            let path = out_dir.join("assets").join(hash);
            let contents = match std::fs::read(&path) {
                Ok(contents) => contents,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
                Err(error) => return Err(error.into()),
            };
            if contents.len() as u64 > MAX_GOOF_ASSET_BYTES
                || contents.len() as u64 != *bytes
                || fingerprint_bytes(&contents) != *hash
            {
                return Ok(false);
            }
            staged_assets.push((hash.clone(), path, mime.clone()));
        }
        let mut assets = self
            .assets
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !assets.insert_file(view_hash, view_path, "text/javascript; charset=utf-8") {
            return Err(GoofError::new("invalid_asset", "the view hash is not safe"));
        }
        for (hash, path, mime) in staged_assets {
            if !assets.insert_file(&hash, path, &mime) {
                return Err(GoofError::new(
                    "invalid_asset",
                    "the asset hash is not safe",
                ));
            }
        }
        Ok(true)
    }

    fn stage_bundled_view(&self, instance_id: &str, built: &BundledView) -> GoofResult<()> {
        if !is_sha256_digest(&built.hash)
            || built.asset_bytes.keys().any(|hash| !is_sha256_digest(hash))
        {
            return Err(GoofError::new(
                "invalid_asset",
                "the view asset hash is not safe",
            ));
        }
        let out_dir = self.core.paths().root.join("instances").join(instance_id);
        let assets_dir = out_dir.join("assets");
        std::fs::create_dir_all(&assets_dir)?;
        let view_path = out_dir.join("view.js");
        if !staged_bytes_match(&view_path, &built.hash, built.bytes.len() as u64) {
            crate::goofs::fsutil::write_atomic(&view_path, &built.bytes)?;
        }
        let mut staged_assets = Vec::with_capacity(built.asset_bytes.len());
        for (hash, bytes) in &built.asset_bytes {
            let path = assets_dir.join(hash);
            if !staged_bytes_match(&path, hash, bytes.len() as u64) {
                crate::goofs::fsutil::write_atomic(&path, bytes)?;
            }
            let mime = built
                .asset_mimes
                .get(hash)
                .ok_or_else(|| GoofError::new("invalid_asset", "the asset MIME type is missing"))?
                .clone();
            staged_assets.push((hash.clone(), path, mime));
        }
        let mut assets = self
            .assets
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !assets.insert_file(&built.hash, view_path, "text/javascript; charset=utf-8") {
            return Err(GoofError::new("invalid_asset", "the view hash is not safe"));
        }
        for (hash, path, mime) in staged_assets {
            if !assets.insert_file(&hash, path, &mime) {
                return Err(GoofError::new(
                    "invalid_asset",
                    "the asset hash is not safe",
                ));
            }
        }
        Ok(())
    }

    /// The current state/controls/theme snapshot of one instance for the overlay socket.
    pub fn overlay_snapshot(&self, instance_id: &str) -> Option<Value> {
        if let Some(snapshot) = self.bus.preview(instance_id, |p| p.snapshot()) {
            return Some(snapshot);
        }
        let map = self.lock();
        let active = map.get(instance_id)?;
        Some(json!({
            "type": "state",
            "rev": active.rev.max(0) as u64,
            "state": active.state,
            "controls": active.controls,
            "theme": active.boot.theme,
        }))
    }

    /// The current record of one instance as the test channel sees it.
    fn info(&self, record: &InstanceRecord) -> Value {
        let capability = self.core.known_instance_capability(&record.id);
        let (state, controls, rev, status, boot) = {
            let map = self.lock();
            match map.get(&record.id) {
                Some(active) => (
                    active.state.clone(),
                    active.controls.clone(),
                    active.rev,
                    active.status.clone(),
                    Some(active.boot.clone()),
                ),
                None => {
                    let stored = self.core.storage().durable_state(&record.id).ok().flatten();
                    let boot = self.load_boot(&record.id).ok().flatten();
                    let state = stored
                        .as_ref()
                        .map(|(state, _, _)| state.clone())
                        .or_else(|| boot.as_ref().map(|boot| boot.initial_state.clone()))
                        .or_else(|| serde_json::from_str(&record.state_json).ok())
                        .unwrap_or_else(|| json!({}));
                    let controls = boot
                        .as_ref()
                        .map(|boot| boot.controls.clone())
                        .unwrap_or_else(|| json!({}));
                    let rev = stored.as_ref().map(|(_, _, rev)| *rev).unwrap_or(0);
                    let status = record.status.clone();
                    (state, controls, rev, status, boot)
                }
            }
        };
        let goof_id = boot
            .as_ref()
            .map(|boot| boot.goof_id.clone())
            .unwrap_or_else(|| record.goof_id.clone());
        let name = boot
            .as_ref()
            .map(|boot| boot.name.clone())
            .unwrap_or_else(|| record.name.clone());
        json!({
            "id": record.id,
            "instanceId": record.id,
            "goofId": goof_id,
            "name": name,
            "status": status,
            "state": state,
            "controls": controls,
            "rev": rev,
            "capability": capability,
            "key": capability,
            "createdAt": record.created_at,
            "updatedAt": record.updated_at,
        })
    }

    /// Lists every instance of the profile.
    pub fn list(&self) -> GoofResult<Value> {
        let records = self.core.storage().instances()?;
        let instances: Vec<Value> = records.iter().map(|record| self.info(record)).collect();
        Ok(json!({ "instances": instances }))
    }

    /// Returns one instance.
    pub fn get(&self, instance_id: &str) -> GoofResult<Value> {
        let record = self.record(instance_id)?;
        Ok(self.info(&record))
    }

    /// The persisted state of one instance.
    pub fn state(&self, instance_id: &str) -> GoofResult<Value> {
        self.get(instance_id)
    }

    /// Arms or disarms the next stream stop of one running instance.
    pub fn set_stream_stop_armed(&self, instance_id: &str, armed: bool) -> GoofResult<()> {
        let map = self.lock();
        let active = map
            .get(instance_id)
            .filter(|active| active.status == "running")
            .ok_or_else(|| {
                GoofError::new("instance_not_running", "the instance is not running")
                    .with_path(instance_id)
            })?;
        if armed && !stream_stop_granted(&active.grants) {
            return Err(GoofError::new(
                "goofs_denied",
                "obs.stream.stop on obs/stream is not granted",
            )
            .with_path(instance_id));
        }
        active.stream_stop_arm.set_armed(armed);
        Ok(())
    }

    /// Whether the next stream stop of one running instance is armed.
    pub fn stream_stop_armed(&self, instance_id: &str) -> bool {
        let map = self.lock();
        map.get(instance_id)
            .filter(|active| active.status == "running")
            .is_some_and(|active| active.stream_stop_arm.is_armed())
    }

    /// Whether one running instance may expose the streamer arm control.
    pub fn can_arm_stream_stop(&self, instance_id: &str) -> bool {
        let map = self.lock();
        map.get(instance_id)
            .filter(|active| active.status == "running")
            .is_some_and(|active| stream_stop_granted(&active.grants))
    }

    fn record(&self, instance_id: &str) -> GoofResult<InstanceRecord> {
        self.core.storage().instance(instance_id)?.ok_or_else(|| {
            GoofError::new("not_found", "instance is missing").with_path(instance_id)
        })
    }

    /// Restarts instances that were running when the app last shut down.
    pub fn recover_running(&self) {
        let records = match self.core.storage().instances() {
            Ok(records) => records,
            Err(error) => {
                tracing::warn!(error = %error, "could not list instances for recovery");
                return;
            }
        };
        for record in records
            .into_iter()
            .filter(|record| record.status == "running")
        {
            if let Err(error) = self.start(&record.id) {
                tracing::warn!(instance = %record.id, error = %error, "running instance could not be recovered");
                let status = self
                    .goofs
                    .evaluate_instance(&record.id)
                    .map(|readiness| readiness.status)
                    .unwrap_or_else(|_| "stopped".to_string());
                if status == "ready" {
                    let mut updated = record.clone();
                    updated.status = "stopped".to_string();
                    updated.updated_at = now_ms();
                    let _ = self.core.storage().upsert_instance(&updated);
                }
            }
        }
    }

    /// Creates an instance record, capability and compiled overlay view.
    pub fn create(&self, params: &Value) -> GoofResult<Value> {
        let goof_id = param_str(params, &["goofId", "goof_id", "goof"]).ok_or_else(|| {
            GoofError::new("invalid_request", "goofId is required").with_path("goofId")
        })?;
        let record = self.goofs.record(&goof_id)?;
        self.goofs.runtime_consent(&goof_id)?;
        let instance_id = param_str(params, &["id", "instanceId", "instance_id"])
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        if instance_id.trim().is_empty() || instance_id.len() > 64 {
            return Err(
                GoofError::new("invalid_request", "instance id must be 1..=64 characters")
                    .with_path("id"),
            );
        }
        if self.core.storage().instance(&instance_id)?.is_some() {
            return Err(
                GoofError::new("conflict", "instance id already exists").with_path(instance_id)
            );
        }
        let report = self.goofs.validate(&goof_id)?;
        if !report.ok {
            return Err(GoofError::new(
                "validation_failed",
                format!("the goof did not pass validation ({:?})", report.status),
            )
            .with_path(goof_id));
        }
        let initial_state = report
            .report
            .initial_state
            .clone()
            .unwrap_or_else(|| json!({}));
        let defs = report
            .report
            .controls_contract
            .clone()
            .unwrap_or_else(|| json!({ "controls": [] }));
        let controls = controls_map(&defs);
        if let Some(contract) = &report.report.state_contract {
            state::validate_value(&contract.schema, &initial_state)?;
        }
        validate_controls(&defs, &controls)?;
        let name = param_str(params, &["name"]).unwrap_or_else(|| record.authoring.name.clone());
        // Saved runs must keep their checked source when an app update replaces the bundled examples.
        let record = self.goofs.prepare_edit(&goof_id)?;
        if record.tree_sha256 != report.tree_sha256 {
            return Err(GoofError::new(
                "tree_changed",
                "The goof changed during validation. Try again.",
            ));
        }
        let manifest = report.manifest.as_ref().ok_or_else(|| {
            GoofError::new("validation_failed", "The checked manifest is missing.")
        })?;
        crate::goofs::fsutil::write_atomic(
            &record.path.join(crate::goofs::manifest::GENERATED_FILE),
            &serde_json::to_vec_pretty(manifest)?,
        )?;
        if let Some(contract) = &report.report.state_contract {
            let accepted = AcceptedContract {
                contract: contract.clone(),
                initial_state: initial_state.clone(),
                tree_sha256: report.tree_sha256.clone(),
                accepted_at: now_ms(),
            };
            record_accepted_contract(self.core.storage(), &goof_id, &accepted)?;
        }

        let (view_hash, boot_assets, audio_cues) =
            if record.path.join(&record.authoring.files().view).is_file() {
                let built = self.bundle_view(&instance_id, &record)?;
                self.stage_bundled_view(&instance_id, &built)?;
                (Some(built.hash), built.assets, built.audio_cues)
            } else {
                (None, BTreeMap::new(), Vec::new())
            };
        let boot = BootInfo {
            instance_id: instance_id.clone(),
            goof_id: goof_id.clone(),
            name: name.clone(),
            view_hash,
            initial_state: initial_state.clone(),
            controls: controls.clone(),
            control_defs: defs,
            scene_spec: None,
            theme: default_theme(),
            audio_cues,
            assets: boot_assets,
            media: BTreeMap::new(),
            setup_tree: None,
            local_voices: BTreeMap::new(),
        };
        self.store_boot(&boot)?;
        self.prune_staged_assets(&instance_id, &boot);
        let capability = self
            .core
            .instance_capability(&instance_id)
            .map_err(|error| GoofError::new("io_error", error.to_string()))?;
        let now = now_ms();
        let record_row = InstanceRecord {
            id: instance_id.clone(),
            goof_id,
            name,
            status: "stopped".to_string(),
            state_json: serde_json::to_string(&initial_state)?,
            state_fingerprint: fingerprint(&initial_state),
            created_at: now,
            updated_at: now,
        };
        self.core.storage().upsert_instance(&record_row)?;
        self.goofs.pin_instance(&instance_id)?;
        let _ = capability;
        Ok(self.info(&record_row))
    }

    // A manually copied example may have newer source than its last successful start.
    fn refresh_example(&self, record: &GoofRecord, boot: &mut BootInfo) -> GoofResult<()> {
        let blocked = || {
            GoofError::new(
                "instance_not_ready",
                "Review the changed goof in Workbench before starting.",
            )
        };
        let builtin = self
            .goofs
            .workspace()
            .builtin_goof_dir(&record.id)
            .ok_or_else(blocked)?;
        if record.read_only
            || self.goofs.runtime_consent(&record.id)?.is_some()
            || crate::goofs::fsutil::tree_sha256_of(&builtin, crate::goofs::manifest::tree_skip())?
                .0
                != record.tree_sha256
        {
            return Err(blocked());
        }
        let checked = self.goofs.validate(&record.id)?;
        if !checked.ok
            || checked.report.tree_sha256 != record.tree_sha256
            || self.goofs.record(&record.id)?.tree_sha256 != record.tree_sha256
        {
            return Err(blocked());
        }
        let manifest = checked.manifest.ok_or_else(blocked)?;
        let accepted = AcceptedContract {
            contract: checked.report.state_contract.ok_or_else(blocked)?,
            initial_state: checked.report.initial_state.ok_or_else(blocked)?,
            tree_sha256: record.tree_sha256.clone(),
            accepted_at: now_ms(),
        };
        boot.control_defs = checked
            .report
            .controls_contract
            .unwrap_or_else(|| json!({"controls":[]}));
        boot.controls = controls_map(&boot.control_defs);
        boot.view_hash = None;
        boot.assets.clear();
        boot.audio_cues.clear();
        record_accepted_contract(self.core.storage(), &record.id, &accepted)?;
        crate::goofs::fsutil::write_atomic(
            &record.path.join(crate::goofs::manifest::GENERATED_FILE),
            &serde_json::to_vec_pretty(&manifest)?,
        )?;
        Ok(())
    }

    /// Starts the runner of an instance.
    pub fn start(&self, instance_id: &str) -> GoofResult<Value> {
        self.start_with_state(instance_id, false)
    }

    pub(crate) fn start_with_state(&self, instance_id: &str, fresh: bool) -> GoofResult<Value> {
        let record = self.record(instance_id)?;
        let goof_id = record.goof_id.clone();
        let boot = match self.load_boot(instance_id)? {
            Some(boot) => boot,
            None => {
                return Err(GoofError::new(
                    "invalid_instance",
                    "the instance has no boot metadata",
                )
                .with_path(instance_id));
            }
        };
        if self.lock().contains_key(instance_id) {
            return self.get(instance_id);
        }
        let mut boot = boot;
        let mut readiness = self.goofs.evaluate_instance(instance_id)?;
        if fresh
            && (readiness.reasons == ["tree_changed"]
                || (readiness.status == "needs_reset"
                    && readiness.reasons.iter().any(|r| r == "example_updated")))
        {
            self.refresh_example(&self.goofs.record(&goof_id)?, &mut boot)?;
            readiness = self.goofs.evaluate_instance(instance_id)?;
        }
        if readiness.status == "needs_reset" && !fresh {
            return Err(GoofError::new(
                "instance_not_ready",
                "Saved progress is incompatible. Choose Start fresh to replace it.",
            ));
        }
        if readiness.status != "ready" && !(fresh && readiness.status == "needs_reset") {
            return Err(GoofError::new(
                "instance_not_ready",
                format!(
                    "instance is {}: {}",
                    readiness.status,
                    readiness.reasons.join(", ")
                ),
            )
            .with_path(instance_id)
            .with_expected("resolve readiness with goofs.readiness, resetState or regeneration"));
        }
        let goof_record = self.goofs.record(&goof_id)?;
        let accepted = self.goofs.runtime_consent(&goof_id)?;
        let permissions = accepted.unwrap_or_else(|| goof_record.authoring.permissions.clone());
        let build_id = goof_record.tree_sha256.clone();
        let logic = self.bundle_logic(instance_id, &goof_record, &build_id)?;
        let grants = grants_for(&goof_record, &permissions)?;
        let mut config = RunnerConfig::new(instance_id, &goof_id, &build_id);
        config.test_mode = self.test_mode;
        config.pinned_arguments = pinned_arguments(&boot.control_defs);
        config.concurrency = if self.test_mode { 1 } else { 4 };
        // Live instances run on the wall clock so startup timers are epoch deadlines.
        // Test instances keep the zero seed and drive the clock with explicit atMs.
        config.clock_seed = if self.test_mode {
            0
        } else {
            now_ms().max(0) as u64
        };
        let mut runner = PsychoRunner::new();
        runner
            .load(&logic, &config, &grants)
            .map_err(runner_error)?;
        let accepted = crate::goofs::candidate::accepted_contract(self.core.storage(), &goof_id)?;
        let approved_view = accepted
            .as_ref()
            .filter(|contract| contract.tree_sha256 == build_id && !goof_record.stale())
            .and(goof_record.generated.as_ref())
            .and_then(|manifest| manifest.fingerprints.view_bundle_sha256.as_deref())
            .map(crate::goofs::fingerprint::normalize_digest);
        let state_schema = accepted
            .as_ref()
            .map(|accepted| accepted.contract.schema.clone())
            .unwrap_or_else(|| json!({ "type": "object", "additionalProperties": true }));
        let stored = self.core.storage().durable_state(instance_id)?;
        let rev = stored
            .as_ref()
            .map(|(_, _, rev)| rev.saturating_add(i64::from(fresh)))
            .unwrap_or(1)
            .max(1);
        let first_start = stored.is_none();
        let state = if fresh {
            accepted
                .filter(|a| a.tree_sha256 == build_id)
                .ok_or_else(|| {
                    GoofError::new(
                        "instance_not_ready",
                        "Validate the installed version before starting fresh.",
                    )
                })?
                .initial_state
        } else {
            stored
                .map(|(state, _, _)| state)
                .unwrap_or_else(|| boot.initial_state.clone())
        };
        let mut controls = boot.controls.clone();
        state::validate_value(&state_schema, &state)?;
        // Switch only on Start, and only to a view verified with the accepted logic.
        if let Some(expected) = approved_view
            && boot.view_hash.as_ref() != Some(&expected)
        {
            let built = self.bundle_view(instance_id, &goof_record)?;
            if built.hash != expected {
                return Err(GoofError::new(
                    "invalid_asset",
                    "the rebuilt view differs from the approved preview",
                ));
            }
            self.stage_bundled_view(instance_id, &built)?;
            boot.view_hash = Some(built.hash);
            boot.assets = built.assets;
            boot.audio_cues = built.audio_cues;
        } else {
            self.ensure_view_asset(instance_id, &mut boot)?;
        }
        if fresh || first_start {
            self.configure(&goof_record, &mut boot, &mut controls)?;
        } else if (!boot.media.is_empty() || !boot.local_voices.is_empty())
            && boot.setup_tree.as_ref() != Some(&build_id)
        {
            return Err(GoofError::new(
                "setup",
                "The goof changed. Check your assignments in Configure and start fresh.",
            ));
        }
        // Keep removal from racing the interval between checking a copy and pinning it in boot.
        let pins = self.media_pins.read().unwrap_or_else(|e| e.into_inner());
        for asset in boot.media.values() {
            media::read(&self.core, asset)?;
        }
        validate_controls(&boot.control_defs, &controls)?;
        runner.preset_host_state(state.clone(), controls.clone());
        runner.start().map_err(runner_error)?;
        boot.initial_state = state.clone();
        boot.controls = controls.clone();
        boot.scene_spec = None;
        self.store_boot(&boot)?;
        drop(pins);
        self.prune_staged_assets(instance_id, &boot);
        let clock_ms = config.clock_seed as i64;
        let timer_wake = TimerWake::new();
        let active = Active {
            runner: Box::new(runner),
            config,
            grants,
            bundle: logic,
            goof_id: goof_id.clone(),
            build_id: build_id.clone(),
            boot: boot.clone(),
            rev,
            state: state.clone(),
            controls: controls.clone(),
            state_schema,
            control_defs: boot.control_defs.clone(),
            status: "running".to_string(),
            in_flight: HashSet::new(),
            feedback: LiveFeedback::default(),
            stream_stop_arm: StreamStopArm::new(),
            clock_ms,
            timer_wake: timer_wake.clone(),
        };
        {
            let mut map = self.lock();
            map.insert(instance_id.to_string(), active);
        }
        self.bus.clear_scenes(instance_id);
        self.persist_state(instance_id, &goof_id, &state, &controls)?;
        let mut updated = record;
        updated.status = "running".to_string();
        updated.state_json = serde_json::to_string(&state)?;
        updated.state_fingerprint = fingerprint(&state);
        updated.updated_at = now_ms();
        self.core.storage().upsert_instance(&updated)?;
        if fresh {
            self.goofs.pin_instance(instance_id)?;
        }
        self.broadcast_state(instance_id, rev, &state, &controls, &boot.theme);
        self.broadcast_controls(instance_id, rev, &controls);
        let _ = self.drain_panel_actions(&goof_id);
        let started = self.get(instance_id);
        if let Err(error) = self.spawn_timer(instance_id, &timer_wake) {
            let _ = self.stop(instance_id);
            return Err(error);
        }
        started
    }

    #[cfg(feature = "rune-ui")]
    fn stop_placement(&self, instance_id: &str) {
        if let Some(live) = self.live.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
            live.obs.clear_placement(instance_id);
        }
    }

    /// Stops the runner of an instance.
    pub fn stop(&self, instance_id: &str) -> GoofResult<Value> {
        let mut record = self.record(instance_id)?;
        #[cfg(feature = "rune-ui")]
        self.stop_placement(instance_id);
        let (active, wake) = {
            let mut map = self.lock();
            let active = map.remove(instance_id);
            if let Some(active) = &active {
                active.stream_stop_arm.revoke();
            }
            let wake = active.as_ref().map(|active| active.timer_wake.clone());
            (active, wake)
        };
        if let Some(wake) = wake {
            wake.stop();
        }
        self.bus.clear_scenes(instance_id);
        if let Some(mut active) = active {
            let _ = active.runner.stop();
            if let Ok(()) = self.persist_state(
                instance_id,
                &active.goof_id,
                &active.state,
                &active.controls,
            ) {
                record.state_json = serde_json::to_string(&active.state)?;
                record.state_fingerprint = fingerprint(&active.state);
            }
        }
        record.status = "stopped".to_string();
        record.updated_at = now_ms();
        self.core.storage().upsert_instance(&record)?;
        self.get(instance_id)
    }

    /// Deletes an instance and its private state.
    pub fn delete(&self, instance_id: &str) -> GoofResult<Value> {
        let _ = self.record(instance_id)?;
        #[cfg(feature = "rune-ui")]
        self.stop_placement(instance_id);
        let (removed, wake) = {
            let mut map = self.lock();
            let active = map.remove(instance_id);
            if let Some(active) = &active {
                active.stream_stop_arm.revoke();
            }
            let wake = active.as_ref().map(|active| active.timer_wake.clone());
            (active, wake)
        };
        if let Some(wake) = wake {
            wake.stop();
        }
        if let Some(mut active) = removed {
            let _ = active.runner.stop();
        }
        self.bus.clear_scenes(instance_id);
        self.core.storage().delete_instance(instance_id)?;
        let boot_key = Self::boot_key(instance_id);
        self.core.storage().with_writer(|conn| {
            conn.execute(
                "DELETE FROM durable_state WHERE instance_id = ?1",
                rusqlite::params![instance_id],
            )?;
            conn.execute(
                "DELETE FROM checkpoints WHERE instance_id = ?1",
                rusqlite::params![instance_id],
            )?;
            conn.execute(
                "DELETE FROM settings WHERE key = ?1",
                rusqlite::params![boot_key],
            )?;
            Ok(())
        })?;
        {
            let mut config = self.core.config_mut();
            config.instances.remove(instance_id);
            config.updated_at = now_ms();
        }
        self.core
            .save_config()
            .map_err(|error| GoofError::new("io_error", error.to_string()))?;
        Ok(json!({ "deleted": true, "id": instance_id }))
    }

    /// Pushes a host event into an instance and drains its effects.
    pub fn event(&self, params: &Value) -> GoofResult<Value> {
        let instance_id =
            param_str(params, &["instanceId", "instance_id", "id"]).ok_or_else(|| {
                GoofError::new("invalid_request", "instanceId is required").with_path("instanceId")
            })?;
        let event_value = params
            .get("event")
            .cloned()
            .unwrap_or_else(|| params.clone());
        let at = param_i64(params, &["atMs", "at_ms", "nowMs", "now_ms"]).unwrap_or_else(now_ms);
        let event = host_event_from_value(&event_value, at)?;
        self.apply_event(&instance_id, event, at)
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn studio_controls(&self, id: &str) -> (Value, Value) {
        self.lock()
            .get(id)
            .map(|a| (a.control_defs.clone(), a.controls.clone()))
            .unwrap_or_default()
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn accepts_control(&self, id: &str, goof: Option<&str>, key: &str) -> bool {
        self.lock().get(id).is_some_and(|a| {
            Some(a.goof_id.as_str()) == goof
                && a.status == "running"
                && a.control_defs["controls"].as_array().is_some_and(|defs| {
                    defs.iter()
                        .any(|d| d["id"] == key && setup::assignment(d).is_none())
                })
        })
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn apply_panel_action(
        &self,
        instance_id: &str,
        panel_id: &str,
        action_id: &str,
        payload: Option<Value>,
    ) -> GoofResult<Value> {
        let action =
            crate::goofs::panel::checked_action(self.core.storage(), panel_id, action_id, payload)?;
        if !self
            .lock()
            .get(instance_id)
            .is_some_and(|active| active.goof_id == panel_id && active.status == "running")
        {
            return Err(GoofError::new(
                "instance_not_running",
                "The selected goof is no longer running.",
            ));
        }
        self.apply_panel_control(instance_id, action)
    }

    fn apply_panel_control(
        &self,
        instance_id: &str,
        action: goofs_protocol::PanelAction,
    ) -> GoofResult<Value> {
        let (control_id, value) = crate::goofs::panel::control(action);
        self.set_controls(&json!({"instanceId":instance_id,"controlId":control_id,"value":value}))
    }

    /// Drains the queued panel actions of one panel into its running instance controls.
    pub fn drain_panel_actions(&self, panel_id: &str) -> GoofResult<Value> {
        let instance_id = {
            let map = self.lock();
            let mut ids: Vec<&String> = map
                .iter()
                .filter(|(_, active)| active.goof_id == panel_id && active.status == "running")
                .map(|(id, _)| id)
                .collect();
            ids.sort();
            ids.first().map(|id| (*id).clone())
        };
        let Some(instance_id) = instance_id else {
            let pending =
                crate::goofs::panel::pending_panel_actions(self.core.storage(), panel_id)?;
            return Ok(json!({ "applied": 0, "actions": [], "errors": [], "pending": pending }));
        };
        let actions = crate::goofs::panel::take_panel_actions(self.core.storage(), panel_id)?;
        let mut applied = Vec::new();
        let mut errors = Vec::new();
        let mut last = json!({});
        for action in actions {
            let action_id = action.action_id.clone();
            match self.apply_panel_control(&instance_id, action) {
                Ok(state) => {
                    applied.push(action_id);
                    last = state;
                }
                Err(error) => errors.push(json!({
                    "actionId": action_id,
                    "tag": error.tag,
                    "message": error.message.to_string(),
                })),
            }
        }
        Ok(json!({
            "applied": applied.len(),
            "actions": applied,
            "errors": errors,
            "state": last,
        }))
    }

    /// Sets one or more controls and pushes control events into the runner.
    pub fn set_controls(&self, params: &Value) -> GoofResult<Value> {
        let instance_id =
            param_str(params, &["instanceId", "instance_id", "id"]).ok_or_else(|| {
                GoofError::new("invalid_request", "instanceId is required").with_path("instanceId")
            })?;
        let mut updates: Vec<(String, Value)> = Vec::new();
        if let Some(map) = params.get("controls").and_then(Value::as_object) {
            for (key, value) in map {
                updates.push((key.clone(), value.clone()));
            }
        } else {
            let id =
                param_str(params, &["controlId", "control_id", "id", "name"]).ok_or_else(|| {
                    GoofError::new("invalid_request", "controlId is required")
                        .with_path("controlId")
                })?;
            let value = params
                .get("value")
                .cloned()
                .or_else(|| params.get("enabled").cloned())
                .unwrap_or(Value::Bool(true));
            updates.push((id, value));
        }
        if updates.is_empty() {
            return Err(GoofError::new(
                "invalid_request",
                "no controls were supplied",
            ));
        }
        let now = param_i64(params, &["atMs", "at_ms", "nowMs", "now_ms"]).unwrap_or_else(now_ms);
        // Validate the instance exists before mutating the active runner.
        let record = self.record(&instance_id)?;
        let mut boot = self.load_boot(&instance_id)?.unwrap_or(BootInfo {
            instance_id: instance_id.clone(),
            goof_id: record.goof_id.clone(),
            name: record.name.clone(),
            view_hash: None,
            initial_state: json!({}),
            controls: json!({}),
            control_defs: json!({ "controls": [] }),
            scene_spec: None,
            theme: default_theme(),
            audio_cues: Vec::new(),
            media: BTreeMap::new(),
            setup_tree: None,
            local_voices: BTreeMap::new(),
            assets: BTreeMap::new(),
        });
        for (id, value) in &updates {
            validate_runtime_update(&boot.control_defs, id, value)?;
        }
        if let Some(controls) = boot.controls.as_object_mut() {
            for (id, value) in &updates {
                controls.insert(id.clone(), value.clone());
            }
        }
        self.store_boot(&boot)?;
        {
            let mut map = self.lock();
            if let Some(active) = map.get_mut(&instance_id) {
                if let Some(controls) = active.controls.as_object_mut() {
                    for (id, value) in &updates {
                        controls.insert(id.clone(), value.clone());
                    }
                }
                active.boot.controls = boot.controls.clone();
            }
        }
        let mut last = json!({});
        for (id, value) in updates {
            last = self.apply_event(&instance_id, HostEvent::Control { id, value }, now)?;
        }
        Ok(last)
    }

    /// Reads the next timer deadline and the wake version under the instance lock.
    fn timer_snapshot(
        &self,
        instance_id: &str,
        slot: &Arc<TimerWake>,
    ) -> Option<(Option<i64>, i64, u64)> {
        let map = self.lock();
        let active = map.get(instance_id)?;
        if !Arc::ptr_eq(&active.timer_wake, slot) || slot.is_stopped() {
            return None;
        }
        let next = active.runner.next_timer_ms();
        let clock = active.clock_ms;
        let version = slot.version();
        Some((next, clock, version))
    }

    /// Ticks one instance at a timer deadline and publishes the result.
    fn run_timer(&self, instance_id: &str, slot: &Arc<TimerWake>, at_ms: i64) -> TimerOutcome {
        let Ok(record) = self.record(instance_id) else {
            return TimerOutcome::Stale;
        };
        let mut map = self.lock();
        let Some(active) = map.get_mut(instance_id) else {
            return TimerOutcome::Stale;
        };
        if !Arc::ptr_eq(&active.timer_wake, slot) || slot.is_stopped() {
            return TimerOutcome::Stale;
        }
        let before = active.runner.next_timer_ms();
        let before_clock = active.clock_ms;
        match before {
            None => return TimerOutcome::Fired,
            Some(next) if next > at_ms => return TimerOutcome::Fired,
            _ => {}
        }
        active.clock_ms = active.clock_ms.max(at_ms);
        if let Err(error) = active.runner.tick(at_ms) {
            tracing::warn!(instance = %instance_id, error = %error, "timer wake failed");
            return TimerOutcome::Failed;
        }
        let effects = match self.drain_effects(instance_id, active, at_ms) {
            Ok(effects) => effects,
            Err(error) => {
                tracing::warn!(instance = %instance_id, error = %error, "timer effects failed");
                return TimerOutcome::Failed;
            }
        };
        let output = match finalize_active(active, effects, None) {
            Ok(output) => output,
            Err(error) => {
                tracing::warn!(instance = %instance_id, error = %error, "timer state failed");
                return TimerOutcome::Failed;
            }
        };
        let progressed = active.clock_ms != before_clock || active.runner.next_timer_ms() != before;
        // Publish under the instance lock so a stop or restart cannot be overwritten by this wake.
        if let Err(error) = self.publish_output(instance_id, &record.name, output) {
            tracing::warn!(instance = %instance_id, error = %error, "timer state could not be published");
            return TimerOutcome::Failed;
        }
        drop(map);
        if progressed {
            TimerOutcome::Fired
        } else {
            TimerOutcome::NoProgress
        }
    }

    /// Starts the timer thread of one running instance.
    fn spawn_timer(&self, instance_id: &str, slot: &Arc<TimerWake>) -> GoofResult<()> {
        let host = SchedulerHost::from_manager(self);
        let slot = slot.clone();
        let instance = instance_id.to_string();
        std::thread::Builder::new()
            .name("goofs-timer".to_string())
            .spawn(move || timer_loop(host, instance, slot))
            .map(|_| ())
            .map_err(|error| {
                GoofError::new(
                    "goofs_internal",
                    format!("the timer scheduler could not start: {error}"),
                )
            })
    }

    pub fn feedback(&self, id: &str) -> LiveFeedback {
        self.lock()
            .get(id)
            .map(|a| LiveFeedback {
                input: a.feedback.input,
                action: a.feedback.action,
                feed: a.feedback.feed.clone(),
                ..Default::default()
            })
            .unwrap_or_default()
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn replay_input(
        &self,
        instance: &str,
        id: uuid::Uuid,
    ) -> Option<(String, HostEvent)> {
        let map = self.lock();
        let active = map.get(instance)?;
        let original = active.feedback.originals.get(&id)?;
        Some((active.goof_id.clone(), original.clone()))
    }

    fn apply_event(&self, instance_id: &str, event: HostEvent, at_ms: i64) -> GoofResult<Value> {
        let record = self.record(instance_id)?;
        let mut map = self.lock();
        let result = (|| -> GoofResult<ActiveOutput> {
            let Some(active) = map.get_mut(instance_id) else {
                return Err(
                    GoofError::new("instance_not_running", "the instance is not running")
                        .with_path(instance_id),
                );
            };
            if let HostEvent::Control { id, .. } = &event {
                ensure_unpinned(&active.control_defs, id)?;
            }
            active.runner.tick(at_ms).map_err(runner_error)?;
            active.clock_ms = active.clock_ms.max(at_ms);
            let input = match &event {
                HostEvent::Chat { .. } => Some("Chat message"),
                HostEvent::Command { .. } => Some("Viewer command"),
                HostEvent::Control { .. } => Some("Panel control"),
                HostEvent::Twitch { .. } => Some("Twitch event"),
                HostEvent::Obs { .. } => Some("OBS event"),
                _ => None,
            };
            let pending_feed = live_feed::pending_entry(&event, &active.control_defs);
            active
                .runner
                .push_event(event.clone())
                .map_err(runner_error)?;
            if input.is_some() {
                active.feedback.input = input;
            }
            let row = pending_feed.and_then(|pending| active.feedback.record_input(pending, event));
            active.runner.tick(at_ms).map_err(runner_error)?;
            let effects = self.drain_effects(instance_id, active, at_ms)?;
            finalize_active(active, effects, row)
        })();
        let wake = map.get(instance_id).map(|active| active.timer_wake.clone());
        // Publish under the instance lock so a timer wake cannot be overwritten by this event.
        let outcome = match result {
            Ok(output) => self.publish_output(instance_id, &record.name, output),
            Err(error) => Err(error),
        };
        drop(map);
        if let Some(wake) = wake {
            wake.notify();
        }
        outcome
    }

    fn finalize(active: &mut Active, effects: Vec<Value>) -> GoofResult<ActiveOutput> {
        finalize_active(active, effects, None)
    }

    fn publish_output(
        &self,
        instance_id: &str,
        record_name: &str,
        output: ActiveOutput,
    ) -> GoofResult<Value> {
        self.persist_state(
            instance_id,
            &output.goof_id,
            &output.state,
            &output.controls,
        )?;
        let mut boot = self
            .load_boot(instance_id)?
            .unwrap_or_else(|| active_boot_placeholder(instance_id, &output.goof_id, record_name));
        boot.initial_state = output.state.clone();
        boot.controls = output.controls.clone();
        let _ = self.store_boot(&boot);
        self.broadcast_state(
            instance_id,
            output.rev,
            &output.state,
            &output.controls,
            &output.theme,
        );
        self.broadcast_controls(instance_id, output.rev, &output.controls);
        Ok(json!({
            "instanceId": instance_id,
            "goofId": output.goof_id,
            "state": output.state,
            "controls": output.controls,
            "rev": output.rev,
            "effects": output.effects,
            "emitted": output.emitted,
            "status": "running",
        }))
    }

    fn should_resolve_async(&self, effect: &HostEffect) -> bool {
        matches!(effect, HostEffect::ObsStreamStop)
            || (!self.test_mode
                && matches!(
                    effect,
                    HostEffect::ObsRead { .. }
                        | HostEffect::ObsWrite { .. }
                        | HostEffect::Twitch { .. }
                        | HostEffect::ChatSend { .. }
                        | HostEffect::LlmComplete { .. }
                        | HostEffect::TtsSpeak { .. }
                ))
    }

    fn finish_async_effect(
        &self,
        instance_id: &str,
        lifetime: &Arc<TimerWake>,
        effect_id: &str,
        effect: &HostEffect,
        outcome: EffectOutcome,
        overlay: Option<Value>,
    ) {
        let Ok(record) = self.record(instance_id) else {
            return;
        };
        let now = now_ms();
        let mut map = self.lock();
        let Some(active) = map.get_mut(instance_id) else {
            return;
        };
        // The slot identity names the running lifetime; an effect from a stopped
        // or restarted lifetime is not this runner's to settle.
        if !Arc::ptr_eq(&active.timer_wake, lifetime) || !active.in_flight.contains(effect_id) {
            return;
        }
        active.in_flight.remove(effect_id);
        active.feedback.observe(effect, Some(&outcome));
        if let Some(message) = overlay {
            if message.get("type").and_then(Value::as_str) == Some("scene.spec") {
                active.boot.scene_spec = message.get("spec").cloned();
                let _ = self.store_boot(&active.boot);
            }
            self.bus.publish_value(instance_id, message);
        }
        let _ = active.runner.settle_effect(effect_id, outcome);
        let _ = active.runner.tick(now);
        active.clock_ms = active.clock_ms.max(now);
        let effects = self
            .drain_effects(instance_id, active, now)
            .unwrap_or_default();
        let wake = active.timer_wake.clone();
        let output = match Self::finalize(active, effects) {
            Ok(output) => output,
            Err(_) => {
                drop(map);
                wake.notify();
                return;
            }
        };
        // Publish under the instance lock so a timer wake cannot be overwritten by this effect.
        let _ = self.publish_output(instance_id, &record.name, output);
        drop(map);
        wake.notify();
    }

    fn drain_effects(
        &self,
        instance_id: &str,
        active: &mut Active,
        at_ms: i64,
    ) -> GoofResult<Vec<Value>> {
        let mut seen: Vec<Value> = Vec::new();
        for _ in 0..32 {
            let pending = active.runner.pending_effects();
            if pending.is_empty() {
                break;
            }
            for PendingEffect { id, effect } in pending {
                if active.in_flight.contains(&id) {
                    continue;
                }
                if self.should_resolve_async(&effect) {
                    active.in_flight.insert(id.clone());
                    active.feedback.observe(&effect, None);
                    let manager = self.clone();
                    let instance = instance_id.to_string();
                    let effect_id = id.clone();
                    let effect_for_thread = effect.clone();
                    let local_voice = match &effect {
                        HostEffect::TtsSpeak {
                            voice: Some(alias), ..
                        } => active.boot.local_voices.get(alias).cloned(),
                        _ => None,
                    };
                    let lifetime = active.timer_wake.clone();
                    let spawned = std::thread::Builder::new()
                        .name("goofs-effect".to_string())
                        .spawn({
                            let manager = manager.clone();
                            let instance = instance.clone();
                            let effect_id = effect_id.clone();
                            let lifetime = lifetime.clone();
                            move || {
                                let (outcome, overlay) = manager.resolve_effect(
                                    &instance,
                                    &effect_for_thread,
                                    at_ms,
                                    local_voice.as_deref(),
                                );
                                manager.finish_async_effect(
                                    &instance,
                                    &lifetime,
                                    &effect_id,
                                    &effect_for_thread,
                                    outcome,
                                    overlay,
                                );
                            }
                        });
                    if spawned.is_err() {
                        active.in_flight.remove(&id);
                        let outcome = EffectOutcome::failed(
                            "goofs_internal",
                            "the effect worker could not be started",
                        );
                        active.feedback.observe(&effect, Some(&outcome));
                        let _ = active.runner.settle_effect(&id, outcome);
                    }
                    seen.push(json!({ "id": id, "effect": effect, "pending": true }));
                    continue;
                }
                let (outcome, overlay) = self.resolve_effect(instance_id, &effect, at_ms, None);
                if let Some(message) = overlay {
                    if message.get("type").and_then(Value::as_str) == Some("scene.spec") {
                        active.boot.scene_spec = message.get("spec").cloned();
                        let _ = self.store_boot(&active.boot);
                    }
                    self.bus.publish_value(instance_id, message);
                }
                active.feedback.observe(&effect, Some(&outcome));
                seen.push(json!({ "id": id, "effect": effect }));
                let _ = active.runner.settle_effect(&id, outcome);
            }
        }
        Ok(seen)
    }

    fn resolve_effect(
        &self,
        instance_id: &str,
        effect: &HostEffect,
        at_ms: i64,
        local_voice: Option<&str>,
    ) -> (EffectOutcome, Option<Value>) {
        match effect {
            HostEffect::SceneDraw {
                scene_id,
                spec,
                generation,
            } => {
                let generation = generation.unwrap_or(1).max(0) as u64;
                (
                    EffectOutcome::ok(json!({
                        "accepted": true,
                        "sceneId": scene_id,
                        "generation": generation,
                    })),
                    Some(json!({
                        "type": "scene.spec",
                        "sceneId": scene_id,
                        "generation": generation,
                        "spec": spec,
                    })),
                )
            }
            HostEffect::SceneBatch {
                scene_id,
                summary,
                bytes_b64,
            } => {
                let generation = summary
                    .get("generation")
                    .and_then(Value::as_u64)
                    .unwrap_or(1);
                let seq = summary.get("seq").and_then(Value::as_u64).unwrap_or(1);
                (
                    EffectOutcome::ok(json!({ "accepted": true })),
                    Some(json!({
                        "type": "scene.batch",
                        "sceneId": scene_id,
                        "generation": generation,
                        "seq": seq,
                        "bytes": bytes_b64,
                    })),
                )
            }
            HostEffect::SceneCommand { command } => {
                let scene_id = command
                    .get("sceneId")
                    .and_then(Value::as_str)
                    .unwrap_or("scene-0")
                    .to_string();
                let command = match command.as_object() {
                    Some(object) => {
                        let mut copy = object.clone();
                        copy.remove("sceneId");
                        Value::Object(copy)
                    }
                    None => command.clone(),
                };
                (
                    EffectOutcome::ok(json!({ "accepted": true })),
                    Some(json!({
                        "type": "scene.command",
                        "sceneId": scene_id,
                        "command": command,
                    })),
                )
            }
            HostEffect::AudioPlay {
                asset,
                volume,
                looped,
                fade_ms,
            } => {
                let mut message = json!({
                    "type": "audio",
                    "op": "play",
                    "cue": asset,
                });
                if let Some(volume) = volume.filter(|value| value.is_finite()) {
                    message["volume"] = json!(volume.clamp(0.0, 1.0));
                }
                if *looped == Some(true) {
                    message["loop"] = json!(true);
                }
                if let Some(fade) = fade_ms.filter(|value| *value >= 0) {
                    message["fadeMs"] = json!(fade);
                }
                (
                    EffectOutcome::ok(json!({
                        "played": true,
                        "code": "played",
                        "cue": asset,
                    })),
                    Some(message),
                )
            }
            HostEffect::ObsStreamStop => match self.resolve_live_stream_stop(instance_id) {
                Ok(value) => (EffectOutcome::ok(value), None),
                Err(error) => (EffectOutcome::failed(error.tag, error.message), None),
            },
            HostEffect::TtsSpeak { text, voice, .. } if !self.test_mode => {
                match self.resolve_live_tts(text, voice.as_deref(), local_voice) {
                    Ok((value, message)) => (EffectOutcome::ok(value), Some(message)),
                    Err(error) => (EffectOutcome::failed(error.tag, error.message), None),
                }
            }
            other if self.test_mode => match self.sim.simulate(other, at_ms) {
                Ok(value) => (EffectOutcome::ok(value), None),
                Err(error) => (EffectOutcome::failed(error.tag, error.message), None),
            },
            other => match self.resolve_live(instance_id, other) {
                Ok(value) => (EffectOutcome::ok(value), None),
                Err(error) => (EffectOutcome::failed(error.tag, error.message), None),
            },
        }
    }

    fn resolve_live_stream_stop(&self, instance_id: &str) -> GoofResult<Value> {
        let arm = {
            let map = self.lock();
            let active = map
                .get(instance_id)
                .filter(|active| active.status == "running")
                .ok_or_else(|| {
                    GoofError::new("instance_not_running", "the instance is not running")
                        .with_path(instance_id)
                })?;
            if !stream_stop_granted(&active.grants) {
                return Err(GoofError::new(
                    "goofs_denied",
                    "obs.stream.stop on obs/stream is not granted",
                )
                .with_path(instance_id));
            }
            active.stream_stop_arm.clone()
        };
        let live = self
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
            .ok_or_else(|| {
                GoofError::new(
                    "integration_unavailable",
                    "no live integration is wired for this binding",
                )
            })?;
        live.obs.stream_stop(instance_id, arm)
    }

    fn resolve_live_tts(
        &self,
        text: &str,
        voice: Option<&str>,
        local_voice: Option<&str>,
    ) -> GoofResult<(Value, Value)> {
        let live = self
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
            .ok_or_else(|| {
                GoofError::new(
                    "integration_unavailable",
                    "no live integration is wired for this binding",
                )
            })?;
        let mut params = json!({ "text": text });
        if let Some(model) = local_voice {
            use crate::integrations::local_tts;
            if !self
                .core
                .storage()
                .setting("integration.tts.mode")?
                .is_some_and(|m| m.eq_ignore_ascii_case("local"))
                || !local_tts::find(model)
                    .is_some_and(|m| local_tts::is_installed(&self.core.paths().root, m))
            {
                return Err(GoofError::new(
                    "setup",
                    "The assigned local voice is unavailable. Check voice settings.",
                ));
            }
            params["mode"] = json!("local");
            params["voice"] = json!(model);
        } else if let Some(voice) = voice {
            params["voice"] = json!(voice);
        }
        let response = (live.tts)(&params)?;
        let audio_base64 = response
            .get("audioBase64")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(audio_base64)
            .map_err(|error| {
                GoofError::new(
                    "tts_invalid_audio",
                    format!("the TTS response is not base64 audio: {error}"),
                )
            })?;
        if bytes.is_empty() {
            return Err(GoofError::new(
                "tts_invalid_audio",
                "the TTS response carried no audio",
            ));
        }
        if bytes.len() as u64 > MAX_GOOF_ASSET_BYTES {
            return Err(GoofError::new(
                "tts_invalid_audio",
                "the TTS response exceeds the audio size budget",
            ));
        }
        let chars = response
            .get("chars")
            .and_then(Value::as_i64)
            .unwrap_or(text.chars().count() as i64);
        let clip_id = format!("tts-{}", uuid::Uuid::new_v4());
        let mime = response
            .get("mime")
            .and_then(Value::as_str)
            .unwrap_or("audio/mpeg")
            .to_string();
        let outcome = json!({
            "spoken": true,
            "clipId": clip_id,
            "durationMs": chars * 60,
            "audioBytes": bytes.len(),
        });
        let message = json!({
            "type": "audio",
            "op": "play",
            "cue": clip_id,
            "bytes": audio_base64,
            "mime": mime,
        });
        Ok((outcome, message))
    }

    fn resolve_live(&self, instance_id: &str, effect: &HostEffect) -> GoofResult<Value> {
        let live = self
            .live
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
            .ok_or_else(|| {
                GoofError::new(
                    "integration_unavailable",
                    "no live integration is wired for this binding",
                )
            })?;
        match effect {
            HostEffect::ObsRead { .. } => {
                let status = live.obs.status(&json!({}))?;
                let read = live.obs.read(&json!({}))?;
                let state = read.get("state").cloned().unwrap_or_else(|| json!({}));
                Ok(json!({
                    "connected": status.get("online").and_then(Value::as_bool).unwrap_or(false),
                    "scene": state.get("current_scene").cloned().unwrap_or(Value::Null),
                    "scenes": state.get("scenes").cloned().unwrap_or_else(|| json!([])),
                    "inputs": state.get("inputs").cloned().unwrap_or_else(|| json!([])),
                }))
            }
            HostEffect::ObsWrite {
                target,
                operation,
                value,
            } => resolve_live_obs_write(&live.obs, instance_id, target, operation, value),
            HostEffect::ObsStreamStop => self.resolve_live_stream_stop(instance_id),
            HostEffect::Twitch { binding, args } => live.twitch.live_effect(binding, args),
            HostEffect::ChatSend { channel, text, .. } => live
                .twitch
                .live_effect("chat.send", &json!({ "channel": channel, "body": text })),
            HostEffect::LlmComplete {
                prompt,
                system,
                model,
                max_tokens,
                temperature,
            } => {
                let mut params = json!({ "prompt": prompt });
                if let Some(system) = system {
                    params["system"] = json!(system);
                }
                if let Some(model) = model {
                    params["model"] = json!(model);
                }
                if let Some(max_tokens) = max_tokens {
                    params["maxTokens"] = json!(max_tokens);
                }
                if let Some(temperature) = temperature {
                    params["temperature"] = json!(temperature);
                }
                let response = (live.llm)(&params)?;
                let usage = response.get("usage").cloned().unwrap_or_else(|| json!({}));
                let prompt_tokens = usage
                    .get("input_units")
                    .or_else(|| usage.get("inputUnits"))
                    .or_else(|| usage.get("promptTokens"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let completion_tokens = usage
                    .get("output_units")
                    .or_else(|| usage.get("outputUnits"))
                    .or_else(|| usage.get("completionTokens"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                Ok(json!({
                    "text": response.get("text").cloned().unwrap_or(Value::Null),
                    "finishReason": "stop",
                    "usage": {
                        "promptTokens": prompt_tokens as i64,
                        "completionTokens": completion_tokens as i64,
                    }
                }))
            }
            _ => Err(GoofError::new(
                "integration_unavailable",
                "no live integration is wired for this binding",
            )),
        }
    }

    fn persist_state(
        &self,
        instance_id: &str,
        goof_id: &str,
        state: &Value,
        controls: &Value,
    ) -> GoofResult<()> {
        let fp = fingerprint(state);
        self.core
            .storage()
            .save_durable_state(instance_id, goof_id, state, &fp)?;
        let mut record = self.record(instance_id)?;
        record.state_json = serde_json::to_string(state)?;
        record.state_fingerprint = fp;
        record.updated_at = now_ms();
        self.core.storage().upsert_instance(&record)?;
        if let Ok(Some(mut boot)) = self.load_boot(instance_id)
            && (boot.controls != *controls || boot.initial_state != *state)
        {
            boot.controls = controls.clone();
            boot.initial_state = state.clone();
            let _ = self.store_boot(&boot);
        }
        Ok(())
    }

    fn broadcast_state(
        &self,
        instance_id: &str,
        rev: i64,
        state: &Value,
        controls: &Value,
        theme: &Value,
    ) {
        self.bus.publish_value(
            instance_id,
            json!({
                "type": "state",
                "rev": rev.max(0) as u64,
                "state": state,
                "controls": controls,
                "theme": theme,
            }),
        );
    }

    fn broadcast_controls(&self, instance_id: &str, rev: i64, controls: &Value) {
        self.bus.publish_value(
            instance_id,
            json!({
                "type": "controls",
                "rev": rev.max(0) as u64,
                "controls": controls,
            }),
        );
    }

    /// The overlay page metadata for one instance.
    pub fn preview(&self, params: &Value) -> GoofResult<Value> {
        let instance_id = param_str(params, &["instanceId", "instance_id", "id"]);
        if let Some(instance_id) = instance_id {
            let record = self.record(&instance_id)?;
            let info = self.info(&record);
            let boot = self.boot_info(&instance_id);
            let capability = self.core.known_instance_capability(&instance_id);
            return Ok(json!({
                "instance": info,
                "boot": boot,
                "capability": capability,
                "url": capability.as_ref().map(|key| format!("/obs/{instance_id}?key={key}")),
            }));
        }
        let goof_id = param_str(params, &["goofId", "goof_id", "goof"])
            .ok_or_else(|| GoofError::new("invalid_request", "instanceId or goofId is required"))?;
        let report = self.goofs.validate(&goof_id)?;
        let defs = report
            .report
            .controls_contract
            .clone()
            .unwrap_or_else(|| json!({"controls":[]}));
        let controls = controls_map(&defs);
        Ok(json!({
            "goofId": goof_id,
            "state": report.report.initial_state.unwrap_or_else(|| json!({})),
            "controls": controls,
            "theme": default_theme(),
            "ok": report.ok,
        }))
    }

    /// Delivers chat separately from activity covered by twitch.events.read.
    pub fn deliver_twitch_event(&self, kind: &str, payload: Value) -> Value {
        let chat_kind = matches!(
            kind.to_ascii_lowercase().as_str(),
            "chat" | "chatmessage" | "message"
        );
        let ids: Vec<String> = {
            let map = self.lock();
            map.iter()
                .filter(|(_, active)| {
                    active.status == "running"
                        && (chat_kind || can_receive_twitch_activity(&active.grants))
                })
                .map(|(id, _)| id.clone())
                .collect()
        };
        let mut updated = Vec::new();
        for id in ids {
            let event = if chat_kind {
                chat_event_from_twitch_payload(&payload)
            } else {
                HostEvent::Twitch {
                    kind: kind.to_string(),
                    payload: payload.clone(),
                }
            };
            if self.apply_event(&id, event, now_ms()).is_ok() {
                updated.push(id);
            }
        }
        Value::Array(updated.into_iter().map(Value::String).collect())
    }

    /// Pushes an OBS change event into every granted running instance.
    pub fn deliver_obs_event(&self, kind: &str, payload: Value) -> Value {
        let ids: Vec<String> = {
            let map = self.lock();
            map.iter()
                .filter(|(_, active)| {
                    active.status == "running" && active.grants.covers("obs.state.read", "obs")
                })
                .map(|(id, _)| id.clone())
                .collect()
        };
        let mut updated = Vec::new();
        for id in ids {
            let event = HostEvent::Obs {
                kind: kind.to_string(),
                payload: payload.clone(),
            };
            if self.apply_event(&id, event, now_ms()).is_ok() {
                updated.push(id);
            }
        }
        Value::Array(updated.into_iter().map(Value::String).collect())
    }

    /// Runs the approved scenarios of a goof through the Rust runner.
    pub fn run_scenarios(&self, params: &Value) -> GoofResult<Value> {
        let goof_id = if let Some(id) = param_str(params, &["instanceId", "instance_id"]) {
            self.record(&id)?.goof_id
        } else {
            param_str(params, &["goofId", "goof_id", "goof"]).ok_or_else(|| {
                GoofError::new("invalid_request", "goofId or instanceId is required")
            })?
        };
        let record = self.goofs.record(&goof_id)?;
        let build_id = record.tree_sha256.clone();
        let logic = self.bundle_logic_for_record("scenario", &record, &build_id)?;
        let dir = record.path.clone();
        let test_file = record
            .authoring
            .files()
            .test
            .ok_or_else(|| GoofError::new("not_found", "the goof declares no scenario file"))?;
        let source = std::fs::read_to_string(dir.join(&test_file)).map_err(|error| {
            GoofError::new("not_found", format!("scenario file is missing: {error}"))
                .with_path(test_file)
        })?;
        let config = RunnerConfig::for_test(&goof_id, &goof_id, &build_id, 1);
        let grants = grants_for_digest(&build_id, &record.authoring.permissions)?;
        let defs = self.goofs.controls_for_record(&record)?;
        if self.goofs.record(&goof_id)?.tree_sha256 != build_id {
            return Err(GoofError::new(
                "tree_changed",
                "The goof changed before simulation.",
            ));
        }
        let runner = crate::runner::ScenarioRunner::new(config, &defs).with_grants(grants);
        let mut reports = runner
            .run_source(&logic, &source)
            .map_err(|error| GoofError::new(error.tag, error.message))?;
        if let Some(scenario_id) = param_str(params, &["scenarioId", "scenario_id"]) {
            reports.retain(|report| report.scenario_id == scenario_id);
        }
        let ok = reports.iter().all(|report| report.ok);
        let results: Vec<Value> = reports
            .iter()
            .map(|report| {
                json!({
                    "id": report.scenario_id,
                    "scenarioId": report.scenario_id,
                    "ok": report.ok,
                    "failures": report.failures,
                    "calls": report.calls,
                    "finalState": report.final_state,
                })
            })
            .collect();
        Ok(json!({ "goofId": goof_id, "ok": ok, "results": results }))
    }

    /// Takes a same-build snapshot of an active runner.
    pub fn snapshot(&self, params: &Value) -> GoofResult<Value> {
        let instance_id =
            param_str(params, &["instanceId", "instance_id", "id"]).ok_or_else(|| {
                GoofError::new("invalid_request", "instanceId is required").with_path("instanceId")
            })?;
        let map = self.lock();
        let active = map.get(&instance_id).ok_or_else(|| {
            GoofError::new("instance_not_running", "the instance is not running")
                .with_path(instance_id.clone())
        })?;
        let bytes = active.runner.snapshot().map_err(runner_error)?;
        let record = CheckpointRecord {
            id: format!("cp-{}", uuid::Uuid::new_v4()),
            instance_id: instance_id.clone(),
            goof_id: active.goof_id.clone(),
            build_id: active.build_id.clone(),
            parent_id: None,
            snapshot: bytes.clone(),
            fingerprint: fingerprint(&active.state),
            created_at: now_ms(),
        };
        self.core.storage().insert_checkpoint(&record)?;
        Ok(json!({
            "instanceId": instance_id,
            "checkpointId": record.id,
            "bytesBase64": crate::runner::checkpoint::encode_vm(&bytes),
            "fingerprint": record.fingerprint,
            "state": active.state,
            "controls": active.controls,
        }))
    }

    /// Restores an active runner from a snapshot or checkpoint.
    pub fn restore(&self, params: &Value) -> GoofResult<Value> {
        let instance_id =
            param_str(params, &["instanceId", "instance_id", "id"]).ok_or_else(|| {
                GoofError::new("invalid_request", "instanceId is required").with_path("instanceId")
            })?;
        let bytes = if let Some(encoded) =
            param_str(params, &["bytesBase64", "bytes_base64", "snapshot"])
        {
            crate::runner::checkpoint::decode_vm(&encoded)
                .map_err(|error| GoofError::new("invalid_request", error.to_string()))?
        } else if let Some(checkpoint_id) = param_str(params, &["checkpointId", "checkpoint_id"]) {
            self.core
                .storage()
                .checkpoint(&checkpoint_id)?
                .ok_or_else(|| {
                    GoofError::new("not_found", "checkpoint is missing").with_path(checkpoint_id)
                })?
                .snapshot
        } else {
            return Err(GoofError::new(
                "invalid_request",
                "bytesBase64 or checkpointId is required",
            ));
        };
        let restored_clock = crate::runner::checkpoint::decode(&bytes)
            .ok()
            .map(|envelope| envelope.clock_ms);
        let (state, controls, rev, goof_id, theme, wake) = {
            let mut map = self.lock();
            let active = map.get_mut(&instance_id).ok_or_else(|| {
                GoofError::new("instance_not_running", "the instance is not running")
                    .with_path(instance_id.clone())
            })?;
            active.runner.restore(&bytes).map_err(runner_error)?;
            if let Some(clock) = restored_clock {
                active.clock_ms = clock;
            }
            let state = active.runner.state();
            let controls = active.controls.clone();
            validate_runtime(
                &active.state_schema,
                &active.control_defs,
                &state,
                &controls,
            )?;
            active.state = state.clone();
            active.boot.initial_state = state.clone();
            active.boot.controls = controls.clone();
            active.rev = active.rev.saturating_add(1);
            (
                state,
                controls,
                active.rev,
                active.goof_id.clone(),
                active.boot.theme.clone(),
                active.timer_wake.clone(),
            )
        };
        wake.notify();
        self.persist_state(&instance_id, &goof_id, &state, &controls)?;
        self.broadcast_state(&instance_id, rev, &state, &controls, &theme);
        self.broadcast_controls(&instance_id, rev, &controls);
        Ok(json!({
            "instanceId": instance_id,
            "state": state,
            "controls": controls,
            "rev": rev,
        }))
    }

    /// Runs one step of an active runner.
    pub fn step(&self, params: &Value) -> GoofResult<Value> {
        let instance_id =
            param_str(params, &["instanceId", "instance_id", "id"]).ok_or_else(|| {
                GoofError::new("invalid_request", "instanceId is required").with_path("instanceId")
            })?;
        let at = param_i64(params, &["atMs", "at_ms", "nowMs", "now_ms"]).unwrap_or_else(now_ms);
        let (result, effects, state, controls, rev, goof_id, theme, wake) = {
            let mut map = self.lock();
            let active = map.get_mut(&instance_id).ok_or_else(|| {
                GoofError::new("instance_not_running", "the instance is not running")
                    .with_path(instance_id.clone())
            })?;
            let result: StepResult = active.runner.step().map_err(runner_error)?;
            let effects = self.drain_effects(&instance_id, active, at)?;
            let state = active.runner.state();
            let controls = active.controls.clone();
            validate_runtime(
                &active.state_schema,
                &active.control_defs,
                &state,
                &controls,
            )?;
            active.state = state.clone();
            active.boot.initial_state = state.clone();
            active.boot.controls = controls.clone();
            active.rev = active.rev.saturating_add(1);
            (
                result,
                effects,
                state,
                controls,
                active.rev,
                active.goof_id.clone(),
                active.boot.theme.clone(),
                active.timer_wake.clone(),
            )
        };
        wake.notify();
        self.persist_state(&instance_id, &goof_id, &state, &controls)?;
        self.broadcast_state(&instance_id, rev, &state, &controls, &theme);
        self.broadcast_controls(&instance_id, rev, &controls);
        Ok(json!({
            "instanceId": instance_id,
            "state": state,
            "controls": controls,
            "rev": rev,
            "done": result.done,
            "delivered": result.delivered,
            "quiescent": result.quiescent,
            "taskErrors": result.task_errors,
            "effects": effects,
        }))
    }

    /// Forks a branch of an active instance at its current checkpoint.
    pub fn fork(&self, params: &Value) -> GoofResult<Value> {
        let instance_id =
            param_str(params, &["instanceId", "instance_id", "id"]).ok_or_else(|| {
                GoofError::new("invalid_request", "instanceId is required").with_path("instanceId")
            })?;
        let label = param_str(params, &["label", "name"]).unwrap_or_else(|| "fork".to_string());
        let map = self.lock();
        let active = map.get(&instance_id).ok_or_else(|| {
            GoofError::new("instance_not_running", "the instance is not running")
                .with_path(instance_id.clone())
        })?;
        let bytes = active.runner.snapshot().map_err(runner_error)?;
        let mut config = active.config.clone();
        config.instance_id = format!("{}-{}", instance_id, label);
        let mut branch = PsychoRunner::new();
        branch
            .load(&active.bundle, &config, &active.grants)
            .map_err(runner_error)?;
        branch.restore(&bytes).map_err(runner_error)?;
        let state = branch.state();
        let controls = branch.controls();
        Ok(json!({
            "instanceId": instance_id,
            "label": label,
            "state": state,
            "controls": controls,
        }))
    }

    fn bundle_logic(
        &self,
        instance_id: &str,
        record: &GoofRecord,
        build_id: &str,
    ) -> GoofResult<LogicBundle> {
        self.bundle_logic_for_record(instance_id, record, build_id)
    }

    fn bundle_logic_for_record(
        &self,
        instance_id: &str,
        record: &GoofRecord,
        build_id: &str,
    ) -> GoofResult<LogicBundle> {
        let paths = self.core.paths();
        let launcher = SidecarLauncher::resolve(paths);
        let dir = record.path.clone();
        let entry = record.authoring.files().logic;
        let out_dir = self.core.paths().root.join("instances").join(instance_id);
        std::fs::create_dir_all(&out_dir)?;
        let out = out_dir.join("logic.js");
        let scratch = crate::sidecar::create_scratch_dir(
            &self.core.paths().scratch,
            &format!(
                "bundle-logic-{}-{}",
                safe_name(instance_id),
                uuid::Uuid::new_v4().simple()
            ),
        )
        .map_err(|error| GoofError::new("io_error", error.to_string()))?;
        let dir_for_job = dir.clone();
        let out_for_job = out.clone();
        let scratch_for_job = scratch.clone();
        block_on(async move {
            let mut job = SidecarJob::spawn(
                &launcher,
                &scratch_for_job,
                Arc::new(std::sync::atomic::AtomicBool::new(false)),
            )
            .await?;
            let mut progress = |_: &str, _: &str, _: u8| {};
            let result = job
                .bundle_logic(&dir_for_job, &entry, &out_for_job, &mut progress)
                .await;
            job.shutdown().await;
            result
        })?;
        let bytes = std::fs::read(&out)?;
        let source = String::from_utf8(bytes)
            .map_err(|error| GoofError::new("bundle_failed", error.to_string()))?;
        let _ = dir;
        let _ = scratch;
        Ok(LogicBundle::new(record.id.clone(), build_id, source))
    }

    fn bundle_view(&self, instance_id: &str, record: &GoofRecord) -> GoofResult<BundledView> {
        let paths = self.core.paths();
        let launcher = SidecarLauncher::resolve(paths);
        let dir = record.path.clone();
        let entry = record.authoring.files().view;
        let scratch = crate::sidecar::create_scratch_dir(
            &self.core.paths().scratch,
            &format!(
                "bundle-view-{}-{}",
                safe_name(instance_id),
                uuid::Uuid::new_v4().simple()
            ),
        )
        .map_err(|error| GoofError::new("io_error", error.to_string()))?;
        let out = scratch.join("view.js");
        let dir_for_job = dir.clone();
        let out_for_job = out.clone();
        let scratch_for_job = scratch.clone();
        let artifact = block_on(async move {
            let mut job = SidecarJob::spawn(
                &launcher,
                &scratch_for_job,
                Arc::new(std::sync::atomic::AtomicBool::new(false)),
            )
            .await?;
            let mut progress = |_: &str, _: &str, _: u8| {};
            let result = job
                .bundle_view(&dir_for_job, &entry, &out_for_job, &mut progress)
                .await;
            job.shutdown().await;
            result
        })?;
        let view = Self::read_view(&dir, &artifact);
        let _ = crate::goofs::fsutil::remove_tree(&scratch);
        view
    }

    fn read_view(
        dir: &std::path::Path,
        artifact: &crate::goofs::sidecar_job::BundleArtifact,
    ) -> GoofResult<BundledView> {
        let bytes = std::fs::read(&artifact.out_file)?;
        let hash = fingerprint_bytes(&bytes);
        if hash != artifact.digest {
            return Err(GoofError::new("bundle_failed", "The checked view changed."));
        }
        let mut boot_assets = BTreeMap::new();
        let mut asset_bytes = BTreeMap::new();
        let mut asset_mimes = BTreeMap::new();
        let mut cues: std::collections::BTreeSet<String> =
            artifact.audio_cues.iter().cloned().collect();
        let mut register =
            |name: &str, digest: String, mime: String, contents: Vec<u8>| -> GoofResult<()> {
                let aliases = asset_aliases(name);
                if mime.starts_with("audio/") {
                    cues.extend(aliases.iter().cloned());
                }
                if asset_mimes
                    .entry(digest.clone())
                    .or_insert_with(|| mime.clone())
                    != &mime
                {
                    return Err(GoofError::new(
                        "invalid_asset",
                        "the view asset MIME type conflicts",
                    )
                    .with_path(name));
                }
                let entry = BootAsset {
                    mime,
                    bytes: contents.len() as u64,
                    sha256: digest.clone(),
                    hash: digest.clone(),
                };
                asset_bytes.entry(digest).or_insert(contents);
                for alias in aliases {
                    boot_assets.entry(alias).or_insert_with(|| entry.clone());
                }
                Ok(())
            };
        if let Some(list) = artifact.assets.as_ref().and_then(Value::as_array) {
            for item in list {
                let Some(relative) = item.get("path").and_then(Value::as_str) else {
                    continue;
                };
                let file = crate::goofs::fsutil::resolve_confined(dir, relative)?;
                let contents = std::fs::read(&file).map_err(|error| {
                    GoofError::new("invalid_asset", error.to_string()).with_path(relative)
                })?;
                if contents.len() as u64 > MAX_GOOF_ASSET_BYTES {
                    return Err(GoofError::new(
                        "invalid_asset",
                        "the view asset exceeds the size budget",
                    )
                    .with_path(relative));
                }
                let digest = fingerprint_bytes(&contents);
                if let Some(declared) = item.get("sha256").and_then(Value::as_str) {
                    let declared = crate::goofs::fingerprint::normalize_digest(declared);
                    if declared != digest {
                        return Err(GoofError::new(
                            "invalid_asset",
                            "the view asset digest does not match its bytes",
                        )
                        .with_path(relative));
                    }
                }
                let mime = item
                    .get("mediaType")
                    .or_else(|| item.get("media_type"))
                    .or_else(|| item.get("mime"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| crate::overlay::content_type_for(relative));
                register(relative, digest, mime, contents)?;
            }
        }
        let sounds = crate::goofs::sounds::load(dir, artifact)?;
        for sound in &sounds {
            let wav = sound.render();
            register(&sound.id, fingerprint_bytes(&wav), "audio/wav".into(), wav)?;
        }
        if !sounds.is_empty() && cues.len() > 256 {
            return Err(GoofError::new(
                "invalid_sound",
                "Too many audio cues for this overlay.",
            ));
        }
        let audio_cues: Vec<String> = cues
            .into_iter()
            .filter(|cue| !cue.is_empty() && cue.len() <= 256)
            .take(256)
            .collect();
        Ok(BundledView {
            hash,
            bytes,
            assets: boot_assets,
            asset_bytes,
            asset_mimes,
            audio_cues,
        })
    }
}

/// A built view bundle and the manifest-listed assets and audio cues it reaches.
#[derive(Clone)]
struct BundledView {
    hash: String,
    bytes: Vec<u8>,
    assets: BTreeMap<String, BootAsset>,
    asset_bytes: BTreeMap<String, Vec<u8>>,
    asset_mimes: BTreeMap<String, String>,
    audio_cues: Vec<String>,
}

fn is_sha256_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn staged_bytes_match(path: &std::path::Path, hash: &str, length: u64) -> bool {
    match std::fs::read(path) {
        Ok(bytes) => bytes.len() as u64 == length && fingerprint_bytes(&bytes) == hash,
        Err(_) => false,
    }
}

fn boot_asset_identities(boot: &BootInfo) -> GoofResult<BTreeMap<String, (String, u64)>> {
    let mut identities = BTreeMap::new();
    for asset in boot.assets.values() {
        if !is_sha256_digest(&asset.hash) {
            return Err(GoofError::new(
                "invalid_asset",
                "the boot asset hash is not safe",
            ));
        }
        if crate::goofs::fingerprint::normalize_digest(&asset.sha256) != asset.hash {
            return Err(GoofError::new(
                "invalid_asset",
                "the boot asset digest does not match its hash",
            ));
        }
        if asset.bytes > MAX_GOOF_ASSET_BYTES {
            return Err(GoofError::new(
                "invalid_asset",
                "the boot asset exceeds the size budget",
            ));
        }
        if asset.mime.trim().is_empty() {
            return Err(GoofError::new(
                "invalid_asset",
                "the boot asset MIME type is missing",
            ));
        }
        match identities.get(&asset.hash) {
            Some((mime, bytes)) if mime == &asset.mime && *bytes == asset.bytes => {}
            Some(_) => {
                return Err(GoofError::new(
                    "invalid_asset",
                    "the boot asset identity conflicts",
                ));
            }
            None => {
                identities.insert(asset.hash.clone(), (asset.mime.clone(), asset.bytes));
            }
        }
    }
    Ok(identities)
}

fn bundled_matches_boot(built: &BundledView, boot: &BootInfo) -> bool {
    let Some(pinned_view) = boot.view_hash.as_deref() else {
        return false;
    };
    if built.hash != pinned_view || built.assets.len() != boot.assets.len() {
        return false;
    }
    for (key, pinned) in &boot.assets {
        let Some(candidate) = built.assets.get(key) else {
            return false;
        };
        let pinned_sha = crate::goofs::fingerprint::normalize_digest(&pinned.sha256);
        if candidate.hash != pinned.hash
            || candidate.hash != pinned_sha
            || candidate.sha256 != pinned_sha
            || candidate.mime != pinned.mime
            || candidate.bytes != pinned.bytes
        {
            return false;
        }
    }
    true
}

/// The lookup keys an asset's relative path answers to.
fn asset_aliases(relative: &str) -> Vec<String> {
    let mut aliases = vec![relative.to_string()];
    if let Some(name) = relative.rsplit('/').next()
        && name != relative
    {
        aliases.push(name.to_string());
    }
    if let Some(name) = aliases.last().cloned()
        && let Some((stem, _)) = name.rsplit_once('.')
        && !stem.is_empty()
        && !aliases.iter().any(|alias| alias == stem)
    {
        aliases.push(stem.to_string());
    }
    aliases
}

const MAX_GOOF_ASSET_BYTES: u64 = 8 * 1024 * 1024;

fn active_boot_placeholder(instance_id: &str, goof_id: &str, name: &str) -> BootInfo {
    BootInfo {
        instance_id: instance_id.to_string(),
        goof_id: goof_id.to_string(),
        name: name.to_string(),
        view_hash: None,
        initial_state: json!({}),
        controls: json!({}),
        control_defs: json!({ "controls": [] }),
        scene_spec: None,
        theme: default_theme(),
        audio_cues: Vec::new(),
        media: BTreeMap::new(),
        setup_tree: None,
        local_voices: BTreeMap::new(),
        assets: BTreeMap::new(),
    }
}

fn safe_name(value: &str) -> String {
    value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '-'
            }
        })
        .take(48)
        .collect()
}

pub(crate) fn controls_map(contract: &Value) -> Value {
    let mut map = BTreeMap::new();
    if let Some(list) = contract.get("controls").and_then(Value::as_array) {
        for control in list {
            let Some(id) = control.get("id").and_then(Value::as_str) else {
                continue;
            };
            let value = if let Some(default) = control.get("default") {
                default.clone()
            } else {
                match control.get("kind").and_then(Value::as_str) {
                    Some("slider") => control.get("min").cloned().unwrap_or(json!(0)),
                    Some("toggle") => json!(false),
                    Some("select") => control
                        .get("options")
                        .and_then(Value::as_array)
                        .and_then(|options| options.first())
                        .cloned()
                        .unwrap_or_else(|| json!("")),
                    Some("text") => json!(""),
                    _ => json!(true),
                }
            };
            map.insert(id.to_string(), value);
        }
    }
    Value::Object(map.into_iter().collect())
}

fn finalize_active(
    active: &mut Active,
    effects: Vec<Value>,
    input: Option<uuid::Uuid>,
) -> GoofResult<ActiveOutput> {
    let emitted = active.runner.drain_emitted();
    let mut state = active.runner.state();
    let projected = active.runner.controls();
    let mut controls = active.controls.clone();
    if let (Some(target), Some(source)) = (controls.as_object_mut(), projected.as_object()) {
        for (key, value) in source {
            target.entry(key.clone()).or_insert_with(|| value.clone());
        }
    } else if projected.is_object() {
        controls = projected;
    }
    if !state.is_object() {
        state = active.state.clone();
    }
    if let Err(error) = validate_runtime(
        &active.state_schema,
        &active.control_defs,
        &state,
        &controls,
    ) {
        active
            .runner
            .preset_host_state(active.state.clone(), active.controls.clone());
        return Err(error);
    }
    if let Some(id) = input {
        active.feedback.finish_input(
            id,
            !effects.is_empty() || state != active.state || controls != active.controls,
            &emitted,
        );
    }
    active.state = state.clone();
    active.controls = controls.clone();
    active.boot.initial_state = state.clone();
    active.boot.controls = controls.clone();
    active.rev = active.rev.saturating_add(1);
    Ok(ActiveOutput {
        state,
        controls,
        rev: active.rev,
        goof_id: active.goof_id.clone(),
        theme: active.boot.theme.clone(),
        effects,
        emitted,
    })
}

fn validate_runtime(
    schema: &Value,
    control_defs: &Value,
    state: &Value,
    controls: &Value,
) -> GoofResult<()> {
    state::validate_value(schema, state)?;
    validate_controls(control_defs, controls)
}

fn validate_controls(control_defs: &Value, controls: &Value) -> GoofResult<()> {
    let Some(map) = controls.as_object() else {
        return Err(
            GoofError::new("control_invalid", "controls must be an object").with_path("controls"),
        );
    };
    for (id, value) in map {
        validate_control_update(control_defs, id, value)?;
    }
    Ok(())
}

fn collection_bounds(def: &Value) -> Option<(usize, usize)> {
    let min = usize::try_from(def["min"].as_u64()?).ok()?;
    let max = usize::try_from(def["max"].as_u64()?).ok()?;
    (def["group"] == "ready.setting"
        && min > 0
        && min < max
        && max <= goofs_protocol::MAX_COLLECTION_ITEMS)
        .then_some((min, max))
}

fn pinned(def: &Value) -> bool {
    def["kind"] == "collection"
        || matches!(
            def["group"].as_str(),
            Some("ready.argument" | "ready.trigger")
        )
}

pub(crate) fn pinned_arguments(defs: &Value) -> Vec<String> {
    defs["controls"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|d| pinned(d))
        .filter_map(|d| d["id"].as_str().map(str::to_owned))
        .collect()
}

pub(crate) fn validate_runtime_update(defs: &Value, id: &str, value: &Value) -> GoofResult<()> {
    validate_control_update(defs, id, value)?;
    ensure_unpinned(defs, id)
}

fn ensure_unpinned(defs: &Value, id: &str) -> GoofResult<()> {
    if defs["controls"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|d| d["id"] == id && pinned(d))
    {
        return Err(GoofError::new(
            "control_pinned",
            "Edit this action in Configure for the next run.",
        ));
    }
    Ok(())
}

pub(crate) fn validate_control_update(
    control_defs: &Value,
    id: &str,
    value: &Value,
) -> GoofResult<()> {
    let defs = control_defs
        .get("controls")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let Some(def) = defs
        .iter()
        .find(|def| def.get("id").and_then(Value::as_str) == Some(id))
    else {
        return Err(
            GoofError::new("control_unknown", "control is not declared by the contract")
                .with_path(format!("controls.{id}")),
        );
    };
    let kind = def.get("kind").and_then(Value::as_str).unwrap_or_default();
    let path = format!("controls.{id}");
    let ok = match kind {
        "slider" => {
            let Some(number) = value.as_f64().filter(|number| number.is_finite()) else {
                return Err(
                    GoofError::new("control_invalid", "slider control must be a number")
                        .with_path(path),
                );
            };
            let min_ok = def
                .get("min")
                .and_then(Value::as_f64)
                .is_none_or(|min| number >= min);
            let max_ok = def
                .get("max")
                .and_then(Value::as_f64)
                .is_none_or(|max| number <= max);
            min_ok && max_ok && (!pinned(def) || number.fract() == 0.)
        }
        "collection" => {
            let entries = value.as_array().filter(|items| {
                collection_bounds(def).is_some_and(|(min, max)| (min..=max).contains(&items.len()))
            });
            if let Some(items) = entries {
                for (index, item) in items.iter().enumerate() {
                    let limit = goofs_protocol::MAX_COLLECTION_TEXT;
                    if !item.as_str().is_some_and(|s| {
                        !s.trim().is_empty()
                            && !s.contains(['\r', '\n', '\0'])
                            && s.encode_utf16().count() <= limit
                    }) {
                        let label = def["label"].as_str().unwrap_or(id);
                        return Err(GoofError::new(
                            "control_invalid",
                            format!(
                                "{label} · {}: enter one nonblank line up to {limit} characters.",
                                index + 1
                            ),
                        )
                        .with_path(format!("{path}.{index}")));
                    }
                }
            }
            entries.is_some()
        }
        "toggle" => value.is_boolean(),
        "select" => {
            let Some(text) = value.as_str() else {
                return Err(
                    GoofError::new("control_invalid", "select control must be a string")
                        .with_path(path),
                );
            };
            def.get("options")
                .and_then(Value::as_array)
                .is_none_or(|options| options.iter().any(|option| option.as_str() == Some(text)))
        }
        "text" if def["group"] == "ready.trigger" && def["reward"].is_string() => {
            value.as_str().is_some_and(|v| {
                if id.ends_with("_reward_id") {
                    v.len() <= 128
                        && v.bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                } else {
                    !v.trim().is_empty() && v.len() <= 256
                }
            })
        }
        "text" if def["group"] == "ready.trigger" => {
            if !value
                .as_str()
                .and_then(|v| v.strip_prefix('!'))
                .is_some_and(|command| {
                    (1..=32).contains(&command.len())
                        && command
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || c == b'_')
                })
            {
                return Err(GoofError::new(
                    "control_invalid",
                    "Start the command with ! and use 1–32 letters, numbers or underscores.",
                )
                .with_path(path));
            }
            true
        }
        "text" => value.is_string(),
        "button" => value.is_boolean(),
        _ => false,
    };
    if ok {
        Ok(())
    } else {
        Err(GoofError::new(
            "control_invalid",
            format!("control value does not fit a {kind} control"),
        )
        .with_path(path))
    }
}

fn grants_for(
    record: &GoofRecord,
    permissions: &[goofs_protocol::PermissionGrant],
) -> GoofResult<GrantSet> {
    grants_for_digest(&record.tree_sha256, permissions)
}

pub(crate) fn can_receive_twitch_activity(grants: &GrantSet) -> bool {
    grants.covers("twitch.events.read", "twitch/events")
}

/// Builds the grants of one manifest from its declared allow permissions plus the implicit state actions.
pub(crate) fn grants_for_digest(
    digest: &str,
    permissions: &[goofs_protocol::PermissionGrant],
) -> GoofResult<GrantSet> {
    let mut grants = GrantSet::for_digest(digest.to_string());
    grants.allow("state.read", "*");
    grants.allow("state.write", "*");
    grants.allow("controls.update", "*");
    for permission in permissions {
        let value = serde_json::to_value(permission)?;
        let action = value
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let effect = value
            .get("effect")
            .and_then(Value::as_str)
            .unwrap_or("allow");
        if effect == "allow" && !action.is_empty() {
            grants.allow(action, permission.resource.clone());
        }
    }
    Ok(grants)
}

fn chat_subscription_tier(value: &Value) -> Option<u8> {
    value
        .get("subscription_tier")
        .or_else(|| value.get("subscriptionTier"))
        .and_then(Value::as_u64)
        .and_then(|tier| u8::try_from(tier).ok())
        .filter(|tier| (1..=3).contains(tier))
}

fn chat_author_id(value: &Value) -> Option<String> {
    value
        .get("author_id")
        .or_else(|| value.get("authorId"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
}

fn chat_event_from_twitch_payload(payload: &Value) -> HostEvent {
    let channel = payload
        .get("channel")
        .and_then(Value::as_str)
        .unwrap_or("twitch")
        .to_string();
    let user = payload
        .get("user")
        .and_then(Value::as_str)
        .unwrap_or("viewer")
        .to_string();
    let text = payload
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let id = payload
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string);
    let badges: Vec<String> = payload
        .get("badges")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let is_mod = badges
        .iter()
        .any(|badge| badge == "moderator" || badge == "broadcaster");
    let is_subscriber = badges
        .iter()
        .any(|badge| badge == "subscriber" || badge == "founder");
    let author_id = chat_author_id(payload);
    let subscription_tier = chat_subscription_tier(payload);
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
    }
}

fn runner_error(error: RunnerError) -> GoofError {
    let tag = error.tag().to_string();
    let retryable = error.retryable();
    let mut out = GoofError::new(tag, error.to_string());
    if retryable {
        out = out.retryable();
    }
    out
}

fn param_lookup<'a>(params: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    let map = params.as_object()?;
    for key in keys {
        if let Some(value) = map.get(*key) {
            return Some(value);
        }
        let snake: String = key
            .chars()
            .enumerate()
            .flat_map(|(index, ch)| {
                if ch.is_ascii_uppercase() {
                    let mut out = Vec::new();
                    if index > 0 {
                        out.push('_');
                    }
                    out.push(ch.to_ascii_lowercase());
                    out
                } else {
                    vec![ch]
                }
            })
            .collect();
        if let Some(value) = map.get(&snake) {
            return Some(value);
        }
    }
    None
}

fn param_str(params: &Value, keys: &[&str]) -> Option<String> {
    param_lookup(params, keys)
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn param_i64(params: &Value, keys: &[&str]) -> Option<i64> {
    param_lookup(params, keys).and_then(|value| {
        value
            .as_i64()
            .or_else(|| value.as_f64().map(|number| number as i64))
    })
}

fn host_event_from_value(value: &Value, at_ms: i64) -> GoofResult<HostEvent> {
    let kind = value
        .get("type")
        .or_else(|| value.get("eventType"))
        .and_then(Value::as_str)
        .unwrap_or("chat");
    match kind {
        "chat" | "message" => {
            let message = value.get("message");
            let channel = value
                .get("channel")
                .or_else(|| message.and_then(|m| m.get("channel")))
                .and_then(Value::as_str)
                .unwrap_or("twitch")
                .to_string();
            let user = value
                .get("user")
                .or_else(|| value.get("author"))
                .or_else(|| message.and_then(|m| m.get("author")))
                .or_else(|| message.and_then(|m| m.get("user")))
                .and_then(Value::as_str)
                .unwrap_or("viewer")
                .to_string();
            let text = value
                .get("text")
                .or_else(|| value.get("body"))
                .or_else(|| message.and_then(|m| m.get("body")))
                .or_else(|| message.and_then(|m| m.get("text")))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let id = value
                .get("id")
                .or_else(|| message.and_then(|m| m.get("id")))
                .and_then(Value::as_str)
                .map(str::to_string);
            let badges = value
                .get("badges")
                .or_else(|| message.and_then(|m| m.get("badges")))
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let is_mod = value
                .get("isMod")
                .or_else(|| value.get("is_mod"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let is_subscriber = value
                .get("isSubscriber")
                .or_else(|| value.get("is_subscriber"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let author_id = message
                .and_then(chat_author_id)
                .or_else(|| chat_author_id(value));
            let subscription_tier = message
                .and_then(chat_subscription_tier)
                .or_else(|| chat_subscription_tier(value));
            Ok(HostEvent::Chat {
                channel,
                user,
                text,
                id,
                badges,
                is_mod,
                is_subscriber,
                author_id,
                subscription_tier,
            })
        }
        "command" => {
            let command_value = value.get("command").cloned().unwrap_or(Value::Null);
            let command: CommandEvent = if command_value.is_object() {
                serde_json::from_value(command_value)
                    .map_err(|error| GoofError::new("invalid_request", error.to_string()))?
            } else {
                let name = command_value
                    .as_str()
                    .or_else(|| value.get("name").and_then(Value::as_str))
                    .unwrap_or("command")
                    .trim_start_matches('!')
                    .to_string();
                let raw = value
                    .get("raw")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("!{name}"));
                CommandEvent {
                    name,
                    alias: None,
                    args: value
                        .get("args")
                        .and_then(Value::as_object)
                        .map(|map| {
                            map.iter()
                                .map(|(key, value)| (key.clone(), value.clone()))
                                .collect()
                        })
                        .unwrap_or_default(),
                    raw,
                    channel: value
                        .get("channel")
                        .and_then(Value::as_str)
                        .unwrap_or("twitch")
                        .to_string(),
                    user: value
                        .get("user")
                        .or_else(|| value.get("author"))
                        .and_then(Value::as_str)
                        .unwrap_or("viewer")
                        .to_string(),
                    at_ms,
                }
            };
            let channel = value
                .get("channel")
                .and_then(Value::as_str)
                .unwrap_or(&command.channel)
                .to_string();
            let user = value
                .get("user")
                .and_then(Value::as_str)
                .unwrap_or(&command.user)
                .to_string();
            Ok(HostEvent::Command {
                channel,
                user,
                command,
            })
        }
        "twitch" => {
            let twitch_kind = value
                .get("kind")
                .or_else(|| value.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("event")
                .to_string();
            let payload = value
                .get("payload")
                .cloned()
                .unwrap_or_else(|| value.clone());
            Ok(HostEvent::Twitch {
                kind: twitch_kind,
                payload,
            })
        }
        "obs" => {
            let obs_kind = value
                .get("kind")
                .or_else(|| value.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("event")
                .to_string();
            let payload = value
                .get("payload")
                .cloned()
                .unwrap_or_else(|| value.clone());
            Ok(HostEvent::Obs {
                kind: obs_kind,
                payload,
            })
        }
        "custom" => Ok(HostEvent::Custom {
            name: value
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("event")
                .to_string(),
            payload: value
                .get("payload")
                .cloned()
                .unwrap_or_else(|| value.clone()),
        }),
        "control" => Ok(HostEvent::Control {
            id: value
                .get("id")
                .or_else(|| value.get("controlId"))
                .and_then(Value::as_str)
                .unwrap_or("control")
                .to_string(),
            value: value.get("value").cloned().unwrap_or(Value::Bool(true)),
        }),
        "tick" => Ok(HostEvent::Tick {
            now_ms: param_i64(value, &["nowMs", "now_ms", "atMs"]).unwrap_or(at_ms),
        }),
        "timer" => Ok(HostEvent::Timer {
            now_ms: param_i64(value, &["nowMs", "now_ms", "atMs"]).unwrap_or(at_ms),
            id: value.get("id").and_then(Value::as_str).map(str::to_string),
        }),
        "scene" => Ok(HostEvent::Scene {
            spec: value.get("spec").cloned().unwrap_or_else(|| value.clone()),
        }),
        "cancel" | "cancelled" => Ok(HostEvent::Cancelled {
            task_id: value
                .get("taskId")
                .or_else(|| value.get("task_id"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
        }),
        other if other.starts_with("twitch.") => Ok(HostEvent::Twitch {
            kind: other.trim_start_matches("twitch.").to_string(),
            payload: value
                .get("payload")
                .cloned()
                .unwrap_or_else(|| value.clone()),
        }),
        other if other.starts_with("obs.") => Ok(HostEvent::Obs {
            kind: other.trim_start_matches("obs.").to_string(),
            payload: value
                .get("payload")
                .cloned()
                .unwrap_or_else(|| value.clone()),
        }),
        other => Err(GoofError::new(
            "invalid_request",
            format!("unknown host event type: {other}"),
        )
        .with_path("type")),
    }
}

fn stream_stop_granted(grants: &GrantSet) -> bool {
    grants.covers("obs.stream.stop", "obs/stream")
}

fn resolve_live_obs_write(
    obs: &crate::desktop::ObsRuntime,
    instance_id: &str,
    target: &str,
    operation: &str,
    value: &Value,
) -> GoofResult<Value> {
    let applied =
        |response: &Value| response.get("result") == Some(&Value::String("Applied".to_string()));
    match operation {
        "scene.switch" => {
            let response = obs.write(&json!({
                "instanceId": instance_id,
                "operation": "scene.switch",
                "target": target,
            }))?;
            Ok(json!({
                "ok": applied(&response),
                "result": response.get("result").cloned().unwrap_or(Value::Null),
            }))
        }
        "input.write" => {
            let mut results = Vec::new();
            if let Some(object) = value.as_object() {
                if let Some(muted) = object
                    .get("muted")
                    .or_else(|| object.get("mute"))
                    .and_then(Value::as_bool)
                {
                    results.push(obs.write(&json!({
                        "instanceId": instance_id,
                        "operation": "input.mute",
                        "target": target,
                        "muted": muted,
                    }))?);
                }
                if let Some(volume) = object.get("volume").and_then(Value::as_f64) {
                    results.push(obs.write(&json!({
                        "instanceId": instance_id,
                        "operation": "input.volume",
                        "target": target,
                        "volume": volume,
                    }))?);
                }
            } else if let Some(muted) = value.as_bool() {
                results.push(obs.write(&json!({
                    "instanceId": instance_id,
                    "operation": "input.mute",
                    "target": target,
                    "muted": muted,
                }))?);
            } else if let Some(volume) = value.as_f64() {
                results.push(obs.write(&json!({
                    "instanceId": instance_id,
                    "operation": "input.volume",
                    "target": target,
                    "volume": volume,
                }))?);
            }
            let ok = !results.is_empty() && results.iter().all(applied);
            Ok(json!({ "ok": ok }))
        }
        "filter.write" => {
            let enabled = value
                .as_bool()
                .or_else(|| value.get("enabled").and_then(Value::as_bool))
                .unwrap_or(false);
            let response = obs.write(&json!({
                "instanceId": instance_id,
                "operation": "filter.enabled",
                "target": target,
                "enabled": enabled,
            }))?;
            Ok(json!({
                "ok": applied(&response),
                "result": response.get("result").cloned().unwrap_or(Value::Null),
            }))
        }
        "input.mute" | "input.volume" | "filter.enabled" => {
            let mut params = json!({
                "instanceId": instance_id,
                "operation": operation,
                "target": target,
            });
            if operation == "input.mute" {
                params["muted"] = value.clone();
            } else if operation == "input.volume" {
                params["volume"] = value.clone();
            } else {
                params["enabled"] = value.clone();
            }
            let response = obs.write(&params)?;
            Ok(json!({
                "ok": applied(&response),
                "result": response.get("result").cloned().unwrap_or(Value::Null),
            }))
        }
        other => Err(GoofError::new(
            "invalid_request",
            format!("unknown OBS operation: {other}"),
        )),
    }
}

/// The default dark token set the overlay shell expects.
pub fn default_theme() -> Value {
    json!({
        "color": {
            "bg": "#161616",
            "bgDeep": "#080808",
            "surface": "#242424",
            "surfaceAlt": "#2e2e2e",
            "overlay": "#3a3a3a",
            "text": "#fafafa",
            "textMuted": "#aeaeae",
            "textFaint": "#808080",
            "textInverse": "#161616",
            "accent": "#3b5cf6",
            "accentText": "#a2bcff",
            "accentHover": "#c3d4fd",
            "border": "#ffffff1a",
            "borderMuted": "#ffffff14",
            "borderStrong": "#ffffff33",
            "focus": "#a2bcff",
            "ok": "#6bd586",
            "warn": "#f2cf76",
            "danger": "#f17471",
            "info": "#7698fd",
            "track": "#ffffff14"
        },
        "font": {
            "family": "\"InterVariable\", \"Inter\", ui-sans-serif, system-ui, sans-serif",
            "mono": "\"OpenMono-Regular\", ui-monospace, \"DejaVu Sans Mono\", monospace",
            "size": { "xs": 13, "sm": 16, "md": 20, "lg": 28, "xl": 40, "xxl": 64, "xxxl": 96, "display": 144 },
            "weight": { "regular": 440, "medium": 530, "bold": 670 },
            "lineHeight": { "tight": 1.05, "normal": 1.3, "relaxed": 1.5 }
        },
        "space": { "none": 0, "xxs": 2, "xs": 4, "sm": 8, "md": 12, "lg": 16, "xl": 24, "xxl": 32, "xxxl": 64 },
        "radius": { "none": 0, "xs": 2, "sm": 4, "md": 6, "lg": 8, "xl": 10, "pill": 999 },
        "shadow": {
            "none": "none",
            "sm": "0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a",
            "lg": "0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a"
        },
        "motion": { "instantMs": 0, "fastMs": 120, "standardMs": 200, "slowMs": 300, "easing": "cubic-bezier(0.22, 1, 0.36, 1)" },
        "z": { "scene": 0, "content": 10, "overlay": 20, "veil": 30, "debug": 40 },
        "safeArea": { "inset": 48 }
    })
}
