//! Shared controls painted with the OpenCode v2 tokens: cards, rows, buttons, inputs and badges.

use rune::{El, TextEdit, col, el, hairline, row, text, text_input};

use super::theme::{
    BADGE, CARD_RADIUS, CODE, GROUP, H1, H3, MD, Pal, ROW_H, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL,
};

/// A card: layer-01 fill, radius 8 and a hairline ring.
pub fn card(pal: &Pal) -> El {
    col()
        .w_full()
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
        out = out.child(text(subtitle).font(UI_SMALL).color(pal.text_muted));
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
        .fill(if pending { pal.layer3 } else { pal.accent })
        .child(text(label).font(UI_MED).color(if pending {
            pal.text_faint
        } else {
            pal.text_contrast
        }))
        .hover(pal.hover)
        .press(pal.pressed);
    if pending {
        out = out.child(text("…").font(UI_MED).color(pal.text_faint));
    }
    out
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
        )
        .child(
            text(label)
                .font(UI_MED)
                .color(if pending { pal.text_faint } else { pal.text }),
        )
        .hover(pal.hover)
        .press(pal.pressed);
    if pending {
        out = out.child(text("…").font(UI_MED).color(pal.text_faint));
    }
    out
}

/// A text field: 28 points high, radius 6, an inner padding of 8.
pub fn field(pal: &Pal, edit: &TextEdit, placeholder: &str) -> El {
    text_input(edit, UI)
        .single_line()
        .w_full()
        .h(ROW_H)
        .px(8.0)
        .radius(ROW_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_base)
        .placeholder(placeholder, pal.text_faint)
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

/// A tile with a label and a value.
pub fn stat(pal: &Pal, label: &str, value: &str, tone: Tone) -> El {
    col()
        .grow(1.0)
        .min_w(0.0)
        .gap(2.0)
        .padding(12.0)
        .radius(CARD_RADIUS)
        .fill(pal.layer1)
        .border(1.0, pal.border_muted)
        .child(text(label).font(UI_SMALL).color(pal.text_muted))
        .child(text(value).font(H1).color(tone.fg(pal)))
}

/// The empty state of a list.
pub fn empty(pal: &Pal, message: &str) -> El {
    col()
        .w_full()
        .gap(4.0)
        .padding(32.0)
        .items_center()
        .child(text(message).font(MD).color(pal.text_muted))
}

/// The empty state of a list with a primary action.
pub fn empty_action(pal: &Pal, message: &str, action: El) -> El {
    col()
        .w_full()
        .gap(10.0)
        .padding(32.0)
        .items_center()
        .child(text(message).font(MD).color(pal.text_muted))
        .child(action)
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
    let mut out = row()
        .w_full()
        .min_w(0.0)
        .h(ROW_H)
        .px(8.0)
        .gap(8.0)
        .items_center()
        .radius(ROW_RADIUS)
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
        out = out.child(text(hint).font(UI_SMALL).color(pal.text_faint));
    }
    if selected {
        out = out.fill(pal.layer2);
    }
    out.hover(pal.hover).press(pal.pressed)
}

/// A row of a list: a title, a note and a trailing value.
pub fn list_row(pal: &Pal, title: &str, note: Option<&str>, trailing: Option<&str>) -> El {
    let mut out = row()
        .w_full()
        .min_w(0.0)
        .min_h(ROW_H)
        .px(8.0)
        .py(6.0)
        .gap(8.0)
        .items_center()
        .radius(ROW_RADIUS)
        .child(
            text(title)
                .font(UI_MED)
                .color(pal.text)
                .shrink()
                .min_w(0.0)
                .truncate(),
        );
    if let Some(note) = note {
        out = out.child(text(note).font(UI_SMALL).color(pal.text_muted).truncate());
    }
    out = out.child(el().grow(1.0));
    if let Some(trailing) = trailing {
        out = out.child(
            text(trailing)
                .font(UI_SMALL)
                .color(pal.text_faint)
                .truncate(),
        );
    }
    out.hover(pal.hover).press(pal.pressed)
}

/// A key hint, as the shortcuts of the palette.
pub fn keycap(pal: &Pal, label: &str) -> El {
    row()
        .h(16.0)
        .px(4.0)
        .items_center()
        .radius(2.0)
        .fill(pal.layer2)
        .border(1.0, pal.border_muted)
        .child(text(label).font(BADGE).color(pal.text_muted))
}

/// The message of a role, as the assistant writes it.
pub fn prose(pal: &Pal, body: &str) -> El {
    text(body).font(MD).color(pal.text).wrap()
}

/// The output of a tool, as the agent prints it.
pub fn code(pal: &Pal, body: &str) -> El {
    col()
        .w_full()
        .padding(8.0)
        .radius(ROW_RADIUS)
        .fill(pal.layer2)
        .child(text(body).font(CODE).color(pal.text_muted).wrap())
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
