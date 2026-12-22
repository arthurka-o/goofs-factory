//! Configurable keyboard shortcuts stored as settings values.

use rune::{KeyEvent, Keybind, Tx};

use super::model::{CoreCtx, ShortcutRow};

pub const KEY_SHORTCUT_PALETTE: &str = "ui.shortcut.palette";
pub const KEY_SHORTCUT_NEW_GOOF: &str = "ui.shortcut.newGoof";
pub const KEY_SHORTCUT_SETTINGS: &str = "ui.shortcut.settings";
pub const KEY_SHORTCUT_QUIT: &str = "ui.shortcut.quit";

/// Stable chords assigned to eligible panel action buttons.
pub const PANEL_SHORTCUT_SPECS: [&str; 10] = [
    "mod+1", "mod+2", "mod+3", "mod+4", "mod+5", "mod+6", "mod+7", "mod+8", "mod+9", "mod+0",
];

struct Def {
    key: &'static str,
    label: &'static str,
    default: &'static str,
}

pub const KEY_SIDEBAR: &str = "ui.shortcut.sidebar";
const DEFS: &[Def] = &[
    Def {
        key: KEY_SIDEBAR,
        label: "Toggle sidebar",
        default: "mod+b",
    },
    Def {
        key: KEY_SHORTCUT_PALETTE,
        label: "Command palette",
        default: "mod+k",
    },
    Def {
        key: KEY_SHORTCUT_NEW_GOOF,
        label: "New goof",
        default: "mod+n",
    },
    Def {
        key: KEY_SHORTCUT_SETTINGS,
        label: "Settings",
        default: "mod+,",
    },
    Def {
        key: KEY_SHORTCUT_QUIT,
        label: "Quit",
        default: "mod+q",
    },
];

fn def(key: &str) -> Option<&'static Def> {
    DEFS.iter().find(|def| def.key == key)
}

fn parse_or_default(value: Option<&str>, fallback: &str) -> Keybind {
    value
        .and_then(|raw| raw.trim().parse::<Keybind>().ok())
        .unwrap_or_else(|| fallback.parse().expect("default shortcut parses"))
}

/// Whether a settings key is one of the shortcut bindings.
pub fn is_shortcut_key(key: &str) -> bool {
    def(key).is_some()
}

/// Whether a settings value parses as one or more key chords.
pub fn valid(value: &str) -> bool {
    value.trim().parse::<Keybind>().is_ok()
}

/// Resolves all shortcut rows from the profile settings.
pub fn rows(ctx: &CoreCtx) -> Vec<ShortcutRow> {
    DEFS.iter()
        .map(|def| {
            let raw = ctx
                .setting(def.key)
                .unwrap_or_else(|| def.default.to_string());
            let parsed = raw.trim().parse::<Keybind>();
            let valid = parsed.is_ok();
            let display = parsed
                .unwrap_or_else(|_| def.default.parse().expect("default shortcut parses"))
                .label();
            ShortcutRow {
                key: def.key.to_string(),
                label: def.label.to_string(),
                value: raw,
                display,
                default_value: def.default.to_string(),
                valid,
            }
        })
        .collect()
}

/// The display label of one configured shortcut.
pub fn label_for(rows: &[ShortcutRow], key: &str) -> String {
    rows.iter()
        .find(|row| row.key == key)
        .map(|row| row.display.clone())
        .unwrap_or_default()
}

/// Whether a key event matches one configured shortcut.
pub fn matches(rows: &[ShortcutRow], key: &str, event: &KeyEvent, tx: &Tx) -> bool {
    let Some(def) = def(key) else {
        return false;
    };
    let value = rows
        .iter()
        .find(|row| row.key == key)
        .map(|row| row.value.as_str());
    parse_or_default(value, def.default).matches_tx(event, tx)
}
