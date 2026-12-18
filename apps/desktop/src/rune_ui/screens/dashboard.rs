//! The dashboard: the workspace landing page.

use rune::{Color, El, Icon, TextStyle, col, el, row, text, text_input};

use crate::rune_ui::model::MAX_GOOFS;
use crate::rune_ui::theme::{
    CARD_RADIUS, H2, MD, PANEL_INSET, Pal, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL,
};
use crate::rune_ui::widgets::{Clickable, IconName, badge, icon_color};
use crate::rune_ui::{Layout, Ui};

const HERO_TITLE: TextStyle = TextStyle::new(22.0, 650.0).lh(28.0).tracking(-0.5);
const CONTENT_MAX_W: f32 = 960.0;
const PAGE_PAD_X: f32 = 24.0;
const GRID_GAP: f32 = 16.0;
const COVER_H: f32 = 112.0;

static TURTLE: Icon = Icon::svg("turtle", include_str!("../../../../../assets/turtle.svg"));

static COVER_CHAT: Icon = Icon {
    name: "cover-chat",
    view: 24.0,
    body: r##"<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H10l-4.5 3v-3H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z"/><path d="M8 11h8M8 14h5"/></g>"##,
};
static COVER_GOAL: Icon = Icon {
    name: "cover-goal",
    view: 24.0,
    body: r##"<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3.5h10v4.5a5 5 0 0 1-10 0V3.5Z"/><path d="M7 5H4a3 3 0 0 0 3 4M17 5h3a3 3 0 0 1-3 4M12 13v4M8.5 20h7M9.5 17h5"/></g>"##,
};
static COVER_BATTLE: Icon = Icon {
    name: "cover-battle",
    view: 24.0,
    body: r##"<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2L5 14h6l-1 8 9-13h-6l1-7Z"/></g>"##,
};
static COVER_GOOF: Icon = Icon {
    name: "cover-goof",
    view: 24.0,
    body: r##"<g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5l8 4.7v9.6l-8 4.7-8-4.7V7.2l8-4.7Z"/><path d="M4.2 7.2L12 12l7.8-4.8M12 12v9.5"/></g>"##,
};

const COVER_PALETTES: [(&str, &str); 6] = [
    ("#2E8B7A", "#123B36"),
    ("#3B5CF6", "#1B2A7A"),
    ("#8B5CF6", "#3B1D78"),
    ("#E07A3F", "#6B2A12"),
    ("#D9468F", "#6B1D48"),
    ("#3E9B4F", "#16401F"),
];

struct CardData {
    id: String,
    name: String,
    description: String,
    version: String,
    label: String,
    running: bool,
}

/// The dashboard of the workspace.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let inner_w = content_width(layout);
    let columns = columns_for(inner_w);
    let card_w = ((inner_w - GRID_GAP * (columns as f32 - 1.0)) / columns as f32).max(160.0);

    let empty = state.dashboard_prompt.text.trim().is_empty();
    let pending = state.is_pending("session-create");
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
        .clickable(pal, "Build it")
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
            text_input(&state.dashboard_prompt, MD)
                .key("dashboard.prompt")
                .w_full()
                .min_w(0.0)
                .min_h(74.0)
                .max_h(74.0)
                .px(4.0)
                .py(2.0)
                .radius(ROW_RADIUS)
                .fill(pal.layer1)
                .border(1.0, pal.layer1)
                .color(pal.text)
                .placeholder(
                    "What viewers type, what appears on stream, what it sounds like",
                    pal.text_faint,
                )
                .role("textbox")
                .label("Describe the goof you want")
                .focus_ring(2.0, 1.0, pal.border_focus)
                .on_edit(|s: &mut Ui| &mut s.dashboard_prompt),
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
            text("Hello! Ask me to create something for you")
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
                "Running".to_string()
            } else if goof.lineage.is_some() {
                "Forked".to_string()
            } else {
                "Created".to_string()
            };
            render_card(
                pal,
                card_w,
                "your",
                index,
                &CardData {
                    id: goof.id.clone(),
                    name: goof.name.clone(),
                    description: snippet(&goof.description, 78),
                    version: goof.version.clone(),
                    label,
                    running,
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
        feed_cards.push(render_card(
            pal,
            card_w,
            "feed",
            index,
            &CardData {
                id: goof.id.clone(),
                name: goof.name.clone(),
                description: snippet(&goof.description, 78),
                version: goof.version.clone(),
                label: "Curated".to_string(),
                running: false,
            },
        ));
    }
    for item in &state.snapshot.curated {
        if feed_ids.iter().any(|id| id == &item.id) || feed_cards.len() >= MAX_GOOFS {
            continue;
        }
        let index = feed_cards.len();
        let label = if item.channel.is_empty() || item.channel == "curated" {
            "Library".to_string()
        } else {
            item.channel.clone()
        };
        feed_cards.push(render_card(
            pal,
            card_w,
            "feed",
            index,
            &CardData {
                id: item.id.clone(),
                name: pretty_id(&item.id),
                description: "Curated goof from the server library".to_string(),
                version: item.version.clone(),
                label,
                running: false,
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
        your_grid = your_grid.child(empty_hint(
            pal,
            "Nothing yet. Describe a goof above and it appears here.",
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
        feed_grid = feed_grid.child(empty_hint(
            pal,
            "Curated goofs from the library will show up here.",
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
                .child(section_header(
                    pal,
                    "Your goofs",
                    if your_count > 0 {
                        Some(format!("{your_count} goofs"))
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
                .child(section_header(pal, "Goofs for you", None))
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

fn content_width(layout: Layout) -> f32 {
    let panel = if layout.shows_sidebar() {
        layout.width - layout.sidebar_width()
    } else {
        layout.width
    };
    let outer = (panel - 2.0 * PANEL_INSET).clamp(220.0, CONTENT_MAX_W);
    (outer - 2.0 * PAGE_PAD_X).max(160.0)
}

fn columns_for(width: f32) -> usize {
    if width >= 780.0 {
        3
    } else if width >= 480.0 {
        2
    } else {
        1
    }
}

fn section_header(pal: &Pal, title: &str, meta: Option<String>) -> El {
    let mut out = row().w_full().min_w(0.0).gap(8.0).items_center().child(
        text(title)
            .font(H2)
            .color(pal.text)
            .role("heading")
            .level(2),
    );
    if let Some(meta) = meta {
        out = out.child(text(meta).font(UI_SMALL).color(pal.text_faint));
    }
    out
}

fn empty_hint(pal: &Pal, message: &str) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .padding(16.0)
        .radius(CARD_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_muted)
        .child(
            text(message)
                .font(UI)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        )
}

fn render_card(pal: &Pal, width: f32, section: &str, index: usize, data: &CardData) -> El {
    let (top, bottom) = cover_colors(&data.id);
    let icon = cover_icon(&data.id);
    let cover = el()
        .key(format!("cover-{section}-{index}"))
        .w_full()
        .h(COVER_H)
        .radius(ROW_RADIUS)
        .clip_rounded(ROW_RADIUS)
        .fill(top)
        .gradient(top, bottom)
        .center()
        .child(
            el().key("orb-a")
                .pin(Some(-18.0), Some(-26.0), None, None)
                .w(92.0)
                .h(92.0)
                .radius(46.0)
                .fill(Color::WHITE.alpha(0.12))
                .a11y_hidden(),
        )
        .child(
            el().key("orb-b")
                .pin(None, Some(56.0), Some(-16.0), None)
                .w(74.0)
                .h(74.0)
                .radius(37.0)
                .fill(Color::BLACK.alpha(0.12))
                .a11y_hidden(),
        )
        .child(
            rune::icon(icon, 46.0)
                .color(Color::WHITE.alpha(0.92))
                .a11y_hidden(),
        );
    let description = if data.description.is_empty() {
        "No description yet".to_string()
    } else {
        data.description.clone()
    };
    let badge_tone = if data.running {
        Tone::Success
    } else {
        Tone::Muted
    };
    let id = data.id.clone();
    let body = col()
        .key(format!("body-{section}-{index}"))
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .px(4.0)
        .pb(4.0)
        .child(
            text(data.name.clone())
                .font(UI_MED)
                .color(pal.text)
                .w_full()
                .min_w(0.0)
                .truncate(),
        )
        .child(
            text(description)
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .min_h(32.0)
                .wrap(),
        )
        .child(
            row()
                .w_full()
                .min_w(0.0)
                .gap(6.0)
                .items_center()
                .child(badge(pal, &data.label, badge_tone))
                .child(el().grow(1.0))
                .child(
                    text(format!("v{}", data.version))
                        .font(UI_SMALL)
                        .color(pal.text_faint)
                        .shrink(),
                ),
        );
    col()
        .key(format!("goof-card-{section}-{index}-{}", data.id))
        .w(width)
        .min_w(0.0)
        .padding(8.0)
        .gap(8.0)
        .radius(CARD_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_muted)
        .hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, format!("Open {}", data.name))
        .on_press(move |s: &mut Ui| s.open_goof(&id))
        .child(cover)
        .child(body)
        .self_start()
}

fn cover_icon(id: &str) -> &'static Icon {
    let lower = id.to_ascii_lowercase();
    if lower.contains("chat") {
        &COVER_CHAT
    } else if lower.contains("goal") || lower.contains("sub") {
        &COVER_GOAL
    } else if lower.contains("rps") || lower.contains("battle") {
        &COVER_BATTLE
    } else {
        &COVER_GOOF
    }
}

fn cover_colors(id: &str) -> (Color, Color) {
    let mut hash = 0u32;
    for byte in id.bytes() {
        hash = hash.wrapping_mul(31).wrapping_add(byte as u32);
    }
    let (top, bottom) = COVER_PALETTES[((hash >> 8) as usize) % COVER_PALETTES.len()];
    (hex_color(top), hex_color(bottom))
}

fn hex_color(value: &str) -> Color {
    rune::hex(value).unwrap_or(Color::srgb_u8(80, 80, 80))
}

fn snippet(value: &str, max: usize) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        let mut out: String = trimmed.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn pretty_id(id: &str) -> String {
    id.split(['-', '_'])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}
