//! The bridge between the native window and the core: commands in, bounded snapshots out.
//! The window thread owns no database, workspace or socket; one background worker applies.

use std::process::Stdio;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use rune::Waker;
use serde_json::Value;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use crate::agent::AgentError;
use crate::agent::service::AgentService;
use crate::agent::session::SessionKind;
use crate::core::AppState;
use crate::goofs::candidate::CandidateKind;
use crate::goofs::jobs::{GenerateRequest, RegenerateRequest};
use crate::goofs::manifest::{AuthoringManifest, GoofOrigin, GoofRecord};
use crate::goofs::workspace::Workspace;
use crate::integrations::keychain::secret_key;
use crate::integrations::obs::DEFAULT_OBS_URL;
use crate::integrations::twitch::{
    DEFAULT_OAUTH_URL, DEFAULT_TWITCH_CLIENT_ID, LoopbackAuthorization, TWITCH_CLIENT_ID_ENV,
    TWITCH_OAUTH_URL_ENV, TwitchError, TwitchOAuth, TwitchToken, TwitchTokenStore, all_scopes,
};
use crate::storage::{SessionRecord, TwitchTokenMeta, now_ms};

use super::SIGN_IN_TITLE;
use super::model::{
    self, CandidatePreviewStateRow, CandidateRow, CoreCtx, CuratedRow, ExtensionRow, Focus,
    GoofRow, ImportRow, KEY_LLM_BUDGET, KEY_OBS_MODE, KEY_OBS_URL, KEY_THEME, KEY_TTS_BUDGET,
    KEY_TWITCH_IDENTITY, ObsPendingRow, Probe, Snapshot, UpdateRow,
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
    InstanceStart {
        goof_id: String,
    },
    InstanceStop {
        instance_id: String,
    },
    OpenOverlay {
        instance_id: String,
    },
    SessionCreate {
        title: String,
        prompt: Option<String>,
        goof_id: Option<String>,
    },
    SessionRename {
        session_id: String,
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
    ObsDetect,
    ObsEnable,
    ObsLaunch,
    ObsRestart,
    ObsReset,
    ObsRefresh,
    ObsConfirm {
        id: String,
        allow: bool,
    },
    TwitchConnect {
        identity: String,
    },
    TwitchDeviceCode {
        identity: String,
    },
    TwitchPoll,
    TwitchDisconnect,
    ServerSignIn,
    ServerSignOut,
    ServerRefresh,
    LibrarySync,
    UpdatesCheck,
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
    OverlayPair {
        instance_id: Option<String>,
    },
    OverlayRotate {
        instance_id: Option<String>,
    },
    GoofExport {
        goof_id: String,
    },
    GoofFork {
        goof_id: String,
    },
    GoofDelete {
        goof_id: String,
    },
    GoofImport {
        path: String,
    },
    ImportDecide {
        session_id: String,
        decision: String,
    },
    LibraryInstall {
        id: String,
    },
    GoofAccept {
        candidate_id: String,
        accept_test_changes: bool,
        accept_view_change: bool,
        reset_state: bool,
    },
    GoofReject {
        candidate_id: String,
    },
    GoofOpenPreview {
        candidate_id: String,
        state_index: usize,
    },
    GoofRetry {
        candidate_id: String,
    },
    ExtensionInstall {
        path: String,
    },
    ExtensionReload {
        id: String,
        version: String,
    },
    ExtensionConsent {
        id: String,
        version: String,
        tree_sha256: String,
        granted: bool,
    },
    UpdatesDownload,
    UpdatesInstall,
    UpdatesRollback,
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
    /// One queued command has finished applying.
    Settled,
}

#[derive(Debug, Clone)]
struct Notice {
    level: Level,
    title: String,
    detail: String,
    file: &'static str,
    line: u32,
    report: bool,
    context: Option<String>,
}

impl Notice {
    fn info(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            level: Level::Info,
            title: title.into(),
            detail: detail.into(),
            file: "",
            line: 0,
            report: false,
            context: None,
        }
    }

    fn success(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            level: Level::Success,
            title: title.into(),
            detail: detail.into(),
            file: "",
            line: 0,
            report: false,
            context: None,
        }
    }

    #[track_caller]
    fn error(title: impl Into<String>, detail: impl Into<String>) -> Self {
        let location = std::panic::Location::caller();
        Self {
            level: Level::Error,
            title: title.into(),
            detail: detail.into(),
            file: location.file(),
            line: location.line(),
            report: true,
            context: None,
        }
    }

    fn expected_error(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            level: Level::Error,
            title: title.into(),
            detail: detail.into(),
            file: "",
            line: 0,
            report: false,
            context: None,
        }
    }

    fn warning(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            level: Level::Warning,
            title: title.into(),
            detail: detail.into(),
            file: "",
            line: 0,
            report: false,
            context: None,
        }
    }
}

fn sign_in_notice() -> Notice {
    Notice::expected_error(
        SIGN_IN_TITLE,
        "Your session expired or you are signed out. Open AI service to sign in again.",
    )
}

fn is_sign_in_error(error: &AgentError) -> bool {
    error.tag == "unauthorized"
        || (error.tag == "not_configured"
            && error
                .message
                .to_ascii_lowercase()
                .contains("sign in to the server"))
}

fn agent_error_notice(title: &str, error: AgentError) -> Notice {
    if is_sign_in_error(&error) {
        sign_in_notice()
    } else {
        Notice::error(title, error.to_string())
    }
}

fn with_error_context(mut notice: Notice, context: String) -> Notice {
    if notice.report {
        notice.context = Some(context);
    }
    notice
}

fn emit_notices(events: &Sender<Event>, notices: Vec<Notice>) {
    for notice in notices {
        if notice.level == Level::Error && notice.report {
            crate::opencode_session::report(
                notice.file,
                notice.line,
                &notice.title,
                &notice.detail,
                notice.context.as_deref().unwrap_or(""),
            );
        }
        let _ = events.send(Event::Notice {
            level: notice.level,
            title: notice.title,
            detail: notice.detail,
        });
    }
}

type WakerSlot = Arc<Mutex<Option<Waker>>>;

/// The loopback callback port registered as the desktop redirect URL.
const TWITCH_LOOPBACK_PORT: u16 = 47931;

enum PendingTwitch {
    Device {
        identity: String,
        device_code: String,
        user_code: String,
        verification_uri: String,
    },
    Loopback {
        identity: String,
        verifier: String,
        redirect_uri: String,
        authorization: LoopbackAuthorization,
    },
}

/// The background worker: the only place that reads the core.
struct Worker {
    state: AppState,
    ctx: CoreCtx,
    focus: Focus,
    probe: Probe,
    goofs: Vec<GoofRow>,
    recommended: Vec<GoofRow>,
    goofs_at: i64,
    panels: Vec<PanelEntry>,
    panels_at: i64,
    pending: Option<PendingTwitch>,
    probed_obs: bool,
    obs_retry_until: Option<i64>,
    server_pending: bool,
    update_manifest: Option<Value>,
}

impl Worker {
    fn new(state: AppState, ctx: CoreCtx) -> Self {
        Self {
            state,
            ctx,
            focus: Focus::default(),
            probe: Probe::default(),
            goofs: Vec::new(),
            recommended: Vec::new(),
            goofs_at: 0,
            panels: Vec::new(),
            panels_at: 0,
            pending: None,
            probed_obs: false,
            obs_retry_until: None,
            server_pending: false,
            update_manifest: None,
        }
    }

    /// The shared agent session service of the running app.
    fn ensure_agent(&mut self) -> Result<AgentService, String> {
        Ok(self.state.services().agent.clone())
    }

    fn invalidate(&mut self) {
        self.goofs_at = 0;
        self.panels_at = 0;
    }

    fn refresh(&mut self) -> Snapshot {
        let now = now_ms();
        let twitch_status = self.state.services().twitch.status();
        self.probe.twitch_connected = twitch_status
            .get("connected")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !self.probed_obs {
            self.probed_obs = true;
            let _ = self.obs_detect();
        }
        if now - self.goofs_at > LIBRARY_TTL_MS {
            self.goofs = model::load_library(&self.ctx);
            self.recommended = model::load_recommended(&self.ctx);
            self.goofs_at = now;
            for goof in &self.goofs {
                if let Some(error) = goof.generated_error.as_deref() {
                    let manifest = format!("{}/goof.json", goof.path.trim_end_matches('/'));
                    crate::opencode_session::report(
                        &manifest,
                        0,
                        &format!("Goof failed: {}", goof.name),
                        error,
                        &format!("Goof: {} ({})", goof.name, goof.id),
                    );
                }
            }
        }
        if now - self.panels_at > PANEL_TTL_MS {
            self.panels = model::load_panels(&self.ctx);
            self.panels_at = now;
        }
        let candidates = self
            .state
            .services()
            .goofs
            .candidates(self.focus.goof_id.as_deref())
            .unwrap_or_default()
            .into_iter()
            .take(32)
            .map(candidate_row)
            .collect();
        let extensions = self
            .state
            .services()
            .goofs
            .extensions_list()
            .unwrap_or_default()
            .into_iter()
            .map(extension_row)
            .collect();
        let curated = self
            .state
            .services()
            .goofs
            .library_list()
            .unwrap_or_default()
            .iter()
            .filter_map(curated_row)
            .collect();
        self.probe.candidates = candidates;
        self.probe.extensions = extensions;
        self.probe.curated = curated;
        self.refresh_obs_pending();
        model::build(
            &self.ctx,
            &self.focus,
            &self.probe,
            self.goofs.clone(),
            self.recommended.clone(),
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
            Command::InstanceStart { goof_id } => self.start_instance(&goof_id),
            Command::InstanceStop { instance_id } => self.stop_instance(&instance_id),
            Command::OpenOverlay { instance_id } => self.open_overlay(&instance_id),
            Command::SessionCreate {
                title,
                prompt,
                goof_id,
            } => self.create_session(&title, prompt.as_deref(), goof_id.as_deref()),
            Command::SessionRename { session_id, title } => {
                self.rename_session(&session_id, &title)
            }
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
            Command::ObsDetect => self.obs_detect(),
            Command::ObsEnable => self.obs_enable(),
            Command::ObsLaunch => self.obs_launch(),
            Command::ObsRestart => self.obs_restart(),
            Command::ObsReset => self.obs_reset(),
            Command::ObsRefresh => {
                self.probe_obs();
                Vec::new()
            }
            Command::ObsConfirm { id, allow } => {
                match self
                    .state
                    .services()
                    .obs
                    .confirm(&serde_json::json!({ "id": id, "allow": allow }))
                {
                    Ok(value) => {
                        let applied =
                            value.get("result") == Some(&Value::String("Applied".to_string()));
                        let denied = value
                            .get("denied")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        self.refresh_obs_pending();
                        if applied {
                            vec![Notice::success("OBS write applied", id)]
                        } else if denied {
                            vec![Notice::info("OBS write denied", id)]
                        } else {
                            vec![Notice::warning(
                                "The OBS write was not applied",
                                value
                                    .get("result")
                                    .map(Value::to_string)
                                    .unwrap_or_default(),
                            )]
                        }
                    }
                    Err(error) => vec![Notice::error(
                        "The OBS decision failed",
                        error.message.to_string(),
                    )],
                }
            }
            Command::TwitchConnect { identity } => self.twitch_begin(&identity),
            Command::TwitchDeviceCode { identity } => self.twitch_device_code(&identity),
            Command::TwitchPoll => self.twitch_poll(),
            Command::TwitchDisconnect => self.twitch_disconnect(),
            Command::ServerSignIn => self.server_sign_in(),
            Command::ServerSignOut => self.server_sign_out(),
            Command::ServerRefresh => self.server_refresh(),
            Command::LibrarySync => self.library_sync(),
            Command::UpdatesCheck => self.updates_check(),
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
            Command::OverlayPair { instance_id } => self.overlay_pair(instance_id),
            Command::OverlayRotate { instance_id } => self.overlay_rotate(instance_id),
            Command::GoofExport { goof_id } => self.goof_export(&goof_id),
            Command::GoofFork { goof_id } => self.goof_fork(&goof_id),
            Command::GoofDelete { goof_id } => self.goof_delete(&goof_id),
            Command::GoofImport { path } => self.goof_import(&path),
            Command::ImportDecide {
                session_id,
                decision,
            } => self.import_decide(&session_id, &decision),
            Command::LibraryInstall { id } => self.library_install(&id),
            Command::GoofAccept {
                candidate_id,
                accept_test_changes,
                accept_view_change,
                reset_state,
            } => self.goof_accept(
                &candidate_id,
                accept_test_changes,
                accept_view_change,
                reset_state,
            ),
            Command::GoofReject { candidate_id } => self.goof_reject(&candidate_id),
            Command::GoofOpenPreview {
                candidate_id,
                state_index,
            } => self.goof_open_preview(&candidate_id, state_index),
            Command::GoofRetry { candidate_id } => self.goof_retry(&candidate_id),
            Command::ExtensionInstall { path } => self.extension_install(&path),
            Command::ExtensionReload { id, version } => self.extension_reload(&id, &version),
            Command::ExtensionConsent {
                id,
                version,
                tree_sha256,
                granted,
            } => self.extension_consent(&id, &version, &tree_sha256, granted),
            Command::UpdatesDownload => self.updates_download(),
            Command::UpdatesInstall => self.updates_install(),
            Command::UpdatesRollback => self.updates_rollback(),
            Command::PanelAction {
                panel_id,
                action_id,
                payload,
            } => match panel_host::dispatch(&self.ctx, &panel_id, &action_id, payload) {
                Ok(()) => match self
                    .state
                    .services()
                    .instances
                    .drain_panel_actions(&panel_id)
                {
                    Ok(outcome)
                        if outcome.get("applied").and_then(Value::as_u64).unwrap_or(0) > 0 =>
                    {
                        vec![Notice::success(
                            "Action applied",
                            format!("{panel_id} · {action_id}"),
                        )]
                    }
                    Ok(_) => vec![Notice::info(
                        "Action queued",
                        format!("{panel_id} · {action_id}"),
                    )],
                    Err(error) => vec![Notice::error("The panel action failed", error.to_string())],
                },
                Err(error) => vec![Notice::error("The action was refused", error)],
            },
        }
    }

    fn invalidate_panels(&mut self) {
        self.panels_at = 0;
    }

    fn set_setting(&mut self, key: &str, value: &str) -> Vec<Notice> {
        if crate::rune_ui::shortcuts::is_shortcut_key(key)
            && !crate::rune_ui::shortcuts::valid(value)
        {
            return vec![Notice::error(
                "The shortcut is invalid",
                "Use a chord like mod+q or ctrl+alt+k".to_string(),
            )];
        }
        match self.ctx.storage.set_setting(key, value) {
            Ok(()) => {
                if key == KEY_LLM_BUDGET || key == KEY_TTS_BUDGET {
                    self.state.services().reload_usage_budget();
                }
                Vec::new()
            }
            Err(error) => vec![Notice::error(
                "The setting was not stored",
                error.to_string(),
            )],
        }
    }

    fn create_goof(&mut self, source_id: &str) -> Vec<Notice> {
        match self.state.services().goofs.prepare_edit(source_id) {
            Ok(record) => {
                self.invalidate();
                vec![Notice::success(
                    "Goof is now editable",
                    format!("{} · {}", record.id, record.tree_sha256),
                )]
            }
            Err(error) => vec![Notice::error("The goof was not copied", error.to_string())],
        }
    }

    fn start_instance(&mut self, goof_id: &str) -> Vec<Notice> {
        let services = self.state.services();
        let existing = self
            .ctx
            .storage
            .instances()
            .unwrap_or_default()
            .into_iter()
            .find(|record| record.goof_id == goof_id);
        let instance_id = match existing {
            Some(record) => record.id,
            None => {
                let id = goof_id.to_string();
                if let Err(error) = services.instances.create(&serde_json::json!({
                    "goofId": goof_id,
                    "id": id,
                })) {
                    return vec![Notice::error(
                        "The goof could not be instantiated",
                        error.message.to_string(),
                    )];
                }
                id
            }
        };
        match services.instances.start(&instance_id) {
            Ok(_instance) => {
                self.focus.instance_id = Some(instance_id.clone());
                self.focus.goof_id = Some(goof_id.to_string());
                self.invalidate();
                let url = crate::rune_ui::model::overlay_url(&self.ctx, &instance_id);
                vec![Notice::success(
                    "Goof started",
                    format!("{instance_id} · {url}"),
                )]
            }
            Err(error) => vec![Notice::error(
                "The goof did not start",
                error.message.to_string(),
            )],
        }
    }

    fn stop_instance(&mut self, instance_id: &str) -> Vec<Notice> {
        match self.state.services().instances.stop(instance_id) {
            Ok(_) => {
                self.invalidate();
                vec![Notice::info("Goof stopped", instance_id.to_string())]
            }
            Err(error) => vec![Notice::error(
                "The goof did not stop",
                error.message.to_string(),
            )],
        }
    }

    fn open_overlay(&mut self, instance_id: &str) -> Vec<Notice> {
        let url = crate::rune_ui::model::overlay_url(&self.ctx, instance_id);
        if self.ctx.test_mode {
            return vec![Notice::info("Overlay ready", url)];
        }
        if open_browser(&url) {
            vec![Notice::success("Overlay opened", url)]
        } else {
            vec![Notice::warning("The browser did not open", url)]
        }
    }

    fn rename_session(&mut self, session_id: &str, title: &str) -> Vec<Notice> {
        let title = title.trim();
        if title.is_empty() {
            return vec![Notice::error("The session title is empty", String::new())];
        }
        let Some(mut record) = self.session_record(session_id) else {
            return vec![Notice::error("The session is gone", session_id.to_string())];
        };
        record.title = Some(title.to_string());
        record.updated_at = now_ms();
        match self.ctx.storage.upsert_session(&record) {
            Ok(()) => vec![Notice::success("Session renamed", title.to_string())],
            Err(error) => vec![Notice::error(
                "The session was not renamed",
                error.to_string(),
            )],
        }
    }

    fn create_session(
        &mut self,
        title: &str,
        prompt: Option<&str>,
        goof_id: Option<&str>,
    ) -> Vec<Notice> {
        let agent = match self.ensure_agent() {
            Ok(agent) => agent,
            Err(error) => return vec![Notice::error("The goof could not start", error)],
        };
        let session = match agent.create_session(SessionKind::App, Some(title.to_string()), None) {
            Ok(session) => session,
            Err(error) => {
                return vec![Notice::error("The goof could not start", error.to_string())];
            }
        };
        if let Some(goof_id) = goof_id {
            let _ = agent.bind_session_goof(&session.id, goof_id);
        }
        self.focus = Focus {
            session_id: Some(session.id.clone()),
            goof_id: goof_id.map(str::to_string),
            instance_id: None,
        };
        let mut notices = Vec::new();
        if let Some(prompt) = prompt.filter(|text| !text.trim().is_empty()) {
            match agent.send_message(&session.id, prompt) {
                Ok(turn) if !turn.pending.is_empty() => notices.push(Notice::info(
                    "The turn waits for a decision",
                    format!("{} approval(s) pending", turn.pending.len()),
                )),
                Ok(_) => {}
                Err(error) => {
                    let notice = agent_error_notice("The message was not sent", error);
                    notices.push(with_error_context(
                        notice,
                        format!("Session: {}\nUser prompt: {prompt}", session.id),
                    ));
                }
            }
        }
        self.invalidate();
        notices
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
            Err(error) => {
                let notice = agent_error_notice("The message was not sent", error);
                vec![with_error_context(
                    notice,
                    format!("Session: {session_id}\nUser message: {text}"),
                )]
            }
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
            Err(error) => {
                let notice = agent_error_notice("The message was not queued", error);
                vec![with_error_context(
                    notice,
                    format!("Session: {session_id}\nUser message: {text}"),
                )]
            }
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
            Err(error) => {
                let notice = agent_error_notice("The steer was not queued", error);
                vec![with_error_context(
                    notice,
                    format!("Session: {session_id}\nUser message: {text}"),
                )]
            }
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
        let workspace_dir = workspace.goof_dir(goof_id).ok();
        let (dir, origin) = match workspace_dir {
            Some(dir) if dir.join("goof.json").is_file() => (dir, GoofOrigin::Workspace),
            _ => match workspace.builtin_goof_dir(goof_id) {
                Some(dir) => (dir, GoofOrigin::Builtin),
                None => {
                    return vec![Notice::error("The goof is gone", goof_id.to_string())];
                }
            },
        };
        let record = match GoofRecord::load(&dir, origin) {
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

    fn refresh_obs_pending(&mut self) {
        let value = self.state.services().obs.pending(&serde_json::json!({}));
        self.probe.obs_pending = obs_pending_rows(&value);
    }

    fn set_obs_retry(&mut self, until: Option<i64>) {
        self.obs_retry_until = until;
        self.probe.obs_waiting = until.is_some();
    }

    fn adopt_obs_state(&mut self, state: &Value) {
        self.probe.obs_scenes = state
            .get("scenes")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        self.probe.obs_current_scene = state
            .get("current_scene")
            .and_then(Value::as_str)
            .map(str::to_string);
        self.probe.obs_inputs = state
            .get("inputs")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        self.probe.obs_streaming = state
            .get("streaming")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.probe.obs_recording = state
            .get("recording")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    }

    fn record_obs_detection(&mut self, value: &Value) {
        self.probe.obs_detected = true;
        self.probe.obs_config_found = value
            .get("configFound")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.probe.obs_config_enabled = value
            .get("configEnabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.probe.obs_config_path = value
            .get("configPath")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        self.probe.obs_running = value
            .get("running")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.probe.obs_outputs_known = value
            .get("outputsKnown")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.probe.obs_replay_buffer = value
            .get("replayBuffer")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.probe.obs_virtual_camera = value
            .get("virtualCamera")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let connected = value
            .get("connected")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if connected {
            self.probe.obs_online = value.get("online").and_then(Value::as_bool).unwrap_or(true);
            let state = value
                .get("state")
                .cloned()
                .unwrap_or_else(|| serde_json::json!({}));
            self.adopt_obs_state(&state);
        } else {
            self.probe.obs_online = false;
            self.probe.obs_scenes.clear();
            self.probe.obs_current_scene = None;
            self.probe.obs_inputs.clear();
        }
        self.probe.obs_streaming = value
            .get("streaming")
            .and_then(Value::as_bool)
            .unwrap_or(self.probe.obs_streaming);
        self.probe.obs_recording = value
            .get("recording")
            .and_then(Value::as_bool)
            .unwrap_or(self.probe.obs_recording);
        self.probe.obs_error = value
            .get("error")
            .and_then(Value::as_str)
            .filter(|message| !message.is_empty())
            .map(str::to_string);
        self.refresh_obs_pending();
    }

    fn obs_detect(&mut self) -> Vec<Notice> {
        let obs = self.state.services().obs.clone();
        match obs.detect() {
            Ok(value) => {
                self.set_obs_retry(None);
                let connected = value
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let error = value
                    .get("error")
                    .and_then(Value::as_str)
                    .filter(|message| !message.is_empty())
                    .map(str::to_string);
                self.record_obs_detection(&value);
                if connected {
                    let url = value
                        .get("url")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    vec![Notice::success("OBS connected", url)]
                } else if let Some(error) = error {
                    vec![Notice::warning(
                        "OBS was found, but connecting failed",
                        error,
                    )]
                } else {
                    Vec::new()
                }
            }
            Err(error) => {
                self.probe.obs_detected = true;
                self.probe.obs_online = false;
                self.probe.obs_error = Some(error.message.to_string());
                vec![Notice::error(
                    "OBS detection failed",
                    error.message.to_string(),
                )]
            }
        }
    }

    fn obs_enable(&mut self) -> Vec<Notice> {
        let obs = self.state.services().obs.clone();
        match obs.enable_obs() {
            Ok(value) => {
                let connected = value
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let launched = value
                    .get("launched")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let launch_error = value
                    .get("launchError")
                    .and_then(Value::as_str)
                    .filter(|message| !message.is_empty())
                    .map(str::to_string);
                self.record_obs_detection(&value);
                if connected {
                    self.set_obs_retry(None);
                    vec![Notice::success(
                        "OBS connected",
                        "The WebSocket server is ready",
                    )]
                } else if launched {
                    self.set_obs_retry(Some(now_ms() + 20_000));
                    vec![Notice::info(
                        "OBS is starting",
                        "WebSocket server enabled; reconnecting when OBS is ready",
                    )]
                } else if let Some(error) = launch_error {
                    self.set_obs_retry(None);
                    vec![Notice::warning(
                        "WebSocket enabled, but OBS did not open",
                        error,
                    )]
                } else {
                    self.set_obs_retry(None);
                    vec![Notice::success(
                        "WebSocket server enabled in OBS",
                        "Start OBS, then click Check again",
                    )]
                }
            }
            Err(error) => {
                self.probe.obs_error = Some(error.message.to_string());
                vec![Notice::error(
                    "Enabling the OBS WebSocket server failed",
                    error.message.to_string(),
                )]
            }
        }
    }

    fn obs_launch(&mut self) -> Vec<Notice> {
        let obs = self.state.services().obs.clone();
        match obs.launch_obs() {
            Ok(value) => {
                let connected = value
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                self.record_obs_detection(&value);
                if connected {
                    self.set_obs_retry(None);
                    vec![Notice::success(
                        "OBS connected",
                        "The WebSocket server is ready",
                    )]
                } else {
                    self.set_obs_retry(Some(now_ms() + 20_000));
                    vec![Notice::info(
                        "OBS is starting",
                        "Reconnecting when OBS is ready",
                    )]
                }
            }
            Err(error) => {
                self.probe.obs_error = Some(error.message.to_string());
                vec![Notice::error(
                    "OBS was not opened",
                    error.message.to_string(),
                )]
            }
        }
    }

    fn obs_restart(&mut self) -> Vec<Notice> {
        let obs = self.state.services().obs.clone();
        match obs.restart_obs() {
            Ok(value) => {
                let connected = value
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let launched = value
                    .get("launched")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                let note = value
                    .get("note")
                    .and_then(Value::as_str)
                    .filter(|message| !message.is_empty())
                    .map(str::to_string);
                self.record_obs_detection(&value);
                let mut notices = Vec::new();
                if let Some(note) = note {
                    notices.push(Notice::warning("OBS could not be reopened", note));
                }
                if connected {
                    self.set_obs_retry(None);
                    notices.push(Notice::success("OBS connected", "WebSocket server enabled"));
                } else {
                    self.set_obs_retry(Some(now_ms() + 20_000));
                    notices.push(Notice::info(
                        "OBS is restarting",
                        if launched {
                            "Reconnecting when OBS is ready"
                        } else {
                            "Open OBS to reconnect"
                        },
                    ));
                }
                notices
            }
            Err(error) => {
                self.probe.obs_error = Some(error.message.to_string());
                vec![Notice::error(
                    "OBS was not restarted",
                    error.message.to_string(),
                )]
            }
        }
    }

    fn obs_reset(&mut self) -> Vec<Notice> {
        let obs = self.state.services().obs.clone();
        match obs.reset_obs() {
            Ok(_) => {
                self.probe.obs_online = false;
                self.probe.obs_scenes.clear();
                self.probe.obs_current_scene = None;
                self.probe.obs_inputs.clear();
                self.probe.obs_streaming = false;
                self.probe.obs_recording = false;
                self.probe.obs_detected = false;
                self.probe.obs_config_found = false;
                self.probe.obs_config_enabled = false;
                self.probe.obs_config_path.clear();
                self.probe.obs_running = false;
                self.probe.obs_outputs_known = false;
                self.probe.obs_replay_buffer = false;
                self.probe.obs_virtual_camera = false;
                self.probe.obs_pending.clear();
                self.probe.obs_error = None;
                self.set_obs_retry(None);
                vec![Notice::success(
                    "OBS state reset",
                    "Stored connection and detection cleared",
                )]
            }
            Err(error) => vec![Notice::error(
                "The OBS state was not reset",
                error.message.to_string(),
            )],
        }
    }

    fn poll_obs_retry(&mut self) -> Vec<Notice> {
        let Some(until) = self.obs_retry_until else {
            return Vec::new();
        };
        if now_ms() > until {
            self.set_obs_retry(None);
            return Vec::new();
        }
        let obs = self.state.services().obs.clone();
        match obs.detect() {
            Ok(value) => {
                let connected = value
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                self.record_obs_detection(&value);
                if connected {
                    self.set_obs_retry(None);
                    return vec![Notice::success(
                        "OBS connected",
                        "The WebSocket server is ready",
                    )];
                }
            }
            Err(error) => {
                self.probe.obs_error = Some(error.message.to_string());
            }
        }
        Vec::new()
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
        let obs = self.state.services().obs.clone();
        let result = obs.connect(&serde_json::json!({
            "url": url,
            "writeMode": mode,
        }));
        match result {
            Ok(value) => {
                let state = value
                    .get("state")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));
                self.probe.obs_online = value
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                self.adopt_obs_state(&state);
                self.probe.obs_error = None;
            }
            Err(error) => {
                self.probe.obs_online = false;
                self.probe.obs_error = Some(error.message.to_string());
            }
        }
        self.refresh_obs_pending();
    }

    fn oauth(&self) -> Result<TwitchOAuth, String> {
        let base = twitch_oauth_base();
        let client_id = twitch_client_id();
        let oauth = TwitchOAuth::new(base.clone(), client_id).map_err(|error| error.to_string())?;
        let loopback = base.contains("127.0.0.1") || base.contains("localhost");
        Ok(oauth.allow_loopback(loopback))
    }

    fn twitch_identity(&self, identity: &str) -> String {
        if identity.trim().is_empty() {
            self.ctx
                .setting(KEY_TWITCH_IDENTITY)
                .unwrap_or_else(|| "default".to_string())
        } else {
            identity.trim().to_string()
        }
    }

    fn twitch_begin(&mut self, identity: &str) -> Vec<Notice> {
        let identity = self.twitch_identity(identity);
        let _ = self.ctx.storage.set_setting(KEY_TWITCH_IDENTITY, &identity);
        let client_id = twitch_client_id();
        let oauth_base = twitch_oauth_base();
        match LoopbackAuthorization::begin(
            &client_id,
            &oauth_base,
            &all_scopes(),
            TWITCH_LOOPBACK_PORT,
        ) {
            Ok(authorization) => {
                let authorize_url = authorization.authorize_url.clone();
                let redirect_uri = authorization.redirect_uri.clone();
                let verifier = authorization.verifier.clone();
                let opened = open_browser(&authorize_url);
                self.probe.twitch_user_code = None;
                self.probe.twitch_verification_uri = Some("browser opened".to_string());
                self.probe.twitch_error = None;
                self.pending = Some(PendingTwitch::Loopback {
                    identity: identity.clone(),
                    verifier,
                    redirect_uri,
                    authorization,
                });
                let detail = if opened {
                    "Authorize Goofs Factory in the browser; this window connects when Twitch redirects back."
                        .to_string()
                } else {
                    format!("Open this URL in a browser: {authorize_url}")
                };
                vec![Notice::info("Authorize Twitch in the browser", detail)]
            }
            Err(error) => {
                let mut notices = vec![Notice::info(
                    "Using the device code flow",
                    format!("Loopback redirect unavailable: {error}"),
                )];
                notices.extend(self.twitch_device_code(&identity));
                notices
            }
        }
    }

    fn twitch_device_code(&mut self, identity: &str) -> Vec<Notice> {
        let identity = self.twitch_identity(identity);
        let oauth = match self.oauth() {
            Ok(oauth) => oauth,
            Err(error) => {
                self.probe.twitch_error = Some(error.clone());
                return vec![Notice::error("Twitch cannot start", error)];
            }
        };
        let _ = self.ctx.storage.set_setting(KEY_TWITCH_IDENTITY, &identity);
        match oauth.begin_device_code(&all_scopes()) {
            Ok(authorization) => {
                self.probe.twitch_user_code = Some(authorization.user_code.clone());
                self.probe.twitch_verification_uri = Some(authorization.verification_uri.clone());
                self.probe.twitch_error = None;
                self.pending = Some(PendingTwitch::Device {
                    identity,
                    device_code: authorization.device_code,
                    user_code: authorization.user_code.clone(),
                    verification_uri: authorization.verification_uri.clone(),
                });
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
        let Some(pending) = self.pending.take() else {
            return vec![Notice::info(
                "No Twitch authorization is pending",
                String::new(),
            )];
        };
        match pending {
            PendingTwitch::Device {
                identity,
                device_code,
                user_code,
                verification_uri,
            } => {
                let oauth = match self.oauth() {
                    Ok(oauth) => oauth,
                    Err(error) => {
                        self.pending = Some(PendingTwitch::Device {
                            identity,
                            device_code,
                            user_code,
                            verification_uri,
                        });
                        return vec![Notice::error("Twitch cannot poll", error)];
                    }
                };
                match oauth.poll_device_code(&device_code) {
                    Ok(token) => self.finish_twitch_token(&identity, token),
                    Err(TwitchError::Pending) => {
                        self.pending = Some(PendingTwitch::Device {
                            identity,
                            device_code,
                            user_code: user_code.clone(),
                            verification_uri: verification_uri.clone(),
                        });
                        vec![Notice::info(
                            "Still waiting",
                            format!("{user_code} · {verification_uri}"),
                        )]
                    }
                    Err(error) => {
                        self.pending = Some(PendingTwitch::Device {
                            identity,
                            device_code,
                            user_code,
                            verification_uri,
                        });
                        self.probe.twitch_error = Some(error.to_string());
                        vec![Notice::error("Twitch refused the code", error.to_string())]
                    }
                }
            }
            PendingTwitch::Loopback {
                identity,
                verifier,
                redirect_uri,
                authorization,
            } => match authorization.try_code() {
                None => {
                    self.pending = Some(PendingTwitch::Loopback {
                        identity,
                        verifier,
                        redirect_uri,
                        authorization,
                    });
                    vec![Notice::info(
                        "Still waiting",
                        "Authorize the app in the browser".to_string(),
                    )]
                }
                Some(result) => self.finish_loopback(&identity, &verifier, &redirect_uri, result),
            },
        }
    }

    fn poll_pending(&mut self) -> Vec<Notice> {
        let mut notices = self.poll_server_auth();
        notices.extend(self.poll_obs_retry());
        let result = match &self.pending {
            Some(PendingTwitch::Loopback { authorization, .. }) => authorization.try_code(),
            _ => return notices,
        };
        let Some(result) = result else {
            return notices;
        };
        let Some(PendingTwitch::Loopback {
            identity,
            verifier,
            redirect_uri,
            ..
        }) = self.pending.take()
        else {
            return notices;
        };
        notices.extend(self.finish_loopback(&identity, &verifier, &redirect_uri, result));
        notices
    }

    fn finish_loopback(
        &mut self,
        identity: &str,
        verifier: &str,
        redirect_uri: &str,
        result: Result<String, TwitchError>,
    ) -> Vec<Notice> {
        let code = match result {
            Ok(code) => code,
            Err(error) => {
                self.probe.twitch_error = Some(error.to_string());
                return vec![Notice::error(
                    "Twitch refused the authorization",
                    error.to_string(),
                )];
            }
        };
        let oauth = match self.oauth() {
            Ok(oauth) => oauth,
            Err(error) => return vec![Notice::error("Twitch cannot exchange the code", error)],
        };
        match oauth.exchange_code(&code, verifier, redirect_uri) {
            Ok(token) => self.finish_twitch_token(identity, token),
            Err(error) => {
                self.probe.twitch_error = Some(error.to_string());
                vec![Notice::error("Twitch refused the code", error.to_string())]
            }
        }
    }

    fn finish_twitch_token(&mut self, identity: &str, token: TwitchToken) -> Vec<Notice> {
        let store = TwitchTokenStore::new(self.ctx.secrets.clone(), identity.to_string());
        if let Err(error) = store.store(&token) {
            return vec![Notice::error("The token was not stored", error.to_string())];
        }
        let meta = TwitchTokenMeta {
            identity: identity.to_string(),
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
        let client_id = twitch_client_id();
        let activation = self
            .state
            .services()
            .twitch
            .activate_with_token(&client_id, identity, token);
        self.pending = None;
        self.probe.twitch_user_code = None;
        self.probe.twitch_verification_uri = None;
        match activation {
            Ok(status) => {
                self.probe.twitch_connected = status
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                self.probe.twitch_error = None;
                vec![Notice::success("Twitch connected", identity.to_string())]
            }
            Err(error) => {
                self.probe.twitch_error = Some(error.message.to_string());
                vec![Notice::error(
                    "Twitch token stored but the live connection failed",
                    error.message.to_string(),
                )]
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
                self.probe.twitch_connected = false;
                self.state.services().twitch.disconnect();
                vec![Notice::info("Twitch disconnected", String::new())]
            }
            Err(error) => vec![Notice::error(
                "Twitch was not disconnected",
                error.to_string(),
            )],
        }
    }
}

impl Worker {
    fn server_sign_in(&mut self) -> Vec<Notice> {
        match self.state.services().server_auth_begin() {
            Ok(value) => {
                let url = value
                    .get("authorizeUrl")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let opened = open_browser(&url);
                self.server_pending = true;
                self.probe.server_error = None;
                let detail = if opened {
                    "Sign in through the browser; this window connects when the server redirects back."
                        .to_string()
                } else {
                    format!("Open this URL in a browser: {url}")
                };
                vec![Notice::info("Sign in to your account", detail)]
            }
            Err(error) => {
                self.probe.server_error = Some(error.to_string());
                vec![Notice::error(
                    "The server sign-in could not start",
                    error.to_string(),
                )]
            }
        }
    }

    fn poll_server_auth(&mut self) -> Vec<Notice> {
        if !self.server_pending {
            return Vec::new();
        }
        match self.state.services().server_auth_poll() {
            Ok(value) => {
                let pending = value
                    .get("pending")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if pending {
                    return Vec::new();
                }
                self.server_pending = false;
                if let Some(error) = value.get("error").and_then(Value::as_str) {
                    self.probe.server_error = Some(error.to_string());
                    return vec![Notice::error(
                        "The server refused the sign-in",
                        error.to_string(),
                    )];
                }
                let account = value.get("account").cloned().unwrap_or(Value::Null);
                let connected = account
                    .get("connected")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if connected {
                    self.probe.server_error = None;
                    vec![Notice::success("Account connected", String::new())]
                } else {
                    let error = account
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("the session was not established");
                    self.probe.server_error = Some(error.to_string());
                    vec![Notice::error(
                        "The account is not connected",
                        error.to_string(),
                    )]
                }
            }
            Err(error) => {
                self.server_pending = false;
                self.probe.server_error = Some(error.to_string());
                vec![Notice::error(
                    "The server refused the sign-in",
                    error.to_string(),
                )]
            }
        }
    }

    fn server_refresh(&mut self) -> Vec<Notice> {
        match self.state.services().server_account_sync() {
            Ok(_) => {
                self.probe.server_error = None;
                vec![Notice::info("Account refreshed", String::new())]
            }
            Err(error) => {
                self.probe.server_error = Some(error.to_string());
                vec![Notice::error(
                    "The account could not be refreshed",
                    error.to_string(),
                )]
            }
        }
    }

    fn server_sign_out(&mut self) -> Vec<Notice> {
        self.server_pending = false;
        match self.state.services().server_logout() {
            Ok(_) => {
                self.probe.server_error = None;
                vec![Notice::info("Signed out", String::new())]
            }
            Err(error) => vec![Notice::error("Sign out failed", error.to_string())],
        }
    }

    fn library_sync(&mut self) -> Vec<Notice> {
        match self.state.services().server_library_sync() {
            Ok(value) => {
                let cached = value
                    .get("cached")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0);
                let errors = value
                    .get("errors")
                    .and_then(Value::as_array)
                    .map(Vec::len)
                    .unwrap_or(0);
                self.invalidate();
                if errors > 0 {
                    vec![Notice::info(
                        "Curated library synced",
                        format!("{cached} artifacts cached, {errors} failed verification"),
                    )]
                } else {
                    vec![Notice::success(
                        "Curated library synced",
                        format!("{cached} artifacts cached"),
                    )]
                }
            }
            Err(error) => vec![Notice::error("The library sync failed", error.to_string())],
        }
    }

    fn updates_check(&mut self) -> Vec<Notice> {
        match self.state.services().server_updates_check(0, "stable") {
            Ok(value) => {
                let available = value
                    .get("updateAvailable")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let release = value
                    .get("releaseId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let sequence = value.get("sequence").and_then(Value::as_i64).unwrap_or(0);
                self.update_manifest = value.get("manifest").cloned();
                let installed = self.state.services().server_updates_status();
                let installed_state = installed.get("installed").cloned().unwrap_or(Value::Null);
                let mut row = UpdateRow {
                    release_id: release.clone(),
                    sequence,
                    available,
                    downloaded_path: None,
                    installed_release_id: installed_state
                        .get("releaseId")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    installed_sequence: installed_state
                        .get("sequence")
                        .and_then(Value::as_i64)
                        .unwrap_or(0),
                    rollback_available: installed_state
                        .get("previous")
                        .is_some_and(|value| !value.is_null()),
                };
                if let Some(previous) = self.probe.update.as_ref() {
                    row.downloaded_path = previous.downloaded_path.clone();
                }
                self.probe.update = Some(row);
                if available {
                    vec![Notice::info(
                        "Update available",
                        if release.is_empty() {
                            "new release".to_string()
                        } else {
                            release
                        },
                    )]
                } else {
                    vec![Notice::info("Goofs Factory is current", String::new())]
                }
            }
            Err(error) => vec![Notice::error("The update check failed", error.to_string())],
        }
    }

    fn updates_download(&mut self) -> Vec<Notice> {
        let Some(manifest) = self.update_manifest.clone() else {
            return vec![Notice::error(
                "No checked update",
                "Check for updates before downloading a release.".to_string(),
            )];
        };
        match self.state.services().server_updates_download(&manifest) {
            Ok(value) => {
                let path = value
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if let Some(update) = self.probe.update.as_mut() {
                    update.downloaded_path = path.clone();
                }
                vec![Notice::success(
                    "Update downloaded and verified",
                    path.unwrap_or_default(),
                )]
            }
            Err(error) => vec![Notice::error(
                "The update download failed",
                error.to_string(),
            )],
        }
    }

    fn updates_install(&mut self) -> Vec<Notice> {
        let Some(manifest) = self.update_manifest.clone() else {
            return vec![Notice::error(
                "No checked update",
                "Check for updates before installing a release.".to_string(),
            )];
        };
        match self.state.services().server_updates_install(&manifest) {
            Ok(value) => {
                let release = value
                    .get("releaseId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let sequence = value.get("sequence").and_then(Value::as_i64).unwrap_or(0);
                if let Some(update) = self.probe.update.as_mut() {
                    update.available = value
                        .get("alreadyInstalled")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    update.installed_release_id = Some(release.clone());
                    update.installed_sequence = sequence;
                    update.rollback_available = value
                        .get("previousReleaseId")
                        .is_some_and(|value| !value.is_null());
                }
                vec![Notice::success(
                    "Update installed",
                    format!("{release} · sequence {sequence}"),
                )]
            }
            Err(error) => vec![Notice::error(
                "The update install failed",
                error.to_string(),
            )],
        }
    }

    fn updates_rollback(&mut self) -> Vec<Notice> {
        match self.state.services().server_updates_rollback() {
            Ok(value) => {
                let release = value
                    .get("releaseId")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let sequence = value.get("sequence").and_then(Value::as_i64).unwrap_or(0);
                if let Some(update) = self.probe.update.as_mut() {
                    update.available = false;
                    update.downloaded_path = None;
                    update.installed_release_id = Some(release.clone());
                    update.installed_sequence = sequence;
                    update.rollback_available = false;
                }
                vec![Notice::success(
                    "Update rolled back",
                    format!("{release} · sequence {sequence}"),
                )]
            }
            Err(error) => vec![Notice::error(
                "The update rollback failed",
                error.to_string(),
            )],
        }
    }

    fn goof_export(&mut self, goof_id: &str) -> Vec<Notice> {
        match self.state.services().goofs.export(goof_id, None) {
            Ok(result) => {
                let dir = self.ctx.paths.workspace.join("exports");
                if let Err(error) = std::fs::create_dir_all(&dir) {
                    return vec![Notice::error(
                        "The export directory failed",
                        error.to_string(),
                    )];
                }
                let path = dir.join(format!("{}-{}.goof", result.id, result.version));
                match std::fs::write(&path, &result.bytes) {
                    Ok(()) => vec![Notice::success(
                        "Goof exported",
                        format!("{} · {}", path.display(), result.package_digest),
                    )],
                    Err(error) => vec![Notice::error(
                        "The export was not written",
                        error.to_string(),
                    )],
                }
            }
            Err(error) => vec![Notice::error(
                "The goof was not exported",
                error.to_string(),
            )],
        }
    }

    fn goof_fork(&mut self, goof_id: &str) -> Vec<Notice> {
        match self.state.services().goofs.fork_goof(goof_id, None) {
            Ok(outcome) => {
                self.invalidate();
                vec![Notice::success(
                    "Goof forked",
                    format!("{} · from {goof_id}", outcome.id),
                )]
            }
            Err(error) => vec![Notice::error("The goof was not forked", error.to_string())],
        }
    }

    fn goof_delete(&mut self, goof_id: &str) -> Vec<Notice> {
        match self.state.services().goofs.delete_goof(goof_id) {
            Ok(()) => {
                self.invalidate();
                vec![Notice::success("Goof deleted", goof_id.to_string())]
            }
            Err(error) => vec![Notice::error("The goof was not deleted", error.to_string())],
        }
    }

    fn goof_import(&mut self, path: &str) -> Vec<Notice> {
        let bytes = match crate::goofs::fsutil::read_bounded(
            std::path::Path::new(path),
            64 * 1024 * 1024,
        ) {
            Ok(bytes) => bytes,
            Err(error) => {
                return vec![Notice::error(
                    "The package could not be read",
                    error.to_string(),
                )];
            }
        };
        match self
            .state
            .services()
            .goofs
            .import(&bytes, goofs_protocol::SignatureStatus::Unsigned)
        {
            Ok(session) => {
                let ok = session.ok;
                let id = session.manifest.id.clone();
                self.probe.pending_import = Some(import_row(session));
                if ok {
                    vec![Notice::info("Package staged", id)]
                } else {
                    vec![Notice::warning("Package staged but its checks failed", id)]
                }
            }
            Err(error) => vec![Notice::error(
                "The package was not staged",
                error.to_string(),
            )],
        }
    }

    fn import_decide(&mut self, session_id: &str, decision: &str) -> Vec<Notice> {
        let decision: goofs_protocol::GoofImportDecision =
            match serde_json::from_value(Value::String(decision.to_string())) {
                Ok(decision) => decision,
                Err(error) => {
                    return vec![Notice::error("Unknown import decision", error.to_string())];
                }
            };
        let request = crate::goofs::records::ImportDecisionRequest {
            session_id: session_id.to_string(),
            decision,
            consents: Vec::new(),
            new_id: None,
        };
        match self.state.services().goofs.decide_import(request) {
            Ok(outcome) => {
                self.probe.pending_import = None;
                self.invalidate();
                vec![Notice::success(
                    "Import installed",
                    format!("{} · enabled={}", outcome.goof_id, outcome.enabled),
                )]
            }
            Err(error) => vec![Notice::error(
                "The import was not installed",
                error.to_string(),
            )],
        }
    }

    fn library_install(&mut self, id: &str) -> Vec<Notice> {
        match self.state.services().goofs.library_install(id) {
            Ok(session) => {
                let goof_id = session.manifest.id.clone();
                self.probe.pending_import = Some(import_row(session));
                vec![Notice::info("Curated goof staged", goof_id)]
            }
            Err(error) => vec![Notice::error(
                "The curated goof was not staged",
                error.to_string(),
            )],
        }
    }

    fn goof_accept(
        &mut self,
        candidate_id: &str,
        accept_test_changes: bool,
        accept_view_change: bool,
        reset_state: bool,
    ) -> Vec<Notice> {
        let candidate_goof = self
            .state
            .services()
            .goofs
            .candidates(None)
            .ok()
            .and_then(|list| {
                list.into_iter()
                    .find(|candidate| candidate.id == candidate_id)
                    .map(|candidate| candidate.goof_id)
            });
        let options = crate::goofs::service::AcceptOptions {
            accept_test_changes,
            accept_view_change,
            skip_preview: false,
            reset_state,
        };
        match self.state.services().goofs.accept(candidate_id, options) {
            Ok(outcome) => {
                if let Some(goof_id) = candidate_goof {
                    let session_id = self.focus.session_id.clone();
                    if let Some(session_id) = session_id
                        && let Ok(agent) = self.ensure_agent()
                    {
                        let _ = agent.bind_session_goof(&session_id, &goof_id);
                    }
                    self.focus.goof_id = Some(goof_id);
                }
                self.invalidate();
                vec![Notice::success(
                    "Goof accepted",
                    format!("{} · {}", outcome.version, outcome.tree_sha256),
                )]
            }
            Err(error) => vec![Notice::error(
                "The candidate was not accepted",
                error.to_string(),
            )],
        }
    }

    fn goof_reject(&mut self, candidate_id: &str) -> Vec<Notice> {
        match self.state.services().goofs.reject(candidate_id) {
            Ok(()) => {
                self.invalidate();
                vec![Notice::info("Candidate rejected", candidate_id.to_string())]
            }
            Err(error) => vec![Notice::error(
                "The candidate was not rejected",
                error.to_string(),
            )],
        }
    }

    fn goof_open_preview(&mut self, candidate_id: &str, state_index: usize) -> Vec<Notice> {
        let candidate = match self.state.services().goofs.candidates(None) {
            Ok(list) => list
                .into_iter()
                .find(|candidate| candidate.id == candidate_id),
            Err(error) => {
                return vec![Notice::error(
                    "The preview could not be loaded",
                    error.to_string(),
                )];
            }
        };
        let Some(candidate) = candidate else {
            return vec![Notice::error(
                "The candidate is gone",
                candidate_id.to_string(),
            )];
        };
        let state = candidate
            .report
            .preview
            .as_ref()
            .and_then(|capture| capture.states.get(state_index));
        let Some(shot) = state.and_then(|state| state.screenshot.as_deref()) else {
            return vec![Notice::error(
                "The preview has no screenshot",
                candidate_id.to_string(),
            )];
        };
        let Some(path) = write_preview_png(&candidate, state_index, shot) else {
            return vec![Notice::error(
                "The preview screenshot could not be written",
                candidate_id.to_string(),
            )];
        };
        let path = path.to_string_lossy().to_string();
        if self.ctx.test_mode {
            return vec![Notice::info("Preview ready", path)];
        }
        if open_browser(&path) {
            vec![Notice::success("Preview opened", path)]
        } else {
            vec![Notice::warning("The preview did not open", path)]
        }
    }

    fn goof_retry(&mut self, candidate_id: &str) -> Vec<Notice> {
        let candidates = match self.state.services().goofs.candidates(None) {
            Ok(candidates) => candidates,
            Err(error) => {
                return vec![Notice::error("The retry was not queued", error.to_string())];
            }
        };
        let Some(candidate) = candidates.into_iter().find(|item| item.id == candidate_id) else {
            return vec![Notice::error(
                "The candidate is gone",
                candidate_id.to_string(),
            )];
        };
        let goof_id = candidate.goof_id.clone();
        let in_workspace = Workspace::open(&self.ctx.paths.workspace, self.ctx.builtin.clone())
            .ok()
            .is_some_and(|workspace| {
                workspace
                    .goof_dir(&goof_id)
                    .map(|dir| dir.is_dir())
                    .unwrap_or(false)
                    || workspace.builtin_goof_dir(&goof_id).is_some()
            });
        let job = if candidate.kind == CandidateKind::Draft && !in_workspace {
            let authoring = AuthoringManifest::read(&candidate.source).ok();
            let goal = authoring
                .as_ref()
                .and_then(|manifest| manifest.description.clone())
                .filter(|description| !description.trim().is_empty())
                .or_else(|| authoring.as_ref().map(|manifest| manifest.name.clone()))
                .unwrap_or_else(|| goof_id.clone());
            self.state.services().goofs.generate(GenerateRequest {
                goal,
                id: Some(goof_id.clone()),
                name: authoring.as_ref().map(|manifest| manifest.name.clone()),
                hints: Vec::new(),
                permissions: authoring
                    .as_ref()
                    .map(|manifest| manifest.permissions.clone())
                    .unwrap_or_default(),
                integrations: authoring
                    .as_ref()
                    .map(|manifest| manifest.integrations.clone())
                    .unwrap_or_default(),
            })
        } else {
            self.state.services().goofs.regenerate(RegenerateRequest {
                goof_id: goof_id.clone(),
                redesign_view: false,
                instructions: None,
            })
        };
        match job {
            Ok(status) => {
                self.invalidate();
                vec![Notice::info(
                    "Retry queued",
                    format!("{goof_id} · {}", status.id),
                )]
            }
            Err(error) => vec![Notice::error("The retry was not queued", error.to_string())],
        }
    }

    fn extension_install(&mut self, path: &str) -> Vec<Notice> {
        match self
            .state
            .services()
            .goofs
            .extensions_install(std::path::Path::new(path))
        {
            Ok(version) => {
                self.invalidate();
                vec![Notice::success(
                    "Extension installed",
                    format!(
                        "{}@{} · {}",
                        version.id, version.version, version.tree_sha256
                    ),
                )]
            }
            Err(error) => vec![Notice::error(
                "The extension was not installed",
                error.to_string(),
            )],
        }
    }

    fn extension_reload(&mut self, id: &str, version: &str) -> Vec<Notice> {
        match self.state.services().goofs.extensions_reload(id, version) {
            Ok(version) => {
                self.invalidate();
                vec![Notice::info(
                    "Extension reloaded",
                    format!(
                        "{}@{} · {}",
                        version.id, version.version, version.tree_sha256
                    ),
                )]
            }
            Err(error) => vec![Notice::error(
                "The extension was not reloaded",
                error.to_string(),
            )],
        }
    }

    fn extension_consent(
        &mut self,
        id: &str,
        version: &str,
        tree_sha256: &str,
        granted: bool,
    ) -> Vec<Notice> {
        match self
            .state
            .services()
            .goofs
            .extensions_consent(id, version, tree_sha256, granted)
        {
            Ok(version) => {
                self.invalidate();
                let label = if granted {
                    "Extension allowed"
                } else {
                    "Extension withdrawn"
                };
                vec![Notice::success(
                    label,
                    format!(
                        "{}@{} · active={}",
                        version.id, version.version, version.active
                    ),
                )]
            }
            Err(error) => vec![Notice::error(
                "The extension decision failed",
                error.to_string(),
            )],
        }
    }

    fn overlay_pair(&mut self, instance_id: Option<String>) -> Vec<Notice> {
        let pairing = self
            .state
            .services()
            .pairing
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .issue(instance_id);
        self.probe.pairing_code = Some(pairing.code.clone());
        self.probe.pairing_instance = pairing.instance_id.clone();
        let detail = match &pairing.instance_id {
            Some(instance) => format!("{instance} · enter the code once within a minute"),
            None => "install · enter the code once within a minute".to_string(),
        };
        vec![Notice::info("Pairing code issued", detail)]
    }

    fn overlay_rotate(&mut self, instance_id: Option<String>) -> Vec<Notice> {
        self.probe.pairing_code = None;
        self.probe.pairing_instance = None;
        let result = match &instance_id {
            Some(instance) => self
                .state
                .core()
                .rotate_instance_capability(instance)
                .map(|_| format!("The capability of {instance} was rotated")),
            None => self
                .state
                .core()
                .rotate_install_capability()
                .map(|_| "The install capability was rotated".to_string()),
        };
        self.invalidate();
        match result {
            Ok(detail) => vec![Notice::success("Capability rotated", detail)],
            Err(error) => vec![Notice::error(
                "The capability was not rotated",
                error.to_string(),
            )],
        }
    }
}

fn import_row(session: crate::goofs::records::ImportSession) -> ImportRow {
    let mut warnings = session.preview.warnings.clone();
    for error in &session.report.checks.errors {
        if !warnings.contains(error) {
            warnings.push(error.clone());
        }
    }
    ImportRow {
        session_id: session.id,
        goof_id: session.manifest.id,
        name: session.manifest.name,
        version: String::new(),
        permissions: session
            .manifest
            .permissions
            .iter()
            .map(model::grant_label)
            .collect(),
        warnings,
        ok: session.ok,
        signature: serde_json::to_value(session.signature)
            .ok()
            .and_then(|value| value.as_str().map(str::to_string))
            .unwrap_or_else(|| format!("{:?}", session.signature)),
    }
}

fn candidate_row(candidate: crate::goofs::candidate::Candidate) -> CandidateRow {
    let rejected = candidate.status == crate::goofs::candidate::CandidateStatus::Rejected;
    let preview_states = candidate
        .report
        .preview
        .as_ref()
        .map(|capture| {
            capture
                .states
                .iter()
                .enumerate()
                .map(|(index, state)| {
                    let screenshot_path = state
                        .screenshot
                        .as_deref()
                        .filter(|shot| !shot.is_empty() && !rejected)
                        .and_then(|shot| write_preview_png(&candidate, index, shot))
                        .map(|path| path.to_string_lossy().to_string());
                    CandidatePreviewStateRow {
                        label: state.label.clone(),
                        source: if state.source.is_empty() {
                            if index == 0 {
                                "initial".to_string()
                            } else {
                                "scenario".to_string()
                            }
                        } else {
                            state.source.clone()
                        },
                        has_screenshot: screenshot_path.is_some(),
                        screenshot_path,
                        console: state.console.clone(),
                        errors: state.errors.clone(),
                    }
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    CandidateRow {
        id: candidate.id,
        goof_id: candidate.goof_id,
        kind: serde_json::to_value(candidate.kind)
            .ok()
            .and_then(|value| value.as_str().map(str::to_string))
            .unwrap_or_else(|| format!("{:?}", candidate.kind)),
        status: serde_json::to_value(candidate.status)
            .ok()
            .and_then(|value| value.as_str().map(str::to_string))
            .unwrap_or_else(|| format!("{:?}", candidate.status)),
        ready: candidate.status == crate::goofs::candidate::CandidateStatus::Ready,
        preview_status: candidate.report.preview_status.clone(),
        preview_ok: candidate
            .report
            .preview
            .as_ref()
            .is_some_and(|capture| capture.ok),
        preview_states,
        test_diff: candidate.report.test_diff.is_some(),
        view_changed: candidate.report.view_changed,
        requires_reset: candidate.report.requires_reset,
        errors: candidate.report.checks.errors.clone(),
    }
}

fn write_preview_png(
    candidate: &crate::goofs::candidate::Candidate,
    index: usize,
    screenshot: &str,
) -> Option<std::path::PathBuf> {
    let encoded = screenshot.strip_prefix("data:image/png;base64,")?;
    let digest = candidate.report.tree_sha256.get(..12).unwrap_or_default();
    let name = if digest.is_empty() {
        format!("state-{index}.png")
    } else {
        format!("{digest}-{index}.png")
    };
    let dir = candidate.artifacts.join("previews");
    let path = dir.join(name);
    if path.is_file() {
        return Some(path);
    }
    std::fs::create_dir_all(&dir).ok()?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    if bytes.is_empty() {
        return None;
    }
    std::fs::write(&path, bytes).ok()?;
    Some(path)
}

fn extension_row(version: crate::goofs::extensions::ExtensionVersion) -> ExtensionRow {
    ExtensionRow {
        id: version.id,
        version: version.version,
        status: serde_json::to_value(version.status)
            .ok()
            .and_then(|value| value.as_str().map(str::to_string))
            .unwrap_or_else(|| format!("{:?}", version.status)),
        active: version.active,
        needs_consent: version.needs_consent,
        tree_sha256: version.tree_sha256,
        rejected: version.rejected,
    }
}

fn curated_row(value: &Value) -> Option<CuratedRow> {
    Some(CuratedRow {
        id: value.get("id")?.as_str()?.to_string(),
        version: value.get("version")?.as_str()?.to_string(),
        channel: value
            .get("channel")
            .and_then(Value::as_str)
            .unwrap_or("curated")
            .to_string(),
        bytes: value.get("bytes").and_then(Value::as_u64).unwrap_or(0) as usize,
    })
}

fn twitch_client_id() -> String {
    std::env::var(TWITCH_CLIENT_ID_ENV)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_TWITCH_CLIENT_ID.to_string())
}

fn twitch_oauth_base() -> String {
    std::env::var(TWITCH_OAUTH_URL_ENV)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_OAUTH_URL.to_string())
}

fn open_browser(url: &str) -> bool {
    #[cfg(target_os = "linux")]
    let mut command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(url);
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("open");
        command.arg(url);
        command
    };
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = std::process::Command::new("cmd");
        command.args(["/C", "start", "", url]);
        command
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .is_ok()
}

fn publish(worker: &Arc<Mutex<Worker>>, events: &Sender<Event>, waker: &WakerSlot) {
    let snapshot = worker.lock().expect("worker lock").refresh();
    if events.send(Event::Snapshot(Box::new(snapshot))).is_err() {
        return;
    }
    if let Ok(slot) = waker.lock()
        && let Some(waker) = slot.as_ref()
    {
        waker();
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
                    emit_notices(&events, notices);
                    let _ = events.send(Event::Settled);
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
                let _ = tokio::task::spawn_blocking(move || {
                    let notices = worker.lock().expect("worker lock").poll_pending();
                    emit_notices(&events, notices);
                    publish(&worker, &events, &waker);
                })
                .await;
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
    pub fn start(runtime: &tokio::runtime::Handle, state: AppState, ctx: CoreCtx) -> Self {
        let (commands, command_rx) = unbounded_channel::<Command>();
        let (events, event_rx) = channel::<Event>();
        let waker: WakerSlot = Arc::new(Mutex::new(None));
        let worker = Arc::new(Mutex::new(Worker::new(state, ctx)));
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

/// Parses the pending OBS writes of a runtime response.
pub(crate) fn obs_pending_rows(value: &Value) -> Vec<ObsPendingRow> {
    value
        .get("pending")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    Some(ObsPendingRow {
                        id: item.get("id")?.as_str()?.to_string(),
                        instance_id: item
                            .get("instanceId")
                            .and_then(Value::as_str)
                            .unwrap_or("host")
                            .to_string(),
                        operation: item
                            .get("operation")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        target: item
                            .get("target")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        before: item
                            .get("before")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        after: item
                            .get("after")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}
