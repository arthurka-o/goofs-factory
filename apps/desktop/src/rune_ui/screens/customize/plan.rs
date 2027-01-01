use super::*;

enum Line {
    Rule(Glyph),
    Waiting,
    Overlay(bool),
    Removed,
}

fn line(p: &Pal, l: Metrics, kind: Line, text: &str) -> El {
    let (icon, size, n, ink, tint) = match kind {
        Line::Rule(icon) => (
            icon,
            18.,
            l.size(14.5, 14., 13.5),
            p.text.mix(p.text_muted, 0.25),
            p.text_muted,
        ),
        Line::Waiting => (
            Glyph::Help,
            17.,
            if l.small { 13.5 } else { 14. },
            p.text_muted,
            p.warning_fg,
        ),
        Line::Overlay(visible) => (
            if visible { Glyph::Layers } else { Glyph::Hide },
            17.,
            13.5,
            p.text.mix(p.text_muted, 0.71),
            p.text_muted,
        ),
        Line::Removed => (Glyph::Minus, 17., 13.5, p.warning_fg, p.warning_fg),
    };
    row()
        .w_full()
        .min_w(0.)
        .items_start()
        .gap(if l.small { 10. } else { 13. })
        .child(col().pt(3.).child(glyph(icon, size, tint)))
        .child(
            txt(
                text,
                n,
                450.,
                n * 1.57,
                if l.small { -0.084 } else { -0.168 },
                ink,
            )
            .grow(1.)
            .min_w(0.)
            .wrap(),
        )
}

fn draft(mut rules: El, p: &Pal, l: Metrics, job: &CreationRow) -> El {
    let summary = job.result["draftPlan"]["summary"].as_array();
    if let Some(lines) = summary.filter(|items| !items.is_empty()) {
        for (i, text) in lines.iter().filter_map(Value::as_str).enumerate() {
            rules = rules.child(line(
                p,
                l,
                Line::Rule(if i == 0 { Glyph::Chat } else { Glyph::Monitor }),
                text,
            ));
        }
    } else {
        rules = rules.child(line(p, l, Line::Rule(Glyph::Chat), &job.description));
        if let Some(review) = job.result["review"].as_array() {
            for turn in review.iter().filter(|turn| turn["role"] == "user") {
                if let Some(text) = turn["text"]
                    .as_str()
                    .filter(|text| *text != job.description)
                {
                    rules = rules.child(line(p, l, Line::Rule(Glyph::Turn), text));
                }
            }
        }
    }
    rules
}

fn contract(mut rules: El, p: &Pal, l: Metrics, job: &CreationRow) -> El {
    for (i, item) in job.active_items().enumerate() {
        let icon = if item.outward {
            Glyph::Lock
        } else if i == 0 {
            Glyph::Chat
        } else {
            Glyph::Monitor
        };
        let mut rule =
            col()
                .w_full()
                .min_w(0.)
                .gap(5.)
                .child(line(p, l, Line::Rule(icon), &item.text));
        if let Some(marker) = change_marker(job, &item.id) {
            rule = rule.child(row().pl(if l.small { 28. } else { 31. }).child(badge(
                p,
                marker,
                Tone::Info,
            )));
        }
        if item.outward {
            let permission = item
                .action
                .as_deref()
                .and_then(super::super::live::permission_detail)
                .map(|detail| message("Live permission needed: {}", &[&detail]))
                .unwrap_or_else(|| tr("Requires permission for live use").to_owned());
            rule = rule.child(
                small(&permission, p.text_muted)
                    .w_full()
                    .pl(if l.small { 28. } else { 31. })
                    .wrap(),
            );
        }
        rules = rules.child(rule);
    }
    for item in job.items.iter().filter(|i| i.status == "removed") {
        rules = rules.child(line(
            p,
            l,
            Line::Removed,
            &message("Removed: {}", &[&item.text]),
        ));
    }
    if let Some(direction) = job.visual_direction.as_deref() {
        rules = rules.child(
            col()
                .w_full()
                .min_w(0.)
                .gap(5.)
                .child(small(tr("Overlay design"), p.text_muted).w_full().wrap())
                .child(line(p, l, Line::Rule(Glyph::Edit), direction)),
        );
    }
    rules
}

fn overlay(p: &Pal, l: Metrics, visible: bool) -> El {
    line(
        p,
        l,
        Line::Overlay(visible),
        if visible {
            tr("Viewer overlay")
        } else {
            tr("Viewers won’t see an overlay.")
        },
    )
}

pub(super) fn proposal(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics) -> El {
    let mut plan = col()
        .w_full()
        .min_w(0.)
        .gap(14.)
        .child(surface::subheading(p, tr("Review the plan")));
    if l.stacked {
        plan = plan.child(card(state, p, job, l));
    } else if let Some(summary) = job
        .card_description
        .as_deref()
        .filter(|s| !job.active_items().any(|i| i.text.starts_with(*s)))
    {
        plan = plan.child(body(summary, p.text).w_full().wrap());
    }
    if job.mode == "revise" {
        plan = plan.child(
            small(
                tr("This replaces the Library version after checks pass."),
                p.text_muted,
            )
            .w_full()
            .wrap(),
        );
    }
    if state.inputs.contains_key(&workbench::feedback_key(&job.id)) {
        return plan;
    }
    let mut buttons = actions().gap(13.);
    if workbench::can_approve(state, &job.id) {
        let updated_at = job.updated_at;
        let id = job.id.clone();
        let label = if job.mode == "revise" {
            tr("Approve change")
        } else {
            tr("Approve & build")
        };
        buttons = buttons.child(
            primary(p, label, true, l.compact)
                .key(format!("creation-approve:{id}"))
                .on_press(move |s: &mut Ui| s.creation_approve(&id, updated_at)),
        );
    }
    let id = job.id.clone();
    let change = surface::secondary(p, tr("Request changes"), None)
        .key(format!("creation-edit:{id}"))
        .disabled(!workbench::can_approve(state, &id))
        .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
            workbench::pin(s, &id);
            let key = workbench::feedback_key(&id);
            s.input_mut(&key);
            tx.focus(key.clone(), true);
            tx.scroll_into_view(key);
        });
    plan.child(buttons.child(change).child(cancel(state, p, job)))
}

static STICKER: rune::Icon = rune::Icon {
    name: "gf-idea-sticker",
    view: 64.,
    body: r##"<g transform="rotate(-9 32 32)" stroke="#192139" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <rect x="12" y="12" width="42" height="46" rx="8" fill="#627df4"/>
    <rect x="9" y="6" width="42" height="46" rx="8" fill="#fbfcff"/>
    <rect x="14" y="11" width="32" height="29" rx="6" fill="#a5e9b5" stroke-width="2"/>
    <path d="M22 22v4m15-4v4" stroke-width="4"/><path d="M26 30q4 5 8 0M18 46h13m7 0h3" fill="none"/>
    <path d="M49 1l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" fill="#ffdb6b"/>
    </g>"##,
};

fn frame(p: &Pal, l: Metrics, label: &str, title: &str, busy: bool, details: El) -> El {
    let n = l.size(23., 21., 19.);
    let pad = l.size(22., 18., 15.);
    let border = if busy { p.border_focus } else { p.border_base };
    let header = row()
        .w_full()
        .min_w(0.)
        .gap(12.)
        .items_center()
        .child(rune::icon(&STICKER, if l.small { 42. } else { 53. }).a11y_hidden())
        .child(
            col()
                .grow(1.)
                .min_w(0.)
                .gap(3.)
                .child(
                    row()
                        .w_full()
                        .min_w(0.)
                        .gap(10.)
                        .items_center()
                        .child(small(label, p.text_muted).min_w(0.).wrap())
                        .children(busy.then(|| waiting_dots(p, "workbench-card-busy"))),
                )
                .child(
                    txt(title, n, 605., 1.24 * n, -0.037 * n, p.text)
                        .key("workbench-plan-title")
                        .role("heading")
                        .level(2)
                        .w_full()
                        .wrap(),
                ),
        );
    col()
        .w_full()
        .min_w(0.)
        .padding(4.)
        .radius(17.)
        .fill(p.layer1.mix(p.accent, if busy { 0.14 } else { 0.06 }))
        .border(1., border)
        .key("workbench-plan")
        .role("region")
        .label(label)
        .child(
            col()
                .w_full()
                .min_w(0.)
                .radius(13.)
                .border(1., p.border_muted)
                .fill(p.layer1)
                .padding(pad)
                .gap(pad * 0.8)
                .child(header)
                .child(surface::rule(p))
                .child(details),
        )
}

pub(super) fn starting(p: &Pal, l: Metrics, prompt: &str) -> El {
    frame(
        p,
        l,
        tr("Draft plan"),
        tr("Your idea"),
        true,
        body(prompt, p.text).w_full().wrap(),
    )
}

pub(super) fn card(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics) -> El {
    let busy = job.stage.is_active() || state.workbench.sending(job);
    let brainstorm = job.items.is_empty();
    let title = if job.mode == "revise"
        && let Some(goof) = installed(state, job)
    {
        &goof.name
    } else if brainstorm && job.mode == "create" {
        job.result["draftPlan"]["name"]
            .as_str()
            .unwrap_or_else(|| tr("Your idea"))
    } else {
        plan_name(job).unwrap_or_else(|| tr("Your idea"))
    };
    let label = if job.approved {
        tr("Approved plan")
    } else {
        tr("Draft plan")
    };
    let mut rules = col().w_full().min_w(0.).gap(14.);
    if brainstorm {
        rules = draft(rules, p, l, job);
    } else {
        rules = contract(rules, p, l, job);
    }
    let setup = match job.result_text("setup") {
        Some("tts") => Some(tr("Choose a voice in Settings before going live.")),
        Some("clip") => Some(tr("Attach your recording in Configure before going live.")),
        _ => None,
    };
    if let Some(text) = setup {
        rules = rules.child(line(p, l, Line::Rule(Glyph::Edit), text));
    }
    let answer = workbench::answer(state, job);
    if question(job) && !busy {
        rules = rules.child(if answer.is_empty() {
            line(p, l, Line::Waiting, tr("Waiting for your answer"))
        } else {
            line(
                p,
                l,
                Line::Rule(Glyph::Edit),
                &message("Your answer: {answer}", &[&answer]),
            )
        });
    }

    if !brainstorm
        && question(job)
        && answer.is_empty()
        && !state.workbench.sending(job)
        && crate::creation::service::ambiguous_reply(&job.result)
    {
        let job_id = job.id.clone();
        let updated_at = job.updated_at;
        let key = format!("creation-feedback:{job_id}");
        rules = rules.child(
            surface::link(p, tr("Keep the current plan"))
                .key(format!("keep-plan:{job_id}"))
                .disabled(state.is_pending(&key))
                .on_press(move |s: &mut Ui| {
                    workbench::pin(s, &job_id);
                    s.dispatch(
                        key.clone(),
                        crate::rune_ui::Command::KeepReviewedPlan {
                            job_id: job_id.clone(),
                            updated_at,
                        },
                    );
                }),
        );
    }
    let overlay = if brainstorm {
        job.result["draftPlan"]["viewerOverlay"].as_bool()
    } else {
        job.viewer_overlay
    };
    if let Some(visible) = overlay {
        rules = rules
            .child(surface::rule(p))
            .child(self::overlay(p, l, visible));
    }
    if let Some(version) = job.result_text("version") {
        rules = rules.child(small(version, p.text_muted));
    }
    frame(p, l, label, title, busy, rules)
}
