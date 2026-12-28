use super::{
    Command, Field, Glyph, Layout, Pal, Setup, Ui, Value, Workspace, assign, body, col, el,
    field_at_height, glyph, json, message, row, secondary, small, tr, txt,
};
use crate::rune_ui::widgets::Clickable;
use rune::{Align, El, HasPopup, Side};

pub(super) fn preview_key(setup: &Setup) -> String {
    format!("setting.{}.ui.preview", setup.draft)
}

fn menu_key(setup: &Setup) -> String {
    format!("setting.{}.ui.menu", setup.draft)
}

pub(super) fn menu_open(state: &Ui, setup: &Setup) -> bool {
    !state.input_text(&menu_key(setup)).is_empty()
}

fn import_key(setup: &Setup) -> String {
    format!("setting.{}.ui.import", setup.draft)
}

pub(super) fn field_label<'a>(setup: &Setup, f: &'a Field) -> &'a str {
    if setup.goof != "tomato-throw" {
        return &f.label;
    }
    match (f.group.as_str(), f.id.as_str(), f.label.as_str()) {
        ("image", "tomato", "Tomato") => tr("Image"),
        ("audio", "sound", "Impact sound") => tr("Impact sound"),
        ("argument", _, "Tomatoes") => tr("Tomatoes"),
        _ => &f.label,
    }
}

fn option_name<'a>(setup: &Setup, f: &Field, value: &'a str) -> &'a str {
    if setup.goof != "tomato-throw" {
        return value;
    }
    match (f.group.as_str(), f.id.as_str(), value) {
        ("image", "tomato", "red") => tr("Red tomato"),
        ("image", "tomato", "green") => tr("Green tomato"),
        ("audio", "sound", "splat") => tr("Splat"),
        ("audio", "sound", "squeak") => tr("Squeak"),
        ("audio", "sound", "squish") => tr("Squish"),
        ("audio", "sound", "drippy") => tr("Drippy"),
        ("audio", "sound", "cartoon") => tr("Cartoon"),
        _ => value,
    }
}

fn display(setup: &Setup, f: &Field) -> String {
    if let Some(hash) = setup.replacement(f) {
        return setup
            .library
            .iter()
            .find(|i| i.asset.hash == hash)
            .map_or_else(|| tr("Choose a file").into(), |i| i.name.clone());
    }
    if f.group == "voice"
        && let Some(models) = &setup.voices
    {
        return models
            .iter()
            .find(|m| Some(m.id) == setup.voice(f))
            .map_or_else(|| tr("Choose a voice").into(), |m| m.name.into());
    }
    let value = setup.selected(f);
    if value.is_null() {
        return tr("Choose an option").into();
    }
    value.as_str().map_or_else(
        || value.to_string(),
        |v| option_name(setup, f, v).to_owned(),
    )
}

pub(super) fn select(state: &Ui, p: &Pal, setup: &Setup, f: &Field, label: &str) -> El {
    let id = f.id.clone();
    let key = menu_key(setup);
    let value = display(setup, f);
    row()
        .key(format!("setup-choice:{id}"))
        .min_w(0.)
        .h(38.)
        .px(11.)
        .gap(8.)
        .items_center()
        .radius(7.)
        .fill(p.layer1)
        .border(1., p.border_base)
        .hover(p.hover)
        .clickable(p, label)
        .description(value.clone())
        .has_popup(HasPopup::Listbox)
        .controls(format!("options:{id}"))
        .expanded(state.input_text(&key) == id)
        .child(
            txt(value, 13.5, 450., 19.6, -0.16, p.text)
                .min_w(0.)
                .grow(1.)
                .shrink()
                .truncate(),
        )
        .child(glyph(Glyph::Down, 16., p.icon_base))
        .on_press(move |s: &mut Ui| s.input_mut(&key).text = id.clone())
}

fn option(p: &Pal, label: &str, selected: bool) -> El {
    row()
        .w_full()
        .min_w(0.)
        .min_h(34.)
        .px(9.)
        .py(6.)
        .gap(7.)
        .radius(5.)
        .items_center()
        .hover(p.hover)
        .clickable(p, label)
        .role("option")
        .checked(selected)
        .focus_selected(selected)
        .child(body(label, p.text).min_w(0.).grow(1.).shrink().wrap())
        .children(selected.then(|| glyph(Glyph::Check, 15., p.text_accent)))
}

fn attach(setup: &Setup, f: &Field) -> impl Fn(&mut Ui, &mut rune::Tx) + use<> {
    let (menu, import, id) = (menu_key(setup), import_key(setup), f.id.clone());
    move |s, tx| {
        s.inputs.remove(&menu);
        s.input_mut(&import).text = id.clone();
        *s.input_mut("media.path") = Default::default();
        tx.focus("setup-browse", tx.by_keys());
    }
}

pub(super) fn overlay(root: El, state: &Ui, p: &Pal, setup: &Setup, layout: Layout) -> El {
    let key = menu_key(setup);
    let id = state.input_text(&key);
    let Some(f) = setup.fields.iter().find(|f| f.id == id) else {
        return root;
    };
    let anchor = format!("setup-choice:{id}");
    let dismiss = key.clone();
    let mut list = col()
        .key(format!("options:{id}"))
        .role("listbox")
        .label(field_label(setup, f))
        .w(256_f32.min(layout.surface_width()))
        .max_h(310_f32.min(layout.height * 0.52))
        .fill(p.layer2)
        .padding(5.)
        .border(1., p.border_base)
        .radius(9.)
        .anchored_fit(anchor.clone(), Side::Bottom, Align::Start, 5.)
        .modal(true, move |s: &mut Ui| {
            s.inputs.remove(&dismiss);
        })
        .focus_return(anchor)
        .focus_group()
        .no_focus_follows()
        .scroll(Default::default());
    let image = f.group == "image";
    let import = import_key(setup);
    let add = |title: &str, value: Value, selected: bool| {
        let apply = assign(setup, f, value);
        let (key, import, preview, id) =
            (key.clone(), import.clone(), preview_key(setup), id.clone());
        option(p, title, selected).on_press(move |s: &mut Ui| {
            s.inputs.remove(&key);
            s.inputs.remove(&import);
            if image {
                s.input_mut(&preview).text = id.clone();
            }
            apply(s);
        })
    };
    let slot = setup.selected(f);
    if let Some((min, max, _)) = f.range.filter(|(min, max, _)| max - min <= 19.) {
        for n in min as i64..=max as i64 {
            list = list.child(add(
                &n.to_string(),
                json!(n),
                slot.as_f64() == Some(n as f64),
            ));
        }
    } else if f.group == "voice"
        && let Some(models) = &setup.voices
    {
        for m in models {
            list = list.child(add(
                m.name,
                json!({"slot":slot,"localVoice":m.id}),
                setup.voice(f) == Some(m.id),
            ));
        }
    } else {
        for value in &f.options {
            if let Some(title) = value.as_str() {
                list = list.child(add(
                    option_name(setup, f, title),
                    value.clone(),
                    slot == value && setup.replacement(f).is_none(),
                ));
            }
        }
        if (image || f.group == "audio") && !slot.is_null() {
            for item in setup
                .library
                .iter()
                .filter(|i| i.asset.mime.starts_with(&f.group))
            {
                let hash = &item.asset.hash;
                let duplicate = setup
                    .library
                    .iter()
                    .any(|other| other.name == item.name && other.asset.hash != *hash);
                let name = if duplicate {
                    format!("{} · {}", item.name, &hash[..6])
                } else {
                    message(
                        "{} · {} KiB",
                        &[&item.name, &item.asset.bytes.div_ceil(1024)],
                    )
                };
                list = list.child(add(
                    &name,
                    json!({"slot":slot,"media":hash}),
                    setup.replacement(f) == Some(hash),
                ));
            }
            let own = if image {
                tr("Choose my own image…")
            } else {
                tr("Choose my own audio…")
            };
            list = list.child(option(p, own, false).on_press(attach(setup, f)));
        }
    }
    root.child(list)
}

pub(super) fn setting(
    state: &Ui,
    p: &Pal,
    setup: &Setup,
    f: &Field,
    label: El,
    layout: Layout,
) -> El {
    let mut group = col().min_w(0.).w_full().gap(8.);
    let local = f.group == "voice" && setup.voices.is_some();
    if local && setup.voice(f).is_none() {
        if setup.voices.as_ref().is_some_and(Vec::is_empty) {
            return group
                .child(label)
                .child(
                    small(
                        tr("No matching voice installed. Install a voice and refresh choices."),
                        p.text_muted,
                    )
                    .wrap(),
                )
                .child(
                    row().child(secondary(p, tr("Install voices"), None).on_press(
                        |s: &mut Ui, tx: &mut rune::Tx| {
                            s.goto_settings(crate::rune_ui::SettingsPage::Tts, tx)
                        },
                    )),
                );
        }
        group = group.child(
            small(
                tr("The assigned voice is missing. Choose another installed voice."),
                p.warning_fg,
            )
            .wrap(),
        );
    }
    if f.options.is_empty() && !local {
        return group.child(label).child(
            small(
                tr("No matching assets in this version. Request a change in Workbench."),
                p.warning_fg,
            )
            .wrap(),
        );
    }
    let media = matches!(f.group.as_str(), "image" | "audio");
    let compact = layout.width <= 1050.;
    let reserve = if compact {
        32.
    } else if tr("Preview").chars().count() > 8 {
        128.
    } else {
        84.
    };
    let mut choice = row()
        .min_w(0.)
        .w_frac(if media { 0.7 } else { 0.66 })
        .items_center()
        .gap(if layout.width <= 1050. { 8. } else { 12. })
        .child(
            select(state, p, setup, f, field_label(setup, f))
                .grow(1.)
                .w(0.),
        );
    if media {
        let label = if f.group == "audio" {
            tr("Attach audio")
        } else {
            tr("Attach image")
        };
        choice = choice.child(
            super::icon_button(p, Glyph::Attach, label)
                .key(format!("setup-attach:{}", f.id))
                .description(field_label(setup, f))
                .disabled(setup.selected(f).is_null() || state.is_pending("import-media"))
                .on_press(attach(setup, f)),
        );
    }
    if f.group == "audio" {
        let (draft, id) = (setup.draft, f.id.clone());
        let preview = row()
            .key(format!("setup-audition:{}", f.id))
            .size(reserve, 34.)
            .gap(7.)
            .items_center()
            .justify_center()
            .radius(6.)
            .hover(p.hover)
            .clickable(p, tr("Preview sound"))
            .description(field_label(setup, f))
            .child(glyph(Glyph::Volume, 16., p.text_accent))
            .children((!compact).then(|| small(tr("Preview"), p.text_accent)))
            .disabled(setup.selected(f).is_null())
            .on_press(move |s: &mut Ui| s.send(Command::SampleSetup(draft, id.clone())));
        choice = choice.child(preview);
    } else if media || f.group == "voice" {
        choice = choice.child(el().w(reserve));
    }
    group = group.child(
        row()
            .min_w(0.)
            .w_full()
            .items_center()
            .gap(if compact { 8. } else { 16. })
            .child(label.w(0.).grow(1.))
            .child(choice),
    );
    if media && state.input_text(&import_key(setup)) == f.id {
        group = group.child(importer(state, p, setup, f));
    }
    group
}

fn importer(state: &Ui, pal: &Pal, setup: &Setup, field: &Field) -> El {
    let (label, extensions, format): (&str, &[&str], &str) = if field.group == "audio" {
        (
            tr("Choose audio"),
            &["wav", "mp3"],
            tr("16-bit PCM WAV or MP3"),
        )
    } else {
        (
            tr("Choose image"),
            &["png", "jpg", "jpeg"],
            tr("Static PNG or JPEG"),
        )
    };
    let draft = setup.draft;
    let image = field.group == "image";
    let preview = preview_key(setup);
    let close_key = import_key(setup);
    let body = col().w_full().min_w(0.).gap(8.).child(
        row()
            .w_full()
            .gap(6.)
            .items_center()
            .child(body(label, pal.text).grow(1.).shrink().wrap())
            .child(super::icon_button(pal, Glyph::Close, tr("Close")).on_press(
                move |s: &mut Ui| {
                    s.inputs.remove(&close_key);
                },
            )),
    );
    let goof = setup.goof.clone();
    let tree = setup.tree.clone();
    let id = field.id.clone();
    let import = move |s: &mut Ui, path: std::path::PathBuf| {
        if s.workspace != Workspace::Configure
            || s.snapshot.setup.as_ref().is_none_or(|a| a.draft != draft)
        {
            return;
        }
        if image {
            s.input_mut(&preview).text = id.clone();
        }
        s.dispatch(
            "import-media",
            Command::ImportMedia(goof.clone(), tree.clone(), id.clone(), path),
        );
    };
    let choose = import.clone();
    let busy = state.is_pending("import-media");
    let options = rune::FileDialogOptions::new()
        .filter(label, extensions)
        .add_to_recent(false);
    let browse = secondary(pal, tr("Browse files…"), None)
        .key("setup-browse")
        .disabled(busy)
        .on_press(move |_: &mut Ui, tx: &mut rune::Tx| {
            let choose = choose.clone();
            tx.open_file(options.clone(), move |s: &mut Ui, result, _| match result {
                Ok(Some(path)) => choose(s, path),
                Ok(None) => {}
                Err(_) => s.push_toast(
                    crate::rune_ui::Level::Error,
                    tr("File picker unavailable").into(),
                    tr("Paste the full file path instead.").into(),
                    None,
                ),
            });
        });
    let picker = field_at_height(
        pal,
        state.input("media.path"),
        tr("Or paste a file path"),
        38.,
    )
    .key("media.path")
    .min_w(100.)
    .grow(1.)
    .shrink()
    .on_edit(|s: &mut Ui| s.input_mut("media.path"));
    let empty = state.input_text("media.path").trim().is_empty();
    let add = secondary(pal, tr("Import path"), None)
        .disabled(busy || empty)
        .on_press(move |s: &mut Ui| {
            let path = s.input_text("media.path").trim().into();
            *s.input_mut("media.path") = Default::default();
            import(s, path);
        });
    let help = message(
        "{format} · up to 8 MiB. Import saves a local copy. Select a bundled option to restore it.",
        &[&format],
    );
    body.child(small(&help, pal.text_muted).wrap()).child(
        row()
            .w_full()
            .min_w(0.)
            .gap(6.)
            .items_center()
            .flex_wrap()
            .child(browse)
            .child(picker)
            .child(add),
    )
}
