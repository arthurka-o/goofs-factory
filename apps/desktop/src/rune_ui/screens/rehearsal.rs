//! Studio rehearsal only sends commands to the disposable runner.

use crate::instances::rehearsal::{Action, CROWD, Role, Subscription, View, viewer_name};
use crate::rune_ui::{
    Command, PanelTarget, Ui,
    model::GoofRow,
    theme::{Pal, Tone, UI, UI_MED, UI_SMALL},
    widgets::{badge, button, field, neutral_button, prose, section, titled_card},
};
use rune::{El, ScrollSpec, col, el, row, text};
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

pub(super) fn participation(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let Some((description, example)) = &goof.example else {
        return titled_card(
            pal,
            "How to play",
            Some("Use Rehearse to test privately, or Live to operate the goof."),
        );
    };
    let rule = state
        .snapshot
        .creation
        .iter()
        .find(|job| {
            job.stage == "done"
                && job.goof_id.as_ref() == Some(&goof.id)
                && job.result_text("version") == Some(&goof.version)
        })
        .and_then(|job| {
            job.active_items()
                .find(|item| item.text.to_lowercase().contains("chat"))
        })
        .map(|item| item.text.as_str())
        .unwrap_or(description);
    let line = format!("{rule}  Try in chat: {example}");
    titled_card(pal, "How to play", None)
        .child(prose(pal, &line))
        .child(
            actions().child(
                neutral_button(pal, "Copy instructions")
                    .on_press(move |_: &mut Ui, tx: &mut rune::Tx| tx.copy(line.clone())),
            ),
        )
}

fn input(state: &Ui, pal: &Pal, key: &str, label: &str) -> El {
    let key = key.to_owned();
    field(pal, state.input(&key), label)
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

fn transcript(pal: &Pal, r: &View) -> El {
    let mut list = col()
        .key(format!("chat:{}", r.id))
        .w_full()
        .min_w(0.)
        .h(130.)
        .gap(6.)
        .padding(8.)
        .radius(6.)
        .fill(pal.layer2)
        .scroll(ScrollSpec::stick_bottom());
    if r.chat.is_empty() {
        return list.child(
            text("Send a message or start background chatter.")
                .font(UI)
                .color(pal.text_muted)
                .wrap(),
        );
    }
    for line in &r.chat {
        let mut name = row().min_w(0.).items_center().gap(4.).flex_wrap();
        if line.persona.role != Role::Viewer {
            name = name.child(badge(pal, line.persona.role.label(), Tone::Success));
        }
        if line.persona.subscription != Subscription::None {
            name = name.child(badge(pal, line.persona.subscription.label(), Tone::Accent));
        }
        list = list.child(
            name.child(
                text(format!("{}:", line.user))
                    .font(UI_MED)
                    .color(viewer_color(pal, &line.user))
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
    list
}

fn viewer_picker(state: &Ui, pal: &Pal, r: &View) -> El {
    let user = viewer_name(&state.input_text("practice.user"));
    let profile = r.persona(&user);
    let open = state.input_text("practice.profile") == "open";
    let toggle = neutral_button(pal, if open { "Done" } else { "Viewer details" }).on_press(
        move |s: &mut Ui| {
            s.input_mut("practice.profile").text = if open { String::new() } else { "open".into() };
        },
    );
    let head = actions()
        .child(input(state, pal, "practice.user", "Viewer (Alex)").w(126.))
        .child(toggle)
        .child(
            text(format!(
                "{} · {}",
                profile.role.label(),
                profile.subscription.label()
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
                button(pal, role.label())
            } else {
                neutral_button(pal, role.label())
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
                button(pal, subscription.label())
            } else {
                neutral_button(pal, subscription.label())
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

fn chat(state: &Ui, pal: &Pal, goof: &GoofRow, r: &View) -> El {
    let id = &r.id;
    let mut tools = actions();
    if let Some((_, message)) = &goof.example {
        let session = id.clone();
        let body = message.clone();
        tools = tools.child(
            neutral_button(pal, "Send example").on_press(move |s: &mut Ui| {
                s.send(Command::Rehearse(
                    session.clone(),
                    Action::Chat(s.input_text("practice.user"), body.clone()),
                ));
            }),
        );
    }
    tools = tools.child(send(
        pal,
        id,
        if r.chatter {
            "Stop chatter"
        } else {
            "Background chatter"
        },
        Action::Chatter,
    ));
    if r.chatter {
        let next = match r.chatter_rate {
            1 => 2,
            2 => 4,
            _ => 1,
        };
        tools = tools.child(send(
            pal,
            id,
            &format!("Speed: {}×", r.chatter_rate),
            Action::ChatterRate(next),
        ));
    }
    tools = tools.child(send(pal, id, "Advance 1s", Action::Advance));
    let submit = id.clone();
    let click = id.clone();
    let compose = row()
        .w_full()
        .min_w(0.)
        .items_center()
        .gap(6.)
        .child(
            input(state, pal, "practice.message", "Test message")
                .grow(1.)
                .shrink()
                .on_submit(move |s: &mut Ui, _| post(s, &submit)),
        )
        .child(button(pal, "Send test message").on_press(move |s: &mut Ui| post(s, &click)));
    let mut card = titled_card(pal, "Simulated chat", None)
        .child(transcript(pal, r))
        .child(viewer_picker(state, pal, r))
        .child(compose);
    if state.input_text("practice.message").chars().count() > 500 {
        card = card.child(
            text("Shorten the message to 500 characters.")
                .font(UI_SMALL)
                .color(pal.danger_fg),
        );
    }
    card.child(tools)
}

fn activity(pal: &Pal, r: &View) -> El {
    let mut feed = col()
        .key(format!("events:{}", r.id))
        .w_full()
        .min_w(0.)
        .h(170.)
        .gap(8.)
        .scroll(ScrollSpec::stick_bottom());
    if r.activity.is_empty() {
        feed = feed.child(prose(
            pal,
            "Try a control or send a test message. Simulated actions will appear here.",
        ));
    }
    for entry in &r.activity {
        feed = feed.child(text(entry).font(UI).color(pal.text).wrap());
    }
    titled_card(pal, "Simulated activity", None).child(feed)
}

pub(super) fn view(
    state: &Ui,
    pal: &Pal,
    goof: &GoofRow,
    r: &View,
    running: bool,
    layout: crate::rune_ui::Layout,
) -> El {
    let id = &r.id;
    let visual = r.visual;
    let mut header = actions()
        .child(badge(pal, "Private", Tone::Info))
        .child(
            text(if running {
                "Live is running separately"
            } else {
                "All actions simulated"
            })
            .font(UI_SMALL)
            .color(pal.text_muted),
        )
        .child(el().grow(1.));
    if visual {
        header = header.child(send(pal, id, "Open private preview", Action::Preview));
    }
    header = header
        .child(send(pal, id, "Reset rehearsal", Action::Reset))
        .child(send(pal, id, "End rehearsal", Action::End));
    let chat = chat(state, pal, goof, r);
    let stacked = layout.width < 900.;
    let width = if stacked {
        320.
    } else {
        (layout.width - 640.).clamp(260., 416.)
    };
    let stage = activity(pal, r);
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    let stage = if let Some(surface) = state.preview.surface(id).filter(|_| visual) {
        let session = id.clone();
        col()
            .key("audience")
            .w(width)
            .h(width * 9. / 16.)
            .fill(rune::Color::srgb_u8(117, 117, 117))
            .native_surface(surface, rune::SurfaceFit::Fit)
            .on_layout_tx(move |s: &mut Ui, [_, _, w, h], tx: &mut rune::Tx| {
                s.preview.resize(&session, w, h, tx.scale());
                tx.live_only();
            })
    } else {
        stage
    };
    let pair = if stacked {
        col().w_full().min_w(0.).gap(8.).child(chat).child(stage)
    } else {
        row()
            .w_full()
            .min_w(0.)
            .gap(10.)
            .child(col().w(width).min_w(0.).child(stage))
            .child(chat.min_w(0.).grow(1.))
    };
    let feedback = format!(
        "{} {} · {:.1}s · {}",
        r.messages,
        if r.messages == 1 {
            "message"
        } else {
            "messages"
        },
        r.clock as f64 / 1000.,
        r.feedback
    );
    let mut body = col()
        .w_full()
        .min_w(0.)
        .gap(8.)
        .child(header)
        .child(pair)
        .child(text(feedback).font(UI_MED).color(pal.text).wrap());
    if !r.changes.is_empty() {
        body = body.child(text(&r.changes).font(UI).color(pal.text_muted).wrap());
    }
    if let Some(card) = super::studio::panel_card(
        state,
        pal,
        goof,
        PanelTarget::Rehearsal(id.clone()),
        &r.state,
    ) {
        body = body.child(card);
    } else if let Some(defs) = r.defs["controls"].as_array().filter(|d| {
        d.iter()
            .any(|def| crate::instances::setup::assignment(def).is_none())
    }) {
        let mut controls = titled_card(pal, "Practice controls", None);
        let mut items = actions();
        for def in defs {
            if crate::instances::setup::assignment(def).is_some() {
                continue;
            }
            let Some(key) = def["id"].as_str() else {
                continue;
            };
            let label = def["label"].as_str().unwrap_or(key);
            let current = &r.controls[key];
            let control =
                |name: &str, v: Value| send(pal, id, name, Action::Control(key.into(), v));
            items = match def["kind"].as_str().unwrap_or_default() {
                "button" => items.child(control(label, json!(true))),
                "toggle" => items.child(control(
                    &format!("{label}: {}", if current == true { "on" } else { "off" }),
                    json!(current != true),
                )),
                "slider" => {
                    let n = current.as_f64().unwrap_or_default();
                    let step = def["step"].as_f64().unwrap_or(1.);
                    items
                        .child(control(
                            &format!("− {label}"),
                            json!((n - step).max(def["min"].as_f64().unwrap_or(n - step))),
                        ))
                        .child(section(pal, &n.to_string()))
                        .child(control(
                            &format!("+ {label}"),
                            json!((n + step).min(def["max"].as_f64().unwrap_or(n + step))),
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
                    let session = id.clone();
                    controls = controls.child(input(state, pal, &field_key, label)).child(
                        actions().child(neutral_button(pal, &format!("Set {label}")).on_press(
                            move |s: &mut Ui| {
                                s.send(Command::Rehearse(
                                    session.clone(),
                                    Action::Control(key.clone(), json!(s.input_text(&field_key))),
                                ));
                            },
                        )),
                    );
                    items
                }
                _ => items,
            };
        }
        body = body.child(controls.child(items));
    }
    if !r.takes.is_empty() {
        let mut deck = titled_card(
            pal,
            "Rehearsal takes",
            Some("Play or step through a checked example. Each starts from a fresh rehearsal."),
        );
        if let Some(name) = r.take.and_then(|i| r.takes.get(i)) {
            deck = deck.child(
                text(format!("Current: {name}"))
                    .font(UI_MED)
                    .color(pal.text)
                    .wrap(),
            );
        }
        if r.playing {
            deck = deck.child(actions().child(send(pal, id, "Pause playback", Action::Pause)));
        } else if r.next {
            deck = deck.child(
                actions()
                    .child(send(pal, id, "Next step", Action::Next))
                    .child(send(pal, id, "Resume playback", Action::Resume)),
            );
        }
        for (i, name) in r.takes.iter().enumerate() {
            deck = deck.child(prose(pal, name)).child(
                actions()
                    .child(send(
                        pal,
                        id,
                        &format!("Play {}", i + 1),
                        Action::Take(i, true),
                    ))
                    .child(send(
                        pal,
                        id,
                        &format!("Step {}", i + 1),
                        Action::Take(i, false),
                    )),
            );
        }
        body = body.child(deck);
    }
    body
}
