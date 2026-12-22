use crate::instances::setup::{Field, Setup};
use crate::rune_ui::{
    Command, Ui,
    theme::{H2, Pal, UI_MED, UI_SMALL},
    widgets::{Clickable, button, divider, field, neutral_button},
};
use rune::{El, col, el, row, text};
use serde_json::Value;

pub(super) fn key(setup: &Setup) -> String {
    format!("setting.{}.trigger-editor", setup.draft)
}
fn input_key(setup: &Setup, f: &Field) -> String {
    format!("setting.{}.{}", setup.draft, f.id)
}
fn edit(state: &Ui, p: &Pal, setup: &Setup, f: &Field, label: &str, width: f32) -> El {
    let key = input_key(setup, f);
    field(p, state.input(&key), label)
        .key(key.clone())
        .w(width)
        .h(32.)
        .py(8.)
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
    let read =
        |suffix: &str| state.input_text(&format!("setting.{}.{binding}_{suffix}", setup.draft));
    if let Some(field) = setup.fields.iter().find(|f| {
        f.group == "trigger" && f.binding.as_ref() == Some(binding) && f.id.ends_with("_enabled")
    }) {
        let off = setup.selected(field) == false;
        let command = read("command");
        let bits = read("bits");
        let mut title = if !bits.is_empty() {
            format!("Cheer · {bits}+ bits")
        } else if command.is_empty() {
            default.into()
        } else {
            command.chars().take(34).collect()
        };
        if off {
            title.push_str(" · Off");
        }
        return title;
    }
    default.into()
}
pub(super) fn editor(state: &Ui, p: &Pal, setup: &Setup) -> El {
    let key = key(setup);
    let current = state.input_text(&key);
    let mut list = col()
        .min_w(0.)
        .w(272.)
        .gap(8.)
        .child(text("How viewers play").font(H2).color(p.text));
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
                .on_press(move |s: &mut Ui| s.input_mut(&k).text = id.clone()),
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
        "Chat command"
    } else if option("bits").is_some() {
        "Cheer"
    } else {
        "Viewer trigger"
    };
    let mut header = line()
        .child(text(name).font(H2).color(p.text))
        .child(el().grow(1.));
    if let Some(f) = option("enabled") {
        let enabled = setup.selected(f) == true;
        header = header.child(
            neutral_button(p, if enabled { "Disable" } else { "Enable" }).on_press(assign(
                setup,
                f,
                Value::Bool(!enabled),
            )),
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
        panel = panel.child(line().child(label(p, "Viewers type")).child(edit(
            state,
            p,
            setup,
            f,
            "Chat command",
            176.,
        )));
    }
    if let Some(f) = option("audience") {
        let mut choices = line();
        for value in &f.options {
            let title = value.as_str().unwrap_or_default();
            let b = if setup.selected(f) == value {
                button(p, title)
            } else {
                neutral_button(p, title)
            };
            choices = choices.child(b.on_press(assign(setup, f, value.clone())));
        }
        panel = panel.child(
            col()
                .gap(6.)
                .child(label(p, "Who can use it"))
                .child(choices),
        );
    }
    if let (Some(viewer), Some(global)) = (option("cooldown"), option("global_cooldown")) {
        panel = panel.child(
            col().gap(6.).child(label(p, "Cooldown in seconds")).child(
                line()
                    .child(note(p, "Per viewer"))
                    .child(edit(state, p, setup, viewer, "Per viewer", 66.))
                    .child(note(p, "Global"))
                    .child(edit(state, p, setup, global, "Global", 66.))
                    .child(note(p, "0 = off")),
            ),
        );
    }
    if let Some(f) = option("bits") {
        panel = panel.child(line().child(label(p, "Minimum bits")).child(edit(
            state,
            p,
            setup,
            f,
            "Minimum bits",
            110.,
        )));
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
