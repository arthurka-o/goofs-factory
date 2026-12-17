//! The library: the goofs of the workspace and the curated ones.

use rune::{El, col, el, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::theme::{Pal, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    badge, button, card, empty, key_value, neutral_button, section, status_dot, titled_card,
};
use crate::rune_ui::{Command, Layout, Ui};

/// The library of the workspace.
pub fn view(state: &Ui, pal: &Pal, _layout: Layout) -> El {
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
        rows = rows.child(goof_card(state, pal, goof));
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
            neutral_button(pal, "New goof").on_press(|s: &mut Ui| s.new_goof()),
            neutral_button(pal, "Refresh").on_press(|s: &mut Ui| s.send(Command::Refresh)),
        ],
    );

    let mut body = col().w_full().h_full().gap(8.0).child(header);
    body = body.child(
        crate::rune_ui::widgets::field(pal, state.input("library.search"), "Search the library")
            .on_edit(|s: &mut Ui| s.input_mut("library.search")),
    );
    body = body.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(
                crate::rune_ui::widgets::field(
                    pal,
                    state.input("library.importPath"),
                    "/path/to/file.goof",
                )
                .grow(1.0)
                .min_w(0.0)
                .on_edit(|s: &mut Ui| s.input_mut("library.importPath")),
            )
            .child(neutral_button(pal, "Import goof").on_press(|s: &mut Ui| {
                let path = s.input_text("library.importPath");
                if !path.trim().is_empty() {
                    s.send(Command::GoofImport { path });
                }
            })),
    );
    if let Some(pending) = state.snapshot.pending_import.as_ref() {
        body = body.child(import_card(pal, pending));
    }
    if !state.snapshot.curated.is_empty() {
        let mut curated = titled_card(
            pal,
            "Curated library",
            Some("Signed artifacts cached from the server"),
        );
        for item in &state.snapshot.curated {
            let id = item.id.clone();
            curated = curated.child(
                row()
                    .w_full()
                    .min_w(0.0)
                    .gap(8.0)
                    .items_center()
                    .flex_wrap()
                    .child(
                        text(format!("{} · {}", item.id, item.version))
                            .font(UI)
                            .color(pal.text)
                            .shrink()
                            .min_w(0.0)
                            .truncate(),
                    )
                    .child(badge(pal, &item.channel, Tone::Muted))
                    .child(section(pal, &format!("{} bytes", item.bytes)))
                    .child(el().grow(1.0))
                    .child(neutral_button(pal, "Install").on_press(move |s: &mut Ui| {
                        s.send(Command::LibraryInstall { id: id.clone() });
                    })),
            );
        }
        body = body.child(curated);
    }
    body.child(
        rows.scroll(rune::ScrollSpec::default())
            .shrink()
            .min_h(0.0)
            .grow(1.0),
    )
}

fn import_card(pal: &Pal, pending: &crate::rune_ui::model::ImportRow) -> El {
    let mut out = titled_card(
        pal,
        "Staged import",
        Some("Review the package before installing it"),
    );
    out = out.child(key_value(
        pal,
        "Goof",
        &format!("{} · {}", pending.name, pending.goof_id),
    ));
    if !pending.version.is_empty() {
        out = out.child(key_value(pal, "Version", &pending.version));
    }
    out = out.child(key_value(pal, "Signature", &pending.signature));
    out = out.child(key_value(
        pal,
        "Checks",
        if pending.ok { "passed" } else { "failed" },
    ));
    if !pending.permissions.is_empty() {
        out = out.child(section(pal, "Permissions"));
        for permission in &pending.permissions {
            out = out.child(
                text(permission.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted),
            );
        }
    }
    if !pending.warnings.is_empty() {
        out = out.child(section(pal, "Warnings"));
        for warning in &pending.warnings {
            out = out.child(
                text(warning.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .wrap(),
            );
        }
    }
    let session = pending.session_id.clone();
    let mut buttons = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
    for (decision, label) in [
        ("install_disabled", "Install disabled"),
        ("keep_both", "Keep both"),
        ("replace_archive", "Replace"),
        ("fork", "Fork"),
    ] {
        let session_id = session.clone();
        let decision = decision.to_string();
        buttons = buttons.child(neutral_button(pal, label).on_press(move |s: &mut Ui| {
            s.send(Command::ImportDecide {
                session_id: session_id.clone(),
                decision: decision.clone(),
            });
        }));
    }
    out.child(buttons)
}

fn goof_card(state: &Ui, pal: &Pal, goof: &crate::rune_ui::model::GoofRow) -> El {
    let id = goof.id.clone();
    let export_id = goof.id.clone();
    let start_id = goof.id.clone();
    let instance = state
        .snapshot
        .instances
        .iter()
        .find(|instance| instance.goof_id == goof.id)
        .cloned();
    let running = instance
        .as_ref()
        .map(|instance| instance.status == "running")
        .unwrap_or(false);
    let origin = if goof.origin == "workspace" {
        "workspace"
    } else {
        "curated"
    };
    let mut out = card(pal);
    let mut heading = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
        .child(
            text(goof.name.clone())
                .font(UI_MED)
                .color(pal.text)
                .shrink()
                .min_w(0.0)
                .truncate(),
        )
        .child(badge(pal, origin, Tone::Muted))
        .child(badge(pal, &goof.version, Tone::Muted));
    if running {
        heading = heading.child(badge(pal, "running", Tone::Success));
    }
    if goof.stale {
        heading = heading.child(badge(pal, "stale", Tone::Warning));
    }
    if goof.generated_error.is_some() {
        heading = heading.child(badge(pal, "error", Tone::Danger));
    }
    heading = heading
        .child(el().grow(1.0))
        .child(neutral_button(pal, "Open").on_press(move |s: &mut Ui| s.open_goof(&id)));
    if running {
        if let Some(instance) = instance.as_ref() {
            let stop_id = instance.id.clone();
            heading = heading.child(neutral_button(pal, "Stop").on_press(move |s: &mut Ui| {
                s.send(Command::InstanceStop {
                    instance_id: stop_id.clone(),
                })
            }));
        }
    } else {
        heading = heading.child(neutral_button(pal, "Run").on_press(move |s: &mut Ui| {
            s.send(Command::InstanceStart {
                goof_id: start_id.clone(),
            })
        }));
    }
    if let Some(instance) = instance.as_ref() {
        let overlay_id = instance.id.clone();
        heading = heading.child(
            neutral_button(pal, "Open overlay").on_press(move |s: &mut Ui| {
                s.send(Command::OpenOverlay {
                    instance_id: overlay_id.clone(),
                })
            }),
        );
    }
    heading = heading.child(neutral_button(pal, "Export").on_press(move |s: &mut Ui| {
        s.send(Command::GoofExport {
            goof_id: export_id.clone(),
        });
    }));
    out = out.child(heading);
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
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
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
        out = out.child(
            row()
                .w_full()
                .gap(8.0)
                .child(button(pal, "Edit a copy").on_press(move |s: &mut Ui| {
                    s.send(Command::CreateGoof {
                        source_id: source.clone(),
                    })
                })),
        );
    }
    out
}
