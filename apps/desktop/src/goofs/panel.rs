//! Streamer panels: declarative `ui.*` trees, their capabilities and hash-bound consent.

use std::collections::{BTreeSet, HashMap};
use std::path::Path;

use goofs_protocol::{
    Effect, GoofConsentChange, PanelAction, PanelManifest, PanelNodeKind, PanelPropValue,
    PanelTree, PermissionAction, PermissionGrant,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::contract::fingerprint;
use crate::runner::{CapabilityGate, GrantSet};
use crate::storage::{ConsentRecord, Storage, now_ms};

use super::error::{GoofError, GoofResult};

/// Most nodes of a panel tree.
pub const MAX_PANEL_NODES: usize = 256;
/// Compiled panel tree file in a workspace goof.
pub const PANEL_FILE: &str = "panel.json";
/// Settings key prefix of the action queue the core drains.
pub const PANEL_ACTION_JOURNAL: &str = "panel.actions.";
/// Most actions one panel queues for the core.
pub const MAX_PANEL_ACTIONS: usize = 64;
/// Deepest panel tree.
pub const MAX_PANEL_DEPTH: usize = 16;
/// Most children of one node.
pub const MAX_PANEL_CHILDREN: usize = 64;
/// Settings key prefix of the active panel manifest.
pub const PANEL_ACTIVE_PREFIX: &str = "panel.active.";
/// Settings key prefix of the panel consent.
pub const PANEL_CONSENT_PREFIX: &str = "panel.consent.";

/// The props one panel node kind accepts.
pub struct PanelKindProps {
    pub kind: &'static str,
    pub allowed: &'static [&'static str],
    pub required: &'static [&'static str],
    pub leaf: bool,
}

/// The props every panel node kind accepts, mirroring the harness compiler.
pub const PANEL_NODE_PROPS: &[PanelKindProps] = &[
    PanelKindProps {
        kind: "ui.screen",
        allowed: &["id", "title", "padding"],
        required: &[],
        leaf: false,
    },
    PanelKindProps {
        kind: "ui.row",
        allowed: &["id", "gap", "align", "justify", "wrap"],
        required: &[],
        leaf: false,
    },
    PanelKindProps {
        kind: "ui.column",
        allowed: &["id", "gap", "align", "justify"],
        required: &[],
        leaf: false,
    },
    PanelKindProps {
        kind: "ui.stack",
        allowed: &["id", "gap", "align", "direction"],
        required: &[],
        leaf: false,
    },
    PanelKindProps {
        kind: "ui.card",
        allowed: &["id", "title", "subtitle", "tone"],
        required: &[],
        leaf: false,
    },
    PanelKindProps {
        kind: "ui.text",
        allowed: &["id", "value", "bind", "tone", "size"],
        required: &[],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.stat",
        allowed: &["id", "label", "value", "bind", "unit", "tone"],
        required: &["label"],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.button",
        allowed: &["id", "label", "action", "variant", "tone"],
        required: &["label", "action"],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.toggle",
        allowed: &["id", "label", "bind", "value", "tone", "action"],
        required: &[],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.slider",
        allowed: &["id", "label", "bind", "min", "max", "step", "action"],
        required: &[],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.select",
        allowed: &["id", "label", "bind", "options", "action"],
        required: &[],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.input",
        allowed: &["id", "label", "bind", "placeholder", "value", "action"],
        required: &[],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.badge",
        allowed: &["id", "label", "value", "bind", "tone"],
        required: &[],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.divider",
        allowed: &["id", "orientation"],
        required: &[],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.spacer",
        allowed: &["id", "size"],
        required: &[],
        leaf: true,
    },
    PanelKindProps {
        kind: "ui.scroll",
        allowed: &["id", "height"],
        required: &[],
        leaf: false,
    },
    PanelKindProps {
        kind: "ui.tabs",
        allowed: &["id", "tabs", "bind"],
        required: &[],
        leaf: false,
    },
    PanelKindProps {
        kind: "ui.list",
        allowed: &["id", "items", "label", "bind"],
        required: &[],
        leaf: false,
    },
];

/// The wire name of a node kind.
pub fn kind_name(kind: PanelNodeKind) -> &'static str {
    match kind {
        PanelNodeKind::UiScreen => "ui.screen",
        PanelNodeKind::UiRow => "ui.row",
        PanelNodeKind::UiColumn => "ui.column",
        PanelNodeKind::UiStack => "ui.stack",
        PanelNodeKind::UiCard => "ui.card",
        PanelNodeKind::UiText => "ui.text",
        PanelNodeKind::UiStat => "ui.stat",
        PanelNodeKind::UiButton => "ui.button",
        PanelNodeKind::UiToggle => "ui.toggle",
        PanelNodeKind::UiSlider => "ui.slider",
        PanelNodeKind::UiSelect => "ui.select",
        PanelNodeKind::UiInput => "ui.input",
        PanelNodeKind::UiBadge => "ui.badge",
        PanelNodeKind::UiDivider => "ui.divider",
        PanelNodeKind::UiSpacer => "ui.spacer",
        PanelNodeKind::UiScroll => "ui.scroll",
        PanelNodeKind::UiTabs => "ui.tabs",
        PanelNodeKind::UiList => "ui.list",
    }
}

fn props_for(kind: PanelNodeKind) -> GoofResult<&'static PanelKindProps> {
    let name = kind_name(kind);
    PANEL_NODE_PROPS
        .iter()
        .find(|entry| entry.kind == name)
        .ok_or_else(|| GoofError::new("panel_kind", "unsupported panel node kind").with_path(name))
}

fn check_path(value: &str, prefix: &str) -> GoofResult<()> {
    let Some(rest) = value.strip_prefix(prefix) else {
        return Err(GoofError::new("panel_path", "path has the wrong prefix")
            .with_path(value)
            .with_expected(prefix));
    };
    if rest.is_empty()
        || !rest.split('.').all(|segment| {
            !segment.is_empty()
                && segment
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_')
        })
    {
        return Err(
            GoofError::new("panel_path", "path segments must be identifiers").with_path(value),
        );
    }
    Ok(())
}

/// What a validated panel tree binds to.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelDerived {
    pub binds: Vec<String>,
    pub actions: Vec<String>,
    pub node_count: usize,
}

/// Parses a flat panel tree from JSON.
pub fn parse_panel_tree(value: &Value) -> GoofResult<PanelTree> {
    serde_json::from_value(value.clone())
        .map_err(|error| GoofError::new("invalid_panel", error.to_string()))
}

/// Checks a flat panel tree against the generated schema, the prop table and tree structure.
pub fn validate_panel_tree(tree: &PanelTree) -> GoofResult<PanelDerived> {
    tree.validate()?;
    if tree.nodes.is_empty() {
        return Err(GoofError::new("invalid_panel", "panel tree has no nodes"));
    }
    if tree.nodes.len() > MAX_PANEL_NODES {
        return Err(
            GoofError::new("invalid_panel", "panel tree has too many nodes")
                .with_expected(format!("<= {MAX_PANEL_NODES}")),
        );
    }
    let mut by_id: HashMap<&str, &goofs_protocol::PanelUiNode> = HashMap::new();
    for node in &tree.nodes {
        if !node
            .id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            return Err(
                GoofError::new("panel_node_id", "node id has unsupported characters")
                    .with_path(node.id.clone()),
            );
        }
        if by_id.insert(node.id.as_str(), node).is_some() {
            return Err(
                GoofError::new("panel_duplicate_id", "node ids must be unique")
                    .with_path(node.id.clone()),
            );
        }
    }
    if !by_id.contains_key(tree.root_id.as_str()) {
        return Err(
            GoofError::new("panel_root", "root id is not a node of the tree")
                .with_path(tree.root_id.clone()),
        );
    }
    let mut parents: HashMap<&str, &str> = HashMap::new();
    for node in &tree.nodes {
        if node.children.len() > MAX_PANEL_CHILDREN {
            return Err(
                GoofError::new("panel_children", "node has too many children")
                    .with_path(node.id.clone()),
            );
        }
        for child in &node.children {
            if !by_id.contains_key(child.as_str()) {
                return Err(
                    GoofError::new("panel_child_ref", "child reference is dangling")
                        .with_path(child.clone()),
                );
            }
            if parents.insert(child.as_str(), node.id.as_str()).is_some() {
                return Err(
                    GoofError::new("panel_tree", "a node has more than one parent")
                        .with_path(child.clone()),
                );
            }
        }
    }
    if parents.contains_key(tree.root_id.as_str()) {
        return Err(GoofError::new(
            "panel_tree",
            "the root must not have a parent",
        ));
    }
    let mut visited: BTreeSet<&str> = BTreeSet::new();
    let mut stack = vec![(tree.root_id.as_str(), 1usize)];
    while let Some((id, depth)) = stack.pop() {
        if depth > MAX_PANEL_DEPTH {
            return Err(
                GoofError::new("panel_depth", "panel tree is nested too deeply")
                    .with_expected(format!("<= {MAX_PANEL_DEPTH}")),
            );
        }
        if !visited.insert(id) {
            return Err(GoofError::new("panel_tree", "panel tree has a cycle").with_path(id));
        }
        for child in &by_id[id].children {
            stack.push((child.as_str(), depth + 1));
        }
    }
    if visited.len() != tree.nodes.len() {
        return Err(GoofError::new(
            "panel_tree",
            "panel tree has unreachable nodes",
        ));
    }
    let mut binds = BTreeSet::new();
    let mut actions = BTreeSet::new();
    for node in &tree.nodes {
        let table = props_for(node.kind)?;
        if table.leaf && !node.children.is_empty() {
            return Err(
                GoofError::new("panel_children", "leaf node must not have children")
                    .with_path(node.id.clone()),
            );
        }
        for required in table.required {
            if !node.props.contains_key(*required) {
                return Err(
                    GoofError::new("panel_required_prop", "required prop is missing")
                        .with_path(format!("{}.{required}", node.id)),
                );
            }
        }
        for (name, value) in &node.props {
            if !table.allowed.contains(&name.as_str()) {
                return Err(GoofError::new(
                    "panel_unknown_prop",
                    "prop is not accepted by this kind",
                )
                .with_path(format!("{}.{name}", node.id))
                .with_expected(table.allowed.join(", ")));
            }
            match value {
                PanelPropValue::PanelPropValueMember3(bind) => {
                    check_path(&bind.bind, "state.")?;
                    binds.insert(bind.bind.clone());
                }
                PanelPropValue::PanelPropValueMember4(action) => {
                    check_path(&action.action, "action.")?;
                    actions.insert(action.action.clone());
                }
                _ => {}
            }
        }
        if let Some(binding) = &node.binding {
            if let Some(path) = &binding.state_path {
                check_path(path, "state.")?;
                binds.insert(path.clone());
            }
            if let Some(action) = &binding.action_id {
                check_path(action, "action.")?;
                actions.insert(action.clone());
            }
        }
        if let Some(action) = implicit_action_for(node) {
            check_path(&action, "action.")?;
            actions.insert(action);
        }
    }
    Ok(PanelDerived {
        binds: binds.into_iter().collect(),
        actions: actions.into_iter().collect(),
        node_count: tree.nodes.len(),
    })
}

/// The capabilities a panel needs: reading state and updating controls, nothing wider.
pub fn panel_capabilities(derived: &PanelDerived) -> Vec<PermissionGrant> {
    let mut capabilities = Vec::new();
    if !derived.binds.is_empty() {
        capabilities.push(PermissionGrant {
            action: PermissionAction::StateRead,
            resource: "state".to_string(),
            effect: Effect::Allow,
        });
    }
    if !derived.actions.is_empty() {
        capabilities.push(PermissionGrant {
            action: PermissionAction::ControlsUpdate,
            resource: "controls".to_string(),
            effect: Effect::Allow,
        });
    }
    capabilities
}

/// Builds the panel manifest with the fingerprint of its canonical tree.
pub fn panel_manifest(
    panel_id: &str,
    tree: PanelTree,
    derived: &PanelDerived,
) -> GoofResult<PanelManifest> {
    let payload = serde_json::to_value(&tree).unwrap_or(Value::Null);
    let manifest = PanelManifest {
        panel_id: panel_id.to_string(),
        tree_fingerprint: fingerprint(&payload),
        capabilities: panel_capabilities(derived),
        tree,
    };
    manifest.validate()?;
    Ok(manifest)
}

/// A consent pinned to the bytes and the capabilities of a panel.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelConsent {
    pub panel_id: String,
    pub tree_fingerprint: String,
    pub capabilities: Vec<PermissionGrant>,
    pub granted_at: i64,
}

/// Whether a panel contributes or waits for consent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PanelStatus {
    Active,
    PendingConsent,
}

/// The result of offering a compiled panel to the plugin host.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelOffer {
    pub status: PanelStatus,
    pub manifest: PanelManifest,
    pub active: Option<PanelManifest>,
    pub needs_consent: bool,
    pub changes: Vec<GoofConsentChange>,
}

/// What a consent decision changed.
#[derive(Debug, Clone, Serialize)]
pub struct PanelOutcome {
    pub active: Option<PanelManifest>,
    pub withdrawn: Option<PanelManifest>,
}

/// The accepted panel of every goof, with the consent that authorizes it.
#[derive(Debug, Clone)]
pub struct PanelStore {
    storage: Storage,
}

impl PanelStore {
    /// Builds a store over the local database.
    pub fn new(storage: Storage) -> Self {
        Self { storage }
    }

    /// The panel that currently contributes, if any.
    pub fn active(&self, panel_id: &str) -> GoofResult<Option<PanelManifest>> {
        let key = format!("{PANEL_ACTIVE_PREFIX}{panel_id}");
        let Some(raw) = self.storage.setting(&key)? else {
            return Ok(None);
        };
        let manifest: PanelManifest = serde_json::from_str(&raw)
            .map_err(|error| GoofError::new("invalid_panel", error.to_string()).with_path(key))?;
        manifest.validate()?;
        Ok(Some(manifest))
    }

    /// The recorded consent of a panel.
    pub fn consent(&self, panel_id: &str) -> GoofResult<Option<PanelConsent>> {
        let key = format!("{PANEL_CONSENT_PREFIX}{panel_id}");
        let Some(raw) = self.storage.setting(&key)? else {
            return Ok(None);
        };
        let consent: PanelConsent = serde_json::from_str(&raw)
            .map_err(|error| GoofError::new("invalid_consent", error.to_string()).with_path(key))?;
        Ok(Some(consent))
    }

    /// Offers a compiled panel: it becomes active only when the consent covers its bytes and
    /// capabilities; otherwise it waits and the previous panel keeps contributing.
    pub fn offer(&self, manifest: &PanelManifest) -> GoofResult<PanelOffer> {
        manifest.validate()?;
        let consent = self.consent(&manifest.panel_id)?;
        let covered = consent.as_ref().is_some_and(|consent| {
            consent.tree_fingerprint == manifest.tree_fingerprint
                && consent.capabilities == manifest.capabilities
        });
        let active = self.active(&manifest.panel_id)?;
        if covered {
            let unchanged = active
                .as_ref()
                .is_some_and(|current| current.tree_fingerprint == manifest.tree_fingerprint);
            if !unchanged {
                self.set_active(manifest)?;
            }
            return Ok(PanelOffer {
                status: PanelStatus::Active,
                manifest: manifest.clone(),
                active: Some(manifest.clone()),
                needs_consent: false,
                changes: Vec::new(),
            });
        }
        let mut changes = Vec::new();
        if let Some(consent) = &consent {
            if consent.tree_fingerprint != manifest.tree_fingerprint {
                changes.push(GoofConsentChange::Bytes);
            }
            if consent.capabilities != manifest.capabilities {
                changes.push(GoofConsentChange::Capabilities);
            }
        }
        Ok(PanelOffer {
            status: PanelStatus::PendingConsent,
            manifest: manifest.clone(),
            active,
            needs_consent: true,
            changes,
        })
    }

    /// Records a consent decision for the exact tree of a manifest.
    pub fn decide(&self, manifest: &PanelManifest, granted: bool) -> GoofResult<PanelOutcome> {
        manifest.validate()?;
        let previous = self.active(&manifest.panel_id)?;
        if !granted {
            return Ok(PanelOutcome {
                active: None,
                withdrawn: self.withdraw(&manifest.panel_id)?,
            });
        }
        let consent = PanelConsent {
            panel_id: manifest.panel_id.clone(),
            tree_fingerprint: manifest.tree_fingerprint.clone(),
            capabilities: manifest.capabilities.clone(),
            granted_at: now_ms(),
        };
        self.storage.set_setting(
            &format!("{PANEL_CONSENT_PREFIX}{}", manifest.panel_id),
            &serde_json::to_string(&consent)?,
        )?;
        for capability in &manifest.capabilities {
            self.storage.record_consent(&ConsentRecord {
                id: uuid::Uuid::new_v4().to_string(),
                subject_type: "panel".to_string(),
                subject_id: manifest.panel_id.clone(),
                digest: manifest.tree_fingerprint.clone(),
                action: serde_json::to_value(capability.action)
                    .ok()
                    .and_then(|value| value.as_str().map(str::to_string))
                    .unwrap_or_default(),
                resource: capability.resource.clone(),
                effect: "allow".to_string(),
                granted_at: consent.granted_at,
            })?;
        }
        let withdrawn = previous.filter(|current| {
            current.tree_fingerprint != manifest.tree_fingerprint
                || current.capabilities != manifest.capabilities
        });
        self.set_active(manifest)?;
        Ok(PanelOutcome {
            active: Some(manifest.clone()),
            withdrawn,
        })
    }

    /// Withdraws the contribution of a panel.
    pub fn withdraw(&self, panel_id: &str) -> GoofResult<Option<PanelManifest>> {
        let previous = self.active(panel_id)?;
        if previous.is_some() {
            self.storage
                .set_setting(&format!("{PANEL_ACTIVE_PREFIX}{panel_id}"), "")?;
        }
        Ok(previous)
    }

    fn set_active(&self, manifest: &PanelManifest) -> GoofResult<()> {
        self.storage.set_setting(
            &format!("{PANEL_ACTIVE_PREFIX}{}", manifest.panel_id),
            &serde_json::to_string(manifest)?,
        )?;
        Ok(())
    }
}

fn implicit_action_for(node: &goofs_protocol::PanelUiNode) -> Option<String> {
    if !matches!(
        node.kind,
        PanelNodeKind::UiToggle
            | PanelNodeKind::UiSlider
            | PanelNodeKind::UiSelect
            | PanelNodeKind::UiInput
    ) {
        return None;
    }
    if node.props.contains_key("action")
        || node
            .binding
            .as_ref()
            .and_then(|binding| binding.action_id.as_ref())
            .is_some()
    {
        return None;
    }
    let bind = match node.props.get("bind") {
        Some(PanelPropValue::PanelPropValueMember3(binding)) => Some(binding.bind.as_str()),
        _ => node
            .binding
            .as_ref()
            .and_then(|binding| binding.state_path.as_deref()),
    };
    let control = bind
        .and_then(|path| path.strip_prefix("state."))
        .and_then(|rest| rest.rsplit('.').next())
        .filter(|name| !name.is_empty())
        .unwrap_or(node.id.as_str());
    Some(format!("action.{control}"))
}

/// Writes the compiled panel tree into a workspace goof or removes a stale generated file.
pub fn install_panel_file(dir: &Path, manifest: Option<&PanelManifest>) -> GoofResult<()> {
    let path = dir.join(PANEL_FILE);
    match manifest {
        Some(manifest) => {
            let payload = serde_json::to_vec_pretty(&manifest.tree)?;
            super::fsutil::write_atomic(&path, &payload)
        }
        None => {
            if path.is_file() {
                std::fs::remove_file(&path)
                    .map_err(|error| GoofError::new("io_error", error.to_string()))?;
            }
            Ok(())
        }
    }
}

/// Queues one panel action after checking the accepted tree and its capabilities.
pub fn dispatch_panel_action(
    storage: &Storage,
    panel_id: &str,
    action_id: &str,
    payload: Option<Value>,
) -> GoofResult<()> {
    let store = PanelStore::new(storage.clone());
    let active = store
        .active(panel_id)?
        .ok_or_else(|| GoofError::new("panel_inactive", "the panel does not contribute"))?;
    let derived = validate_panel_tree(&active.tree)?;
    if !derived.actions.iter().any(|declared| declared == action_id) {
        return Err(GoofError::new(
            "panel_action_unknown",
            "the accepted tree does not declare this action",
        )
        .with_path(action_id));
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
        return Err(GoofError::new(
            "panel_capability",
            "the capability gate denies controls.update",
        ));
    }
    let action = PanelAction {
        panel_id: panel_id.to_string(),
        action_id: action_id.to_string(),
        payload,
    };
    action.validate().map_err(|error| {
        GoofError::new("invalid_panel_action", error.message).with_path(action_id)
    })?;
    let key = format!("{PANEL_ACTION_JOURNAL}{panel_id}");
    let mut queue: Vec<Value> = storage
        .setting(&key)?
        .and_then(|raw| serde_json::from_str::<Vec<Value>>(&raw).ok())
        .unwrap_or_default();
    queue.push(serde_json::to_value(&action)?);
    if queue.len() > MAX_PANEL_ACTIONS {
        let overflow = queue.len() - MAX_PANEL_ACTIONS;
        queue.drain(..overflow);
    }
    storage.set_setting(&key, &serde_json::to_string(&queue)?)?;
    Ok(())
}

/// Reads and clears the queued panel actions of one panel.
pub fn take_panel_actions(storage: &Storage, panel_id: &str) -> GoofResult<Vec<PanelAction>> {
    let key = format!("{PANEL_ACTION_JOURNAL}{panel_id}");
    let Some(raw) = storage.setting(&key)? else {
        return Ok(Vec::new());
    };
    let values: Vec<Value> = serde_json::from_str(&raw).unwrap_or_default();
    storage.set_setting(&key, "[]")?;
    Ok(values
        .into_iter()
        .filter_map(|value| serde_json::from_value::<PanelAction>(value).ok())
        .collect())
}

/// Counts actions waiting for an instance of the panel.
pub fn pending_panel_actions(storage: &Storage, panel_id: &str) -> GoofResult<usize> {
    let key = format!("{PANEL_ACTION_JOURNAL}{panel_id}");
    Ok(storage
        .setting(&key)?
        .and_then(|raw| serde_json::from_str::<Vec<Value>>(&raw).ok())
        .map(|queue| queue.len())
        .unwrap_or(0))
}
