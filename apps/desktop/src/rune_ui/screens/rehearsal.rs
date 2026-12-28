//! Studio rehearsal only sends commands to the disposable runner.

use crate::instances::rehearsal::{Action, CROWD, Role, Subscription, View, viewer_name};
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use crate::rune_ui::{
    Command, PanelTarget, Ui,
    model::GoofRow,
    theme::{H2, Pal, ROW_H, UI_MED, UI_SMALL},
    widgets::{Clickable, button, field_at_height, neutral_button},
};
use rune::{El, col, el, row};
use serde_json::{Value, json};

fn actions() -> El {
    row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_center()
        .flex_wrap()
}

fn send(pal: &Pal, id: &str, label: &str, action: Action) -> El {
    let id = id.to_owned();
    neutral_button(pal, label)
        .on_press(move |s: &mut Ui| s.send(Command::Rehearse(id.clone(), action.clone())))
}

use super::{
    Sheet, activity, setup,
    studio::{self, Split},
};
use crate::rune_ui::{
    Layout, placement,
    surface::{self, Glyph, body, glyph, icon_button, rule, small, txt},
    widgets::single_line,
};
fn input(state: &Ui, pal: &Pal, key: &str, label: &str, height: f32) -> El {
    let key = key.to_owned();
    field_at_height(pal, state.input(&key), label, height)
        .key(key.clone())
        .min_w(0.0)
        .on_edit(move |s: &mut Ui| s.input_mut(&key))
}

pub(super) fn viewer_color(pal: &Pal, name: &str) -> rune::Color {
    let colors = if pal.dark {
        [
            "#96baff", "#71d8ad", "#eeb765", "#f099c5", "#bbacff", "#7ad9e3",
        ]
    } else {
        [
            "#224dc1", "#087456", "#945000", "#a82569", "#6845b3", "#08677b",
        ]
    };
    let index = name
        .to_lowercase()
        .bytes()
        .fold(0usize, |acc, b| (acc * 31 + usize::from(b)) % colors.len());
    rune::hex(colors[index]).unwrap_or(pal.text)
}

pub(super) fn simulator(state: &Ui, pal: &Pal, r: &View) -> El {
    use crate::instances::rehearsal::events;
    let user = viewer_name(&state.input_text("practice.user"));
    let mut choices = actions();
    let selected = state.input_text("practice.event");
    let mut out = col().w_full().min_w(0.).gap(8.).child(
        text(message("Simulate as {user}", &[&user]))
            .font(H2)
            .color(pal.text),
    );
    for (kind, name, default) in events() {
        let name = tr(name);
        let default = if kind == "redemption" {
            r.defs["controls"]
                .as_array()
                .into_iter()
                .flatten()
                .find_map(|d| {
                    let title = d["reward"].as_str()?;
                    let binding = d["bindingId"].as_str()?;
                    Some(
                        r.controls[format!("{binding}_reward_title")]
                            .as_str()
                            .unwrap_or(title),
                    )
                })
                .unwrap_or_else(|| tr(default))
        } else if matches!(kind, "poll" | "prediction") {
            tr(default)
        } else {
            default
        };
        if selected == kind {
            let session = r.id.clone();
            let who = user.clone();
            out = out.child(text(name).font(UI_MED).color(pal.text));
            if kind == "subscription" {
                let mut tiers = actions();
                let chosen = state.input_text("practice.detail");
                for tier in ["Tier 1", "Tier 2", "Tier 3"] {
                    let active = chosen == tier || (chosen.is_empty() && tier == default);
                    let item = if active {
                        button(pal, tr(tier))
                    } else {
                        neutral_button(pal, tr(tier))
                    };
                    tiers = tiers.child(item.checked(active).on_press(move |s: &mut Ui| {
                        s.input_mut("practice.detail").text = tier.into()
                    }));
                }
                out = out.child(tiers);
            } else if !default.is_empty() {
                let label = match kind {
                    "raid" => tr("Viewers"),
                    "cheer" => tr("Bits"),
                    "gift" => tr("Gift subscriptions"),
                    "redemption" => tr("Reward title"),
                    _ => tr("Title"),
                };
                out = out
                    .child(text(label).font(UI_SMALL).color(pal.text_muted))
                    .child(input(state, pal, "practice.detail", default, ROW_H));
            }
            let default = default.to_owned();
            out = out.child(actions().child(button(pal, tr("Send event")).on_press(
                move |s: &mut Ui| {
                    let detail = s.input_text("practice.detail");
                    let detail = if detail.trim().is_empty() {
                        default.to_string()
                    } else {
                        detail
                    };
                    s.send(Command::Rehearse(
                        session.clone(),
                        Action::Simulate(who.clone(), kind.into(), detail),
                    ));
                    s.input_mut("practice.event").text.clear();
                    s.studio_sheet = None;
                },
            )));
        } else {
            choices = choices.child(neutral_button(pal, name).on_press(move |s: &mut Ui| {
                s.input_mut("practice.event").text = kind.into();
                *s.input_mut("practice.detail") = Default::default();
            }));
        }
    }
    out.child(choices)
}
pub(super) fn viewer_picker(state: &Ui, pal: &Pal, r: &View) -> El {
    let user = viewer_name(&state.input_text("practice.user"));
    let profile = r.persona(&user);
    let mut out = col().min_w(0.).w_full().gap(12.).child(input(
        state,
        pal,
        "practice.user",
        tr("Viewer (Alex)"),
        38.,
    ));
    let mut roster = actions();
    for (name, ..) in CROWD {
        roster = roster.child(neutral_button(pal, name).on_press(move |s: &mut Ui| {
            *s.input_mut("practice.user") = rune::TextEdit::new(name);
        }));
    }
    out = out.child(roster);
    let mut roles = actions();
    for role in [Role::Viewer, Role::Moderator, Role::Vip, Role::Broadcaster] {
        let item = if profile.role == role {
            button(pal, tr(role.label()))
        } else {
            neutral_button(pal, tr(role.label()))
        };
        let session = r.id.clone();
        let who = user.clone();
        roles = roles.child(item.on_press(move |s: &mut Ui| {
            s.send(Command::Rehearse(
                session.clone(),
                Action::Role(who.clone(), role),
            ));
        }));
    }
    let mut subs = actions();
    for subscription in [
        Subscription::None,
        Subscription::Unknown,
        Subscription::Tier1,
        Subscription::Tier2,
        Subscription::Tier3,
    ] {
        let item = if profile.subscription == subscription {
            button(pal, tr(subscription.label()))
        } else {
            neutral_button(pal, tr(subscription.label()))
        };
        let session = r.id.clone();
        let who = user.clone();
        subs = subs.child(item.on_press(move |s: &mut Ui| {
            s.send(Command::Rehearse(
                session.clone(),
                Action::Subscription(who.clone(), subscription),
            ));
        }));
    }
    out = out
        .child(small(tr("Role"), pal.text_muted))
        .child(roles)
        .child(small(tr("Subscription"), pal.text_muted))
        .child(subs);
    out.child(actions().child(el().grow(1.)).child(
        surface::primary(pal, tr("Done"), true).on_press(|s: &mut Ui| s.studio_sheet = None),
    ))
}
fn composer(state: &Ui, p: &Pal, r: &View, example: String, sample: bool, stacked: bool) -> El {
    let id = r.id.clone();
    let user = viewer_name(&state.input_text("practice.user"));
    let who = row()
        .min_w(0.)
        .shrink()
        .gap(7.)
        .items_center()
        .h(32.)
        .radius(6.)
        .hover(p.hover)
        .clickable(p, tr("Viewer details"))
        .key("practice.viewer")
        .child(small(tr("As"), p.text_muted))
        .child(
            txt(&user, 13., 560., 19.5, -0.16, p.text_accent)
                .min_w(0.)
                .shrink()
                .truncate(),
        )
        .child(glyph(Glyph::Down, 13., p.icon_base))
        .on_press(|s: &mut Ui| s.studio_sheet = Some(Sheet::Viewer));
    let event = surface::tool(p, Glyph::Plus, tr("Event"))
        .px(0.)
        .key("practice.add-event")
        .on_press(|s: &mut Ui| {
            s.inputs.remove("practice.event");
            s.inputs.remove("practice.detail");
            s.studio_sheet = Some(Sheet::Simulate);
        });
    let field = single_line(
        state.input("practice.message"),
        crate::rune_ui::theme::MD,
        31.,
    )
    .min_w(0.)
    .shrink()
    .grow(1.)
    .color(p.text)
    .role("textbox")
    .label(tr("Test message"))
    .key("practice.message")
    .placeholder(
        if sample {
            example.as_str()
        } else {
            tr("Test message")
        },
        p.text_faint,
    )
    .radius(3.)
    .focus_ring(1., 3., p.border_focus)
    .on_edit(|s: &mut Ui| s.input_mut("practice.message"));
    let send = move |s: &mut Ui| {
        if s.snapshot.rehearsal.as_ref().is_none_or(|r| r.id != id) {
            return;
        }
        let draft = s.input_text("practice.message");
        let text = if draft.trim().is_empty() {
            example.clone()
        } else {
            draft
        };
        if text.trim().is_empty() || text.chars().count() > 500 {
            return;
        }
        s.send(Command::Rehearse(
            id.clone(),
            Action::Chat(s.input_text("practice.user"), text),
        ));
        *s.input_mut("practice.message") = Default::default();
    };
    let enter = send.clone();
    let draft = state.input_text("practice.message");
    let too_long = draft.chars().count() > 500;
    let enabled = !too_long && (sample || !draft.trim().is_empty());
    let button = if sample {
        tr("Send example")
    } else {
        tr("Send")
    };
    let submit = row()
        .min_h(30.)
        .px(10.)
        .items_center()
        .radius(5.)
        .fill(if enabled { p.layer4 } else { p.layer2 })
        .hover(p.hover)
        .press(p.pressed)
        .clickable(
            p,
            if sample {
                button
            } else {
                tr("Send test message")
            },
        )
        .disabled(!enabled)
        .child(txt(
            button,
            12.5,
            540.,
            15.,
            -0.125,
            if enabled { p.text } else { p.text_faint },
        ))
        .on_press(send);
    col()
        .w_full()
        .min_w(0.)
        .gap(if stacked { 3. } else { 5. })
        .pt(if stacked { 3. } else { 9. })
        .child(
            row()
                .w_full()
                .min_w(0.)
                .items_center()
                .gap(6.)
                .child(who)
                .child(el().grow(1.))
                .child(event),
        )
        .child(
            row()
                .w_full()
                .min_w(0.)
                .gap(9.)
                .items_center()
                .py(7.)
                .pl(13.)
                .pr(7.)
                .radius(9.)
                .fill(p.layer2)
                .border(1., p.border_base)
                .child(field.on_submit(move |s: &mut Ui, _| enter(s)))
                .child(submit),
        )
        .children(
            too_long
                .then(|| small(tr("Shorten the message to 500 characters."), p.danger_fg).wrap()),
        )
}

fn chat(state: &Ui, p: &Pal, g: &GoofRow, r: &View, split: &Split, l: Layout) -> El {
    let id = r.id.clone();
    let toggle = surface::switch(p, tr("Auto chat"), r.chatter)
        .key("practice.chatter")
        .on_press(move |s: &mut Ui| s.send(Command::Rehearse(id.clone(), Action::Chatter)));
    let mut tools = row().items_center().gap(6.).child(toggle);
    if r.chatter {
        let next = match r.chatter_rate {
            1 => 2,
            2 => 4,
            _ => 1,
        };
        let id = r.id.clone();
        let label = message("Speed: {}×", &[&r.chatter_rate]);
        tools = tools.child(
            surface::link(p, &format!("{}×", r.chatter_rate))
                .label(&label)
                .help(&label)
                .on_press(move |s: &mut Ui| {
                    s.send(Command::Rehearse(id.clone(), Action::ChatterRate(next)))
                }),
        );
    }
    let size = if split.rail < 290. && r.chatter {
        13.
    } else {
        15.
    };
    let stacked = l.width <= 730.;
    let head = row()
        .w_full()
        .min_w(0.)
        .min_h(if stacked { 36. } else { l.toolbar() })
        .gap(4.)
        .flex_wrap()
        .child(
            txt(tr("Simulated chat"), size, 560., 21., -0.31, p.text)
                .role("heading")
                .level(2)
                .pt(6.),
        )
        .child(el().grow(1.))
        .child(tools);
    let example = setup::example(&r.defs, &r.controls)
        .or_else(|| g.example.as_ref().map(|(_, m)| m.clone()))
        .unwrap_or_default();
    let sample = state.input_text("practice.message").trim().is_empty() && !example.is_empty();
    let chat = if stacked {
        col().grow(1.).min_h(split.height).max_h(430.)
    } else if !r.visual {
        col().h(split.height.clamp(370., 630.))
    } else {
        let height =
            (split.main * 9. / 16. + l.toolbar() + if l.height <= 820. { 118. } else { 136. })
                .min(split.height)
                .max(340.);
        col().h(height)
    };
    chat.min_w(0.)
        .child(head)
        .child(activity::simulated(p, r, sample, split.rail, stacked))
        .child(composer(state, p, r, example, sample, stacked))
}
#[allow(clippy::too_many_arguments)]
pub(super) fn slider(
    state: &Ui,
    pal: &Pal,
    uid: String,
    def: &Value,
    current: &Value,
    label: &str,
    width: f32,
    make: impl Fn(Value) -> Command + Clone + 'static,
) -> El {
    let min = def["min"].as_f64().unwrap_or(0.);
    let max = def["max"].as_f64().unwrap_or(100.).max(min);
    let step = def["step"].as_f64().filter(|n| *n > 0.).unwrap_or(1.);

    let value = state
        .slider_drag
        .as_ref()
        .filter(|(k, _)| *k == uid)
        .map(|(_, v)| *v)
        .or_else(|| current.as_f64())
        .unwrap_or(min)
        .clamp(min, max);
    let span = (max - min).max(f64::EPSILON);
    let travel = width - 14.;
    let x = ((value - min) / span) as f32 * travel;

    let quantize = move |n: f64| (min + ((n - min) / step).round() * step).clamp(min, max);
    let change = move |s: &mut Ui, n: f64| {
        let v = quantize(n);
        let payload = if v.fract() == 0. {
            json!(v as i64)
        } else {
            json!(v)
        };
        s.send(make(payload));
    };
    let set = change.clone();
    let bump = change.clone();
    let track = el()
        .key(uid.clone())
        .size(width, 30.)
        .role("slider")
        .label(label)
        .range_value(value, min, max)
        .range_step(step)
        .focusable(true)
        .tab_always(true)
        .focus_ring(2., 1., pal.border_focus)
        .on_step(move |s: &mut Ui, n, _| bump(s, value + f64::from(n) * step))
        .on_set_value(move |s: &mut Ui, n, _| set(s, n))
        .on_drag(move |s: &mut Ui, d: &mut rune::Drag, _| {
            let next = quantize(min + f64::from(((d.x - 7.) / travel).clamp(0., 1.)) * span);
            if d.phase == rune::Phase::Up {
                s.slider_drag = None;
                if !d.cancelled() {
                    change(s, next)
                }
            } else {
                s.slider_drag = Some((uid.clone(), next))
            }
        })
        .child(
            el().size(width, 4.)
                .absolute(0., 13.)
                .radius(2.)
                .fill(pal.border_base),
        )
        .child(
            el().size(x + 7., 4.)
                .absolute(0., 13.)
                .radius(2.)
                .fill(pal.accent),
        )
        .child(
            el().size(14., 14.)
                .absolute(x, 8.)
                .radius(7.)
                .fill(pal.accent)
                .border(2., pal.bg_base),
        );
    row()
        .items_center()
        .gap(10.)
        .child(text(label).font(UI_MED).color(pal.text))
        .child(track)
        .child(text(value.to_string()).font(UI_MED).color(pal.text_accent))
}

fn update(target: &PanelTarget, key: &str, v: Value) -> Command {
    match target {
        PanelTarget::Rehearsal(id) => Command::Rehearse(id.clone(), Action::Control(key.into(), v)),
        PanelTarget::Live(id) => Command::LiveControl(id.clone(), key.into(), v),
    }
}
pub(super) fn controls(
    state: &Ui,
    pal: &Pal,
    target: PanelTarget,
    defs: &Value,
    values: &Value,
    width: f32,
    example_panel: Option<&goofs_protocol::PanelManifest>,
) -> Option<El> {
    let id = match &target {
        PanelTarget::Rehearsal(id) | PanelTarget::Live(id) => id,
    };
    let mut extra = actions();
    let mut has_extra = false;
    let authored: Vec<_> = example_panel
        .into_iter()
        .flat_map(|p| &p.tree.nodes)
        .filter_map(crate::rune_ui::panel_host::node_action)
        .collect();
    let manual = |def: &Value| {
        crate::instances::setup::assignment(def).is_none()
            && !authored
                .iter()
                .any(|action| def["id"] == crate::goofs::panel::control_id(action))
    };
    if let Some(defs) = defs["controls"].as_array().filter(|d| d.iter().any(manual)) {
        let mut controls = col().w_full().min_w(0.).gap(6.);
        let mut items = actions();
        let slider_keys: Vec<_> = defs
            .iter()
            .filter(|d| d["kind"] == "slider")
            .filter_map(|d| d["id"].as_str())
            .collect();
        for def in defs.iter().filter(|d| manual(d)) {
            let Some(key) = def["id"].as_str() else {
                continue;
            };
            let label = def["label"].as_str().unwrap_or(key);
            let label = if example_panel.is_some() {
                tr(label)
            } else {
                label
            };
            let current = &values[key];
            let control = |name: &str, v: Value| {
                let cmd = update(&target, key, v);
                neutral_button(pal, name).on_press(move |s: &mut Ui| s.send(cmd.clone()))
            };
            if def["kind"] == "button"
                && slider_keys.iter().any(|k| {
                    key.strip_prefix(k)
                        .is_some_and(|tail| matches!(tail, "_up" | "_down"))
                })
            {
                extra = extra.child(control(label, json!(true)));
                has_extra = true;
                continue;
            }
            items = match def["kind"].as_str().unwrap_or_default() {
                "button" => items.child(control(label, json!(true))),
                "toggle" => items.child(control(
                    &format!(
                        "{label}: {}",
                        if current == true { tr("on") } else { tr("off") }
                    ),
                    json!(current != true),
                )),
                "slider" => {
                    let dst = target.clone();
                    let k = key.to_owned();
                    items.child(slider(
                        state,
                        pal,
                        format!("slider:{id}:{key}"),
                        def,
                        current,
                        label,
                        (width - 320.).clamp(110., 260.),
                        move |v| update(&dst, &k, v),
                    ))
                }
                "select" => {
                    for v in def["options"].as_array().into_iter().flatten() {
                        if let Some(name) = v.as_str() {
                            items = items.child(control(&format!("{label}: {name}"), v.clone()));
                        }
                    }
                    items
                }
                "text" => {
                    let field_key = format!("practice.{id}.{key}");
                    let key = key.to_owned();
                    let session = target.clone();
                    controls = controls
                        .child(input(state, pal, &field_key, label, ROW_H))
                        .child(actions().child(
                            neutral_button(pal, &message("Set {label}", &[&label])).on_press(
                                move |s: &mut Ui| {
                                    s.send(update(&session, &key, json!(s.input_text(&field_key))));
                                },
                            ),
                        ));
                    items
                }
                _ => items,
            };
        }
        controls = controls.child(items);
        if matches!(target, PanelTarget::Live(_)) && has_extra {
            controls = controls.child(extra);
        }
        return Some(controls);
    }
    None
}

fn toolbar(s: &Ui, p: &Pal, r: &View, w: f32, l: Layout) -> El {
    let compact = w < 461.;
    let mut head = row()
        .w_full()
        .min_w(0.)
        .min_h(if l.width <= 730. { 40. } else { l.toolbar() })
        .gap(3.)
        .flex_wrap()
        .child(
            row()
                .items_center()
                .min_h(34.)
                .gap(9.)
                .children((w > 424.).then(|| glyph(Glyph::Lock, 15., p.text_faint)))
                .child(
                    txt(
                        tr("Private preview"),
                        if w < 347. { 13. } else { 15. },
                        560.,
                        21.,
                        -0.31,
                        p.text,
                    )
                    .role("heading")
                    .level(2),
                ),
        )
        .child(el().grow(1.));
    if s.simulation.editing() {
        return head.child(small(tr("Main Scene"), p.text_muted).pt(7.));
    }
    let mut tools = row().items_center().gap(if compact { 1. } else { 5. });
    if r.visual {
        let name = tr("Change placement in private preview");
        let placement = row()
            .h(32.)
            .items_center()
            .radius(6.)
            .gap(7.)
            .px(if compact { 4. } else { 9. })
            .clickable(p, name)
            .hover(p.hover)
            .help(name)
            .key("practice.placement")
            .children((!compact || w < 355.).then(|| glyph(Glyph::Frame, 15., p.icon_base)))
            .children(
                (w >= 355.).then(|| txt(s.simulation.label(), 13., 510., 17., -0.16, p.text_muted)),
            )
            .child(glyph(Glyph::Right, 13., p.icon_base))
            .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                tx.instant();
                s.simulation.edit();
            });
        tools = tools.child(placement);
    }
    let muted = r.muted;
    let session = r.id.clone();
    let (icon, label) = if muted {
        (Glyph::Mute, tr("Turn on preview sound"))
    } else {
        (Glyph::Volume, tr("Mute preview sound"))
    };
    tools = tools.child(
        icon_button(p, icon, label)
            .checked(!muted)
            .on_press(move |s: &mut Ui| {
                s.send(Command::Rehearse(session.clone(), Action::Mute(!muted)))
            }),
    );
    if r.visual {
        tools = tools.child(
            icon_button(p, Glyph::Expand, tr("Expand private preview"))
                .key("practice.expand")
                .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                    tx.instant();
                    s.studio_sheet = Some(Sheet::Expand);
                }),
        );
    }
    head = head.child(tools);
    head
}

fn cue(p: &Pal, r: &View, index: usize, name: &str) -> El {
    let mut row = actions().child(
        col()
            .min_w(0.)
            .grow(1.)
            .shrink()
            .gap(2.)
            .child(txt(name, 14., 565., 21., -0.16, p.text).wrap())
            .child(small(tr(&r.feedback), p.text_faint).wrap()),
    );
    if r.playing {
        row = row.child(send(p, &r.id, tr("Pause playback"), Action::Pause));
    } else if r.next {
        row = row
            .child(send(p, &r.id, tr("Resume playback"), Action::Resume))
            .child(send(p, &r.id, tr("Next step"), Action::Next));
    } else {
        row = row.child(send(p, &r.id, tr("Replay"), Action::Take(index, true)));
    }
    let id = r.id.clone();
    row.child(
        icon_button(p, Glyph::Close, tr("Close situation"))
            .on_press(move |s: &mut Ui| s.send(Command::Rehearse(id.clone(), Action::CloseTake))),
    )
}

pub(super) fn situations(s: &Ui, p: &Pal, r: &View) -> El {
    let mut out = col().min_w(0.).w_full().gap(10.);
    let pick = s
        .input_text("practice.take")
        .parse::<usize>()
        .ok()
        .filter(|i| *i < r.takes.len())
        .or(r.take)
        .unwrap_or_default();
    if r.takes.is_empty() {
        return out.child(body(tr("No situations available."), p.text_muted));
    }
    for (index, name) in r.takes.iter().enumerate() {
        let selected = pick == index;
        out = out.child(
            row()
                .w_full()
                .min_w(0.)
                .padding(14.)
                .items_center()
                .gap(9.)
                .radius(8.)
                .border(
                    1.,
                    if selected {
                        p.border_focus
                    } else {
                        p.border_base
                    },
                )
                .hover(p.hover)
                .clickable(p, name)
                .role("radio")
                .checked(selected)
                .child(surface::radio(p, selected))
                .child(body(name, p.text).min_w(0.).shrink().wrap())
                .on_press(move |s: &mut Ui| s.input_mut("practice.take").text = index.to_string()),
        );
    }
    out = out.child(
        small(
            tr("Starting a situation resets rehearsal progress."),
            p.text_muted,
        )
        .wrap(),
    );
    let start = |auto| {
        let id = r.id.clone();
        move |s: &mut Ui| {
            s.studio_sheet = None;
            s.send(Command::Rehearse(id.clone(), Action::Take(pick, auto)));
        }
    };
    out.child(
        actions()
            .pt(6.)
            .child(el().grow(1.))
            .child(
                surface::secondary(p, tr("Step through"), Some(Glyph::Next)).on_press(start(false)),
            )
            .child(
                surface::primary(
                    p,
                    if r.take == Some(pick) {
                        tr("Replay")
                    } else {
                        tr("Play")
                    },
                    true,
                )
                .on_press(start(true)),
            ),
    )
}

fn tools(s: &Ui, p: &Pal, r: &View, width: f32, l: Layout) -> El {
    let gap = if l.tight_studio() {
        7.
    } else if l.width <= 730. {
        11.
    } else if l.height <= 750. {
        15.
    } else if l.height <= 820. {
        17.
    } else {
        21.
    };
    let mut group = row()
        .min_w(0.)
        .w_full()
        .items_center()
        .flex_wrap()
        .gap(if width < 530. || l.width <= 730. {
            8.
        } else {
            14.
        })
        .py(gap);
    if let Some(deck) = studio::deck(
        s,
        p,
        PanelTarget::Rehearsal(r.id.clone()),
        &r.defs,
        &r.controls,
        width,
        44.,
    ) {
        group = group.child(deck.actions);
        if let Some(stats) = deck.stats {
            group = group.child(
                row()
                    .pl(if deck.inline && width > 512. { 8. } else { 0. })
                    .child(stats),
            );
        }
    }
    if !r.takes.is_empty() {
        group = group.child(el().grow(1.)).child(
            row()
                .min_h(32.)
                .items_center()
                .gap(7.)
                .radius(6.)
                .hover(p.hover)
                .clickable(p, tr("Try a situation"))
                .child(txt(tr("Try a situation"), 13., 540., 17., -0.15, p.text))
                .child(glyph(Glyph::Down, 14., p.icon_base))
                .on_press(|s: &mut Ui| s.studio_sheet = Some(Sheet::Situations)),
        );
    }
    group
}

pub(super) fn view(s: &Ui, p: &Pal, g: &GoofRow, r: &View, l: Layout) -> El {
    let split = Split::new(l, false);
    let w = split.main;
    let mut main = col().min_w(0.).child(toolbar(s, p, r, w, l));
    if r.visual {
        let stage = if s.studio_sheet == Some(Sheet::Expand) {
            el().size(w, w * 9. / 16.).fill(p.bg_deep)
        } else {
            placement::stage(s, p, &r.id, w)
        };
        main = main.child(if l.width <= 730. {
            use crate::rune_ui::preview::Status;
            let min = match s.preview.status(&r.id) {
                Status::Loading | Status::Ready => (l.width * 0.48).min(160.),
                _ => w * 9. / 16.,
            };
            col()
                .w_full()
                .h(w * 9. / 16.)
                .min_h(min)
                .shrink()
                .items_center()
                .child(stage.aspect_fit(16. / 9.))
        } else {
            stage
        });
        if s.simulation.editing() {
            return split.panes(
                p,
                main.child(placement::dimensions(s, p, l)),
                placement::editor(s, p, l),
            );
        }
    } else {
        main=main.child(body(tr("This goof has no visual overlay. Try its controls and check the activity in simulated chat."),p.text_muted).wrap());
    }
    main = main.child(tools(s, p, r, w, l));
    let footer = if let Some(index) = r.take
        && let Some(take) = r.takes.get(index)
    {
        Some(cue(p, r, index, take))
    } else {
        studio::play_line(s, p, g)
    };
    if let Some(footer) = footer {
        main = main.child(rule(p)).child(
            col()
                .w_full()
                .min_w(0.)
                .pt(if l.tight_studio() {
                    6.
                } else if l.width <= 730. {
                    10.
                } else if l.height <= 820. {
                    14.
                } else {
                    16.
                })
                .child(footer),
        );
    }
    split.panes(p, main, chat(s, p, g, r, &split, l))
}
