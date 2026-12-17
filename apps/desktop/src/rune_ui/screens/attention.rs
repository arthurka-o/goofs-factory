//! The global surface of every decision and problem that waits for the user.

use rune::{El, col, row, text};

use crate::rune_ui::app::page_header;
use crate::rune_ui::model::AttentionRow;
use crate::rune_ui::theme::{Pal, Tone, UI_SMALL};
use crate::rune_ui::widgets::{badge, empty, neutral_button, titled_card};
use crate::rune_ui::{Command, Layout, SettingsPage, Ui};

/// The page of every pending decision and problem.
pub fn view(state: &Ui, pal: &Pal, _layout: Layout) -> El {
    let rows = &state.snapshot.attention;
    let header = page_header(
        pal,
        "Needs attention",
        &format!(
            "{} item(s) across sessions, instances and goofs",
            rows.len()
        ),
        vec![neutral_button(pal, "Refresh").on_press(|s: &mut Ui| s.send(Command::Refresh))],
    );
    let mut body = col().w_full().h_full().min_w(0.0).gap(8.0).child(header);
    if rows.is_empty() {
        body = body.child(empty(pal, "Nothing needs your attention"));
        return body;
    }
    let mut list = col().w_full().min_w(0.0).gap(8.0);
    for item in rows {
        list = list.child(item_card(state, pal, item));
    }
    body.child(
        list.scroll(rune::ScrollSpec::default())
            .shrink()
            .min_h(0.0)
            .grow(1.0),
    )
}

fn kind_tone(kind: &str) -> Tone {
    match kind {
        "approval" | "codemode" => Tone::Warning,
        "obs" => Tone::Info,
        "goof" => Tone::Danger,
        "update" => Tone::Accent,
        _ => Tone::Muted,
    }
}

fn kind_label(kind: &str) -> &'static str {
    match kind {
        "approval" => "Approval",
        "codemode" => "Codemode",
        "obs" => "OBS",
        "goof" => "Goof",
        "update" => "Update",
        _ => "Item",
    }
}

fn item_card(state: &Ui, pal: &Pal, item: &AttentionRow) -> El {
    let mut out = titled_card(pal, &item.title, None);
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(badge(pal, kind_label(&item.kind), kind_tone(&item.kind)))
            .child(
                text(item.detail.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .shrink()
                    .min_w(0.0)
                    .wrap(),
            ),
    );
    if item.kind == "update" {
        let update = state.snapshot.update.as_ref();
        if let Some(update) = update {
            if update.available && update.downloaded_path.is_none() {
                out = out.child(
                    neutral_button(pal, "Download update")
                        .on_press(|s: &mut Ui| s.send(Command::UpdatesDownload)),
                );
            } else if update.available && update.downloaded_path.is_some() {
                out = out.child(
                    neutral_button(pal, "Install update")
                        .on_press(|s: &mut Ui| s.send(Command::UpdatesInstall)),
                );
            }
        }
    }
    let mut actions = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
    match item.kind.as_str() {
        "approval" => {
            let allow = item.id.clone();
            let deny = item.id.clone();
            actions = actions
                .child(neutral_button(pal, "Allow").on_press(move |s: &mut Ui| {
                    s.send(Command::ApprovalDecide {
                        id: allow.clone(),
                        allow: true,
                    })
                }))
                .child(neutral_button(pal, "Deny").on_press(move |s: &mut Ui| {
                    s.send(Command::ApprovalDecide {
                        id: deny.clone(),
                        allow: false,
                    })
                }));
        }
        "codemode" => {
            let allow = item.id.clone();
            let deny = item.id.clone();
            let cancel = item.id.clone();
            actions = actions
                .child(neutral_button(pal, "Allow").on_press(move |s: &mut Ui| {
                    s.send(Command::CodemodeDecide {
                        codemode_id: allow.clone(),
                        allow: true,
                    })
                }))
                .child(neutral_button(pal, "Deny").on_press(move |s: &mut Ui| {
                    s.send(Command::CodemodeDecide {
                        codemode_id: deny.clone(),
                        allow: false,
                    })
                }))
                .child(neutral_button(pal, "Cancel").on_press(move |s: &mut Ui| {
                    s.send(Command::CodemodeCancel {
                        codemode_id: cancel.clone(),
                    })
                }));
        }
        "obs" => {
            let allow = item.id.clone();
            let deny = item.id.clone();
            actions = actions
                .child(neutral_button(pal, "Allow").on_press(move |s: &mut Ui| {
                    s.send(Command::ObsConfirm {
                        id: allow.clone(),
                        allow: true,
                    })
                }))
                .child(neutral_button(pal, "Deny").on_press(move |s: &mut Ui| {
                    s.send(Command::ObsConfirm {
                        id: deny.clone(),
                        allow: false,
                    })
                }));
        }
        "goof" => {
            let goof_id = item.id.clone();
            let validate_id = item.id.clone();
            actions = actions.child(
                neutral_button(pal, "Open goof").on_press(move |s: &mut Ui| s.open_goof(&goof_id)),
            );
            if item.title.ends_with("failed") {
                actions =
                    actions.child(neutral_button(pal, "Validate").on_press(move |s: &mut Ui| {
                        s.send(Command::GoofValidate {
                            goof_id: validate_id.clone(),
                        })
                    }));
            }
        }
        "update" => {
            actions = actions.child(
                neutral_button(pal, "Open updates")
                    .on_press(|s: &mut Ui| s.goto_settings(SettingsPage::Updates)),
            );
        }
        _ => {}
    }
    if let Some(session_id) = item.session_id.as_ref() {
        let session_id = session_id.clone();
        actions = actions.child(
            neutral_button(pal, "Open session")
                .on_press(move |s: &mut Ui| s.open_session(&session_id)),
        );
    }
    if let Some(instance_id) = item.instance_id.as_ref() {
        let goof_id = state
            .snapshot
            .instances
            .iter()
            .find(|instance| &instance.id == instance_id)
            .map(|instance| instance.goof_id.clone());
        if let Some(goof_id) = goof_id {
            let instance_id = instance_id.clone();
            actions = actions.child(
                neutral_button(pal, "Open studio")
                    .on_press(move |s: &mut Ui| s.open_instance(&instance_id, &goof_id)),
            );
        }
    }
    out.child(actions)
}
