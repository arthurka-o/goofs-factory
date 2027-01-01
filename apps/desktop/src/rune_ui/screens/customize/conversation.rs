use rune::{TextStyle, Tx};

use super::*;
use crate::rune_ui::widgets::styled_area;

fn history(job: &CreationRow) -> Vec<(bool, &str)> {
    let mut turns: Vec<_> = job.result["review"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|turn| {
            let text = turn["text"].as_str().filter(|s| !s.trim().is_empty())?;
            Some((turn["role"] == "assistant", text))
        })
        .collect();
    // Brainstorms and accepted alternatives already include the request; review-only jobs start with feedback.
    if !turns.contains(&(false, job.description.as_str())) {
        turns.insert(0, (false, job.description.as_str()));
    }
    if let Some(pending) = job.result_text("pendingAnswer") {
        turns.push((false, pending));
    }
    turns
}

fn author(factory: bool) -> &'static str {
    if factory {
        tr("Goofs Factory")
    } else {
        tr("You")
    }
}

fn paragraph(p: &Pal, l: Metrics, text: &str) -> El {
    let n = l.size(15., 14., 14.);
    txt(
        text,
        n,
        450.,
        n * 1.55,
        -0.014 * n,
        p.text.mix(p.text_muted, 0.27),
    )
    .w_full()
    .min_w(0.)
    .wrap()
}

fn messages(p: &Pal, l: Metrics, turns: &[(bool, &str)]) -> El {
    let mut list = col()
        .w_full()
        .min_w(0.)
        .gap(l.size(if l.short { 18. } else { 27. }, 21., 19.))
        .role("region")
        .label(tr("Conversation"));
    for (i, &(factory, text)) in turns.iter().enumerate() {
        list =
            list.child(turn(p, l, factory, paragraph(p, l, text), false).key(format!("turn-{i}")));
    }
    list
}

pub(super) fn exchange(p: &Pal, l: Metrics, prompt: &str, response: El) -> El {
    messages(p, l, &[(false, prompt)]).child(turn(p, l, true, response, false))
}

pub(super) fn transcript(p: &Pal, l: Metrics, job: &CreationRow, response: El) -> El {
    messages(p, l, &history(job)).child(turn(p, l, true, response, false))
}

fn turn(p: &Pal, l: Metrics, factory: bool, content: El, asking: bool) -> El {
    let h = if l.small { 25. } else { 30. };
    let n = if l.small { 13. } else { 13.5 };
    let avatar = if factory {
        surface::mark(if l.small { 25. } else { 31. })
    } else {
        row()
            .size(h, h)
            .radius(h / 2.)
            .fill(p.layer3.mix(p.layer4, 0.14))
            .justify_center()
            .items_center()
            .child(glyph(Glyph::Person, 17., p.icon_base))
    };
    row()
        .w_full()
        .min_w(0.)
        .items_start()
        .child(col().w(l.indent()).items_start().child(avatar))
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .shrink()
                .gap(if asking { 5. } else { 3. })
                .child(row().h(h).items_center().child(txt(
                    author(factory),
                    n,
                    595.,
                    n * 1.5,
                    -0.02 * n,
                    p.text.mix(p.text_muted, 0.3),
                )))
                .child(content),
        )
}

pub(super) fn review(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics, embedded: bool) -> El {
    let asking = question(job);
    let mut turns = history(job);
    if embedded {
        turns.remove(0);
    }
    if let Some(sent) = state.workbench.pending_reply(job) {
        turns.push((false, sent));
        return messages(p, l, &turns).child(turn(
            p,
            l,
            true,
            body(tr("Updating the plan…"), p.text_muted).w_full().wrap(),
            false,
        ));
    }
    let latest = if turns.last().is_some_and(|(factory, _)| *factory) {
        turns.pop().map(|(_, text)| text)
    } else {
        None
    };
    let mut list = messages(p, l, &turns);
    let n = l.size(15., 14., 14.);
    let choices = job.choices();
    if asking && let Some(prompt) = latest {
        let q = if prompt.chars().count() > 140 {
            n + 1.
        } else {
            l.size(23., 21., 20.)
        };
        let mut content = col()
            .w_full()
            .min_w(0.)
            .gap(if l.small { 9. } else { 13. })
            .child(
                txt(prompt, q, 595., q * 1.25, -0.035 * q, p.text)
                    .w_full()
                    .wrap()
                    .key("workbench-question")
                    .role("heading")
                    .level(2),
            );
        if !choices.is_empty() {
            content = content.child(radios(state, p, job, l, choices));
        }
        list = list.child(turn(p, l, true, content, true));
    } else if !asking {
        let mut content = col().w_full().min_w(0.).gap(14.);
        if let Some(text) = latest {
            content = content.child(paragraph(p, l, text));
        }
        content = content.child(plan::proposal(state, p, job, l));
        list = list.child(turn(p, l, true, content, false));
        if !state.inputs.contains_key(&workbench::feedback_key(&job.id)) {
            return list;
        }
    }
    list.child(
        col()
            .w_full()
            .min_w(0.)
            .key("reply-controls")
            .pl(if l.stacked { 0. } else { l.indent() })
            .child(editor(state, p, job, l)),
    )
}

fn radios(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics, choices: &[Value]) -> El {
    let key = workbench::feedback_key(&job.id);
    let descriptions = job
        .latest_reply()
        .and_then(|turn| turn["choiceDescriptions"].as_array());
    let custom = choices.len();
    let chosen = state.workbench.selected(&job.id);
    let h = if l.small {
        41.
    } else if l.short {
        40.
    } else {
        46.
    };
    let mut list = col()
        .w_full()
        .min_w(0.)
        .role("radiogroup")
        .label(tr("Your answer"));
    for (i, text) in choices
        .iter()
        .filter_map(Value::as_str)
        .chain([tr("Something else")])
        .enumerate()
    {
        let selected = chosen == Some(i);
        let ring = if selected {
            p.text_accent
        } else {
            p.icon_faint
        };
        let radio = row()
            .size(17., 17.)
            .radius(8.5)
            .items_center()
            .justify_center()
            .border(1., ring)
            .a11y_hidden()
            .children(selected.then(|| el().size(10., 10.).radius(5.).fill(ring)));
        let id = job.id.clone();
        let index = if i == custom {
            "other".to_string()
        } else {
            i.to_string()
        };
        let mut item = row()
            .w_full()
            .min_w(0.)
            .gap(12.)
            .min_h(if i == custom { h } else { h - 1. })
            .py(7.)
            .items_center()
            .hover(p.hover)
            .press(p.pressed)
            .clickable(p, text)
            .role("radio")
            .checked(selected)
            .key(format!("{key}.choice.{index}"))
            .disabled(
                state.workbench.sending(job) || state.is_pending(&format!("creation-cancel:{id}")),
            )
            .child(radio);
        let note = (i == 0).then(|| tr("Recommended"));
        let mut title = row()
            .w_full()
            .min_w(0.)
            .items_center()
            .gap(8.)
            .flex_wrap()
            .child(
                txt(
                    text,
                    14.,
                    if selected { 525. } else { 465. },
                    21.,
                    -0.168,
                    if selected {
                        p.text
                    } else {
                        p.text.mix(p.text_muted, 0.58)
                    },
                )
                .min_w(0.)
                .wrap(),
            );
        if let Some(note) = note {
            title = title.child(small(note, p.text_accent).a11y_hidden());
        }
        let mut caption = col().grow(1.).min_w(0.).gap(2.).child(title);
        let detail = descriptions
            .and_then(|rows| rows.get(i))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        if let Some(detail) = detail {
            caption = caption.child(small(detail, p.text_muted).w_full().wrap().a11y_hidden());
        }
        if note.is_some() || detail.is_some() {
            item = item.description(
                note.into_iter()
                    .chain(detail)
                    .collect::<Vec<_>>()
                    .join(". "),
            );
        }
        let item = item
            .child(caption)
            .on_press(move |s: &mut Ui, tx: &mut Tx| {
                tx.instant();
                workbench::choose(s, &id, i);
                if i == custom {
                    let field = workbench::feedback_key(&id);
                    tx.focus(field.clone(), false);
                    tx.scroll_into_view(field);
                }
            });
        if i > 0 {
            list = list.child(surface::rule(p));
        }
        list = list.child(item);
    }
    list
}

fn editor(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics) -> El {
    let id = job.id.clone();
    let key = workbench::feedback_key(&id);
    let asking = question(job);
    let answer = workbench::answer(state, job);
    let ready = !answer.is_empty();
    let long = answer.chars().count() > 2000;
    let locked = state.is_pending(&format!("creation-discard:{id}"))
        || state.is_pending(&format!("creation-approve:{id}"))
        || state.is_pending(&format!("creation-cancel:{id}"));
    let mut out = col().w_full().min_w(0.).gap(16.);
    let choices = job.choices();
    if choices.is_empty() || state.workbench.selected(&id) == Some(choices.len()) {
        let n = if l.small { 13.5 } else { 14. };
        let (label, placeholder) = if asking {
            (tr("Your answer"), tr("Type your reply"))
        } else {
            (
                tr("Ask for a change"),
                tr("Describe what you’d like to change…"),
            )
        };
        let editing = id.clone();
        let area = styled_area(
            state.input(&key),
            TextStyle::new(n, 450.).lh(n * 1.5).tracking(-0.168),
            if asking { 72. } else { 26. + 3. * n },
        )
        .key(key.clone())
        .w_full()
        .min_w(0.)
        .max_h(180.)
        .px(15.)
        .py(13.)
        .fill(p.layer1)
        .border(1., p.border_base)
        .radius(9.)
        .color(p.text)
        .placeholder(placeholder, p.text_faint)
        .role("textbox")
        .label(label)
        .focus_ring(1.5, 0., p.border_focus)
        .disabled(locked)
        .on_edit(move |s: &mut Ui| {
            workbench::pin(s, &editing);
            s.input_mut(&key)
        });
        out = out.child(area);
    }
    if let Some(message) = job.error.as_deref() {
        let message = if job.error_tag.as_deref() == Some("invalid_interpret") {
            tr("I couldn’t update the plan. Your answer is saved. Try sending it again.")
        } else {
            message
        };
        out = out.child(small(message, p.warning_fg).w_full().wrap().role("alert"));
    }
    if long {
        out = out.child(
            small(
                tr("Shorten your message to 2,000 characters."),
                p.warning_fg,
            )
            .w_full()
            .wrap(),
        );
    }
    let enabled =
        ready && !long && !locked && !state.is_pending(&format!("creation-feedback:{id}"));
    let secondary = if asking {
        cancel(state, p, job)
    } else {
        let field = workbench::feedback_key(&id);
        let discard = id.clone();
        let persisted = job.result_text("retryAnswer").is_some();
        let updated_at = job.updated_at;
        muted(p, tr("Discard edit"))
            .key(format!("creation-discard:{id}"))
            .disabled(locked)
            .on_press(move |s: &mut Ui| {
                if persisted {
                    s.dispatch(
                        format!("creation-discard:{discard}"),
                        crate::rune_ui::Command::KeepReviewedPlan {
                            job_id: discard.clone(),
                            updated_at,
                        },
                    );
                } else {
                    s.inputs.remove(&field);
                }
            })
    };
    let updated_at = job.updated_at;
    let mut send = primary(
        p,
        if asking {
            tr("Send answer")
        } else {
            tr("Update plan")
        },
        enabled,
        false,
    )
    .key(format!("creation-feedback:{id}"));
    if asking {
        send = send.child(glyph(
            Glyph::Arrow,
            16.,
            if enabled {
                p.text_contrast
            } else {
                p.text_faint
            },
        ));
    }
    out.child(
        actions()
            .key("reply-actions")
            .child(secondary)
            .child(el().grow(1.))
            .child(send.on_press(move |s: &mut Ui| workbench::submit(s, &id, updated_at))),
    )
}
