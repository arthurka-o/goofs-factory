use super::surface::{self, Glyph, glyph, small, txt};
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

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Target {
    #[default]
    Scene,
    Desktop,
    Webcam,
}

impl Target {
    fn label(self) -> &'static str {
        tr(match self {
            Self::Scene => "Whole scene",
            Self::Desktop => "Desktop",
            Self::Webcam => "Webcam",
        })
    }
    fn rect(self) -> [f32; 4] {
        if self == Self::Webcam { CAMERA } else { FULL }
    }
}

#[derive(Default)]
pub(super) struct Simulation {
    applied: Target,
    draft: Option<Target>,
}

impl Simulation {
    pub fn editing(&self) -> bool {
        self.draft.is_some()
    }
    pub fn cancel(&mut self) {
        self.draft = None;
    }
    pub fn label(&self) -> &'static str {
        self.applied.label()
    }
    pub fn edit(&mut self) {
        self.draft = Some(self.applied);
    }
    pub fn mode(&self) -> &'static str {
        match self.applied {
            Target::Scene => "scene",
            Target::Desktop => "desktop",
            Target::Webcam => "camera",
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Menu {
    Scene,
    Source,
}

#[derive(Default)]
pub(super) struct Picker {
    instance_id: String,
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
pub(super) fn target(p: &PlacementView) -> String {
    p.selected
        .map_or_else(|| tr("Whole scene").into(), |id| label(p, id))
}
pub(super) fn open(s: &mut Ui, instance_id: String) {
    s.inputs.remove(SEARCH);
    s.picker = Some(Picker {
        instance_id,
        ..Default::default()
    });
    step(s, Step::Scenes);
}
pub(super) fn copy_url(s: &mut Ui, tx: &mut rune::Tx, id: &str, url: &str) {
    tx.copy(url.to_owned());
    s.send(Command::Placement {
        instance_id: id.to_owned(),
        action: Step::CopiedUrl,
        request: None,
    });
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
    let request = uuid::Uuid::new_v4();
    p.waiting = Some(request);
    p.adding = matches!(action, Step::Add { .. });
    let instance_id = p.instance_id.clone();
    s.send(Command::Placement {
        instance_id,
        action,
        request: Some(request),
    });
}

pub(super) fn reply(s: &mut Ui, request: uuid::Uuid, view: PlacementView, error: String) {
    let Some(p) = s.picker.as_mut().filter(|p| p.waiting == Some(request)) else {
        return;
    };
    p.waiting = None;
    p.adding = false;
    if view.following() {
        close(s);
        return;
    }
    p.error = error;
    p.menu = (view.scene.is_empty() && !view.scenes.is_empty() && p.error.is_empty())
        .then_some(Menu::Scene);
    p.draft = view;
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
        match (scenes, n == 1) {
            (true, true) => "Search {n} scene",
            (true, false) => "Search {n} scenes",
            (false, true) => "Search {n} source",
            (false, false) => "Search {n} sources",
        },
        &[&n],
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
    let select = if d.scene.is_empty() && menu.is_none() {
        neutral_button_state(p, tr("Choose scene"), picker.waiting.is_some())
            .on_press(|s: &mut Ui| step(s, Step::Scenes))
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
            body = body.child(prose(p, tr(message)));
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
                button(p, tr("Add to OBS")).on_press(move |s: &mut Ui| step(s, add.clone())),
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
                .child(note(p, tr("Viewers may see it immediately.")))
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
fn placement_sample(state: &Ui) -> Option<&rune::Image> {
    let run = state.snapshot.rehearsal.as_ref()?;
    if !state.simulation.editing()
        || run.goof_id != "tomato-throw"
        || run.state["splats"] != 0
        || state.preview.status(&run.id) != super::preview::Status::Ready
    {
        return None;
    }
    let panel = run.example_panel.as_ref()?;
    let button = panel.manifest.tree.nodes.iter().find(|n| n.id == "throw")?;
    let alias = super::panel_host::literal_str(button, "image")?;
    state.panel_images.get(panel.images.get(&alias)?)
}

pub(super) fn stage(state: &Ui, p: &Pal, id: &str, width: f32) -> El {
    use super::preview::Status;
    let sim = &state.simulation;
    let target = sim.draft.unwrap_or(sim.applied);
    // The compact stage gets its final size during layout, after the controls wrap.
    let layer = |[x, y, w, h]: [f32; 4]| {
        el().absolute_frac(x / FULL[2], y / FULL[3])
            .w_frac(w / FULL[2])
            .h_frac(h / FULL[3])
    };
    let mut scene = el()
        .key("audience")
        .size(width, width * 9. / 16.)
        .clip_rounded(9.)
        .fill(p.bg_deep);
    let mut camera = layer(CAMERA);
    if let Some([bg, cam]) = &state.template {
        scene = scene.child(layer(FULL).pixels_fit(bg.pixels(), rune::SurfaceFit::Fit));
        camera = camera.pixels_fit(cam.pixels(), rune::SurfaceFit::Fit);
    }
    if sim.draft == Some(Target::Webcam) {
        scene = scene.child(
            layer(FULL)
                .fill(rune::Color::srgb_u8(5, 5, 11))
                .opacity(0.68),
        );
    }
    let session = id.to_owned();
    let overlay = state
        .preview
        .paint(id, layer(target.rect()))
        .key("rehearsal-overlay")
        .on_layout_tx(move |s: &mut Ui, [_, _, w, h], tx: &mut rune::Tx| {
            s.preview.resize(&session, w, h, tx.scale());
            tx.live_only();
        });
    let (back, front) = if target == Target::Desktop {
        (None, Some(camera))
    } else {
        (Some(camera), None)
    };
    scene = scene.children(back);
    scene = scene.child(overlay);
    // Keep the placement guide outside the real transparent surface and the rehearsal state.
    if let Some(image) = placement_sample(state) {
        let [x, y, w, h] = target.rect();
        let size = h * 0.5;
        scene = scene.child(
            layer([x + (w - size) * 0.5, y + (h - size) * 0.5, size, size])
                .key("placement-sample")
                .a11y_hidden()
                .pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
        );
    }
    if sim.editing() {
        let radius = if target == Target::Webcam { 0. } else { 8. };
        scene = scene.child(
            layer(target.rect())
                .radius(radius)
                .border(2.5, rune::Color::srgb_u8(181, 206, 255)),
        );
    }
    scene = scene.children(front);
    let status = state.preview.status(id);
    let hint = match status {
        Status::Ready => return scene,
        Status::Loading => tr("Loading private preview…"),
        Status::MissingShell => {
            tr("Preview files are missing. Reinstall Goofs Factory to restore them.")
        }
        Status::Unavailable => {
            tr("Inline preview unavailable. Open the private preview in your browser.")
        }
        Status::Failed => tr("The overlay couldn’t render. Open the private preview to check it."),
    };
    let mut band = col()
        .min_w(0.)
        .max_w((width - 28.).min(385.))
        .gap(8.)
        .padding(14.)
        .items_center()
        .radius(8.)
        .fill(p.layer1)
        .border(1., p.border_base)
        .child(surface::body(hint, p.text).wrap());
    if status == Status::Failed {
        band = band.child(
            surface::primary(p, tr("Retry preview"), true).on_press(|s: &mut Ui| s.preview.stop()),
        );
    }
    if matches!(status, Status::Failed | Status::Unavailable) {
        let session = id.to_owned();
        band = band.child(
            surface::secondary(p, tr("Open private preview"), Some(Glyph::External))
                .on_press(move |s: &mut Ui| open_browser(s, &session)),
        );
    }
    scene.child(layer(FULL).justify_center().items_center().child(band))
}

pub(super) fn open_browser(s: &mut Ui, id: &str) {
    s.send(Command::Rehearse(
        id.into(),
        crate::instances::rehearsal::Action::Preview(s.simulation.mode()),
    ));
}

pub(super) fn dimensions(s: &Ui, p: &Pal, l: super::Layout) -> El {
    let choice = s.simulation.draft.unwrap_or(s.simulation.applied);
    let [_, _, w, h] = choice.rect();
    let dimensions = row()
        .w_full()
        .min_w(0.)
        .py(if l.width <= 730. { 9. } else { 17. })
        .gap(9.)
        .items_center()
        .child(glyph(Glyph::Frame, 17., p.icon_base))
        .child(small(choice.label(), p.text_muted))
        .child(el().grow(1.))
        .child(small(
            message(
                "{:.0} × {:.0} px",
                &[&format!("{w:.0}"), &format!("{h:.0}")],
            ),
            p.text_muted,
        ));
    col()
        .min_w(0.)
        .w_full()
        .child(dimensions)
        .children(placement_sample(s).map(|_| {
            small(
                tr("Showing one example tomato while you place the overlay."),
                p.text_faint,
            )
            .wrap()
        }))
}

pub(super) fn editor(s: &Ui, p: &Pal, l: super::Layout) -> El {
    let compact = l.width <= 1050. || l.height <= 720.;
    let stacked = l.width <= 730.;
    let mut list = col()
        .w_full()
        .min_w(0.)
        .pt(if stacked { 8. } else { 15. })
        .pb(if stacked { 0. } else { 10. });
    for (target, icon, hint) in [
        (Target::Scene, Glyph::Layers, tr("Over everything")),
        (Target::Desktop, Glyph::Monitor, tr("Behind the webcam")),
        (Target::Webcam, Glyph::Camera, tr("Only on the camera")),
    ] {
        let selected = s.simulation.draft == Some(target);
        let label = target.label();
        if target != Target::Scene {
            list = list.child(surface::rule(p));
        }
        let choice = row()
            .w_full()
            .min_w(0.)
            .items_center()
            .gap(if compact { 10. } else { 13. })
            .px(3.)
            .py(if stacked {
                8.
            } else if compact {
                12.
            } else {
                18.
            })
            .hover(p.hover)
            .press(p.pressed)
            .clickable(p, label)
            .role("radio")
            .checked(selected)
            .description(hint)
            .child(glyph(
                icon,
                20.,
                if selected { p.text_accent } else { p.icon_base },
            ))
            .child(
                col()
                    .min_w(0.)
                    .grow(1.)
                    .shrink()
                    .gap(2.)
                    .child(
                        txt(
                            label,
                            14.,
                            if selected { 610. } else { 550. },
                            21.,
                            -0.16,
                            p.text,
                        )
                        .wrap(),
                    )
                    .child(small(hint, p.text_muted).wrap()),
            )
            .child(surface::radio(p, selected))
            .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                tx.instant();
                s.simulation.draft = Some(target);
            });
        list = list.child(choice);
    }
    let title = tr("Place the overlay");
    col()
        .min_w(0.)
        .pt(if stacked { 0. } else { 4. })
        .child(
            txt(title, 18., 610., 25.2, -0.45, p.text)
                .role("heading")
                .level(2)
                .wrap(),
        )
        .child(
            txt(
                tr("Only this simulated scene changes. OBS stays as it is."),
                13.5,
                450.,
                20.25,
                -0.16,
                p.text_muted,
            )
            .w_full()
            .max_w(if stacked { l.surface_width() } else { 325. })
            .pt(if stacked { 4. } else { 8. })
            .wrap(),
        )
        .child(list.role("radiogroup").label(title))
        .child(
            row()
                .w_full()
                .min_w(0.)
                .pt(if stacked {
                    9.
                } else if compact {
                    12.
                } else {
                    22.
                })
                .items_center()
                .gap(8.)
                .flex_wrap()
                .child(el().grow(1.))
                .child(
                    row()
                        .min_h(34.)
                        .items_center()
                        .px(7.)
                        .clickable(p, tr("Cancel"))
                        .radius(6.)
                        .hover(p.hover)
                        .child(small(tr("Cancel"), p.text_muted))
                        .on_press(|s: &mut Ui, tx: &mut rune::Tx| {
                            tx.instant();
                            s.simulation.cancel();
                        }),
                )
                .child(surface::primary(p, tr("Apply to preview"), true).on_press(
                    |s: &mut Ui, tx: &mut rune::Tx| {
                        tx.instant();
                        if let Some(t) = s.simulation.draft.take() {
                            s.simulation.applied = t;
                        }
                    },
                )),
        )
}
