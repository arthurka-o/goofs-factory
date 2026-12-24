//! The shell of the window: the titlebar, the sidebar, the main panel and the palette.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{Cx, El, col, el, row};

use super::screens::{Screen, SettingsPage};
use super::shortcuts::{KEY_SHORTCUT_PALETTE, KEY_SHORTCUT_SETTINGS};
use super::theme::{
    H3, HEADER_H, PANEL_INSET, Pal, ROW_RADIUS, TITLEBAR_H, TOAST_W, Tone, UI, UI_MED, UI_SMALL,
};
use super::widgets::{
    Clickable, IconName, badge, button, divider, icon_color, keycap, nav_row_icon, neutral_button,
    section,
};
use super::{Layout, ToastActionKind, Ui};

/// The height of the titlebar: 48 points on macOS, 44 on the other platforms.
pub fn titlebar_height() -> f32 {
    if cfg!(target_os = "macos") {
        48.0
    } else {
        TITLEBAR_H
    }
}

/// The view of the window.
pub fn view(state: &Ui, cx: &mut Cx<Ui>) -> El {
    let win_w = cx.window_width();
    let win_h = cx.window_height();
    let layout = Layout::new(win_w, win_h, state.sidebar_collapsed());
    let pal = Pal::new(state.dark(cx.system_dark()));
    if super::beta::gated(state) {
        let mut gate = super::beta::view(state, &pal, win_w);
        if let Some(confirm) = &state.confirm
            && matches!(confirm.command, super::Command::ApplyUpdate { .. })
        {
            let (scrim, dialog) = confirm_view(confirm, &pal, win_w, win_h);
            gate = gate.child(scrim).child(dialog);
        }
        if state.toasts.iter().any(|t| t.title == "Update postponed") {
            gate = gate.child(toast_stack(state, &pal, win_w));
        }
        return super::feedback::overlay(gate, state, &pal, win_w, win_h);
    }
    let mut root = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .fill(pal.bg_base)
        .child(titlebar(state, &pal, layout, cx.chrome_insets()));
    if layout.shows_sidebar() {
        root = root.child(
            row()
                .w_full()
                .h_full()
                .grow(1.0)
                .min_w(0.0)
                .child(
                    sidebar(state, &pal, layout)
                        .w(layout.sidebar_width())
                        .h_full(),
                )
                .child(
                    main_panel(state, &pal, layout)
                        .grow(1.0)
                        .min_w(0.0)
                        .h_full(),
                ),
        );
    } else {
        if layout.narrow() {
            root = root.child(compact_nav(state, &pal));
        }
        root = root.child(
            main_panel(state, &pal, layout)
                .w_full()
                .min_w(0.0)
                .h_full()
                .grow(1.0),
        );
    }
    if state.alerts_open {
        root = root.child(super::alerts::view(
            state,
            &pal,
            win_w,
            win_h,
            titlebar_height() + 4.0,
        ));
    }
    if let Some(picker) = &state.picker {
        root = root
            .child(
                el().key("placement-scrim")
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .fill(pal.scrim),
            )
            .child(super::placement::dialog(state, picker, &pal, win_w, win_h));
    }
    if !state.toasts.is_empty() && state.picker.is_none() {
        root = root.child(toast_stack(state, &pal, win_w));
    }
    if let Some(confirm) = state.confirm.as_ref() {
        let (scrim, dialog) = confirm_view(confirm, &pal, win_w, win_h);
        root = root.child(scrim).child(dialog);
    }
    if state.palette {
        let (scrim, dialog) = super::palette::view(state, &pal, win_w, win_h);
        root = root.child(scrim).child(dialog);
    }
    let root = super::changelog::overlay(root, state, &pal, win_w, win_h);
    super::feedback::overlay(root, state, &pal, win_w, win_h)
}

fn titlebar(state: &Ui, pal: &Pal, layout: Layout, chrome: rune::ChromeInsets) -> El {
    let available = layout.width - chrome.leading - chrome.trailing;
    let search_text = if layout.narrow() {
        tr("Search")
    } else {
        tr("Search goofs and commands")
    };
    let beta = crate::integrations::server::beta_url().is_some();
    let mut search = row()
        .h(28.0)
        .min_w(0.0)
        .px(8.0)
        .gap(6.0)
        .items_center()
        .radius(ROW_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_base)
        .child(icon_color(IconName::Search, 16.0, pal.icon_muted))
        .hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, tr("Search goofs and commands"))
        .on_press(|s: &mut Ui| s.open_palette());
    if beta && available < 520. {
        search = search.w(32.).justify_center();
    } else {
        search = search
            .child(text(search_text).font(UI).color(pal.text_muted).truncate())
            .child(el().grow(1.0))
            .child(keycap(pal, &state.shortcut_label(KEY_SHORTCUT_PALETTE)));
        search = if layout.narrow() {
            search.grow(1.0).max_w(280.0)
        } else {
            search.w(280.0)
        };
    }

    let alert_count = state.snapshot.alerts.len();
    let alert_label = if alert_count > 0 {
        super::i18n::message("Alerts, {alert_count} open", &[&alert_count])
    } else {
        tr("Alerts").to_string()
    };
    let alerts_selected = state.alerts_open;
    let mut bell = row()
        .key("alerts-toggle")
        .h(28.0)
        .px(7.0)
        .gap(5.0)
        .items_center()
        .radius(ROW_RADIUS)
        .fill(if alerts_selected {
            pal.layer2
        } else {
            pal.layer1
        })
        .border(1.0, pal.border_base)
        .hover(pal.hover)
        .press(pal.pressed)
        .checked(alerts_selected)
        .clickable(pal, alert_label)
        .child(icon_color(
            IconName::Attention,
            16.0,
            if alerts_selected {
                pal.text
            } else {
                pal.icon_muted
            },
        ))
        .on_press(|s: &mut Ui| s.alerts_open = !s.alerts_open);
    if alert_count > 0 {
        bell = bell.child(badge(pal, &alert_count.to_string(), Tone::Warning));
    }
    let mut out = row()
        .w_full()
        .min_w(0.0)
        .h(titlebar_height())
        .window_drag()
        .pl(12.0 + chrome.leading)
        .pr(12.0 + chrome.trailing)
        .gap(8.0)
        .items_center()
        .fill(pal.bg_deep);
    if !layout.narrow() {
        let label = if layout.collapsed {
            tr("Show sidebar")
        } else {
            tr("Hide sidebar")
        };
        out = out.child(
            row()
                .size(28., 28.)
                .radius(6.)
                .items_center()
                .justify_center()
                .hover(pal.hover)
                .child(icon_color(IconName::Sidebar, 17., pal.icon_base))
                .clickable(pal, label)
                .description(state.shortcut_label(super::shortcuts::KEY_SIDEBAR))
                .on_press(|s: &mut Ui| s.toggle_sidebar()),
        );
    }
    out = out
        .child(
            text("Goofs Factory")
                .font(H3)
                .color(pal.text)
                .shrink()
                .min_w(0.0)
                .truncate(),
        )
        .child(search);
    out = out.child(el().grow(1.0));
    if !layout.shows_sidebar()
        && !(state.screen == Screen::Settings && state.settings_page == SettingsPage::Updates)
        && let Some(action) = update_button(state, pal)
    {
        out = out.child(action);
    }
    if beta {
        out = out.child(super::feedback::trigger(state, pal));
    }
    out.child(bell)
}

pub(super) fn update_button(state: &Ui, pal: &Pal) -> Option<El> {
    let crate::updater::Status::Ready(version) = &state.snapshot.update else {
        return None;
    };
    Some(restart_button(pal, version))
}

fn restart_button(pal: &Pal, version: &str) -> El {
    let title = message("Restart to install {}?", &[&version]);
    let detail =
        tr("Goofs Factory will close and reopen. Your goofs and settings stay on this device.")
            .to_owned();
    let confirm = tr("Restart now").to_owned();
    button(pal, tr("Restart to update"))
        .key("update-ready")
        .on_press(move |s: &mut Ui| {
            s.open_confirm(
                title.clone(),
                detail.clone(),
                confirm.clone(),
                "apply-update",
                super::Command::ApplyUpdate { restart: true },
            );
        })
}

fn compact_nav(state: &Ui, pal: &Pal) -> El {
    let mut out = row()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .px(8.0)
        .py(6.0)
        .fill(pal.bg_deep)
        .flex_wrap()
        .role("navigation")
        .label(tr("Main navigation"));
    for (screen, label, icon) in [
        (Screen::Dashboard, tr("Dashboard"), IconName::Dashboard),
        (Screen::Workbench, tr("Workbench"), IconName::Workbench),
        (Screen::Library, tr("Library"), IconName::Library),
        (Screen::Settings, tr("Settings"), IconName::Settings),
    ] {
        let selected = state.screen == screen;
        out = out.child(
            row()
                .h(26.0)
                .px(9.0)
                .gap(6.0)
                .items_center()
                .radius(ROW_RADIUS)
                .fill(if selected { pal.layer2 } else { pal.bg_deep })
                .border(
                    1.0,
                    if selected {
                        pal.border_base
                    } else {
                        pal.bg_deep
                    },
                )
                .hover(pal.hover)
                .press(pal.pressed)
                .child(icon_color(
                    icon,
                    16.0,
                    if selected { pal.text } else { pal.text_muted },
                ))
                .child(
                    text(label)
                        .font(if selected { UI_MED } else { UI })
                        .color(if selected { pal.text } else { pal.text_muted }),
                )
                .checked(selected)
                .clickable(pal, label)
                .on_press(move |s: &mut Ui| s.goto(screen)),
        );
    }
    out
}

fn instance_tone(status: &str) -> Tone {
    match status {
        "running" | "live" | "ready" => Tone::Success,
        "failed" | "error" => Tone::Danger,
        "pending" | "starting" => Tone::Warning,
        _ => Tone::Muted,
    }
}

fn alerts_for(state: &Ui, goof_id: &str, instance_id: Option<&str>) -> usize {
    state
        .snapshot
        .alerts
        .iter()
        .filter(|alert| {
            alert.concerns_goof(goof_id)
                || instance_id.is_some_and(|id| alert.concerns_instance(id))
        })
        .count()
}

fn sidebar(state: &Ui, pal: &Pal, _layout: Layout) -> El {
    let mut out = col()
        .w_full()
        .h_full()
        .gap(2.0)
        .py(8.0)
        .px(8.0)
        .min_w(0.0)
        .min_h(0.0)
        .fill(pal.bg_deep)
        .role("navigation")
        .label(tr("Main navigation"));
    out = out.child(section(pal, tr("LIBRARY")));
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Dashboard,
            tr("Dashboard"),
            state.screen == Screen::Dashboard,
            None,
            None,
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
    );
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Library,
            tr("Library"),
            state.screen == Screen::Library,
            None,
            None,
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Library)),
    );
    out = out.child(section(pal, tr("WORKSPACE")));
    let work_count = state.snapshot.creation.len().to_string();
    let work_trailing = if state.snapshot.creation.is_empty() {
        None
    } else {
        Some((work_count.as_str(), Tone::Muted))
    };
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Workbench,
            tr("Workbench"),
            state.screen == Screen::Workbench,
            None,
            work_trailing,
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Workbench)),
    );
    let settings_hint = state.shortcut_label(KEY_SHORTCUT_SETTINGS);
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Settings,
            tr("Settings"),
            state.screen == Screen::Settings,
            Some(settings_hint.as_str()),
            None,
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Settings)),
    );

    let mut lists = col().w_full().min_w(0.0).min_h(0.0).gap(2.0);
    let instances = &state.snapshot.instances;
    if !instances.is_empty() {
        lists = lists.child(section(pal, tr("LIVE")));
        for instance in instances {
            let id = instance.id.clone();
            let goof_id = instance.goof_id.clone();
            let attention = alerts_for(state, &instance.goof_id, Some(&instance.id));
            let selected = state.focus.instance_id.as_deref() == Some(instance.id.as_str());
            let mut item = row()
                .w_full()
                .min_w(0.0)
                .h(28.0)
                .px(8.0)
                .gap(6.0)
                .items_center()
                .radius(ROW_RADIUS)
                .child(
                    el().size(7.0, 7.0)
                        .shrink()
                        .radius(999.0)
                        .fill(instance_tone(&instance.status).fg(pal)),
                )
                .child(
                    text(instance.name.clone())
                        .font(if selected { UI_MED } else { UI })
                        .color(if selected { pal.text } else { pal.text_muted })
                        .shrink()
                        .min_w(0.0)
                        .truncate(),
                )
                .child(el().grow(1.0));
            if attention > 0 {
                item = item.child(badge(pal, &attention.to_string(), Tone::Warning));
            }
            item = item.child(badge(
                pal,
                tr(&instance.status),
                instance_tone(&instance.status),
            ));
            if selected {
                item = item.fill(pal.layer2).checked(true);
            }
            let instance_label = instance.name.clone();
            lists = lists.child(
                item.hover(pal.hover)
                    .press(pal.pressed)
                    .clickable(pal, instance_label)
                    .on_press(move |s: &mut Ui| s.open_instance(&id, &goof_id)),
            );
        }
    }

    out = out.child(
        lists
            .scroll(rune::ScrollSpec::default())
            .shrink()
            .min_h(0.0)
            .grow(1.0),
    );

    out = out.child(divider(pal));
    out = out.child(sidebar_footer(state, pal));
    out
}

fn tts_ready(integrations: &crate::rune_ui::model::Integrations) -> bool {
    match integrations.tts.mode.as_str() {
        "local" => integrations.tts_local.active_model.is_some(),
        "byok" => integrations.tts.key_set,
        _ => integrations.server.connected,
    }
}

fn llm_ready(integrations: &crate::rune_ui::model::Integrations) -> bool {
    if integrations.llm.mode.eq_ignore_ascii_case("managed") {
        integrations.server.connected
    } else {
        integrations.llm.key_set
    }
}

fn integration_rows(state: &Ui) -> Vec<(&'static str, bool, SettingsPage)> {
    let integrations = &state.snapshot.integrations;
    vec![
        ("OBS", integrations.obs.online, SettingsPage::Obs),
        (
            "Twitch",
            integrations.twitch.connected,
            SettingsPage::Twitch,
        ),
        (
            tr("AI service"),
            llm_ready(integrations),
            SettingsPage::Models,
        ),
        ("TTS", tts_ready(integrations), SettingsPage::Tts),
        (tr("Local service"), true, SettingsPage::Service),
    ]
}

fn update_footer(state: &Ui, pal: &Pal) -> El {
    use crate::updater::Status;
    let version = text(format!("v{}", state.snapshot.profile.version))
        .font(UI_SMALL)
        .color(pal.text_faint)
        .shrink()
        .min_w(0.)
        .truncate();
    let mut line = row()
        .key("version")
        .w_full()
        .h(28.)
        .px(4.)
        .gap(6.)
        .items_center()
        .radius(ROW_RADIUS)
        .child(version);
    let status = &state.snapshot.update;
    let label = match status {
        Status::Disabled => return line,
        Status::Checking => tr("Checking…"),
        Status::Downloading => tr("Downloading…"),
        Status::Installing => tr("Installing…"),
        Status::Failed(_) => tr("Retry update"),
        Status::Ready(next) => {
            let action = restart_button(pal, next);
            return col()
                .w_full()
                .gap(4.)
                .child(
                    line.child(el().grow(1.)).child(
                        text(message("v{} ready", &[next]))
                            .font(UI_SMALL)
                            .color(pal.success_fg),
                    ),
                )
                .child(action.key("sidebar-restart").w_full().justify_center());
        }
        Status::Idle | Status::Current => tr("Check updates"),
    };
    let active = matches!(status, Status::Idle | Status::Current | Status::Failed(_));
    let ink = if active {
        pal.text_accent
    } else {
        pal.text_muted
    };
    line = line
        .child(el().grow(1.))
        .child(icon_color(IconName::Refresh, 14., ink))
        .child(text(label).font(UI_SMALL).color(ink));
    if active {
        line = line
            .hover(pal.hover)
            .press(pal.pressed)
            .clickable(pal, label)
            .on_press(|s: &mut Ui| {
                crate::updater::check();
                s.goto_settings(SettingsPage::Updates);
            });
    }
    line
}

fn sidebar_footer(state: &Ui, pal: &Pal) -> El {
    let items = integration_rows(state);
    let connected = items.iter().filter(|(_, ok, _)| *ok).count();
    let mut footer = col().w_full().min_w(0.0).gap(6.0);
    if state.integrations_open {
        let mut list = col()
            .key("integrations-popup")
            .w_full()
            .min_w(0.0)
            .gap(2.0)
            .padding(8.0)
            .radius(8.0)
            .fill(pal.layer1)
            .border(1.0, pal.border_muted)
            .child(section(pal, tr("INTEGRATIONS")));
        for (name, ok, page) in &items {
            let name = *name;
            let ok = *ok;
            let page = *page;
            let accessible = message("{name} settings", &[&name]);
            list = list.child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .h(26.0)
                    .px(4.0)
                    .gap(6.0)
                    .items_center()
                    .radius(ROW_RADIUS)
                    .hover(pal.hover)
                    .press(pal.pressed)
                    .clickable(pal, accessible)
                    .child(el().size(7.0, 7.0).shrink().radius(999.0).fill(if ok {
                        Tone::Success.fg(pal)
                    } else {
                        Tone::Muted.fg(pal)
                    }))
                    .child(
                        text(name)
                            .font(UI)
                            .color(pal.text)
                            .shrink()
                            .min_w(0.0)
                            .truncate(),
                    )
                    .child(el().grow(1.0))
                    .child(
                        text(if ok {
                            tr("Connected")
                        } else {
                            tr("Not connected")
                        })
                        .font(UI_SMALL)
                        .color(if ok { pal.text_muted } else { pal.text_faint })
                        .shrink(),
                    )
                    .on_press(move |s: &mut Ui| {
                        s.integrations_open = false;
                        s.goto_settings(page);
                    }),
            );
        }
        footer = footer.child(list);
    }
    let label = message("{connected} of {} connected", &[&connected, &items.len()]);
    let tone = if connected == items.len() {
        Tone::Success
    } else {
        Tone::Muted
    };
    footer = footer
        .child(
            row()
                .key("integrations-toggle")
                .w_full()
                .min_w(0.0)
                .h(28.0)
                .px(4.0)
                .gap(6.0)
                .items_center()
                .radius(ROW_RADIUS)
                .hover(pal.hover)
                .press(pal.pressed)
                .checked(state.integrations_open)
                .clickable(pal, label.clone())
                .child(
                    el().size(7.0, 7.0)
                        .shrink()
                        .radius(999.0)
                        .fill(tone.fg(pal)),
                )
                .child(
                    text(label)
                        .font(UI_SMALL)
                        .color(pal.text_muted)
                        .shrink()
                        .min_w(0.0)
                        .truncate(),
                )
                .on_press(|s: &mut Ui| s.integrations_open = !s.integrations_open),
        )
        .child(update_footer(state, pal));
    footer
}

fn main_panel(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let mut panel = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .gap(8.0)
        .padding(PANEL_INSET)
        .radius(10.0)
        .fill(pal.bg_base)
        .role("main");
    panel = panel.child(super::screens::view(state, pal, layout).key("screen"));
    panel
}

fn toast_tone(level: super::Level) -> Tone {
    match level {
        super::Level::Info => Tone::Info,
        super::Level::Success => Tone::Success,
        super::Level::Warning => Tone::Warning,
        super::Level::Error => Tone::Danger,
    }
}

fn toast_stack(state: &Ui, pal: &Pal, win_w: f32) -> El {
    let width = (win_w - 24.0).clamp(0.0, TOAST_W);
    let mut stack = col()
        .key("toast-stack")
        .pin(None, None, Some(12.0), Some(12.0))
        .w(width)
        .gap(8.0);
    for toast in state.toasts.iter().rev() {
        if super::beta::gated(state) && toast.title != "Update postponed" {
            continue;
        }
        let tone = toast_tone(toast.level);
        let id = toast.id;
        let mut header = row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .child(
                text(tr(&toast.title))
                    .font(UI_MED)
                    .color(pal.text)
                    .shrink()
                    .min_w(0.0)
                    .wrap(),
            )
            .child(el().grow(1.0));
        if let Some(action) = toast.action.as_ref() {
            let label = tr(&action.label);
            let kind = action.kind.clone();
            let accessible = label;
            header = header.child(
                row()
                    .h(24.0)
                    .px(6.0)
                    .items_center()
                    .radius(4.0)
                    .hover(pal.hover)
                    .press(pal.pressed)
                    .clickable(pal, accessible)
                    .child(text(label).font(UI_SMALL).color(pal.text_accent).shrink())
                    .on_press(move |s: &mut Ui| {
                        s.toasts.retain(|toast| toast.id != id);
                        match &kind {
                            ToastActionKind::Command(command) => s.send(command.clone()),
                            ToastActionKind::Goto(screen) => s.goto(*screen),
                            ToastActionKind::GotoSettings(page) => s.goto_settings(*page),
                        }
                    }),
            );
        }
        header = header.child(
            row()
                .h(24.0)
                .px(6.0)
                .items_center()
                .radius(4.0)
                .hover(pal.hover)
                .press(pal.pressed)
                .clickable(pal, tr("Dismiss"))
                .child(
                    text(tr("Dismiss"))
                        .font(UI_SMALL)
                        .color(pal.text_accent)
                        .shrink(),
                )
                .on_press(move |s: &mut Ui| {
                    s.toasts.retain(|toast| toast.id != id);
                }),
        );
        stack = stack.child(
            col()
                .w_full()
                .min_w(0.0)
                .gap(4.0)
                .padding(12.0)
                .radius(8.0)
                .fill(pal.layer1)
                .border(1.0, tone.border(pal))
                .child(header)
                .child(
                    text(tr(&toast.detail))
                        .font(UI_SMALL)
                        .color(pal.text_muted)
                        .w_full()
                        .min_w(0.0)
                        .wrap(),
                ),
        );
    }
    stack
}

fn confirm_view(confirm: &super::Confirm, pal: &Pal, win_w: f32, win_h: f32) -> (El, El) {
    let width = (win_w - 32.0).clamp(0.0, 480.0);
    let left = ((win_w - width) / 2.0).max(0.0);
    let top = ((win_h - 200.0) / 2.0).max(16.0);
    let scrim = el()
        .key("confirm-scrim")
        .absolute(0.0, 0.0)
        .w_full()
        .h_full()
        .fill(pal.scrim);
    let dialog = col()
        .key("confirm-dialog")
        .role("alertdialog")
        .label(tr(&confirm.title))
        .absolute(left, top)
        .w(width)
        .min_w(0.0)
        .gap(10.0)
        .padding(16.0)
        .radius(12.0)
        .fill(pal.layer1)
        .border(1.0, pal.border_base)
        .modal_tx(true, |s: &mut Ui, _| s.cancel_confirm())
        .child(
            text(tr(&confirm.title))
                .font(H3)
                .color(pal.text)
                .w_full()
                .min_w(0.0)
                .wrap(),
        )
        .child(
            text(tr(&confirm.body))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(el().grow(1.0))
                .child(neutral_button(pal, tr("Cancel")).on_press(|s: &mut Ui| s.cancel_confirm()))
                .child(
                    button(pal, tr(&confirm.confirm_label))
                        .on_press(|s: &mut Ui| s.accept_confirm()),
                ),
        );
    (scrim, dialog)
}

/// The header of a page: a title, a note and the actions of the page.
pub fn page_header(pal: &Pal, title: &str, note: &str, actions: Vec<El>) -> El {
    let mut top = row()
        .w_full()
        .min_w(0.0)
        .min_h(HEADER_H)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(
            text(title)
                .font(H3)
                .color(pal.text)
                .shrink()
                .min_w(0.0)
                .truncate()
                .role("heading")
                .level(1),
        )
        .child(el().grow(1.0));
    for action in actions {
        top = top.child(action);
    }
    let mut out = col().w_full().min_w(0.0).gap(2.0).child(top);
    if !note.is_empty() {
        out = out.child(
            text(note)
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .truncate(),
        );
    }
    out
}
