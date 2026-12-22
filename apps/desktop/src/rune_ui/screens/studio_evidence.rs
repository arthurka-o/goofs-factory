use crate::integrations::twitch::scopes_for_binding;
use crate::rune_ui::model::{GoofRow, InstanceRow, wire_name};
use crate::rune_ui::theme::{Pal, Tone, UI, UI_MED};
use crate::rune_ui::widgets::{neutral_button, prose, status_dot, titled_card};
use crate::rune_ui::{SettingsPage, Ui};
use rune::{El, ScrollSpec, col, row, text};

pub(super) fn live_chat(state: &Ui, pal: &Pal) -> El {
    let out = titled_card(pal, "Live chat", None).child(
        row().child(
            neutral_button(pal, "Hide chat")
                .test_id("live-chat-hide")
                .on_press(|s: &mut Ui| s.show_live_chat = false),
        ),
    );
    if !state.snapshot.integrations.twitch.connected {
        return out.child(prose(pal, "Twitch is not connected"));
    }
    if state.snapshot.live_chat.is_empty() {
        return out.child(prose(pal, "Waiting for Twitch messages."));
    }
    let mut feed = col()
        .key("studio.live.chat")
        .w_full()
        .min_w(0.)
        .h(180.)
        .gap(6.)
        .scroll(ScrollSpec::stick_bottom());
    for line in &state.snapshot.live_chat {
        feed = feed.child(
            row()
                .w_full()
                .min_w(0.)
                .gap(6.)
                .flex_wrap()
                .child(
                    text(format!("{}:", line.author))
                        .font(UI_MED)
                        .color(super::super::rehearsal::viewer_color(pal, &line.author))
                        .truncate(),
                )
                .child(
                    text(&line.body)
                        .font(UI)
                        .color(pal.text)
                        .min_w(0.)
                        .shrink()
                        .wrap(),
                ),
        );
    }
    out.child(feed)
}

pub(super) fn live_activity(pal: &Pal, instance: &InstanceRow) -> Option<El> {
    let mut out = titled_card(pal, "Live activity", None);
    let mut count = 0;
    if let Some(input) = instance.feedback.input {
        out = out.child(prose(pal, &format!("Last input: {input}")));
        count += 1;
    }
    if let Some((action, status)) = instance.feedback.action {
        out = out.child(prose(pal, &format!("Last action: {action} · {status}")));
        count += 1;
    }
    for (key, label) in [
        ("commands", "Commands received"),
        ("chats", "Chat messages seen"),
        ("matched", "Trigger matches"),
        ("attempts", "Actions attempted"),
        ("ok", "Last action succeeded"),
        ("paused", "Paused"),
    ] {
        let value = match &instance.state[key] {
            serde_json::Value::Bool(b) => {
                if *b {
                    "Yes".to_string()
                } else {
                    "No".to_string()
                }
            }
            serde_json::Value::Number(n) => n.to_string(),
            _ => continue,
        };
        out = out.child(
            row()
                .w_full()
                .min_w(0.)
                .gap(10.)
                .flex_wrap()
                .child(text(label).font(UI_MED).color(pal.text))
                .child(
                    text(value)
                        .font(UI)
                        .color(pal.text_muted)
                        .min_w(0.)
                        .shrink()
                        .wrap(),
                ),
        );
        count += 1;
        if count == 5 {
            break;
        }
    }
    (count > 0).then_some(out)
}

fn settings(pal: &Pal, label: &str, page: SettingsPage) -> El {
    row().child(neutral_button(pal, label).on_press(move |s: &mut Ui| s.goto_settings(page)))
}

pub(super) fn readiness(state: &Ui, pal: &Pal, goof: &GoofRow, visual: bool) -> El {
    let services = &state.snapshot.integrations;
    let mut out = titled_card(pal, "Readiness", None);
    if let Some(reason) = &goof.consent_error {
        return out.child(prose(pal, reason)).child(
            row().child(
                neutral_button(pal, "Review permissions")
                    .on_press(|s: &mut Ui| s.goto(crate::rune_ui::Screen::Workbench)),
            ),
        );
    }
    let mut actions = Vec::new();
    for grant in &goof.grants {
        let action = wire_name(&grant.action);
        let effect = wire_name(&grant.effect);
        out = out.child(prose(
            pal,
            &format!("{action} on {} ({effect})", grant.resource),
        ));
        if grant.effect != goofs_protocol::Effect::Deny {
            actions.push(action);
        }
    }
    let needs = |name: &str| {
        goof.integrations.iter().any(|i| i == name)
            || actions
                .iter()
                .any(|s| s.split_once('.').is_some_and(|(prefix, _)| prefix == name))
    };
    if goof.stale || goof.generated_error.is_some() {
        out = out.child(prose(
            pal,
            "Review the changed files in Workbench before starting.",
        ));
    }
    if needs("twitch") || needs("chat") || goof.example.is_some() {
        let twitch = &services.twitch;
        let has = |scope: &str| twitch.scopes.iter().any(|s| s == scope);
        let missing = actions
            .iter()
            .flat_map(|a| scopes_for_binding(a))
            .any(|scope| !has(scope));
        if !twitch.connected {
            out = out.child(status_dot(pal, "Twitch is not connected", Tone::Warning));
        } else if missing {
            out = out.child(prose(
                pal,
                "Reconnect Twitch to grant the requested permissions.",
            ));
        } else {
            out = out.child(status_dot(pal, "Twitch connected", Tone::Success));
        }
        if twitch.connected && !has("channel:read:subscriptions") {
            out = out.child(prose(
                pal,
                "Subscriber tiers are unknown. Reconnect Twitch to enable tier lookup.",
            ));
        }
        out = out.child(settings(pal, "Open Twitch settings", SettingsPage::Twitch));
    }
    if needs("obs") {
        if services.obs.online {
            out = out.child(status_dot(pal, "OBS connected", Tone::Success));
        } else {
            out = out
                .child(status_dot(pal, "OBS is offline", Tone::Warning))
                .child(settings(pal, "Open OBS settings", SettingsPage::Obs));
        }
        if actions.iter().any(|a| a == "obs.stream.stop") {
            out = out.child(prose(
                pal,
                "Stopping the stream requires one-shot arming in Live.",
            ));
        }
    }
    for (name, model, page, label) in [
        (
            "tts",
            &services.tts,
            SettingsPage::Tts,
            "Open voice settings",
        ),
        (
            "llm",
            &services.llm,
            SettingsPage::Models,
            "Open AI settings",
        ),
    ] {
        if !needs(name) {
            continue;
        }
        let configured = match model.mode.as_str() {
            "byok" => model.key_set,
            "local" => services.tts_local.engine_ready && services.tts_local.active_model.is_some(),
            _ => services.server.connected,
        };
        if !configured {
            out = out.child(settings(pal, label, page));
        }
    }
    if visual
        && state
            .focused_instance(&goof.id)
            .is_some_and(|i| i.status == "running" && !i.overlay_url.is_empty())
    {
        out = out.child(status_dot(pal, "Browser overlay is ready", Tone::Success));
    }
    if !visual && actions.is_empty() && goof.integrations.is_empty() && goof.example.is_none() {
        out = out.child(prose(pal, "No external connections requested."));
    }
    out
}
