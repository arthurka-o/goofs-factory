use std::collections::BTreeSet;
use std::sync::LazyLock;

use rune::{El, Key, ScrollSpec, Tx, col, el, row};
use serde::Deserialize;

use super::i18n::{Language, tr};
use super::theme::{DIALOG_RADIUS, H1, H2, MD, Pal, Tone, UI_SMALL};
use super::widgets::{badge, button, divider, neutral_button, text};
use super::{Command, Screen, Ui};

const SEEN: &str = "beta.changelog.seen";
const LIST: &str = "changelog-list";
const TITLE: &str = "What’s new";

#[derive(Deserialize)]
struct Entry {
    id: String,
    kind: Kind,
    #[serde(default)]
    grouped: bool,
    en: Translation,
    ru: Translation,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    New,
    Improved,
    Fixed,
}

#[derive(Deserialize)]
struct Translation {
    title: String,
    body: String,
}

static ENTRIES: LazyLock<Vec<Entry>> = LazyLock::new(|| {
    #[cfg(release_notes)]
    let json = include_str!(env!("GOOFS_CHANGELOG"));
    #[cfg(all(not(release_notes), feature = "test-tooling"))]
    let json = include_str!("../../../../e2e/fixtures/changelog.json");
    #[cfg(not(any(release_notes, feature = "test-tooling")))]
    let json = "[]";
    serde_json::from_str(json).expect("validated beta changelog")
});

#[derive(Clone, Debug)]
pub(super) struct Launch {
    seen: BTreeSet<String>,
    automatic: bool,
}

impl Launch {
    pub(super) fn load(ctx: &super::model::CoreCtx, safe: impl FnOnce() -> bool) -> Self {
        let seen: BTreeSet<String> = ctx
            .setting(SEEN)
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default();
        let automatic = ENTRIES.iter().any(|entry| !seen.contains(&entry.id)) && safe();
        Self { seen, automatic }
    }
}

pub(super) fn baseline(ctx: &super::model::CoreCtx) {
    if ctx.setting(SEEN).is_none() {
        let ids: Vec<_> = ENTRIES.iter().map(|entry| &entry.id).collect();
        if let Err(error) = ctx
            .storage
            .set_setting(SEEN, &serde_json::json!(ids).to_string())
        {
            tracing::warn!(%error, "could not save initial changelog");
        }
    }
}

#[derive(Default)]
pub(super) struct Notes {
    seen: BTreeSet<String>,
    visible: Vec<&'static Entry>,
}

pub(super) fn open(state: &Ui) -> bool {
    !state.notes.visible.is_empty()
}

pub(super) fn check(state: &mut Ui) {
    if super::beta::gated(state) {
        dismiss(state);
    }
    let Some(launch) = state.snapshot.changelog.take() else {
        return;
    };
    state.notes.seen = launch.seen;
    if launch.automatic
        && state.screen == Screen::Dashboard
        && state.workspace != super::Workspace::Live
        && !state.palette
        && state.confirm.is_none()
        && state.feedback.is_none()
        && state.picker.is_none()
        && !state.alerts_open
        && state.dashboard_prompt.text.is_empty()
    {
        show(state, true);
    }
}

fn show(state: &mut Ui, unread_only: bool) {
    let notes = &mut state.notes;
    notes.visible = ENTRIES
        .iter()
        .filter(|e| !unread_only || !notes.seen.contains(&e.id))
        .collect();
    let previous = notes.seen.len();
    notes
        .seen
        .extend(notes.visible.iter().map(|entry| entry.id.clone()));
    // Mark every release's group as seen before showing just one at the end.
    notes.visible.sort_by_key(|entry| entry.grouped);
    notes.visible.dedup_by(|a, b| a.grouped && b.grouped);
    if notes.seen.len() != previous {
        let value = serde_json::json!(notes.seen).to_string();
        state.send(Command::SetSetting {
            key: SEEN.into(),
            value,
        });
    }
}

fn dismiss(state: &mut Ui) {
    state.notes.visible.clear();
}

pub(super) fn on_key(state: &mut Ui, key: &Key, tx: &mut Tx) -> bool {
    match key {
        Key::Escape | Key::Enter => dismiss(state),
        Key::PageDown | Key::Down => tx.scroll_page(LIST, 1),
        Key::PageUp | Key::Up => tx.scroll_page(LIST, -1),
        Key::Home => tx.scroll_to_y(LIST, 0.),
        Key::End => tx.scroll_to_bottom(LIST),
        _ => return false,
    }
    true
}

pub(super) fn available() -> bool {
    crate::integrations::server::beta_url().is_some() && !ENTRIES.is_empty()
}

pub(super) fn trigger(pal: &Pal) -> El {
    neutral_button(pal, tr(TITLE))
        .key("changelog-open")
        .on_press(|s: &mut Ui| show(s, false))
}

pub(super) fn overlay(root: El, state: &Ui, pal: &Pal, w: f32, h: f32) -> El {
    if !open(state) {
        return root;
    }
    let mut list = col()
        .key(LIST)
        .w_full()
        .gap(16.)
        .scroll(ScrollSpec::default())
        .max_h((h - 160.).max(40.));
    for (index, entry) in state.notes.visible.iter().enumerate() {
        if index > 0 {
            list = list.child(divider(pal));
        }
        let copy = match state.snapshot.profile.language {
            Language::English => &entry.en,
            Language::Russian => &entry.ru,
        };
        let (kind, tone) = match entry.kind {
            Kind::New => (tr("New feature"), Tone::Success),
            Kind::Improved => (tr("Improved"), Tone::Info),
            Kind::Fixed => (tr("Fixed"), Tone::Warning),
        };
        list = list.child(
            col()
                .w_full()
                .gap(5.)
                .items_start()
                .child(badge(pal, kind, tone))
                .child(text(&copy.title).font(H2).color(pal.text).w_full().wrap())
                .child(
                    text(&copy.body)
                        .font(MD)
                        .color(pal.text_muted)
                        .w_full()
                        .wrap(),
                ),
        );
    }
    let dialog = col()
        .key("changelog-dialog")
        .role("dialog")
        .label(tr(TITLE))
        .w((w - 24.).clamp(200., 540.))
        .padding(20.)
        .gap(16.)
        .radius(DIALOG_RADIUS)
        .fill(pal.layer1)
        .border(1., pal.border_base)
        .modal_tx(true, |s: &mut Ui, _| dismiss(s))
        .child(
            row()
                .w_full()
                .items_center()
                .gap(8.)
                .child(text(tr(TITLE)).font(H1).color(pal.text))
                .child(el().grow(1.))
                .child(
                    text(format!("v{}", state.snapshot.profile.version))
                        .font(UI_SMALL)
                        .color(pal.text_muted)
                        .truncate()
                        .shrink()
                        .min_w(0.),
                ),
        )
        .child(list)
        .child(
            row().w_full().child(el().grow(1.)).child(
                button(pal, tr("Done"))
                    .key("changelog-done")
                    .autofocus()
                    .on_press(dismiss),
            ),
        );
    root.child(
        col()
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .items_center()
            .justify_center()
            .fill(pal.scrim)
            .child(dialog),
    )
}
