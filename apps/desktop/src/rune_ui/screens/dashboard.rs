//! The dashboard: the workspace landing page.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, Icon, Key, TextStyle, col, el, row};

use crate::rune_ui::cards::{self, CONTENT_MAX_W, CardData, GRID_GAP, PAGE_PAD_X};
use crate::rune_ui::model::MAX_GOOFS;
use crate::rune_ui::theme::{Pal, ROW_RADIUS, Tone};
use crate::rune_ui::widgets::{Clickable, IconName, icon_color};
use crate::rune_ui::{Layout, Ui};

const HERO_TITLE: TextStyle = TextStyle::new(22.0, 650.0).lh(28.0).tracking(-0.5);

static TURTLE: Icon = Icon::svg("turtle", include_str!("../../../../../assets/turtle.svg"));

/// The dashboard of the workspace.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let inner_w = cards::content_width(layout);
    let columns = cards::columns_for(inner_w);
    let card_w = cards::card_width(inner_w, columns);

    let empty = state.dashboard_prompt.text.trim().is_empty();
    let pending = state.is_pending("creation-start");
    let submit_ink = if empty || pending {
        pal.text_faint
    } else {
        pal.text_contrast
    };
    let submit_bg = if empty || pending {
        pal.layer3
    } else {
        pal.accent
    };
    let submit = col()
        .key("dashboard-build")
        .w(30.0)
        .h(30.0)
        .items_center()
        .py(7.0)
        .radius(15.0)
        .fill(submit_bg)
        .hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, tr("Build it"))
        .child(icon_color(IconName::ArrowUp, 16.0, submit_ink))
        .on_press(|s: &mut Ui| s.build_goof());
    let prompt = col()
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .padding(10.0)
        .radius(10.0)
        .fill(pal.layer1)
        .border(1.0, pal.border_base)
        .child(
            crate::rune_ui::widgets::text_area(&state.dashboard_prompt, 74.0)
                .key("dashboard.prompt")
                .w_full()
                .min_w(0.0)
                .max_h(74.0)
                .px(4.0)
                .py(2.0)
                .radius(ROW_RADIUS)
                .fill(pal.layer1)
                .border(1.0, pal.layer1)
                .color(pal.text)
                .placeholder(
                    tr("What viewers type, what appears on stream, what it sounds like"),
                    pal.text_faint,
                )
                .role("textbox")
                .label(tr("Describe the goof you want"))
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(|s: &mut Ui| &mut s.dashboard_prompt)
                .on_input_key(|s: &mut Ui, event, _tx| {
                    if s.dashboard_prompt.is_composing() {
                        return false;
                    }
                    if event.key == Key::Enter && event.mods.is_empty() {
                        s.build_goof();
                        return true;
                    }
                    false
                }),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .items_center()
                .child(el().grow(1.0))
                .child(submit),
        );
    let greeting = col()
        .min_w(0.0)
        .gap(8.0)
        .child(
            text(tr("Hello! Ask me to create something for you"))
                .font(HERO_TITLE)
                .color(pal.text)
                .min_w(0.0)
                .wrap()
                .role("heading")
                .level(1),
        )
        .child(prompt);
    let hero = if layout.width < 560.0 {
        col()
            .key("dashboard-hero")
            .w_full()
            .min_w(0.0)
            .gap(14.0)
            .child(rune::icon(&TURTLE, 84.0).a11y_hidden())
            .child(greeting.w_full())
    } else {
        row()
            .key("dashboard-hero")
            .w_full()
            .min_w(0.0)
            .gap(20.0)
            .items_center()
            .child(rune::icon(&TURTLE, 104.0).shrink().a11y_hidden())
            .child(greeting.grow(1.0).min_w(0.0))
    };

    let your_cards: Vec<El> = state
        .snapshot
        .goofs
        .iter()
        .filter(|goof| goof.origin == "workspace")
        .take(MAX_GOOFS)
        .enumerate()
        .map(|(index, goof)| {
            let running = state
                .snapshot
                .instances
                .iter()
                .any(|instance| instance.goof_id == goof.id && instance.status == "running");
            let label = if running {
                tr("Running").to_string()
            } else if goof.lineage.is_some() {
                tr("Forked").to_string()
            } else {
                tr("Created").to_string()
            };
            cards::goof_card(
                pal,
                card_w,
                "your",
                index,
                &CardData {
                    id: goof.id.clone(),
                    name: goof.name.clone(),
                    description: cards::snippet(goof.display_description(), 78),
                    version: goof.version.clone(),
                    label,
                    tone: if running { Tone::Success } else { Tone::Muted },
                },
            )
        })
        .collect();

    let mut feed_cards: Vec<El> = Vec::new();
    let mut feed_ids: Vec<String> = Vec::new();
    for (index, goof) in state
        .snapshot
        .recommended
        .iter()
        .take(MAX_GOOFS)
        .enumerate()
    {
        feed_ids.push(goof.id.clone());
        feed_cards.push(cards::goof_card(
            pal,
            card_w,
            "feed",
            index,
            &CardData {
                id: goof.id.clone(),
                name: goof.name.clone(),
                description: cards::snippet(goof.display_description(), 78),
                version: goof.version.clone(),
                label: tr("Curated").to_string(),
                tone: Tone::Muted,
            },
        ));
    }
    for item in &state.snapshot.curated {
        if feed_ids.iter().any(|id| id == &item.id) || feed_cards.len() >= MAX_GOOFS {
            continue;
        }
        let index = feed_cards.len();
        let label = if item.channel.is_empty() || item.channel == "curated" {
            tr("Library").to_string()
        } else {
            item.channel.clone()
        };
        feed_cards.push(cards::goof_card(
            pal,
            card_w,
            "feed",
            index,
            &CardData {
                id: item.id.clone(),
                name: cards::pretty_id(&item.id),
                description: tr("Curated goof from the server library").to_string(),
                version: item.version.clone(),
                label,
                tone: Tone::Muted,
            },
        ));
    }

    let mut your_grid = row()
        .key("your-goofs-grid")
        .w_full()
        .min_w(0.0)
        .gap(GRID_GAP)
        .flex_wrap()
        .items_start();
    if your_cards.is_empty() {
        your_grid = your_grid.child(cards::empty_hint(
            pal,
            tr("Nothing yet. Describe a goof above and it appears here."),
        ));
    } else {
        your_grid = your_grid.children(your_cards);
    }

    let mut feed_grid = row()
        .key("feed-goofs-grid")
        .w_full()
        .min_w(0.0)
        .gap(GRID_GAP)
        .flex_wrap()
        .items_start();
    if feed_cards.is_empty() {
        feed_grid = feed_grid.child(cards::empty_hint(
            pal,
            tr("Curated goofs from the library will show up here."),
        ));
    } else {
        feed_grid = feed_grid.children(feed_cards);
    }

    let your_count = state
        .snapshot
        .goofs
        .iter()
        .filter(|goof| goof.origin == "workspace")
        .count();
    let scroll = col()
        .key("dashboard-scroll")
        .w_full()
        .max_w(CONTENT_MAX_W)
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .px(PAGE_PAD_X)
        .pt(18.0)
        .pb(24.0)
        .gap(22.0)
        .scroll(rune::ScrollSpec::default())
        .child(hero)
        .child(
            col()
                .key("your-goofs-section")
                .w_full()
                .min_w(0.0)
                .gap(10.0)
                .child(cards::section_header(
                    pal,
                    tr("Your goofs"),
                    if your_count > 0 {
                        Some(message("{your_count} goofs", &[&your_count]))
                    } else {
                        None
                    },
                ))
                .child(your_grid),
        )
        .child(
            col()
                .key("feed-goofs-section")
                .w_full()
                .min_w(0.0)
                .gap(10.0)
                .child(cards::section_header(pal, tr("Goofs for you"), None))
                .child(feed_grid),
        );

    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .child(scroll)
}
