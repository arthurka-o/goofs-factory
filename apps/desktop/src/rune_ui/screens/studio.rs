//! Studio prepares private practice on entry. Live starts only by explicit request.

use crate::creation::jobs::JobStage;
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, col, el, row};
use serde_json::Value;

use crate::rune_ui::model::{CreationRow, GoofRow, InstanceRow};
use crate::rune_ui::theme::{BUBBLE, MD, Pal, ROW_RADIUS, Tone, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{
    Clickable, button_state, divider, empty, neutral_button, neutral_button_state, prose,
    status_dot, titled_card, waiting_dots,
};
use crate::rune_ui::{Command, Layout, Ui, Workspace, panel_host};

use super::{Sheet, live, rehearsal, setup};
use crate::rune_ui::surface::{self, Glyph, body, glyph, icon_button, rule, small, tab, txt};
use rune::TextStyle;

impl Layout {
    pub(super) fn tight_studio(self) -> bool {
        self.width <= 730. && self.page_height() <= 700.
    }

    fn stack_modes(self) -> bool {
        self.width <= 560. && (self.width < 460. || !self.tight_studio())
    }

    pub(super) fn mode_height(self) -> f32 {
        if self.stack_modes() {
            79.
        } else if self.tight_studio() {
            48.
        } else if self.width <= 730. {
            58.
        } else if self.height <= 750. {
            64.
        } else if self.height <= 820. {
            70.
        } else if self.height >= 900. && self.width >= 1200. {
            86.
        } else {
            80.
        }
    }
    pub(super) fn studio_gap(self) -> f32 {
        if self.width <= 930. || self.height <= 750. {
            16.
        } else if self.height <= 820. {
            20.
        } else if self.height >= 900. && self.width >= 1200. {
            32.
        } else {
            26.
        }
    }
    pub(super) fn toolbar(self) -> f32 {
        if self.width <= 730. {
            44.
        } else if self.height <= 750. {
            45.
        } else if self.height <= 820. {
            49.
        } else {
            58.
        }
    }
}

pub(super) struct Split {
    pub main: f32,
    pub rail: f32,
    pub height: f32,
    gutter: f32,
    top: f32,
    bottom: f32,
}

impl Split {
    pub fn new(l: Layout, operating: bool) -> Self {
        let w = l.surface_width();
        if l.width <= 730. {
            let tight = l.tight_studio();
            let height = if operating { 210. } else { 230. };
            return Self {
                main: w,
                rail: w,
                height: if tight { height - 20. } else { height },
                gutter: 0.,
                top: if tight { 6. } else { 9. },
                bottom: if tight { 9. } else { 12. },
            };
        }
        let top = l.studio_gap() + if operating { 10. } else { 0. };
        let bottom = l.studio_gap();
        let room = l.page_height() - l.mode_height() - top - bottom;
        let (gutter, rail) = if operating {
            if l.width <= 815. {
                (17., w * 0.41)
            } else if l.width <= 1050. {
                (25., w * 0.40)
            } else {
                ((l.width * 0.038).clamp(24., 65.), (w * 0.43).min(530.))
            }
        } else {
            let g = if l.width <= 815. {
                16.
            } else if l.width <= 930. {
                19.
            } else if l.width <= 1140. {
                23.
            } else {
                (l.width * 0.024).clamp(20., 36.)
            };
            let rail = if l.width <= 815. {
                267.
            } else if l.width <= 930. {
                283.
            } else if l.width > 1050. && l.height <= 850. {
                (l.width * 0.30).clamp(325., 430.)
            } else if l.width <= 1140. {
                300.
            } else {
                (l.width * 0.29).clamp(300., 402.)
            };
            (g, rail)
        };
        let mut main = w - rail - 2. * gutter;
        if !operating {
            let tools = if l.height <= 820. { 136. } else { 148. };
            main = main.min(((room - l.toolbar() - tools) * 16. / 9.).max(465.));
        }
        Self {
            main,
            rail,
            height: room.max(if operating { 385. } else { 360. }),
            gutter,
            top,
            bottom,
        }
    }
    pub fn panes(&self, p: &Pal, left: El, right: El) -> El {
        let left = left.w(self.main).min_w(0.);
        let right = right.w(self.rail).min_w(0.);
        if self.gutter == 0. {
            // Keep the preview and feed in one flex column so wrapped controls reserve their real height.
            return left
                .pt(self.top)
                .pb(self.bottom)
                .child(col().w_full().pt(10.).pb(9.).child(rule(p)))
                .child(right);
        }
        let body = col()
            .w_full()
            .min_w(0.)
            .pt(self.top)
            .pb(self.bottom)
            .items_center();
        body.child(
            row()
                .min_w(0.)
                .items_start()
                .gap(self.gutter - 0.5)
                .child(left)
                .child(el().w(1.).h_full().fill(p.border_muted).a11y_hidden())
                .child(right),
        )
    }
}

pub fn view(s: &Ui, p: &Pal, l: Layout) -> El {
    let Some(g) = focused_goof(s) else {
        if s.workspace == Workspace::Live
            && let Some(id) = s.focus.goof_id.as_deref()
            && let Some(run) = s.focused_instance(id)
            && s.focus.instance_id.as_ref() == Some(&run.id)
            && run.retry_on_restart
        {
            return live::recovery(s, p, run, l);
        }
        return surface::page(l).child(empty(p, tr("Open a goof from Home or Library")));
    };
    let i = s.focused_instance(&g.id);
    let r = s.snapshot.rehearsal.as_ref().filter(|r| r.goof_id == g.id);
    let (header, content) = match s.workspace {
        Workspace::Configure => (
            config_header(s, p, g, l),
            setup::card(s, p, g, i.is_some() || r.is_some(), l),
        ),
        Workspace::Rehearse => {
            let content = if let Some(r) = r {
                rehearsal::view(s, p, g, r, l)
            } else {
                let mut out = col().w_full().items_center().pt(45.).gap(18.);
                if s.practice_stopped {
                    out = out.child(
                        surface::secondary(p, tr("Restart rehearsal"), Some(Glyph::Rotate))
                            .on_press(|s: &mut Ui| s.prepare_practice()),
                    );
                } else {
                    out = out.child(body(tr("Preparing private rehearsal…"), p.text_muted));
                }
                out
            };
            (mode_header(s, p, g, l), content)
        }
        Workspace::Live => (mode_header(s, p, g, l), live::view(s, p, g, i, l)),
    };
    let page = surface::page(l).child(header).child(rule(p)).child(
        content
            .key(format!("studio:{:?}:{}", s.workspace, g.id))
            .scroll(rune::ScrollSpec::default())
            .min_w(0.)
            .w_full()
            .shrink()
            .min_h(0.)
            .grow(1.),
    );
    if l.width < 850.
        && s.workspace != Workspace::Configure
        && let Some(prompt) = crate::rune_ui::rating::dialog::prompt(s, p, l.width)
    {
        page.child(rule(p)).child(prompt)
    } else {
        page
    }
}

fn heading(p: &Pal, label: &str, size: f32) -> El {
    txt(label, size, 610., size * 1.28, -size * 0.041, p.text)
        .role("heading")
        .level(1)
        .key("studio-name")
        .min_w(0.)
        .shrink()
        .truncate()
        .help(label)
}

fn config_header(s: &Ui, p: &Pal, g: &GoofRow, l: Layout) -> El {
    let narrow = l.width <= 700.;
    let pt = if narrow {
        20.
    } else {
        (l.width * 0.019).clamp(21., 26.)
    };
    let label = message("Configure {name}", &[&g.name]);
    let more = icon_button(p, Glyph::More, tr("Setup options"))
        .key("studio-options")
        .on_press(|s: &mut Ui| s.studio_sheet = Some(Sheet::Options));
    let cancel = if s.onboarding {
        tr("Skip for now")
    } else {
        tr("Cancel")
    };
    let cancel = row()
        .min_h(34.)
        .items_center()
        .px(if narrow { 0. } else { 9. })
        .radius(6.)
        .hover(p.hover)
        .clickable(p, cancel)
        .key("cancel-setup")
        .child(txt(cancel, 13., 540., 17., -0.156, p.text_muted))
        .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
            tx.instant();
            s.select_workspace(s.return_mode)
        });
    let save = setup::save_action(s, p, g);
    let title = row()
        .w_full()
        .min_w(0.)
        .items_center()
        .gap(10.)
        .child(heading(p, &label, pt))
        .child(el().grow(1.))
        .child(more);
    if narrow {
        col().w_full().py(15.).gap(10.).child(title).child(
            row()
                .w_full()
                .gap(6.)
                .items_center()
                .flex_wrap()
                .child(cancel)
                .child(el().grow(1.))
                .child(save),
        )
    } else {
        let h = if l.height <= 755. {
            65.
        } else if l.height <= 820. {
            72.
        } else {
            84.
        };
        title.min_h(h - 1.).child(cancel).child(save)
    }
}

fn mode_header(s: &Ui, p: &Pal, g: &GoofRow, l: Layout) -> El {
    let tiny = l.stack_modes();
    let narrow = l.width <= 730.;
    let h = l.mode_height() - 1.;
    let pt = if tiny {
        20.
    } else if narrow {
        19.
    } else {
        (l.width * 0.018).clamp(21., 25.)
    };
    let mut name = heading(p, &g.name, pt);
    let i = s.focused_instance(&g.id);
    let options = |label| {
        icon_button(p, Glyph::More, label)
            .key("studio-options")
            .on_press(|s: &mut Ui| s.studio_sheet = Some(Sheet::Options))
    };
    if i.is_some_and(|i| i.live_only.is_some()) {
        return row()
            .w_full()
            .min_w(0.)
            .min_h(h)
            .items_center()
            .child(name)
            .child(el().grow(1.))
            .child(options(tr("Live options")));
    }
    if let Some(i) = i.filter(|i| i.name != g.name && s.workspace == Workspace::Live) {
        name = col()
            .shrink()
            .min_w(0.)
            .child(name)
            .child(small(&i.name, p.text_muted).truncate());
    }
    let mut tabs = row()
        .key("studio-modes")
        .role("group")
        .label(tr("Studio mode"))
        .gap(if tiny {
            24.
        } else if narrow {
            17.
        } else if l.width <= 930. {
            20.
        } else {
            26.
        });
    for (mode, label) in [
        (Workspace::Rehearse, tr("Rehearse")),
        (Workspace::Live, tr("Live")),
    ] {
        let current = mode == s.workspace;
        let item = tab(
            p,
            label,
            if tiny { 42. } else { h },
            TextStyle::new(14., 520.).lh(18.2).tracking(-0.168),
            current,
            if p.dark {
                rune::Color::srgb_u8(129, 157, 255)
            } else {
                p.accent
            },
        );
        tabs = tabs.child(item.key(format!("mode:{mode:?}")).on_press(
            move |s: &mut Ui, tx: &mut rune::Tx| {
                if !current {
                    tx.instant();
                    s.select_workspace(mode)
                }
            },
        ));
    }
    let mut tools = row().items_center().gap(if narrow { 0. } else { 7. });
    if !s.simulation.editing() {
        let config = row()
            .h(34.)
            .px(if narrow { 6. } else { 9. })
            .gap(7.)
            .items_center()
            .radius(6.)
            .hover(p.hover)
            .clickable(p, tr("Configure"))
            .key("configure")
            .children((!narrow).then(|| glyph(Glyph::Sliders, 16., p.text)))
            .child(txt(tr("Configure"), 13.5, 540., 17.55, -0.162, p.text))
            .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                tx.instant();
                s.select_workspace(Workspace::Configure)
            });
        if l.width >= 850.
            && let Some(prompt) = crate::rune_ui::rating::dialog::prompt(s, p, l.width)
        {
            tools = tools
                .child(prompt)
                .child(row().px(7.).child(el().w(1.).h(18.).fill(p.border_base)));
        }
        tools = tools.child(config);
        let label = if s.workspace == Workspace::Live {
            tr("Live options")
        } else {
            tr("Rehearsal options")
        };
        tools = tools.child(options(label));
    }
    let mut title = row().min_w(0.).w_full().items_center().child(name);
    if tiny {
        title = title.min_h(h - 42.).child(el().grow(1.)).child(tools);
        col().w_full().child(title).child(tabs)
    } else {
        title
            .min_h(h)
            .child(el().w(if narrow {
                18.
            } else if l.width <= 930. {
                24.
            } else {
                (l.width * 0.03).clamp(23., 42.)
            }))
            .child(tabs)
            .child(el().grow(1.))
            .child(tools)
    }
}

pub(super) fn deck(
    s: &Ui,
    p: &Pal,
    target: panel_host::PanelTarget,
    defs: &Value,
    values: &Value,
    w: f32,
    h: f32,
) -> Option<panel_host::Deck> {
    let controls = |panel| rehearsal::controls(s, p, target, defs, values, w, panel);
    let Some(panel) = crate::rune_ui::panel_actions::active_panel(s) else {
        return Some(panel_host::Deck {
            actions: controls(None)?,
            stats: None,
            inline: false,
        });
    };
    // Bundled panels can omit manual controls. A workspace panel owns its entire layout.
    let extra = if panel.example {
        controls(Some(panel.manifest))
    } else {
        None
    };
    let mut deck = panel_host::render(s, p, panel, w, h);
    if let Some(extra) = extra {
        deck.actions = col().w_full().gap(6.).child(deck.actions).child(extra);
    }
    Some(deck)
}

pub(super) fn play_line(s: &Ui, p: &Pal, g: &GoofRow) -> Option<El> {
    let line = setup::instructions(s, g)?;
    let copy = line.clone();
    Some(
        row()
            .min_w(0.)
            .w_full()
            .gap(11.)
            .children(
                (s.workspace == Workspace::Rehearse)
                    .then(|| el().pt(2.).child(glyph(Glyph::Users, 17., p.text_faint))),
            )
            .child(small(&line, p.text_faint).min_w(0.).shrink().wrap())
            .child(
                icon_button(p, Glyph::Copy, tr("Copy instructions"))
                    .size(28., 28.)
                    .on_press(move |_: &mut Ui, tx: &mut rune::Tx| tx.copy(copy.clone())),
            ),
    )
}

pub(super) fn changes(state: &Ui, pal: &Pal, goof: &GoofRow, layout: Layout) -> El {
    let mut body = col()
        .w_full()
        .min_w(0.)
        .gap(8.)
        .child(change_card(state, pal, goof, layout));
    if let Some(card) = pending_change_card(state, pal, goof) {
        body = body.child(card);
    }
    body
}

pub(super) fn stream_stop_card(state: &Ui, pal: &Pal, instance: &InstanceRow) -> El {
    let action_key = format!("stream-stop:{}", instance.id);
    let mut out = titled_card(
        pal,
        tr("Stream stop"),
        Some(tr("Allow this goof to end your live OBS broadcast once.")),
    );
    out = out.child(
        status_dot(
            pal,
            if instance.stream_stop_armed {
                tr("Stream stop is armed for this goof")
            } else {
                tr("Stream stop is not armed")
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
                    neutral_button_state(pal, tr("Disarm stream stop"), pending)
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
                    button_state(pal, tr("Arm stream stop"), pending)
                        .test_id("stream-stop-arm")
                        .on_press(move |s: &mut Ui| {
                            let action_key = format!("stream-stop:{}", instance_id);
                            let id = instance_id.clone();
                            s.open_confirm(
                                tr("Arm stream stop for this goof?"),
                                tr("This goof can end your live OBS broadcast once. This can’t be undone."),
                                tr("Arm stream stop"),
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

pub(super) fn rename_card(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let mut out = titled_card(
        pal,
        tr("Rename goof"),
        Some(tr(
            "The name is shown on Home, in the Library and in Studio.",
        )),
    );
    out = out.child(
        crate::rune_ui::widgets::single_line(state.input("studio.name"), MD, 32.0)
            .key("studio.name")
            .w_full()
            .min_w(0.0)
            .px(8.0)
            .radius(ROW_RADIUS)
            .fill(pal.bg_base)
            .border(1.0, pal.border_base)
            .color(pal.text)
            .placeholder(tr("Goof name"), pal.text_faint)
            .role("textbox")
            .label(tr("Goof name"))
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
            .child(
                neutral_button(pal, tr("Cancel name"))
                    .on_press(|s: &mut Ui| s.cancel_goof_rename()),
            )
            .child(
                button_state(pal, tr("Save name"), state.is_pending(&save_key))
                    .on_press(move |s: &mut Ui| s.save_goof_rename(&save_id)),
            ),
    );
    out
}

fn request_messages(mut out: El, pal: &Pal, job: &CreationRow) -> El {
    out = out.child(message_bubble(pal, &job.description));
    if job.stage != JobStage::AwaitingContract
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

fn change_card(state: &Ui, pal: &Pal, goof: &GoofRow, layout: Layout) -> El {
    let mut thread: Vec<_> = state
        .snapshot
        .creation
        .iter()
        .filter(|job| job.mode == "revise" && job.goof_id.as_deref() == Some(&goof.id))
        .collect();
    thread.sort_by_key(|job| (job.created_at, &job.id));
    let job = thread.pop();
    let active = job.is_some_and(|job| job.stage.holds_target_lock());
    let mut out = titled_card(
        pal,
        tr("Ask for a change"),
        Some(tr(
            "Describe what should be different; nothing changes until you approve it.",
        )),
    );
    for prior in thread {
        out = request_messages(out, pal, prior);
        let reply = match prior.stage {
            JobStage::Done => tr("Change approved and built."),
            JobStage::Answered => prior.result_text("reply").unwrap_or(tr("Answered.")),
            JobStage::Blocked => prior
                .result_text("reason")
                .unwrap_or(tr("That change was blocked.")),
            JobStage::Cancelled => tr("Change cancelled."),
            _ => tr("That change didn’t finish."),
        };
        out = out.child(prose(pal, reply));
    }
    if let Some(job) = job {
        out = request_messages(out, pal, job);
        match job.stage {
            JobStage::Interpreting
            | JobStage::Accepting
            | JobStage::Building
            | JobStage::Verifying => {
                out = out.child(
                    row()
                        .w_full()
                        .min_w(0.0)
                        .gap(8.0)
                        .items_center()
                        .child(waiting_dots(pal, "studio-revising"))
                        .child(
                            text(revision_stage_text(job.stage))
                                .font(UI_SMALL)
                                .color(pal.text_muted),
                        ),
                );
            }
            JobStage::AwaitingContract => {
                out = out.child(super::customize::contract_card(state, pal, job, layout));
            }
            JobStage::Blocked => {
                out = out.child(super::customize::outcome_card(state, pal, job));
            }
            JobStage::Done if !job.matches_installation(goof) => {
                out = out.child(prose(
                    pal,
                    super::customize::previous_delivery_hint(Some(goof)),
                ));
            }
            JobStage::Done => {
                out = out.child(status_dot(
                    pal,
                    tr("The new version is ready"),
                    Tone::Success,
                ));
                out = out.child(prose(
                    pal,
                    if job.viewer_overlay == Some(false) { tr("The updated goof shows nothing on stream. Restart the goof and refresh any open overlay.") } else { tr("Restart the goof to use the update, then refresh any open overlay.") },
                ));
            }
            JobStage::Answered => {
                out = out.child(super::customize::answer(pal, job));
            }
            JobStage::Failed => {
                let detail = job
                    .error
                    .clone()
                    .unwrap_or_else(|| tr("The change did not finish.").to_string());
                out = out.child(status_dot(pal, &detail, Tone::Danger));
            }
            JobStage::Cancelled => {
                out = out.child(status_dot(pal, tr("The change was cancelled"), Tone::Muted));
            }
            JobStage::Interrupted => {
                out = out.child(interrupted_row(state, pal, job));
            }
            JobStage::Brainstorming => {}
        }
    } else {
        out = out.child(status_dot(pal, tr("No change asked yet"), Tone::Muted));
    }
    if !active {
        let placeholder = "e.g. make the winner's name bigger and clear it after 10s";
        let key = Ui::change_key(&goof.id);
        let edit = state.input(&key);
        out = out.child(
            crate::rune_ui::widgets::text_area(edit, 56.0)
                .key("studio.change")
                .w_full()
                .min_w(0.0)
                .max_h(140.0)
                .px(8.0)
                .py(6.0)
                .radius(ROW_RADIUS)
                .fill(pal.bg_base)
                .border(1.0, pal.border_base)
                .color(pal.text)
                .placeholder(tr(placeholder), pal.text_faint)
                .role("textbox")
                .label(tr("Ask for a change"))
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(move |s: &mut Ui| s.input_mut(&key)),
        );
        let has_text = !edit.text.trim().is_empty();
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
                primary_action(pal, tr("Send"), has_text, state.is_pending(&send_key))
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

fn revision_stage_text(stage: JobStage) -> &'static str {
    match stage {
        JobStage::Interpreting => tr("Understanding your change…"),
        JobStage::Accepting => tr("Writing the acceptance tests…"),
        JobStage::Building => tr("Working on the change…"),
        JobStage::Verifying => tr("Checking the change…"),
        _ => tr("Working…"),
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
        .child(status_dot(
            pal,
            tr("The change was interrupted"),
            Tone::Warning,
        ))
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .flex_wrap()
                .child(el().grow(1.0))
                .child(
                    neutral_button_state(pal, tr("Cancel"), cancel_pending)
                        .on_press(move |s: &mut Ui| s.creation_cancel(&cancel_id)),
                )
                .child(
                    button_state(pal, tr("Resume build"), resume_pending)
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
        .disabled(dimmed)
}

/// The goof the studio shows.
pub(super) fn focused_goof(state: &Ui) -> Option<&GoofRow> {
    let id = state.focus.goof_id.as_deref()?;
    state.snapshot.library_goof(id).or_else(|| {
        if state.workspace != Workspace::Live {
            return None;
        }
        state.focused_instance(id)?.live_only.as_deref()
    })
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
        tr("Review the change"),
        Some(tr("Nothing changes until you accept the new version.")),
    );
    for candidate in rows {
        out = out.child(divider(pal));
        out = out.child(super::candidate_preview(state, pal, candidate));
        if candidate.preview_status != "captured" && candidate.status != "accepted" {
            out = out.child(status_dot(
                pal,
                tr("Accepting needs a clean captured preview"),
                Tone::Warning,
            ));
        }
        if candidate.test_diff {
            out = out.child(status_dot(
                pal,
                tr("The change updates the scenario tests"),
                Tone::Warning,
            ));
        }
        if candidate.view_changed {
            out = out.child(status_dot(
                pal,
                tr("The change updates the view"),
                Tone::Warning,
            ));
        }
        let needs_stop = candidate.requires_reset
            && state
                .snapshot
                .instances
                .iter()
                .any(|i| i.goof_id == goof.id && (i.status == "running" || i.retry_on_restart));
        if candidate.requires_reset {
            let note = if needs_stop {
                tr(
                    "Stop every running copy of this goof and finish saving before resetting progress.",
                )
            } else {
                tr("Applying resets the goof state")
            };
            out = out.child(small(note, pal.warning_fg).min_w(0.).wrap());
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
                primary_action(
                    pal,
                    tr("Accept"),
                    !needs_stop,
                    state.is_pending(&accept_key),
                )
                .on_press(move |s: &mut Ui| {
                    s.dispatch(
                        format!("accept:{}", id),
                        Command::GoofAccept {
                            candidate_id: id.clone(),
                            accept_test_changes: accept_tests,
                            accept_view_change: accept_view,
                            reset_state,
                        },
                    );
                }),
            );
        }
        if candidate.status != "accepted" {
            let reject_id = candidate.id.clone();
            let reject_key = format!("reject:{}", candidate.id);
            actions = actions.child(
                neutral_button_state(pal, tr("Reject"), state.is_pending(&reject_key)).on_press(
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
