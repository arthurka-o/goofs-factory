use super::{Screen, activity, live, rehearsal, setup, studio};
use crate::instances::rehearsal::{Action, View};
use crate::rune_ui::{
    Command, Layout, Ui, Workspace,
    i18n::{message, tr},
    model::{GoofRow, InstanceRow},
    placement,
    surface::{self, Glyph, body, glyph, rule, small, txt},
    theme::Pal,
    widgets::Clickable,
};
use rune::{Align, El, Side, col, el, row};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Sheet {
    Options,
    Defaults,
    Permissions,
    Obs,
    Manual,
    Viewer,
    Simulate,
    Situations,
    Expand,
    Details,
    PracticeDetails,
}

fn dismiss(s: &mut Ui) {
    s.studio_sheet = None;
    s.cancel_goof_rename();
}

fn entry(p: &Pal, icon: Glyph, label: &str) -> El {
    row()
        .w_full()
        .min_w(0.)
        .min_h(36.)
        .px(10.)
        .py(7.)
        .items_center()
        .gap(10.)
        .radius(6.)
        .hover(p.hover)
        .press(p.pressed)
        .clickable(p, label)
        .child(glyph(icon, 16., p.icon_base))
        .child(
            txt(label, 13.5, 510., 17.5, -0.16, p.text)
                .min_w(0.)
                .shrink()
                .wrap(),
        )
}

fn viewer_instructions(s: &Ui, p: &Pal, g: &GoofRow) -> Option<El> {
    let selected = s.focused_instance(&g.id);
    let defaults = s.workspace == Workspace::Live && selected.is_none_or(|i| i.status != "running");
    // A run opened directly from the title bar can stop before its saved defaults have loaded.
    let action = if defaults
        && g.saved_triggers
            .as_deref()
            .and_then(serde_json::Value::as_object)
            .is_some_and(|fields| !fields.is_empty())
        && s.snapshot
            .setup
            .as_ref()
            .is_none_or(|setup| setup.goof != g.id || setup.tree != g.tree_sha256)
    {
        let id = g.id.clone();
        entry(p, Glyph::List, tr("Load default instructions"))
            .disabled(s.is_pending("load-setup"))
            .on_press(move |s: &mut Ui| {
                s.dispatch("load-setup", Command::LoadSetup(id.clone()));
            })
    } else {
        let line = setup::instructions(s, g)?;
        let label = if defaults {
            tr("Copy default instructions")
        } else {
            tr("Copy viewer instructions")
        };
        entry(p, Glyph::Copy, label)
            .description(line.clone())
            .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                tx.copy(line.clone());
                dismiss(s)
            })
    };
    let hint = if defaults && selected.is_some() {
        tr(
            "These defaults apply to Start fresh. Instructions for the saved run are unavailable until you resume.",
        )
    } else if s.workspace == Workspace::Live
        && !defaults
        && live::Requirements::new(g, selected)
            .twitch_check(s)
            .warning
            .is_some()
    {
        tr("Configured triggers only. Check Twitch access before sharing.")
    } else {
        return Some(action);
    };
    Some(
        col()
            .w_full()
            .min_w(0.)
            .child(action)
            .child(small(hint, p.text_muted).px(10.).pb(6.).wrap()),
    )
}

fn options(
    s: &Ui,
    p: &Pal,
    l: Layout,
    g: &GoofRow,
    r: Option<&View>,
    i: Option<&InstanceRow>,
) -> El {
    let title = match s.workspace {
        Workspace::Configure => tr("Setup options"),
        Workspace::Live => tr("Live options"),
        Workspace::Rehearse => tr("Rehearsal options"),
    };
    let link = |icon, label: &str, sheet| {
        entry(p, icon, label).on_press(move |s: &mut Ui| s.studio_sheet = Some(sheet))
    };
    let mut list = col()
        .key("studio-options-list")
        .role("dialog")
        .label(title)
        .w((l.width - 25.).min(280.))
        .max_h((l.page_height() - 30.).max(60.))
        .padding(6.)
        .gap(2.)
        .radius(10.)
        .border(1., p.border_base)
        .fill(p.layer2)
        .anchored_fit("studio-options", Side::Bottom, Align::End, 5.)
        .modal(true, dismiss)
        .focus_return("studio-options")
        .focus_group()
        .no_focus_follows()
        .scroll(Default::default());
    if s.workspace == Workspace::Configure {
        let can_reset = s.snapshot.setup.as_ref().is_some_and(|setup| {
            setup.goof == g.id && setup.tree == g.tree_sha256 && !setup.fields.is_empty()
        });
        list = list.child(
            link(Glyph::Rotate, tr("Reset to defaults"), Sheet::Defaults).disabled(!can_reset),
        );
    }
    if s.workspace == Workspace::Rehearse
        && let Some(r) = r
    {
        let id = r.id.clone();
        list = list.child(entry(p, Glyph::Rotate, tr("Reset rehearsal")).on_press(
            move |s: &mut Ui| {
                dismiss(s);
                s.open_confirm(
                    tr("Reset rehearsal?"),
                    tr("Clear private progress and simulated chat. Your settings stay saved."),
                    tr("Reset rehearsal"),
                    format!("practice-reset:{id}"),
                    Command::Rehearse(id.clone(), Action::Reset),
                );
            },
        ));
        let id = r.id.clone();
        list = list.child(
            entry(p, Glyph::Clock, tr("Advance 1s")).on_press(move |s: &mut Ui| {
                dismiss(s);
                s.send(Command::Rehearse(id.clone(), Action::Advance));
            }),
        );
        if r.visual {
            let id = r.id.clone();
            list = list.child(
                entry(p, Glyph::External, tr("Open private preview")).on_press(
                    move |s: &mut Ui| {
                        dismiss(s);
                        placement::open_browser(s, &id)
                    },
                ),
            );
        }
        list = list.child(link(
            Glyph::List,
            tr("Rehearsal details"),
            Sheet::PracticeDetails,
        ));
    }
    if s.workspace == Workspace::Live
        && let Some(i) = i.filter(|i| i.status == "running")
    {
        list = list.child(link(Glyph::Shield, tr("Permissions"), Sheet::Permissions));
        if live::Requirements::new(g, Some(i)).uses_overlay() {
            let id = i.id.clone();
            list = list
                .child(
                    entry(p, Glyph::External, tr("Open overlay in browser")).on_press(
                        move |s: &mut Ui| {
                            dismiss(s);
                            s.dispatch(
                                format!("overlay:{id}"),
                                Command::OpenOverlay {
                                    instance_id: id.clone(),
                                },
                            );
                        },
                    ),
                )
                .child(link(
                    Glyph::Monitor,
                    tr("Set up OBS manually"),
                    Sheet::Manual,
                ));
        }
    }
    if let Some(target) = s.snapshot.rating.as_ref().filter(|t| t.goof == g.id) {
        let label = tr(if target.verdict().is_some() {
            "Change rating"
        } else {
            "Rate goof"
        });
        list = list
            .child(entry(p, Glyph::Chat, label).on_press(crate::rune_ui::rating::dialog::begin));
    }
    list = list.children(viewer_instructions(s, p, g));
    if i.is_some_and(|i| i.live_only.is_some()) {
        return list;
    }
    list = list.child(rule(p));
    if !g.read_only {
        let id = g.id.clone();
        list = list.child(
            entry(p, Glyph::Edit, tr("Rename goof")).on_press(move |s: &mut Ui| {
                dismiss(s);
                s.begin_goof_rename(&id)
            }),
        );
    }
    let id = g.id.clone();
    list = list.child(entry(p, Glyph::Work, tr("Ask for a change")).on_press(
        move |s: &mut Ui, tx: &mut rune::Tx| {
            tx.instant();
            s.workbench_selected = Some(format!("changes:{id}"));
            s.goto(Screen::Workbench);
        },
    ));
    if s.workspace == Workspace::Rehearse
        && let Some(r) = r
    {
        let id = r.id.clone();
        list = list.child(entry(p, Glyph::Stop, tr("End rehearsal")).on_press(
            move |s: &mut Ui| {
                dismiss(s);
                s.send(Command::Rehearse(id.clone(), Action::End));
            },
        ));
    }
    list
}

fn practice(p: &Pal, r: &View) -> El {
    let feedback = message(
        "{} messages · {:.1}s · {}  {}",
        &[
            &r.messages,
            &format!("{:.1}", r.clock as f64 / 1000.),
            &tr(&r.feedback),
            &tr(&r.changes),
        ],
    );
    body(feedback, p.text_muted).min_w(0.).wrap()
}

fn manual(p: &Pal, i: &InstanceRow) -> El {
    let url = i.overlay_url.clone();
    let id = i.id.clone();
    let mut out = col().w_full().min_w(0.).gap(12.);
    if matches!(
        i.placement.state,
        crate::desktop::placement::PlacementState::Unverified(_)
    ) {
        let instance = id.clone();
        out = out
            .child(
                body(
                    tr("Keep the existing source if this goof is already in your scene. Otherwise, choose automatic or manual setup."),
                    p.text,
                )
                .wrap(),
            )
            .child(row().child(
                surface::secondary(p, tr("Place overlay"), Some(Glyph::Monitor)).on_press(
                    move |s: &mut Ui| {
                        dismiss(s);
                        placement::open(s, instance.clone());
                    },
                ),
            ))
            .child(rule(p));
    }
    out.child(body(tr("In OBS, add a Browser Source. Paste the overlay URL, then set the source to 1920 × 1080."),p.text).wrap())
        .child(small(tr("Keep the overlay URL private."),p.text_muted).wrap())
        .child(surface::secondary(p, tr("Copy URL"), Some(Glyph::Copy))
            .disabled(url.is_empty())
            .on_press(move |s: &mut Ui, tx: &mut rune::Tx| {
                placement::copy_url(s, tx, &id, &url);
                dismiss(s);
            }))
}

fn defaults(p: &Pal) -> El {
    col().w_full().min_w(0.).gap(20.)
        .child(body(tr("Replace this draft with the defaults? Your saved settings stay in place until you save."),p.text).wrap())
        .child(row().w_full().gap(10.).items_center().flex_wrap().child(el().grow(1.))
            .child(surface::secondary(p,tr("Cancel"),None).on_press(dismiss))
            .child(surface::primary(p,tr("Reset to defaults"),true).on_press(|s:&mut Ui|{dismiss(s);setup::reset(s)})))
}

pub(super) fn overlay(root: El, s: &Ui, p: &Pal, l: Layout) -> El {
    let Some(g) = studio::focused_goof(s) else {
        return root;
    };
    let r = s.snapshot.rehearsal.as_ref().filter(|r| r.goof_id == g.id);
    let i = s.focused_instance(&g.id).filter(|i| i.status == "running");
    let (title, content) = match s.studio_sheet {
        None if !g.read_only && s.renaming_goof.as_ref() == Some(&g.id) => {
            (tr("Rename goof"), studio::rename_card(s, p, g))
        }
        None => return root,
        Some(Sheet::Options) => return root.child(options(s, p, l, g, r, i)),
        Some(Sheet::Defaults) => (tr("Reset to defaults?"), defaults(p)),
        Some(Sheet::Obs) => {
            let content = if s.is_pending("obs-probe") {
                body(tr("Connecting to OBS…"), p.text_muted)
            } else {
                col()
                    .w_full()
                    .gap(12.)
                    .child(super::obs::setup(s, p))
                    .child(surface::link(p, tr("Open OBS settings")).on_press(
                        |s: &mut Ui, tx: &mut rune::Tx| {
                            dismiss(s);
                            s.goto_settings(crate::rune_ui::SettingsPage::Obs, tx);
                        },
                    ))
            };
            (tr("Connect OBS"), content)
        }
        Some(Sheet::Permissions) => (tr("Goof permissions"), live::permissions(s, p, g, i)),
        Some(Sheet::Details) if let Some(i) = i => {
            (tr("Event details"), activity::details(s, p, i))
        }
        Some(Sheet::Manual) if let Some(i) = i => (tr("Overlay setup"), manual(p, i)),
        Some(Sheet::PracticeDetails) if let Some(r) = r => {
            (tr("Rehearsal details"), practice(p, r))
        }
        Some(Sheet::Viewer) if let Some(r) = r => {
            (tr("Viewer details"), rehearsal::viewer_picker(s, p, r))
        }
        Some(Sheet::Simulate) if let Some(r) = r => {
            (tr("Simulate an event"), rehearsal::simulator(s, p, r))
        }
        Some(Sheet::Situations) if let Some(r) = r => {
            (tr("Try a situation"), rehearsal::situations(s, p, r))
        }
        Some(Sheet::Expand) if let Some(r) = r => {
            let width = (l.width - 24.).min((l.height - 72.) * 16. / 9.).max(1.);
            let dialog = col()
                .key("expanded-preview")
                .absolute(0., 0.)
                .w_full()
                .h_full()
                .items_center()
                .justify_center()
                .fill(p.bg_deep)
                .role("dialog")
                .label(tr("Private preview"))
                .modal(true, dismiss)
                .child(
                    row()
                        .w(width)
                        .items_center()
                        .pb(10.)
                        .child(body(tr("Private preview"), p.text))
                        .child(el().grow(1.))
                        .child(
                            surface::icon_button(p, Glyph::Close, tr("Close"))
                                .autofocus()
                                .on_press(dismiss),
                        ),
                )
                .child(placement::stage(s, p, &r.id, width));
            return root.child(dialog);
        }
        _ => (
            tr("Session ended"),
            body(tr("This session is no longer available."), p.text_muted),
        ),
    };
    let close = if s.studio_sheet == Some(Sheet::Simulate) {
        tr("Cancel event")
    } else {
        tr("Close")
    };
    surface::dialog(root, p, l, title, close, content, dismiss)
}
