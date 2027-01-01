//! The top navigation and dialogs shared by every page.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{Cx, El, TextStyle, col, el, row};

use super::model::InstanceRow;
use super::screens::{Screen, SettingsPage};
use super::shortcuts::{KEY_SHORTCUT_PALETTE, KEY_SHORTCUT_SETTINGS};
use super::surface::{Glyph, glyph, icon_button, mark, rule, small, subheading, tab, tool, txt};
use super::theme::{H3, Pal, ROW_RADIUS, TOAST_W, Tone, UI_MED, UI_SMALL};
use super::widgets::{Clickable, badge, button, neutral_button};
use super::{Layout, ToastActionKind, Ui};

pub fn titlebar_height() -> f32 {
    48.
}

/// The view of the window.
pub fn view(state: &Ui, cx: &mut Cx<Ui>) -> El {
    // A Vulkan device can exist even when this window is using the CPU painter.
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    state
        .preview
        .gpu
        .set(cx.gpu_adapter_info().is_some() && cx.renderer_kind().is_gpu());
    let win_w = cx.window_width();
    let win_h = cx.window_height();
    let chrome = cx.chrome_insets();
    let titlebar_width = win_w - chrome.leading - chrome.trailing;
    let live = active_run(state);
    let layout = Layout {
        width: win_w,
        height: win_h,
        live_row: live.is_some() && titlebar_width <= 730.,
    };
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
    let feedback_in_settings = titlebar_width < 460.;
    let bar = titlebar(state, &pal, layout, chrome, live, feedback_in_settings);
    let page = super::screens::view(state, &pal, layout, feedback_in_settings);
    let mut root = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .fill(pal.bg_base)
        .child(bar)
        .child(
            col()
                .w_full()
                .h(layout.page_height())
                .min_h(0.)
                .min_w(0.)
                .role("main")
                .child(page),
        );
    root = super::screens::overlay(root, state, &pal, layout);
    if state.runs_open || state.integrations_open {
        root = root.child(popover(state, &pal, layout));
    }
    if state.alerts_open {
        root = root.child(super::alerts::view(
            state,
            &pal,
            win_w,
            win_h,
            layout.bar_height() + 4.0,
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
    let root = super::rating::dialog::overlay(root, state, &pal, win_w, win_h);
    let root = super::changelog::overlay(root, state, &pal, win_w, win_h);
    super::feedback::overlay(root, state, &pal, win_w, win_h)
}

fn titlebar(
    state: &Ui,
    p: &Pal,
    l: Layout,
    chrome: rune::ChromeInsets,
    live: Option<&InstanceRow>,
    feedback_in_settings: bool,
) -> El {
    let w = l.width - chrome.leading - chrome.trailing;
    let h = l.bar_height();
    let short = w <= 730.;
    let tiny = w <= 505.;
    let one_row_live = live.is_some() && !l.live_row;
    let brand = !short && (!one_row_live || w > 970.);
    let pad = if w <= 369. {
        11.
    } else if short {
        15.
    } else {
        (w * 0.021).clamp(18., 36.) + ((w - 1680.) * 0.5).max(0.)
    };
    let gap = match w {
        x if x <= 369. => 10.,
        x if x <= 505. => 13.,
        x if x <= 730. => 20.,
        x if x <= 930. => 24.,
        x if x <= 1060. => 32.,
        x => (x * 0.04).clamp(28., 70.),
    };
    let mut bar = row()
        .w_full()
        .h(h)
        .items_center()
        .window_drag()
        .pl(pad + chrome.leading)
        .pr(pad + chrome.trailing)
        .child(
            row()
                .h(h)
                .gap(9.)
                .items_center()
                .clickable(p, tr("Goofs Factory home"))
                .child(mark(if tiny { 30. } else { 33. }))
                .children(brand.then(|| txt("Goofs Factory", 15., 650., 19., -0.495, p.text)))
                .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                    tx.instant();
                    s.goto(Screen::Dashboard)
                }),
        )
        .child(el().w(gap));
    let nav_pt = if short { 13. } else { 13.5 };
    let mut nav = row()
        .h(h)
        .role("navigation")
        .label(tr("Main navigation"))
        .gap(if tiny {
            gap
        } else if short {
            19.
        } else if w <= 1060. {
            20.
        } else {
            (w * 0.02).clamp(18., 34.)
        });
    for (screen, label, icon) in [
        (Screen::Dashboard, tr("Home"), Glyph::Home),
        (Screen::Library, tr("Library"), Glyph::Gallery),
        (Screen::Workbench, tr("Workbench"), Glyph::Work),
    ] {
        if screen == Screen::Dashboard && (tiny || one_row_live && w <= 930.) {
            continue;
        }
        let selected = state.screen == screen;
        let item = if w < 390. {
            icon_button(p, icon, label)
                .checked(selected)
                .fill(if selected { p.layer3 } else { p.bg_deep })
        } else {
            tab(
                p,
                label,
                h,
                TextStyle::new(nav_pt, 505.)
                    .lh(17.)
                    .tracking(-0.012 * nav_pt),
                selected,
                p.icon_base,
            )
        };
        nav = nav.child(item.on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
            tx.instant();
            s.goto(screen)
        }));
    }
    bar = bar.child(nav).child(el().grow(1.).min_w(4.));
    let mut end = row().min_w(0.).shrink().items_center().gap(if tiny {
        2.
    } else if w <= 1060. {
        4.
    } else {
        6.
    });
    if let Some(instance) = live.filter(|_| one_row_live) {
        end = end.child(live_strip(state, p, instance, w));
        if w > 930. {
            end = end.child(row().px(6.).child(el().w(1.).h(16.).fill(p.border_base)));
        }
    }
    let size = if tiny {
        29.
    } else if short {
        31.
    } else {
        34.
    };
    let hotkey = state.shortcut_label(KEY_SHORTCUT_PALETTE);
    let search = if w > 930. && (!one_row_live || w > 1100.) {
        tool(p, Glyph::Search, tr("Search")).child(txt(&hotkey, 11.5, 480., 16.1, 0., p.text_faint))
    } else {
        icon_button(p, Glyph::Search, tr("Search")).w(size)
    };
    let label = tr("Search goofs and commands");
    end = end.child(
        search
            .label(label)
            .key("global-search")
            .help(format!("{label} · {hotkey}"))
            .on_press(|s: &mut Ui| s.open_palette()),
    );
    if !feedback_in_settings && crate::integrations::server::beta_url().is_some() {
        end = end.child(super::feedback::icon(state, p).w(size));
    }
    let updates = matches!(state.snapshot.update, crate::updater::Status::Ready(_));
    if updates
        && !(state.screen == Screen::Settings && state.settings_page == SettingsPage::Updates)
    {
        end = end.child(
            icon_button(p, Glyph::Up, tr("Restart to update"))
                .w(size)
                .key("update-ready")
                .fill(p.info_bg)
                .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                    s.goto_settings(SettingsPage::Updates, tx)
                }),
        );
    }
    let n = state.snapshot.alerts.len();
    let label = if n == 0 {
        tr("Alerts").to_string()
    } else {
        message("Alerts, {alert_count} open", &[&n])
    };
    let bell = icon_button(p, Glyph::Bell, &label)
        .w(size)
        .key("alerts-toggle")
        .checked(state.alerts_open)
        .children((n > 0).then(|| {
            el().size(8., 8.)
                .pin(Some(size - 11.), Some(4.), None, None)
                .radius(4.)
                .fill(p.warning_fg)
        }))
        .on_press(|s: &mut Ui| s.alerts_open = !s.alerts_open);
    let settings = icon_button(p, Glyph::Gear, tr("Settings"))
        .w(size)
        .checked(state.screen == Screen::Settings)
        .description(state.shortcut_label(KEY_SHORTCUT_SETTINGS))
        .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
            tx.instant();
            s.goto(Screen::Settings)
        });
    let mut nav = col()
        .w_full()
        .fill(p.bg_deep)
        .child(bar.child(end.child(bell).child(settings)));
    if let Some(i) = live.filter(|_| l.live_row) {
        nav = nav.child(
            row()
                .h(44.)
                .w_full()
                .px(pad)
                .items_center()
                .child(live_strip(state, p, i, w)),
        );
    }
    nav.child(rule(p))
}

fn active_run(state: &Ui) -> Option<&InstanceRow> {
    let runs = &state.snapshot.instances;
    let focused = state
        .focus
        .goof_id
        .as_deref()
        .and_then(|id| state.focused_instance(id));
    focused
        .filter(|i| i.status == "running")
        .or_else(|| runs.iter().find(|i| i.status == "running"))
}

fn live_strip(s: &Ui, p: &Pal, i: &InstanceRow, width: f32) -> El {
    let full = width <= 730.;
    let compact = width <= 815.;
    let count = s
        .snapshot
        .instances
        .iter()
        .filter(|x| x.status == "running")
        .count();
    let is_current = s.screen == Screen::Studio
        && s.workspace == super::Workspace::Live
        && s.focus.goof_id.as_deref() == Some(&i.goof_id)
        && s.focused_instance(&i.goof_id)
            .is_some_and(|current| current.id == i.id);
    let (detail, limited) = super::screens::run_status(s, i);
    let armed = s
        .snapshot
        .instances
        .iter()
        .any(|x| x.status == "running" && x.stream_stop_armed);
    let title = if armed {
        if count > 1 {
            format!("{} · {count}", tr("Stream stop armed"))
        } else {
            format!("{} · {}", tr("Stream stop armed"), i.name)
        }
    } else if count > 1 {
        format!("{} · +{}", i.name, count - 1)
    } else if is_current && compact {
        detail.to_owned()
    } else if is_current && !full {
        format!("{} · {}", tr("Running"), detail)
    } else {
        format!("{} · {}", i.name, detail)
    };
    let (id, goof) = (i.id.clone(), i.goof_id.clone());
    let label = if count > 1 {
        tr("Running goofs").to_string()
    } else {
        i.name.clone()
    };
    let item = row()
        .min_w(0.)
        .shrink()
        .gap(9.)
        .min_h(34.)
        .items_center()
        .radius(6.)
        .hover(p.hover)
        .clickable(p, label)
        .help(title.clone())
        .key("return-live")
        .child(el().size(7., 7.).radius(4.).fill(if armed {
            p.danger_fg
        } else if limited {
            p.warning_fg
        } else {
            p.success_fg
        }))
        .child(
            small(title, if armed { p.danger_fg } else { p.text })
                .min_w(0.)
                .shrink()
                .truncate(),
        )
        .children((count > 1 || !is_current).then(|| {
            glyph(
                if count > 1 { Glyph::Down } else { Glyph::Right },
                14.,
                p.text_muted,
            )
        }))
        .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
            tx.instant();
            if count > 1 {
                s.runs_open = true;
            } else if !is_current {
                s.open_instance(&id, &goof);
            }
        });
    let group = row().min_w(0.).items_center().gap(13.).shrink().child(item);
    let group = if full {
        group.w_full().child(el().grow(1.))
    } else {
        group
    };
    if count > 1 && !is_current {
        return group;
    }
    let stop = if compact { tr("Stop") } else { tr("Stop goof") };
    group.child(stop_button(s, p, i, stop))
}

fn stop_button(s: &Ui, p: &Pal, i: &InstanceRow, label: &str) -> El {
    let id = i.id.clone();
    let key = format!("stop:{id}");
    row()
        .h(30.)
        .items_center()
        .justify_center()
        .gap(7.)
        .px(11.)
        .radius(7.)
        .fill(p.danger_bg)
        .border(1., p.danger_border)
        .hover(p.hover)
        .press(p.pressed)
        .clickable(p, tr("Stop live goof"))
        .help(message("Stop {name}", &[&i.name]))
        .disabled(s.is_pending(&key))
        .child(glyph(Glyph::Stop, 12., p.danger_fg))
        .child(txt(label, 13., 550., 16.9, -0.156, p.danger_fg))
        .on_press(move |s: &mut Ui| {
            s.dispatch(
                key.clone(),
                super::Command::InstanceStop {
                    instance_id: id.clone(),
                },
            );
        })
}

fn popover(state: &Ui, p: &Pal, layout: Layout) -> El {
    let runs = state.runs_open;
    let w = (layout.width - 24.).clamp(0., if runs { 480. } else { 340. });
    let title = if runs {
        tr("Running goofs")
    } else {
        tr("Connections")
    };
    let close = |s: &mut Ui| {
        s.runs_open = false;
        s.integrations_open = false;
    };
    let mut body = col().w_full().min_w(0.).gap(6.);
    if runs {
        for i in state
            .snapshot
            .instances
            .iter()
            .filter(|i| i.status == "running")
        {
            let (id, goof) = (i.id.clone(), i.goof_id.clone());
            let attention = alerts_for(state, &goof, Some(&id));
            body = body.child(
                row()
                    .w_full()
                    .gap(7.)
                    .items_center()
                    .child(
                        row()
                            .min_w(0.)
                            .grow(1.)
                            .shrink()
                            .items_center()
                            .min_h(36.)
                            .px(6.)
                            .gap(6.)
                            .radius(6.)
                            .hover(p.hover)
                            .clickable(p, &i.name)
                            .child(small(&i.name, p.text).min_w(0.).shrink().wrap())
                            .children(
                                i.stream_stop_armed
                                    .then(|| badge(p, tr("Stream stop armed"), Tone::Danger)),
                            )
                            .children(
                                (attention > 0)
                                    .then(|| badge(p, &attention.to_string(), Tone::Warning)),
                            )
                            .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                                tx.instant();
                                s.open_instance(&id, &goof)
                            }),
                    )
                    .child(stop_button(state, p, i, tr("Stop goof"))),
            );
        }
    } else {
        for (name, ok, page) in integration_rows(state) {
            let label = message("{name} settings", &[&name]);
            body = body.child(
                row()
                    .w_full()
                    .min_h(36.)
                    .min_w(0.)
                    .items_center()
                    .px(6.)
                    .gap(7.)
                    .radius(6.)
                    .hover(p.hover)
                    .clickable(p, label)
                    .child(el().size(7., 7.).radius(4.).fill(if ok {
                        p.success_fg
                    } else {
                        p.text_faint
                    }))
                    .child(small(name, p.text).min_w(0.).shrink().wrap())
                    .child(el().grow(1.))
                    .child(small(
                        if ok {
                            tr("Connected")
                        } else {
                            tr("Not connected")
                        },
                        p.text_muted,
                    ))
                    .on_press(move |s: &mut Ui, tx: &mut rune::Tx| s.goto_settings(page, tx)),
            );
        }
        body = body.child(rule(p)).child(update_footer(state, p));
    }
    col()
        .key("status-popover")
        .role("dialog")
        .label(title)
        .absolute((layout.width - w - 12.).max(0.), layout.nav_height() + 5.)
        .w(w)
        .padding(12.)
        .gap(6.)
        .max_h((layout.page_height() - 17.).max(0.))
        .radius(12.)
        .fill(p.layer2)
        .border(1., p.border_base)
        .modal_tx(true, move |s: &mut Ui, _| close(s))
        .child(
            row()
                .w_full()
                .items_center()
                .child(subheading(p, title))
                .child(el().grow(1.))
                .child(icon_button(p, Glyph::Close, tr("Close")).on_press(close)),
        )
        .child(body.min_h(0.).shrink().scroll(rune::ScrollSpec::default()))
}

pub(super) fn connections(state: &Ui, p: &Pal) -> El {
    let items = integration_rows(state);
    let connected = items.iter().filter(|(_, ok, _)| *ok).count();
    let label = message("{connected} of {} connected", &[&connected, &items.len()]);
    tool(p, Glyph::Layers, &label)
        .key("integrations-toggle")
        .checked(state.integrations_open)
        .on_press(|s: &mut Ui| s.integrations_open = !s.integrations_open)
}

pub(super) fn update_detail(status: &crate::updater::Status) -> String {
    use crate::updater::Status;
    match status {
        Status::Disabled => tr("Automatic updates are off for this build.").to_owned(),
        Status::Idle => tr("New versions download automatically in the background.").to_owned(),
        Status::Checking => tr("Checking for updates…").to_owned(),
        Status::Current => tr("Goofs Factory is up to date.").to_owned(),
        Status::Downloading => tr("Downloading and verifying the update…").to_owned(),
        Status::Ready(version) => message(
            "Version {} is ready. Restart now or quit the app to install it.",
            &[version],
        ),
        Status::Installing => tr("Installing update…").to_owned(),
        Status::Retry => tr("Update failed.").to_owned(),
        Status::RestartRequired => {
            tr("Update failed. Restart Goofs Factory to try again.").to_owned()
        }
        Status::ManualUpdate => {
            tr("Update failed. Download and install the latest version manually.").to_owned()
        }
        Status::Installed => tr("Update installed.").to_owned(),
    }
}

pub(super) fn update_button(state: &Ui, pal: &Pal) -> Option<El> {
    let crate::updater::Status::Ready(version) = &state.snapshot.update else {
        return None;
    };
    Some(restart_button(pal, Some(version)))
}

pub(super) fn recovery_button(pal: &Pal, status: &crate::updater::Status) -> Option<El> {
    use crate::updater::Status;
    match status {
        Status::Installed | Status::RestartRequired => Some(restart_button(pal, None)),
        Status::ManualUpdate => Some(neutral_button(pal, tr("Open GitHub Releases")).on_press(
            |s: &mut Ui| {
                s.dispatch("open-releases", super::Command::OpenReleases);
            },
        )),
        _ => None,
    }
}

fn restart_button(pal: &Pal, version: Option<&str>) -> El {
    let (action, title, command) = match version {
        Some(next) => (
            button(pal, tr("Restart to update")).key("update-ready"),
            message("Restart to install {}?", &[&next]),
            super::Command::ApplyUpdate { restart: true },
        ),
        None => (
            neutral_button(pal, tr("Restart app")),
            tr("Restart Goofs Factory?").to_owned(),
            super::Command::RestartApp,
        ),
    };
    let detail =
        tr("Goofs Factory will close and reopen. Your goofs and settings stay on this device.")
            .to_owned();
    let confirm = tr("Restart now").to_owned();
    action.on_press(move |s: &mut Ui| {
        s.open_confirm(
            title.clone(),
            detail.clone(),
            confirm.clone(),
            "apply-update",
            command.clone(),
        );
    })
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
            integrations.llm_ready(),
            SettingsPage::Models,
        ),
        ("TTS", integrations.tts_ready(), SettingsPage::Tts),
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
        Status::Retry => tr("Try again"),
        Status::Installed | Status::RestartRequired | Status::ManualUpdate => {
            let mut out = col().w_full().gap(4.);
            if *status != Status::Installed {
                out = out.child(
                    text(update_detail(status))
                        .font(UI_SMALL)
                        .color(pal.text)
                        .w_full()
                        .wrap(),
                );
            }
            return out.child(
                line.child(el().grow(1.))
                    .children(recovery_button(pal, status)),
            );
        }
        Status::Ready(next) => {
            let action = restart_button(pal, Some(next));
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
                .child(action.key("connections-restart").w_full().justify_center());
        }
        Status::Idle | Status::Current => tr("Check updates"),
    };
    let active = status.can_check();
    let ink = if active {
        pal.text_accent
    } else {
        pal.text_muted
    };
    line = line
        .child(el().grow(1.))
        .child(glyph(Glyph::Rotate, 14., ink))
        .child(text(label).font(UI_SMALL).color(ink));
    if active {
        line = line
            .hover(pal.hover)
            .press(pal.pressed)
            .clickable(pal, label)
            .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                crate::updater::check();
                s.goto_settings(SettingsPage::Updates, tx);
            });
    }
    if *status == Status::Retry {
        return col()
            .w_full()
            .child(text(update_detail(status)).font(UI_SMALL).color(pal.text))
            .child(line);
    }
    line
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
                    .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                        s.toasts.retain(|toast| toast.id != id);
                        match &kind {
                            ToastActionKind::Command(command) => s.send(command.clone()),
                            ToastActionKind::Goto(screen) => s.goto(*screen),
                            ToastActionKind::GotoSettings(page) => s.goto_settings(*page, tx),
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
