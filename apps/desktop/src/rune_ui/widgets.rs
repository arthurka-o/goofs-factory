//! Shared controls painted with the OpenCode v2 tokens: cards, rows, buttons, inputs and badges.

use rune::{
    Beat, Color, Easing, El, Icon, Sequence, TextEdit, TextStyle, col, el, hairline, row,
    text_input,
};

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

/// The minimal line icons of the app chrome, drawn on OpenCode's 16 px grid.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IconName {
    Sidebar,
    Dashboard,
    Workbench,
    Library,
    Studio,
    Customize,
    Attention,
    Settings,
    Plus,
    Refresh,
    Play,
    Stop,
    Eye,
    External,
    ArrowUp,
    Copy,
    Check,
    Close,
    Retry,
    Import,
    Export,
    Search,
    Sun,
    Moon,
    Reload,
}

const fn icon16(name: &'static str, body: &'static str) -> Icon {
    Icon {
        name,
        view: 16.0,
        body,
    }
}

static ICON_SIDEBAR: Icon = icon16(
    "sidebar",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25"><rect x="1.5" y="2" width="13" height="12" rx="2"/><path d="M6 2v12"/></g>"##,
);
static ICON_DASHBOARD: Icon = icon16(
    "dashboard",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></g>"##,
);
static ICON_WORKBENCH: Icon = icon16(
    "workbench",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M2.5 8h7M2.5 12h11"/><circle cx="11.5" cy="8" r="1.5"/></g>"##,
);
static ICON_LIBRARY: Icon = icon16(
    "library",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2.5h8.5A1.5 1.5 0 0 1 13 4v9H4.5A1.5 1.5 0 0 1 3 11.5v-9Z"/><path d="M3 11.5A1.5 1.5 0 0 1 4.5 10H13"/></g>"##,
);
static ICON_STUDIO: Icon = icon16(
    "studio",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6h12M5.5 9.5l2-2 1.5 1.5 1.5-1.5"/></g>"##,
);
static ICON_CUSTOMIZE: Icon = icon16(
    "customize",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M7.5 2l1.1 3 3 1.1-3 1.1-1.1 3-1.1-3-3-1.1 3-1.1L7.5 2Z"/><path d="M12.5 9.5l.6 1.5 1.4.5-1.4.5-.6 1.5-.6-1.5-1.4-.5 1.4-.5.6-1.5Z"/></g>"##,
);
static ICON_ATTENTION: Icon = icon16(
    "attention",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M4 11.5h8l-1-1.3V7a3 3 0 0 0-6 0v3.2l-1 1.3Z"/><path d="M6.5 13a1.5 1.5 0 0 0 3 0"/></g>"##,
);
static ICON_SETTINGS: Icon = icon16(
    "settings",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h11"/><circle cx="5.5" cy="4" r="1.5" fill="currentColor" stroke="none"/><circle cx="10.5" cy="8" r="1.5" fill="currentColor" stroke="none"/><circle cx="6.5" cy="12" r="1.5" fill="currentColor" stroke="none"/></g>"##,
);
static ICON_PLUS: Icon = icon16(
    "plus",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v10M3 8h10"/></g>"##,
);
static ICON_REFRESH: Icon = icon16(
    "refresh",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M13 5.5A5.5 5.5 0 1 0 13 10"/><path d="M13 2.5v3h-3"/></g>"##,
);
static ICON_PLAY: Icon = icon16(
    "play",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3.2l7.2 4.8L5 12.8V3.2Z"/></g>"##,
);
static ICON_STOP: Icon = icon16(
    "stop",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="9" height="9" rx="1"/></g>"##,
);
static ICON_EYE: Icon = icon16(
    "eye",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="2"/></g>"##,
);
static ICON_EXTERNAL: Icon = icon16(
    "external",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M9 2.5h4.5V7"/><path d="M13.5 2.5L7.5 8.5"/><path d="M6.5 3.5H3.8a1.3 1.3 0 0 0-1.3 1.3v7.4a1.3 1.3 0 0 0 1.3 1.3h7.4a1.3 1.3 0 0 0 1.3-1.3V9.5"/></g>"##,
);
static ICON_ARROW_UP: Icon = icon16(
    "arrow-up",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5"/></g>"##,
);
static ICON_COPY: Icon = icon16(
    "copy",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.3"/><path d="M10.5 5.5V3.8a1.3 1.3 0 0 0-1.3-1.3H3.8a1.3 1.3 0 0 0-1.3 1.3v5.4a1.3 1.3 0 0 0 1.3 1.3h1.7"/></g>"##,
);
static ICON_CHECK: Icon = icon16(
    "check",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3L13 4.5"/></g>"##,
);
static ICON_CLOSE: Icon = icon16(
    "close",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4l8 8M12 4l-8 8"/></g>"##,
);
static ICON_RETRY: Icon = icon16(
    "retry",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8a5.5 5.5 0 1 1 1.6 3.9"/><path d="M2.5 12.5V9h3.5"/></g>"##,
);
static ICON_IMPORT: Icon = icon16(
    "import",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v8M5 7.5l3 3 3-3M2.5 10v2.2a1.3 1.3 0 0 0 1.3 1.3h8.4a1.3 1.3 0 0 0 1.3-1.3V10"/></g>"##,
);
static ICON_EXPORT: Icon = icon16(
    "export",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10.5V2.5M5 5.5l3-3 3 3M2.5 10v2.2a1.3 1.3 0 0 0 1.3 1.3h8.4a1.3 1.3 0 0 0 1.3-1.3V10"/></g>"##,
);
static ICON_SEARCH: Icon = icon16(
    "search",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7" r="4.5"/><path d="M10.4 10.4L14 14"/></g>"##,
);
static ICON_SUN: Icon = icon16(
    "sun",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="2.5"/><path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/></g>"##,
);
static ICON_MOON: Icon = icon16(
    "moon",
    r##"<g fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M12.5 10.2A5.5 5.5 0 0 1 5.8 3.5a5.5 5.5 0 1 0 6.7 6.7Z"/></g>"##,
);

impl IconName {
    /// The static glyph of one icon.
    pub fn glyph(self) -> &'static Icon {
        match self {
            IconName::Sidebar => &ICON_SIDEBAR,
            IconName::Dashboard => &ICON_DASHBOARD,
            IconName::Workbench => &ICON_WORKBENCH,
            IconName::Library => &ICON_LIBRARY,
            IconName::Studio => &ICON_STUDIO,
            IconName::Customize => &ICON_CUSTOMIZE,
            IconName::Attention => &ICON_ATTENTION,
            IconName::Settings => &ICON_SETTINGS,
            IconName::Plus => &ICON_PLUS,
            IconName::Refresh | IconName::Reload => &ICON_REFRESH,
            IconName::Play => &ICON_PLAY,
            IconName::Stop => &ICON_STOP,
            IconName::Eye => &ICON_EYE,
            IconName::External => &ICON_EXTERNAL,
            IconName::ArrowUp => &ICON_ARROW_UP,
            IconName::Copy => &ICON_COPY,
            IconName::Check => &ICON_CHECK,
            IconName::Close => &ICON_CLOSE,
            IconName::Retry => &ICON_RETRY,
            IconName::Import => &ICON_IMPORT,
            IconName::Export => &ICON_EXPORT,
            IconName::Search => &ICON_SEARCH,
            IconName::Sun => &ICON_SUN,
            IconName::Moon => &ICON_MOON,
        }
    }

    /// The icon that fits a navigation row, button or palette command label.
    pub fn for_label(label: &str) -> Option<Self> {
        const ICONS: &[(IconName, &[&str])] = &[
            (IconName::Dashboard, &["Dashboard", "Go to Dashboard"]),
            (IconName::Workbench, &["Workbench", "Go to Workbench"]),
            (IconName::Library, &["Library", "Go to Library"]),
            (IconName::Studio, &["Goof Studio", "Go to Goof Studio"]),
            (IconName::Customize, &["customize ai", "go to customize ai"]),
            (
                IconName::Attention,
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
                IconName::Settings,
                &[
                    "Settings",
                    "Go to Settings",
                    "Open settings",
                    "Open updates",
                    "AI service",
                    "Open AI service",
                ],
            ),
            (IconName::Plus, &["+ new goof", "New goof"]),
            (
                IconName::Refresh,
                &["Refresh", "refresh the window", "Check again", "Probe"],
            ),
            (IconName::Reload, &["Reload the panels"]),
            (IconName::Play, &["Start", "Run"]),
            (IconName::Stop, &["Stop"]),
            (IconName::External, &["Open overlay"]),
            (IconName::Eye, &["Open preview"]),
            (IconName::ArrowUp, &["Send idea"]),
            (IconName::Copy, &["Copy URL"]),
            (IconName::Copy, &["edit a copy"]),
            (IconName::Check, &["Validate"]),
            (IconName::Check, &["Accept", "accept candidate", "Allow"]),
            (
                IconName::Close,
                &["Reject", "Deny", "rollback (withdraw)", "Withdraw"],
            ),
            (IconName::Retry, &["retry"]),
            (
                IconName::Import,
                &[
                    "Import goof",
                    "Install",
                    "Install update",
                    "Download update",
                ],
            ),
            (IconName::Export, &["Export"]),
            (
                IconName::External,
                &[
                    "Open",
                    "Open goof",
                    "open session",
                    "Open studio",
                    "open the library",
                ],
            ),
            (IconName::Sun, &["Toggle the appearance", "Light"]),
            (IconName::Moon, &["Dark"]),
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

/// A decorative line icon tinted with a colour; assistive technology skips it.
pub fn icon_color(name: IconName, size: f32, color: Color) -> El {
    rune::icon(name.glyph(), size).color(color).a11y_hidden()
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
    if let Some(name) = IconName::for_label(label) {
        out = out.child(icon_color(name, 16.0, ink));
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
    if let Some(name) = IconName::for_label(label) {
        out = out.child(icon_color(name, 16.0, ink));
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
    text_input(edit, MD).min_h(min_height)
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
    single_line(edit, UI, height)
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

/// The empty state of a list with a primary action.
pub fn empty_action(pal: &Pal, message: &str, action: El) -> El {
    col()
        .w_full()
        .min_w(0.0)
        .gap(10.0)
        .padding(32.0)
        .items_center()
        .child(
            text(message)
                .font(MD)
                .color(pal.text_muted)
                .min_w(0.0)
                .wrap(),
        )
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
    let icon = IconName::for_label(label);
    nav_row_inner(pal, icon, label, selected, hint, trailing)
}

/// A navigation row with an explicit leading icon.
pub fn nav_row_icon(
    pal: &Pal,
    icon: IconName,
    label: &str,
    selected: bool,
    hint: Option<&str>,
    trailing: Option<(&str, Tone)>,
) -> El {
    nav_row_inner(pal, Some(icon), label, selected, hint, trailing)
}

fn nav_row_inner(
    pal: &Pal,
    icon: Option<IconName>,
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
        .radius(ROW_RADIUS);
    if let Some(name) = icon {
        out = out.child(icon_color(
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
