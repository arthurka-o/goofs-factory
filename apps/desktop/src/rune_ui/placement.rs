use super::theme::{H1, Pal, UI_MED, UI_SMALL};
use super::widgets::{
    Clickable, button, field_at_height, neutral_button, neutral_button_state, prose,
};
use super::{Command, Ui};
use crate::desktop::placement::{PlacementAction as Step, PlacementView};
use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, col, el, row};

const SEARCH: &str = "placement.search";
const CAMERA: [f32; 4] = [1248., 672., 640., 360.];
const FULL: [f32; 4] = [0., 0., 1920., 1080.];

#[derive(Default)]
pub(super) struct Simulation {
    applied: Option<i64>,
}

#[derive(Clone, Copy, PartialEq)]
enum Menu {
    Scene,
    Source,
}

#[derive(Default)]
pub(super) struct Picker {
    live: Option<String>,
    draft: PlacementView,
    menu: Option<Menu>,
    waiting: Option<uuid::Uuid>,
    adding: bool,
    error: String,
}

fn label(p: &PlacementView, id: i64) -> String {
    let Some((_, name)) = p.sources.iter().find(|(i, _)| *i == id) else {
        return tr("Source").into();
    };
    if name == "Whole scene" || p.sources.iter().any(|(i, n)| *i != id && n == name) {
        format!("{name} (#{id})")
    } else {
        name.clone()
    }
}
fn target(p: &PlacementView) -> String {
    p.selected
        .map_or_else(|| tr("Whole scene").into(), |id| label(p, id))
}
fn simulated(source: Option<i64>) -> PlacementView {
    let region = if source == Some(2) { CAMERA } else { FULL };
    PlacementView {
        scene: tr("Main Scene").into(),
        scenes: vec![tr("Main Scene").into()],
        sources: vec![(1, tr("Desktop").into()), (2, tr("Webcam").into())],
        selected: source,
        region,
        canvas: [1920., 1080.],
        preview: Some(message(
            "{:.0} × {:.0} px",
            &[&format!("{:.0}", region[2]), &format!("{:.0}", region[3])],
        )),
        ..Default::default()
    }
}
pub(super) fn open(s: &mut Ui, live: Option<String>) {
    s.inputs.remove(SEARCH);
    let mut picker = Picker {
        live,
        ..Default::default()
    };
    if picker.live.is_none() {
        picker.draft = simulated(s.simulation.applied);
    }
    s.picker = Some(picker);
    if s.picker.as_ref().is_some_and(|p| p.live.is_some()) {
        step(s, Step::Scenes);
    }
}
pub(super) fn stop(s: &mut Ui, id: String) {
    s.dispatch(
        format!("placement:{id}:Stop"),
        Command::Placement {
            instance_id: id,
            action: Step::Stop,
            request: None,
        },
    );
}
fn close(s: &mut Ui) {
    if s.picker.as_ref().is_some_and(|p| p.adding) {
        return;
    }
    s.picker = None;
    s.inputs.remove(SEARCH);
}
fn back(s: &mut Ui) {
    if let Some(p) = &mut s.picker
        && p.menu.take().is_some()
        && !p.draft.scene.is_empty()
    {
        return;
    }
    close(s);
}
fn toggle(s: &mut Ui, menu: Menu) {
    if let Some(p) = &mut s.picker
        && p.waiting.is_none()
    {
        s.inputs.remove(SEARCH);
        p.menu = if p.menu == Some(menu) && !p.draft.scene.is_empty() {
            None
        } else {
            Some(menu)
        };
    }
}
fn step(s: &mut Ui, action: Step) {
    let Some(p) = &mut s.picker else { return };
    if p.waiting.is_some() {
        return;
    }
    s.inputs.remove(SEARCH);
    p.menu = None;
    p.error.clear();
    if let Some(instance_id) = p.live.clone() {
        let request = uuid::Uuid::new_v4();
        p.waiting = Some(request);
        p.adding = matches!(action, Step::Add { .. });
        s.send(Command::Placement {
            instance_id,
            action,
            request: Some(request),
        });
    } else {
        match action {
            Step::Scene(_) | Step::WholeScene => p.draft = simulated(None),
            Step::Preview(id) => p.draft = simulated(Some(id)),
            Step::Add { source, .. } => {
                s.simulation.applied = source;
                close(s);
            }
            _ => {}
        }
    }
}

pub(super) fn reply(s: &mut Ui, request: uuid::Uuid, view: PlacementView, error: String) {
    let Some(p) = s.picker.as_mut().filter(|p| p.waiting == Some(request)) else {
        return;
    };
    p.waiting = None;
    p.adding = false;
    if view.following {
        close(s);
        return;
    }
    p.error = error;
    p.menu = (view.scene.is_empty() && !view.scenes.is_empty() && p.error.is_empty())
        .then_some(Menu::Scene);
    p.draft = view;
}

pub(super) fn summary(pal: &Pal, live: Option<&str>, p: &PlacementView) -> El {
    let ready = live.is_none() || p.following;
    let name = if ready {
        format!("{} · {}", p.scene, target(p))
    } else {
        tr("Not placed").into()
    };
    let id = live.map(str::to_string);
    let action = if let Some(id) = id.filter(|_| p.following) {
        neutral_button(pal, tr("Stop following")).on_press(move |s: &mut Ui| stop(s, id.clone()))
    } else {
        let id = live.map(str::to_string);
        neutral_button(
            pal,
            if ready {
                tr("Change")
            } else {
                tr("Place overlay")
            },
        )
        .on_press(move |s: &mut Ui| open(s, id.clone()))
    };
    let group = row()
        .min_w(0.)
        .items_center()
        .gap(10.)
        .px(10.)
        .py(6.)
        .radius(8.)
        .fill(pal.layer1)
        .border(1., pal.border_muted)
        .flex_wrap()
        .child(text(tr("OBS placement")).font(UI_MED).color(pal.text))
        .child(note(pal, &name).min_w(0.).shrink().truncate())
        .child(action);
    if live.is_none() {
        return group;
    }
    let mut out = col().min_w(0.).items_start().gap(4.).child(group);
    if p.following {
        out = out.child(note(
            pal,
            tr("Stopping tracking leaves the Browser Source in OBS."),
        ));
    } else if p.status.starts_with("Tracking stopped") {
        out = out.child(prose(pal, &p.status));
    }
    out
}
fn note(p: &Pal, label: &str) -> El {
    text(label).font(UI_SMALL).color(p.text_muted)
}
fn selector(p: &Pal, label: &str, m: Menu, open: bool) -> El {
    row()
        .h(36.)
        .w_full()
        .min_w(0.)
        .items_center()
        .px(11.)
        .radius(6.)
        .border(1., if open { p.accent } else { p.border_base })
        .fill(p.bg_base)
        .child(
            text(label)
                .font(UI_MED)
                .color(p.text)
                .min_w(0.)
                .truncate()
                .shrink(),
        )
        .child(el().grow(1.))
        .child(
            text(if open { "⌃" } else { "⌄" })
                .font(UI_MED)
                .color(p.text),
        )
        .clickable(p, label)
        .hover(p.hover)
        .on_press(move |s: &mut Ui| toggle(s, m))
}
fn choices(state: &Ui, p: &Pal, d: &PlacementView, m: Menu, height: f32) -> El {
    let scenes = m == Menu::Scene;
    let n = if scenes {
        d.scenes.len()
    } else {
        d.sources.len()
    };
    let query = state.input_text(SEARCH).trim().to_lowercase();
    let mut list = col()
        .key(format!("choices:{scenes}:{query}"))
        .w_full()
        .h(height - 48.)
        .scroll(Default::default());
    let mut count = 0;
    for i in 0..n {
        let (name, selected, action) = if scenes {
            let name = &d.scenes[i];
            (name.clone(), *name == d.scene, Step::Scene(name.clone()))
        } else {
            let id = d.sources[i].0;
            (label(d, id), d.selected == Some(id), Step::Preview(id))
        };
        if !name.to_lowercase().contains(&query) {
            continue;
        }
        count += 1;
        list = list.child(
            row()
                .key(format!("{action:?}"))
                .w_full()
                .min_w(0.)
                .h(34.)
                .min_h(34.)
                .px(10.)
                .items_center()
                .radius(5.)
                .fill(if selected { p.info_bg } else { p.layer2 })
                .hover(p.hover)
                .clickable(p, &name)
                .checked(selected)
                .child(
                    text(&name)
                        .font(UI_MED)
                        .color(p.text)
                        .shrink()
                        .min_w(0.)
                        .truncate(),
                )
                .child(el().grow(1.))
                .children(selected.then(|| text("✓").font(UI_MED).color(p.accent)))
                .on_press(move |s: &mut Ui| step(s, action.clone())),
        );
    }
    if count == 0 {
        list = list.child(note(
            p,
            if n == 0 {
                tr("No sources in this scene.")
            } else {
                tr("No matches")
            },
        ));
    }
    let hint = message(
        "Search {n} {}{}",
        &[
            &n,
            &if scenes { "scene" } else { "source" },
            &if n == 1 { "" } else { "s" },
        ],
    );
    col()
        .w_full()
        .h(height)
        .gap(6.)
        .padding(5.)
        .radius(8.)
        .fill(p.layer2)
        .border(1., p.border_base)
        .child(
            field_at_height(p, state.input(SEARCH), &hint, 30.)
                .key(SEARCH)
                .on_edit(|s: &mut Ui| s.input_mut(SEARCH)),
        )
        .child(list)
}
fn diagram(p: &Pal, d: &PlacementView, width: f32, height: f32) -> El {
    let [w, h] = d.canvas;
    if w <= 0. || h <= 0. {
        return note(p, tr("Canvas unavailable"));
    }
    let scale = (width / w).min(height / h);
    let mut stage = el()
        .size(w * scale, h * scale)
        .fill(p.bg_deep)
        .radius(6.)
        .clip_rounded(6.);
    for i in 1..8 {
        stage = stage.child(
            el().absolute(i as f32 * w * scale / 8., 0.)
                .size(1., h * scale)
                .fill(p.border_muted),
        );
    }
    for i in 1..5 {
        stage = stage.child(
            el().absolute(0., i as f32 * h * scale / 5.)
                .size(w * scale, 1.)
                .fill(p.border_muted),
        );
    }
    let [x, y, rw, rh] = d.region;
    let (left, top) = (x.max(0.), y.max(0.));
    let (a, b) = (
        ((x + rw).min(w) - left) * scale,
        ((y + rh).min(h) - top) * scale,
    );
    if a <= 0. || b <= 0. {
        return stage.child(note(p, tr("Outside the scene")));
    }
    stage.child(
        el().absolute(left * scale, top * scale)
            .size(a, b)
            .fill(p.info_bg)
            .border(2., p.accent)
            .radius(5.)
            .items_center()
            .justify_center()
            .children((a > 60. && b > 22.).then(|| {
                text(target(d))
                    .font(UI_MED)
                    .color(p.text)
                    .max_w(a - 10.)
                    .truncate()
            })),
    )
}
pub(super) fn dialog(state: &Ui, picker: &Picker, p: &Pal, ww: f32, wh: f32) -> El {
    let d = &picker.draft;
    let live = picker.live.is_some();
    let menu = picker.menu;
    let w = (ww - 32.).clamp(240., 506.);
    let height = (wh - 350.).clamp(90., (w - 42.) * 9. / 16.);
    let h = height + 320.;
    let mut mode = row()
        .key("placement-mode")
        .w_full()
        .gap(4.)
        .padding(3.)
        .radius(8.)
        .fill(p.bg_deep);
    for source in [false, true] {
        let name = if source {
            tr("Match a source")
        } else {
            tr("Whole scene")
        };
        let selected = source == (d.selected.is_some() || menu == Some(Menu::Source));
        mode = mode.child(
            row()
                .h(32.)
                .grow(1.)
                .w(0.)
                .radius(6.)
                .items_center()
                .justify_center()
                .fill(if selected { p.layer3 } else { p.bg_deep })
                .clickable(p, name)
                .hover(p.hover)
                .checked(selected)
                .child(
                    text(name)
                        .font(UI_MED)
                        .color(if selected { p.text } else { p.text_muted }),
                )
                .on_press(move |s: &mut Ui| {
                    if source {
                        toggle(s, Menu::Source)
                    } else {
                        step(s, Step::WholeScene)
                    }
                }),
        );
    }
    let scene = if d.scene.is_empty() {
        tr("Choose scene")
    } else {
        &d.scene
    };
    let select = if live && d.scene.is_empty() && menu.is_none() {
        neutral_button_state(p, tr("Choose scene"), picker.waiting.is_some())
            .on_press(|s: &mut Ui| step(s, Step::Scenes))
    } else if !live {
        row()
            .h(36.)
            .w_full()
            .items_center()
            .child(text(scene).font(UI_MED).color(p.text))
            .child(el().grow(1.))
            .child(note(p, tr("Simulated scene")))
    } else {
        selector(p, scene, Menu::Scene, menu == Some(Menu::Scene))
    };
    let show_mode = !d.scene.is_empty() && menu != Some(Menu::Scene);
    let mut body = col().w_full().gap(10.);
    if let Some(m) = menu {
        body = body.child(choices(
            state,
            p,
            d,
            m,
            height + if show_mode { 46. } else { 94. },
        ));
    } else if picker.waiting.is_some() {
        body = body.child(note(
            p,
            if picker.adding {
                tr("Adding overlay…")
            } else {
                tr("Reading OBS…")
            },
        ));
    } else {
        let message = if !picker.error.is_empty() {
            &picker.error
        } else {
            &d.status
        };
        if !message.is_empty() {
            body = body.child(prose(p, message));
        }
        if d.preview.is_some() {
            let info = if d.selected.is_some() {
                selector(p, &target(d), Menu::Source, false)
            } else {
                row()
                    .h(36.)
                    .items_center()
                    .child(note(p, tr("Above all sources in this scene")))
            };
            body = body
                .child(info)
                .child(row().w_full().justify_center().child(diagram(
                    p,
                    d,
                    w - 42.,
                    if message.is_empty() {
                        height
                    } else {
                        (height - 70.).max(40.)
                    },
                )));
        }
    }
    let mut footer = row().w_full().gap(8.).items_center().child(el().grow(1.));
    if !picker.adding {
        footer = footer.child(neutral_button(p, tr("Cancel")).on_press(close));
        if menu.is_some() && !d.scene.is_empty() {
            footer = footer.child(neutral_button(p, tr("Back")).on_press(back));
        } else if menu.is_none() && picker.waiting.is_none() && d.preview.is_some() {
            let add = Step::Add {
                scene: d.scene.clone(),
                source: d.selected,
                region: d.region,
            };
            footer = footer.child(
                button(
                    p,
                    if live {
                        tr("Add to OBS")
                    } else {
                        tr("Apply to preview")
                    },
                )
                .on_press(move |s: &mut Ui| step(s, add.clone())),
            );
        }
    }
    col()
        .absolute((ww - w) / 2., (wh - h) / 2.)
        .w(w)
        .h(h)
        .key("placement-dialog")
        .role("dialog")
        .label(tr("OBS placement"))
        .modal_tx(true, |s: &mut Ui, _| back(s))
        .fill(p.layer1)
        .border(1., p.border_base)
        .radius(14.)
        .padding(20.)
        .gap(10.)
        .child(
            row()
                .w_full()
                .items_center()
                .child(text(tr("OBS placement")).font(H1).color(p.text))
                .child(el().grow(1.))
                .child(
                    el().size(28., 28.)
                        .radius(6.)
                        .justify_center()
                        .items_center()
                        .child(text("×").font(H1).color(p.text_muted))
                        .clickable(p, tr("Close"))
                        .hover(p.hover)
                        .disabled(picker.adding)
                        .on_press(close),
                ),
        )
        .child(
            row()
                .w_full()
                .items_center()
                .gap(12.)
                .child(note(p, tr("Scene")).w(52.))
                .child(el().grow(1.).min_w(0.).child(select)),
        )
        .children(show_mode.then_some(mode))
        .child(
            body.key("placement-body")
                .min_h(0.)
                .grow(1.)
                .scroll(Default::default()),
        )
        .child(
            row()
                .w_full()
                .gap(8.)
                .child(note(
                    p,
                    if live {
                        tr("Viewers may see it immediately.")
                    } else {
                        tr("Private preview only")
                    },
                ))
                .child(el().grow(1.))
                .children(
                    d.preview
                        .as_deref()
                        .filter(|_| menu.is_none() && picker.waiting.is_none())
                        .map(|v| note(p, v).min_w(0.).shrink().truncate()),
                ),
        )
        .child(el().h(1.).w_full().fill(p.border_muted))
        .child(footer)
}
pub(super) fn stage(state: &Ui, pal: &Pal, id: &str, width: f32) -> El {
    let sim = &state.simulation;
    let scale = width / FULL[2];
    let layer = |[x, y, w, h]: [f32; 4]| {
        el().absolute(x * scale, y * scale)
            .size(w * scale, h * scale)
    };
    let mut scene = el()
        .key("audience")
        .size(width, width * 9. / 16.)
        .fill(pal.layer2);
    let mut camera = layer(CAMERA);
    if let Some([bg, cam]) = &state.template {
        scene = scene.child(layer(FULL).pixels_fit(bg.pixels(), rune::SurfaceFit::Fit));
        camera = camera.pixels_fit(cam.pixels(), rune::SurfaceFit::Fit);
    }
    let session_id = id.to_owned();
    let embedded = surface(state, id);
    let target = if sim.applied == Some(2) { CAMERA } else { FULL };
    let overlay = layer(target);
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    let overlay = if let Some(surface) = state.preview.surface(id) {
        let session = id.to_owned();
        overlay
            .native_surface(surface, rune::SurfaceFit::Fit)
            .on_layout_tx(move |s: &mut Ui, [_, _, w, h], tx: &mut rune::Tx| {
                s.preview.resize(&session, w, h, tx.scale());
                tx.live_only();
            })
    } else {
        overlay
    };
    scene = if sim.applied == Some(1) {
        scene.child(overlay).child(camera)
    } else {
        scene.child(camera).child(overlay)
    };
    let mut out = col().min_w(0.).w_full().gap(8.).child(scene).child(
        row()
            .w_full()
            .items_center()
            .gap(8.)
            .flex_wrap()
            .child(summary(pal, None, &simulated(sim.applied)).max_w(width))
            .child(el().grow(1.))
            .child(
                neutral_button_state(pal, tr("Open private preview"), false).on_press(
                    move |s: &mut Ui| {
                        let mode = match s.simulation.applied {
                            Some(1) => "desktop",
                            Some(2) => "camera",
                            _ => "scene",
                        };
                        s.send(Command::Rehearse(
                            session_id.clone(),
                            crate::instances::rehearsal::Action::Preview(mode),
                        ));
                    },
                ),
            ),
    );
    if !embedded {
        out = out.child(prose(
            pal,
            tr("Inline preview unavailable. Open the private preview in your browser."),
        ));
    }
    out
}

fn surface(_state: &Ui, _id: &str) -> bool {
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    return _state.preview.surface(_id).is_some();
    #[cfg(not(all(feature = "embedded-preview", target_os = "linux")))]
    false
}
