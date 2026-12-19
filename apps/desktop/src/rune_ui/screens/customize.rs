//! The creation view: one goof being described, approved and built from the Dashboard prompt.

use std::collections::HashMap;

use rune::{El, col, el, row, text, text_input};
use serde_json::Value;

use crate::rune_ui::model::CreationRow;
use crate::rune_ui::screens::Screen;
use crate::rune_ui::theme::{H1, MD, Pal, ROW_RADIUS, Tone, UI_SMALL};
use crate::rune_ui::widgets::{
    badge, button, button_state, divider, neutral_button, neutral_button_state, prose, status_dot,
    titled_card, waiting_dots,
};
use crate::rune_ui::{Command, Layout, Ui};

const COL_W: f32 = 760.0;

/// The creation view of the focused creation job.
pub fn view(state: &Ui, pal: &Pal, _layout: Layout) -> El {
    let Some(job) = state.focused_creation() else {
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
                "The model is turning what you asked for into a short list of behaviours.",
                "creation-interpreting",
            ));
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
            "awaiting_contract" | "blocked" | "interrupted"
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
    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .child(
            body.max_w(COL_W)
                .w_full()
                .min_w(0.0)
                .shrink()
                .scroll(rune::ScrollSpec::default())
                .min_h(0.0)
                .grow(1.0),
        )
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
        text("The model is preparing the behaviour list. The review opens here next.")
            .font(MD)
            .color(pal.text_muted)
            .max_w(460.0)
            .min_w(0.0)
            .wrap(),
    )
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

/// The editable behaviour list of one creation or revision job.
pub fn contract_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let job_id = job.id.clone();
    let problems = parked_problems(job);
    let revision = job.mode == "revise";
    let mut out = titled_card(
        pal,
        if revision {
            "Check the change"
        } else {
            "Check what your goof will do"
        },
        Some(if revision {
            "Approve the updated sentences before the change is built. Clear a sentence to remove it."
        } else {
            "These sentences are what your goof will do. Edit them, add one, or approve them to start building."
        }),
    );
    if !problems.is_empty() {
        out = out.child(status_dot(
            pal,
            "Fix the highlighted sentences, then approve again.",
            Tone::Warning,
        ));
    }
    let mut any = false;
    for (index, item) in job.active_items().enumerate() {
        any = true;
        let key = format!("creation.item.{}.{}", job.id, item.id);
        let label = format!("Behaviour sentence {}", index + 1);
        let mut meta = row()
            .w_full()
            .min_w(0.0)
            .gap(6.0)
            .items_center()
            .flex_wrap()
            .child(
                text(format!("Sentence {}", index + 1))
                    .font(UI_SMALL)
                    .color(pal.text_muted),
            )
            .child(el().grow(1.0));
        if let Some(marker) = change_marker(job, &item.id) {
            meta = meta.child(badge(pal, marker, Tone::Info));
        }
        let edit_key = key.clone();
        let mut block = col().w_full().min_w(0.0).gap(4.0).child(meta).child(
            text_input(state.input(&key), MD)
                .key(key.clone())
                .w_full()
                .min_w(0.0)
                .min_h(56.0)
                .px(8.0)
                .py(6.0)
                .radius(ROW_RADIUS)
                .fill(pal.bg_base)
                .border(1.0, pal.border_base)
                .color(pal.text)
                .placeholder("Describe one behaviour", pal.text_faint)
                .role("textbox")
                .label(label)
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(move |s: &mut Ui| s.input_mut(&edit_key)),
        );
        if let Some(reason) = problems.get(&item.id) {
            block = block.child(status_dot(pal, reason, Tone::Danger));
        }
        out = out.child(block);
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
    let adding = state.creation_adding.as_deref() == Some(job.id.as_str());
    if adding {
        let new_key = format!("creation.new.{}", job.id);
        let new_edit_key = new_key.clone();
        let cancel_add_id = job_id.clone();
        let active_ids: Vec<&str> = job.active_items().map(|item| item.id.as_str()).collect();
        let new_problem = job
            .result
            .get("problems")
            .and_then(Value::as_array)
            .and_then(|problems| {
                problems.iter().find_map(|problem| {
                    let id = problem.get("id").and_then(Value::as_str)?;
                    if active_ids.contains(&id) {
                        return None;
                    }
                    problem.get("reason").and_then(Value::as_str)
                })
            });
        let mut block = col().w_full().min_w(0.0).gap(4.0).child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(6.0)
                .items_center()
                .child(text("New sentence").font(UI_SMALL).color(pal.text_muted))
                .child(el().grow(1.0))
                .child(
                    neutral_button(pal, "Cancel adding").on_press(move |s: &mut Ui| {
                        s.creation_cancel_add(&cancel_add_id);
                    }),
                ),
        );
        block = block.child(
            text_input(state.input(&new_key), MD)
                .key(new_key.clone())
                .w_full()
                .min_w(0.0)
                .min_h(56.0)
                .px(8.0)
                .py(6.0)
                .radius(ROW_RADIUS)
                .fill(pal.bg_base)
                .border(1.0, pal.border_base)
                .color(pal.text)
                .placeholder("Describe one behaviour", pal.text_faint)
                .role("textbox")
                .label("New behaviour sentence")
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(move |s: &mut Ui| s.input_mut(&new_edit_key)),
        );
        if let Some(reason) = new_problem {
            block = block.child(status_dot(pal, reason, Tone::Danger));
        }
        out = out.child(block);
    } else {
        let add_id = job_id.clone();
        out = out.child(row().w_full().min_w(0.0).items_center().child(
            neutral_button(pal, "Add sentence").on_press(move |s: &mut Ui| {
                s.creation_begin_add(&add_id);
            }),
        ));
    }

    let approve_id = job_id.clone();
    let cancel_id = job_id.clone();
    let approve_pending = state.is_pending(&format!("creation-approve:{}", job.id));
    let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
    let approve_label = if revision {
        "Approve change"
    } else {
        "Approve & build"
    };
    out = out.child(divider(pal)).child(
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
            .child(button_state(pal, approve_label, approve_pending).on_press(
                move |s: &mut Ui| {
                    s.creation_approve(&approve_id);
                },
            )),
    );
    out
}

fn delivered_card(pal: &Pal, job: &CreationRow) -> El {
    let mut out = titled_card(pal, "Your goof is ready", Some("The new version is live."));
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
        let mut out = titled_card(pal, "Part of that is not buildable", Some(&reason));
        if !dropped.is_empty() {
            out = out.child(status_dot(
                pal,
                &format!("Left out: {dropped}"),
                Tone::Warning,
            ));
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

fn parked_problems(job: &CreationRow) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(problems) = job.result.get("problems").and_then(Value::as_array) else {
        return out;
    };
    for problem in problems {
        let Some(id) = problem.get("id").and_then(Value::as_str) else {
            continue;
        };
        let reason = problem
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("This sentence needs a change.");
        out.insert(id.to_string(), reason.to_string());
    }
    out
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
        "awaiting_contract" => Tone::Info,
        _ => Tone::Muted,
    }
}
