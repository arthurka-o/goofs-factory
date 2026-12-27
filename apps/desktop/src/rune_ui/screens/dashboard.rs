//! The dashboard: the workspace landing page.

use std::sync::LazyLock;

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::{button_state, neutral_button, text, text_area};
use rune::{El, Key, Pixels, TextStyle, col, el, row};

use crate::rune_ui::cards::{self, CONTENT_MAX_W, CardData, GRID_GAP, PAGE_PAD_X};
use crate::rune_ui::model::MAX_GOOFS;
use crate::rune_ui::theme::{Pal, ROW_RADIUS, Tone};
use crate::rune_ui::{Layout, Ui};

const HERO_TITLE: TextStyle = TextStyle::new(22.0, 650.0).lh(28.0).tracking(-0.5);

fn turtle(size: f32) -> El {
    static ICON: LazyLock<Pixels> = LazyLock::new(|| {
        let image = rune::image::png_rgba8(crate::rune_ui::APP_ICON).expect("bundled app icon");
        let (w, h) = image.dimensions();
        Pixels::from_rgba(w, h, image.into_raw())
    });
    el().size(size, size)
        .pixels_fit(&ICON, rune::SurfaceFit::Fit)
        .a11y_hidden()
}

/// The dashboard of the workspace.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let inner_w = cards::content_width(layout);
    let columns = cards::columns_for(inner_w);
    let card_w = cards::card_width(inner_w, columns);

    let empty = state.dashboard_prompt.text.trim().is_empty();
    let pending = state.is_pending("creation-start");
    let submit = if empty && !pending {
        neutral_button(pal, tr("Send idea"))
    } else {
        button_state(pal, tr("Send idea"), pending)
    }
    .key("dashboard-build")
    .description(tr("Send your idea to the Workbench for review."))
    .disabled(empty || pending)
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
            text_area(&state.dashboard_prompt, 74.0)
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
                    tr("When someone types !boom in chat, launch fireworks."),
                    pal.text_muted,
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
            text(tr("What should happen on stream?"))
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
            .child(turtle(84.0))
            .child(greeting.w_full())
    } else {
        row()
            .key("dashboard-hero")
            .w_full()
            .min_w(0.0)
            .gap(20.0)
            .items_center()
            .child(turtle(104.0).shrink())
            .child(greeting.grow(1.0).min_w(0.0))
    };

    let running = |id: &str| {
        state
            .snapshot
            .instances
            .iter()
            .any(|i| i.goof_id == id && i.status == "running")
    };
    let your_cards: Vec<El> = state
        .snapshot
        .goofs
        .iter()
        .filter(|goof| goof.origin == "workspace")
        .take(MAX_GOOFS)
        .enumerate()
        .map(|(index, goof)| {
            cards::goof_card(
                pal,
                card_w,
                "your",
                index,
                &super::library::card_data(goof, running(&goof.id)),
            )
        })
        .collect();

    let mut feed_cards: Vec<El> = Vec::new();
    let examples = &state.snapshot.recommended;
    let mut private_examples = true;
    for (index, goof) in examples.iter().take(MAX_GOOFS).enumerate() {
        let live = running(&goof.id);
        if live {
            private_examples = false;
        }
        feed_cards.push(cards::goof_card(
            pal,
            card_w,
            "feed",
            index,
            &super::library::card_data(goof, live),
        ));
    }
    for item in &state.snapshot.curated {
        if feed_cards.len() >= MAX_GOOFS || examples.iter().any(|goof| goof.id == item.id) {
            continue;
        }
        private_examples = false;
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

    let mut scroll = col()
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
        .child(hero);
    let your_count = your_cards.len();
    let feed_title = if private_examples {
        tr("Try an example in private")
    } else {
        tr("Goofs for you")
    };
    for (key, title, meta, tiles) in [
        (
            "your",
            tr("Your goofs"),
            (your_count > 1).then(|| message("{your_count} goofs", &[&your_count])),
            your_cards,
        ),
        ("feed", feed_title, None, feed_cards),
    ] {
        if tiles.is_empty() {
            continue;
        }
        let grid = row()
            .key(format!("{key}-goofs-grid"))
            .w_full()
            .min_w(0.0)
            .gap(GRID_GAP)
            .flex_wrap()
            .items_start()
            .children(tiles);
        scroll = scroll.child(
            col()
                .key(format!("{key}-goofs-section"))
                .w_full()
                .min_w(0.0)
                .gap(10.0)
                .child(cards::section_header(pal, title, meta))
                .child(grid),
        );
    }

    col()
        .w_full()
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        .items_center()
        .child(scroll)
}
