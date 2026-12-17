//! The declarative panel plugin host: validated ui.* JSON trees rendered with OpenCode tokens.
//! Consent is pinned to tree bytes and capabilities; nothing here executes generated code.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use goofs_protocol::{
    PanelAction, PanelManifest, PanelNodeKind, PanelPropValue, PanelTree, PanelUiNode,
};
use rune::{El, ScrollSpec, col, el, row, spacer, text, text_input};
use serde_json::{Value, json};

use crate::goofs::panel::{
    PanelStatus, PanelStore, panel_manifest, parse_panel_tree, validate_panel_tree,
};
use crate::runner::{CapabilityGate, GrantSet};

use super::Ui;
use super::model::CoreCtx;
use super::theme::{
    BADGE, CARD_RADIUS, H1, H2, H3, Pal, ROW_H, ROW_RADIUS, Tone, UI, UI_MED, UI_SMALL,
};

/// The compiled tree a workspace goof or a panel pack may hold.
pub const PANEL_FILE: &str = "panel.json";
/// Most panel bytes the host reads.
pub const MAX_PANEL_BYTES: usize = 512 * 1024;
/// Most panels the host lists.
pub const MAX_PANELS: usize = 32;
/// Most actions one panel queues for the core.
pub const MAX_JOURNAL: usize = 64;
/// Settings key prefix of the action queue the core drains.
pub const PANEL_ACTION_JOURNAL: &str = "panel.actions.";
/// Deepest tree the renderer walks.
const MAX_RENDER_DEPTH: usize = 24;
/// Deepest state path the host resolves.
const MAX_PATH_SEGMENTS: usize = 8;

/// Whether a panel contributes, waits for a decision or was rejected.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PanelHostStatus {
    Active,
    PendingConsent,
    Rejected,
    #[default]
    Empty,
}

impl PanelHostStatus {
    /// The label the studio shows.
    pub fn label(self) -> &'static str {
        match self {
            PanelHostStatus::Active => "Contributing",
            PanelHostStatus::PendingConsent => "Needs consent",
            PanelHostStatus::Rejected => "Rejected",
            PanelHostStatus::Empty => "No panel",
        }
    }

    /// The tone of the status badge.
    pub fn tone(self) -> Tone {
        match self {
            PanelHostStatus::Active => Tone::Success,
            PanelHostStatus::PendingConsent => Tone::Warning,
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
    pub candidate: Option<PanelManifest>,
    pub status: PanelHostStatus,
    pub changes: Vec<String>,
    pub error: Option<String>,
    pub actions: Vec<String>,
    pub binds: Vec<String>,
    pub node_count: usize,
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

/// Reads, validates and fingerprints one candidate tree; nothing is executed.
pub fn load_candidate(panel_id: &str, path: &Path) -> Result<PanelManifest, String> {
    let bytes = std::fs::read(path).map_err(|error| format!("{}: {error}", path.display()))?;
    if bytes.len() > MAX_PANEL_BYTES {
        return Err(format!("{} exceeds the panel budget", path.display()));
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|error| format!("{} is not a panel tree: {error}", path.display()))?;
    let tree = parse_panel_tree(&value).map_err(|error| error.to_string())?;
    let derived = validate_panel_tree(&tree).map_err(|error| error.to_string())?;
    panel_manifest(panel_id, tree, &derived).map_err(|error| error.to_string())
}

fn tree_title(tree: &PanelTree) -> Option<String> {
    let root = tree.nodes.iter().find(|node| node.id == tree.root_id)?;
    match root.props.get("title") {
        Some(PanelPropValue::PanelPropValueMember0(value)) => Some(value.clone()),
        _ => None,
    }
}

/// Reads the candidates of the workspace and offers them to the consent store; a failing
/// candidate keeps the active manifest and reports its error.
pub fn discover(ctx: &CoreCtx) -> Vec<PanelEntry> {
    let store = PanelStore::new(ctx.storage.clone());
    let mut entries: BTreeMap<String, PanelEntry> = BTreeMap::new();
    for (panel_id, source, path) in candidate_paths(ctx) {
        let entry = entries
            .entry(panel_id.clone())
            .or_insert_with(|| PanelEntry::empty(&panel_id, &source));
        match load_candidate(&panel_id, &path) {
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
    let mut out: Vec<PanelEntry> = entries.into_values().collect();
    for entry in &mut out {
        entry.active = store.active(&entry.panel_id).ok().flatten();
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
        match store.offer(&candidate) {
            Ok(offer) => {
                entry.active = offer.active;
                entry.changes = offer
                    .changes
                    .iter()
                    .map(|change| match change {
                        goofs_protocol::GoofConsentChange::Bytes => "bytes".to_string(),
                        goofs_protocol::GoofConsentChange::Capabilities => {
                            "capabilities".to_string()
                        }
                    })
                    .collect();
                entry.status = match offer.status {
                    PanelStatus::Active => PanelHostStatus::Active,
                    PanelStatus::PendingConsent => PanelHostStatus::PendingConsent,
                };
            }
            Err(error) => {
                entry.error = Some(error.to_string());
                entry.status = PanelHostStatus::Rejected;
            }
        }
    }
    out.sort_by(|left, right| left.panel_id.cmp(&right.panel_id));
    out
}

/// Records a consent decision for the exact bytes and capabilities on disk.
pub fn decide(ctx: &CoreCtx, panel_id: &str, granted: bool) -> Result<String, String> {
    let path = candidate_paths(ctx)
        .into_iter()
        .find(|(id, _, _)| id == panel_id)
        .map(|(_, _, path)| path)
        .ok_or_else(|| format!("no panel file for {panel_id}"))?;
    let manifest = load_candidate(panel_id, &path)?;
    let store = PanelStore::new(ctx.storage.clone());
    let outcome = store
        .decide(&manifest, granted)
        .map_err(|error| error.to_string())?;
    Ok(if granted {
        match outcome.withdrawn {
            Some(previous) => format!(
                "accepted {}; the previous tree {} was withdrawn",
                manifest.tree_fingerprint, previous.tree_fingerprint
            ),
            None => format!("accepted {}", manifest.tree_fingerprint),
        }
    } else {
        "denied; the panel contributes nothing".to_string()
    })
}

/// Withdraws the contribution of one panel; the files stay.
pub fn withdraw(ctx: &CoreCtx, panel_id: &str) -> Result<String, String> {
    let store = PanelStore::new(ctx.storage.clone());
    let previous = store
        .withdraw(panel_id)
        .map_err(|error| error.to_string())?;
    Ok(match previous {
        Some(manifest) => format!("withdrew {}", manifest.tree_fingerprint),
        None => "nothing was contributing".to_string(),
    })
}

/// The core callback a panel action resolves to: the gate decides, then the action is queued.
pub fn dispatch(
    ctx: &CoreCtx,
    panel_id: &str,
    action_id: &str,
    payload: Option<Value>,
) -> Result<(), String> {
    let store = PanelStore::new(ctx.storage.clone());
    let active = store
        .active(panel_id)
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "the panel does not contribute".to_string())?;
    let derived = validate_panel_tree(&active.tree).map_err(|error| error.to_string())?;
    if !derived.actions.iter().any(|declared| declared == action_id) {
        return Err(format!("the accepted tree does not declare {action_id}"));
    }
    let mut grants = GrantSet::for_digest(active.tree_fingerprint.clone());
    for capability in &active.capabilities {
        let action = serde_json::to_value(capability.action)
            .ok()
            .and_then(|value| value.as_str().map(str::to_string))
            .unwrap_or_default();
        grants.allow(action, capability.resource.clone());
    }
    let gate = CapabilityGate::new(Vec::new(), grants);
    if !gate.allows("controls.update", "controls") {
        return Err("the capability gate denies controls.update".to_string());
    }
    let action = PanelAction {
        panel_id: panel_id.to_string(),
        action_id: action_id.to_string(),
        payload,
    };
    action.validate().map_err(|error| error.message.clone())?;
    let key = format!("{PANEL_ACTION_JOURNAL}{panel_id}");
    let mut queue: Vec<Value> = ctx
        .storage
        .setting(&key)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<Vec<Value>>(&raw).ok())
        .unwrap_or_default();
    queue.push(serde_json::to_value(&action).unwrap_or(Value::Null));
    if queue.len() > MAX_JOURNAL {
        let overflow = queue.len() - MAX_JOURNAL;
        queue.drain(..overflow);
    }
    let encoded = serde_json::to_string(&queue).map_err(|error| error.to_string())?;
    ctx.storage
        .set_setting(&key, &encoded)
        .map_err(|error| error.to_string())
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

fn resolve(state: &Value, path: &str) -> Option<Value> {
    let rest = path.strip_prefix("state.")?;
    let mut current = state;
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
    Some(current.clone())
}

fn parse_list(value: &str) -> Vec<String> {
    let trimmed = value.trim();
    if trimmed.starts_with('[') {
        if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(trimmed) {
            return items.iter().map(value_text).collect();
        }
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

fn literal_str(node: &PanelUiNode, name: &str) -> Option<String> {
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

/// The action a node dispatches: its own prop first, then the node binding.
fn node_action(node: &PanelUiNode) -> Option<String> {
    action_prop(node, "action").or_else(|| {
        node.binding
            .as_ref()
            .and_then(|binding| binding.action_id.clone())
    })
}

fn node_state_path(node: &PanelUiNode) -> Option<String> {
    bind_path(node, "bind").or_else(|| {
        node.binding
            .as_ref()
            .and_then(|binding| binding.state_path.clone())
    })
}

/// What the renderer needs to draw one tree.
struct RenderCtx<'a> {
    ui: &'a Ui,
    pal: &'a Pal,
    by_id: HashMap<&'a str, &'a PanelUiNode>,
    state: &'a Value,
    panel_id: &'a str,
}

impl<'a> RenderCtx<'a> {
    fn text_value(&self, node: &PanelUiNode, name: &str) -> Option<String> {
        if let Some(path) = bind_path(node, name) {
            return resolve(self.state, &path).map(|value| value_text(&value));
        }
        literal_str(node, name)
    }

    fn bound_text(&self, node: &PanelUiNode) -> Option<String> {
        let path = node_state_path(node)?;
        resolve(self.state, &path).map(|value| value_text(&value))
    }

    fn bound_num(&self, node: &PanelUiNode) -> Option<f64> {
        let path = node_state_path(node)?;
        resolve(self.state, &path).and_then(|value| value.as_f64())
    }

    fn bound_bool(&self, node: &PanelUiNode) -> Option<bool> {
        if let Some(value) = literal_bool(node, "value") {
            return Some(value);
        }
        let path = node_state_path(node)?;
        resolve(self.state, &path).and_then(|value| value.as_bool())
    }

    fn list_value(&self, node: &PanelUiNode, name: &str) -> Vec<String> {
        if let Some(path) = bind_path(node, name) {
            return match resolve(self.state, &path) {
                Some(Value::Array(items)) => items.iter().map(value_text).collect(),
                Some(Value::String(text)) => parse_list(&text),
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
            return resolve(self.state, &path).map(|value| value_text(&value));
        }
        literal_str(node, name)
    }

    fn prop_num(&self, node: &PanelUiNode, name: &str) -> Option<f64> {
        if let Some(path) = bind_path(node, name) {
            return resolve(self.state, &path).and_then(|value| value.as_f64());
        }
        literal_num(node, name)
    }

    fn prop_bool(&self, node: &PanelUiNode, name: &str) -> Option<bool> {
        if let Some(path) = bind_path(node, name) {
            return resolve(self.state, &path).and_then(|value| value.as_bool());
        }
        literal_bool(node, name)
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
        let panel_id = self.panel_id.to_string();
        element.on_press(move |s: &mut Ui| {
            s.dispatch_panel_action(&panel_id, &action, payload.clone());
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
                if self.prop_bool(node, "wrap").unwrap_or(false) {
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
                    .prop_text(node, "content")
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
            PanelNodeKind::UiButton => {
                let label = self.text_value(node, "label").unwrap_or_default();
                let disabled = self.prop_bool(node, "disabled").unwrap_or(false);
                let tone = self.tone(node);
                let (fill, foreground) = match (tone, literal_str(node, "variant").as_deref()) {
                    (Tone::Accent, _) | (_, Some("primary")) => (pal.accent, pal.text_contrast),
                    (Tone::Danger, _) | (_, Some("danger")) => (pal.danger_bg, pal.danger_fg),
                    (_, Some("ghost")) => (pal.layer1, pal.text),
                    _ => (pal.button_neutral, tone.fg(pal)),
                };
                let mut element = row()
                    .h(ROW_H)
                    .px(11.0)
                    .gap(6.0)
                    .center_y()
                    .radius(ROW_RADIUS)
                    .fill(fill)
                    .border(1.0, pal.border_base)
                    .hover(pal.hover)
                    .press(pal.pressed)
                    .child(text(label).font(UI_MED).color(foreground));
                if disabled {
                    element = element.opacity(0.5);
                } else {
                    element = self.press(node, element, None);
                }
                element
            }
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
                    .w_full()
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
                    .unwrap_or_else(|| "Value".to_string());
                let key = format!("{}:{}", self.panel_id, node.id);
                let edit = self.ui.panel_input(&key).unwrap_or(&self.ui.panel_blank);
                let edit_key = key.clone();
                let mut field = text_input(edit, UI)
                    .single_line()
                    .w_full()
                    .h(ROW_H)
                    .px(8.0)
                    .radius(ROW_RADIUS)
                    .fill(pal.layer1)
                    .border(1.0, pal.border_base)
                    .placeholder(placeholder, pal.text_faint);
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
                        .child(text("Set").font(UI_SMALL).color(pal.text))
                        .on_press(move |s: &mut Ui| {
                            let value = s.panel_input_text(&read_key);
                            s.dispatch_panel_action(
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
                let max = self.prop_num(node, "maxItems").unwrap_or(64.0).max(1.0) as usize;
                let total = items.len();
                items.truncate(max);
                let dense = self.prop_bool(node, "dense").unwrap_or(false);
                let mut out = col().w_full().gap(if dense { 0.0 } else { 2.0 });
                if let Some(label) = self.text_value(node, "label") {
                    out = out.child(text(label).font(UI_SMALL).color(pal.text_muted));
                }
                if items.is_empty() {
                    let empty = self
                        .text_value(node, "empty")
                        .unwrap_or_else(|| "Nothing here".to_string());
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
                let _ = total;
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
pub fn render(ui: &Ui, pal: &Pal, manifest: &PanelManifest, state: &Value) -> El {
    let by_id: HashMap<&str, &PanelUiNode> = manifest
        .tree
        .nodes
        .iter()
        .map(|node| (node.id.as_str(), node))
        .collect();
    let ctx = RenderCtx {
        ui,
        pal,
        by_id,
        state,
        panel_id: manifest.panel_id.as_str(),
    };
    ctx.node(&manifest.tree.root_id, 0)
}

/// A short fingerprint for the consent prompt.
pub fn short_fingerprint(fingerprint: &str) -> String {
    fingerprint.chars().take(12).collect()
}
