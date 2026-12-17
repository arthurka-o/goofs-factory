//! The session of the agent: the transcript, the composer, the approvals and the diffs.

use rune::{El, col, el, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::theme::{BUBBLE, MD, Pal, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    badge, button, card, code, empty, key_value, list_row, neutral_button, prose, section,
    status_dot, titled_card,
};
use crate::rune_ui::{Command, Layout, Ui};

/// The session of the agent.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let header = page_header(
        pal,
        "Customize AI",
        &session_title(state),
        vec![
            neutral_button(pal, "New session").on_press(|s: &mut Ui| {
                s.send(Command::SessionCreate {
                    title: "New session".to_string(),
                })
            }),
            neutral_button(pal, "Refresh").on_press(|s: &mut Ui| s.send(Command::Refresh)),
        ],
    );

    let main = if layout.shows_sessions_column() {
        row()
            .h_full()
            .gap(8.0)
            .min_w(0.0)
            .min_h(0.0)
            .child(
                sessions_column(state, pal)
                    .shrink()
                    .w(layout.sessions_width())
                    .h_full(),
            )
            .child(conversation(state, pal).grow(1.0).min_w(0.0).min_h(0.0))
    } else {
        col()
            .h_full()
            .gap(8.0)
            .min_w(0.0)
            .min_h(0.0)
            .child(session_chips(state, pal))
            .child(
                conversation(state, pal)
                    .w_full()
                    .grow(1.0)
                    .min_w(0.0)
                    .min_h(0.0),
            )
    };
    let body = if layout.shows_side_pane() {
        row()
            .w_full()
            .h_full()
            .gap(8.0)
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .child(main.grow(1.0).min_w(0.0).min_h(0.0))
            .child(
                side_cards(state, pal)
                    .shrink()
                    .w(layout.side_pane_width())
                    .h_full()
                    .scroll(rune::ScrollSpec::default())
                    .min_h(0.0),
            )
    } else {
        col()
            .w_full()
            .h_full()
            .gap(8.0)
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .child(main.w_full().grow(1.0).min_w(0.0).min_h(0.0))
            .child(
                side_cards(state, pal)
                    .w_full()
                    .max_h(190.0)
                    .min_h(0.0)
                    .shrink()
                    .scroll(rune::ScrollSpec::default()),
            )
    };

    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .gap(8.0)
        .child(header)
        .child(body)
}

fn conversation(state: &Ui, pal: &Pal) -> El {
    col()
        .h_full()
        .gap(8.0)
        .min_w(0.0)
        .min_h(0.0)
        .child(transcript(state, pal))
        .child(composer(state, pal))
}

fn session_chips(state: &Ui, pal: &Pal) -> El {
    if state.snapshot.sessions.is_empty() {
        return el();
    }
    let mut out = row()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .items_center()
        .flex_wrap()
        .child(section(pal, "SESSIONS"));
    for session in state.snapshot.sessions.iter().take(12) {
        let selected = Some(session.id.as_str()) == state.focus.session_id.as_deref();
        let id = session.id.clone();
        out = out.child(
            row()
                .h(26.0)
                .max_w(170.0)
                .px(8.0)
                .items_center()
                .radius(ROW_RADIUS)
                .fill(if selected { pal.layer2 } else { pal.layer1 })
                .border(
                    1.0,
                    if selected {
                        pal.border_base
                    } else {
                        pal.border_muted
                    },
                )
                .hover(pal.hover)
                .press(pal.pressed)
                .child(
                    text(session.title.clone())
                        .font(UI_SMALL)
                        .color(if selected { pal.text } else { pal.text_muted })
                        .shrink()
                        .min_w(0.0)
                        .truncate(),
                )
                .on_press(move |s: &mut Ui| {
                    s.focus.session_id = Some(id.clone());
                    s.send(Command::Focus {
                        session_id: Some(id.clone()),
                        goof_id: s.focus.goof_id.clone(),
                        instance_id: s.focus.instance_id.clone(),
                    });
                }),
        );
    }
    out
}

fn session_title(state: &Ui) -> String {
    state
        .snapshot
        .sessions
        .iter()
        .find(|session| Some(session.id.as_str()) == state.focus.session_id.as_deref())
        .map(|session| session.title.clone())
        .unwrap_or_else(|| "No session".to_string())
}

fn sessions_column(state: &Ui, pal: &Pal) -> El {
    let mut out = col().w_full().h_full().gap(2.0);
    out = out.child(section(pal, "SESSIONS"));
    if state.snapshot.sessions.is_empty() {
        out = out.child(empty(pal, "No session yet"));
        return out;
    }
    for session in &state.snapshot.sessions {
        let selected = Some(session.id.as_str()) == state.focus.session_id.as_deref();
        let id = session.id.clone();
        out = out.child(
            row()
                .w_full()
                .min_h(32.0)
                .px(8.0)
                .py(4.0)
                .gap(8.0)
                .items_center()
                .radius(ROW_RADIUS)
                .fill(if selected { pal.layer2 } else { pal.bg_base })
                .hover(pal.hover)
                .press(pal.pressed)
                .child(
                    text(session.title.clone())
                        .font(UI)
                        .color(pal.text)
                        .truncate(),
                )
                .child(el().grow(1.0))
                .child(badge(pal, &session.status, session_tone(&session.status)))
                .on_press(move |s: &mut Ui| {
                    s.focus.session_id = Some(id.clone());
                    s.send(Command::Focus {
                        session_id: Some(id.clone()),
                        goof_id: s.focus.goof_id.clone(),
                        instance_id: s.focus.instance_id.clone(),
                    });
                }),
        );
    }
    out
}

fn session_tone(status: &str) -> Tone {
    match status {
        "running" => Tone::Success,
        "failed" | "error" => Tone::Danger,
        "cancelled" => Tone::Warning,
        _ => Tone::Muted,
    }
}

fn transcript(state: &Ui, pal: &Pal) -> El {
    let mut out = col().w_full().h_full().gap(8.0);
    if state.snapshot.messages.is_empty() {
        out = out.child(empty(pal, "The session holds no message"));
        return out;
    }
    for message in &state.snapshot.messages {
        let body = message.content.clone();
        if message.role == "user" {
            out = out.child(
                col().w_full().items_end().child(
                    row()
                        .max_w(570.0)
                        .min_w(0.0)
                        .shrink()
                        .px(10.0)
                        .py(6.0)
                        .radius(10.0)
                        .fill(pal.layer2)
                        .child(text(body).font(BUBBLE).color(pal.text).wrap()),
                ),
            );
        } else if message.role == "system" || message.role == "tool" {
            out = out.child(code(pal, &body));
        } else {
            out = out.child(prose(pal, &body));
        }
    }
    out.scroll(rune::ScrollSpec::stick_bottom())
        .shrink()
        .min_h(0.0)
        .grow(1.0)
}

fn composer(state: &Ui, pal: &Pal) -> El {
    let session = state
        .snapshot
        .sessions
        .iter()
        .find(|session| Some(session.id.as_str()) == state.focus.session_id.as_deref())
        .cloned();
    let Some(session) = session else {
        return card(pal).child(empty(pal, "Pick a session to write to it"));
    };
    let send_id = session.id.clone();
    let queue_id = session.id.clone();
    let steer_id = session.id.clone();
    let cancel_id = session.id.clone();
    let model = session.model.clone();
    let running = matches!(session.status.as_str(), "running" | "waiting_approval");

    col()
        .w_full()
        .gap(8.0)
        .child(
            col()
                .w_full()
                .gap(4.0)
                .padding(10.0)
                .radius(10.0)
                .fill(pal.layer1)
                .border(1.0, pal.border_base)
                .child(
                    rune::text_input(&state.composer, MD)
                        .w_full()
                        .min_h(48.0)
                        .max_h(180.0)
                        .px(8.0)
                        .py(6.0)
                        .radius(ROW_RADIUS)
                        .fill(pal.bg_base)
                        .border(1.0, pal.border_base)
                        .placeholder("Ask anything…", pal.text_faint)
                        .on_edit(|s: &mut Ui| &mut s.composer),
                ),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(model_selector(state, pal))
                .child(el().grow(1.0))
                .child(neutral_button(pal, "Steer").on_press(move |s: &mut Ui| {
                    let text = s.composer.text.clone();
                    s.composer.text.clear();
                    s.send(Command::SessionSteer {
                        session_id: steer_id.clone(),
                        text,
                    })
                }))
                .child(
                    button(pal, if running { "Queue" } else { "Send" }).on_press(
                        move |s: &mut Ui| {
                            let text = s.composer.text.clone();
                            s.composer.text.clear();
                            if running {
                                s.send(Command::SessionQueue {
                                    session_id: queue_id.clone(),
                                    text,
                                });
                            } else {
                                s.send(Command::SessionSend {
                                    session_id: send_id.clone(),
                                    text,
                                    model: model.clone(),
                                });
                            }
                        },
                    ),
                )
                .child(neutral_button(pal, "Cancel").on_press(move |s: &mut Ui| {
                    s.send(Command::SessionCancel {
                        session_id: cancel_id.clone(),
                    })
                })),
        )
        .child(status_dot(
            pal,
            if running {
                "The session runs"
            } else {
                "The session waits"
            },
            if running { Tone::Success } else { Tone::Muted },
        ))
}

fn model_selector(state: &Ui, pal: &Pal) -> El {
    let llm = &state.snapshot.integrations.llm;
    let session_id = state.focus.session_id.clone().unwrap_or_default();
    let current = state
        .snapshot
        .sessions
        .iter()
        .find(|session| Some(session.id.as_str()) == state.focus.session_id.as_deref())
        .and_then(|session| session.model.clone());
    let mut vendors = vec![llm.vendor.clone()];
    for vendor in ["openai", "anthropic", "openrouter"] {
        if !vendors.iter().any(|known| known == vendor) {
            vendors.push(vendor.to_string());
        }
    }
    if let Some(current) = current.clone()
        && !vendors.contains(&current)
    {
        vendors.push(current);
    }
    let mut out = row().gap(4.0).flex_wrap();
    for vendor in vendors {
        let selected = current.as_deref() == Some(vendor.as_str());
        let model = vendor.clone();
        let session = session_id.clone();
        let chip = row()
            .h(24.0)
            .px(9.0)
            .items_center()
            .radius(ROW_RADIUS)
            .fill(if selected {
                pal.accent
            } else {
                pal.button_neutral
            })
            .border(1.0, pal.border_base)
            .hover(pal.hover)
            .press(pal.pressed)
            .child(text(vendor).font(UI_SMALL).color(if selected {
                pal.text_contrast
            } else {
                pal.text
            }))
            .on_press(move |s: &mut Ui| {
                if !session.is_empty() {
                    s.send(Command::SessionModel {
                        session_id: session.clone(),
                        model: model.clone(),
                    });
                }
            });
        out = out.child(chip);
    }
    out
}

fn side_cards(state: &Ui, pal: &Pal) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .child(approvals_card(state, pal))
        .child(waiting_card(state, pal))
}

fn approvals_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(pal, "Approvals", None);
    let pending: Vec<_> = state
        .snapshot
        .approvals
        .iter()
        .filter(|approval| approval.decision == "pending")
        .collect();
    if pending.is_empty() {
        out = out.child(status_dot(pal, "Nothing waits for a decision", Tone::Muted));
        return out;
    }
    for approval in pending {
        let allow_id = approval.id.clone();
        let deny_id = approval.id.clone();
        out = out.child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(text(approval.action.clone()).font(UI_MED).color(pal.text))
                .child(badge(pal, &approval.effect, Tone::Warning))
                .child(el().grow(1.0)),
        );
        out = out.child(key_value(pal, "Resource", &approval.resource));
        if let Some(codemode) = approval.codemode_id.as_ref() {
            out = out.child(key_value(pal, "Codemode", codemode));
        }
        if let Some(reason) = approval.reason.as_ref() {
            out = out.child(
                text(reason.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .wrap(),
            );
        }
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .flex_wrap()
                .child(neutral_button(pal, "Allow").on_press(move |s: &mut Ui| {
                    s.send(Command::ApprovalDecide {
                        id: allow_id.clone(),
                        allow: true,
                    })
                }))
                .child(neutral_button(pal, "Deny").on_press(move |s: &mut Ui| {
                    s.send(Command::ApprovalDecide {
                        id: deny_id.clone(),
                        allow: false,
                    })
                })),
        );
    }
    out
}

fn waiting_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(
        pal,
        "Waiting items",
        Some("Codemode batches and workspace snapshots"),
    );
    if state.snapshot.snapshots.is_empty() {
        out = out.child(status_dot(
            pal,
            "The session holds no snapshot",
            Tone::Muted,
        ));
        return out;
    }
    for snapshot in &state.snapshot.snapshots {
        let session_id = state.focus.session_id.clone().unwrap_or_default();
        let undo_session = session_id.clone();
        let apply_session = session_id.clone();
        let undo_id = snapshot.id.clone();
        let codemode_id = snapshot.codemode_id.clone().unwrap_or_default();
        let status_tone = match snapshot.status.as_str() {
            "awaiting_approval" => Tone::Warning,
            "failed" | "expired" => Tone::Danger,
            "completed" => Tone::Success,
            "running" => Tone::Info,
            _ => Tone::Muted,
        };
        out = out.child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(text(snapshot.label.clone()).font(UI_MED).color(pal.text))
                .child(el().grow(1.0))
                .child(badge(
                    pal,
                    if snapshot.status.is_empty() {
                        "snapshot"
                    } else {
                        snapshot.status.as_str()
                    },
                    status_tone,
                )),
        );
        if let Some(action) = snapshot.pending_action.as_ref() {
            let resource = snapshot.pending_resource.as_deref().unwrap_or("—");
            out = out.child(key_value(pal, "Waiting", &format!("{action} · {resource}")));
        }
        if snapshot.files.is_empty() {
            out = out.child(status_dot(pal, "No file listed", Tone::Muted));
        }
        for file in &snapshot.files {
            out = out.child(list_row(pal, file, None, None));
        }
        if let Some(diff) = snapshot.diff.as_ref() {
            out = out.child(code(pal, diff));
        }
        let allow_codemode = codemode_id.clone();
        let deny_codemode = codemode_id.clone();
        let cancel_codemode = codemode_id.clone();
        let diff_path = snapshot
            .pending_resource
            .clone()
            .or_else(|| snapshot.files.first().cloned());
        let mut actions = row().w_full().gap(8.0).flex_wrap();
        if snapshot.status == "awaiting_approval" && !codemode_id.is_empty() {
            actions = actions
                .child(neutral_button(pal, "Allow").on_press(move |s: &mut Ui| {
                    s.send(Command::CodemodeDecide {
                        codemode_id: allow_codemode.clone(),
                        allow: true,
                    });
                }))
                .child(neutral_button(pal, "Deny").on_press(move |s: &mut Ui| {
                    s.send(Command::CodemodeDecide {
                        codemode_id: deny_codemode.clone(),
                        allow: false,
                    });
                }))
                .child(neutral_button(pal, "Cancel").on_press(move |s: &mut Ui| {
                    s.send(Command::CodemodeCancel {
                        codemode_id: cancel_codemode.clone(),
                    });
                }));
        }
        actions = actions
            .child(neutral_button(pal, "Undo").on_press(move |s: &mut Ui| {
                s.send(Command::SessionUndo {
                    session_id: undo_session.clone(),
                    snapshot_id: undo_id.clone(),
                });
            }))
            .child(neutral_button(pal, "Apply").on_press(move |s: &mut Ui| {
                s.send(Command::SessionApply {
                    session_id: apply_session.clone(),
                });
            }));
        if let Some(path) = diff_path {
            let path = path.clone();
            actions = actions.child(neutral_button(pal, "Diff").on_press(move |s: &mut Ui| {
                s.send(Command::WorkspaceDiff { path: path.clone() });
            }));
        }
        out = out.child(actions);
    }
    out
}
