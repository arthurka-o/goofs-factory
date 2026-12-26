//! The creation view: one goof being described, approved and built from the Dashboard prompt.

use crate::creation::jobs::JobStage;
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, col, el, row};
use serde_json::Value;

use crate::rune_ui::model::{CreationRow, GoofRow};
use crate::rune_ui::screens::Screen;
use crate::rune_ui::theme::{H1, H3, MD, Pal, ROW_RADIUS, Tone, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, badge, button, button_state, card, divider, neutral_button, neutral_button_state,
    prose, status_dot, titled_card, waiting_dots,
};
use crate::rune_ui::{Command, Ui};

const COL_W: f32 = 760.0;

/// The interactive creation detail reused by the Workbench right pane.
pub(super) fn detail(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let mut body = col().w_full().min_w(0.0).gap(10.0);
    let (kind, title) = job_titles(job);
    let show_name = matches!(job.stage, JobStage::AwaitingContract | JobStage::Done);
    let title = if job.stage == JobStage::Brainstorming {
        tr("Explore ideas")
    } else if show_name {
        job.name
            .as_deref()
            .filter(|name| !name.trim().is_empty())
            .unwrap_or(kind)
    } else {
        title
    };
    let mut header = col()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .child(
            text(title)
                .font(H1)
                .color(pal.text)
                .w_full()
                .min_w(0.0)
                .wrap()
                .role("heading")
                .level(2),
        )
        .child(
            text(job.description.clone())
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    if !show_name && job.stage != JobStage::Brainstorming {
        let mut meta = row()
            .w_full()
            .min_w(0.0)
            .gap(6.0)
            .items_center()
            .flex_wrap()
            .child(stage_badge(pal, job.stage));
        if job.stage.is_terminal()
            && let Some(goof_id) = super::workbench::installed_id(state, job.goof_id.as_deref())
        {
            meta = meta.child(
                button(pal, tr("Open goof")).on_press(move |s: &mut Ui| s.open_goof(&goof_id)),
            );
        }
        header = header.child(meta);
    }
    body = body.child(header);

    match job.stage {
        JobStage::Interpreting => {
            body = body.child(waiting_card(
                pal,
                tr("Understanding your request…"),
                tr("Thinking through what could work on your stream."),
                "creation-interpreting",
            ));
        }
        JobStage::Brainstorming => {
            body = body.child(brainstorm_card(state, pal, job));
        }
        JobStage::Accepting => {
            body = body.child(waiting_card(
                pal,
                tr("Writing the acceptance tests…"),
                tr("Every approved sentence gets a scenario the build must pass."),
                "creation-accepting",
            ));
        }
        JobStage::Building | JobStage::Verifying => {
            body = body.child(waiting_card(
                pal,
                if job.stage == JobStage::Verifying {
                    tr("Checking the build…")
                } else {
                    tr("Building your goof…")
                },
                tr("The builder works on a private copy; your goof changes when it passes."),
                "creation-building",
            ));
        }
        JobStage::AwaitingContract => {
            body = body.child(contract_card(state, pal, job));
        }
        JobStage::Blocked => {
            body = body.child(outcome_card(state, pal, job));
        }
        JobStage::Answered => {
            body = body.child(answer(pal, job)).child(
                row().child(
                    neutral_button(pal, tr("Back to Dashboard"))
                        .on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
                ),
            );
        }
        JobStage::Done => {
            body = body.child(delivered_card(state, pal, job));
        }
        JobStage::Failed => {
            body = body.child(failed_card(state, pal, job));
        }
        JobStage::Interrupted => {
            body = body.child(interrupted_card(state, pal, job));
        }
        JobStage::Cancelled => {
            body = body.child(
                titled_card(pal, tr("Cancelled"), Some(tr("Nothing was changed."))).child(
                    button(pal, tr("Back to Dashboard"))
                        .on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
                ),
            );
        }
    }
    if job.stage.is_active() {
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
                    neutral_button_state(pal, tr("Cancel"), state.is_pending(&cancel_key))
                        .on_press(move |s: &mut Ui| {
                            s.dispatch(
                                format!("creation-cancel:{}", cancel_id),
                                Command::CreationCancel {
                                    job_id: cancel_id.clone(),
                                },
                            );
                        }),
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
            .child(text(tr("Working…")).font(UI_SMALL).color(pal.text_muted)),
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
            if i + 1 == review.len()
                && role == "assistant"
                && (job.stage == JobStage::Brainstorming || message["choices"].is_array())
            {
                out.push(
                    text(body)
                        .font(H3)
                        .color(pal.text)
                        .w_full()
                        .min_w(0.)
                        .wrap()
                        .role("heading")
                        .level(3),
                );
                continue;
            }
            let (label, tone) = if role == "user" {
                (tr("You"), Tone::Info)
            } else {
                (tr("Goofs"), Tone::Success)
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
                    .child(row().child(badge(pal, label, tone)))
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
    let brainstorming = job.stage == JobStage::Brainstorming;
    let choices = job
        .result
        .get("review")
        .and_then(Value::as_array)
        .and_then(|turns| turns.last())
        .filter(|turn| turn["role"] == "assistant")
        .and_then(|turn| turn["choices"].as_array());
    let (placeholder, input_label) = if choices.is_some() {
        (tr("Or type your own answer"), tr("Your answer"))
    } else if brainstorming {
        (tr("Type your reply"), tr("Your answer"))
    } else {
        (
            tr("Describe any changes (optional)"),
            tr("Tell me what to add or change"),
        )
    };
    let key = format!("creation.feedback.{}", job.id);
    let input = state.input(&key);
    let draft = !input.text.trim().is_empty();
    let edit_key = key.clone();
    let mut out = col().w_full().min_w(0.0).gap(8.0);
    if let Some(choices) = choices {
        let custom = draft && !choices.iter().any(|choice| choice == &input.text);
        for (index, choice) in choices.iter().filter_map(Value::as_str).enumerate() {
            let selected = input.text == choice;
            let answer = choice.to_string();
            let field = key.clone();
            out = out.child(
                row()
                    .w_full()
                    .min_w(0.)
                    .px(10.)
                    .py(7.)
                    .radius(ROW_RADIUS)
                    .fill(if selected {
                        pal.info_bg
                    } else {
                        pal.button_neutral
                    })
                    .border(
                        1.,
                        if selected {
                            pal.accent
                        } else {
                            pal.border_base
                        },
                    )
                    .hover(pal.hover)
                    .clickable(pal, choice)
                    .key(format!("{key}.choice.{index}"))
                    .checked(selected)
                    .disabled(custom)
                    .child(
                        text(choice)
                            .font(MD)
                            .color(if custom { pal.text_muted } else { pal.text })
                            .w_full()
                            .min_w(0.)
                            .wrap(),
                    )
                    .on_press(move |s: &mut Ui| {
                        s.inputs
                            .insert(field.clone(), rune::TextEdit::new(answer.clone()));
                    }),
            );
        }
    }
    out = out.child(
        crate::rune_ui::widgets::text_area(input, 56.0)
            .key(key.clone())
            .w_full()
            .min_w(0.0)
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
            .on_edit(move |s: &mut Ui| s.input_mut(&edit_key)),
    );
    let cancel_id = job.id.clone();
    let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
    let actions = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(el().grow(1.0))
        .child(
            neutral_button_state(pal, tr("Cancel"), cancel_pending)
                .on_press(move |s: &mut Ui| s.creation_cancel(&cancel_id)),
        );
    let id = job.id.clone();
    let feedback = format!("creation-feedback:{id}");
    let submit = if brainstorming {
        let pending = state.is_pending(&feedback);
        let send = if draft {
            button_state(pal, tr("Send reply"), pending)
        } else {
            neutral_button_state(pal, tr("Send reply"), pending)
        };
        send.disabled(!draft || pending)
            .on_press(move |s: &mut Ui| s.creation_feedback(&id))
    } else if draft {
        out = out.child(
            text(tr("Send your edits or clear the draft before approving."))
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .wrap(),
        );
        button_state(pal, tr("Update goof"), state.is_pending(&feedback))
            .key(feedback)
            .on_press(move |s: &mut Ui| s.creation_feedback(&id))
    } else if state
        .pending
        .get(&feedback)
        .is_some_and(|action| !action.settled)
    {
        // Sending clears the input before the revised contract arrives.
        text(tr("Working…")).font(UI_SMALL).color(pal.text_muted)
    } else {
        let label = if job.mode == "revise" {
            tr("Approve change")
        } else {
            tr("Approve & build")
        };
        let approve = format!("creation-approve:{id}");
        button_state(pal, label, state.is_pending(&approve))
            .key(approve)
            .on_press(move |s: &mut Ui| {
                if s.input(&key).text.trim().is_empty() {
                    s.creation_approve(&id);
                }
            })
    };
    out.child(actions.child(submit))
}

/// The idea chat of a new goof before any contract exists.
fn brainstorm_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let mut out = card(pal);
    for message in review_chat(pal, job) {
        out = out.child(message);
    }
    out.child(feedback_box(state, pal, job))
}

/// The plain-language review of one creation or revision contract.
pub fn contract_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let revision = job.mode == "revise";
    let heading = if revision {
        tr("Check the change")
    } else {
        tr("Check what your goof will do")
    };
    let mut out = card(pal).child(
        text(heading)
            .font(H3)
            .color(pal.text)
            .w_full()
            .min_w(0.0)
            .wrap()
            .role("heading")
            .level(3),
    );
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
        out = out.child(status_dot(
            pal,
            tr("No behaviour sentences yet."),
            Tone::Muted,
        ));
    }
    if let Some(visible) = job.viewer_overlay {
        let label = if visible {
            tr(
                "This goof adds an overlay for viewers. After starting it, choose an OBS source in Studio or position it manually.",
            )
        } else {
            tr("Viewers won’t see an overlay.")
        };
        out = out.child(prose(pal, label).w_full().min_w(0.0));
    }
    for item in job.items.iter().filter(|item| item.status == "removed") {
        out = out.child(warning(pal, &message("Removed: {}", &[&item.text])));
    }
    let chat = review_chat(pal, job);
    if !chat.is_empty() {
        out = out.child(divider(pal));
        for message in chat {
            out = out.child(message);
        }
    }
    out.child(feedback_box(state, pal, job))
}

pub(super) fn answer(pal: &Pal, job: &CreationRow) -> El {
    let mut out = col().w_full().min_w(0.).gap(8.).child(status_dot(
        pal,
        tr("Answered — nothing changed"),
        Tone::Muted,
    ));
    if let Some(reply) = job.result_text("reply").filter(|s| !s.trim().is_empty()) {
        out = out.child(prose(pal, reply));
    }
    out
}

fn warning(pal: &Pal, message: &str) -> El {
    prose(pal, message)
        .color(Tone::Warning.fg(pal))
        .w_full()
        .min_w(0.0)
}

fn practice_step(job: &CreationRow, goof: &GoofRow) -> Option<String> {
    use crate::instances::rehearsal::PracticeInput;

    if goof.stale || job.result_text("version") != Some(goof.version.as_str()) {
        return None;
    }
    Some(match (goof.practice_input?, &goof.example) {
        (PracticeInput::Reward, _) => {
            tr("Choose + Event → Channel Points. Enter the reward title, then choose Send event.")
                .into()
        }
        (PracticeInput::Control, _) => {
            tr("Choose Try a situation → Step through to replay the manual controls.").into()
        }
        (PracticeInput::Chat, Some((_, example)))
            if job
                .active_items()
                .any(|i| i.text.contains(example.as_str())) =>
        {
            message("Send “{example}” in the rehearsal chat.", &[example])
        }
        _ => tr("Choose Try a situation → Play to see the result.").into(),
    })
}

fn delivered_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let hint = if job.viewer_overlay == Some(true) {
        tr(
            "Installed. Choose Rehearse in Studio to try it privately. Check OBS placement after you start the goof.",
        )
    } else {
        tr("Installed. Choose Rehearse in Studio to try it privately.")
    };
    let mut out = titled_card(pal, tr("Your goof is ready"), Some(hint));
    let goof = state
        .snapshot
        .goofs
        .iter()
        .find(|g| Some(&g.id) == job.goof_id.as_ref());
    if let Some(step) = goof.and_then(|g| practice_step(job, g)) {
        out = out.child(prose(pal, &step));
    }
    let mut actions = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap();
    if let Some(goof) = goof {
        let goof_id = goof.id.clone();
        actions = actions
            .child(button(pal, tr("Open goof")).on_press(move |s: &mut Ui| s.open_goof(&goof_id)));
    }
    actions = actions.child(
        neutral_button(pal, tr("Back to Dashboard"))
            .on_press(move |s: &mut Ui| s.goto(Screen::Dashboard)),
    );
    out = out.child(actions).child(divider(pal));
    if let Some(visual) = job.viewer_overlay {
        out = if visual {
            out.child(row().child(badge(pal, tr("Viewer overlay"), Tone::Info)))
        } else {
            out.child(prose(pal, tr("Viewers won’t see an overlay.")))
        };
    }
    for outward in [false, true] {
        let mut items = job
            .active_items()
            .filter(|item| item.outward == outward)
            .peekable();
        if items.peek().is_none() {
            continue;
        }
        let title = if outward {
            tr("Requires permission for live use")
        } else {
            tr("What happens")
        };
        out = out.child(text(title).font(H3).color(pal.text).w_full().wrap());
        for item in items {
            out = out.child(prose(pal, &item.text));
        }
    }
    out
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
        let mut out = titled_card(pal, tr("Part of that is not buildable"), None)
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
                        text(message("Left out: {dropped}", &[&dropped]))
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
                    tr("What can be built"),
                    Some(tr("Use this narrower request instead.")),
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
                    neutral_button_state(pal, tr("Cancel"), cancel_pending).on_press(
                        move |s: &mut Ui| {
                            s.creation_cancel(&cancel_id);
                        },
                    ),
                )
                .child(
                    button_state(pal, tr("Use that instead"), narrow_pending).on_press(
                        move |s: &mut Ui| {
                            s.creation_narrow(&job_id);
                        },
                    ),
                ),
        );
    }
    let cancel_id = job.id.clone();
    let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
    let mut out = titled_card(pal, tr("We cannot build that"), Some(&reason));
    if !missing.is_empty() {
        out = out.child(status_dot(
            pal,
            &message("Missing: {missing}", &[&missing]),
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
                neutral_button_state(pal, tr("Cancel"), cancel_pending).on_press(
                    move |s: &mut Ui| {
                        s.creation_cancel(&cancel_id);
                    },
                ),
            )
            .child(
                button(pal, tr("Back to Dashboard"))
                    .on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
            ),
    )
}

fn failed_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let detail = job
        .error
        .clone()
        .unwrap_or_else(|| tr("The build did not finish.").to_string());
    let mut out = titled_card(pal, tr("That did not finish"), Some(&detail));
    if let Some(tag) = job.error_tag.as_deref()
        && tag == "budget_exhausted"
    {
        out = out.child(status_dot(
            pal,
            tr("The build ran out of room. Try a smaller change."),
            Tone::Warning,
        ));
    }
    out = out.child(
        button(pal, tr("Back to Dashboard")).on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
    );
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
        tr("The build was interrupted"),
        Some(tr(
            "The app closed before this finished. You can pick it up where it stopped.",
        )),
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
                neutral_button_state(pal, tr("Cancel"), cancel_pending).on_press(
                    move |s: &mut Ui| {
                        s.creation_cancel(&cancel_id);
                    },
                ),
            )
            .child(
                button_state(pal, tr("Resume build"), resume_pending).on_press(
                    move |s: &mut Ui| {
                        s.creation_resume(&resume_id);
                    },
                ),
            ),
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
        Some(tr("New"))
    } else if has_id(job, "changedIds", id) {
        Some(tr("Changed"))
    } else {
        None
    }
}

pub(super) fn job_titles(job: &CreationRow) -> (&'static str, &'static str) {
    if job.stage == JobStage::Answered {
        (tr("Question"), tr("Question"))
    } else if job.mode == "revise" {
        (tr("Change"), tr("Updating your goof"))
    } else {
        (tr("Create"), tr("Creating your goof"))
    }
}

pub(super) fn stage_badge(pal: &Pal, stage: JobStage) -> El {
    let (label, tone) = match stage {
        JobStage::Interpreting => (tr("Understanding"), Tone::Muted),
        JobStage::Brainstorming => (tr("Ideas"), Tone::Info),
        JobStage::AwaitingContract => (tr("Review"), Tone::Info),
        JobStage::Accepting => (tr("Acceptance"), Tone::Muted),
        JobStage::Building => (tr("Building"), Tone::Muted),
        JobStage::Verifying => (tr("Checking"), Tone::Muted),
        JobStage::Done => (tr("Ready"), Tone::Success),
        JobStage::Answered => (tr("Answered"), Tone::Success),
        JobStage::Blocked => (tr("Needs choice"), Tone::Warning),
        JobStage::Failed => (tr("Failed"), Tone::Danger),
        JobStage::Cancelled => (tr("Cancelled"), Tone::Warning),
        JobStage::Interrupted => (tr("Interrupted"), Tone::Warning),
    };
    badge(pal, label, tone)
}
