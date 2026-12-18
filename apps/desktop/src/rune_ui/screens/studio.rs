//! The studio of one goof: its details, its permissions, its panel and the rollback.

use rune::{El, col, row};
use serde_json::Value;

use crate::rune_ui::app::{card_header, mono_block, page_header};
use crate::rune_ui::model::GoofRow;
use crate::rune_ui::theme::{Pal, Tone};
use crate::rune_ui::widgets::{
    button_state, divider, empty, key_value, list_row, neutral_button, neutral_button_state,
    section, status_dot, titled_card,
};
use crate::rune_ui::{Command, Layout, Ui, panel_host};

/// The studio of the focused goof.
pub fn view(state: &Ui, pal: &Pal, _layout: Layout) -> El {
    let Some(goof) = focused_goof(state) else {
        return col()
            .w_full()
            .h_full()
            .gap(8.0)
            .child(page_header(pal, "Goof Studio", "", vec![]))
            .child(empty(pal, "Pick a goof in the sidebar"));
    };

    let validate_id = goof.id.clone();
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
    let mut actions = Vec::new();
    if running {
        if let Some(instance) = instance.as_ref() {
            let stop_key = format!("stop:{}", instance.id);
            let stop_id = instance.id.clone();
            actions.push(
                neutral_button_state(pal, "Stop", state.is_pending(&stop_key)).on_press(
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
        let start_key = format!("start:{}", goof.id);
        actions.push(
            neutral_button_state(pal, "Start", state.is_pending(&start_key)).on_press(
                move |s: &mut Ui| {
                    s.dispatch(
                        format!("start:{}", start_id),
                        Command::InstanceStart {
                            goof_id: start_id.clone(),
                        },
                    );
                },
            ),
        );
    }
    if let Some(instance) = instance.as_ref() {
        let overlay_id = instance.id.clone();
        let overlay_url = instance.overlay_url.clone();
        let overlay_key = format!("overlay:{}", instance.id);
        actions.push(
            neutral_button_state(pal, "Open overlay", state.is_pending(&overlay_key)).on_press(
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
        actions.push(neutral_button(pal, "Copy URL").on_press(
            move |_s: &mut Ui, tx: &mut rune::Tx| {
                tx.copy(overlay_url.clone());
            },
        ));
    }
    let validate_key = format!("validate:{}", goof.id);
    actions.push(
        neutral_button_state(pal, "Validate", state.is_pending(&validate_key)).on_press(
            move |s: &mut Ui| {
                s.dispatch(
                    format!("validate:{}", validate_id),
                    Command::GoofValidate {
                        goof_id: validate_id.clone(),
                    },
                );
            },
        ),
    );
    let header = page_header(pal, &goof.name, &goof.version, {
        actions.push(
            neutral_button_state(pal, "Reload the panels", state.is_pending("panel-reload"))
                .on_press(|s: &mut Ui| {
                    s.dispatch("panel-reload", Command::PanelReload);
                }),
        );
        actions.push(
            neutral_button_state(pal, "Refresh", state.is_pending("refresh")).on_press(
                |s: &mut Ui| {
                    s.dispatch("refresh", Command::Refresh);
                },
            ),
        );
        actions
    });

    let mut body = col().w_full().gap(8.0);
    body = body.child(panel_card(state, pal, goof));
    body = body.child(details_card(state, pal, goof));
    body = body.child(permissions_card(pal, goof));
    body = body.child(state_card(state, pal, goof));
    body = body.child(candidates_card(state, pal, goof));

    col().w_full().h_full().gap(8.0).child(header).child(
        body.scroll(rune::ScrollSpec::default())
            .shrink()
            .min_h(0.0)
            .grow(1.0),
    )
}

/// The goof the studio shows.
fn focused_goof(state: &Ui) -> Option<&GoofRow> {
    let id = state.focus.goof_id.as_deref()?;
    state
        .snapshot
        .goofs
        .iter()
        .find(|goof| goof.id == id)
        .or_else(|| state.snapshot.goofs.first())
}

fn details_card(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let mut out = titled_card(pal, "Details", None);
    out = out.child(key_value(pal, "Id", &goof.id));
    out = out.child(key_value(pal, "Version", &goof.version));
    out = out.child(key_value(pal, "Origin", &goof.origin));
    out = out.child(key_value(pal, "Tree", &goof.tree_sha256));
    out = out.child(key_value(pal, "Path", &goof.path));
    if let Some(lineage) = goof.lineage.as_ref() {
        out = out.child(key_value(pal, "Lineage", lineage));
    }
    out = out.child(key_value(
        pal,
        "Validation",
        if goof.generated_error.is_some() {
            "failed"
        } else if goof.stale {
            "stale"
        } else {
            "valid"
        },
    ));
    if let Some(error) = goof.generated_error.as_ref() {
        out = out.child(status_dot(pal, error, Tone::Danger));
    }
    if goof.stale {
        out = out.child(status_dot(
            pal,
            "The sources changed after the last build",
            Tone::Warning,
        ));
    }
    out = out.child(section(pal, "Files"));
    if goof.files.is_empty() {
        out = out.child(status_dot(pal, "The goof holds no file", Tone::Muted));
    }
    for file in goof.files.iter().take(12) {
        out = out.child(list_row(pal, file, None, None));
    }
    let _ = state;
    out
}

fn permissions_card(pal: &Pal, goof: &GoofRow) -> El {
    let mut out = titled_card(pal, "Permissions", None);
    if goof.permissions.is_empty() {
        out = out.child(status_dot(
            pal,
            "The goof asks for no permission",
            Tone::Muted,
        ));
        return out;
    }
    for permission in &goof.permissions {
        out = out.child(list_row(pal, permission, None, None));
    }
    out
}

fn state_card(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let mut out = titled_card(pal, "State", Some("The projection of the running instance"));
    let instance = state
        .snapshot
        .instances
        .iter()
        .find(|instance| instance.goof_id == goof.id);
    let Some(instance) = instance else {
        out = out.child(status_dot(pal, "No instance runs this goof", Tone::Muted));
        return out;
    };
    out = out.child(key_value(pal, "Instance", &instance.name));
    out = out.child(key_value(pal, "Status", &instance.status));
    out = out.child(key_value(pal, "Fingerprint", &instance.fingerprint));
    out = out.child(key_value(pal, "Overlay", &instance.overlay_url));
    let body = render_state(&instance.state);
    out = out.child(mono_block(pal, &body));
    out
}

fn render_state(value: &Value) -> String {
    match serde_json::to_string_pretty(value) {
        Ok(body) if body.len() <= 4096 => body,
        _ => "{}".to_string(),
    }
}

fn panel_card(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let mut out = titled_card(
        pal,
        "Control panel",
        Some("The declarative panel of the goof"),
    );
    let entries: Vec<_> = state
        .snapshot
        .panels
        .iter()
        .filter(|entry| entry.panel_id == goof.id)
        .collect();

    if entries.is_empty() {
        out = out.child(status_dot(pal, "The goof holds no panel", Tone::Muted));
        return out;
    }

    for entry in entries {
        let panel_id = entry.panel_id.clone();
        let apply_id = panel_id.clone();
        let deny_id = panel_id.clone();
        let withdraw_id = panel_id.clone();
        out = out.child(divider(pal));
        out = out.child(card_header(pal, &entry.title, entry.status.tone()));
        out = out.child(key_value(pal, "Source", &entry.source));
        let active_fp = entry
            .active
            .as_ref()
            .map(|manifest| panel_host::short_fingerprint(&manifest.tree_fingerprint))
            .unwrap_or_else(|| "—".to_string());
        let candidate_fp = entry
            .candidate
            .as_ref()
            .map(|manifest| panel_host::short_fingerprint(&manifest.tree_fingerprint))
            .unwrap_or_else(|| "—".to_string());
        out = out.child(key_value(pal, "Accepted", &active_fp));
        out = out.child(key_value(pal, "Candidate", &candidate_fp));
        out = out.child(key_value(pal, "Nodes", &entry.node_count.to_string()));
        if entry.diverged() {
            out = out.child(status_dot(
                pal,
                "The files hold other bytes than the accepted tree",
                Tone::Warning,
            ));
            if !entry.changes.is_empty() {
                out = out.child(key_value(pal, "Changes", &entry.changes.join(", ")));
            }
            out = out.child(status_dot(
                pal,
                "The accepted tree keeps contributing until you apply the candidate",
                Tone::Muted,
            ));
        }
        if let Some(error) = entry.error.as_ref() {
            out = out.child(status_dot(pal, error, Tone::Danger));
        }
        if !entry.binds.is_empty() || !entry.actions.is_empty() {
            out = out.child(key_value(
                pal,
                "Bindings",
                &format!(
                    "{} state · {} actions",
                    entry.binds.len(),
                    entry.actions.len()
                ),
            ));
        }
        if !entry.capabilities().is_empty() {
            out = out.child(section(pal, "Capabilities"));
            for capability in entry.capabilities() {
                out = out.child(list_row(pal, &capability, None, None));
            }
        }

        let mut actions = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
        if entry.status == panel_host::PanelHostStatus::PendingConsent && entry.candidate.is_some()
        {
            let apply_key = format!("panel-apply:{panel_id}");
            actions = actions.child(
                button_state(pal, "Apply candidate", state.is_pending(&apply_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("panel-apply:{}", apply_id),
                            Command::PanelDecide {
                                panel_id: apply_id.clone(),
                                granted: true,
                            },
                        );
                    },
                ),
            );
            let deny_key = format!("panel-deny:{panel_id}");
            actions = actions.child(
                neutral_button_state(pal, "Deny", state.is_pending(&deny_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("panel-deny:{}", deny_id),
                            Command::PanelDecide {
                                panel_id: deny_id.clone(),
                                granted: false,
                            },
                        );
                    },
                ),
            );
        }
        if entry.active.is_some() {
            let withdraw_key = format!("panel-withdraw:{panel_id}");
            let pending = state.is_pending(&withdraw_key);
            actions = actions.child(
                neutral_button_state(pal, "Rollback (withdraw)", pending).on_press(
                    move |s: &mut Ui| {
                        s.open_confirm(
                            "Withdraw the panel?",
                            "The panel stops contributing to this goof until you apply a candidate again.",
                            "Confirm rollback",
                            format!("panel-withdraw:{}", withdraw_id),
                            Command::PanelWithdraw {
                                panel_id: withdraw_id.clone(),
                            },
                        );
                    },
                ),
            );
        }
        out = out.child(actions);

        if let Some(manifest) = entry.active.as_ref() {
            let value = panel_state(state, &entry.panel_id);
            out = out.child(divider(pal));
            out = out.child(section(pal, "Preview"));
            out = out.child(panel_host::render(state, pal, manifest, &value));
        }
        if entry.diverged()
            && let Some(candidate) = entry.candidate.as_ref()
        {
            let value = panel_state(state, &entry.panel_id);
            out = out.child(divider(pal));
            out = out.child(section(pal, "Candidate preview"));
            out = out.child(panel_host::render(state, pal, candidate, &value));
        }
    }
    out
}

fn candidates_card(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let mut out = titled_card(
        pal,
        "Candidates",
        Some("Staged drafts that passed their checks"),
    );
    let rows: Vec<_> = state
        .snapshot
        .candidates
        .iter()
        .filter(|candidate| candidate.goof_id == goof.id)
        .collect();
    if rows.is_empty() {
        out = out.child(status_dot(pal, "No staged candidate", Tone::Muted));
        return out;
    }
    for candidate in rows {
        out = out.child(divider(pal));
        out = out.child(key_value(pal, "Candidate", &candidate.id));
        out = out.child(key_value(pal, "Kind", &candidate.kind));
        out = out.child(key_value(pal, "Status", &candidate.status));
        out = out.child(super::candidate_preview(state, pal, candidate));
        if candidate.preview_status != "captured" && candidate.status != "accepted" {
            out = out.child(status_dot(
                pal,
                "Accepting needs a clean captured preview",
                Tone::Warning,
            ));
        }
        if candidate.test_diff {
            out = out.child(status_dot(
                pal,
                "The candidate changes the scenario tests",
                Tone::Warning,
            ));
        }
        if candidate.view_changed {
            out = out.child(status_dot(
                pal,
                "The candidate changes the view",
                Tone::Warning,
            ));
        }
        if candidate.requires_reset {
            out = out.child(status_dot(
                pal,
                "Accepting resets the instance state",
                Tone::Warning,
            ));
        }
        for error in candidate.errors.iter().take(4) {
            out = out.child(status_dot(pal, error, Tone::Danger));
        }
        let mut actions = row().w_full().min_w(0.0).gap(8.0).flex_wrap();
        if candidate.ready {
            let id = candidate.id.clone();
            let accept_key = format!("accept:{}", candidate.id);
            let accept_tests = candidate.test_diff;
            let accept_view = candidate.view_changed;
            let reset_state = candidate.requires_reset;
            actions = actions.child(
                button_state(pal, "Accept candidate", state.is_pending(&accept_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("accept:{}", id),
                            Command::GoofAccept {
                                candidate_id: id.clone(),
                                accept_test_changes: accept_tests,
                                accept_view_change: accept_view,
                                reset_state,
                            },
                        );
                    },
                ),
            );
        }
        if candidate.status != "accepted" {
            let reject_id = candidate.id.clone();
            let reject_key = format!("reject:{}", candidate.id);
            actions = actions.child(
                neutral_button_state(pal, "Reject", state.is_pending(&reject_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("reject:{}", reject_id),
                            Command::GoofReject {
                                candidate_id: reject_id.clone(),
                            },
                        );
                    },
                ),
            );
        }
        if candidate.status != "accepted"
            && (!candidate.ready || candidate.preview_status != "captured")
        {
            let retry_id = candidate.id.clone();
            let retry_key = format!("retry:{}", candidate.id);
            actions = actions.child(
                neutral_button_state(pal, "Retry", state.is_pending(&retry_key)).on_press(
                    move |s: &mut Ui| {
                        s.dispatch(
                            format!("retry:{}", retry_id),
                            Command::GoofRetry {
                                candidate_id: retry_id.clone(),
                            },
                        );
                    },
                ),
            );
        }
        out = out.child(actions);
    }
    out
}

/// The state the panel binds to: the projection of the instance of the panel.
fn panel_state(state: &Ui, panel_id: &str) -> Value {
    state
        .snapshot
        .instances
        .iter()
        .find(|instance| instance.goof_id == panel_id)
        .map(|instance| instance.state.clone())
        .unwrap_or(Value::Null)
}
