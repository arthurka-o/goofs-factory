//! The library: the goofs of the workspace and the curated ones.

use rune::{El, col, el, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::screens::Screen;
use crate::rune_ui::theme::{Pal, Tone, UI, UI_MED};
use crate::rune_ui::widgets::{badge, button, card, empty, neutral_button, section, status_dot};
use crate::rune_ui::{Command, Ui};

/// The library of the workspace.
pub fn view(state: &Ui, pal: &Pal) -> El {
    let query = state.input("library.search").text.to_lowercase();
    let mut rows = col().w_full().gap(8.0);
    let mut shown = 0usize;
    for goof in &state.snapshot.goofs {
        if !query.is_empty()
            && !goof.name.to_lowercase().contains(&query)
            && !goof.description.to_lowercase().contains(&query)
        {
            continue;
        }
        shown += 1;
        rows = rows.child(goof_card(pal, goof));
    }
    if shown == 0 {
        rows = rows.child(empty(pal, "No goof matches the search"));
    }

    let header = page_header(
        pal,
        "Library",
        &format!(
            "{} goofs · {}",
            state.snapshot.goofs.len(),
            state.snapshot.profile.workspace
        ),
        vec![
            neutral_button(pal, "Create with AI").on_press(|s: &mut Ui| {
                s.goto(Screen::Customize);
                s.send(Command::SessionCreate {
                    title: "New goof".to_string(),
                });
            }),
            neutral_button(pal, "Refresh").on_press(|s: &mut Ui| s.send(Command::Refresh)),
        ],
    );

    col()
        .w_full()
        .h_full()
        .gap(8.0)
        .child(header)
        .child(
            crate::rune_ui::widgets::field(
                pal,
                state.input("library.search"),
                "Search the library",
            )
            .on_edit(|s: &mut Ui| s.input_mut("library.search")),
        )
        .child(
            rows.scroll(rune::ScrollSpec::default())
                .shrink()
                .min_h(0.0)
                .grow(1.0),
        )
}

fn goof_card(pal: &Pal, goof: &crate::rune_ui::model::GoofRow) -> El {
    let id = goof.id.clone();
    let origin = if goof.origin == "workspace" {
        "workspace"
    } else {
        "curated"
    };
    let mut out = card(pal);
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(text(goof.name.clone()).font(UI_MED).color(pal.text))
            .child(badge(pal, origin, Tone::Muted))
            .child(badge(pal, &goof.version, Tone::Muted))
            .child(el().grow(1.0))
            .child(neutral_button(pal, "Open").on_press(move |s: &mut Ui| {
                s.focus.goof_id = Some(id.clone());
                s.send(Command::Focus {
                    session_id: s.focus.session_id.clone(),
                    goof_id: Some(id.clone()),
                    instance_id: s.focus.instance_id.clone(),
                });
                s.goto(Screen::Studio);
            })),
    );
    if !goof.description.is_empty() {
        out = out.child(
            text(goof.description.clone())
                .font(UI)
                .color(pal.text_muted)
                .wrap(),
        );
    }
    out = out.child(
        row()
            .w_full()
            .gap(8.0)
            .items_center()
            .child(section(
                pal,
                &format!("{} permissions", goof.permissions.len()),
            ))
            .child(section(pal, &format!("{} files", goof.files.len())))
            .child(section(pal, &format!("{} scenarios", goof.scenarios)))
            .child(el().grow(1.0))
            .child(status_dot(
                pal,
                if goof.read_only {
                    "read only"
                } else {
                    "editable"
                },
                if goof.read_only {
                    Tone::Muted
                } else {
                    Tone::Accent
                },
            )),
    );
    if goof.stale {
        out = out.child(status_dot(
            pal,
            "The sources changed since the last build",
            Tone::Warning,
        ));
    }
    if let Some(error) = goof.generated_error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    if let Some(lineage) = goof.lineage.as_ref() {
        out = out.child(status_dot(pal, &format!("forked: {lineage}"), Tone::Muted));
    }
    if goof.origin != "workspace" {
        let source = goof.id.clone();
        out = out.child(row().w_full().gap(8.0).child(
            button(pal, "Add to the workspace").on_press(move |s: &mut Ui| {
                s.send(Command::CreateGoof {
                    source_id: source.clone(),
                })
            }),
        ));
    }
    out
}
