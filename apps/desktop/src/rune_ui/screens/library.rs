//! Installed goofs and server packages share search, but only installed rows can open Studio.

mod dialogs;
mod menu;
pub use menu::LibraryMenu;

use rune::{El, HasPopup, col, el, row};

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::model::{CuratedRow, GoofRow};
use crate::rune_ui::surface::{self, Glyph, glyph, txt};
use crate::rune_ui::theme::Pal;
use crate::rune_ui::widgets::field_at_height;
use crate::rune_ui::{Command, Layout, Screen, Ui, cards};

fn header(state: &Ui, p: &Pal, layout: Layout) -> El {
    let label = if state.snapshot.pending_import.is_some() {
        tr("Review import")
    } else {
        tr("Import")
    };
    let actions = row()
        .gap(if layout.width <= 650. { 8. } else { 13. })
        .child(
            surface::tool(p, Glyph::Pic, tr("Media"))
                .key("library-media")
                .has_popup(HasPopup::Dialog)
                .on_press(|s: &mut Ui| {
                    s.media_open = true;
                    s.editing_media = None;
                    s.snapshot.media = None;
                    s.dispatch(
                        "media-list",
                        Command::Media(crate::instances::media::manage::Change::List),
                    );
                }),
        )
        .child(
            surface::secondary(p, label, Some(Glyph::Import))
                .key("library-import")
                .has_popup(HasPopup::Dialog)
                .on_press(|s: &mut Ui| {
                    s.library_import_open = true;
                    s.import_error = None;
                }),
        );
    surface::header(p, layout, tr("Library"), actions)
}

fn search(state: &Ui, p: &Pal, width: f32) -> El {
    let field = field_at_height(p, state.input("library.search"), tr("Search goofs"), 35.)
        .key("library.search")
        .min_w(0.)
        .pl(34.)
        .radius(7.)
        .on_edit(|s: &mut Ui| s.input_mut("library.search"));
    col()
        .w(if width < 430. {
            width
        } else {
            (width * 0.48).min(270.)
        })
        .min_w(0.)
        .child(field)
        .child(glyph(Glyph::Search, 16., p.text_faint).absolute(11., 9.5))
}

fn matches(state: &Ui, goof: &GoofRow, query: &str) -> bool {
    let contains = |text: &str| text.to_lowercase().contains(query);
    if query.is_empty()
        || contains(&goof.name)
        || contains(&goof.id)
        || contains(cards::description(goof))
    {
        return true;
    }
    cards::matches_trigger(state, goof, query)
}

fn installed(state: &Ui, p: &Pal, layout: Layout, index: usize, goof: &GoofRow) -> El {
    let narrow = layout.width <= 650.;
    let id = goof.id.clone();
    let manage = surface::icon_button(p, Glyph::More, &message("Manage {name}", &[&goof.name]))
        .key(format!("library-manage-{id}"))
        .has_popup(HasPopup::Dialog)
        .expanded(state.library_menu.as_ref().is_some_and(|m| m.goof_id == id))
        .on_press(move |s: &mut Ui| LibraryMenu::open(s, &id));
    let line = row()
        .w_full()
        .min_w(0.)
        .gap(if layout.width <= 820. { 14. } else { 21. })
        .py(if narrow { 17. } else { 24. })
        .child(cards::goof_row(
            state,
            p,
            goof,
            "library",
            index,
            layout.width,
        ))
        .child(manage);
    if narrow {
        line.items_start()
    } else {
        line.items_center()
    }
}

fn package(state: &Ui, p: &Pal, layout: Layout, index: usize, item: &CuratedRow) -> El {
    let narrow = layout.width <= 650.;
    let id = item.id.clone();
    let pending = format!("library-install:{id}");
    let channel = if item.channel.is_empty() || item.channel == "curated" {
        tr("Curated")
    } else {
        &item.channel
    };
    let description = message(
        "{channel} · v{} · {} KiB",
        &[&channel, &item.version, &item.bytes.div_ceil(1024)],
    );
    let body = cards::copy(p, &cards::pretty_id(&id), &description, narrow);
    let button = surface::secondary(p, tr("Install"), Some(Glyph::Import))
        .key(format!("library-install-{id}"))
        .has_popup(HasPopup::Dialog)
        .description(tr("Review the package before installing it"))
        .disabled(state.is_pending(&pending) || state.snapshot.pending_import.is_some())
        .on_press(move |s: &mut Ui| {
            if s.dispatch(pending.clone(), Command::LibraryInstall { id: id.clone() }) {
                s.library_import_open = true;
                s.import_error = None;
            }
        });
    let line = row()
        .key(format!("goof-card-library-curated-{index}-{}", item.id))
        .w_full()
        .min_w(0.)
        .gap(if narrow { 14. } else { 21. })
        .py(if narrow { 17. } else { 24. })
        .child(cards::emblem(p, None, if narrow { 45. } else { 53. }));
    if narrow {
        line.items_start().child(body.child(button.self_start()))
    } else {
        line.items_center().child(body).child(button)
    }
}

fn toolbar(p: &Pal, layout: Layout, title: &str, find: Option<El>) -> El {
    let size = if layout.width <= 650. { 15. } else { 17. };
    let title = txt(title, size, 590., size * 1.4, -size * 0.024, p.text)
        .min_w(0.)
        .wrap()
        .role("heading")
        .level(2);
    col()
        .w_full()
        .min_w(0.)
        .child(
            row()
                .w_full()
                .min_w(0.)
                .items_center()
                .gap(if layout.width <= 650. { 14. } else { 22. })
                .pb(17.)
                .flex_wrap()
                .child(title)
                .child(el().grow(1.))
                .children(find),
        )
        .child(el().w_full().h(1.).fill(p.border_base).a11y_hidden())
}

pub fn view(state: &Ui, p: &Pal, layout: Layout) -> El {
    let width = layout.surface_width().min(950.);
    let margin = if layout.width <= 650. {
        26.
    } else if layout.height <= 750. {
        35.
    } else {
        (layout.height * 0.066).clamp(38., 86.)
    };
    let mut list = col().w(width).min_w(0.).py(margin).gap(34.);
    let query = state.input("library.search").text.trim().to_lowercase();
    let mut find = Some(search(state, p, width));
    let (yours, mut examples): (Vec<_>, Vec<_>) = state
        .snapshot
        .goofs
        .iter()
        .enumerate()
        .filter(|(_, g)| matches(state, g, &query))
        .partition(|(_, g)| g.origin == "workspace");
    examples.sort_by_key(|(_, g)| g.id != "tomato-throw");
    let curated = state
        .snapshot
        .curated
        .iter()
        .enumerate()
        .filter(|(_, item)| {
            query.is_empty()
                || item.id.to_lowercase().contains(&query)
                || cards::pretty_id(&item.id).to_lowercase().contains(&query)
                || item.channel.to_lowercase().contains(&query)
        })
        .collect::<Vec<_>>();
    // Keep the search field mounted in the same position while entire groups appear and disappear.
    let mut groups = Vec::new();
    for (key, title, entries) in [
        ("library-your-goofs", tr("Your goofs"), yours),
        ("library-examples", tr("Bundled examples"), examples),
    ] {
        if entries.is_empty() {
            continue;
        }
        let mut section = col().key(key).w_full().min_w(0.);
        for (index, goof) in entries {
            section = section
                .child(installed(state, p, layout, index, goof))
                .child(surface::rule(p));
        }
        groups.push((title, section));
    }
    if !curated.is_empty() {
        let mut section = col().key("library-curated").w_full().min_w(0.);
        for (index, item) in curated {
            section = section
                .child(package(state, p, layout, index, item))
                .child(surface::rule(p));
        }
        groups.push((tr("Curated library"), section));
    }
    if groups.is_empty() {
        let (heading, action) = if query.is_empty() {
            (
                tr("No goofs yet"),
                surface::link(p, tr("Go to Home")).on_press(|s: &mut Ui| s.goto(Screen::Dashboard)),
            )
        } else {
            (
                tr("No matching goofs"),
                surface::link(p, tr("Clear search")).on_press(|s: &mut Ui| {
                    *s.input_mut("library.search") = rune::TextEdit::default()
                }),
            )
        };
        groups.push((heading, col().w_full().pt(50.).items_center().child(action)));
    }
    for (title, rows) in groups {
        list = list.child(
            col()
                .w_full()
                .min_w(0.)
                .child(toolbar(p, layout, title, find.take()))
                .child(rows),
        );
    }
    surface::page(layout).child(
        col()
            .key("library-scroll")
            .w_full()
            .h_full()
            .min_w(0.)
            .min_h(0.)
            .items_center()
            .scroll(rune::ScrollSpec::default())
            .child(header(state, p, layout))
            .child(list),
    )
}

pub fn overlay(root: El, state: &Ui, p: &Pal, layout: Layout) -> El {
    if state.media_open || state.library_import_open {
        return dialogs::overlay(root, state, p, layout);
    }
    if let Some(menu) = &state.library_menu
        && let Some(goof) = state.snapshot.library_goof(&menu.goof_id)
    {
        return menu::overlay(root, state, p, layout, goof, menu);
    }
    root
}
