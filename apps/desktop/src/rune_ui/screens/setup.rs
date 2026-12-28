use crate::instances::setup::{Field, Setup};
use crate::rune_ui::{
    Command, Layout, Ui, Workspace,
    i18n::{message, tr},
    model::GoofRow,
    surface::{Glyph, body, glyph, icon_button, primary, secondary, small, switch, txt},
    theme::Pal,
    widgets::{Clickable, field_at_height},
};
use rune::{El, col, el, row};
use serde_json::{Value, json};

mod choices;
mod rules;
#[path = "triggers.rs"]
mod triggers;

pub(super) fn current<'a>(state: &'a Ui, goof: &GoofRow) -> Option<&'a Setup> {
    state
        .snapshot
        .setup
        .as_ref()
        .filter(|s| s.goof == goof.id && s.tree == goof.tree_sha256)
}

fn input_key(setup: &Setup, f: &Field) -> String {
    format!("setting.{}.{}", setup.draft, f.id)
}

fn assign(setup: &Setup, f: &Field, value: Value) -> impl Fn(&mut Ui) + use<> {
    let (goof, tree, id) = (setup.goof.clone(), setup.tree.clone(), f.id.clone());
    move |s| {
        s.send(Command::Assign(
            goof.clone(),
            tree.clone(),
            id.clone(),
            value.clone(),
        ))
    }
}

pub(super) fn reset(state: &mut Ui) {
    if let Some(setup) = &state.snapshot.setup {
        let cmd = Command::ResetSetup(setup.goof.clone(), setup.tree.clone());
        state.send(cmd);
    }
}

pub(super) fn save_action(state: &Ui, pal: &Pal, goof: &GoofRow) -> El {
    let first = state.onboarding;
    let label = if first {
        tr("Save & rehearse")
    } else {
        tr("Save changes")
    };
    let Some(setup) = current(state, goof) else {
        return primary(pal, label, false);
    };
    let ready = !state.is_pending("save-setup")
        && !state.is_pending("import-media")
        && rules::draft(state, setup).errors.is_empty();
    let (name, tree, draft) = (goof.id.clone(), setup.tree.clone(), setup.draft);
    primary(pal, label, ready)
        .key("save-setup")
        .on_press(move |s: &mut Ui| {
            let Some(setup) = s.snapshot.setup.as_ref().filter(|a| a.draft == draft) else {
                return;
            };
            let edits = setup
                .fields
                .iter()
                .filter_map(|f| {
                    let key = input_key(setup, f);
                    let edit = if let Some((_, max)) = f.collection {
                        Value::Array(
                            (0..max)
                                .map_while(|i| s.inputs.get(&format!("{key}.{i}")))
                                .map(|t| Value::String(t.text.clone()))
                                .collect(),
                        )
                    } else if setup.unlinked_title(f) {
                        Value::String(s.inputs.get(&key)?.text.trim().to_owned())
                    } else if f.input() {
                        Value::String(s.inputs.get(&key)?.text.clone())
                    } else {
                        return None;
                    };
                    Some((f.id.clone(), edit))
                })
                .collect();
            s.dispatch(
                "save-setup",
                Command::SaveSetup(
                    name.clone(),
                    tree.clone(),
                    first || s.return_mode == Workspace::Rehearse,
                    draft,
                    edits,
                ),
            );
        })
}

pub(super) fn instructions(state: &Ui, goof: &GoofRow) -> Option<String> {
    rules::instructions(state, goof)
}

pub(super) fn example(defs: &Value, values: &Value) -> Option<String> {
    rules::example(defs, values)
}

pub(super) fn menu_open(s: &Ui) -> bool {
    s.workspace == Workspace::Configure
        && s.snapshot.setup.as_ref().is_some_and(|setup| {
            s.focus.goof_id.as_ref() == Some(&setup.goof) && choices::menu_open(s, setup)
        })
}

pub(super) fn overlay(root: El, state: &Ui, p: &Pal, layout: Layout) -> El {
    let Some(setup) = state.snapshot.setup.as_ref().filter(|s| {
        state.workspace == Workspace::Configure && state.focus.goof_id.as_ref() == Some(&s.goof)
    }) else {
        return root;
    };
    choices::overlay(root, state, p, setup, layout)
}

pub(super) fn card(state: &Ui, pal: &Pal, goof: &GoofRow, has_session: bool, layout: Layout) -> El {
    let narrow = layout.width <= 700.;
    let top = if narrow {
        22.
    } else if layout.height <= 755. {
        29.
    } else if layout.height <= 820. {
        42.
    } else {
        (layout.height * 0.07).clamp(38., 75.)
    };
    let wrap = col()
        .w_full()
        .min_w(0.)
        .items_center()
        .pt(top)
        .pb(top + 24.);
    let Some(setup) = current(state, goof) else {
        let pending = state.is_pending("load-setup");
        let name = goof.id.clone();
        let label = if pending {
            tr("Checking settings…")
        } else {
            tr("Check settings")
        };
        return wrap.child(secondary(pal, label, None).disabled(pending).on_press(
            move |s: &mut Ui| {
                s.dispatch("load-setup", Command::LoadSetup(name.clone()));
            },
        ));
    };
    if setup.fields.is_empty() {
        return wrap.child(
            body(
                tr("This goof has no configurable settings."),
                pal.text_muted,
            )
            .wrap(),
        );
    }
    let limit = if narrow {
        510.
    } else if layout.width <= 980. {
        825.
    } else {
        910.
    };
    let mut inner = col().min_w(0.).w(layout.surface_width().min(limit));
    if has_session || !state.onboarding {
        inner = inner.child(row().w_full().min_w(0.).gap(8.).pb(if narrow {18.} else {25.})
            .child(el().pt(2.).child(glyph(Glyph::Info, 16., pal.text_muted)))
            .child(txt(tr("Saving resets rehearsal. Running and resumed goofs keep their settings."),
                13.5, 450., 20., -0.16, pal.text_muted).min_w(0.).shrink().wrap()));
    }
    let draft = rules::draft(state, setup);
    let list = rules::bindings(Some(goof), setup.controls(true).0, &draft.values);
    let editing = state.input_text(&triggers::key(setup));
    let form = if let Some(rule) = list.iter().find(|r| r.id == editing) {
        triggers::editor(state, pal, setup, rule, &draft, layout)
    } else {
        settings(state, pal, setup, &list, &draft, layout)
    };
    let invalid = !draft.errors.is_empty();
    let summary = if invalid {
        None
    } else {
        rules::viewer_text(state, goof, &list)
    };
    let side = preview(state, pal, setup, layout, summary, invalid);
    let grid = if let Some(side) = side {
        if narrow {
            col()
                .gap(if layout.width <= 420. { 20. } else { 26. })
                .child(side)
                .child(form.w_full())
        } else {
            let gap = if layout.width <= 830. {
                32.
            } else if layout.width <= 980. {
                (layout.width * 0.05).clamp(32., 55.)
            } else {
                (layout.width * 0.066).clamp(45., 104.)
            };
            row()
                .items_start()
                .gap(gap)
                .child(side)
                .child(form.w(0.).grow(1.))
        }
    } else {
        col().items_center().child(form.w_full().max_w(540.))
    };
    wrap.child(inner.child(grid.w_full().min_w(0.)))
}

pub(in crate::rune_ui) fn setup_preview<'a>(
    state: &Ui,
    setup: &'a Setup,
) -> Option<&'a std::path::PathBuf> {
    let chosen = state.input_text(&choices::preview_key(setup));
    setup
        .fields
        .iter()
        .find(|f| f.id == chosen && f.group == "image")
        .map_or_else(
            || setup.fields.iter().find_map(|f| setup.preview(f)),
            |f| setup.preview(f),
        )
}

fn preview(
    state: &Ui,
    p: &Pal,
    setup: &Setup,
    layout: Layout,
    line: Option<String>,
    invalid: bool,
) -> Option<El> {
    let narrow = layout.width <= 700.;
    let width = if layout.width <= 420. {
        80.
    } else if narrow {
        104.
    } else if layout.width <= 830. {
        210.
    } else {
        (layout.width * 0.24).clamp(235., 300.)
    };
    let mut side = if narrow {
        row().items_center().w_full().gap(18.)
    } else {
        col().w(width).gap(22.)
    };
    let image = setup_preview(state, setup).and_then(|path| state.panel_images.get(path));
    if let Some(image) = image {
        let height = width / 1.04;
        let tint = if p.dark {
            rune::Color::srgb_u8(36, 36, 36)
        } else {
            p.layer3
        };
        let base = if p.dark {
            rune::Color::srgb_u8(32, 32, 32)
        } else {
            p.layer1
        };
        let checker = rune::canvas_with(move |[w, h], _| {
            let tile = if narrow { 9. } else { 14. };
            let mut shape = rune::Shape::new();
            for y in 0..(h / tile).ceil() as usize {
                for x in 0..(w / tile).ceil() as usize {
                    if (x + y).is_multiple_of(2) {
                        continue;
                    }
                    let (x, y) = (x as f32 * tile, y as f32 * tile);
                    if (x < 12. || x + tile > w - 12.) && (y < 12. || y + tile > h - 12.) {
                        continue;
                    }
                    shape = shape.rect([x, y, tile.min(w - x), tile.min(h - y)], tint);
                }
            }
            shape
        });
        side = side.child(
            el().size(width, height)
                .radius(12.)
                .fill(base)
                .items_center()
                .justify_center()
                .child(checker.absolute(0., 0.).size(width, height).a11y_hidden())
                .child(
                    el().size(width * 0.85, height * 0.85)
                        .pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
                ),
        );
    }
    if line.is_none() && !invalid {
        return image.map(|_| side);
    }
    let copy = line.clone();
    let heading = row()
        .w_full()
        .min_w(0.)
        .gap(6.)
        .items_center()
        .child(
            txt(tr("For your viewers"), 14., 555., 21., -0.28, p.text)
                .min_w(0.)
                .grow(1.)
                .shrink()
                .wrap(),
        )
        .child(
            icon_button(p, Glyph::Copy, tr("Copy instructions"))
                .key("copy-setup")
                .size(28., 28.)
                .disabled(invalid)
                .on_press(move |_: &mut Ui, tx: &mut rune::Tx| {
                    if let Some(text) = &copy {
                        tx.copy(text.clone());
                    }
                }),
        );
    let description = line.unwrap_or_else(|| {
        tr("Fix the highlighted triggers to preview viewer instructions.").into()
    });
    let copy = col()
        .min_w(0.)
        .gap(if narrow { 2. } else { 5. })
        .child(heading)
        .child(
            txt(
                description,
                if narrow { 12.75 } else { 13.5 },
                450.,
                if narrow { 18.6 } else { 22.275 },
                -0.1,
                p.text_muted,
            )
            .w_full()
            .wrap(),
        );
    Some(side.min_w(0.).child(if narrow {
        copy.w(0.).grow(1.)
    } else {
        copy.w_full()
    }))
}

fn heading(p: &Pal, title: &str, layout: Layout) -> El {
    let size = if layout.width <= 700. { 16. } else { 18. };
    txt(title, size, 600., size * 1.4, -size * 0.025, p.text)
        .role("heading")
        .level(2)
        .wrap()
}

fn settings(
    state: &Ui,
    p: &Pal,
    setup: &Setup,
    rules: &[rules::Rule],
    draft: &rules::Draft,
    layout: Layout,
) -> El {
    let narrow = layout.width <= 700.;
    let short = layout.height <= 755.;
    let mut form = col().min_w(0.).gap(if narrow {
        23.
    } else if short {
        26.
    } else if layout.height <= 820. {
        35.
    } else {
        38.
    });
    for media in [true, false] {
        let fields = setup.fields.iter().filter(|f| {
            if media {
                matches!(f.group.as_str(), "image" | "audio" | "voice")
            } else {
                f.group == "setting"
            }
        });
        let mut group = col().w_full().min_w(0.).gap(if narrow {
            11.
        } else if short {
            13.
        } else {
            15.
        });
        let mut any = false;
        for f in fields {
            any = true;
            group = group.child(setting(state, p, setup, f, layout));
        }
        if any {
            let title = if media {
                tr("Look & sound")
            } else {
                tr("Settings")
            };
            form = form.child(
                col()
                    .w_full()
                    .min_w(0.)
                    .gap(if narrow {
                        14.
                    } else if short {
                        15.
                    } else {
                        22.
                    })
                    .child(heading(p, title, layout))
                    .child(group),
            );
        }
    }
    if !rules.is_empty() {
        form = form.child(triggers::list(p, setup, rules, draft, layout));
    }
    form
}

fn setting(state: &Ui, p: &Pal, setup: &Setup, f: &Field, layout: Layout) -> El {
    let key = input_key(setup, f);
    if let Some(bounds) = f.collection {
        return collection(state, p, key, &f.label, bounds);
    }
    let label = txt(
        choices::field_label(setup, f),
        14.,
        470.,
        21.,
        -0.168,
        p.text,
    )
    .min_w(0.)
    .shrink()
    .wrap();
    if f.text {
        return col().w_full().min_w(0.).gap(7.).child(label).child(
            field_at_height(p, state.input(&key), &f.label, 38.)
                .key(key.clone())
                .on_edit(move |s: &mut Ui| s.input_mut(&key)),
        );
    }
    if let Some(range) = f.range {
        return slider(state, p, setup, f, range);
    }
    if let Some(on) = setup.selected(f).as_bool() {
        return row()
            .w_full()
            .min_w(0.)
            .items_center()
            .gap(10.)
            .child(label.grow(1.))
            .child(
                switch(p, if on { tr("On") } else { tr("Off") }, on)
                    .label(f.label.clone())
                    .key(key)
                    .on_press(assign(setup, f, json!(!on))),
            );
    }
    choices::setting(state, p, setup, f, label, layout)
}

fn slider(state: &Ui, p: &Pal, setup: &Setup, f: &Field, (min, max, step): (f64, f64, f64)) -> El {
    let (name, tree, id) = (setup.goof.clone(), setup.tree.clone(), f.id.clone());
    let spec = json!({"min":min,"max":max,"step":step});
    super::rehearsal::slider(
        state,
        p,
        format!("setup:{name}:{id}"),
        &spec,
        setup.selected(f),
        &f.label,
        160.,
        move |v| Command::Assign(name.clone(), tree.clone(), id.clone(), v),
    )
    .flex_wrap()
    .min_w(0.)
    .w_full()
}

fn collection(state: &Ui, pal: &Pal, key: String, label: &str, (min, max): (usize, usize)) -> El {
    let count = (0..max)
        .take_while(|i| state.inputs.contains_key(&format!("{key}.{i}")))
        .count();
    let mut list = col().w_full().min_w(0.).gap(6.).child(
        row()
            .w_full()
            .items_center()
            .gap(10.)
            .child(body(label, pal.text).min_w(0.).shrink().wrap())
            .child(small(format!("{count} / {max}"), pal.text_muted)),
    );
    for i in 0..count {
        let n = i + 1;
        let input = format!("{key}.{i}");
        let mut line = row()
            .w_full()
            .min_w(0.)
            .gap(6.)
            .items_center()
            .child(small(n.to_string(), pal.text_muted).w(22.))
            .child(
                field_at_height(pal, state.input(&input), &format!("{label} {n}"), 38.)
                    .key(input.clone())
                    .min_w(0.)
                    .grow(1.)
                    .shrink()
                    .on_edit(move |s: &mut Ui| s.input_mut(&input)),
            );
        for (symbol, action, disabled, target) in [
            (
                Glyph::Up,
                message("Move {} {} up", &[&label, &n]),
                i == 0,
                Some(i.saturating_sub(1)),
            ),
            (
                Glyph::Down,
                message("Move {} {} down", &[&label, &n]),
                n == count,
                Some(n),
            ),
            (
                Glyph::Close,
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
                    .child(glyph(
                        symbol,
                        15.,
                        if disabled { pal.text_faint } else { pal.text },
                    ))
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
            secondary(pal, tr("Add entry"), Some(Glyph::Plus))
                .label(message("Add entry to {}", &[&label]))
                .disabled(count >= max)
                .on_press(move |s: &mut Ui| {
                    s.inputs.entry(format!("{key}.{count}")).or_default();
                }),
        ),
    )
}
