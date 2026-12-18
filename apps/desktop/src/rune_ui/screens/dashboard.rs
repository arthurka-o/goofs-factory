//! The dashboard: the state of the workspace, the integrations and the recent sessions.

use rune::{El, col, el, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::screens::Screen;
use crate::rune_ui::theme::{Pal, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, IconName, badge, card, divider, empty, icon, key_value, list_row, neutral_button,
    neutral_button_state, stat, status_dot, titled_card,
};
use crate::rune_ui::{Command, Layout, SettingsPage, Ui};

/// The tone of a session or an instance status.
fn status_tone(status: &str) -> Tone {
    match status {
        "running" | "live" | "ready" => Tone::Success,
        "failed" | "error" => Tone::Danger,
        "pending" | "starting" => Tone::Warning,
        _ => Tone::Muted,
    }
}

/// The dashboard of the workspace.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let snapshot = &state.snapshot;
    let integrations = &snapshot.integrations;
    let live = snapshot
        .instances
        .iter()
        .filter(|instance| instance.status == "running")
        .count();

    let header = page_header(
        pal,
        "Dashboard",
        &format!("{} · {}", snapshot.profile.url, snapshot.profile.workspace),
        vec![
            neutral_button_state(pal, "New goof", state.is_pending("session-create"))
                .on_press(|s: &mut Ui| s.new_goof()),
            neutral_button_state(pal, "Refresh", state.is_pending("refresh")).on_press(
                |s: &mut Ui| {
                    s.dispatch("refresh", Command::Refresh);
                },
            ),
        ],
    );

    let goofs_tile = stat(
        pal,
        "Goofs",
        &snapshot.goofs.len().to_string(),
        Tone::Default,
    );
    let instances_tile = stat(
        pal,
        "Instances",
        &format!("{live}/{}", snapshot.instances.len()),
        if live > 0 { Tone::Success } else { Tone::Muted },
    );
    let twitch_tile = stat(
        pal,
        "Twitch",
        if integrations.twitch.connected {
            "Connected"
        } else {
            "Offline"
        },
        if integrations.twitch.connected {
            Tone::Success
        } else {
            Tone::Muted
        },
    );
    let obs_tile = stat(
        pal,
        "OBS",
        if integrations.obs.online {
            "Online"
        } else {
            "Offline"
        },
        if integrations.obs.online {
            Tone::Success
        } else {
            Tone::Muted
        },
    );
    let tiles = if layout.width < 900.0 {
        col()
            .w_full()
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .child(goofs_tile)
                    .child(instances_tile),
            )
            .child(row().w_full().gap(8.0).child(twitch_tile).child(obs_tile))
    } else {
        row()
            .w_full()
            .gap(8.0)
            .child(goofs_tile)
            .child(instances_tile)
            .child(twitch_tile)
            .child(obs_tile)
    };

    let mut body = col().w_full().gap(8.0).child(integrations_card(state, pal));
    if let Some(attention) = attention_strip(state, pal) {
        body = body.child(attention);
    }
    body = body
        .child(divider(pal))
        .child(instances_card(state, pal))
        .child(divider(pal))
        .child(sessions_card(state, pal))
        .child(divider(pal))
        .child(workspace_card(state, pal));

    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(8.0)
        .child(header)
        .child(tiles)
        .child(
            body.scroll(rune::ScrollSpec::default())
                .shrink()
                .min_h(0.0)
                .grow(1.0),
        )
}

fn integrations_card(state: &Ui, pal: &Pal) -> El {
    let integrations = &state.snapshot.integrations;
    let obs = &integrations.obs;
    let twitch = &integrations.twitch;
    let mut out = titled_card(
        pal,
        "Integrations",
        Some("One canonical card per integration lives in Settings"),
    );
    let mut obs_row = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(
            status_dot(
                pal,
                if obs.online {
                    "OBS online"
                } else if obs.waiting {
                    "OBS opening"
                } else {
                    "OBS offline"
                },
                if obs.online {
                    Tone::Success
                } else if obs.waiting {
                    Tone::Warning
                } else {
                    Tone::Muted
                },
            )
            .shrink()
            .min_w(0.0),
        );
    if !obs.pending.is_empty() {
        obs_row = obs_row.child(badge(
            pal,
            &format!("{} pending", obs.pending.len()),
            Tone::Warning,
        ));
    }
    if obs.pending_reverts > 0 {
        obs_row = obs_row.child(badge(
            pal,
            &format!("{} revert", obs.pending_reverts),
            Tone::Warning,
        ));
    }
    if let Some(error) = obs.error.as_ref() {
        obs_row = obs_row.child(
            text(error.clone())
                .font(UI_SMALL)
                .color(pal.danger_fg)
                .shrink()
                .min_w(0.0)
                .truncate(),
        );
    }
    obs_row = obs_row
        .child(el().grow(1.0))
        .child(neutral_button(pal, "Review").on_press(|s: &mut Ui| s.goto(Screen::Attention)))
        .child(
            neutral_button(pal, "Manage OBS")
                .on_press(|s: &mut Ui| s.goto_settings(SettingsPage::Obs)),
        );
    out = out.child(obs_row);

    let scopes = if twitch.scopes.is_empty() {
        "—".to_string()
    } else {
        twitch.scopes.join(", ")
    };
    let mut twitch_row = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(
            status_dot(
                pal,
                if twitch.connected {
                    "Twitch connected"
                } else {
                    "Twitch offline"
                },
                if twitch.connected {
                    Tone::Success
                } else {
                    Tone::Muted
                },
            )
            .shrink()
            .min_w(0.0),
        )
        .child(
            text(if twitch.identity.is_empty() {
                scopes
            } else {
                format!("{} · {}", twitch.identity, scopes)
            })
            .font(UI_SMALL)
            .color(pal.text_muted)
            .shrink()
            .min_w(0.0)
            .truncate(),
        );
    if let Some(code) = twitch.user_code.as_ref() {
        twitch_row = twitch_row.child(badge(pal, "device code", Tone::Info));
        let _ = code;
    }
    if let Some(error) = twitch.error.as_ref() {
        twitch_row = twitch_row.child(
            text(error.clone())
                .font(UI_SMALL)
                .color(pal.danger_fg)
                .shrink()
                .min_w(0.0)
                .truncate(),
        );
    }
    twitch_row = twitch_row.child(el().grow(1.0)).child(
        neutral_button(pal, "Manage Twitch")
            .on_press(|s: &mut Ui| s.goto_settings(SettingsPage::Twitch)),
    );
    out = out.child(twitch_row);
    out
}

fn attention_strip(state: &Ui, pal: &Pal) -> Option<El> {
    let rows = &state.snapshot.attention;
    if rows.is_empty() {
        return None;
    }
    let mut out = card(pal);
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(icon(pal, IconName::Warning, Tone::Warning))
            .child(
                text(format!("Needs attention · {}", rows.len()))
                    .font(UI_MED)
                    .color(pal.text),
            )
            .child(el().grow(1.0))
            .child(
                neutral_button(pal, "Open attention")
                    .on_press(|s: &mut Ui| s.goto(Screen::Attention)),
            ),
    );
    for row_item in rows.iter().take(3) {
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .child(badge(pal, &row_item.kind, Tone::Warning))
                .child(
                    text(row_item.title.clone())
                        .font(UI)
                        .color(pal.text)
                        .shrink()
                        .min_w(0.0)
                        .truncate(),
                ),
        );
    }
    Some(out)
}

fn instances_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(pal, "Instances", None);
    if state.snapshot.instances.is_empty() {
        out = out.child(empty(pal, "No instance runs in the workspace"));
        out = out.child(row().w_full().child(
            neutral_button(pal, "Open the library").on_press(|s: &mut Ui| s.goto(Screen::Library)),
        ));
        return out;
    }
    for instance in &state.snapshot.instances {
        let running = instance.status == "running";
        let row_label = instance.name.clone();
        let row_id = instance.id.clone();
        let row_goof = instance.goof_id.clone();
        let open_id = instance.id.clone();
        let open_goof = instance.goof_id.clone();
        let toggle_id = instance.id.clone();
        let start_goof = instance.goof_id.clone();
        let overlay_id = instance.id.clone();
        let overlay_key = format!("overlay:{}", instance.id);
        let stop_key = format!("stop:{}", instance.id);
        let start_key = format!("start:{}", instance.goof_id);
        let mut row_out = row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(
                text(instance.name.clone())
                    .font(UI_MED)
                    .color(pal.text)
                    .shrink()
                    .min_w(0.0)
                    .truncate(),
            )
            .child(badge(pal, &instance.status, status_tone(&instance.status)))
            .child(el().grow(1.0))
            .child(
                neutral_button(pal, "Open")
                    .on_press(move |s: &mut Ui| s.open_instance(&open_id, &open_goof)),
            )
            .child(
                neutral_button_state(pal, "Open overlay", state.is_pending(&overlay_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("overlay:{}", overlay_id),
                            Command::OpenOverlay {
                                instance_id: overlay_id.clone(),
                            },
                        );
                    },
                ),
            );
        if running {
            row_out = row_out.child(
                neutral_button_state(pal, "Stop", state.is_pending(&stop_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("stop:{}", toggle_id),
                            Command::InstanceStop {
                                instance_id: toggle_id.clone(),
                            },
                        );
                    },
                ),
            );
        } else {
            row_out = row_out.child(
                neutral_button_state(pal, "Start", state.is_pending(&start_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("start:{}", start_goof),
                            Command::InstanceStart {
                                goof_id: start_goof.clone(),
                            },
                        );
                    },
                ),
            );
        }
        row_out = row_out
            .clickable(pal, row_label)
            .on_press(move |s: &mut Ui| s.open_instance(&row_id, &row_goof));
        out = out.child(row_out);
    }
    out
}

fn sessions_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(pal, "Recent sessions", None);
    if state.snapshot.sessions.is_empty() {
        out = out.child(empty(pal, "No session yet"));
        out = out.child(
            row()
                .w_full()
                .child(neutral_button(pal, "New goof").on_press(|s: &mut Ui| s.new_goof())),
        );
        return out;
    }
    for session in state.snapshot.sessions.iter().take(8) {
        let id = session.id.clone();
        let title = session.title.clone();
        out = out.child(
            list_row(
                pal,
                &session.title,
                Some(&session.kind),
                Some(&session.status),
            )
            .clickable(pal, title)
            .on_press(move |s: &mut Ui| s.open_session(&id)),
        );
    }
    out
}

fn workspace_card(state: &Ui, pal: &Pal) -> El {
    let profile = &state.snapshot.profile;
    let mut out = titled_card(pal, "Workspace", None);
    out = out.child(key_value(pal, "Profile", &profile.root));
    out = out.child(key_value(pal, "Workspace", &profile.workspace));
    out = out.child(key_value(pal, "Server", &profile.url));
    out = out.child(key_value(
        pal,
        "Mode",
        if profile.test_mode {
            "test"
        } else if profile.live {
            "live"
        } else {
            "offline"
        },
    ));
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(
                neutral_button(pal, "Manage appearance")
                    .on_press(|s: &mut Ui| s.goto_settings(SettingsPage::Appearance)),
            )
            .child(
                neutral_button(pal, "Open settings")
                    .on_press(|s: &mut Ui| s.goto_settings(SettingsPage::General)),
            ),
    );
    out
}
