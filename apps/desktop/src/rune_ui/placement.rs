use super::theme::{Pal, UI_MED, UI_SMALL};
use super::widgets::{
    Clickable, button_state, field, neutral_button_state, prose, section, titled_card,
};
use super::{Command, Ui};
use crate::desktop::placement::{PlacementAction as Step, PlacementView};
use rune::{El, col, el, row, text};

const SEARCH: &str = "placement.search";
const CAMERA: [f32; 4] = [1248., 672., 640., 360.];
const FULL: [f32; 4] = [0., 0., 1920., 1080.];

#[derive(Default)]
pub(super) struct Simulation {
    draft: PlacementView,
    applied: Option<i64>,
}

impl Simulation {
    fn apply(&mut self, step: Step) {
        let p = &mut self.draft;
        match step {
            Step::Scenes => {
                *p = PlacementView {
                    scenes: vec!["Main Scene".into()],
                    ..Default::default()
                }
            }
            Step::Scene(scene) => {
                p.scene = scene;
                p.sources = vec![(1, "Desktop".into()), (2, "Webcam".into())];
                self.apply(Step::WholeScene);
            }
            Step::Preview(_) | Step::WholeScene => {
                p.selected = if let Step::Preview(id) = step {
                    Some(id)
                } else {
                    None
                };
                p.region = if p.selected == Some(2) { CAMERA } else { FULL };
                p.canvas = [1920., 1080.];
                p.preview = Some(target_name(p.selected).into());
            }
            Step::Add { source, .. } => {
                self.applied = source;
                *p = Default::default();
            }
            Step::Stop => *p = Default::default(),
        }
    }

    pub(super) fn target(&self) -> &'static str {
        target_name(self.applied)
    }
    pub(super) fn card(&self, state: &Ui, pal: &Pal) -> El {
        card(state, pal, None, &self.draft)
    }
}

fn target_name(id: Option<i64>) -> &'static str {
    match id {
        Some(1) => "Desktop",
        Some(2) => "Webcam",
        _ => "Whole scene",
    }
}

pub(super) fn card(state: &Ui, pal: &Pal, live: Option<&str>, p: &PlacementView) -> El {
    let dispatch = |step: Step| {
        let id = live.map(str::to_owned);
        move |s: &mut Ui| {
            if !matches!(step, Step::Preview(_) | Step::WholeScene) {
                s.inputs.remove(SEARCH);
            }
            if let Some(id) = &id {
                s.dispatch(
                    format!("placement:{id}:{step:?}"),
                    Command::Placement {
                        instance_id: id.clone(),
                        action: step.clone(),
                    },
                );
            } else {
                s.simulation.apply(step.clone());
                if matches!(step, Step::Add { .. } | Step::Stop) {
                    s.details_open = false;
                }
            }
        }
    };
    let action = |label: &str, step: Step, primary: bool| {
        let pending = live.is_some_and(|id| state.is_pending(&format!("placement:{id}:{step:?}")));
        let item = if primary {
            button_state(pal, label, pending)
        } else {
            neutral_button_state(pal, label, pending)
        };
        item.on_press(dispatch(step))
    };
    let mut out = titled_card(
        pal,
        if live.is_some() {
            "Overlay placement"
        } else {
            "Simulated OBS"
        },
        None,
    );
    if !p.status.is_empty() {
        out = out.child(prose(pal, &p.status));
    }
    if p.following {
        return out
            .child(prose(
                pal,
                "Stop following leaves the Browser Source in OBS.",
            ))
            .child(row().child(action("Stop following", Step::Stop, false)));
    }
    if p.scenes.is_empty() {
        return out
            .child(
                row()
                    .child(action("Choose scene", Step::Scenes, false).test_id("placement-choose")),
            )
            .child(prose(
                pal,
                if live.is_some() {
                    "For manual setup, copy the overlay URL into an OBS Browser Source."
                } else {
                    "Try placement here without changing OBS."
                },
            ));
    }
    let scenes = p.scene.is_empty();
    let mut header = row().w_full().items_center().gap(8.).flex_wrap();
    if !scenes {
        header = header
            .child(
                text(&p.scene)
                    .font(UI_MED)
                    .color(pal.text)
                    .min_w(0.)
                    .truncate()
                    .shrink(),
            )
            .child(action("Change scene", Step::Scenes, false));
    }
    out = out.child(header.child(el().grow(1.)).child(action(
        "Cancel placement",
        Step::Stop,
        false,
    )));
    let choice = |label: &str, step: Step, selected: bool| {
        row()
            .key(format!("{step:?}"))
            .w_full()
            .min_w(0.)
            .h(34.)
            .px(10.)
            .items_center()
            .radius(5.)
            .fill(if selected { pal.layer2 } else { pal.layer1 })
            .hover(pal.hover)
            .clickable(pal, label)
            .checked(selected)
            .child(
                text(label)
                    .font(UI_MED)
                    .color(if selected { pal.accent } else { pal.text })
                    .truncate()
                    .min_w(0.)
                    .shrink(),
            )
            .child(el().grow(1.))
            .child(
                text(if scenes {
                    "›"
                } else if selected {
                    "✓"
                } else {
                    ""
                })
                .font(UI_SMALL)
                .color(pal.accent),
            )
            .on_press(dispatch(step))
    };
    if live.is_none() && p.preview.is_some() {
        out = out.child(row().child(action(
            "Apply to preview",
            Step::Add {
                scene: p.scene.clone(),
                source: p.selected,
                region: p.region,
            },
            true,
        )));
    }
    if !scenes {
        out = out.child(choice(
            "Whole scene",
            Step::WholeScene,
            p.preview.is_some() && p.selected.is_none(),
        ));
    }
    let n = if scenes {
        p.scenes.len()
    } else {
        p.sources.len()
    };
    let query = if n > 5 {
        out = out.child(
            field(
                pal,
                state.input(SEARCH),
                if scenes {
                    "Search scenes"
                } else {
                    "Search sources"
                },
            )
            .key(SEARCH)
            .on_edit(|s: &mut Ui| s.input_mut(SEARCH)),
        );
        state.input_text(SEARCH).trim().to_lowercase()
    } else {
        String::new()
    };
    if n > 0 {
        out = out.child(section(pal, if scenes { "Scenes" } else { "Sources" }));
        let mut list = col()
            .key(format!("choices:{scenes}:{query}"))
            .w_full()
            .min_w(0.)
            .scroll(rune::ScrollSpec::default());
        let mut count = 0;
        for i in 0..n {
            let (label, step, selected) = if scenes {
                let name = &p.scenes[i];
                (name.clone(), Step::Scene(name.clone()), false)
            } else {
                let (id, name) = &p.sources[i];
                let duplicate = name == "Whole scene"
                    || p.sources
                        .iter()
                        .any(|(other, label)| other != id && label == name);
                (
                    if duplicate {
                        format!("{name} (#{id})")
                    } else {
                        name.clone()
                    },
                    Step::Preview(*id),
                    p.selected == Some(*id),
                )
            };
            if label.to_lowercase().contains(&query) {
                list = list.child(choice(&label, step, selected));
                count += 1;
            }
        }
        out = out.child(if count == 0 {
            prose(pal, "No matches")
        } else {
            list.h(34. * count.min(5) as f32)
        });
    }
    if let Some(preview) = &p.preview
        && live.is_some()
    {
        out = out.child(prose(pal, preview));
        {
            let [w, h] = p.canvas;
            let [x, y, width, height] = p.region;
            if w > 0. && h > 0. {
                let scale = (200. / w).min(112. / h);
                let mut canvas = el()
                    .size(w * scale, h * scale)
                    .fill(pal.bg_base)
                    .border(1., pal.border_base);
                let left = x.max(0.);
                let top = y.max(0.);
                let right = (x + width).min(w);
                let bottom = (y + height).min(h);
                if right > left && bottom > top {
                    canvas = canvas.child(
                        el().absolute(left * scale, top * scale)
                            .size((right - left) * scale, (bottom - top) * scale)
                            .fill(pal.accent),
                    );
                }
                out = out.child(canvas);
            }
            out=out.child(prose(pal,if p.selected.is_none(){"Covers the full scene above all sources. Viewers may see it immediately."}else{"Follows this source’s position, size and visibility. Viewers may see it immediately."}));
        }
        out = out.child(row().child(action(
            "Add to OBS",
            Step::Add {
                scene: p.scene.clone(),
                source: p.selected,
                region: p.region,
            },
            true,
        )));
    }
    out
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
    if state.details_open || !embedded {
        let bounds = if state.details_open && sim.draft.preview.is_some() {
            sim.draft.region
        } else {
            target
        };
        scene = scene.child(layer(bounds).border(2., pal.accent));
    }
    let mut out = col().min_w(0.).w_full().gap(8.).child(scene).child(
        row()
            .w_full()
            .items_center()
            .gap(8.)
            .flex_wrap()
            .child(
                text(format!("Main Scene · {}", sim.target()))
                    .font(UI_SMALL)
                    .color(pal.text_muted),
            )
            .child(el().grow(1.))
            .child(
                neutral_button_state(pal, "Open private preview", false).on_press(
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
            )
            .child(
                neutral_button_state(
                    pal,
                    if state.details_open {
                        "Hide OBS setup"
                    } else {
                        "OBS setup"
                    },
                    false,
                )
                .on_press(|s: &mut Ui| s.details_open = !s.details_open),
            ),
    );
    if state.details_open {
        out = out.child(sim.card(state, pal));
    }
    if !embedded {
        out = out.child(prose(
            pal,
            "Inline playback unavailable. Use Open private preview to see throws and other effects.",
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
