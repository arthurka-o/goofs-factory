use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use crate::rune_ui::{
    Command, Ui,
    model::GoofRow,
    theme::{Pal, UI_MED},
    widgets::{Clickable, button, neutral_button, neutral_button_state, prose},
};
use rune::{El, row};

#[path = "triggers.rs"]
mod triggers;
fn counter(
    setup: &crate::instances::setup::Setup,
    field: &crate::instances::setup::Field,
    source: &str,
    action: &str,
    pal: &Pal,
) -> El {
    let Some((min, max, _)) = field.range else {
        return rune::el();
    };
    let Some(value) = setup.selected(field).as_f64() else {
        return rune::el();
    };
    let adjust = |delta: i64, symbol: &str, verb: &str| {
        let (goof, tree, id) = (setup.goof.clone(), setup.tree.clone(), field.id.clone());
        let n = value as i64 + delta;
        let disabled = (n as f64) < min || (n as f64) > max;
        row()
            .size(32., 32.)
            .items_center()
            .justify_center()
            .radius(6.)
            .border(1., pal.border_base)
            .hover(pal.hover)
            .clickable(
                pal,
                message("{verb} {} for {source}", &[&verb, &field.label, &source]),
            )
            .child(text(symbol).font(UI_MED).color(if disabled {
                pal.text_faint
            } else {
                pal.text
            }))
            .disabled(disabled)
            .on_press(move |s: &mut Ui| {
                s.send(Command::Assign(
                    goof.clone(),
                    tree.clone(),
                    id.clone(),
                    serde_json::json!(n),
                ))
            })
    };
    let counter = row()
        .items_center()
        .gap(10.)
        .child(text(&field.label).font(UI_MED).color(pal.text_muted))
        .child(adjust(-1, "−", tr("Decrease")))
        .child(text(value.to_string()).font(UI_MED).color(pal.text))
        .child(adjust(1, "+", tr("Increase")));
    row()
        .key(field.id.clone())
        .w_full()
        .max_w(470.)
        .min_w(0.)
        .flex_wrap()
        .gap(10.)
        .items_center()
        .child(
            rune::col()
                .min_w(0.)
                .grow(1.)
                .gap(3.)
                .child(text(source).font(UI_MED).color(pal.text_accent).wrap())
                .child(text(action).font(UI_MED).color(pal.text).wrap()),
        )
        .child(counter)
}

pub(super) fn card(state: &Ui, pal: &Pal, goof: &GoofRow, has_session: bool) -> El {
    let name = goof.id.clone();
    let Some(setup) = state
        .snapshot
        .setup
        .as_ref()
        .filter(|s| s.goof == name && s.tree == goof.tree_sha256)
    else {
        let pending = state.is_pending("load-setup");
        return row().child(
            neutral_button_state(
                pal,
                if pending {
                    tr("Checking settings…")
                } else {
                    tr("Check settings")
                },
                pending,
            )
            .on_press(move |s: &mut Ui| {
                s.dispatch("load-setup", Command::LoadSetup(name.clone()));
            }),
        );
    };
    if setup.fields.is_empty() {
        return prose(pal, tr("This goof has no configurable settings."));
    }
    let mut body = rune::col().w_full().min_w(0.).gap(12.);
    let trigger_key = triggers::key(setup);
    let editing = !state.input_text(&trigger_key).is_empty();
    if let Some(id) = setup
        .fields
        .iter()
        .find(|f| f.group == "trigger")
        .and_then(|f| f.binding.clone())
    {
        body = body.child(
            row().child(
                neutral_button(
                    pal,
                    if editing {
                        tr("Back to settings")
                    } else {
                        tr("Edit triggers")
                    },
                )
                .on_press(move |s: &mut Ui| {
                    s.input_mut(&trigger_key).text =
                        if editing { String::new() } else { id.clone() };
                }),
            ),
        );
    }
    if editing {
        body = body.child(triggers::editor(state, pal, setup));
    }
    for field in setup
        .fields
        .iter()
        .filter(|f| !editing && f.group != "trigger")
    {
        if let Some((source, action)) = &field.argument {
            let source = triggers::source(state, setup, field, source);
            body = body.child(counter(setup, field, &source, action, pal));
            continue;
        }
        if let Some(bounds) = field.collection {
            let key = format!("setting.{}.{}", setup.draft, field.id);
            body = body.child(collection(state, pal, key, &field.label, bounds));
            continue;
        }
        let title = match field.group.as_str() {
            "audio" => tr("Audio clip"),
            "image" => tr("Image"),
            "voice" => tr("Voice"),
            _ => tr("Setting"),
        };
        if field.range.is_none() {
            body = body.child(
                text(format!("{title} · {}", field.label))
                    .font(UI_MED)
                    .color(pal.text)
                    .wrap(),
            );
        }
        if let Some((min, max, step)) = field.range {
            let spec = serde_json::json!({"min":min,"max":max,"step":step});
            let (goof, tree, id) = (name.clone(), setup.tree.clone(), field.id.clone());
            body = body.child(super::rehearsal::slider(
                state,
                pal,
                format!("setup:{goof}:{id}"),
                &spec,
                setup.selected(field),
                &field.label,
                160.,
                move |v| Command::Assign(goof.clone(), tree.clone(), id.clone(), v),
            ));
            continue;
        }
        if field.text {
            let key = format!("setting.{}.{}", setup.draft, field.id);
            body = body.child(
                crate::rune_ui::widgets::field(pal, state.input(&key), &field.label)
                    .key(key.clone())
                    .on_edit(move |s: &mut Ui| s.input_mut(&key)),
            );
            continue;
        }
        if field.group == "voice"
            && let Some(models) = &setup.voices
        {
            if models.is_empty() {
                body = body
                    .child(prose(
                        pal,
                        tr("No matching voice installed. Install a voice and refresh choices."),
                    ))
                    .child(
                        row().child(neutral_button(pal, tr("Install voices")).on_press(
                            |s: &mut Ui| s.goto_settings(crate::rune_ui::SettingsPage::Tts),
                        )),
                    );
            } else {
                if setup.voice(field).is_none() {
                    body = body.child(prose(
                        pal,
                        tr("The assigned voice is missing. Choose another installed voice."),
                    ));
                }
                let mut choices = row().w_full().min_w(0.).gap(6.).flex_wrap();
                for model in models {
                    let choice = if setup.voice(field) == Some(model.id) {
                        button(pal, model.name)
                    } else {
                        neutral_button(pal, model.name)
                    };
                    let goof = name.clone();
                    let tree = setup.tree.clone();
                    let id = field.id.clone();
                    let value =
                        serde_json::json!({"slot":setup.selected(field),"localVoice":model.id});
                    choices = choices.child(choice.on_press(move |s: &mut Ui| {
                        s.send(Command::Assign(
                            goof.clone(),
                            tree.clone(),
                            id.clone(),
                            value.clone(),
                        ))
                    }));
                }
                body = body.child(choices);
            }
            continue;
        }
        if field.options.is_empty() {
            body = body.child(prose(
                pal,
                tr("No matching assets in this version. Request a change in Workbench."),
            ));
            continue;
        }
        let mut choices = row().w_full().min_w(0.).gap(6.).flex_wrap();
        for value in &field.options {
            let label = value
                .as_str()
                .unwrap_or(if value == true { tr("On") } else { tr("Off") });
            let option = if setup.selected(field) == value && setup.replacement(field).is_none() {
                button(pal, label)
            } else {
                neutral_button(pal, label)
            };
            let goof = name.clone();
            let tree = setup.tree.clone();
            let id = field.id.clone();
            let value = value.clone();
            choices = choices.child(option.on_press(move |s: &mut Ui| {
                s.send(Command::Assign(
                    goof.clone(),
                    tree.clone(),
                    id.clone(),
                    value.clone(),
                ));
            }));
        }
        body = body.child(choices);
        if matches!(field.group.as_str(), "audio" | "image") && !setup.selected(field).is_null() {
            body = body.child(media_picker(state, pal, setup, field));
        }
    }
    let (id, tree) = (name.clone(), setup.tree.clone());
    let first = state.onboarding;
    let pending = state.is_pending("save-setup") || state.is_pending("import-media");
    let mut footer = row().w_full().min_w(0.).gap(8.).flex_wrap().child(
        neutral_button(pal, tr("Reset to defaults")).on_press(move |s: &mut Ui| {
            s.inputs.retain(|k, _| !k.starts_with("setting."));
            s.send(Command::ResetSetup(id.clone(), tree.clone()));
        }),
    );
    let tree = setup.tree.clone();
    let draft = setup.draft;
    let fields: Vec<_> = setup
        .fields
        .iter()
        .filter(|f| f.input() || f.collection.is_some())
        .map(|f| (f.id.clone(), f.collection))
        .collect();
    footer = footer.child(rune::el().grow(1.)).child(
        crate::rune_ui::widgets::button_state(
            pal,
            if first {
                tr("Save & rehearse")
            } else {
                tr("Save changes")
            },
            pending,
        )
        .disabled(pending)
        .h(34.)
        .on_press(move |s: &mut Ui| {
            let edits = fields
                .iter()
                .filter_map(|(id, bounds)| {
                    let key = format!("setting.{draft}.{id}");
                    let value = if let Some((_, max)) = bounds {
                        let entries = (0..*max)
                            .map_while(|i| s.inputs.get(&format!("{key}.{i}")))
                            .map(|t| serde_json::Value::String(t.text.clone()))
                            .collect();
                        serde_json::Value::Array(entries)
                    } else {
                        serde_json::Value::String(s.inputs.get(&key)?.text.clone())
                    };
                    Some((id.clone(), value))
                })
                .collect();
            s.dispatch(
                "save-setup",
                Command::SaveSetup(
                    name.clone(),
                    tree.clone(),
                    first || s.return_mode == crate::rune_ui::Workspace::Rehearse,
                    draft,
                    edits,
                ),
            );
        }),
    );
    let mut form = rune::col().min_w(0.).w_full().gap(12.);
    if has_session {
        form = form.child(prose(
            pal,
            tr("Saving changes resets rehearsal. Running and resumed goofs keep their settings."),
        ));
    }
    let body = form
        .child(footer)
        .child(crate::rune_ui::widgets::divider(pal))
        .child(body);
    if editing {
        return body;
    }
    let Some(image) = setup
        .fields
        .iter()
        .filter_map(|f| setup.preview(f))
        .find_map(|path| state.panel_images.get(path))
    else {
        return body;
    };
    let side = rune::el()
        .size(260., 260.)
        .radius(10.)
        .fill(pal.layer2)
        .pixels_fit(image.pixels(), rune::SurfaceFit::Fit);
    row()
        .w_full()
        .min_w(0.)
        .flex_wrap()
        .gap(20.)
        .child(side)
        .child(body.w(470.).min_w(0.).shrink().grow(1.))
}

fn collection(state: &Ui, pal: &Pal, key: String, label: &str, (min, max): (usize, usize)) -> El {
    let count = (0..max)
        .take_while(|i| state.inputs.contains_key(&format!("{key}.{i}")))
        .count();
    let mut list = rune::col().w_full().min_w(0.).gap(6.).child(
        row()
            .w_full()
            .items_center()
            .gap(10.)
            .child(text(label).font(UI_MED).color(pal.text).min_w(0.).wrap())
            .child(
                text(format!("{count} / {max}"))
                    .font(UI_MED)
                    .color(pal.text_muted),
            ),
    );
    for i in 0..count {
        let n = i + 1;
        let input = format!("{key}.{i}");
        let mut line = row()
            .w_full()
            .min_w(0.)
            .gap(6.)
            .items_center()
            .child(
                text(n.to_string())
                    .w(22.)
                    .font(UI_MED)
                    .color(pal.text_muted),
            )
            .child(
                crate::rune_ui::widgets::field(pal, state.input(&input), &format!("{label} {n}"))
                    .key(input.clone())
                    .min_w(0.)
                    .grow(1.)
                    .shrink()
                    .on_edit(move |s: &mut Ui| s.input_mut(&input)),
            );
        for (symbol, action, disabled, target) in [
            (
                "↑",
                message("Move {} {} up", &[&label, &n]),
                i == 0,
                Some(i.saturating_sub(1)),
            ),
            (
                "↓",
                message("Move {} {} down", &[&label, &n]),
                n == count,
                Some(n),
            ),
            (
                "×",
                message("Remove {} {}", &[&label, &n]),
                count <= min,
                None,
            ),
        ] {
            let key = key.clone();
            line = line.child(
                row()
                    .size(32., 32.)
                    .radius(6.)
                    .items_center()
                    .justify_center()
                    .hover(pal.hover)
                    .clickable(pal, action)
                    .disabled(disabled)
                    .child(text(symbol).font(UI_MED).color(if disabled {
                        pal.text_faint
                    } else {
                        pal.text
                    }))
                    .on_press(move |s: &mut Ui| {
                        let from = format!("{key}.{i}");
                        if let Some(target) = target {
                            let to = format!("{key}.{target}");
                            if let Some(entry) = s.inputs.remove(&to) {
                                let old = s.inputs.insert(from, entry).unwrap_or_default();
                                s.inputs.insert(to, old);
                            }
                        } else {
                            for j in n..count {
                                let entry =
                                    s.inputs.remove(&format!("{key}.{j}")).unwrap_or_default();
                                s.inputs.insert(format!("{key}.{}", j - 1), entry);
                            }
                            s.inputs.remove(&format!("{key}.{}", count - 1));
                        }
                    }),
            );
        }
        list = list.child(line);
    }
    list.child(
        row().child(
            neutral_button(pal, tr("Add entry"))
                .label(message("Add entry to {}", &[&label]))
                .disabled(count >= max)
                .on_press(move |s: &mut Ui| {
                    s.inputs.entry(format!("{key}.{count}")).or_default();
                }),
        ),
    )
}

fn media_picker(
    state: &Ui,
    pal: &Pal,
    setup: &crate::instances::setup::Setup,
    field: &crate::instances::setup::Field,
) -> El {
    let key = format!("{}:{}:{}", setup.goof, setup.tree, field.id);
    let open = state.input_text("media.open") == key;
    let group = field.group.as_str();
    let (label, extensions, format): (&str, &[&str], &str) = if group == "audio" {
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
    let selected = setup.replacement(field);
    let current = setup
        .library
        .iter()
        .find(|i| Some(i.asset.hash.as_str()) == selected);
    let mut head = row()
        .w_full()
        .min_w(0.)
        .gap(8.)
        .flex_wrap()
        .items_center()
        .child(
            neutral_button(pal, if open { tr("Close library") } else { label }).on_press(
                move |s: &mut Ui| {
                    s.input_mut("media.open").text = if open { String::new() } else { key.clone() };
                    *s.input_mut("media.path") = Default::default();
                },
            ),
        );
    if let Some(item) = current {
        head = head.child(
            text(message("Using {}", &[&item.name]))
                .color(pal.text)
                .font(UI_MED)
                .wrap()
                .min_w(0.)
                .shrink(),
        );
    }
    let mut body = rune::col().w_full().min_w(0.).gap(6.).child(head);
    if !open {
        return body;
    }
    let goof = setup.goof.clone();
    let tree = setup.tree.clone();
    let id = field.id.clone();
    let import = move |s: &mut Ui, path: std::path::PathBuf| {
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
    let browse = neutral_button_state(pal, tr("Browse files…"), busy)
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
    let picker =
        crate::rune_ui::widgets::field(pal, state.input("media.path"), tr("Or paste a file path"))
            .key("media.path")
            .min_w(100.)
            .grow(1.)
            .shrink()
            .on_edit(|s: &mut Ui| s.input_mut("media.path"));
    let empty = state.input_text("media.path").trim().is_empty();
    let add = neutral_button_state(pal, tr("Import path"), busy)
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
    body = body.child(prose(pal, &help)).child(
        row()
            .w_full()
            .min_w(0.)
            .gap(6.)
            .items_center()
            .flex_wrap()
            .child(browse)
            .child(picker)
            .child(add),
    );
    for item in setup
        .library
        .iter()
        .filter(|i| i.asset.mime.starts_with(group))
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
        let choose = if selected == Some(hash) {
            button(pal, &name)
        } else {
            neutral_button(pal, &name)
        };
        let goof = setup.goof.clone();
        let tree = setup.tree.clone();
        let id = field.id.clone();
        let value = serde_json::json!({"slot":setup.selected(field),"media":hash});
        body = body.child(row().child(choose.on_press(move |s: &mut Ui| {
            s.send(Command::Assign(
                goof.clone(),
                tree.clone(),
                id.clone(),
                value.clone(),
            ));
        })));
    }
    body
}
