//! The declarative panel plugin host: validated ui.* JSON trees rendered with OpenCode tokens.
//! Consent is pinned to tree bytes and capabilities; nothing here executes generated code.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use crate::rune_ui::widgets::text;
use goofs_protocol::{PanelManifest, PanelNodeKind, PanelPropValue, PanelTree, PanelUiNode};
use rune::{El, Image, ScrollSpec, col, el, row, spacer};
use serde_json::{Value, json};

pub use crate::goofs::panel::PANEL_FILE;
use crate::goofs::panel::{
    PanelStore, bundled_panel_images, panel_manifest, parse_panel_tree,
    validate_panel_image_aliases, validate_panel_tree,
};

use super::Ui;
use super::i18n::{counted, message, tr};
use super::model::CoreCtx;
use super::panel_actions::{self, ActionLayout, ActionStyle, ActionTemplate, PanelShortcut};
use super::surface::{Glyph, glyph, txt};
use super::theme::{
    BADGE, CARD_RADIUS, H1, H2, H3, Pal, ROW_H, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL,
};
use super::widgets::{Clickable, keycap};

/// Most panel bytes the host reads.
pub const MAX_PANEL_BYTES: usize = 512 * 1024;
/// Most panels the host lists.
pub const MAX_PANELS: usize = 32;
/// Deepest tree the renderer walks.
const MAX_RENDER_DEPTH: usize = 24;
/// Deepest state path the host resolves.
const MAX_PATH_SEGMENTS: usize = 8;

/// Whether a panel contributes or was rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PanelHostStatus {
    Active,
    Inactive,
    Rejected,
    #[default]
    Empty,
}

impl PanelHostStatus {
    /// The label the studio shows.
    pub fn label(self) -> &'static str {
        match self {
            PanelHostStatus::Active => tr("Contributing"),
            PanelHostStatus::Inactive => tr("Not applied"),
            PanelHostStatus::Rejected => tr("Rejected"),
            PanelHostStatus::Empty => tr("No panel"),
        }
    }

    /// The tone of the status badge.
    pub fn tone(self) -> Tone {
        match self {
            PanelHostStatus::Active => Tone::Success,
            PanelHostStatus::Inactive => Tone::Muted,
            PanelHostStatus::Rejected => Tone::Danger,
            PanelHostStatus::Empty => Tone::Muted,
        }
    }
}

/// One panel of the workspace: what contributes, what the files hold now and why they differ.
#[derive(Debug, Clone, Default)]
pub struct PanelEntry {
    pub panel_id: String,
    pub source: String,
    pub title: String,
    pub active: Option<PanelManifest>,
    pub(crate) reload: Option<crate::goofs::panel::PanelBuild>,
    pub candidate: Option<PanelManifest>,
    pub status: PanelHostStatus,
    pub error: Option<String>,
    pub actions: Vec<String>,
    pub binds: Vec<String>,
    pub node_count: usize,
    pub images: BTreeMap<String, PathBuf>,
}

impl PanelEntry {
    fn empty(panel_id: &str, source: &str) -> Self {
        Self {
            panel_id: panel_id.to_string(),
            source: source.to_string(),
            title: panel_id.to_string(),
            ..Self::default()
        }
    }

    /// Whether the workspace holds other bytes than the accepted contribution.
    pub fn diverged(&self) -> bool {
        match (&self.active, &self.candidate) {
            (Some(active), Some(candidate)) => {
                active.tree_fingerprint != candidate.tree_fingerprint
                    || active.capabilities != candidate.capabilities
            }
            (None, Some(_)) => true,
            _ => false,
        }
    }

    /// The capabilities the consent prompt lists.
    pub fn capabilities(&self) -> Vec<String> {
        let manifest = self.candidate.as_ref().or(self.active.as_ref());
        manifest
            .map(|manifest| {
                manifest
                    .capabilities
                    .iter()
                    .map(super::model::grant_label)
                    .collect()
            })
            .unwrap_or_default()
    }

    /// The fingerprint the consent is pinned to.
    pub fn fingerprint(&self) -> String {
        self.candidate
            .as_ref()
            .or(self.active.as_ref())
            .map(|manifest| manifest.tree_fingerprint.clone())
            .unwrap_or_default()
    }
}

fn candidate_paths(ctx: &CoreCtx) -> Vec<(String, String, PathBuf)> {
    let mut out = Vec::new();
    let goofs = ctx.paths.workspace.join("goofs");
    if let Ok(entries) = std::fs::read_dir(&goofs) {
        let mut ids: Vec<String> = entries
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        ids.sort();
        for id in ids {
            let path = goofs.join(&id).join(PANEL_FILE);
            if path.is_file() {
                out.push((id.clone(), format!("goof {id}"), path));
            }
        }
    }
    let packs = ctx.paths.workspace.join("extensions");
    if let Ok(entries) = std::fs::read_dir(&packs) {
        let mut ids: Vec<String> = entries
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();
        ids.sort();
        for id in ids {
            let Ok(versions) = std::fs::read_dir(packs.join(&id)) else {
                continue;
            };
            let mut names: Vec<String> = versions
                .flatten()
                .filter(|entry| entry.path().is_dir())
                .map(|entry| entry.file_name().to_string_lossy().to_string())
                .collect();
            names.sort();
            for version in names {
                let path = packs.join(&id).join(&version).join(PANEL_FILE);
                if path.is_file() {
                    out.push((id.clone(), format!("pack {id}@{version}"), path));
                }
            }
        }
    }
    out.truncate(MAX_PANELS);
    out
}

fn load_candidate_with_images(
    panel_id: &str,
    path: &Path,
    images: &BTreeMap<String, PathBuf>,
) -> Result<PanelManifest, String> {
    let bytes = std::fs::read(path).map_err(|error| format!("{}: {error}", path.display()))?;
    if bytes.len() > MAX_PANEL_BYTES {
        return Err(format!("{} exceeds the panel budget", path.display()));
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|error| format!("{} is not a panel tree: {error}", path.display()))?;
    let tree = parse_panel_tree(&value).map_err(|error| error.to_string())?;
    let derived = validate_panel_tree(&tree).map_err(|error| error.to_string())?;
    validate_panel_image_aliases(&tree, images).map_err(|error| error.to_string())?;
    panel_manifest(panel_id, tree, &derived).map_err(|error| error.to_string())
}

fn tree_title(tree: &PanelTree) -> Option<String> {
    let root = tree.nodes.iter().find(|node| node.id == tree.root_id)?;
    match root.props.get("title") {
        Some(PanelPropValue::PanelPropValueMember0(value)) => Some(value.clone()),
        _ => None,
    }
}

/// Reads the candidates of the workspace and reports the active panel; a failing candidate
/// keeps the active manifest and reports its error.
pub fn discover(ctx: &CoreCtx) -> Vec<PanelEntry> {
    let store = PanelStore::new(ctx.storage.clone());
    let mut entries: BTreeMap<String, PanelEntry> = BTreeMap::new();
    for (panel_id, source, path) in candidate_paths(ctx) {
        let entry = entries
            .entry(panel_id.clone())
            .or_insert_with(|| PanelEntry::empty(&panel_id, &source));
        let root = path.parent().unwrap_or_else(|| Path::new("."));
        match bundled_panel_images(root) {
            Ok(images) => {
                entry.images = images;
                match load_candidate_with_images(&panel_id, &path, &entry.images) {
                    Ok(manifest) => {
                        if let Some(title) = tree_title(&manifest.tree) {
                            entry.title = title;
                        }
                        entry.candidate = Some(manifest);
                        entry.error = None;
                    }
                    Err(error) => entry.error = Some(error),
                }
            }
            Err(error) => {
                entry.images.clear();
                entry.error = Some(error.to_string());
            }
        }
    }
    let mut out: Vec<PanelEntry> = entries.into_values().collect();
    for entry in &mut out {
        entry.active = store
            .active(&entry.panel_id)
            .ok()
            .flatten()
            .filter(|manifest| {
                validate_panel_tree(&manifest.tree).is_ok()
                    && validate_panel_image_aliases(&manifest.tree, &entry.images).is_ok()
            });
        let Some(candidate) = entry.candidate.clone() else {
            entry.status = if entry.active.is_some() {
                PanelHostStatus::Active
            } else {
                PanelHostStatus::Rejected
            };
            continue;
        };
        if let Ok(derived) = validate_panel_tree(&candidate.tree) {
            entry.actions = derived.actions;
            entry.binds = derived.binds;
            entry.node_count = derived.node_count;
        }
        entry.status = if entry.active.is_some() {
            PanelHostStatus::Active
        } else if entry.error.is_some() {
            PanelHostStatus::Rejected
        } else {
            PanelHostStatus::Inactive
        };
    }
    out.sort_by(|left, right| left.panel_id.cmp(&right.panel_id));
    out
}

fn value_text(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        Value::Bool(flag) => flag.to_string(),
        Value::Null => "—".to_string(),
        other => other.to_string(),
    }
}

fn parse_list(value: &str) -> Vec<String> {
    let trimmed = value.trim();
    if trimmed.starts_with('[')
        && let Ok(Value::Array(items)) = serde_json::from_str::<Value>(trimmed)
    {
        return items.iter().map(value_text).collect();
    }
    trimmed
        .split(',')
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .collect()
}

fn prop<'a>(node: &'a PanelUiNode, name: &str) -> Option<&'a PanelPropValue> {
    node.props.get(name)
}

pub(super) fn literal_str(node: &PanelUiNode, name: &str) -> Option<String> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember0(value) => Some(value.clone()),
        PanelPropValue::PanelPropValueMember1(value) => Some(value.to_string()),
        PanelPropValue::PanelPropValueMember2(value) => Some(value.to_string()),
        _ => None,
    }
}

fn literal_num(node: &PanelUiNode, name: &str) -> Option<f64> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember1(value) => Some(*value),
        PanelPropValue::PanelPropValueMember0(value) => value.parse().ok(),
        _ => None,
    }
}

fn literal_bool(node: &PanelUiNode, name: &str) -> Option<bool> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember2(value) => Some(*value),
        _ => None,
    }
}

fn bind_path(node: &PanelUiNode, name: &str) -> Option<String> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember3(bind) => Some(bind.bind.clone()),
        _ => None,
    }
}

fn action_prop(node: &PanelUiNode, name: &str) -> Option<String> {
    match prop(node, name)? {
        PanelPropValue::PanelPropValueMember4(action) => Some(action.action.clone()),
        _ => None,
    }
}

/// The action a node dispatches: its own prop first, then the node binding, then a control default.
pub(super) fn node_action(node: &PanelUiNode) -> Option<String> {
    action_prop(node, "action")
        .or_else(|| {
            node.binding
                .as_ref()
                .and_then(|binding| binding.action_id.clone())
        })
        .or_else(|| implicit_action(node))
}

fn implicit_action(node: &PanelUiNode) -> Option<String> {
    if !matches!(
        node.kind,
        PanelNodeKind::UiToggle
            | PanelNodeKind::UiSlider
            | PanelNodeKind::UiSelect
            | PanelNodeKind::UiInput
    ) {
        return None;
    }
    let control = node_state_path(node)
        .and_then(|path| path.strip_prefix("state.").map(str::to_string))
        .and_then(|rest| rest.rsplit('.').next().map(str::to_string))
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| node.id.clone());
    Some(format!("action.{control}"))
}

fn node_state_path(node: &PanelUiNode) -> Option<String> {
    bind_path(node, "bind").or_else(|| {
        node.binding
            .as_ref()
            .and_then(|binding| binding.state_path.clone())
    })
}

#[derive(Clone, Debug)]
pub enum PanelTarget {
    Live(String),
    Rehearsal(String),
}

pub(super) struct Bindings<'a> {
    pub state: &'a Value,
    pub item: Option<&'a Value>,
}

pub(super) struct Deck {
    pub actions: El,
    pub stats: Option<El>,
    pub inline: bool,
}

#[derive(Clone, Copy)]
struct Pad {
    width: f32,
    height: f32,
    first: bool,
    live: bool,
}

impl Pad {
    fn face(self) -> (f32, f32, f32) {
        if self.live {
            if self.width <= 170. {
                (13., 7., 8.)
            } else if self.width < 230. {
                (14., 9., 12.)
            } else {
                (15., 12., 20.)
            }
        } else if self.width <= 400. {
            (13., 4., 8.)
        } else if self.width <= 540. {
            (13.5, 8., 12.)
        } else {
            (14., 9., 19.)
        }
    }
}

struct RenderCtx<'a> {
    example: bool,
    ui: &'a Ui,
    pal: &'a Pal,
    by_id: &'a HashMap<&'a str, &'a PanelUiNode>,
    bindings: Bindings<'a>,
    panel_id: &'a str,
    target: &'a PanelTarget,
    shortcuts: &'a HashMap<String, PanelShortcut>,
    images: &'a BTreeMap<String, PathBuf>,
}

impl<'a> std::ops::Deref for RenderCtx<'a> {
    type Target = Bindings<'a>;
    fn deref(&self) -> &Self::Target {
        &self.bindings
    }
}

impl<'a> Bindings<'a> {
    fn resolve(&self, path: &str) -> Option<&'a Value> {
        let (root, rest) = path.split_once('.')?;
        let mut current = match root {
            "state" => self.state,
            "item" => self.item?,
            _ => return None,
        };
        for (depth, segment) in rest.split('.').enumerate() {
            if depth >= MAX_PATH_SEGMENTS || segment.is_empty() {
                return None;
            }
            current = match current {
                Value::Object(map) => map.get(segment)?,
                Value::Array(items) => items.get(segment.parse::<usize>().ok()?)?,
                _ => return None,
            };
        }
        Some(current)
    }

    fn text_value(&self, node: &PanelUiNode, name: &str) -> Option<String> {
        if let Some(path) = bind_path(node, name) {
            return self.resolve(&path).map(value_text);
        }
        literal_str(node, name)
    }

    pub(super) fn button_payload(&self, node: &PanelUiNode) -> Option<Value> {
        let value = match prop(node, "value")? {
            PanelPropValue::PanelPropValueMember0(s) => Value::String(s.clone()),
            PanelPropValue::PanelPropValueMember1(n) => json!(n),
            PanelPropValue::PanelPropValueMember2(b) => Value::Bool(*b),
            PanelPropValue::PanelPropValueMember3(b) => self.resolve(&b.bind)?.clone(),
            _ => return None,
        };
        if !matches!(value, Value::String(_) | Value::Bool(_) | Value::Number(_)) {
            return None;
        }
        Some(json!({"value":value}))
    }

    fn prop_bool(&self, node: &PanelUiNode, name: &str) -> Option<bool> {
        if let Some(path) = bind_path(node, name) {
            return self.resolve(&path).and_then(|value| value.as_bool());
        }
        literal_bool(node, name)
    }

    pub(super) fn visible(&self, node: &PanelUiNode) -> bool {
        !node.props.contains_key("visible") || self.prop_bool(node, "visible") == Some(true)
    }
    pub(super) fn disabled(&self, node: &PanelUiNode, payload: &Option<Value>) -> bool {
        (node.props.contains_key("disabled") && self.prop_bool(node, "disabled") != Some(false))
            || (node.props.contains_key("value") && payload.is_none())
            || self
                .text_value(node, "label")
                .is_none_or(|s| s.trim().is_empty())
    }
}
impl<'a> RenderCtx<'a> {
    fn text_value(&self, node: &PanelUiNode, name: &str) -> Option<String> {
        let value = self.bindings.text_value(node, name)?;
        if self.example && name == "label" && bind_path(node, name).is_none() {
            return Some(tr(&value).to_owned());
        }
        Some(value)
    }

    fn bound_text(&self, node: &PanelUiNode) -> Option<String> {
        let path = node_state_path(node)?;
        self.resolve(&path).map(value_text)
    }

    fn bound_num(&self, node: &PanelUiNode) -> Option<f64> {
        let path = node_state_path(node)?;
        self.resolve(&path).and_then(|value| value.as_f64())
    }

    fn bound_bool(&self, node: &PanelUiNode) -> Option<bool> {
        if let Some(value) = literal_bool(node, "value") {
            return Some(value);
        }
        let path = node_state_path(node)?;
        self.resolve(&path).and_then(|value| value.as_bool())
    }

    fn list_value(&self, node: &PanelUiNode, name: &str) -> Vec<String> {
        if let Some(path) = bind_path(node, name) {
            return match self.resolve(&path) {
                Some(Value::Array(items)) => items.iter().map(value_text).collect(),
                Some(Value::String(text)) => parse_list(text),
                _ => Vec::new(),
            };
        }
        literal_str(node, name)
            .map(|value| parse_list(&value))
            .unwrap_or_default()
    }

    fn tone(&self, node: &PanelUiNode) -> Tone {
        literal_str(node, "tone")
            .map(|value| Tone::parse(&value))
            .unwrap_or_default()
    }

    fn prop_text(&self, node: &PanelUiNode, name: &str) -> Option<String> {
        if let Some(path) = bind_path(node, name) {
            return self.resolve(&path).map(value_text);
        }
        literal_str(node, name)
    }

    fn prop_num(&self, node: &PanelUiNode, name: &str) -> Option<f64> {
        if let Some(path) = bind_path(node, name) {
            return self.resolve(&path).and_then(|value| value.as_f64());
        }
        literal_num(node, name)
    }

    fn image(&self, node: &PanelUiNode) -> Option<&Image> {
        let alias = literal_str(node, "image")?;
        let path = self.images.get(&alias)?;
        self.ui.panel_images.get(path)
    }

    fn paint(&self, node: &PanelUiNode, name: &str, fallback: rune::Color) -> rune::Color {
        let Some(value) = literal_str(node, name) else {
            return fallback;
        };
        if value.starts_with('#') {
            return rune::hex(&value).unwrap_or(fallback);
        }
        match Tone::parse(&value) {
            Tone::Default => fallback,
            tone => tone.fg(self.pal),
        }
    }

    fn fill_of(&self, node: &PanelUiNode, name: &str, fallback: rune::Color) -> rune::Color {
        let Some(value) = literal_str(node, name) else {
            return fallback;
        };
        if value.starts_with('#') {
            return rune::hex(&value).unwrap_or(fallback);
        }
        match Tone::parse(&value) {
            Tone::Default => fallback,
            tone => tone.bg(self.pal),
        }
    }

    fn press(&self, node: &PanelUiNode, element: El, payload: Option<Value>) -> El {
        let Some(action) = node_action(node) else {
            return element;
        };
        let label = self
            .text_value(node, "label")
            .filter(|label| !label.trim().is_empty())
            .or_else(|| self.text_value(node, "value"))
            .unwrap_or_else(|| action.clone());
        let panel_id = self.panel_id.to_string();
        let target = self.target.clone();
        element
            .clickable(self.pal, label)
            .on_press(move |s: &mut Ui| {
                s.dispatch_panel_action(&target, &panel_id, &action, payload.clone());
            })
    }

    fn repeat(&self, node: &PanelUiNode, depth: usize, path: &str) -> El {
        let max = literal_num(node, "maxItems").unwrap_or(1.).clamp(1., 64.) as usize;
        let items = self
            .resolve(path)
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default();
        let mut out = col().w_full().gap(6.);
        if let Some(label) = self.text_value(node, "label") {
            out = out.child(text(label).font(UI_SMALL).color(self.pal.text_muted));
        }
        if items.is_empty() {
            let empty = self
                .text_value(node, "empty")
                .unwrap_or_else(|| tr("Nothing here").into());
            return out.child(text(empty).font(UI).color(self.pal.text_muted));
        }
        let mut seen = std::collections::HashSet::new();
        for item in items.iter().take(max) {
            let Some(id) = item
                .get("id")
                .and_then(Value::as_str)
                .filter(|id| !id.trim().is_empty() && id.len() <= 128 && seen.insert(*id))
            else {
                return text(tr("Each row needs a unique short text ID."))
                    .color(self.pal.danger_fg);
            };
            let scope = RenderCtx {
                bindings: Bindings {
                    item: Some(item),
                    state: self.state,
                },
                ..*self
            };
            let row = col()
                .key(format!("{}:{id}", node.id))
                .w_full()
                .gap(4.)
                .children(scope.children_of(node, depth));
            out = out.child(row);
        }
        if items.len() > max {
            out = out.child(
                text(message("Showing {max} of {}", &[&max, &items.len()]))
                    .font(UI_SMALL)
                    .color(self.pal.text_muted),
            );
        }
        out
    }

    fn tomato_example(&self) -> bool {
        self.example && self.panel_id == "tomato-throw"
    }

    fn button(&self, node: &PanelUiNode, pad: Option<Pad>) -> El {
        let pal = self.pal;
        let label = self.text_value(node, "label").unwrap_or_default();
        let action = node_action(node);
        let payload = self.button_payload(node);
        let disabled = self.disabled(node, &payload);
        let tone = self.tone(node);
        let mut template = ActionTemplate::for_node(node);
        if pad.is_some_and(|p| p.first)
            && !node.props.contains_key("variant")
            && !node.props.contains_key("tone")
        {
            template.style = ActionStyle::Primary;
        }
        let pending = !disabled
            && action.as_ref().is_some_and(|action| {
                let key =
                    panel_actions::action_key(self.target, self.panel_id, action, payload.as_ref());
                self.ui.is_pending(&key)
            });
        let (fill, foreground) = match template.style {
            ActionStyle::Primary => (pal.accent, pal.text_contrast),
            ActionStyle::Destructive => (pal.danger_bg, pal.danger_fg),
            ActionStyle::Ghost => (pal.layer1, pal.text),
            ActionStyle::Secondary => (pal.button_neutral, tone.fg(pal)),
        };
        let (fill, foreground) = if pending {
            (pal.layer3, pal.text_faint)
        } else {
            (fill, foreground)
        };
        let shortcut = self.shortcuts.get(node.id.as_str());
        let mut element = if let Some(pad) = pad {
            let (size, gap, padding) = pad.face();
            let mut body = row()
                .min_w(0.)
                .max_w(pad.width)
                .min_h(if pad.live {
                    pad.height
                } else if pad.width < 475. {
                    39.
                } else {
                    44.
                })
                .px(padding)
                .py(7.)
                .items_center()
                .gap(gap)
                .radius(7.)
                .fill(fill)
                .hover(pal.hover)
                .press(pal.pressed);
            if template.style != ActionStyle::Primary {
                body = body.border(1., pal.border_base);
            }
            if pad.live {
                body = body.w(pad.width);
            }
            if (pad.live || !self.tomato_example())
                && let Some(image) = self.image(node)
            {
                let side = if !pad.live {
                    20.
                } else if pad.width < 170. {
                    24.
                } else if pad.width < 245. {
                    30.
                } else {
                    38.
                };
                body = body.child(
                    el().size(side, side)
                        .test_id("panel-button-image")
                        .a11y_hidden()
                        .pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
                );
            } else if pad.live || pad.width > 474. {
                let clear = action
                    .as_ref()
                    .is_some_and(|a| a.ends_with(".clear") || a.ends_with(".reset"));
                let g = if clear {
                    Glyph::Eraser
                } else if pad.first {
                    Glyph::Play
                } else {
                    Glyph::Turn
                };
                body = body.child(glyph(g, if pad.live { 21. } else { 15. }, foreground));
            }
            body = body.child(
                txt(&label, size, 560., size * 1.3, -size * 0.012, foreground)
                    .min_w(0.)
                    .shrink()
                    .wrap(),
            );
            if let Some(shortcut) = shortcut
                && (pad.live && pad.width >= 235. || !pad.live && pad.width >= 680.)
            {
                let color = if template.style == ActionStyle::Primary {
                    foreground
                } else {
                    pal.text_muted
                };
                if pad.live {
                    body = body.child(el().grow(1.));
                }
                body = body.child(row().pl(5.).child(txt(
                    &shortcut.label,
                    11.,
                    510.,
                    15.4,
                    0.,
                    color,
                )));
            }
            body
        } else {
            match template.layout {
                ActionLayout::Compact | ActionLayout::Default => {
                    let compact = template.layout == ActionLayout::Compact;
                    let height = if compact { 24.0 } else { ROW_H };
                    let padding = if compact { 8.0 } else { 11.0 };
                    let gap = if compact { 4.0 } else { 6.0 };
                    let font = if compact { UI_SMALL } else { UI_MED };
                    let side = if compact { 16.0 } else { 20.0 };
                    let mut body = row()
                        .h(height)
                        .px(padding)
                        .gap(gap)
                        .center_y()
                        .radius(ROW_RADIUS)
                        .fill(fill)
                        .border(1.0, pal.border_base)
                        .hover(pal.hover)
                        .press(pal.pressed);
                    if let Some(image) = self.image(node) {
                        body = body.child(
                            el().size(side, side)
                                .radius(4.0)
                                .a11y_hidden()
                                .pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
                        );
                    }
                    body = body.child(text(label.clone()).font(font).color(foreground));
                    if pending {
                        body = body.child(text("…").font(font).color(pal.text_faint));
                    }
                    if let Some(shortcut) = shortcut {
                        body = body.child(keycap(pal, &shortcut.label));
                    }
                    body
                }
                ActionLayout::Tile => {
                    let image = self.image(node);
                    let mut body = col()
                        .w(84.0)
                        .min_h(if image.is_some() { 84.0 } else { 64.0 })
                        .px(6.0)
                        .py(6.0)
                        .gap(4.0)
                        .items_center()
                        .justify_center()
                        .radius(ROW_RADIUS)
                        .fill(fill)
                        .border(1.0, pal.border_base)
                        .hover(pal.hover)
                        .press(pal.pressed);
                    if let Some(image) = image {
                        body = body.child(
                            el().w_full()
                                .h(38.0)
                                .radius(ROW_RADIUS)
                                .a11y_hidden()
                                .pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
                        );
                    }
                    body = body.child(
                        text(label.clone())
                            .font(UI_SMALL)
                            .color(foreground)
                            .w_full()
                            .align(rune::Align::Center)
                            .truncate(),
                    );
                    if shortcut.is_some() || pending {
                        let mut footer = row().gap(4.0).items_center();
                        if let Some(shortcut) = shortcut {
                            footer = footer.child(keycap(pal, &shortcut.label));
                        }
                        if pending {
                            footer = footer.child(text("…").font(UI_SMALL).color(pal.text_faint));
                        }
                        body = body.child(footer);
                    }
                    body
                }
            }
        };
        element = element.busy(pending);
        if disabled {
            element = element
                .role("button")
                .label(label)
                .disabled(true)
                .opacity(0.5);
        } else {
            element = self.press(node, element, payload);
        }
        if let Some(shortcut) = shortcut {
            element = element.description(message("Shortcut {}", &[&shortcut.label]));
        }
        element
    }

    // Keep authored layouts intact. A single plain button row can share the Studio toolbar.
    fn toolbar(&self, root: &str, w: f32, height: f32) -> Option<Deck> {
        let root = self.by_id.get(root)?;
        if root.kind != PanelNodeKind::UiScreen
            || !self.visible(root)
            || root
                .props
                .keys()
                .any(|k| !matches!(k.as_str(), "title" | "visible"))
        {
            return None;
        }
        let group = match root.children.as_slice() {
            [id] if self.by_id.get(id.as_str())?.kind == PanelNodeKind::UiRow => {
                self.by_id.get(id.as_str())?
            }
            _ => root,
        };
        if !self.visible(group)
            || (group.kind == PanelNodeKind::UiRow
                && group
                    .props
                    .keys()
                    .any(|k| !matches!(k.as_str(), "gap" | "visible")))
        {
            return None;
        }
        let mut buttons = vec![];
        let mut stats = vec![];
        let live = matches!(self.target, PanelTarget::Live(_));
        let stat = |value: String, label: &str| {
            row()
                .gap(4.)
                .items_center()
                .child(txt(value, 14., 600., 21., -0.168, self.pal.text))
                .child(txt(label, 13., 450., 19.5, -0.156, self.pal.text_faint))
        };
        for id in &group.children {
            let item = *self.by_id.get(id.as_str())?;
            if !self.visible(item) {
                continue;
            }
            if item.props.contains_key("repeat") || !item.children.is_empty() {
                return None;
            }
            match item.kind {
                PanelNodeKind::UiButton
                    if ActionTemplate::for_node(item).layout == ActionLayout::Default =>
                {
                    buttons.push(item)
                }
                PanelNodeKind::UiStat if !item.props.contains_key("delta") => {
                    let label = self.text_value(item, "label").unwrap_or_default();
                    let value = self
                        .text_value(item, "value")
                        .or_else(|| self.bound_text(item))
                        .unwrap_or_else(|| "—".into());
                    let unit = self
                        .text_value(item, "suffix")
                        .or_else(|| self.text_value(item, "unit"))
                        .unwrap_or_default();
                    if value.chars().count() > 10 || label.chars().count() > 24 {
                        return None;
                    }
                    if self.tomato_example()
                        && item.id == "hits"
                        && let Some(n) = self.state["hits"].as_u64()
                    {
                        stats.push(stat(value, counted(n, "hit", "hits", "total hits")));
                        if live && let Some(n) = self.state["splats"].as_u64() {
                            stats.push(stat(
                                n.to_string(),
                                counted(n, "splat", "splats", "total splats"),
                            ));
                        }
                    } else {
                        stats.push(stat(format!("{value}{unit}"), &label));
                    }
                }
                _ => return None,
            }
        }
        if buttons.is_empty() || buttons.len() > 3 || stats.len() > 3 {
            return None;
        }
        let gap = if live && w >= 500. {
            14.
        } else if w >= 540. {
            11.
        } else {
            8.
        };
        let count = buttons.len() as f32;
        let space = w - (count - 1.) * gap;
        let mut actions = row().min_w(0.).max_w(w).items_center().gap(gap).flex_wrap();
        for (index, item) in buttons.iter().enumerate() {
            let first = index == 0;
            let share = if buttons.len() == 2 {
                if first { 5. / 9. } else { 4. / 9. }
            } else {
                1. / count
            };
            let width = if !live || space / count < 128. {
                w
            } else {
                space * share
            };
            let pad = Pad {
                width,
                height,
                first,
                live,
            };
            actions = actions.child(self.button(item, Some(pad)).key(&item.id));
        }
        let stats = (!stats.is_empty()).then(|| {
            row()
                .min_w(0.)
                .gap(17.)
                .items_center()
                .flex_wrap()
                .children(stats)
        });
        Some(Deck {
            actions,
            stats,
            inline: true,
        })
    }

    fn children_of(&self, node: &PanelUiNode, depth: usize) -> Vec<El> {
        node.children
            .iter()
            .map(|child| self.node(child, depth + 1))
            .collect()
    }

    fn node(&self, id: &str, depth: usize) -> El {
        if depth > MAX_RENDER_DEPTH {
            return text("…").font(UI_SMALL).color(self.pal.text_faint);
        }
        let Some(node) = self.by_id.get(id).copied() else {
            return el();
        };
        if !self.visible(node) {
            return el();
        }
        if let Some(path) = bind_path(node, "repeat") {
            return self.repeat(node, depth, &path);
        }
        let pal = self.pal;
        let gap = literal_num(node, "gap").unwrap_or(8.0) as f32;
        let children = self.children_of(node, depth);
        match node.kind {
            PanelNodeKind::UiScreen => {
                let padding = literal_num(node, "padding").unwrap_or(12.0) as f32;
                let mut out = col().gap(gap).padding(padding);
                out = match literal_num(node, "width") {
                    Some(width) => out.w(width as f32),
                    None => out.w_full(),
                };
                out = match literal_num(node, "height") {
                    Some(height) => out.h(height as f32),
                    None => out,
                };
                out = out.fill(self.fill_of(node, "background", pal.bg_base));
                out.children(children)
            }
            PanelNodeKind::UiRow => {
                let mut out = row().w_full().gap(gap).items_center();
                if let Some(padding) = literal_num(node, "padding") {
                    out = out.padding(padding as f32);
                }
                out = align_items(out, literal_str(node, "align").as_deref());
                out = justify(out, literal_str(node, "justify").as_deref());
                if self.prop_bool(node, "wrap").unwrap_or_else(|| {
                    node.children.iter().any(|id| {
                        self.by_id
                            .get(id.as_str())
                            .is_some_and(|child| child.kind == PanelNodeKind::UiButton)
                    })
                }) {
                    out = out.flex_wrap();
                }
                out.children(children)
            }
            PanelNodeKind::UiColumn => {
                let mut out = col().w_full().gap(gap);
                if let Some(padding) = literal_num(node, "padding") {
                    out = out.padding(padding as f32);
                }
                if self.prop_bool(node, "wrap").unwrap_or(false) {
                    out = out.flex_wrap();
                }
                out = align_items(out, literal_str(node, "align").as_deref());
                justify(out, literal_str(node, "justify").as_deref()).children(children)
            }
            PanelNodeKind::UiStack => {
                let direction =
                    literal_str(node, "direction").unwrap_or_else(|| "column".to_string());
                let mut out = if direction == "row" {
                    row().w_full().gap(gap).items_center()
                } else {
                    col().w_full().gap(gap)
                };
                if let Some(padding) = literal_num(node, "padding") {
                    out = out.padding(padding as f32);
                }
                if let Some(radius) = literal_num(node, "radius") {
                    out = out.radius(radius as f32);
                }
                out = out.fill(self.fill_of(node, "background", pal.layer1));
                if let Some(border) = literal_num(node, "border") {
                    out = out.border(border as f32, pal.border_base);
                } else if let Some(border) = literal_str(node, "border") {
                    let color = rune::hex(&border)
                        .or_else(|| match Tone::parse(&border) {
                            Tone::Default => None,
                            tone => Some(tone.fg(pal)),
                        })
                        .unwrap_or(pal.border_base);
                    out = out.border(1.0, color);
                }
                if self.prop_bool(node, "wrap").unwrap_or(false) {
                    out = out.flex_wrap();
                }
                align_items(out, literal_str(node, "align").as_deref()).children(children)
            }
            PanelNodeKind::UiCard => {
                let tone = self.tone(node);
                let mut out = col()
                    .w_full()
                    .gap(8.0)
                    .padding(self.prop_num(node, "padding").unwrap_or(12.0) as f32)
                    .radius(self.prop_num(node, "radius").unwrap_or(CARD_RADIUS as f64) as f32)
                    .fill(self.fill_of(node, "background", pal.layer1))
                    .border(1.0, tone.border(pal));
                if let Some(title) = self.text_value(node, "title") {
                    out = out.child(text(title).font(H3).color(pal.text));
                }
                if let Some(subtitle) = self.text_value(node, "subtitle") {
                    out = out.child(text(subtitle).font(UI_SMALL).color(pal.text_muted));
                }
                if let Some(accent) = literal_str(node, "accentBar") {
                    let color = match Tone::parse(&accent) {
                        Tone::Default => rune::hex(&accent).unwrap_or(pal.accent),
                        tone => tone.fg(pal),
                    };
                    out = out.child(el().w_full().h(2.0).radius(1.0).fill(color));
                }
                out.children(children)
            }
            PanelNodeKind::UiText => {
                let mut value = self
                    .prop_text(node, "value")
                    .or_else(|| self.prop_text(node, "content"))
                    .or_else(|| self.bound_text(node))
                    .unwrap_or_default();
                if self.prop_bool(node, "uppercase").unwrap_or(false) {
                    value = value.to_uppercase();
                }
                let style = match literal_str(node, "size").as_deref() {
                    Some("small") => UI_SMALL,
                    Some("large") => H2,
                    Some("xlarge") => H1,
                    _ => UI,
                };
                let style = match self.prop_num(node, "weight") {
                    Some(weight) => rune::TextStyle {
                        weight: weight as f32,
                        ..style
                    },
                    None => style,
                };
                let mut out = text(value)
                    .font(style)
                    .color(self.paint(node, "color", self.tone(node).fg(pal)))
                    .wrap();
                if let Some(lines) = self.prop_num(node, "maxLines") {
                    out = out.max_lines(lines.max(1.0) as usize);
                }
                match literal_str(node, "align").as_deref() {
                    Some("center") => out = out.align(rune::Align::Center),
                    Some("end") | Some("right") => out = out.align(rune::Align::End),
                    _ => {}
                }
                out
            }
            PanelNodeKind::UiStat => {
                let label = self.text_value(node, "label").unwrap_or_default();
                let value = self
                    .text_value(node, "value")
                    .or_else(|| self.bound_text(node))
                    .unwrap_or_else(|| "—".to_string());
                let suffix = self
                    .text_value(node, "suffix")
                    .or_else(|| self.text_value(node, "unit"))
                    .unwrap_or_default();
                let delta = self.text_value(node, "delta").unwrap_or_default();
                col()
                    .gap(2.0)
                    .child(text(label).font(UI_SMALL).color(pal.text_muted))
                    .child(
                        row()
                            .gap(4.0)
                            .items_end()
                            .child(text(value).font(H1).color(self.tone(node).fg(pal)))
                            .child(text(suffix).font(UI_SMALL).color(pal.text_muted)),
                    )
                    .child(
                        text(delta.clone())
                            .font(UI_SMALL)
                            .color(if delta.starts_with('-') {
                                pal.danger_fg
                            } else {
                                pal.success_fg
                            }),
                    )
            }
            PanelNodeKind::UiButton => self.button(node, None),
            PanelNodeKind::UiToggle => {
                let checked = self
                    .prop_bool(node, "checked")
                    .or_else(|| self.bound_bool(node))
                    .unwrap_or(false);
                let disabled = self.prop_bool(node, "disabled").unwrap_or(false);
                let label = self.text_value(node, "label").unwrap_or_default();
                let track = row()
                    .w(28.0)
                    .h(16.0)
                    .radius(999.0)
                    .padding(2.0)
                    .fill(if checked { pal.accent } else { pal.layer4 })
                    .border(1.0, pal.border_base)
                    .justify_end()
                    .child(el().size(12.0, 12.0).radius(999.0).fill(pal.text_contrast));
                let mut element = row()
                    .min_w(0.)
                    .h(ROW_H)
                    .gap(8.0)
                    .items_center()
                    .hover(pal.hover)
                    .press(pal.pressed)
                    .child(track)
                    .child(text(label).font(UI).color(pal.text));
                if disabled {
                    element = element.opacity(0.5);
                } else {
                    element = self.press(node, element, Some(json!({ "value": !checked })));
                }
                element
            }
            PanelNodeKind::UiSlider => {
                let label = self.text_value(node, "label").unwrap_or_default();
                let min = literal_num(node, "min").unwrap_or(0.0);
                let max = literal_num(node, "max").unwrap_or(100.0);
                let step = literal_num(node, "step").unwrap_or(1.0).abs().max(0.0001);
                let value = self
                    .prop_num(node, "value")
                    .or_else(|| self.bound_num(node))
                    .unwrap_or(min)
                    .clamp(min, max);
                let disabled = self.prop_bool(node, "disabled").unwrap_or(false);
                let span = (max - min).max(step);
                let fraction = ((value - min) / span).clamp(0.0, 1.0) as f32;
                let lower = (value - step).clamp(min, max);
                let upper = (value + step).clamp(min, max);
                let track = row().w_full().h(6.0).radius(999.0).fill(pal.layer3).child(
                    el().w_frac(fraction)
                        .h_full()
                        .radius(999.0)
                        .fill(if disabled { pal.layer4 } else { pal.accent }),
                );
                let shown = if step >= 1.0 {
                    format!("{value:.0}")
                } else {
                    format!("{value:.2}")
                };
                let head = row()
                    .w_full()
                    .justify_between()
                    .items_center()
                    .child(text(label).font(UI_SMALL).color(pal.text_muted))
                    .child(text(shown).font(UI_SMALL).color(pal.text));
                let mut out = col().w_full().gap(6.0).child(head).child(track);
                if node_action(node).is_some() && !disabled {
                    let minus =
                        self.press(node, step_button("−", pal), Some(json!({ "value": lower })));
                    let plus =
                        self.press(node, step_button("+", pal), Some(json!({ "value": upper })));
                    out = out.child(row().gap(6.0).child(minus).child(plus));
                }
                out
            }
            PanelNodeKind::UiSelect => {
                let label = self.text_value(node, "label").unwrap_or_default();
                let options = self.list_value(node, "options");
                let current = self
                    .prop_text(node, "value")
                    .or_else(|| self.bound_text(node))
                    .unwrap_or_default();
                let disabled = self.prop_bool(node, "disabled").unwrap_or(false);
                let mut chips = row().gap(4.0).flex_wrap();
                for option in options {
                    let selected = option == current;
                    let chip = row()
                        .h(24.0)
                        .px(9.0)
                        .center_y()
                        .radius(ROW_RADIUS)
                        .fill(if selected {
                            pal.accent
                        } else {
                            pal.button_neutral
                        })
                        .border(1.0, pal.border_base)
                        .hover(pal.hover)
                        .press(pal.pressed)
                        .child(text(option.clone()).font(UI_SMALL).color(if selected {
                            pal.text_contrast
                        } else {
                            pal.text
                        }));
                    let chip = if disabled {
                        chip.opacity(0.5)
                    } else {
                        self.press(node, chip, Some(json!({ "value": option })))
                    };
                    chips = chips.child(chip);
                }
                col()
                    .w_full()
                    .gap(4.0)
                    .child(text(label).font(UI_SMALL).color(pal.text_muted))
                    .child(chips)
            }
            PanelNodeKind::UiInput => {
                let label = self.text_value(node, "label").unwrap_or_default();
                let disable = self.prop_bool(node, "disabled").unwrap_or(false);
                let placeholder = self
                    .text_value(node, "placeholder")
                    .or_else(|| self.prop_text(node, "value"))
                    .unwrap_or_else(|| tr("Value").to_string());
                let key = match self.target {
                    PanelTarget::Live(id) => format!("live.{}:{id}:{}", self.panel_id, node.id),
                    PanelTarget::Rehearsal(id) => format!("practice.{id}:{}", node.id),
                };
                let edit = self.ui.panel_input(&key).unwrap_or(&self.ui.panel_blank);
                let edit_key = key.clone();
                let mut field =
                    super::widgets::field(pal, edit, &placeholder).label(if label.is_empty() {
                        tr("Panel value").to_string()
                    } else {
                        label.clone()
                    });
                if disable {
                    field = field.opacity(0.5);
                } else {
                    field = field.on_edit(move |s: &mut Ui| s.panel_input_mut(&edit_key));
                }
                let mut out = col().w_full().gap(4.0);
                if !label.is_empty() {
                    out = out.child(text(label).font(UI_SMALL).color(pal.text_muted));
                }
                out = out.child(field);
                if let Some(action) = node_action(node)
                    && !disable
                {
                    let panel_id = self.panel_id.to_string();
                    let target = self.target.clone();
                    let read_key = key.clone();
                    let apply = row()
                        .h(24.0)
                        .px(9.0)
                        .center_y()
                        .radius(ROW_RADIUS)
                        .fill(pal.button_neutral)
                        .border(1.0, pal.border_base)
                        .hover(pal.hover)
                        .press(pal.pressed)
                        .child(text(tr("Set")).font(UI_SMALL).color(pal.text))
                        .clickable(pal, tr("Set"))
                        .on_press(move |s: &mut Ui| {
                            let value = s.panel_input_text(&read_key);
                            s.dispatch_panel_action(
                                &target,
                                &panel_id,
                                &action,
                                Some(json!({ "value": value })),
                            );
                        });
                    out = out.child(row().justify_end().child(apply));
                }
                out
            }
            PanelNodeKind::UiBadge => {
                let label = self
                    .text_value(node, "label")
                    .or_else(|| self.text_value(node, "value"))
                    .or_else(|| self.bound_text(node))
                    .unwrap_or_default();
                let tone = self.tone(node);
                let size = self.prop_num(node, "size").unwrap_or(11.0) as f32;
                let height = if size < 11.0 { 16.0 } else { 18.0 };
                row()
                    .h(height)
                    .px(6.0)
                    .items_center()
                    .radius(2.0)
                    .fill(tone.bg(pal))
                    .border(1.0, tone.border(pal))
                    .child(text(label).font(BADGE).color(tone.fg(pal)))
            }
            PanelNodeKind::UiDivider => {
                let color = self.paint(node, "color", pal.border_muted);
                let thickness = self.prop_num(node, "thickness").unwrap_or(1.0) as f32;
                if literal_str(node, "orientation").as_deref() == Some("vertical") {
                    el().w(thickness).h_full().fill(color)
                } else {
                    el().w_full().h(thickness).fill(color)
                }
            }
            PanelNodeKind::UiSpacer => match literal_num(node, "size") {
                Some(size) => el().h(size as f32),
                None => {
                    let grow = self.prop_num(node, "grow").unwrap_or(1.0) as f32;
                    spacer().grow(grow)
                }
            },
            PanelNodeKind::UiScroll => {
                let mut out = col()
                    .w_full()
                    .gap(gap)
                    .padding(self.prop_num(node, "padding").unwrap_or(0.0) as f32)
                    .fill(self.fill_of(node, "background", pal.bg_base))
                    .scroll(ScrollSpec::default())
                    .min_h(0.0);
                out = match literal_num(node, "height") {
                    Some(height) => out.h(height as f32),
                    None => out.grow(1.0),
                };
                out.children(children)
            }
            PanelNodeKind::UiTabs => {
                let tabs = self.list_value(node, "tabs");
                let current = self
                    .prop_text(node, "active")
                    .or_else(|| self.bound_text(node))
                    .unwrap_or_default();
                let mut strip = row().gap(2.0);
                for tab in tabs {
                    let selected = tab == current;
                    let chip = row()
                        .h(ROW_H)
                        .px(10.0)
                        .center_y()
                        .radius(ROW_RADIUS)
                        .fill(if selected { pal.layer2 } else { pal.bg_base })
                        .hover(pal.hover)
                        .press(pal.pressed)
                        .child(text(tab.clone()).font(UI_MED).color(if selected {
                            pal.text
                        } else {
                            pal.text_muted
                        }));
                    strip = strip.child(self.press(node, chip, Some(json!({ "value": tab }))));
                }
                col().w_full().gap(8.0).child(strip).children(children)
            }
            PanelNodeKind::UiList => {
                let mut items = self.list_value(node, "items");
                let max = self
                    .prop_num(node, "maxItems")
                    .unwrap_or(64.0)
                    .clamp(1.0, 64.0) as usize;
                items.truncate(max);
                let dense = self.prop_bool(node, "dense").unwrap_or(false);
                let mut out = col().w_full().gap(if dense { 0.0 } else { 2.0 });
                if let Some(label) = self.text_value(node, "label") {
                    out = out.child(text(label).font(UI_SMALL).color(pal.text_muted));
                }
                if items.is_empty() {
                    let empty = self
                        .text_value(node, "empty")
                        .unwrap_or_else(|| tr("Nothing here").to_string());
                    out = out.child(text(empty).font(UI).color(pal.text_muted));
                }
                for item in items {
                    out = out.child(
                        row()
                            .w_full()
                            .h(if dense { 24.0 } else { ROW_H })
                            .px(8.0)
                            .items_center()
                            .radius(ROW_RADIUS)
                            .child(text(item).font(UI).color(pal.text).truncate()),
                    );
                }
                out.children(children)
            }
        }
    }
}

fn align_items(element: El, align: Option<&str>) -> El {
    match align {
        Some("center") => element.items_center(),
        Some("end") => element.items_end(),
        Some("stretch") => element.items_stretch(),
        Some("start") => element.items_start(),
        _ => element,
    }
}

fn justify(element: El, value: Option<&str>) -> El {
    match value {
        Some("center") => element.justify_center(),
        Some("end") => element.justify_end(),
        Some("between") => element.justify_between(),
        Some("start") => element.justify_start(),
        _ => element,
    }
}

fn step_button(label: &str, pal: &Pal) -> El {
    row()
        .size(24.0, 24.0)
        .center()
        .radius(ROW_RADIUS)
        .fill(pal.button_neutral)
        .border(1.0, pal.border_base)
        .hover(pal.hover)
        .press(pal.pressed)
        .child(text(label).font(UI_MED).color(pal.text))
}

/// Renders one validated tree; the state resolves every $bind path.
pub(super) fn render(
    ui: &Ui,
    pal: &Pal,
    panel: panel_actions::ActivePanel<'_>,
    width: f32,
    height: f32,
) -> Deck {
    let panel_actions::ActivePanel {
        example,
        target,
        manifest,
        state,
        images,
        ..
    } = panel;
    let by_id: HashMap<&str, &PanelUiNode> = manifest
        .tree
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node))
        .collect();
    let shortcuts: HashMap<String, PanelShortcut> =
        panel_actions::shortcuts_for(ui, manifest, state)
            .into_iter()
            .map(|shortcut| (shortcut.node_id.clone(), shortcut))
            .collect();
    let ctx = RenderCtx {
        example,
        ui,
        pal,
        by_id: &by_id,
        bindings: Bindings { item: None, state },
        panel_id: manifest.panel_id.as_str(),
        target: &target,
        shortcuts: &shortcuts,
        images,
    };
    let root = &manifest.tree.root_id;
    ctx.toolbar(root, width, height).unwrap_or_else(|| Deck {
        actions: ctx.node(root, 0),
        stats: None,
        inline: false,
    })
}
