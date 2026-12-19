//! The Workbench: history of goof work and agent sessions, with a way back into unfinished jobs.

use rune::{El, col, el, row, text};
use serde_json::Value;

use crate::rune_ui::app::page_header;
use crate::rune_ui::model::{CreationRow, SessionRow};
use crate::rune_ui::theme::{BUBBLE, Pal, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, badge, button, divider, empty, neutral_button, prose, section, status_dot,
    titled_card,
};
use crate::rune_ui::{Layout, Screen, Ui};

/// The Workbench screen: history on the left, selected entry on the right.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let mut jobs: Vec<&CreationRow> = state.snapshot.creation.iter().collect();
    jobs.sort_by_key(|job| std::cmp::Reverse(job.updated_at));
    let mut sessions: Vec<&SessionRow> = state.snapshot.sessions.iter().collect();
    sessions.sort_by_key(|session| std::cmp::Reverse(session.updated_at));

    let selected = selected_key(state, &jobs, &sessions);
    let header = page_header(
        pal,
        "Workbench",
        &format!(
            "{} work items and {} sessions saved in this profile",
            jobs.len(),
            sessions.len()
        ),
        vec![button(pal, "New goof").on_press(|s: &mut Ui| s.goto(Screen::Dashboard))],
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
            .min_w(0.0)
            .min_h(0.0)
            .gap(10.0)
            .items_start()
            .child(history.w(290.0).shrink())
            .child(detail.grow(1.0).min_w(0.0))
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
    out = out.child(section(pal, "RECENT WORK"));
    if jobs.is_empty() {
        out = out.child(
            text("Nothing has been started yet.")
                .font(UI_SMALL)
                .color(pal.text_muted),
        );
    }
    for job in jobs {
        let key = format!("creation:{}", job.id);
        let is_selected = selected == Some(key.as_str());
        let title = snippet(&job.description, 56);
        let display = if title.is_empty() {
            "Untitled work".to_string()
        } else {
            title.clone()
        };
        let id = job.id.clone();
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
                    .child(
                        text(mode_label(&job.mode))
                            .font(UI_SMALL)
                            .color(pal.text_muted),
                    )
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
            .clickable(pal, format!("Open work: {display}"))
            .on_press(move |s: &mut Ui| s.workbench_select_job(&id));
        out = out.child(row);
    }
    out = out
        .child(divider(pal))
        .child(section(pal, "AGENT SESSIONS"));
    if sessions.is_empty() {
        out = out.child(
            text("Build sessions appear here after a goof is created or changed.")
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
            "Untitled session".to_string()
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
                    .child(badge(pal, &session.kind, Tone::Muted))
                    .child(badge(pal, &session.status, session_tone(&session.status)))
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
            .clickable(pal, format!("Open session: {display}"))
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
    let Some(key) = selected else {
        return empty(
            pal,
            "Nothing in the Workbench yet. Ask for a goof on the Dashboard.",
        );
    };
    if let Some(id) = key.strip_prefix("creation:")
        && let Some(job) = jobs.iter().find(|job| job.id == id)
    {
        return job_detail(state, pal, job);
    }
    if let Some(id) = key.strip_prefix("session:")
        && let Some(session) = sessions.iter().find(|session| session.id == id)
    {
        return session_detail(state, pal, session);
    }
    empty(pal, "That item is no longer available.")
}

fn job_detail(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let title = if job.mode == "revise" {
        "Change request"
    } else {
        "Goof creation"
    };
    let description = if job.description.trim().is_empty() {
        "No description saved.".to_string()
    } else {
        job.description.clone()
    };
    let mut out = titled_card(pal, title, Some(&description));
    let mut meta = row()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .items_center()
        .flex_wrap()
        .child(badge(pal, stage_label(&job.stage), stage_tone(&job.stage)))
        .child(badge(pal, mode_label(&job.mode), Tone::Muted))
        .child(
            text(format!("Updated {}", age_label(state.now, job.updated_at)))
                .font(UI_SMALL)
                .color(pal.text_muted),
        );
    if let Some(goof_id) = job.goof_id.as_deref() {
        meta = meta.child(
            text(format!("Goof {goof_id}"))
                .font(UI_SMALL)
                .color(pal.text_muted),
        );
    }
    out = out.child(meta);
    if let Some(hint) = stage_hint(&job.stage) {
        out = out.child(status_dot(pal, hint, stage_tone(&job.stage)));
    }
    if let Some(error) = job.error.as_deref() {
        out = out.child(
            text(error.to_string())
                .font(UI_SMALL)
                .color(pal.danger_fg)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    }
    for key in ["summary", "reply", "reason", "missing", "buildable"] {
        if let Some(value) = result_text(&job.result, key) {
            out = out.child(section(pal, result_label(key)));
            out = out.child(prose(pal, value));
        }
    }
    let active: Vec<_> = job.active_items().collect();
    if !active.is_empty() {
        out = out.child(section(pal, "BEHAVIOUR SENTENCES"));
        for (index, item) in active.iter().enumerate() {
            out = out.child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .gap(6.0)
                    .items_start()
                    .child(
                        text(format!("{}", index + 1))
                            .font(UI_SMALL)
                            .color(pal.text_faint)
                            .shrink(),
                    )
                    .child(
                        text(item.text.clone())
                            .font(UI_SMALL)
                            .color(pal.text)
                            .grow(1.0)
                            .min_w(0.0)
                            .wrap(),
                    ),
            );
        }
    }
    let removed: Vec<_> = job
        .items
        .iter()
        .filter(|item| item.status == "removed")
        .collect();
    if !removed.is_empty() {
        out = out.child(section(pal, "REMOVED"));
        for item in removed {
            out = out.child(status_dot(
                pal,
                &format!("Removed: {}", snippet(&item.text, 72)),
                Tone::Muted,
            ));
        }
    }
    let mut actions = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(el().grow(1.0));
    let id = job.id.clone();
    if let Some(label) = continue_label(&job.stage) {
        actions = actions.child(button(pal, label).on_press(move |s: &mut Ui| {
            s.open_creation(&id);
        }));
    }
    if let Some(goof_id) = job.goof_id.clone() {
        actions = actions.child(
            neutral_button(pal, "Open goof").on_press(move |s: &mut Ui| s.open_goof(&goof_id)),
        );
    }
    if continue_label(&job.stage).is_none() && job.goof_id.is_none() {
        actions = actions.child(
            neutral_button(pal, "Start a new goof")
                .on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
        );
    }
    out.child(divider(pal)).child(actions)
}

fn session_detail(state: &Ui, pal: &Pal, session: &SessionRow) -> El {
    let mut out = titled_card(pal, "Agent session", Some(&session.title));
    let mut meta = row()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .items_center()
        .flex_wrap()
        .child(badge(pal, &session.kind, Tone::Muted))
        .child(badge(pal, &session.status, session_tone(&session.status)))
        .child(
            text(format!(
                "Updated {}",
                age_label(state.now, session.updated_at)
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
                    button(pal, "Load transcript")
                        .on_press(move |s: &mut Ui| s.workbench_select_session(&id)),
                ),
        );
        return out;
    }
    out = out.child(section(pal, "TRANSCRIPT"));
    if state.snapshot.messages.is_empty() {
        out = out.child(status_dot(
            pal,
            "No messages were saved for this session.",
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
                    .child(badge(pal, &message.role, tone))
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
            bubble = bubble.child(status_dot(pal, "Empty message", Tone::Muted));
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
                    neutral_button(pal, "Open goof")
                        .on_press(move |s: &mut Ui| s.open_goof(&goof_id)),
                ),
        );
    }
    out
}

fn result_text<'a>(result: &'a Value, key: &str) -> Option<&'a str> {
    result
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn result_label(key: &str) -> &'static str {
    match key {
        "summary" => "SUMMARY",
        "reply" => "REPLY",
        "reason" => "REASON",
        "missing" => "MISSING",
        "buildable" => "WHAT CAN BE BUILT",
        _ => "RESULT",
    }
}

fn mode_label(mode: &str) -> &'static str {
    if mode == "revise" { "Change" } else { "Create" }
}

fn stage_label(stage: &str) -> &'static str {
    match stage {
        "interpreting" => "Understanding",
        "awaiting_contract" => "Review",
        "accepting" => "Acceptance",
        "building" => "Building",
        "verifying" => "Checking",
        "done" => "Ready",
        "answered" => "Answered",
        "blocked" => "Needs choice",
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

fn session_tone(status: &str) -> Tone {
    match status {
        "done" | "completed" | "complete" => Tone::Success,
        "failed" | "error" => Tone::Danger,
        "running" | "active" => Tone::Info,
        _ => Tone::Muted,
    }
}

fn stage_hint(stage: &str) -> Option<&'static str> {
    match stage {
        "awaiting_contract" => Some("Waiting for you to approve the behaviour sentences."),
        "blocked" => Some("Waiting for you to choose a narrower request."),
        "interrupted" => Some("The app closed before this finished. Continue to resume it."),
        "interpreting" | "accepting" | "building" | "verifying" => {
            Some("Still working in the background.")
        }
        "failed" => Some("This work stopped before it finished."),
        "cancelled" => Some("This work was cancelled."),
        _ => None,
    }
}

fn continue_label(stage: &str) -> Option<&'static str> {
    match stage {
        "awaiting_contract" => Some("Continue review"),
        "blocked" => Some("Review options"),
        "interrupted" => Some("Continue interrupted work"),
        "interpreting" | "accepting" | "building" | "verifying" => Some("View progress"),
        _ => None,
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
        "just now".to_string()
    } else if seconds < 3600 {
        format!("{}m ago", seconds / 60)
    } else if seconds < 86_400 {
        format!("{}h ago", seconds / 3600)
    } else {
        format!("{}d ago", seconds / 86_400)
    }
}
