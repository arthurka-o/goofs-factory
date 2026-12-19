//! The library: workspace goofs, imports and the curated catalog.

use rune::{El, col, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::cards::{self, CardData};
use crate::rune_ui::model::{CuratedRow, GoofRow, ImportRow, InstanceRow};
use crate::rune_ui::theme::{Pal, Tone, UI_SMALL};
use crate::rune_ui::widgets::{
    button, empty_action, field, key_value, neutral_button, neutral_button_state, section,
    status_dot, titled_card,
};
use crate::rune_ui::{Command, Layout, Screen, Ui};

/// The library of the workspace.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let inner_w = cards::content_width(layout);
    let columns = cards::columns_for(inner_w);
    let card_w = cards::card_width(inner_w, columns);
    let query = state.input("library.search").text.trim().to_lowercase();

    let total = state.snapshot.goofs.len();
    let curated_total = state.snapshot.curated.len();

    let matching_goofs: Vec<(usize, &GoofRow)> = state
        .snapshot
        .goofs
        .iter()
        .enumerate()
        .filter(|(_, goof)| {
            query.is_empty()
                || goof.name.to_lowercase().contains(&query)
                || goof.description.to_lowercase().contains(&query)
        })
        .collect();
    let matching_curated: Vec<(usize, &CuratedRow)> = state
        .snapshot
        .curated
        .iter()
        .enumerate()
        .filter(|(_, item)| {
            query.is_empty()
                || item.id.to_lowercase().contains(&query)
                || cards::pretty_id(&item.id).to_lowercase().contains(&query)
        })
        .collect();

    let mut actions = Vec::new();
    if total > 0 {
        actions.push(
            neutral_button(
                pal,
                if state.library_manage {
                    "Done"
                } else {
                    "Manage"
                },
            )
            .on_press(|s: &mut Ui| s.library_manage = !s.library_manage),
        );
    }
    actions.push(
        neutral_button(
            pal,
            if state.library_import_open {
                "Close import"
            } else {
                "Import"
            },
        )
        .on_press(|s: &mut Ui| {
            s.library_import_open = !s.library_import_open;
            s.import_error = None;
        }),
    );

    let note = if total > 0 {
        format!(
            "{} goof{} · {}",
            total,
            if total == 1 { "" } else { "s" },
            state.snapshot.profile.workspace
        )
    } else {
        String::new()
    };
    let header = page_header(pal, "Library", &note, actions);

    let mut body = col()
        .key("library-scroll")
        .w_full()
        .max_w(cards::CONTENT_MAX_W)
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .px(cards::PAGE_PAD_X)
        .pt(18.0)
        .pb(24.0)
        .gap(16.0)
        .scroll(rune::ScrollSpec::default())
        .child(header);

    if total + curated_total > 0 || !query.is_empty() || state.library_manage {
        body = body.child(
            field(pal, state.input("library.search"), "Search goofs")
                .max_w(360.0)
                .on_edit(|s: &mut Ui| s.input_mut("library.search")),
        );
    }
    if state.library_import_open {
        body = body.child(import_surface(state, pal));
    }
    if let Some(pending) = state.snapshot.pending_import.as_ref() {
        body = body.child(import_card(state, pal, pending));
    }

    if total == 0 && curated_total == 0 {
        body = body.child(empty_action(
            pal,
            "No goofs yet. Create one from the Dashboard.",
            button(pal, "Go to Dashboard").on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
        ));
    } else if !query.is_empty() && matching_goofs.is_empty() && matching_curated.is_empty() {
        body = body.child(cards::empty_hint(pal, "No goofs match the search."));
    } else {
        if total > 0 {
            let meta = if query.is_empty() {
                None
            } else {
                Some(format!("{} of {} goofs", matching_goofs.len(), total))
            };
            let mut section_col = col()
                .key("library-your-goofs")
                .w_full()
                .min_w(0.0)
                .gap(10.0)
                .child(cards::section_header(pal, "Your goofs", meta));
            let mut grid = row()
                .key("library-grid")
                .w_full()
                .min_w(0.0)
                .gap(cards::GRID_GAP)
                .flex_wrap()
                .items_start();
            if matching_goofs.is_empty() {
                grid = grid.child(cards::empty_hint(pal, "No goofs match the search."));
            } else {
                let mut tiles = Vec::new();
                for (index, goof) in matching_goofs {
                    let instance = state
                        .snapshot
                        .instances
                        .iter()
                        .find(|instance| instance.goof_id == goof.id);
                    let running = instance
                        .map(|instance| instance.status == "running")
                        .unwrap_or(false);
                    let (label, tone) = if goof.generated_error.is_some() {
                        ("Error".to_string(), Tone::Danger)
                    } else if goof.stale {
                        ("Needs rebuild".to_string(), Tone::Warning)
                    } else if running {
                        ("Running".to_string(), Tone::Success)
                    } else if goof.lineage.is_some() {
                        ("Forked".to_string(), Tone::Muted)
                    } else {
                        ("Created".to_string(), Tone::Muted)
                    };
                    let card = cards::goof_card(
                        pal,
                        card_w,
                        "library",
                        index,
                        &CardData {
                            id: goof.id.clone(),
                            name: goof.name.clone(),
                            description: cards::snippet(&goof.description, 78),
                            version: goof.version.clone(),
                            label,
                            tone,
                        },
                    );
                    if state.library_manage {
                        tiles.push(
                            col()
                                .key(format!("library-manage-{}", goof.id))
                                .w(card_w)
                                .min_w(0.0)
                                .gap(6.0)
                                .child(card)
                                .child(manage_actions(state, pal, goof, instance)),
                        );
                    } else {
                        tiles.push(card);
                    }
                }
                grid = grid.children(tiles);
            }
            section_col = section_col.child(grid);
            body = body.child(section_col);
        }

        if curated_total > 0 && !matching_curated.is_empty() {
            let meta = if query.is_empty() {
                format!("{curated_total} ready-made")
            } else {
                format!("{} of {} ready-made", matching_curated.len(), curated_total)
            };
            let grid = row()
                .key("library-curated-grid")
                .w_full()
                .min_w(0.0)
                .gap(cards::GRID_GAP)
                .flex_wrap()
                .items_start();
            let mut tiles = Vec::new();
            for (index, item) in matching_curated {
                let id = item.id.clone();
                let pending = format!("library-install:{id}");
                let pending_now = state.is_pending(&pending);
                let pending_key = pending.clone();
                let install = neutral_button_state(pal, "Install", pending_now).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            pending_key.clone(),
                            Command::LibraryInstall { id: id.clone() },
                        );
                    },
                );
                let label = if item.channel.is_empty() || item.channel == "curated" {
                    "Curated".to_string()
                } else {
                    item.channel.clone()
                };
                tiles.push(cards::static_card(
                    pal,
                    card_w,
                    "library-curated",
                    index,
                    &CardData {
                        id: item.id.clone(),
                        name: cards::pretty_id(&item.id),
                        description: "Ready-made goof from the library".to_string(),
                        version: item.version.clone(),
                        label,
                        tone: Tone::Muted,
                    },
                    Some(install),
                ));
            }
            body = body.child(
                col()
                    .key("library-curated")
                    .w_full()
                    .min_w(0.0)
                    .gap(10.0)
                    .child(cards::section_header(pal, "Curated library", Some(meta)))
                    .child(grid.children(tiles)),
            );
        }
    }

    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .child(body)
}

fn import_surface(state: &Ui, pal: &Pal) -> El {
    let mut out = titled_card(
        pal,
        "Import a goof",
        Some(
            "Choose a .goof package file. It is checked and staged for review before anything installs.",
        ),
    )
    .key("import-surface");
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
                    .min_w(180.0)
                    .key("import-path")
                    .on_edit(|s: &mut Ui| {
                        s.import_error = None;
                        s.input_mut("library.importPath")
                    }),
            )
            .child(
                neutral_button_state(pal, "Import goof", state.is_pending("library-import"))
                    .key("import-submit")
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
    if let Some(error) = state.import_error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    out
}

fn import_card(state: &Ui, pal: &Pal, pending: &ImportRow) -> El {
    let mut out = titled_card(
        pal,
        "Review import",
        Some("Review the package before installing it"),
    )
    .key("import-review");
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
    if !pending.integrations.is_empty() {
        out = out.child(section(pal, "INTEGRATIONS"));
        for integration in &pending.integrations {
            out = out.child(
                text(integration.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted),
            );
        }
    }
    if !pending.permissions.is_empty() {
        out = out.child(section(pal, "PERMISSIONS"));
        for permission in &pending.permissions {
            out = out.child(
                text(permission.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted),
            );
        }
    }
    if !pending.warnings.is_empty() {
        out = out.child(section(pal, "WARNINGS"));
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
    let existing = pending.existing;
    let approve_decision = if existing {
        "replace_archive"
    } else {
        "install_enabled"
    };
    let approve_label = if existing {
        "Approve and replace"
    } else {
        "Approve and add"
    };
    let approve_key = format!("import-decide:{session}:{approve_decision}");
    let decline_key = format!("import-decide:{session}:decline");
    let session_approve = session.clone();
    let session_decline = session.clone();
    let name = pending_name.clone();
    let goof_id = pending_id.clone();
    let buttons = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .flex_wrap()
        .child(
            neutral_button_state(pal, approve_label, state.is_pending(&approve_key))
                .key("import-approve")
                .on_press(move |s: &mut Ui| {
                    if existing {
                        s.open_confirm(
                            "Replace the installed goof?",
                            format!(
                                "{name} ({goof_id}) is replaced in the workspace. A backup is kept for rollback."
                            ),
                            "Confirm replace",
                            approve_key.clone(),
                            Command::ImportDecide {
                                session_id: session_approve.clone(),
                                decision: "replace_archive".to_string(),
                            },
                        );
                    } else {
                        s.dispatch(
                            approve_key.clone(),
                            Command::ImportDecide {
                                session_id: session_approve.clone(),
                                decision: "install_enabled".to_string(),
                            },
                        );
                    }
                },
            ),
        )
        .child(
            neutral_button_state(pal, "Decline", state.is_pending(&decline_key))
                .key("import-decline")
                .on_press(move |s: &mut Ui| {
                    s.dispatch(
                        decline_key.clone(),
                        Command::ImportDecide {
                            session_id: session_decline.clone(),
                            decision: "decline".to_string(),
                        },
                    );
                }),
        );
    out.child(buttons)
}

fn manage_actions(state: &Ui, pal: &Pal, goof: &GoofRow, instance: Option<&InstanceRow>) -> El {
    let running = instance
        .map(|instance| instance.status == "running")
        .unwrap_or(false);
    let mut actions = row().w_full().min_w(0.0).gap(6.0).flex_wrap();
    if running {
        if let Some(instance) = instance {
            let instance_id = instance.id.clone();
            let key = format!("stop:{}", instance.id);
            actions = actions.child(
                neutral_button_state(pal, "Stop", state.is_pending(&key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("stop:{}", instance_id),
                            Command::InstanceStop {
                                instance_id: instance_id.clone(),
                            },
                        );
                    },
                ),
            );
        }
    } else {
        let goof_id = goof.id.clone();
        let key = format!("start:{}", goof.id);
        actions = actions.child(
            neutral_button_state(pal, "Run", state.is_pending(&key)).on_press(move |s: &mut Ui| {
                s.dispatch(
                    format!("start:{}", goof_id),
                    Command::InstanceStart {
                        goof_id: goof_id.clone(),
                    },
                );
            }),
        );
    }
    if let Some(instance) = instance {
        let instance_id = instance.id.clone();
        let key = format!("overlay:{}", instance.id);
        actions = actions.child(
            neutral_button_state(pal, "Open overlay", state.is_pending(&key)).on_press(
                move |s: &mut Ui| {
                    s.dispatch(
                        format!("overlay:{}", instance_id),
                        Command::OpenOverlay {
                            instance_id: instance_id.clone(),
                        },
                    );
                },
            ),
        );
    }
    let export_id = goof.id.clone();
    let export_key = format!("export:{}", goof.id);
    actions = actions.child(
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
    let fork_id = goof.id.clone();
    let fork_key = format!("fork:{}", goof.id);
    actions = actions.child(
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
    if goof.origin == "workspace" && !goof.read_only {
        let delete_id = goof.id.clone();
        let name = goof.name.clone();
        let delete_key = format!("delete:{}", goof.id);
        actions = actions.child(
            neutral_button_state(pal, "Delete", state.is_pending(&delete_key)).on_press(
                move |s: &mut Ui| {
                    s.open_confirm(
                        format!("Delete {name}?"),
                        "The workspace goof and its files are removed. Exported packages are not affected.",
                        "Confirm delete",
                        format!("delete:{}", delete_id),
                        Command::GoofDelete {
                            goof_id: delete_id.clone(),
                        },
                    );
                },
            ),
        );
    }
    actions
}
