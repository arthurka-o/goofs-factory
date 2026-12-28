use std::sync::Arc;

use rune::{Align, El, Side, col, row};

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::model::{GoofRow, InstanceRow};
use crate::rune_ui::surface::{self, Glyph, glyph, txt};
use crate::rune_ui::theme::Pal;
use crate::rune_ui::widgets::{Clickable, field_at_height, key_value};
use crate::rune_ui::{Command, Layout, Ui, Workspace, cards};

pub struct LibraryMenu {
    pub goof_id: String,
    target: Option<Target>,
    details: bool,
}

enum Target {
    Live(Arc<crate::instances::LiveAccess>),
    Saved {
        id: String,
        updated_at: i64,
        retry: bool,
    },
}

impl LibraryMenu {
    pub(super) fn open(s: &mut Ui, id: &str) {
        let Some(goof) = s.snapshot.library_goof(id) else {
            return;
        };
        let target = cards::library_instance(s, goof).map(|i| match &i.access {
            Some(run) => Target::Live(run.clone()),
            None => Target::Saved {
                id: i.id.clone(),
                updated_at: i.updated_at,
                retry: i.retry_on_restart,
            },
        });
        s.library_menu = Some(Self {
            goof_id: id.into(),
            target,
            details: false,
        });
    }

    fn matches(&self, instance: Option<&InstanceRow>) -> bool {
        match (&self.target, instance) {
            (None, None) => true,
            // A restarted runner can reuse its id. Only its original access record is stable for the run.
            (Some(Target::Live(run)), Some(i)) => {
                i.access.as_ref().is_some_and(|a| Arc::ptr_eq(a, run))
            }
            (
                Some(Target::Saved {
                    id,
                    updated_at,
                    retry,
                }),
                Some(i),
            ) => {
                i.access.is_none()
                    && &i.id == id
                    && i.updated_at == *updated_at
                    && i.retry_on_restart == *retry
            }
            _ => false,
        }
    }
}

fn dismiss(s: &mut Ui) {
    s.library_menu = None;
    s.cancel_goof_rename();
}

fn item(p: &Pal, icon: Glyph, label: &str) -> El {
    let danger = matches!(icon, Glyph::Eraser);
    row()
        .w_full()
        .min_w(0.)
        .min_h(36.)
        .gap(10.)
        .items_center()
        .radius(6.)
        .py(7.)
        .px(10.)
        .hover(p.hover)
        .press(p.pressed)
        .clickable(p, label)
        .child(glyph(
            icon,
            16.,
            if danger { p.danger_fg } else { p.text_muted },
        ))
        .child(
            txt(
                label,
                13.5,
                480.,
                18.9,
                -0.16,
                if danger { p.danger_fg } else { p.text },
            )
            .min_w(0.)
            .shrink()
            .wrap(),
        )
}

pub(super) fn overlay(
    root: El,
    state: &Ui,
    p: &Pal,
    layout: Layout,
    goof: &GoofRow,
    menu: &LibraryMenu,
) -> El {
    let id = &goof.id;
    let editable = goof.origin == "workspace" && !goof.read_only;
    if editable && state.renaming_goof.as_ref() == Some(id) {
        return super::dialogs::dialog(
            root,
            p,
            layout,
            tr("Rename goof"),
            tr("Cancel name"),
            rename(state, p, goof),
            dismiss,
        );
    }
    if menu.details {
        return super::dialogs::dialog(
            root,
            p,
            layout,
            &goof.name,
            tr("Close"),
            details(p, goof),
            dismiss,
        );
    }
    let instance = cards::library_instance(state, goof);
    let running = instance.filter(|i| i.status == "running");
    if !menu.matches(instance) {
        return super::dialogs::dialog(
            root,
            p,
            layout,
            &goof.name,
            tr("Close"),
            surface::body(
                tr("The selected instance changed. Reopen it and try again."),
                p.text,
            )
            .wrap(),
            dismiss,
        );
    }
    let divider = || col().w_full().py(5.).px(5.).child(surface::rule(p));
    let command = |icon, label: &str, key: String, cmd: Command| {
        item(p, icon, label)
            .disabled(state.is_pending(&key))
            .on_press(move |s: &mut Ui| {
                dismiss(s);
                s.dispatch(key.clone(), cmd.clone());
            })
    };
    let studio = |icon, label, workspace| {
        let goof = id.clone();
        let run = instance.map(|i| i.id.clone());
        item(p, icon, label).on_press(move |s: &mut Ui| {
            dismiss(s);
            match &run {
                Some(id) => s.open_instance(id, &goof),
                None => s.open_goof(&goof),
            }
            s.select_workspace(workspace);
        })
    };
    let mut list = col()
        .w_full()
        .min_w(0.)
        .min_h(0.)
        .shrink()
        .scroll(rune::ScrollSpec::default())
        .child(
            item(p, Glyph::Info, tr("Details"))
                .key("library-details")
                .autofocus()
                .on_press(|s: &mut Ui| {
                    if let Some(menu) = &mut s.library_menu {
                        menu.details = true;
                    }
                }),
        )
        .child(studio(
            Glyph::Sliders,
            tr("Configure"),
            Workspace::Configure,
        ))
        .child(studio(Glyph::Monitor, tr("Live controls"), Workspace::Live));
    list = if let Some(i) = running {
        list.child(command(
            Glyph::Stop,
            tr("Stop"),
            format!("stop:{}", i.id),
            Command::InstanceStop {
                instance_id: i.id.clone(),
            },
        ))
    } else if let Some(i) = instance.filter(|i| i.retry_on_restart) {
        list.child(command(
            Glyph::Rotate,
            tr("Retry saving Stop"),
            format!("save-stopped:{}", i.id),
            Command::SaveStopped {
                instance_id: i.id.clone(),
                updated_at: i.updated_at,
            },
        ))
    } else {
        let start = match instance {
            Some(i) => Command::StartSaved {
                goof_id: id.clone(),
                instance_id: i.id.clone(),
                replace: None,
            },
            None => Command::InstanceStart {
                goof_id: id.clone(),
            },
        };
        list.child(command(
            Glyph::Play,
            tr("Run"),
            format!("start:{id}"),
            start,
        ))
    };
    if let Some(i) = instance {
        list = list.child(command(
            Glyph::Frame,
            tr("Open overlay in browser"),
            format!("overlay:{}", i.id),
            Command::OpenOverlay {
                instance_id: i.id.clone(),
            },
        ));
    }
    list = list
        .child(divider())
        .child(command(
            Glyph::Copy,
            tr("Make a copy"),
            format!("fork:{id}"),
            Command::GoofFork {
                goof_id: id.clone(),
            },
        ))
        .child(command(
            Glyph::External,
            tr("Export…"),
            format!("export:{id}"),
            Command::GoofExport {
                goof_id: id.clone(),
            },
        ));
    if editable {
        let rename = id.clone();
        let delete = id.clone();
        let title = message("Delete {name}?", &[&goof.name]);
        let key = format!("delete:{id}");
        list = list
            .child(item(p, Glyph::Edit, tr("Rename")).on_press(move |s: &mut Ui| s.begin_goof_rename(&rename)))
            .child(divider())
            .child(
                item(p, Glyph::Eraser, tr("Delete"))
                    .disabled(state.is_pending(&key))
                    .on_press(move |s: &mut Ui| {
                        dismiss(s);
                        s.open_confirm(
                            title.clone(),
                            tr("The workspace goof and its files are removed. Exported packages are not affected."),
                            tr("Confirm delete"),
                            key.clone(),
                            Command::GoofDelete { goof_id: delete.clone() },
                        );
                    }),
            );
    }
    root.child(
        col()
            .key("library-actions")
            .role("dialog")
            .label(message("Manage {name}", &[&goof.name]))
            .anchored_fit(format!("library-manage-{id}"), Side::Bottom, Align::End, 5.)
            .w((layout.width - 24.).min(242.))
            .min_h(0.)
            .padding(5.)
            .radius(10.)
            .fill(p.layer3)
            .border(1., p.border_base)
            .modal(true, dismiss)
            .child(list),
    )
}

fn rename(state: &Ui, p: &Pal, goof: &GoofRow) -> El {
    let id = goof.id.clone();
    let enabled = !state.input("studio.name").text.trim().is_empty()
        && !state.is_pending(&format!("rename:{id}"));
    col()
        .w_full()
        .min_w(0.)
        .gap(16.)
        .child(
            field_at_height(p, state.input("studio.name"), tr("Goof name"), 36.)
                .key("studio.name")
                .autofocus()
                .on_edit(|s: &mut Ui| s.input_mut("studio.name")),
        )
        .child(
            surface::primary(p, tr("Save name"), enabled)
                .self_end()
                .on_press(move |s: &mut Ui| {
                    s.save_goof_rename(&id);
                    if s.renaming_goof.is_none() {
                        dismiss(s)
                    }
                }),
        )
}

fn details(p: &Pal, goof: &GoofRow) -> El {
    let origin = if goof.origin == "curated" {
        tr("Bundled")
    } else if goof.lineage.is_some() {
        tr("Forked")
    } else {
        tr("Created")
    };
    let mut out = col()
        .w_full()
        .min_w(0.)
        .gap(10.)
        .child(
            surface::body(goof.display_description(), p.text)
                .w_full()
                .wrap(),
        )
        .child(key_value(p, origin, &goof.id))
        .child(key_value(p, tr("Version"), &goof.version));
    for error in [&goof.generated_error, &goof.consent_error]
        .into_iter()
        .flatten()
    {
        out = out.child(surface::small(tr(error), p.danger_fg).w_full().wrap());
    }
    for (heading, values) in [
        (tr("INTEGRATIONS"), &goof.integrations),
        (tr("PERMISSIONS"), &goof.permissions),
    ] {
        if !values.is_empty() {
            out = out
                .child(surface::rule(p))
                .child(surface::small(heading, p.text_muted))
                .child(surface::body(values.join("\n"), p.text).w_full().wrap());
        }
    }
    out
}
