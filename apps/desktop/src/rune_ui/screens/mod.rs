//! The pages of the window.

mod activity;
mod customize;
mod dashboard;
mod library;
mod live;
mod obs;
mod rehearsal;
mod settings;
mod setup;
mod studio;
mod studio_dialogs;
pub(super) use library::LibraryMenu;
pub(super) use setup::setup_preview;
pub(super) use studio_dialogs::Sheet;
pub(super) mod workbench;

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, col, el, row};

use super::model::CandidateRow;
use super::theme::{CODE, Pal, ROW_RADIUS, Tone, UI_MED, UI_SMALL};
use super::widgets::{badge, neutral_button, section, status_dot};
use super::{Command, Layout, Ui};
pub use settings::SettingsPage;

/// The page the window shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Screen {
    Dashboard,
    Workbench,
    Library,
    Studio,
    Settings,
}

impl Screen {
    /// Stable route names for telemetry and debug clients.
    pub fn label(self) -> &'static str {
        match self {
            Screen::Dashboard => "Dashboard",
            Screen::Workbench => "Workbench",
            Screen::Library => "Library",
            Screen::Studio => "Goof Studio",
            Screen::Settings => "Settings",
        }
    }

    /// The shortcut the page answers to.
    pub fn hint(self) -> &'static str {
        match self {
            Screen::Dashboard => "",
            Screen::Workbench => "",
            Screen::Library => "",
            Screen::Studio => "",
            Screen::Settings => "\u{2318},",
        }
    }
}

/// The page under the current route.
pub fn view(state: &Ui, pal: &Pal, layout: Layout, feedback_in_settings: bool) -> El {
    crate::telemetry::screen(state.screen.label());
    let page = match state.screen {
        Screen::Dashboard => dashboard::view(state, pal, layout),
        Screen::Workbench => workbench::view(state, pal, layout),
        Screen::Library => library::view(state, pal, layout),
        Screen::Studio => studio::view(state, pal, layout),
        Screen::Settings => settings::view(state, pal, layout, feedback_in_settings),
    };
    page.key(state.screen.label())
}

pub(super) fn overlay(root: El, state: &Ui, p: &Pal, layout: Layout) -> El {
    match state.screen {
        Screen::Studio => {
            let root = setup::overlay(root, state, p, layout);
            studio_dialogs::overlay(root, state, p, layout)
        }
        Screen::Library => library::overlay(root, state, p, layout),
        Screen::Workbench => workbench::overlay(root, state, p, layout),
        _ => root,
    }
}

pub(super) fn setup_menu_open(s: &Ui) -> bool {
    s.screen == Screen::Studio && s.workspace == super::Workspace::Configure && setup::menu_open(s)
}

fn run_requirements<'a>(
    state: &'a Ui,
    i: &'a super::model::InstanceRow,
) -> Option<live::Requirements<'a>> {
    let goof = i
        .live_only
        .as_deref()
        .or_else(|| state.snapshot.library_goof(&i.goof_id))?;
    Some(live::Requirements::new(goof, Some(i)))
}

pub(super) fn uses_overlay(state: &Ui, i: &super::model::InstanceRow) -> bool {
    run_requirements(state, i).is_some_and(|requirements| requirements.uses_overlay())
}

pub(super) fn run_status(state: &Ui, i: &super::model::InstanceRow) -> (&'static str, bool) {
    let Some(requirements) = run_requirements(state, i) else {
        return (tr("Running"), false);
    };
    let check = requirements.twitch_check(state);
    if check.manual_only {
        return (tr("Manual only"), true);
    }
    if let Some(warning) = check.warning {
        return (warning.title(), true);
    }
    if requirements.uses_overlay() && !i.placement.following() {
        return (tr("Check OBS placement"), true);
    }
    if check.required {
        (tr("Twitch connected"), false)
    } else {
        (tr("Controls ready"), false)
    }
}

/// The preview status, captures, console and errors of one staged candidate.
pub fn candidate_preview(state: &Ui, pal: &Pal, candidate: &CandidateRow) -> El {
    let mut out = col().w_full().min_w(0.0).gap(4.0);
    let tone = match candidate.preview_status.as_str() {
        "captured" => Tone::Success,
        "failed" => Tone::Danger,
        "unavailable" => Tone::Warning,
        _ => Tone::Muted,
    };
    let status = if candidate.preview_status.is_empty() {
        "unknown"
    } else {
        candidate.preview_status.as_str()
    };
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(6.0)
            .items_center()
            .flex_wrap()
            .child(text(tr("Preview")).font(UI_SMALL).color(pal.text_muted))
            .child(badge(pal, tr(status), tone)),
    );
    if candidate.preview_states.is_empty() {
        let message = match candidate.preview_status.as_str() {
            "unavailable" => tr("No browser preview was captured"),
            "failed" => tr("The preview capture failed"),
            _ => tr("No preview state captured"),
        };
        return out.child(status_dot(pal, message, tone));
    }
    let hidden = candidate
        .preview_states
        .iter()
        .filter(|preview| preview.transparent_clean())
        .count();
    if hidden > 0 {
        let all = hidden == candidate.preview_states.len();
        let title = match (all, hidden) {
            (true, 1) => tr("The only preview state is transparent").to_string(),
            (true, count) => message("All {count} preview states are transparent", &[&count]),
            (false, 1) => tr("1 transparent preview state hidden").to_string(),
            (false, count) => message("{count} transparent preview states hidden", &[&count]),
        };
        out = out.child(status_dot(pal, &title, Tone::Muted));
    }
    for (index, preview) in candidate.preview_states.iter().enumerate() {
        if preview.transparent_clean() {
            continue;
        }
        let label = if preview.label.is_empty() {
            message("State {}", &[&(index + 1)])
        } else {
            preview.label.clone()
        };
        let transparent = preview.transparent();
        let mut state_card = preview_card(pal).child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(6.0)
                .items_center()
                .flex_wrap()
                .child(
                    text(label.clone())
                        .font(UI_MED)
                        .color(pal.text)
                        .shrink()
                        .min_w(0.0),
                )
                .child(badge(
                    pal,
                    if preview.source.is_empty() {
                        tr("state")
                    } else {
                        tr(&preview.source)
                    },
                    Tone::Muted,
                ))
                .child(el().grow(1.0))
                .child(badge(
                    pal,
                    if transparent {
                        tr("transparent")
                    } else if preview.has_screenshot {
                        tr("screenshot")
                    } else {
                        tr("no screenshot")
                    },
                    if transparent || !preview.has_screenshot {
                        Tone::Warning
                    } else {
                        Tone::Success
                    },
                )),
        );
        if let Some(path) = preview.screenshot_path.as_deref() {
            if let Some(image) = state.preview_image(path) {
                let frame = el()
                    .w_full()
                    .min_w(0.0)
                    .h(128.0)
                    .radius(ROW_RADIUS)
                    .clip_rounded(ROW_RADIUS)
                    .fill(pal.bg_base)
                    .border(1.0, pal.border_base)
                    .role("image")
                    .label(message("Preview screenshot for {label}", &[&label]))
                    .pixels_fit(image.pixels(), rune::SurfaceFit::Fit);
                state_card = state_card.child(frame);
            }
            let candidate_id = candidate.id.clone();
            state_card = state_card.child(
                neutral_button(pal, tr("Open preview"))
                    .label(message("Open preview {label}", &[&label]))
                    .on_press(move |s: &mut Ui| {
                        s.send(Command::GoofOpenPreview {
                            candidate_id: candidate_id.clone(),
                            state_index: index,
                        });
                    }),
            );
        } else if !preview.has_screenshot {
            state_card = state_card.child(status_dot(
                pal,
                tr("The preview has no screenshot for this state"),
                Tone::Warning,
            ));
        }
        if !preview.errors.is_empty() {
            state_card = state_card.child(section(pal, tr("PREVIEW ERRORS")));
            for error in &preview.errors {
                state_card = state_card.child(
                    text(error.clone())
                        .font(UI_SMALL)
                        .color(pal.danger_fg)
                        .w_full()
                        .min_w(0.0)
                        .wrap(),
                );
            }
        }
        if !preview.console.is_empty() {
            state_card = state_card.child(section(pal, tr("CONSOLE")));
            for line in &preview.console {
                state_card = state_card.child(
                    text(line.clone())
                        .font(CODE)
                        .color(pal.text_muted)
                        .w_full()
                        .min_w(0.0)
                        .wrap(),
                );
            }
        }
        out = out.child(state_card);
    }
    out
}

fn preview_card(pal: &Pal) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .padding(8.0)
        .radius(ROW_RADIUS)
        .fill(pal.layer2)
        .border(1.0, pal.border_muted)
}
