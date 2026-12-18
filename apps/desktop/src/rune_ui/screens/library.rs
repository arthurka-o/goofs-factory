//! The library: the goofs of the workspace and the curated ones.

use rune::{El, col, el, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::theme::{Pal, Tone, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    badge, button, button_state, card, empty, empty_action, field, key_value, neutral_button,
    neutral_button_state, section, status_dot, titled_card,
};
use crate::rune_ui::{Command, Layout, Ui};

/// The library of the workspace.
pub fn view(state: &Ui, pal: &Pal, _layout: Layout) -> El {
    let query = state.input("library.search").text.to_lowercase();
    let total = state.snapshot.goofs.len();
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
    if total == 0 {
        rows = rows.child(empty_action(
            pal,
            "The library is empty",
            button(pal, "New goof").on_press(|s: &mut Ui| s.new_goof()),
        ));
    } else if shown == 0 {
        rows = rows.child(empty(pal, "No goof matches the search"));
    }

    let mut actions = Vec::new();
    if total > 0 {
        actions.push(
            neutral_button_state(pal, "New goof", state.is_pending("session-create"))
                .on_press(|s: &mut Ui| s.new_goof()),
        );
    }
    actions.push(
        neutral_button_state(pal, "Refresh", state.is_pending("refresh")).on_press(|s: &mut Ui| {
            s.dispatch("refresh", Command::Refresh);
        }),
    );
    let header = page_header(
        pal,
        "Library",
        &format!("{} goofs · {}", total, state.snapshot.profile.workspace),
        actions,
    );

    let mut body = col().w_full().h_full().gap(8.0).child(header);
    body = body.child(
        field(pal, state.input("library.search"), "Search the library")
            .on_edit(|s: &mut Ui| s.input_mut("library.search")),
    );
    body = body.child(import_surface(state, pal));
    if let Some(pending) = state.snapshot.pending_import.as_ref() {
        body = body.child(import_card(state, pal, pending));
    }
    if !state.snapshot.curated.is_empty() {
        let mut curated = titled_card(
            pal,
            "Curated library",
            Some("Signed artifacts cached from the server"),
        );
        for item in &state.snapshot.curated {
            let id = item.id.clone();
            let pending = format!("library-install:{id}");
            let pending_now = state.is_pending(&pending);
            let pending_key = pending.clone();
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
                    .child(neutral_button_state(pal, "Install", pending_now).on_press(
                        move |s: &mut Ui| {
                            s.dispatch(
                                pending_key.clone(),
                                Command::LibraryInstall { id: id.clone() },
                            );
                        },
                    )),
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

fn import_surface(state: &Ui, pal: &Pal) -> El {
    let mut out = card(pal);
    out = out.child(section(pal, "IMPORT A PACKAGE"));
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(
                field(pal, state.input("library.importPath"), "/path/to/file.goof")
                    .grow(1.0)
                    .min_w(140.0)
                    .on_edit(|s: &mut Ui| {
                        s.import_error = None;
                        s.input_mut("library.importPath")
                    }),
            )
            .child(
                neutral_button_state(pal, "Import goof", state.is_pending("library-import"))
                    .on_press(|s: &mut Ui| {
                        let path = s.input_text("library.importPath").trim().to_string();
                        if path.is_empty() {
                            s.import_error = Some("Enter the path of a .goof package".to_string());
                            return;
                        }
                        s.import_error = None;
                        s.dispatch("library-import", Command::GoofImport { path });
                    }),
            ),
    );
    out = out.child(
        text("Drop a .goof package on the window, or paste its full path here and choose Import goof. The package is checked and staged for review before anything installs.")
            .font(UI_SMALL)
            .color(pal.text_muted)
            .w_full()
            .min_w(0.0)
            .wrap(),
    );
    if let Some(error) = state.import_error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    out
}

fn import_card(state: &Ui, pal: &Pal, pending: &crate::rune_ui::model::ImportRow) -> El {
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
    let pending_name = pending.name.clone();
    let pending_id = pending.goof_id.clone();
    let mut buttons = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
    for (decision, label) in [
        ("install_disabled", "Install disabled"),
        ("keep_both", "Keep both"),
        ("replace_archive", "Replace"),
        ("fork", "Fork"),
    ] {
        let session_id = session.clone();
        let decision = decision.to_string();
        let action_key = format!("import-decide:{session}:{decision}");
        let pending_now = state.is_pending(&action_key);
        let action_key_click = action_key.clone();
        let session_click = session_id.clone();
        let decision_click = decision.clone();
        let name = pending_name.clone();
        let goof_id = pending_id.clone();
        let replace = decision == "replace_archive";
        buttons = buttons.child(
            neutral_button_state(pal, label, pending_now).on_press(move |s: &mut Ui| {
                if replace {
                    s.open_confirm(
                        "Replace the installed goof?",
                        format!(
                            "{name} ({goof_id}) is replaced in the workspace. A backup is kept for rollback."
                        ),
                        "Confirm replace",
                        action_key_click.clone(),
                        Command::ImportDecide {
                            session_id: session_click.clone(),
                            decision: decision_click.clone(),
                        },
                    );
                } else {
                    s.dispatch(
                        action_key_click.clone(),
                        Command::ImportDecide {
                            session_id: session_click.clone(),
                            decision: decision_click.clone(),
                        },
                    );
                }
            }),
        );
    }
    out.child(buttons)
}

fn goof_card(state: &Ui, pal: &Pal, goof: &crate::rune_ui::model::GoofRow) -> El {
    let id = goof.id.clone();
    let export_id = goof.id.clone();
    let fork_id = goof.id.clone();
    let start_id = goof.id.clone();
    let delete_id = goof.id.clone();
    let name = goof.name.clone();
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
            let key = format!("stop:{}", instance.id);
            heading = heading.child(
                neutral_button_state(pal, "Stop", state.is_pending(&key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("stop:{}", stop_id),
                            Command::InstanceStop {
                                instance_id: stop_id.clone(),
                            },
                        );
                    },
                ),
            );
        }
    } else {
        let key = format!("start:{}", goof.id);
        heading = heading.child(
            neutral_button_state(pal, "Run", state.is_pending(&key)).on_press(move |s: &mut Ui| {
                s.dispatch(
                    format!("start:{}", start_id),
                    Command::InstanceStart {
                        goof_id: start_id.clone(),
                    },
                );
            }),
        );
    }
    if let Some(instance) = instance.as_ref() {
        let overlay_id = instance.id.clone();
        let key = format!("overlay:{}", instance.id);
        heading = heading.child(
            neutral_button_state(pal, "Open overlay", state.is_pending(&key)).on_press(
                move |s: &mut Ui| {
                    s.dispatch(
                        format!("overlay:{}", overlay_id),
                        Command::OpenOverlay {
                            instance_id: overlay_id.clone(),
                        },
                    );
                },
            ),
        );
    }
    let export_key = format!("export:{}", goof.id);
    heading = heading.child(
        neutral_button_state(pal, "Export", state.is_pending(&export_key)).on_press(
            move |s: &mut Ui| {
                s.dispatch(
                    format!("export:{}", export_id),
                    Command::GoofExport {
                        goof_id: export_id.clone(),
                    },
                );
            },
        ),
    );
    let fork_key = format!("fork:{}", goof.id);
    heading = heading.child(
        neutral_button_state(pal, "Fork", state.is_pending(&fork_key)).on_press(
            move |s: &mut Ui| {
                s.dispatch(
                    format!("fork:{}", fork_id),
                    Command::GoofFork {
                        goof_id: fork_id.clone(),
                    },
                );
            },
        ),
    );
    if origin == "workspace" && !goof.read_only {
        let delete_key = format!("delete:{}", goof.id);
        let pending = state.is_pending(&delete_key);
        heading = heading.child(
            neutral_button_state(pal, "Delete", pending).on_press(move |s: &mut Ui| {
                s.open_confirm(
                    format!("Delete {name}?"),
                    "The workspace goof and its files are removed. Exported packages and existing instances keep their copies.",
                    "Confirm delete",
                    format!("delete:{}", delete_id),
                    Command::GoofDelete {
                        goof_id: delete_id.clone(),
                    },
                );
            }),
        );
    }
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
        let key = format!("create:{source}");
        out = out.child(row().w_full().gap(8.0).child(
            button_state(pal, "Edit a copy", state.is_pending(&key)).on_press(move |s: &mut Ui| {
                s.dispatch(
                    format!("create:{}", source),
                    Command::CreateGoof {
                        source_id: source.clone(),
                    },
                );
            }),
        ));
    }
    out
}
