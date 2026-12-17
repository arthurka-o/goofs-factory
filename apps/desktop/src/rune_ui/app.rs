//! The shell of the window: the titlebar, the sidebar, the main panel and the palette.

use rune::{Cx, El, col, el, row, text};

use super::screens::Screen;
use super::shortcuts::{
    KEY_SHORTCUT_CUSTOMIZE, KEY_SHORTCUT_NEW_GOOF, KEY_SHORTCUT_PALETTE, KEY_SHORTCUT_SETTINGS,
};
use super::theme::{
    CODE, H3, HEADER_H, PANEL_INSET, Pal, ROW_RADIUS, SIDEBAR_W, TITLEBAR_H, Tone, UI, UI_MED,
    UI_SMALL,
};
use super::widgets::{badge, divider, empty, keycap, nav_row, neutral_button, section, status_dot};
use super::{Command, Ui};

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
    let pal = Pal::new(state.dark(cx.system_dark()));
    col()
        .w_full()
        .h_full()
        .fill(pal.bg_base)
        .child(titlebar(state, &pal))
        .child(
            row()
                .w_full()
                .h_full()
                .grow(1.0)
                .child(sidebar(state, &pal).w(SIDEBAR_W).h_full())
                .child(main_panel(state, &pal).grow(1.0).h_full()),
        )
}

fn titlebar(state: &Ui, pal: &Pal) -> El {
    let search = row()
        .w(280.0)
        .h(28.0)
        .px(8.0)
        .gap(6.0)
        .items_center()
        .radius(ROW_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_base)
        .child(
            text("\u{2315} Search goofs and commands")
                .font(UI)
                .color(pal.text_muted),
        )
        .child(el().grow(1.0))
        .child(keycap(pal, &state.shortcut_label(KEY_SHORTCUT_PALETTE)))
        .hover(pal.hover)
        .press(pal.pressed)
        .on_press(|s: &mut Ui| s.palette = true);

    let theme_label = if pal.dark { "Light" } else { "Dark" };
    let toggle = neutral_button(pal, theme_label).on_press(|s: &mut Ui| s.toggle_theme());

    row()
        .w_full()
        .h(titlebar_height())
        .px(12.0)
        .gap(8.0)
        .items_center()
        .fill(pal.bg_deep)
        .child(text("Goofs Factory").font(H3).color(pal.text))
        .child(search)
        .child(el().grow(1.0))
        .child(
            text(state.screen.label())
                .font(UI_MED)
                .color(pal.text_muted),
        )
        .child(toggle)
        .child(neutral_button(pal, "Refresh").on_press(|s: &mut Ui| s.send(Command::Refresh)))
}

fn sidebar(state: &Ui, pal: &Pal) -> El {
    let mut out = col()
        .w_full()
        .h_full()
        .gap(2.0)
        .py(8.0)
        .px(8.0)
        .fill(pal.bg_deep);
    out = out.child(text("Goofs Factory").font(H3).color(pal.text).px(4.0));
    out = out.child(section(pal, "LIBRARY"));
    out = out.child(
        nav_row(pal, "Dashboard", state.screen == Screen::Dashboard, None)
            .on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
    );
    out = out.child(
        nav_row(pal, "Library", state.screen == Screen::Library, None)
            .on_press(|s: &mut Ui| s.goto(Screen::Library)),
    );
    out = out.child(section(pal, "WORKSPACE"));
    let new_goof_hint = state.shortcut_label(KEY_SHORTCUT_NEW_GOOF);
    let customize_hint = state.shortcut_label(KEY_SHORTCUT_CUSTOMIZE);
    let settings_hint = state.shortcut_label(KEY_SHORTCUT_SETTINGS);
    out = out.child(
        nav_row(pal, "+ New goof", false, Some(new_goof_hint.as_str())).on_press(|s: &mut Ui| {
            s.goto(Screen::Customize);
            s.send(Command::SessionCreate {
                title: "New goof".to_string(),
            });
        }),
    );
    out = out.child(
        nav_row(
            pal,
            "Customize AI",
            state.screen == Screen::Customize,
            Some(customize_hint.as_str()),
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Customize)),
    );
    out = out.child(
        nav_row(
            pal,
            "Settings",
            state.screen == Screen::Settings,
            Some(settings_hint.as_str()),
        )
        .on_press(|s: &mut Ui| s.goto(Screen::Settings)),
    );

    let goofs = &state.snapshot.goofs;
    if !goofs.is_empty() {
        out = out.child(section(pal, "GOOFS"));
        for goof in goofs.iter().take(8) {
            let id = goof.id.clone();
            out = out.child(
                nav_row(
                    pal,
                    &goof.name,
                    state.focus.goof_id.as_deref() == Some(id.as_str()),
                    None,
                )
                .on_press(move |s: &mut Ui| {
                    s.focus.goof_id = Some(id.clone());
                    s.send(Command::Focus {
                        session_id: s.focus.session_id.clone(),
                        goof_id: Some(id.clone()),
                        instance_id: s.focus.instance_id.clone(),
                    });
                    s.goto(Screen::Studio);
                }),
            );
        }
    }

    out = out.child(el().grow(1.0));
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

fn main_panel(state: &Ui, pal: &Pal) -> El {
    let mut panel = col()
        .w_full()
        .h_full()
        .gap(8.0)
        .padding(PANEL_INSET)
        .radius(10.0)
        .fill(pal.bg_base);
    if state.palette {
        panel = panel.child(palette(state, pal));
    } else {
        panel = panel.child(super::screens::view(state, pal));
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
        .w(320.0)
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
            label: "Go to Settings",
            shortcut: Some(KEY_SHORTCUT_SETTINGS),
            apply: |s: &mut Ui| s.goto(Screen::Settings),
        },
        PaletteCommand {
            label: "New session",
            shortcut: Some(KEY_SHORTCUT_NEW_GOOF),
            apply: |s: &mut Ui| {
                s.goto(Screen::Customize);
                s.send(Command::SessionCreate {
                    title: "New session".to_string(),
                });
            },
        },
        PaletteCommand {
            label: "New goof",
            shortcut: None,
            apply: |s: &mut Ui| {
                s.goto(Screen::Customize);
                s.send(Command::SessionCreate {
                    title: "New goof".to_string(),
                });
            },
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

fn palette(state: &Ui, pal: &Pal) -> El {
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
        .w(680.0)
        .h(600.0)
        .gap(0.0)
        .radius(12.0)
        .fill(pal.bg_base)
        .border(1.0, pal.border_base)
        .child(
            row()
                .w_full()
                .h(43.0)
                .px(6.0)
                .gap(6.0)
                .items_center()
                .child(
                    rune::text_input(&state.palette_query, UI)
                        .single_line()
                        .w_full()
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
    let mut out = row()
        .w_full()
        .h(HEADER_H)
        .gap(8.0)
        .items_center()
        .child(text(title).font(H3).color(pal.text))
        .child(el().grow(1.0));
    if !note.is_empty() {
        out = out.child(text(note).font(UI_SMALL).color(pal.text_muted).truncate());
    }
    for action in actions {
        out = out.child(action);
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
