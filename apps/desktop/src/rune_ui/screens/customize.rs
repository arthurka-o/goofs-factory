//! The session of the agent: the transcript, the composer, the approvals and the diffs.

use rune::{El, col, el, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::theme::{BUBBLE, MD, Pal, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, badge, button, button_state, card, code, divider, empty, empty_action, key_value,
    list_row, neutral_button, neutral_button_state, prose, section, status_dot, titled_card,
};
use crate::rune_ui::{Command, Layout, Ui};

/// The session of the agent.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let pane_label = if state.side_pane {
        "Hide side pane"
    } else {
        "Show side pane"
    };
    let header = page_header(
        pal,
        "Customize AI",
        &session_title(state),
        vec![
            neutral_button(pal, pane_label).on_press(|s: &mut Ui| s.side_pane = !s.side_pane),
            neutral_button_state(pal, "Refresh", state.is_pending("refresh")).on_press(
                |s: &mut Ui| {
                    s.dispatch("refresh", Command::Refresh);
                },
            ),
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
    let body = if layout.shows_side_pane() && state.side_pane {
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
    } else if layout.shows_side_pane() {
        row()
            .w_full()
            .h_full()
            .grow(1.0)
            .min_w(0.0)
            .min_h(0.0)
            .child(main.grow(1.0).min_w(0.0).min_h(0.0))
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
    let mut out = col().h_full().gap(8.0).min_w(0.0).min_h(0.0);
    if let Some(session_id) = state.focus.session_id.clone() {
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(
                    crate::rune_ui::widgets::field(pal, &state.rename_title, "Session title")
                        .grow(1.0)
                        .min_w(0.0)
                        .max_w(340.0)
                        .on_edit(|s: &mut Ui| &mut s.rename_title),
                )
                .child(
                    neutral_button_state(
                        pal,
                        "Rename",
                        state.is_pending(&format!("rename:{session_id}")),
                    )
                    .on_press(move |s: &mut Ui| {
                        let title = s.rename_title.text.clone();
                        s.dispatch(
                            format!("rename:{}", session_id),
                            Command::SessionRename {
                                session_id: session_id.clone(),
                                title,
                            },
                        );
                    }),
                ),
        );
    }
    out.child(transcript(state, pal))
        .child(composer(state, pal))
}

fn filtered_sessions(state: &Ui) -> Vec<&crate::rune_ui::model::SessionRow> {
    let query = state.input("customize.sessionSearch").text.to_lowercase();
    state
        .snapshot
        .sessions
        .iter()
        .filter(|session| {
            query.is_empty()
                || session.title.to_lowercase().contains(&query)
                || session.kind.to_lowercase().contains(&query)
                || session.id.to_lowercase().contains(&query)
        })
        .collect()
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
    for session in filtered_sessions(state).into_iter().take(12) {
        let selected = Some(session.id.as_str()) == state.focus.session_id.as_deref();
        let id = session.id.clone();
        let title = session.title.clone();
        let accessible = session.title.clone();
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
                    text(title)
                        .font(UI_SMALL)
                        .color(if selected { pal.text } else { pal.text_muted })
                        .shrink()
                        .min_w(0.0)
                        .truncate(),
                )
                .checked(selected)
                .clickable(pal, accessible)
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
    let mut out = col().w_full().h_full().gap(4.0);
    out = out.child(section(pal, "SESSIONS"));
    out = out.child(
        crate::rune_ui::widgets::field(
            pal,
            state.input("customize.sessionSearch"),
            "Search sessions",
        )
        .h(28.0)
        .on_edit(|s: &mut Ui| s.input_mut("customize.sessionSearch")),
    );
    if state.snapshot.sessions.is_empty() {
        out = out.child(empty_action(
            pal,
            "No session yet",
            button(pal, "New goof").on_press(|s: &mut Ui| s.new_goof()),
        ));
        return out;
    }
    let sessions = filtered_sessions(state);
    if sessions.is_empty() {
        out = out.child(empty(pal, "No session matches the search"));
        return out;
    }
    for session in sessions {
        let selected = Some(session.id.as_str()) == state.focus.session_id.as_deref();
        let id = session.id.clone();
        let title = session.title.clone();
        let accessible = session.title.clone();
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
                .child(text(title).font(UI).color(pal.text).truncate())
                .child(el().grow(1.0))
                .child(badge(pal, &session.status, session_tone(&session.status)))
                .checked(selected)
                .clickable(pal, accessible)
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
        out = out.child(
            card(pal)
                .child(text("Start a new goof").font(UI_MED).color(pal.text))
                .child(
                    text("Describe the goal in the composer below, or ask the agent to fix an existing goof.")
                        .font(UI_SMALL)
                        .color(pal.text_muted)
                        .wrap(),
                )
                .child(status_dot(pal, "The quick-start goal goes to the agent", Tone::Muted)),
        );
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
        return card(pal).child(empty_action(
            pal,
            "Pick a session to write to it",
            button(pal, "New goof").on_press(|s: &mut Ui| s.new_goof()),
        ));
    };
    let send_id = session.id.clone();
    let queue_id = session.id.clone();
    let steer_id = session.id.clone();
    let cancel_id = session.id.clone();
    let model = session.model.clone();
    let running = matches!(session.status.as_str(), "running" | "waiting_approval");
    let send_key = format!("send:{}", session.id);
    let queue_key = format!("queue:{}", session.id);
    let steer_key = format!("steer:{}", session.id);
    let cancel_key = format!("cancel:{}", session.id);
    let action_key = if running {
        queue_key.clone()
    } else {
        send_key.clone()
    };
    let action_pending = state.is_pending(&action_key);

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
                        .placeholder(
                            if state.snapshot.messages.is_empty() {
                                "Describe the goof you want to build…"
                            } else {
                                "Ask anything…"
                            },
                            pal.text_faint,
                        )
                        .role("textbox")
                        .label("Message composer")
                        .focus_ring(2.0, 1.0, pal.border_focus)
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
                .child(
                    neutral_button_state(pal, "Steer", state.is_pending(&steer_key)).on_press(
                        move |s: &mut Ui| {
                            let text = s.composer.text.clone();
                            if !s.begin_action(format!("steer:{}", steer_id)) {
                                return;
                            }
                            s.composer.text.clear();
                            s.send(Command::SessionSteer {
                                session_id: steer_id.clone(),
                                text,
                            });
                        },
                    ),
                )
                .child(
                    button_state(pal, if running { "Queue" } else { "Send" }, action_pending)
                        .on_press(move |s: &mut Ui| {
                            let text = s.composer.text.clone();
                            if running {
                                if !s.begin_action(format!("queue:{}", queue_id)) {
                                    return;
                                }
                                s.composer.text.clear();
                                s.send(Command::SessionQueue {
                                    session_id: queue_id.clone(),
                                    text,
                                });
                            } else {
                                if !s.begin_action(format!("send:{}", send_id)) {
                                    return;
                                }
                                s.composer.text.clear();
                                s.send(Command::SessionSend {
                                    session_id: send_id.clone(),
                                    text,
                                    model: model.clone(),
                                });
                            }
                        }),
                )
                .child(
                    neutral_button_state(pal, "Cancel", state.is_pending(&cancel_key)).on_press(
                        move |s: &mut Ui| {
                            s.dispatch(
                                format!("cancel:{}", cancel_id),
                                Command::SessionCancel {
                                    session_id: cancel_id.clone(),
                                },
                            );
                        },
                    ),
                ),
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
        let accessible = vendor.clone();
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
            .checked(selected)
            .clickable(pal, accessible)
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
        .child(candidates_card(state, pal))
}

fn candidates_card(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(
        pal,
        "Candidates",
        Some("Review and accept a staged draft near this session"),
    );
    let rows: Vec<_> = state.snapshot.candidates.iter().collect();
    if rows.is_empty() {
        out = out.child(status_dot(pal, "No staged candidate", Tone::Muted));
        return out;
    }
    for candidate in rows {
        out = out.child(divider(pal));
        out = out.child(key_value(pal, "Candidate", &candidate.id));
        out = out.child(key_value(
            pal,
            "Goof",
            &format!("{} · {}", candidate.goof_id, candidate.status),
        ));
        out = out.child(super::candidate_preview(state, pal, candidate));
        if candidate.preview_status != "captured" && candidate.status != "accepted" {
            out = out.child(status_dot(
                pal,
                "Accepting needs a clean captured preview",
                Tone::Warning,
            ));
        }
        for error in candidate.errors.iter().take(3) {
            out = out.child(status_dot(pal, error, Tone::Danger));
        }
        let mut actions = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
        if candidate.ready {
            let id = candidate.id.clone();
            let accept_key = format!("accept:{}", candidate.id);
            let accept_tests = candidate.test_diff;
            let accept_view = candidate.view_changed;
            let reset_state = candidate.requires_reset;
            actions = actions.child(
                button_state(pal, "Accept", state.is_pending(&accept_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("accept:{}", id),
                            Command::GoofAccept {
                                candidate_id: id.clone(),
                                accept_test_changes: accept_tests,
                                accept_view_change: accept_view,
                                reset_state,
                            },
                        );
                    },
                ),
            );
        }
        if candidate.status != "accepted" {
            let reject_id = candidate.id.clone();
            let reject_key = format!("reject:{}", candidate.id);
            actions = actions.child(
                neutral_button_state(pal, "Reject", state.is_pending(&reject_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("reject:{}", reject_id),
                            Command::GoofReject {
                                candidate_id: reject_id.clone(),
                            },
                        );
                    },
                ),
            );
        }
        if candidate.status != "accepted"
            && (!candidate.ready || candidate.preview_status != "captured")
        {
            let retry_id = candidate.id.clone();
            let retry_key = format!("retry:{}", candidate.id);
            actions = actions.child(
                neutral_button_state(pal, "Retry", state.is_pending(&retry_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("retry:{}", retry_id),
                            Command::GoofRetry {
                                candidate_id: retry_id.clone(),
                            },
                        );
                    },
                ),
            );
        }
        out = out.child(actions);
    }
    out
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
                .child(
                    neutral_button_state(
                        pal,
                        "Allow",
                        state.is_pending(&format!("approval:{allow_id}:true")),
                    )
                    .on_press(move |s: &mut Ui| {
                        s.dispatch(
                            format!("approval:{}:true", allow_id),
                            Command::ApprovalDecide {
                                id: allow_id.clone(),
                                allow: true,
                            },
                        );
                    }),
                )
                .child(
                    neutral_button_state(
                        pal,
                        "Deny",
                        state.is_pending(&format!("approval:{deny_id}:false")),
                    )
                    .on_press(move |s: &mut Ui| {
                        s.dispatch(
                            format!("approval:{}:false", deny_id),
                            Command::ApprovalDecide {
                                id: deny_id.clone(),
                                allow: false,
                            },
                        );
                    }),
                ),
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
            let allow_key = format!("codemode:{codemode_id}:true");
            let deny_key = format!("codemode:{codemode_id}:false");
            let cancel_key = format!("codemode-cancel:{codemode_id}");
            actions = actions
                .child(
                    neutral_button_state(pal, "Allow", state.is_pending(&allow_key)).on_press(
                        move |s: &mut Ui| {
                            s.dispatch(
                                format!("codemode:{}:true", allow_codemode),
                                Command::CodemodeDecide {
                                    codemode_id: allow_codemode.clone(),
                                    allow: true,
                                },
                            );
                        },
                    ),
                )
                .child(
                    neutral_button_state(pal, "Deny", state.is_pending(&deny_key)).on_press(
                        move |s: &mut Ui| {
                            s.dispatch(
                                format!("codemode:{}:false", deny_codemode),
                                Command::CodemodeDecide {
                                    codemode_id: deny_codemode.clone(),
                                    allow: false,
                                },
                            );
                        },
                    ),
                )
                .child(
                    neutral_button_state(pal, "Cancel", state.is_pending(&cancel_key)).on_press(
                        move |s: &mut Ui| {
                            s.dispatch(
                                format!("codemode-cancel:{}", cancel_codemode),
                                Command::CodemodeCancel {
                                    codemode_id: cancel_codemode.clone(),
                                },
                            );
                        },
                    ),
                );
        }
        let undo_key = format!("undo:{}:{}", undo_session, undo_id);
        let apply_key = format!("apply-session:{}", apply_session);
        actions = actions
            .child(
                neutral_button_state(pal, "Undo", state.is_pending(&undo_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("undo:{}:{}", undo_session, undo_id),
                            Command::SessionUndo {
                                session_id: undo_session.clone(),
                                snapshot_id: undo_id.clone(),
                            },
                        );
                    },
                ),
            )
            .child(
                neutral_button_state(pal, "Apply", state.is_pending(&apply_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("apply-session:{}", apply_session),
                            Command::SessionApply {
                                session_id: apply_session.clone(),
                            },
                        );
                    },
                ),
            );
        if let Some(path) = diff_path {
            let path = path.clone();
            let diff_key = format!("diff:{path}");
            actions = actions.child(
                neutral_button_state(pal, "Diff", state.is_pending(&diff_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("diff:{}", path),
                            Command::WorkspaceDiff { path: path.clone() },
                        );
                    },
                ),
            );
        }
        out = out.child(actions);
    }
    out
}
