//! Studio rehearsal only sends commands to the disposable runner.

use crate::instances::rehearsal::{Action, View};
use crate::rune_ui::{
    Command, Ui,
    app::page_header,
    model::GoofRow,
    theme::Pal,
    widgets::{button, field, neutral_button, neutral_button_state, prose, section, titled_card},
};
use rune::{El, col, row};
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
    let id = goof.id.clone();
    let pending = state.is_pending("rehearse");
    let start = neutral_button_state(
        pal,
        if pending {
            "Preparing rehearsal…"
        } else {
            "Rehearse"
        },
        pending,
    )
    .on_press(move |s: &mut Ui| {
        s.dispatch("rehearse", Command::Rehearse(id.clone(), Action::Begin));
    });
    let Some((description, example)) = &goof.example else {
        return actions()
            .child(start)
            .child(prose(pal, "Try privately with simulated inputs."));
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
    let status = if state.snapshot.integrations.twitch.connected {
        "Twitch connected"
    } else {
        "Twitch offline"
    };
    let line = format!("{rule}  Try in chat: {example}");
    let copy = line.clone();
    titled_card(pal, "How to play", Some(status))
        .child(prose(pal, &line))
        .child(
            actions().child(start).child(
                neutral_button(pal, "Copy instructions")
                    .on_press(move |_: &mut Ui, tx: &mut rune::Tx| tx.copy(copy.clone())),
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

pub(super) fn view(
    state: &Ui,
    pal: &Pal,
    goof: &GoofRow,
    r: &View,
    running: bool,
    _layout: crate::rune_ui::Layout,
) -> El {
    let id = &r.id;
    let mut buttons = vec![];
    if r.visual {
        buttons.push(send(pal, id, "Open private preview", Action::Preview));
    }
    buttons.push(send(pal, id, "Reset rehearsal", Action::Reset));
    buttons.push(send(pal, id, "End rehearsal", Action::End));
    let header = page_header(pal, "Private rehearsal", &goof.name, buttons);
    let hint = if running {
        "Your live goof is still running separately. These inputs affect only the private copy."
    } else {
        "Only you see this test. Messages and external actions are simulated."
    };
    let mut chat = titled_card(pal, "Simulated chat", Some(hint));
    let mut examples = actions();
    if let Some((rule, message)) = &goof.example {
        let session = id.clone();
        let body = message.clone();
        chat = chat.child(prose(pal, &format!("{rule}  Example: {message}")));
        examples = examples.child(button(pal, "Send example").on_press(move |s: &mut Ui| {
            s.send(Command::Rehearse(
                session.clone(),
                Action::Chat(s.input_text("practice.user"), body.clone()),
            ));
        }));
    }
    let session = id.clone();
    let post = button(pal, "Send test message").on_press(move |s: &mut Ui| {
        let text = s.input_text("practice.message");
        s.send(Command::Rehearse(
            session.clone(),
            Action::Chat(s.input_text("practice.user"), text),
        ));
        s.input_mut("practice.message").text.clear();
    });
    let compose = row()
        .w_full()
        .min_w(0.0)
        .items_center()
        .gap(8.0)
        .child(input(state, pal, "practice.user", "Viewer (Alex)").w(130.0))
        .child(
            input(state, pal, "practice.message", "Test message")
                .grow(1.0)
                .shrink(),
        )
        .child(post);
    examples = examples
        .child(send(
            pal,
            id,
            if r.chatter {
                "Stop chatter"
            } else {
                "Background chatter"
            },
            Action::Chatter,
        ))
        .child(send(pal, id, "Advance 1s", Action::Advance));
    chat = chat.child(examples).child(compose).child(prose(
        pal,
        &format!(
            "{} messages · {:.1}s · {}",
            r.messages,
            r.clock as f64 / 1000.,
            r.feedback
        ),
    ));
    if !r.changes.is_empty() {
        chat = chat.child(prose(pal, &r.changes));
    }
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    let chat = if let Some(surface) = state.preview.surface(id) {
        let stacked = _layout.width < 1160.;
        let width = if stacked { 320. } else { 416. };
        let preview = col()
            .key("audience")
            .w(width)
            .h(width * 9. / 16.)
            .fill(pal.layer3)
            .native_surface(surface, rune::SurfaceFit::Fit);
        if stacked {
            col().w_full().gap(8.).child(preview).child(chat)
        } else {
            row()
                .w_full()
                .gap(12.)
                .child(preview)
                .child(chat.min_w(0.).grow(1.))
        }
    } else {
        chat
    };
    let mut body = col().w_full().min_w(0.).gap(8.).child(chat);
    if let Some(defs) = r.defs["controls"].as_array().filter(|d| !d.is_empty()) {
        let mut controls = titled_card(pal, "Practice controls", None);
        let mut items = actions();
        for def in defs {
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
            "Scenarios",
            Some("Play or step through a checked example. Each starts from a fresh rehearsal."),
        );
        if r.playing {
            deck = deck.child(actions().child(send(pal, id, "Pause playback", Action::Pause)));
        } else if r.next {
            deck = deck.child(actions().child(send(pal, id, "Next step", Action::Next)));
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
    col()
        .w_full()
        .h_full()
        .min_w(0.)
        .gap(8.)
        .child(header)
        .child(
            body.scroll(rune::ScrollSpec::default())
                .w_full()
                .shrink()
                .min_h(0.)
                .grow(1.),
        )
}
