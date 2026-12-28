use rune::{El, col, row};

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::model::ImportRow;
use crate::rune_ui::surface;
use crate::rune_ui::theme::{Pal, Tone, UI_SMALL};
use crate::rune_ui::widgets::{
    field, key_value, neutral_button, neutral_button_state, section, status_dot, text,
};
use crate::rune_ui::{Command, Layout, Ui};

pub(super) use crate::rune_ui::surface::dialog;
pub(super) fn overlay(root: El, state: &Ui, p: &Pal, layout: Layout) -> El {
    if state.media_open {
        return dialog(
            root,
            p,
            layout,
            tr("Personal media"),
            tr("Close media"),
            media_library(state, p),
            |s| {
                s.media_open = false;
                s.editing_media = None;
            },
        );
    }
    let (title, body) = if let Some(pending) = &state.snapshot.pending_import {
        (tr("Review import"), import_card(state, p, pending))
    } else if state
        .pending
        .keys()
        .any(|key| key.starts_with("library-install:") && state.is_pending(key))
    {
        (
            tr("Import a goof"),
            surface::body(tr("Loading package…"), p.text_muted),
        )
    } else {
        (tr("Import a goof"), import_surface(state, p))
    };
    dialog(root, p, layout, title, tr("Close import"), body, |s| {
        s.library_import_open = false
    })
}

fn content(p: &Pal, note: &str) -> El {
    col()
        .w_full()
        .min_w(0.)
        .gap(12.)
        .child(surface::body(note, p.text_muted).min_w(0.).w_full().wrap())
}
fn import_surface(state: &Ui, pal: &Pal) -> El {
    let mut out = content(pal,tr("Choose a .goof package file. It is checked and staged for review before anything installs.")).key("import-surface");
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(
                field(
                    pal,
                    state.input("library.importPath"),
                    tr("/path/to/file.goof"),
                )
                .grow(1.0)
                .min_w(180.0)
                .key("import-path")
                .label(tr("Goof package path"))
                .autofocus()
                .on_edit(|s: &mut Ui| {
                    s.import_error = None;
                    s.input_mut("library.importPath")
                }),
            )
            .child(
                neutral_button_state(pal, tr("Import goof"), state.is_pending("library-import"))
                    .key("import-submit")
                    .disabled(state.is_pending("library-import"))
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
    let mut out = content(pal, tr("Review the package before installing it")).key("import-review");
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
                    .color(pal.text_muted)
                    .w_full()
                    .min_w(0.)
                    .wrap(),
            );
        }
    }
    if !pending.permissions.is_empty() {
        out = out.child(section(pal, tr("PERMISSIONS")));
        for permission in &pending.permissions {
            out = out.child(
                text(permission.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .w_full()
                    .min_w(0.)
                    .wrap(),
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
    let deciding = state.is_pending(&approve_key) || state.is_pending(&decline_key);
    let buttons = row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .flex_wrap()
        .child(
            neutral_button_state(pal, approve_label, state.is_pending(&approve_key))
                .key("import-approve")
                .disabled(!pending.ok || deciding)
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
                        s.library_import_open = false;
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
                .disabled(deciding)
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
    let mut body = content(pal, &note);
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
                        .shrink()
                        .wrap(),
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
