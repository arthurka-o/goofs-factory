//! The bridge between the native window and the core: commands in, bounded snapshots out.
//! The window thread owns no database, workspace or socket; one background worker applies.

use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rune::Waker;
use serde_json::Value;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use crate::agent::service::AgentService;
use crate::agent::session::SessionKind;
use crate::goofs::manifest::{GoofOrigin, GoofRecord};
use crate::goofs::service::GoofService;
use crate::goofs::workspace::Workspace;
use crate::integrations::keychain::secret_key;
use crate::integrations::obs::{
    DEFAULT_OBS_URL, ObsClient, ObsConfig, ObsWebSocketClient, ObsWriteMode,
};
use crate::integrations::twitch::{
    DEFAULT_OAUTH_URL, TWITCH_CLIENT_ID_ENV, TwitchError, TwitchOAuth, TwitchTokenStore, all_scopes,
};
use crate::storage::{SessionRecord, TwitchTokenMeta, now_ms};

use super::model::{
    self, CoreCtx, Focus, GoofRow, KEY_OBS_MODE, KEY_OBS_URL, KEY_THEME, KEY_TWITCH_IDENTITY,
    Probe, Snapshot,
};
use super::panel_host::{self, PanelEntry};

/// How long a library listing stays cached.
const LIBRARY_TTL_MS: i64 = 20_000;
/// How long a panel scan stays cached.
const PANEL_TTL_MS: i64 = 10_000;
/// How often the worker republishes the volatile rows.
const TICK: Duration = Duration::from_millis(1500);

/// Everything the window asks the core to do.
#[derive(Debug, Clone)]
pub enum Command {
    Refresh,
    Focus {
        session_id: Option<String>,
        goof_id: Option<String>,
        instance_id: Option<String>,
    },
    SetTheme(String),
    SetSetting {
        key: String,
        value: String,
    },
    CreateGoof {
        source_id: String,
    },
    GoofValidate {
        goof_id: String,
    },
    SessionCreate {
        title: String,
    },
    SessionSend {
        session_id: String,
        text: String,
        model: Option<String>,
    },
    SessionQueue {
        session_id: String,
        text: String,
    },
    SessionModel {
        session_id: String,
        model: String,
    },
    SessionSteer {
        session_id: String,
        text: String,
    },
    SessionCancel {
        session_id: String,
    },
    SessionApply {
        session_id: String,
    },
    ApprovalDecide {
        id: String,
        allow: bool,
    },
    CodemodeDecide {
        codemode_id: String,
        allow: bool,
    },
    CodemodeCancel {
        codemode_id: String,
    },
    SessionUndo {
        session_id: String,
        snapshot_id: String,
    },
    WorkspaceDiff {
        path: String,
    },
    SetByokKey {
        kind: String,
        vendor: String,
        account: String,
        key: String,
    },
    ObsConnect {
        url: String,
        password: Option<String>,
        write_mode: String,
    },
    ObsRefresh,
    TwitchConnect {
        identity: String,
    },
    TwitchPoll,
    TwitchDisconnect,
    PanelReload,
    PanelDecide {
        panel_id: String,
        granted: bool,
    },
    PanelWithdraw {
        panel_id: String,
    },
    PanelAction {
        panel_id: String,
        action_id: String,
        payload: Option<Value>,
    },
}

/// The level of a notice the window shows as a toast.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Level {
    Info,
    Success,
    Warning,
    Error,
}

/// Everything the core tells the window.
#[derive(Debug)]
pub enum Event {
    Snapshot(Box<Snapshot>),
    Notice {
        level: Level,
        title: String,
        detail: String,
    },
}

#[derive(Debug, Clone)]
struct Notice {
    level: Level,
    title: String,
    detail: String,
}

impl Notice {
    fn info(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            level: Level::Info,
            title: title.into(),
            detail: detail.into(),
        }
    }

    fn success(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            level: Level::Success,
            title: title.into(),
            detail: detail.into(),
        }
    }

    fn error(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            level: Level::Error,
            title: title.into(),
            detail: detail.into(),
        }
    }
}

type WakerSlot = Arc<Mutex<Option<Waker>>>;

/// A pending device authorization the user still has to confirm.
#[derive(Debug, Clone)]
struct PendingDevice {
    identity: String,
    device_code: String,
    user_code: String,
    verification_uri: String,
}

/// The background worker: the only place that reads the core.
struct Worker {
    ctx: CoreCtx,
    agent: Option<AgentService>,
    focus: Focus,
    probe: Probe,
    goofs: Vec<GoofRow>,
    goofs_at: i64,
    panels: Vec<PanelEntry>,
    panels_at: i64,
    pending: Option<PendingDevice>,
}

impl Worker {
    fn new(ctx: CoreCtx) -> Self {
        Self {
            ctx,
            agent: None,
            focus: Focus::default(),
            probe: Probe::default(),
            goofs: Vec::new(),
            goofs_at: 0,
            panels: Vec::new(),
            panels_at: 0,
            pending: None,
        }
    }

    /// Opens the agent lazily on the worker, never on the window thread.
    fn ensure_agent(&mut self) -> Result<AgentService, String> {
        if self.agent.is_none() {
            let built = match GoofService::new(&self.ctx.core) {
                Ok(goofs) => AgentService::with_goofs(&self.ctx.core, goofs)
                    .or_else(|_| AgentService::new(&self.ctx.core)),
                Err(_) => AgentService::new(&self.ctx.core),
            };
            self.agent = built.ok();
        }
        self.agent
            .clone()
            .ok_or_else(|| "the agent session service is unavailable".to_string())
    }

    fn invalidate(&mut self) {
        self.goofs_at = 0;
        self.panels_at = 0;
    }

    fn refresh(&mut self) -> Snapshot {
        let now = now_ms();
        if self.agent.is_none() {
            let _ = self.ensure_agent();
        }
        if now - self.goofs_at > LIBRARY_TTL_MS {
            self.goofs = model::load_library(&self.ctx);
            self.goofs_at = now;
        }
        if now - self.panels_at > PANEL_TTL_MS {
            self.panels = model::load_panels(&self.ctx);
            self.panels_at = now;
        }
        model::build(
            &self.ctx,
            &self.focus,
            &self.probe,
            self.goofs.clone(),
            self.panels.clone(),
        )
    }

    fn workspace(&self) -> Result<Workspace, String> {
        Workspace::open(&self.ctx.paths.workspace, self.ctx.builtin.clone())
            .map_err(|error| error.to_string())
    }

    fn apply(&mut self, command: Command) -> Vec<Notice> {
        match command {
            Command::Refresh => {
                self.invalidate();
                Vec::new()
            }
            Command::Focus {
                session_id,
                goof_id,
                instance_id,
            } => {
                self.focus = Focus {
                    session_id,
                    goof_id,
                    instance_id,
                };
                Vec::new()
            }
            Command::SetTheme(value) => self.set_setting(KEY_THEME, &value),
            Command::SetSetting { key, value } => self.set_setting(&key, &value),
            Command::CreateGoof { source_id } => self.create_goof(&source_id),
            Command::GoofValidate { goof_id } => self.validate_goof(&goof_id),
            Command::SessionCreate { title } => self.create_session(&title),
            Command::SessionSend {
                session_id,
                text,
                model,
            } => self.send_message(&session_id, &text, model),
            Command::SessionQueue { session_id, text } => self.queue_message(&session_id, &text),
            Command::SessionModel { session_id, model } => self.set_model(&session_id, &model),
            Command::SessionSteer { session_id, text } => self.steer(&session_id, &text),
            Command::SessionCancel { session_id } => self.cancel(&session_id),
            Command::SessionApply { session_id } => self.apply_session(&session_id),
            Command::ApprovalDecide { id, allow } => self.decide_approval(&id, allow),
            Command::CodemodeDecide { codemode_id, allow } => {
                self.decide_codemode(&codemode_id, allow)
            }
            Command::CodemodeCancel { codemode_id } => self.cancel_codemode(&codemode_id),
            Command::SessionUndo {
                session_id,
                snapshot_id,
            } => self.undo(&session_id, &snapshot_id),
            Command::WorkspaceDiff { path } => self.diff(&path),
            Command::SetByokKey {
                kind,
                vendor,
                account,
                key,
            } => self.set_byok_key(&kind, &vendor, &account, &key),
            Command::ObsConnect {
                url,
                password,
                write_mode,
            } => self.obs_connect(&url, password, &write_mode),
            Command::ObsRefresh => {
                self.probe_obs();
                Vec::new()
            }
            Command::TwitchConnect { identity } => self.twitch_begin(&identity),
            Command::TwitchPoll => self.twitch_poll(),
            Command::TwitchDisconnect => self.twitch_disconnect(),
            Command::PanelReload => {
                self.panels_at = 0;
                Vec::new()
            }
            Command::PanelDecide { panel_id, granted } => {
                self.invalidate_panels();
                match panel_host::decide(&self.ctx, &panel_id, granted) {
                    Ok(detail) => vec![Notice::success("Panel consent recorded", detail)],
                    Err(error) => vec![Notice::error("The panel decision failed", error)],
                }
            }
            Command::PanelWithdraw { panel_id } => {
                self.invalidate_panels();
                match panel_host::withdraw(&self.ctx, &panel_id) {
                    Ok(detail) => vec![Notice::info("Panel withdrawn", detail)],
                    Err(error) => vec![Notice::error("The panel could not be withdrawn", error)],
                }
            }
            Command::PanelAction {
                panel_id,
                action_id,
                payload,
            } => match panel_host::dispatch(&self.ctx, &panel_id, &action_id, payload) {
                Ok(()) => vec![Notice::info(
                    "Action queued",
                    format!("{panel_id} · {action_id}"),
                )],
                Err(error) => vec![Notice::error("The action was refused", error)],
            },
        }
    }

    fn invalidate_panels(&mut self) {
        self.panels_at = 0;
    }

    fn set_setting(&mut self, key: &str, value: &str) -> Vec<Notice> {
        match self.ctx.storage.set_setting(key, value) {
            Ok(()) => Vec::new(),
            Err(error) => vec![Notice::error(
                "The setting was not stored",
                error.to_string(),
            )],
        }
    }

    fn create_goof(&mut self, source_id: &str) -> Vec<Notice> {
        let workspace = match self.workspace() {
            Ok(workspace) => workspace,
            Err(error) => return vec![Notice::error("The workspace is unavailable", error)],
        };
        match workspace.import_builtin(source_id, None, "curated") {
            Ok(outcome) => {
                self.invalidate();
                vec![Notice::success(
                    "Goof added to the workspace",
                    format!("{} · {}", outcome.id, outcome.tree_sha256),
                )]
            }
            Err(error) => vec![Notice::error("The goof was not added", error.to_string())],
        }
    }

    fn create_session(&mut self, title: &str) -> Vec<Notice> {
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The session was not created", error)],
        };
        match agent.create_session(SessionKind::App, Some(title.to_string()), None) {
            Ok(session) => {
                self.focus.session_id = Some(session.id.clone());
                self.invalidate();
                vec![Notice::success("Session created", title.to_string())]
            }
            Err(error) => vec![Notice::error(
                "The session was not created",
                error.to_string(),
            )],
        }
    }

    fn session_record(&self, session_id: &str) -> Option<SessionRecord> {
        self.ctx.storage.session(session_id).ok().flatten()
    }

    fn set_model(&mut self, session_id: &str, model: &str) -> Vec<Notice> {
        let Some(mut record) = self.session_record(session_id) else {
            return vec![Notice::error("The session is gone", session_id.to_string())];
        };
        record.model = Some(model.to_string());
        record.updated_at = now_ms();
        match self.ctx.storage.upsert_session(&record) {
            Ok(()) => vec![Notice::info("Model selected", model.to_string())],
            Err(error) => vec![Notice::error("The model was not stored", error.to_string())],
        }
    }

    fn send_message(&mut self, session_id: &str, text: &str, model: Option<String>) -> Vec<Notice> {
        if text.trim().is_empty() {
            return Vec::new();
        }
        if let Some(model) = model {
            let _ = self.set_model(session_id, &model);
        }
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The message was not sent", error)],
        };
        match agent.send_message(session_id, text) {
            Ok(turn) => {
                let pending = turn.pending.len();
                if pending > 0 {
                    vec![Notice::info(
                        "The turn waits for a decision",
                        format!("{pending} approval(s) pending"),
                    )]
                } else {
                    Vec::new()
                }
            }
            Err(error) => vec![Notice::error("The message was not sent", error.to_string())],
        }
    }

    fn queue_message(&mut self, session_id: &str, text: &str) -> Vec<Notice> {
        if text.trim().is_empty() {
            return Vec::new();
        }
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The message was not queued", error)],
        };
        match agent.queue_message(session_id, text) {
            Ok(_) => vec![Notice::info("Message queued", text.to_string())],
            Err(error) => vec![Notice::error(
                "The message was not queued",
                error.to_string(),
            )],
        }
    }

    fn steer(&mut self, session_id: &str, text: &str) -> Vec<Notice> {
        if text.trim().is_empty() {
            return Vec::new();
        }
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The steer was not queued", error)],
        };
        match agent.steer_session(session_id, text) {
            Ok(()) => vec![Notice::info("Steering note queued", text.to_string())],
            Err(error) => vec![Notice::error("The steer was not queued", error.to_string())],
        }
    }

    /// Asks the session to apply the changes it proposed.
    fn apply_session(&mut self, session_id: &str) -> Vec<Notice> {
        if self.session_record(session_id).is_none() {
            return vec![Notice::error("The session is gone", session_id.to_string())];
        }
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The apply was not queued", error)],
        };
        match agent.steer_session(session_id, "apply") {
            Ok(()) => vec![Notice::info("The apply was queued", session_id.to_string())],
            Err(error) => vec![Notice::error("The apply was not queued", error.to_string())],
        }
    }

    /// Validates one goof of the workspace and reports what the manifest says.
    fn validate_goof(&mut self, goof_id: &str) -> Vec<Notice> {
        let workspace = match self.workspace() {
            Ok(workspace) => workspace,
            Err(error) => return vec![Notice::error("The workspace is unavailable", error)],
        };
        let Ok(dir) = workspace.goof_dir(goof_id) else {
            return vec![Notice::error("The goof is gone", goof_id.to_string())];
        };
        let record = match GoofRecord::load(&dir, GoofOrigin::Workspace) {
            Ok(record) => record,
            Err(error) => {
                return vec![Notice::error("The goof did not load", error.to_string())];
            }
        };
        self.invalidate();
        match record.authoring.validate() {
            Ok(()) => vec![Notice::success(
                "The goof is valid",
                format!("{goof_id} · {}", record.version()),
            )],
            Err(error) => vec![Notice::error("The goof is not valid", error.to_string())],
        }
    }

    fn cancel(&mut self, session_id: &str) -> Vec<Notice> {
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The session was not cancelled", error)],
        };
        match agent.cancel_session(session_id) {
            Ok(_) => vec![Notice::info("Session cancelled", session_id.to_string())],
            Err(error) => vec![Notice::error(
                "The session was not cancelled",
                error.to_string(),
            )],
        }
    }

    fn decide_approval(&mut self, id: &str, allow: bool) -> Vec<Notice> {
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The decision failed", error)],
        };
        match agent.approve(id, allow, Some("user".to_string())) {
            Ok(turn) => vec![Notice::success(
                if allow { "Approved" } else { "Denied" },
                format!("{} · {} pending", id, turn.pending.len()),
            )],
            Err(error) => vec![Notice::error("The decision failed", error.to_string())],
        }
    }

    fn decide_codemode(&mut self, codemode_id: &str, allow: bool) -> Vec<Notice> {
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The codemode decision failed", error)],
        };
        match agent.approve_codemode(codemode_id, allow, Some("user".to_string())) {
            Ok(batch) => vec![Notice::success(
                if allow {
                    "Codemode resumed"
                } else {
                    "Codemode denied"
                },
                format!("{} · {}", batch.id, batch.status.as_str()),
            )],
            Err(error) => vec![Notice::error(
                "The codemode decision failed",
                error.to_string(),
            )],
        }
    }

    fn cancel_codemode(&mut self, codemode_id: &str) -> Vec<Notice> {
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The codemode was not cancelled", error)],
        };
        match agent.cancel_codemode(codemode_id) {
            Ok(batch) => vec![Notice::info(
                "Codemode cancelled",
                format!("{} · {}", batch.id, batch.status.as_str()),
            )],
            Err(error) => vec![Notice::error(
                "The codemode was not cancelled",
                error.to_string(),
            )],
        }
    }

    fn diff(&mut self, path: &str) -> Vec<Notice> {
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The diff is unavailable", error)],
        };
        match agent.workspace_diff(path) {
            Ok(report) => vec![Notice::info(
                if report.changed {
                    "Diff ready"
                } else {
                    "No change"
                },
                format!(
                    "{} · +{} −{}{}",
                    report.path,
                    report.added.len(),
                    report.removed.len(),
                    if report.truncated {
                        " · truncated"
                    } else {
                        ""
                    }
                ),
            )],
            Err(error) => vec![Notice::error("The diff failed", error.to_string())],
        }
    }

    fn set_byok_key(&mut self, kind: &str, vendor: &str, account: &str, key: &str) -> Vec<Notice> {
        if key.trim().is_empty() {
            return vec![Notice::error(
                "The key is empty",
                format!("{kind} · {vendor}"),
            )];
        }
        let key_name = secret_key("goofs/byok", &format!("{vendor}/{account}"), "key");
        match self.ctx.secrets.set(&key_name, key.trim()) {
            Ok(()) => vec![Notice::success(
                "Key stored in the keychain",
                format!("{kind} · {vendor}/{account}"),
            )],
            Err(error) => vec![Notice::error("The key was not stored", error.to_string())],
        }
    }

    fn undo(&mut self, session_id: &str, snapshot_id: &str) -> Vec<Notice> {
        let Ok(records) = self.ctx.storage.codemode_snapshots(session_id) else {
            return vec![Notice::error(
                "The snapshots are unavailable",
                session_id.to_string(),
            )];
        };
        let Some(record) = records.into_iter().find(|record| record.id == snapshot_id) else {
            return vec![Notice::error(
                "The snapshot is gone",
                snapshot_id.to_string(),
            )];
        };
        let Ok(files) = serde_json::from_str::<Value>(&record.files_json) else {
            return vec![Notice::error("The snapshot is unreadable", record.label)];
        };
        let mut restored = 0usize;
        if let Some(items) = files.as_array() {
            let workspace = match self.workspace() {
                Ok(workspace) => workspace,
                Err(error) => return vec![Notice::error("The workspace is unavailable", error)],
            };
            for item in items {
                let Some(path) = item.get("path").and_then(Value::as_str) else {
                    continue;
                };
                let Some(content) = item.get("content").and_then(Value::as_str) else {
                    continue;
                };
                if workspace.write(path, content.as_bytes()).is_ok() {
                    restored += 1;
                }
            }
        } else {
            let mut paths: Vec<String> = Vec::new();
            if let Some(envelope) = files.get("envelope") {
                for resource in envelope
                    .get("pending")
                    .and_then(|pending| pending.get("resource"))
                    .and_then(Value::as_str)
                    .into_iter()
                    .chain(
                        envelope
                            .get("calls")
                            .and_then(Value::as_array)
                            .into_iter()
                            .flatten()
                            .filter_map(|call| call.get("resource").and_then(Value::as_str)),
                    )
                {
                    if (resource.contains('/') || resource.contains('.'))
                        && !paths.iter().any(|known| known == resource)
                    {
                        paths.push(resource.to_string());
                    }
                }
            }
            let agent = match self.ensure_agent() {
                Ok(agent) => agent.clone(),
                Err(error) => return vec![Notice::error("The undo failed", error)],
            };
            for path in paths {
                if agent
                    .workspace_undo(&path)
                    .map(|outcome| outcome.restored)
                    .unwrap_or(false)
                {
                    restored += 1;
                }
            }
        }
        self.invalidate();
        vec![Notice::success(
            "Workspace restored",
            format!("{} · {restored} file(s)", record.label),
        )]
    }

    fn obs_connect(
        &mut self,
        url: &str,
        password: Option<String>,
        write_mode: &str,
    ) -> Vec<Notice> {
        let mut notices = Vec::new();
        let url = if url.trim().is_empty() {
            DEFAULT_OBS_URL.to_string()
        } else {
            url.trim().to_string()
        };
        if let Err(error) = self.ctx.storage.set_setting(KEY_OBS_URL, &url) {
            notices.push(Notice::error(
                "The OBS URL was not stored",
                error.to_string(),
            ));
        }
        if let Err(error) = self.ctx.storage.set_setting(KEY_OBS_MODE, write_mode) {
            notices.push(Notice::error(
                "The OBS write mode was not stored",
                error.to_string(),
            ));
        }
        if let Some(password) = password.filter(|value| !value.is_empty()) {
            let key = secret_key("goofs/obs", "host", "password");
            if let Err(error) = self.ctx.secrets.set(&key, &password) {
                notices.push(Notice::error(
                    "The OBS password was not stored",
                    error.to_string(),
                ));
            }
        }
        self.probe_obs();
        notices
    }

    fn probe_obs(&mut self) {
        let url = self
            .ctx
            .setting(KEY_OBS_URL)
            .unwrap_or_else(|| DEFAULT_OBS_URL.to_string());
        let mode = self
            .ctx
            .setting(KEY_OBS_MODE)
            .unwrap_or_else(|| "confirm".to_string());
        let write_mode = match mode.as_str() {
            "read_only" => ObsWriteMode::ReadOnly,
            "live" => ObsWriteMode::Live,
            _ => ObsWriteMode::Confirm,
        };
        let password = self
            .ctx
            .secrets
            .get(&secret_key("goofs/obs", "host", "password"))
            .ok()
            .flatten();
        let config = ObsConfig {
            url,
            write_mode,
            password_set: password.is_some(),
        };
        let client = ObsWebSocketClient::new(config, password);
        match client.connect() {
            Ok(state) => {
                self.probe.obs_online = client.is_online();
                self.probe.obs_scenes = state.scenes;
                self.probe.obs_current_scene = state.current_scene;
                self.probe.obs_inputs = state.inputs;
                self.probe.obs_streaming = state.streaming;
                self.probe.obs_recording = state.recording;
                self.probe.obs_error = None;
            }
            Err(error) => {
                self.probe.obs_online = false;
                self.probe.obs_error = Some(error.to_string());
            }
        }
    }

    fn oauth(&self) -> Result<TwitchOAuth, String> {
        let client_id = std::env::var(TWITCH_CLIENT_ID_ENV)
            .map_err(|_| format!("{TWITCH_CLIENT_ID_ENV} is not set"))?;
        TwitchOAuth::new(DEFAULT_OAUTH_URL, client_id).map_err(|error| error.to_string())
    }

    fn twitch_begin(&mut self, identity: &str) -> Vec<Notice> {
        let oauth = match self.oauth() {
            Ok(oauth) => oauth,
            Err(error) => {
                self.probe.twitch_error = Some(error.clone());
                return vec![Notice::error("Twitch cannot start", error)];
            }
        };
        match oauth.begin_device_code(&all_scopes()) {
            Ok(authorization) => {
                self.probe.twitch_user_code = Some(authorization.user_code.clone());
                self.probe.twitch_verification_uri = Some(authorization.verification_uri.clone());
                self.probe.twitch_error = None;
                self.pending = Some(PendingDevice {
                    identity: identity.to_string(),
                    device_code: authorization.device_code,
                    user_code: authorization.user_code.clone(),
                    verification_uri: authorization.verification_uri.clone(),
                });
                let _ = self.ctx.storage.set_setting(KEY_TWITCH_IDENTITY, identity);
                vec![Notice::info(
                    "Confirm the device code",
                    format!(
                        "{} · {}",
                        authorization.user_code, authorization.verification_uri
                    ),
                )]
            }
            Err(error) => {
                self.probe.twitch_error = Some(error.to_string());
                vec![Notice::error(
                    "Twitch refused the device code",
                    error.to_string(),
                )]
            }
        }
    }

    fn twitch_poll(&mut self) -> Vec<Notice> {
        let Some(pending) = self.pending.clone() else {
            return vec![Notice::info("No device code is pending", String::new())];
        };
        let oauth = match self.oauth() {
            Ok(oauth) => oauth,
            Err(error) => return vec![Notice::error("Twitch cannot poll", error)],
        };
        match oauth.poll_device_code(&pending.device_code) {
            Ok(token) => {
                let store =
                    TwitchTokenStore::new(self.ctx.secrets.clone(), pending.identity.clone());
                if let Err(error) = store.store(&token) {
                    return vec![Notice::error("The token was not stored", error.to_string())];
                }
                let meta = TwitchTokenMeta {
                    identity: pending.identity.clone(),
                    scopes: token.scopes.join(" "),
                    expires_at: token.expires_at,
                    updated_at: now_ms(),
                };
                if let Err(error) = self.ctx.storage.upsert_twitch_token(&meta) {
                    return vec![Notice::error(
                        "The token metadata was not stored",
                        error.to_string(),
                    )];
                }
                self.pending = None;
                self.probe.twitch_user_code = None;
                self.probe.twitch_verification_uri = None;
                vec![Notice::success("Twitch connected", pending.identity)]
            }
            Err(TwitchError::Pending) => vec![Notice::info(
                "Still waiting",
                format!("{} · {}", pending.user_code, pending.verification_uri),
            )],
            Err(error) => {
                self.probe.twitch_error = Some(error.to_string());
                vec![Notice::error("Twitch refused the code", error.to_string())]
            }
        }
    }

    fn twitch_disconnect(&mut self) -> Vec<Notice> {
        let identity = self
            .ctx
            .setting(KEY_TWITCH_IDENTITY)
            .unwrap_or_else(|| "default".to_string());
        let store = TwitchTokenStore::new(self.ctx.secrets.clone(), identity.clone());
        match store.clear() {
            Ok(_) => {
                let meta = TwitchTokenMeta {
                    identity,
                    scopes: String::new(),
                    expires_at: 0,
                    updated_at: now_ms(),
                };
                let _ = self.ctx.storage.upsert_twitch_token(&meta);
                self.pending = None;
                self.probe.twitch_user_code = None;
                self.probe.twitch_verification_uri = None;
                vec![Notice::info("Twitch disconnected", String::new())]
            }
            Err(error) => vec![Notice::error(
                "Twitch was not disconnected",
                error.to_string(),
            )],
        }
    }
}

fn publish(worker: &Arc<Mutex<Worker>>, events: &Sender<Event>, waker: &WakerSlot) {
    let snapshot = worker.lock().expect("worker lock").refresh();
    if events.send(Event::Snapshot(Box::new(snapshot))).is_err() {
        return;
    }
    if let Ok(slot) = waker.lock() {
        if let Some(waker) = slot.as_ref() {
            waker();
        }
    }
}

async fn run(
    worker: Arc<Mutex<Worker>>,
    mut commands: UnboundedReceiver<Command>,
    events: Sender<Event>,
    waker: WakerSlot,
) {
    let mut ticker = tokio::time::interval(TICK);
    loop {
        tokio::select! {
            command = commands.recv() => {
                let Some(command) = command else { break };
                let worker = worker.clone();
                let events = events.clone();
                let waker = waker.clone();
                let done = tokio::task::spawn_blocking(move || {
                    let notices = worker.lock().expect("worker lock").apply(command);
                    for notice in notices {
                        let _ = events.send(Event::Notice {
                            level: notice.level,
                            title: notice.title,
                            detail: notice.detail,
                        });
                    }
                    publish(&worker, &events, &waker);
                })
                .await;
                if done.is_err() {
                    break;
                }
            }
            _ = ticker.tick() => {
                let worker = worker.clone();
                let events = events.clone();
                let waker = waker.clone();
                let _ = tokio::task::spawn_blocking(move || publish(&worker, &events, &waker)).await;
            }
        }
    }
}

/// The window side of the bridge: a command sender, an event queue and the waker slot.
pub struct Bridge {
    commands: UnboundedSender<Command>,
    events: Receiver<Event>,
    waker: WakerSlot,
}

impl Bridge {
    /// Starts the worker on the runtime that owns the core.
    pub fn start(runtime: &tokio::runtime::Handle, ctx: CoreCtx) -> Self {
        let (commands, command_rx) = unbounded_channel::<Command>();
        let (events, event_rx) = channel::<Event>();
        let waker: WakerSlot = Arc::new(Mutex::new(None));
        let worker = Arc::new(Mutex::new(Worker::new(ctx)));
        runtime.spawn(run(worker, command_rx, events, waker.clone()));
        Self {
            commands,
            events: event_rx,
            waker,
        }
    }

    /// Queues one command; the worker answers with a snapshot and notices.
    pub fn send(&self, command: Command) {
        let _ = self.commands.send(command);
    }

    /// Stores the waker the worker uses when new data arrives.
    pub fn set_waker(&self, waker: Waker) {
        if let Ok(mut slot) = self.waker.lock() {
            *slot = Some(waker);
        }
    }

    /// Takes every event that arrived since the last frame.
    pub fn drain(&self) -> Vec<Event> {
        let mut out = Vec::new();
        while let Ok(event) = self.events.try_recv() {
            out.push(event);
        }
        out
    }
}
