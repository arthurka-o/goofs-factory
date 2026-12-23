use crate::integrations::twitch::scopes_for_binding;
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::model::{GoofRow, InstanceRow, wire_name};
use crate::rune_ui::theme::{Pal, Tone, UI, UI_MED};
use crate::rune_ui::widgets::text;
use crate::rune_ui::widgets::{Clickable, neutral_button, prose, status_dot, titled_card};
use crate::rune_ui::{SettingsPage, Ui};
use rune::{El, ScrollSpec, col, row};

pub(super) fn feed(state: &Ui, pal: &Pal, instance: Option<&InstanceRow>, height: f32) -> El {
    let mut head = row()
        .w_full()
        .gap(6.)
        .items_center()
        .flex_wrap()
        .child(
            text(tr("Chat & activity"))
                .font(crate::rune_ui::theme::H2)
                .color(pal.text),
        )
        .child(rune::el().grow(1.));
    for (label, all) in [(tr("All"), true), (tr("Events only"), false)] {
        let active = state.show_live_chat == all;
        let item = if active {
            crate::rune_ui::widgets::button(pal, label)
        } else {
            neutral_button(pal, label)
        };
        head = head.child(
            item.checked(active)
                .test_id(if all {
                    "live-chat-show"
                } else {
                    "live-chat-hide"
                })
                .on_press(move |s: &mut Ui| s.show_live_chat = all),
        );
    }
    let mut feed = col()
        .key(format!(
            "studio.feed:{}:{}",
            instance.map_or("", |i| &i.id),
            state.show_live_chat
        ))
        .w_full()
        .min_w(0.)
        .h(height)
        .gap(10.)
        .scroll(ScrollSpec::stick_bottom());
    let mut empty = true;
    if let Some(i) = instance {
        for entry in &i.feedback.feed {
            if !state.show_live_chat && entry.outcome.is_empty() {
                continue;
            }
            let line = super::super::rehearsal::line(
                pal,
                &entry.actor,
                &entry.summary,
                &entry.outcome,
                None,
            );
            let item = if let Some(token) = entry.replay {
                let id = i.id.clone();
                let label = message("Replay privately: {} · {}", &[&entry.actor, &entry.summary]);
                let replay = row()
                    .h(28.)
                    .px(7.)
                    .items_center()
                    .radius(6.)
                    .child(text(tr("Replay")).font(UI_MED).color(pal.accent))
                    .hover(pal.hover)
                    .press(pal.pressed)
                    .clickable(pal, label)
                    .on_press(move |s: &mut Ui| {
                        s.dispatch(
                            "replay-input",
                            crate::rune_ui::Command::Replay(id.clone(), token),
                        );
                    });
                row()
                    .key(token.to_string())
                    .w_full()
                    .min_w(0.)
                    .gap(6.)
                    .child(line.shrink())
                    .child(replay)
            } else {
                line
            };
            feed = feed.child(item);
            empty = false;
        }
    }
    if empty {
        feed = feed.child(prose(
            pal,
            if instance.is_none() {
                tr("Activity will appear when you start the goof.")
            } else {
                tr("Waiting for activity…")
            },
        ));
    }
    let mut body = col()
        .min_w(0.)
        .w_full()
        .gap(14.)
        .padding(14.)
        .radius(10.)
        .border(1., pal.border_base)
        .child(head)
        .children(
            instance
                .filter(|i| {
                    i.feedback.feed.iter().any(|e| {
                        e.replay.is_some() && (state.show_live_chat || !e.outcome.is_empty())
                    })
                })
                .map(|_| prose(pal, tr("Replay sends a copy to your private rehearsal."))),
        )
        .child(crate::rune_ui::widgets::divider(pal))
        .child(feed);
    if let Some(i) = instance {
        let details = state.input_text("live.details") == "open";
        body = body.child(
            row().child(
                neutral_button(
                    pal,
                    if details {
                        tr("Hide details")
                    } else {
                        tr("Details")
                    },
                )
                .on_press(move |s: &mut Ui| {
                    s.input_mut("live.details").text = if details {
                        String::new()
                    } else {
                        "open".into()
                    }
                }),
            ),
        );
        if details && let Some(info) = live_activity(pal, i) {
            body = body.child(info);
        }
    }
    body
}
pub(super) fn live_activity(pal: &Pal, instance: &InstanceRow) -> Option<El> {
    let mut out = titled_card(pal, tr("Live activity"), None);
    let mut count = 0;
    if let Some(input) = instance.feedback.input {
        out = out.child(prose(pal, &message("Last input: {input}", &[&input])));
        count += 1;
    }
    if let Some((action, status)) = instance.feedback.action {
        out = out.child(prose(
            pal,
            &message("Last action: {action} · {status}", &[&action, &status]),
        ));
        count += 1;
    }
    for (key, label) in [
        ("commands", tr("Commands received")),
        ("chats", tr("Chat messages seen")),
        ("matched", tr("Trigger matches")),
        ("attempts", tr("Actions attempted")),
        ("ok", tr("Last action succeeded")),
        ("paused", tr("Paused")),
    ] {
        let value = match &instance.state[key] {
            serde_json::Value::Bool(b) => {
                if *b {
                    tr("Yes").to_string()
                } else {
                    tr("No").to_string()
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
    let mut out = titled_card(pal, tr("Readiness"), None);
    if let Some(reason) = &goof.consent_error {
        return out.child(prose(pal, reason)).child(
            row().child(
                neutral_button(pal, tr("Review permissions"))
                    .on_press(|s: &mut Ui| s.goto(crate::rune_ui::Screen::Workbench)),
            ),
        );
    }
    let mut actions = Vec::new();
    let expanded = state.input_text("live.permissions") == "open";
    if !goof.grants.is_empty() {
        out = out.child(
            row().child(
                neutral_button(
                    pal,
                    if expanded {
                        tr("Hide permissions")
                    } else {
                        tr("Permissions")
                    },
                )
                .on_press(move |s: &mut Ui| {
                    s.input_mut("live.permissions").text = if expanded {
                        String::new()
                    } else {
                        "open".into()
                    }
                }),
            ),
        );
    }
    for grant in &goof.grants {
        let action = wire_name(&grant.action);
        if expanded {
            let effect = wire_name(&grant.effect);
            out = out.child(prose(
                pal,
                &message(
                    "{action} on {} ({effect})",
                    &[&action, &grant.resource, &effect],
                ),
            ));
        }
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
            tr("Review the changed files in Workbench before starting."),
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
            out = out.child(status_dot(
                pal,
                tr("Twitch is not connected"),
                Tone::Warning,
            ));
        } else if missing {
            out = out.child(prose(
                pal,
                tr("Reconnect Twitch to grant the requested permissions."),
            ));
        } else {
            out = out.child(status_dot(pal, tr("Twitch connected"), Tone::Success));
        }
        if expanded && twitch.connected && !has("channel:read:subscriptions") {
            out = out.child(prose(
                pal,
                tr("Subscriber tiers are unknown. Reconnect Twitch to enable tier lookup."),
            ));
        }
        if !twitch.connected || missing || expanded {
            out = out.child(settings(
                pal,
                tr("Open Twitch settings"),
                SettingsPage::Twitch,
            ));
        }
    }
    if needs("obs") {
        if services.obs.online {
            out = out.child(status_dot(pal, tr("OBS connected"), Tone::Success));
        } else {
            out = out
                .child(status_dot(pal, tr("OBS is offline"), Tone::Warning))
                .child(settings(pal, tr("Open OBS settings"), SettingsPage::Obs));
        }
        if actions.iter().any(|a| a == "obs.stream.stop") {
            out = out.child(prose(
                pal,
                tr("Stopping the stream requires one-shot arming in Live."),
            ));
        }
    }
    for (name, model, page, label) in [
        (
            "tts",
            &services.tts,
            SettingsPage::Tts,
            tr("Open voice settings"),
        ),
        (
            "llm",
            &services.llm,
            SettingsPage::Models,
            tr("Open AI settings"),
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
        out = out.child(status_dot(
            pal,
            tr("Browser overlay is ready"),
            Tone::Success,
        ));
    }
    if !visual && actions.is_empty() && goof.integrations.is_empty() && goof.example.is_none() {
        out = out.child(prose(pal, tr("No external connections requested.")));
    }
    out
}
