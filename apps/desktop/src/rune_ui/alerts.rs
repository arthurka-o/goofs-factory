//! App alerts: what waits for the streamer's decision or attention, and the bell popup that lists it.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, ScrollSpec, col, el, row};

use super::model::{self, CoreCtx, GoofRow, Probe};
use super::screens::SettingsPage;
use super::theme::{H3, Pal, ROW_RADIUS, Tone, UI_MED, UI_SMALL};
use super::widgets::{
    Clickable, IconName, badge, button_state, divider, icon_color, neutral_button,
    neutral_button_state,
};
use super::{Command, Ui};

/// The category of one alert, which drives its label, tone and meaning.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AlertKind {
    #[default]
    Approval,
    Codemode,
    Obs,
    Goof,
    Update,
}

impl AlertKind {
    pub fn label(self) -> &'static str {
        match self {
            AlertKind::Approval => tr("Approval"),
            AlertKind::Codemode => tr("Workspace"),
            AlertKind::Obs => "OBS",
            AlertKind::Goof => tr("Goof"),
            AlertKind::Update => tr("Update"),
        }
    }

    pub fn tone(self) -> Tone {
        match self {
            AlertKind::Approval | AlertKind::Codemode => Tone::Warning,
            AlertKind::Obs => Tone::Info,
            AlertKind::Goof => Tone::Danger,
            AlertKind::Update => Tone::Accent,
        }
    }

    pub fn wire(self) -> &'static str {
        match self {
            AlertKind::Approval => "approval",
            AlertKind::Codemode => "codemode",
            AlertKind::Obs => "obs",
            AlertKind::Goof => "goof",
            AlertKind::Update => "update",
        }
    }
}

/// A decision or repair the alert offers inline.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AlertAction {
    DecideApproval { allow: bool },
    DecideCodemode { allow: bool },
    CancelCodemode,
    ConfirmObs { allow: bool },
    ValidateGoof,
    DownloadUpdate,
    InstallUpdate,
}

impl AlertAction {
    pub fn label(self) -> &'static str {
        match self {
            AlertAction::DecideApproval { allow: true }
            | AlertAction::DecideCodemode { allow: true }
            | AlertAction::ConfirmObs { allow: true } => tr("Allow"),
            AlertAction::DecideApproval { allow: false }
            | AlertAction::DecideCodemode { allow: false }
            | AlertAction::ConfirmObs { allow: false } => tr("Deny"),
            AlertAction::CancelCodemode => tr("Cancel"),
            AlertAction::ValidateGoof => tr("Validate"),
            AlertAction::DownloadUpdate => tr("Download update"),
            AlertAction::InstallUpdate => tr("Install update"),
        }
    }

    pub fn is_primary(self) -> bool {
        match self {
            AlertAction::DecideApproval { allow }
            | AlertAction::DecideCodemode { allow }
            | AlertAction::ConfirmObs { allow } => allow,
            AlertAction::CancelCodemode => false,
            AlertAction::ValidateGoof
            | AlertAction::DownloadUpdate
            | AlertAction::InstallUpdate => true,
        }
    }

    pub fn pending_key(self, alert_id: &str) -> String {
        match self {
            AlertAction::DecideApproval { allow } => format!("approval:{alert_id}:{allow}"),
            AlertAction::DecideCodemode { allow } => format!("codemode:{alert_id}:{allow}"),
            AlertAction::CancelCodemode => format!("codemode-cancel:{alert_id}"),
            AlertAction::ConfirmObs { allow } => format!("obs-confirm:{alert_id}:{allow}"),
            AlertAction::ValidateGoof => format!("validate:{alert_id}"),
            AlertAction::DownloadUpdate => "updates-download".to_string(),
            AlertAction::InstallUpdate => "updates-install".to_string(),
        }
    }
}

/// A navigation target attached to an alert.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AlertLink {
    Goof(String),
    Instance { instance_id: String },
    Settings(SettingsPage),
}

impl AlertLink {
    pub fn label(&self) -> &'static str {
        match self {
            AlertLink::Goof(_) => tr("Open goof"),
            AlertLink::Instance { .. } => tr("Open studio"),
            AlertLink::Settings(SettingsPage::Updates) => tr("Open updates"),
            AlertLink::Settings(_) => tr("Open settings"),
        }
    }
}

/// One alert in the titlebar bell.
#[derive(Debug, Clone)]
pub struct Alert {
    pub id: String,
    pub kind: AlertKind,
    pub title: String,
    pub description: String,
    pub actions: Vec<AlertAction>,
    pub links: Vec<AlertLink>,
}

impl Alert {
    pub fn concerns_goof(&self, goof_id: &str) -> bool {
        self.links
            .iter()
            .any(|link| matches!(link, AlertLink::Goof(id) if id == goof_id))
    }

    pub fn concerns_instance(&self, instance_id: &str) -> bool {
        self.links.iter().any(
            |link| matches!(link, AlertLink::Instance { instance_id: id } if id == instance_id),
        )
    }
}

/// Collects every pending decision and problem from the current probe and workspace.
pub fn collect(ctx: &CoreCtx, probe: &Probe, goofs: &[GoofRow]) -> Vec<Alert> {
    let mut alerts = Vec::new();
    let sessions = model::session_rows(ctx);
    let session_goof = |id: Option<&str>| -> Option<String> {
        let id = id?;
        sessions
            .iter()
            .find(|session| session.id == id)
            .and_then(|session| session.goof_id.clone())
    };
    let goof_name = |goof_id: &str| -> String {
        goofs
            .iter()
            .find(|goof| goof.id == goof_id)
            .map(|goof| goof.name.clone())
            .unwrap_or_else(|| tr("Your goof").to_string())
    };
    let session_label = |id: Option<&str>| -> String {
        match session_goof(id) {
            Some(goof_id) => goof_name(&goof_id),
            None => tr("Background task").to_string(),
        }
    };
    for approval in model::approval_rows(ctx, None)
        .into_iter()
        .filter(|approval| approval.decision == "pending" && approval.codemode_id.is_none())
    {
        let description = match approval.reason.as_ref() {
            Some(reason) if !reason.is_empty() => {
                format!("{} · {}", approval.resource, reason)
            }
            _ => approval.resource.clone(),
        };
        let description = match approval.session_id.as_deref() {
            Some(_) => format!(
                "{} · {description}",
                session_label(approval.session_id.as_deref())
            ),
            None => description,
        };
        let mut links = Vec::new();
        if let Some(goof_id) = session_goof(approval.session_id.as_deref()) {
            links.push(AlertLink::Goof(goof_id));
        }
        alerts.push(Alert {
            id: approval.id,
            kind: AlertKind::Approval,
            title: format!("{} {}", approval.action, approval.resource),
            description,
            actions: vec![
                AlertAction::DecideApproval { allow: true },
                AlertAction::DecideApproval { allow: false },
            ],
            links,
        });
    }
    for session in &sessions {
        for snapshot in model::snapshot_rows(ctx, Some(&session.id)) {
            if snapshot.status != "awaiting_approval" {
                continue;
            }
            let Some(codemode_id) = snapshot.codemode_id.clone() else {
                continue;
            };
            let waiting = match (
                snapshot.pending_action.as_deref(),
                snapshot.pending_resource.as_deref(),
            ) {
                (Some(action), Some(resource)) => format!("{action} · {resource}"),
                (Some(action), None) => action.to_string(),
                _ => snapshot.label.clone(),
            };
            let mut links = Vec::new();
            if let Some(goof_id) = session.goof_id.clone() {
                links.push(AlertLink::Goof(goof_id));
            }
            alerts.push(Alert {
                id: codemode_id,
                kind: AlertKind::Codemode,
                title: message("A workspace change waits · {}", &[&snapshot.label]),
                description: format!("{} · {waiting}", session_label(Some(&session.id))),
                actions: vec![
                    AlertAction::DecideCodemode { allow: true },
                    AlertAction::DecideCodemode { allow: false },
                    AlertAction::CancelCodemode,
                ],
                links,
            });
        }
    }
    for pending in &probe.obs_pending {
        let mut links = Vec::new();
        if pending.instance_id != "host" {
            links.push(AlertLink::Instance {
                instance_id: pending.instance_id.clone(),
            });
        }
        alerts.push(Alert {
            id: pending.id.clone(),
            kind: AlertKind::Obs,
            title: format!("OBS {} {}", pending.operation, pending.target),
            description: format!("{} → {}", pending.before, pending.after),
            actions: vec![
                AlertAction::ConfirmObs { allow: true },
                AlertAction::ConfirmObs { allow: false },
            ],
            links,
        });
    }
    for goof in goofs {
        if let Some(error) = goof.generated_error.as_ref() {
            alerts.push(Alert {
                id: goof.id.clone(),
                kind: AlertKind::Goof,
                title: message("{} failed", &[&goof.name]),
                description: error.clone(),
                actions: vec![AlertAction::ValidateGoof],
                links: vec![AlertLink::Goof(goof.id.clone())],
            });
        } else if goof.stale {
            alerts.push(Alert {
                id: goof.id.clone(),
                kind: AlertKind::Goof,
                title: message("{} is stale", &[&goof.name]),
                description: tr("The sources changed after the last build").to_string(),
                actions: Vec::new(),
                links: vec![AlertLink::Goof(goof.id.clone())],
            });
        }
    }
    if let Some(update) = probe.update.as_ref()
        && update.available
    {
        let action = if update.downloaded_path.is_some() {
            AlertAction::InstallUpdate
        } else {
            AlertAction::DownloadUpdate
        };
        alerts.push(Alert {
            id: update.release_id.clone(),
            kind: AlertKind::Update,
            title: tr("Update available").to_string(),
            description: message("{} · sequence {}", &[&update.release_id, &update.sequence]),
            actions: vec![action],
            links: vec![AlertLink::Settings(SettingsPage::Updates)],
        });
    }
    alerts
}

fn run_action(state: &mut Ui, alert_id: &str, action: AlertAction) {
    match action {
        AlertAction::DecideApproval { allow } => {
            let key = action.pending_key(alert_id);
            state.dispatch(
                key,
                Command::ApprovalDecide {
                    id: alert_id.to_string(),
                    allow,
                },
            );
        }
        AlertAction::DecideCodemode { allow } => {
            let key = action.pending_key(alert_id);
            state.dispatch(
                key,
                Command::CodemodeDecide {
                    codemode_id: alert_id.to_string(),
                    allow,
                },
            );
        }
        AlertAction::CancelCodemode => {
            let key = action.pending_key(alert_id);
            state.dispatch(
                key,
                Command::CodemodeCancel {
                    codemode_id: alert_id.to_string(),
                },
            );
        }
        AlertAction::ConfirmObs { allow } => {
            let key = action.pending_key(alert_id);
            state.dispatch(
                key,
                Command::ObsConfirm {
                    id: alert_id.to_string(),
                    allow,
                },
            );
        }
        AlertAction::ValidateGoof => {
            let key = action.pending_key(alert_id);
            state.dispatch(
                key,
                Command::GoofValidate {
                    goof_id: alert_id.to_string(),
                },
            );
        }
        AlertAction::DownloadUpdate => {
            state.dispatch("updates-download", Command::UpdatesDownload);
        }
        AlertAction::InstallUpdate => {
            state.alerts_open = false;
            state.open_confirm(
                tr("Install the downloaded update?"),
                tr("The app switches to the new release and keeps the previous one for rollback."),
                tr("Confirm install"),
                "updates-install",
                Command::UpdatesInstall,
            );
        }
    }
}

fn run_link(state: &mut Ui, link: &AlertLink) {
    state.alerts_open = false;
    match link {
        AlertLink::Goof(goof_id) => state.open_goof(goof_id),
        AlertLink::Instance { instance_id } => {
            if let Some(instance) = state
                .snapshot
                .instances
                .iter()
                .find(|instance| &instance.id == instance_id)
            {
                let goof_id = instance.goof_id.clone();
                let instance_id = instance.id.clone();
                state.open_instance(&instance_id, &goof_id);
            }
        }
        AlertLink::Settings(page) => state.goto_settings(*page),
    }
}

/// The popover under the titlebar bell: every open alert, its description and its links.
pub fn view(state: &Ui, pal: &Pal, win_w: f32, win_h: f32, top: f32) -> El {
    let alerts = &state.snapshot.alerts;
    let width = (win_w - 24.0).clamp(0.0, 420.0);
    let left = (win_w - width - 12.0).max(8.0);
    let max_height = (win_h - top - 12.0).clamp(180.0, 480.0);

    let mut header = row()
        .w_full()
        .min_w(0.0)
        .h(40.0)
        .px(12.0)
        .gap(8.0)
        .items_center()
        .child(
            text(tr("Alerts"))
                .font(H3)
                .color(pal.text)
                .role("heading")
                .level(2),
        );
    if !alerts.is_empty() {
        header = header.child(badge(pal, &alerts.len().to_string(), Tone::Muted));
    }
    header = header.child(el().grow(1.0)).child(
        row()
            .h(24.0)
            .px(6.0)
            .items_center()
            .radius(ROW_RADIUS)
            .hover(pal.hover)
            .press(pal.pressed)
            .clickable(pal, tr("Close alerts"))
            .child(icon_color(IconName::Close, 16.0, pal.icon_muted))
            .on_press(|s: &mut Ui| s.alerts_open = false),
    );

    let popover = col()
        .key("alerts-popover")
        .role("dialog")
        .label(tr("Alerts"))
        .absolute(left, top)
        .w(width)
        .min_w(0.0)
        .gap(0.0)
        .radius(12.0)
        .fill(pal.layer1)
        .border(1.0, pal.border_base)
        .modal_tx(true, |s: &mut Ui, _| s.alerts_open = false)
        .child(header)
        .child(divider(pal));

    if alerts.is_empty() {
        return popover.child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(4.0)
                .padding(14.0)
                .child(text(tr("No alerts")).font(UI_MED).color(pal.text))
                .child(
                    text(tr("You are all caught up."))
                        .font(UI_SMALL)
                        .color(pal.text_muted)
                        .wrap(),
                ),
        );
    }

    let mut list = col().w_full().min_w(0.0).gap(0.0);
    for (index, alert) in alerts.iter().enumerate() {
        if index > 0 {
            list = list.child(divider(pal));
        }
        list = list.child(alert_row(state, pal, alert));
    }
    popover.child(
        list.max_h((max_height - 42.0).max(120.0))
            .shrink()
            .scroll(ScrollSpec::default()),
    )
}

fn alert_row(state: &Ui, pal: &Pal, alert: &Alert) -> El {
    let mut out = col()
        .key(format!("alert-{}-{}", alert.kind.wire(), alert.id))
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .padding(12.0)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(badge(pal, alert.kind.label(), alert.kind.tone()))
                .child(
                    text(tr(&alert.title))
                        .font(UI_MED)
                        .color(pal.text)
                        .shrink()
                        .min_w(0.0)
                        .wrap(),
                ),
        );
    if !alert.description.trim().is_empty() {
        out = out.child(
            text(tr(&alert.description))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    }
    if !alert.actions.is_empty() || !alert.links.is_empty() {
        let mut actions = row()
            .w_full()
            .min_w(0.0)
            .gap(6.0)
            .items_center()
            .flex_wrap();
        for action in &alert.actions {
            let pending = state.is_pending(&action.pending_key(&alert.id));
            let alert_id = alert.id.clone();
            let action_value = *action;
            let label = action.label();
            let button = if action.is_primary() {
                button_state(pal, label, pending)
            } else {
                neutral_button_state(pal, label, pending)
            };
            actions = actions
                .child(button.on_press(move |s: &mut Ui| run_action(s, &alert_id, action_value)));
        }
        for link in &alert.links {
            let link_value = link.clone();
            actions = actions.child(
                neutral_button(pal, link.label())
                    .on_press(move |s: &mut Ui| run_link(s, &link_value)),
            );
        }
        out = out.child(actions);
    }
    out
}
