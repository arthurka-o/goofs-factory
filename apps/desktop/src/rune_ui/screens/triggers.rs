use super::{
    Field, Setup, assign, choices, heading, input_key,
    rules::{Draft, Kind, Rule},
    slider,
};
use crate::rune_ui::{
    Command, Layout, Ui,
    i18n::{message, tr},
    surface::{Glyph, body, glyph, link, rule, small, switch, txt},
    theme::Pal,
    widgets::{Clickable, field_at_height},
};
use rune::{El, TextEdit, col, el, row};
use serde_json::Value;

pub(super) fn key(setup: &Setup) -> String {
    format!("setting.{}.ui.trigger", setup.draft)
}

fn title(kind: Kind) -> &'static str {
    match kind {
        Kind::Chat => tr("Chat command"),
        Kind::Reward => tr("Channel Points"),
        Kind::Cheer => tr("Cheer"),
    }
}

pub(super) fn list(p: &Pal, setup: &Setup, rules: &[Rule], draft: &Draft, layout: Layout) -> El {
    let narrow = layout.width <= 700.;
    let mut list = col()
        .w_full()
        .min_w(0.)
        .child(heading(p, tr("How viewers play"), layout).pb(18.));
    for r in rules {
        let kind = match r.kind {
            Kind::Chat => Glyph::Chat,
            Kind::Reward => Glyph::Gift,
            Kind::Cheer => Glyph::Diamond,
        };
        let id = r.id.clone();
        let selection = key(setup);
        let error = setup
            .fields
            .iter()
            .filter(|f| f.binding.as_deref() == Some(r.id.as_str()))
            .find_map(|f| draft.errors.get(&f.id));
        let summary = if r.enabled { &r.quantity } else { tr("Off") };
        let label = message(
            "Edit {kind}: {name}, {quantity}",
            &[&title(r.kind), &r.name, &summary],
        );
        let scroll = format!("studio:Configure:{}", setup.goof);
        let entry = row()
            .key(format!("edit-trigger:{id}"))
            .min_w(0.)
            .items_center()
            .gap(if narrow {
                8.
            } else if layout.width <= 980. {
                12.
            } else {
                15.
            })
            .py(if narrow {
                13.
            } else if layout.height <= 755. {
                14.
            } else {
                17.
            })
            .w_full()
            .radius(7.)
            .clickable(p, label)
            .hover(p.hover)
            .children((layout.width > 420.).then(|| glyph(kind, 18., p.icon_muted)))
            .child(
                col()
                    .w(0.)
                    .min_w(0.)
                    .grow(1.)
                    .gap(3.)
                    .child(txt(&r.name, 14., 550., 20.3, -0.168, p.text).wrap())
                    .child(match error {
                        Some(problem) => small(problem, p.danger_fg).wrap(),
                        None => small(&r.detail, p.text_faint).wrap(),
                    }),
            )
            .child(
                txt(
                    summary,
                    13.5,
                    490.,
                    20.,
                    -0.135,
                    if r.enabled { p.text } else { p.text_faint },
                )
                .max_w_frac(0.35)
                .min_w(0.)
                .wrap(),
            )
            .child(glyph(Glyph::Right, 16., p.icon_muted))
            .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                tx.instant();
                s.input_mut(&selection).text = id.clone();
                tx.scroll_to_y(scroll.clone(), 0.);
                tx.focus("all-settings", tx.by_keys());
            });
        let entry = if let Some(problem) = error {
            entry.description(problem.clone())
        } else {
            entry
        };
        list = list.child(rule(p)).child(entry);
    }
    list
}

fn pair(layout: Layout) -> El {
    if layout.width <= 420. {
        col().w_full().min_w(0.).gap(14.)
    } else {
        row()
            .w_full()
            .min_w(0.)
            .items_start()
            .gap(if layout.width <= 830. { 14. } else { 21. })
    }
}

fn labeled(p: &Pal, name: &str, control: El, unit: bool, layout: Layout) -> El {
    let label = if unit {
        small(name, p.text_muted)
    } else {
        txt(name, 13.5, 490., 20.25, -0.16, p.text)
    };
    let group = col()
        .min_w(0.)
        .gap(if unit { 7. } else { 8. })
        .child(label.wrap())
        .child(control);
    if layout.width <= 420. {
        group.w_full()
    } else {
        group.w(0.).grow(1.)
    }
}

struct Editor<'a> {
    state: &'a Ui,
    p: &'a Pal,
    setup: &'a Setup,
    rule: &'a Rule,
    draft: &'a Draft,
    layout: Layout,
}

impl Editor<'_> {
    fn option(&self, suffix: &str) -> Option<&Field> {
        let id = format!("{}_{suffix}", self.rule.id);
        self.setup.fields.iter().find(|f| {
            f.id == id
                && f.group == "trigger"
                && f.binding.as_deref() == Some(self.rule.id.as_str())
        })
    }

    fn edit(&self, f: &Field, name: &str, label: &str, seconds: bool) -> El {
        let p = self.p;
        let key = input_key(self.setup, f);
        let value = self
            .setup
            .selected(f)
            .as_str()
            .unwrap_or_default()
            .to_owned();
        let initial = TextEdit::new(&value);
        let edit = self.state.inputs.get(&key).unwrap_or(&initial);
        let mut input = field_at_height(p, edit, label, 38.)
            .min_w(0.)
            .px(11.)
            .radius(7.)
            .key(key.clone())
            .on_edit(move |s: &mut Ui| {
                s.inputs
                    .entry(key.clone())
                    .or_insert_with(|| TextEdit::new(&value))
            });
        let error = self.draft.errors.get(&f.id);
        if let Some(error) = error {
            input = input
                .invalid(true)
                .description(error.clone())
                .border(1., p.danger_border);
        }
        let control = if seconds {
            row()
                .w_full()
                .min_w(0.)
                .items_center()
                .child(input.pr(26.))
                .child(body(tr("s"), p.text_faint).w(24.).ml(-24.).inert())
        } else {
            input
        };
        labeled(p, name, control, seconds, self.layout)
            .children(error.map(|problem| small(problem, p.danger_fg).role("alert").wrap()))
    }

    fn argument(&self, f: &Field) -> El {
        let format = match self.rule.kind {
            Kind::Chat => "{label} per command",
            Kind::Cheer => "{label} per Cheer",
            Kind::Reward => "{label} per reward",
        };
        let label = message(format, &[&choices::field_label(self.setup, f)]);
        let selected = choices::select(self.state, self.p, self.setup, f, &label).w_full();
        labeled(self.p, &label, selected, false, self.layout)
    }

    fn primary(&self) -> El {
        let mut fields = pair(self.layout);
        if let Some(f) = self.option("command") {
            fields = fields.child(self.edit(f, tr("Viewers type"), tr("Chat command"), false));
        } else if let Some(f) = self.option("bits") {
            fields = fields.child(self.edit(f, tr("Minimum bits"), tr("Minimum bits"), false));
        } else if let Some(f) = self
            .option("reward_title")
            .filter(|f| self.setup.unlinked_title(f))
        {
            fields = fields.child(self.edit(f, tr("Reward title"), tr("Reward title"), false));
        } else {
            let name = if self.rule.kind == Kind::Reward {
                tr("Reward title")
            } else {
                tr("Viewers type")
            };
            fields = fields.child(labeled(
                self.p,
                name,
                body(&self.rule.name, self.p.text).wrap(),
                false,
                self.layout,
            ));
        }
        let mut group = col().w_full().min_w(0.).gap(14.);
        let mut args = self
            .setup
            .fields
            .iter()
            .filter(|f| f.argument.is_some() && f.binding.as_deref() == Some(&self.rule.id))
            .filter_map(|f| Some((f, f.range?)))
            .peekable();
        if let Some((first, range)) = args.peek()
            && small_range(*range)
        {
            fields = fields.child(self.argument(first));
            args.next();
        }
        group = group.child(fields);
        for (f, range) in args {
            group = group.child(if small_range(range) {
                pair(self.layout).child(self.argument(f))
            } else {
                slider(self.state, self.p, self.setup, f, range)
            });
        }
        group
    }

    fn audience(&self, f: &Field) -> El {
        let p = self.p;
        let current = self.setup.selected(f).as_str().unwrap_or("Everyone");
        let draft = self.setup.draft;
        let mut options = row()
            .w_full()
            .min_w(0.)
            .gap(8.)
            .justify_between()
            .items_center()
            .role("group")
            .label(tr("Who can use it"));
        let two_rows = self.layout.width <= 980.
            && !(self.layout.width <= 700. && self.layout.surface_width() >= 475.);
        if two_rows {
            options = options.flex_wrap().gap(2.);
        }
        for role in ["Everyone", "Subscribers", "VIPs", "Moderators"] {
            let selected = current.split(" or ").any(|name| name == role);
            let id = f.id.clone();
            let check = if p.dark {
                rune::Color::srgb_u8(119, 154, 255)
            } else {
                p.accent
            };
            let square = el()
                .size(17., 17.)
                .radius(3.)
                .items_center()
                .justify_center()
                .fill(if selected { check } else { p.layer3 })
                .border(1., if selected { check } else { p.icon_faint })
                .children(selected.then(|| {
                    glyph(
                        Glyph::Check,
                        16.,
                        if p.dark { p.bg_base } else { p.text_contrast },
                    )
                }));
            let mut item = row()
                .min_w(0.)
                .key(role)
                .gap(8.)
                .min_h(if two_rows { 36. } else { 33. })
                .items_center()
                .radius(4.)
                .hover(p.hover)
                .clickable(p, tr(role))
                .role("checkbox")
                .checked(selected)
                .focus_selected(selected)
                .child(square)
                .child(
                    txt(
                        tr(role),
                        13.5,
                        450.,
                        20.,
                        -0.216,
                        if selected { p.text } else { p.icon_base },
                    )
                    .min_w(0.)
                    .shrink()
                    .wrap(),
                );
            if two_rows {
                item = item.flex_basis_frac(0.49);
            } else if role == "Everyone" {
                item = item.child(el().ml(12.).size(1., 18.).fill(p.border_base));
            }
            options = options.child(item.on_press(move |s: &mut Ui| {
                s.send(Command::ToggleAudience(draft, id.clone(), role.into()));
            }));
        }
        let help = match current {
            "Everyone" => tr("Choose one or more roles to limit who can use this command."),
            "Nobody" => tr("No one can use this command until you select a group."),
            "Subscribers" => tr("Only subscribers can use this command."),
            "VIPs" => tr("Only VIPs can use this command."),
            "Moderators" => tr("Only moderators can use this command."),
            _ => tr("Any one of the selected roles is enough."),
        };
        col()
            .w_full()
            .min_w(0.)
            .child(rule(p))
            .child(
                col()
                    .w_full()
                    .min_w(0.)
                    .py(if self.layout.height <= 755. { 15. } else { 18. })
                    .child(
                        txt(tr("Who can use it"), 14., 510., 21., -0.28, p.text)
                            .wrap()
                            .pb(8.),
                    )
                    .child(options)
                    .child(
                        small(
                            help,
                            if current == "Nobody" {
                                p.warning_fg
                            } else {
                                p.text_muted
                            },
                        )
                        .live_region(rune::LiveRegion::Polite)
                        .wrap()
                        .pt(5.),
                    ),
            )
            .child(rule(p))
    }

    fn cooldown(&self, viewer: &Field, global: &Field) -> El {
        let p = self.p;
        col()
            .w_full()
            .min_w(0.)
            .gap(17.)
            .child(
                row()
                    .w_full()
                    .min_w(0.)
                    .items_center()
                    .gap(8.)
                    .justify_between()
                    .flex_wrap()
                    .child(txt(tr("Cooldown"), 14., 540., 21., -0.168, p.text))
                    .child(small(tr("0 = no wait"), p.text_faint)),
            )
            .child(
                pair(self.layout)
                    .child(self.edit(viewer, tr("Per viewer"), tr("Per viewer in seconds"), true))
                    .child(self.edit(
                        global,
                        tr("Everyone combined"),
                        tr("Everyone combined in seconds"),
                        true,
                    )),
            )
    }
}

fn small_range((min, max, step): (f64, f64, f64)) -> bool {
    max - min <= 19. && step == 1.
}

pub(super) fn editor(
    state: &Ui,
    p: &Pal,
    setup: &Setup,
    r: &Rule,
    draft: &Draft,
    layout: Layout,
) -> El {
    let editor = Editor {
        state,
        p,
        setup,
        rule: r,
        draft,
        layout,
    };
    let short = layout.height <= 755.;
    let selection = key(setup);
    let anchor = format!("edit-trigger:{}", r.id);
    let back = row()
        .key("all-settings")
        .min_h(32.)
        .items_center()
        .radius(6.)
        .gap(7.)
        .hover(p.hover)
        .clickable(p, tr("All settings"))
        .child(glyph(Glyph::Back, 15., p.text_muted))
        .child(txt(tr("All settings"), 13., 510., 17., -0.15, p.text_muted))
        .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
            tx.instant();
            s.inputs.remove(&selection);
            tx.focus(anchor.clone(), tx.by_keys());
        });
    let name = title(r.kind);
    let (draft, id, enabled) = (setup.draft, r.id.clone(), r.enabled);
    let head = row()
        .w_full()
        .min_w(0.)
        .items_center()
        .gap(8.)
        .pt(if short { 12. } else { 13. })
        .pb(if short { 16. } else { 20. })
        .child(
            txt(name, 21., 600., 29.4, -0.69, p.text)
                .role("heading")
                .level(2)
                .min_w(0.)
                .grow(1.)
                .shrink()
                .wrap(),
        )
        .child(
            switch(p, if enabled { tr("On") } else { tr("Off") }, enabled)
                .key(format!("enable-trigger:{}", r.id))
                .label(message("Enable {name}", &[&name]))
                .on_press(move |s: &mut Ui| s.send(Command::ToggleTrigger(draft, id.clone()))),
        );
    let mut form = col()
        .w_full()
        .min_w(0.)
        .gap(if short || layout.width <= 700. {
            17.
        } else {
            23.
        })
        .child(editor.primary());
    if let Some(f) = editor.option("reward_id") {
        form = form.child(rewards(state, p, setup, &r.id, f));
    }
    if let Some(f) = editor.option("audience") {
        form = form.child(editor.audience(f));
    }
    if let (Some(viewer), Some(global)) =
        (editor.option("cooldown"), editor.option("global_cooldown"))
    {
        form = form.child(editor.cooldown(viewer, global));
    }
    let mut panel = col()
        .min_w(0.)
        .child(row().child(back))
        .child(head)
        .child(form);
    if !r.enabled {
        panel = panel.child(
            small(
                tr("Viewers can’t use this trigger while it’s off."),
                p.text_muted,
            )
            .pt(18.)
            .wrap(),
        );
    }
    panel
}

fn line() -> El {
    row().w_full().min_w(0.).gap(8.).items_center().flex_wrap()
}
fn note(p: &Pal, label: &str) -> El {
    small(label, p.text_muted)
}
fn label(p: &Pal, title: &str) -> El {
    body(title, p.text)
}
fn rewards(state: &Ui, p: &Pal, setup: &Setup, binding: &str, field: &Field) -> El {
    use crate::instances::setup::Rewards;
    let draft = setup.draft;
    let selected = setup.selected(field).as_str().unwrap_or_default();
    let mut body = col().min_w(0.).w_full().gap(8.);
    let refresh = |title: &str| {
        link(p, title).on_press(move |s: &mut Ui| s.send(Command::LoadRewards(draft)))
    };
    if selected.is_empty() {
        body = body.child(
            note(
                p,
                tr("Matching by title. Choose a Twitch reward to follow it through renames."),
            )
            .wrap(),
        );
    } else {
        let unlink = assign(setup, field, Value::String(String::new()));
        body = body.child(
            line()
                .child(
                    note(p, tr("Linked to a Twitch reward."))
                        .min_w(0.)
                        .grow(1.)
                        .shrink()
                        .wrap(),
                )
                .child(link(p, tr("Unlink")).on_press(unlink)),
        );
    }
    let items = match &setup.rewards {
        Rewards::Idle => return body.child(line().child(refresh(tr("Choose Twitch reward")))),
        Rewards::Loading => return body.child(note(p, tr("Reading channel rewards…"))),
        Rewards::Failed(message) => {
            return body
                .child(note(p, message).wrap())
                .child(line().child(refresh(tr("Try again"))));
        }
        Rewards::Ready(items) => items,
    };
    if items.is_empty() {
        return body
            .child(note(p, tr("No active custom rewards on this channel.")).wrap())
            .child(line().child(refresh(tr("Refresh"))));
    }
    let selected_item = items.iter().find(|r| r.0 == selected);
    if !selected.is_empty() && selected_item.is_none() {
        body = body.child(
            note(
                p,
                tr("The linked reward is unavailable. Choose another or refresh."),
            )
            .wrap(),
        );
    }
    let search = format!("setting.{draft}.rewards.{binding}");
    let query = state.input_text(&search).trim().to_lowercase();
    let mut head = line();
    if items.len() > 6 || !query.is_empty() {
        head = head.child(field_search(state, p, search));
    }
    body = body.child(head.child(refresh(tr("Refresh"))));
    let mut list = col()
        .key(format!("rewards:{binding}:{query}"))
        .w_full()
        .max_h(192.)
        .scroll(Default::default());
    let mut count = 0;
    for (id, title, cost) in items {
        if !title.to_lowercase().contains(&query) {
            continue;
        }
        count += 1;
        let active = id == selected;
        let id = id.clone();
        let binding = binding.to_string();
        list = list.child(
            row()
                .key(id.clone())
                .w_full()
                .min_w(0.)
                .h(36.)
                .min_h(36.)
                .px(8.)
                .gap(8.)
                .items_center()
                .radius(5.)
                .fill(if active { p.info_bg } else { p.layer2 })
                .hover(p.hover)
                .clickable(p, title)
                .checked(active)
                .child(label(p, title).min_w(0.).shrink().truncate())
                .child(el().grow(1.))
                .child(note(p, &message("{cost} points", &[&cost])))
                .children(active.then(|| glyph(Glyph::Check, 15., p.text_accent)))
                .on_press(move |s: &mut Ui| {
                    s.inputs
                        .remove(&format!("setting.{draft}.{binding}_reward_title"));
                    s.send(Command::ChooseReward(draft, binding.clone(), id.clone()))
                }),
        );
    }
    if count == 0 {
        body.child(note(p, tr("No matching rewards.")))
    } else {
        body.child(list)
    }
}

fn field_search(state: &Ui, p: &Pal, key: String) -> El {
    field_at_height(p, state.input(&key), tr("Search rewards"), 32.)
        .key(key.clone())
        .min_w(0.)
        .grow(1.)
        .on_edit(move |s: &mut Ui| s.input_mut(&key))
}
