//! The creation view: one goof being described, approved and built from the Dashboard prompt.

use rune::{El, col, el, row, text, text_input};
use serde_json::Value;

use crate::rune_ui::model::CreationRow;
use crate::rune_ui::screens::Screen;
use crate::rune_ui::theme::{H1, MD, Pal, ROW_RADIUS, Tone, UI_SMALL};
use crate::rune_ui::widgets::{
    badge, button, button_state, divider, neutral_button, neutral_button_state, prose, status_dot,
    titled_card, waiting_dots,
};
use crate::rune_ui::{Command, Ui};

const COL_W: f32 = 760.0;

/// The interactive creation detail reused by the Workbench right pane.
pub(super) fn detail(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let job = job.clone();
    let mut body = col().w_full().min_w(0.0).gap(10.0);
    let title = if job.mode == "revise" {
        "Updating your goof"
    } else {
        "Creating your goof"
    };
    let mut header = col()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .child(
            text(title)
                .font(H1)
                .color(pal.text)
                .role("heading")
                .level(1),
        )
        .child(
            text(job.description.clone())
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    let mut meta = row()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .items_center()
        .flex_wrap()
        .child(badge(pal, stage_label(&job.stage), stage_tone(&job.stage)));
    if job.goof_id.is_some()
        && !job.is_open()
        && let Some(goof_id) = job.goof_id.clone()
    {
        meta =
            meta.child(button(pal, "Open goof").on_press(move |s: &mut Ui| s.open_goof(&goof_id)));
    }
    header = header.child(meta);
    body = body.child(header);

    match job.stage.as_str() {
        "interpreting" => {
            body = body.child(waiting_card(
                pal,
                "Understanding your request…",
                "Thinking through what could work on your stream.",
                "creation-interpreting",
            ));
        }
        "brainstorming" => {
            body = body.child(brainstorm_card(state, pal, &job));
        }
        "accepting" => {
            body = body.child(waiting_card(
                pal,
                "Writing the acceptance tests…",
                "Every approved sentence gets a scenario the build must pass.",
                "creation-accepting",
            ));
        }
        "building" | "verifying" => {
            body = body.child(waiting_card(
                pal,
                if job.stage == "verifying" {
                    "Checking the build…"
                } else {
                    "Building your goof…"
                },
                "The builder works on a private copy; your goof changes when it passes.",
                "creation-building",
            ));
        }
        "awaiting_contract" => {
            body = body.child(contract_card(state, pal, &job));
        }
        "blocked" => {
            body = body.child(outcome_card(state, pal, &job));
        }
        "done" | "answered" => {
            body = body.child(delivered_card(pal, &job));
        }
        "failed" => {
            body = body.child(failed_card(state, pal, &job));
        }
        "interrupted" => {
            body = body.child(interrupted_card(state, pal, &job));
        }
        "cancelled" => {
            body = body.child(
                titled_card(pal, "Cancelled", Some("Nothing was changed.")).child(
                    button(pal, "Back to Dashboard")
                        .on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
                ),
            );
        }
        _ => {
            body = body.child(waiting_card(
                pal,
                "Working on it…",
                "Please wait.",
                "creation-working",
            ));
        }
    }
    if job.is_open()
        && !matches!(
            job.stage.as_str(),
            "brainstorming" | "awaiting_contract" | "blocked" | "interrupted"
        )
    {
        let cancel_id = job.id.clone();
        let cancel_key = format!("creation-cancel:{}", job.id);
        body = body.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .child(el().grow(1.0))
                .child(
                    neutral_button_state(pal, "Cancel", state.is_pending(&cancel_key)).on_press(
                        move |s: &mut Ui| {
                            s.dispatch(
                                format!("creation-cancel:{}", cancel_id),
                                Command::CreationCancel {
                                    job_id: cancel_id.clone(),
                                },
                            );
                        },
                    ),
                ),
        );
    }
    body.max_w(COL_W).w_full().min_w(0.0)
}

fn waiting_card(pal: &Pal, title: &str, hint: &str, key: impl Into<String>) -> El {
    titled_card(pal, title, Some(hint)).child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .child(waiting_dots(pal, key))
            .child(text("Working…").font(UI_SMALL).color(pal.text_muted)),
    )
}

/// The review turns of a creation chat, as message bubbles.
fn review_chat(pal: &Pal, job: &CreationRow) -> Vec<El> {
    let mut out = Vec::new();
    if let Some(review) = job.result.get("review").and_then(Value::as_array) {
        for (i, message) in review.iter().enumerate() {
            let role = message.get("role").and_then(Value::as_str).unwrap_or("");
            let body = message.get("text").and_then(Value::as_str).unwrap_or("");
            if body.trim().is_empty() || (i == 0 && role == "user" && body == job.description) {
                continue;
            }
            let (label, tone) = if role == "user" {
                ("You", Tone::Info)
            } else {
                ("Goofs", Tone::Success)
            };
            out.push(
                col()
                    .w_full()
                    .min_w(0.0)
                    .gap(3.0)
                    .padding(8.0)
                    .radius(ROW_RADIUS)
                    .fill(pal.layer2)
                    .border(1.0, pal.border_muted)
                    .child(badge(pal, label, tone))
                    .child(
                        text(body.to_string())
                            .font(UI_SMALL)
                            .color(pal.text)
                            .w_full()
                            .min_w(0.0)
                            .wrap(),
                    ),
            );
        }
    }
    out
}

/// The reply field and its action for a creation chat.
fn feedback_box(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let brainstorming = job.stage == "brainstorming";
    let (action_label, placeholder, input_label) = if brainstorming {
        (
            "Send reply",
            "Pick a direction, change it or ask for more ideas",
            "Reply to the ideas",
        )
    } else {
        (
            "Update goof",
            "Tell me what else it should do, or what to change",
            "Tell me what to add or change",
        )
    };
    let feedback_key = format!("creation.feedback.{}", job.id);
    let feedback_edit_key = feedback_key.clone();
    let feedback_id = job.id.clone();
    let feedback_pending = state.is_pending(&format!("creation-feedback:{}", job.id));
    let cancel_id = job.id.clone();
    let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
    let mut actions = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(el().grow(1.0));
    if brainstorming {
        actions = actions.child(
            neutral_button_state(pal, "Cancel", cancel_pending)
                .on_press(move |s: &mut Ui| s.creation_cancel(&cancel_id)),
        );
    }
    col()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .child(
            text_input(state.input(&feedback_key), MD)
                .key(feedback_key.clone())
                .w_full()
                .min_w(0.0)
                .min_h(56.0)
                .px(8.0)
                .py(6.0)
                .radius(ROW_RADIUS)
                .fill(pal.bg_base)
                .border(1.0, pal.border_base)
                .color(pal.text)
                .placeholder(placeholder, pal.text_faint)
                .role("textbox")
                .label(input_label)
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(move |s: &mut Ui| s.input_mut(&feedback_edit_key)),
        )
        .child(actions.child(
            neutral_button_state(pal, action_label, feedback_pending).on_press(
                move |s: &mut Ui| {
                    s.creation_feedback(&feedback_id);
                },
            ),
        ))
}

/// The idea chat of a new goof before any contract exists.
fn brainstorm_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let mut out = titled_card(
        pal,
        "Explore ideas",
        Some("Talk it through with me. Nothing is built until you approve a plan."),
    );
    for message in review_chat(pal, job) {
        out = out.child(message);
    }
    out.child(divider(pal)).child(feedback_box(state, pal, job))
}

/// The plain-language review of one creation or revision contract.
pub fn contract_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let job_id = job.id.clone();
    let revision = job.mode == "revise";
    let mut out = titled_card(
        pal,
        if revision {
            "Check the change"
        } else {
            "Check what your goof will do"
        },
        Some(if revision {
            "Tell me in your own words if anything should change, then approve the change."
        } else {
            "This is what your goof will do. Add or change anything in your own words, then approve to build."
        }),
    );
    for message in review_chat(pal, job) {
        out = out.child(message);
    }
    out = out.child(divider(pal));
    if let Some(visible) = job.viewer_overlay {
        let label = if visible {
            "This goof draws an overlay. After starting it, choose an OBS source in Studio or position it manually. Goof tests check behaviour, not OBS placement."
        } else {
            "Nothing will appear over the stream."
        };
        out = out.child(
            text(label)
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .wrap(),
        );
    }
    let mut any = false;
    for item in job.active_items() {
        any = true;
        let mut row_item = row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_start()
            .child(
                el().size(7.0, 7.0)
                    .shrink()
                    .radius(999.0)
                    .fill(pal.text_accent),
            )
            .child(
                text(item.text.clone())
                    .font(MD)
                    .color(pal.text)
                    .grow(1.0)
                    .min_w(0.0)
                    .wrap(),
            );
        if let Some(marker) = change_marker(job, &item.id) {
            row_item = row_item.child(badge(pal, marker, Tone::Info));
        }
        out = out.child(row_item);
    }
    if !any {
        out = out.child(status_dot(pal, "No behaviour sentences yet.", Tone::Muted));
    }
    let removed: Vec<_> = job
        .items
        .iter()
        .filter(|item| item.status == "removed")
        .collect();
    if !removed.is_empty() {
        out = out.child(divider(pal));
        for item in removed {
            out = out.child(status_dot(
                pal,
                &format!("Removed: {}", item.text),
                Tone::Muted,
            ));
        }
    }
    if !revision
        && !job.active_items().any(|item| item.outward)
        && job
            .active_items()
            .any(|item| item.text.to_lowercase().contains("chat"))
    {
        out = out.child(divider(pal)).child(prose(
            pal,
            "Check how viewers join. Keep the rule above, or edit it below before approving.",
        ));
        let mut choices = row().w_full().gap(8.0).flex_wrap();
        let options = [
            ("Every message", "Trigger on every chat message."),
            (
                "Use a command",
                "Trigger only when someone types !go in chat.",
            ),
        ];
        for (label, rule) in options {
            let key = format!("creation.feedback.{}", job.id);
            choices = choices.child(neutral_button(pal, label).on_press(move |s: &mut Ui| {
                let draft = s.input_text(&key);
                let text = if draft.trim().is_empty() || options.iter().any(|(_, v)| *v == draft) {
                    rule.to_string()
                } else {
                    format!("{draft}\n{rule}")
                };
                s.inputs.insert(key.clone(), rune::TextEdit::new(text));
            }));
        }
        out = out.child(choices);
    }
    out = out.child(divider(pal)).child(feedback_box(state, pal, job));

    let approve_id = job_id.clone();
    let cancel_id = job_id.clone();
    let approve_pending = state.is_pending(&format!("creation-approve:{}", job.id));
    let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
    let approve_label = if revision {
        "Approve change"
    } else {
        "Approve & build"
    };
    let draft = !state
        .input_text(&format!("creation.feedback.{}", job.id))
        .trim()
        .is_empty();
    let mut actions = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(el().grow(1.0))
        .child(
            neutral_button_state(pal, "Cancel", cancel_pending).on_press(move |s: &mut Ui| {
                s.creation_cancel(&cancel_id);
            }),
        );
    if draft {
        out = out.child(prose(
            pal,
            "Send your edits or clear the draft before approving.",
        ));
    } else {
        actions = actions.child(
            button_state(pal, approve_label, approve_pending)
                .on_press(move |s: &mut Ui| s.creation_approve(&approve_id)),
        );
    }
    out.child(divider(pal)).child(actions)
}

fn delivered_card(pal: &Pal, job: &CreationRow) -> El {
    let hint = if job.viewer_overlay == Some(true) {
        "Installed. Rehearse privately in Studio, then start the goof and check Overlay placement."
    } else {
        "Installed. Open Studio to rehearse privately or start the goof."
    };
    let mut out = titled_card(pal, "Your goof is ready", Some(hint));
    if let Some(summary) = job.result_text("summary")
        && !summary.trim().is_empty()
    {
        out = out.child(prose(pal, summary));
    }
    if let Some(reply) = job.result_text("reply")
        && !reply.trim().is_empty()
    {
        out = out
            .child(titled_card(pal, "Answered", Some("Nothing changed.")).child(prose(pal, reply)));
    }
    if let Some(caveats) = job.result.get("caveats").and_then(Value::as_array) {
        for caveat in caveats.iter().filter_map(Value::as_str) {
            if !caveat.trim().is_empty() {
                out = out.child(status_dot(pal, caveat, Tone::Warning));
            }
        }
    }
    let mut actions = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap();
    if let Some(goof_id) = job.goof_id.clone() {
        actions = actions
            .child(button(pal, "Open goof").on_press(move |s: &mut Ui| s.open_goof(&goof_id)));
    }
    actions = actions.child(
        neutral_button(pal, "Back to Dashboard")
            .on_press(move |s: &mut Ui| s.goto(Screen::Dashboard)),
    );
    out.child(actions)
}

pub fn outcome_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let outcome = job.outcome().unwrap_or("blocked");
    let reason = job.result_text("reason").unwrap_or("").to_string();
    let missing = job.result_text("missing").unwrap_or("").to_string();
    if outcome == "narrow" {
        let buildable = job.result_text("buildable").unwrap_or("").to_string();
        let dropped = job.result_text("dropped").unwrap_or("").to_string();
        let job_id = job.id.clone();
        let narrow_pending = state.is_pending(&format!("creation-narrow:{}", job.id));
        let cancel_id = job.id.clone();
        let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
        let mut out = titled_card(pal, "Part of that is not buildable", None)
            .key("creation-narrow-card")
            .min_w(0.0)
            .child(
                text(reason.as_str())
                    .key("creation-narrow-reason")
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .w_full()
                    .min_w(0.0)
                    .wrap(),
            );
        if !dropped.is_empty() {
            out = out.child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .gap(6.0)
                    .items_start()
                    .child(
                        el().size(7.0, 7.0)
                            .shrink()
                            .radius(999.0)
                            .fill(Tone::Warning.fg(pal)),
                    )
                    .child(
                        text(format!("Left out: {dropped}"))
                            .key("creation-narrow-dropped")
                            .font(UI_SMALL)
                            .color(pal.text_muted)
                            .grow(1.0)
                            .min_w(0.0)
                            .wrap(),
                    ),
            );
        }
        if !buildable.is_empty() {
            out = out.child(
                titled_card(
                    pal,
                    "What can be built",
                    Some("Use this narrower request instead."),
                )
                .child(prose(pal, &buildable)),
            );
        }
        return out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(el().grow(1.0))
                .child(
                    neutral_button_state(pal, "Cancel", cancel_pending).on_press(
                        move |s: &mut Ui| {
                            s.creation_cancel(&cancel_id);
                        },
                    ),
                )
                .child(
                    button_state(pal, "Use that instead", narrow_pending).on_press(
                        move |s: &mut Ui| {
                            s.creation_narrow(&job_id);
                        },
                    ),
                ),
        );
    }
    let cancel_id = job.id.clone();
    let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
    let mut out = titled_card(pal, "We cannot build that", Some(&reason));
    if !missing.is_empty() {
        out = out.child(status_dot(
            pal,
            &format!("Missing: {missing}"),
            Tone::Warning,
        ));
    }
    out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(el().grow(1.0))
            .child(
                neutral_button_state(pal, "Cancel", cancel_pending).on_press(move |s: &mut Ui| {
                    s.creation_cancel(&cancel_id);
                }),
            )
            .child(
                button(pal, "Back to Dashboard").on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
            ),
    )
}

fn failed_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let detail = job
        .error
        .clone()
        .unwrap_or_else(|| "The build did not finish.".to_string());
    let mut out = titled_card(pal, "That did not finish", Some(&detail));
    if let Some(tag) = job.error_tag.as_deref()
        && tag == "budget_exhausted"
    {
        out = out.child(status_dot(
            pal,
            "The build ran out of room. Try a smaller change.",
            Tone::Warning,
        ));
    }
    out = out
        .child(button(pal, "Back to Dashboard").on_press(|s: &mut Ui| s.goto(Screen::Dashboard)));
    let _ = state;
    out
}

fn interrupted_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let resume_id = job.id.clone();
    let cancel_id = job.id.clone();
    let resume_pending = state.is_pending(&format!("creation-resume:{}", job.id));
    let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
    titled_card(
        pal,
        "The build was interrupted",
        Some("The app closed before this finished. You can pick it up where it stopped."),
    )
    .child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(el().grow(1.0))
            .child(
                neutral_button_state(pal, "Cancel", cancel_pending).on_press(move |s: &mut Ui| {
                    s.creation_cancel(&cancel_id);
                }),
            )
            .child(button_state(pal, "Resume build", resume_pending).on_press(
                move |s: &mut Ui| {
                    s.creation_resume(&resume_id);
                },
            )),
    )
}

fn has_id(job: &CreationRow, key: &str, id: &str) -> bool {
    job.result
        .get(key)
        .and_then(Value::as_array)
        .map(|items| items.iter().any(|item| item.as_str() == Some(id)))
        .unwrap_or(false)
}

fn change_marker(job: &CreationRow, id: &str) -> Option<&'static str> {
    if has_id(job, "addedIds", id) {
        Some("New")
    } else if has_id(job, "changedIds", id) {
        Some("Changed")
    } else {
        None
    }
}

fn stage_label(stage: &str) -> &str {
    match stage {
        "interpreting" => "Understanding",
        "brainstorming" => "Ideas",
        "awaiting_contract" => "Review",
        "accepting" => "Acceptance",
        "building" => "Building",
        "verifying" => "Checking",
        "done" => "Ready",
        "answered" => "Answered",
        "blocked" => "Needs your choice",
        "failed" => "Failed",
        "cancelled" => "Cancelled",
        "interrupted" => "Interrupted",
        _ => "Working",
    }
}

fn stage_tone(stage: &str) -> Tone {
    match stage {
        "done" | "answered" => Tone::Success,
        "failed" => Tone::Danger,
        "blocked" | "interrupted" | "cancelled" => Tone::Warning,
        "brainstorming" | "awaiting_contract" => Tone::Info,
        _ => Tone::Muted,
    }
}
