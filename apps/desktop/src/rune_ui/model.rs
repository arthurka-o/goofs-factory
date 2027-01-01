//! The bounded view-model the native window renders, built on a background thread.
//! The UI thread never opens the database, the workspace or a socket.

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, Result};
use goofs_protocol::PermissionGrant;
use serde_json::Value;

use crate::cli::Cli;
use crate::core::{AppConfig, AppCore, AppState, CoreOptions, ProfilePaths, RunMode};
use crate::creation::jobs::JobStage;
use crate::desktop::placement::PlacementView;
use crate::goofs::manifest::{GoofOrigin, GoofRecord};
use crate::goofs::workspace::{Workspace, resolve_builtin};
use crate::integrations::keychain::SecretStore;
use crate::storage::{Storage, now_ms};

use super::alerts::{self, Alert};
use super::panel_host::{self, PanelEntry};

/// Most recent sessions checked for pending approvals.
pub const MAX_SESSIONS: usize = 64;
/// Most approval records checked for alerts.
pub const MAX_APPROVALS: usize = 64;
/// Most workspace snapshots of one session.
pub const MAX_SNAPSHOTS: usize = 32;
pub const KEY_THEME: &str = "ui.theme";
pub const KEY_TWITCH_IDENTITY: &str = "integration.twitch.identity";
pub const KEY_OBS_URL: &str = "integration.obs.url";
pub const KEY_OBS_MODE: &str = "integration.obs.write_mode";
pub const KEY_LLM_MODE: &str = "integration.llm.mode";
pub const KEY_LLM_ACCOUNT: &str = "integration.llm.account";
pub const KEY_LLM_BUDGET: &str = "integration.llm.budget";
pub use crate::integrations::local_tts::KEY_TTS_MODE;
pub(crate) use crate::integrations::tts::KEY_VENDOR as KEY_TTS_VENDOR;
pub const KEY_TTS_BUDGET: &str = "integration.tts.budget";
pub const KEY_SERVER_URL: &str = "integration.server.url";
pub const KEY_SERVER_MODE: &str = crate::integrations::SERVER_MODE_SETTING;

/// The handles the background worker reads the core through.
#[derive(Clone)]
pub struct CoreCtx {
    pub core: AppCore,
    pub paths: ProfilePaths,
    pub storage: Storage,
    pub secrets: Arc<dyn SecretStore>,
    pub test_mode: bool,
    pub live: bool,
    pub builtin: Option<PathBuf>,
}

impl CoreCtx {
    /// Opens the profile of one command line; the running core already owns the same files.
    pub fn open(cli: &Cli) -> Result<Self> {
        let options = CoreOptions {
            profile: cli.profile.clone(),
            mode: RunMode {
                headless: cli.headless,
                live: cli.live,
                test_mode: cli.test_mode,
            },
            requested_port: cli.port,
        };
        let core = AppCore::initialize(&options)
            .with_context(|| "opening the core of the window".to_string())?;
        let paths = core.paths().clone();
        let storage = core.storage().clone();
        let secrets = core.secrets().clone();
        let builtin = resolve_builtin(None, &paths.resources);
        Ok(Self {
            core,
            paths,
            storage,
            secrets,
            test_mode: cli.test_mode,
            live: cli.live,
            builtin,
        })
    }

    /// Opens the view context over the already initialized app state.
    pub fn from_state(state: &AppState) -> Self {
        let core = state.core().clone();
        let paths = core.paths().clone();
        let storage = core.storage().clone();
        let secrets = core.secrets().clone();
        let mode = core.mode();
        let builtin = resolve_builtin(None, &paths.resources);
        Self {
            core,
            paths,
            storage,
            secrets,
            test_mode: mode.test_mode,
            live: mode.live,
            builtin,
        }
    }

    /// The persisted service file of the running core.
    pub fn service_config(&self) -> Option<AppConfig> {
        let raw = std::fs::read_to_string(&self.paths.service_file).ok()?;
        serde_json::from_str(&raw).ok()
    }

    /// The base URL of the local overlay server.
    pub fn base_url(&self) -> String {
        let port = self.service_config().map(|config| config.port).unwrap_or(0);
        format!("http://127.0.0.1:{port}")
    }

    pub fn language(&self) -> super::i18n::Language {
        super::i18n::Language::from_code(&setting_or(self, super::i18n::KEY, "en"))
    }

    /// One setting of the profile.
    pub fn setting(&self, key: &str) -> Option<String> {
        self.storage
            .setting(key)
            .ok()
            .flatten()
            .filter(|value| !value.is_empty())
    }
}

/// What the window is looking at; the worker loads only the rows it needs.
#[derive(Debug, Clone, Default)]
pub struct Focus {
    pub visit: u64,
    pub goof_id: Option<String>,
    pub instance_id: Option<String>,
    pub creation_id: Option<String>,
}

/// One configurable keyboard shortcut.
#[derive(Debug, Clone, Default)]
pub struct ShortcutRow {
    pub key: String,
    pub label: String,
    pub value: String,
    pub display: String,
    pub default_value: String,
    pub valid: bool,
}

/// The profile row of the settings screen.
#[derive(Debug, Clone, Default)]
pub struct ProfileRow {
    pub root: String,
    pub workspace: String,
    pub port: u16,
    pub url: String,
    pub test_mode: bool,
    pub live: bool,
    pub version: String,
    pub theme: String,
    pub language: super::i18n::Language,
    pub shortcuts: Vec<ShortcutRow>,
}

/// One goof of the library.
#[derive(Debug, Clone, Default)]
pub struct GoofRow {
    pub grants: Vec<PermissionGrant>,
    pub consent_error: Option<String>,
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub origin: String,
    pub read_only: bool,
    pub bundled_content: bool,
    pub stale: bool,
    pub tree_sha256: String,
    pub path: String,
    pub permissions: Vec<String>,
    pub integrations: Vec<String>,
    pub scenarios: usize,
    pub generated_error: Option<String>,
    pub files: Vec<String>,
    pub lineage: Option<String>,
    /// Whether the goof renders an overlay; None until a manifest says.
    pub visual: Option<bool>,
    pub needs_setup: bool,
    pub saved_triggers: Option<Arc<Value>>,
    pub uses_chat: bool,
    pub event_grant: bool,
    pub example: Option<(String, String)>,
}

impl GoofRow {
    pub fn display_description(&self) -> &str {
        if self.bundled_content {
            super::i18n::tr(&self.description)
        } else {
            &self.description
        }
    }
}

/// One live instance of a goof.
#[derive(Debug, Clone, Default)]
pub struct InstanceRow {
    pub id: String,
    pub goof_id: String,
    pub name: String,
    pub status: String,
    pub fingerprint: String,
    pub updated_at: i64,
    pub saved_progress: Option<crate::instances::SavedProgress>,
    pub retry_on_restart: bool,
    pub overlay_url: String,
    pub state: Value,
    pub stream_stop_armed: bool,
    pub can_arm_stream_stop: bool,
    pub feedback: crate::instances::LiveFeedback,
    pub example_panel: Option<Arc<crate::instances::setup::ExamplePanel>>,
    pub access: Option<Arc<crate::instances::LiveAccess>>,
    pub live_only: Option<Box<GoofRow>>,
    pub defs: Value,
    pub controls: Value,
    /// The OBS placement of this instance's overlay.
    pub placement: PlacementView,
}

/// One behaviour sentence of a creation contract.
#[derive(Debug, Clone, Default)]
pub struct CreationItemRow {
    pub id: String,
    pub text: String,
    pub outward: bool,
    pub action: Option<String>,
    pub status: String,
}

/// One creation or revision job shown by the window.
#[derive(Debug, Clone)]
pub struct CreationRow {
    pub card_description: Option<String>,
    pub approved: bool,
    pub id: String,
    pub draft_id: String,
    pub goof_id: Option<String>,
    pub name: Option<String>,
    pub mode: String,
    pub stage: JobStage,
    pub revision: u32,
    pub description: String,
    pub platforms: Vec<String>,
    pub items: Vec<CreationItemRow>,
    pub viewer_overlay: Option<bool>,
    pub visual_direction: Option<String>,
    pub result: Value,
    pub error: Option<String>,
    pub error_tag: Option<String>,
    pub error_retryable: Option<bool>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl CreationRow {
    pub fn latest_reply(&self) -> Option<&Value> {
        self.result["review"]
            .as_array()
            .and_then(|turns| turns.last())
            .filter(|turn| turn["role"] == "assistant")
    }

    pub fn choices(&self) -> &[Value] {
        self.latest_reply()
            .and_then(|turn| turn["choices"].as_array())
            .map(Vec::as_slice)
            .unwrap_or_default()
    }

    pub fn matches_installation(&self, goof: &GoofRow) -> bool {
        self.stage == JobStage::Done
            && self.goof_id.as_ref() == Some(&goof.id)
            && !goof.stale
            && self.result_text("version") == Some(goof.version.as_str())
            && self.result_text("treeSha256") == Some(goof.tree_sha256.as_str())
    }

    /// One string field of the job result.
    pub fn result_text(&self, key: &str) -> Option<&str> {
        self.result.get(key).and_then(Value::as_str)
    }

    /// The outcome recorded by interpret or a contract edit.
    pub fn outcome(&self) -> Option<&str> {
        self.result_text("outcome")
    }

    /// The active behaviour sentences of the contract.
    pub fn active_items(&self) -> impl Iterator<Item = &CreationItemRow> {
        self.items.iter().filter(|item| item.status == "active")
    }
}

/// Links pending approvals to their goofs.
pub(super) struct SessionRow {
    pub id: String,
    pub goof_id: Option<String>,
}

/// One approval decision, pending or taken.
#[derive(Debug, Clone, Default)]
pub struct ApprovalRow {
    pub id: String,
    pub session_id: Option<String>,
    pub action: String,
    pub resource: String,
    pub decision: String,
    pub decided_at: i64,
    pub reason: Option<String>,
    pub codemode_id: Option<String>,
}

/// Workspace change details used by approval alerts.
#[derive(Debug, Clone, Default)]
pub struct SnapshotRow {
    pub codemode_id: Option<String>,
    pub label: String,
    pub status: String,
    pub pending_action: Option<String>,
    pub pending_resource: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum BetaStep {
    #[default]
    Checking,
    Connect,
    Browser,
    Device,
    Invite,
    Retry,
    Ready,
}

/// The Twitch row of the integrations page.
#[derive(Debug, Clone, Default)]
pub struct TwitchRow {
    pub beta: BetaStep,
    pub beta_error: Option<&'static str>,
    pub(crate) daily_tokens: Option<crate::integrations::server::DailyTokens>,
    pub identity: String,
    pub connected: bool,
    pub scopes: Vec<String>,
    pub(crate) subscribed: Option<crate::integrations::twitch::TwitchSubscriptions>,
    pub expires_at: i64,
    pub user_code: Option<String>,
    pub verification_uri: Option<String>,
    pub error: Option<String>,
}

/// One OBS write waiting for confirmation.
#[derive(Debug, Clone, Default)]
pub struct ObsPendingRow {
    pub id: String,
    pub instance_id: String,
    pub operation: String,
    pub target: String,
    pub before: String,
    pub after: String,
}

/// The OBS row of the integrations page.
#[derive(Debug, Clone, Default)]
pub struct ObsRow {
    pub url: String,
    pub write_mode: String,
    pub instance_id: Option<String>,
    pub password_set: bool,
    pub online: bool,
    pub scenes: Vec<String>,
    pub current_scene: Option<String>,
    pub inputs: Vec<String>,
    pub streaming: bool,
    pub recording: bool,
    pub detected: bool,
    pub config_found: bool,
    pub config_enabled: bool,
    pub config_path: String,
    pub running: bool,
    pub outputs_known: bool,
    pub waiting: bool,
    pub replay_buffer: bool,
    pub virtual_camera: bool,
    pub pending_reverts: usize,
    pub pending: Vec<ObsPendingRow>,
    pub error: Option<String>,
}

/// One model or voice row: managed gateway or bring your own key.
#[derive(Debug, Clone, Default)]
pub struct ModelRow {
    pub mode: String,
    pub vendor: String,
    pub model: String,
    pub account: String,
    pub budget: f64,
    pub spent: f64,
    pub key_set: bool,
}

/// One open-source local TTS option of the catalog.
#[derive(Debug, Clone, Default)]
pub struct TtsModelRow {
    pub id: String,
    pub name: String,
    pub engine: String,
    pub license: String,
    pub description: String,
    pub languages: String,
    pub voices: String,
    pub platforms: Vec<String>,
    pub size_mb: u32,
    pub model_mb: u32,
    pub engine_mb: u32,
    pub ram_mb: u32,
    pub rtf: f32,
    pub in_app: bool,
    pub installed: bool,
    pub active: bool,
    pub downloading: bool,
    pub download_phase: String,
    pub download_percent: f32,
    pub download_downloaded_bytes: u64,
    pub download_total_bytes: u64,
    pub download_url: String,
    pub source_url: String,
    pub license_url: String,
    pub notes: String,
}

/// The local TTS page: engine state, installed models and the catalog.
#[derive(Debug, Clone, Default)]
pub struct TtsLocalRow {
    pub engine_ready: bool,
    pub active_model: Option<String>,
    pub active_name: Option<String>,
    pub catalog: Vec<TtsModelRow>,
}

/// How the TTS catalog is sorted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TtsSort {
    Resources,
    Speed,
    Size,
}

impl TtsSort {
    /// The label of the sort chip.
    pub fn label(self) -> &'static str {
        match self {
            TtsSort::Resources => "Lowest resources",
            TtsSort::Speed => "Fastest",
            TtsSort::Size => "Smallest download",
        }
    }
}

/// Orders the catalog by resource use, speed or download size.
pub fn sorted_tts_catalog(models: &[TtsModelRow], sort: TtsSort) -> Vec<TtsModelRow> {
    let mut rows = models.to_vec();
    rows.sort_by(|left, right| {
        let tie = |left: &TtsModelRow, right: &TtsModelRow| {
            left.ram_mb
                .cmp(&right.ram_mb)
                .then_with(|| left.rtf.total_cmp(&right.rtf))
                .then_with(|| left.size_mb.cmp(&right.size_mb))
                .then_with(|| left.id.cmp(&right.id))
        };
        match sort {
            TtsSort::Resources => tie(left, right),
            TtsSort::Speed => left
                .rtf
                .total_cmp(&right.rtf)
                .then_with(|| left.ram_mb.cmp(&right.ram_mb))
                .then_with(|| left.id.cmp(&right.id)),
            TtsSort::Size => left
                .size_mb
                .cmp(&right.size_mb)
                .then_with(|| left.ram_mb.cmp(&right.ram_mb))
                .then_with(|| left.id.cmp(&right.id)),
        }
    });
    rows
}

/// One settled usage total.
#[derive(Debug, Clone, Default)]
pub struct UsageRow {
    pub vendor: String,
    pub account: String,
    pub units: f64,
}

/// The server account row of the integrations page.
#[derive(Debug, Clone, Default)]
pub struct ServerRow {
    pub mode: String,
    pub url: String,
    pub configured: bool,
    pub connected: bool,
    pub account_id: String,
    pub email: String,
    pub plan: String,
    pub subscription_status: String,
    pub error: Option<String>,
}

/// The local loopback service: port, re-pair links, pairing code and rotation.
#[derive(Debug, Clone, Default)]
pub struct ServiceRow {
    pub url: String,
    pub re_pair_required: bool,
    pub re_pair_urls: Vec<String>,
    pub pairing_code: Option<String>,
    pub pairing_instance: Option<String>,
}

/// One cached curated artifact of the server library.
#[derive(Debug, Clone, Default)]
pub struct CuratedRow {
    pub id: String,
    pub version: String,
    pub channel: String,
    pub bytes: usize,
}

/// A staged import waiting for the user's decision.
#[derive(Debug, Clone, Default)]
pub struct ImportRow {
    pub session_id: String,
    pub goof_id: String,
    pub name: String,
    pub version: String,
    pub integrations: Vec<String>,
    pub permissions: Vec<String>,
    pub warnings: Vec<String>,
    pub ok: bool,
    pub signature: String,
    pub existing: bool,
}

/// One captured preview state of a staged candidate.
#[derive(Debug, Clone, Default)]
pub struct CandidatePreviewStateRow {
    pub label: String,
    pub source: String,
    pub has_screenshot: bool,
    pub screenshot_path: Option<String>,
    /// Pixels with non-zero alpha measured from the overlay screenshot.
    pub visible_pixels: Option<u64>,
    pub console: Vec<String>,
    pub errors: Vec<String>,
}

impl CandidatePreviewStateRow {
    /// The captured overlay screenshot had no visible pixels.
    pub fn transparent(&self) -> bool {
        self.has_screenshot && self.visible_pixels == Some(0)
    }

    /// The overlay was transparent and the state reported nothing worth showing.
    pub fn transparent_clean(&self) -> bool {
        self.transparent() && self.errors.is_empty() && self.console.is_empty()
    }
}

/// One staged candidate of the focused goof.
#[derive(Debug, Clone, Default)]
pub struct CandidateRow {
    pub id: String,
    pub goof_id: String,
    pub kind: String,
    pub status: String,
    pub ready: bool,
    pub preview_status: String,
    pub preview_ok: bool,
    pub preview_states: Vec<CandidatePreviewStateRow>,
    pub test_diff: bool,
    pub view_changed: bool,
    pub requires_reset: bool,
    pub errors: Vec<String>,
}

/// One installed extension pack version.
#[derive(Debug, Clone, Default)]
pub struct ExtensionRow {
    pub id: String,
    pub version: String,
    pub status: String,
    pub active: bool,
    pub needs_consent: bool,
    pub tree_sha256: String,
    pub rejected: Option<String>,
}

/// Everything the integrations page shows.
#[derive(Debug, Clone, Default)]
pub struct Integrations {
    pub twitch: TwitchRow,
    pub obs: ObsRow,
    pub server: ServerRow,
    pub service: ServiceRow,
    pub llm: ModelRow,
    pub tts: ModelRow,
    pub(crate) tts_setup: crate::integrations::tts::Setup,
    pub tts_local: TtsLocalRow,
    pub usage: Vec<UsageRow>,
}

impl Integrations {
    pub fn tts_ready(&self) -> bool {
        self.tts_setup == crate::integrations::tts::Setup::Ready
    }

    pub fn llm_ready(&self) -> bool {
        if self.llm.mode.eq_ignore_ascii_case("managed") {
            self.server.connected
        } else {
            self.llm.key_set
        }
    }
}

/// One snapshot of the core the window renders.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub rating: Option<super::rating::Target>,
    pub(super) changelog: Option<super::changelog::Launch>,
    pub setup: Option<crate::instances::setup::Setup>,
    pub media: Option<crate::instances::media::manage::Library>,
    pub rehearsal: Option<crate::instances::rehearsal::View>,
    pub generated_at: i64,
    pub focus: Focus,
    pub profile: ProfileRow,
    pub goofs: Vec<GoofRow>,
    pub instances: Vec<InstanceRow>,
    pub panels: Vec<PanelEntry>,
    pub integrations: Integrations,
    pub curated: Vec<CuratedRow>,
    pub pending_import: Option<ImportRow>,
    pub candidates: Vec<CandidateRow>,
    pub creation: Vec<CreationRow>,
    pub extensions: Vec<ExtensionRow>,
    pub update: crate::updater::Status,
    pub alerts: Vec<Alert>,
}

impl Snapshot {
    pub fn preferred_instance(&self, goof_id: &str) -> Option<&InstanceRow> {
        self.instances
            .iter()
            .filter(|i| i.goof_id == goof_id)
            .min_by_key(|i| {
                if i.status == "running" {
                    0
                } else if i.retry_on_restart {
                    1
                } else {
                    2
                }
            })
    }

    pub fn library_goof(&self, id: &str) -> Option<&GoofRow> {
        self.goofs.iter().find(|g| g.id == id)
    }
}

/// The probe results the worker keeps between refreshes.
#[derive(Debug, Clone, Default)]
pub struct Probe {
    pub beta: BetaStep,
    pub beta_error: Option<&'static str>,
    pub(crate) daily_tokens: Option<crate::integrations::server::DailyTokens>,
    pub obs_online: bool,
    pub obs_scenes: Vec<String>,
    pub obs_current_scene: Option<String>,
    pub obs_inputs: Vec<String>,
    pub obs_streaming: bool,
    pub obs_recording: bool,
    pub obs_detected: bool,
    pub obs_config_found: bool,
    pub obs_config_enabled: bool,
    pub obs_config_path: String,
    pub obs_running: bool,
    pub obs_outputs_known: bool,
    pub obs_waiting: bool,
    pub obs_replay_buffer: bool,
    pub obs_virtual_camera: bool,
    pub obs_pending: Vec<ObsPendingRow>,
    pub obs_error: Option<String>,
    pub twitch_user_code: Option<String>,
    pub twitch_verification_uri: Option<String>,
    pub twitch_error: Option<String>,
    pub twitch_connected: bool,
    pub twitch_metadata: Option<crate::integrations::twitch::TwitchTokenMetadata>,
    pub(crate) twitch_subscribed: Option<crate::integrations::twitch::TwitchSubscriptions>,
    pub server_error: Option<String>,
    pub pairing_code: Option<String>,
    pub pairing_instance: Option<String>,
    pub curated: Vec<CuratedRow>,
    pub pending_import: Option<ImportRow>,
    pub candidates: Vec<CandidateRow>,
    pub creation: Vec<CreationRow>,
    pub extensions: Vec<ExtensionRow>,
}

/// The label of one permission grant: action, resource and effect.
pub fn grant_label(grant: &PermissionGrant) -> String {
    let action = wire_name(&grant.action);
    let effect = wire_name(&grant.effect);
    format!("{action} {} ({effect})", grant.resource)
}

pub fn wire_name<T: serde::Serialize>(value: &T) -> String {
    serde_json::to_value(value)
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_default()
}

fn goof_row(ctx: &CoreCtx, record: &GoofRecord) -> GoofRow {
    let examples = crate::instances::rehearsal::practice_examples(record);
    let saved_triggers = crate::instances::setup::saved_setup(&ctx.storage, record)
        .ok()
        .flatten()
        .map(|saved| Arc::new(crate::instances::setup::trigger_fields(&saved)));
    GoofRow {
        grants: record.authoring.permissions.clone(),
        consent_error: None,
        id: record.id.clone(),
        name: record.authoring.name.clone(),
        description: record.authoring.description.clone().unwrap_or_default(),
        version: record.version(),
        origin: match record.origin {
            GoofOrigin::Workspace => "workspace".to_string(),
            GoofOrigin::Builtin => "curated".to_string(),
        },
        read_only: record.read_only,
        bundled_content: record.bundled_content(),
        stale: record.stale()
            && !(record.origin == GoofOrigin::Builtin
                && record.generated.is_none()
                && record.generated_error.is_none()),
        tree_sha256: record.tree_sha256.clone(),
        path: record.path.to_string_lossy().to_string(),
        permissions: record
            .authoring
            .permissions
            .iter()
            .map(grant_label)
            .collect(),
        integrations: record
            .authoring
            .integrations
            .iter()
            .map(wire_name)
            .collect(),
        scenarios: record.authoring.scenarios.len(),
        generated_error: record.generated_error.clone(),
        files: record.files.iter().map(|file| file.path.clone()).collect(),
        lineage: record
            .lineage
            .as_ref()
            .map(|lineage| format!("{} from {}", lineage.kind, lineage.parent_id)),
        visual: record.visual(),
        needs_setup: saved_triggers.is_none() && has_setup_hint(record),
        saved_triggers,
        example: examples.chat,
        uses_chat: examples.uses_chat,
        event_grant: crate::instances::grants_for_digest(
            &record.tree_sha256,
            &record.authoring.permissions,
        )
        .is_ok_and(|grants| crate::instances::can_receive_twitch_activity(&grants)),
    }
}

// The Library needs a hint without building every goof. InspectSetup uses the checked fields on open.
fn has_setup_hint(record: &GoofRecord) -> bool {
    use crate::goofs::fsutil::{read_bounded, resolve_confined};
    let path = record.authoring.files().controls;
    resolve_confined(&record.path, &path)
        .and_then(|path| read_bounded(&path, 256 * 1024))
        .is_ok_and(|bytes| {
            let code = String::from_utf8_lossy(&bytes);
            code.contains("ready.") || code.contains("bindings:")
        })
}

/// Reads every goof of the workspace and the curated sources it shadows.
pub fn load_library(ctx: &CoreCtx) -> Vec<GoofRow> {
    let Ok(workspace) = Workspace::open(&ctx.paths.workspace, ctx.builtin.clone()) else {
        return Vec::new();
    };
    let mut rows: Vec<GoofRow> = Vec::new();
    let workspace_ids = workspace.workspace_ids();
    for id in &workspace_ids {
        let Ok(dir) = workspace.goof_dir(id) else {
            continue;
        };
        if let Ok(record) = GoofRecord::load(&dir, GoofOrigin::Workspace) {
            rows.push(goof_row(ctx, &record));
        }
    }
    for id in workspace.builtin_ids() {
        if workspace_ids.contains(&id) {
            continue;
        }
        let Some(dir) = workspace.builtin_goof_dir(&id) else {
            continue;
        };
        if let Ok(record) = GoofRecord::load(&dir, GoofOrigin::Builtin) {
            rows.push(goof_row(ctx, &record));
        }
    }
    rows.sort_by(|left, right| left.name.cmp(&right.name));
    rows
}

fn setting_or(ctx: &CoreCtx, key: &str, fallback: &str) -> String {
    ctx.setting(key).unwrap_or_else(|| fallback.to_string())
}

fn setting_f64(ctx: &CoreCtx, key: &str, fallback: f64) -> f64 {
    ctx.setting(key)
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(fallback)
}

fn profile_row(ctx: &CoreCtx) -> ProfileRow {
    let port = ctx.service_config().map(|config| config.port).unwrap_or(0);
    ProfileRow {
        root: ctx.paths.root.to_string_lossy().to_string(),
        workspace: ctx.paths.workspace.to_string_lossy().to_string(),
        port,
        url: format!("http://127.0.0.1:{port}"),
        test_mode: ctx.test_mode,
        live: ctx.live,
        version: crate::build_info::VERSION.to_string(),
        theme: setting_or(ctx, KEY_THEME, "system"),
        language: ctx.language(),
        shortcuts: crate::rune_ui::shortcuts::rows(ctx),
    }
}

fn instance_rows(ctx: &CoreCtx, focus: &Focus) -> Vec<InstanceRow> {
    let Ok(records) = ctx.storage.instances() else {
        return Vec::new();
    };
    records
        .into_iter()
        .map(|record| InstanceRow {
            saved_progress: if record.status != "running"
                && focus.goof_id.as_ref() == Some(&record.goof_id)
            {
                crate::instances::SavedProgress::read(&ctx.storage, &record)
            } else {
                None
            },
            overlay_url: overlay_url(ctx, &record.id),
            state: serde_json::from_str::<Value>(&record.state_json).unwrap_or(Value::Null),
            status: record.inactive_status().to_owned(),
            retry_on_restart: record.status == "running",
            id: record.id,
            goof_id: record.goof_id,
            name: record.name,
            fingerprint: record.state_fingerprint,
            updated_at: record.updated_at,
            stream_stop_armed: false,
            can_arm_stream_stop: false,
            feedback: Default::default(),
            example_panel: None,
            access: None,
            live_only: None,
            defs: Value::Null,
            controls: Value::Null,
            placement: PlacementView::default(),
        })
        .collect()
}

/// The browser-source URL of one instance, including its capability key.
pub fn overlay_url(ctx: &CoreCtx, instance_id: &str) -> String {
    let base = ctx.base_url();
    match ctx.core.known_instance_capability(instance_id) {
        Some(key) => format!("{base}/obs/{instance_id}?key={key}"),
        None => format!("{base}/obs/{instance_id}"),
    }
}

pub(super) fn session_rows(ctx: &CoreCtx) -> Vec<SessionRow> {
    let Ok(mut records) = ctx.storage.sessions() else {
        return Vec::new();
    };
    records.sort_by(|left, right| {
        right
            .updated_at
            .cmp(&left.updated_at)
            .then_with(|| right.created_at.cmp(&left.created_at))
    });
    records
        .into_iter()
        .take(MAX_SESSIONS)
        .map(|record| SessionRow {
            id: record.id,
            goof_id: record.goof_id,
        })
        .collect()
}

pub(super) fn approval_rows(ctx: &CoreCtx) -> Vec<ApprovalRow> {
    let mut rows = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    if let Ok(settings) = ctx.storage.settings() {
        for (key, value) in settings {
            if !key.starts_with("agent.approval.") {
                continue;
            }
            let Ok(record) = serde_json::from_str::<Value>(&value) else {
                continue;
            };
            if record.get("decided").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let Some(pending) = record.get("pending") else {
                continue;
            };
            let text = |name: &str| {
                pending
                    .get(name)
                    .and_then(Value::as_str)
                    .map(str::to_string)
            };
            let Some(id) = text("id") else {
                continue;
            };
            seen.insert(id.clone());
            rows.push(ApprovalRow {
                id,
                session_id: text("session_id"),
                action: text("action").unwrap_or_default(),
                resource: text("resource").unwrap_or_default(),
                decision: "pending".to_string(),
                decided_at: pending
                    .get("requested_at")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                reason: text("reason"),
                codemode_id: text("codemode_id"),
            });
        }
    }
    if let Ok(records) = ctx.storage.approvals(None) {
        for record in records {
            if record.decision == "pending" && seen.contains(&record.id) {
                continue;
            }
            rows.push(ApprovalRow {
                id: record.id,
                session_id: record.session_id,
                action: record.action,
                resource: record.resource,
                decision: record.decision,
                decided_at: record.decided_at,
                reason: None,
                codemode_id: None,
            });
        }
    }
    rows.sort_by_key(|left| left.decided_at);
    rows.truncate(MAX_APPROVALS);
    rows
}

pub(super) fn snapshot_rows(ctx: &CoreCtx, session_id: &str) -> Vec<SnapshotRow> {
    let Ok(records) = ctx.storage.codemode_snapshots(session_id) else {
        return Vec::new();
    };
    records
        .into_iter()
        .take(MAX_SNAPSHOTS)
        .map(|record| {
            let value = serde_json::from_str::<Value>(&record.files_json).unwrap_or(Value::Null);
            let status = value
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let pending = &value["envelope"]["pending"];
            let pending_action = pending["action"].as_str().map(str::to_string);
            let pending_resource = pending["resource"].as_str().map(str::to_string);
            let codemode_id = record
                .label
                .strip_prefix("codemode:")
                .and_then(|rest| rest.split(':').next())
                .filter(|id| !id.is_empty())
                .map(str::to_string);
            let label = if let Some(rest) = record.label.strip_prefix("codemode:") {
                let short = rest.split(':').next().unwrap_or(rest);
                let short: String = short.chars().take(8).collect();
                if status.is_empty() {
                    format!("Codemode {short}")
                } else {
                    format!("Codemode {short} · {status}")
                }
            } else {
                record.label.clone()
            };
            SnapshotRow {
                codemode_id,
                label,
                status,
                pending_action,
                pending_resource,
            }
        })
        .collect()
}

fn integrations(ctx: &CoreCtx, probe: &Probe, focus: &Focus) -> Integrations {
    let (identity, scopes, expires_at) = if let Some(active) = &probe.twitch_metadata {
        (
            active.identity.clone(),
            active.scopes.clone(),
            active.expires_at,
        )
    } else {
        let identity = setting_or(ctx, KEY_TWITCH_IDENTITY, "default");
        let token = ctx.storage.twitch_token(&identity).ok().flatten();
        let scopes = token
            .as_ref()
            .map(|m| m.scopes.split_whitespace().map(str::to_string).collect())
            .unwrap_or_default();
        (identity, scopes, token.map_or(0, |m| m.expires_at))
    };
    let twitch = TwitchRow {
        beta: probe.beta,
        beta_error: probe.beta_error,
        daily_tokens: probe.daily_tokens,
        connected: probe.twitch_connected,
        subscribed: probe.twitch_subscribed.clone(),
        scopes,
        expires_at,
        identity,
        user_code: probe.twitch_user_code.clone(),
        verification_uri: probe.twitch_verification_uri.clone(),
        error: probe.twitch_error.clone(),
    };

    let instance = focus
        .instance_id
        .clone()
        .unwrap_or_else(|| "host".to_string());
    let pending_reverts = ctx
        .storage
        .obs_reverts(&instance)
        .map(|records| records.iter().filter(|record| !record.reverted).count())
        .unwrap_or(0);
    let mode_key = match &focus.instance_id {
        Some(id) => format!("{KEY_OBS_MODE}.{id}"),
        None => KEY_OBS_MODE.to_string(),
    };
    let global_mode = setting_or(ctx, KEY_OBS_MODE, "confirm");
    let write_mode = if focus.instance_id.is_some() {
        setting_or(ctx, &mode_key, &global_mode)
    } else {
        global_mode
    };
    let pending = probe
        .obs_pending
        .iter()
        .filter(|item| item.instance_id == instance)
        .cloned()
        .collect();
    let obs = ObsRow {
        url: setting_or(ctx, KEY_OBS_URL, crate::integrations::obs::DEFAULT_OBS_URL),
        write_mode,
        instance_id: focus.instance_id.clone(),
        pending,
        password_set: ctx
            .secrets
            .get(&crate::integrations::keychain::secret_key(
                "goofs/obs",
                "host",
                "password",
            ))
            .ok()
            .flatten()
            .is_some(),
        online: probe.obs_online,
        scenes: probe.obs_scenes.clone(),
        current_scene: probe.obs_current_scene.clone(),
        inputs: probe.obs_inputs.clone(),
        streaming: probe.obs_streaming,
        recording: probe.obs_recording,
        detected: probe.obs_detected,
        config_found: probe.obs_config_found,
        config_enabled: probe.obs_config_enabled,
        config_path: probe.obs_config_path.clone(),
        running: probe.obs_running,
        outputs_known: probe.obs_outputs_known,
        waiting: probe.obs_waiting,
        replay_buffer: probe.obs_replay_buffer,
        virtual_camera: probe.obs_virtual_camera,
        pending_reverts,
        error: probe.obs_error.clone(),
    };

    let server = crate::integrations::ServerClient::new(
        ctx.storage.clone(),
        ctx.secrets.clone(),
        ctx.paths.resources.clone(),
    );
    let server_status = server.status();
    let server_mode = setting_or(
        ctx,
        KEY_SERVER_MODE,
        crate::integrations::SERVER_MODE_MANAGED,
    );
    let server_url = if server_mode == crate::integrations::SERVER_MODE_SELF_HOSTED {
        setting_or(ctx, KEY_SERVER_URL, &server_status.base_url.clone())
    } else {
        server_status.base_url.clone()
    };
    let server = ServerRow {
        mode: server_mode,
        url: server_url,
        configured: server_status.configured,
        connected: server_status.connected,
        account_id: server_status.account_id,
        email: server_status.email.unwrap_or_default(),
        plan: server_status.plan.unwrap_or_default(),
        subscription_status: server_status.subscription_status.unwrap_or_default(),
        error: probe.server_error.clone(),
    };
    let llm_vendor = crate::integrations::DEFAULT_LLM_VENDOR.to_string();
    let llm_mode = if ctx
        .setting(KEY_LLM_MODE)
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("byok"))
    {
        "byok".to_string()
    } else {
        "managed".to_string()
    };
    let llm_account = ctx
        .setting(KEY_LLM_ACCOUNT)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| crate::integrations::DEFAULT_BYOK_ACCOUNT.to_string());
    let llm_model = crate::integrations::llm::LlmVendor::MiniMax
        .default_model()
        .to_string();
    let speech = crate::integrations::tts::Selection::read(&ctx.storage, &ctx.paths.root);
    let tts_setup = speech.setup(ctx.secrets.as_ref(), Some(server.connected));
    let tts_vendor = speech.vendor;
    let tts_account = speech.account;
    let llm_spent = ctx
        .storage
        .settled_usage(&llm_vendor, &llm_account)
        .unwrap_or(0.0);
    let tts_spent = ctx
        .storage
        .settled_usage(&tts_vendor, &tts_account)
        .unwrap_or(0.0);
    let key_set = |vendor: &str, account: &str| {
        ctx.secrets
            .get(&crate::integrations::keychain::secret_key(
                "goofs/byok",
                &format!("{vendor}/{account}"),
                "key",
            ))
            .ok()
            .flatten()
            .is_some_and(|value| !value.is_empty())
    };

    let service_config = ctx.service_config();
    let service_port = service_config
        .as_ref()
        .map(|config| config.port)
        .unwrap_or(0);
    let re_pair_required = service_config
        .as_ref()
        .map(|config| config.re_pair_required)
        .unwrap_or(false);
    let mut re_pair_urls: Vec<String> = Vec::new();
    if re_pair_required {
        let mut ids: Vec<String> = service_config
            .as_ref()
            .map(|config| config.instances.keys().cloned().collect())
            .unwrap_or_default();
        ids.sort();
        re_pair_urls = ids.into_iter().map(|id| overlay_url(ctx, &id)).collect();
    }
    let service = ServiceRow {
        url: format!("http://127.0.0.1:{service_port}"),
        re_pair_required,
        re_pair_urls,
        pairing_code: probe.pairing_code.clone(),
        pairing_instance: probe.pairing_instance.clone(),
    };
    let local_root = &ctx.paths.root;
    let engine_ready = crate::integrations::local_tts::engine_ready(local_root);
    let active_spec = speech.active;
    let active_id = active_spec.map(|spec| spec.id.to_string());
    let active_name = active_spec.map(|spec| spec.name.to_string());
    let catalog = crate::integrations::local_tts::TTS_CATALOG
        .iter()
        .map(|spec| {
            let installed = crate::integrations::local_tts::is_installed(local_root, spec);
            let in_app = matches!(
                spec.install,
                crate::integrations::local_tts::TtsInstall::InApp { .. }
            );
            let progress = crate::integrations::local_tts::download_progress(spec.id);
            TtsModelRow {
                id: spec.id.to_string(),
                name: spec.name.to_string(),
                engine: spec.engine.to_string(),
                license: spec.license.to_string(),
                description: spec.description.to_string(),
                languages: spec.languages.to_string(),
                voices: spec.voices.to_string(),
                platforms: spec.platforms.iter().map(|item| item.to_string()).collect(),
                size_mb: spec.size_mb,
                model_mb: spec.model_mb,
                engine_mb: spec.engine_mb,
                ram_mb: spec.ram_mb,
                rtf: spec.rtf,
                in_app,
                installed,
                active: active_id.as_deref() == Some(spec.id),
                downloading: progress.is_some(),
                download_phase: progress
                    .as_ref()
                    .map(|item| item.phase.clone())
                    .unwrap_or_default(),
                download_percent: progress.as_ref().map(|item| item.percent).unwrap_or(0.0),
                download_downloaded_bytes: progress
                    .as_ref()
                    .map(|item| item.downloaded_bytes)
                    .unwrap_or(0),
                download_total_bytes: progress.as_ref().map(|item| item.total_bytes).unwrap_or(0),
                download_url: spec.download_url.to_string(),
                source_url: spec.source_url.to_string(),
                license_url: spec.license_url.to_string(),
                notes: spec.notes.to_string(),
            }
        })
        .collect();
    Integrations {
        twitch,
        obs,
        server,
        service,
        llm: ModelRow {
            mode: llm_mode,
            key_set: key_set(&llm_vendor, &llm_account),
            vendor: llm_vendor.clone(),
            model: llm_model,
            account: llm_account.clone(),
            budget: setting_f64(ctx, KEY_LLM_BUDGET, 0.0),
            spent: llm_spent,
        },
        tts_setup,
        tts: ModelRow {
            mode: speech.mode.to_string(),
            key_set: if speech.mode == "byok" {
                tts_setup == crate::integrations::tts::Setup::Ready
            } else {
                key_set(&tts_vendor, &tts_account)
            },
            vendor: tts_vendor.clone(),
            model: String::new(),
            account: tts_account.clone(),
            budget: setting_f64(ctx, KEY_TTS_BUDGET, 0.0),
            spent: tts_spent,
        },
        tts_local: TtsLocalRow {
            engine_ready,
            active_model: active_id,
            active_name,
            catalog,
        },
        usage: vec![
            UsageRow {
                vendor: llm_vendor,
                account: llm_account,
                units: llm_spent,
            },
            UsageRow {
                vendor: tts_vendor,
                account: tts_account,
                units: tts_spent,
            },
        ],
    }
}

/// Builds the snapshot the window renders; the library and the panels come from the caches.
pub fn build(
    ctx: &CoreCtx,
    focus: &Focus,
    probe: &Probe,
    mut goofs: Vec<GoofRow>,
    panels: Vec<PanelEntry>,
) -> Snapshot {
    // Older builds put up to 512 characters of the request in the manifest. Leave custom descriptions intact.
    for goof in goofs
        .iter_mut()
        .filter(|row| row.origin == "workspace" && row.lineage.is_none())
    {
        if let Some(job) = probe.creation.iter().find(|job| {
            job.stage == JobStage::Done
                && job.mode == "create"
                && job.goof_id.as_deref() == Some(&goof.id)
                && goof
                    .description
                    .chars()
                    .eq(job.description.chars().take(512))
        }) {
            goof.description = job
                .active_items()
                .find_map(|item| {
                    crate::creation::contract::card_description(&item.text, &job.description)
                })
                .unwrap_or_default();
        }
    }
    let alerts = alerts::collect(ctx, probe, &goofs);
    Snapshot {
        changelog: None,
        rating: None,
        setup: None,
        media: None,
        rehearsal: None,
        generated_at: now_ms(),
        focus: focus.clone(),
        profile: profile_row(ctx),
        instances: instance_rows(ctx, focus),
        integrations: integrations(ctx, probe, focus),
        curated: probe.curated.clone(),
        pending_import: probe.pending_import.clone(),
        candidates: probe.candidates.clone(),
        creation: probe.creation.clone(),
        extensions: probe.extensions.clone(),
        update: crate::updater::status(),
        alerts,
        goofs,
        panels,
    }
}

/// Reads the candidate panels of the workspace and offers them to the consent store.
pub fn load_panels(ctx: &CoreCtx) -> Vec<PanelEntry> {
    panel_host::discover(ctx)
}
