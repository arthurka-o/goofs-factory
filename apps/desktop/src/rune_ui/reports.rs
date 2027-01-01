use super::{Command, Screen};
use goofs_protocol::BetaReportRequest;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::sync::Arc;

pub(super) use goofs_protocol::BetaDiagnostics as Diagnostics;

#[derive(Clone)]
pub struct Report {
    pub(super) request: Arc<BetaReportRequest>,
    pub(super) account: String,
    pub(super) rating: Option<Box<super::rating::Target>>,
}

impl std::fmt::Debug for Report {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Report").finish_non_exhaustive()
    }
}

impl Report {
    pub(super) fn feedback(
        message: String,
        screenshot_png: Option<String>,
        diagnostics: Diagnostics,
    ) -> Self {
        // The wire contract caps each string at 64 KiB. Base64 is ASCII.
        let screenshot_png = screenshot_png.map(|png| {
            png.as_bytes()
                .chunks(65_536)
                .map(|part| String::from_utf8_lossy(part).into_owned())
                .collect()
        });
        Self {
            account: String::new(),
            rating: None,
            request: Arc::new(BetaReportRequest {
                report_id: uuid::Uuid::new_v4().to_string(),
                kind: "feedback".into(),
                message: Some(message),
                screenshot_png,
                diagnostics: Some(diagnostics),
                rating: None,
            }),
        }
    }

    pub(super) fn send(&mut self, state: &crate::core::AppState) -> bool {
        let services = state.services();
        if let Some(t) = &self.rating {
            let Some(rating) = super::rating::evidence(state, t, &self.account) else {
                return false;
            };
            let report = Arc::make_mut(&mut self.request);
            if report.message.as_deref() == Some("") {
                report.message = Some(format!("Goof rating: {}", rating.verdict));
            }
            report.rating = Some(rating);
            if serde_json::to_vec(report).is_ok_and(|s| s.len() > 2_800_000)
                && let Some(r) = &mut report.rating
            {
                r.source.clear();
                r.partial = true;
            }
        }
        if !services.server.submit_report(&self.request, &self.account) {
            return false;
        }
        if let Some(t) = &self.rating {
            super::rating::dismiss(services.core.storage(), t);
        }
        true
    }

    pub(super) fn id(&self) -> &str {
        &self.request.report_id
    }
}

thread_local! {
    static RECENT: RefCell<VecDeque<&'static str>> = const { RefCell::new(VecDeque::new()) };
}

pub(super) fn record(command: &Command) {
    let code = match command {
        Command::BetaLogout | Command::BetaExchange(_) => return clear(),
        Command::Rehearse(..) => "rehearsal",
        Command::CreationStart { .. } => "creation_start",
        Command::CreationApprove { .. } => "creation_approve",
        Command::CreationRevise { .. } => "revision",
        Command::CreationCancel { .. } => "creation_cancel",
        Command::GoofValidate { .. } => "validation",
        Command::InstanceStart { .. } | Command::StartSaved { .. } => "instance_start",
        Command::InstanceStop { .. } | Command::SaveStopped { .. } => "instance_stop",
        Command::Media(_) => "media",
        Command::SaveSetup(..) => "setup_save",
        Command::SetSetting { .. } => "setting_change",
        Command::ObsConnect { .. } => "obs_connect",
        Command::TwitchConnect { .. } => "twitch_connect",
        Command::ApplyUpdate { .. } => "update",
        _ => return,
    };
    push(code);
}

pub(super) fn clear() {
    RECENT.with_borrow_mut(VecDeque::clear);
}

pub(super) fn push(code: &'static str) {
    RECENT.with_borrow_mut(|events| {
        if events.len() == 12 {
            events.pop_front();
        }
        events.push_back(code);
    });
}

pub(super) fn diagnostics(screen: Screen) -> Diagnostics {
    Diagnostics {
        version: crate::build_info::VERSION.into(),
        platform: std::env::consts::OS.into(),
        screen: screen.label().to_ascii_lowercase().replace(' ', "_"),
        events: RECENT.with_borrow(|events| events.iter().map(|s| s.to_string()).collect()),
    }
}
