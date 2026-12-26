//! The Workbench: history of goof work, with a way back into unfinished jobs.

use crate::creation::jobs::JobStage;
use crate::rune_ui::i18n::{message, tr};
use rune::{El, col, el, row};

use crate::rune_ui::app::page_header;
use crate::rune_ui::model::CreationRow;
use crate::rune_ui::theme::{Pal, ROW_RADIUS, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{Clickable, button, empty_action, neutral_button, section, text};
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
    let selected = state
        .workbench_selected
        .as_deref()
        .and_then(|key| key.strip_prefix("creation:"))
        .and_then(|id| jobs.iter().copied().find(|job| job.id == id))
        .or_else(|| jobs.first().copied());
    let Some(selected) = selected else {
        return col()
            .w_full()
            .h_full()
            .min_w(0.)
            .child(page_header(pal, tr("Workbench"), "", vec![]))
            .child(empty_action(
                pal,
                tr("Describe your idea on the Dashboard, then review and approve it here."),
                button(pal, tr("New goof")).on_press(Ui::new_goof),
            ));
    };
    let header = page_header(
        pal,
        tr("Workbench"),
        "",
        vec![neutral_button(pal, tr("New goof")).on_press(Ui::new_goof)],
    );
    let history = history_list(state, pal, &jobs, &selected.id);
    let detail = detail_pane(state, pal, selected);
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

fn history_list(state: &Ui, pal: &Pal, jobs: &[&CreationRow], selected: &str) -> El {
    let mut out = col()
        .w_full()
        .min_w(0.0)
        .min_h(0.0)
        .gap(4.0)
        .padding(8.0)
        .radius(ROW_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_muted)
        .scroll(rune::ScrollSpec::default())
        .child(section(pal, tr("RECENT WORK")));
    for job in jobs {
        let is_selected = job.id == selected;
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
        let (mode, _) = super::customize::job_titles(job);
        let detail = match job.result_text("version") {
            Some(version) if job.stage == JobStage::Done => format!("{mode} · {version}"),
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
                    .child(super::customize::stage_badge(pal, job.stage))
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
    out
}

fn detail_pane(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let content = super::customize::detail(state, pal, job);
    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .scroll(rune::ScrollSpec::default())
        .child(content.max_w(760.0).w_full().min_w(0.0))
}

pub(super) fn installed_id(state: &Ui, id: Option<&str>) -> Option<String> {
    let id = id?;
    state
        .snapshot
        .goofs
        .iter()
        .find(|g| g.id == id)
        .map(|g| g.id.clone())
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
