//! The library: workspace goofs, imports and the curated catalog.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, col, row};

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

    let total = state
        .snapshot
        .goofs
        .iter()
        .filter(|g| g.origin == "workspace")
        .count();
    let bundled = state.snapshot.goofs.len() - total;
    let curated_total = state.snapshot.curated.len();

    let (matching_goofs, examples): (Vec<_>, Vec<_>) = state
        .snapshot
        .goofs
        .iter()
        .enumerate()
        .filter(|(_, goof)| {
            query.is_empty()
                || goof.name.to_lowercase().contains(&query)
                || goof.description.to_lowercase().contains(&query)
                || goof.display_description().to_lowercase().contains(&query)
        })
        .partition(|(_, goof)| goof.origin == "workspace");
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
    actions.push(
        neutral_button(
            pal,
            if state.media_open {
                tr("Close media")
            } else {
                tr("Media")
            },
        )
        .on_press(|s: &mut Ui| {
            s.media_open = !s.media_open;
            s.editing_media = None;
            if s.media_open {
                s.snapshot.media = None;
                s.dispatch(
                    "media-list",
                    Command::Media(crate::instances::media::manage::Change::List),
                );
            }
        }),
    );
    if total + bundled > 0 {
        actions.push(
            neutral_button(
                pal,
                if state.library_manage {
                    tr("Done")
                } else {
                    tr("Manage")
                },
            )
            .on_press(|s: &mut Ui| s.library_manage = !s.library_manage),
        );
    }
    actions.push(
        neutral_button(
            pal,
            if state.library_import_open {
                tr("Close import")
            } else {
                tr("Import")
            },
        )
        .on_press(|s: &mut Ui| {
            s.library_import_open = !s.library_import_open;
            s.import_error = None;
        }),
    );

    let note = if total > 0 {
        message(
            if total == 1 {
                "{} goof · {}"
            } else {
                "{} goofs · {}"
            },
            &[&total, &state.snapshot.profile.workspace],
        )
    } else {
        String::new()
    };
    let header = page_header(pal, tr("Library"), &note, actions);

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

    if state.media_open {
        body = body.child(media_library(state, pal));
    }
    if total + bundled + curated_total > 0 || !query.is_empty() || state.library_manage {
        body = body.child(
            field(pal, state.input("library.search"), tr("Search goofs"))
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

    if total + bundled + curated_total == 0 {
        body = body.child(empty_action(
            pal,
            tr("No goofs yet. Create one from the Dashboard."),
            button(pal, tr("Go to Dashboard")).on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
        ));
    } else if !query.is_empty()
        && matching_goofs.is_empty()
        && examples.is_empty()
        && matching_curated.is_empty()
    {
        body = body.child(cards::empty_hint(pal, tr("No goofs match the search.")));
    } else {
        for (title, total, matching_goofs, key) in [
            (
                tr("Your goofs"),
                total,
                matching_goofs,
                "library-your-goofs",
            ),
            (
                tr("Bundled examples"),
                bundled,
                examples,
                "library-examples",
            ),
        ] {
            if total == 0 || (!query.is_empty() && matching_goofs.is_empty()) {
                continue;
            }
            let meta = if query.is_empty() {
                None
            } else {
                Some(message("{} of {} goofs", &[&matching_goofs.len(), &total]))
            };
            let mut section_col = col()
                .key(key)
                .w_full()
                .min_w(0.0)
                .gap(10.0)
                .child(cards::section_header(pal, title, meta));
            let mut grid = row()
                .key(format!("{key}-grid"))
                .w_full()
                .min_w(0.0)
                .gap(cards::GRID_GAP)
                .flex_wrap()
                .items_start();
            if matching_goofs.is_empty() {
                grid = grid.child(cards::empty_hint(pal, tr("No goofs match the search.")));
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
                        (tr("Error").to_string(), Tone::Danger)
                    } else if goof.stale {
                        (tr("Needs rebuild").to_string(), Tone::Warning)
                    } else if running {
                        (tr("Running").to_string(), Tone::Success)
                    } else if goof.lineage.is_some() {
                        (tr("Forked").to_string(), Tone::Muted)
                    } else {
                        (tr("Created").to_string(), Tone::Muted)
                    };
                    let card = cards::goof_card(
                        pal,
                        card_w,
                        "library",
                        index,
                        &CardData {
                            id: goof.id.clone(),
                            name: goof.name.clone(),
                            description: cards::snippet(goof.display_description(), 78),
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
                message("{curated_total} ready-made", &[&curated_total])
            } else {
                message(
                    "{} of {} ready-made",
                    &[&matching_curated.len(), &curated_total],
                )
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
                let install = neutral_button_state(pal, tr("Install"), pending_now).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            pending_key.clone(),
                            Command::LibraryInstall { id: id.clone() },
                        );
                    },
                );
                let label = if item.channel.is_empty() || item.channel == "curated" {
                    tr("Curated").to_string()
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
                        description: tr("Ready-made goof from the library").to_string(),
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
                    .child(cards::section_header(
                        pal,
                        tr("Curated library"),
                        Some(meta),
                    ))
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
        tr("Import a goof"),
        Some(
            tr("Choose a .goof package file. It is checked and staged for review before anything installs."),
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
                neutral_button_state(pal, tr("Import goof"), state.is_pending("library-import"))
                    .key("import-submit")
                    .on_press(|s: &mut Ui| {
                        let path = s.input_text("library.importPath").trim().to_string();
                        if path.is_empty() {
                            s.import_error =
                                Some(tr("Enter the path of a .goof package").to_string());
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
        tr("Review import"),
        Some(tr("Review the package before installing it")),
    )
    .key("import-review");
    out = out.child(key_value(
        pal,
        tr("Goof"),
        &format!("{} · {}", pending.name, pending.goof_id),
    ));
    if !pending.version.is_empty() {
        out = out.child(key_value(pal, tr("Version"), &pending.version));
    }
    out = out.child(key_value(pal, tr("Signature"), tr(&pending.signature)));
    out = out.child(key_value(
        pal,
        tr("Checks"),
        tr(if pending.ok { "passed" } else { "failed" }),
    ));
    if !pending.integrations.is_empty() {
        out = out.child(section(pal, tr("INTEGRATIONS")));
        for integration in &pending.integrations {
            out = out.child(
                text(integration.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted),
            );
        }
    }
    if !pending.permissions.is_empty() {
        out = out.child(section(pal, tr("PERMISSIONS")));
        for permission in &pending.permissions {
            out = out.child(
                text(permission.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted),
            );
        }
    }
    if !pending.warnings.is_empty() {
        out = out.child(section(pal, tr("WARNINGS")));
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
    let existing = pending.existing;
    let approve_decision = if existing {
        "replace_archive"
    } else {
        "install_enabled"
    };
    let approve_label = if existing {
        tr("Approve and replace")
    } else {
        tr("Approve and add")
    };
    let approve_key = format!("import-decide:{session}:{approve_decision}");
    let decline_key = format!("import-decide:{session}:decline");
    let session_approve = session.clone();
    let session_decline = session.clone();
    let replace_warning = message(
        "{name} ({goof_id}) is replaced in the workspace. A backup is kept for rollback.",
        &[&pending.name, &pending.goof_id],
    );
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
                            tr("Replace the installed goof?"),
                            replace_warning.clone(),
                            tr("Confirm replace"),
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
                }),
        )
        .child(
            neutral_button_state(pal, tr("Decline"), state.is_pending(&decline_key))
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
                neutral_button_state(pal, tr("Stop"), state.is_pending(&key)).on_press(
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
            neutral_button_state(pal, tr("Run"), state.is_pending(&key)).on_press(
                move |s: &mut Ui| {
                    s.dispatch(
                        format!("start:{}", goof_id),
                        Command::InstanceStart {
                            goof_id: goof_id.clone(),
                        },
                    );
                },
            ),
        );
    }
    if let Some(instance) = instance {
        let instance_id = instance.id.clone();
        let key = format!("overlay:{}", instance.id);
        actions = actions.child(
            neutral_button_state(pal, tr("Open overlay"), state.is_pending(&key)).on_press(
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
        neutral_button_state(pal, tr("Export"), state.is_pending(&export_key)).on_press(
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
        neutral_button_state(pal, tr("Fork"), state.is_pending(&fork_key)).on_press(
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
        let delete_title = message("Delete {name}?", &[&goof.name]);
        let delete_key = format!("delete:{}", goof.id);
        actions = actions.child(
            neutral_button_state(pal, tr("Delete"), state.is_pending(&delete_key)).on_press(
                move |s: &mut Ui| {
                    s.open_confirm(
                        delete_title.clone(),
                        tr("The workspace goof and its files are removed. Exported packages are not affected."),
                        tr("Confirm delete"),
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

fn media_library(state: &Ui, pal: &Pal) -> El {
    use crate::instances::media::manage::Change;
    use crate::rune_ui::widgets::prose;
    let Some(library) = &state.snapshot.media else {
        return prose(
            pal,
            if state.is_pending("media-list") {
                tr("Loading media…")
            } else {
                tr("Reopen Media to retry.")
            },
        );
    };
    let items = &library.items;
    let bytes: u64 = items.iter().map(|i| i.asset.bytes).sum();
    let note = message(
        "{} of 64 files · {:.1} of 128 MiB. Add images and sounds from Configure.",
        &[&items.len(), &format!("{:.1}", bytes as f64 / 1048576.)],
    );
    let mut body = titled_card(pal, tr("Personal media"), Some(&note));
    for item in items {
        let hash = item.asset.hash.clone();
        let name = item.name.clone();
        let kind = if item.asset.mime == "audio/wav" {
            tr("Audio")
        } else {
            tr("Image")
        };
        let label = message(
            "{name} · {kind} · {} KiB · {}",
            &[&name, &kind, &item.asset.bytes.div_ceil(1024), &&hash[..6]],
        );
        let mut line = row()
            .key(format!("media-{hash}"))
            .w_full()
            .min_w(0.)
            .gap(6.)
            .items_center()
            .flex_wrap();
        if state.editing_media.as_ref() == Some(&hash) {
            line = line
                .child(
                    field(pal, state.input("media.name"), tr("Media name"))
                        .key("media.name")
                        .max_w(260.)
                        .on_edit(|s: &mut Ui| s.input_mut("media.name")),
                )
                .child(
                    neutral_button(pal, tr("Save name")).on_press(move |s: &mut Ui| {
                        let name = s.input_text("media.name");
                        s.dispatch(
                            "media-edit",
                            Command::Media(Change::Rename {
                                hash: hash.clone(),
                                name,
                            }),
                        );
                        s.editing_media = None;
                    }),
                )
                .child(
                    neutral_button(pal, tr("Cancel")).on_press(|s: &mut Ui| s.editing_media = None),
                );
        } else {
            let id = hash.clone();
            let title = name.clone();
            let affected = library
                .assignments
                .get(&hash)
                .into_iter()
                .flatten()
                .map(|id| {
                    state
                        .snapshot
                        .goofs
                        .iter()
                        .find(|g| &g.id == id)
                        .map_or(id.as_str(), |g| g.name.as_str())
                })
                .collect::<Vec<_>>()
                .join(", ");
            let mut warning = String::from(tr(
                "Delete the library copy? Saved runs are protected. Your original stays on disk.",
            ));
            if !affected.is_empty() {
                warning.push_str(&message(
                    " Restore bundled choices in Configure for: {affected}.",
                    &[&affected],
                ));
            }
            let remove_title = message("Remove {name}?", &[&name]);
            line = line
                .child(
                    text(label)
                        .font(UI_SMALL)
                        .color(pal.text)
                        .min_w(0.)
                        .grow(1.)
                        .shrink(),
                )
                .child(
                    neutral_button(pal, tr("Rename"))
                        .label(message("Rename {name}", &[&name]))
                        .on_press(move |s: &mut Ui| {
                            s.editing_media = Some(id.clone());
                            *s.input_mut("media.name") = rune::TextEdit::new(title.clone());
                        }),
                )
                .child(
                    neutral_button(pal, tr("Remove"))
                        .label(message("Remove {name}", &[&name]))
                        .on_press(move |s: &mut Ui| {
                            s.open_confirm(
                                remove_title.clone(),
                                warning.clone(),
                                tr("Remove copy"),
                                "media-edit",
                                Command::Media(Change::Remove(hash.clone())),
                            );
                        }),
                );
        }
        body = body.child(line);
    }
    body
}
