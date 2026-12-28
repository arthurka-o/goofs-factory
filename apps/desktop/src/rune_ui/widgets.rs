//! Shared controls painted with the OpenCode v2 tokens: cards, rows, buttons, inputs and badges.

use rune::{Beat, Easing, El, Sequence, TextEdit, TextStyle, col, el, hairline, row, text_input};

use super::theme::{
    BADGE, CARD_RADIUS, GROUP, H3, MD, Pal, ROW_H, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL,
};

pub fn text(content: impl rune::IntoTextStr) -> El {
    rune::text(content).selectable(true)
}

pub fn copy_code(pal: &Pal, code: &str, copied: bool) -> El {
    let code = code.to_owned();
    let label = if copied {
        super::i18n::tr("Copied")
    } else {
        super::i18n::tr("Copy code")
    };
    neutral_button(pal, label).on_press(move |s: &mut super::Ui, tx: &mut rune::Tx| {
        tx.copy(code.clone());
        s.code_copied_until = Some(s.now + 2.0);
    })
}

pub use super::surface::{Glyph, glyph};

impl Glyph {
    /// The icon that fits a navigation row, button or palette command label.
    pub fn for_label(label: &str) -> Option<Self> {
        const ICONS: &[(Glyph, &[&str])] = &[
            (Glyph::Home, &["Home", "Go to Home"]),
            (Glyph::Work, &["Workbench", "Go to Workbench"]),
            (Glyph::Gallery, &["Library", "Go to Library"]),
            (Glyph::Monitor, &["Goof Studio", "Go to Goof Studio"]),
            (Glyph::Sliders, &["customize ai", "go to customize ai"]),
            (
                Glyph::Bell,
                &[
                    "Alerts",
                    "Open alerts",
                    "show alerts",
                    "needs attention",
                    "go to needs attention",
                    "open attention",
                ],
            ),
            (
                Glyph::Gear,
                &[
                    "Settings",
                    "Go to Settings",
                    "Open settings",
                    "Open updates",
                    "AI service",
                    "Open AI service",
                ],
            ),
            (Glyph::Plus, &["+ new goof", "New goof"]),
            (
                Glyph::Rotate,
                &["Refresh", "refresh the window", "Check again", "Probe"],
            ),
            (Glyph::Rotate, &["Reload the panels"]),
            (Glyph::Play, &["Start", "Run"]),
            (Glyph::Stop, &["Stop"]),
            (Glyph::External, &["Open overlay"]),
            (Glyph::Eye, &["Open preview"]),
            (Glyph::Send, &["Send idea"]),
            (Glyph::Copy, &["Copy URL"]),
            (Glyph::Copy, &["edit a copy"]),
            (Glyph::Check, &["Validate"]),
            (Glyph::Check, &["Accept", "accept candidate", "Allow"]),
            (
                Glyph::Close,
                &["Reject", "Deny", "rollback (withdraw)", "Withdraw"],
            ),
            (Glyph::Rotate, &["retry"]),
            (
                Glyph::Import,
                &[
                    "Import goof",
                    "Install",
                    "Install update",
                    "Download update",
                ],
            ),
            (Glyph::Export, &["Export"]),
            (
                Glyph::External,
                &["Open", "Open goof", "Open studio", "open the library"],
            ),
            (Glyph::Sun, &["Toggle the appearance", "Light"]),
            (Glyph::Moon, &["Dark"]),
        ];
        let label = label.trim();
        ICONS.iter().find_map(|(icon, aliases)| {
            aliases
                .iter()
                .any(|key| label.eq_ignore_ascii_case(key) || label == super::i18n::tr(key))
                .then_some(*icon)
        })
    }
}

/// Adds the button role, accessible name, Tab focus and focus ring to a clickable element.
pub trait Clickable {
    fn clickable(self, pal: &Pal, label: impl Into<String>) -> Self;
}

impl Clickable for El {
    fn clickable(self, pal: &Pal, label: impl Into<String>) -> Self {
        self.selection_enabled(false)
            .role("button")
            .label(label)
            .focusable(true)
            .tab_always(true)
            .press_on_return()
            .focus_ring(2.0, 1.0, pal.border_focus)
    }
}

/// A card: layer-01 fill, radius 8 and a hairline ring.
pub fn card(pal: &Pal) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .padding(12.0)
        .radius(CARD_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_muted)
}

/// A card with a title and an optional subtitle.
pub fn titled_card(pal: &Pal, title: &str, subtitle: Option<&str>) -> El {
    let mut out = card(pal);
    out = out.child(text(title).font(H3).color(pal.text));
    if let Some(subtitle) = subtitle {
        out = out.child(
            text(subtitle)
                .font(UI_SMALL)
                .color(pal.text_muted)
                .w_full()
                .min_w(0.0)
                .wrap(),
        );
    }
    out
}

/// The label of a group of rows.
pub fn section(pal: &Pal, label: &str) -> El {
    text(label).font(GROUP).color(pal.text_faint)
}

/// A badge: 18 points high, radius 2, a tinted fill and a tinted ring.
pub fn badge(pal: &Pal, label: &str, tone: Tone) -> El {
    row()
        .h(18.0)
        .px(6.0)
        .items_center()
        .radius(2.0)
        .fill(tone.bg(pal))
        .border(1.0, tone.border(pal))
        .child(text(label).font(BADGE).color(tone.fg(pal)))
}

/// The primary button: accent fill, 28 points high.
pub fn button(pal: &Pal, label: &str) -> El {
    button_state(pal, label, false)
}

/// The primary button with a dimmed pending state.
pub fn button_state(pal: &Pal, label: &str, pending: bool) -> El {
    let mut out = row()
        .h(ROW_H)
        .px(11.0)
        .gap(6.0)
        .items_center()
        .radius(ROW_RADIUS)
        .fill(if pending { pal.layer3 } else { pal.accent });
    let ink = if pending {
        pal.text_faint
    } else {
        pal.text_contrast
    };
    if let Some(name) = Glyph::for_label(label) {
        out = out.child(glyph(name, 16.0, ink));
    }
    out = out.child(text(label).font(UI_MED).color(ink));
    if pending {
        out = out.child(text("…").font(UI_MED).color(pal.text_faint));
    }
    out.hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, label)
}

/// The neutral button: the neutral fill and a hairline ring.
pub fn neutral_button(pal: &Pal, label: &str) -> El {
    neutral_button_state(pal, label, false)
}

/// The neutral button with a dimmed pending state.
pub fn neutral_button_state(pal: &Pal, label: &str, pending: bool) -> El {
    let mut out = row()
        .h(ROW_H)
        .px(11.0)
        .gap(6.0)
        .items_center()
        .radius(ROW_RADIUS)
        .fill(if pending {
            pal.layer1
        } else {
            pal.button_neutral
        })
        .border(
            1.0,
            if pending {
                pal.border_muted
            } else {
                pal.border_base
            },
        );
    let ink = if pending { pal.text_faint } else { pal.text };
    if let Some(name) = Glyph::for_label(label) {
        out = out.child(glyph(name, 16.0, ink));
    }
    out = out.child(text(label).font(UI_MED).color(ink));
    if pending {
        out = out.child(text("…").font(UI_MED).color(pal.text_faint));
    }
    out.hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, label)
}

pub fn text_area(edit: &TextEdit, min_height: f32) -> El {
    styled_area(edit, MD, min_height)
}

pub fn styled_area(edit: &TextEdit, style: TextStyle, min_height: f32) -> El {
    text_input(edit, style).min_h(min_height)
}

pub fn single_line(edit: &TextEdit, style: TextStyle, height: f32) -> El {
    // Rune positions the line at the content origin, including the caret and placeholder.
    text_input(edit, style)
        .single_line()
        .h(height)
        .py((height - style.line_height) / 2.0)
}

pub fn field(pal: &Pal, edit: &TextEdit, placeholder: &str) -> El {
    field_at_height(pal, edit, placeholder, ROW_H)
}

pub fn field_at_height(pal: &Pal, edit: &TextEdit, placeholder: &str, height: f32) -> El {
    single_line(
        edit,
        if height >= 36. { super::theme::MD } else { UI },
        height,
    )
    .w_full()
    .px(8.0)
    .radius(ROW_RADIUS)
    .fill(pal.layer1)
    .border(1.0, pal.border_base)
    .color(pal.text)
    .placeholder(placeholder, pal.text_faint)
    .role("textbox")
    .label(placeholder)
    .focus_ring(2.0, 1.0, pal.border_focus)
}

/// A label and its value on one row.
pub fn key_value(pal: &Pal, key: &str, value: &str) -> El {
    row()
        .w_full()
        .min_w(0.0)
        .gap(8.0)
        .items_start()
        .child(
            text(key)
                .font(UI_SMALL)
                .color(pal.text_muted)
                .shrink()
                .min_w(0.0),
        )
        .child(el().grow(1.0))
        .child(
            text(value)
                .font(UI)
                .color(pal.text)
                .shrink()
                .min_w(0.0)
                .truncate(),
        )
}

/// The empty state of a list.
pub fn empty(pal: &Pal, message: &str) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .padding(32.0)
        .items_center()
        .child(
            text(message)
                .font(MD)
                .color(pal.text_muted)
                .min_w(0.0)
                .wrap(),
        )
}

/// A hairline between two groups.
pub fn divider(pal: &Pal) -> El {
    hairline(pal.border_muted)
}

/// A row of the navigation: 28 points high, radius 6.
pub fn nav_row(
    pal: &Pal,
    label: &str,
    selected: bool,
    hint: Option<&str>,
    trailing: Option<(&str, Tone)>,
) -> El {
    let icon = Glyph::for_label(label);
    let mut out = row()
        .w_full()
        .min_w(0.0)
        .h(ROW_H)
        .px(8.0)
        .gap(8.0)
        .items_center()
        .radius(ROW_RADIUS);
    if let Some(name) = icon {
        out = out.child(glyph(
            name,
            16.0,
            if selected { pal.text } else { pal.text_muted },
        ));
    }
    out = out
        .child(
            text(label)
                .font(if selected { UI_MED } else { UI })
                .color(if selected { pal.text } else { pal.text_muted })
                .shrink()
                .min_w(0.0)
                .truncate(),
        )
        .child(el().grow(1.0));
    if let Some((label, tone)) = trailing {
        out = out.child(badge(pal, label, tone));
    }
    if let Some(hint) = hint {
        out = out.child(keycap(pal, hint));
    }
    if selected {
        out = out.fill(pal.layer2).checked(true);
    }
    out.hover(pal.hover)
        .press(pal.pressed)
        .clickable(pal, label)
}

/// A key hint, as the shortcuts of the palette.
pub fn keycap(pal: &Pal, label: &str) -> El {
    row()
        .h(16.0)
        .px(4.0)
        .items_center()
        .shrink()
        .radius(2.0)
        .fill(pal.layer2)
        .border(1.0, pal.border_muted)
        .child(text(label).font(BADGE).color(pal.text_muted))
}

/// The message of a role, as the assistant writes it.
pub fn prose(pal: &Pal, body: &str) -> El {
    text(body).font(MD).color(pal.text).wrap()
}

/// A status dot with its label.
pub fn status_dot(pal: &Pal, label: &str, tone: Tone) -> El {
    row()
        .h(20.0)
        .gap(6.0)
        .items_center()
        .child(el().size(7.0, 7.0).radius(999.0).fill(tone.fg(pal)))
        .child(text(label).font(UI_SMALL).color(pal.text_muted).truncate())
}

const WAITING_DOT_BEATS: &[Beat] = &[
    Beat::new(0.0).opacity(0.25).scale(0.75),
    Beat::new(0.45)
        .opacity(1.0)
        .scale(1.0)
        .easing(Easing::EASE_IN_OUT),
    Beat::new(0.9)
        .opacity(0.25)
        .scale(0.75)
        .easing(Easing::EASE_IN_OUT),
];

/// Three pulsing dots that show a model turn is working.
pub fn waiting_dots(pal: &Pal, key: impl Into<String>) -> El {
    let key = key.into();
    row()
        .key(key)
        .h(18.0)
        .gap(4.0)
        .items_center()
        .a11y_hidden()
        .children((0..3).map(|index| {
            el().key(format!("dot-{index}"))
                .size(6.0, 6.0)
                .radius(3.0)
                .fill(pal.text_accent)
                .sequence(
                    Sequence::new(WAITING_DOT_BEATS)
                        .delay(index as f64 * 0.16)
                        .repeating(),
                )
        }))
}
