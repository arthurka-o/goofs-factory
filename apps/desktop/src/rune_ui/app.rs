//! The shell of the window: the titlebar, the sidebar, the main panel and the palette.

use rune::{Cx, El, col, el, row, text};

use super::COMPACT_WIDTH;
use super::screens::Screen;
use super::shortcuts::{
    KEY_SHORTCUT_CUSTOMIZE, KEY_SHORTCUT_NEW_GOOF, KEY_SHORTCUT_PALETTE, KEY_SHORTCUT_SETTINGS,
};
use super::theme::{
    CODE, H3, HEADER_H, PALETTE_H, PALETTE_W, PANEL_INSET, Pal, ROW_RADIUS, TITLEBAR_H, Tone, UI,
    UI_MED, UI_SMALL,
};
use super::widgets::{badge, divider, empty, keycap, nav_row, neutral_button, section, status_dot};
use super::{Command, Layout, Ui};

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
    let layout = Layout::new(cx.window_width());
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
    root
}

fn titlebar(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let search_text = if layout.narrow() {
        "\u{2315} Search"
    } else {
        "\u{2315} Search goofs and commands"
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
        .child(text(search_text).font(UI).color(pal.text_muted).truncate())
        .child(el().grow(1.0))
        .child(keycap(pal, &state.shortcut_label(KEY_SHORTCUT_PALETTE)))
        .hover(pal.hover)
        .press(pal.pressed)
        .on_press(|s: &mut Ui| {
            s.palette = true;
            s.palette_query = Default::default();
        });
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
    if layout.width >= COMPACT_WIDTH {
        out = out.child(
            text(state.screen.label())
                .font(UI_MED)
                .color(pal.text_muted),
        );
    }
    out = out.child(el().grow(1.0)).child(toggle);
    if !layout.narrow() {
        out = out
            .child(neutral_button(pal, "Refresh").on_press(|s: &mut Ui| s.send(Command::Refresh)));
    }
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
        .flex_wrap();
    for (screen, label) in [
        (Screen::Dashboard, "Dashboard"),
        (Screen::Library, "Library"),
        (Screen::Studio, "Studio"),
        (Screen::Customize, "Customize"),
        (Screen::Attention, "Attention"),
        (Screen::Settings, "Settings"),
    ] {
        let selected = state.screen == screen;
        out = out.child(
            row()
                .h(26.0)
                .px(9.0)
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
                .child(
                    text(label)
                        .font(if selected { UI_MED } else { UI })
                        .color(if selected { pal.text } else { pal.text_muted }),
                )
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
        .fill(pal.bg_deep);
    out = out.child(text("Goofs Factory").font(H3).color(pal.text).px(4.0));
    out = out.child(section(pal, "LIBRARY"));
    out = out.child(
        nav_row(
            pal,
            "Dashboard",
            state.screen == Screen::Dashboard,
            None,
            None,
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
    );
    out = out.child(
        nav_row(pal, "Library", state.screen == Screen::Library, None, None)
            .on_press(|s: &mut Ui| s.goto(Screen::Library)),
    );
    out = out.child(section(pal, "WORKSPACE"));
    let new_goof_hint = state.shortcut_label(KEY_SHORTCUT_NEW_GOOF);
    let customize_hint = state.shortcut_label(KEY_SHORTCUT_CUSTOMIZE);
    let settings_hint = state.shortcut_label(KEY_SHORTCUT_SETTINGS);
    out = out.child(
        nav_row(pal, "+ New goof", false, Some(new_goof_hint.as_str()), None)
            .on_press(|s: &mut Ui| s.new_goof()),
    );
    out = out.child(
        nav_row(
            pal,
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
        nav_row(
            pal,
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
        nav_row(
            pal,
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
                item = item.fill(pal.layer2);
            }
            lists = lists.child(
                item.hover(pal.hover)
                    .press(pal.pressed)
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
                nav_row(
                    pal,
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
    let twitch = &state.snapshot.integrations.twitch;
    out = out.child(status_dot(
        pal,
        if twitch.connected {
            "Twitch connected"
        } else {
            "Twitch not connected"
        },
        if twitch.connected {
            Tone::Success
        } else {
            Tone::Muted
        },
    ));
    out = out.child(
        text(format!("v{}", state.snapshot.profile.version))
            .font(UI_SMALL)
            .color(pal.text_faint),
    );
    out
}

fn main_panel(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let mut panel = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .gap(8.0)
        .padding(PANEL_INSET)
        .radius(10.0)
        .fill(pal.bg_base);
    if state.palette {
        panel = panel.child(palette(state, pal, layout).key("palette"));
    } else {
        panel = panel.child(super::screens::view(state, pal, layout).key("screen"));
    }
    if state.toast.is_some() {
        panel = panel.child(toast_card(state, pal));
    }
    panel
}

fn toast_card(state: &Ui, pal: &Pal) -> El {
    let Some(toast) = state.toast.as_ref() else {
        return el();
    };
    let tone = match toast.level {
        super::Level::Info => Tone::Info,
        super::Level::Success => Tone::Success,
        super::Level::Warning => Tone::Warning,
        super::Level::Error => Tone::Danger,
    };
    col()
        .w_full()
        .max_w(320.0)
        .gap(4.0)
        .padding(12.0)
        .radius(8.0)
        .fill(pal.layer1)
        .border(1.0, tone.border(pal))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(text(toast.title.clone()).font(UI_MED).color(pal.text))
                .child(el().grow(1.0))
                .child(
                    text("Dismiss")
                        .font(UI_SMALL)
                        .color(pal.text_accent)
                        .on_press(|s: &mut Ui| s.toast = None),
                ),
        )
        .child(
            text(toast.detail.clone())
                .font(UI_SMALL)
                .color(pal.text_muted)
                .wrap(),
        )
}

/// The commands the palette offers.
struct PaletteCommand {
    label: &'static str,
    shortcut: Option<&'static str>,
    apply: fn(&mut Ui),
}

fn palette_commands() -> Vec<PaletteCommand> {
    vec![
        PaletteCommand {
            label: "Go to Dashboard",
            shortcut: None,
            apply: |s: &mut Ui| s.goto(Screen::Dashboard),
        },
        PaletteCommand {
            label: "Go to Library",
            shortcut: None,
            apply: |s: &mut Ui| s.goto(Screen::Library),
        },
        PaletteCommand {
            label: "Go to Goof Studio",
            shortcut: None,
            apply: |s: &mut Ui| s.goto(Screen::Studio),
        },
        PaletteCommand {
            label: "Go to Customize AI",
            shortcut: Some(KEY_SHORTCUT_CUSTOMIZE),
            apply: |s: &mut Ui| s.goto(Screen::Customize),
        },
        PaletteCommand {
            label: "Go to Needs attention",
            shortcut: None,
            apply: |s: &mut Ui| s.goto(Screen::Attention),
        },
        PaletteCommand {
            label: "Go to Settings",
            shortcut: Some(KEY_SHORTCUT_SETTINGS),
            apply: |s: &mut Ui| s.goto(Screen::Settings),
        },
        PaletteCommand {
            label: "New goof",
            shortcut: Some(KEY_SHORTCUT_NEW_GOOF),
            apply: |s: &mut Ui| s.new_goof(),
        },
        PaletteCommand {
            label: "Reload the panels",
            shortcut: None,
            apply: |s: &mut Ui| s.send(Command::PanelReload),
        },
        PaletteCommand {
            label: "Refresh the window",
            shortcut: None,
            apply: |s: &mut Ui| s.send(Command::Refresh),
        },
        PaletteCommand {
            label: "Toggle the appearance",
            shortcut: None,
            apply: |s: &mut Ui| s.toggle_theme(),
        },
    ]
}

fn palette(state: &Ui, pal: &Pal, _layout: Layout) -> El {
    let query = state.palette_query.text.to_lowercase();
    let mut list = col().w_full().gap(2.0);
    let mut matches = 0usize;
    for command in palette_commands() {
        if !query.is_empty() && !command.label.to_lowercase().contains(&query) {
            continue;
        }
        matches += 1;
        let apply = command.apply;
        let hint = command
            .shortcut
            .map(|key| state.shortcut_label(key))
            .unwrap_or_default();
        list = list.child(
            row()
                .w_full()
                .h(32.0)
                .px(6.0)
                .gap(8.0)
                .items_center()
                .radius(ROW_RADIUS)
                .hover(pal.hover)
                .press(pal.pressed)
                .child(text(command.label).font(UI).color(pal.text))
                .child(el().grow(1.0))
                .child(text(hint).font(UI_SMALL).color(pal.text_faint))
                .on_press(move |s: &mut Ui| apply(s)),
        );
    }
    if matches == 0 {
        list = list.child(empty(pal, "No command matches"));
    }

    col()
        .w_full()
        .max_w(PALETTE_W)
        .h_full()
        .max_h(PALETTE_H)
        .min_w(0.0)
        .gap(0.0)
        .radius(12.0)
        .fill(pal.bg_base)
        .border(1.0, pal.border_base)
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .h(43.0)
                .px(6.0)
                .gap(6.0)
                .items_center()
                .child(
                    rune::text_input(&state.palette_query, UI)
                        .single_line()
                        .w_full()
                        .min_w(0.0)
                        .h(28.0)
                        .px(6.0)
                        .radius(ROW_RADIUS)
                        .fill(pal.layer1)
                        .border(1.0, pal.border_base)
                        .placeholder("Search the commands", pal.text_faint)
                        .on_edit(|s: &mut Ui| &mut s.palette_query),
                ),
        )
        .child(divider(pal))
        .child(
            list.scroll(rune::ScrollSpec::default())
                .shrink()
                .min_h(0.0)
                .grow(1.0),
        )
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
                .truncate(),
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
