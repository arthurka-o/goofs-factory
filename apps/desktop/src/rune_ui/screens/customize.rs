//! The creation view: one goof being built from the Dashboard prompt.

use rune::{El, col, el, row, text, text_input};

use crate::rune_ui::model::SessionRow;
use crate::rune_ui::screens::Screen;
use crate::rune_ui::theme::{BUBBLE, H1, MD, Pal, ROW_RADIUS, Tone, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, badge, button, button_state, code, divider, key_value, list_row, neutral_button,
    neutral_button_state, prose, status_dot, titled_card, waiting_dots,
};
use crate::rune_ui::{Command, Layout, Ui};

const CHAT_W: f32 = 760.0;

/// The creation view of the focused goof build.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let Some(session) = focused_session(state) else {
        if state.creating_title.is_some() {
            return creating_waiting(state, pal);
        }
        return col()
            .w_full()
            .h_full()
            .min_w(0.0)
            .min_h(0.0)
            .items_center()
            .justify_center()
            .gap(10.0)
            .child(text("Nothing is being created").font(H1).color(pal.text))
            .child(
                text("Describe what you want from the Dashboard and the build starts here.")
                    .font(MD)
                    .color(pal.text_muted)
                    .wrap(),
            )
            .child(
                button(pal, "Back to Dashboard").on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
            );
    };
    let review = has_review(state);
    let open_goof = session
        .goof_id
        .clone()
        .filter(|goof_id| state.snapshot.goofs.iter().any(|goof| &goof.id == goof_id));
    let main = conversation(state, pal, &session, open_goof.as_deref(), review)
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0);
    let body = if review && layout.shows_side_pane() && state.side_pane {
        row()
            .w_full()
            .h_full()
            .gap(12.0)
            .min_w(0.0)
            .min_h(0.0)
            .child(main)
            .child(
                side_cards(state, pal)
                    .shrink()
                    .w(layout.side_pane_width())
                    .h_full()
                    .scroll(rune::ScrollSpec::default())
                    .min_h(0.0),
            )
    } else if review && !layout.shows_side_pane() {
        col()
            .w_full()
            .h_full()
            .gap(8.0)
            .min_w(0.0)
            .min_h(0.0)
            .child(main)
            .child(
                side_cards(state, pal)
                    .w_full()
                    .max_h(190.0)
                    .min_h(0.0)
                    .shrink()
                    .scroll(rune::ScrollSpec::default()),
            )
    } else {
        main
    };
    col().w_full().h_full().min_w(0.0).min_h(0.0).child(body)
}

fn creating_waiting(state: &Ui, pal: &Pal) -> El {
    let mut out = col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .justify_center()
        .gap(10.0)
        .padding(24.0)
        .child(
            row()
                .gap(10.0)
                .items_center()
                .child(waiting_dots(pal, "creating-dots"))
                .child(
                    text("Creating your goof…")
                        .font(H1)
                        .color(pal.text)
                        .role("heading")
                        .level(1),
                ),
        );
    if let Some(title) = state.creating_title.as_ref() {
        out = out.child(
            text(title.clone())
                .font(UI_SMALL)
                .color(pal.text_muted)
                .max_w(520.0)
                .min_w(0.0)
                .wrap(),
        );
    }
    out.child(
        text("The model is planning the goof. The review opens here when a candidate is ready.")
            .font(MD)
            .color(pal.text_muted)
            .max_w(460.0)
            .min_w(0.0)
            .wrap(),
    )
}

fn focused_session(state: &Ui) -> Option<SessionRow> {
    let id = state.focus.session_id.as_deref()?;
    state
        .snapshot
        .sessions
        .iter()
        .find(|session| session.id == id)
        .cloned()
}

fn has_review(state: &Ui) -> bool {
    state
        .snapshot
        .approvals
        .iter()
        .any(|approval| approval.decision == "pending")
        || !state.snapshot.snapshots.is_empty()
        || !state.snapshot.candidates.is_empty()
}

fn conversation(
    state: &Ui,
    pal: &Pal,
    session: &SessionRow,
    open_goof: Option<&str>,
    review: bool,
) -> El {
    let mut title_col = col().grow(1.0).min_w(0.0).gap(2.0).child(
        text("Creating your goof")
            .font(H1)
            .color(pal.text)
            .role("heading")
            .level(1),
    );
    if !session.title.trim().is_empty() {
        title_col = title_col.child(
            text(session.title.clone())
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .truncate(),
        );
    }
    let mut header = row()
        .w_full()
        .max_w(CHAT_W)
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .pt(4.0)
        .pb(12.0)
        .px(2.0)
        .child(title_col)
        .child(badge(pal, &session.status, session_tone(&session.status)));
    if review {
        let label = if state.side_pane {
            "Hide review"
        } else {
            "Show review"
        };
        header = header
            .child(neutral_button(pal, label).on_press(|s: &mut Ui| s.side_pane = !s.side_pane));
    }
    if let Some(goof_id) = open_goof {
        let id = goof_id.to_string();
        header =
            header.child(button(pal, "Open goof").on_press(move |s: &mut Ui| s.open_goof(&id)));
    }
    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .child(header)
        .child(
            transcript(state, pal, session)
                .w_full()
                .max_w(CHAT_W)
                .grow(1.0)
                .min_h(0.0),
        )
        .child(
            composer(state, pal, session)
                .w_full()
                .max_w(CHAT_W)
                .pt(8.0)
                .pb(2.0),
        )
}

fn session_tone(status: &str) -> Tone {
    match status {
        "running" | "waiting_approval" => Tone::Success,
        "failed" | "error" => Tone::Danger,
        "cancelled" => Tone::Warning,
        _ => Tone::Muted,
    }
}

fn transcript(state: &Ui, pal: &Pal, session: &SessionRow) -> El {
    if state.snapshot.messages.is_empty() {
        let (title, hint) = match session.status.as_str() {
            "running" | "waiting_approval" => (
                "Building your goof…",
                "The agent is working in your workspace. Review each change before it applies.",
            ),
            "failed" | "error" => (
                "That build did not finish",
                "Tell me what to change and I will try again from here.",
            ),
            _ => (
                "Nothing here yet",
                "Describe what you want on stream, or ask for a change to what was built.",
            ),
        };
        let running = matches!(session.status.as_str(), "running" | "waiting_approval");
        let mut out = col()
            .w_full()
            .h_full()
            .min_w(0.0)
            .items_center()
            .justify_center()
            .gap(8.0)
            .padding(16.0);
        if running {
            out = out.child(waiting_dots(pal, "transcript-waiting"));
        }
        out = out
            .child(text(title).font(H1).color(pal.text).min_w(0.0).wrap())
            .child(
                text(hint)
                    .font(MD)
                    .color(pal.text_muted)
                    .max_w(440.0)
                    .min_w(0.0)
                    .wrap(),
            );
        return out;
    }
    let running = matches!(session.status.as_str(), "running" | "waiting_approval");
    let mut messages = col().w_full().min_w(0.0).gap(12.0);
    for message in &state.snapshot.messages {
        let body = message.content.clone();
        if message.role == "user" {
            messages = messages.child(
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
            messages = messages.child(code(pal, &body));
        } else {
            messages = messages.child(prose(pal, &body));
        }
    }
    if running {
        messages = messages.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .child(waiting_dots(pal, "transcript-working"))
                .child(text("Working on it…").font(UI_SMALL).color(pal.text_muted)),
        );
    }
    messages
        .scroll(rune::ScrollSpec::stick_bottom())
        .w_full()
        .min_w(0.0)
        .shrink()
        .min_h(0.0)
        .grow(1.0)
}

fn composer(state: &Ui, pal: &Pal, session: &SessionRow) -> El {
    let running = matches!(session.status.as_str(), "running" | "waiting_approval");
    let has_text = !state.composer.text.trim().is_empty();
    let placeholder = if state.snapshot.messages.is_empty() {
        "Tell me what to build or change…"
    } else {
        "Ask for a change…"
    };
    let send_id = session.id.clone();
    let queue_id = session.id.clone();
    let cancel_id = session.id.clone();
    let model = session.model.clone();
    let send_key = format!("send:{}", session.id);
    let queue_key = format!("queue:{}", session.id);
    let cancel_key = format!("cancel:{}", session.id);
    let action_row = if running {
        row()
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(
                primary_action(pal, "Queue", has_text, state.is_pending(&queue_key)).on_press(
                    move |s: &mut Ui| {
                        let text = s.composer.text.clone();
                        if text.trim().is_empty() || !s.begin_action(format!("queue:{}", queue_id))
                        {
                            return;
                        }
                        s.composer.text.clear();
                        s.send(Command::SessionQueue {
                            session_id: queue_id.clone(),
                            text,
                        });
                    },
                ),
            )
            .child(
                neutral_button_state(pal, "Stop", state.is_pending(&cancel_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("cancel:{}", cancel_id),
                            Command::SessionCancel {
                                session_id: cancel_id.clone(),
                            },
                        );
                    },
                ),
            )
    } else {
        row().gap(8.0).items_center().flex_wrap().child(
            primary_action(pal, "Send", has_text, state.is_pending(&send_key)).on_press(
                move |s: &mut Ui| {
                    let text = s.composer.text.clone();
                    if text.trim().is_empty() || !s.begin_action(format!("send:{}", send_id)) {
                        return;
                    }
                    s.composer.text.clear();
                    s.send(Command::SessionSend {
                        session_id: send_id.clone(),
                        text,
                        model: model.clone(),
                    });
                },
            ),
        )
    };
    col()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .padding(10.0)
        .radius(10.0)
        .fill(pal.layer1)
        .border(1.0, pal.border_base)
        .child(
            text_input(&state.composer, MD)
                .key("creation.composer")
                .w_full()
                .min_w(0.0)
                .min_h(56.0)
                .max_h(180.0)
                .px(8.0)
                .py(6.0)
                .radius(ROW_RADIUS)
                .fill(pal.bg_base)
                .border(1.0, pal.border_base)
                .color(pal.text)
                .placeholder(placeholder, pal.text_faint)
                .role("textbox")
                .label("Describe your goof")
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(|s: &mut Ui| &mut s.composer),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(el().grow(1.0))
                .child(action_row),
        )
}

fn primary_action(pal: &Pal, label: &str, enabled: bool, pending: bool) -> El {
    let dimmed = !enabled || pending;
    let mut out = row()
        .h(28.0)
        .px(11.0)
        .gap(6.0)
        .items_center()
        .radius(ROW_RADIUS)
        .fill(if dimmed { pal.layer3 } else { pal.accent });
    let ink = if dimmed {
        pal.text_faint
    } else {
        pal.text_contrast
    };
    out = out.child(text(label).font(UI_MED).color(ink));
    if pending {
        out = out.child(text("…").font(UI_MED).color(pal.text_faint));
    }
    out.hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, label)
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
