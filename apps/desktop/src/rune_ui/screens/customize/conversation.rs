use rune::{TextStyle, Tx};

use super::*;
use crate::rune_ui::widgets::styled_area;

fn history(job: &CreationRow) -> Vec<(bool, &str)> {
    let mut turns = vec![(false, job.description.as_str())];
    if let Some(review) = job.result["review"].as_array() {
        for (i, turn) in review.iter().enumerate() {
            let Some(text) = turn["text"].as_str().filter(|s| !s.trim().is_empty()) else {
                continue;
            };
            let factory = turn["role"] == "assistant";
            if i != 0 || factory || text != job.description {
                turns.push((factory, text));
            }
        }
    }
    turns
}

pub(in crate::rune_ui::screens) fn conversation(p: &Pal, job: &CreationRow) -> El {
    let mut out = col().w_full().min_w(0.).gap(21.);
    for (factory, text) in history(job) {
        out = out.child(
            col()
                .w_full()
                .min_w(0.)
                .gap(5.)
                .child(txt(author(factory), 13., 590., 19.5, -0.15, p.text_muted))
                .child(body(text, p.text).w_full().wrap()),
        );
    }
    if job.stage == JobStage::Done {
        let mut plan = col()
            .w_full()
            .min_w(0.)
            .gap(10.)
            .child(surface::rule(p))
            .child(surface::subheading(p, tr("Approved plan")));
        if let Some(version) = job.result_text("version") {
            plan = plan.child(small(version, p.text_muted));
        }
        out = out.child(plan.child(plan::approved(p, job, Metrics::embedded())));
    }
    out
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

pub(super) fn exchange(p: &Pal, l: Metrics, prompt: &str, response: El) -> El {
    col()
        .w_full()
        .min_w(0.)
        .gap(if l.short { 18. } else { 27. })
        .role("region")
        .label(tr("Conversation"))
        .child(turn(p, l, false, paragraph(p, l, prompt), false))
        .child(turn(p, l, true, response, false))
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

pub(super) fn thread(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics, embedded: bool) -> El {
    let asking = question(job);
    let mut turns = history(job);
    let prompt = if asking && turns.last().is_some_and(|(factory, _)| *factory) {
        turns.pop().map(|(_, text)| text)
    } else {
        None
    };
    let gap = if l.small {
        19.
    } else if l.short {
        18.
    } else {
        27.
    };
    let mut thread = col()
        .w_full()
        .min_w(0.)
        .role("region")
        .label(tr("Conversation"));
    let mut messages = col().w_full().min_w(0.).gap(gap);
    let n = l.size(15., 14., 14.);
    for (index, &(factory, text)) in turns.iter().enumerate() {
        if (index == 0 && embedded) || (index > 0 && index + 2 < turns.len() && !embedded) {
            continue;
        }
        let mut content = paragraph(p, l, text);
        if !asking && factory && index + 1 == turns.len() {
            content = col()
                .min_w(0.)
                .w_full()
                .gap(16.)
                .child(content)
                .child(plan::proposal(state, p, job, l));
        }
        messages = messages.child(turn(p, l, factory, content, false));
    }
    let choices = job.result["review"]
        .as_array()
        .and_then(|turns| turns.last())
        .filter(|turn| turn["role"] == "assistant")
        .and_then(|turn| turn["choices"].as_array())
        .map(|choices| choices.iter().filter_map(Value::as_str).collect::<Vec<_>>())
        .unwrap_or_default();
    if let Some(prompt) = prompt {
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
            content = content.child(radios(state, p, job, l, &choices));
        }
        messages = messages.child(turn(p, l, true, content, true));
    }
    if !asking && !turns.last().is_some_and(|(factory, _)| *factory) {
        messages = messages.child(turn(p, l, true, plan::proposal(state, p, job, l), false));
    }
    thread = thread.child(messages);
    let mut reply = col()
        .w_full()
        .min_w(0.)
        .pl(if l.stacked { 0. } else { l.indent() });
    reply = reply.pt(if l.short { 17. } else { 23. }).child(editor(
        state,
        p,
        job,
        l,
        !choices.is_empty(),
    ));
    if turns.len() > 1 && !embedded {
        reply = reply.child(
            row()
                .pt(12.)
                .child(workbench::conversation_button(p, &job.id)),
        );
    }
    thread.child(reply)
}

fn radios(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics, choices: &[&str]) -> El {
    let key = workbench::feedback_key(&job.id);
    let custom = choices.len();
    let chosen = state
        .workbench
        .selected(&job.id)
        .or_else(|| (!state.input(&key).text.is_empty()).then_some(custom));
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
        .copied()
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
        let preset = if i == custom {
            String::new()
        } else {
            text.to_owned()
        };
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
        let mut caption = col().grow(1.).min_w(0.).gap(2.).child(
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
            .w_full()
            .wrap(),
        );
        if i == 0 {
            let note = tr("Recommended");
            item = item.description(note);
            caption = caption.child(small(note, p.text_accent).w_full().wrap().a11y_hidden());
        }
        let item = item
            .child(caption)
            .on_press(move |s: &mut Ui, tx: &mut Tx| {
                tx.instant();
                workbench::choose(s, &id, i, &preset, custom);
                if i == custom {
                    tx.focus(workbench::feedback_key(&id), false);
                }
            });
        if i > 0 {
            list = list.child(surface::rule(p));
        }
        list = list.child(item);
    }
    list
}

fn editor(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics, choices: bool) -> El {
    let id = job.id.clone();
    let key = workbench::feedback_key(&id);
    let asking = question(job);
    let edit = state.input(&key);
    let ready = !edit.text.trim().is_empty();
    let long = edit.text.trim().chars().count() > 2000;
    let sending = state.workbench.sending(job);
    let locked = sending
        || state.is_pending(&format!("creation-approve:{id}"))
        || state.is_pending(&format!("creation-cancel:{id}"));
    let n = if l.small { 13.5 } else { 14. };
    let (label, placeholder) = if asking {
        (
            tr("Your answer"),
            if choices {
                tr("Pick an answer to edit, or write your own…")
            } else {
                tr("Type your reply")
            },
        )
    } else {
        (
            tr("Ask for a change"),
            tr("Describe what you’d like to change…"),
        )
    };
    let editing = id.clone();
    let area = styled_area(
        edit,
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
    let mut out = col().w_full().min_w(0.).gap(16.).child(area);
    if !sending
        && job.stage == JobStage::Brainstorming
        && let Some(message) = job.error.as_deref()
    {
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
    if sending {
        return out.child(
            row()
                .gap(8.)
                .items_center()
                .child(waiting_dots(p, "creation-sending"))
                .child(body(tr("Working…"), p.text_muted)),
        );
    }
    if !asking && !ready {
        return out;
    }
    let enabled =
        ready && !long && !locked && !state.is_pending(&format!("creation-feedback:{id}"));
    let secondary = if asking {
        cancel(state, p, job)
    } else {
        let field = workbench::feedback_key(&id);
        muted(p, tr("Discard edit"))
            .key(format!("creation-discard:{id}"))
            .on_press(move |s: &mut Ui| {
                s.inputs.remove(&field);
            })
    };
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
            .child(secondary)
            .child(el().grow(1.))
            .child(send.on_press(move |s: &mut Ui| workbench::submit(s, &id))),
    )
}
