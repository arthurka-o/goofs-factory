//! The bounded view-model the native window renders, built on a background thread.
//! The UI thread never opens the database, the workspace or a socket.

use std::path::PathBuf;
use std::sync::Arc;

use anyhow::{Context, Result};
use goofs_protocol::PermissionGrant;
use serde_json::Value;

use crate::cli::Cli;
use crate::core::{AppConfig, AppCore, AppState, CoreOptions, ProfilePaths, RunMode};
use crate::desktop::placement::PlacementView;
use crate::goofs::manifest::{GoofOrigin, GoofRecord};
use crate::goofs::workspace::{Workspace, resolve_builtin};
use crate::integrations::keychain::SecretStore;
use crate::storage::{Storage, now_ms};

use super::alerts::{self, Alert};
use super::panel_host::{self, PanelEntry};

/// Most goofs the library lists.
pub const MAX_GOOFS: usize = 200;
/// Most instances the library lists.
pub const MAX_INSTANCES: usize = 64;
/// Most sessions the customize screen lists.
pub const MAX_SESSIONS: usize = 64;
/// Most messages of one session.
pub const MAX_MESSAGES: usize = 200;
/// Most approvals the customize screen lists.
pub const MAX_APPROVALS: usize = 64;
/// Most workspace snapshots of one session.
pub const MAX_SNAPSHOTS: usize = 32;
/// Most recent Twitch chat messages loaded into one snapshot.
pub const MAX_LIVE_CHAT: usize = 40;
const MAX_LIVE_CHAT_AUTHOR: usize = 48;
const MAX_LIVE_CHAT_BODY: usize = 200;

/// Settings key of the appearance: "dark", "light" or "system".
pub const KEY_THEME: &str = "ui.theme";
pub const KEY_TWITCH_IDENTITY: &str = "integration.twitch.identity";
pub const KEY_OBS_URL: &str = "integration.obs.url";
pub const KEY_OBS_MODE: &str = "integration.obs.write_mode";
pub const KEY_LLM_MODE: &str = "integration.llm.mode";
pub const KEY_LLM_ACCOUNT: &str = "integration.llm.account";
pub const KEY_LLM_BUDGET: &str = "integration.llm.budget";
pub const KEY_TTS_MODE: &str = "integration.tts.mode";
pub const KEY_TTS_VENDOR: &str = "integration.tts.vendor";
pub const KEY_TTS_ACCOUNT: &str = "integration.tts.account";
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
    pub session_id: Option<String>,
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
    pub example: Option<(String, String)>,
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
    pub overlay_url: String,
    pub state: Value,
    pub stream_stop_armed: bool,
    pub can_arm_stream_stop: bool,
    pub feedback: crate::instances::LiveFeedback,
    /// The OBS placement of this instance's overlay.
    pub placement: PlacementView,
}

/// One recent Twitch chat message shown beside a live goof.
#[derive(Debug, Clone, Default)]
pub struct LiveChatRow {
    pub author: String,
    pub body: String,
}

/// One behaviour sentence of a creation contract.
#[derive(Debug, Clone, Default)]
pub struct CreationItemRow {
    pub id: String,
    pub text: String,
    pub outward: bool,
    pub status: String,
}

/// One creation or revision job shown by the window.
#[derive(Debug, Clone, Default)]
pub struct CreationRow {
    pub id: String,
    pub draft_id: String,
    pub goof_id: Option<String>,
    pub name: Option<String>,
    pub mode: String,
    pub stage: String,
    pub revision: u32,
    pub description: String,
    pub platforms: Vec<String>,
    pub items: Vec<CreationItemRow>,
    pub viewer_overlay: Option<bool>,
    pub result: Value,
    pub error: Option<String>,
    pub error_tag: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

impl CreationRow {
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

    /// Whether this stage is still running on the worker.
    pub fn is_running(&self) -> bool {
        matches!(
            self.stage.as_str(),
            "interpreting" | "accepting" | "building" | "verifying"
        )
    }

    /// Whether this job holds the target lock and still waits for an action.
    pub fn is_open(&self) -> bool {
        matches!(
            self.stage.as_str(),
            "interpreting"
                | "brainstorming"
                | "awaiting_contract"
                | "accepting"
                | "building"
                | "verifying"
                | "blocked"
                | "interrupted"
        )
    }
}

/// One agent session.
#[derive(Debug, Clone, Default)]
pub struct SessionRow {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub status: String,
    pub model: Option<String>,
    pub goof_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One message of the focused session.
#[derive(Debug, Clone, Default)]
pub struct MessageRow {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: i64,
}

/// One approval decision, pending or taken.
#[derive(Debug, Clone, Default)]
pub struct ApprovalRow {
    pub id: String,
    pub session_id: Option<String>,
    pub action: String,
    pub resource: String,
    pub effect: String,
    pub decision: String,
    pub decided_at: i64,
    pub reason: Option<String>,
    pub codemode_id: Option<String>,
}

/// One workspace snapshot of the focused session.
#[derive(Debug, Clone, Default)]
pub struct SnapshotRow {
    pub id: String,
    pub codemode_id: Option<String>,
    pub label: String,
    pub status: String,
    pub pending_action: Option<String>,
    pub pending_resource: Option<String>,
    pub files: Vec<String>,
    pub diff: Option<String>,
    pub created_at: i64,
}

/// The Twitch row of the integrations page.
#[derive(Debug, Clone, Default)]
pub struct TwitchRow {
    pub identity: String,
    pub connected: bool,
    pub scopes: Vec<String>,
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

/// The checked update release and its downloaded artifact.
#[derive(Debug, Clone, Default)]
pub struct UpdateRow {
    pub release_id: String,
    pub sequence: i64,
    pub available: bool,
    pub downloaded_path: Option<String>,
    pub installed_release_id: Option<String>,
    pub installed_sequence: i64,
    pub rollback_available: bool,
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
    pub tts_local: TtsLocalRow,
    pub usage: Vec<UsageRow>,
}

/// One snapshot of the core the window renders.
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub setup: Option<crate::instances::setup::Setup>,
    pub media: Option<crate::instances::media::manage::Library>,
    pub rehearsal: Option<crate::instances::rehearsal::View>,
    pub generated_at: i64,
    pub focus: Focus,
    pub profile: ProfileRow,
    pub goofs: Vec<GoofRow>,
    /// Built-in and curated goofs recommended on the dashboard, including the ones copied into the workspace.
    pub recommended: Vec<GoofRow>,
    pub instances: Vec<InstanceRow>,
    /// Recent Twitch chat, bounded and clipped for the live studio.
    pub live_chat: Vec<LiveChatRow>,
    pub sessions: Vec<SessionRow>,
    pub messages: Vec<MessageRow>,
    pub approvals: Vec<ApprovalRow>,
    pub snapshots: Vec<SnapshotRow>,
    pub panels: Vec<PanelEntry>,
    pub integrations: Integrations,
    pub curated: Vec<CuratedRow>,
    pub pending_import: Option<ImportRow>,
    pub candidates: Vec<CandidateRow>,
    pub creation: Vec<CreationRow>,
    pub extensions: Vec<ExtensionRow>,
    pub update: Option<UpdateRow>,
    pub alerts: Vec<Alert>,
}

/// The probe results the worker keeps between refreshes.
#[derive(Debug, Clone, Default)]
pub struct Probe {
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
    pub server_error: Option<String>,
    pub pairing_code: Option<String>,
    pub pairing_instance: Option<String>,
    pub curated: Vec<CuratedRow>,
    pub pending_import: Option<ImportRow>,
    pub candidates: Vec<CandidateRow>,
    pub creation: Vec<CreationRow>,
    pub extensions: Vec<ExtensionRow>,
    pub update: Option<UpdateRow>,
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

fn goof_row(record: &GoofRecord) -> GoofRow {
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
        visual: goof_visual(record),
        example: crate::instances::rehearsal::chat_example(record),
    }
}

/// Whether the goof has an overlay: known once its view file or generated manifest is read.
fn goof_visual(record: &GoofRecord) -> Option<bool> {
    let view = record.authoring.files().view;
    if let Some(file) = record.files.iter().find(|file| file.path == view) {
        use crate::goofs::fsutil::{read_bounded, resolve_confined};
        let empty = file.size <= 256
            && resolve_confined(&record.path, &view)
                .and_then(|path| read_bounded(&path, 256))
                .is_ok_and(|bytes| {
                    String::from_utf8_lossy(&bytes)
                        .split_whitespace()
                        .eq(crate::goofs::jobs::EMPTY_VIEW.split_whitespace())
                });
        Some(!empty)
    } else if record.generated.is_some() {
        Some(false)
    } else {
        None
    }
}

/// Reads every goof of the workspace and the curated sources it shadows.
pub fn load_library(ctx: &CoreCtx) -> Vec<GoofRow> {
    let Ok(workspace) = Workspace::open(&ctx.paths.workspace, ctx.builtin.clone()) else {
        return Vec::new();
    };
    let mut rows: Vec<GoofRow> = Vec::new();
    for id in workspace.workspace_ids() {
        let Ok(dir) = workspace.goof_dir(&id) else {
            continue;
        };
        if let Ok(record) = GoofRecord::load(&dir, GoofOrigin::Workspace) {
            rows.push(goof_row(&record));
        }
    }
    for id in workspace.builtin_ids() {
        if rows.iter().any(|row| row.id == id) {
            continue;
        }
        let Some(dir) = workspace.builtin_goof_dir(&id) else {
            continue;
        };
        if let Ok(record) = GoofRecord::load(&dir, GoofOrigin::Builtin) {
            rows.push(goof_row(&record));
        }
    }
    rows.sort_by(|left, right| left.name.cmp(&right.name));
    rows.truncate(MAX_GOOFS);
    rows
}

/// Reads the built-in and curated goofs for the dashboard feed, even when a workspace copy shadows them.
pub fn load_recommended(ctx: &CoreCtx) -> Vec<GoofRow> {
    let Ok(workspace) = Workspace::open(&ctx.paths.workspace, ctx.builtin.clone()) else {
        return Vec::new();
    };
    let mut rows: Vec<GoofRow> = Vec::new();
    for id in workspace.builtin_ids() {
        let Some(dir) = workspace.builtin_goof_dir(&id) else {
            continue;
        };
        if let Ok(record) = GoofRecord::load(&dir, GoofOrigin::Builtin) {
            rows.push(goof_row(&record));
        }
    }
    rows.sort_by(|left, right| left.name.cmp(&right.name));
    rows.truncate(MAX_GOOFS);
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
        shortcuts: crate::rune_ui::shortcuts::rows(ctx),
    }
}

/// Bounds and clips the recent chat messages returned by the Twitch cache.
pub(super) fn live_chat_rows(raw: &Value) -> Vec<LiveChatRow> {
    let Some(messages) = raw.get("messages").and_then(Value::as_array) else {
        return Vec::new();
    };
    let start = messages.len().saturating_sub(MAX_LIVE_CHAT);
    messages[start..]
        .iter()
        .filter_map(|message| {
            let author = message.get("author").and_then(Value::as_str)?;
            let body = message.get("body").and_then(Value::as_str)?;
            if author.trim().is_empty() && body.trim().is_empty() {
                return None;
            }
            Some(LiveChatRow {
                author: clip_chat(author, MAX_LIVE_CHAT_AUTHOR),
                body: clip_chat(body, MAX_LIVE_CHAT_BODY),
            })
        })
        .collect()
}

fn clip_chat(value: &str, max: usize) -> String {
    let flat = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = flat.chars().take(max).collect();
    if flat.chars().count() > max {
        out.push('…');
    }
    out
}

fn instance_rows(ctx: &CoreCtx) -> Vec<InstanceRow> {
    let Ok(records) = ctx.storage.instances() else {
        return Vec::new();
    };
    records
        .into_iter()
        .take(MAX_INSTANCES)
        .map(|record| InstanceRow {
            overlay_url: overlay_url(ctx, &record.id),
            state: serde_json::from_str::<Value>(&record.state_json).unwrap_or(Value::Null),
            id: record.id,
            goof_id: record.goof_id,
            name: record.name,
            status: record.status,
            fingerprint: record.state_fingerprint,
            updated_at: record.updated_at,
            stream_stop_armed: false,
            can_arm_stream_stop: false,
            feedback: Default::default(),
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
            kind: record.kind,
            title: record
                .title
                .unwrap_or_else(|| "Untitled session".to_string()),
            status: record.status,
            model: record.model,
            goof_id: record.goof_id,
            created_at: record.created_at,
            updated_at: record.updated_at,
        })
        .collect()
}

fn message_rows(ctx: &CoreCtx, session_id: Option<&str>) -> Vec<MessageRow> {
    let Some(session_id) = session_id else {
        return Vec::new();
    };
    let Ok(records) = ctx.storage.messages(session_id) else {
        return Vec::new();
    };
    records
        .into_iter()
        .take(MAX_MESSAGES)
        .map(|record| MessageRow {
            id: record.id,
            role: record.role,
            content: record.content,
            created_at: record.created_at,
        })
        .collect()
}

pub(super) fn approval_rows(ctx: &CoreCtx, session_id: Option<&str>) -> Vec<ApprovalRow> {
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
            let sid = text("session_id");
            if let Some(filter) = session_id
                && sid.as_deref() != Some(filter)
            {
                continue;
            }
            seen.insert(id.clone());
            rows.push(ApprovalRow {
                id,
                session_id: sid,
                action: text("action").unwrap_or_default(),
                resource: text("resource").unwrap_or_default(),
                effect: text("effect").unwrap_or_else(|| "ask".to_string()),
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
            if session_id.is_some() && record.session_id.as_deref() != session_id {
                continue;
            }
            if record.decision == "pending" && seen.contains(&record.id) {
                continue;
            }
            rows.push(ApprovalRow {
                id: record.id,
                session_id: record.session_id,
                action: record.action,
                resource: record.resource,
                effect: record.effect,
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

fn line_diff(before: &[u8], after: &[u8]) -> (usize, usize, bool) {
    const MAX_LINES: usize = 5_000;
    let before = String::from_utf8_lossy(before);
    let after = String::from_utf8_lossy(after);
    let before: Vec<&str> = before.lines().collect();
    let after: Vec<&str> = after.lines().collect();
    if before.len() > MAX_LINES || after.len() > MAX_LINES {
        return (0, 0, true);
    }
    let mut head = 0usize;
    while head < before.len() && head < after.len() && before[head] == after[head] {
        head += 1;
    }
    let mut tail = 0usize;
    while tail < before.len() - head
        && tail < after.len() - head
        && before[before.len() - 1 - tail] == after[after.len() - 1 - tail]
    {
        tail += 1;
    }
    (after.len() - head - tail, before.len() - head - tail, false)
}

fn diff_summary(ctx: &CoreCtx, files: &[String]) -> Option<String> {
    let mut lines = Vec::new();
    for path in files.iter().take(4) {
        if path.starts_with('/') || path.contains("..") {
            continue;
        }
        let Ok(snapshots) = ctx.storage.workspace_snapshots(path) else {
            continue;
        };
        let Some(before) = snapshots.last() else {
            continue;
        };
        let after = std::fs::read(ctx.paths.workspace.join(path)).unwrap_or_default();
        if before.content == after {
            continue;
        }
        let (added, removed, truncated) = line_diff(&before.content, &after);
        let mut line = format!("{path}: +{added} −{removed}");
        if truncated {
            line.push_str(" (truncated)");
        }
        lines.push(line);
    }
    (!lines.is_empty()).then(|| lines.join("\n"))
}

pub(super) fn snapshot_rows(ctx: &CoreCtx, session_id: Option<&str>) -> Vec<SnapshotRow> {
    let Some(session_id) = session_id else {
        return Vec::new();
    };
    let Ok(records) = ctx.storage.codemode_snapshots(session_id) else {
        return Vec::new();
    };
    records
        .into_iter()
        .take(MAX_SNAPSHOTS)
        .map(|record| {
            let value = serde_json::from_str::<Value>(&record.files_json).unwrap_or(Value::Null);
            let mut files: Vec<String> = Vec::new();
            let mut status = String::new();
            let mut pending_action = None;
            let mut pending_resource = None;
            if let Some(items) = value.as_array() {
                for item in items {
                    if let Some(path) = item.get("path").and_then(Value::as_str)
                        && !files.iter().any(|known| known == path)
                    {
                        files.push(path.to_string());
                    }
                }
            } else {
                status = value
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown")
                    .to_string();
                if let Some(envelope) = value.get("envelope") {
                    if let Some(pending) = envelope.get("pending") {
                        pending_action = pending
                            .get("action")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        pending_resource = pending
                            .get("resource")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        if let Some(resource) = pending_resource.as_deref()
                            && !files.iter().any(|known| known == resource)
                        {
                            files.push(resource.to_string());
                        }
                    }
                    for call in envelope
                        .get("calls")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                    {
                        let Some(resource) = call.get("resource").and_then(Value::as_str) else {
                            continue;
                        };
                        if (resource.contains('/') || resource.contains('.'))
                            && !files.iter().any(|known| known == resource)
                        {
                            files.push(resource.to_string());
                        }
                    }
                }
            }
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
            let diff = diff_summary(ctx, &files);
            SnapshotRow {
                id: record.id,
                codemode_id,
                label,
                status,
                pending_action,
                pending_resource,
                files,
                diff,
                created_at: record.created_at,
            }
        })
        .collect()
}

fn integrations(ctx: &CoreCtx, probe: &Probe, focus: &Focus) -> Integrations {
    let identity = setting_or(ctx, KEY_TWITCH_IDENTITY, "default");
    let token = ctx.storage.twitch_token(&identity).ok().flatten();
    let twitch = TwitchRow {
        connected: probe.twitch_connected,
        scopes: token
            .as_ref()
            .map(|meta| {
                meta.scopes
                    .split_whitespace()
                    .map(str::to_string)
                    .collect::<Vec<String>>()
            })
            .unwrap_or_default(),
        expires_at: token.as_ref().map(|meta| meta.expires_at).unwrap_or(0),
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
    let tts_vendor = setting_or(ctx, KEY_TTS_VENDOR, crate::integrations::DEFAULT_TTS_VENDOR);
    let tts_account = setting_or(
        ctx,
        KEY_TTS_ACCOUNT,
        crate::integrations::DEFAULT_BYOK_ACCOUNT,
    );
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
    let active_spec =
        crate::integrations::local_tts::resolve_active_model(&ctx.storage, local_root, None).ok();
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
        tts: ModelRow {
            mode: setting_or(ctx, KEY_TTS_MODE, "managed"),
            key_set: key_set(&tts_vendor, &tts_account),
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
    goofs: Vec<GoofRow>,
    recommended: Vec<GoofRow>,
    panels: Vec<PanelEntry>,
) -> Snapshot {
    let alerts = alerts::collect(ctx, probe, &goofs);
    Snapshot {
        setup: None,
        media: None,
        rehearsal: None,
        generated_at: now_ms(),
        focus: focus.clone(),
        profile: profile_row(ctx),
        instances: instance_rows(ctx),
        live_chat: Vec::new(),
        sessions: session_rows(ctx),
        messages: message_rows(ctx, focus.session_id.as_deref()),
        approvals: approval_rows(ctx, focus.session_id.as_deref()),
        snapshots: snapshot_rows(ctx, focus.session_id.as_deref()),
        integrations: integrations(ctx, probe, focus),
        curated: probe.curated.clone(),
        pending_import: probe.pending_import.clone(),
        candidates: probe.candidates.clone(),
        creation: probe.creation.clone(),
        extensions: probe.extensions.clone(),
        update: probe.update.clone(),
        alerts,
        goofs,
        recommended,
        panels,
    }
}

/// Reads the candidate panels of the workspace and offers them to the consent store.
pub fn load_panels(ctx: &CoreCtx) -> Vec<PanelEntry> {
    panel_host::discover(ctx)
}
