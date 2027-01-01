//! One creation or revision, from the first question through delivery.

mod conversation;
mod plan;

use rune::{El, ScrollSpec, col, el, row};
use serde_json::Value;

use super::workbench;
use crate::creation::{jobs::JobStage, service::requires_answer};
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::model::{CreationRow, GoofRow};
use crate::rune_ui::surface::{self, Glyph, body, glyph, small, txt};
use crate::rune_ui::theme::{Pal, Tone, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, badge, button, button_state, neutral_button_state, prose, status_dot, text,
    titled_card, waiting_dots,
};
use crate::rune_ui::{Layout, Screen, Ui};

#[derive(Clone, Copy)]
struct Metrics {
    small: bool,
    compact: bool,
    short: bool,
    stacked: bool,
}

impl Metrics {
    fn new(l: Layout) -> Self {
        Self {
            small: l.width <= 855.,
            compact: l.width <= 1020.,
            short: l.height <= 754.,
            stacked: l.width <= 680.,
        }
    }

    fn size(self, regular: f32, compact: f32, small: f32) -> f32 {
        if self.small {
            small
        } else if self.compact {
            compact
        } else {
            regular
        }
    }

    fn indent(self) -> f32 {
        if self.small { 35. } else { 46. }
    }
}

fn question(job: &CreationRow) -> bool {
    job.stage == JobStage::Brainstorming || requires_answer(&job.result)
}

pub(super) fn plan_name(job: &CreationRow) -> Option<&str> {
    job.result["draftPlan"]["name"]
        .as_str()
        .or(job.name.as_deref())
        .filter(|s| !s.trim().is_empty())
}

fn spread(layout: Layout, id: &str, thread: El, plan: Option<El>) -> El {
    let l = Metrics::new(layout);
    let width = layout.surface_width().min(1060.);
    let top = if l.short { 24. } else { 40. };
    let scroll = |pane: &str| {
        col()
            .min_w(0.)
            .min_h(0.)
            .pt(top)
            .pb(32.)
            .key(format!("workbench-{pane}:{id}"))
            .scroll(if pane == "thread" {
                ScrollSpec::stick_bottom()
            } else {
                ScrollSpec::default()
            })
    };
    if l.stacked {
        return scroll("stack")
            .grow(1.)
            .shrink()
            .w_full()
            .gap(26.)
            .child(thread)
            .children(plan);
    }
    let gap = if l.compact {
        l.size(0., 34., 24.)
    } else {
        (layout.width * 0.06).clamp(40., 92.)
    };
    let plan_width = ((width - gap) * 0.41).min(388.);
    row()
        .w_full()
        .min_w(0.)
        .min_h(0.)
        .grow(1.)
        .shrink()
        .justify_center()
        .gap(gap)
        .child(scroll("thread").w(width - gap - plan_width).child(thread))
        .child(scroll("plan").w(plan_width).children(plan))
}

fn side_card(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics) -> Option<El> {
    let inline = l.stacked
        && job.stage == JobStage::AwaitingContract
        && !question(job)
        && !state.workbench.sending(job);
    (!inline).then(|| plan::card(state, p, job, l))
}

pub(super) fn changes(state: &Ui, p: &Pal, goof: &GoofRow, layout: Layout) -> El {
    let thread = super::studio::changes(state, p, goof, layout);
    let latest = state
        .snapshot
        .creation
        .iter()
        .filter(|job| job.goof_id.as_ref() == Some(&goof.id))
        .max_by_key(|job| (job.created_at, &job.id));
    if let Some(job) = latest {
        return spread(
            layout,
            &goof.id,
            thread,
            side_card(state, p, job, Metrics::new(layout)),
        );
    }
    col()
        .w_full()
        .min_w(0.)
        .min_h(0.)
        .grow(1.)
        .shrink()
        .items_center()
        .scroll(ScrollSpec::default())
        .py(30.)
        .child(
            col()
                .w_full()
                .max_w(1060.)
                .min_w(0.)
                .gap(18.)
                .child(surface::subheading(p, &goof.name))
                .child(thread),
        )
}

pub(super) fn contract_card(state: &Ui, p: &Pal, job: &CreationRow, layout: Layout) -> El {
    conversation::review(state, p, job, Metrics::new(layout), true)
}

fn actions() -> El {
    row().w_full().min_w(0.).gap(8.).flex_wrap().items_center()
}

fn muted(p: &Pal, label: &str) -> El {
    row()
        .min_h(40.)
        .items_center()
        .radius(5.)
        .clickable(p, label)
        .hover(p.hover)
        .press(p.pressed)
        .child(
            txt(label, 13.5, 540., 17.55, -0.168, p.text_muted)
                .min_w(0.)
                .shrink()
                .wrap(),
        )
}

fn primary(p: &Pal, label: &str, enabled: bool, compact: bool) -> El {
    let n = if compact { 13.5 } else { 14. };
    row()
        .min_h(40.)
        .min_w(0.)
        .justify_center()
        .items_center()
        .px(if compact { 12. } else { 17. })
        .py(6.)
        .gap(8.)
        .radius(7.)
        .clickable(p, label)
        .hover(p.hover)
        .press(p.pressed)
        .fill(if enabled { p.accent } else { p.layer3 })
        .disabled(!enabled)
        .child(
            txt(
                label,
                n,
                550.,
                n * 1.3,
                -0.012 * n,
                if enabled {
                    p.text_contrast
                } else {
                    p.text_faint
                },
            )
            .min_w(0.)
            .shrink()
            .wrap(),
        )
}

fn cancel(state: &Ui, p: &Pal, job: &CreationRow) -> El {
    let id = job.id.clone();
    muted(p, tr("Cancel draft"))
        .key(format!("creation-cancel:{id}"))
        .disabled(
            state.workbench.sending(job)
                || state.is_pending(&format!("creation-cancel:{id}"))
                || state.is_pending(&format!("creation-approve:{id}")),
        )
        .on_press(move |s: &mut Ui| {
            s.open_confirm(
                "Cancel this draft?",
                "This ends work on this draft. Your installed goofs stay as they are.",
                "Discard draft",
                format!("creation-cancel:{id}"),
                crate::rune_ui::Command::CreationCancel { job_id: id.clone() },
            )
        })
}

pub(super) fn detail(state: &Ui, p: &Pal, job: &CreationRow, layout: Layout) -> El {
    let l = Metrics::new(layout);
    let card = side_card(state, p, job, l);
    let response = match job.stage {
        JobStage::Interpreting => progress(state, p, job, tr("Understanding your request…")),
        JobStage::Accepting => progress(state, p, job, tr("Preparing checks…")),
        JobStage::Building => progress(state, p, job, tr("Building your goof…")),
        JobStage::Verifying => progress(state, p, job, tr("Checking the build…")),
        JobStage::Blocked => outcome_card(state, p, job),
        JobStage::Answered => answer(p, job).child(row().child(home(p))),
        JobStage::Done => delivery(state, p, job),
        JobStage::Failed => failed_card(state, p, job),
        JobStage::Interrupted => interrupted_card(state, p, job),
        JobStage::Cancelled => {
            titled_card(p, tr("Cancelled"), Some(tr("Nothing was changed."))).child(home(p))
        }
        JobStage::Brainstorming | JobStage::AwaitingContract => {
            return spread(
                layout,
                &job.id,
                conversation::review(state, p, job, l, false),
                card,
            );
        }
    };
    let mut reply = col().w_full().min_w(0.).gap(12.);
    if job.stage == JobStage::Answered {
        reply = reply.child(surface::subheading(p, tr("Question")));
    }
    reply = reply.child(response);
    let mut links = actions();
    if job.stage.is_terminal()
        && job.stage != JobStage::Done
        && let Some(goof) = installed(state, job)
    {
        let id = goof.id.clone();
        links =
            links.child(button(p, tr("Open goof")).on_press(move |s: &mut Ui| s.open_goof(&id)));
    }
    let thread = conversation::transcript(p, l, job, reply.child(links));
    spread(layout, &job.id, thread, card)
}

pub(super) fn starting(p: &Pal, layout: Layout, prompt: &str) -> El {
    let l = Metrics::new(layout);
    let thread = conversation::exchange(
        p,
        l,
        prompt,
        body(tr("Understanding your request…"), p.text_muted)
            .w_full()
            .wrap(),
    );
    spread(
        layout,
        "starting",
        thread,
        Some(plan::starting(p, l, prompt)),
    )
}

fn progress(state: &Ui, p: &Pal, job: &CreationRow, label: &str) -> El {
    let id = job.id.clone();
    actions()
        .key("workbench-progress")
        .child(waiting_dots(p, "creation-progress"))
        .child(body(label, p.text_muted).min_w(0.).wrap())
        .child(
            neutral_button_state(
                p,
                tr("Cancel"),
                state.is_pending(&format!("creation-cancel:{id}")),
            )
            .on_press(move |s: &mut Ui| s.creation_cancel(&id)),
        )
}

fn home(p: &Pal) -> El {
    surface::secondary(p, tr("Back to Home"), None).on_press(|s: &mut Ui| s.goto(Screen::Dashboard))
}

fn installed<'a>(state: &'a Ui, job: &CreationRow) -> Option<&'a GoofRow> {
    state
        .snapshot
        .goofs
        .iter()
        .find(|g| Some(&g.id) == job.goof_id.as_ref())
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

pub(super) fn previous_delivery_hint(goof: Option<&GoofRow>) -> &'static str {
    match goof {
        None => tr("This goof is no longer installed."),
        Some(g) if g.stale => {
            tr("The installed files have changed. Check them in Studio before running the goof.")
        }
        Some(_) => {
            tr("This plan belongs to a previous delivery. It may differ from the installed goof.")
        }
    }
}

fn delivery(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let goof = installed(state, job);
    let current = goof.is_some_and(|g| job.matches_installation(g));
    let hint = if !current {
        previous_delivery_hint(goof).to_owned()
    } else if let Some((_, example)) = goof
        .filter(|g| g.saved_triggers.is_none())
        .and_then(|g| g.example.as_ref())
    {
        message("Send “{example}” in rehearsal chat.", &[example])
    } else {
        tr("Try it privately in Rehearse.").to_owned()
    };
    let title = if current {
        tr("Your goof is ready")
    } else {
        tr("Earlier delivery")
    };
    let out = col()
        .key("workbench-delivery")
        .w_full()
        .min_w(0.)
        .gap(9.)
        .child(status_dot(
            pal,
            title,
            if current { Tone::Success } else { Tone::Muted },
        ))
        .child(body(hint, pal.text_muted).w_full().wrap());
    let mut links = actions();
    if let Some(goof) = goof {
        let goof_id = goof.id.clone();
        let label = if current {
            tr("Open goof")
        } else {
            tr("Open current goof")
        };
        links = links.child(
            surface::primary(pal, label, true).on_press(move |s: &mut Ui| s.open_goof(&goof_id)),
        );
    }
    out.child(links.child(home(pal)))
}

pub fn outcome_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let outcome = job.outcome().unwrap_or("blocked");
    let reason = job.result_text("reason").unwrap_or("").to_string();
    let missing = job.result_text("missing").unwrap_or("").to_string();
    if outcome == "narrow" {
        let buildable = job.result_text("buildable").unwrap_or("").to_string();
        let dropped = job.result_text("dropped").unwrap_or("").to_string();
        let job_id = job.id.clone();
        let updated_at = job.updated_at;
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
                            s.creation_narrow(&job_id, updated_at);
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
                button(pal, tr("Back to Home")).on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
            ),
    )
}

fn failed_card(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let detail = match (job.error_tag.as_deref(), job.error.as_deref()) {
        (Some("invalid_interpret"), _) => {
            tr("I couldn’t turn that request into a plan. Try sending it again.")
        }
        (Some("acceptance_invalid"), Some(reason))
            if reason.contains("the live runtime cannot deliver") =>
        {
            tr("I couldn’t detect that trigger. Try a button you press or a specific chat message.")
        }
        (Some("acceptance_invalid"), _) => {
            tr("I couldn’t verify the plan. Try describing one action and what should trigger it.")
        }
        (_, reason) => reason.unwrap_or(tr("The build did not finish.")),
    };
    let mut out = titled_card(pal, tr("That did not finish"), Some(detail));
    if job.error_tag.as_deref() == Some("budget_exhausted") {
        out = out.child(status_dot(
            pal,
            tr("The build ran out of room. Try a smaller change."),
            Tone::Warning,
        ));
    }
    let mut links = actions();
    let request = job.description.clone();
    if job.mode == "revise" {
        if let Some(goof) = installed(state, job) {
            let id = goof.id.clone();
            let active = state.snapshot.creation.iter().any(|entry| {
                entry.goof_id.as_ref() == Some(&id) && entry.stage.holds_target_lock()
            });
            let key = Ui::change_key(&id);
            if !active && state.input(&key).text.is_empty() {
                links = links.child(button(pal, tr("Edit request and retry")).on_press(
                    move |s: &mut Ui| {
                        *s.input_mut(&key) = rune::TextEdit::new(request.clone());
                        s.workbench_selected = Some(format!("changes:{id}"));
                    },
                ));
            }
        }
    } else if state.dashboard_prompt.text.is_empty() {
        links = links.child(button(pal, tr("Edit request and retry")).on_press(
            move |s: &mut Ui| {
                s.dashboard_prompt = rune::TextEdit::new(request.clone());
                s.new_goof();
            },
        ));
    }
    out.child(links.child(home(pal)))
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
            "You can pick up where you left off. Check Alerts for any pending approvals.",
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

pub(super) fn job_kind(job: &CreationRow) -> &'static str {
    if job.stage == JobStage::Answered {
        tr("Question")
    } else if job.mode == "revise" {
        tr("Change")
    } else {
        tr("Create")
    }
}

pub(super) fn stage_badge(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let (label, tone) = match job.stage {
        JobStage::Interpreting => (tr("Understanding"), Tone::Muted),
        JobStage::Brainstorming => (tr("Waiting for your answer"), Tone::Info),
        JobStage::AwaitingContract if question(job) => (tr("Waiting for your answer"), Tone::Info),
        JobStage::AwaitingContract if state.workbench.sending(job) => {
            (tr("Updating the plan…"), Tone::Muted)
        }
        JobStage::AwaitingContract
            if !state
                .input(&workbench::feedback_key(&job.id))
                .text
                .trim()
                .is_empty() =>
        {
            (tr("Editing the plan"), Tone::Info)
        }
        JobStage::AwaitingContract => (tr("Waiting for approval"), Tone::Info),
        JobStage::Accepting => (tr("Acceptance"), Tone::Muted),
        JobStage::Building => (tr("Building"), Tone::Muted),
        JobStage::Verifying => (tr("Checking"), Tone::Muted),
        JobStage::Done if installed(state, job).is_some_and(|g| job.matches_installation(g)) => {
            (tr("Ready"), Tone::Success)
        }
        JobStage::Done => (tr("Built"), Tone::Muted),
        JobStage::Answered => (tr("Answered"), Tone::Success),
        JobStage::Blocked => (tr("Needs choice"), Tone::Warning),
        JobStage::Failed => (tr("Failed"), Tone::Danger),
        JobStage::Cancelled => (tr("Cancelled"), Tone::Warning),
        JobStage::Interrupted => (tr("Interrupted"), Tone::Warning),
    };
    badge(pal, label, tone)
}
