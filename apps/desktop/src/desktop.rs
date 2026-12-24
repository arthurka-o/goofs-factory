//! The desktop service layer: the goofs, agent, integrations and running instances.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, RwLock};

use base64::Engine as _;
use serde_json::{Value, json};

use crate::agent::AgentService;
use crate::core::{AppCore, AppState, PairingRegistry};
use crate::goofs::error::{GoofError, GoofResult};
use crate::goofs::hooks::{
    GoofTestHost, Hooks, PreviewCapture, PreviewCaptureRequest, PreviewForkRequest, PreviewState,
    ScenarioResult, ScenarioRunReport, ScenarioRunRequest,
};
use crate::goofs::manifest::AuthoringManifest;
use crate::goofs::service::GoofService;
use crate::instances::{InstanceManager, IntegrationCall, LiveIntegrations, StreamStopArm};
#[cfg(feature = "test-tooling")]
use crate::integrations::keychain::MemorySecretStore;
use crate::integrations::keychain::{SecretStore, secret_key};
use crate::integrations::llm::{
    ByokLlmConfig, LlmConfig, LlmConversation, LlmError, LlmProvider, LlmService, LlmTool,
    LlmVendor, ManagedLlmConfig, ModelCallContext, safe_diagnostic_token,
};
use crate::integrations::obs::{
    FakeObsClient, ObsClient, ObsConfig, ObsError, ObsEventHook, ObsRequest, ObsResult,
    ObsWebSocketClient, ObsWrite, ObsWriteMode,
};
use crate::integrations::server::ServerClient;
use crate::integrations::support::is_loopback_url;
use crate::integrations::tts::{
    GatewayTtsConfig, TtsConfig, TtsError, TtsService, TtsVendor, TtsVendorKind, VendorTtsConfig,
};
use crate::integrations::twitch::{
    DEFAULT_TWITCH_CLIENT_ID, FakeTwitchClient, LoopbackAuthorization, TWITCH_CLIENT_ID_ENV,
    TwitchClient, TwitchConfig, TwitchError, TwitchEvent, TwitchEventKind, TwitchEventSink,
    TwitchService, TwitchStatus, TwitchToken, all_scopes, scopes_for_binding,
};
use crate::integrations::usage::{
    HttpVendorUsageClient, PersistedUsageCounter, StorageUsageSink, UsageBudget, UsageCredential,
    UsageLedger, UsageSink, UsageWindow, VendorUsageClient, VendorUsageReader,
};
use crate::integrations::{DEFAULT_BYOK_ACCOUNT, DEFAULT_LLM_VENDOR, DEFAULT_TTS_VENDOR};
use crate::overlay::{AssetCatalog, OverlayBus};
use crate::runner::{LogicBundle, RunnerConfig, ScenarioRunner};
use crate::storage::{ObsRevertRecord, now_ms};

#[cfg(feature = "rune-ui")]
pub mod placement;

/// The Rust test host: scenarios run through the runner, preview capture is explicit.
#[derive(Debug, Default)]
pub struct RunnerTestHost;

impl GoofTestHost for RunnerTestHost {
    fn run_scenarios(&self, request: &ScenarioRunRequest) -> GoofResult<ScenarioRunReport> {
        let bundle_path = request.logic_bundle.as_ref().ok_or_else(|| {
            GoofError::new("missing_bundle", "the scenario run has no logic bundle")
        })?;
        let source = std::fs::read_to_string(bundle_path)
            .map_err(|error| GoofError::new("io_error", error.to_string()))?;
        let bundle = LogicBundle::new(
            request.goof_id.clone(),
            request.candidate_id.clone(),
            source,
        );
        let authoring = AuthoringManifest::read(&request.dir)?;
        let test_file = authoring.files().test;
        let mut results = Vec::new();
        let mut checkpoints = Vec::new();
        if let Some(test_file) = test_file {
            let test_path = request.dir.join(&test_file);
            if test_path.is_file() {
                let test_source = std::fs::read_to_string(&test_path)
                    .map_err(|error| GoofError::new("io_error", error.to_string()))?;
                let config = RunnerConfig::for_test(
                    request.candidate_id.clone(),
                    request.goof_id.clone(),
                    request.candidate_id.clone(),
                    request.seed,
                );
                let grants = crate::instances::grants_for_digest(
                    &request.candidate_id,
                    &authoring.permissions,
                )?;
                let runner = ScenarioRunner::new(config).with_grants(grants);
                let reports = runner
                    .run_source(&bundle, &test_source)
                    .map_err(|error| GoofError::new(error.tag, error.message))?;
                for report in reports {
                    let message = if report.failures.is_empty() {
                        None
                    } else {
                        Some(report.failures.join("; "))
                    };
                    checkpoints.push(report.scenario_id.clone());
                    results.push(ScenarioResult {
                        id: report.scenario_id,
                        status: if report.ok { "passed" } else { "failed" }.to_string(),
                        message,
                    });
                }
            }
        }
        if results.is_empty() {
            for scenario in &request.scenarios {
                results.push(ScenarioResult {
                    id: scenario.id.clone(),
                    status: "skipped".to_string(),
                    message: Some("no scenario source was found".to_string()),
                });
            }
        }
        Ok(ScenarioRunReport {
            results,
            checkpoints,
        })
    }

    fn fork_preview_states(&self, request: &PreviewForkRequest) -> GoofResult<Vec<PreviewState>> {
        let Some(bundle_path) = request.logic_bundle.as_ref() else {
            return Ok(Vec::new());
        };
        let source = std::fs::read_to_string(bundle_path)
            .map_err(|error| GoofError::new("io_error", error.to_string()))?;
        let bundle = LogicBundle::new(
            request.goof_id.clone(),
            request.candidate_id.clone(),
            source,
        );
        let authoring = AuthoringManifest::read(&request.dir)?;
        let Some(test_file) = authoring.files().test else {
            return Ok(Vec::new());
        };
        let test_path = request.dir.join(&test_file);
        if !test_path.is_file() {
            return Ok(Vec::new());
        }
        let test_source = std::fs::read_to_string(&test_path)
            .map_err(|error| GoofError::new("io_error", error.to_string()))?;
        let config = RunnerConfig::for_test(
            request.candidate_id.clone(),
            request.goof_id.clone(),
            request.candidate_id.clone(),
            request.seed,
        );
        let grants =
            crate::instances::grants_for_digest(&request.candidate_id, &authoring.permissions)?;
        let runner = ScenarioRunner::new(config).with_grants(grants);
        let scenarios = crate::runner::sim::parse_scenarios(&test_source)
            .map_err(|error| GoofError::new(error.tag, error.message))?;
        let cues: std::collections::BTreeMap<_, _> =
            scenarios.iter().flat_map(|s| s.visual_cues()).collect();
        let reports = runner.run_bundle(&bundle, &scenarios);
        let mut out: Vec<PreviewState> = Vec::new();
        let mut seen: Vec<String> = Vec::new();
        let initial = serde_json::to_string(&request.initial_state).unwrap_or_default();
        seen.push(initial);
        let mut states: Vec<_> = reports.into_iter().flat_map(|r| r.states).collect();
        states.sort_by_key(|(label, _)| !cues.contains_key(label));
        for (label, state) in states {
            let visual = cues.get(&label).copied().cloned();
            if state.is_null() {
                continue;
            }
            let key = serde_json::to_string(&state).unwrap_or_default();
            if visual.is_none() && seen.iter().any(|existing| existing == &key) {
                continue;
            }
            seen.push(key);
            out.push(PreviewState {
                visual,
                label,
                source: "fork".to_string(),
                state,
            });
            if out.len() >= 8 {
                return Ok(out);
            }
        }
        Ok(out)
    }

    fn capture_preview(&self, request: &PreviewCaptureRequest) -> GoofResult<PreviewCapture> {
        crate::goofs::preview::capture(request)
    }
}

#[derive(Clone)]
enum ObsBackend {
    Fake(Arc<FakeObsClient>),
    Live(Arc<ObsWebSocketClient>),
}

#[derive(Clone)]
enum ObsWriteKind {
    SceneSwitch {
        scene: String,
    },
    InputMute {
        input: String,
        muted: bool,
    },
    InputVolume {
        input: String,
        volume: f32,
    },
    FilterEnabled {
        source: String,
        filter: String,
        enabled: bool,
    },
    SceneItemEnabled {
        scene: String,
        item_id: i64,
        enabled: bool,
    },
}

#[derive(Clone)]
struct ObsPendingWrite {
    id: String,
    instance_id: String,
    entry: ObsWrite,
    kind: ObsWriteKind,
    created_at: i64,
}

struct ObsPendingStreamStop {
    id: String,
    instance_id: String,
    arm: Arc<StreamStopArm>,
    generation: u64,
    created_at: i64,
}

/// The OBS integration of one desktop process.
pub struct ObsRuntime {
    #[cfg(feature = "rune-ui")]
    placements: Mutex<BTreeMap<String, placement::Placement>>,
    core: AppCore,
    config: RwLock<ObsConfig>,
    backend: RwLock<ObsBackend>,
    pending: Mutex<Vec<ObsPendingWrite>>,
    stream_stop_pending: Mutex<Vec<ObsPendingStreamStop>>,
    event_sink: Arc<RwLock<Option<ObsEventHook>>>,
}

impl std::fmt::Debug for ObsRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ObsRuntime")
            .field("config", &self.config)
            .finish()
    }
}

fn obs_mode_label(mode: ObsWriteMode) -> &'static str {
    match mode {
        ObsWriteMode::ReadOnly => "read_only",
        ObsWriteMode::Confirm => "confirm",
        ObsWriteMode::Live => "live",
    }
}

fn obs_instance_of(params: &Value) -> Option<String> {
    params
        .get("instanceId")
        .or_else(|| params.get("instance_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

fn obs_bool(params: &Value, keys: &[&str]) -> Option<bool> {
    keys.iter()
        .find_map(|key| params.get(*key).and_then(Value::as_bool))
}

fn obs_number(params: &Value, keys: &[&str]) -> Option<f64> {
    keys.iter().find_map(|key| {
        params.get(*key).and_then(|value| {
            value
                .as_f64()
                .or_else(|| value.as_str().and_then(|raw| raw.parse::<f64>().ok()))
        })
    })
}

fn obs_record_json(record: &ObsRevertRecord) -> Value {
    json!({
        "id": record.id,
        "instanceId": record.instance_id,
        "target": record.target,
        "operation": record.operation,
        "before": record.before_json,
        "after": record.after_json,
        "reverted": record.reverted,
        "createdAt": record.created_at,
    })
}

impl ObsRuntime {
    fn password_key() -> String {
        secret_key("goofs/obs", "host", "password")
    }

    fn mode_key(instance: &str) -> String {
        format!("integration.obs.write_mode.{instance}")
    }

    fn new(core: &AppCore) -> Self {
        let mut config = ObsConfig::default();
        if let Ok(Some(url)) = core.storage().setting("integration.obs.url")
            && !url.trim().is_empty()
        {
            config.url = url;
        }
        if let Ok(Some(mode)) = core.storage().setting("integration.obs.write_mode") {
            config.write_mode = parse_obs_write_mode(&mode).unwrap_or(config.write_mode);
        }
        let password = core.secrets().get(&Self::password_key()).ok().flatten();
        config.password_set = password.is_some();
        let event_sink: Arc<RwLock<Option<ObsEventHook>>> = Arc::new(RwLock::new(None));
        let mut backend_config = config.clone();
        backend_config.write_mode = ObsWriteMode::Live;
        let backend = if core.mode().test_mode {
            ObsBackend::Fake(Arc::new(FakeObsClient::new(backend_config)))
        } else {
            ObsBackend::Live(Arc::new(Self::live_client(
                &event_sink,
                backend_config,
                password,
            )))
        };
        Self {
            #[cfg(feature = "rune-ui")]
            placements: Mutex::default(),
            core: core.clone(),
            config: RwLock::new(config),
            backend: RwLock::new(backend),
            pending: Mutex::new(Vec::new()),
            stream_stop_pending: Mutex::new(Vec::new()),
            event_sink,
        }
    }

    fn live_client(
        event_sink: &Arc<RwLock<Option<ObsEventHook>>>,
        config: ObsConfig,
        password: Option<String>,
    ) -> ObsWebSocketClient {
        let sink = event_sink.clone();
        let mut config = config;
        config.write_mode = ObsWriteMode::Live;
        ObsWebSocketClient::new(config, password).with_events(Arc::new(move |event| {
            let hook = sink.read().ok().and_then(|guard| guard.clone());
            if let Some(hook) = hook {
                hook(event);
            }
        }))
    }

    /// Registers the sink that receives OBS change events.
    pub(crate) fn set_event_sink(&self, hook: ObsEventHook) {
        *self
            .event_sink
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(hook);
    }

    fn backend(&self) -> ObsBackend {
        self.backend
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn config(&self) -> ObsConfig {
        self.config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn mode_for(&self, instance: Option<&str>) -> ObsWriteMode {
        if let Some(instance) = instance
            && let Ok(Some(raw)) = self.core.storage().setting(&Self::mode_key(instance))
            && let Some(mode) = parse_obs_write_mode(&raw)
        {
            return mode;
        }
        self.config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .write_mode
    }

    fn apply_write_mode(&self, params: &Value) -> GoofResult<ObsWriteMode> {
        let instance = obs_instance_of(params);
        let raw = match params.get("writeMode").or_else(|| params.get("write_mode")) {
            Some(value) => Some(value.as_str().ok_or_else(|| {
                GoofError::new("invalid_request", "writeMode must be a string")
                    .with_path("writeMode")
            })?),
            None => None,
        };
        if let Some(raw) = raw {
            let Some(mode) = parse_obs_write_mode(raw) else {
                return Err(GoofError::new(
                    "invalid_request",
                    format!("unknown OBS write mode: {raw}"),
                )
                .with_path("writeMode"));
            };
            if let Some(instance) = &instance {
                let _ = self
                    .core
                    .storage()
                    .set_setting(&Self::mode_key(instance), obs_mode_label(mode));
            } else {
                self.config
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .write_mode = mode;
                let _ = self
                    .core
                    .storage()
                    .set_setting("integration.obs.write_mode", obs_mode_label(mode));
            }
        }
        Ok(self.mode_for(instance.as_deref()))
    }

    pub(crate) fn set_write_mode(&self, params: &Value) -> GoofResult<Value> {
        self.apply_write_mode(params)?;
        self.status(params)
    }

    fn store_obs_target(&self, url: &str, password: Option<&str>) -> GoofResult<()> {
        let _ = self.core.storage().set_setting("integration.obs.url", url);
        if let Some(password) = password {
            self.core
                .secrets()
                .set(&Self::password_key(), password)
                .map_err(|error| GoofError::new("secret_store", error.to_string()))?;
        } else {
            let _ = self.core.secrets().delete(&Self::password_key());
        }
        let mut guard = self
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.url = url.to_string();
        guard.password_set = password.is_some();
        Ok(())
    }

    fn obs_reachable(&self, port: u16, running: bool) -> bool {
        if matches!(self.backend(), ObsBackend::Fake(_)) {
            return running;
        }
        crate::integrations::obs_local::reachable(port)
    }

    pub(crate) fn detect(&self) -> GoofResult<Value> {
        let discovery = crate::integrations::obs_local::discover();
        let mut connected = false;
        let mut state = crate::integrations::obs::ObsState::default();
        let mut error: Option<String> = discovery.config_error.clone();
        if discovery.config_enabled {
            let url = format!("ws://127.0.0.1:{}", discovery.server_port);
            let password = if discovery.auth_required {
                discovery.password.clone()
            } else {
                None
            };
            if discovery.auth_required && password.is_none() {
                error = Some(
                    "OBS WebSocket authentication is on but its password is missing".to_string(),
                );
            } else if let Err(failure) = self.store_obs_target(&url, password.as_deref()) {
                error = Some(failure.message.to_string());
            } else if self.obs_reachable(discovery.server_port, discovery.running) {
                match self.connect(&json!({ "url": url, "password": password })) {
                    Ok(value) => {
                        connected = value
                            .get("connected")
                            .and_then(Value::as_bool)
                            .unwrap_or(true);
                        if let Some(raw) = value.get("state") {
                            state = serde_json::from_value(raw.clone()).unwrap_or_default();
                        }
                    }
                    Err(failure) => error = Some(failure.message.to_string()),
                }
            }
        }
        if !discovery.config_enabled
            && let ObsBackend::Live(client) = self.backend()
        {
            client.disconnect();
        }
        let config = self.config();
        let streaming = if connected {
            state.streaming
        } else {
            discovery.streaming
        };
        let recording = if connected {
            state.recording
        } else {
            discovery.recording
        };
        Ok(json!({
            "configPath": discovery.config_path.to_string_lossy(),
            "configFound": discovery.config_found,
            "configEnabled": discovery.config_enabled,
            "configError": discovery.config_error,
            "port": discovery.server_port,
            "authRequired": discovery.auth_required,
            "running": discovery.running,
            "outputsKnown": discovery.outputs_known,
            "streaming": streaming,
            "recording": recording,
            "replayBuffer": discovery.replay_buffer,
            "virtualCamera": discovery.virtual_camera,
            "connected": connected,
            "online": connected,
            "url": config.url,
            "passwordSet": config.password_set,
            "state": state,
            "error": error,
        }))
    }

    pub(crate) fn enable_obs(&self) -> GoofResult<Value> {
        let discovery = crate::integrations::obs_local::discover();
        if discovery.running {
            return Err(GoofError::new(
                "obs_running",
                "OBS is running; restart it or enable the WebSocket server in OBS",
            ));
        }
        let enabled = crate::integrations::obs_local::enable()
            .map_err(|message| GoofError::new("obs_config", message))?;
        let url = format!("ws://127.0.0.1:{}", enabled.server_port);
        let password = if enabled.auth_required {
            enabled.password.as_deref()
        } else {
            None
        };
        self.store_obs_target(&url, password)?;
        let (launched, launch_error) =
            match crate::integrations::obs_local::launch(self.core.mode().test_mode) {
                Ok(()) => (true, None),
                Err(message) => (false, Some(message)),
            };
        let mut value = self.detect()?;
        if let Some(object) = value.as_object_mut() {
            object.insert("launched".to_string(), Value::Bool(launched));
            object.insert(
                "launchError".to_string(),
                launch_error.map(Value::String).unwrap_or(Value::Null),
            );
        }
        Ok(value)
    }

    pub(crate) fn launch_obs(&self) -> GoofResult<Value> {
        let discovery = crate::integrations::obs_local::discover();
        let launched = if discovery.running {
            false
        } else {
            crate::integrations::obs_local::launch(self.core.mode().test_mode)
                .map_err(|message| GoofError::new("obs_launch", message))?;
            true
        };
        let mut value = self.detect()?;
        if let Some(object) = value.as_object_mut() {
            object.insert("launched".to_string(), Value::Bool(launched));
        }
        Ok(value)
    }

    pub(crate) fn reset_obs(&self) -> GoofResult<Value> {
        let _ = self.core.secrets().delete(&Self::password_key());
        let _ = self.core.storage().set_setting("integration.obs.url", "");
        let _ = self
            .core
            .storage()
            .set_setting("integration.obs.write_mode", "");
        if let Ok(settings) = self.core.storage().settings() {
            for (key, _) in settings {
                if key.starts_with("integration.obs.write_mode.") {
                    let _ = self.core.storage().set_setting(&key, "");
                }
            }
        }
        let config = ObsConfig::default();
        match self.backend() {
            ObsBackend::Fake(_) => {
                let client = Arc::new(FakeObsClient::new(config.clone()));
                client.set_offline(true);
                *self
                    .backend
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = ObsBackend::Fake(client);
            }
            ObsBackend::Live(old) => {
                old.disconnect();
                let client = Arc::new(Self::live_client(&self.event_sink, config.clone(), None));
                *self
                    .backend
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = ObsBackend::Live(client);
            }
        }
        *self
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = config;
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
        self.stream_stop_pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clear();
        Ok(json!({ "reset": true }))
    }

    pub(crate) fn restart_obs(&self) -> GoofResult<Value> {
        let discovery = crate::integrations::obs_local::discover();
        if !discovery.running {
            return self.enable_obs();
        }
        if !discovery.outputs_known {
            return Err(GoofError::new(
                "obs_outputs_unknown",
                "Could not verify whether OBS is streaming or recording; enable the WebSocket server in OBS instead",
            ));
        }
        let active = discovery.active_outputs();
        if !active.is_empty() {
            return Err(GoofError::new(
                "obs_live",
                format!(
                    "OBS is {} right now; enable the WebSocket server in OBS instead of restarting it",
                    active.join(", ")
                ),
            ));
        }
        let (enabled, launched, note) = if self.core.mode().test_mode {
            let enabled = crate::integrations::obs_local::enable()
                .map_err(|message| GoofError::new("obs_config", message))?;
            (enabled, true, None)
        } else {
            let outcome = crate::integrations::obs_local::restart_and_enable()
                .map_err(|message| GoofError::new("obs_restart", message))?;
            (outcome.enabled, outcome.launched, outcome.note)
        };
        let url = format!("ws://127.0.0.1:{}", enabled.server_port);
        let password = if enabled.auth_required {
            enabled.password.as_deref()
        } else {
            None
        };
        self.store_obs_target(&url, password)?;
        let mut value = self.detect()?;
        if let Some(object) = value.as_object_mut() {
            object.insert("restarted".to_string(), Value::Bool(true));
            object.insert("launched".to_string(), Value::Bool(launched));
            object.insert(
                "note".to_string(),
                note.map(Value::String).unwrap_or(Value::Null),
            );
        }
        Ok(value)
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn local_obs_offline(&self) -> bool {
        matches!(self.backend(), ObsBackend::Live(client) if !client.is_online() && is_loopback_url(&client.config().url))
    }

    fn backend_online(&self) -> bool {
        match self.backend() {
            ObsBackend::Fake(client) => client
                .state()
                .map(|state| !state.scenes.is_empty())
                .unwrap_or(false),
            ObsBackend::Live(client) => client.is_online(),
        }
    }

    fn backend_state(&self) -> GoofResult<crate::integrations::obs::ObsState> {
        let state = match self.backend() {
            ObsBackend::Fake(client) => client.state(),
            ObsBackend::Live(client) => client.state(),
        }
        .map_err(obs_error)?;
        Ok(state)
    }

    fn journal_records(&self, instance: Option<&str>) -> Vec<ObsRevertRecord> {
        let result = match instance {
            Some(instance) => self.core.storage().obs_reverts(instance),
            None => self.core.storage().all_obs_reverts(),
        };
        result.unwrap_or_default()
    }

    fn journal_json(&self, instance: Option<&str>) -> Vec<Value> {
        self.journal_records(instance)
            .iter()
            .map(obs_record_json)
            .collect()
    }

    fn pending_json(&self, instance: Option<&str>) -> Vec<Value> {
        let mut rows: Vec<Value> = {
            let guard = self
                .pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard
                .iter()
                .filter(|pending| instance.is_none_or(|id| pending.instance_id == id))
                .map(|pending| {
                    json!({
                        "id": pending.id,
                        "instanceId": pending.instance_id,
                        "operation": pending.entry.operation,
                        "target": pending.entry.target,
                        "before": pending.entry.before,
                        "after": pending.entry.after,
                        "createdAt": pending.created_at,
                    })
                })
                .collect()
        };
        let guard = self
            .stream_stop_pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        rows.extend(
            guard
                .iter()
                .filter(|pending| instance.is_none_or(|id| pending.instance_id == id))
                .map(|pending| {
                    json!({
                        "id": pending.id,
                        "instanceId": pending.instance_id,
                        "operation": "stream.stop",
                        "target": "stream",
                        "before": "true",
                        "after": "false",
                        "createdAt": pending.created_at,
                    })
                }),
        );
        rows
    }

    fn record_write(&self, instance_id: &str, entry: &ObsWrite) {
        let record = ObsRevertRecord {
            id: format!("obs-{}", uuid::Uuid::new_v4()),
            instance_id: instance_id.to_string(),
            target: entry.target.clone(),
            operation: entry.operation.clone(),
            before_json: entry.before.clone(),
            after_json: Some(entry.after.clone()),
            reverted: false,
            created_at: now_ms(),
        };
        if let Err(error) = self.core.storage().insert_obs_revert(&record) {
            tracing::warn!(%error, "the OBS revert journal write failed");
        }
    }

    pub(crate) fn connect(&self, params: &Value) -> GoofResult<Value> {
        let instance = obs_instance_of(params);
        self.apply_write_mode(params)?;
        let url = params
            .get("url")
            .or_else(|| params.get("address"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let explicit_password = params
            .get("password")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        if let Some(url) = &url {
            self.config
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .url = url.clone();
            let _ = self.core.storage().set_setting("integration.obs.url", url);
        }
        if let Some(password) = &explicit_password {
            self.core
                .secrets()
                .set(&Self::password_key(), password)
                .map_err(|error| GoofError::new("secret_store", error.to_string()))?;
        }
        let password = explicit_password.or_else(|| {
            self.core
                .secrets()
                .get(&Self::password_key())
                .ok()
                .flatten()
        });
        let write_mode = self.mode_for(instance.as_deref());
        if instance.is_none() {
            let _ = self
                .core
                .storage()
                .set_setting("integration.obs.write_mode", obs_mode_label(write_mode));
        }
        let mut config = self.config();
        config.password_set = password.is_some();
        config.write_mode = write_mode;
        {
            let mut guard = self
                .config
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.password_set = password.is_some();
            guard.write_mode = write_mode;
        }
        match self.backend() {
            ObsBackend::Fake(client) => {
                if let Some(offline) = params.get("offline").and_then(Value::as_bool) {
                    client.set_offline(offline);
                }
                let state = client.connect().map_err(obs_error)?;
                Ok(json!({
                    "connected": true,
                    "online": true,
                    "url": config.url,
                    "state": state,
                    "writeMode": write_mode,
                    "journal": self.journal_json(instance.as_deref()),
                    "pending": self.pending_json(instance.as_deref()),
                }))
            }
            ObsBackend::Live(old) => {
                old.disconnect();
                let client = Arc::new(Self::live_client(
                    &self.event_sink,
                    config.clone(),
                    password,
                ));
                let connected = client.connect();
                *self
                    .backend
                    .write()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) = ObsBackend::Live(client);
                let state = connected.map_err(obs_error)?;
                Ok(json!({
                    "connected": true,
                    "online": true,
                    "url": config.url,
                    "state": state,
                    "writeMode": write_mode,
                    "journal": self.journal_json(instance.as_deref()),
                    "pending": self.pending_json(instance.as_deref()),
                }))
            }
        }
    }

    pub(crate) fn read(&self, params: &Value) -> GoofResult<Value> {
        let request_name = params
            .get("request")
            .or_else(|| params.get("type"))
            .or_else(|| params.get("operation"))
            .and_then(Value::as_str);
        if let Some(name) = request_name {
            if let Some(request) = ObsRequest::from_wire(name) {
                if request.is_write() {
                    return Err(obs_error(ObsError::WriteNotAllowed));
                }
                let data = params.get("data").cloned().unwrap_or_else(|| json!({}));
                let value = match self.backend() {
                    ObsBackend::Live(client) => client.request(request, data).map_err(obs_error)?,
                    ObsBackend::Fake(client) => fake_obs_request(&client, request, &data)?,
                };
                return Ok(json!({ "request": request.wire_name(), "value": value }));
            }
            if name == "state" || name == "status" {
                return self.status(params);
            }
        }
        let state = self.backend_state()?;
        Ok(json!({ "state": state }))
    }

    fn apply_write_kind(&self, kind: &ObsWriteKind) -> Result<ObsResult, ObsError> {
        match kind {
            ObsWriteKind::SceneSwitch { scene } => match self.backend() {
                ObsBackend::Fake(client) => client.switch_scene(scene),
                ObsBackend::Live(client) => client.switch_scene(scene),
            },
            ObsWriteKind::InputMute { input, muted } => match self.backend() {
                ObsBackend::Fake(client) => client.set_input_muted(input, *muted),
                ObsBackend::Live(client) => client.set_input_muted(input, *muted),
            },
            ObsWriteKind::InputVolume { input, volume } => match self.backend() {
                ObsBackend::Fake(client) => client.set_input_volume(input, *volume),
                ObsBackend::Live(client) => client.set_input_volume(input, *volume),
            },
            ObsWriteKind::FilterEnabled {
                source,
                filter,
                enabled,
            } => match self.backend() {
                ObsBackend::Fake(client) => {
                    client.set_filter_enabled(&format!("{source}/{filter}"), *enabled)
                }
                ObsBackend::Live(client) => {
                    client.set_filter_enabled(&format!("{source}/{filter}"), *enabled)
                }
            },
            ObsWriteKind::SceneItemEnabled {
                scene,
                item_id,
                enabled,
            } => match self.backend() {
                ObsBackend::Fake(client) => {
                    client.set_scene_item_enabled(scene, *item_id, *enabled)
                }
                ObsBackend::Live(client) => {
                    client.set_scene_item_enabled(scene, *item_id, *enabled)
                }
            },
        }
    }

    fn parse_write_plan(
        &self,
        params: &Value,
        operation: &str,
        target: &str,
    ) -> GoofResult<(ObsWriteKind, ObsWrite)> {
        match operation {
            "scene.switch" | "switchScene" | "switch_scene" | "SetCurrentProgramScene" => {
                let scene = target.to_string();
                if scene.is_empty() {
                    return Err(
                        GoofError::new("invalid_request", "scene is required").with_path("target")
                    );
                }
                let before = self
                    .backend_state()
                    .ok()
                    .and_then(|state| state.current_scene)
                    .unwrap_or_default();
                let kind = ObsWriteKind::SceneSwitch {
                    scene: scene.clone(),
                };
                let entry = ObsWrite {
                    target: scene.clone(),
                    operation: "scene.switch".to_string(),
                    before,
                    after: scene,
                };
                Ok((kind, entry))
            }
            "input.mute" | "setInputMuted" | "set_input_muted" | "SetInputMute" => {
                if target.is_empty() {
                    return Err(
                        GoofError::new("invalid_request", "input is required").with_path("target")
                    );
                }
                let muted = obs_bool(params, &["muted", "value"]).unwrap_or(false);
                let before = match self.backend() {
                    ObsBackend::Fake(client) => client.read_input_muted(target),
                    ObsBackend::Live(client) => client.read_input_muted(target),
                }
                .unwrap_or(false);
                let kind = ObsWriteKind::InputMute {
                    input: target.to_string(),
                    muted,
                };
                let entry = ObsWrite {
                    target: target.to_string(),
                    operation: "input.mute".to_string(),
                    before: before.to_string(),
                    after: muted.to_string(),
                };
                Ok((kind, entry))
            }
            "input.volume" | "setInputVolume" | "set_input_volume" | "SetInputVolume" => {
                if target.is_empty() {
                    return Err(
                        GoofError::new("invalid_request", "input is required").with_path("target")
                    );
                }
                let volume = (obs_number(params, &["volume", "value"]).unwrap_or(1.0) as f32)
                    .clamp(0.0, 20.0);
                let before = match self.backend() {
                    ObsBackend::Fake(client) => client.read_input_volume(target),
                    ObsBackend::Live(client) => client.read_input_volume(target),
                }
                .unwrap_or(1.0);
                let kind = ObsWriteKind::InputVolume {
                    input: target.to_string(),
                    volume,
                };
                let entry = ObsWrite {
                    target: target.to_string(),
                    operation: "input.volume".to_string(),
                    before: format!("{before:.4}"),
                    after: format!("{volume:.4}"),
                };
                Ok((kind, entry))
            }
            "filter.enabled"
            | "setFilterEnabled"
            | "set_filter_enabled"
            | "SetSourceFilterEnabled" => {
                if target.is_empty() {
                    return Err(
                        GoofError::new("invalid_request", "filter is required").with_path("target")
                    );
                }
                let enabled = obs_bool(params, &["enabled", "value"]).unwrap_or(false);
                let (source, filter) = match target.split_once('/') {
                    Some((source, filter)) => (source.to_string(), filter.to_string()),
                    None => {
                        let scene = self
                            .backend_state()
                            .ok()
                            .and_then(|state| state.current_scene)
                            .unwrap_or_default();
                        (scene, target.to_string())
                    }
                };
                let before = match self.backend() {
                    ObsBackend::Fake(client) => client.read_filter_enabled(&source, &filter),
                    ObsBackend::Live(client) => client.read_filter_enabled(&source, &filter),
                }
                .unwrap_or(false);
                let canonical = format!("{source}/{filter}");
                let kind = ObsWriteKind::FilterEnabled {
                    source,
                    filter,
                    enabled,
                };
                let entry = ObsWrite {
                    target: canonical,
                    operation: "filter.enabled".to_string(),
                    before: before.to_string(),
                    after: enabled.to_string(),
                };
                Ok((kind, entry))
            }
            "scene.item.enabled"
            | "setSceneItemEnabled"
            | "set_scene_item_enabled"
            | "SetSceneItemEnabled" => {
                let (scene, item_id) = if let Some((scene, item)) = target.split_once('#') {
                    let item_id: i64 = item.parse().map_err(|_| {
                        GoofError::new("invalid_request", "scene item id must be an integer")
                            .with_path("target")
                    })?;
                    (scene.to_string(), item_id)
                } else {
                    let scene = params
                        .get("scene")
                        .or_else(|| params.get("sceneName"))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| target.to_string());
                    let item_id = obs_number(
                        params,
                        &["itemId", "sceneItemId", "item_id", "scene_item_id"],
                    )
                    .ok_or_else(|| {
                        GoofError::new("invalid_request", "itemId is required").with_path("itemId")
                    })? as i64;
                    (scene, item_id)
                };
                if scene.is_empty() {
                    return Err(
                        GoofError::new("invalid_request", "scene is required").with_path("scene")
                    );
                }
                let enabled = obs_bool(params, &["enabled", "value"]).unwrap_or(false);
                let before = match self.backend() {
                    ObsBackend::Fake(client) => client.read_scene_item_enabled(&scene, item_id),
                    ObsBackend::Live(client) => client.read_scene_item_enabled(&scene, item_id),
                }
                .unwrap_or(false);
                let kind = ObsWriteKind::SceneItemEnabled {
                    scene: scene.clone(),
                    item_id,
                    enabled,
                };
                let entry = ObsWrite {
                    target: format!("{scene}#{item_id}"),
                    operation: "scene.item.enabled".to_string(),
                    before: before.to_string(),
                    after: enabled.to_string(),
                };
                Ok((kind, entry))
            }
            other => Err(GoofError::new(
                "invalid_request",
                format!("unknown OBS operation: {other}"),
            )
            .with_path("operation")),
        }
    }

    pub(crate) fn write(&self, params: &Value) -> GoofResult<Value> {
        let instance = obs_instance_of(params).unwrap_or_else(|| "host".to_string());
        let mode = self.mode_for(Some(&instance));
        let operation = params
            .get("operation")
            .or_else(|| params.get("op"))
            .or_else(|| params.get("type"))
            .and_then(Value::as_str)
            .unwrap_or_default();
        let target = params
            .get("target")
            .or_else(|| params.get("scene"))
            .or_else(|| params.get("input"))
            .or_else(|| params.get("filter"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let (kind, entry) = self.parse_write_plan(params, operation, &target)?;
        if mode == ObsWriteMode::ReadOnly {
            return Ok(json!({
                "result": ObsResult::Rejected {
                    reason: "the instance is read only".to_string(),
                },
                "journal": self.journal_json(None),
                "pending": self.pending_json(None),
                "writeMode": mode,
            }));
        }
        if !self.backend_online() {
            return Ok(json!({
                "result": ObsResult::Offline,
                "journal": self.journal_json(None),
                "pending": self.pending_json(None),
                "writeMode": mode,
            }));
        }
        if mode == ObsWriteMode::Confirm {
            let id = format!("obs-{}", uuid::Uuid::new_v4());
            self.pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .push(ObsPendingWrite {
                    id: id.clone(),
                    instance_id: instance,
                    entry,
                    kind,
                    created_at: now_ms(),
                });
            return Ok(json!({
                "result": ObsResult::Pending { id: id.clone() },
                "pendingId": id,
                "journal": self.journal_json(None),
                "pending": self.pending_json(None),
                "writeMode": mode,
            }));
        }
        let result = self.apply_write_kind(&kind).map_err(obs_error)?;
        if result == ObsResult::Applied {
            self.record_write(&instance, &entry);
        }
        Ok(json!({
            "result": result,
            "journal": self.journal_json(None),
            "pending": self.pending_json(None),
            "writeMode": mode,
        }))
    }

    pub(crate) fn stream_stop(
        &self,
        instance_id: &str,
        arm: Arc<StreamStopArm>,
    ) -> GoofResult<Value> {
        let mode = self.mode_for(Some(instance_id));
        if mode == ObsWriteMode::ReadOnly {
            return Ok(json!({
                "ok": false,
                "result": ObsResult::Rejected {
                    reason: "the instance is read only".to_string(),
                },
                "writeMode": mode,
            }));
        }
        if mode == ObsWriteMode::Confirm {
            let Some(generation) = arm.armed_generation() else {
                return Ok(json!({
                    "ok": false,
                    "result": ObsResult::Rejected {
                        reason: "the stream stop is not armed".to_string(),
                    },
                    "writeMode": mode,
                }));
            };
            let id = {
                let mut pending = self
                    .stream_stop_pending
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                pending.retain(|item| item.arm.armed_generation() == Some(item.generation));
                if let Some(item) = pending
                    .iter()
                    .find(|item| Arc::ptr_eq(&item.arm, &arm) && item.generation == generation)
                {
                    item.id.clone()
                } else {
                    let id = format!("obs-{}", uuid::Uuid::new_v4());
                    pending.push(ObsPendingStreamStop {
                        id: id.clone(),
                        instance_id: instance_id.to_string(),
                        arm,
                        generation,
                        created_at: now_ms(),
                    });
                    id
                }
            };
            return Ok(json!({
                "ok": false,
                "result": ObsResult::Pending { id: id.clone() },
                "pendingId": id,
                "pending": self.pending_json(Some(instance_id)),
                "writeMode": mode,
            }));
        }
        if !arm.consume() {
            return Ok(json!({
                "ok": false,
                "result": ObsResult::Rejected {
                    reason: "the stream stop is not armed".to_string(),
                },
                "writeMode": mode,
            }));
        }
        self.dispatch_stream_stop(instance_id)
    }

    fn dispatch_stream_stop(&self, instance_id: &str) -> GoofResult<Value> {
        let mode = self.mode_for(Some(instance_id));
        if mode == ObsWriteMode::ReadOnly {
            return Ok(json!({
                "ok": false,
                "result": ObsResult::Rejected {
                    reason: "the instance is read only".to_string(),
                },
                "writeMode": mode,
            }));
        }
        let result = match self.backend() {
            ObsBackend::Fake(client) => client.stop_stream(),
            ObsBackend::Live(client) => client.stop_stream(),
        }
        .map_err(obs_error)?;
        Ok(json!({
            "ok": result == ObsResult::Applied,
            "result": result,
            "writeMode": mode,
        }))
    }

    pub(crate) fn confirm(&self, params: &Value) -> GoofResult<Value> {
        let id = params
            .get("id")
            .or_else(|| params.get("pendingId"))
            .and_then(Value::as_str)
            .ok_or_else(|| GoofError::new("invalid_request", "id is required").with_path("id"))?
            .to_string();
        let allow = params
            .get("allow")
            .or_else(|| params.get("approved"))
            .or_else(|| params.get("confirmed"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let pending = {
            let mut guard = self
                .pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard
                .iter()
                .position(|item| item.id == id)
                .map(|index| guard.remove(index))
        };
        if let Some(pending) = pending {
            let mode = self.mode_for(Some(&pending.instance_id));
            if !allow {
                return Ok(json!({
                    "id": id,
                    "confirmed": true,
                    "denied": true,
                    "result": ObsResult::Rejected {
                        reason: "the write was denied".to_string(),
                    },
                    "journal": self.journal_json(None),
                    "pending": self.pending_json(None),
                    "writeMode": mode,
                }));
            }
            if mode == ObsWriteMode::ReadOnly {
                return Ok(json!({
                    "id": id,
                    "confirmed": true,
                    "result": ObsResult::Rejected {
                        reason: "the instance is read only".to_string(),
                    },
                    "journal": self.journal_json(None),
                    "pending": self.pending_json(None),
                    "writeMode": mode,
                }));
            }
            let result = self.apply_write_kind(&pending.kind).map_err(obs_error)?;
            if result == ObsResult::Applied {
                self.record_write(&pending.instance_id, &pending.entry);
            }
            return Ok(json!({
                "id": id,
                "confirmed": true,
                "entry": {
                    "target": pending.entry.target,
                    "operation": pending.entry.operation,
                    "before": pending.entry.before,
                    "after": pending.entry.after,
                },
                "result": result,
                "journal": self.journal_json(None),
                "pending": self.pending_json(None),
                "writeMode": mode,
            }));
        }
        let pending = {
            let mut guard = self
                .stream_stop_pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let Some(index) = guard.iter().position(|item| item.id == id) else {
                return Err(
                    GoofError::new("not_found", "the pending OBS write is missing").with_path("id"),
                );
            };
            guard.remove(index)
        };
        let mode = self.mode_for(Some(&pending.instance_id));
        if !allow {
            return Ok(json!({
                "id": id,
                "confirmed": true,
                "denied": true,
                "result": ObsResult::Rejected {
                    reason: "the write was denied".to_string(),
                },
                "pending": self.pending_json(None),
                "writeMode": mode,
            }));
        }
        if mode == ObsWriteMode::ReadOnly {
            return Ok(json!({
                "id": id,
                "confirmed": true,
                "result": ObsResult::Rejected {
                    reason: "the instance is read only".to_string(),
                },
                "pending": self.pending_json(None),
                "writeMode": mode,
            }));
        }
        if !pending.arm.consume_generation(pending.generation) {
            return Ok(json!({
                "id": id,
                "confirmed": true,
                "stale": true,
                "result": ObsResult::Rejected {
                    reason: "the stream stop arming is no longer valid".to_string(),
                },
                "pending": self.pending_json(None),
                "writeMode": mode,
            }));
        }
        let mut response = self.dispatch_stream_stop(&pending.instance_id)?;
        if let Some(object) = response.as_object_mut() {
            object.insert("id".to_string(), json!(id));
            object.insert("confirmed".to_string(), Value::Bool(true));
            object.insert("pending".to_string(), json!(self.pending_json(None)));
        }
        Ok(response)
    }

    fn revert(&self, params: &Value) -> GoofResult<Value> {
        let instance = obs_instance_of(params);
        let index = params
            .get("index")
            .and_then(Value::as_u64)
            .map(|n| n as usize);
        let records = self.journal_records(instance.as_deref());
        let position = match index {
            Some(index) => {
                if records.get(index).is_none() {
                    return Err(
                        GoofError::new("not_found", "the OBS journal index is missing")
                            .with_path("index"),
                    );
                }
                index
            }
            None => {
                let Some(index) = records.iter().rposition(|record| !record.reverted) else {
                    return Err(GoofError::new(
                        "obs_nothing_to_revert",
                        "the OBS revert journal is empty",
                    ));
                };
                index
            }
        };
        let record = records[position].clone();
        let write = ObsWrite {
            target: record.target.clone(),
            operation: record.operation.clone(),
            before: record.before_json.clone(),
            after: record.after_json.clone().unwrap_or_default(),
        };
        let mode = self.mode_for(Some(&record.instance_id));
        if mode == ObsWriteMode::ReadOnly {
            return Ok(json!({
                "reverted": false,
                "index": position,
                "entry": obs_record_json(&record),
                "result": ObsResult::Rejected {
                    reason: "the instance is read only".to_string(),
                },
                "writeMode": ObsWriteMode::ReadOnly,
            }));
        }
        let result = match self.backend() {
            ObsBackend::Live(client) => client.revert_write(&write),
            ObsBackend::Fake(client) => client.revert_write(&write),
        }
        .map_err(obs_error)?;
        let reverted = result == ObsResult::Applied;
        if reverted {
            let _ = self.core.storage().mark_obs_reverted(&record.id);
            let inverse = ObsWrite {
                target: record.target.clone(),
                operation: record.operation.clone(),
                before: write.after.clone(),
                after: write.before.clone(),
            };
            self.record_write(&record.instance_id, &inverse);
        }
        Ok(json!({
            "reverted": reverted,
            "index": position,
            "entry": obs_record_json(&record),
            "result": result,
            "journal": self.journal_json(None),
            "pending": self.pending_json(None),
            "writeMode": mode,
        }))
    }

    pub(crate) fn pending(&self, params: &Value) -> Value {
        let instance = obs_instance_of(params);
        json!({ "pending": self.pending_json(instance.as_deref()) })
    }

    pub(crate) fn status(&self, params: &Value) -> GoofResult<Value> {
        let instance = obs_instance_of(params);
        let (online, state) = match self.backend() {
            ObsBackend::Fake(client) => (
                client
                    .state()
                    .map(|state| !state.scenes.is_empty())
                    .unwrap_or(false),
                client.state().unwrap_or_default(),
            ),
            ObsBackend::Live(client) => (client.is_online(), client.state().unwrap_or_default()),
        };
        let config = self.config();
        let mode = self.mode_for(instance.as_deref());
        Ok(json!({
            "online": online,
            "url": config.url,
            "writeMode": mode,
            "state": state,
            "journal": self.journal_json(None),
            "pending": self.pending_json(instance.as_deref()),
        }))
    }
}

fn fake_obs_request(
    client: &FakeObsClient,
    request: ObsRequest,
    data: &Value,
) -> GoofResult<Value> {
    let state = client.state().map_err(obs_error)?;
    let value = match request {
        ObsRequest::GetSceneList => json!({
            "currentProgramSceneName": state.current_scene,
            "scenes": state.scenes.iter().map(|name| json!({"sceneName": name})).collect::<Vec<_>>(),
        }),
        ObsRequest::GetCurrentProgramScene => json!({
            "currentProgramSceneName": state.current_scene,
            "sceneName": state.current_scene,
        }),
        ObsRequest::GetInputList => json!({
            "inputs": state.inputs.iter().map(|name| json!({"inputName": name})).collect::<Vec<_>>(),
        }),
        ObsRequest::GetInputMute => json!({
            "inputMuted": state.inputs.iter().map(|name| (name.clone(), client.input_muted(name))).collect::<BTreeMap<_, _>>(),
        }),
        ObsRequest::GetInputVolume => json!({
            "inputVolumeMul": state.inputs.iter().map(|name| (name.clone(), client.input_volume(name))).collect::<BTreeMap<_, _>>(),
        }),
        ObsRequest::GetStreamStatus => json!({ "outputActive": state.streaming }),
        ObsRequest::GetRecordStatus => json!({ "outputActive": state.recording }),
        ObsRequest::GetSceneItemEnabled => {
            let scene = data.get("sceneName").and_then(Value::as_str).unwrap_or("");
            let item_id = data.get("sceneItemId").and_then(Value::as_i64).unwrap_or(0);
            json!({ "sceneItemEnabled": client.item_enabled(scene, item_id) })
        }
        ObsRequest::GetSourceFilter => {
            let source = data.get("sourceName").and_then(Value::as_str).unwrap_or("");
            let filter = data.get("filterName").and_then(Value::as_str).unwrap_or("");
            let enabled = client.read_filter_enabled(source, filter).unwrap_or(false);
            json!({ "filterEnabled": enabled })
        }
        _ => serde_json::to_value(&state)?,
    };
    Ok(value)
}

fn parse_obs_write_mode(raw: &str) -> Option<ObsWriteMode> {
    let normalized: String = raw
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    match normalized.as_str() {
        "readonly" => Some(ObsWriteMode::ReadOnly),
        "confirm" | "confirmation" => Some(ObsWriteMode::Confirm),
        "live" => Some(ObsWriteMode::Live),
        _ => None,
    }
}

fn obs_error(error: ObsError) -> GoofError {
    let tag = match &error {
        ObsError::Offline => "obs_offline",
        ObsError::Rejected(_) => "obs_rejected",
        ObsError::WriteNotAllowed => "obs_write_not_allowed",
        ObsError::Transport(_) => "obs_transport",
    };
    GoofError::new(tag, error.to_string())
}

#[derive(Clone)]
enum TwitchBackend {
    Fake(Arc<FakeTwitchClient>),
    Live(Arc<TwitchService>),
}

fn all_event_kinds() -> Vec<TwitchEventKind> {
    vec![
        TwitchEventKind::ChatMessage,
        TwitchEventKind::Subscription,
        TwitchEventKind::Raid,
        TwitchEventKind::Cheer,
        TwitchEventKind::Redemption,
        TwitchEventKind::StreamOnline,
        TwitchEventKind::StreamOffline,
        TwitchEventKind::Follow,
        TwitchEventKind::Gift,
        TwitchEventKind::Poll,
        TwitchEventKind::Prediction,
    ]
}

enum PendingTwitchAuth {
    Loopback {
        identity: String,
        verifier: String,
        redirect_uri: String,
        authorization: LoopbackAuthorization,
    },
    Device {
        identity: String,
        device_code: String,
    },
}

/// The Twitch integration of one desktop process.
pub struct TwitchRuntime {
    core: AppCore,
    sink: Option<TwitchEventSink>,
    recent: Arc<Mutex<Vec<Value>>>,
    chat: Arc<Mutex<Vec<Value>>>,
    auth_pending: Mutex<Option<PendingTwitchAuth>>,
    backend: RwLock<TwitchBackend>,
}

fn push_chat_cache(chat: &Arc<Mutex<Vec<Value>>>, event: &TwitchEvent) {
    let TwitchEvent::ChatMessage {
        channel,
        user,
        text,
        badges,
        id,
        author_id,
        subscription_tier,
    } = event
    else {
        return;
    };
    let id = id
        .as_ref()
        .cloned()
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| format!("chat-{}", uuid::Uuid::new_v4()));
    let is_mod = badges
        .iter()
        .any(|badge| badge == "moderator" || badge == "broadcaster");
    let is_subscriber = badges
        .iter()
        .any(|badge| badge == "subscriber" || badge == "founder");
    let mut message = json!({
        "id": id,
        "author": user,
        "body": text,
        "channel": channel,
        "badges": badges,
        "isMod": is_mod,
        "isSubscriber": is_subscriber,
        "atMs": now_ms(),
    });
    if let Some(author_id) = author_id.as_ref().filter(|id| !id.is_empty())
        && let Some(object) = message.as_object_mut()
    {
        object.insert("authorId".to_string(), json!(author_id));
    }
    if let Some(tier) = (*subscription_tier).filter(|tier| (1..=3).contains(tier))
        && let Some(object) = message.as_object_mut()
    {
        object.insert("subscriptionTier".to_string(), json!(tier));
    }
    let mut guard = chat.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.push(message);
    if guard.len() > 200 {
        let excess = guard.len() - 200;
        guard.drain(0..excess);
    }
}

fn wrap_twitch_sink(
    inner: Option<TwitchEventSink>,
    chat: Arc<Mutex<Vec<Value>>>,
) -> Option<TwitchEventSink> {
    Some(Arc::new(move |event| {
        if matches!(&event, TwitchEvent::ChatMessage { .. }) {
            push_chat_cache(&chat, &event);
        }
        if let Some(inner) = &inner {
            inner(event);
        }
    }))
}

impl std::fmt::Debug for TwitchRuntime {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TwitchRuntime").finish()
    }
}

impl TwitchRuntime {
    fn configured_client_id(_core: &AppCore) -> String {
        if crate::integrations::server::beta_url().is_some() {
            return DEFAULT_TWITCH_CLIENT_ID.into();
        }
        std::env::var(TWITCH_CLIENT_ID_ENV)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| DEFAULT_TWITCH_CLIENT_ID.to_string())
    }

    fn configured_identity(core: &AppCore) -> String {
        core.storage()
            .setting("integration.twitch.identity")
            .ok()
            .flatten()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "default".to_string())
    }

    fn new(
        core: &AppCore,
        sink: Option<TwitchEventSink>,
        recent: Arc<Mutex<Vec<Value>>>,
    ) -> GoofResult<Self> {
        let chat = Arc::new(Mutex::new(Vec::new()));
        let sink = wrap_twitch_sink(sink, chat.clone());
        if core.mode().test_mode {
            return Ok(Self {
                core: core.clone(),
                sink,
                recent,
                chat,
                auth_pending: Mutex::new(None),
                backend: RwLock::new(TwitchBackend::Fake(Arc::new(FakeTwitchClient::new("test")))),
            });
        }
        let client_id = Self::configured_client_id(core);
        let identity = Self::configured_identity(core);
        let service = build_twitch_service(core, sink.clone(), client_id, identity)?;
        if let Ok(Some(token)) = service.tokens().load()
            && let Err(error) = activate_twitch_service(&service, &token)
        {
            tracing::warn!(%error, "resuming the stored twitch connection failed");
        }
        Ok(Self {
            core: core.clone(),
            sink,
            recent,
            chat,
            auth_pending: Mutex::new(None),
            backend: RwLock::new(TwitchBackend::Live(service)),
        })
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn beta_access(&self) -> Result<String, TwitchError> {
        self.live_service()
            .ok_or(TwitchError::NotConnected)?
            .helix()
            .access_token()
    }

    fn beta_disconnect(&self) -> Result<bool, TwitchError> {
        self.disconnect();
        self.live_service()
            .ok_or(TwitchError::NotConnected)?
            .helix()
            .forget_token()
    }

    fn backend(&self) -> TwitchBackend {
        self.backend
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone()
    }

    fn live_service(&self) -> Option<Arc<TwitchService>> {
        match self.backend() {
            TwitchBackend::Fake(_) => None,
            TwitchBackend::Live(service) => Some(service),
        }
    }

    fn configure_live(&self, client_id: &str, identity: &str) -> GoofResult<Arc<TwitchService>> {
        if let TwitchBackend::Fake(_) = self.backend() {
            return Err(GoofError::new("invalid_request", "Twitch is in test mode"));
        }
        let client_id = if client_id.trim().is_empty() {
            Self::configured_client_id(&self.core)
        } else {
            client_id.trim().to_string()
        };
        let identity = if identity.trim().is_empty() {
            Self::configured_identity(&self.core)
        } else {
            identity.trim().to_string()
        };
        let service = build_twitch_service(&self.core, self.sink.clone(), client_id, identity)?;
        if let Some(previous) = self.live_service() {
            previous.disconnect();
        }
        self.chat.lock().unwrap_or_else(|e| e.into_inner()).clear();
        *self
            .backend
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) =
            TwitchBackend::Live(service.clone());
        Ok(service)
    }

    #[cfg_attr(not(feature = "rune-ui"), allow(dead_code))]
    pub(crate) fn activate_with_token(
        &self,
        client_id: &str,
        identity: &str,
        token: TwitchToken,
    ) -> GoofResult<Value> {
        let service = self.configure_live(client_id, identity)?;
        service.tokens().store(&token).map_err(twitch_error)?;
        if let Err(error) = subscribe_twitch_service(&service, &token) {
            service.disconnect();
            return Err(twitch_error(error));
        }
        Ok(self.status_json())
    }

    #[cfg_attr(not(feature = "rune-ui"), allow(dead_code))]
    pub(crate) fn disconnect(&self) -> Value {
        if let Some(service) = self.live_service() {
            service.disconnect();
        }
        self.chat.lock().unwrap_or_else(|e| e.into_inner()).clear();
        self.status_json()
    }

    pub(crate) fn chat_read(&self, args: &Value) -> Value {
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .unwrap_or(50)
            .clamp(1, 200) as usize;
        let cursor = args.get("cursor").and_then(Value::as_str);
        let guard = self
            .chat
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let start = match cursor {
            Some(cursor) => guard
                .iter()
                .position(|message| message.get("id").and_then(Value::as_str) == Some(cursor))
                .map(|index| index + 1)
                .unwrap_or_else(|| guard.len().saturating_sub(limit)),
            None => guard.len().saturating_sub(limit),
        };
        let messages: Vec<Value> = guard.iter().skip(start).take(limit).cloned().collect();
        let next = messages
            .last()
            .and_then(|message| message.get("id").and_then(Value::as_str))
            .map(str::to_string);
        json!({ "messages": messages, "cursor": next })
    }

    pub(crate) fn auth_begin(&self, params: &Value) -> GoofResult<Value> {
        if crate::integrations::server::beta_url().is_some() {
            return Err(GoofError::new(
                "invalid_request",
                "Connect Twitch in the beta window",
            ));
        }
        let service = self
            .live_service()
            .ok_or_else(|| GoofError::new("invalid_request", "Twitch OAuth is not available"))?;
        let flow = param_text(params, &["flow", "mode"])
            .unwrap_or_else(|| "loopback".to_string())
            .to_ascii_lowercase();
        let identity = param_text(params, &["identity"])
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| service.config().identity.clone());
        if flow == "device" {
            let authorization = service
                .oauth()
                .begin_device_code(&all_scopes())
                .map_err(twitch_error)?;
            *self
                .auth_pending
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                Some(PendingTwitchAuth::Device {
                    identity: identity.clone(),
                    device_code: authorization.device_code.clone(),
                });
            return Ok(json!({
                "flow": "device",
                "identity": identity,
                "deviceCode": authorization.device_code,
                "userCode": authorization.user_code,
                "verificationUri": authorization.verification_uri,
                "expiresIn": authorization.expires_in,
                "interval": authorization.interval,
            }));
        }
        let port = params.get("port").and_then(Value::as_u64).unwrap_or(0) as u16;
        let authorization = LoopbackAuthorization::begin(
            &service.config().client_id,
            &service.config().oauth_url(),
            &all_scopes(),
            port,
        )
        .map_err(twitch_error)?;
        let out = json!({
            "flow": "loopback",
            "identity": identity.clone(),
            "authorizeUrl": authorization.authorize_url,
            "redirectUri": authorization.redirect_uri,
            "state": authorization.state,
        });
        let verifier = authorization.verifier.clone();
        let redirect_uri = authorization.redirect_uri.clone();
        *self
            .auth_pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(PendingTwitchAuth::Loopback {
            identity,
            verifier,
            redirect_uri,
            authorization,
        });
        Ok(out)
    }

    pub(crate) fn auth_poll(&self, _params: &Value) -> GoofResult<Value> {
        let pending = self
            .auth_pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        let Some(pending) = pending else {
            return Err(GoofError::new(
                "not_found",
                "no Twitch authorization is pending",
            ));
        };
        match pending {
            PendingTwitchAuth::Device {
                identity,
                device_code,
            } => {
                let service = self.configure_live("", &identity)?;
                match service.oauth().poll_device_code(&device_code) {
                    Ok(token) => {
                        service.connect_with_token(token).map_err(twitch_error)?;
                        self.finish_twitch_auth(&service)?;
                        Ok(self.status_json())
                    }
                    Err(TwitchError::Pending) => {
                        *self
                            .auth_pending
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                            Some(PendingTwitchAuth::Device {
                                identity,
                                device_code,
                            });
                        Ok(json!({ "status": "pending" }))
                    }
                    Err(error) => Err(twitch_error(error)),
                }
            }
            PendingTwitchAuth::Loopback {
                identity,
                verifier,
                redirect_uri,
                authorization,
            } => match authorization.try_code() {
                None => {
                    *self
                        .auth_pending
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                        Some(PendingTwitchAuth::Loopback {
                            identity,
                            verifier,
                            redirect_uri,
                            authorization,
                        });
                    Ok(json!({ "status": "pending" }))
                }
                Some(Ok(code)) => {
                    let service = self.configure_live("", &identity)?;
                    service
                        .connect_with_code(&code, &verifier, &redirect_uri)
                        .map_err(twitch_error)?;
                    self.finish_twitch_auth(&service)?;
                    Ok(self.status_json())
                }
                Some(Err(error)) => Err(twitch_error(error)),
            },
        }
    }

    fn finish_twitch_auth(&self, service: &Arc<TwitchService>) -> GoofResult<()> {
        if let Ok(Some(token)) = service.tokens().load() {
            subscribe_twitch_service(service, &token).map_err(twitch_error)?;
        }
        Ok(())
    }

    pub(crate) fn recent_events(&self, kind: Option<&str>) -> Value {
        let guard = self
            .recent
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let filter = kind.map(|value| value.to_ascii_lowercase());
        let events: Vec<Value> = guard
            .iter()
            .filter(|event| match &filter {
                None => true,
                Some(filter) => event
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(|kind| kind.eq_ignore_ascii_case(filter))
                    .unwrap_or(false),
            })
            .cloned()
            .collect();
        Value::Array(events)
    }

    pub(crate) fn live_effect(&self, binding: &str, args: &Value) -> GoofResult<Value> {
        let Some(service) = self.live_service() else {
            return Ok(Value::Null);
        };
        let helix = service.helix();
        match binding {
            "twitch.events.read" => {
                let kind = args
                    .get("kind")
                    .and_then(Value::as_str)
                    .or_else(|| args.as_str());
                Ok(self.recent_events(kind))
            }
            "twitch.chat.send" | "chat.send" => {
                let text = param_text(args, &["body", "text", "message"]).unwrap_or_default();
                if text.trim().is_empty() {
                    return Err(GoofError::new("invalid_request", "body is required"));
                }
                let channel = param_text(args, &["channel", "channelLogin"])
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(|| service.config().identity.clone());
                service.send_chat(&channel, &text).map_err(twitch_error)?;
                Ok(json!({ "sent": true }))
            }
            "twitch.chat.read" => Ok(self.chat_read(args)),
            "twitch.stream.read" => {
                let channel = param_text(args, &["channel"])
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(|| service.config().identity.clone());
                let stream = helix.stream(&channel).map_err(twitch_error)?;
                match stream {
                    Some(stream) => Ok(json!({
                        "online": true,
                        "title": stream.get("title").and_then(Value::as_str).unwrap_or_default(),
                        "viewers": stream.get("viewer_count").and_then(Value::as_i64).unwrap_or(0),
                        "startedAtMs": stream.get("started_at").and_then(Value::as_str),
                    })),
                    None => Ok(json!({ "online": false })),
                }
            }
            "twitch.poll.manage" => {
                let broadcaster = helix.user_id().map_err(twitch_error)?;
                let action = param_text(args, &["action", "operation", "op"])
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if action == "read" || action == "list" {
                    let body = helix.polls(&broadcaster).map_err(twitch_error)?;
                    return Ok(json!({
                        "polls": body.get("data").cloned().unwrap_or_else(|| json!([])),
                    }));
                }
                let poll_id = param_text(args, &["pollId", "poll_id", "id"]).unwrap_or_default();
                let ending = matches!(action.as_str(), "end" | "terminate" | "archive")
                    || (!poll_id.is_empty() && args.get("title").and_then(Value::as_str).is_none());
                if ending {
                    if poll_id.trim().is_empty() {
                        return Err(GoofError::new(
                            "invalid_request",
                            "pollId is required to end a poll",
                        )
                        .with_path("pollId"));
                    }
                    let raw_status = param_text(args, &["status"]).unwrap_or_else(|| {
                        if action == "archive" {
                            "archived".to_string()
                        } else {
                            "terminated".to_string()
                        }
                    });
                    let status = match raw_status.to_ascii_lowercase().as_str() {
                        "archived" | "archive" => "ARCHIVED",
                        "terminated" | "terminate" | "closed" | "end" => "TERMINATED",
                        other => {
                            return Err(GoofError::new(
                                "invalid_request",
                                format!("unknown poll end status: {other}"),
                            )
                            .with_path("status"));
                        }
                    };
                    helix
                        .end_poll(&broadcaster, &poll_id, status)
                        .map_err(twitch_error)?;
                    let state = if status == "ARCHIVED" {
                        "archived"
                    } else {
                        "closed"
                    };
                    return Ok(json!({ "id": poll_id, "state": state, "status": status }));
                }
                let title = param_text(args, &["title"]).unwrap_or_default();
                let options: Vec<String> = args
                    .get("options")
                    .or_else(|| args.get("choices"))
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let duration = args
                    .get("durationSeconds")
                    .or_else(|| args.get("duration"))
                    .and_then(Value::as_i64)
                    .unwrap_or(60)
                    .clamp(15, 1800);
                if title.trim().is_empty() || options.len() < 2 {
                    return Err(GoofError::new(
                        "invalid_request",
                        "a poll needs a title and at least two options",
                    ));
                }
                let body = helix
                    .create_poll(&broadcaster, &title, &options, duration)
                    .map_err(twitch_error)?;
                let id = body
                    .pointer("/data/0/id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                Ok(json!({ "id": id, "state": "open", "status": "ACTIVE" }))
            }
            "twitch.prediction.manage" => {
                let broadcaster = helix.user_id().map_err(twitch_error)?;
                let action = param_text(args, &["action", "operation", "op"])
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                if action == "read" || action == "list" {
                    let body = helix.predictions(&broadcaster).map_err(twitch_error)?;
                    return Ok(json!({
                        "predictions": body.get("data").cloned().unwrap_or_else(|| json!([])),
                    }));
                }
                let prediction_id =
                    param_text(args, &["predictionId", "prediction_id", "id"]).unwrap_or_default();
                let ending = matches!(
                    action.as_str(),
                    "end"
                        | "lock"
                        | "locked"
                        | "resolve"
                        | "resolved"
                        | "cancel"
                        | "canceled"
                        | "cancelled"
                ) || (!prediction_id.is_empty()
                    && args.get("question").and_then(Value::as_str).is_none()
                    && args.get("title").and_then(Value::as_str).is_none());
                if ending {
                    if prediction_id.trim().is_empty() {
                        return Err(GoofError::new(
                            "invalid_request",
                            "predictionId is required to end a prediction",
                        )
                        .with_path("predictionId"));
                    }
                    let raw_status = param_text(args, &["status"]).unwrap_or_default();
                    let status = match raw_status.to_ascii_lowercase().as_str() {
                        "locked" | "lock" => "LOCKED",
                        "canceled" | "cancelled" | "cancel" => "CANCELED",
                        "resolved" | "resolve" => "RESOLVED",
                        "" => match action.as_str() {
                            "lock" | "locked" => "LOCKED",
                            "cancel" | "canceled" | "cancelled" => "CANCELED",
                            _ => "RESOLVED",
                        },
                        other => {
                            return Err(GoofError::new(
                                "invalid_request",
                                format!("unknown prediction end status: {other}"),
                            )
                            .with_path("status"));
                        }
                    };
                    let winning = param_text(
                        args,
                        &[
                            "winningOutcomeId",
                            "winning_outcome_id",
                            "outcomeId",
                            "outcome_id",
                        ],
                    );
                    if status == "RESOLVED" && winning.as_deref().unwrap_or("").trim().is_empty() {
                        return Err(GoofError::new(
                            "invalid_request",
                            "winningOutcomeId is required to resolve a prediction",
                        )
                        .with_path("winningOutcomeId"));
                    }
                    helix
                        .end_prediction(&broadcaster, &prediction_id, status, winning.as_deref())
                        .map_err(twitch_error)?;
                    let state = if status == "LOCKED" {
                        "locked"
                    } else {
                        "closed"
                    };
                    return Ok(json!({
                        "id": prediction_id,
                        "state": state,
                        "status": status,
                        "winningOutcomeId": winning,
                    }));
                }
                let title = param_text(args, &["title", "question"]).unwrap_or_default();
                let outcomes: Vec<String> = args
                    .get("outcomes")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                if title.trim().is_empty() || outcomes.len() < 2 {
                    return Err(GoofError::new(
                        "invalid_request",
                        "a prediction needs a question and two outcomes",
                    ));
                }
                let window = args
                    .get("windowSeconds")
                    .or_else(|| args.get("predictionWindow"))
                    .and_then(Value::as_i64)
                    .unwrap_or(60)
                    .clamp(30, 1800);
                let body = helix
                    .create_prediction(&broadcaster, &title, &outcomes, window)
                    .map_err(twitch_error)?;
                let data = body.pointer("/data/0").cloned().unwrap_or(Value::Null);
                let id = data
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let outcomes: Vec<Value> = data
                    .get("outcomes")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .map(|item| {
                                json!({
                                    "id": item.get("id").cloned().unwrap_or(Value::Null),
                                    "title": item.get("title").cloned().unwrap_or(Value::Null),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                Ok(json!({ "id": id, "state": "open", "status": "ACTIVE", "outcomes": outcomes }))
            }
            "twitch.points.manage" => {
                let broadcaster = helix.user_id().map_err(twitch_error)?;
                let action = param_text(args, &["action", "operation", "op"])
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                let reward_id =
                    param_text(args, &["rewardId", "reward_id", "id"]).unwrap_or_default();
                let redemption_ids: Vec<String> = args
                    .get("redemptionIds")
                    .or_else(|| args.get("redemption_ids"))
                    .or_else(|| args.get("ids"))
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .or_else(|| {
                        param_text(
                            args,
                            &[
                                "redemptionId",
                                "redemption_id",
                                "redemption",
                                "redemptionIdOrId",
                            ],
                        )
                        .filter(|value| !value.is_empty())
                        .map(|value| vec![value])
                    })
                    .unwrap_or_default();
                let mut patch = args
                    .get("patch")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                for (keys, field) in [
                    (&["title", "rewardTitle"][..], "title"),
                    (&["prompt", "rewardPrompt"][..], "prompt"),
                ] {
                    if let Some(value) = param_text(args, keys) {
                        patch.insert(field.to_string(), json!(value));
                    }
                }
                if let Some(value) = args
                    .get("cost")
                    .or_else(|| args.get("rewardCost"))
                    .and_then(Value::as_i64)
                {
                    patch.insert("cost".to_string(), json!(value));
                }
                for (keys, field) in [
                    (&["isEnabled", "is_enabled", "enabled"][..], "is_enabled"),
                    (&["isPaused", "is_paused", "paused"][..], "is_paused"),
                    (
                        &["isUserInputRequired", "is_user_input_required"][..],
                        "is_user_input_required",
                    ),
                ] {
                    if let Some(value) = args
                        .get("patch")
                        .and_then(|patch| patch.get(field))
                        .and_then(Value::as_bool)
                        .or_else(|| {
                            keys.iter()
                                .find_map(|key| args.get(*key).and_then(Value::as_bool))
                        })
                    {
                        patch.insert(field.to_string(), json!(value));
                    }
                }
                if let Some(value) = param_text(args, &["backgroundColor", "background_color"]) {
                    patch.insert("background_color".to_string(), json!(value));
                }
                let resolve = matches!(
                    action.as_str(),
                    "fulfill"
                        | "fulfilled"
                        | "resolve"
                        | "resolve_redemptions"
                        | "cancel"
                        | "canceled"
                        | "cancelled"
                        | "cancel_redemption"
                ) || (!redemption_ids.is_empty()
                    && !matches!(action.as_str(), "rewards" | "redemptions" | "update_reward"));
                if resolve {
                    if reward_id.trim().is_empty() || redemption_ids.is_empty() {
                        return Err(GoofError::new(
                            "invalid_request",
                            "rewardId and redemptionIds are required to resolve redemptions",
                        ));
                    }
                    let fulfill = match param_text(args, &["status"])
                        .unwrap_or_default()
                        .to_ascii_lowercase()
                        .as_str()
                    {
                        "canceled" | "cancelled" | "cancel" => false,
                        "fulfilled" | "fulfill" => true,
                        _ => args
                            .get("fulfill")
                            .and_then(Value::as_bool)
                            .unwrap_or(!action.contains("cancel")),
                    };
                    helix
                        .resolve_redemptions(&broadcaster, &reward_id, &redemption_ids, fulfill)
                        .map_err(twitch_error)?;
                    return Ok(json!({
                        "resolved": redemption_ids.len(),
                        "fulfilled": fulfill,
                        "status": if fulfill { "FULFILLED" } else { "CANCELED" },
                    }));
                }
                let update = matches!(action.as_str(), "update" | "update_reward" | "patch_reward")
                    || (!patch.is_empty() && !matches!(action.as_str(), "rewards" | "redemptions"));
                if update {
                    if reward_id.trim().is_empty() || patch.is_empty() {
                        return Err(GoofError::new(
                            "invalid_request",
                            "rewardId and a reward patch are required to update a reward",
                        ));
                    }
                    let body = helix
                        .update_custom_reward(&broadcaster, &reward_id, Value::Object(patch))
                        .map_err(twitch_error)?;
                    return Ok(json!({
                        "reward": body.pointer("/data/0").cloned().unwrap_or(Value::Null),
                    }));
                }
                let read_redemptions = matches!(
                    action.as_str(),
                    "redemptions" | "read_redemptions" | "list_redemptions" | "redemptions.read"
                ) || (!reward_id.trim().is_empty()
                    && action.is_empty()
                    && patch.is_empty());
                if read_redemptions {
                    if reward_id.trim().is_empty() {
                        return Err(GoofError::new(
                            "invalid_request",
                            "rewardId is required to read redemptions",
                        )
                        .with_path("rewardId"));
                    }
                    let status = param_text(args, &["status"])
                        .unwrap_or_else(|| "UNFULFILLED".to_string())
                        .to_ascii_uppercase();
                    let body = helix
                        .redemptions(&broadcaster, &reward_id, &status)
                        .map_err(twitch_error)?;
                    return Ok(json!({
                        "redemptions": body.get("data").cloned().unwrap_or_else(|| json!([])),
                    }));
                }
                let body = helix.custom_rewards(&broadcaster).map_err(twitch_error)?;
                Ok(json!({
                    "rewards": body.get("data").cloned().unwrap_or_else(|| json!([])),
                }))
            }
            other => Err(GoofError::new(
                "integration_unavailable",
                format!("no live Twitch handler for {other}"),
            )),
        }
    }

    fn status_json(&self) -> Value {
        let status = match self.backend() {
            TwitchBackend::Fake(client) => client.status(),
            TwitchBackend::Live(client) => client.status(),
        };
        let connected = matches!(status, TwitchStatus::Connected { .. });
        json!({
            "connected": connected,
            "status": status,
            "scopes": twitch_scopes_json(),
        })
    }

    fn scopes(&self) -> Value {
        twitch_scopes_json()
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn reward_catalog(&self) -> GoofResult<Vec<(String, String, u64)>> {
        match self.backend() {
            TwitchBackend::Fake(_) => Ok(vec![
                (
                    "mock-barrage".to_string(),
                    "Tomato Barrage".to_string(),
                    250,
                ),
                ("mock-splat".to_string(), "Splat Pack".to_string(), 500),
            ]),
            TwitchBackend::Live(service) => {
                if !matches!(service.status(), TwitchStatus::Connected { .. }) {
                    return Err(twitch_error(TwitchError::NotConnected));
                }
                if !service
                    .has_scopes(&["channel:read:redemptions"])
                    .map_err(twitch_error)?
                    && !service
                        .has_scopes(&["channel:manage:redemptions"])
                        .map_err(twitch_error)?
                {
                    return Err(twitch_error(TwitchError::ScopeMissing(
                        "channel:read:redemptions".into(),
                    )));
                }
                let broadcaster = service.helix().user_id().map_err(twitch_error)?;
                let body = service
                    .helix()
                    .custom_rewards(&broadcaster)
                    .map_err(twitch_error)?;
                let rewards = body
                    .get("data")
                    .and_then(Value::as_array)
                    .map(|items| {
                        items
                            .iter()
                            .filter(|reward| {
                                reward.get("is_enabled").and_then(Value::as_bool) == Some(true)
                                    && reward.get("is_paused").and_then(Value::as_bool)
                                        != Some(true)
                            })
                            .filter_map(|reward| {
                                let id = reward.get("id").and_then(Value::as_str)?;
                                let title = reward.get("title").and_then(Value::as_str)?;
                                let cost = reward.get("cost").and_then(Value::as_u64)?;
                                (!id.trim().is_empty() && !title.trim().is_empty())
                                    .then(|| (id.to_string(), title.to_string(), cost))
                            })
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                Ok(rewards)
            }
        }
    }

    pub(crate) fn connect(&self, params: &Value) -> GoofResult<Value> {
        if crate::integrations::server::beta_url().is_some() {
            return Err(GoofError::new(
                "invalid_request",
                "Connect Twitch in the beta window",
            ));
        }
        match self.backend() {
            TwitchBackend::Fake(_) => Ok(self.status_json()),
            TwitchBackend::Live(service) => {
                let client_id = param_text(params, &["clientId", "client_id"]).unwrap_or_default();
                let identity = param_text(params, &["identity"]).unwrap_or_default();
                let service = if !client_id.trim().is_empty() || !identity.trim().is_empty() {
                    self.configure_live(&client_id, &identity)?
                } else {
                    service
                };
                if let Some(code) = params.get("code").and_then(Value::as_str) {
                    let verifier = params
                        .get("verifier")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let redirect = params
                        .get("redirectUri")
                        .and_then(Value::as_str)
                        .unwrap_or("http://127.0.0.1/oauth");
                    service
                        .connect_with_code(code, verifier, redirect)
                        .map_err(twitch_error)?;
                    if let Ok(Some(token)) = service.tokens().load()
                        && let Err(error) = subscribe_twitch_service(&service, &token)
                    {
                        service.disconnect();
                        return Err(twitch_error(error));
                    }
                } else if let Some(token) = params.get("token") {
                    let token: TwitchToken = if token.is_string() {
                        TwitchToken {
                            access_token: token.as_str().unwrap_or_default().to_string(),
                            refresh_token: params
                                .get("refreshToken")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_string(),
                            scopes: params
                                .get("scopes")
                                .and_then(Value::as_array)
                                .map(|items| {
                                    items
                                        .iter()
                                        .filter_map(Value::as_str)
                                        .map(str::to_string)
                                        .collect()
                                })
                                .unwrap_or_else(all_scopes),
                            expires_at: now_ms() + 3_600_000,
                        }
                    } else {
                        serde_json::from_value(token.clone())
                            .map_err(|error| GoofError::new("invalid_request", error.to_string()))?
                    };
                    service.tokens().store(&token).map_err(twitch_error)?;
                    if let Err(error) = subscribe_twitch_service(&service, &token) {
                        service.disconnect();
                        return Err(twitch_error(error));
                    }
                } else if let Ok(Some(token)) = service.tokens().load()
                    && let Err(error) = subscribe_twitch_service(&service, &token)
                {
                    service.disconnect();
                    return Err(twitch_error(error));
                }
                Ok(self.status_json())
            }
        }
    }

    pub(crate) fn status(&self) -> Value {
        self.status_json()
    }

    fn emit(&self, params: &Value) -> GoofResult<(String, TwitchEvent, Value)> {
        let raw_kind = params
            .get("kind")
            .or_else(|| params.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("follow");
        let kind = parse_twitch_kind(raw_kind)?;
        let mut event = match self.backend() {
            TwitchBackend::Fake(client) => client.emit(kind),
            TwitchBackend::Live(_) => {
                return Err(GoofError::new(
                    "invalid_request",
                    "twitch.emit is only available in test mode",
                ));
            }
        };
        let mut extra = serde_json::Map::new();
        let user = params
            .get("user")
            .or_else(|| params.get("userName"))
            .and_then(Value::as_str);
        if raw_twitch_kind_is_points(raw_kind) {
            let points = params
                .get("points")
                .or_else(|| params.get("amount"))
                .and_then(Value::as_i64)
                .unwrap_or(100);
            extra.insert("points".to_string(), json!(points.max(0)));
            if let Some(reward) = params
                .get("reward")
                .or_else(|| params.get("title"))
                .and_then(Value::as_str)
            {
                extra.insert("reward".to_string(), json!(reward));
            }
            if let Some(user) = user {
                extra.insert("user".to_string(), json!(user));
                extra.insert("userName".to_string(), json!(user));
            }
        }
        match &mut event {
            TwitchEvent::ChatMessage { user: name, .. }
            | TwitchEvent::Subscription { user: name, .. }
            | TwitchEvent::Cheer { user: name, .. }
            | TwitchEvent::Redemption { user: name, .. }
            | TwitchEvent::Follow { user: name, .. }
            | TwitchEvent::Gift { user: name, .. } => {
                if let Some(value) = user {
                    *name = value.to_string();
                }
            }
            TwitchEvent::Raid { from, .. } => {
                if let Some(value) = user {
                    *from = value.to_string();
                }
            }
            TwitchEvent::Poll { .. } | TwitchEvent::Prediction { .. } => {
                let mut data = serde_json::to_value(&event).unwrap_or_default();
                if let Some(fields) = params.as_object() {
                    for (key, value) in fields {
                        data[key] = value.clone();
                    }
                }
                event = crate::integrations::twitch::activity_event(
                    "goofs".into(),
                    kind == TwitchEventKind::Poll,
                    data["status"].as_str().unwrap_or("begin"),
                    &data,
                    params.get("id").and_then(Value::as_str),
                );
            }
            TwitchEvent::StreamOnline { .. } | TwitchEvent::StreamOffline { .. } => {}
        }
        if let TwitchEvent::Redemption {
            reward,
            reward_id,
            redemption_id,
            user_id,
            user_input,
            user,
            ..
        } = &mut event
        {
            *redemption_id = param_text(params, &["redemptionId", "id"])
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            *user_id = param_text(params, &["userId"])
                .unwrap_or_else(|| format!("sim:{}", user.to_lowercase()));
            *user_input = params
                .get("userInput")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into();
            if let Some(value) = params
                .get("reward")
                .or_else(|| params.get("title"))
                .and_then(Value::as_str)
            {
                *reward = value.to_string();
            }
            if let Some(value) = params.get("rewardId").and_then(Value::as_str) {
                *reward_id = value.to_string();
            }
        }
        if let TwitchEvent::ChatMessage { text, .. } = &mut event {
            if let Some(body) = params.get("text").and_then(Value::as_str) {
                *text = body.chars().take(500).collect();
            }
            push_chat_cache(&self.chat, &event);
        }
        Ok((format!("{kind:?}"), event, Value::Object(extra)))
    }
}

fn build_twitch_service(
    core: &AppCore,
    sink: Option<TwitchEventSink>,
    client_id: String,
    identity: String,
) -> GoofResult<Arc<TwitchService>> {
    let config = TwitchConfig {
        client_id,
        identity,
        scopes: all_scopes(),
        ..Default::default()
    };
    let service = TwitchService::new(config, core.secrets().clone(), sink).map_err(twitch_error)?;
    let loopback = [
        crate::integrations::twitch::TWITCH_OAUTH_URL_ENV,
        crate::integrations::twitch::TWITCH_HELIX_URL_ENV,
        crate::integrations::twitch::TWITCH_EVENTSUB_URL_ENV,
    ]
    .iter()
    .any(|key| {
        std::env::var(key)
            .map(|value| value.contains("127.0.0.1") || value.contains("localhost"))
            .unwrap_or(false)
    });
    let service = if loopback {
        service.allow_loopback(true).map_err(twitch_error)?
    } else {
        service
    };
    Ok(Arc::new(service))
}

fn subscribe_twitch_service(
    service: &TwitchService,
    token: &TwitchToken,
) -> Result<(), TwitchError> {
    let kinds: Vec<TwitchEventKind> = all_event_kinds()
        .into_iter()
        .filter(|kind| {
            kind.required_scopes()
                .iter()
                .all(|scope| token.scopes.iter().any(|have| have == scope))
        })
        .collect();
    if kinds.is_empty() {
        return Ok(());
    }
    service.subscribe(&kinds)
}

fn activate_twitch_service(
    service: &TwitchService,
    token: &TwitchToken,
) -> Result<(), TwitchError> {
    service.tokens().store(token)?;
    subscribe_twitch_service(service, token).inspect_err(|_| {
        service.disconnect();
    })
}

fn twitch_event_parts(event: &TwitchEvent) -> (String, Value, Value) {
    let kind = format!("{event:?}");
    let short = short_kind(kind.split_whitespace().next().unwrap_or(&kind));
    let mut payload = serde_json::to_value(event).unwrap_or(Value::Null);
    let at_ms = now_ms();
    let id = match event {
        TwitchEvent::ChatMessage { id: Some(id), .. }
        | TwitchEvent::Poll { id: Some(id), .. }
        | TwitchEvent::Prediction { id: Some(id), .. }
        | TwitchEvent::Redemption {
            redemption_id: id, ..
        } if !id.is_empty() => id.to_string(),
        _ => format!("twitch-{}", uuid::Uuid::new_v4()),
    };
    let user = match event {
        TwitchEvent::ChatMessage { user, .. }
        | TwitchEvent::Subscription { user, .. }
        | TwitchEvent::Cheer { user, .. }
        | TwitchEvent::Redemption { user, .. }
        | TwitchEvent::Follow { user, .. }
        | TwitchEvent::Gift { user, .. } => user.clone(),
        TwitchEvent::Raid { from, .. } => from.clone(),
        _ => String::new(),
    };
    let amount = match event {
        TwitchEvent::Cheer { bits, .. } => *bits,
        TwitchEvent::Gift { total, .. } => *total,
        TwitchEvent::Raid { viewers, .. } => *viewers,
        _ => 0i64,
    };
    if let Some(object) = payload.as_object_mut() {
        object.insert("userName".to_string(), json!(user));
        object.insert("amount".to_string(), json!(amount));
        object.insert("id".to_string(), json!(id));
        object.insert("atMs".to_string(), json!(at_ms));
    }
    let mut normalized = json!({
        "id": id,
        "kind": short,
        "userName": user,
        "amount": amount,
        "atMs": at_ms,
        "payload": payload,
    });
    if let Some(user_id) = payload.get("userId") {
        normalized["userId"] = user_id.clone();
    }
    (short, payload, normalized)
}

fn twitch_scopes_json() -> Value {
    let events = scopes_for_binding("twitch.events.read");
    json!({
        "chat": ["user:read:chat", "user:write:chat"],
        "viewers": [],
        "stream": [],
        "events": events,
        "polls": ["channel:read:polls", "channel:manage:polls"],
        "predictions": ["channel:read:predictions", "channel:manage:predictions"],
        "points": ["channel:read:redemptions", "channel:manage:redemptions"],
        "channelPoints": ["channel:read:redemptions", "channel:manage:redemptions"],
        "operations": {
            "chat.read": scopes_for_binding("twitch.chat.read"),
            "chat.send": scopes_for_binding("twitch.chat.send"),
            "viewers": [],
            "stream.read": scopes_for_binding("twitch.stream.read"),
            "events.read": events,
            "polls.read": ["channel:read:polls"],
            "polls.manage": scopes_for_binding("twitch.poll.manage"),
            "predictions.read": ["channel:read:predictions"],
            "predictions.manage": scopes_for_binding("twitch.prediction.manage"),
            "points.read": ["channel:read:redemptions"],
            "points.manage": scopes_for_binding("twitch.points.manage"),
        },
        "bindings": {
            "twitch.chat.send": scopes_for_binding("twitch.chat.send"),
            "twitch.chat.read": scopes_for_binding("twitch.chat.read"),
            "twitch.stream.read": scopes_for_binding("twitch.stream.read"),
            "twitch.events.read": scopes_for_binding("twitch.events.read"),
            "twitch.poll.manage": scopes_for_binding("twitch.poll.manage"),
            "twitch.prediction.manage": scopes_for_binding("twitch.prediction.manage"),
            "twitch.points.manage": scopes_for_binding("twitch.points.manage"),
        },
        "all": all_scopes(),
    })
}

fn twitch_error(error: TwitchError) -> GoofError {
    let tag = match &error {
        TwitchError::NotConnected => "twitch_not_connected",
        TwitchError::ScopeMissing(_) => "twitch_scope_missing",
        TwitchError::RateLimited => "twitch_rate_limited",
        TwitchError::Rejected(_) => "twitch_rejected",
        TwitchError::Pending => "twitch_pending",
        TwitchError::Invalid(_) => "twitch_invalid",
        TwitchError::Transport(_) => "twitch_transport",
    };
    GoofError::new(tag, error.to_string())
}

fn normalized_twitch_kind(raw: &str) -> String {
    raw.chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn raw_twitch_kind_is_points(raw: &str) -> bool {
    matches!(
        normalized_twitch_kind(raw).as_str(),
        "points" | "point" | "channelpoints" | "channelpoint" | "channelpointredemption" | "reward"
    )
}

fn parse_twitch_kind(raw: &str) -> GoofResult<TwitchEventKind> {
    let normalized = normalized_twitch_kind(raw);
    let kind = match normalized.as_str() {
        "chat" | "chatmessage" | "message" => TwitchEventKind::ChatMessage,
        "subscription" | "subscribe" | "sub" | "resubscription" => TwitchEventKind::Subscription,
        "raid" => TwitchEventKind::Raid,
        "cheer" | "bits" => TwitchEventKind::Cheer,
        "redemption"
        | "points"
        | "point"
        | "channelpoints"
        | "channelpoint"
        | "channelpointredemption"
        | "reward" => TwitchEventKind::Redemption,
        "streamonline" | "stream" | "online" => TwitchEventKind::StreamOnline,
        "streamoffline" | "offline" => TwitchEventKind::StreamOffline,
        "follow" => TwitchEventKind::Follow,
        "gift" | "giftsub" => TwitchEventKind::Gift,
        "poll" => TwitchEventKind::Poll,
        "prediction" => TwitchEventKind::Prediction,
        _ => {
            return Err(GoofError::new(
                "invalid_request",
                format!("unknown Twitch event kind: {raw}"),
            )
            .with_path("kind"));
        }
    };
    Ok(kind)
}

/// All services of the desktop core, instantiated before the UI or servers start.
pub struct DesktopServices {
    pub core: AppCore,
    pub goofs: GoofService,
    pub agent: AgentService,
    pub creation: crate::creation::CreationService,
    pub instances: InstanceManager,
    pub bus: OverlayBus,
    pub assets: Arc<RwLock<AssetCatalog>>,
    pub obs: Arc<ObsRuntime>,
    pub twitch: Arc<TwitchRuntime>,
    pub server: ServerClient,
    pub server_auth: Mutex<Option<crate::integrations::server::ServerAuthorization>>,
    pub usage: UsageLedger,
    pub pairing: Arc<Mutex<PairingRegistry>>,
}

/// Reads the optional local budgets stored by the settings screen.
pub fn usage_budget_from_storage(storage: &crate::storage::Storage) -> UsageBudget {
    let setting = |key: &str| {
        storage
            .setting(key)
            .ok()
            .flatten()
            .and_then(|raw| raw.trim().parse::<f64>().ok())
            .filter(|value| value.is_finite() && *value > 0.0)
    };
    UsageBudget {
        llm_units: setting("integration.llm.budget"),
        tts_units: setting("integration.tts.budget"),
        ..UsageBudget::default()
    }
}

impl DesktopServices {
    /// Builds the services for an initialized core.
    pub fn new(core: AppCore) -> GoofResult<Self> {
        let dist = crate::overlay::find_overlay_dist()
            .unwrap_or_else(|| core.paths().resources.join("overlay"));
        let assets = Arc::new(RwLock::new(AssetCatalog::load(&dist)));
        let bus = OverlayBus::default();
        let pairing = Arc::new(Mutex::new(PairingRegistry::default()));
        let sink: Arc<dyn UsageSink> =
            Arc::new(StorageUsageSink::new(Arc::new(core.storage().clone())));
        let usage = UsageLedger::new(
            Arc::new(PersistedUsageCounter::new(sink)),
            usage_budget_from_storage(core.storage()),
        );
        let test_mode = core.mode().test_mode;
        let hooks = Hooks {
            test_host: Some(Arc::new(RunnerTestHost)),
            panel_script_validator: None,
        };
        let goofs = GoofService::with_hooks(&core, hooks)?;
        let agent_model: Arc<dyn crate::agent::AgentModelBroker> = if test_mode {
            match crate::agent::ScriptedAgentModelBroker::from_env() {
                Some(scripted) => Arc::new(scripted),
                None => Arc::new(crate::agent::FakeModelBroker::new()),
            }
        } else {
            Arc::new(crate::model_broker::DesktopAgentModelBroker::new(
                core.clone(),
                usage.clone(),
            ))
        };
        let creation_model: Option<crate::creation::model::SharedCreationModel> = if test_mode {
            crate::creation::model::ScriptedCreationModelBroker::from_env()
                .map(|broker| Arc::new(broker) as crate::creation::model::SharedCreationModel)
        } else {
            Some(Arc::new(
                crate::creation::model::DesktopCreationModelBroker::new(
                    core.clone(),
                    usage.clone(),
                ),
            ))
        };
        let agent = AgentService::build(
            &core,
            agent_model.clone(),
            crate::agent::PermissionPolicy::standard(),
            Some(goofs.clone()),
        )
        .map_err(|error| GoofError::new(error.tag, error.message.to_string()))?;
        let creation = crate::creation::CreationService::new(
            core.clone(),
            goofs.clone(),
            creation_model,
            agent_model,
        )?;
        let instances =
            InstanceManager::new(core.clone(), goofs.clone(), bus.clone(), assets.clone());
        let obs = Arc::new(ObsRuntime::new(&core));
        let obs_instances = instances.clone();
        obs.set_event_sink(Arc::new(move |event| {
            let _ = obs_instances.deliver_obs_event(&event.event_type, event.data.clone());
        }));
        let recent = Arc::new(Mutex::new(Vec::<Value>::new()));
        let recent_sink = recent.clone();
        let instances_sink = instances.clone();
        let twitch_sink: TwitchEventSink = Arc::new(move |event| {
            let (short, payload, normalized) = twitch_event_parts(&event);
            let mut guard = recent_sink
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.push(normalized);
            if guard.len() > 128 {
                let excess = guard.len() - 128;
                guard.drain(0..excess);
            }
            drop(guard);
            let _ = instances_sink.deliver_twitch_event(&short, payload);
        });
        let twitch = Arc::new(TwitchRuntime::new(&core, Some(twitch_sink), recent)?);
        let server = ServerClient::new(
            core.storage().clone(),
            core.secrets().clone(),
            core.paths().resources.clone(),
        );
        if crate::integrations::server::beta_url().is_some() {
            server.reset_beta().map_err(server_error)?;
        }
        let llm_core = core.clone();
        let llm_usage = usage.clone();
        let llm: IntegrationCall =
            Arc::new(move |params| complete_llm_with(&llm_core, &llm_usage, params));
        let tts_core = core.clone();
        let tts_usage = usage.clone();
        let tts: IntegrationCall =
            Arc::new(move |params| speak_tts_with(&tts_core, &tts_usage, params));
        instances.attach_integrations(LiveIntegrations {
            obs: obs.clone(),
            twitch: twitch.clone(),
            llm,
            tts,
        });
        instances.recover_running();
        Ok(Self {
            core,
            goofs,
            agent,
            creation,
            instances,
            bus,
            assets,
            obs,
            twitch,
            server,
            server_auth: Mutex::new(None),
            usage,
            pairing,
        })
    }

    /// Reloads the local budgets after the settings screen stores a new value.
    pub fn reload_usage_budget(&self) {
        self.usage
            .set_budget(usage_budget_from_storage(self.core.storage()));
    }

    /// Reads vendor usage through the HTTP adapters, falling back to the local ledger.
    pub fn vendor_usage_report(&self, params: &Value) -> GoofResult<Value> {
        let vendor = param_text(params, &["vendor"])
            .unwrap_or_else(|| DEFAULT_LLM_VENDOR.to_string())
            .to_ascii_lowercase();
        let account = param_text(params, &["account", "byokAccount"])
            .unwrap_or_else(|| DEFAULT_BYOK_ACCOUNT.to_string());
        let hours = param_u64(params, &["hours", "windowHours", "window_hours"])
            .unwrap_or(24)
            .clamp(1, 24 * 31) as i64;
        let base_url = param_text(params, &["baseUrl", "base_url", "endpoint"]).unwrap_or_else(
            || match vendor.as_str() {
                "anthropic" => "https://api.anthropic.com".to_string(),
                "openrouter" => "https://openrouter.ai".to_string(),
                _ => "https://api.openai.com".to_string(),
            },
        );
        let credential = match param_text(params, &["credential", "credentialKind"]).as_deref() {
            Some(raw) if raw.eq_ignore_ascii_case("admin") => UsageCredential::AdminKey,
            _ => UsageCredential::LocalKey,
        };
        let secrets = self.core.secrets().clone();
        let client: Arc<dyn VendorUsageClient> = match vendor.as_str() {
            "openai" => Arc::new(
                HttpVendorUsageClient::openai(
                    account.clone(),
                    base_url.clone(),
                    credential,
                    secrets,
                )
                .map_err(|error| GoofError::new("not_configured", error.to_string()))?
                .allow_loopback(self.core.mode().test_mode),
            ),
            "anthropic" => Arc::new(
                HttpVendorUsageClient::anthropic(
                    account.clone(),
                    base_url.clone(),
                    credential,
                    secrets,
                )
                .map_err(|error| GoofError::new("not_configured", error.to_string()))?
                .allow_loopback(self.core.mode().test_mode),
            ),
            "openrouter" => Arc::new(
                HttpVendorUsageClient::openrouter(
                    account.clone(),
                    base_url.clone(),
                    credential,
                    secrets,
                )
                .map_err(|error| GoofError::new("not_configured", error.to_string()))?
                .allow_loopback(self.core.mode().test_mode),
            ),
            other => {
                return Err(GoofError::new(
                    "invalid_request",
                    format!("unknown usage vendor: {other}"),
                )
                .with_path("vendor"));
            }
        };
        let local: Arc<dyn UsageSink> =
            Arc::new(StorageUsageSink::new(Arc::new(self.core.storage().clone())));
        let reader = VendorUsageReader::new(client, local);
        let report = reader.report(&vendor, &account, UsageWindow::last_hours(hours));
        Ok(json!({
            "report": report,
            "totalUnits": report.total_units(),
            "hours": hours,
        }))
    }

    /// Starts the server PKCE authorization and stores the pending callback.
    pub fn server_auth_begin(&self) -> GoofResult<Value> {
        let authorization = self.server.begin_authorization().map_err(server_error)?;
        let authorize_url = authorization.authorize_url.clone();
        let redirect_uri = authorization.redirect_uri.clone();
        *self
            .server_auth
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(authorization);
        Ok(json!({
            "pending": true,
            "authorizeUrl": authorize_url,
            "redirectUri": redirect_uri,
            "account": self.server.status(),
        }))
    }

    /// Polls the pending server authorization once and finishes the token exchange.
    pub fn server_auth_poll(&self) -> GoofResult<Value> {
        let mut guard = self
            .server_auth
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(authorization) = guard.as_ref() else {
            return Ok(json!({ "pending": false, "account": self.server.status() }));
        };
        let Some(result) = authorization.try_code() else {
            return Ok(json!({
                "pending": true,
                "authorizeUrl": authorization.authorize_url,
                "redirectUri": authorization.redirect_uri,
                "account": self.server.status(),
            }));
        };
        let Some(authorization) = guard.take() else {
            return Ok(json!({ "pending": false, "account": self.server.status() }));
        };
        drop(guard);
        let code = result.map_err(server_error)?;
        let account = self
            .server
            .finish_authorization(&code, &authorization.verifier, &authorization.redirect_uri)
            .map_err(server_error)?;
        Ok(json!({ "pending": false, "account": account }))
    }

    /// Cancels a pending server authorization.
    pub fn server_auth_cancel(&self) -> GoofResult<Value> {
        *self
            .server_auth
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        Ok(json!({ "cancelled": true, "account": self.server.status() }))
    }

    /// Refreshes the account view from the server session.
    pub fn server_account_sync(&self) -> GoofResult<Value> {
        let account = self.server.sync_account().map_err(server_error)?;
        Ok(json!({ "account": account }))
    }

    /// Signs out and clears stored tokens.
    pub fn server_logout(&self) -> GoofResult<Value> {
        let twitch = crate::integrations::server::beta_url().map(|_| self.twitch.beta_disconnect());
        let account = self.server.logout().map_err(server_error)?;
        if let Some(result) = twitch {
            result.map_err(twitch_error)?;
        }
        Ok(json!({ "account": account }))
    }

    /// The cached account view.
    pub fn server_status(&self) -> Value {
        json!({ "account": self.server.status() })
    }

    /// Fetches the curated library index and verifies each artifact into the local cache.
    pub fn server_library_sync(&self) -> GoofResult<Value> {
        let index = self.server.library_index().map_err(server_error)?;
        let release = index
            .get("releaseId")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let items = index
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let mut cached = Vec::new();
        let mut errors = Vec::new();
        for item in items {
            let Some(goof_id) = item.get("goofId").and_then(Value::as_str) else {
                continue;
            };
            let version = item
                .get("curatedVersion")
                .and_then(Value::as_str)
                .unwrap_or("1.0.0");
            let Some(artifact) = item.get("artifact") else {
                errors.push(json!({ "goofId": goof_id, "error": "missing artifact" }));
                continue;
            };
            let url = artifact
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let digest = artifact
                .get("digest")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let signature = artifact
                .get("signature")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let size = artifact
                .get("sizeBytes")
                .and_then(Value::as_u64)
                .unwrap_or(64 * 1024 * 1024);
            match self.server.download(url, size) {
                Ok(bytes) => match self.goofs.library_cache(
                    goof_id,
                    "curated",
                    version,
                    digest,
                    bytes,
                    Some(signature),
                ) {
                    Ok(value) => cached.push(value),
                    Err(error) => errors.push(json!({
                        "goofId": goof_id,
                        "code": error.tag,
                        "error": error.to_string(),
                    })),
                },
                Err(error) => errors.push(json!({
                    "goofId": goof_id,
                    "code": error.tag(),
                    "error": error.to_string(),
                })),
            }
        }
        Ok(json!({
            "releaseId": release,
            "cached": cached,
            "errors": errors,
            "library": self.goofs.library_list()?,
        }))
    }

    /// Checks for a signed update after the given sequence.
    pub fn server_updates_check(&self, current_sequence: i64, channel: &str) -> GoofResult<Value> {
        self.server
            .check_updates(current_sequence, channel)
            .map_err(server_error)
    }

    /// Downloads and verifies the platform artifact of a signed manifest.
    pub fn server_updates_download(&self, manifest: &Value) -> GoofResult<Value> {
        self.server
            .download_update(manifest, None)
            .map_err(server_error)
    }

    /// Installs a verified update and keeps the previous release for rollback.
    pub fn server_updates_install(&self, manifest: &Value) -> GoofResult<Value> {
        self.server.install_update(manifest).map_err(server_error)
    }

    /// Rolls the installed update back to the previous release.
    pub fn server_updates_rollback(&self) -> GoofResult<Value> {
        self.server.rollback_update().map_err(server_error)
    }

    /// The installed update, channel heads and cached manifest.
    pub fn server_updates_status(&self) -> Value {
        self.server.update_status()
    }
}

fn param_text(params: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(value) = params.get(*key) {
            if let Some(text) = value.as_str() {
                return Some(text.to_string());
            }
            if let Some(number) = value.as_u64() {
                return Some(number.to_string());
            }
        }
    }
    None
}

fn param_number(params: &Value, keys: &[&str]) -> Option<f64> {
    for key in keys {
        let Some(value) = params.get(*key) else {
            continue;
        };
        if let Some(number) = value.as_f64() {
            return Some(number);
        }
        if let Some(text) = value.as_str()
            && let Ok(number) = text.parse::<f64>()
        {
            return Some(number);
        }
    }
    None
}

fn param_u64(params: &Value, keys: &[&str]) -> Option<u64> {
    param_number(params, keys)
        .filter(|value| value.is_finite() && *value >= 0.0)
        .map(|value| value.trunc() as u64)
}

fn env_number(names: &[&str]) -> Option<f64> {
    names
        .iter()
        .find_map(|name| std::env::var(name).ok())
        .and_then(|raw| raw.parse::<f64>().ok())
}

fn env_text(names: &[&str]) -> Option<String> {
    names
        .iter()
        .find_map(|name| std::env::var(name).ok())
        .filter(|value| !value.is_empty())
}

fn check_local_usage_limits(
    params: &Value,
    usage: &UsageLedger,
    kind: &str,
    vendor: &str,
    account: &str,
    projected_units: f64,
) -> GoofResult<()> {
    let snapshot = usage.snapshot();
    let budget = usage.budget();
    let max_calls = param_u64(
        params,
        &[
            "maxCallsPerRun",
            "max_calls_per_run",
            "maxCalls",
            "max_calls",
            "runLimit",
            "run_limit",
        ],
    )
    .or_else(|| {
        env_number(&["GOOFS_TEST_USAGE_MAX_CALLS", "GOOFS_TEST_MAX_CALLS_PER_RUN"])
            .map(|value| value.max(0.0).trunc() as u64)
    })
    .unwrap_or(u64::from(budget.max_calls_per_run));
    if u64::from(snapshot.calls_this_run) >= max_calls {
        return Err(GoofError::new(
            "run_limit_reached",
            format!(
                "the local run limit of {max_calls} calls is reached ({} used)",
                snapshot.calls_this_run
            ),
        )
        .with_path("maxCallsPerRun"));
    }
    let max_units = param_number(
        params,
        &[
            "maxUnits",
            "max_units",
            "budgetUnits",
            "budget_units",
            "budget",
        ],
    )
    .or_else(|| {
        env_number(&[
            "GOOFS_TEST_USAGE_MAX_UNITS",
            "GOOFS_TEST_BUDGET_UNITS",
            "GOOFS_TEST_LLM_BUDGET",
        ])
    })
    .or_else(|| budget.max_units_for(kind));
    if let Some(limit) = max_units {
        let settled = usage
            .settled_total(vendor, account)
            .unwrap_or(snapshot.settled_units);
        let used = settled.max(snapshot.settled_units) + snapshot.reserved_units;
        if limit < 0.0 || used + projected_units.max(0.0) > limit {
            return Err(GoofError::new(
                "budget_exceeded",
                format!(
                    "the local budget of {limit} units is exhausted ({used} used, {} requested)",
                    projected_units.max(0.0)
                ),
            )
            .with_path("maxUnits"));
        }
    }
    Ok(())
}

fn llm_error(error: LlmError) -> GoofError {
    let tag = match &error {
        LlmError::NoProvider | LlmError::NotConfigured(_) => "not_configured",
        LlmError::Denied => "denied",
        LlmError::Unauthorized => "unauthorized",
        LlmError::Vendor(_) | LlmError::Retryable(_) => "vendor_error",
        LlmError::BudgetExceeded => "budget_exceeded",
        LlmError::RunLimitReached => "run_limit_reached",
        LlmError::Invalid(_) => "invalid_request",
        LlmError::Transport(_) => "transport_error",
    };
    let retryable = error.retryable();
    let mut out = GoofError::new(tag, error.to_string());
    if retryable {
        out = out.retryable();
    }
    out
}

fn tts_error(error: TtsError) -> GoofError {
    let tag = match &error {
        TtsError::NoVendor | TtsError::NotConfigured(_) => "not_configured",
        TtsError::Vendor(_) => "vendor_error",
        TtsError::RateLimited => "rate_limited",
        TtsError::BudgetExceeded => "budget_exceeded",
        TtsError::QueueFull => "queue_full",
        TtsError::Transport(_) => "transport_error",
    };
    GoofError::new(tag, error.to_string())
}

#[cfg(feature = "test-tooling")]
fn parse_llm_vendor(raw: Option<&str>) -> GoofResult<LlmVendor> {
    let normalized: String = raw
        .unwrap_or(DEFAULT_LLM_VENDOR)
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    match normalized.as_str() {
        "openai" | "openaicompatible" => Ok(LlmVendor::OpenAi),
        "anthropic" => Ok(LlmVendor::Anthropic),
        "openrouter" => Ok(LlmVendor::OpenRouter),
        "minimax" => Ok(LlmVendor::MiniMax),
        other => Err(
            GoofError::new("invalid_request", format!("unknown LLM vendor: {other}"))
                .with_path("vendor"),
        ),
    }
}

const LOOPBACK_LLM_KEY_MISSING: &str = "a loopback test LLM endpoint needs GOOFS_TEST_BYOK_KEY; stored keys are not sent to test endpoints";

enum SelectedLlmRoute {
    Managed {
        base_url: String,
    },
    Byok {
        vendor: LlmVendor,
        account: String,
        model: String,
        base_url: String,
        allow_loopback: bool,
        secrets: Arc<dyn SecretStore>,
        restricted: bool,
    },
}

fn llm_account(core: &AppCore) -> String {
    core.storage()
        .setting("integration.llm.account")
        .ok()
        .flatten()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_BYOK_ACCOUNT.to_string())
}

fn missing_minimax_key(account: &str) -> GoofError {
    GoofError::new(
        "not_configured",
        format!("MiniMax API key is missing for account {account}. Open Settings → AI service."),
    )
}

fn restricted_llm_route(core: &AppCore) -> GoofResult<SelectedLlmRoute> {
    let vendor = LlmVendor::MiniMax;
    let account = llm_account(core);
    let model = vendor.default_model().to_string();
    let default_base_url = vendor.default_base_url().to_string();
    #[cfg(feature = "test-tooling")]
    if let Some(loopback) =
        env_text(&["GOOFS_TEST_LLM_BASE_URL"]).filter(|url| is_loopback_url(url))
    {
        let store = MemorySecretStore::new();
        let secret_key = ByokLlmConfig::new(vendor, account.clone()).secret_key;
        if let Some(key) = env_text(&["GOOFS_TEST_BYOK_KEY"]) {
            store
                .set(&secret_key, &key)
                .map_err(|error| GoofError::new("not_configured", error.to_string()))?;
        }
        return Ok(SelectedLlmRoute::Byok {
            vendor,
            account,
            model,
            base_url: loopback,
            allow_loopback: true,
            secrets: Arc::new(store),
            restricted: true,
        });
    }
    #[cfg(feature = "test-tooling")]
    if let Some(key) = env_text(&["GOOFS_TEST_BYOK_KEY"]) {
        let store = MemorySecretStore::new();
        let secret_key = ByokLlmConfig::new(vendor, account.clone()).secret_key;
        store
            .set(&secret_key, &key)
            .map_err(|error| GoofError::new("not_configured", error.to_string()))?;
        return Ok(SelectedLlmRoute::Byok {
            vendor,
            account,
            model,
            base_url: default_base_url,
            allow_loopback: false,
            secrets: Arc::new(store),
            restricted: true,
        });
    }
    Ok(SelectedLlmRoute::Byok {
        vendor,
        account,
        model,
        base_url: default_base_url,
        allow_loopback: false,
        secrets: core.secrets().clone(),
        restricted: true,
    })
}

#[cfg(feature = "test-tooling")]
fn test_llm_routes_enabled() -> bool {
    std::env::var("GOOFS_TEST_LLM_ROUTES").ok().as_deref() == Some("1")
}

#[cfg(feature = "test-tooling")]
fn legacy_llm_route(core: &AppCore, params: &Value) -> GoofResult<Option<SelectedLlmRoute>> {
    if !test_llm_routes_enabled() {
        return Ok(None);
    }
    let mode = integration_mode(core, "integration.llm.mode", params);
    if mode.eq_ignore_ascii_case("managed") {
        let server = server_client_for(core);
        if let Ok(base_url) = server.base_url()
            && is_loopback_url(&base_url)
        {
            return Ok(Some(SelectedLlmRoute::Managed { base_url }));
        }
        return Ok(None);
    }
    let endpoint = param_text(params, &["baseUrl", "base_url", "endpoint"])
        .or_else(|| env_text(&["GOOFS_TEST_LLM_BASE_URL", "GOOFS_BYOK_LLM_BASE_URL"]));
    let Some(base_url) = endpoint.filter(|url| is_loopback_url(url)) else {
        return Ok(None);
    };
    let setting_vendor = core
        .storage()
        .setting("integration.llm.vendor")
        .ok()
        .flatten();
    let vendor = parse_llm_vendor(
        param_text(params, &["vendor", "provider"])
            .as_deref()
            .or(setting_vendor.as_deref())
            .or(env_text(&["GOOFS_TEST_LLM_VENDOR"]).as_deref()),
    )?;
    let setting_account = core
        .storage()
        .setting("integration.llm.account")
        .ok()
        .flatten();
    let account = param_text(params, &["account", "byokAccount"])
        .or(setting_account)
        .unwrap_or_else(|| DEFAULT_BYOK_ACCOUNT.to_string());
    let model = param_text(params, &["model"])
        .or_else(|| {
            core.storage()
                .setting("integration.llm.model")
                .ok()
                .flatten()
        })
        .unwrap_or_else(|| vendor.default_model().to_string());
    let secret_key = ByokLlmConfig::new(vendor, account.clone()).secret_key;
    let provided_key = param_text(params, &["apiKey", "api_key", "key", "token"])
        .or_else(|| env_text(&["GOOFS_TEST_BYOK_KEY", "GOOFS_TEST_LLM_API_KEY"]));
    let store = MemorySecretStore::new();
    if let Some(key) = &provided_key {
        store
            .set(&secret_key, key)
            .map_err(|error| GoofError::new("not_configured", error.to_string()))?;
    }
    Ok(Some(SelectedLlmRoute::Byok {
        vendor,
        account,
        model,
        base_url,
        allow_loopback: true,
        secrets: Arc::new(store),
        restricted: false,
    }))
}

fn direct_llm_selected(core: &AppCore) -> bool {
    core.storage()
        .setting("integration.llm.mode")
        .ok()
        .flatten()
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("byok"))
}

fn select_llm_route(core: &AppCore, params: &Value) -> GoofResult<SelectedLlmRoute> {
    #[cfg(feature = "test-tooling")]
    if let Some(route) = legacy_llm_route(core, params)? {
        return Ok(route);
    }
    #[cfg(not(feature = "test-tooling"))]
    let _ = params;
    if direct_llm_selected(core) {
        restricted_llm_route(core)
    } else {
        let server = server_client_for(core);
        let base_url = server.base_url().map_err(server_error)?;
        Ok(SelectedLlmRoute::Managed { base_url })
    }
}

fn parse_tts_vendor_kind(raw: Option<&str>) -> GoofResult<TtsVendorKind> {
    let normalized: String = raw
        .unwrap_or(DEFAULT_TTS_VENDOR)
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect();
    match normalized.as_str() {
        "openai" | "openaispeech" | "speech" => Ok(TtsVendorKind::OpenAiSpeech),
        "elevenlabs" => Ok(TtsVendorKind::ElevenLabs),
        other => Err(
            GoofError::new("invalid_request", format!("unknown TTS vendor: {other}"))
                .with_path("vendor"),
        ),
    }
}

fn complete_llm_rpc(state: &AppState, params: &Value) -> GoofResult<Value> {
    complete_llm_with(state.core(), &state.services().usage, params)
}

fn integration_mode(core: &AppCore, key: &str, params: &Value) -> String {
    param_text(params, &["mode", "source"])
        .or_else(|| core.storage().setting(key).ok().flatten())
        .unwrap_or_else(|| "managed".to_string())
}

fn server_client_for(core: &AppCore) -> ServerClient {
    ServerClient::new(
        core.storage().clone(),
        core.secrets().clone(),
        core.paths().resources.clone(),
    )
}

fn server_error(error: crate::integrations::server::ServerError) -> GoofError {
    GoofError::new(error.tag(), error.to_string())
}

fn route_changed_error() -> GoofError {
    GoofError::new(
        "route_changed",
        "Restore the original model settings or start a new conversation.",
    )
}

pub(crate) struct ModelCallOutcome {
    pub(crate) response: Value,
    pub(crate) context: ModelCallContext,
}

pub(crate) fn complete_llm_with(
    core: &AppCore,
    usage: &UsageLedger,
    params: &Value,
) -> GoofResult<Value> {
    complete_with_context(core, usage, params, Vec::new(), ModelCallContext::default())
        .map(|outcome| outcome.response)
}

pub(crate) fn complete_llm_with_context(
    core: &AppCore,
    usage: &UsageLedger,
    params: &Value,
    context: ModelCallContext,
) -> GoofResult<ModelCallOutcome> {
    complete_with_context(core, usage, params, Vec::new(), context)
}

struct ModelCallDiagnostics {
    context: ModelCallContext,
    mode: Option<&'static str>,
    vendor: Option<String>,
    model: Option<String>,
    max_output_tokens: Option<u32>,
    service_called: bool,
}

pub(crate) fn complete_with_context(
    core: &AppCore,
    usage: &UsageLedger,
    params: &Value,
    history: Vec<goofs_protocol::GatewayMessage>,
    context: ModelCallContext,
) -> GoofResult<ModelCallOutcome> {
    let started = std::time::Instant::now();
    let mut state = ModelCallDiagnostics {
        context: ModelCallContext {
            request_id: Some(uuid::Uuid::new_v4().to_string()),
            ..context
        },
        mode: None,
        vendor: None,
        model: None,
        max_output_tokens: None,
        service_called: false,
    };
    let outcome = complete_with_context_inner(core, usage, params, history, &mut state);
    match outcome {
        Ok(outcome) => Ok(outcome),
        Err(error) => {
            if !state.service_called {
                let mut fields = serde_json::json!({
                    "mode": state.mode,
                    "vendor": state.vendor.as_deref().and_then(|value| safe_diagnostic_token(value, 64)),
                    "model": state.model.as_deref().and_then(|value| safe_diagnostic_token(value, 128)),
                    "maxOutputTokens": state.max_output_tokens,
                    "errorCategory": safe_diagnostic_token(&error.tag, 64).unwrap_or_else(|| "unknown".to_string()),
                    "retryable": error.retryable,
                    "elapsedMs": started.elapsed().as_millis() as u64,
                });
                state
                    .context
                    .attach(&mut fields, state.context.request_id.as_deref());
                crate::diagnostics::record("model.error", fields);
            }
            Err(error)
        }
    }
}

fn complete_with_context_inner(
    core: &AppCore,
    usage: &UsageLedger,
    params: &Value,
    history: Vec<goofs_protocol::GatewayMessage>,
    state: &mut ModelCallDiagnostics,
) -> GoofResult<ModelCallOutcome> {
    let prompt = match param_text(params, &["prompt", "text", "message"]) {
        Some(text) => text,
        None if !history.is_empty() => String::new(),
        None => {
            return Err(GoofError::new("invalid_request", "prompt is required").with_path("prompt"));
        }
    };
    let system = param_text(params, &["system", "systemPrompt", "system_prompt"]);
    let max_output_tokens = param_u64(
        params,
        &[
            "maxOutputTokens",
            "max_output_tokens",
            "maxTokens",
            "max_tokens",
        ],
    )
    .unwrap_or(256)
    .clamp(1, 32_768) as u32;
    let tools: Vec<LlmTool> = match params.get("tools") {
        None | Some(Value::Null) => Vec::new(),
        Some(value) => serde_json::from_value(value.clone()).map_err(|error| {
            GoofError::new("invalid_request", format!("tools are invalid: {error}"))
                .with_path("tools")
        })?,
    };
    let mut conversation = LlmConversation::new(prompt).with_history(history);
    if let Some(system) = &system {
        conversation = conversation.with_system(system.clone());
    }
    conversation = conversation.with_max_output_tokens(max_output_tokens);
    conversation = conversation.with_tools(tools);
    let projected = conversation
        .to_request()
        .estimate()
        .worst_case(max_output_tokens);
    let route = select_llm_route(core, params)?;
    state.max_output_tokens = Some(max_output_tokens);
    let (managed, usage_vendor, usage_account) = match &route {
        SelectedLlmRoute::Managed { .. } => {
            state.mode = Some("managed");
            state.vendor = Some("managed".to_string());
            state.model = Some("default".to_string());
            (true, "managed".to_string(), "gateway".to_string())
        }
        SelectedLlmRoute::Byok {
            vendor,
            account,
            model,
            ..
        } => {
            state.mode = Some("byok");
            state.vendor = Some(vendor.name().to_string());
            state.model = Some(model.clone());
            (false, vendor.name().to_string(), account.clone())
        }
    };
    let usage = usage.clone();
    check_local_usage_limits(
        params,
        &usage,
        "llm",
        &usage_vendor,
        &usage_account,
        projected,
    )?;

    let route_digest = |endpoint: Option<&str>, model: &str| -> String {
        let route = json!([managed, usage_vendor, usage_account, endpoint, model]);
        crate::contract::fingerprint_bytes(route.to_string().as_bytes())
    };
    let context = state.context.clone();
    let check_pin = |endpoint: Option<&str>, model: &str| -> GoofResult<()> {
        let Some(id) = context.session_id.as_deref() else {
            return Ok(());
        };
        let digest = route_digest(endpoint, model);
        if let Some(existing) = core.storage().session_route_digest(id)?
            && existing != digest
        {
            return Err(route_changed_error());
        }
        Ok(())
    };
    let pin = |endpoint: Option<&str>, model: &str| -> GoofResult<()> {
        if let Some(id) = context.session_id.as_deref() {
            let digest = route_digest(endpoint, model);
            if !core.storage().pin_session_route(id, &digest)? {
                return Err(route_changed_error());
            }
        }
        Ok(())
    };
    match route {
        SelectedLlmRoute::Managed { base_url } => {
            let server = server_client_for(core);
            check_pin(Some(&base_url), "default")?;
            server.ensure_session().map_err(server_error)?;
            let max_calls_per_run =
                param_u64(params, &["maxCallsPerRun", "max_calls_per_run", "maxCalls"])
                    .unwrap_or(64)
                    .clamp(1, 65_535) as u32;
            let config = LlmConfig {
                provider: LlmProvider::Managed,
                model: "default".to_string(),
                max_output_tokens,
                max_calls_per_run,
            };
            let allow = is_loopback_url(&base_url);
            let build = |attempt_context: ModelCallContext| {
                LlmService::managed(
                    config.clone(),
                    ManagedLlmConfig::new(base_url.clone()),
                    core.secrets().clone(),
                    Some(Arc::new(usage.clone())),
                )
                .map(|service| service.allow_loopback(allow).with_context(attempt_context))
                .map_err(llm_error)
            };
            let service = build(context.clone())?;
            pin(Some(&base_url), "default")?;
            state.service_called = true;
            let response = match service.complete_conversation(&conversation) {
                Ok(response) => response,
                Err(LlmError::Unauthorized) | Err(LlmError::NotConfigured(_)) => {
                    state.service_called = false;
                    state.context.attempt = Some(2);
                    state.context.refresh = true;
                    state.context.request_id = Some(uuid::Uuid::new_v4().to_string());
                    server.refresh().map_err(server_error)?;
                    let retry_service = build(state.context.clone())?;
                    state.service_called = true;
                    retry_service
                        .complete_conversation(&conversation)
                        .map_err(llm_error)?
                }
                Err(error) => return Err(llm_error(error)),
            };
            Ok(ModelCallOutcome {
                response: json!({
                    "model": response.model,
                    "text": response.text,
                    "chars": response.text.chars().count(),
                    "finishReason": response.finish_reason,
                    "toolCalls": response.tool_calls,
                    "usage": response.usage,
                    "cachedInputTokens": response.cached_input_tokens,
                    "cacheInvalid": response.cache_invalid,
                    "vendor": "managed",
                    "provider": "managed",
                    "mode": "managed",
                    "baseUrl": base_url,
                    "callsThisRun": service.calls_this_run(),
                    "snapshot": usage.snapshot(),
                }),
                context: state.context.clone(),
            })
        }
        SelectedLlmRoute::Byok {
            vendor,
            account,
            model,
            base_url,
            allow_loopback,
            secrets,
            restricted,
        } => {
            let mut byok = ByokLlmConfig::new(vendor, account.clone());
            if base_url != byok.base_url {
                byok = byok.with_base_url(base_url);
            }
            let effective_base_url = byok.base_url.clone();
            let secret_key = byok.secret_key.clone();
            check_pin(Some(&effective_base_url), &model)?;
            let key_available = match secrets.get(&secret_key) {
                Ok(Some(value)) => !value.trim().is_empty(),
                Ok(None) => false,
                Err(error) => {
                    return Err(GoofError::new(
                        "not_configured",
                        format!(
                            "could not read the MiniMax API key for account {account}: {error}. Open Settings → AI service."
                        ),
                    ));
                }
            };
            if !key_available {
                if restricted && !allow_loopback {
                    return Err(missing_minimax_key(&account));
                }
                return Err(GoofError::new("not_configured", LOOPBACK_LLM_KEY_MISSING));
            }
            let max_calls_per_run =
                param_u64(params, &["maxCallsPerRun", "max_calls_per_run", "maxCalls"])
                    .unwrap_or(64)
                    .clamp(1, 65_535) as u32;
            let config = LlmConfig {
                provider: LlmProvider::Byok,
                model: model.clone(),
                max_output_tokens,
                max_calls_per_run,
            };
            let service = LlmService::byok(config, byok, secrets, Some(Arc::new(usage.clone())))
                .map_err(llm_error)?
                .allow_loopback(allow_loopback)
                .with_context(context.clone());
            pin(Some(&effective_base_url), &model)?;
            state.service_called = true;
            let response = service
                .complete_conversation(&conversation)
                .map_err(|error| {
                    if restricted && !allow_loopback && matches!(error, LlmError::NotConfigured(_))
                    {
                        missing_minimax_key(&account)
                    } else {
                        llm_error(error)
                    }
                })?;
            Ok(ModelCallOutcome {
                response: json!({
                    "model": response.model,
                    "text": response.text,
                    "chars": response.text.chars().count(),
                    "finishReason": response.finish_reason,
                    "toolCalls": response.tool_calls,
                    "usage": response.usage,
                    "cachedInputTokens": response.cached_input_tokens,
                    "cacheInvalid": response.cache_invalid,
                    "vendor": vendor.name(),
                    "baseUrl": effective_base_url,
                    "callsThisRun": service.calls_this_run(),
                    "snapshot": usage.snapshot(),
                }),
                context,
            })
        }
    }
}

fn speak_tts_rpc(state: &AppState, params: &Value) -> GoofResult<Value> {
    speak_tts_with(state.core(), &state.services().usage, params)
}

fn speak_tts_with(core: &AppCore, usage: &UsageLedger, params: &Value) -> GoofResult<Value> {
    let text = param_text(params, &["text", "prompt", "phrase"])
        .ok_or_else(|| GoofError::new("invalid_request", "text is required").with_path("text"))?;
    if text.trim().is_empty() {
        return Err(GoofError::new("invalid_request", "text must not be empty").with_path("text"));
    }
    let chars = text.chars().count() as f64;
    let mode = integration_mode(core, "integration.tts.mode", params);
    if mode.eq_ignore_ascii_case("local") {
        return speak_local_tts(core, usage, &text, params);
    }
    let managed = mode.eq_ignore_ascii_case("managed");
    let (usage_vendor, usage_account, vendor_kind, vendor_account): (
        String,
        String,
        Option<TtsVendorKind>,
        Option<String>,
    ) = if managed {
        ("managed".to_string(), "managed".to_string(), None, None)
    } else {
        let setting_vendor = core
            .storage()
            .setting("integration.tts.vendor")
            .ok()
            .flatten();
        let kind = parse_tts_vendor_kind(
            param_text(params, &["vendor", "vendorKind", "kind"])
                .as_deref()
                .or(setting_vendor.as_deref())
                .or(env_text(&["GOOFS_TEST_TTS_VENDOR"]).as_deref()),
        )?;
        let setting_account = core
            .storage()
            .setting("integration.tts.account")
            .ok()
            .flatten();
        let account = param_text(params, &["account", "byokAccount"])
            .or(setting_account)
            .unwrap_or_else(|| DEFAULT_BYOK_ACCOUNT.to_string());
        (
            kind.name().to_string(),
            account.clone(),
            Some(kind),
            Some(account),
        )
    };
    let usage = usage.clone();
    check_local_usage_limits(params, &usage, "tts", &usage_vendor, &usage_account, chars)?;

    if managed {
        let server = server_client_for(core);
        let base_url = server.base_url().map_err(server_error)?;
        server.ensure_session().map_err(server_error)?;
        let voice =
            param_text(params, &["voice", "alias"]).unwrap_or_else(|| "default".to_string());
        let rate_limit_per_minute =
            param_u64(params, &["rateLimitPerMinute", "rate_limit_per_minute"])
                .unwrap_or(30)
                .clamp(1, 10_000) as u32;
        let config = TtsConfig {
            vendor: TtsVendor::External,
            voice: voice.clone(),
            rate_limit_per_minute,
        };
        let allow = is_loopback_url(&base_url);
        let build = || {
            TtsService::gateway(
                config.clone(),
                GatewayTtsConfig::new(base_url.clone()),
                core.secrets().clone(),
                Some(Arc::new(usage.clone())),
            )
            .map(|service| service.allow_loopback(allow))
            .map_err(tts_error)
        };
        let service = build()?;
        let audio = match service.speak_bytes(&text, Some(&voice)) {
            Ok(audio) => audio,
            Err(TtsError::NotConfigured(_)) => {
                server.refresh().map_err(server_error)?;
                build()?
                    .speak_bytes(&text, Some(&voice))
                    .map_err(tts_error)?
            }
            Err(error) => return Err(tts_error(error)),
        };
        return Ok(json!({
            "vendor": "managed",
            "mode": "managed",
            "outcome": audio.outcome,
            "voice": audio.outcome.voice,
            "audioBytes": audio.outcome.audio_bytes,
            "audio_bytes": audio.outcome.audio_bytes,
            "audioBase64": base64::engine::general_purpose::STANDARD.encode(&audio.bytes),
            "mime": "audio/mpeg",
            "chars": text.chars().count(),
            "textChars": text.chars().count(),
            "baseUrl": base_url,
            "snapshot": usage.snapshot(),
        }));
    }

    let kind = vendor_kind.expect("the tts vendor was resolved before the budget check");
    let account = vendor_account.expect("the tts account was resolved before the budget check");
    let mut vendor = VendorTtsConfig::new(kind, account);
    let base_url = param_text(params, &["baseUrl", "base_url", "endpoint"])
        .or_else(|| env_text(&["GOOFS_TEST_TTS_BASE_URL", "GOOFS_BYOK_TTS_BASE_URL"]));
    if let Some(base_url) = &base_url {
        vendor = vendor.with_base_url(base_url.clone());
    }
    if let Some(model) = param_text(params, &["model"]) {
        vendor.model = model;
    }
    let secret_key = vendor.secret_key.clone();
    let api_key = param_text(params, &["apiKey", "api_key", "key", "token"])
        .or_else(|| env_text(&["GOOFS_TEST_BYOK_KEY", "GOOFS_TEST_TTS_API_KEY"]));
    if let Some(api_key) = &api_key {
        core.secrets()
            .set(&secret_key, api_key)
            .map_err(|error| GoofError::new("not_configured", error.to_string()))?;
    }
    let voice = param_text(params, &["voice", "alias"]).unwrap_or_else(|| "default".to_string());
    let rate_limit_per_minute = param_u64(params, &["rateLimitPerMinute", "rate_limit_per_minute"])
        .unwrap_or(30)
        .clamp(1, 10_000) as u32;
    let config = TtsConfig {
        vendor: TtsVendor::External,
        voice: voice.clone(),
        rate_limit_per_minute,
    };
    let service = TtsService::vendor(
        config,
        vendor,
        core.secrets().clone(),
        Some(Arc::new(usage.clone())),
    )
    .map_err(tts_error)?
    .allow_loopback(true);
    let audio = service
        .speak_bytes(&text, Some(&voice))
        .map_err(tts_error)?;
    Ok(json!({
        "vendor": kind.name(),
        "outcome": audio.outcome,
        "voice": audio.outcome.voice,
        "audioBytes": audio.outcome.audio_bytes,
        "audio_bytes": audio.outcome.audio_bytes,
        "audioBase64": base64::engine::general_purpose::STANDARD.encode(&audio.bytes),
        "mime": "audio/mpeg",
        "chars": text.chars().count(),
        "textChars": text.chars().count(),
        "baseUrl": base_url,
        "snapshot": usage.snapshot(),
    }))
}

/// Speaks one phrase with an installed open-source model.
fn speak_local_tts(
    core: &AppCore,
    usage: &UsageLedger,
    text: &str,
    params: &Value,
) -> GoofResult<Value> {
    let requested = param_text(params, &["voice", "model", "alias"]);
    let spec = crate::integrations::local_tts::resolve_active_model(
        core.storage(),
        &core.paths().root,
        requested.as_deref(),
    )
    .map_err(tts_error)?;
    let bytes = crate::integrations::local_tts::synthesize(&core.paths().root, spec.id, text)
        .map_err(tts_error)?;
    let chars = text.chars().count();
    Ok(json!({
        "vendor": "local",
        "mode": "local",
        "model": spec.id,
        "modelName": spec.name,
        "outcome": {
            "vendor": TtsVendor::System,
            "voice": spec.id,
            "audio_bytes": bytes.len(),
        },
        "voice": spec.id,
        "audioBytes": bytes.len(),
        "audio_bytes": bytes.len(),
        "audioBase64": base64::engine::general_purpose::STANDARD.encode(&bytes),
        "mime": "audio/wav",
        "chars": chars,
        "textChars": chars,
        "snapshot": usage.snapshot(),
    }))
}

/// Registers the desktop integration and instance methods on the test channel.
#[cfg(feature = "test-tooling")]
pub fn register_test_methods(registry: &mut crate::test_rpc::MethodRegistry, state: AppState) {
    use crate::test_rpc::RpcError;

    fn to_rpc(error: GoofError) -> RpcError {
        RpcError {
            tag: error.tag,
            message: error.message.to_string(),
            path: error.path.map(|path| path.to_string()),
            retryable: error.retryable,
        }
    }

    fn instance_id(params: &Option<Value>) -> Result<String, RpcError> {
        let value = params.clone().unwrap_or_else(|| json!({}));
        for key in ["instanceId", "instance_id", "id"] {
            if let Some(id) = value.get(key).and_then(Value::as_str) {
                return Ok(id.to_string());
            }
        }
        let mut error = RpcError::new("invalid_request", "instanceId is required");
        error.path = Some("instanceId".to_string());
        Err(error)
    }

    let services = state.services();

    #[cfg(target_os = "linux")]
    registry.register("qa.isolation", move |_| {
        let interfaces = std::fs::read_to_string("/proc/net/dev").unwrap_or_default();
        let names: Vec<_> = interfaces
            .lines()
            .filter_map(|line| line.split_once(':').map(|(name, _)| name.trim()))
            .collect();
        let scripted = ["GOOFS_TEST_CREATION_SCRIPT", "GOOFS_TEST_AGENT_SCRIPT"]
            .iter()
            .all(|key| {
                std::env::var_os(key).is_some_and(|path| std::path::Path::new(&path).is_file())
            });
        let clean = std::env::vars_os().all(|(key, _)| {
            let key = key.to_string_lossy();
            !key.starts_with("GOOFS_")
                || matches!(
                    key.as_ref(),
                    "GOOFS_TEST_CREATION_SCRIPT" | "GOOFS_TEST_AGENT_SCRIPT"
                )
        });
        Ok(json!({ "loopbackOnly": names == ["lo"], "scripted": scripted, "clean": clean }))
    });

    {
        let obs = services.obs.clone();
        registry.register("qa.obsStats", move |params| {
            let ObsBackend::Fake(client) = obs.backend() else {
                return Err(RpcError::new(
                    "not_fake",
                    "requires the in-memory OBS backend",
                ));
            };
            if let Some(active) = params.as_ref().and_then(|v| v["streaming"].as_bool()) {
                client.set_streaming(active);
            }
            let (attempts, stops) = client.stop_counts();
            Ok(json!({ "attempts": attempts, "stops": stops }))
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("panel.drainActions", move |params| {
            let value = params.unwrap_or_else(|| json!({}));
            let panel_id = value
                .get("panelId")
                .or_else(|| value.get("goofId"))
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::new("invalid_request", "panelId is required"))?
                .to_string();
            instances.drain_panel_actions(&panel_id).map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.create", move |params| {
            instances
                .create(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.list", move |_| instances.list().map_err(to_rpc));
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.get", move |params| {
            instances.get(&instance_id(&params)?).map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.start", move |params| {
            instances.start(&instance_id(&params)?).map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.armStreamStop", move |params| {
            let value = params.unwrap_or_else(|| json!({}));
            let id = instance_id(&Some(value.clone()))?;
            let armed = value
                .get("armed")
                .and_then(Value::as_bool)
                .ok_or_else(|| RpcError::new("invalid_request", "armed must be a boolean"))?;
            instances
                .set_stream_stop_armed(&id, armed)
                .map_err(to_rpc)?;
            Ok(json!({ "armed": instances.stream_stop_armed(&id) }))
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.stop", move |params| {
            instances.stop(&instance_id(&params)?).map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.delete", move |params| {
            instances.delete(&instance_id(&params)?).map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.state", move |params| {
            instances.state(&instance_id(&params)?).map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.controls", move |params| {
            instances
                .set_controls(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.controls.set", move |params| {
            instances
                .set_controls(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.event", move |params| {
            instances
                .event(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("instances.preview", move |params| {
            instances
                .preview(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("runner.scenario", move |params| {
            instances
                .run_scenarios(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("runner.fork", move |params| {
            instances
                .fork(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("runner.step", move |params| {
            instances
                .step(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("runner.snapshot", move |params| {
            instances
                .snapshot(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let instances = services.instances.clone();
        registry.register("runner.restore", move |params| {
            instances
                .restore(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }

    {
        let obs = services.obs.clone();
        registry.register("obs.connect", move |params| {
            obs.connect(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.detect", move |_params| obs.detect().map_err(to_rpc));
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.enable", move |_params| {
            obs.enable_obs().map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.restart", move |_params| {
            obs.restart_obs().map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.launch", move |_params| {
            obs.launch_obs().map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.reset", move |_params| obs.reset_obs().map_err(to_rpc));
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.read", move |params| {
            obs.read(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.write", move |params| {
            obs.write(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.revert", move |params| {
            obs.revert(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.confirm", move |params| {
            obs.confirm(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.pending", move |params| {
            Ok(obs.pending(&params.unwrap_or_else(|| json!({}))))
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.status", move |params| {
            obs.status(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let obs = services.obs.clone();
        registry.register("obs.setWriteMode", move |params| {
            obs.set_write_mode(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }

    {
        let twitch = services.twitch.clone();
        registry.register("twitch.connect", move |params| {
            twitch
                .connect(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let twitch = services.twitch.clone();
        registry.register("twitch.status", move |_| Ok(twitch.status()));
    }
    {
        let twitch = services.twitch.clone();
        registry.register("twitch.scopes", move |_| Ok(twitch.scopes()));
    }
    {
        let twitch = services.twitch.clone();
        registry.register("twitch.chatRead", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            Ok(twitch.chat_read(&params))
        });
    }
    {
        let twitch = services.twitch.clone();
        registry.register("twitch.authBegin", move |params| {
            twitch
                .auth_begin(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let twitch = services.twitch.clone();
        registry.register("twitch.authPoll", move |params| {
            twitch
                .auth_poll(&params.unwrap_or_else(|| json!({})))
                .map_err(to_rpc)
        });
    }
    {
        let twitch = services.twitch.clone();
        let instances = services.instances.clone();
        registry.register("twitch.emit", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let (kind, event, extra) = twitch.emit(&params).map_err(to_rpc)?;
            let short = short_kind(&kind);
            let mut event_value = serde_json::to_value(&event)
                .map_err(|error| RpcError::new("invalid_request", error.to_string()))?;
            if let (Some(object), Some(extra)) = (event_value.as_object_mut(), extra.as_object()) {
                for (key, value) in extra {
                    object.insert(key.clone(), value.clone());
                }
            }
            let (_, mut payload, _) = twitch_event_parts(&event);
            if let Some(extra) = extra.as_object() {
                for (key, value) in extra {
                    payload[key] = value.clone();
                }
            }
            let delivered = instances.deliver_twitch_event(&short, payload.clone());
            Ok(json!({
                "kind": kind,
                "event": event_value,
                "payload": payload,
                "instances": delivered,
                "status": twitch.status(),
            }))
        });
    }
    for method in ["integrations.llm.complete", "llm.complete"] {
        let rpc_state = state.clone();
        registry.register(method, move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            complete_llm_rpc(&rpc_state, &params).map_err(to_rpc)
        });
    }
    for method in ["integrations.tts.speak", "tts.speak"] {
        let rpc_state = state.clone();
        registry.register(method, move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            speak_tts_rpc(&rpc_state, &params).map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("tts.catalog", move |_| {
            let core = rpc_state.core();
            let root = &core.paths().root;
            let active = crate::integrations::local_tts::resolve_active_model(
                core.storage(),
                root,
                None,
            )
            .ok()
            .map(|spec| spec.id.to_string());
            let models: Vec<Value> = crate::integrations::local_tts::TTS_CATALOG
                .iter()
                .map(|spec| {
                    json!({
                        "id": spec.id,
                        "name": spec.name,
                        "engine": spec.engine,
                        "license": spec.license,
                        "sizeMb": spec.size_mb,
                        "ramMb": spec.ram_mb,
                        "rtf": spec.rtf,
                        "inApp": matches!(spec.install, crate::integrations::local_tts::TtsInstall::InApp { .. }),
                        "installed": crate::integrations::local_tts::is_installed(root, spec),
                        "active": active.as_deref() == Some(spec.id),
                        "downloadUrl": spec.download_url,
                        "sourceUrl": spec.source_url,
                    })
                })
                .collect();
            Ok(json!({
                "engineReady": crate::integrations::local_tts::engine_ready(root),
                "activeModel": active,
                "mode": core.storage().setting("integration.tts.mode").ok().flatten().unwrap_or_else(|| "managed".to_string()),
                "models": models,
            }))
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("tts.use", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let id = param_text(&params, &["modelId", "model_id", "id"])
                .ok_or_else(|| RpcError::new("invalid_request", "modelId is required"))?;
            let core = rpc_state.core();
            let spec = crate::integrations::local_tts::find(&id).ok_or_else(|| {
                RpcError::new("invalid_request", format!("unknown TTS model: {id}"))
            })?;
            if !crate::integrations::local_tts::is_installed(&core.paths().root, spec) {
                return Err(RpcError::new(
                    "not_configured",
                    format!("{} is not installed", spec.name),
                ));
            }
            core.storage()
                .set_setting(crate::integrations::local_tts::KEY_TTS_LOCAL_MODEL, spec.id)
                .map_err(|error| RpcError::new("storage_error", error.to_string()))?;
            core.storage()
                .set_setting(crate::integrations::local_tts::KEY_TTS_MODE, "local")
                .map_err(|error| RpcError::new("storage_error", error.to_string()))?;
            Ok(json!({
                "activeModel": spec.id,
                "activeName": spec.name,
                "mode": "local",
            }))
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("tts.install", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let id = param_text(&params, &["modelId", "model_id", "id"])
                .ok_or_else(|| RpcError::new("invalid_request", "modelId is required"))?;
            let core = rpc_state.core();
            let spec = crate::integrations::local_tts::install(&core.paths().root, &id)
                .map_err(|error| RpcError::new("tts_install_failed", error.to_string()))?;
            core.storage()
                .set_setting(crate::integrations::local_tts::KEY_TTS_LOCAL_MODEL, spec.id)
                .map_err(|error| RpcError::new("storage_error", error.to_string()))?;
            core.storage()
                .set_setting(crate::integrations::local_tts::KEY_TTS_MODE, "local")
                .map_err(|error| RpcError::new("storage_error", error.to_string()))?;
            Ok(json!({
                "installed": true,
                "model": spec.id,
                "name": spec.name,
                "sizeMb": spec.size_mb,
                "mode": "local",
            }))
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("tts.download", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let id = param_text(&params, &["modelId", "model_id", "id"])
                .ok_or_else(|| RpcError::new("invalid_request", "modelId is required"))?;
            let core = rpc_state.core();
            let spec =
                crate::integrations::local_tts::start_install(core.paths().root.clone(), &id)
                    .map_err(|error| RpcError::new("tts_install_failed", error.to_string()))?;
            Ok(json!({
                "started": true,
                "model": spec.id,
                "name": spec.name,
                "sizeMb": spec.size_mb,
            }))
        });
    }
    {
        registry.register("tts.downloadProgress", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let id = param_text(&params, &["modelId", "model_id", "id"]);
            let progress = id
                .as_deref()
                .and_then(crate::integrations::local_tts::download_progress);
            Ok(match progress {
                Some(item) => json!({
                    "active": true,
                    "model": item.model_id,
                    "phase": item.phase,
                    "percent": item.percent,
                    "downloadedBytes": item.downloaded_bytes,
                    "totalBytes": item.total_bytes,
                }),
                None => json!({ "active": false }),
            })
        });
    }
    for method in ["account.status", "server.status"] {
        let rpc_state = state.clone();
        registry.register(method, move |_| Ok(rpc_state.services().server_status()));
    }
    {
        let rpc_state = state.clone();
        registry.register("account.authBegin", move |_| {
            rpc_state.services().server_auth_begin().map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("account.authPoll", move |_| {
            rpc_state.services().server_auth_poll().map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("account.authCancel", move |_| {
            rpc_state.services().server_auth_cancel().map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("account.sync", move |_| {
            rpc_state.services().server_account_sync().map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("account.logout", move |_| {
            rpc_state.services().server_logout().map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("server.library.sync", move |_| {
            rpc_state.services().server_library_sync().map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("server.updates.check", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let current =
                param_u64(&params, &["currentSequence", "current_sequence"]).unwrap_or(0) as i64;
            let channel = param_text(&params, &["channel"]).unwrap_or_else(|| "stable".to_string());
            rpc_state
                .services()
                .server_updates_check(current, &channel)
                .map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("server.updates.download", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let manifest = params.get("manifest").cloned().unwrap_or(Value::Null);
            rpc_state
                .services()
                .server_updates_download(&manifest)
                .map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("server.updates.install", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let manifest = params.get("manifest").cloned().unwrap_or(Value::Null);
            rpc_state
                .services()
                .server_updates_install(&manifest)
                .map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("server.updates.rollback", move |_| {
            rpc_state
                .services()
                .server_updates_rollback()
                .map_err(to_rpc)
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("server.updates.status", move |_| {
            Ok(rpc_state.services().server_updates_status())
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("sidecar.confinementProbe", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let port = param_u64(&params, &["port"]).unwrap_or(0) as u16;
            let paths = rpc_state.core().paths().clone();
            let resources = paths.resources.clone();
            let scratch = paths.scratch.join("confinement-probe");
            let secret = paths.root.join("confinement-probe-secret.txt");
            let outcome = crate::integrations::support::run_blocking(async move {
                crate::sidecar::probe_confinement(&resources, &scratch, &secret, port).await
            })
            .map_err(|error| RpcError::new("sandbox_error", error))?;
            outcome.map_err(|error| RpcError::new("sandbox_error", error))
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("overlay.pair", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let instance_id = param_text(&params, &["instanceId", "instance_id"]);
            let pairing = rpc_state
                .services()
                .pairing
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .issue(instance_id.clone());
            Ok(json!({
                "code": pairing.code,
                "instanceId": pairing.instance_id,
                "expiresAt": pairing.expires_at_ms,
            }))
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("overlay.rotate", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let instance_id = param_text(&params, &["instanceId", "instance_id"]);
            match instance_id {
                Some(instance) => {
                    let key = rpc_state
                        .core()
                        .rotate_instance_capability(&instance)
                        .map_err(|error| RpcError::new("storage_error", error.to_string()))?;
                    Ok(json!({ "key": key, "instanceId": instance, "install": false }))
                }
                None => {
                    let key = rpc_state
                        .core()
                        .rotate_install_capability()
                        .map_err(|error| RpcError::new("storage_error", error.to_string()))?;
                    Ok(json!({ "key": key, "instanceId": null, "install": true }))
                }
            }
        });
    }
    {
        let usage = services.usage.clone();
        let storage = services.core.storage().clone();
        registry.register("usage.read", move |params| {
            let _ = params;
            let snapshot = usage.snapshot();
            let entries: Vec<Value> = storage
                .usage_entries()
                .unwrap_or_default()
                .into_iter()
                .filter_map(|record| serde_json::to_value(record).ok())
                .collect();
            Ok(json!({
                "snapshot": snapshot,
                "budget": usage.budget(),
                "remainingUnits": snapshot.remaining_units(),
                "entries": entries,
            }))
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("settings.set", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let key = param_text(&params, &["key"])
                .ok_or_else(|| RpcError::new("invalid_request", "key is required"))?;
            let value = param_text(&params, &["value"]).unwrap_or_default();
            rpc_state
                .core()
                .storage()
                .set_setting(&key, &value)
                .map_err(|error| RpcError::new("storage_error", error.to_string()))?;
            rpc_state.services().reload_usage_budget();
            Ok(json!({ "key": key, "value": value }))
        });
    }
    {
        let rpc_state = state.clone();
        registry.register("usage.vendor", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            rpc_state
                .services()
                .vendor_usage_report(&params)
                .map_err(to_rpc)
        });
    }
    {
        let shutdown_state = state.clone();
        registry.register("service.shutdown", move |_| {
            shutdown_state.request_shutdown();
            Ok(json!({ "shutdown": true }))
        });
    }
}

pub(crate) fn live_twitch_custom_events() -> Vec<String> {
    all_event_kinds()
        .into_iter()
        .filter(|kind| !matches!(kind, TwitchEventKind::ChatMessage))
        .map(|kind| format!("twitch.{}", short_kind(&format!("{kind:?}"))))
        .collect()
}

fn short_kind(kind: &str) -> String {
    match kind {
        "ChatMessage" => "chat",
        "Subscription" => "subscription",
        "Raid" => "raid",
        "Cheer" => "cheer",
        "Redemption" => "redemption",
        "StreamOnline" => "stream.online",
        "StreamOffline" => "stream.offline",
        "Follow" => "follow",
        "Gift" => "gift",
        "Poll" => "poll",
        "Prediction" => "prediction",
        other => other,
    }
    .to_string()
}
