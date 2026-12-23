use crate::instances::setup::{Field, Setup};
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use crate::rune_ui::{
    Command, Ui,
    theme::{H2, Pal, UI_MED, UI_SMALL},
    widgets::{Clickable, divider, field_at_height, neutral_button},
};
use rune::{El, col, el, row};
use serde_json::Value;

pub(super) fn key(setup: &Setup) -> String {
    format!("setting.{}.trigger-editor", setup.draft)
}
fn input_key(setup: &Setup, f: &Field) -> String {
    format!("setting.{}.{}", setup.draft, f.id)
}
fn edit(state: &Ui, p: &Pal, setup: &Setup, f: &Field, label: &str, width: f32) -> El {
    let key = input_key(setup, f);
    field_at_height(p, state.input(&key), label, 32.)
        .key(key.clone())
        .w(width)
        .on_edit(move |s: &mut Ui| s.input_mut(&key))
}
fn assign(setup: &Setup, f: &Field, value: Value) -> impl Fn(&mut Ui) + use<> {
    let (id, tree, key) = (setup.goof.clone(), setup.tree.clone(), f.id.clone());
    move |s| {
        s.send(Command::Assign(
            id.clone(),
            tree.clone(),
            key.clone(),
            value.clone(),
        ))
    }
}
fn line() -> El {
    row().w_full().min_w(0.).gap(8.).items_center().flex_wrap()
}
fn note(p: &Pal, label: &str) -> El {
    text(label).font(UI_SMALL).color(p.text_muted)
}
fn label(p: &Pal, title: &str) -> El {
    text(title).font(UI_MED).color(p.text)
}

pub(super) fn source(state: &Ui, setup: &Setup, f: &Field, default: &str) -> String {
    let Some(binding) = f.binding.as_ref() else {
        return default.into();
    };
    if let Some(title) = setup
        .fields
        .iter()
        .find(|f| f.reward() && f.id == format!("{binding}_reward_title"))
    {
        return setup.selected(title).as_str().unwrap_or(default).into();
    }
    let read =
        |suffix: &str| state.input_text(&format!("setting.{}.{binding}_{suffix}", setup.draft));
    if let Some(field) = setup.fields.iter().find(|f| {
        f.group == "trigger" && f.binding.as_ref() == Some(binding) && f.id.ends_with("_enabled")
    }) {
        let off = setup.selected(field) == false;
        let command = read("command");
        let bits = read("bits");
        let mut title = if !bits.is_empty() {
            message("Cheer · {bits}+ bits", &[&bits])
        } else if command.is_empty() {
            default.into()
        } else {
            command.chars().take(34).collect()
        };
        if off {
            title.push_str(tr(" · Off"));
        }
        return title;
    }
    default.into()
}
fn rewards(state: &Ui, p: &Pal, setup: &Setup, binding: &str, field: &Field) -> El {
    use crate::instances::setup::Rewards;
    let draft = setup.draft;
    let selected = setup.selected(field).as_str().unwrap_or_default();
    let mut body = col().min_w(0.).w_full().gap(8.);
    let refresh = |title: &str| {
        neutral_button(p, title).on_press(move |s: &mut Ui| s.send(Command::LoadRewards(draft)))
    };
    if selected.is_empty() {
        body = body.child(
            note(
                p,
                tr("Matching by title. Choose a Twitch reward to follow it through renames."),
            )
            .wrap(),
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
    if items.len() > 6 {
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
                .children(active.then(|| label(p, "✓")))
                .on_press(move |s: &mut Ui| {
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
pub(super) fn editor(state: &Ui, p: &Pal, setup: &Setup) -> El {
    let key = key(setup);
    let current = state.input_text(&key);
    let mut list = col()
        .min_w(0.)
        .w(272.)
        .gap(8.)
        .child(text(tr("How viewers play")).font(H2).color(p.text));
    let mut seen = std::collections::HashSet::new();
    for f in &setup.fields {
        let (Some(id), Some((default, action))) = (&f.binding, &f.argument) else {
            continue;
        };
        if !seen.insert(id) {
            continue;
        }
        let selected = current == *id;
        let title = source(state, setup, f, default);
        let id = id.clone();
        let k = key.clone();
        list = list.child(
            row()
                .key(id.clone())
                .w_full()
                .items_center()
                .padding(12.)
                .gap(10.)
                .radius(8.)
                .border(1., if selected { p.accent } else { p.border_base })
                .fill(if selected { p.info_bg } else { p.layer1 })
                .hover(p.hover)
                .clickable(p, &title)
                .checked(selected)
                .child(
                    col()
                        .grow(1.)
                        .min_w(0.)
                        .gap(4.)
                        .child(label(p, &title).truncate())
                        .child(note(p, action).truncate()),
                )
                .child(note(p, "›"))
                .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                    tx.instant();
                    s.input_mut(&k).text = id.clone();
                }),
        );
    }
    let bound = setup
        .fields
        .iter()
        .filter(|f| f.binding.as_deref() == Some(&current))
        .collect::<Vec<_>>();
    let option = |suffix: &str| {
        bound
            .iter()
            .copied()
            .find(|f| f.group == "trigger" && f.id == format!("{current}_{suffix}"))
    };
    let name = if option("command").is_some() {
        tr("Chat command")
    } else if option("bits").is_some() {
        tr("Cheer")
    } else if option("reward_id").is_some() {
        tr("Channel Points")
    } else {
        tr("Viewer trigger")
    };
    let mut header = line()
        .child(text(name).font(H2).color(p.text))
        .child(el().grow(1.));
    if let Some(f) = option("enabled") {
        let enabled = setup.selected(f) == true;
        header =
            header.child(
                neutral_button(p, if enabled { tr("Disable") } else { tr("Enable") })
                    .on_press(assign(setup, f, Value::Bool(!enabled))),
            );
    }
    let mut panel = col()
        .w(370.)
        .grow(1.)
        .shrink()
        .min_w(0.)
        .gap(14.)
        .padding(16.)
        .radius(10.)
        .border(1., p.border_base)
        .fill(p.layer1)
        .child(header);
    if let Some(f) = option("command") {
        panel = panel.child(line().child(label(p, tr("Viewers type"))).child(edit(
            state,
            p,
            setup,
            f,
            tr("Chat command"),
            176.,
        )));
    }
    if let Some(f) = option("audience") {
        let current = setup.selected(f).as_str().unwrap_or_default();
        let mut choices = line().role("group").label(tr("Who can use it"));
        for title in ["Everyone", "Subscribers", "VIPs", "Moderators"] {
            let selected = current.split(" or ").any(|name| name == title);
            let draft = setup.draft;
            let id = f.id.clone();
            let indicator = el()
                .size(16., 16.)
                .radius(3.)
                .items_center()
                .justify_center()
                .fill(if selected { p.accent } else { p.bg_base })
                .border(1.5, if selected { p.accent } else { p.text_muted })
                .children(selected.then(|| text("✓").font(UI_MED).color(p.text_contrast)));
            choices = choices.child(
                row()
                    .key(title)
                    .min_w(120.)
                    .h(32.)
                    .px(5.)
                    .gap(7.)
                    .items_center()
                    .radius(5.)
                    .role("checkbox")
                    .label(tr(title))
                    .focusable(true)
                    .focus_ring(2., 1., p.border_focus)
                    .press_on_return()
                    .checked(selected)
                    .focus_selected(selected)
                    .hover(p.hover)
                    .child(indicator)
                    .child(label(p, tr(title)))
                    .on_press(move |s: &mut Ui| {
                        s.send(Command::ToggleAudience(draft, id.clone(), title.into()))
                    }),
            );
        }
        panel = panel.child(
            col()
                .gap(6.)
                .child(label(p, tr("Who can use it")))
                .child(choices)
                .children((current == "Nobody").then(|| {
                    note(
                        p,
                        tr("No one can use this command until you select a group."),
                    )
                })),
        );
    }
    if let (Some(viewer), Some(global)) = (option("cooldown"), option("global_cooldown")) {
        panel = panel.child(
            col()
                .gap(6.)
                .child(label(p, tr("Cooldown in seconds")))
                .child(
                    line()
                        .child(note(p, tr("Per viewer")))
                        .child(edit(state, p, setup, viewer, tr("Per viewer"), 66.))
                        .child(note(p, tr("Global")))
                        .child(edit(state, p, setup, global, tr("Global"), 66.))
                        .child(note(p, tr("0 = off"))),
                ),
        );
    }
    if let Some(f) = option("bits") {
        panel = panel.child(line().child(label(p, tr("Minimum bits"))).child(edit(
            state,
            p,
            setup,
            f,
            tr("Minimum bits"),
            110.,
        )));
    }
    if let Some(f) = option("reward_id") {
        panel = panel.child(rewards(state, p, setup, &current, f));
    }
    panel = panel.child(divider(p));
    for f in bound {
        if let Some((default, action)) = &f.argument {
            let src = source(state, setup, f, default);
            panel = panel.child(super::counter(setup, f, &src, action, p));
        }
    }
    row()
        .w_full()
        .min_w(0.)
        .gap(18.)
        .items_start()
        .flex_wrap()
        .child(list)
        .child(panel)
}
