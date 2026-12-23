//! Shared goof cards and responsive grid helpers for the Dashboard and Library.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{Color, El, Icon, col, el, row};

use super::theme::{CARD_RADIUS, H2, PANEL_INSET, Pal, ROW_RADIUS, Tone, UI_MED, UI_SMALL};
use super::widgets::{Clickable, badge};
use super::{Layout, Ui};

pub const CONTENT_MAX_W: f32 = 960.0;
pub const PAGE_PAD_X: f32 = 24.0;
pub const GRID_GAP: f32 = 16.0;
const COVER_H: f32 = 112.0;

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

/// The content of one goof card.
pub struct CardData {
    pub id: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub label: String,
    pub tone: Tone,
}

/// The usable content width of a page at one window layout.
pub fn content_width(layout: Layout) -> f32 {
    let panel = if layout.shows_sidebar() {
        layout.width - layout.sidebar_width()
    } else {
        layout.width
    };
    let outer = (panel - 2.0 * PANEL_INSET).clamp(220.0, CONTENT_MAX_W);
    (outer - 2.0 * PAGE_PAD_X).max(160.0)
}

/// How many cards fit in one grid row.
pub fn columns_for(width: f32) -> usize {
    if width >= 780.0 {
        3
    } else if width >= 480.0 {
        2
    } else {
        1
    }
}

/// The width of one card in a grid of the given columns.
pub fn card_width(inner_w: f32, columns: usize) -> f32 {
    ((inner_w - GRID_GAP * (columns as f32 - 1.0)) / columns as f32).max(160.0)
}

/// A section title with optional muted metadata.
pub fn section_header(pal: &Pal, title: &str, meta: Option<String>) -> El {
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

/// A muted message in a grid empty state.
pub fn empty_hint(pal: &Pal, message: &str) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .padding(16.0)
        .radius(CARD_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_muted)
        .child(
            text(message)
                .font(UI_MED)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        )
}

/// A goof card that opens its Studio when pressed.
pub fn goof_card(pal: &Pal, width: f32, section: &str, index: usize, data: &CardData) -> El {
    let id = data.id.clone();
    card_shell(pal, width, section, index, data, None)
        .hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, message("Open {}", &[&data.name]))
        .on_press(move |s: &mut Ui| s.open_goof(&id))
}

/// A card with an optional action instead of opening a goof.
pub fn static_card(
    pal: &Pal,
    width: f32,
    section: &str,
    index: usize,
    data: &CardData,
    action: Option<El>,
) -> El {
    card_shell(pal, width, section, index, data, action)
}

fn card_shell(
    pal: &Pal,
    width: f32,
    section: &str,
    index: usize,
    data: &CardData,
    action: Option<El>,
) -> El {
    let (top, bottom) = cover_colors(&data.id);
    let icon = cover_icon(&data.id);
    let cover = el()
        .key(format!("cover-{section}-{index}"))
        .w_full()
        .h(COVER_H)
        .radius(ROW_RADIUS)
        .clip_rounded(ROW_RADIUS)
        .clip_x()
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
        tr("No description yet").to_string()
    } else {
        data.description.clone()
    };
    let mut body = col()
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
                .child(badge(pal, &data.label, data.tone))
                .child(el().grow(1.0))
                .child(
                    text(format!("v{}", data.version))
                        .font(UI_SMALL)
                        .color(pal.text_faint)
                        .shrink(),
                ),
        );
    if let Some(action) = action {
        body = body.child(action);
    }
    col()
        .key(format!("goof-card-{section}-{index}-{}", data.id))
        .w(width)
        .min_w(0.0)
        .padding(8.0)
        .gap(8.0)
        .radius(CARD_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_muted)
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

/// A single-line excerpt of a description.
pub fn snippet(value: &str, max: usize) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        let mut out: String = trimmed.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

/// A readable title from an identifier such as a curated id.
pub fn pretty_id(id: &str) -> String {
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
