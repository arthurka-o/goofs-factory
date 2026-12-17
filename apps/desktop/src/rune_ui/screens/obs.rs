//! Shared OBS connection setup controls for the dashboard and settings cards.

use rune::{El, col, row, text};

use crate::rune_ui::bridge::Command;
use crate::rune_ui::model::ObsRow;
use crate::rune_ui::theme::{Tone, UI, UI_SMALL};
use crate::rune_ui::widgets::{button, neutral_button, status_dot};
use crate::rune_ui::{Pal, Ui};

fn active_outputs(obs: &ObsRow) -> Vec<&'static str> {
    let mut active = Vec::new();
    if obs.streaming {
        active.push("streaming");
    }
    if obs.recording {
        active.push("recording");
    }
    if obs.replay_buffer {
        active.push("replay buffer");
    }
    if obs.virtual_camera {
        active.push("virtual camera");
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
        actions = actions
            .child(button(pal, "Find OBS").on_press(|s: &mut Ui| s.send(Command::ObsDetect)));
        out = out.child(actions);
        out = out.child(
            text("Reads the local OBS WebSocket config.")
                .font(UI_SMALL)
                .color(pal.text_muted)
                .wrap(),
        );
        return out;
    }
    if obs.config_enabled {
        if obs.waiting {
            out = out.child(status_dot(pal, "Opening OBS...", Tone::Warning));
            out = out.child(
                text("The WebSocket server is enabled. Reconnecting when OBS is ready.")
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .wrap(),
            );
            return out;
        }
        out = out.child(status_dot(
            pal,
            "The OBS WebSocket server is enabled, but OBS is not reachable.",
            Tone::Warning,
        ));
        actions = actions
            .child(button(pal, "Open OBS").on_press(|s: &mut Ui| s.send(Command::ObsLaunch)));
        actions = actions.child(
            neutral_button(pal, "Check again").on_press(|s: &mut Ui| s.send(Command::ObsDetect)),
        );
        out = out.child(actions);
        out = out.child(
            text("Open OBS and the app reconnects when it is ready.")
                .font(UI_SMALL)
                .color(pal.text_muted)
                .wrap(),
        );
        return out;
    }
    out = out.child(
        text(if obs.config_found {
            "The OBS WebSocket server is off."
        } else {
            "No OBS WebSocket config was found."
        })
        .font(UI)
        .color(pal.text),
    );
    let active = active_outputs(obs);
    if obs.running {
        if !obs.outputs_known {
            out = out.child(status_dot(
                pal,
                "OBS is running. Could not verify whether it is live or recording.",
                Tone::Warning,
            ));
        } else if !active.is_empty() {
            let message = format!(
                "OBS is {} right now. Enable the WebSocket server in OBS without restarting.",
                active.join(", ")
            );
            out = out.child(status_dot(pal, &message, Tone::Warning));
        } else {
            out = out.child(
                text("OBS is running. Restart it to apply the setting, or enable the server in OBS without restarting.")
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .wrap(),
            );
            actions = actions.child(
                button(pal, "Restart OBS").on_press(|s: &mut Ui| s.send(Command::ObsRestart)),
            );
        }
    } else {
        out = out.child(
            text("OBS isn't running. Enable the server and open OBS.")
                .font(UI_SMALL)
                .color(pal.text_muted)
                .wrap(),
        );
        actions = actions.child(
            button(pal, "Enable WebSocket & Open OBS")
                .on_press(|s: &mut Ui| s.send(Command::ObsEnable)),
        );
    }
    out = out.child(
        text("Manual option: Tools > WebSocket Server Settings, check Enable WebSocket server, then click OK.")
            .font(UI_SMALL)
            .color(pal.text_muted)
            .wrap(),
    );
    actions = actions.child(
        neutral_button(pal, "Check again").on_press(|s: &mut Ui| s.send(Command::ObsDetect)),
    );
    out = out.child(actions);
    out
}
