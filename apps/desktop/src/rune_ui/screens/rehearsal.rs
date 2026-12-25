//! Studio rehearsal only sends commands to the disposable runner.

use crate::creation::jobs::JobStage;
use crate::instances::rehearsal::{Action, CROWD, Role, Subscription, View, viewer_name};
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use crate::rune_ui::{
    Command, PanelTarget, Ui, Workspace,
    model::GoofRow,
    theme::{H2, Pal, ROW_H, Tone, UI, UI_MED, UI_SMALL},
    widgets::{
        Clickable, badge, button, divider, field_at_height, neutral_button, prose, titled_card,
    },
};
use rune::{El, ScrollSpec, col, el, row};
use serde_json::{Value, json};

fn actions() -> El {
    row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
}

fn send(pal: &Pal, id: &str, label: &str, action: Action) -> El {
    let id = id.to_owned();
    neutral_button(pal, label)
        .on_press(move |s: &mut Ui| s.send(Command::Rehearse(id.clone(), action.clone())))
}

fn configured_command(defs: &Value, values: &Value) -> Option<(String, String)> {
    let mut found = false;
    let mut lines = Vec::new();
    let mut sample = String::new();
    for def in defs["controls"].as_array()? {
        if def["group"] == "ready.argument" {
            let action = def["actionLabel"].as_str()?;
            let binding = def["bindingId"].as_str()?;
            let line = if let Some(reward) = def["reward"].as_str() {
                let reward = values[format!("{binding}_reward_title")]
                    .as_str()
                    .unwrap_or(reward);
                message("Redeem {reward} → {action}", &[&reward, &action])
            } else if let Some(command) = def["command"].as_str()
                && values[format!("{binding}_enabled")].is_null()
            {
                if sample.is_empty() {
                    sample = command.into();
                }
                message("Type {command} in chat → {action}", &[&command, &action])
            } else {
                continue;
            };
            if !lines.contains(&line) {
                lines.push(line);
            }
            continue;
        }
        if def["group"] != "ready.trigger" {
            continue;
        }
        found = true;
        let binding = def["bindingId"].as_str()?;
        if def["reward"].is_string() || values[format!("{binding}_enabled")] != true {
            continue;
        }
        let action = def["actionLabel"].as_str()?;
        if def["kind"] == "text" {
            let command = values[def["id"].as_str()?].as_str()?;
            let audience = values[format!("{binding}_audience")]
                .as_str()
                .unwrap_or("Everyone");
            if audience == "Nobody" {
                continue;
            }
            let audience = audience
                .split(" or ")
                .map(tr)
                .collect::<Vec<_>>()
                .join(tr(" or "));
            lines.push(message(
                "{audience} · Type {command} in chat → {action}",
                &[&audience, &command, &action],
            ));
            if sample.is_empty() {
                sample = command.into();
            }
        } else if def["cheer"].is_number() && def["kind"] == "slider" {
            let bits = values[def["id"].as_str()?].as_u64()?;
            lines.push(message("Cheer {bits}+ bits → {action}", &[&bits, &action]));
        }
    }
    if lines.is_empty() {
        lines.push(tr("Editable triggers are off.").into());
    }
    found.then(|| (lines.join("\n"), sample))
}

fn original_instructions(state: &Ui, goof: &GoofRow) -> Option<String> {
    let (description, example) = goof.example.as_ref()?;
    let rule = state
        .snapshot
        .creation
        .iter()
        .find(|job| {
            job.stage == JobStage::Done
                && job.goof_id.as_ref() == Some(&goof.id)
                && job.result_text("version") == Some(&goof.version)
        })
        .and_then(|job| {
            job.active_items()
                .find(|item| item.text.to_lowercase().contains("chat"))
        })
        .map(|item| item.text.as_str())
        .unwrap_or(description);
    Some(if rule.contains(example.as_str()) {
        rule.to_owned()
    } else {
        message("{rule}  Try in chat: {example}", &[&rule, &example])
    })
}

fn participation_command(state: &Ui, goof: &GoofRow) -> Option<(String, String)> {
    match state.workspace {
        Workspace::Live => {
            if let Some(live) = state
                .focused_instance(&goof.id)
                .filter(|i| i.status == "running")
            {
                return configured_command(&live.defs, &live.controls);
            }
        }
        Workspace::Rehearse => {
            if let Some(session) = state
                .snapshot
                .rehearsal
                .as_ref()
                .filter(|r| r.goof_id == goof.id)
            {
                return configured_command(&session.defs, &session.controls);
            }
        }
        Workspace::Configure => {}
    }
    let setup = state
        .snapshot
        .setup
        .as_ref()
        .filter(|s| s.goof == goof.id && s.tree == goof.tree_sha256)?;
    let editing = state.workspace == Workspace::Configure;
    let (defs, values) = setup.controls(editing);
    if !editing {
        return configured_command(defs, values);
    }
    let mut draft = values.clone();
    for f in setup
        .fields
        .iter()
        .filter(|f| f.group == "trigger" && f.input())
    {
        let text = state.input_text(&format!("setting.{}.{}", setup.draft, f.id));
        draft[&f.id] = if f.text {
            Value::String(text.chars().take(33).collect())
        } else {
            Value::from(text.parse::<u64>().ok()?)
        };
    }
    configured_command(defs, &draft)
}

pub(super) fn participation(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let trigger = participation_command(state, goof);
    let Some(line) = trigger
        .map(|t| t.0)
        .or_else(|| original_instructions(state, goof))
    else {
        return titled_card(
            pal,
            tr("How to play"),
            Some(tr(
                "Use Rehearse to test privately, or Live to operate the goof.",
            )),
        );
    };
    titled_card(pal, tr("How to play"), None)
        .child(prose(pal, &line))
        .child(
            actions().child(
                neutral_button(pal, tr("Copy instructions"))
                    .on_press(move |_: &mut Ui, tx: &mut rune::Tx| tx.copy(line.clone())),
            ),
        )
}

fn input(state: &Ui, pal: &Pal, key: &str, label: &str, height: f32) -> El {
    let key = key.to_owned();
    field_at_height(pal, state.input(&key), label, height)
        .key(key.clone())
        .min_w(0.0)
        .on_edit(move |s: &mut Ui| s.input_mut(&key))
}

pub(super) fn viewer_color(pal: &Pal, name: &str) -> rune::Color {
    let colors = if pal.dark {
        [
            "#96baff", "#71d8ad", "#eeb765", "#f099c5", "#bbacff", "#7ad9e3",
        ]
    } else {
        [
            "#224dc1", "#087456", "#945000", "#a82569", "#6845b3", "#08677b",
        ]
    };
    let index = name
        .to_lowercase()
        .bytes()
        .fold(0usize, |acc, b| (acc * 31 + usize::from(b)) % colors.len());
    rune::hex(colors[index]).unwrap_or(pal.text)
}

fn post(state: &mut Ui, id: &str) {
    if state.snapshot.rehearsal.as_ref().is_none_or(|r| r.id != id) {
        return;
    }
    let message = state.input_text("practice.message");
    if message.trim().is_empty() || message.chars().count() > 500 {
        return;
    }
    state.send(Command::Rehearse(
        id.into(),
        Action::Chat(state.input_text("practice.user"), message),
    ));
    *state.input_mut("practice.message") = Default::default();
}

pub(super) fn line(
    pal: &Pal,
    actor: &str,
    summary: &str,
    outcome: &str,
    persona: Option<crate::instances::rehearsal::Persona>,
) -> El {
    let mut name = actions();
    if let Some(person) = persona {
        if person.role != Role::Viewer {
            name = name.child(badge(pal, tr(person.role.label()), Tone::Success));
        }
        if person.subscription != Subscription::None {
            name = name.child(badge(pal, tr(person.subscription.label()), Tone::Accent));
        }
    }
    if !actor.is_empty() {
        name = name.child(
            text(format!("{actor}:"))
                .font(UI_MED)
                .color(viewer_color(pal, actor))
                .truncate(),
        );
    }
    let mut item = col().w_full().min_w(0.).gap(3.).child(
        name.child(
            text(summary)
                .font(UI)
                .color(pal.text)
                .min_w(0.)
                .shrink()
                .wrap(),
        ),
    );
    if !outcome.is_empty() {
        item = item.child(
            text(format!("↳  {}", tr(outcome)))
                .font(UI)
                .color(pal.text_muted)
                .wrap(),
        );
    }
    item
}
fn transcript(pal: &Pal, r: &View, height: f32, sample: bool) -> El {
    let mut list = col()
        .key(format!("chat:{}", r.id))
        .w_full()
        .min_w(0.)
        .h(height)
        .gap(9.)
        .scroll(ScrollSpec::stick_bottom());
    if r.feed.is_empty() {
        let hint = if sample {
            tr("This chat is private. Click Send example to see the result here.")
        } else {
            tr("This chat is private. Send a message or simulate an event.")
        };
        return list.child(prose(pal, hint));
    }
    for entry in &r.feed {
        list = list.child(line(
            pal,
            &entry.user,
            &entry.body,
            &entry.outcome,
            entry.persona,
        ));
    }
    list
}
fn simulator(state: &Ui, pal: &Pal, r: &View) -> El {
    use crate::instances::rehearsal::events;
    let user = viewer_name(&state.input_text("practice.user"));
    let mut choices = actions();
    let selected = state.input_text("practice.event");
    let mut out = col().w_full().min_w(0.).gap(8.).child(
        text(message("Simulate as {user}", &[&user]))
            .font(H2)
            .color(pal.text),
    );
    for (kind, name, default) in events() {
        let name = tr(name);
        let default = if kind == "redemption" {
            r.defs["controls"]
                .as_array()
                .into_iter()
                .flatten()
                .find_map(|d| {
                    let title = d["reward"].as_str()?;
                    let binding = d["bindingId"].as_str()?;
                    Some(
                        r.controls[format!("{binding}_reward_title")]
                            .as_str()
                            .unwrap_or(title),
                    )
                })
                .unwrap_or(default)
        } else {
            default
        };
        if selected == kind {
            let session = r.id.clone();
            let who = user.clone();
            out = out.child(text(name).font(UI_MED).color(pal.text));
            if kind == "subscription" {
                let mut tiers = actions();
                let chosen = state.input_text("practice.detail");
                for tier in ["Tier 1", "Tier 2", "Tier 3"] {
                    let active = chosen == tier || (chosen.is_empty() && tier == default);
                    let item = if active {
                        button(pal, tr(tier))
                    } else {
                        neutral_button(pal, tr(tier))
                    };
                    tiers = tiers.child(item.checked(active).on_press(move |s: &mut Ui| {
                        s.input_mut("practice.detail").text = tier.into()
                    }));
                }
                out = out.child(tiers);
            } else if !default.is_empty() {
                let label = match kind {
                    "raid" => tr("Viewers"),
                    "cheer" => tr("Bits"),
                    "gift" => tr("Gift subscriptions"),
                    "redemption" => tr("Reward title"),
                    _ => tr("Title"),
                };
                out = out
                    .child(text(label).font(UI_SMALL).color(pal.text_muted))
                    .child(input(state, pal, "practice.detail", default, ROW_H));
            }
            let default = default.to_owned();
            out = out.child(actions().child(button(pal, tr("Send event")).on_press(
                move |s: &mut Ui| {
                    let detail = s.input_text("practice.detail");
                    let detail = if detail.trim().is_empty() {
                        default.to_string()
                    } else {
                        detail
                    };
                    s.send(Command::Rehearse(
                        session.clone(),
                        Action::Simulate(who.clone(), kind.into(), detail),
                    ));
                    s.input_mut("practice.event").text.clear();
                },
            )));
        } else {
            choices = choices.child(neutral_button(pal, name).on_press(move |s: &mut Ui| {
                s.input_mut("practice.event").text = kind.into();
                *s.input_mut("practice.detail") = Default::default();
            }));
        }
    }
    out.child(choices)
}
fn viewer_picker(state: &Ui, pal: &Pal, r: &View) -> El {
    let user = viewer_name(&state.input_text("practice.user"));
    let profile = r.persona(&user);
    let open = state.input_text("practice.profile") == "open";
    if !open {
        return row()
            .items_center()
            .gap(5.)
            .h(26.)
            .radius(5.)
            .hover(pal.hover)
            .clickable(pal, tr("Viewer details"))
            .child(text(tr("Send as")).font(UI).color(pal.text_muted))
            .child(
                text(&user)
                    .font(UI_MED)
                    .color(viewer_color(pal, &user))
                    .truncate()
                    .shrink()
                    .min_w(0.),
            )
            .child(text("⌄").font(UI).color(pal.text_muted))
            .on_press(|s: &mut Ui| s.input_mut("practice.profile").text = "open".into());
    }
    let toggle = neutral_button(
        pal,
        if open {
            tr("Done")
        } else {
            tr("Viewer details")
        },
    )
    .on_press(move |s: &mut Ui| {
        s.input_mut("practice.profile").text = if open { String::new() } else { "open".into() };
    });
    let head = actions()
        .child(input(state, pal, "practice.user", tr("Viewer (Alex)"), ROW_H).w(126.))
        .child(toggle)
        .child(
            text(format!(
                "{} · {}",
                tr(profile.role.label()),
                tr(profile.subscription.label())
            ))
            .font(UI_SMALL)
            .color(pal.text_muted),
        );
    let mut out = col().w_full().min_w(0.).gap(6.).child(head);
    if open {
        let mut roster = actions();
        for (name, ..) in CROWD {
            roster = roster.child(neutral_button(pal, name).on_press(move |s: &mut Ui| {
                *s.input_mut("practice.user") = rune::TextEdit::new(name);
            }));
        }
        out = out.child(roster);
        let mut roles = actions();
        for role in [Role::Viewer, Role::Moderator, Role::Vip, Role::Broadcaster] {
            let item = if profile.role == role {
                button(pal, tr(role.label()))
            } else {
                neutral_button(pal, tr(role.label()))
            };
            let session = r.id.clone();
            let who = user.clone();
            roles = roles.child(item.on_press(move |s: &mut Ui| {
                s.send(Command::Rehearse(
                    session.clone(),
                    Action::Role(who.clone(), role),
                ));
            }));
        }
        let mut subs = actions();
        for subscription in [
            Subscription::None,
            Subscription::Unknown,
            Subscription::Tier1,
            Subscription::Tier2,
            Subscription::Tier3,
        ] {
            let item = if profile.subscription == subscription {
                button(pal, tr(subscription.label()))
            } else {
                neutral_button(pal, tr(subscription.label()))
            };
            let session = r.id.clone();
            let who = user.clone();
            subs = subs.child(item.on_press(move |s: &mut Ui| {
                s.send(Command::Rehearse(
                    session.clone(),
                    Action::Subscription(who.clone(), subscription),
                ));
            }));
        }
        out = out.child(roles).child(subs);
    }
    out
}

fn chat(state: &Ui, pal: &Pal, goof: &GoofRow, r: &View, height: f32) -> El {
    let id = r.id.clone();
    let session = id.clone();
    let switch = row()
        .w(30.)
        .h(18.)
        .padding(3.)
        .radius(10.)
        .items_center()
        .fill(if r.chatter {
            pal.accent
        } else {
            pal.border_strong
        });
    let switch = if r.chatter {
        switch.child(el().grow(1.))
    } else {
        switch
    };
    let mut head = actions()
        .child(text(tr("Chat & activity")).font(H2).color(pal.text))
        .child(el().grow(1.))
        .child(
            row()
                .gap(7.)
                .items_center()
                .h(28.)
                .radius(5.)
                .hover(pal.hover)
                .child(text(tr("Auto chat")).font(UI).color(pal.text_muted))
                .child(switch.child(el().size(12., 12.).radius(6.).fill(pal.text_contrast)))
                .checked(r.chatter)
                .clickable(
                    pal,
                    if r.chatter {
                        tr("Stop chatter")
                    } else {
                        tr("Background chatter")
                    },
                )
                .on_press(move |s: &mut Ui| {
                    s.send(Command::Rehearse(session.clone(), Action::Chatter))
                }),
        );
    if r.chatter {
        let next = match r.chatter_rate {
            1 => 2,
            2 => 4,
            _ => 1,
        };
        head = head.child(send(
            pal,
            &id,
            &message("Speed: {}×", &[&r.chatter_rate]),
            Action::ChatterRate(next),
        ));
    }
    let example = configured_command(&r.defs, &r.controls)
        .map(|t| t.1)
        .or_else(|| goof.example.as_ref().map(|(_, m)| m.clone()))
        .unwrap_or_default();
    let submit = id.clone();
    let send_id = id.clone();
    let draft = state.input_text("practice.message");
    let sample = draft.trim().is_empty() && !example.is_empty();
    let placeholder = if sample {
        example.as_str()
    } else {
        tr("Test message")
    };
    let field = input(state, pal, "practice.message", placeholder, 34.)
        .shrink()
        .grow(1.);
    let send_message = move |s: &mut Ui, id: &str| {
        if s.input_text("practice.message").trim().is_empty() && !example.is_empty() {
            s.send(Command::Rehearse(
                id.into(),
                Action::Chat(s.input_text("practice.user"), example.clone()),
            ));
        } else {
            post(s, id)
        }
    };
    let enter = send_message.clone();
    let compose = row()
        .w_full()
        .min_w(0.)
        .gap(6.)
        .items_center()
        .child(field.on_submit(move |s: &mut Ui, _| enter(s, &submit)))
        .child(
            button(
                pal,
                if sample {
                    tr("Send example")
                } else {
                    tr("Send")
                },
            )
            .h(34.)
            .label(if sample {
                tr("Send example")
            } else {
                tr("Send test message")
            })
            .on_press(move |s: &mut Ui| send_message(s, &send_id)),
        );
    let profile = state.input_text("practice.profile") == "open";
    let event = !state.input_text("practice.event").is_empty();
    let mut card = col()
        .w_full()
        .min_w(0.)
        .gap(9.)
        .padding(14.)
        .border(1., pal.border_base)
        .radius(9.)
        .child(head)
        .child(divider(pal))
        .child(if profile {
            viewer_picker(state, pal, r)
        } else if event {
            simulator(state, pal, r)
        } else {
            transcript(pal, r, (height - 162.).max(95.), sample)
        });
    if !profile {
        card = card.child(
            actions()
                .child(viewer_picker(state, pal, r))
                .child(el().grow(1.))
                .child(
                    neutral_button(
                        pal,
                        if event {
                            tr("Cancel event")
                        } else {
                            tr("+ Event")
                        },
                    )
                    .on_press(move |s: &mut Ui| {
                        s.input_mut("practice.event").text = if event {
                            String::new()
                        } else {
                            "choose".into()
                        }
                    }),
                ),
        );
    }
    if !event {
        card = card.child(compose);
    }
    if draft.chars().count() > 500 {
        card = card.child(
            text(tr("Shorten the message to 500 characters."))
                .font(UI_SMALL)
                .color(pal.danger_fg),
        );
    }
    card
}

#[allow(clippy::too_many_arguments)]
pub(super) fn slider(
    state: &Ui,
    pal: &Pal,
    uid: String,
    def: &Value,
    current: &Value,
    label: &str,
    width: f32,
    make: impl Fn(Value) -> Command + Clone + 'static,
) -> El {
    let min = def["min"].as_f64().unwrap_or(0.);
    let max = def["max"].as_f64().unwrap_or(100.).max(min);
    let step = def["step"].as_f64().filter(|n| *n > 0.).unwrap_or(1.);

    let value = state
        .slider_drag
        .as_ref()
        .filter(|(k, _)| *k == uid)
        .map(|(_, v)| *v)
        .or_else(|| current.as_f64())
        .unwrap_or(min)
        .clamp(min, max);
    let span = (max - min).max(f64::EPSILON);
    let travel = width - 14.;
    let x = ((value - min) / span) as f32 * travel;

    let quantize = move |n: f64| (min + ((n - min) / step).round() * step).clamp(min, max);
    let change = move |s: &mut Ui, n: f64| {
        let v = quantize(n);
        let payload = if v.fract() == 0. {
            json!(v as i64)
        } else {
            json!(v)
        };
        s.send(make(payload));
    };
    let set = change.clone();
    let bump = change.clone();
    let track = el()
        .key(uid.clone())
        .size(width, 30.)
        .role("slider")
        .label(label)
        .range_value(value, min, max)
        .range_step(step)
        .focusable(true)
        .tab_always(true)
        .focus_ring(2., 1., pal.border_focus)
        .on_step(move |s: &mut Ui, n, _| bump(s, value + f64::from(n) * step))
        .on_set_value(move |s: &mut Ui, n, _| set(s, n))
        .on_drag(move |s: &mut Ui, d: &mut rune::Drag, _| {
            let next = quantize(min + f64::from(((d.x - 7.) / travel).clamp(0., 1.)) * span);
            if d.phase == rune::Phase::Up {
                s.slider_drag = None;
                if !d.cancelled() {
                    change(s, next)
                }
            } else {
                s.slider_drag = Some((uid.clone(), next))
            }
        })
        .child(
            el().size(width, 4.)
                .absolute(0., 13.)
                .radius(2.)
                .fill(pal.border_base),
        )
        .child(
            el().size(x + 7., 4.)
                .absolute(0., 13.)
                .radius(2.)
                .fill(pal.accent),
        )
        .child(
            el().size(14., 14.)
                .absolute(x, 8.)
                .radius(7.)
                .fill(pal.accent)
                .border(2., pal.bg_base),
        );
    row()
        .items_center()
        .gap(10.)
        .child(text(label).font(UI_MED).color(pal.text))
        .child(track)
        .child(text(value.to_string()).font(UI_MED).color(pal.text_accent))
}

fn update(target: &PanelTarget, key: &str, v: Value) -> Command {
    match target {
        PanelTarget::Rehearsal(id) => Command::Rehearse(id.clone(), Action::Control(key.into(), v)),
        PanelTarget::Live(id) => Command::LiveControl(id.clone(), key.into(), v),
    }
}
pub(super) fn controls(
    state: &Ui,
    pal: &Pal,
    target: PanelTarget,
    defs: &Value,
    values: &Value,
    width: f32,
    more: bool,
) -> Option<El> {
    let id = match &target {
        PanelTarget::Rehearsal(id) | PanelTarget::Live(id) => id,
    };
    let mut extra = actions();
    let mut has_extra = false;
    if let Some(defs) = defs["controls"].as_array().filter(|d| {
        d.iter()
            .any(|def| crate::instances::setup::assignment(def).is_none())
    }) {
        let mut controls = col().w_full().min_w(0.).gap(6.);
        let mut items = actions();
        let slider_keys: Vec<_> = defs
            .iter()
            .filter(|d| d["kind"] == "slider")
            .filter_map(|d| d["id"].as_str())
            .collect();
        for def in defs {
            if crate::instances::setup::assignment(def).is_some() {
                continue;
            }
            let Some(key) = def["id"].as_str() else {
                continue;
            };
            let label = def["label"].as_str().unwrap_or(key);
            let current = &values[key];
            let control = |name: &str, v: Value| {
                let cmd = update(&target, key, v);
                neutral_button(pal, name).on_press(move |s: &mut Ui| s.send(cmd.clone()))
            };
            if def["kind"] == "button"
                && slider_keys.iter().any(|k| {
                    key.strip_prefix(k)
                        .is_some_and(|tail| matches!(tail, "_up" | "_down"))
                })
            {
                extra = extra.child(control(label, json!(true)));
                has_extra = true;
                continue;
            }
            items = match def["kind"].as_str().unwrap_or_default() {
                "button" => items.child(control(label, json!(true))),
                "toggle" => items.child(control(
                    &format!(
                        "{label}: {}",
                        if current == true { tr("on") } else { tr("off") }
                    ),
                    json!(current != true),
                )),
                "slider" => {
                    let dst = target.clone();
                    let k = key.to_owned();
                    items.child(slider(
                        state,
                        pal,
                        format!("slider:{id}:{key}"),
                        def,
                        current,
                        label,
                        (width - 320.).clamp(110., 260.),
                        move |v| update(&dst, &k, v),
                    ))
                }
                "select" => {
                    for v in def["options"].as_array().into_iter().flatten() {
                        if let Some(name) = v.as_str() {
                            items = items.child(control(&format!("{label}: {name}"), v.clone()));
                        }
                    }
                    items
                }
                "text" => {
                    let field_key = format!("practice.{id}.{key}");
                    let key = key.to_owned();
                    let session = target.clone();
                    controls = controls
                        .child(input(state, pal, &field_key, label, ROW_H))
                        .child(actions().child(
                            neutral_button(pal, &message("Set {label}", &[&label])).on_press(
                                move |s: &mut Ui| {
                                    s.send(update(&session, &key, json!(s.input_text(&field_key))));
                                },
                            ),
                        ));
                    items
                }
                _ => items,
            };
        }
        controls = controls.child(items);
        if more && has_extra {
            controls = controls.child(extra);
        }
        return Some(controls);
    }
    None
}

fn player(state: &Ui, pal: &Pal, r: &View, options: El) -> El {
    if r.takes.is_empty() {
        return actions().child(options);
    }
    let open = state.input_text("practice.picker") == "open";
    let mut strip = actions().child(
        neutral_button(pal, tr("Try a situation"))
            .checked(open)
            .child(
                text(if open { "⌃" } else { "⌄" })
                    .font(UI_MED)
                    .color(pal.text),
            )
            .on_press(move |s: &mut Ui| {
                s.input_mut("practice.picker").text =
                    if open { String::new() } else { "open".into() };
            }),
    );
    if r.playing {
        strip = strip.child(send(pal, &r.id, tr("Pause playback"), Action::Pause));
    } else if r.next {
        strip = strip
            .child(send(pal, &r.id, tr("Next step"), Action::Next))
            .child(send(pal, &r.id, tr("Resume playback"), Action::Resume));
    }
    let mut deck = col().w_full().min_w(0.).gap(8.).child(strip.child(options));
    if let Some(i) = r.take {
        deck = deck.child(
            actions()
                .child(text(&r.feedback).font(UI_MED).color(pal.text_accent).wrap())
                .child(prose(pal, &r.takes[i])),
        );
    }
    if !open {
        return deck;
    }
    let pick = state
        .input_text("practice.take")
        .parse::<usize>()
        .ok()
        .filter(|i| *i < r.takes.len())
        .unwrap_or_default();
    let current = r.take == Some(pick);
    if !(r.playing || current && r.next) {
        let start = |label: &str, auto| {
            let session = r.id.clone();
            neutral_button(pal, label).on_press(move |s: &mut Ui| {
                s.input_mut("practice.picker").text.clear();
                s.send(Command::Rehearse(session.clone(), Action::Take(pick, auto)));
            })
        };
        deck = deck.child(
            actions()
                .child(start(tr("Step through"), false))
                .child(start(if current { tr("Replay") } else { tr("Play") }, true))
                .child(prose(
                    pal,
                    tr("Starting a situation resets rehearsal progress."),
                )),
        );
    }
    if r.takes.len() == 1 {
        return if current {
            deck
        } else {
            deck.child(prose(pal, &r.takes[pick]))
        };
    }
    for (i, name) in r.takes.iter().enumerate() {
        let selected = i == pick;
        deck = deck.child(
            row()
                .w_full()
                .min_w(0.)
                .padding(8.)
                .radius(6.)
                .border(
                    1.,
                    if selected {
                        pal.accent
                    } else {
                        pal.border_base
                    },
                )
                .fill(if selected { pal.info_bg } else { pal.layer1 })
                .hover(pal.hover)
                .clickable(pal, name.as_str())
                .checked(selected)
                .child(
                    text(name)
                        .font(UI_MED)
                        .color(pal.text)
                        .min_w(0.)
                        .shrink()
                        .wrap(),
                )
                .on_press(move |s: &mut Ui| {
                    s.input_mut("practice.take").text = i.to_string();
                }),
        );
    }
    deck
}

pub(super) fn view(
    state: &Ui,
    pal: &Pal,
    goof: &GoofRow,
    r: &View,
    layout: crate::rune_ui::Layout,
) -> El {
    let id = &r.id;
    let visual = r.visual;
    let more = state.input_text("practice.options") == "open";
    let available = layout.width
        - if layout.shows_sidebar() {
            layout.sidebar_width()
        } else {
            0.
        }
        - if layout.compact() { 32. } else { 56. };
    let stacked = available < 640.;
    let width = if stacked {
        available
    } else {
        (available * 0.68).min(available - 304.)
    }
    .min(((layout.height - 325.).max(230.)) * 16. / 9.);
    let stage = if visual {
        crate::rune_ui::placement::stage(state, pal, id, width)
    } else {
        participation(state, pal, goof)
    };
    let mut left = col().min_w(0.).gap(12.).child(stage);

    if let Some(card) = super::studio::panel_card(
        state,
        pal,
        goof,
        PanelTarget::Rehearsal(id.clone()),
        &r.state,
    ) {
        left = left.child(card);
    } else if let Some(card) = controls(
        state,
        pal,
        PanelTarget::Rehearsal(id.clone()),
        &r.defs,
        &r.controls,
        width,
        more,
    ) {
        left = left.child(card);
    }
    let chat = chat(
        state,
        pal,
        goof,
        r,
        if stacked {
            240.
        } else {
            width * 9. / 16. + 68.
        },
    );
    let pair = if stacked {
        col()
            .w_full()
            .min_w(0.)
            .gap(12.)
            .child(left.w_full())
            .child(chat)
    } else {
        row()
            .w_full()
            .min_w(0.)
            .gap(16.)
            .child(left.w(width))
            .child(chat.min_w(0.).grow(1.).shrink())
    };
    let options = neutral_button(
        pal,
        if more {
            tr("Fewer options")
        } else {
            tr("More options")
        },
    )
    .on_press(move |s: &mut Ui| {
        s.input_mut("practice.options").text = if more { String::new() } else { "open".into() };
    });
    let mut body = col()
        .w_full()
        .min_w(0.)
        .gap(14.)
        .child(pair)
        .child(divider(pal))
        .child(player(state, pal, r, options));
    if more {
        body = body.child(
            actions()
                .child(send(pal, id, tr("Advance 1s"), Action::Advance))
                .child(send(pal, id, tr("Reset rehearsal"), Action::Reset))
                .child(send(pal, id, tr("End rehearsal"), Action::End)),
        );

        let feedback = message(
            "{} messages · {:.1}s · {}  {}",
            &[
                &r.messages,
                &format!("{:.1}", r.clock as f64 / 1000.),
                &tr(&r.feedback),
                &tr(&r.changes),
            ],
        );
        body = body.child(text(feedback).font(UI).color(pal.text_muted).wrap());
    }
    if visual && configured_command(&r.defs, &r.controls).is_some() {
        body = body.child(participation(state, pal, goof));
    }
    body
}
