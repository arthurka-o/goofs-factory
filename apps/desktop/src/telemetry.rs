//! Optional diagnostics for the signed-in beta account.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use goofs_protocol::wire_server::{BetaDiagnostics, BetaReportRequest};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::AppState;
use crate::integrations::server::{ServerClient, beta_url};

pub(crate) mod details;
use details::{Failure, Step, label};

const HISTORY: usize = 6;
static ACTIVE: Mutex<Option<Session>> = Mutex::new(None);
static RUN: LazyLock<Uuid> = LazyLock::new(Uuid::new_v4);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Event {
    Panic,
    App,
    Start,
    Creation,
}

const EVENTS: [Event; 4] = [Event::Panic, Event::App, Event::Start, Event::Creation];

impl Event {
    fn code(self) -> &'static str {
        match self {
            Self::Panic => "rust_panic",
            Self::App => "app_error",
            Self::Start => "goof_start_failed",
            Self::Creation => "creation_failed",
        }
    }
}

// Only host-defined categories may leave the device, including when reloading a marker.
fn reason(tag: &str) -> Option<&str> {
    match tag {
        "setup"
        | "validation_failed"
        | "instance_not_ready"
        | "preview_unavailable"
        | "visual_baseline_failed"
        | "tree_changed"
        | "not_configured"
        | "transport_error"
        | "unauthorized"
        | "vendor_error"
        | "budget_exceeded"
        | "run_limit_reached"
        | "invalid_request"
        | "verification_failed"
        | "io_error"
        | "denied"
        | "model_output"
        | "stuck"
        | "route_changed"
        | "studio_media"
        | "storage_error"
        | "not_found"
        | "not_a_file"
        | "too_large"
        | "invalid_path"
        | "invalid_json"
        | "invalid_manifest"
        | "invalid_package"
        | "invalid_signature"
        | "invalid_response"
        | "invalid_job"
        | "invalid_contract"
        | "invalid_state"
        | "invalid_id"
        | "sidecar_timeout"
        | "sidecar_unavailable"
        | "sidecar_failed"
        | "contract_violation"
        | "acceptance_invalid"
        | "build_failed"
        | "model_error"
        | "quota_exceeded"
        | "rate_limited"
        | "server_error"
        | "unavailable"
        | "timeout"
        | "forbidden"
        | "consent_required"
        | "obs_offline"
        | "obs_rejected"
        | "obs_write_not_allowed"
        | "obs_transport"
        | "obs_error"
        | "twitch_error"
        | "panel_compile_failed"
        | "preview_failed" => Some(tag),
        _ => None,
    }
}

const SCREENS: &[(&str, &str)] = &[
    ("Dashboard", "dashboard"),
    ("Workbench", "workbench"),
    ("Library", "library"),
    ("Goof Studio", "studio"),
    ("Settings", "settings"),
    ("", "unknown"),
];

struct Session {
    account: String,
    server: ServerClient,
    consent: PathBuf,
    pending: PathBuf,
    generation: Uuid,
    crash_id: Uuid,
    enabled: bool,
    screen: &'static str,
    reported: Vec<(String, Option<String>, Failure)>,
    recent: Vec<Step>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Marker {
    id: Uuid,
    run: Uuid,
    site: String,
    screen: String,
    version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(default)]
    failure: Option<Failure>,
    #[serde(default)]
    recent: Vec<Step>,
}

fn site_id(file: &str, line: u32) -> String {
    let name = file.rsplit(['/', '\\']).next().unwrap_or_default();
    let hash = crate::contract::fingerprint_bytes(format!("{name}:{line}").as_bytes());
    hash[..12].to_owned()
}

fn valid_site(id: &str) -> bool {
    id.len() == 12
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn valid_version(v: &str) -> bool {
    (1..=64).contains(&v.len())
        && v.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+-_".contains(&b))
}

impl Session {
    fn record(&mut self, step: Step) {
        if self.recent.last() == Some(&step) {
            return;
        }
        if self.recent.len() == HISTORY {
            self.recent.remove(0);
        }
        self.recent.push(step);
    }

    fn marker(&self, id: Uuid, site: String) -> Marker {
        let version = crate::build_info::VERSION;
        Marker {
            id,
            run: *RUN,
            site,
            screen: self.screen.into(),
            reason: None,
            failure: None,
            recent: self.recent.clone(),
            version: if valid_version(version) {
                version
            } else {
                crate::build_info::SEMVER
            }
            .into(),
        }
    }

    fn path(&self, event: Event) -> PathBuf {
        if event == Event::Panic {
            return self.pending.clone();
        }
        self.pending.with_extension(event.code())
    }

    fn clear(&self) -> bool {
        let mut cleared = true;
        for event in EVENTS {
            cleared &= remove(&self.path(event));
        }
        cleared
    }

    fn read_marker(&self, event: Event) -> Option<Marker> {
        let path = self.path(event);
        if fs::metadata(&path).ok()?.len() > 1024 {
            return None;
        }
        let marker: Marker = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
        (valid_version(&marker.version)
            && marker
                .reason
                .as_deref()
                .is_none_or(|tag| reason(tag).is_some())
            && marker.recent.len() <= HISTORY
            && valid_site(&marker.site)
            && marker
                .failure
                .as_ref()
                .and_then(|f| f.origin.as_deref())
                .is_none_or(valid_site)
            && SCREENS.iter().any(|(_, slug)| *slug == marker.screen))
        .then_some(marker)
    }
}

pub fn install_panic_hook() {
    if beta_url().is_none() {
        crate::opencode_session::install_panic_hook();
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(location) = info.location() {
            record_panic(location.file(), location.line());
        }
        previous(info);
    }));
}

fn record_panic(file: &str, line: u32) {
    // A panic may originate inside the telemetry lock. Never block or inspect the panic payload.
    let Ok(active) = ACTIVE.try_lock() else {
        return;
    };
    let Some(s) = active.as_ref().filter(|s| s.enabled) else {
        return;
    };
    if let Ok(bytes) = serde_json::to_vec(&s.marker(s.crash_id, site_id(file, line))) {
        let _ = fs::write(&s.pending, bytes);
    }
}

pub(crate) fn connect(state: &AppState) {
    disconnect();
    let Some(origin) = beta_url() else { return };
    let server = state.services().server.clone();
    let Some(meta) = server.meta().filter(|m| !m.account_id.is_empty()) else {
        return;
    };
    let account = meta.account_id;
    let key = crate::contract::fingerprint_bytes(format!("{origin}\0{account}").as_bytes());
    let root = state
        .core()
        .paths()
        .root
        .join(format!("beta-analytics-{key}"));
    let consent = root.with_extension("consent");
    let enabled = match fs::read(&consent) {
        Ok(bytes) => bytes == b"yes",
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    };
    let session = Session {
        account,
        server,
        consent,
        pending: root.with_extension("pending"),
        generation: Uuid::new_v4(),
        crash_id: Uuid::new_v4(),
        enabled,
        screen: "unknown",
        reported: Vec::new(),
        recent: Vec::new(),
    };
    LazyLock::force(&RUN);
    if let Ok(mut active) = ACTIVE.lock() {
        for event in EVENTS {
            if enabled
                && let Some(marker) = session.read_marker(event)
                && (event != Event::Panic || marker.run != *RUN)
            {
                upload(&session, marker, event);
            }
        }
        *active = Some(session);
    }
}

pub(crate) fn disconnect() {
    if let Ok(mut active) = ACTIVE.lock() {
        *active = None;
    }
}

pub(crate) fn enabled(account: &str) -> bool {
    ACTIVE.lock().is_ok_and(|active| {
        active
            .as_ref()
            .is_some_and(|s| s.enabled && s.account == account)
    })
}

fn remove(path: &Path) -> bool {
    match fs::remove_file(path) {
        Ok(()) => true,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

pub(crate) fn set_enabled(account: &str, enabled: bool) -> bool {
    let Ok(mut active) = ACTIVE.lock() else {
        return false;
    };
    let Some(s) = active.as_mut().filter(|s| s.account == account) else {
        return false;
    };
    if enabled && s.enabled {
        return true;
    }
    s.generation = Uuid::new_v4();
    s.recent.clear();
    s.screen = "unknown";
    if enabled {
        s.enabled = s.clear() && fs::write(&s.consent, b"yes").is_ok();
        s.enabled
    } else {
        s.enabled = false;
        fs::write(&s.consent, b"no").is_ok() & s.clear()
    }
}

pub(crate) fn screen(label: &str) {
    if let Ok(mut active) = ACTIVE.try_lock()
        && let Some(s) = active.as_mut().filter(|s| s.enabled)
    {
        let screen = SCREENS
            .iter()
            .find(|(name, _)| *name == label)
            .map_or("unknown", |(_, slug)| *slug);
        if s.screen != screen {
            s.screen = screen;
            let step = match screen {
                "dashboard" => Step::Dashboard,
                "library" => Step::Library,
                "studio" => Step::Studio,
                "settings" => Step::Settings,
                "workbench" => Step::Workbench,
                _ => return,
            };
            s.record(step);
        }
    }
}

pub(crate) fn step(step: Step) {
    if let Ok(mut active) = ACTIVE.try_lock()
        && let Some(s) = active.as_mut().filter(|s| s.enabled)
    {
        s.record(step);
    }
}

pub(crate) fn error(file: &'static str, line: u32, event: Event, tag: &str, failure: Failure) {
    let Ok(mut active) = ACTIVE.lock() else {
        return;
    };
    let Some(s) = active.as_mut().filter(|s| s.enabled) else {
        return;
    };
    let site = site_id(file, line);
    let reason = reason(tag).map(str::to_owned);
    let key = (site.clone(), reason.clone(), failure.clone());
    if s.reported.len() >= 5 || s.reported.contains(&key) {
        return;
    }
    s.reported.push(key);
    let mut marker = s.marker(Uuid::new_v4(), site);
    marker.reason = reason;
    marker.failure = Some(failure);
    // Keep only the latest sample per category, scoped to this beta server and account.
    if let Ok(bytes) = serde_json::to_vec(&marker) {
        let _ = fs::write(s.path(event), bytes);
    }
    upload(s, marker, event);
}

fn words(events: &mut Vec<String>, prefix: &str, text: &'static str) {
    let mut line = prefix.to_owned();
    for word in text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
    {
        if line.len() + word.len() + 1 > 64 {
            events.push(line);
            line = prefix.to_owned();
        }
        line.push('_');
        line.push_str(&word.to_ascii_lowercase());
    }
    events.push(line);
}

fn upload(session: &Session, marker: Marker, event: Event) {
    let platform = std::env::consts::OS;
    if !matches!(platform, "windows" | "macos" | "linux") {
        return;
    }
    let generation = session.generation;
    let account = session.account.clone();
    let server = session.server.clone();
    let mut events = vec![event.code().to_owned(), format!("site_{}", marker.site)];
    events.extend(marker.reason);
    if let Some(failure) = marker.failure {
        events.push(format!("op_{}", label(failure.operation)));
        words(&mut events, "message", failure.operation.title());
        if let Some(message) = failure.message {
            words(&mut events, "detail", message.text());
        }
        if let Some(origin) = failure.origin {
            events.push(format!("origin_{origin}"));
        }
        if let Some(cause) = failure.cause {
            events.push(format!("cause_{}", label(cause)));
        }
        if let Some(retryable) = failure.retryable {
            events.push(
                if retryable {
                    "retryable"
                } else {
                    "not_retryable"
                }
                .into(),
            );
        }
    }
    events.extend(
        marker
            .recent
            .into_iter()
            .map(|step| format!("recent_{}", label(step))),
    );
    let report = BetaReportRequest {
        report_id: marker.id.to_string(),
        kind: if event == Event::Panic {
            "crash"
        } else {
            "error"
        }
        .into(),
        message: None,
        screenshot_png: None,
        diagnostics: Some(BetaDiagnostics {
            version: marker.version,
            platform: platform.into(),
            screen: marker.screen,
            events,
        }),
    };
    let _ = std::thread::Builder::new()
        .name("beta-diagnostics".into())
        .spawn(move || {
            let current = |s: &Session| s.enabled && s.generation == generation;
            if !ACTIVE
                .lock()
                .is_ok_and(|active| active.as_ref().is_some_and(current))
            {
                return;
            }
            if server.submit_report(&report, &account)
                && let Ok(active) = ACTIVE.lock()
                && let Some(s) = active.as_ref().filter(|s| current(s))
                && s.read_marker(event).is_some_and(|m| m.id == marker.id)
            {
                remove(&s.path(event));
            }
        });
}
