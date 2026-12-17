//! The pages of the window.

mod attention;
mod customize;
mod dashboard;
mod library;
mod obs;
mod settings;
mod studio;

use rune::El;

use super::{Layout, Pal, Ui};
pub use settings::SettingsPage;

/// The page the window shows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Screen {
    Dashboard,
    Library,
    Studio,
    Customize,
    Attention,
    Settings,
}

impl Screen {
    /// The name of the page in the sidebar.
    pub fn label(self) -> &'static str {
        match self {
            Screen::Dashboard => "Dashboard",
            Screen::Library => "Library",
            Screen::Studio => "Goof Studio",
            Screen::Customize => "Customize AI",
            Screen::Attention => "Needs attention",
            Screen::Settings => "Settings",
        }
    }

    /// The shortcut the page answers to.
    pub fn hint(self) -> &'static str {
        match self {
            Screen::Dashboard => "",
            Screen::Library => "",
            Screen::Studio => "",
            Screen::Customize => "\u{2318}/",
            Screen::Attention => "",
            Screen::Settings => "\u{2318},",
        }
    }
}

/// The page under the current route.
pub fn view(state: &Ui, pal: &Pal, layout: Layout) -> El {
    let page = match state.screen {
        Screen::Dashboard => dashboard::view(state, pal, layout),
        Screen::Library => library::view(state, pal, layout),
        Screen::Studio => studio::view(state, pal, layout),
        Screen::Customize => customize::view(state, pal, layout),
        Screen::Attention => attention::view(state, pal, layout),
        Screen::Settings => settings::view(state, pal, layout),
    };
    page.key(state.screen.label())
}
