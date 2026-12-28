use std::cell::Cell;
use std::collections::HashMap;
use std::fmt::{Display, Write};
use std::sync::LazyLock;

pub use crate::core::UI_LANGUAGE as KEY;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Language {
    #[default]
    English,
    Russian,
}

impl Language {
    pub const ALL: [Self; 2] = [Self::English, Self::Russian];

    pub fn from_code(code: &str) -> Self {
        Self::ALL
            .into_iter()
            .find(|lang| lang.code() == code)
            .unwrap_or_default()
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::English => "en",
            Self::Russian => "ru",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::English => "English",
            Self::Russian => "Русский",
        }
    }
}

static RU: LazyLock<HashMap<String, String>> = LazyLock::new(|| {
    let mut messages = HashMap::new();
    for source in [
        include_str!("locales/ru/common.json"),
        include_str!("locales/ru/shell.json"),
        include_str!("locales/ru/workspace.json"),
        include_str!("locales/ru/activity.json"),
        include_str!("locales/ru/settings.json"),
        include_str!("locales/ru/studio.json"),
        include_str!("locales/ru/configure.json"),
        include_str!("locales/ru/library.json"),
        include_str!("locales/ru/workbench.json"),
        include_str!("locales/ru/feedback.json"),
    ] {
        match serde_json::from_str::<HashMap<String, String>>(source) {
            Ok(part) => messages.extend(part),
            Err(error) => tracing::error!(%error, "invalid translation catalog"),
        }
    }
    messages
});

// Scope lookups to this window's synchronous render, including nested palette searches.
thread_local! {
    static CURRENT: Cell<Language> = const { Cell::new(Language::English) };
}

pub fn with_language<T>(language: Language, render: impl FnOnce() -> T) -> T {
    let previous = CURRENT.replace(language);
    let result = render();
    CURRENT.set(previous);
    result
}

pub fn tr(source: &str) -> &str {
    match CURRENT.get() {
        Language::English => source,
        Language::Russian => RU.get(source).map_or(source, String::as_str),
    }
}

pub fn counted(n: u64, one: &'static str, few: &'static str, many: &'static str) -> &'static str {
    let source = match CURRENT.get() {
        Language::English if n == 1 => one,
        Language::English => few,
        Language::Russian if (11..=14).contains(&(n % 100)) => many,
        Language::Russian => match n % 10 {
            1 => one,
            2..=4 => few,
            _ => many,
        },
    };
    tr(source)
}

// Substitute only template slots; braces inside a viewer or file name are literal data.
pub fn message(source: &str, values: &[&dyn Display]) -> String {
    let mut rest = tr(source);
    let mut out = String::new();
    for value in values {
        let Some((prefix, slot)) = rest.split_once('{') else {
            break;
        };
        let Some((_, suffix)) = slot.split_once('}') else {
            break;
        };
        out.push_str(prefix);
        let _ = write!(out, "{value}");
        rest = suffix;
    }
    out.push_str(rest);
    out
}
