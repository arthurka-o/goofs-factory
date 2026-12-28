//! Both runners retain input and outcome together, oldest first.
use super::{Sheet, rehearsal::viewer_color, studio::Split};
use crate::instances::{
    ActivityKind, FeedText, LiveEntry,
    rehearsal::{Persona, Role, Subscription, View},
};
use crate::rune_ui::{
    Command, Layout, Ui,
    i18n::{message, tr},
    model::InstanceRow,
    surface::{self, Glyph, body, glyph, rule, small, txt},
    theme::{Pal, Tone, UI, UI_MED},
    widgets::{Clickable, badge, prose, text, titled_card},
};
use rune::{El, LocalTime, ScrollSpec, col, el, row};

struct Event<'a> {
    at: i64,
    failed: bool,
    who: &'a FeedText,
    what: &'a FeedText,
    outcome: &'a [FeedText],
    persona: Option<Persona>,
}

impl<'a> Event<'a> {
    fn live(e: &'a LiveEntry) -> Self {
        Self {
            at: e.at_ms,
            failed: e.failed,
            who: &e.actor,
            what: &e.summary,
            outcome: &e.outcome,
            persona: None,
        }
    }

    fn row(self, p: &Pal, live: bool, first: bool, w: f32, replay: Option<El>) -> El {
        let compact = w < 320.;
        let size = match (live, compact) {
            (true, false) => 14.,
            (false, true) => 13.,
            _ => 13.5,
        };
        let who = self.who.render(tr);
        let what = self.what.render(tr);
        let replay =
            replay.map(|button| button.label(message("Replay privately: {} · {}", &[&who, &what])));
        let color = match self.who {
            _ if self.failed => p.warning_fg,
            FeedText::Label(label) if label == "You" => p.text_accent,
            FeedText::Data(_) => viewer_color(p, &who),
            _ => p.text_muted,
        };
        let time = LocalTime::at(self.at);
        let at = format!("{:02}:{:02}", time.hour, time.minute);
        let mut line = row()
            .w_full()
            .min_w(0.)
            .gap(if compact { 5. } else { 8. })
            .items_start();
        if !who.is_empty() {
            line = line.child(
                txt(who.as_str(), size, 610., size * 1.58, -0.05, color)
                    .max_w((w * 0.36).min(118.))
                    .truncate()
                    .help(who),
            );
            if matches!(self.who, FeedText::Label(label) if label == "You") {
                line = line.child(
                    el().h(size * 1.58)
                        .center()
                        .a11y_hidden()
                        .child(el().size(3., 3.).radius(1.5).fill(p.text_muted)),
                );
            }
        }
        let mut content = col().min_w(0.).grow(1.).shrink().child(
            txt(what, size, 450., size * 1.58, -0.05, p.text)
                .min_w(0.)
                .wrap(),
        );
        if let Some(person) = self.persona {
            let mut badges = Vec::new();
            if person.role != Role::Viewer {
                badges.push(badge(p, tr(person.role.label()), Tone::Success));
            }
            if person.subscription != Subscription::None {
                badges.push(badge(p, tr(person.subscription.label()), Tone::Accent));
            }
            if !badges.is_empty() {
                content = content.child(
                    row()
                        .w_full()
                        .min_w(0.)
                        .gap(3.)
                        .flex_wrap()
                        .children(badges),
                );
            }
        }
        line = line
            .child(content)
            .child(txt(at, 11.5, 460., size * 1.58, -0.04, p.text_faint));
        let space = if live { 11. } else { 13. };
        let mut entry = col()
            .w_full()
            .min_w(0.)
            .pt(if first { 2. } else { space })
            .pb(space)
            .child(line);
        if !self.outcome.is_empty() || replay.is_some() {
            let color = if self.failed {
                p.warning_fg
            } else {
                p.text_muted
            };
            let mut result = row().w_full().min_w(0.).gap(7.).items_center().min_h(23.);
            if !self.outcome.is_empty() {
                let outcome = self
                    .outcome
                    .iter()
                    .map(|part| part.render(tr))
                    .collect::<Vec<_>>()
                    .join(" · ");
                result = result
                    .child(glyph(
                        if self.failed {
                            Glyph::Alert
                        } else {
                            Glyph::Arrowturn
                        },
                        14.,
                        color,
                    ))
                    .child(small(outcome, color).min_w(0.).shrink().wrap());
            }
            if let Some(replay) = replay {
                result = result.child(el().grow(1.)).child(replay);
            }
            entry = entry.gap(3.).child(result);
        }
        entry
    }
}

fn feed(key: String, stacked: bool) -> El {
    col()
        .key(key)
        .w_full()
        .min_w(0.)
        .min_h(if stacked { 0. } else { 90. })
        .shrink()
        .grow(1.)
        .scroll(ScrollSpec::stick_bottom())
}

fn empty(p: &Pal, title: &str, hint: &str, stacked: bool) -> El {
    col()
        .w_full()
        .min_w(0.)
        .items_center()
        .justify_center()
        .grow(1.)
        .gap(5.)
        .py(if stacked { 6. } else { 20. })
        .child(glyph(Glyph::Chat, 22., p.icon_muted))
        .child(body(title, p.text).wrap())
        .child(small(hint, p.text_faint).wrap())
}

pub(super) fn simulated(p: &Pal, r: &View, sample: bool, width: f32, stacked: bool) -> El {
    let mut list = feed(format!("chat:{}", r.id), stacked);
    if r.feed.is_empty() {
        let hint = if sample {
            tr("Send an example to try it out.")
        } else {
            tr("Send a message or simulate an event.")
        };
        return list.child(empty(p, tr("Only you can see this chat."), hint, stacked));
    }
    for (n, e) in r.feed.iter().enumerate() {
        list = list.child(
            Event {
                at: e.at_ms,
                failed: e.failed,
                who: &e.user,
                what: &e.body,
                outcome: &e.outcome,
                persona: e.persona,
            }
            .row(p, false, n == 0, width, None),
        );
    }
    list
}

pub(super) fn live(s: &Ui, p: &Pal, i: &InstanceRow, l: Layout, split: &Split) -> El {
    let w = split.rail;
    let mut tabs = row()
        .min_w(0.)
        .gap(if w <= 325. { 14. } else { 21. })
        .items_center()
        .flex_wrap();
    for (all, title) in [(false, tr("Events only")), (true, tr("All"))] {
        let current = all == s.show_live_chat;
        let color = if current { p.text } else { p.text_muted };
        let label = row()
            .h(33.)
            .gap(6.)
            .items_center()
            .px(1.)
            .children(all.then(|| glyph(Glyph::Chat, 14., color)))
            .child(txt(title, 13., 520., 17., -0.15, color));
        let tab = col()
            .h(35.)
            .clickable(p, title)
            .checked(current)
            .test_id(if all {
                "live-chat-show"
            } else {
                "live-chat-hide"
            })
            .hover(p.hover)
            .press(p.pressed)
            .child(label)
            .children(current.then(|| el().w_full().h(2.).radius(1.).fill(p.border_focus)))
            .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                tx.instant();
                s.show_live_chat = all
            });
        tabs = tabs.child(tab);
    }
    let head = row()
        .w_full()
        .min_w(0.)
        .min_h(l.toolbar())
        .gap(5.)
        .flex_wrap()
        .child(surface::subheading(p, tr("Activity")).min_h(34.).pt(5.))
        .child(el().grow(1.))
        .child(tabs);
    let stacked = l.width <= 730.;
    let mut list = feed(
        format!("studio.feed:{}:{}", i.id, s.show_live_chat),
        stacked,
    );
    let mut first = true;
    for e in &i.feedback.feed {
        if !s.show_live_chat && e.kind == ActivityKind::Chat {
            continue;
        }
        let replay = e.replay.filter(|_| i.live_only.is_none()).map(|token| {
            let id = i.id.clone();
            let title = if w < 337. {
                tr("Replay")
            } else {
                tr("Replay privately")
            };
            surface::link(p, title)
                .key(token.to_string())
                .min_h(24.)
                .help(tr("Replay sends a copy to your private rehearsal."))
                .on_press(move |s: &mut Ui| {
                    s.dispatch("replay-input", Command::Replay(id.clone(), token));
                })
        });
        if !first {
            list = list.child(surface::rule(p).opacity(0.54));
        }
        list = list.child(Event::live(e).row(p, true, first, w, replay));
        first = false;
    }
    if first {
        let hint = if s.show_live_chat {
            tr("Chat and events will appear here.")
        } else {
            tr("Switch to All to include chat.")
        };
        list = list.child(empty(p, tr("Waiting for activity…"), hint, stacked));
    }
    let panel = if stacked {
        col().grow(1.).min_h(split.height).max_h(520.)
    } else {
        col().h(split.height.min(676.))
    };
    panel.min_w(0.).child(head).child(list).child(
        row().w_full().pt(12.).child(el().grow(1.)).child(
            surface::tool(p, Glyph::List, tr("Event details"))
                .px(0.)
                .on_press(|s: &mut Ui| s.studio_sheet = Some(Sheet::Details)),
        ),
    )
}

pub(super) fn live_activity(pal: &Pal, instance: &InstanceRow) -> Option<El> {
    let mut out = titled_card(pal, tr("Live activity"), None);
    let mut count = 0;
    if let Some(input) = instance.feedback.input {
        out = out.child(prose(pal, &message("Last input: {input}", &[&tr(input)])));
        count += 1;
    }
    if let Some((action, status)) = instance.feedback.action {
        out = out.child(prose(
            pal,
            &message(
                "Last action: {action} · {status}",
                &[&tr(action), &tr(status)],
            ),
        ));
        count += 1;
    }
    for (key, label) in [
        ("commands", tr("Commands received")),
        ("chats", tr("Chat messages seen")),
        ("matched", tr("Trigger matches")),
        ("attempts", tr("Actions attempted")),
        ("ok", tr("Last action succeeded")),
        ("paused", tr("Paused")),
    ] {
        let value = match &instance.state[key] {
            serde_json::Value::Bool(b) => {
                if *b {
                    tr("Yes").to_string()
                } else {
                    tr("No").to_string()
                }
            }
            serde_json::Value::Number(n) => n.to_string(),
            _ => continue,
        };
        out = out.child(
            row()
                .w_full()
                .min_w(0.)
                .gap(10.)
                .flex_wrap()
                .child(text(label).font(UI_MED).color(pal.text))
                .child(
                    text(value)
                        .font(UI)
                        .color(pal.text_muted)
                        .min_w(0.)
                        .shrink()
                        .wrap(),
                ),
        );
        count += 1;
        if count == 5 {
            break;
        }
    }
    (count > 0).then_some(out)
}

pub(super) fn details(s: &Ui, p: &Pal, i: &InstanceRow) -> El {
    let mut out = col()
        .w_full()
        .min_w(0.)
        .gap(5.)
        .children(live_activity(p, i));
    let mut empty = true;
    for e in &i.feedback.feed {
        if e.kind == ActivityKind::Chat && !s.show_live_chat {
            continue;
        }
        empty = false;
        out = out
            .child(rule(p))
            .child(Event::live(e).row(p, true, false, 400., None));
    }
    if empty {
        out = out.child(body(tr("Waiting for activity…"), p.text_muted));
    }
    out
}
