//! The Workbench: history of goof work and agent sessions, with a way back into unfinished jobs.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, col, el, row};

use crate::rune_ui::app::page_header;
use crate::rune_ui::model::{CreationRow, SessionRow};
use crate::rune_ui::theme::{BUBBLE, Pal, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, badge, button, divider, empty, neutral_button, section, status_dot, titled_card,
};
use crate::rune_ui::{Layout, Screen, Ui};

/// The Workbench screen: history on the left, selected entry on the right.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    if let Some(id) = state
        .workbench_selected
        .as_deref()
        .and_then(|k| k.strip_prefix("changes:"))
        && let Some(goof) = state.snapshot.goofs.iter().find(|g| g.id == id)
    {
        let target = goof.id.clone();
        let history = goof.id.clone();
        let header = page_header(
            pal,
            tr("Workbench"),
            &goof.name,
            vec![
                neutral_button(pal, tr("History")).on_press(move |s: &mut Ui| {
                    s.workbench_selected = s
                        .creation_for_goof(&history)
                        .map(|id| format!("creation:{id}"));
                }),
                neutral_button(pal, tr("Back to Studio")).on_press(move |s: &mut Ui| {
                    if s.focus.goof_id.as_ref() == Some(&target) {
                        s.goto(Screen::Studio);
                    } else {
                        s.open_goof(&target);
                    }
                }),
            ],
        );
        return col()
            .w_full()
            .h_full()
            .min_w(0.)
            .gap(8.)
            .child(header)
            .child(
                super::studio::changes(state, pal, goof)
                    .scroll(rune::ScrollSpec::default())
                    .min_h(0.)
                    .shrink()
                    .grow(1.),
            );
    }
    let mut jobs: Vec<&CreationRow> = state.snapshot.creation.iter().collect();
    jobs.sort_by_key(|job| std::cmp::Reverse(job.updated_at));
    let mut sessions: Vec<&SessionRow> = state.snapshot.sessions.iter().collect();
    sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));

    let selected = selected_key(state, &jobs, &sessions);
    let header = page_header(
        pal,
        tr("Workbench"),
        &message(
            "{} work items and {} sessions saved in this profile",
            &[&jobs.len(), &sessions.len()],
        ),
        vec![button(pal, tr("New goof")).on_press(|s: &mut Ui| s.goto(Screen::Dashboard))],
    );
    let history = history_list(state, pal, &jobs, &sessions, selected.as_deref());
    let detail = detail_pane(state, pal, &jobs, &sessions, selected.as_deref());
    let body = if layout.narrow() {
        col()
            .w_full()
            .min_w(0.0)
            .min_h(0.0)
            .gap(10.0)
            .child(history.max_h(240.0))
            .child(detail.grow(1.0).min_h(0.0))
    } else {
        row()
            .w_full()
            .h_full()
            .min_w(0.0)
            .min_h(0.0)
            .gap(10.0)
            .items_start()
            .child(history.w(290.0).shrink().h_full().min_h(0.0))
            .child(detail.grow(1.0).min_w(0.0).h_full().min_h(0.0))
    };
    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(8.0)
        .child(header)
        .child(body.grow(1.0).min_h(0.0))
}

fn selected_key(state: &Ui, jobs: &[&CreationRow], sessions: &[&SessionRow]) -> Option<String> {
    if let Some(selected) = state.workbench_selected.as_deref() {
        if let Some(id) = selected.strip_prefix("creation:")
            && jobs.iter().any(|job| job.id == id)
        {
            return Some(selected.to_string());
        }
        if let Some(id) = selected.strip_prefix("session:")
            && sessions.iter().any(|session| session.id == id)
        {
            return Some(selected.to_string());
        }
    }
    jobs.first()
        .map(|job| format!("creation:{}", job.id))
        .or_else(|| {
            sessions
                .first()
                .map(|session| format!("session:{}", session.id))
        })
}

fn history_list(
    state: &Ui,
    pal: &Pal,
    jobs: &[&CreationRow],
    sessions: &[&SessionRow],
    selected: Option<&str>,
) -> El {
    let mut out = col()
        .w_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(4.0)
        .padding(8.0)
        .radius(ROW_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_muted)
        .scroll(rune::ScrollSpec::default());
    out = out.child(section(pal, tr("RECENT WORK")));
    if jobs.is_empty() {
        out = out.child(
            text(tr("Nothing has been started yet."))
                .font(UI_SMALL)
                .color(pal.text_muted),
        );
    }
    for job in jobs {
        let key = format!("creation:{}", job.id);
        let is_selected = selected == Some(key.as_str());
        let generated = job
            .name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(|name| snippet(name, 56));
        let title = generated.unwrap_or_else(|| snippet(&job.description, 56));
        let display = if title.is_empty() {
            tr("Untitled work").to_string()
        } else {
            title.clone()
        };
        let id = job.id.clone();
        let mode = mode_label(&job.mode);
        let detail = match job.result_text("version") {
            Some(version) if job.stage == "done" => format!("{mode} · {version}"),
            _ => mode.to_string(),
        };
        let row = col()
            .w_full()
            .min_w(0.0)
            .gap(3.0)
            .padding(7.0)
            .radius(ROW_RADIUS)
            .fill(if is_selected { pal.layer2 } else { pal.layer1 })
            .child(
                row().w_full().min_w(0.0).gap(5.0).items_center().child(
                    text(display.clone())
                        .font(if is_selected { UI_MED } else { UI })
                        .color(if is_selected {
                            pal.text
                        } else {
                            pal.text_muted
                        })
                        .grow(1.0)
                        .min_w(0.0)
                        .truncate(),
                ),
            )
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .gap(5.0)
                    .items_center()
                    .flex_wrap()
                    .child(badge(pal, stage_label(&job.stage), stage_tone(&job.stage)))
                    .child(text(detail).font(UI_SMALL).color(pal.text_muted))
                    .child(el().grow(1.0))
                    .child(
                        text(age_label(state.now, job.updated_at))
                            .font(UI_SMALL)
                            .color(pal.text_faint),
                    ),
            )
            .hover(pal.hover)
            .press(pal.pressed)
            .checked(is_selected)
            .clickable(pal, message("Open work: {display}", &[&display]))
            .on_press(move |s: &mut Ui| s.workbench_select_job(&id));
        out = out.child(row);
    }
    out = out
        .child(divider(pal))
        .child(section(pal, tr("AGENT SESSIONS")));
    if sessions.is_empty() {
        out = out.child(
            text(tr(
                "Build sessions appear here after a goof is created or changed.",
            ))
            .font(UI_SMALL)
            .color(pal.text_muted)
            .wrap(),
        );
    }
    for session in sessions {
        let key = format!("session:{}", session.id);
        let is_selected = selected == Some(key.as_str());
        let title = snippet(&session.title, 48);
        let display = if title.is_empty() {
            tr("Untitled session").to_string()
        } else {
            title.clone()
        };
        let id = session.id.clone();
        let row = col()
            .w_full()
            .min_w(0.0)
            .gap(3.0)
            .padding(7.0)
            .radius(ROW_RADIUS)
            .fill(if is_selected { pal.layer2 } else { pal.layer1 })
            .child(
                text(display.clone())
                    .font(if is_selected { UI_MED } else { UI })
                    .color(if is_selected {
                        pal.text
                    } else {
                        pal.text_muted
                    })
                    .w_full()
                    .min_w(0.0)
                    .truncate(),
            )
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .gap(5.0)
                    .items_center()
                    .flex_wrap()
                    .child(badge(pal, tr(&session.kind), Tone::Muted))
                    .child(badge(
                        pal,
                        tr(&session.status),
                        session_tone(&session.status),
                    ))
                    .child(el().grow(1.0))
                    .child(
                        text(age_label(state.now, session.updated_at))
                            .font(UI_SMALL)
                            .color(pal.text_faint),
                    ),
            )
            .hover(pal.hover)
            .press(pal.pressed)
            .checked(is_selected)
            .clickable(pal, message("Open session: {display}", &[&display]))
            .on_press(move |s: &mut Ui| s.workbench_select_session(&id));
        out = out.child(row);
    }
    out
}

fn detail_pane(
    state: &Ui,
    pal: &Pal,
    jobs: &[&CreationRow],
    sessions: &[&SessionRow],
    selected: Option<&str>,
) -> El {
    let content = if let Some(key) = selected {
        if let Some(id) = key.strip_prefix("creation:")
            && let Some(job) = jobs.iter().find(|job| job.id == id)
        {
            super::customize::detail(state, pal, job)
        } else if let Some(id) = key.strip_prefix("session:")
            && let Some(session) = sessions.iter().find(|session| session.id == id)
        {
            session_detail(state, pal, session)
        } else {
            empty(pal, tr("That item is no longer available."))
        }
    } else {
        empty(
            pal,
            tr("Nothing in the Workbench yet. Ask for a goof on the Dashboard."),
        )
    };
    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .scroll(rune::ScrollSpec::default())
        .child(content.max_w(760.0).w_full().min_w(0.0))
}

fn session_detail(state: &Ui, pal: &Pal, session: &SessionRow) -> El {
    let mut out = titled_card(pal, tr("Agent session"), Some(&session.title));
    let mut meta = row()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .items_center()
        .flex_wrap()
        .child(badge(pal, tr(&session.kind), Tone::Muted))
        .child(badge(
            pal,
            tr(&session.status),
            session_tone(&session.status),
        ))
        .child(
            text(message(
                "Updated {}",
                &[&age_label(state.now, session.updated_at)],
            ))
            .font(UI_SMALL)
            .color(pal.text_muted),
        );
    if let Some(model) = session.model.as_deref() {
        meta = meta.child(text(model).font(UI_SMALL).color(pal.text_muted));
    }
    out = out.child(meta);
    let focused = state.focus.session_id.as_deref() == Some(session.id.as_str());
    if !focused {
        let id = session.id.clone();
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .child(el().grow(1.0))
                .child(
                    button(pal, tr("Load transcript"))
                        .on_press(move |s: &mut Ui| s.workbench_select_session(&id)),
                ),
        );
        return out;
    }
    out = out.child(section(pal, tr("TRANSCRIPT")));
    if state.snapshot.messages.is_empty() {
        out = out.child(status_dot(
            pal,
            tr("No messages were saved for this session."),
            Tone::Muted,
        ));
    }
    for message in state.snapshot.messages.iter().take(80) {
        let tone = match message.role.as_str() {
            "user" => Tone::Info,
            "assistant" => Tone::Success,
            _ => Tone::Muted,
        };
        let mut bubble = col()
            .w_full()
            .min_w(0.0)
            .gap(3.0)
            .padding(8.0)
            .radius(ROW_RADIUS)
            .fill(pal.layer2)
            .border(1.0, pal.border_muted)
            .child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .gap(6.0)
                    .items_center()
                    .child(badge(pal, tr(&message.role), tone))
                    .child(el().grow(1.0))
                    .child(
                        text(age_label(state.now, message.created_at))
                            .font(UI_SMALL)
                            .color(pal.text_faint),
                    ),
            )
            .child(
                text(message.content.clone())
                    .font(BUBBLE)
                    .color(pal.text)
                    .w_full()
                    .min_w(0.0)
                    .wrap(),
            );
        if message.content.trim().is_empty() {
            bubble = bubble.child(status_dot(pal, tr("Empty message"), Tone::Muted));
        }
        out = out.child(bubble);
    }
    if let Some(goof_id) = session.goof_id.clone() {
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .child(el().grow(1.0))
                .child(
                    neutral_button(pal, tr("Open goof"))
                        .on_press(move |s: &mut Ui| s.open_goof(&goof_id)),
                ),
        );
    }
    out
}

fn mode_label(mode: &str) -> &'static str {
    if mode == "revise" {
        tr("Change")
    } else {
        tr("Create")
    }
}

fn stage_label(stage: &str) -> &'static str {
    match stage {
        "interpreting" => tr("Understanding"),
        "brainstorming" => tr("Ideas"),
        "awaiting_contract" => tr("Review"),
        "accepting" => tr("Acceptance"),
        "building" => tr("Building"),
        "verifying" => tr("Checking"),
        "done" => tr("Ready"),
        "answered" => tr("Answered"),
        "blocked" => tr("Needs choice"),
        "failed" => tr("Failed"),
        "cancelled" => tr("Cancelled"),
        "interrupted" => tr("Interrupted"),
        _ => tr("Working"),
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

fn session_tone(status: &str) -> Tone {
    match status {
        "done" | "completed" | "complete" => Tone::Success,
        "failed" | "error" => Tone::Danger,
        "running" | "active" => Tone::Info,
        _ => Tone::Muted,
    }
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
        return "recently".to_string();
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
