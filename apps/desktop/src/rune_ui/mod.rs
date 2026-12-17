//! The native Rune UI: a bounded view-model rendered on the window thread, commands to `bridge`.

mod app;
#[allow(clippy::disallowed_types)]
mod bridge;
#[cfg(feature = "test-tooling")]
pub mod headless;
mod model;
mod panel_host;
mod screens;
pub(crate) mod shortcuts;
mod theme;
mod widgets;

use std::collections::HashMap;

use anyhow::{Context, Result};
use rune::{App, AppSpec, ColorScheme, Cx, El, Key, KeyEvent, TextEdit, Tx, Waker};
use serde_json::Value;

use crate::core::AppState;

pub use bridge::{Bridge, Command, Event, Level};
pub use model::{CoreCtx, Focus, Snapshot};
pub use panel_host::{PanelEntry, PanelHostStatus};
pub use screens::Screen;
pub use theme::Pal;

/// The size of the window the app opens with.
const WINDOW: (f32, f32) = (1280.0, 800.0);

/// Breakpoint below which the sidebar collapses into a top navigation strip.
pub const NARROW_WIDTH: f32 = 760.0;
/// Breakpoint below which pages drop fixed side columns and stack their content.
pub const COMPACT_WIDTH: f32 = 1040.0;
/// Breakpoint at which the three-column Customize layout fits comfortably.
pub const WIDE_WIDTH: f32 = 1240.0;

/// The responsive layout class derived from the window width.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Layout {
    pub width: f32,
}

impl Layout {
    /// Builds the layout for one window width.
    pub fn new(width: f32) -> Self {
        Self { width }
    }

    /// Whether the sidebar is replaced by a top navigation strip.
    pub fn narrow(self) -> bool {
        self.width < NARROW_WIDTH
    }

    /// Whether fixed side columns should collapse.
    pub fn compact(self) -> bool {
        self.width < COMPACT_WIDTH
    }

    /// Whether the full three-column Customize layout fits.
    pub fn wide(self) -> bool {
        self.width >= WIDE_WIDTH
    }

    /// Whether the left sidebar is shown.
    pub fn shows_sidebar(self) -> bool {
        !self.narrow()
    }

    /// Width of the left sidebar at this breakpoint.
    pub fn sidebar_width(self) -> f32 {
        if self.compact() {
            200.0
        } else {
            theme::SIDEBAR_W
        }
    }

    /// Width of the session list column while it is shown.
    pub fn sessions_width(self) -> f32 {
        if self.wide() { 240.0 } else { 200.0 }
    }

    /// Whether the session list is a column rather than a chip strip.
    pub fn shows_sessions_column(self) -> bool {
        !self.narrow()
    }

    /// Whether the approvals side pane is a column rather than a footer sheet.
    pub fn shows_side_pane(self) -> bool {
        self.wide()
    }

    /// Width of the approvals side pane while it is a column.
    pub fn side_pane_width(self) -> f32 {
        320.0
    }
}

/// A notice the window shows on top of the page.
#[derive(Debug, Clone)]
pub struct Toast {
    pub level: Level,
    pub title: String,
    pub detail: String,
}

/// The state of the window: the view-model, the route and the text fields.
pub struct Ui {
    pub bridge: Bridge,
    pub snapshot: Snapshot,
    pub screen: Screen,
    /// The palette the command palette searches.
    pub palette: bool,
    pub palette_query: TextEdit,
    /// The composer of the agent session.
    pub composer: TextEdit,
    /// The input of a panel node the tree did not declare.
    pub panel_blank: TextEdit,
    /// The inputs of the panel nodes, keyed by panel and node.
    pub panel_inputs: HashMap<String, TextEdit>,
    /// The inputs of the pages, keyed by field name.
    pub inputs: HashMap<String, TextEdit>,
    /// What the worker asks the window to show.
    pub toast: Option<Toast>,
    /// What the window looks at.
    pub focus: Focus,
}

impl Ui {
    /// Builds the window state around a started bridge.
    pub fn new(bridge: Bridge) -> Self {
        Self {
            bridge,
            snapshot: Snapshot::default(),
            screen: Screen::Dashboard,
            palette: false,
            palette_query: TextEdit::default(),
            composer: TextEdit::default(),
            panel_blank: TextEdit::default(),
            panel_inputs: HashMap::new(),
            inputs: HashMap::from([
                ("library.search".to_string(), TextEdit::default()),
                ("library.importPath".to_string(), TextEdit::default()),
                ("extensions.path".to_string(), TextEdit::default()),
                ("twitch.identity".to_string(), TextEdit::default()),
                ("obs.url".to_string(), TextEdit::default()),
                ("obs.password".to_string(), TextEdit::default()),
                ("server.url".to_string(), TextEdit::default()),
                ("budget.llm".to_string(), TextEdit::default()),
                ("budget.tts".to_string(), TextEdit::default()),
                ("llm.key".to_string(), TextEdit::default()),
                ("tts.key".to_string(), TextEdit::default()),
            ]),
            toast: None,
            focus: Focus::default(),
        }
    }

    /// The appearance the page paints: the stored choice, or the system one.
    pub fn dark(&self, system_dark: bool) -> bool {
        match self.snapshot.profile.theme.as_str() {
            "dark" => true,
            "light" => false,
            _ => system_dark,
        }
    }

    /// Sends one command to the worker.
    pub fn send(&mut self, command: Command) {
        self.bridge.send(command);
    }

    /// Switches between the dark and the light appearance.
    pub fn toggle_theme(&mut self) {
        let next = match self.snapshot.profile.theme.as_str() {
            "dark" => "light",
            "light" => "dark",
            _ => "dark",
        };
        self.set_theme(next);
    }

    /// Opens a page and closes the palette.
    pub fn goto(&mut self, screen: Screen) {
        self.screen = screen;
        self.palette = false;
    }

    /// Stores the appearance and tells the worker to persist it.
    pub fn set_theme(&mut self, value: &str) {
        self.snapshot.profile.theme = value.to_string();
        self.send(Command::SetTheme(value.to_string()));
    }

    /// The input of one page field.
    pub fn input(&self, key: &str) -> &TextEdit {
        self.inputs.get(key).unwrap_or(&self.panel_blank)
    }

    /// The input of one page field, created on first use.
    pub fn input_mut(&mut self, key: &str) -> &mut TextEdit {
        self.inputs.entry(key.to_string()).or_default()
    }

    /// The text of one page field.
    pub fn input_text(&self, key: &str) -> String {
        self.inputs
            .get(key)
            .map(|edit| edit.text.clone())
            .unwrap_or_default()
    }

    /// The input of one panel node.
    pub fn panel_input(&self, key: &str) -> Option<&TextEdit> {
        self.panel_inputs.get(key)
    }

    /// The display label of one configured shortcut.
    pub fn shortcut_label(&self, key: &str) -> String {
        shortcuts::label_for(&self.snapshot.profile.shortcuts, key)
    }

    /// The input of one panel node, created on first use.
    pub fn panel_input_mut(&mut self, key: &str) -> &mut TextEdit {
        self.panel_inputs.entry(key.to_string()).or_default()
    }

    /// The text of one panel node input.
    pub fn panel_input_text(&self, key: &str) -> String {
        self.panel_inputs
            .get(key)
            .map(|edit| edit.text.clone())
            .unwrap_or_else(|| self.panel_blank.text.clone())
    }

    /// Queues the action of a panel node; the worker asks the gate first.
    pub fn dispatch_panel_action(
        &mut self,
        panel_id: &str,
        action_id: &str,
        payload: Option<Value>,
    ) {
        self.send(Command::PanelAction {
            panel_id: panel_id.to_string(),
            action_id: action_id.to_string(),
            payload,
        });
    }
}

/// Drains the worker events into the window state.
fn poll(state: &mut Ui, _now: f64, _tx: &mut Tx) -> bool {
    let mut changed = false;
    for event in state.bridge.drain() {
        match event {
            Event::Snapshot(snapshot) => {
                state.snapshot = *snapshot;
                seed_fields(state);
                changed = true;
            }
            Event::Notice {
                level,
                title,
                detail,
            } => {
                state.toast = Some(Toast {
                    level,
                    title,
                    detail,
                });
                changed = true;
            }
        }
    }
    changed
}

/// Fills the fields of the pages the first time the worker reports their values.
fn seed_fields(state: &mut Ui) {
    fn seed(inputs: &mut HashMap<String, TextEdit>, key: &str, value: String) {
        if value.is_empty() {
            return;
        }
        let empty = inputs
            .get(key)
            .map(|edit| edit.text.is_empty())
            .unwrap_or(true);
        if empty {
            inputs.insert(key.to_string(), TextEdit::new(value));
        }
    }
    let integrations = &state.snapshot.integrations;
    seed(&mut state.inputs, "obs.url", integrations.obs.url.clone());
    seed(
        &mut state.inputs,
        "server.url",
        integrations.server.url.clone(),
    );
    seed(
        &mut state.inputs,
        "twitch.identity",
        integrations.twitch.identity.clone(),
    );
    if integrations.llm.budget > 0.0 {
        seed(
            &mut state.inputs,
            "budget.llm",
            format!("{:.2}", integrations.llm.budget),
        );
    }
    if integrations.tts.budget > 0.0 {
        seed(
            &mut state.inputs,
            "budget.tts",
            format!("{:.2}", integrations.tts.budget),
        );
    }
    let shortcuts = state.snapshot.profile.shortcuts.clone();
    for row in &shortcuts {
        seed(&mut state.inputs, &row.key, row.value.clone());
    }
}

/// Hands the worker the waker that wakes the window when new data arrives.
fn setup(state: &mut Ui, waker: Waker) {
    state.bridge.set_waker(waker);
    state.send(Command::Refresh);
}

/// The shortcuts of the window.
fn on_key(state: &mut Ui, event: &KeyEvent, tx: &mut Tx) -> bool {
    if event.key == Key::Escape {
        if state.palette {
            state.palette = false;
            return true;
        }
        if state.toast.is_some() {
            state.toast = None;
            return true;
        }
        return false;
    }
    let rows = state.snapshot.profile.shortcuts.clone();
    if shortcuts::matches(&rows, shortcuts::KEY_SHORTCUT_PALETTE, event, tx) {
        state.palette = !state.palette;
        return true;
    }
    if shortcuts::matches(&rows, shortcuts::KEY_SHORTCUT_NEW_GOOF, event, tx) {
        state.goto(Screen::Customize);
        state.send(Command::SessionCreate {
            title: "New session".to_string(),
        });
        return true;
    }
    if shortcuts::matches(&rows, shortcuts::KEY_SHORTCUT_CUSTOMIZE, event, tx) {
        state.goto(Screen::Customize);
        return true;
    }
    if shortcuts::matches(&rows, shortcuts::KEY_SHORTCUT_SETTINGS, event, tx) {
        state.goto(Screen::Settings);
        return true;
    }
    if shortcuts::matches(&rows, shortcuts::KEY_SHORTCUT_QUIT, event, tx) {
        tx.quit();
        return true;
    }
    false
}

/// The view of the window.
fn view(state: &Ui, cx: &mut Cx<Ui>) -> El {
    app::view(state, cx)
}

/// Starts the native window over the already initialized app state.
pub async fn run_native(state: AppState) -> Result<()> {
    let state_for_ctx = state.clone();
    // The view model opens on a worker thread; the window thread never touches the database.
    let ctx = tokio::task::spawn_blocking(move || CoreCtx::from_state(&state_for_ctx))
        .await
        .context("the view context did not open")?;
    let bridge = Bridge::start(&tokio::runtime::Handle::current(), state, ctx);
    let state = Ui::new(bridge);
    let spec = AppSpec {
        setup: Some(setup),
        poll: Some(poll),
        on_key: Some(on_key),
        ..AppSpec::without_init("Goofs Factory", WINDOW, view)
    };
    let app = App::new(spec)
        .init(|| state)
        .args(Vec::new())
        .color_scheme(ColorScheme::System)
        .titlebar(rune::Titlebar::new(app::titlebar_height()))
        .chrome(rune::Chrome {
            full_size_content: true,
            traffic_lights: Some((20.0, 25.0)),
            drag_regions: true,
        });
    app.try_run()
        .map_err(|error| anyhow::anyhow!("the native window failed: {error}"))
}
