//! Creation history and the current conversation.

use std::collections::HashMap;

use rune::{El, ScrollSpec, TextEdit, col, el, row};

use super::customize;
use crate::creation::{jobs::JobStage, service::requires_answer};
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::model::CreationRow;
use crate::rune_ui::surface::{self, Glyph, body, glyph, small, txt};
use crate::rune_ui::theme::Pal;
use crate::rune_ui::widgets::Clickable;
use crate::rune_ui::{Layout, Screen, Ui};

enum Dialog {
    Recent,
    Conversation(String),
}

#[derive(Default)]
struct Answers {
    selected: Option<usize>,
    edits: HashMap<usize, TextEdit>,
}

struct PendingAnswer {
    updated_at: i64,
    text: String,
    choices: Option<Answers>,
}

#[derive(Default)]
pub struct Workbench {
    dialog: Option<Dialog>,
    answers: HashMap<String, Answers>,
    sent: HashMap<String, PendingAnswer>,
}

impl Workbench {
    pub fn is_open(&self) -> bool {
        self.dialog.is_some()
    }

    pub fn close(&mut self) {
        self.dialog = None;
    }

    pub fn feedback_failed(&mut self, id: &str, inputs: &mut HashMap<String, TextEdit>) {
        if let Some(sent) = self.sent.remove(id) {
            inputs.insert(feedback_key(id), TextEdit::new(sent.text));
            if let Some(choices) = sent.choices {
                self.answers.insert(id.to_owned(), choices);
            }
        }
    }

    pub fn restore_replies(
        &mut self,
        jobs: &[CreationRow],
        inputs: &mut HashMap<String, TextEdit>,
    ) {
        for job in jobs {
            if job.stage != JobStage::Brainstorming || self.sending(job) {
                continue;
            }
            if let Some(text) = job.result_text("retryAnswer")
                && let std::collections::hash_map::Entry::Vacant(field) =
                    inputs.entry(feedback_key(&job.id))
            {
                // A cleared field is an edit too. Only seed an absent draft after a send or restart.
                field.insert(TextEdit::new(text.to_owned()));
                if let Some(choices) = self.sent.remove(&job.id).and_then(|sent| sent.choices) {
                    self.answers.insert(job.id.clone(), choices);
                }
            }
        }
    }

    pub(super) fn selected(&self, id: &str) -> Option<usize> {
        self.answers.get(id)?.selected
    }

    pub(super) fn sending(&self, job: &CreationRow) -> bool {
        self.sent
            .get(&job.id)
            .is_some_and(|sent| sent.updated_at == job.updated_at)
    }
}

pub(super) fn feedback_key(id: &str) -> String {
    format!("creation.feedback.{id}")
}

pub(super) fn choose(state: &mut Ui, id: &str, index: usize, preset: &str, custom: usize) {
    pin(state, id);
    let key = feedback_key(id);
    let answers = state.workbench.answers.entry(id.to_owned()).or_default();
    let previous = answers.selected.unwrap_or(custom);
    answers.selected = Some(index);
    if previous != index {
        let old = state.inputs.remove(&key).unwrap_or_default();
        answers.edits.insert(previous, old);
        let edit = answers
            .edits
            .remove(&index)
            .unwrap_or_else(|| TextEdit::new(preset.to_owned()));
        state.inputs.insert(key, edit);
    }
}

// Background jobs can move to the front of Recent work while the streamer is editing.
pub(super) fn pin(state: &mut Ui, id: &str) {
    if state.screen == Screen::Workbench && state.workbench_selected.is_none() {
        state.workbench_select_job(id);
    }
}

pub(super) fn submit(state: &mut Ui, id: &str) {
    let Some(job) = state.creation_job(id) else {
        return;
    };
    let text = state.input_text(&feedback_key(id));
    if state.workbench.sending(job)
        || state.is_pending(&format!("creation-feedback:{id}"))
        || text.trim().is_empty()
        || text.trim().chars().count() > 2000
    {
        return;
    }
    let updated_at = job.updated_at;
    state.workbench.sent.retain(|key, sent| {
        state
            .snapshot
            .creation
            .iter()
            .any(|job| job.id == *key && job.updated_at == sent.updated_at)
    });
    let choices = state.workbench.answers.remove(id);
    // A settled command can precede the revised snapshot. Keep the old plan locked until it changes.
    state.workbench.sent.insert(
        id.to_owned(),
        PendingAnswer {
            updated_at,
            text,
            choices,
        },
    );
    state.creation_feedback(id);
}

pub fn can_approve(state: &Ui, id: &str) -> bool {
    state.creation_job(id).is_some_and(|job| {
        job.stage == JobStage::AwaitingContract
            && !requires_answer(&job.result)
            && !state.workbench.sending(job)
            && state.input(&feedback_key(id)).text.trim().is_empty()
            && !state.is_pending(&format!("creation-approve:{id}"))
            && !state.is_pending(&format!("creation-cancel:{id}"))
    })
}

fn selected(state: &Ui) -> Option<&CreationRow> {
    // If an installation disappears while its thread is open, stay on that goof's history.
    if let Some(target) = state
        .workbench_selected
        .as_deref()
        .and_then(|key| key.strip_prefix("changes:"))
    {
        return state
            .snapshot
            .creation
            .iter()
            .filter(|job| job.goof_id.as_deref() == Some(target))
            .max_by_key(|job| (job.created_at, &job.id));
    }
    state
        .workbench_selected
        .as_deref()
        .and_then(|key| key.strip_prefix("creation:"))
        .and_then(|id| state.creation_job(id))
        .or_else(|| {
            state
                .snapshot
                .creation
                .iter()
                .max_by_key(|job| job.updated_at)
        })
}

pub fn view(state: &Ui, p: &Pal, l: Layout) -> El {
    let mut actions = row().gap(if l.width <= 650. { 8. } else { 18. });
    let changes = state
        .workbench_selected
        .as_deref()
        .and_then(|k| k.strip_prefix("changes:"))
        .and_then(|id| state.snapshot.goofs.iter().find(|g| g.id == id));
    if let Some(goof) = changes {
        let target = goof.id.clone();
        let history = goof.id.clone();
        actions = actions
            .child(
                surface::tool(p, Glyph::Clock, tr("History")).on_press(move |s: &mut Ui| {
                    s.workbench_selected = s
                        .creation_for_goof(&history)
                        .map(|id| format!("creation:{id}"));
                }),
            )
            .child(
                surface::secondary(p, tr("Back to Studio"), Some(Glyph::Back)).on_press(
                    move |s: &mut Ui| {
                        if s.focus.goof_id.as_ref() == Some(&target) {
                            s.goto(Screen::Studio);
                        } else {
                            s.open_goof(&target);
                        }
                    },
                ),
            );
    } else {
        if !state.snapshot.creation.is_empty() {
            actions = actions.child(
                surface::tool(p, Glyph::Clock, tr("Recent work"))
                    .key("workbench-recent")
                    .child(glyph(Glyph::Down, 13., p.text_muted))
                    .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                        tx.instant();
                        s.workbench.dialog = Some(Dialog::Recent)
                    }),
            );
        }
        actions = actions.child(
            surface::secondary(p, tr("New goof"), Some(Glyph::Plus))
                .key("workbench-new")
                .on_press(Ui::new_goof),
        );
    }
    let page = surface::page(l).child(surface::header(p, l, tr("Workbench"), actions));
    let scroll = col()
        .w_full()
        .min_w(0.)
        .min_h(0.)
        .grow(1.)
        .shrink()
        .items_center()
        .scroll(ScrollSpec::default())
        .py(30.);
    if let Some(goof) = changes {
        let revision = state
            .snapshot
            .creation
            .iter()
            .filter(|job| job.mode == "revise" && job.goof_id.as_ref() == Some(&goof.id))
            .max_by_key(|job| (job.created_at, &job.id));
        if let Some(job) = revision.filter(|job| job.stage == JobStage::AwaitingContract)
            && !state
                .snapshot
                .candidates
                .iter()
                .any(|c| c.goof_id == goof.id && c.status == "ready")
        {
            return page.child(customize::review(state, p, job, l));
        }
        return page.child(
            scroll.key(format!("workbench-changes:{}", goof.id)).child(
                col()
                    .w_full()
                    .max_w(1060.)
                    .min_w(0.)
                    .gap(18.)
                    .child(surface::subheading(p, &goof.name))
                    .child(super::studio::changes(state, p, goof)),
            ),
        );
    }
    if let Some(title) = &state.creating_title {
        return page.child(
            scroll
                .child(surface::subheading(p, title))
                .child(body(tr("Understanding your request…"), p.text_muted)),
        );
    }
    let Some(job) = selected(state) else {
        return page.child(
            scroll.child(
                body(
                    tr("Describe your idea on Home, then review and approve it here."),
                    p.text_muted,
                )
                .w_full()
                .max_w(420.)
                .wrap(),
            ),
        );
    };
    if matches!(
        job.stage,
        JobStage::Brainstorming | JobStage::AwaitingContract
    ) {
        return page.child(customize::review(state, p, job, l));
    }
    page.child(
        scroll
            .key(format!(
                "workbench-detail:{}:{}",
                job.id,
                job.stage.as_str()
            ))
            .child(
                customize::detail(state, p, job)
                    .w_full()
                    .max_w(760.)
                    .min_w(0.),
            ),
    )
}

pub(super) fn conversation_button(p: &Pal, id: &str) -> El {
    let id = id.to_owned();
    let label = tr("Full conversation");
    row()
        .min_h(28.)
        .min_w(0.)
        .gap(6.)
        .items_center()
        .radius(5.)
        .hover(p.hover)
        .press(p.pressed)
        .clickable(p, label)
        .key("workbench-conversation")
        .child(glyph(Glyph::Clock, 15., p.text_muted))
        .child(
            txt(label, 12.5, 540., 16.25, -0.168, p.text_muted)
                .min_w(0.)
                .shrink()
                .wrap(),
        )
        .on_press(move |s: &mut Ui| s.workbench.dialog = Some(Dialog::Conversation(id.clone())))
}

pub fn overlay(root: El, state: &Ui, p: &Pal, l: Layout) -> El {
    let (title, list) = match &state.workbench.dialog {
        Some(Dialog::Recent) => (tr("Recent work"), history_list(state, p)),
        Some(Dialog::Conversation(id)) => {
            let Some(job) = state.creation_job(id) else {
                return root;
            };
            (tr("Conversation"), customize::conversation(p, job))
        }
        None => return root,
    };
    let dialog = col()
        .key("workbench-dialog")
        .role("dialog")
        .label(title)
        .w((l.width - 32.).clamp(200., 560.))
        .padding(21.)
        .gap(16.)
        .radius(12.)
        .fill(p.layer1)
        .border(1., p.border_base)
        .modal_tx(true, |s: &mut Ui, _| s.workbench.close())
        .child(
            row()
                .w_full()
                .items_center()
                .gap(8.)
                .child(surface::subheading(p, title).grow(1.))
                .child(
                    surface::icon_button(p, Glyph::Close, tr("Close"))
                        .key("workbench-close")
                        .autofocus()
                        .on_press(|s: &mut Ui| s.workbench.close()),
                ),
        )
        .child(
            list.key("workbench-dialog-list")
                .scroll(ScrollSpec::default())
                .max_h((l.height - 140.).max(40.)),
        );
    root.child(
        col()
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .items_center()
            .justify_center()
            .fill(p.scrim)
            .child(dialog),
    )
}

fn history_list(state: &Ui, p: &Pal) -> El {
    let mut jobs: Vec<_> = state.snapshot.creation.iter().collect();
    jobs.sort_by_key(|job| std::cmp::Reverse(job.updated_at));
    let current = selected(state).map(|job| &job.id);
    let mut out = col().w_full().min_w(0.).gap(3.).padding(3.);
    for job in jobs {
        let active = Some(&job.id) == current;
        let name = customize::plan_name(job).unwrap_or(&job.description);
        let title = snippet(name, 70);
        let display = if title.is_empty() {
            tr("Untitled work")
        } else {
            &title
        };
        let id = job.id.clone();
        let (mode, _) = customize::job_titles(job);
        let detail = match job.result_text("version") {
            Some(version) if job.stage == JobStage::Done => format!("{mode} · {version}"),
            _ => mode.to_string(),
        };
        let info = row()
            .w_full()
            .min_w(0.)
            .gap(8.)
            .flex_wrap()
            .items_center()
            .child(customize::stage_badge(state, p, job))
            .child(small(detail, p.text_muted).min_w(0.).wrap())
            .child(el().grow(1.))
            .child(small(age_label(state.now, job.updated_at), p.text_faint));
        let mut item = col()
            .w_full()
            .min_w(0.)
            .gap(6.)
            .padding(11.)
            .radius(8.)
            .fill(if active { p.layer3 } else { p.layer1 })
            .hover(p.hover)
            .press(p.pressed)
            .checked(active)
            .clickable(p, message("Open work: {display}", &[&display]))
            .key(format!("workbench-job:{id}"))
            .child(txt(display, 14., 560., 21., -0.168, p.text).w_full().wrap());
        if job.mode == "revise" && name != job.description {
            item = item.child(
                small(snippet(&job.description, 100), p.text_muted)
                    .w_full()
                    .wrap(),
            );
        }
        out = out.child(
            item.child(info)
                .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                    tx.instant();
                    s.workbench.close();
                    s.workbench_select_job(&id);
                }),
        );
    }
    out
}
fn snippet(value: &str, max: usize) -> String {
    let clean = value.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= max {
        return clean;
    }
    let cut: String = clean.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", cut.trim_end())
}

fn age_label(now: f64, at_ms: i64) -> String {
    let now_ms = (now * 1000.0) as i64;
    if now_ms <= 0 || at_ms <= 0 {
        return tr("recently").to_string();
    }
    let delta_ms = now_ms.saturating_sub(at_ms);
    let seconds = delta_ms.max(0) / 1000;
    if seconds < 60 {
        tr("just now").to_string()
    } else if seconds < 3600 {
        message("{}m ago", &[&(seconds / 60)])
    } else if seconds < 86_400 {
        message("{}h ago", &[&(seconds / 3600)])
    } else {
        message("{}d ago", &[&(seconds / 86_400)])
    }
}
