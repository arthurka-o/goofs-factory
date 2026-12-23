//! OBS integration over the local obs-websocket 5 client.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, mpsc as std_mpsc};
use std::time::Duration;

use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use thiserror::Error;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

use crate::integrations::keychain::{SecretStore, secret_key};
use crate::integrations::support::{Background, RateLimiter, StopSignal, spawn_background};

/// Default obs-websocket endpoint.
pub const DEFAULT_OBS_URL: &str = "ws://127.0.0.1:4455";

/// Reads allowed per minute.
const READS_PER_MINUTE: u32 = 240;
/// Writes allowed per minute.
const WRITES_PER_MINUTE: u32 = 60;
/// How long one request waits for its answer.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the handshake waits for `identified`.
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
/// Commands one connection buffers.
const COMMAND_CAPACITY: usize = 64;
/// Event subscriptions of one connection: scenes, inputs, filters, outputs and scene items.
const EVENT_SUBSCRIPTIONS: u64 = (1 << 2) | (1 << 3) | (1 << 5) | (1 << 6) | (1 << 7);

const PROGRAM_SCENE_CHANGED: &str = "CurrentProgramSceneChanged";
const SCENE_LIST_CHANGED: &str = "SceneListChanged";
const STREAM_STATE_CHANGED: &str = "StreamStateChanged";
const RECORD_STATE_CHANGED: &str = "RecordStateChanged";

pub(crate) const TRACKED_EVENTS: &[&str] = &[
    PROGRAM_SCENE_CHANGED,
    SCENE_LIST_CHANGED,
    STREAM_STATE_CHANGED,
    RECORD_STATE_CHANGED,
];

type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

/// Failures of the OBS integration.
#[derive(Debug, Error)]
pub enum ObsError {
    #[error("obs is offline")]
    Offline,
    #[error("obs rejected the request: {0}")]
    Rejected(String),
    #[error("obs write is not allowed in the current write mode")]
    WriteNotAllowed,
    #[error("obs transport error: {0}")]
    Transport(String),
}

/// How the integration may change the stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ObsWriteMode {
    /// Reads only.
    ReadOnly,
    /// Writes need a confirmed decision.
    Confirm,
    /// Writes go straight through.
    Live,
}

/// Connection configuration of the OBS client.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsConfig {
    pub url: String,
    pub write_mode: ObsWriteMode,
    pub password_set: bool,
}

impl Default for ObsConfig {
    fn default() -> Self {
        Self {
            url: DEFAULT_OBS_URL.to_string(),
            write_mode: ObsWriteMode::Confirm,
            password_set: false,
        }
    }
}

/// The outcome of an OBS write; the result enum replaces rejected writes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ObsResult {
    Applied,
    Pending { id: String },
    Rejected { reason: String },
    Offline,
    RateLimited,
}

/// The observable state of the studio.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObsState {
    pub scenes: Vec<String>,
    pub current_scene: Option<String>,
    pub inputs: Vec<String>,
    pub streaming: bool,
    pub recording: bool,
}

/// A confirmed write kept in the revert journal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObsWrite {
    pub target: String,
    pub operation: String,
    pub before: String,
    pub after: String,
}

/// The OBS client used by the host.
pub trait ObsClient: Send + Sync {
    /// Connects and returns the studio state.
    fn connect(&self) -> Result<ObsState, ObsError>;
    /// Reads the studio state; offline reads stay neutral.
    fn state(&self) -> Result<ObsState, ObsError>;
    /// Switches to another scene.
    fn switch_scene(&self, scene: &str) -> Result<ObsResult, ObsError>;
    /// Mutes or unmutes an input.
    fn set_input_muted(&self, input: &str, muted: bool) -> Result<ObsResult, ObsError>;
    /// Sets the volume of an input.
    fn set_input_volume(&self, input: &str, volume: f32) -> Result<ObsResult, ObsError>;
    /// Enables or disables a filter.
    fn set_filter_enabled(&self, filter: &str, enabled: bool) -> Result<ObsResult, ObsError>;
    /// Stops the active stream without a revert entry or retry.
    fn stop_stream(&self) -> Result<ObsResult, ObsError>;
    /// Whether one input is muted.
    fn read_input_muted(&self, input: &str) -> Result<bool, ObsError>;
    /// The volume multiplier of one input.
    fn read_input_volume(&self, input: &str) -> Result<f32, ObsError>;
    /// Whether one filter is enabled.
    fn read_filter_enabled(&self, source: &str, filter: &str) -> Result<bool, ObsError>;
    /// Whether one scene item is enabled.
    fn read_scene_item_enabled(&self, scene: &str, item_id: i64) -> Result<bool, ObsError>;
    /// Enables or disables one scene item.
    fn set_scene_item_enabled(
        &self,
        scene: &str,
        item_id: i64,
        enabled: bool,
    ) -> Result<ObsResult, ObsError>;
    /// Puts one journalled write back without recording a new entry.
    fn revert_write(&self, write: &ObsWrite) -> Result<ObsResult, ObsError>;
}

/// The requests this integration may send; every other request type stays out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ObsRequest {
    // Studio-only operations deliberately stay outside from_wire and the goof bindings.
    CreateInput,
    SetSceneItemTransform,
    SetSceneItemIndex,
    GetInputSettings,
    GetVideoSettings,
    GetSceneList,
    GetCurrentProgramScene,
    GetSceneItemList,
    GetSceneItemEnabled,
    GetInputList,
    GetInputMute,
    GetInputVolume,
    GetSourceFilterList,
    GetSourceFilter,
    GetStreamStatus,
    GetRecordStatus,
    SetCurrentProgramScene,
    SetSceneItemEnabled,
    SetInputMute,
    SetInputVolume,
    SetSourceFilterEnabled,
    StopStream,
}

impl ObsRequest {
    /// The obs-websocket request type.
    pub fn wire_name(&self) -> &'static str {
        match self {
            ObsRequest::CreateInput => "CreateInput",
            ObsRequest::SetSceneItemTransform => "SetSceneItemTransform",
            ObsRequest::SetSceneItemIndex => "SetSceneItemIndex",
            ObsRequest::GetInputSettings => "GetInputSettings",
            ObsRequest::GetVideoSettings => "GetVideoSettings",
            ObsRequest::GetSceneList => "GetSceneList",
            ObsRequest::GetCurrentProgramScene => "GetCurrentProgramScene",
            ObsRequest::GetSceneItemList => "GetSceneItemList",
            ObsRequest::GetSceneItemEnabled => "GetSceneItemEnabled",
            ObsRequest::GetInputList => "GetInputList",
            ObsRequest::GetInputMute => "GetInputMute",
            ObsRequest::GetInputVolume => "GetInputVolume",
            ObsRequest::GetSourceFilterList => "GetSourceFilterList",
            ObsRequest::GetSourceFilter => "GetSourceFilter",
            ObsRequest::GetStreamStatus => "GetStreamStatus",
            ObsRequest::GetRecordStatus => "GetRecordStatus",
            ObsRequest::SetCurrentProgramScene => "SetCurrentProgramScene",
            ObsRequest::SetSceneItemEnabled => "SetSceneItemEnabled",
            ObsRequest::SetInputMute => "SetInputMute",
            ObsRequest::SetInputVolume => "SetInputVolume",
            ObsRequest::SetSourceFilterEnabled => "SetSourceFilterEnabled",
            ObsRequest::StopStream => "StopStream",
        }
    }

    /// The allowlisted request of a wire name.
    pub fn from_wire(name: &str) -> Option<Self> {
        [
            ObsRequest::GetSceneList,
            ObsRequest::GetCurrentProgramScene,
            ObsRequest::GetSceneItemList,
            ObsRequest::GetSceneItemEnabled,
            ObsRequest::GetInputList,
            ObsRequest::GetInputMute,
            ObsRequest::GetInputVolume,
            ObsRequest::GetSourceFilterList,
            ObsRequest::GetSourceFilter,
            ObsRequest::GetStreamStatus,
            ObsRequest::GetRecordStatus,
            ObsRequest::SetCurrentProgramScene,
            ObsRequest::SetSceneItemEnabled,
            ObsRequest::SetInputMute,
            ObsRequest::SetInputVolume,
            ObsRequest::SetSourceFilterEnabled,
            ObsRequest::StopStream,
        ]
        .into_iter()
        .find(|request| request.wire_name() == name)
    }

    /// Whether the request changes the studio.
    pub fn is_write(&self) -> bool {
        matches!(
            self,
            ObsRequest::CreateInput
                | ObsRequest::SetSceneItemTransform
                | ObsRequest::SetSceneItemIndex
                | ObsRequest::SetCurrentProgramScene
                | ObsRequest::SetSceneItemEnabled
                | ObsRequest::SetInputMute
                | ObsRequest::SetInputVolume
                | ObsRequest::SetSourceFilterEnabled
                | ObsRequest::StopStream
        )
    }
}

/// One obs-websocket event.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ObsEvent {
    pub event_type: String,
    pub intent: u64,
    pub data: Value,
}

/// The hook the host calls for every event of a subscribed connection.
pub type ObsEventHook = Arc<dyn Fn(&ObsEvent) + Send + Sync>;
/// The hook that decides a write in confirm mode.
pub type ObsConfirmHook = Arc<dyn Fn(&ObsWrite) -> bool + Send + Sync>;
/// The hook that persists a confirmed write.
pub type ObsJournalHook = Arc<dyn Fn(&ObsWrite) + Send + Sync>;

/// The revert journal of one instance.
#[derive(Debug, Default)]
pub struct ObsRevertJournal {
    entries: Mutex<Vec<ObsWrite>>,
}

impl ObsRevertJournal {
    /// Creates an empty journal.
    pub fn new() -> Self {
        Self::default()
    }

    /// Appends one write.
    pub fn record(&self, write: ObsWrite) {
        self.lock().push(write);
    }

    /// A copy of every journalled write.
    pub fn entries(&self) -> Vec<ObsWrite> {
        self.lock().clone()
    }

    /// One journalled write by position.
    pub fn get(&self, index: usize) -> Option<ObsWrite> {
        self.lock().get(index).cloned()
    }

    /// Number of journalled writes.
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    /// Whether the journal is empty.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Drops every journalled write.
    pub fn clear(&self) {
        self.lock().clear();
    }

    fn lock(&self) -> MutexGuard<'_, Vec<ObsWrite>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

enum ObsCommand {
    Request {
        request: ObsRequest,
        data: Value,
        reply: std_mpsc::Sender<Result<Value, ObsError>>,
    },
}

struct ObsConnection {
    commands: mpsc::Sender<ObsCommand>,
    background: Background,
}

struct ObsShared {
    online: AtomicBool,
    state: Mutex<ObsState>,
    events: Option<ObsEventHook>,
}

impl ObsShared {
    fn lock(&self) -> MutexGuard<'_, ObsState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// The obs-websocket 5 client: allowlisted reads and writes, events and a revert journal.
pub struct ObsWebSocketClient {
    config: ObsConfig,
    write_mode: std::sync::RwLock<ObsWriteMode>,
    password: Option<String>,
    shared: Arc<ObsShared>,
    connection: Mutex<Option<ObsConnection>>,
    journal: Arc<ObsRevertJournal>,
    confirm: Option<ObsConfirmHook>,
    on_journal: Option<ObsJournalHook>,
    reads: RateLimiter,
    writes: RateLimiter,
}

impl std::fmt::Debug for ObsWebSocketClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ObsWebSocketClient")
            .field("config", &self.config)
            .field("online", &self.shared.online.load(Ordering::SeqCst))
            .field("journalled", &self.journal.len())
            .finish()
    }
}

impl ObsWebSocketClient {
    /// Builds a client for one endpoint; the password stays in memory only.
    pub fn new(config: ObsConfig, password: Option<String>) -> Self {
        let write_mode = std::sync::RwLock::new(config.write_mode);
        Self {
            config,
            write_mode,
            password,
            shared: Arc::new(ObsShared {
                online: AtomicBool::new(false),
                state: Mutex::new(ObsState::default()),
                events: None,
            }),
            connection: Mutex::new(None),
            journal: Arc::new(ObsRevertJournal::new()),
            confirm: None,
            on_journal: None,
            reads: RateLimiter::per_minute(READS_PER_MINUTE),
            writes: RateLimiter::per_minute(WRITES_PER_MINUTE),
        }
    }

    /// Builds a client whose password is read from the secret store.
    pub fn from_secrets(config: ObsConfig, secrets: Arc<dyn SecretStore>, instance: &str) -> Self {
        let key = secret_key("goofs/obs", instance, "password");
        let password = secrets.get(&key).ok().flatten();
        Self::new(config, password)
    }

    /// Registers the event hook.
    pub fn with_events(mut self, hook: ObsEventHook) -> Self {
        self.shared = Arc::new(ObsShared {
            online: AtomicBool::new(false),
            state: Mutex::new(ObsState::default()),
            events: Some(hook),
        });
        self
    }

    /// Registers the confirmation hook used in confirm mode.
    pub fn with_confirm(mut self, hook: ObsConfirmHook) -> Self {
        self.confirm = Some(hook);
        self
    }

    /// Registers the hook that persists journalled writes.
    pub fn with_journal_hook(mut self, hook: ObsJournalHook) -> Self {
        self.on_journal = Some(hook);
        self
    }

    /// The configuration of this client.
    pub fn config(&self) -> &ObsConfig {
        &self.config
    }

    /// Changes the write mode of an existing connection.
    pub fn set_write_mode(&self, mode: ObsWriteMode) {
        *self
            .write_mode
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = mode;
    }

    fn current_write_mode(&self) -> ObsWriteMode {
        *self
            .write_mode
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The revert journal of this client.
    pub fn journal(&self) -> &Arc<ObsRevertJournal> {
        &self.journal
    }

    /// Whether the socket is identified.
    pub fn is_online(&self) -> bool {
        self.shared.online.load(Ordering::SeqCst)
    }

    /// Opens the socket and waits for `identified`.
    pub fn open(&self) -> Result<(), ObsError> {
        if self.is_online() {
            return Ok(());
        }
        let (commands, receiver) = mpsc::channel(COMMAND_CAPACITY);
        let (ready_tx, ready_rx) = std_mpsc::channel();
        let stop = StopSignal::new();
        let shared = self.shared.clone();
        let url = self.config.url.clone();
        let password = self.password.clone();
        let background = spawn_background(stop, async move {
            run_socket(url, password, shared, receiver, ready_tx).await;
        })
        .map_err(ObsError::Transport)?;
        match ready_rx.recv_timeout(HANDSHAKE_TIMEOUT) {
            Ok(Ok(())) => {
                let mut guard = self.connection.lock().unwrap_or_else(|p| p.into_inner());
                *guard = Some(ObsConnection {
                    commands,
                    background,
                });
                Ok(())
            }
            Ok(Err(error)) => {
                background.stop();
                Err(error)
            }
            Err(_) => {
                background.stop();
                Err(ObsError::Offline)
            }
        }
    }

    /// Closes the socket.
    pub fn disconnect(&self) {
        let connection = self
            .connection
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take();
        if let Some(connection) = connection {
            connection.background.stop();
        }
        self.shared.online.store(false, Ordering::SeqCst);
    }

    /// Sends one allowlisted request and waits for its answer.
    pub fn request(&self, request: ObsRequest, data: Value) -> Result<Value, ObsError> {
        if request.is_write() || request == ObsRequest::GetInputSettings {
            return Err(ObsError::WriteNotAllowed);
        }
        self.send_request(request, data)
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn placement_request(
        &self,
        request: ObsRequest,
        data: Value,
    ) -> Result<Value, ObsError> {
        match request {
            ObsRequest::GetInputSettings | ObsRequest::GetVideoSettings => (),
            ObsRequest::CreateInput
            | ObsRequest::SetSceneItemTransform
            | ObsRequest::SetSceneItemIndex
            | ObsRequest::SetSceneItemEnabled => {
                if self.current_write_mode() == ObsWriteMode::ReadOnly || !self.writes.try_acquire()
                {
                    return Err(ObsError::WriteNotAllowed);
                }
            }
            _ => return Err(ObsError::WriteNotAllowed),
        }
        self.send_request(request, data)
    }

    /// Stops the active stream; the irreversible write is never journalled or retried.
    pub fn stop_stream(&self) -> Result<ObsResult, ObsError> {
        if !self.is_online() {
            return Ok(ObsResult::Offline);
        }
        if self.current_write_mode() == ObsWriteMode::ReadOnly {
            return Ok(ObsResult::Rejected {
                reason: "the instance is read only".to_string(),
            });
        }
        match self.stream_status() {
            Ok(status) => {
                let active = status
                    .get("outputActive")
                    .and_then(|value| value.as_bool())
                    .unwrap_or(false);
                if !active {
                    return Ok(ObsResult::Rejected {
                        reason: "the stream is not active".to_string(),
                    });
                }
            }
            Err(ObsError::Offline) => return Ok(ObsResult::Offline),
            Err(ObsError::Rejected(reason)) => return Ok(ObsResult::Rejected { reason }),
            Err(error) => return Err(error),
        }
        if !self.writes.try_acquire() {
            return Ok(ObsResult::RateLimited);
        }
        if self.current_write_mode() == ObsWriteMode::Confirm {
            let entry = ObsWrite {
                target: "stream".to_string(),
                operation: "stream.stop".to_string(),
                before: "true".to_string(),
                after: "false".to_string(),
            };
            let confirmed = match &self.confirm {
                Some(hook) => hook(&entry),
                None => false,
            };
            if !confirmed {
                return Ok(ObsResult::Rejected {
                    reason: "the write was not confirmed".to_string(),
                });
            }
        }
        match self.send_request(ObsRequest::StopStream, json!({})) {
            Ok(_) => {
                self.shared.lock().streaming = false;
                Ok(ObsResult::Applied)
            }
            Err(ObsError::Rejected(reason)) => Ok(ObsResult::Rejected { reason }),
            Err(error) => Err(error),
        }
    }

    fn send_request(&self, request: ObsRequest, data: Value) -> Result<Value, ObsError> {
        if !self.is_online() {
            return Err(ObsError::Offline);
        }
        if !request.is_write() && !self.reads.try_acquire() {
            return Err(ObsError::Rejected(
                "the read rate limit is reached".to_string(),
            ));
        }
        let guard = self
            .connection
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let connection = guard.as_ref().ok_or(ObsError::Offline)?;
        let (reply, answer) = std_mpsc::channel();
        connection
            .commands
            .try_send(ObsCommand::Request {
                request,
                data,
                reply,
            })
            .map_err(|_| ObsError::Offline)?;
        match answer.recv_timeout(REQUEST_TIMEOUT) {
            Ok(result) => result,
            Err(std_mpsc::RecvTimeoutError::Timeout) => {
                Err(ObsError::Transport("the obs request timed out".to_string()))
            }
            Err(_) => Err(ObsError::Offline),
        }
    }

    /// The items of one scene.
    pub fn scene_items(&self, scene: &str) -> Result<Vec<Value>, ObsError> {
        let data = self.request(ObsRequest::GetSceneItemList, json!({ "sceneName": scene }))?;
        Ok(data
            .get("sceneItems")
            .and_then(|items| items.as_array())
            .cloned()
            .unwrap_or_default())
    }

    /// Whether one input is muted.
    pub fn input_muted(&self, input: &str) -> Result<bool, ObsError> {
        let data = self.request(ObsRequest::GetInputMute, json!({ "inputName": input }))?;
        Ok(data
            .get("inputMuted")
            .and_then(|value| value.as_bool())
            .unwrap_or(false))
    }

    /// The volume multiplier of one input.
    pub fn input_volume(&self, input: &str) -> Result<f32, ObsError> {
        let data = self.request(ObsRequest::GetInputVolume, json!({ "inputName": input }))?;
        Ok(data
            .get("inputVolumeMul")
            .and_then(|value| value.as_f64())
            .unwrap_or(1.0) as f32)
    }

    /// The filters of one source.
    pub fn source_filters(&self, source: &str) -> Result<Vec<Value>, ObsError> {
        let data = self.request(
            ObsRequest::GetSourceFilterList,
            json!({ "sourceName": source }),
        )?;
        Ok(data
            .get("filters")
            .and_then(|filters| filters.as_array())
            .cloned()
            .unwrap_or_default())
    }

    /// The raw stream status.
    pub fn stream_status(&self) -> Result<Value, ObsError> {
        self.request(ObsRequest::GetStreamStatus, json!({}))
    }

    /// The raw record status.
    pub fn record_status(&self) -> Result<Value, ObsError> {
        self.request(ObsRequest::GetRecordStatus, json!({}))
    }

    /// Enables or disables one scene item.
    pub fn set_scene_item_enabled(
        &self,
        scene: &str,
        item_id: i64,
        enabled: bool,
    ) -> Result<ObsResult, ObsError> {
        let before = self
            .request(
                ObsRequest::GetSceneItemEnabled,
                json!({ "sceneName": scene, "sceneItemId": item_id }),
            )
            .ok()
            .and_then(|data| {
                data.get("sceneItemEnabled")
                    .and_then(|value| value.as_bool())
            })
            .unwrap_or(false);
        self.write(
            "scene.item.enabled",
            &format!("{scene}#{item_id}"),
            ObsRequest::SetSceneItemEnabled,
            json!({ "sceneName": scene, "sceneItemId": item_id, "sceneItemEnabled": enabled }),
            before.to_string(),
            enabled.to_string(),
        )
    }

    /// Reverts the newest journalled write.
    pub fn revert_last(&self) -> Result<ObsResult, ObsError> {
        let entries = self.journal.entries();
        let Some(write) = entries.last().cloned() else {
            return Ok(ObsResult::Rejected {
                reason: "the revert journal is empty".to_string(),
            });
        };
        self.revert_write(&write)
    }

    /// Reverts one journalled write by position.
    pub fn revert(&self, index: usize) -> Result<ObsResult, ObsError> {
        let Some(write) = self.journal.get(index) else {
            return Ok(ObsResult::Rejected {
                reason: "the revert journal has no such write".to_string(),
            });
        };
        self.revert_write(&write)
    }

    fn revert_write(&self, write: &ObsWrite) -> Result<ObsResult, ObsError> {
        if !self.is_online() {
            return Ok(ObsResult::Offline);
        }
        if self.current_write_mode() == ObsWriteMode::ReadOnly {
            return Ok(ObsResult::Rejected {
                reason: "the instance is read only".to_string(),
            });
        }
        if !self.writes.try_acquire() {
            return Ok(ObsResult::RateLimited);
        }
        let (request, data) = match revert_request(write) {
            Some(pair) => pair,
            None => {
                return Ok(ObsResult::Rejected {
                    reason: "the journalled write cannot be reverted".to_string(),
                });
            }
        };
        match self.send_request(request, data) {
            Ok(_) => Ok(ObsResult::Applied),
            Err(ObsError::Rejected(reason)) => Ok(ObsResult::Rejected { reason }),
            Err(error) => Err(error),
        }
    }

    fn write(
        &self,
        operation: &str,
        target: &str,
        request: ObsRequest,
        data: Value,
        before: String,
        after: String,
    ) -> Result<ObsResult, ObsError> {
        if !self.is_online() {
            return Ok(ObsResult::Offline);
        }
        if self.current_write_mode() == ObsWriteMode::ReadOnly {
            return Ok(ObsResult::Rejected {
                reason: "the instance is read only".to_string(),
            });
        }
        if !self.writes.try_acquire() {
            return Ok(ObsResult::RateLimited);
        }
        let entry = ObsWrite {
            target: target.to_string(),
            operation: operation.to_string(),
            before,
            after,
        };
        if self.current_write_mode() == ObsWriteMode::Confirm {
            let confirmed = match &self.confirm {
                Some(hook) => hook(&entry),
                None => false,
            };
            if !confirmed {
                return Ok(ObsResult::Rejected {
                    reason: "the write was not confirmed".to_string(),
                });
            }
        }
        match self.send_request(request, data) {
            Ok(_) => {
                self.journal.record(entry.clone());
                if let Some(hook) = &self.on_journal {
                    hook(&entry);
                }
                Ok(ObsResult::Applied)
            }
            Err(ObsError::Rejected(reason)) => Ok(ObsResult::Rejected { reason }),
            Err(error) => Err(error),
        }
    }

    fn read_state(&self) -> Result<ObsState, ObsError> {
        let scenes = self
            .request(ObsRequest::GetSceneList, json!({}))
            .ok()
            .and_then(|data| {
                data.get("scenes")
                    .and_then(|scenes| scenes.as_array())
                    .map(|scenes| {
                        scenes
                            .iter()
                            .filter_map(|scene| {
                                scene.get("sceneName").and_then(|name| name.as_str())
                            })
                            .map(|name| name.to_string())
                            .collect::<Vec<_>>()
                    })
            })
            .unwrap_or_default();
        let current_scene = self
            .request(ObsRequest::GetCurrentProgramScene, json!({}))
            .ok()
            .and_then(|data| {
                data.get("currentProgramSceneName")
                    .and_then(|name| name.as_str())
                    .map(|name| name.to_string())
            });
        let inputs = self
            .request(ObsRequest::GetInputList, json!({}))
            .ok()
            .and_then(|data| {
                data.get("inputs")
                    .and_then(|inputs| inputs.as_array())
                    .map(|inputs| {
                        inputs
                            .iter()
                            .filter_map(|input| {
                                input.get("inputName").and_then(|name| name.as_str())
                            })
                            .map(|name| name.to_string())
                            .collect::<Vec<_>>()
                    })
            })
            .unwrap_or_default();
        let streaming = self
            .request(ObsRequest::GetStreamStatus, json!({}))
            .ok()
            .and_then(|data| data.get("outputActive").and_then(|value| value.as_bool()))
            .unwrap_or(false);
        let recording = self
            .request(ObsRequest::GetRecordStatus, json!({}))
            .ok()
            .and_then(|data| data.get("outputActive").and_then(|value| value.as_bool()))
            .unwrap_or(false);
        Ok(ObsState {
            scenes,
            current_scene,
            inputs,
            streaming,
            recording,
        })
    }
}

impl ObsClient for ObsWebSocketClient {
    fn connect(&self) -> Result<ObsState, ObsError> {
        self.open()?;
        self.state()
    }

    fn state(&self) -> Result<ObsState, ObsError> {
        if !self.is_online() {
            return Ok(ObsState::default());
        }
        match self.read_state() {
            Ok(state) => {
                *self.shared.lock() = state.clone();
                Ok(state)
            }
            Err(ObsError::Offline) => Ok(ObsState::default()),
            Err(error) => Err(error),
        }
    }

    fn switch_scene(&self, scene: &str) -> Result<ObsResult, ObsError> {
        let before = self
            .request(ObsRequest::GetCurrentProgramScene, json!({}))
            .ok()
            .and_then(|data| {
                data.get("currentProgramSceneName")
                    .and_then(|name| name.as_str())
                    .map(|name| name.to_string())
            })
            .unwrap_or_default();
        let result = self.write(
            "scene.switch",
            scene,
            ObsRequest::SetCurrentProgramScene,
            json!({ "sceneName": scene }),
            before,
            scene.to_string(),
        )?;
        if result == ObsResult::Applied {
            self.shared.lock().current_scene = Some(scene.to_string());
        }
        Ok(result)
    }

    fn set_input_muted(&self, input: &str, muted: bool) -> Result<ObsResult, ObsError> {
        let before = self.input_muted(input).unwrap_or(false);
        self.write(
            "input.mute",
            input,
            ObsRequest::SetInputMute,
            json!({ "inputName": input, "inputMuted": muted }),
            before.to_string(),
            muted.to_string(),
        )
    }

    fn set_input_volume(&self, input: &str, volume: f32) -> Result<ObsResult, ObsError> {
        let before = self.input_volume(input).unwrap_or(1.0);
        let volume = volume.clamp(0.0, 20.0);
        self.write(
            "input.volume",
            input,
            ObsRequest::SetInputVolume,
            json!({ "inputName": input, "inputVolumeMul": volume }),
            format!("{before:.4}"),
            format!("{volume:.4}"),
        )
    }

    fn set_filter_enabled(&self, filter: &str, enabled: bool) -> Result<ObsResult, ObsError> {
        let (source, filter_name) = match filter.split_once('/') {
            Some((source, name)) => (source.to_string(), name.to_string()),
            None => {
                let scene = self.shared.lock().current_scene.clone().unwrap_or_default();
                (scene, filter.to_string())
            }
        };
        let before = self
            .request(
                ObsRequest::GetSourceFilter,
                json!({ "sourceName": source, "filterName": filter_name }),
            )
            .ok()
            .and_then(|data| data.get("filterEnabled").and_then(|value| value.as_bool()))
            .unwrap_or(false);
        self.write(
            "filter.enabled",
            &format!("{source}/{filter_name}"),
            ObsRequest::SetSourceFilterEnabled,
            json!({
                "sourceName": source,
                "filterName": filter_name,
                "filterEnabled": enabled,
            }),
            before.to_string(),
            enabled.to_string(),
        )
    }

    fn read_input_muted(&self, input: &str) -> Result<bool, ObsError> {
        ObsWebSocketClient::input_muted(self, input)
    }

    fn read_input_volume(&self, input: &str) -> Result<f32, ObsError> {
        ObsWebSocketClient::input_volume(self, input)
    }

    fn read_filter_enabled(&self, source: &str, filter: &str) -> Result<bool, ObsError> {
        let data = self.request(
            ObsRequest::GetSourceFilter,
            json!({ "sourceName": source, "filterName": filter }),
        )?;
        Ok(data
            .get("filterEnabled")
            .and_then(|value| value.as_bool())
            .unwrap_or(false))
    }

    fn read_scene_item_enabled(&self, scene: &str, item_id: i64) -> Result<bool, ObsError> {
        let data = self.request(
            ObsRequest::GetSceneItemEnabled,
            json!({ "sceneName": scene, "sceneItemId": item_id }),
        )?;
        Ok(data
            .get("sceneItemEnabled")
            .and_then(|value| value.as_bool())
            .unwrap_or(false))
    }

    fn set_scene_item_enabled(
        &self,
        scene: &str,
        item_id: i64,
        enabled: bool,
    ) -> Result<ObsResult, ObsError> {
        ObsWebSocketClient::set_scene_item_enabled(self, scene, item_id, enabled)
    }

    fn stop_stream(&self) -> Result<ObsResult, ObsError> {
        ObsWebSocketClient::stop_stream(self)
    }

    fn revert_write(&self, write: &ObsWrite) -> Result<ObsResult, ObsError> {
        ObsWebSocketClient::revert_write(self, write)
    }
}

impl Drop for ObsWebSocketClient {
    fn drop(&mut self) {
        self.disconnect();
    }
}

/// The obs-websocket 5 authentication string of a password, salt and challenge.
pub fn auth_string(password: &str, salt: &str, challenge: &str) -> String {
    let mut secret_hasher = Sha256::new();
    secret_hasher.update(password.as_bytes());
    secret_hasher.update(salt.as_bytes());
    let secret = base64::engine::general_purpose::STANDARD.encode(secret_hasher.finalize());
    let mut auth_hasher = Sha256::new();
    auth_hasher.update(secret.as_bytes());
    auth_hasher.update(challenge.as_bytes());
    base64::engine::general_purpose::STANDARD.encode(auth_hasher.finalize())
}

/// The request that puts one journalled write back.
fn revert_request(write: &ObsWrite) -> Option<(ObsRequest, Value)> {
    match write.operation.as_str() {
        "scene.switch" => Some((
            ObsRequest::SetCurrentProgramScene,
            json!({ "sceneName": write.before }),
        )),
        "scene.item.enabled" => {
            let (scene, item) = write.target.split_once('#')?;
            let item_id: i64 = item.parse().ok()?;
            let enabled: bool = write.before.parse().ok()?;
            Some((
                ObsRequest::SetSceneItemEnabled,
                json!({ "sceneName": scene, "sceneItemId": item_id, "sceneItemEnabled": enabled }),
            ))
        }
        "input.mute" => {
            let muted: bool = write.before.parse().ok()?;
            Some((
                ObsRequest::SetInputMute,
                json!({ "inputName": write.target, "inputMuted": muted }),
            ))
        }
        "input.volume" => {
            let volume: f32 = write.before.parse().ok()?;
            Some((
                ObsRequest::SetInputVolume,
                json!({ "inputName": write.target, "inputVolumeMul": volume }),
            ))
        }
        "filter.enabled" => {
            let (source, filter) = write.target.split_once('/')?;
            let enabled: bool = write.before.parse().ok()?;
            Some((
                ObsRequest::SetSourceFilterEnabled,
                json!({
                    "sourceName": source,
                    "filterName": filter,
                    "filterEnabled": enabled,
                }),
            ))
        }
        _ => None,
    }
}

/// Reads the next JSON message of the socket.
async fn next_json(socket: &mut Socket) -> Result<Value, ObsError> {
    while let Some(message) = socket.next().await {
        match message {
            Ok(Message::Text(text)) => {
                return serde_json::from_str::<Value>(text.as_str()).map_err(|error| {
                    ObsError::Transport(format!("the obs message is not json: {error}"))
                });
            }
            Ok(Message::Ping(payload)) => {
                let _ = socket.send(Message::Pong(payload)).await;
            }
            Ok(Message::Close(_)) => return Err(ObsError::Offline),
            Ok(_) => continue,
            Err(error) => {
                return Err(ObsError::Transport(format!(
                    "the obs socket failed: {error}"
                )));
            }
        }
    }
    Err(ObsError::Offline)
}

/// Sends one JSON message.
async fn send_json(socket: &mut Socket, payload: &Value) -> Result<(), ObsError> {
    socket
        .send(Message::text(payload.to_string()))
        .await
        .map_err(|error| ObsError::Transport(format!("sending to obs failed: {error}")))
}

/// Owns the socket: handshake, requests, answers and events until the stop signal.
async fn run_socket(
    url: String,
    password: Option<String>,
    shared: Arc<ObsShared>,
    mut commands: mpsc::Receiver<ObsCommand>,
    ready: std_mpsc::Sender<Result<(), ObsError>>,
) {
    let (mut socket, _) = match tokio_tungstenite::connect_async(url.as_str()).await {
        Ok(connected) => connected,
        Err(error) => {
            let _ = ready.send(Err(ObsError::Transport(format!(
                "connecting to obs failed: {error}"
            ))));
            return;
        }
    };
    let hello = match next_json(&mut socket).await {
        Ok(hello) => hello,
        Err(error) => {
            let _ = ready.send(Err(error));
            return;
        }
    };
    if hello.get("op").and_then(|op| op.as_u64()) != Some(0) {
        let _ = ready.send(Err(ObsError::Transport(
            "obs did not send a hello".to_string(),
        )));
        return;
    }
    let mut identify = json!({ "rpcVersion": 1, "eventSubscriptions": EVENT_SUBSCRIPTIONS });
    if let Some(authentication) = hello.get("d").and_then(|data| data.get("authentication")) {
        let salt = authentication
            .get("salt")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        let challenge = authentication
            .get("challenge")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        let Some(password) = password.as_deref() else {
            let _ = ready.send(Err(ObsError::Rejected(
                "obs asks for a password and none is stored".to_string(),
            )));
            return;
        };
        identify["authentication"] = json!(auth_string(password, salt, challenge));
    }
    if let Err(error) = send_json(&mut socket, &json!({ "op": 1, "d": identify })).await {
        let _ = ready.send(Err(error));
        return;
    }
    match next_json(&mut socket).await {
        Ok(message) if message.get("op").and_then(|op| op.as_u64()) == Some(2) => {}
        Ok(_) => {
            let _ = ready.send(Err(ObsError::Rejected(
                "obs did not identify the client".to_string(),
            )));
            return;
        }
        Err(error) => {
            let _ = ready.send(Err(error));
            return;
        }
    }
    shared.online.store(true, Ordering::SeqCst);
    let _ = ready.send(Ok(()));

    let mut pending: HashMap<String, std_mpsc::Sender<Result<Value, ObsError>>> = HashMap::new();
    loop {
        tokio::select! {
            message = socket.next() => {
                match message {
                    Some(Ok(Message::Text(text))) => {
                        let Ok(payload) = serde_json::from_str::<Value>(text.as_str()) else { continue };
                        match payload.get("op").and_then(|op| op.as_u64()) {
                            Some(5) => handle_event(&shared, &payload),
                            Some(7) => handle_response(&mut pending, &payload),
                            _ => {}
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        let _ = socket.send(Message::Pong(payload)).await;
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    Some(Ok(_)) => continue,
                }
            }
            command = commands.recv() => {
                let Some(ObsCommand::Request { request, data, reply }) = command else { break };
                let request_id = uuid::Uuid::new_v4().to_string();
                let mut request_payload = json!({
                    "requestType": request.wire_name(),
                    "requestId": request_id,
                });
                if request != ObsRequest::StopStream && !data.is_null() {
                    request_payload["requestData"] = data;
                }
                let payload = json!({ "op": 6, "d": request_payload });
                pending.insert(request_id, reply);
                if send_json(&mut socket, &payload).await.is_err() {
                    break;
                }
            }
        }
    }
    shared.online.store(false, Ordering::SeqCst);
    for (_, reply) in pending.drain() {
        let _ = reply.send(Err(ObsError::Offline));
    }
}

/// Routes one response to the caller that waits for it.
fn handle_response(
    pending: &mut HashMap<String, std_mpsc::Sender<Result<Value, ObsError>>>,
    payload: &Value,
) {
    let Some(data) = payload.get("d") else { return };
    let Some(request_id) = data.get("requestId").and_then(|value| value.as_str()) else {
        return;
    };
    let Some(reply) = pending.remove(request_id) else {
        return;
    };
    let status = data
        .get("requestStatus")
        .or_else(|| data.get("responseStatus"));
    let ok = status
        .and_then(|status| status.get("result"))
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let answer = if ok {
        Ok(data.get("responseData").cloned().unwrap_or(Value::Null))
    } else {
        let reason = status
            .and_then(|status| status.get("comment"))
            .and_then(|value| value.as_str())
            .map(|comment| comment.to_string())
            .unwrap_or_else(|| {
                let code = status
                    .and_then(|status| status.get("code"))
                    .and_then(|value| value.as_u64())
                    .unwrap_or(0);
                format!("obs returned code {code}")
            });
        Err(ObsError::Rejected(reason))
    };
    let _ = reply.send(answer);
}

/// Updates the cached state from one event and hands it to the hook.
fn handle_event(shared: &Arc<ObsShared>, payload: &Value) {
    let Some(data) = payload.get("d") else { return };
    let event_type = data
        .get("eventType")
        .and_then(|value| value.as_str())
        .unwrap_or_default()
        .to_string();
    let event_data = data.get("eventData").cloned().unwrap_or(Value::Null);
    {
        let mut state = shared.lock();
        match event_type.as_str() {
            PROGRAM_SCENE_CHANGED => {
                state.current_scene = event_data
                    .get("sceneName")
                    .and_then(|value| value.as_str())
                    .map(|name| name.to_string());
            }
            SCENE_LIST_CHANGED => {
                state.scenes = event_data
                    .get("scenes")
                    .and_then(|scenes| scenes.as_array())
                    .map(|scenes| {
                        scenes
                            .iter()
                            .filter_map(|scene| {
                                scene.get("sceneName").and_then(|name| name.as_str())
                            })
                            .map(|name| name.to_string())
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
            }
            STREAM_STATE_CHANGED => {
                state.streaming = event_data
                    .get("outputActive")
                    .and_then(|value| value.as_bool())
                    .unwrap_or(false);
            }
            RECORD_STATE_CHANGED => {
                state.recording = event_data
                    .get("outputActive")
                    .and_then(|value| value.as_bool())
                    .unwrap_or(false);
            }
            _ => {}
        }
    }
    if let Some(hook) = &shared.events {
        hook(&ObsEvent {
            event_type,
            intent: data
                .get("eventIntent")
                .and_then(|value| value.as_u64())
                .unwrap_or(0),
            data: event_data,
        });
    }
}

/// A deterministic in-memory studio for test mode and previews.
pub struct FakeObsClient {
    #[cfg(feature = "test-tooling")]
    stop_counts: Mutex<(u64, u64)>,
    config: ObsConfig,
    state: Mutex<ObsState>,
    inputs: Mutex<BTreeMap<String, (bool, f32)>>,
    filters: Mutex<BTreeMap<String, bool>>,
    items: Mutex<BTreeMap<String, bool>>,
    journal: Arc<ObsRevertJournal>,
    offline: AtomicBool,
}

impl std::fmt::Debug for FakeObsClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FakeObsClient")
            .field("config", &self.config)
            .field("offline", &self.offline.load(Ordering::SeqCst))
            .finish()
    }
}

impl FakeObsClient {
    /// Builds a studio with two scenes and two inputs.
    pub fn new(config: ObsConfig) -> Self {
        let mut inputs = BTreeMap::new();
        inputs.insert("Microphone".to_string(), (false, 1.0));
        inputs.insert("Desktop".to_string(), (true, 0.5));
        let mut filters = BTreeMap::new();
        filters.insert("Scene/Blur".to_string(), false);
        let mut items = BTreeMap::new();
        items.insert("Scene#1".to_string(), true);
        Self {
            #[cfg(feature = "test-tooling")]
            stop_counts: Mutex::default(),
            config,
            state: Mutex::new(ObsState {
                scenes: vec!["Scene".to_string(), "Break".to_string()],
                current_scene: Some("Scene".to_string()),
                inputs: vec!["Microphone".to_string(), "Desktop".to_string()],
                streaming: false,
                recording: false,
            }),
            inputs: Mutex::new(inputs),
            filters: Mutex::new(filters),
            items: Mutex::new(items),
            journal: Arc::new(ObsRevertJournal::new()),
            offline: AtomicBool::new(false),
        }
    }

    /// The revert journal of the fake studio.
    pub fn journal(&self) -> &Arc<ObsRevertJournal> {
        &self.journal
    }

    /// Switches the fake studio offline or online.
    pub fn set_offline(&self, offline: bool) {
        self.offline.store(offline, Ordering::SeqCst);
    }

    #[cfg(feature = "test-tooling")]
    pub fn stop_counts(&self) -> (u64, u64) {
        *self.stop_counts.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Marks the fake stream active or inactive.
    pub fn set_streaming(&self, streaming: bool) {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .streaming = streaming;
    }

    /// Whether one scene item is enabled.
    pub fn item_enabled(&self, scene: &str, item_id: i64) -> bool {
        self.items
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(&format!("{scene}#{item_id}"))
            .copied()
            .unwrap_or(false)
    }

    /// Enables or disables one scene item.
    pub fn set_item_enabled(&self, scene: &str, item_id: i64, enabled: bool) {
        self.items
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(format!("{scene}#{item_id}"), enabled);
    }

    /// Whether one input is muted.
    pub fn input_muted(&self, input: &str) -> bool {
        self.inputs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(input)
            .map(|state| state.0)
            .unwrap_or(false)
    }

    /// The volume of one input.
    pub fn input_volume(&self, input: &str) -> f32 {
        self.inputs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(input)
            .map(|state| state.1)
            .unwrap_or(1.0)
    }

    fn guard_write(&self) -> Option<ObsResult> {
        if self.offline.load(Ordering::SeqCst) {
            return Some(ObsResult::Offline);
        }
        if self.config.write_mode == ObsWriteMode::ReadOnly {
            return Some(ObsResult::Rejected {
                reason: "the instance is read only".to_string(),
            });
        }
        None
    }
}

impl ObsClient for FakeObsClient {
    fn connect(&self) -> Result<ObsState, ObsError> {
        if self.offline.load(Ordering::SeqCst) {
            return Err(ObsError::Offline);
        }
        self.state()
    }

    fn state(&self) -> Result<ObsState, ObsError> {
        if self.offline.load(Ordering::SeqCst) {
            return Ok(ObsState::default());
        }
        Ok(self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone())
    }

    fn switch_scene(&self, scene: &str) -> Result<ObsResult, ObsError> {
        if let Some(result) = self.guard_write() {
            return Ok(result);
        }
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !state.scenes.iter().any(|known| known == scene) {
            return Ok(ObsResult::Rejected {
                reason: format!("obs has no scene named {scene}"),
            });
        }
        let before = state.current_scene.clone().unwrap_or_default();
        state.current_scene = Some(scene.to_string());
        self.journal.record(ObsWrite {
            target: scene.to_string(),
            operation: "scene.switch".to_string(),
            before,
            after: scene.to_string(),
        });
        Ok(ObsResult::Applied)
    }

    fn set_input_muted(&self, input: &str, muted: bool) -> Result<ObsResult, ObsError> {
        if let Some(result) = self.guard_write() {
            return Ok(result);
        }
        let mut inputs = self
            .inputs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(entry) = inputs.get_mut(input) else {
            return Ok(ObsResult::Rejected {
                reason: format!("obs has no input named {input}"),
            });
        };
        let before = entry.0;
        entry.0 = muted;
        self.journal.record(ObsWrite {
            target: input.to_string(),
            operation: "input.mute".to_string(),
            before: before.to_string(),
            after: muted.to_string(),
        });
        Ok(ObsResult::Applied)
    }

    fn set_input_volume(&self, input: &str, volume: f32) -> Result<ObsResult, ObsError> {
        if let Some(result) = self.guard_write() {
            return Ok(result);
        }
        let mut inputs = self
            .inputs
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(entry) = inputs.get_mut(input) else {
            return Ok(ObsResult::Rejected {
                reason: format!("obs has no input named {input}"),
            });
        };
        let before = entry.1;
        let volume = volume.clamp(0.0, 20.0);
        entry.1 = volume;
        self.journal.record(ObsWrite {
            target: input.to_string(),
            operation: "input.volume".to_string(),
            before: format!("{before:.4}"),
            after: format!("{volume:.4}"),
        });
        Ok(ObsResult::Applied)
    }

    fn set_filter_enabled(&self, filter: &str, enabled: bool) -> Result<ObsResult, ObsError> {
        if let Some(result) = self.guard_write() {
            return Ok(result);
        }
        let key = match filter.split_once('/') {
            Some((source, name)) => format!("{source}/{name}"),
            None => {
                let scene = self
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .current_scene
                    .clone()
                    .unwrap_or_default();
                format!("{scene}/{filter}")
            }
        };
        let mut filters = self
            .filters
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let before = filters.insert(key.clone(), enabled).unwrap_or(false);
        self.journal.record(ObsWrite {
            target: key,
            operation: "filter.enabled".to_string(),
            before: before.to_string(),
            after: enabled.to_string(),
        });
        Ok(ObsResult::Applied)
    }

    fn read_input_muted(&self, input: &str) -> Result<bool, ObsError> {
        Ok(self.input_muted(input))
    }

    fn read_input_volume(&self, input: &str) -> Result<f32, ObsError> {
        Ok(self.input_volume(input))
    }

    fn read_filter_enabled(&self, source: &str, filter: &str) -> Result<bool, ObsError> {
        Ok(self
            .filters
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(&format!("{source}/{filter}"))
            .copied()
            .unwrap_or(false))
    }

    fn read_scene_item_enabled(&self, scene: &str, item_id: i64) -> Result<bool, ObsError> {
        Ok(self.item_enabled(scene, item_id))
    }

    fn set_scene_item_enabled(
        &self,
        scene: &str,
        item_id: i64,
        enabled: bool,
    ) -> Result<ObsResult, ObsError> {
        if let Some(result) = self.guard_write() {
            return Ok(result);
        }
        let before = self.item_enabled(scene, item_id);
        self.set_item_enabled(scene, item_id, enabled);
        self.journal.record(ObsWrite {
            target: format!("{scene}#{item_id}"),
            operation: "scene.item.enabled".to_string(),
            before: before.to_string(),
            after: enabled.to_string(),
        });
        Ok(ObsResult::Applied)
    }

    fn stop_stream(&self) -> Result<ObsResult, ObsError> {
        #[cfg(feature = "test-tooling")]
        let mut counts = self.stop_counts.lock().unwrap_or_else(|e| e.into_inner());
        #[cfg(feature = "test-tooling")]
        {
            counts.0 += 1;
        }
        if let Some(result) = self.guard_write() {
            return Ok(result);
        }
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !state.streaming {
            return Ok(ObsResult::Rejected {
                reason: "the stream is not active".to_string(),
            });
        }
        state.streaming = false;
        #[cfg(feature = "test-tooling")]
        {
            counts.1 += 1;
        }
        Ok(ObsResult::Applied)
    }

    fn revert_write(&self, write: &ObsWrite) -> Result<ObsResult, ObsError> {
        if self.offline.load(Ordering::SeqCst) {
            return Ok(ObsResult::Offline);
        }
        match write.operation.as_str() {
            "scene.switch" => {
                let mut state = self
                    .state
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                if !state.scenes.iter().any(|scene| scene == &write.before) {
                    return Ok(ObsResult::Rejected {
                        reason: format!("obs has no scene named {}", write.before),
                    });
                }
                state.current_scene = Some(write.before.clone());
                Ok(ObsResult::Applied)
            }
            "scene.item.enabled" => {
                let Some((scene, item)) = write.target.split_once('#') else {
                    return Ok(ObsResult::Rejected {
                        reason: "the journalled write cannot be reverted".to_string(),
                    });
                };
                let Ok(item_id) = item.parse::<i64>() else {
                    return Ok(ObsResult::Rejected {
                        reason: "the journalled write cannot be reverted".to_string(),
                    });
                };
                let Ok(enabled) = write.before.parse::<bool>() else {
                    return Ok(ObsResult::Rejected {
                        reason: "the journalled write cannot be reverted".to_string(),
                    });
                };
                self.set_item_enabled(scene, item_id, enabled);
                Ok(ObsResult::Applied)
            }
            "input.mute" => {
                let Ok(muted) = write.before.parse::<bool>() else {
                    return Ok(ObsResult::Rejected {
                        reason: "the journalled write cannot be reverted".to_string(),
                    });
                };
                let mut inputs = self
                    .inputs
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let Some(entry) = inputs.get_mut(&write.target) else {
                    return Ok(ObsResult::Rejected {
                        reason: format!("obs has no input named {}", write.target),
                    });
                };
                entry.0 = muted;
                Ok(ObsResult::Applied)
            }
            "input.volume" => {
                let Ok(volume) = write.before.parse::<f32>() else {
                    return Ok(ObsResult::Rejected {
                        reason: "the journalled write cannot be reverted".to_string(),
                    });
                };
                let mut inputs = self
                    .inputs
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                let Some(entry) = inputs.get_mut(&write.target) else {
                    return Ok(ObsResult::Rejected {
                        reason: format!("obs has no input named {}", write.target),
                    });
                };
                entry.1 = volume;
                Ok(ObsResult::Applied)
            }
            "filter.enabled" => {
                let Ok(enabled) = write.before.parse::<bool>() else {
                    return Ok(ObsResult::Rejected {
                        reason: "the journalled write cannot be reverted".to_string(),
                    });
                };
                let mut filters = self
                    .filters
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                filters.insert(write.target.clone(), enabled);
                Ok(ObsResult::Applied)
            }
            _ => Ok(ObsResult::Rejected {
                reason: "the journalled write cannot be reverted".to_string(),
            }),
        }
    }
}
