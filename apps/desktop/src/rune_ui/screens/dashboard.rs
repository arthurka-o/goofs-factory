//! The dashboard: the state of the workspace, the integrations and the recent sessions.

use rune::{El, col, el, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::screens::Screen;
use crate::rune_ui::theme::{Pal, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    badge, divider, empty, key_value, list_row, neutral_button, stat, status_dot, titled_card,
};
use crate::rune_ui::{Command, Layout, Ui};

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
            neutral_button(pal, "New session").on_press(|s: &mut Ui| {
                s.goto(Screen::Customize);
                s.send(Command::SessionCreate {
                    title: "New session".to_string(),
                });
            }),
            neutral_button(pal, "Refresh").on_press(|s: &mut Ui| s.send(Command::Refresh)),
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

    let obs_card = obs_card(state, pal);
    let twitch_card = twitch_card(state, pal);
    let instances_card = instances_card(state, pal);
    let sessions_card = sessions_card(state, pal);
    let workspace_card = workspace_card(state, pal);

    col()
        .w_full()
        .h_full()
        .gap(8.0)
        .child(header)
        .child(tiles)
        .child(
            col()
                .w_full()
                .gap(8.0)
                .child(obs_card)
                .child(twitch_card)
                .child(divider(pal))
                .child(instances_card)
                .child(divider(pal))
                .child(sessions_card)
                .child(divider(pal))
                .child(workspace_card)
                .scroll(rune::ScrollSpec::default())
                .shrink()
                .min_h(0.0)
                .grow(1.0),
        )
}

fn obs_card(state: &Ui, pal: &Pal) -> El {
    let obs = &state.snapshot.integrations.obs;
    let mut out = titled_card(pal, "OBS", Some("The websocket of the local studio"));
    out = out.child(row().w_full().gap(8.0).items_center().child(status_dot(
        pal,
        if obs.online {
            "online"
        } else if obs.waiting {
            "opening OBS"
        } else {
            "offline"
        },
        if obs.online {
            Tone::Success
        } else if obs.waiting {
            Tone::Warning
        } else {
            Tone::Muted
        },
    )));
    out = out.child(key_value(pal, "Address", &obs.url));
    out = out.child(key_value(pal, "Write mode", &obs.write_mode));
    out = out.child(key_value(
        pal,
        "Password",
        if obs.password_set {
            "stored"
        } else {
            "not set"
        },
    ));
    out = out.child(key_value(
        pal,
        "Scene",
        obs.current_scene.as_deref().unwrap_or("—"),
    ));
    out = out.child(key_value(
        pal,
        "Streaming",
        if obs.streaming { "yes" } else { "no" },
    ));
    out = out.child(key_value(
        pal,
        "Recording",
        if obs.recording { "yes" } else { "no" },
    ));
    if !obs.pending.is_empty() {
        out = out.child(status_dot(
            pal,
            &format!("{} writes wait for confirmation", obs.pending.len()),
            Tone::Warning,
        ));
    }
    if obs.pending_reverts > 0 {
        out = out.child(status_dot(
            pal,
            &format!("{} writes wait for a revert", obs.pending_reverts),
            Tone::Warning,
        ));
    }
    if let Some(error) = obs.error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    if obs.online {
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .flex_wrap()
                .child(neutral_button(pal, "Reconnect").on_press(|s: &mut Ui| {
                    let url = s.snapshot.integrations.obs.url.clone();
                    let mode = s.snapshot.integrations.obs.write_mode.clone();
                    s.send(Command::ObsConnect {
                        url,
                        password: None,
                        write_mode: mode,
                    });
                }))
                .child(
                    neutral_button(pal, "Probe").on_press(|s: &mut Ui| s.send(Command::ObsRefresh)),
                ),
        );
    } else {
        out = out.child(super::obs::setup(state, pal));
    }
    out = out.child(row().w_full().min_w(0.0).gap(8.0).flex_wrap().child(
        neutral_button(pal, "Reset OBS state").on_press(|s: &mut Ui| s.send(Command::ObsReset)),
    ));
    out
}

fn twitch_card(state: &Ui, pal: &Pal) -> El {
    let twitch = &state.snapshot.integrations.twitch;
    let mut out = titled_card(
        pal,
        "Twitch",
        Some("The chat and the events of the channel"),
    );
    out = out.child(key_value(pal, "Identity", &twitch.identity));
    out = out.child(key_value(
        pal,
        "Status",
        if twitch.connected {
            "connected"
        } else {
            "not connected"
        },
    ));
    let scopes = if twitch.scopes.is_empty() {
        "—".to_string()
    } else {
        twitch.scopes.join(", ")
    };
    out = out.child(key_value(pal, "Scopes", &scopes));
    if let Some(code) = twitch.user_code.as_ref() {
        out = out.child(key_value(pal, "Device code", code));
    }
    if let Some(uri) = twitch.verification_uri.as_ref() {
        out = out.child(key_value(pal, "Confirm at", uri));
    }
    if let Some(error) = twitch.error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .flex_wrap()
            .child(neutral_button(pal, "Connect").on_press(|s: &mut Ui| {
                let identity = s.snapshot.integrations.twitch.identity.clone();
                s.send(Command::TwitchConnect { identity });
            }))
            .child(neutral_button(pal, "Check").on_press(|s: &mut Ui| s.send(Command::TwitchPoll)))
            .child(
                neutral_button(pal, "Disconnect")
                    .on_press(|s: &mut Ui| s.send(Command::TwitchDisconnect)),
            ),
    );
    out
}

fn instances_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(pal, "Instances", None);
    if state.snapshot.instances.is_empty() {
        out = out.child(empty(pal, "No instance runs in the workspace"));
        return out;
    }
    for instance in &state.snapshot.instances {
        let id = instance.id.clone();
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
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
                    text(instance.overlay_url.clone())
                        .font(UI_SMALL)
                        .color(pal.text_faint)
                        .shrink()
                        .min_w(0.0)
                        .truncate(),
                )
                .on_press(move |s: &mut Ui| {
                    s.focus.instance_id = Some(id.clone());
                    s.send(Command::Focus {
                        session_id: s.focus.session_id.clone(),
                        goof_id: s.focus.goof_id.clone(),
                        instance_id: Some(id.clone()),
                    });
                }),
        );
    }
    out
}

fn sessions_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(pal, "Recent sessions", None);
    if state.snapshot.sessions.is_empty() {
        out = out.child(empty(pal, "No session yet"));
        return out;
    }
    for session in state.snapshot.sessions.iter().take(8) {
        let id = session.id.clone();
        out = out.child(
            list_row(
                pal,
                &session.title,
                Some(&session.kind),
                Some(&session.status),
            )
            .on_press(move |s: &mut Ui| {
                s.focus.session_id = Some(id.clone());
                s.send(Command::Focus {
                    session_id: Some(id.clone()),
                    goof_id: s.focus.goof_id.clone(),
                    instance_id: s.focus.instance_id.clone(),
                });
                s.goto(Screen::Customize);
            }),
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
            .child(text("Appearance").font(UI).color(pal.text))
            .child(el().grow(1.0))
            .child(
                row()
                    .gap(4.0)
                    .flex_wrap()
                    .child(appearance_button(state, pal, "dark"))
                    .child(appearance_button(state, pal, "light"))
                    .child(appearance_button(state, pal, "system")),
            ),
    );
    out
}

fn appearance_button(state: &Ui, pal: &Pal, value: &str) -> El {
    let selected = state.snapshot.profile.theme == value;
    let label = match value {
        "dark" => "Dark",
        "light" => "Light",
        _ => "System",
    };
    let value = value.to_string();
    let chip = row()
        .h(24.0)
        .px(9.0)
        .items_center()
        .radius(6.0)
        .fill(if selected {
            pal.accent
        } else {
            pal.button_neutral
        })
        .border(1.0, pal.border_base)
        .hover(pal.hover)
        .press(pal.pressed)
        .child(text(label).font(UI_SMALL).color(if selected {
            pal.text_contrast
        } else {
            pal.text
        }));
    chip.on_press(move |s: &mut Ui| s.set_theme(&value))
}
