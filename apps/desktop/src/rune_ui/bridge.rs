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

use crate::agent::service::AgentService;
use crate::core::AppState;
use crate::creation::contract::ContractItemStatus;
use crate::creation::jobs::{CreationJob, CreationMode};
use crate::creation::service::{StartCreationRequest, StartRevisionRequest};
use crate::desktop::placement::PlacementAction;
use crate::goofs::manifest::{GoofOrigin, GoofRecord};
use crate::goofs::workspace::Workspace;
use crate::instances::rehearsal::{Action, Rehearsal};
use crate::integrations::keychain::secret_key;
use crate::integrations::obs::DEFAULT_OBS_URL;
use crate::integrations::twitch::{
    DEFAULT_OAUTH_URL, DEFAULT_TWITCH_CLIENT_ID, LoopbackAuthorization, TWITCH_CLIENT_ID_ENV,
    TWITCH_OAUTH_URL_ENV, TwitchError, TwitchOAuth, TwitchToken, TwitchTokenStore, all_scopes,
};
use crate::storage::{TwitchTokenMeta, now_ms};

use super::model::{
    self, CandidatePreviewStateRow, CandidateRow, CoreCtx, CreationItemRow, CreationRow,
    CuratedRow, ExtensionRow, Focus, GoofRow, ImportRow, KEY_LLM_BUDGET, KEY_OBS_MODE, KEY_OBS_URL,
    KEY_THEME, KEY_TTS_BUDGET, KEY_TWITCH_IDENTITY, ObsPendingRow, Probe, Snapshot, UpdateRow,
};
use super::panel_host::{PanelEntry, PanelTarget};

/// How long a library listing stays cached.
const LIBRARY_TTL_MS: i64 = 20_000;
/// How long a panel scan stays cached.
const PANEL_TTL_MS: i64 = 10_000;
/// How often the worker republishes the volatile rows.
const TICK: Duration = Duration::from_millis(1500);

mod beta;
pub use beta::Invite;

/// Everything the window asks the core to do.
#[derive(Debug, Clone)]
pub enum Command {
    Rehearse(String, Action),
    Replay(String, uuid::Uuid),
    LoadSetup(String),
    LoadRewards(uuid::Uuid),
    ChooseReward(uuid::Uuid, String, String),
    ToggleAudience(uuid::Uuid, String, String),
    InspectSetup(String),
    ResetSetup(String, String),
    SaveSetup(String, String, bool, uuid::Uuid, Vec<(String, Value)>),
    LiveControl(String, String, Value),
    Media(crate::instances::media::manage::Change),
    ImportMedia(String, String, String, std::path::PathBuf),
    Assign(String, String, String, Value),
    Refresh,
    Focus {
        session_id: Option<String>,
        goof_id: Option<String>,
        instance_id: Option<String>,
        creation_id: Option<String>,
    },
    SetTheme(String),
    SetSetting {
        key: String,
        value: String,
    },
    CreateGoof {
        source_id: String,
    },
    CreationStart {
        description: String,
    },
    CreationFeedback {
        job_id: String,
        message: String,
    },
    CreationApprove {
        job_id: String,
    },
    CreationNarrow {
        job_id: String,
    },
    CreationCancel {
        job_id: String,
    },
    CreationResume {
        job_id: String,
    },
    CreationRevise {
        goof_id: String,
        message: String,
    },
    GoofValidate {
        goof_id: String,
    },
    InstanceStart {
        goof_id: String,
    },
    StartSaved {
        goof_id: String,
        instance_id: String,
        fresh: bool,
    },
    InstanceStop {
        instance_id: String,
    },
    InstanceStreamStop {
        instance_id: String,
        armed: bool,
    },
    OpenOverlay {
        instance_id: String,
    },
    /// One OBS placement step of a running overlay.
    Placement {
        instance_id: String,
        action: PlacementAction,
        request: Option<uuid::Uuid>,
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
    BetaConnect,
    BetaDevice,
    BetaOpen,
    BetaExchange(Invite),
    BetaLogout,
    TwitchPoll,
    TwitchDisconnect,
    ServerSignIn,
    ServerSignOut,
    ServerRefresh,
    LibrarySync,
    UpdatesCheck,
    PanelReload,
    PanelAction {
        target: PanelTarget,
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
    GoofRename {
        goof_id: String,
        name: String,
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
    TtsInstall {
        model_id: String,
    },
    TtsUse {
        model_id: String,
    },
    TtsOpenLink {
        model_id: String,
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
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    Preview(Option<super::preview::Endpoint>),
    Snapshot(Box<Snapshot>),
    Placement(
        uuid::Uuid,
        Box<crate::desktop::placement::PlacementView>,
        String,
    ),
    SetupRoute(String, bool),
    PracticeReady(String),
    Replayed(String, String),
    PracticeStopped(String),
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
    samples: crate::instances::audition::Audition,
    setup: Option<crate::instances::setup::Setup>,
    media: Option<crate::instances::media::manage::Library>,
    rehearsal: Option<Rehearsal>,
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
    beta_device: Option<beta::Device>,
    probed_obs: bool,
    obs_retry_until: Option<i64>,
    obs_watch_port: Option<u16>,
    obs_retry_after: i64,
    server_pending: bool,
    update_manifest: Option<Value>,
    reported_creations: std::collections::HashSet<String>,
    creation_failures_seeded: bool,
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
            beta_device: None,
            samples: Default::default(),
            setup: None,
            media: None,
            rehearsal: None,
            probed_obs: false,
            obs_retry_until: None,
            obs_watch_port: None,
            obs_retry_after: 0,
            server_pending: false,
            update_manifest: None,
            reported_creations: std::collections::HashSet::new(),
            creation_failures_seeded: false,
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
        let creation: Vec<CreationRow> = self
            .state
            .services()
            .creation
            .jobs()
            .unwrap_or_default()
            .into_iter()
            .rev()
            .take(64)
            .map(creation_row)
            .collect();
        let creation_changed = creation.len() != self.probe.creation.len()
            || creation
                .iter()
                .zip(self.probe.creation.iter())
                .any(|(new, old)| {
                    new.id != old.id
                        || new.stage != old.stage
                        || new.updated_at != old.updated_at
                        || new.goof_id != old.goof_id
                        || new.revision != old.revision
                        || new.result != old.result
                });
        if creation_changed {
            self.goofs_at = 0;
            self.panels_at = 0;
        }
        let first_creation_snapshot = !self.creation_failures_seeded;
        self.creation_failures_seeded = true;
        let mut failed = Vec::new();
        for job in &creation {
            if job.stage != "failed" {
                continue;
            }
            let key = format!("{}:{}", job.id, job.updated_at);
            if self.reported_creations.insert(key) && !first_creation_snapshot {
                failed.push(job.clone());
            }
        }
        for job in failed {
            let detail = job
                .error
                .clone()
                .unwrap_or_else(|| "The creation run failed.".to_string());
            let label = job
                .goof_id
                .clone()
                .or_else(|| {
                    let text = job.description.trim();
                    if text.is_empty() {
                        None
                    } else {
                        Some(text.chars().take(48).collect::<String>())
                    }
                })
                .unwrap_or_else(|| job.id.clone());
            let session = job
                .result
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or("none");
            let candidate = job
                .result
                .get("candidateId")
                .and_then(Value::as_str)
                .unwrap_or("none");
            let context = format!(
                "Creation job: {}\nMode: {}\nGoof: {}\nCandidate: {}\nAgent session: {}\nError tag: {}\nPlatforms: {}\nInspect: node scripts/debug.mjs creation show {}\nDiagnostics: node scripts/debug.mjs diagnostics {}",
                job.id,
                job.mode,
                job.goof_id.as_deref().unwrap_or("none"),
                candidate,
                session,
                job.error_tag.as_deref().unwrap_or("unknown"),
                job.platforms.join(", "),
                job.id,
                job.id
            );
            crate::opencode_session::report(
                "apps/desktop/src/creation/service.rs",
                0,
                &format!("Creation failed: {label}"),
                &detail,
                &context,
            );
        }
        self.probe.creation = creation;
        if now - self.goofs_at > LIBRARY_TTL_MS {
            self.goofs = model::load_library(&self.ctx);
            self.recommended = model::load_recommended(&self.ctx);
            self.goofs_at = now;
            for goof in &mut self.goofs {
                match self.state.services().goofs.runtime_consent(&goof.id) {
                    Ok(Some(grants)) => goof.grants = grants,
                    Err(e) => goof.consent_error = Some(e.message.to_string()),
                    Ok(None) => {}
                }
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
        let mut snapshot = model::build(
            &self.ctx,
            &self.focus,
            &self.probe,
            self.goofs.clone(),
            self.recommended.clone(),
            self.panels.clone(),
        );
        let instances = self.state.services().instances.clone();
        for goof in &mut snapshot.goofs {
            if let Some(visual) = snapshot
                .creation
                .iter()
                .find(|job| {
                    job.stage == "done"
                        && job.goof_id.as_ref() == Some(&goof.id)
                        && job.result_text("version") == Some(goof.version.as_str())
                })
                .and_then(|job| job.viewer_overlay)
            {
                goof.visual = Some(visual);
            }
        }
        snapshot.setup = self.setup.clone();
        snapshot.media = self.media.clone();
        snapshot.rehearsal = self.rehearsal.as_ref().map(|s| s.view.clone());
        if let Some(view) = &mut snapshot.rehearsal
            && snapshot
                .goofs
                .iter()
                .any(|goof| goof.id == view.goof_id && goof.visual == Some(false))
        {
            view.visual = false;
        }
        for instance in &mut snapshot.instances {
            instance.stream_stop_armed = instances.stream_stop_armed(&instance.id);
            instance.can_arm_stream_stop = instances.can_arm_stream_stop(&instance.id);
            instance.feedback = instances.feedback(&instance.id);
            if instance.status == "running"
                && self.focus.goof_id.as_ref() == Some(&instance.goof_id)
            {
                (instance.defs, instance.controls) = instances.studio_controls(&instance.id);
            }
            instance.placement = self.state.services().obs.placement_view(&instance.id);
        }

        snapshot
    }

    fn workspace(&self) -> Result<Workspace, String> {
        Workspace::open(&self.ctx.paths.workspace, self.ctx.builtin.clone())
            .map_err(|error| error.to_string())
    }

    fn sample_assignment(&self, id: &str) -> Vec<Notice> {
        if let Some(setup) = &self.setup
            && let Err(e) = self
                .state
                .services()
                .instances
                .sample(setup, id, &self.samples)
        {
            return vec![Notice::error("Clip unavailable", e.message.to_string())];
        }
        Vec::new()
    }

    fn apply(&mut self, command: Command) -> Vec<Notice> {
        match command {
            Command::Media(change) => {
                use crate::instances::media::manage::{Change, update};
                let editing = !matches!(change, Change::List);
                match update(&self.state.services().instances, change) {
                    Ok(items) => {
                        self.media = Some(items);
                        if editing {
                            self.setup = None;
                        }
                        Vec::new()
                    }
                    Err(e) => vec![Notice::error("Media library", e.message.to_string())],
                }
            }
            Command::ResetSetup(goof, tree) => {
                let Some(setup) = self
                    .setup
                    .as_mut()
                    .filter(|s| s.goof == goof && s.tree == tree)
                else {
                    return Vec::new();
                };
                match self.state.services().instances.reset_setup(setup) {
                    Ok(()) => Vec::new(),
                    Err(e) => vec![Notice::error(
                        "Could not reset settings",
                        e.message.to_string(),
                    )],
                }
            }
            Command::SaveSetup(goof, tree, begin, draft, edits) => {
                self.samples.stop();
                let Some(setup) = self
                    .setup
                    .as_ref()
                    .filter(|s| s.goof == goof && s.tree == tree && s.draft == draft)
                    .cloned()
                else {
                    return vec![Notice::error(
                        "Reopen Configure",
                        "The selected version changed.",
                    )];
                };
                let mut setup = setup;
                let instances = &self.state.services().instances;
                for (id, value) in edits {
                    if let Err(e) = instances.edit_setup(&mut setup, &id, value) {
                        return vec![Notice::error("Settings not saved", e.message.to_string())];
                    }
                }
                let changed = match instances.save_setup(&setup) {
                    Ok(changed) => changed,
                    Err(e) => {
                        return vec![Notice::error("Settings not saved", e.message.to_string())];
                    }
                };
                if changed
                    && self
                        .rehearsal
                        .as_ref()
                        .is_some_and(|r| r.view.goof_id == goof)
                {
                    self.rehearsal = None;
                }
                setup.configured = true;
                self.setup = Some(setup);
                if begin {
                    self.rehearse(&goof, Action::Begin)
                } else {
                    Vec::new()
                }
            }
            Command::LiveControl(id, key, value) => {
                let instances = &self.state.services().instances;
                if !instances.accepts_control(&id, self.focus.goof_id.as_deref(), &key)
                    || self.focus.instance_id.as_ref().is_some_and(|i| i != &id)
                {
                    return vec![Notice::warning(
                        "Control unavailable",
                        "Check the running goof.",
                    )];
                }
                match instances.set_controls(
                    &serde_json::json!({"instanceId":id,"controlId":key,"value":value}),
                ) {
                    Ok(_) => Vec::new(),
                    Err(e) => vec![Notice::error("Control refused", e.message.to_string())],
                }
            }
            Command::LoadRewards(_) => Vec::new(),
            Command::ToggleAudience(draft, id, role) => {
                if let Some(setup) = self.setup.as_mut().filter(|s| s.draft == draft) {
                    setup.toggle_audience(&id, &role);
                }
                Vec::new()
            }
            Command::ChooseReward(draft, binding, id) => {
                if let Some(setup) = self.setup.as_mut().filter(|s| s.draft == draft) {
                    setup.choose_reward(&binding, &id);
                }
                Vec::new()
            }
            Command::LoadSetup(id) | Command::InspectSetup(id) => {
                self.setup = None;
                match self.state.services().instances.load_setup(&id) {
                    Ok(setup) => {
                        self.setup = Some(setup);
                        Vec::new()
                    }
                    Err(e) => vec![Notice::error(
                        "Could not check settings",
                        e.message.to_string(),
                    )],
                }
            }
            Command::ImportMedia(goof, tree, id, path) => {
                let Some(setup) = self
                    .setup
                    .as_mut()
                    .filter(|s| s.goof == goof && s.tree == tree)
                else {
                    return Vec::new();
                };
                match self
                    .state
                    .services()
                    .instances
                    .import_media(setup, &id, &path)
                {
                    Ok(()) => self.sample_assignment(&id),
                    Err(e) => vec![Notice::error("Media not assigned", e.message.to_string())],
                }
            }
            Command::Assign(goof, tree, id, value) => {
                let Some(setup) = self
                    .setup
                    .as_mut()
                    .filter(|s| s.goof == goof && s.tree == tree)
                else {
                    return Vec::new();
                };
                match self.state.services().instances.assign(setup, &id, value) {
                    Ok(()) => self.sample_assignment(&id),
                    Err(e) => vec![Notice::error("Setting not saved", e.message.to_string())],
                }
            }
            Command::Rehearse(id, action) => self.rehearse(&id, action),
            Command::Replay(instance, row) => {
                let Some((goof, event)) =
                    self.state.services().instances.replay_input(&instance, row)
                else {
                    return vec![Notice::warning(
                        "Replay unavailable",
                        "This event has left the live feed.",
                    )];
                };
                let notices = self.rehearse(&goof, Action::Begin);
                if !notices.is_empty() {
                    return notices;
                }
                let Some(session) = self.rehearsal.as_mut().filter(|s| s.view.goof_id == goof)
                else {
                    return vec![Notice::warning(
                        "Replay unavailable",
                        "Open Rehearse and try again.",
                    )];
                };
                match session.apply(Action::Replay(Box::new(event))) {
                    Ok(()) => Vec::new(),
                    Err(e) => vec![Notice::warning(
                        "Could not replay privately",
                        e.message.to_string(),
                    )],
                }
            }
            Command::Refresh => {
                self.invalidate();
                Vec::new()
            }
            Command::Focus {
                session_id,
                goof_id,
                instance_id,
                creation_id,
            } => {
                if goof_id
                    .as_ref()
                    .is_some_and(|id| !self.goofs.iter().any(|goof| &goof.id == id))
                {
                    self.invalidate();
                }
                if self
                    .rehearsal
                    .as_ref()
                    .is_some_and(|s| goof_id.as_ref() != Some(&s.view.goof_id))
                {
                    self.rehearsal = None;
                }
                self.focus = Focus {
                    session_id,
                    goof_id,
                    instance_id,
                    creation_id,
                };
                Vec::new()
            }
            Command::SetTheme(value) => self.set_setting(KEY_THEME, &value),
            Command::SetSetting { key, value } => self.set_setting(&key, &value),
            Command::CreateGoof { source_id } => self.create_goof(&source_id),
            Command::CreationStart { description } => self.creation_start(&description),
            Command::CreationFeedback { job_id, message } => {
                self.creation_feedback(&job_id, &message)
            }
            Command::CreationApprove { job_id } => self.creation_approve(&job_id),
            Command::CreationNarrow { job_id } => self.creation_narrow(&job_id),
            Command::CreationCancel { job_id } => self.creation_cancel(&job_id),
            Command::CreationResume { job_id } => self.creation_resume(&job_id),
            Command::CreationRevise { goof_id, message } => {
                self.creation_revise(&goof_id, &message)
            }
            Command::GoofValidate { goof_id } => self.validate_goof(&goof_id),
            Command::InstanceStart { goof_id } => self.start_instance(&goof_id),
            Command::StartSaved {
                goof_id,
                instance_id,
                fresh,
            } => {
                if !matches!(self.ctx.storage.instance(&instance_id), Ok(Some(row))
                    if row.goof_id == goof_id && row.status != "running")
                {
                    return vec![Notice::warning(
                        "Could not start",
                        "The selected instance changed. Reopen it and try again.",
                    )];
                }
                self.start_selected(&goof_id, instance_id, fresh)
            }
            Command::InstanceStop { instance_id } => self.stop_instance(&instance_id),
            Command::InstanceStreamStop { instance_id, armed } => {
                self.set_stream_stop_armed(&instance_id, armed)
            }
            Command::OpenOverlay { instance_id } => self.open_overlay(&instance_id),
            Command::Placement {
                instance_id,
                action,
                ..
            } => self.placement_action(&instance_id, action),
            Command::ApprovalDecide { id, allow } => self.decide_approval(&id, allow),
            Command::CodemodeDecide { codemode_id, allow } => {
                self.decide_codemode(&codemode_id, allow)
            }
            Command::CodemodeCancel { codemode_id } => self.cancel_codemode(&codemode_id),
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
            Command::BetaConnect => self.beta_connect(),
            Command::BetaDevice => self.beta_device_login(),
            Command::BetaOpen => self.beta_open(),
            Command::BetaExchange(invite) => self.beta_exchange(invite),
            Command::BetaLogout => self.beta_logout(),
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
            Command::OverlayPair { instance_id } => self.overlay_pair(instance_id),
            Command::OverlayRotate { instance_id } => self.overlay_rotate(instance_id),
            Command::GoofExport { goof_id } => self.goof_export(&goof_id),
            Command::GoofFork { goof_id } => self.goof_fork(&goof_id),
            Command::GoofDelete { goof_id } => self.goof_delete(&goof_id),
            Command::GoofRename { goof_id, name } => self.goof_rename(&goof_id, &name),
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
            Command::TtsInstall { model_id } => self.tts_install(&model_id),
            Command::TtsUse { model_id } => self.tts_use(&model_id),
            Command::TtsOpenLink { model_id } => self.tts_open_link(&model_id),
            Command::PanelAction {
                target: PanelTarget::Rehearsal(id),
                panel_id,
                action_id,
                payload,
            } => {
                if self.focus.goof_id.as_ref() != Some(&panel_id)
                    || !self.rehearsal.as_ref().is_some_and(|session| {
                        session.view.id == id && session.view.goof_id == panel_id
                    })
                {
                    return vec![Notice::warning(
                        "The action was refused",
                        "The rehearsal changed.",
                    )];
                }
                match crate::goofs::panel::checked_action(
                    &self.ctx.storage,
                    &panel_id,
                    &action_id,
                    payload,
                ) {
                    Ok(action) => {
                        let (key, value) = crate::goofs::panel::control(action);
                        self.rehearse(&id, Action::Control(key, value))
                    }
                    Err(error) => vec![Notice::error("The action was refused", error.to_string())],
                }
            }
            Command::PanelAction {
                target: PanelTarget::Live(instance_id),
                panel_id,
                action_id,
                payload,
            } => {
                if self.focus.goof_id.as_ref() != Some(&panel_id)
                    || self
                        .focus
                        .instance_id
                        .as_ref()
                        .is_some_and(|id| id != &instance_id)
                {
                    return vec![Notice::warning(
                        "The action was refused",
                        "The selected instance changed.",
                    )];
                }
                match self.state.services().instances.apply_panel_action(
                    &instance_id,
                    &panel_id,
                    &action_id,
                    payload,
                ) {
                    Ok(_) => vec![Notice::success(
                        "Action applied",
                        format!("{panel_id} · {action_id}"),
                    )],
                    Err(error) => vec![Notice::error("The action was refused", error.to_string())],
                }
            }
        }
    }

    fn tts_install(&mut self, model_id: &str) -> Vec<Notice> {
        let Some(spec) = crate::integrations::local_tts::find(model_id) else {
            return vec![Notice::error("Unknown TTS model", model_id.to_string())];
        };
        if matches!(
            spec.install,
            crate::integrations::local_tts::TtsInstall::External
        ) {
            return self.tts_open_link(model_id);
        }
        match crate::integrations::local_tts::start_install(self.ctx.paths.root.clone(), model_id) {
            Ok(spec) => {
                self.invalidate();
                vec![Notice::info(
                    "TTS download started",
                    format!("{} · {} MB", spec.name, spec.size_mb),
                )]
            }
            Err(error) => vec![Notice::error(
                "The TTS model was not installed",
                error.to_string(),
            )],
        }
    }

    fn poll_tts_downloads(&mut self) -> Vec<Notice> {
        let finished = crate::integrations::local_tts::take_finished_downloads();
        let mut notices = Vec::new();
        for (model_id, result) in finished {
            match result {
                Ok(()) => {
                    let _ = self.ctx.storage.set_setting(
                        crate::integrations::local_tts::KEY_TTS_LOCAL_MODEL,
                        &model_id,
                    );
                    let _ = self
                        .ctx
                        .storage
                        .set_setting(crate::integrations::local_tts::KEY_TTS_MODE, "local");
                    self.invalidate();
                    let name = crate::integrations::local_tts::find(&model_id)
                        .map(|spec| spec.name.to_string())
                        .unwrap_or_else(|| model_id.clone());
                    notices.push(Notice::success(
                        "TTS model installed",
                        format!("{name} · download complete · goofs now speak with it"),
                    ));
                }
                Err(error) => notices.push(Notice::error("The TTS model was not installed", error)),
            }
        }
        notices
    }

    fn tts_use(&mut self, model_id: &str) -> Vec<Notice> {
        let Some(spec) = crate::integrations::local_tts::find(model_id) else {
            return vec![Notice::error("Unknown TTS model", model_id.to_string())];
        };
        if !crate::integrations::local_tts::is_installed(&self.ctx.paths.root, spec) {
            return vec![Notice::error(
                "The TTS model is not installed",
                format!("Download {} first", spec.name),
            )];
        }
        let stored = self
            .ctx
            .storage
            .set_setting(crate::integrations::local_tts::KEY_TTS_LOCAL_MODEL, spec.id)
            .and_then(|()| {
                self.ctx
                    .storage
                    .set_setting(crate::integrations::local_tts::KEY_TTS_MODE, "local")
            });
        match stored {
            Ok(()) => {
                self.invalidate();
                vec![Notice::success(
                    "TTS model selected",
                    format!("{} · goofs now speak with it", spec.name),
                )]
            }
            Err(error) => vec![Notice::error(
                "The TTS model was not selected",
                error.to_string(),
            )],
        }
    }

    fn tts_open_link(&mut self, model_id: &str) -> Vec<Notice> {
        let Some(spec) = crate::integrations::local_tts::find(model_id) else {
            return vec![Notice::error("Unknown TTS model", model_id.to_string())];
        };
        let url = spec.download_url.to_string();
        if self.ctx.test_mode {
            return vec![Notice::info("Download page ready", url)];
        }
        if open_browser(&url) {
            vec![Notice::success(
                "Download page opened",
                spec.name.to_string(),
            )]
        } else {
            vec![Notice::warning("The browser did not open", url)]
        }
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

    fn creation_start(&mut self, description: &str) -> Vec<Notice> {
        let description = description.trim();
        if description.is_empty() {
            return Vec::new();
        }
        match self
            .state
            .services()
            .creation
            .start_creation(StartCreationRequest {
                description: description.to_string(),
                platforms: Vec::new(),
            }) {
            Ok(job) => {
                self.focus.creation_id = Some(job.id);
                self.focus.goof_id = job.goof_id;
                self.focus.instance_id = None;
                self.invalidate();
                Vec::new()
            }
            Err(error) => vec![Notice::error("The goof could not start", error.to_string())],
        }
    }

    fn creation_revise(&mut self, goof_id: &str, message: &str) -> Vec<Notice> {
        let message = message.trim();
        if message.is_empty() {
            return Vec::new();
        }
        match self
            .state
            .services()
            .creation
            .start_revision(StartRevisionRequest {
                goof_id: goof_id.to_string(),
                message: message.to_string(),
            }) {
            Ok(job) => {
                self.focus.creation_id = Some(job.id);
                self.focus.goof_id = Some(goof_id.to_string());
                self.invalidate();
                Vec::new()
            }
            Err(error) => vec![Notice::error(
                "The change could not start",
                error.to_string(),
            )],
        }
    }

    fn creation_feedback(&mut self, job_id: &str, message: &str) -> Vec<Notice> {
        match self
            .state
            .services()
            .creation
            .refine_contract(job_id, message)
        {
            Ok(_) => {
                self.invalidate();
                Vec::new()
            }
            Err(error) => {
                self.invalidate();
                vec![Notice::error(
                    "Could not apply your feedback",
                    error.to_string(),
                )]
            }
        }
    }

    fn creation_approve(&mut self, job_id: &str) -> Vec<Notice> {
        match self.state.services().creation.approve_contract(job_id) {
            Ok(_) => {
                self.invalidate();
                vec![Notice::success(
                    "Contract approved",
                    "Building the goof.".to_string(),
                )]
            }
            Err(error) => vec![Notice::error(
                "The contract was not approved",
                error.to_string(),
            )],
        }
    }

    fn creation_narrow(&mut self, job_id: &str) -> Vec<Notice> {
        match self.state.services().creation.choose_narrow(job_id) {
            Ok(_) => {
                let notice = Notice::info("Using the narrower request", job_id.to_string());
                self.invalidate();
                vec![notice]
            }
            Err(error) => vec![Notice::error(
                "The narrower request was not used",
                error.to_string(),
            )],
        }
    }

    fn creation_cancel(&mut self, job_id: &str) -> Vec<Notice> {
        match self.state.services().creation.cancel_job(job_id) {
            Ok(_) => {
                self.invalidate();
                vec![Notice::info("Cancelled", job_id.to_string())]
            }
            Err(error) => vec![Notice::error(
                "The job was not cancelled",
                error.to_string(),
            )],
        }
    }

    fn creation_resume(&mut self, job_id: &str) -> Vec<Notice> {
        match self.state.services().creation.resume_job(job_id) {
            Ok(job) => {
                self.invalidate();
                vec![Notice::info("Resumed", job.stage.as_str().to_string())]
            }
            Err(error) => vec![Notice::error("The job was not resumed", error.to_string())],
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
        self.start_selected(goof_id, instance_id, false)
    }

    fn start_selected(&mut self, goof_id: &str, instance_id: String, fresh: bool) -> Vec<Notice> {
        match self
            .state
            .services()
            .instances
            .start_with_state(&instance_id, fresh)
        {
            Ok(instance) => {
                self.rehearsal = None;
                self.focus.instance_id = Some(instance_id.clone());
                self.focus.goof_id = Some(goof_id.to_string());
                self.invalidate();
                let name = instance
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Live controls are ready.");
                vec![Notice::success("Goof started", name)]
            }
            Err(error)
                if error.tag == "instance_not_ready" && error.message.contains("tree_changed") =>
            {
                vec![Notice::warning(
                    "The goof changed",
                    "Choose Start fresh for an updated bundled example. For other edits, review the goof in Workbench.",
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

    fn set_stream_stop_armed(&mut self, instance_id: &str, armed: bool) -> Vec<Notice> {
        match self
            .state
            .services()
            .instances
            .set_stream_stop_armed(instance_id, armed)
        {
            Ok(()) => vec![Notice::success(
                if armed {
                    "Stream stop armed"
                } else {
                    "Stream stop disarmed"
                },
                instance_id.to_string(),
            )],
            Err(error) => vec![Notice::error(
                if armed {
                    "The stream stop was not armed"
                } else {
                    "The stream stop was not disarmed"
                },
                error.message.to_string(),
            )],
        }
    }

    fn rehearse(&mut self, id: &str, action: Action) -> Vec<Notice> {
        if matches!(action, Action::Begin) {
            if self
                .rehearsal
                .as_ref()
                .is_some_and(|r| r.view.goof_id == id)
            {
                return Vec::new();
            }
            return match self.state.services().instances.rehearse(id) {
                Ok(session) => {
                    self.rehearsal = Some(session);
                    Vec::new()
                }
                Err(e) => vec![Notice::error(
                    "Could not start rehearsal",
                    e.message.to_string(),
                )],
            };
        }
        let Some(session) = self.rehearsal.as_mut().filter(|s| s.view.id == id) else {
            return Vec::new();
        };
        match action {
            Action::End => self.rehearsal = None,
            Action::Preview(mode) => {
                if !self.ctx.core.mode().headless
                    && !open_browser(&format!("{}&mock={mode}", session.url()))
                {
                    return vec![Notice::warning(
                        "Preview did not open",
                        "Check your default browser.",
                    )];
                }
            }
            action => {
                if let Err(e) = session.apply(action) {
                    return vec![Notice::warning("Rehearsal paused", e.message.to_string())];
                }
            }
        }
        Vec::new()
    }

    fn placement_action(&mut self, instance_id: &str, action: PlacementAction) -> Vec<Notice> {
        let obs = self.state.services().obs.clone();
        // OBS can start after Studio. Only the picker may reconnect; Add requires the previewed client.
        if matches!(action, PlacementAction::Scenes) && obs.local_obs_offline() {
            let notices = self.obs_detect();
            if !self.probe.obs_online {
                if !notices.is_empty() {
                    return notices;
                }
                let hint = if !self.probe.obs_running {
                    "Start OBS, then click Choose scene again."
                } else if !self.probe.obs_config_enabled {
                    "In OBS, open Tools > WebSocket Server Settings, enable the server, then click Choose scene again."
                } else {
                    "Wait for OBS to finish starting, then click Choose scene again."
                };
                return vec![Notice::warning("OBS is not connected", hint)];
            }
        }
        match obs.placement_action(instance_id, action) {
            Ok(()) => Vec::new(),
            Err(error) => vec![Notice::error(
                "Could not finish OBS placement",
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
        self.obs_watch_port = value["port"]
            .as_u64()
            .and_then(|port| u16::try_from(port).ok())
            .filter(|_| value["configEnabled"] == true);
        self.obs_retry_after = if value["error"].is_string() {
            now_ms() + 30_000
        } else {
            0
        };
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
                self.obs_watch_port = None;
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
        let now = now_ms();
        if self.obs_retry_until.is_some_and(|until| now > until) {
            self.set_obs_retry(None);
        }
        let obs = self.state.services().obs.clone();
        if self.obs_retry_until.is_none() {
            let Some(port) = self.obs_watch_port else {
                return Vec::new();
            };
            if !obs.local_obs_offline() {
                return Vec::new();
            }
            if self.probe.obs_online {
                self.probe.obs_online = false;
                self.adopt_obs_state(&serde_json::json!({}));
            }
            // While OBS is closed, avoid repeating keychain writes and full discovery on each tick.
            if now < self.obs_retry_after || !crate::integrations::obs_local::reachable(port) {
                return Vec::new();
            }
        }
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
        self.set_obs_retry(None);
        let url = self
            .ctx
            .setting(KEY_OBS_URL)
            .unwrap_or_else(|| DEFAULT_OBS_URL.to_string());
        if self
            .obs_watch_port
            .is_some_and(|port| url != format!("ws://127.0.0.1:{port}"))
        {
            self.obs_watch_port = None;
        }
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
                if !opened && self.probe.beta == model::BetaStep::Browser {
                    authorization.cancel();
                    return self.beta_browser_failed();
                }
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
            Err(_) if self.probe.beta == model::BetaStep::Browser => self.beta_browser_failed(),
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
        if crate::integrations::server::beta_url().is_some() {
            self.beta_tick();
        }
        let mut notices = self.poll_tts_downloads();
        notices.extend(self.poll_server_auth());
        notices.extend(self.poll_obs_retry());
        if let Some(session) = self.rehearsal.as_mut()
            && let Err(e) = session.poll()
        {
            notices.push(Notice::warning("Rehearsal paused", e.message.to_string()));
        }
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
        let beta = self.probe.beta == model::BetaStep::Browser;
        let code = match result {
            Ok(code) => code,
            Err(_) if beta => return self.beta_browser_failed(),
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
            Err(_) if beta => return self.beta_browser_failed(),
            Err(error) => return vec![Notice::error("Twitch cannot exchange the code", error)],
        };
        match oauth.exchange_code(&code, verifier, redirect_uri) {
            Ok(token) if beta => self.beta_token(token),
            Err(_) if beta => self.beta_browser_failed(),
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

    fn goof_rename(&mut self, goof_id: &str, name: &str) -> Vec<Notice> {
        match self.state.services().goofs.rename_goof(goof_id, name) {
            Ok(record) => {
                self.invalidate();
                vec![Notice::success("Goof renamed", record.authoring.name)]
            }
            Err(error) => vec![Notice::error("The goof was not renamed", error.to_string())],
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
                let existing = self.state.services().goofs.goof_exists(&id);
                self.probe.pending_import = Some(import_row(session, existing));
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
        let service = self.state.services().goofs.clone();
        let consents = if matches!(
            decision,
            goofs_protocol::GoofImportDecision::InstallEnabled
                | goofs_protocol::GoofImportDecision::ReplaceArchive
        ) {
            match service.import_session(session_id) {
                Ok(session) => session
                    .preview
                    .required_permissions
                    .into_iter()
                    .map(|permission| goofs_protocol::PermissionGrant {
                        action: permission.action,
                        resource: permission.resource,
                        effect: goofs_protocol::Effect::Allow,
                    })
                    .collect(),
                Err(error) => {
                    return vec![Notice::error(
                        "The import was not installed",
                        error.to_string(),
                    )];
                }
            }
        } else {
            Vec::new()
        };
        let request = crate::goofs::records::ImportDecisionRequest {
            session_id: session_id.to_string(),
            decision,
            consents,
            new_id: None,
        };
        match service.decide_import(request) {
            Ok(outcome) => {
                self.probe.pending_import = None;
                self.invalidate();
                if outcome.status == crate::goofs::ImportStatus::Declined {
                    vec![Notice::info(
                        "Import declined",
                        "The package was not added".to_string(),
                    )]
                } else {
                    vec![Notice::success(
                        "Import installed",
                        format!("{} · enabled={}", outcome.goof_id, outcome.enabled),
                    )]
                }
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
                let existing = self.state.services().goofs.goof_exists(&goof_id);
                self.probe.pending_import = Some(import_row(session, existing));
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
        if self.ctx.test_mode || open_browser(&path) {
            Vec::new()
        } else {
            vec![Notice::warning("The preview did not open", path)]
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

fn import_row(session: crate::goofs::records::ImportSession, existing: bool) -> ImportRow {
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
        integrations: session
            .manifest
            .integrations
            .iter()
            .map(model::wire_name)
            .collect(),
        permissions: session
            .preview
            .required_permissions
            .iter()
            .map(model::grant_label)
            .collect(),
        warnings,
        ok: session.ok,
        signature: serde_json::to_value(session.signature)
            .ok()
            .and_then(|value| value.as_str().map(str::to_string))
            .unwrap_or_else(|| format!("{:?}", session.signature)),
        existing,
    }
}

fn creation_row(job: CreationJob) -> CreationRow {
    let items = job
        .contract
        .as_ref()
        .map(|contract| {
            contract
                .items
                .iter()
                .map(|item| CreationItemRow {
                    id: item.id.clone(),
                    text: item.text.clone(),
                    outward: item.outward,
                    status: match item.status {
                        ContractItemStatus::Active => "active".to_string(),
                        ContractItemStatus::Removed => "removed".to_string(),
                    },
                })
                .collect()
        })
        .unwrap_or_default();
    let name = job
        .contract
        .as_ref()
        .and_then(|contract| contract.name.clone())
        .or_else(|| {
            job.result
                .as_ref()
                .and_then(|result| result.get("title"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .filter(|name| !name.trim().is_empty());
    let (error, error_tag) = match job.error.as_ref() {
        Some(error) => (Some(error.to_string()), Some(error.tag.clone())),
        None => (None, None),
    };
    CreationRow {
        id: job.id,
        draft_id: job.draft_id,
        goof_id: job.goof_id,
        name,
        mode: match job.mode {
            CreationMode::Create => "create".to_string(),
            CreationMode::Revise => "revise".to_string(),
        },
        stage: job.stage.as_str().to_string(),
        revision: job.contract_revision,
        viewer_overlay: job
            .contract
            .as_ref()
            .and_then(|contract| contract.viewer_overlay),
        description: job.description,
        platforms: job.platforms,
        items,
        result: job.result.unwrap_or(Value::Null),
        error,
        error_tag,
        created_at: job.created_at,
        updated_at: job.updated_at,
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
                    let visible_pixels =
                        state.overlay.as_ref().map(|overlay| overlay.visible_pixels);
                    let screenshot = state
                        .screenshot
                        .as_deref()
                        .filter(|shot| !shot.is_empty() && !rejected);
                    let screenshot_path = screenshot
                        .filter(|_| visible_pixels != Some(0))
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
                        has_screenshot: screenshot_path.is_some()
                            || (visible_pixels == Some(0) && screenshot.is_some()),
                        screenshot_path,
                        visible_pixels,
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
    if crate::integrations::server::beta_url().is_some() {
        return DEFAULT_TWITCH_CLIENT_ID.into();
    }
    std::env::var(TWITCH_CLIENT_ID_ENV)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_TWITCH_CLIENT_ID.to_string())
}

fn twitch_oauth_base() -> String {
    if crate::integrations::server::beta_url().is_some() {
        return crate::integrations::twitch::twitch_setting(
            TWITCH_OAUTH_URL_ENV,
            DEFAULT_OAUTH_URL,
        );
    }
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
        let mut command = std::process::Command::new("rundll32.exe");
        command.args(["url.dll,FileProtocolHandler", url]);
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
    let mut worker = worker.lock().expect("worker lock");
    let snapshot = worker.refresh();
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    if !worker.ctx.core.mode().headless {
        let endpoint = worker
            .rehearsal
            .as_ref()
            .filter(|_| snapshot.rehearsal.as_ref().is_some_and(|view| view.visual))
            .filter(|_| {
                worker
                    .state
                    .overlay_state()
                    .assets
                    .read()
                    .is_ok_and(|assets| assets.shell().is_some())
            })
            .map(|s| super::preview::Endpoint(s.view.id.clone(), s.url().to_owned()));
        let _ = events.send(Event::Preview(endpoint));
    }
    drop(worker);
    if events.send(Event::Snapshot(Box::new(snapshot))).is_err() {
        return;
    }
    if let Ok(slot) = waker.lock()
        && let Some(waker) = slot.as_ref()
    {
        waker();
    }
}

fn load_rewards(
    worker: Arc<Mutex<Worker>>,
    events: Sender<Event>,
    waker: WakerSlot,
    draft: uuid::Uuid,
) {
    use crate::instances::setup::Rewards;
    let twitch = {
        let mut guard = worker.lock().expect("worker lock");
        let Some(setup) = guard.setup.as_mut().filter(|s| s.draft == draft) else {
            return;
        };
        if matches!(setup.rewards, Rewards::Loading) {
            return;
        }
        setup.rewards = Rewards::Loading;
        guard.state.services().twitch.clone()
    };
    publish(&worker, &events, &waker);
    let result = match twitch.reward_catalog() {
        Ok(items) => Rewards::Ready(items),
        Err(e) => Rewards::Failed(match e.tag.as_str(){
            "twitch_not_connected"=>"Connect your Twitch channel in Settings, then try again.",
            "twitch_scope_missing"=>"Reconnect Twitch in Settings to grant access to Channel Points.",
            "twitch_rate_limited"=>"Twitch is limiting requests. Try again in a minute.",
            _=>"Couldn’t load rewards. Check that Channel Points are available on your channel, then try again.",
        }.into()),
    };
    {
        let mut guard = worker.lock().expect("worker lock");
        let Some(setup) = guard.setup.as_mut().filter(|s| s.draft == draft) else {
            return;
        };
        setup.rewards = result;
    }
    publish(&worker, &events, &waker);
}

async fn run(
    worker: Arc<Mutex<Worker>>,
    mut commands: UnboundedReceiver<Command>,
    events: Sender<Event>,
    waker: WakerSlot,
) {
    let mut ticker = tokio::time::interval(TICK);
    let mut download_ticker = tokio::time::interval(Duration::from_millis(250));
    loop {
        tokio::select! {
            command = commands.recv() => {
                let Some(command) = command else { break };
                let worker = worker.clone();
                let events = events.clone();
                let waker = waker.clone();
                if let Command::LoadRewards(draft)=command{
                    tokio::task::spawn_blocking(move ||load_rewards(worker,events,waker,draft));
                    continue;
                }
                let done = tokio::task::spawn_blocking(move || {
                    let mut guard=worker.lock().expect("worker lock");
                    let route=match &command{
                        Command::InspectSetup(id)=>Some((id.clone(),true)),
                        Command::SaveSetup(id,..)=>Some((id.clone(),false)),
                        _=>None,
                    };
                    let replay=if let Command::Replay(id,_)=&command {Some(id.clone())} else {None};
                    let stopped=match &command {
                        Command::Rehearse(id,Action::Begin)|Command::InspectSetup(id)=>Some((id.clone(),false)),
                        Command::Rehearse(_,Action::End)=>guard.rehearsal.as_ref().map(|r|(r.view.goof_id.clone(),true)),
                        _=>None,
                    };
                    let placement=match &command{
                        Command::Placement{instance_id,request:Some(request),..}=>Some((instance_id.clone(),*request)),
                        _=>None,
                    };
                    let notices=guard.apply(command);
                    if let Some(instance)=replay && notices.is_empty() && let Some(s)=&guard.rehearsal {
                        let _=events.send(Event::Replayed(s.view.goof_id.clone(),instance));
                    }
                    if let Some((id,request))=placement{
                        let view=guard.state.services().obs.placement_view(&id);
                        let message=notices.first().map(|n|n.detail.clone()).unwrap_or_default();
                        let _=events.send(Event::Placement(request,Box::new(view),message));
                    }
                    if let Some((id,end))=stopped && (end || !notices.is_empty()){
                        let _=events.send(Event::PracticeStopped(id));
                    }
                    if let Some((id,first))=route && notices.is_empty(){
                        let event = if first && !guard.setup.as_ref().is_some_and(|s|!s.configured&&!s.fields.is_empty()){
                            Event::PracticeReady(id)
                        } else {
                            Event::SetupRoute(id,first)
                        };
                        let _=events.send(event);
                    }
                    drop(guard);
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
            _ = download_ticker.tick() => {
                if crate::integrations::local_tts::has_active_downloads()
                    || crate::integrations::local_tts::has_finished_downloads()
                {
                    let worker = worker.clone();
                    let events = events.clone();
                    let waker = waker.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        let notices = worker.lock().expect("worker lock").poll_tts_downloads();
                        emit_notices(&events, notices);
                        publish(&worker, &events, &waker);
                    })
                    .await;
                }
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
