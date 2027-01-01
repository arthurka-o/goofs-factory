use super::{SettingsPage, Ui};
use crate::rune_ui::i18n::tr;
use crate::rune_ui::surface::{self, Glyph, glyph};
use crate::rune_ui::theme::{Pal, UI, UI_MED, UI_SMALL};
use crate::rune_ui::widgets::{Clickable, field_at_height, text};
use rune::{El, Key, ScrollSpec, Tx, col, row};

const SEARCH: &str = "settings.search";

#[derive(Clone)]
struct Hit {
    page: SettingsPage,
    label: String,
    target: Option<String>,
}

impl Hit {
    fn open(&self, s: &mut Ui, tx: &mut Tx) {
        if let Some(key) = &self.target {
            s.inputs.remove(SEARCH);
            s.settings_menu = false;
            tx.scroll_key_to(key, 27.);
            tx.focus(key, true);
        } else {
            s.goto_settings(self.page, tx);
        }
    }
}

pub(super) struct Search<'a> {
    page: SettingsPage,
    query: String,
    hits: Vec<Hit>,
    pal: &'a Pal,
}

impl<'a> Search<'a> {
    pub fn new(s: &Ui, pal: &'a Pal) -> Self {
        Self {
            page: SettingsPage::General,
            query: s.input(SEARCH).text.trim().to_lowercase(),
            hits: vec![],
            pal,
        }
    }

    fn record(&mut self, label: &str, keywords: &str, target: Option<String>) {
        if self.query.is_empty() {
            return;
        }
        let title = tr(label);
        let haystack =
            format!("{} {title} {label} {keywords}", self.page.section_label()).to_lowercase();
        if self
            .query
            .split_whitespace()
            .all(|word| haystack.contains(word))
        {
            self.hits.push(Hit {
                page: self.page,
                label: title.into(),
                target,
            });
        }
    }

    // Index rendered controls by label, never by profile or field values.
    pub fn target(&mut self, label: &str, keywords: &str) -> String {
        let key = format!("setting-{:?}-{label}", self.page);
        self.record(label, keywords, Some(key.clone()));
        key
    }

    pub fn section(&mut self, page: SettingsPage) {
        self.page = page;
        let aliases = match page {
            SettingsPage::Twitch if SettingsPage::Models.destination() == page => {
                "account AI service аккаунт токены ИИ"
            }
            SettingsPage::Twitch => "channel",
            SettingsPage::Obs => "websocket studio streaming recording scenes",
            SettingsPage::Tts => "text to speech voice озвучка голос",
            SettingsPage::Service => "overlay browser source port url",
            SettingsPage::Workspace => "profile server version",
            _ => "",
        };
        self.record(page.section_label(), aliases, None);
    }

    pub fn navigation(mut self, state: &Ui, narrow: bool, height: f32) -> El {
        let p = self.pal;
        let searching = !self.query.is_empty();
        self.hits
            .sort_by_key(|h| !h.label.to_lowercase().starts_with(&self.query));
        let first = self.hits.first().cloned();
        let field = search_field(state, p, first);
        let mut top = row().w_full().min_w(0.).gap(8.).items_center().child(field);
        if narrow && !searching {
            top = top.child(
                surface::secondary(p, state.settings_page.section_label(), Some(Glyph::Down))
                    .expanded(state.settings_menu)
                    .max_w(165.)
                    .on_press(|s: &mut Ui, tx: &mut Tx| {
                        s.settings_menu = !s.settings_menu;
                        if s.settings_menu {
                            tx.scroll_into_view(s.settings_page.nav_key());
                        }
                    }),
            );
        }
        let nav = col().gap(10.).min_w(0.).min_h(0.).child(top);
        if narrow && !searching && !state.settings_menu {
            return nav.w_full();
        }
        let list = if searching {
            results(p, self.hits)
        } else {
            sections(state, p)
        };
        if !narrow {
            nav.h_full().child(list.grow(1.).shrink())
        } else {
            nav.w_full().child(list.max_h((height * 0.32).min(228.)))
        }
    }
}

fn list(key: &str) -> El {
    col()
        .key(key)
        .w_full()
        .gap(2.)
        .min_h(0.)
        .focus_group()
        .focus_group_axis(rune::FocusGroupAxis::Vertical)
        .scroll(ScrollSpec::default())
}

fn results(p: &Pal, hits: Vec<Hit>) -> El {
    let mut list = list("settings-results");
    if hits.is_empty() {
        list = list.child(
            surface::small(tr("No matching settings"), p.text_muted)
                .w_full()
                .wrap(),
        );
    }
    for hit in hits {
        let name = if hit.target.is_some() {
            format!("{}: {}", hit.page.section_label(), hit.label)
        } else {
            hit.label.clone()
        };
        let mut item = col()
            .w_full()
            .min_w(0.)
            .px(10.)
            .py(7.)
            .gap(2.)
            .radius(6.)
            .hover(p.hover)
            .press(p.pressed)
            .key(format!(
                "result-{}",
                hit.target.clone().unwrap_or_else(|| hit.page.anchor())
            ))
            .clickable(p, name)
            .focus_ring(2., -2., p.border_focus)
            .child(
                text(hit.label.clone())
                    .font(UI_MED)
                    .color(p.text)
                    .w_full()
                    .wrap(),
            );
        if hit.target.is_some() {
            item = item.child(
                text(hit.page.section_label())
                    .font(UI_SMALL)
                    .color(p.text_muted),
            );
        }
        list = list.child(item.on_press(move |s: &mut Ui, tx: &mut Tx| hit.open(s, tx)));
    }

    list
}

fn sections(state: &Ui, p: &Pal) -> El {
    let mut list = list("settings-sections");
    for page in SettingsPage::ALL {
        if page.destination() != page {
            continue;
        }
        let active = state.settings_page == page;
        let label = page.section_label();
        let mut link = row()
            .w_full()
            .min_h(34.)
            .items_center()
            .px(10.)
            .py(6.)
            .radius(6.)
            .hover(p.hover)
            .press(p.pressed)
            .checked(active)
            .clickable(p, label)
            .focus_ring(2., -2., p.border_focus)
            .child(
                text(label)
                    .font(if active { UI_MED } else { UI })
                    .color(if active { p.text } else { p.text_muted })
                    .min_w(0.)
                    .shrink()
                    .wrap(),
            );
        if active {
            link = link.fill(p.layer2);
        }
        if matches!(page, SettingsPage::Twitch | SettingsPage::Extensions) {
            list = list.child(col().w_full().py(8.).px(10.).child(surface::rule(p)));
        }
        list = list.child(
            link.key(page.nav_key())
                .on_press(move |s: &mut Ui, tx: &mut Tx| s.goto_settings(page, tx)),
        );
    }

    list
}

fn search_field(state: &Ui, p: &Pal, first: Option<Hit>) -> El {
    let input = field_at_height(p, state.input(SEARCH), tr("Search settings"), 35.)
        .key(SEARCH)
        .min_w(0.)
        .pl(34.)
        .pr(32.)
        .radius(7.)
        .on_edit(|s: &mut Ui| s.input_mut(SEARCH))
        .on_input_key(move |s: &mut Ui, event, tx| {
            if s.input(SEARCH).is_composing() || !event.mods.is_empty() {
                return false;
            }
            match event.key {
                Key::Escape => {
                    s.inputs.remove(SEARCH);
                    s.settings_menu = false;
                }
                Key::Down if first.is_some() => tx.focus_next_in("settings-results", true),
                Key::Enter if let Some(hit) = &first => hit.open(s, tx),
                _ => return false,
            }
            true
        });
    let mut field = col()
        .key("settings-search-wrap")
        .min_w(0.)
        .grow(1.)
        .child(input)
        .child(glyph(Glyph::Search, 16., p.text_faint).absolute(11., 9.5));
    if !state.input(SEARCH).text.is_empty() {
        field = field.child(
            surface::icon_button(p, Glyph::Close, tr("Clear search"))
                .on_press(|s: &mut Ui, tx: &mut Tx| {
                    s.inputs.remove(SEARCH);
                    tx.focus(SEARCH, true);
                })
                .pin(None, Some(0.), Some(0.), None),
        );
    }

    field
}
