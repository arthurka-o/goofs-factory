//! Workspace selection is local to the window; runtime commands require a separate action.

use rune::{El, col, el, row, text, text_input};
use serde_json::Value;

use crate::desktop::placement::PlacementAction;
use crate::instances::rehearsal::Action;

use crate::rune_ui::model::{CreationRow, GoofRow, InstanceRow};
use crate::rune_ui::theme::{BUBBLE, MD, Pal, ROW_RADIUS, Tone, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, badge, button, button_state, divider, empty, neutral_button, neutral_button_state,
    prose, section, status_dot, titled_card, waiting_dots,
};
use crate::rune_ui::{Command, Layout, PanelTarget, Screen, Ui, Workspace, panel_host};

#[path = "studio_evidence.rs"]
mod evidence;

/// The studio of the focused goof.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let Some(goof) = focused_goof(state) else {
        return empty(pal, "Open a goof from the Dashboard or Library");
    };
    let instance = state.focused_instance(&goof.id);
    let running = instance.filter(|i| i.status == "running");
    let rehearsal = state
        .snapshot
        .rehearsal
        .as_ref()
        .filter(|r| r.goof_id == goof.id);
    let mut actions = Vec::new();
    if let Some(live) = running {
        let id = live.id.clone();
        let key = format!("stop:{id}");
        actions.push(
            neutral_button_state(pal, "Stop live goof", state.is_pending(&key))
                .fill(pal.danger_bg)
                .border(1., pal.danger_border)
                .on_press(move |s: &mut Ui| {
                    s.dispatch(
                        key.clone(),
                        Command::InstanceStop {
                            instance_id: id.clone(),
                        },
                    );
                }),
        );
    }
    let visual = goof.visual != Some(false);
    let configuring = state.workspace == Workspace::Configure;
    let title = if configuring {
        format!(
            "{} {}",
            if state.onboarding {
                "Set up"
            } else {
                "Configure"
            },
            goof.name
        )
    } else {
        goof.name.clone()
    };
    let mut nav = row()
        .w_full()
        .min_w(0.)
        .gap(10.)
        .items_center()
        .flex_wrap()
        .py(10.)
        .child(
            text(title)
                .font(rune::TextStyle::new(22., 610.).lh(30.))
                .color(pal.text)
                .truncate()
                .shrink()
                .min_w(0.)
                .role("heading")
                .level(1),
        );
    if let Some(i) = instance.filter(|i| i.name != goof.name) {
        nav = nav.child(
            text(&i.name)
                .font(UI_SMALL)
                .color(pal.text_muted)
                .truncate()
                .shrink()
                .min_w(0.),
        );
    }
    nav = nav.child(el().grow(1.));
    if !configuring {
        let mut modes = row()
            .key("studio-modes")
            .gap(3.)
            .padding(3.)
            .radius(8.)
            .fill(pal.layer2);
        for (tab, label) in [(Workspace::Rehearse, "Rehearse"), (Workspace::Live, "Live")] {
            let item = if tab == state.workspace {
                button(pal, label)
            } else {
                row()
                    .items_center()
                    .justify_center()
                    .radius(6.)
                    .hover(pal.hover)
                    .clickable(pal, label)
                    .child(text(label).font(UI_MED).color(pal.text_muted))
            };
            modes = modes.child(
                item.key(label)
                    .checked(tab == state.workspace)
                    .w(if layout.narrow() { 82. } else { 100. })
                    .h(32.)
                    .on_press(move |s: &mut Ui| s.select_workspace(tab)),
            );
        }
        nav = nav.child(modes).child(el().grow(1.)).child(
            neutral_button(pal, "Configure")
                .key("configure")
                .h(32.)
                .on_press(|s: &mut Ui| s.select_workspace(Workspace::Configure)),
        );
    } else {
        nav = nav.child(
            neutral_button(
                pal,
                if state.onboarding {
                    "Skip for now"
                } else {
                    "Cancel"
                },
            )
            .key("cancel-setup")
            .on_press(|s: &mut Ui| s.select_workspace(s.return_mode)),
        );
    }
    if running.is_some_and(|i| i.stream_stop_armed) {
        nav = nav.child(badge(pal, "Stream stop armed", Tone::Warning));
    }
    for action in actions {
        nav = nav.child(action);
    }
    let mut body = col().w_full().min_w(0.).gap(14.);
    match state.workspace {
        Workspace::Configure => {
            let mut tools = row().w_full().gap(8.).items_center().flex_wrap();
            if !goof.read_only {
                let id = goof.id.clone();
                tools = tools.child(
                    neutral_button(pal, "Rename")
                        .on_press(move |s: &mut Ui| s.begin_goof_rename(&id)),
                );
            }
            let id = goof.id.clone();
            tools = tools.child(neutral_button(pal, "Ask for a change").on_press(
                move |s: &mut Ui| {
                    s.workbench_selected = Some(format!("changes:{id}"));
                    s.goto(Screen::Workbench);
                },
            ));
            if state.renaming_goof.as_deref() == Some(&goof.id) {
                body = body.child(rename_card(state, pal, goof));
            }
            if running.is_some() || instance.is_some() || rehearsal.is_some() {
                body=body.child(prose(pal,"Changes apply to new rehearsals and fresh starts. Resume keeps saved settings."));
            }
            body = body
                .child(super::setup::card(state, pal, goof))
                .child(tools)
                .child(super::rehearsal::participation(state, pal, goof));
        }
        Workspace::Rehearse => {
            if let Some(r) = rehearsal {
                body = super::rehearsal::view(state, pal, goof, r, layout);
            } else {
                let id = goof.id.clone();
                let pending = state.is_pending("rehearse");
                body = body
                    .child(super::rehearsal::participation(state, pal, goof))
                    .child(
                        row().child(
                            button_state(
                                pal,
                                if pending {
                                    "Preparing…"
                                } else {
                                    "Begin rehearsal"
                                },
                                pending,
                            )
                            .h(36.)
                            .on_press(move |s: &mut Ui| {
                                s.dispatch(
                                    "rehearse",
                                    Command::Rehearse(id.clone(), Action::Begin),
                                );
                            }),
                        ),
                    )
                    .child(prose(pal, "Private practice. Nothing goes to your stream."));
            }
        }
        Workspace::Live => {
            let mut left = col().w_full().min_w(0.).gap(12.);
            if let Some(live) = running {
                left = left.child(status_dot(pal, "Goof running", Tone::Success));
                if live.can_arm_stream_stop || live.stream_stop_armed {
                    left = left.child(stream_stop_card(state, pal, live));
                }
                let target = PanelTarget::Live(live.id.clone());
                if let Some(card) = panel_card(state, pal, goof, target.clone(), &live.state) {
                    left = left.child(card);
                } else if let Some(card) = super::rehearsal::controls(
                    state,
                    pal,
                    target,
                    &live.defs,
                    &live.controls,
                    420.,
                    true,
                ) {
                    left = left.child(card);
                }
                if visual || live.placement.following {
                    let id = live.id.clone();
                    let key = format!("overlay:{id}");
                    let url = live.overlay_url.clone();
                    let mut group = row().w_full().gap(8.).flex_wrap().child(
                        neutral_button(
                            pal,
                            if state.details_open {
                                "Hide OBS setup"
                            } else {
                                "OBS setup"
                            },
                        )
                        .on_press(|s: &mut Ui| s.details_open = !s.details_open),
                    );
                    if visual {
                        group = group
                            .child(
                                neutral_button_state(pal, "Open overlay", state.is_pending(&key))
                                    .on_press(move |s: &mut Ui| {
                                        s.dispatch(
                                            key.clone(),
                                            Command::OpenOverlay {
                                                instance_id: id.clone(),
                                            },
                                        );
                                    }),
                            )
                            .child(neutral_button(pal, "Copy URL").on_press(
                                move |_: &mut Ui, tx: &mut rune::Tx| tx.copy(url.clone()),
                            ));
                    }
                    left = left.child(group);
                    if state.details_open {
                        left = left.child(placement_card(state, pal, live));
                    }
                }
            } else {
                left = left.child(start_card(state, pal, goof, instance, rehearsal.is_some()));
            }
            left = left.child(evidence::readiness(state, pal, goof, visual));
            if goof.example.is_some() {
                left = left.child(super::rehearsal::participation(state, pal, goof));
            }
            let width = layout.width
                - if layout.shows_sidebar() {
                    layout.sidebar_width()
                } else {
                    0.
                };
            let feed = evidence::feed(
                state,
                pal,
                running,
                if width < 790. {
                    270.
                } else {
                    (layout.height - 236.).max(230.)
                },
            );
            body = if width < 790. {
                body.child(left).child(feed)
            } else {
                body.child(
                    row()
                        .w_full()
                        .min_w(0.)
                        .gap(22.)
                        .child(left.w((width * 0.49).min(610.)))
                        .child(feed.grow(1.).shrink()),
                )
            };
        }
    }
    col()
        .w_full()
        .h_full()
        .min_w(0.)
        .px(if layout.compact() { 8. } else { 20. })
        .gap(14.)
        .child(nav)
        .child(divider(pal))
        .child(
            body.key(format!("studio:{:?}:{}", state.workspace, goof.id))
                .scroll(rune::ScrollSpec::default())
                .w_full()
                .min_w(0.)
                .shrink()
                .min_h(0.)
                .grow(1.),
        )
}

fn start_card(
    state: &Ui,
    pal: &Pal,
    goof: &GoofRow,
    instance: Option<&InstanceRow>,
    rehearsing: bool,
) -> El {
    let id = goof.id.clone();
    let target = instance.map(|i| i.id.clone());
    let key = format!("start:{id}");
    let pending = state.is_pending(&key);
    let mut buttons = row().gap(8.).flex_wrap();
    if let Some(existing) = instance {
        let saved = existing.id.clone();
        let name = existing.name.clone();
        let goof_id = id.clone();
        let lock = key.clone();
        let warning = format!(
            "Replace the saved progress of {name}? Settings stay in place. This can’t be undone."
        );
        let fresh =
            neutral_button_state(pal, "Start fresh", pending).on_press(move |s: &mut Ui| {
                let command = Command::StartSaved {
                    goof_id: goof_id.clone(),
                    instance_id: saved.clone(),
                    fresh: true,
                };
                s.open_confirm(
                    "Start fresh?",
                    warning.clone(),
                    "Start fresh",
                    lock.clone(),
                    command,
                );
            });
        buttons = buttons.child(fresh);
    }
    buttons = buttons.child(
        button_state(
            pal,
            if target.is_some() { "Resume" } else { "Start" },
            pending,
        )
        .on_press(move |s: &mut Ui| {
            let command = match &target {
                Some(saved) => Command::StartSaved {
                    goof_id: id.clone(),
                    instance_id: saved.clone(),
                    fresh: false,
                },
                None => Command::InstanceStart {
                    goof_id: id.clone(),
                },
            };
            s.dispatch(key.clone(), command);
        }),
    );
    let mut card = titled_card(
        pal,
        "Live controls",
        Some(if instance.is_some() {
            "Resume saved progress, or start fresh with your latest settings."
        } else {
            "Start the goof to operate it here. Starting does not start an OBS broadcast."
        }),
    );
    if rehearsing {
        card = card.child(prose(
            pal,
            "Starting ends rehearsal without carrying over its progress.",
        ));
    }

    card.child(buttons)
}

pub(super) fn changes(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let mut body = col()
        .w_full()
        .min_w(0.)
        .gap(8.)
        .child(change_card(state, pal, goof));
    if let Some(card) = pending_change_card(state, pal, goof) {
        body = body.child(card);
    }
    body
}

fn stream_stop_card(state: &Ui, pal: &Pal, instance: &InstanceRow) -> El {
    let action_key = format!("stream-stop:{}", instance.id);
    let mut out = titled_card(
        pal,
        "Stream stop",
        Some("Allow this goof to end your live OBS broadcast once."),
    );
    out = out.child(
        status_dot(
            pal,
            if instance.stream_stop_armed {
                "Stream stop is armed for this goof"
            } else {
                "Stream stop is not armed"
            },
            if instance.stream_stop_armed {
                Tone::Warning
            } else {
                Tone::Muted
            },
        )
        .test_id("stream-stop-status"),
    );
    let pending = state.is_pending(&action_key);
    let instance_id = instance.id.clone();
    if instance.stream_stop_armed {
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(
                    neutral_button_state(pal, "Disarm stream stop", pending)
                        .test_id("stream-stop-disarm")
                        .on_press(move |s: &mut Ui| {
                            s.dispatch(
                                format!("stream-stop:{}", instance_id),
                                Command::InstanceStreamStop {
                                    instance_id: instance_id.clone(),
                                    armed: false,
                                },
                            );
                        }),
                ),
        );
    } else {
        out = out.child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(
                    button_state(pal, "Arm stream stop", pending)
                        .test_id("stream-stop-arm")
                        .on_press(move |s: &mut Ui| {
                            let action_key = format!("stream-stop:{}", instance_id);
                            let id = instance_id.clone();
                            s.open_confirm(
                                "Arm stream stop for this goof?",
                                "This goof can end your live OBS broadcast once. This can’t be undone.",
                                "Arm stream stop",
                                action_key,
                                Command::InstanceStreamStop {
                                    instance_id: id,
                                    armed: true,
                                },
                            );
                        }),
                ),
        );
    }
    out
}

fn placement_card(state: &Ui, pal: &Pal, instance: &InstanceRow) -> El {
    let p = &instance.placement;
    let hint = |label: &str| {
        text(label.to_owned())
            .font(UI_SMALL)
            .color(pal.text_muted)
            .w_full()
            .min_w(0.0)
            .wrap()
    };
    let controls = || {
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
    };
    let action = |label: &str, action: PlacementAction, primary: bool| {
        let instance_id = instance.id.clone();
        let key = format!("placement:{instance_id}:{action:?}");
        let pending = state.is_pending(&key);
        let button = if primary {
            button_state(pal, label, pending)
        } else {
            neutral_button_state(pal, label, pending)
        };
        button.on_press(move |s: &mut Ui| {
            s.dispatch(
                key.clone(),
                Command::Placement {
                    instance_id: instance_id.clone(),
                    action: action.clone(),
                },
            );
        })
    };
    let mut out = titled_card(pal, "Overlay placement", None);
    if p.following {
        return out.child(prose(pal, &p.status))
            .child(hint("Follows position, size and visibility while running. Stop following leaves the Browser Source in OBS."))
            .child(controls().child(action("Stop following", PlacementAction::Stop, false)));
    }
    let mut setup = controls().child(
        action("Choose OBS source", PlacementAction::Scenes, false).test_id("placement-choose"),
    );
    if !p.scenes.is_empty() {
        setup = setup.child(action("Cancel placement", PlacementAction::Stop, false));
    }
    out = out.child(setup)
        .child(hint("Manual setup: choose Copy URL in Live. In OBS, add a 1920 × 1080 Browser Source above your webcam or other source and resize it to fit."));
    if !p.status.is_empty() {
        out = out.child(prose(pal, &p.status));
    }
    if !p.scenes.is_empty() {
        let mut scenes = controls();
        for name in &p.scenes {
            scenes = scenes.child(action(
                name,
                PlacementAction::Scene(name.clone()),
                p.scene == *name,
            ));
        }
        out = out.child(section(pal, "Scenes")).child(scenes);
    }
    if !p.sources.is_empty() {
        let mut sources = controls();
        for (id, name) in &p.sources {
            let duplicate = p
                .sources
                .iter()
                .any(|(other, label)| other != id && label == name);
            let label = if duplicate {
                format!("{name} (#{id})")
            } else {
                name.clone()
            };
            sources = sources.child(action(
                &label,
                PlacementAction::Preview(*id),
                p.selected == Some(*id),
            ));
        }
        out = out.child(section(pal, "Sources")).child(sources);
    }
    if let (Some(preview), Some(source)) = (&p.preview, p.selected) {
        let [w, h] = p.canvas;
        let [x, y, width, height] = p.region;
        let mut preview_row = controls();
        if w > 0.0 && h > 0.0 {
            let scale = (200.0 / w).min(112.0 / h);
            let mut canvas = el()
                .size(w * scale, h * scale)
                .fill(pal.bg_base)
                .border(1.0, pal.border_base);
            let left = x.max(0.0);
            let top = y.max(0.0);
            let right = (x + width).min(w);
            let bottom = (y + height).min(h);
            if right > left && bottom > top {
                canvas = canvas.child(
                    el().absolute(left * scale, top * scale)
                        .size((right - left) * scale, (bottom - top) * scale)
                        .fill(pal.accent),
                );
            }
            preview_row = preview_row.child(canvas);
        }
        out = out.child(section(pal, "Preview"))
            .child(preview_row.child(prose(pal,preview).min_w(0.0)))
            .child(hint("This diagram shows placement only. Add to OBS puts the overlay directly above this source and follows its size, position and visibility. Viewers may see it immediately."))
            .child(controls().child(action("Add to OBS",PlacementAction::Add {scene:p.scene.clone(), source, region:p.region},true)));
    }
    out
}

fn rename_card(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let mut out = titled_card(
        pal,
        "Rename goof",
        Some("The name is shown in the Dashboard, Library and Studio."),
    );
    out = out.child(
        text_input(state.input("studio.name"), MD)
            .key("studio.name")
            .w_full()
            .min_w(0.0)
            .h(32.0)
            .px(8.0)
            .radius(ROW_RADIUS)
            .fill(pal.bg_base)
            .border(1.0, pal.border_base)
            .color(pal.text)
            .placeholder("Goof name", pal.text_faint)
            .role("textbox")
            .label("Goof name")
            .focus_ring(2.0, 1.0, pal.border_focus)
            .on_edit(|s: &mut Ui| s.input_mut("studio.name")),
    );
    let save_id = goof.id.clone();
    let save_key = format!("rename:{}", goof.id);
    out = out.child(
        row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(el().grow(1.0))
            .child(neutral_button(pal, "Cancel name").on_press(|s: &mut Ui| s.cancel_goof_rename()))
            .child(
                button_state(pal, "Save name", state.is_pending(&save_key))
                    .on_press(move |s: &mut Ui| s.save_goof_rename(&save_id)),
            ),
    );
    out
}

fn request_messages(mut out: El, pal: &Pal, job: &CreationRow) -> El {
    out = out.child(message_bubble(pal, &job.description));
    if job.stage != "awaiting_contract"
        && let Some(review) = job.result.get("review").and_then(Value::as_array)
    {
        for message in review {
            if let Some(text) = message["text"].as_str().filter(|text| !text.is_empty()) {
                out = out.child(if message["role"] == "user" {
                    message_bubble(pal, text)
                } else {
                    prose(pal, text)
                });
            }
        }
    }
    out
}

fn change_card(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let mut thread: Vec<_> = state
        .snapshot
        .creation
        .iter()
        .filter(|job| job.mode == "revise" && job.goof_id.as_deref() == Some(&goof.id))
        .collect();
    thread.sort_by_key(|job| (job.created_at, &job.id));
    let job = thread.pop();
    let active = job.map(|job| job.is_open()).unwrap_or(false);
    let mut out = titled_card(
        pal,
        "Ask for a change",
        Some("Describe what should be different; nothing changes until you approve it."),
    );
    for prior in thread {
        out = request_messages(out, pal, prior);
        let reply = match prior.stage.as_str() {
            "done" => "Change approved and built.",
            "answered" => prior.result_text("reply").unwrap_or("Answered."),
            "blocked" => prior
                .result_text("reason")
                .unwrap_or("That change was blocked."),
            "cancelled" => "Change cancelled.",
            _ => "That change didn’t finish.",
        };
        out = out.child(prose(pal, reply));
    }
    if let Some(job) = job {
        out = request_messages(out, pal, job);
        match job.stage.as_str() {
            "interpreting" | "accepting" | "building" | "verifying" => {
                out = out.child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .gap(8.0)
                        .items_center()
                        .child(waiting_dots(pal, "studio-revising"))
                        .child(
                            text(revision_stage_text(&job.stage))
                                .font(UI_SMALL)
                                .color(pal.text_muted),
                        ),
                );
            }
            "awaiting_contract" => {
                out = out.child(super::customize::contract_card(state, pal, job));
            }
            "blocked" => {
                out = out.child(super::customize::outcome_card(state, pal, job));
            }
            "done" => {
                out = out.child(status_dot(pal, "The new version is ready", Tone::Success));
                out = out.child(prose(
                    pal,
                    if job.viewer_overlay == Some(false) { "The updated goof shows nothing on stream. Restart the goof and refresh any open overlay." } else { "Restart the goof to use the update, then refresh any open overlay." },
                ));
            }
            "answered" => {
                out = out.child(status_dot(pal, "Answered — nothing changed", Tone::Muted));
                if let Some(reply) = job.result_text("reply")
                    && !reply.trim().is_empty()
                {
                    out = out.child(prose(pal, reply));
                }
            }
            "failed" => {
                let detail = job
                    .error
                    .clone()
                    .unwrap_or_else(|| "The change did not finish.".to_string());
                out = out.child(status_dot(pal, &detail, Tone::Danger));
            }
            "cancelled" => {
                out = out.child(status_dot(pal, "The change was cancelled", Tone::Muted));
            }
            "interrupted" => {
                out = out.child(interrupted_row(state, pal, job));
            }
            _ => {}
        }
    } else {
        out = out.child(status_dot(pal, "No change asked yet", Tone::Muted));
    }
    if !active {
        let placeholder = "e.g. make the winner's name bigger and clear it after 10s";
        out = out.child(
            text_input(&state.composer, MD)
                .key("studio.change")
                .w_full()
                .min_w(0.0)
                .min_h(56.0)
                .max_h(140.0)
                .px(8.0)
                .py(6.0)
                .radius(ROW_RADIUS)
                .fill(pal.bg_base)
                .border(1.0, pal.border_base)
                .color(pal.text)
                .placeholder(placeholder, pal.text_faint)
                .role("textbox")
                .label("Ask for a change")
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(|s: &mut Ui| &mut s.composer),
        );
        let has_text = !state.composer.text.trim().is_empty();
        let goof_id = goof.id.clone();
        let send_key = format!("creation-revise:{}", goof.id);
        let actions = row()
            .w_full()
            .min_w(0.0)
            .gap(8.0)
            .items_center()
            .flex_wrap()
            .child(row().grow(1.0).min_w(0.0))
            .child(
                primary_action(pal, "Send", has_text, state.is_pending(&send_key))
                    .on_press(move |s: &mut Ui| s.revise_goof(&goof_id)),
            );
        out = out.child(actions);
    }
    out
}

fn message_bubble(pal: &Pal, body: &str) -> El {
    col().w_full().min_w(0.0).items_end().child(
        col()
            .max_w(560.0)
            .min_w(0.0)
            .px(10.0)
            .py(6.0)
            .radius(10.0)
            .fill(pal.layer2)
            .child(
                text(body.to_string())
                    .font(BUBBLE)
                    .color(pal.text)
                    .min_w(0.0)
                    .wrap(),
            ),
    )
}

fn revision_stage_text(stage: &str) -> &'static str {
    match stage {
        "interpreting" => "Understanding your change…",
        "accepting" => "Writing the acceptance tests…",
        "building" => "Working on the change…",
        "verifying" => "Checking the change…",
        _ => "Working…",
    }
}

fn interrupted_row(state: &Ui, pal: &Pal, job: &CreationRow) -> El {
    let resume_id = job.id.clone();
    let cancel_id = job.id.clone();
    let resume_pending = state.is_pending(&format!("creation-resume:{}", job.id));
    let cancel_pending = state.is_pending(&format!("creation-cancel:{}", job.id));
    col()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .child(status_dot(pal, "The change was interrupted", Tone::Warning))
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(el().grow(1.0))
                .child(
                    neutral_button_state(pal, "Cancel", cancel_pending)
                        .on_press(move |s: &mut Ui| s.creation_cancel(&cancel_id)),
                )
                .child(
                    button_state(pal, "Resume build", resume_pending)
                        .on_press(move |s: &mut Ui| s.creation_resume(&resume_id)),
                ),
        )
}
fn primary_action(pal: &Pal, label: &str, enabled: bool, pending: bool) -> El {
    let dimmed = !enabled || pending;
    let mut out = row()
        .h(28.0)
        .px(11.0)
        .gap(6.0)
        .items_center()
        .radius(ROW_RADIUS)
        .fill(if dimmed { pal.layer3 } else { pal.accent });
    let ink = if dimmed {
        pal.text_faint
    } else {
        pal.text_contrast
    };
    out = out.child(text(label).font(UI_MED).color(ink));
    if pending {
        out = out.child(text("…").font(UI_MED).color(pal.text_faint));
    }
    out.hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, label)
}

/// The goof the studio shows.
fn focused_goof(state: &Ui) -> Option<&GoofRow> {
    let id = state.focus.goof_id.as_deref()?;
    state.snapshot.goofs.iter().find(|goof| goof.id == id)
}

pub(super) fn panel_card(
    state: &Ui,
    pal: &Pal,
    goof: &GoofRow,
    target: PanelTarget,
    value: &Value,
) -> Option<El> {
    let entry = state
        .snapshot
        .panels
        .iter()
        .find(|entry| entry.panel_id == goof.id)?;
    let mut card = titled_card(pal, "Control panel", None);
    if let Some(manifest) = &entry.active {
        card = card.child(panel_host::render(state, pal, manifest, &target, value));
    } else if matches!(target, PanelTarget::Rehearsal(_)) {
        return None;
    } else {
        card = card.child(status_dot(
            pal,
            "The control panel is not applied",
            Tone::Muted,
        ));
    }
    if let Some(error) = &entry.error {
        card = card.child(status_dot(pal, error, Tone::Danger));
    }
    Some(card)
}

fn pending_change_card(state: &Ui, pal: &Pal, goof: &GoofRow) -> Option<El> {
    let rows: Vec<_> = state
        .snapshot
        .candidates
        .iter()
        .filter(|candidate| candidate.goof_id == goof.id && candidate.status == "ready")
        .collect();
    if rows.is_empty() {
        return None;
    }
    let mut out = titled_card(
        pal,
        "Review the change",
        Some("Nothing changes until you accept the new version."),
    );
    for candidate in rows {
        out = out.child(divider(pal));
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
                "The change updates the scenario tests",
                Tone::Warning,
            ));
        }
        if candidate.view_changed {
            out = out.child(status_dot(
                pal,
                "The change updates the view",
                Tone::Warning,
            ));
        }
        if candidate.requires_reset {
            out = out.child(status_dot(
                pal,
                "Applying resets the goof state",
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
                button_state(pal, "Accept", state.is_pending(&accept_key)).on_press(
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
        out = out.child(actions);
    }
    Some(out)
}
