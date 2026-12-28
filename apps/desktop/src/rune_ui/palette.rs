//! The modal command palette: grouped fuzzy results over goofs, instances and pages.

use crate::rune_ui::i18n::{message, tr};
use crate::rune_ui::widgets::text;
use rune::{El, Key, KeyEvent, Tx, col, el, row};

use crate::desktop::placement::PlacementAction;

use super::screens::{Screen, SettingsPage};
use super::shortcuts::{KEY_SHORTCUT_NEW_GOOF, KEY_SHORTCUT_QUIT, KEY_SHORTCUT_SETTINGS};
use super::theme::{GROUP, PALETTE_H, PALETTE_W, Pal, ROW_RADIUS, UI, UI_SMALL};
use super::widgets::{Clickable, Glyph, divider, empty, glyph, keycap};
use super::{Command, Ui, Workspace};

/// The group order of the palette when a query is empty.
const GROUPS: [&str; 5] = ["Commands", "Goofs", "Instances", "Settings", "Integrations"];

/// What selecting one palette entry does.
#[derive(Clone)]
enum Action {
    Goto(Screen),
    GotoSettings(SettingsPage),
    NewGoof,
    ToggleTheme,
    Quit,
    OpenGoof(String),
    OpenInstance {
        instance_id: String,
        goof_id: String,
    },
    StartInstance(String, String),
    StopInstance(String),
    OpenOverlay(String),
    CopyOverlayUrl(String, String),
    Workspace(Workspace),
    ArmStreamStop(String),
    DisarmStreamStop(String),
    Placement {
        instance_id: String,
        action: PlacementAction,
    },
    SetChatVisible(String, bool),
    OpenAlerts,
    Command(Command),
}

/// One palette row.
#[derive(Clone)]
struct Entry {
    group: &'static str,
    label: String,
    detail: Option<String>,
    hint: Option<String>,
    keywords: &'static str,
    action: Action,
}

impl Entry {
    fn new(group: &'static str, label: impl Into<String>, action: Action) -> Self {
        Self {
            group,
            label: label.into(),
            detail: None,
            hint: None,
            keywords: "",
            action,
        }
    }

    fn detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    fn hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    fn keywords(mut self, keywords: &'static str) -> Self {
        self.keywords = keywords;
        self
    }
}

fn settings_pages() -> [SettingsPage; 11] {
    [
        SettingsPage::General,
        SettingsPage::Appearance,
        SettingsPage::Shortcuts,
        SettingsPage::Twitch,
        SettingsPage::Obs,
        SettingsPage::Models,
        SettingsPage::Tts,
        SettingsPage::Updates,
        SettingsPage::Extensions,
        SettingsPage::Service,
        SettingsPage::Workspace,
    ]
}

fn all_entries(state: &Ui) -> Vec<Entry> {
    let mut entries = Vec::new();
    let missing = |id: &str| state.snapshot.library_goof(id).is_none();
    let has_goof = state
        .focus
        .goof_id
        .as_deref()
        .is_some_and(|id| !missing(id));
    let live_only = state.focus.goof_id.as_deref().is_some_and(|id| {
        state
            .focused_instance(id)
            .is_some_and(|i| i.status == "running" || i.retry_on_restart)
    });
    for (label, shortcut, action) in [
        (tr("Go to Home"), None, Action::Goto(Screen::Dashboard)),
        (tr("Go to Workbench"), None, Action::Goto(Screen::Workbench)),
        (tr("Go to Library"), None, Action::Goto(Screen::Library)),
        (tr("Go to Goof Studio"), None, Action::Goto(Screen::Studio)),
        (tr("Open alerts"), None, Action::OpenAlerts),
        (
            tr("Go to Settings"),
            Some(state.shortcut_label(KEY_SHORTCUT_SETTINGS)),
            Action::Goto(Screen::Settings),
        ),
        (
            tr("New goof"),
            Some(state.shortcut_label(KEY_SHORTCUT_NEW_GOOF)),
            Action::NewGoof,
        ),
        (
            tr("Reload the panels"),
            None,
            Action::Command(Command::PanelReload),
        ),
        (tr("Toggle the appearance"), None, Action::ToggleTheme),
        (
            tr("Quit Goofs Factory"),
            Some(state.shortcut_label(KEY_SHORTCUT_QUIT)),
            Action::Quit,
        ),
    ] {
        if matches!(action, Action::Goto(Screen::Studio))
            && !has_goof
            && !(live_only && state.workspace == Workspace::Live)
        {
            continue;
        }
        let mut entry = Entry::new("Commands", label, action).keywords("command action");
        if let Some(shortcut) = shortcut {
            entry = entry.hint(shortcut);
        }
        entries.push(entry);
    }
    for (label, workspace, detail) in [
        (
            tr("Configure goof"),
            Workspace::Configure,
            tr("Studio · configure and check the focused goof"),
        ),
        (
            tr("Go to Rehearse"),
            Workspace::Rehearse,
            tr("Studio · try a private simulated copy"),
        ),
        (
            tr("Go to Live"),
            Workspace::Live,
            tr("Studio · operate the focused goof"),
        ),
    ] {
        if !has_goof && !(workspace == Workspace::Live && live_only) {
            continue;
        }
        entries.push(
            Entry::new("Commands", label, Action::Workspace(workspace))
                .detail(detail)
                .keywords("studio workspace tab ready rehearse live"),
        );
    }
    let runs = state
        .snapshot
        .instances
        .iter()
        .filter(|i| i.status == "running");
    let multiple = runs.clone().nth(1).is_some();
    for run in runs {
        let visible = state.screen == Screen::Studio
            && state.workspace == Workspace::Live
            && state
                .focused_instance(&run.goof_id)
                .is_some_and(|i| i.id == run.id)
            && state.focus.goof_id.as_ref() == Some(&run.goof_id)
            && state.show_live_chat;
        let label = if visible {
            tr("Show events only")
        } else {
            tr("Show all live chat")
        };
        entries.push(
            Entry::new(
                "Commands",
                if multiple {
                    format!("{label} · {}", run.name)
                } else {
                    label.to_owned()
                },
                Action::SetChatVisible(run.id.clone(), !visible),
            )
            .detail(tr("Live · Chat & activity"))
            .keywords("chat twitch live optional hide show"),
        );
    }

    for goof in &state.snapshot.goofs {
        let detail = message(
            "Open goof · {} · {}",
            &[
                &if goof.origin == "workspace" {
                    "workspace"
                } else {
                    "curated"
                },
                &goof.version,
            ],
        );
        entries.push(
            Entry::new(
                "Goofs",
                goof.name.clone(),
                Action::OpenGoof(goof.id.clone()),
            )
            .detail(detail)
            .keywords("goof library open studio"),
        );
    }

    for instance in &state.snapshot.instances {
        let name = if instance.name.trim().is_empty() {
            instance.id.clone()
        } else {
            instance.name.clone()
        };
        if instance.retry_on_restart {
            entries.push(
                Entry::new(
                    "Instances",
                    message("Retry saving Stop for {name}", &[&name]),
                    Action::Command(Command::SaveStopped {
                        instance_id: instance.id.clone(),
                        updated_at: instance.updated_at,
                    }),
                )
                .keywords("instance stop save retry"),
            );
        }
        if instance.status != "running" && !instance.retry_on_restart && missing(&instance.goof_id)
        {
            continue;
        }
        entries.push(
            Entry::new(
                "Instances",
                message("Open {name}", &[&name]),
                Action::OpenInstance {
                    instance_id: instance.id.clone(),
                    goof_id: instance.goof_id.clone(),
                },
            )
            .detail(message("Instance · {}", &[&tr(&instance.status)]))
            .keywords("instance open studio control live"),
        );
        if instance.status == "running" {
            entries.push(
                Entry::new(
                    "Instances",
                    message("Stop {name}", &[&name]),
                    Action::StopInstance(instance.id.clone()),
                )
                .detail(message("Instance · {}", &[&tr(&instance.status)]))
                .keywords("instance stop live"),
            );
        } else if !instance.retry_on_restart {
            entries.push(
                Entry::new(
                    "Instances",
                    message("Start {name}", &[&name]),
                    Action::StartInstance(instance.goof_id.clone(), instance.id.clone()),
                )
                .detail(message("Instance · {}", &[&tr(&instance.status)]))
                .keywords("instance start live"),
            );
        }
        if instance.status == "running" {
            let overlay = super::screens::uses_overlay(state, instance);
            if overlay {
                entries.push(
                    Entry::new(
                        "Instances",
                        message("Open {name} overlay in browser", &[&name]),
                        Action::OpenOverlay(instance.id.clone()),
                    )
                    .detail(tr("Instance · open the overlay URL"))
                    .keywords("instance overlay browser open"),
                );
                entries.push(
                    Entry::new(
                        "Instances",
                        message("Copy overlay URL {name}", &[&name]),
                        Action::CopyOverlayUrl(instance.id.clone(), instance.overlay_url.clone()),
                    )
                    .detail(tr("Instance · copy the browser source URL"))
                    .keywords("instance overlay url copy browser source"),
                );
            }
            if instance.stream_stop_armed {
                entries.push(
                    Entry::new(
                        "Instances",
                        message("Disarm stream stop {name}", &[&name]),
                        Action::DisarmStreamStop(instance.id.clone()),
                    )
                    .detail(tr("Instance · cancel the armed stream stop"))
                    .keywords("instance stream stop disarm obs"),
                );
            } else if instance.can_arm_stream_stop {
                entries.push(
                    Entry::new(
                        "Instances",
                        message("Arm stream stop {name}", &[&name]),
                        Action::ArmStreamStop(instance.id.clone()),
                    )
                    .detail(tr("Instance · allow one OBS stream stop"))
                    .keywords("instance stream stop arm obs"),
                );
            }
            if overlay {
                let action = if instance.placement.following() {
                    PlacementAction::Stop
                } else {
                    PlacementAction::Scenes
                };
                entries.push(
                    Entry::new(
                        "Instances",
                        if instance.placement.following() {
                            message("Stop OBS placement {name}", &[&name])
                        } else {
                            message("Choose OBS source {name}", &[&name])
                        },
                        Action::Placement {
                            instance_id: instance.id.clone(),
                            action,
                        },
                    )
                    .detail(tr("Instance · overlay placement in OBS"))
                    .keywords("instance placement obs source browser follow"),
                );
            }
        }
    }

    for page in settings_pages() {
        entries.push(
            Entry::new(
                "Settings",
                message("Settings: {}", &[&page.label()]),
                Action::GotoSettings(page),
            )
            .detail(tr("Open settings page"))
            .keywords("settings preferences configuration"),
        );
    }

    let integrations = &state.snapshot.integrations;
    for (label, keywords, page, detail) in [
        (
            tr("Open OBS settings"),
            "obs streaming studio websocket",
            SettingsPage::Obs,
            message(
                "Integration · OBS {}",
                &[&if integrations.obs.online {
                    tr("online")
                } else {
                    tr("offline")
                }],
            ),
        ),
        (
            tr("Open Twitch settings"),
            "twitch chat channel oauth",
            SettingsPage::Twitch,
            message(
                "Integration · Twitch {}",
                &[&if integrations.twitch.connected {
                    tr("connected")
                } else {
                    tr("not connected")
                }],
            ),
        ),
        (
            tr("Open Library & Updates"),
            "library sync updates release curated",
            SettingsPage::Updates,
            tr("Integration · curated library and updates").to_string(),
        ),
        (
            tr("Open AI service"),
            "ai service managed direct minimax deepseek flash api key credentials model provider account managed self-hosted sign in sign out",
            SettingsPage::Models,
            if integrations.llm.mode.eq_ignore_ascii_case("managed") {
                message(
                    "AI · Managed MiniMax {} · {}",
                    &[
                        &integrations.llm.model,
                        &if integrations.server.connected {
                            tr("signed in")
                        } else {
                            tr("signed out")
                        },
                    ],
                )
            } else {
                message(
                    "AI · Direct MiniMax {} · {}",
                    &[
                        &integrations.llm.model,
                        &if integrations.llm.key_set {
                            tr("key stored")
                        } else {
                            tr("no key")
                        },
                    ],
                )
            },
        ),
        (
            tr("Open TTS settings"),
            "tts text to speech voice local model download piper kokoro offline speech",
            SettingsPage::Tts,
            match integrations.tts.mode.as_str() {
                "local" => message(
                    "Integration · local {}",
                    &[&integrations
                        .tts_local
                        .active_name
                        .as_deref()
                        .unwrap_or(tr("no model installed"))],
                ),
                "byok" => message("Integration · API key {}", &[&integrations.tts.vendor]),
                _ if integrations.tts_setup == crate::integrations::tts::Setup::ChooseEngine => {
                    tr("Choose a voice engine").to_string()
                }
                _ => tr("Integration · managed gateway").to_string(),
            },
        ),
        (
            tr("Open Local service"),
            "local service port pairing rotate capability overlay",
            SettingsPage::Service,
            message("Integration · {}", &[&integrations.service.url]),
        ),
        (
            tr("Open Extensions"),
            "extensions packs consent install",
            SettingsPage::Extensions,
            tr("Integration · extension packs").to_string(),
        ),
    ] {
        entries.push(
            Entry::new("Integrations", label, Action::GotoSettings(page))
                .detail(detail)
                .keywords(keywords),
        );
    }

    entries
}

fn subsequence_score(query: &str, text: &str) -> Option<i32> {
    let mut chars = text.chars().enumerate();
    let mut last: Option<usize> = None;
    let mut score = 0i32;
    for qc in query.chars().filter(|c| !c.is_whitespace()) {
        let mut found = None;
        for (index, c) in chars.by_ref() {
            if c == qc {
                found = Some(index);
                break;
            }
        }
        let index = found?;
        if let Some(previous) = last {
            if index == previous + 1 {
                score += 8;
            } else {
                score -= (index - previous).min(8) as i32;
            }
        }
        last = Some(index);
    }
    Some(500 + score)
}

fn score(query: &str, entry: &Entry) -> Option<i32> {
    if query.is_empty() {
        return Some(0);
    }
    let label = entry.label.to_lowercase();
    if label == query {
        return Some(1000);
    }
    if label.starts_with(query) {
        return Some(920 - label.chars().count().min(80) as i32);
    }
    if label
        .split(|c: char| c.is_whitespace() || c == ':' || c == '-')
        .any(|word| word.starts_with(query))
    {
        return Some(880);
    }
    if let Some(at) = label.find(query) {
        return Some(820 - label[..at].chars().count().min(80) as i32);
    }
    let combined = format!(
        "{} {} {} {} {}",
        tr(entry.group).to_lowercase(),
        label,
        entry.detail.as_deref().unwrap_or_default().to_lowercase(),
        entry.keywords.to_lowercase(),
        entry.hint.clone().unwrap_or_default().to_lowercase(),
    );
    subsequence_score(query, &combined).map(|score| (score - 50).min(700))
}

fn filtered(state: &Ui) -> Vec<Entry> {
    super::i18n::with_language(state.snapshot.profile.language, || localized_results(state))
}

fn localized_results(state: &Ui) -> Vec<Entry> {
    let query = state.palette_query.text.trim().to_lowercase();
    let entries = all_entries(state);
    let mut groups = GROUPS.map(|group| {
        let mut rows: Vec<_> = entries
            .iter()
            .filter(|entry| entry.group == group)
            .filter_map(|entry| score(&query, entry).map(|value| (value, entry)))
            .collect();
        rows.sort_by_key(|row| std::cmp::Reverse(row.0));
        rows
    });
    // Exact labels in later groups must beat incidental matches in command descriptions.
    groups.sort_by_key(|rows| std::cmp::Reverse(rows.first().map(|row| row.0)));
    groups
        .into_iter()
        .flatten()
        .map(|(_, entry)| entry.clone())
        .collect()
}

/// The selected row of the palette after clamping it to the current results.
fn selected_index(state: &Ui, results: &[Entry]) -> usize {
    if results.is_empty() {
        0
    } else {
        state.palette_selected.min(results.len() - 1)
    }
}

/// The clamped selected index, its label and the result count, for snapshots.
pub fn selection(state: &Ui) -> (usize, Option<String>, usize) {
    let results = filtered(state);
    let index = selected_index(state, &results);
    (
        index,
        results.get(index).map(|entry| entry.label.clone()),
        results.len(),
    )
}

fn run(state: &mut Ui, entry: &Entry, tx: &mut Tx) {
    match &entry.action {
        Action::Goto(screen) => state.goto(*screen),
        Action::GotoSettings(page) => state.goto_settings(*page),
        Action::NewGoof => state.new_goof(),
        Action::ToggleTheme => state.toggle_theme(),
        Action::Quit => state.quit(tx),
        Action::OpenGoof(goof_id) => state.open_goof(goof_id),
        Action::OpenInstance {
            instance_id,
            goof_id,
        } => state.open_instance(instance_id, goof_id),
        Action::StartInstance(goof_id, instance_id) => {
            let key = format!("start:{goof_id}");
            if state.dispatch(
                key,
                Command::StartSaved {
                    instance_id: instance_id.clone(),
                    replace: None,
                    goof_id: goof_id.clone(),
                },
            ) {
                tx.instant();
                state.open_instance(instance_id, goof_id);
            }
        }
        Action::StopInstance(instance_id) => {
            let key = format!("stop:{instance_id}");
            state.dispatch(
                key,
                Command::InstanceStop {
                    instance_id: instance_id.clone(),
                },
            );
        }
        Action::OpenOverlay(instance_id) => {
            let key = format!("overlay:{instance_id}");
            state.dispatch(
                key,
                Command::OpenOverlay {
                    instance_id: instance_id.clone(),
                },
            );
        }
        Action::CopyOverlayUrl(id, url) => super::placement::copy_url(state, tx, id, url),
        Action::Workspace(workspace) => {
            state.select_workspace(*workspace);
            state.goto(Screen::Studio);
        }
        Action::ArmStreamStop(instance_id) => {
            state.open_confirm(
                tr("Arm stream stop for this goof?"),
                tr("This goof can end your live OBS broadcast once. This can’t be undone."),
                tr("Arm stream stop"),
                format!("stream-stop:{instance_id}"),
                Command::InstanceStreamStop {
                    instance_id: instance_id.clone(),
                    armed: true,
                },
            );
        }
        Action::DisarmStreamStop(instance_id) => {
            let key = format!("stream-stop:{instance_id}");
            state.dispatch(
                key,
                Command::InstanceStreamStop {
                    instance_id: instance_id.clone(),
                    armed: false,
                },
            );
        }
        Action::Placement {
            instance_id,
            action,
        } => {
            if let Some(row) = state
                .snapshot
                .instances
                .iter()
                .find(|row| &row.id == instance_id && row.status == "running")
            {
                let goof = row.goof_id.clone();
                state.open_instance(instance_id, &goof);
            } else {
                return;
            }
            if matches!(action, PlacementAction::Stop) {
                super::placement::stop(state, instance_id.clone());
            } else {
                super::placement::open(state, instance_id.clone());
            }
        }
        Action::SetChatVisible(id, visible) => {
            let Some(run) = state
                .snapshot
                .instances
                .iter()
                .find(|i| i.id == *id && i.status == "running")
            else {
                return;
            };
            let goof = run.goof_id.clone();
            if state.screen != Screen::Studio
                || state.workspace != Workspace::Live
                || state.focus.instance_id.as_ref() != Some(id)
            {
                tx.instant();
                state.open_instance(id, &goof);
            }
            state.show_live_chat = *visible;
        }
        Action::OpenAlerts => {
            state.alerts_open = true;
        }
        Action::Command(command) => state.send(command.clone()),
    }
}

/// Keys handled by the palette input before the field editor sees them.
pub fn on_key(state: &mut Ui, event: &KeyEvent, tx: &mut Tx) -> bool {
    if state.palette_query.is_composing() {
        return false;
    }
    if event.key == Key::Escape {
        state.close_palette();
        return true;
    }
    if !event.mods.is_empty() {
        return false;
    }
    let results = filtered(state);
    if matches!(event.key, Key::Enter) {
        if let Some(entry) = results.get(selected_index(state, &results)).cloned() {
            state.close_palette();
            run(state, &entry, tx);
        }
        return true;
    }
    let current = selected_index(state, &results);
    let next = match event.key {
        Key::Up => {
            if results.is_empty() {
                0
            } else if current == 0 {
                results.len() - 1
            } else {
                current - 1
            }
        }
        Key::Down => {
            if results.is_empty() {
                0
            } else {
                (current + 1) % results.len()
            }
        }
        Key::Home => 0,
        Key::End => results.len().saturating_sub(1),
        _ => return false,
    };
    state.palette_selected = next;
    tx.scroll_into_view(format!("palette-row-{next}"));
    true
}

/// The scrim and dialog of the modal palette.
pub fn view(state: &Ui, pal: &Pal, win_w: f32, win_h: f32) -> (El, El) {
    let results = filtered(state);
    let selected = selected_index(state, &results);

    let mut list = col()
        .key("palette-results")
        .w_full()
        .min_w(0.0)
        .px(6.0)
        .pb(6.0)
        .gap(2.0);
    let mut active_group = "";
    let empty_list = results.is_empty();
    for (index, entry) in results.iter().enumerate() {
        if entry.group != active_group {
            active_group = entry.group;
            list = list.child(
                row()
                    .w_full()
                    .h(30.0)
                    .px(8.0)
                    .items_center()
                    .child(text(tr(entry.group)).font(GROUP).color(pal.text_faint)),
            );
        }
        let active = index == selected;
        let row_key = format!("palette-row-{index}");
        let action = entry.clone();
        let accessible = entry.label.clone();
        let mut line = row()
            .key(row_key)
            .w_full()
            .min_w(0.0)
            .h(32.0)
            .px(8.0)
            .gap(8.0)
            .items_center()
            .radius(ROW_RADIUS)
            .fill(if active { pal.layer2 } else { pal.bg_base })
            .hover(pal.hover)
            .press(pal.pressed)
            .checked(active)
            .clickable(pal, accessible);
        if let Some(icon) = Glyph::for_label(&entry.label) {
            line = line.child(glyph(
                icon,
                16.0,
                if active { pal.text } else { pal.icon_muted },
            ));
        }
        line = line.child(
            text(entry.label.clone())
                .font(UI)
                .color(pal.text)
                .shrink()
                .min_w(0.0)
                .truncate(),
        );
        if let Some(detail) = entry.detail.as_ref() {
            line = line.child(
                text(detail.clone())
                    .font(UI_SMALL)
                    .color(pal.text_muted)
                    .shrink()
                    .min_w(0.0)
                    .truncate(),
            );
        }
        line = line.child(el().grow(1.0));
        if let Some(hint) = entry.hint.as_ref() {
            line = line.child(keycap(pal, hint));
        }
        list = list.child(line.on_press(move |s: &mut Ui, tx: &mut Tx| {
            s.close_palette();
            run(s, &action, tx);
        }));
    }
    if empty_list {
        list = list.child(empty(pal, tr("No result matches the search")));
    }

    let input = super::widgets::field(
        pal,
        &state.palette_query,
        tr("Search goofs, commands and settings"),
    )
    .key("palette.input")
    .min_w(0.0)
    .px(6.0)
    .autofocus()
    .on_edit(|s: &mut Ui| &mut s.palette_query)
    .on_input_change(|s: &mut Ui, _| {
        s.palette_selected = 0;
    })
    .on_input_key(|s: &mut Ui, event, tx| on_key(s, event, tx));

    let header = row()
        .w_full()
        .min_w(0.0)
        .h(43.0)
        .px(6.0)
        .gap(6.0)
        .items_center()
        .child(input);

    let footer = row()
        .w_full()
        .min_w(0.0)
        .h(30.0)
        .px(10.0)
        .gap(6.0)
        .items_center()
        .flex_wrap()
        .child(keycap(pal, "↑"))
        .child(keycap(pal, "↓"))
        .child(text(tr("Navigate")).font(UI_SMALL).color(pal.text_faint))
        .child(keycap(pal, "Enter"))
        .child(text(tr("Open")).font(UI_SMALL).color(pal.text_faint))
        .child(keycap(pal, "Esc"))
        .child(text(tr("Close")).font(UI_SMALL).color(pal.text_faint));

    let width = (win_w - 32.0).clamp(0.0, PALETTE_W);
    let height = (win_h - 96.0).clamp(0.0, PALETTE_H);
    let left = ((win_w - width) / 2.0).max(0.0);
    let top = ((win_h - height) / 2.0).max(0.0);

    let scrim = el()
        .key("palette-scrim")
        .absolute(0.0, 0.0)
        .w_full()
        .h_full()
        .fill(pal.scrim);

    let dialog = col()
        .key("palette-dialog")
        .role("dialog")
        .label(tr("Command palette"))
        .absolute(left, top)
        .w(width)
        .h(height)
        .min_w(0.0)
        .gap(0.0)
        .radius(12.0)
        .fill(pal.bg_base)
        .border(1.0, pal.border_base)
        .modal_tx(true, |s: &mut Ui, _| s.close_palette())
        .child(header)
        .child(divider(pal))
        .child(
            list.scroll(rune::ScrollSpec::default())
                .shrink()
                .min_h(0.0)
                .grow(1.0),
        )
        .child(divider(pal))
        .child(footer);

    (scrim, dialog)
}
