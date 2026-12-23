//! Shared OBS connection setup controls for the dashboard and settings cards.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, col, row};

use crate::rune_ui::bridge::Command;
use crate::rune_ui::model::ObsRow;
use crate::rune_ui::theme::{Tone, UI, UI_SMALL};
use crate::rune_ui::widgets::{button_state, neutral_button_state, status_dot};
use crate::rune_ui::{Pal, Ui};

fn active_outputs(obs: &ObsRow) -> Vec<&'static str> {
    let mut active = Vec::new();
    if obs.streaming {
        active.push(tr("streaming"));
    }
    if obs.recording {
        active.push(tr("recording"));
    }
    if obs.replay_buffer {
        active.push(tr("replay buffer"));
    }
    if obs.virtual_camera {
        active.push(tr("virtual camera"));
    }
    active
}

pub(super) fn setup(state: &Ui, pal: &Pal) -> El {
    let obs = &state.snapshot.integrations.obs;
    let mut out = col().w_full().gap(6.0);
    if obs.online {
        return out;
    }
    let mut actions = row().w_full().gap(8.0).items_center().flex_wrap();
    if !obs.detected {
        actions = actions.child(
            button_state(pal, tr("Find OBS"), state.is_pending("obs-detect")).on_press(
                |s: &mut Ui| {
                    s.dispatch("obs-detect", Command::ObsDetect);
                },
            ),
        );
        out = out.child(actions);
        out = out.child(
            text(tr("Reads the local OBS WebSocket config."))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .wrap(),
        );
        return out;
    }
    if obs.config_enabled {
        if obs.waiting {
            out = out.child(status_dot(pal, tr("Opening OBS..."), Tone::Warning));
            out = out.child(
                text(tr(
                    "The WebSocket server is enabled. Reconnecting when OBS is ready.",
                ))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .wrap(),
            );
            return out;
        }
        out = out.child(status_dot(
            pal,
            tr("The OBS WebSocket server is enabled, but OBS is not reachable."),
            Tone::Warning,
        ));
        actions = actions.child(
            button_state(pal, tr("Open OBS"), state.is_pending("obs-launch")).on_press(
                |s: &mut Ui| {
                    s.dispatch("obs-launch", Command::ObsLaunch);
                },
            ),
        );
        actions = actions.child(
            neutral_button_state(pal, tr("Check again"), state.is_pending("obs-detect")).on_press(
                |s: &mut Ui| {
                    s.dispatch("obs-detect", Command::ObsDetect);
                },
            ),
        );
        out = out.child(actions);
        out = out.child(
            text(tr("Open OBS and the app reconnects when it is ready."))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .wrap(),
        );
        return out;
    }
    out = out.child(
        text(if obs.config_found {
            tr("The OBS WebSocket server is off.")
        } else {
            tr("No OBS WebSocket config was found.")
        })
        .font(UI)
        .color(pal.text),
    );
    let active = active_outputs(obs);
    if obs.running {
        if !obs.outputs_known {
            out = out.child(status_dot(
                pal,
                tr("OBS is running. Could not verify whether it is live or recording."),
                Tone::Warning,
            ));
        } else if !active.is_empty() {
            let message = message(
                "OBS is {} right now. Enable the WebSocket server in OBS without restarting.",
                &[&active.join(", ")],
            );
            out = out.child(status_dot(pal, &message, Tone::Warning));
        } else {
            out = out.child(
                text(tr("OBS is running. Restart it to apply the setting, or enable the server in OBS without restarting."))
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .wrap(),
            );
            actions = actions.child(
                button_state(pal, tr("Restart OBS"), state.is_pending("obs-restart")).on_press(
                    |s: &mut Ui| {
                        s.dispatch("obs-restart", Command::ObsRestart);
                    },
                ),
            );
        }
    } else {
        out = out.child(
            text(tr("OBS isn't running. Enable the server and open OBS."))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .wrap(),
        );
        actions = actions.child(
            button_state(
                pal,
                tr("Enable WebSocket & Open OBS"),
                state.is_pending("obs-enable"),
            )
            .on_press(|s: &mut Ui| {
                s.dispatch("obs-enable", Command::ObsEnable);
            }),
        );
    }
    out = out.child(
        text(tr("Manual option: Tools > WebSocket Server Settings, check Enable WebSocket server, then click OK."))
            .font(UI_SMALL)
            .color(pal.text_muted)
            .wrap(),
    );
    actions = actions.child(
        neutral_button_state(pal, tr("Check again"), state.is_pending("obs-detect")).on_press(
            |s: &mut Ui| {
                s.dispatch("obs-detect", Command::ObsDetect);
            },
        ),
    );
    out = out.child(actions);
    out
}
