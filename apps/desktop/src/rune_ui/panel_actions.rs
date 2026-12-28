//! Shared panel action templates, stable button shortcuts and active target resolution.

use std::collections::HashMap;

use goofs_protocol::{PanelManifest, PanelNodeKind, PanelUiNode};
use rune::{KeyEvent, Keybind, Tx};
use serde_json::Value;
#[cfg(feature = "test-tooling")]
use serde_json::json;

use super::panel_host::{Bindings, PanelTarget, literal_str, node_action};
use super::shortcuts;
use super::theme::Tone;
use super::{Screen, Ui, Workspace};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActionStyle {
    Primary,
    Secondary,
    Destructive,
    Ghost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ActionLayout {
    Default,
    Compact,
    Tile,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ActionTemplate {
    pub style: ActionStyle,
    pub layout: ActionLayout,
}

impl ActionTemplate {
    pub fn for_node(node: &PanelUiNode) -> Self {
        let tone = literal_str(node, "tone")
            .as_deref()
            .map(Tone::parse)
            .unwrap_or_default();
        Self::parse(literal_str(node, "variant").as_deref(), tone)
    }

    fn parse(variant: Option<&str>, tone: Tone) -> Self {
        let mut requested = None;
        let mut layout = ActionLayout::Default;
        for token in variant
            .unwrap_or_default()
            .split(|c: char| c.is_ascii_whitespace() || matches!(c, ',' | '+' | '-' | '_' | '/'))
        {
            match token.to_ascii_lowercase().as_str() {
                "primary" | "accent" => requested = Some(ActionStyle::Primary),
                "destructive" | "danger" | "delete" => requested = Some(ActionStyle::Destructive),
                "secondary" | "neutral" | "default" => requested = Some(ActionStyle::Secondary),
                "ghost" => requested = Some(ActionStyle::Ghost),
                "compact" | "small" => layout = ActionLayout::Compact,
                "tile" | "large" => layout = ActionLayout::Tile,
                _ => {}
            }
        }
        let style = if tone == Tone::Danger || requested == Some(ActionStyle::Destructive) {
            ActionStyle::Destructive
        } else if tone == Tone::Accent || requested == Some(ActionStyle::Primary) {
            ActionStyle::Primary
        } else if requested == Some(ActionStyle::Ghost) {
            ActionStyle::Ghost
        } else {
            ActionStyle::Secondary
        };
        Self { style, layout }
    }
}

#[derive(Clone, Debug)]
pub struct PanelShortcut {
    pub node_id: String,
    pub action: String,
    #[cfg(feature = "test-tooling")]
    pub spec: &'static str,
    pub label: String,
    pub bind: Keybind,
    enabled: bool,
    payload: Option<Value>,
}

pub struct ActivePanel<'a> {
    pub example: bool,
    pub target: PanelTarget,
    pub panel_id: &'a str,
    pub manifest: &'a PanelManifest,
    pub images: &'a std::collections::BTreeMap<String, std::path::PathBuf>,
    pub state: &'a Value,
}

pub fn action_key(
    target: &PanelTarget,
    panel_id: &str,
    action_id: &str,
    payload: Option<&Value>,
) -> String {
    let scope = match target {
        PanelTarget::Live(id) => format!("panel.live.{id}"),
        PanelTarget::Rehearsal(id) => format!("panel.practice.{id}"),
    };
    let mut key = format!("{scope}:{panel_id}:{action_id}");
    if let Some(payload) = payload {
        key.push(':');
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hash = DefaultHasher::new();
        payload.hash(&mut hash);
        key.push_str(&format!("{:x}", hash.finish()));
    }
    key
}

pub fn shortcuts_for(ui: &Ui, manifest: &PanelManifest, state: &Value) -> Vec<PanelShortcut> {
    let tree = &manifest.tree;
    let nodes: HashMap<_, _> = tree.nodes.iter().map(|n| (n.id.as_str(), n)).collect();
    let mut counts = HashMap::new();
    for button in tree
        .nodes
        .iter()
        .filter(|n| n.kind == PanelNodeKind::UiButton)
    {
        if let Some(action) = node_action(button) {
            *counts.entry(action).or_insert(0) += 1;
        }
    }
    let bindings = Bindings { state, item: None };
    let mut stack = vec![(tree.root_id.as_str(), true)];
    let mut chords = shortcuts::PANEL_SHORTCUT_SPECS.iter().copied();
    let mut out = Vec::new();
    while let Some((id, parent_visible)) = stack.pop() {
        let Some(node) = nodes.get(id).copied() else {
            continue;
        };
        if node.props.contains_key("repeat") {
            continue;
        }
        let visible = parent_visible && bindings.visible(node);
        if node.kind != PanelNodeKind::UiButton {
            stack.extend(node.children.iter().rev().map(|id| (id.as_str(), visible)));
            continue;
        }
        let Some(action) = node_action(node) else {
            continue;
        };
        if counts.get(&action) != Some(&1)
            || ActionTemplate::for_node(node).style == ActionStyle::Destructive
        {
            continue;
        }
        // Hidden actions keep their slot so revealing one never moves another shortcut.
        let Some(spec) = chords.next() else {
            break;
        };
        let Ok(bind) = spec.parse::<Keybind>() else {
            continue;
        };
        let label = bind.label();
        if ui
            .snapshot
            .profile
            .shortcuts
            .iter()
            .any(|row| row.display == label)
        {
            continue;
        }
        let payload = bindings.button_payload(node);
        let enabled = visible && !bindings.disabled(node, &payload);
        out.push(PanelShortcut {
            node_id: node.id.clone(),
            action,
            bind,
            label,
            payload,
            enabled,
            #[cfg(feature = "test-tooling")]
            spec,
        });
    }
    out
}
pub fn active_panel(state: &Ui) -> Option<ActivePanel<'_>> {
    if state.screen != Screen::Studio {
        return None;
    }
    let goof_id = state.focus.goof_id.as_deref()?;
    let (target, value, example, run) = match state.workspace {
        Workspace::Configure => return None,
        Workspace::Live => {
            let live = state
                .focused_instance(goof_id)
                .filter(|row| row.status == "running")?;
            (
                PanelTarget::Live(live.id.clone()),
                &live.state,
                live.example_panel.as_deref(),
                Some(live.access.as_ref()?),
            )
        }
        Workspace::Rehearse => {
            let rehearsal = state
                .snapshot
                .rehearsal
                .as_ref()
                .filter(|rehearsal| rehearsal.goof_id == goof_id)?;
            (
                PanelTarget::Rehearsal(rehearsal.id.clone()),
                rehearsal.state.as_ref(),
                rehearsal.example_panel.as_deref(),
                None,
            )
        }
    };
    let (manifest, images) = if let Some(example) = example {
        (&example.manifest, &example.images)
    } else {
        let entry = state
            .snapshot
            .panels
            .iter()
            .find(|entry| entry.panel_id == goof_id)?;
        let active = entry.active.as_ref()?;
        if let Some(run) = run
            && !run.panel.as_ref()?.accepts(active, entry.reload.as_ref())
        {
            return None;
        }
        (active, &entry.images)
    };
    Some(ActivePanel {
        example: example.is_some(),
        images,
        target,
        panel_id: goof_id,
        manifest,
        state: value,
    })
}

#[cfg(feature = "test-tooling")]
pub fn snapshot_shortcuts(state: &Ui) -> Vec<Value> {
    let Some(panel) = active_panel(state) else {
        return Vec::new();
    };
    let target = match &panel.target {
        PanelTarget::Live(id) => format!("live:{id}"),
        PanelTarget::Rehearsal(id) => format!("rehearsal:{id}"),
    };
    shortcuts_for(state, panel.manifest, panel.state)
        .into_iter()
        .map(|shortcut| {
            json!({
                "nodeId": shortcut.node_id,
                "action": shortcut.action,
                "spec": shortcut.spec,
                "label": shortcut.label,
                "target": target.clone(),
            })
        })
        .collect()
}

pub fn handle_key(state: &mut Ui, event: &KeyEvent, tx: &Tx) -> bool {
    if suspended(state, tx) {
        return false;
    }
    let Some(panel) = active_panel(state) else {
        return false;
    };
    let Some(shortcut) = shortcuts_for(state, panel.manifest, panel.state)
        .into_iter()
        .find(|s| s.bind.matches_tx(event, tx))
    else {
        return false;
    };
    if shortcut.enabled {
        let id = panel.panel_id.to_owned();
        state.dispatch_panel_action(&panel.target, &id, &shortcut.action, shortcut.payload);
    }
    true
}

fn suspended(state: &Ui, tx: &Tx) -> bool {
    state.screen != Screen::Studio
        || state.workspace == Workspace::Configure
        || state.palette
        || state.picker.is_some()
        || state.studio_sheet.is_some()
        || state.simulation.editing()
        || state.confirm.is_some()
        || state.alerts_open
        || state.integrations_open
        || tx.text_focused()
        || tx.key_repeat()
}
