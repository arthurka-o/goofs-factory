//! OpenCode v2 design tokens: colours, type roles, spacing and radii.
//! Values come from docs/OpenCode Design Reference.md and Tokens.json.
#![allow(dead_code)]

use rune::{Color, TextStyle};

/// Titlebar height on Windows and Linux.
pub const TITLEBAR_H: f32 = 44.0;
/// Sidebar width of the shell.
pub const SIDEBAR_W: f32 = 240.0;
pub const SIDEBAR_MIN_W: f32 = 136.0;
pub const SIDEBAR_MAX_W: f32 = 640.0;
/// Height of a sidebar, list and menu row.
pub const ROW_H: f32 = 28.0;
/// Height of a two-line sidebar row.
pub const ROW_H_TWO_LINE: f32 = 45.0;
/// Height of a pane header.
pub const HEADER_H: f32 = 48.0;
/// Inset of the main panel inside the shell.
pub const PANEL_INSET: f32 = 8.0;
pub const MAIN_RADIUS: f32 = 10.0;
pub const CARD_RADIUS: f32 = 8.0;
pub const ROW_RADIUS: f32 = 6.0;
pub const DIALOG_RADIUS: f32 = 12.0;
pub const COMPOSER_RADIUS: f32 = 10.0;
pub const RAIL_W: f32 = 256.0;
/// Width of the session text column.
pub const SESSION_W: f32 = 696.0;
pub const SESSION_SIDE: f32 = 24.0;
/// Width of the composer dock, twelve points wider on each side than the text column.
pub const DOCK_W: f32 = 720.0;
pub const DOCK_INSET: f32 = 12.0;
pub const SIDE_PANE_MIN_W: f32 = 320.0;
pub const BUBBLE_MAX_W: f32 = 570.5;
pub const GRID_MAX_W: f32 = 1056.0;
pub const PALETTE_W: f32 = 680.0;
pub const PALETTE_H: f32 = 600.0;
pub const TOAST_W: f32 = 320.0;

/// Controls, tabs, menu rows and sidebar rows: 13 / 16 · 440 · -0.04.
pub const UI: TextStyle = TextStyle::new(13.0, 440.0).lh(16.0).tracking(-0.04);
/// Labels, row titles and button text: 13 / 16 · 530 · -0.04.
pub const UI_MED: TextStyle = TextStyle::new(13.0, 530.0).lh(16.0).tracking(-0.04);
/// Section labels and compact meta: 12 / 16 · 440.
pub const UI_SMALL: TextStyle = TextStyle::new(12.0, 440.0).lh(16.0);
/// Assistant prose: 14 / 22.4 · 440.
pub const MD: TextStyle = TextStyle::new(14.0, 440.0).lh(22.4);
/// User prompt bubble: 14 / 21 · 440.
pub const BUBBLE: TextStyle = TextStyle::new(14.0, 440.0).lh(21.0);
pub const H1: TextStyle = TextStyle::new(17.0, 600.0).lh(24.0);
pub const H2: TextStyle = TextStyle::new(15.0, 600.0).lh(24.0);
pub const H3: TextStyle = TextStyle::new(13.0, 600.0).lh(20.0);
/// Code and tool output: 13 / 20 · mono 440 · -0.04.
pub const CODE: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0).tracking(-0.04).mono();
/// Keycaps and badges: 11 / 11 · 530.
pub const BADGE: TextStyle = TextStyle::new(11.0, 530.0).lh(11.0);
pub const DIALOG_TITLE: TextStyle = TextStyle::new(15.0, 530.0).lh(20.0).tracking(-0.13);
/// Popover and palette group headers: 12 / 18 · 440.
pub const GROUP: TextStyle = TextStyle::new(12.0, 440.0).lh(18.0);

fn c(value: &str) -> Color {
    rune::hex(value).unwrap_or(Color::srgb_u8(0, 0, 0))
}

/// One appearance of the OpenCode v2 token set. The single chrome accent is OpenCode blue
/// `#3b5cf6` in both themes; the old brand green is not part of the chrome palette.
#[derive(Clone, Copy, Debug)]
pub struct Pal {
    pub dark: bool,
    pub bg_base: Color,
    pub bg_deep: Color,
    pub layer1: Color,
    pub layer2: Color,
    pub layer3: Color,
    pub layer4: Color,
    pub contrast: Color,
    pub inverse: Color,
    pub button_neutral: Color,
    pub accent: Color,
    pub text: Color,
    pub text_muted: Color,
    pub text_faint: Color,
    pub text_accent: Color,
    pub text_accent_hover: Color,
    pub text_inverse: Color,
    pub text_contrast: Color,
    pub icon_base: Color,
    pub icon_muted: Color,
    pub icon_faint: Color,
    pub border_muted: Color,
    pub border_base: Color,
    pub border_strong: Color,
    pub border_focus: Color,
    pub hover: Color,
    pub pressed: Color,
    pub scrim: Color,
    pub success_bg: Color,
    pub success_fg: Color,
    pub success_border: Color,
    pub warning_bg: Color,
    pub warning_fg: Color,
    pub warning_border: Color,
    pub danger_bg: Color,
    pub danger_fg: Color,
    pub danger_border: Color,
    pub info_bg: Color,
    pub info_fg: Color,
    pub info_border: Color,
}

impl Pal {
    /// The token set of one appearance.
    pub fn new(dark: bool) -> Self {
        if dark {
            Self {
                dark: true,
                bg_base: c("#161616"),
                bg_deep: c("#080808"),
                layer1: c("#242424"),
                layer2: c("#2e2e2e"),
                layer3: c("#3a3a3a"),
                layer4: c("#5c5c5c"),
                contrast: c("#5c5c5c"),
                inverse: c("#ffffff"),
                button_neutral: c("#ffffff0f"),
                accent: c("#3b5cf6"),
                text: c("#fafafa"),
                text_muted: c("#aeaeae"),
                text_faint: c("#808080"),
                text_accent: c("#a2bcff"),
                text_accent_hover: c("#c3d4fd"),
                text_inverse: c("#161616"),
                text_contrast: c("#ffffff"),
                icon_base: c("#dbdbdb"),
                icon_muted: c("#808080"),
                icon_faint: c("#5c5c5c"),
                border_muted: c("#ffffff14"),
                border_base: c("#ffffff1a"),
                border_strong: c("#ffffff33"),
                border_focus: c("#a2bcff"),
                hover: c("#ffffff0f"),
                pressed: c("#ffffff1a"),
                scrim: c("#00000099"),
                success_bg: c("#14361d"),
                success_fg: c("#6bd586"),
                success_border: c("#1d783c"),
                warning_bg: c("#4b4025"),
                warning_fg: c("#f2cf76"),
                warning_border: c("#ac8833"),
                danger_bg: c("#461516"),
                danger_fg: c("#f17471"),
                danger_border: c("#97252b"),
                info_bg: c("#021945"),
                info_fg: c("#7698fd"),
                info_border: c("#2c47c8"),
            }
        } else {
            Self {
                dark: false,
                bg_base: c("#ffffff"),
                bg_deep: c("#fafafa"),
                layer1: c("#fafafa"),
                layer2: c("#f2f2f2"),
                layer3: c("#eeeeee"),
                layer4: c("#dbdbdb"),
                contrast: c("#242424"),
                inverse: c("#161616"),
                button_neutral: c("#ffffff"),
                accent: c("#3b5cf6"),
                text: c("#161616"),
                text_muted: c("#5c5c5c"),
                text_faint: c("#808080"),
                text_accent: c("#3b5cf6"),
                text_accent_hover: c("#0b34f4"),
                text_inverse: c("#ffffff"),
                text_contrast: c("#ffffff"),
                icon_base: c("#3a3a3a"),
                icon_muted: c("#808080"),
                icon_faint: c("#aeaeae"),
                border_muted: c("#00000014"),
                border_base: c("#0000001a"),
                border_strong: c("#00000033"),
                border_focus: c("#7698fd"),
                hover: c("#0000000a"),
                pressed: c("#00000014"),
                scrim: c("#00000066"),
                success_bg: c("#e7f9ea"),
                success_fg: c("#198b43"),
                success_border: c("#b8e9c1"),
                warning_bg: c("#fefaec"),
                warning_fg: c("#cb9f34"),
                warning_border: c("#f7e5b5"),
                danger_bg: c("#fceceb"),
                danger_fg: c("#b82d35"),
                danger_border: c("#f2bbb7"),
                info_bg: c("#ecf1fe"),
                info_fg: c("#3250df"),
                info_border: c("#c3d4fd"),
            }
        }
    }
}

/// The tone of a badge, a status dot, a text run or a panel node.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Tone {
    #[default]
    Default,
    Muted,
    Accent,
    Success,
    Warning,
    Danger,
    Info,
}

impl Tone {
    /// The tone a panel node or a status string names.
    pub fn parse(value: &str) -> Self {
        match value {
            "muted" | "faint" | "secondary" => Tone::Muted,
            "accent" | "primary" => Tone::Accent,
            "success" | "ok" | "live" | "good" => Tone::Success,
            "warning" | "warn" | "pending" => Tone::Warning,
            "danger" | "error" | "failed" => Tone::Danger,
            "info" => Tone::Info,
            _ => Tone::Default,
        }
    }

    /// The short label a badge of the tone reads.
    pub fn label(self) -> &'static str {
        match self {
            Tone::Default => "Default",
            Tone::Muted => "Muted",
            Tone::Accent => "Accent",
            Tone::Success => "Ready",
            Tone::Warning => "Pending",
            Tone::Danger => "Error",
            Tone::Info => "Info",
        }
    }

    /// Foreground colour of the tone.
    pub fn fg(self, pal: &Pal) -> Color {
        match self {
            Tone::Default => pal.text,
            Tone::Muted => pal.text_muted,
            Tone::Accent => pal.text_accent,
            Tone::Success => pal.success_fg,
            Tone::Warning => pal.warning_fg,
            Tone::Danger => pal.danger_fg,
            Tone::Info => pal.info_fg,
        }
    }

    /// Wash behind the tone.
    pub fn bg(self, pal: &Pal) -> Color {
        match self {
            Tone::Default => pal.layer2,
            Tone::Muted => pal.layer1,
            Tone::Accent => pal.info_bg,
            Tone::Success => pal.success_bg,
            Tone::Warning => pal.warning_bg,
            Tone::Danger => pal.danger_bg,
            Tone::Info => pal.info_bg,
        }
    }

    /// Border colour of the tone.
    pub fn border(self, pal: &Pal) -> Color {
        match self {
            Tone::Default => pal.border_base,
            Tone::Muted => pal.border_muted,
            Tone::Accent => pal.info_border,
            Tone::Success => pal.success_border,
            Tone::Warning => pal.warning_border,
            Tone::Danger => pal.danger_border,
            Tone::Info => pal.info_border,
        }
    }
}
