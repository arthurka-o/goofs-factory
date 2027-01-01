//! The native Rune UI: a bounded view-model rendered on the window thread, commands to `bridge`.

mod alerts;
mod app;
mod beta;
#[allow(clippy::disallowed_types)]
mod bridge;
mod cards;
mod changelog;
mod feedback;
#[cfg(feature = "test-tooling")]
pub mod headless;
mod i18n;
mod launch;
mod model;
mod palette;
mod panel_actions;
mod panel_host;
mod placement;
mod preview;
mod rating;
mod reports;
mod screens;
pub(crate) mod shortcuts;
mod surface;
mod theme;
mod widgets;

use std::collections::HashMap;
use std::time::Duration;

use anyhow::{Context, Result};
use rune::{
    App, AppSpec, ColorScheme, Cx, El, Image, ImageCache, Key, KeyEvent, TextEdit, Tx, Waker,
};
use serde_json::Value;

use crate::core::AppState;

pub use bridge::{Bridge, Command, Event, Level};
pub use model::{CoreCtx, CreationRow, Focus, Snapshot};
pub use panel_host::{PanelEntry, PanelHostStatus, PanelTarget};
pub(crate) use preview::shutdown_previews;
pub use screens::{Screen, SettingsPage};
pub use theme::Pal;

/// The size of the window the app opens with.
const WINDOW: (f32, f32) = (1280.0, 800.0);
const APP_ICON: &[u8] = include_bytes!("../../../../assets/icons/256.png");

const SIGN_IN_TITLE: &str = "Sign in to your Goofs Factory account";

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Layout {
    pub width: f32,
    pub height: f32,
    live_row: bool,
}

impl Layout {
    pub fn narrow(self) -> bool {
        self.width < 760.
    }
    pub fn compact(self) -> bool {
        self.width < 1040.
    }

    pub fn inset(self) -> f32 {
        let pad = match self.width {
            w if w <= 369. => 13.,
            w if w <= 730. => 18.,
            w if w <= 1060. => 24.,
            w if w >= 1450. => 56.,
            w => (w * 0.038).clamp(22., 60.),
        };
        pad.max((self.width - 1320.) / 2.)
    }

    pub fn surface_width(self) -> f32 {
        (self.width - self.inset() * 2.).max(0.)
    }

    fn bar_height(self) -> f32 {
        if self.width <= 730. {
            50.
        } else if self.height <= 735. {
            48.
        } else if self.width >= 1450. {
            60.
        } else {
            56.
        }
    }

    pub fn nav_height(self) -> f32 {
        self.bar_height() + 1. + if self.live_row { 44. } else { 0. }
    }

    pub fn page_height(self) -> f32 {
        (self.height - self.nav_height()).max(0.)
    }
}

/// The action a toast can offer beside its dismiss control.
#[derive(Debug, Clone)]
pub enum ToastActionKind {
    Command(Command),
    Goto(Screen),
    GotoSettings(SettingsPage),
}

/// One optional action of a toast.
#[derive(Debug, Clone)]
pub struct ToastAction {
    pub label: String,
    pub kind: ToastActionKind,
}

/// A notice the window shows in the bottom-right stack.
#[derive(Debug, Clone)]
pub struct Toast {
    pub id: u64,
    pub level: Level,
    pub title: String,
    pub detail: String,
    pub created_at: f64,
    pub action: Option<ToastAction>,
}

/// A destructive action that waits for the user to confirm it.
#[derive(Debug, Clone)]
pub struct Confirm {
    pub title: String,
    pub body: String,
    pub confirm_label: String,
    pub action_key: String,
    pub command: Command,
}

/// One command that is in flight or briefly locked against a double click.
#[derive(Debug, Clone)]
pub struct PendingAction {
    pub started_at: f64,
    pub settled: bool,
}

/// How long a completed command stays locked against a repeated click.
const PENDING_HOLD: f64 = 0.45;
/// How long an unanswered command stays pending before the timeout clears it.
const PENDING_TIMEOUT: f64 = 15.0;
/// How long a toast stays before it expires.
const TOAST_TTL: f64 = 10.0;
/// Most toasts the stack keeps at once.
const TOAST_LIMIT: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Workspace {
    Configure,
    Rehearse,
    Live,
}

/// The state of the window: the view-model, the route and the text fields.
pub struct Ui {
    preview: preview::Preview,
    pub bridge: Bridge,
    pub snapshot: Snapshot,
    pub screen: Screen,
    pub workspace: Workspace,
    pub show_live_chat: bool,
    studio_sheet: Option<screens::Sheet>,
    pub return_mode: Workspace,
    pub onboarding: bool,
    picker: Option<placement::Picker>,
    simulation: placement::Simulation,
    practice_stopped: bool,
    shown_practice: Option<String>,
    template: Option<[Image; 2]>,
    pub slider_drag: Option<(String, f64)>,
    /// Whether the command palette is open.
    pub palette: bool,
    /// Whether the titlebar alerts popover is open.
    pub alerts_open: bool,
    /// The query of the command palette.
    pub palette_query: TextEdit,
    /// The selected row of the command palette.
    pub palette_selected: usize,
    /// The create-a-goof prompt of the Dashboard.
    pub dashboard_prompt: TextEdit,
    /// The title of the goof currently being created, while the first snapshot is pending.
    pub creating_title: Option<String>,
    /// The input of a panel node the tree did not declare.
    pub panel_blank: TextEdit,
    /// The inputs of the panel nodes, keyed by panel and node.
    pub panel_inputs: HashMap<String, TextEdit>,
    /// The inputs of the pages, keyed by field name.
    pub inputs: HashMap<String, TextEdit>,
    notes: changelog::Notes,
    feedback: Option<feedback::Draft>,
    rating: Option<rating::dialog::Draft>,
    /// The notices the window shows, oldest first.
    pub toasts: Vec<Toast>,
    /// The confirmation the window waits on.
    pub confirm: Option<Confirm>,
    /// The commands in flight or briefly locked against a repeated click.
    pub pending: HashMap<String, PendingAction>,
    /// The clock of the last poll, in seconds.
    pub now: f64,
    pub code_copied_until: Option<f64>,
    /// The next toast id.
    next_toast_id: u64,
    /// The validation error of the library import path.
    pub import_error: Option<String>,
    /// Whether the Library import form is open.
    pub library_import_open: bool,
    library_menu: Option<screens::LibraryMenu>,
    pub media_open: bool,
    pub editing_media: Option<String>,
    /// What the window looks at.
    pub focus: Focus,
    pub settings_page: SettingsPage,
    pub settings_top: f32,
    pub settings_menu: bool,
    /// Whether the Settings TTS page shows the model catalog.
    pub tts_catalog_open: bool,
    /// How the local TTS catalog is sorted.
    pub tts_sort: model::TtsSort,
    pub runs_open: bool,
    pub integrations_open: bool,
    /// The goof whose rename field is open.
    pub renaming_goof: Option<String>,
    /// The history entry selected on the Workbench.
    pub workbench_selected: Option<String>,
    pub workbench: screens::workbench::Workbench,
    /// Decodes candidate preview screenshots off the window thread.
    pub image_cache: Option<ImageCache>,
    pub panel_images: HashMap<std::path::PathBuf, Image>,
    /// Decoded thumbnails of candidate preview screenshots, keyed by file path.
    pub preview_images: HashMap<String, Image>,
}

impl Ui {
    /// Builds the window state around a started bridge.
    pub fn new(bridge: Bridge, language: i18n::Language) -> Self {
        let mut snapshot = Snapshot::default();
        snapshot.profile.language = language;
        Self {
            preview: preview::Preview::default(),
            bridge,
            snapshot,
            screen: Screen::Dashboard,
            workspace: Workspace::Rehearse,
            show_live_chat: false,
            studio_sheet: None,
            return_mode: Workspace::Rehearse,
            onboarding: false,
            picker: None,
            simulation: Default::default(),
            practice_stopped: false,
            shown_practice: None,
            template: None,
            slider_drag: None,

            palette: false,
            alerts_open: false,
            palette_query: TextEdit::default(),
            palette_selected: 0,
            dashboard_prompt: TextEdit::default(),
            creating_title: None,
            panel_blank: TextEdit::default(),
            panel_inputs: HashMap::new(),
            notes: Default::default(),
            feedback: None,
            rating: None,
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
                ("model.llm".to_string(), TextEdit::default()),
                ("model.tts".to_string(), TextEdit::default()),
                ("llm.key".to_string(), TextEdit::default()),
                ("tts.key".to_string(), TextEdit::default()),
            ]),
            toasts: Vec::new(),
            confirm: None,
            pending: HashMap::new(),
            now: 0.0,
            code_copied_until: None,
            next_toast_id: 1,
            import_error: None,
            library_import_open: false,
            library_menu: None,
            media_open: false,
            editing_media: None,
            focus: Focus::default(),
            settings_page: SettingsPage::General,
            settings_top: 0.,
            settings_menu: false,
            tts_catalog_open: false,
            tts_sort: model::TtsSort::Resources,
            runs_open: false,
            integrations_open: false,
            renaming_goof: None,
            workbench_selected: None,
            workbench: Default::default(),
            image_cache: None,
            panel_images: HashMap::new(),
            preview_images: HashMap::new(),
        }
    }

    /// The decoded preview screenshot loaded for one path.
    pub fn preview_image(&self, path: &str) -> Option<&Image> {
        self.preview_images.get(path)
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
    pub fn send(&mut self, mut command: Command) {
        reports::record(&command);
        if let Command::SubmitReport(report) = &mut command {
            report
                .account
                .clone_from(&self.snapshot.integrations.server.account_id);
        }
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

    /// Opens the command palette with a clean query and its first row selected.
    pub fn open_palette(&mut self) {
        self.alerts_open = false;
        self.integrations_open = false;
        self.runs_open = false;
        self.palette = true;
        self.palette_query = TextEdit::default();
        self.palette_selected = 0;
    }

    /// Closes the command palette and clears its transient query.
    pub fn close_palette(&mut self) {
        self.palette = false;
        self.palette_query = TextEdit::default();
        self.palette_selected = 0;
    }

    /// Opens a page and closes the palette.
    pub fn goto(&mut self, screen: Screen) {
        if self.screen == Screen::Studio && screen != Screen::Studio {
            self.discard_setup();
        }
        if screen != Screen::Workbench
            && self
                .workbench_selected
                .as_deref()
                .is_some_and(|k| k.starts_with("changes:"))
        {
            self.workbench_selected = None;
        }
        self.studio_sheet = None;
        self.cancel_goof_rename();
        self.simulation.cancel();
        self.workbench.close();
        self.library_import_open = false;
        self.library_menu = None;
        self.media_open = false;
        self.editing_media = None;
        self.picker = None;
        self.settings_menu = false;
        self.inputs.remove("settings.search");
        if screen == Screen::Settings && self.screen != Screen::Settings {
            self.settings_page = SettingsPage::General;
            self.tts_catalog_open = false;
        }
        self.screen = screen;
        self.runs_open = false;
        self.integrations_open = false;
        self.alerts_open = false;
        self.close_palette();
    }

    /// Records a command as pending; returns false while the same action is locked.
    pub fn begin_action(&mut self, key: impl Into<String>) -> bool {
        let key = key.into();
        if self.is_pending(&key) {
            return false;
        }
        self.pending.insert(
            key,
            PendingAction {
                started_at: self.now,
                settled: false,
            },
        );
        true
    }

    /// Whether one action key is still pending or locked.
    pub fn is_pending(&self, key: &str) -> bool {
        self.pending.get(key).is_some_and(|entry| {
            let age = self.now - entry.started_at;
            key == "feedback-submit"
                || age <= PENDING_TIMEOUT && (!entry.settled || age < PENDING_HOLD)
        })
    }

    /// Sends one command once and locks its action key while it is pending.
    pub fn dispatch(&mut self, key: impl Into<String>, command: Command) -> bool {
        if !self.begin_action(key) {
            return false;
        }
        self.send(command);
        true
    }

    fn quit_shortcut(&mut self, event: &KeyEvent, tx: &mut Tx) -> bool {
        let rows = &self.snapshot.profile.shortcuts;
        if !shortcuts::matches(rows, shortcuts::KEY_SHORTCUT_QUIT, event, tx) {
            return false;
        }
        self.quit(tx);
        true
    }

    fn quit(&mut self, tx: &mut Tx) {
        if matches!(crate::updater::status(), crate::updater::Status::Ready(_)) {
            self.dispatch("apply-update", Command::ApplyUpdate { restart: false });
        } else {
            tx.quit();
        }
    }

    /// Shows a confirmation for a destructive command.
    pub fn open_confirm(
        &mut self,
        title: impl Into<String>,
        body: impl Into<String>,
        confirm_label: impl Into<String>,
        action_key: impl Into<String>,
        command: Command,
    ) {
        self.confirm = Some(Confirm {
            title: title.into(),
            body: body.into(),
            confirm_label: confirm_label.into(),
            action_key: action_key.into(),
            command,
        });
    }

    /// Dismisses the open confirmation without sending its command.
    pub fn cancel_confirm(&mut self) {
        self.confirm = None;
    }

    /// Sends the confirmed command once and closes the confirmation.
    pub fn accept_confirm(&mut self) {
        if let Some(confirm) = self.confirm.take() {
            self.dispatch(confirm.action_key, confirm.command);
        }
    }

    /// Adds a toast to the stack, keeping the newest bounded set.
    pub fn push_toast(
        &mut self,
        level: Level,
        title: String,
        detail: String,
        action: Option<ToastAction>,
    ) {
        let id = self.next_toast_id;
        self.next_toast_id = self.next_toast_id.wrapping_add(1);
        self.toasts.push(Toast {
            id,
            level,
            title,
            detail,
            created_at: self.now,
            action,
        });
        if self.toasts.len() > TOAST_LIMIT {
            let excess = self.toasts.len() - TOAST_LIMIT;
            self.toasts.drain(..excess);
        }
    }

    pub fn goto_settings(&mut self, page: SettingsPage, tx: &mut Tx) {
        self.goto(Screen::Settings);
        self.tts_catalog_open = false;
        self.settings_page = page.destination();
        tx.scroll_key_to(self.settings_page.anchor(), 0.);
        tx.scroll_into_view(self.settings_page.nav_key());
    }

    /// Opens the available TTS catalog inside the TTS settings page.
    pub fn open_tts_catalog(&mut self) {
        self.tts_catalog_open = true;
    }

    /// Returns from the available TTS catalog to the TTS page.
    pub fn close_tts_catalog(&mut self) {
        self.tts_catalog_open = false;
    }

    /// The local TTS models in the order the page shows them.
    pub fn sorted_tts_catalog(&self) -> Vec<model::TtsModelRow> {
        model::sorted_tts_catalog(&self.snapshot.integrations.tts_local.catalog, self.tts_sort)
    }

    /// Sends the user to the Dashboard, the one place a new goof starts.
    pub fn new_goof(&mut self) {
        self.goto(Screen::Dashboard);
    }

    /// Starts creating a new goof from the Dashboard prompt.
    pub fn build_goof(&mut self) {
        let prompt = self.dashboard_prompt.text.trim().to_string();
        if prompt.is_empty() || !self.begin_action("creation-start") {
            return;
        }
        self.dashboard_prompt = TextEdit::default();
        let title = prompt_title(&prompt);
        self.creating_title = Some(title);
        self.focus.goof_id = None;
        self.focus.instance_id = None;
        self.focus.creation_id = None;
        self.workbench_selected = None;
        self.goto(Screen::Workbench);
        self.send(Command::CreationStart {
            description: prompt,
        });
    }

    /// One creation job by id.
    pub fn creation_job(&self, job_id: &str) -> Option<&CreationRow> {
        self.snapshot.creation.iter().find(|job| job.id == job_id)
    }

    /// The creation job the creation screen shows.
    pub fn focused_creation(&self) -> Option<&CreationRow> {
        if let Some(job) = self
            .focus
            .creation_id
            .as_deref()
            .and_then(|id| self.creation_job(id))
        {
            return Some(job);
        }
        self.snapshot
            .creation
            .iter()
            .max_by_key(|job| job.updated_at)
    }

    /// The latest creation job bound to one goof.
    fn creation_for_goof(&self, goof_id: &str) -> Option<String> {
        self.snapshot
            .creation
            .iter()
            .filter(|job| job.goof_id.as_deref() == Some(goof_id))
            .max_by_key(|job| job.updated_at)
            .map(|job| job.id.clone())
    }

    /// Focuses one goof and opens its studio.
    pub fn open_goof(&mut self, goof_id: &str) {
        let run = self
            .snapshot
            .preferred_instance(goof_id)
            .filter(|i| i.status == "running" || i.retry_on_restart)
            .map(|i| i.id.clone());
        self.open_studio(goof_id, run);
    }

    pub fn open_instance(&mut self, instance_id: &str, goof_id: &str) {
        self.open_studio(goof_id, Some(instance_id.to_owned()));
    }

    fn open_studio(&mut self, goof_id: &str, instance_id: Option<String>) {
        self.discard_setup();
        self.inputs.retain(|k, _| !k.starts_with("setting."));
        self.show_live_chat = false;
        self.workspace = if instance_id.is_some() {
            Workspace::Live
        } else {
            Workspace::Rehearse
        };
        self.onboarding = false;
        self.practice_stopped = false;
        self.focus.instance_id = instance_id;
        self.focus.goof_id = Some(goof_id.to_owned());
        self.focus.creation_id = self.creation_for_goof(goof_id);
        self.focus.visit = self.focus.visit.wrapping_add(1);
        self.send(Command::Focus(self.focus.clone()));
        self.goto(Screen::Studio);
        if self.workspace == Workspace::Rehearse {
            self.send(Command::InspectSetup(goof_id.into()));
        } else if self
            .focused_instance(goof_id)
            .is_some_and(|i| i.status != "running")
            && self.snapshot.library_goof(goof_id).is_some()
        {
            self.send(Command::LoadSetup(goof_id.into()));
        }
    }

    fn pause_practice(&mut self) {
        if let Some(id) = self.shown_practice.take() {
            self.send(Command::Rehearse(
                id,
                crate::instances::rehearsal::Action::Pause,
            ));
        }
    }

    fn prepare_practice(&mut self) {
        if let Some(id) = self.focus.goof_id.clone() {
            self.practice_stopped = false;
            self.dispatch(
                format!("practice-start:{id}"),
                Command::Rehearse(id, crate::instances::rehearsal::Action::Begin),
            );
        }
    }

    fn discard_setup(&mut self) {
        if self.workspace == Workspace::Configure {
            self.inputs.retain(|k, _| !k.starts_with("setting."));
            self.send(Command::DiscardSetup);
        }
    }

    pub fn select_workspace(&mut self, mode: Workspace) {
        if self.workspace != mode {
            self.discard_setup();
        }
        if mode == Workspace::Rehearse {
            self.prepare_practice();
        }
        if mode == Workspace::Configure && self.workspace != mode {
            self.inputs.retain(|k, _| !k.starts_with("setting."));
            self.return_mode = self.workspace;
            self.onboarding = false;
            if let Some(id) = self.focus.goof_id.clone() {
                // A quick Cancel → Configure still needs a new draft, even within the button hold.
                self.snapshot.setup = None;
                self.pending.remove("load-setup");
                self.dispatch("load-setup", Command::LoadSetup(id));
            }
        }
        self.studio_sheet = None;
        self.simulation.cancel();
        self.workspace = mode;
        self.picker = None;
    }

    /// Opens the rename field of one goof.
    pub fn begin_goof_rename(&mut self, goof_id: &str) {
        let Some(goof) = self.snapshot.goofs.iter().find(|goof| goof.id == goof_id) else {
            return;
        };
        if goof.read_only {
            return;
        }
        self.renaming_goof = Some(goof_id.to_string());
        self.inputs
            .insert("studio.name".to_string(), TextEdit::new(goof.name.clone()));
    }

    /// Closes the rename field without saving.
    pub fn cancel_goof_rename(&mut self) {
        self.renaming_goof = None;
        self.inputs.remove("studio.name");
    }

    /// Saves the new goof name.
    pub fn save_goof_rename(&mut self, goof_id: &str) {
        let name = self.input_text("studio.name").trim().to_string();
        if name.is_empty() {
            self.push_toast(
                Level::Error,
                "The goof needs a name".to_string(),
                "Type a name before saving.".to_string(),
                None,
            );
            return;
        }
        if !self.begin_action(format!("rename:{goof_id}")) {
            return;
        }
        self.renaming_goof = None;
        self.inputs.remove("studio.name");
        self.send(Command::GoofRename {
            goof_id: goof_id.to_string(),
            name,
        });
    }

    fn change_key(goof_id: &str) -> String {
        format!("studio.change.{goof_id}")
    }

    /// Asks for a change to one goof from its studio.
    pub fn revise_goof(&mut self, goof_id: &str) {
        let key = Self::change_key(goof_id);
        let text = self.input(&key).text.trim().to_owned();
        if text.is_empty() || !self.begin_action(format!("creation-revise:{goof_id}")) {
            return;
        }
        self.focus.goof_id = Some(goof_id.to_string());
        self.send(Command::CreationRevise {
            goof_id: goof_id.to_string(),
            message: text,
        });
    }

    /// Approves the contract of one creation or revision job.
    pub fn creation_approve(&mut self, job_id: &str, updated_at: i64) {
        if !screens::workbench::can_approve(self, job_id) {
            return;
        }
        self.dispatch(
            format!("creation-approve:{job_id}"),
            Command::CreationApprove {
                job_id: job_id.to_string(),
                updated_at,
            },
        );
    }

    /// Chooses the narrower request of a blocked job.
    pub fn creation_narrow(&mut self, job_id: &str, updated_at: i64) {
        self.dispatch(
            format!("creation-narrow:{job_id}"),
            Command::CreationNarrow {
                job_id: job_id.to_string(),
                updated_at,
            },
        );
    }

    /// Cancels one creation or revision job.
    pub fn creation_cancel(&mut self, job_id: &str) {
        self.dispatch(
            format!("creation-cancel:{job_id}"),
            Command::CreationCancel {
                job_id: job_id.to_string(),
            },
        );
    }

    /// Resumes an interrupted creation or revision job.
    pub fn creation_resume(&mut self, job_id: &str) {
        self.dispatch(
            format!("creation-resume:{job_id}"),
            Command::CreationResume {
                job_id: job_id.to_string(),
            },
        );
    }

    /// Selects one creation job in the Workbench history.
    pub fn workbench_select_job(&mut self, job_id: &str) {
        self.workbench_selected = Some(format!("creation:{job_id}"));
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

    fn focused_instance(&self, goof_id: &str) -> Option<&model::InstanceRow> {
        match self.focus.instance_id.as_deref() {
            Some(id) => self
                .snapshot
                .instances
                .iter()
                .find(|i| i.id == id && i.goof_id == goof_id),
            None => self.snapshot.preferred_instance(goof_id),
        }
    }

    /// Keep the rendered target even if focus changes before the worker handles the action.
    pub fn dispatch_panel_action(
        &mut self,
        target: &PanelTarget,
        panel_id: &str,
        action_id: &str,
        payload: Option<Value>,
    ) {
        let current = match target {
            PanelTarget::Live(id) => {
                self.workspace == Workspace::Live
                    && self
                        .focused_instance(panel_id)
                        .is_some_and(|row| &row.id == id && row.status == "running")
            }
            PanelTarget::Rehearsal(id) => {
                self.workspace == Workspace::Rehearse
                    && self
                        .snapshot
                        .rehearsal
                        .as_ref()
                        .is_some_and(|r| &r.id == id)
            }
        };
        if !current
            || self.screen != Screen::Studio
            || self.focus.goof_id.as_deref() != Some(panel_id)
        {
            return;
        }
        let key = panel_actions::action_key(target, panel_id, action_id, payload.as_ref());
        self.pending.insert(
            key,
            PendingAction {
                started_at: self.now,
                settled: false,
            },
        );
        self.send(Command::PanelAction {
            target: target.clone(),
            panel_id: panel_id.to_string(),
            action_id: action_id.to_string(),
            payload,
        });
    }
}

/// The action a toast offers for one notice.
fn notice_action(title: &str) -> Option<ToastAction> {
    match title {
        "Update available" => Some(ToastAction {
            label: "Open updates".to_string(),
            kind: ToastActionKind::GotoSettings(SettingsPage::Updates),
        }),
        SIGN_IN_TITLE => Some(ToastAction {
            label: "Open AI service".to_string(),
            kind: ToastActionKind::GotoSettings(SettingsPage::Models),
        }),
        _ => None,
    }
}

/// Drains the worker events into the window state and expires old notices and locks.
fn poll(state: &mut Ui, now: f64, tx: &mut Tx) -> bool {
    state.now = now;
    let mut changed = feedback::poll(state, tx);
    let pending_before = state.pending.len();
    for event in state.bridge.drain() {
        match event {
            // The serial worker publishes Focus before routing that visit. Earlier replies belong to the previous Studio.
            Event::Snapshot(ref snapshot) if snapshot.focus.visit != state.focus.visit => continue,
            Event::PracticeStopped(..)
            | Event::Replayed(..)
            | Event::PracticeReady(..)
            | Event::SetupRoute(..)
                if state.snapshot.focus.visit != state.focus.visit =>
            {
                continue;
            }
            Event::Preview(endpoint) => state.preview.endpoint = endpoint,
            Event::QuitAfterUpdate => tx.quit(),
            Event::RestartApp => tx.relaunch(),
            Event::Snapshot(snapshot) => {
                if state.snapshot.rehearsal.as_ref().map(|r| &r.id)
                    != snapshot.rehearsal.as_ref().map(|r| &r.id)
                {
                    state.slider_drag = None;
                    if state.snapshot.rehearsal.as_ref().map(|r| &r.goof_id)
                        != snapshot.rehearsal.as_ref().map(|r| &r.goof_id)
                    {
                        state.simulation = Default::default();
                    }
                    if snapshot.rehearsal.is_some() {
                        state.practice_stopped = false;
                    }
                    state.inputs.retain(|key, _| !key.starts_with("practice."));
                    state
                        .panel_inputs
                        .retain(|key, _| !key.starts_with("practice."));
                }
                if snapshot.integrations.twitch.beta != model::BetaStep::Invite {
                    state.inputs.remove("beta.invite");
                }
                if snapshot.integrations.twitch.user_code
                    != state.snapshot.integrations.twitch.user_code
                {
                    state.code_copied_until = None;
                }
                if state.snapshot.integrations.server.account_id
                    != snapshot.integrations.server.account_id
                {
                    if !state.snapshot.integrations.server.account_id.is_empty() {
                        feedback::reset(state);
                    }
                    reports::clear();
                }
                if snapshot.focus.goof_id != state.focus.goof_id
                    || snapshot.focus.instance_id != state.focus.instance_id
                {
                    state.show_live_chat = false;
                }
                if state
                    .library_menu
                    .as_ref()
                    .is_some_and(|menu| snapshot.library_goof(&menu.goof_id).is_none())
                {
                    state.library_menu = None;
                }
                state.snapshot = *snapshot;
                rating::dialog::sync(state);
                if state.studio_sheet == Some(screens::Sheet::Obs)
                    && state.snapshot.integrations.obs.online
                {
                    state.studio_sheet = None;
                }
                changelog::check(state);
                state.focus = state.snapshot.focus.clone();
                seed_fields(state);
                sync_preview_images(state);
                changed = true;
            }
            Event::Notice {
                level,
                title,
                detail,
            } => {
                if level == Level::Error {
                    reports::push("operation_failed");
                }
                let action = notice_action(&title);
                state.push_toast(level, title, detail, action);
                changed = true;
            }
            Event::PracticeStopped(id) => {
                if state.focus.goof_id.as_ref() == Some(&id) {
                    state.practice_stopped = true;
                    changed = true;
                }
            }
            Event::Replayed(goof, instance) => {
                if state.screen == Screen::Studio
                    && state.workspace == Workspace::Live
                    && state.focus.goof_id.as_ref() == Some(&goof)
                    && state
                        .focused_instance(&goof)
                        .is_some_and(|i| i.id == instance)
                {
                    state.workspace = Workspace::Rehearse;
                    state.practice_stopped = false;
                    state.picker = None;
                    changed = true;
                }
            }
            Event::PracticeReady(id) => {
                if state.screen == Screen::Studio
                    && state.workspace == Workspace::Rehearse
                    && state.focus.goof_id.as_ref() == Some(&id)
                {
                    state.prepare_practice();
                }
            }
            Event::SetupRoute(id, first) => {
                if state.screen == Screen::Studio && state.focus.goof_id.as_ref() == Some(&id) {
                    if first && state.workspace == Workspace::Rehearse {
                        tx.instant();
                        state.return_mode = Workspace::Rehearse;
                        state.onboarding = true;
                        state.workspace = Workspace::Configure;
                        changed = true;
                    } else if !first && state.workspace == Workspace::Configure {
                        tx.instant();
                        state.workspace = state.return_mode;
                        state.onboarding = false;
                        changed = true;
                    }
                }
            }
            Event::Placement(request, view, error) => {
                placement::reply(state, request, *view, error);
                changed = true;
            }
            Event::RevisionSubmitted(id, message) => {
                let key = Ui::change_key(&id);
                if state.input(&key).text.trim() == message {
                    state.inputs.remove(&key);
                    changed = true;
                }
            }
            Event::ReviewedPlanKept(id, updated_at) => {
                if state
                    .creation_job(&id)
                    .is_some_and(|row| row.updated_at == updated_at)
                {
                    state.inputs.remove(&screens::workbench::feedback_key(&id));
                    changed = true;
                }
            }
            Event::CreationFeedbackFailed(id) => {
                state.pending.remove(&format!("creation-feedback:{id}"));
                state.workbench.feedback_failed(&id, &mut state.inputs);
                changed = true;
            }
            Event::RatingSubmitted(id, success) => rating::dialog::submitted(state, &id, success),
            Event::ReportSubmitted(success) => {
                state.pending.remove("feedback-submit");
                feedback::submitted(state, success);
                changed = true;
            }
            Event::Settled => {
                for entry in state.pending.values_mut() {
                    entry.settled = true;
                }
                state.creating_title = None;
            }
        }
    }
    let toasts_before = state.toasts.len();
    state
        .toasts
        .retain(|toast| now - toast.created_at <= TOAST_TTL);
    if state.toasts.len() != toasts_before {
        changed = true;
    }
    state.pending.retain(|key, entry| {
        if key == "feedback-submit" {
            return true;
        }
        let age = now - entry.started_at;
        age <= PENDING_TIMEOUT && (!entry.settled || age < PENDING_HOLD)
    });
    if state.pending.len() != pending_before {
        changed = true;
    }
    {
        let session = state.snapshot.rehearsal.as_ref().filter(|r| {
            state.screen == Screen::Studio
                && state.workspace == Workspace::Rehearse
                && state.focus.goof_id.as_ref() == Some(&r.goof_id)
        });
        changed |= state
            .preview
            .sync(session.filter(|r| r.visual).map(|r| r.id.as_str()));
        if state.shown_practice.as_ref() != session.map(|r| &r.id) {
            let current = session.map(|r| r.id.clone());
            state.pause_practice();
            state.shown_practice = current;
        }
    }
    let mut next: Option<f64> = None;
    let mut consider = |at: f64| {
        next = Some(next.map_or(at, |current| current.min(at)));
    };
    if let Some(until) = state.code_copied_until {
        if until > now {
            consider(until);
        } else {
            state.code_copied_until = None;
            changed = true;
        }
    }
    for toast in &state.toasts {
        consider(toast.created_at + TOAST_TTL);
    }
    for entry in state.pending.values() {
        consider(if entry.settled {
            entry.started_at + PENDING_HOLD
        } else {
            entry.started_at + PENDING_TIMEOUT
        });
    }
    if let Some(at) = next {
        let delay = (at - now).max(0.0);
        if delay > 0.0 {
            tx.wake_after(Duration::from_secs_f64(delay.min(1.0)));
        }
    }
    changed
}

/// The draft title derived from a create-a-goof prompt.
fn prompt_title(prompt: &str) -> String {
    let line = prompt.lines().next().unwrap_or("").trim();
    let mut title: String = line.chars().take(48).collect();
    if line.chars().count() > 48 {
        title.push('…');
    }
    if title.is_empty() {
        "New goof".to_string()
    } else {
        title
    }
}

/// Fills the fields of the pages the first time the worker reports their values.
fn seed_fields(state: &mut Ui) {
    state
        .workbench
        .restore_replies(&state.snapshot.creation, &mut state.inputs);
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
    if let Some(setup) = state.snapshot.setup.as_ref() {
        for f in setup.fields.iter().filter(|f| f.collection.is_some()) {
            let key = format!("setting.{}.{}", setup.draft, f.id);
            if !state.inputs.contains_key(&format!("{key}.0"))
                && let Some(entries) = setup.selected(f).as_array()
            {
                for (i, entry) in entries.iter().enumerate() {
                    state.inputs.insert(
                        format!("{key}.{i}"),
                        TextEdit::new(entry.as_str().unwrap_or_default()),
                    );
                }
            }
        }
        for f in setup.fields.iter().filter(|f| f.input()) {
            state
                .inputs
                .entry(format!("setting.{}.{}", setup.draft, f.id))
                .or_insert_with(|| {
                    let v = setup.selected(f);
                    if f.text {
                        TextEdit::new(v.as_str().unwrap_or_default())
                    } else {
                        TextEdit::new(v.to_string())
                    }
                });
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
    seed(
        &mut state.inputs,
        "model.llm",
        integrations.llm.model.clone(),
    );
    seed(
        &mut state.inputs,
        "model.tts",
        integrations.tts.model.clone(),
    );
    let shortcuts = state.snapshot.profile.shortcuts.clone();
    for row in &shortcuts {
        seed(&mut state.inputs, &row.key, row.value.clone());
    }
}

/// Schedules the candidate preview files for off-thread decode and drops stale ones.
fn sync_preview_images(state: &mut Ui) {
    if state.snapshot.rehearsal.as_ref().is_some_and(|r| r.visual)
        && state.template.is_none()
        && let Some(cache) = &state.image_cache
    {
        state.template = Some([
            cache.load(&include_bytes!("desktop.png")[..]),
            cache.load(&include_bytes!("webcam.png")[..]),
        ]);
    }
    // Rune's image cache holds weak references. Keep visible panel thumbnails alive across frames.
    let mut previous = std::mem::take(&mut state.panel_images);
    let mut images = HashMap::new();
    if let Some(cache) = &state.image_cache
        && let Some(panel) = panel_actions::active_panel(state)
    {
        for node in &panel.manifest.tree.nodes {
            if let Some(alias) = panel_host::literal_str(node, "image")
                && let Some(path) = panel.images.get(&alias)
            {
                images.entry(path.clone()).or_insert_with(|| {
                    let side = if panel.example && panel.panel_id == "tomato-throw" {
                        256.
                    } else {
                        72.
                    };
                    previous
                        .remove(path)
                        .unwrap_or_else(|| cache.file_scaled(path, side, 2.))
                });
            }
        }
    }
    if state.workspace == Workspace::Configure
        && let Some(cache) = &state.image_cache
        && let Some(setup) = state.snapshot.setup.as_ref()
        && let Some(path) = screens::setup_preview(state, setup)
    {
        images.insert(path.clone(), cache.file_scaled(path, 320., 2.));
    }
    state.panel_images = images;
    let mut wanted: Vec<String> = Vec::new();
    for candidate in &state.snapshot.candidates {
        for preview in &candidate.preview_states {
            if let Some(path) = preview.screenshot_path.as_ref() {
                wanted.push(path.clone());
            }
        }
    }
    state
        .preview_images
        .retain(|path, _| wanted.iter().any(|keep| keep == path));
    let mut loaded: Vec<(String, Image)> = Vec::new();
    if let Some(cache) = state.image_cache.as_ref() {
        for path in &wanted {
            if state.preview_images.contains_key(path) {
                continue;
            }
            let image = cache.file_scaled(std::path::Path::new(path), 320.0, 1.0);
            loaded.push((path.clone(), image));
        }
    }
    for (path, image) in loaded {
        state.preview_images.insert(path, image);
    }
}

/// Hands the worker the waker that wakes the window when new data arrives.
fn setup(state: &mut Ui, waker: Waker) {
    state.preview.waker = Some(waker.clone());
    state.image_cache = Some(ImageCache::new(waker.clone()));
    state.bridge.set_waker(waker);
    state.send(Command::Refresh);
}

/// The shortcuts and modal keys of the window.
fn on_key(state: &mut Ui, event: &KeyEvent, tx: &mut Tx) -> bool {
    if changelog::open(state) {
        return changelog::on_key(state, &event.key, tx);
    }
    if state.rating.is_some() {
        if event.key == Key::Escape {
            rating::dialog::dismiss(state);
            return true;
        }
        return false;
    }
    if feedback::open(state) {
        if event.key == Key::Escape {
            feedback::dismiss(state);
            return true;
        }
        return false;
    }
    if state.confirm.is_some() {
        if event.key == Key::Escape {
            state.cancel_confirm();
            return true;
        }
        return false;
    }
    if beta::gated(state) {
        // Closing only hides the app. Keep Quit available without intercepting text in the invite field.
        return (event.mods.cmd || event.mods.ctrl) && state.quit_shortcut(event, tx);
    }
    if state.picker.is_some()
        || state.alerts_open
        || state.runs_open
        || state.integrations_open
        || state.library_menu.is_some()
        || state.media_open
        || state.library_import_open
        || state.renaming_goof.is_some()
        || state.workbench.is_open()
        || state.studio_sheet.is_some()
        || screens::setup_menu_open(state)
    {
        return false;
    }
    if state.simulation.editing() {
        if event.key == Key::Escape {
            state.simulation.cancel();
            return true;
        }
        return false;
    }
    if state.palette && palette::on_key(state, event, tx) {
        return true;
    }
    if event.key == Key::Escape {
        if state.palette {
            state.close_palette();
            return true;
        }
        if state.screen == Screen::Settings
            && (state.settings_menu || !state.input("settings.search").text.is_empty())
        {
            state.settings_menu = false;
            state.inputs.remove("settings.search");
            tx.focus("settings.search", true);
            return true;
        }
        if !state.toasts.is_empty() {
            state.toasts.clear();
            return true;
        }
        return false;
    }
    let rows = state.snapshot.profile.shortcuts.clone();
    if shortcuts::matches(&rows, shortcuts::KEY_SHORTCUT_PALETTE, event, tx) {
        if state.palette {
            state.close_palette();
        } else {
            state.open_palette();
        }
        return true;
    }
    if state.palette {
        return true;
    }
    if shortcuts::matches(&rows, shortcuts::KEY_SHORTCUT_NEW_GOOF, event, tx) {
        state.new_goof();
        return true;
    }
    if shortcuts::matches(&rows, shortcuts::KEY_SHORTCUT_SETTINGS, event, tx) {
        state.goto(Screen::Settings);
        return true;
    }
    state.quit_shortcut(event, tx) || panel_actions::handle_key(state, event, tx)
}

/// The view of the window.
fn view(state: &Ui, cx: &mut Cx<Ui>) -> El {
    i18n::with_language(state.snapshot.profile.language, || app::view(state, cx)).on_window_focus(
        |_: &mut Ui, focused, _| {
            if focused {
                crate::updater::on_focus();
            }
        },
    )
}

fn spec() -> AppSpec<Ui> {
    AppSpec {
        setup: Some(setup),
        poll: Some(poll),
        on_key: Some(on_key),
        fonts: &[include_bytes!("../../../../assets/fonts/InterVariable.ttf")],
        ..AppSpec::without_init("Goofs Factory", WINDOW, view)
    }
}

fn capture_preview() -> bool {
    cfg!(feature = "test-tooling") && std::env::var_os("GOOFS_TEST_INLINE_PREVIEW").is_some()
}

/// Starts the native window over the already initialized app state.
pub async fn run_native(state: AppState, args: Vec<String>) -> Result<()> {
    let entered = std::time::Instant::now();
    let entered_ms = crate::storage::now_ms();
    let state_for_ctx = state.clone();
    // The view model opens on a worker thread; the window thread never touches the database.
    let (ctx, language) = tokio::task::spawn_blocking(move || {
        let ctx = CoreCtx::from_state(&state_for_ctx);
        let language = ctx.language();
        (ctx, language)
    })
    .await
    .context("the view context did not open")?;
    if !ctx.test_mode {
        crate::updater::start(&ctx.paths.root);
    }
    let mut resources = (!ctx.test_mode && option_env!("GOOFS_UPDATE_VERSION").is_some())
        .then(|| ctx.paths.resources.clone());
    let runtime = tokio::runtime::Handle::current();
    let bridge = Bridge::start(&runtime, state, ctx);
    let state = Ui::new(bridge, language);
    #[cfg(feature = "test-tooling")]
    if capture_preview() && args.iter().any(|a| a == "--snap") {
        state
            .preview
            .visible
            .store(true, std::sync::atomic::Ordering::Release);
    }
    let visible = state.preview.visible.clone();
    let spec = spec();
    #[cfg(windows)]
    rune::set_app_icon_resource(1);
    #[cfg(not(windows))]
    if let Err(error) = rune::set_app_icon(APP_ICON) {
        tracing::warn!(%error, "could not set the window icon");
    }
    let app = App::new(spec)
        .init(|| state)
        .on_frame_encoded(move |frame| {
            if frame.outcome() == rune::FrameOutcome::Drawn
                && let Some(path) = resources.take()
            {
                runtime.spawn_blocking(move || crate::updater::resources::after_launch(&path));
            }
        })
        .args(args)
        .keep_running()
        .tab_visits_controls(true)
        .color_scheme(ColorScheme::System)
        .titlebar(rune::Titlebar::new(app::titlebar_height()))
        .chrome(rune::Chrome {
            full_size_content: true,
            traffic_lights: Some((20.0, 25.0)),
            drag_regions: true,
        });
    let app = app
        .on_window(move |_| visible.store(true, std::sync::atomic::Ordering::Release))
        .on_close(|s, _| {
            s.preview
                .visible
                .store(false, std::sync::atomic::Ordering::Release);
            s.pause_practice();
            s.preview.stop();
        });
    launch::observe(app, entered, entered_ms)
        .try_run()
        .map_err(|error| anyhow::anyhow!("the native window failed: {error}"))
}
