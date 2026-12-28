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
            rule = rule.child(
                small(tr("Requires permission for live use"), p.text_muted)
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

pub(super) fn sheet(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics) -> El {
    let asking = question(job);
    let brainstorm = job.stage == JobStage::Brainstorming;
    let pad = l.size(29., 22., 18.);
    let n = l.size(26., 23., 22.);
    let title = if brainstorm {
        job.result["draftPlan"]["name"]
            .as_str()
            .unwrap_or(tr("Your idea"))
    } else {
        plan_name(job).unwrap_or_else(|| {
            if job.mode == "revise" {
                tr("Change")
            } else {
                tr("Your idea")
            }
        })
    };
    let label = if asking {
        tr("Draft plan")
    } else {
        tr("Review the plan")
    };
    let mut body = col()
        .w_full()
        .min_w(0.)
        .px(pad)
        .py(l.size(27., 22., 18.))
        .child(
            row()
                .w_full()
                .min_w(0.)
                .items_center()
                .gap(9.)
                .child(glyph(Glyph::Work, 17., p.text_muted))
                .child(
                    txt(label, 13., 525., 19.5, -0.168, p.text_muted)
                        .min_w(0.)
                        .shrink()
                        .wrap(),
                ),
        )
        .child(el().h(if l.compact { 13. } else { 18. }))
        .child(
            txt(title, n, 605., 1.4 * n, -0.04 * n, p.text)
                .key("workbench-plan-title")
                .role("heading")
                .level(2)
                .w_full()
                .wrap(),
        )
        .child(el().h(if l.small { 16. } else { 21. }));
    let rules = col()
        .w_full()
        .min_w(0.)
        .gap(if l.small { 14. } else { 17. });
    let mut rules = if brainstorm {
        draft(rules, p, l, job)
    } else {
        contract(rules, p, l, job)
    };
    if asking {
        let answer = state.input(&workbench::feedback_key(&job.id)).text.trim();
        rules = rules.child(if state.workbench.sending(job) {
            line(p, l, Line::Waiting, tr("Updating the plan…"))
        } else if answer.is_empty() {
            line(p, l, Line::Waiting, tr("Waiting for your answer"))
        } else {
            line(
                p,
                l,
                Line::Rule(Glyph::Edit),
                &message("Your answer: {answer}", &[&answer]),
            )
        });
        if !brainstorm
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
    }
    body = body.child(rules);
    let overlay = if brainstorm {
        job.result["draftPlan"]["viewerOverlay"].as_bool()
    } else {
        job.viewer_overlay
    };
    if let Some(visible) = overlay {
        let text = if visible {
            tr(
                "This goof adds an overlay for viewers. After starting it, choose an OBS source in Studio or position it manually.",
            )
        } else {
            tr("Viewers won’t see an overlay.")
        };
        body = body
            .child(el().h(if l.small { 19. } else { 24. }))
            .child(surface::rule(p))
            .child(el().h(if l.small { 16. } else { 20. }))
            .child(line(p, l, Line::Overlay(visible), text));
    }
    let mut card = col()
        .w_full()
        .min_w(0.)
        .padding(1.)
        .radius(12.)
        .fill(p.layer1)
        .border(1., p.border_muted)
        .key("workbench-plan")
        .role("region")
        .label(label)
        .child(body);
    if !asking {
        card = card
            .child(surface::rule(p))
            .child(footer(state, p, job, l, pad));
    }
    card
}

fn footer(state: &Ui, p: &Pal, job: &CreationRow, l: Metrics, pad: f32) -> El {
    let id = job.id.clone();
    let revision = job.mode == "revise";
    let size = if l.small { 13. } else { 13.5 };
    let hint = if revision {
        tr(
            "If checks pass, the new version replaces the one in your Library. You decide when to run it.",
        )
    } else {
        tr(
            "If checks pass, the goof goes into your Library. You decide what it can access and when it runs.",
        )
    };
    let mut controls = actions().child(cancel(state, p, job)).child(el().grow(1.));
    if workbench::can_approve(state, &id) {
        let label = if revision {
            tr("Approve change")
        } else {
            tr("Approve & build")
        };
        controls = controls.child(
            primary(p, label, true, l.compact)
                .min_w(if l.compact { 0. } else { 140. })
                .key(format!("creation-approve:{id}"))
                .on_press(move |s: &mut Ui| s.creation_approve(&id)),
        );
    } else {
        let status = if state.workbench.sending(job)
            || state
                .input(&workbench::feedback_key(&id))
                .text
                .trim()
                .is_empty()
        {
            tr("Working…")
        } else {
            tr("Update or discard your edit first")
        };
        controls = controls.child(
            txt(status, 12.5, 450., 18., -0.168, p.text_muted)
                .min_w(0.)
                .shrink()
                .wrap(),
        );
    }
    col()
        .w_full()
        .min_w(0.)
        .px(pad)
        .pt(l.size(21., 22., 18.))
        .pb(l.size(23., 22., 18.))
        .fill(p.layer1.mix(p.bg_base, 0.42))
        .corners([0., 0., 11., 11.])
        .gap(if l.small { 16. } else { 23. })
        .child(
            txt(hint, size, 450., size * 1.55, -0.168, p.text_muted)
                .w_full()
                .wrap(),
        )
        .child(controls)
}
