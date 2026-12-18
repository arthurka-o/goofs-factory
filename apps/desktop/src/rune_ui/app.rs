//! The shell of the window: the titlebar, the sidebar, the main panel and the palette.

use rune::{Cx, El, col, el, row, text};

use super::screens::{Screen, SettingsPage};
use super::shortcuts::{
    KEY_SHORTCUT_CUSTOMIZE, KEY_SHORTCUT_NEW_GOOF, KEY_SHORTCUT_PALETTE, KEY_SHORTCUT_SETTINGS,
};
use super::theme::{
    CODE, H3, HEADER_H, PANEL_INSET, Pal, ROW_RADIUS, TITLEBAR_H, TOAST_W, Tone, UI, UI_MED,
    UI_SMALL,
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
    let layout = Layout::new(win_w);
    let pal = Pal::new(state.dark(cx.system_dark()));
    let mut root = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .fill(pal.bg_base)
        .child(titlebar(state, &pal, layout));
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
        root = root.child(compact_nav(state, &pal)).child(
            main_panel(state, &pal, layout)
                .w_full()
                .min_w(0.0)
                .h_full()
                .grow(1.0),
        );
    }
    if !state.toasts.is_empty() {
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
    root
}

fn titlebar(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let search_text = if layout.narrow() {
        "Search"
    } else {
        "Search goofs and commands"
    };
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
        .child(text(search_text).font(UI).color(pal.text_muted).truncate())
        .child(el().grow(1.0))
        .child(keycap(pal, &state.shortcut_label(KEY_SHORTCUT_PALETTE)))
        .hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, "Search goofs and commands")
        .on_press(|s: &mut Ui| s.open_palette());
    search = if layout.narrow() {
        search.grow(1.0).max_w(280.0)
    } else {
        search.w(280.0)
    };

    let theme_label = if pal.dark { "Light" } else { "Dark" };
    let toggle = neutral_button(pal, theme_label).on_press(|s: &mut Ui| s.toggle_theme());

    let mut out = row()
        .w_full()
        .min_w(0.0)
        .h(titlebar_height())
        .px(12.0)
        .gap(8.0)
        .items_center()
        .fill(pal.bg_deep)
        .child(
            text("Goofs Factory")
                .font(H3)
                .color(pal.text)
                .shrink()
                .min_w(0.0)
                .truncate(),
        )
        .child(search);
    out = out.child(el().grow(1.0)).child(toggle);
    out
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
        .label("Main navigation");
    for (screen, label, icon) in [
        (Screen::Dashboard, "Dashboard", IconName::Dashboard),
        (Screen::Library, "Library", IconName::Library),
        (Screen::Studio, "Studio", IconName::Studio),
        (Screen::Customize, "Customize", IconName::Customize),
        (Screen::Attention, "Attention", IconName::Attention),
        (Screen::Settings, "Settings", IconName::Settings),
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

fn attention_for(state: &Ui, goof_id: &str, instance_id: Option<&str>) -> usize {
    state
        .snapshot
        .attention
        .iter()
        .filter(|row| {
            row.goof_id.as_deref() == Some(goof_id)
                || (instance_id.is_some() && row.instance_id.as_deref() == instance_id)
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
        .label("Main navigation");
    out = out.child(section(pal, "LIBRARY"));
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Dashboard,
            "Dashboard",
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
            "Library",
            state.screen == Screen::Library,
            None,
            None,
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Library)),
    );
    out = out.child(section(pal, "WORKSPACE"));
    let new_goof_hint = state.shortcut_label(KEY_SHORTCUT_NEW_GOOF);
    let customize_hint = state.shortcut_label(KEY_SHORTCUT_CUSTOMIZE);
    let settings_hint = state.shortcut_label(KEY_SHORTCUT_SETTINGS);
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Plus,
            "+ New goof",
            false,
            Some(new_goof_hint.as_str()),
            None,
        )
        .on_press(|s: &mut Ui| s.new_goof()),
    );
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Customize,
            "Customize AI",
            state.screen == Screen::Customize,
            Some(customize_hint.as_str()),
            None,
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Customize)),
    );
    let attention_count = state.snapshot.attention.len();
    let attention_badge =
        (attention_count > 0).then(|| (attention_count.to_string(), Tone::Warning));
    let attention_label = "Needs attention";
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Attention,
            attention_label,
            state.screen == Screen::Attention,
            None,
            attention_badge
                .as_ref()
                .map(|(label, tone)| (label.as_str(), *tone)),
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Attention)),
    );
    out = out.child(
        nav_row_icon(
            pal,
            IconName::Settings,
            "Settings",
            state.screen == Screen::Settings,
            Some(settings_hint.as_str()),
            None,
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Settings)),
    );

    let mut lists = col().w_full().min_w(0.0).min_h(0.0).gap(2.0);
    let instances = &state.snapshot.instances;
    if !instances.is_empty() {
        lists = lists.child(section(pal, "LIVE"));
        for instance in instances {
            let id = instance.id.clone();
            let goof_id = instance.goof_id.clone();
            let attention = attention_for(state, &instance.goof_id, Some(&instance.id));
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
                &instance.status,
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

    let goofs = &state.snapshot.goofs;
    if !goofs.is_empty() {
        lists = lists.child(section(pal, "GOOFS"));
        for goof in goofs {
            let id = goof.id.clone();
            let running = state
                .snapshot
                .instances
                .iter()
                .any(|instance| instance.goof_id == goof.id && instance.status == "running");
            let trailing = if let Some(error) = goof.generated_error.as_ref() {
                let _ = error;
                Some(("error", Tone::Danger))
            } else if running {
                Some(("running", Tone::Success))
            } else if goof.stale {
                Some(("stale", Tone::Warning))
            } else if attention_for(state, &goof.id, None) > 0 {
                Some(("attention", Tone::Warning))
            } else {
                None
            };
            lists = lists.child(
                nav_row_icon(
                    pal,
                    IconName::Goof,
                    &goof.name,
                    state.focus.goof_id.as_deref() == Some(id.as_str()),
                    None,
                    trailing,
                )
                .on_press(move |s: &mut Ui| s.open_goof(&id)),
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
            "Server",
            integrations.server.connected,
            SettingsPage::Updates,
        ),
        (
            "Language model",
            integrations.llm.key_set || !integrations.llm.account.is_empty(),
            SettingsPage::Models,
        ),
        (
            "Voice",
            integrations.tts.key_set || !integrations.tts.account.is_empty(),
            SettingsPage::Models,
        ),
        ("Local service", true, SettingsPage::Service),
    ]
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
            .child(section(pal, "INTEGRATIONS"));
        for (name, ok, page) in &items {
            let name = *name;
            let ok = *ok;
            let page = *page;
            let accessible = format!("{name} settings");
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
                        text(if ok { "Connected" } else { "Not connected" })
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
    let label = format!("{connected} of {} connected", items.len());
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
        .child(
            text(format!("v{}", state.snapshot.profile.version))
                .font(UI_SMALL)
                .color(pal.text_faint)
                .px(4.0),
        );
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
        let tone = toast_tone(toast.level);
        let id = toast.id;
        let mut header = row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .child(
                text(toast.title.clone())
                    .font(UI_MED)
                    .color(pal.text)
                    .shrink()
                    .min_w(0.0)
                    .wrap(),
            )
            .child(el().grow(1.0));
        if let Some(action) = toast.action.as_ref() {
            let label = action.label.clone();
            let kind = action.kind.clone();
            let accessible = label.clone();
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
                .clickable(pal, "Dismiss")
                .child(
                    text("Dismiss")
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
                    text(toast.detail.clone())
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
        .label(confirm.title.clone())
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
            text(confirm.title.clone())
                .font(H3)
                .color(pal.text)
                .w_full()
                .min_w(0.0)
                .wrap(),
        )
        .child(
            text(confirm.body.clone())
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
                .child(neutral_button(pal, "Cancel").on_press(|s: &mut Ui| s.cancel_confirm()))
                .child(
                    button(pal, &confirm.confirm_label).on_press(|s: &mut Ui| s.accept_confirm()),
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

/// The mono block of a page: the fingerprint, the path and the raw state.
pub fn mono_block(pal: &Pal, body: &str) -> El {
    col()
        .w_full()
        .padding(8.0)
        .radius(ROW_RADIUS)
        .fill(pal.layer2)
        .child(text(body).font(CODE).color(pal.text_muted).wrap())
}

/// The header of a settings card.
pub fn card_header(pal: &Pal, title: &str, tone: Tone) -> El {
    row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(text(title).font(UI_MED).color(pal.text))
        .child(el().grow(1.0))
        .child(badge(pal, tone.label(), tone))
}
