//! Streamer panels: declarative `ui.*` trees, their capabilities and active contributions.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use goofs_protocol::{
    Effect, GoofConsentChange, PANEL_NODE_SPECS, PanelAction, PanelManifest, PanelNodeKind,
    PanelNodeSpec, PanelPropValue, PanelTree, PermissionAction, PermissionGrant,
};
use serde::Serialize;
use serde_json::Value;

use crate::contract::fingerprint;
use crate::runner::{CapabilityGate, GrantSet};
use crate::storage::Storage;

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
/// Longest bundled image alias a panel may name.
pub const MAX_PANEL_IMAGE_ALIAS: usize = 64;
/// Largest bundled image a panel alias may resolve to.
pub const MAX_PANEL_IMAGE_BYTES: u64 = 8 * 1024 * 1024;
const PANEL_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "svg"];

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

fn props_for(kind: PanelNodeKind) -> GoofResult<&'static PanelNodeSpec> {
    let name = kind_name(kind);
    PANEL_NODE_SPECS
        .iter()
        .find(|entry| entry.kind == name)
        .ok_or_else(|| GoofError::new("panel_kind", "unsupported panel node kind").with_path(name))
}

/// Whether a literal panel image prop names a safe bundled alias.
pub fn valid_panel_image_alias(value: &str) -> bool {
    let mut chars = value.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && value.len() <= MAX_PANEL_IMAGE_ALIAS
        && !value.contains("..")
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn image_alias_of(node: &goofs_protocol::PanelUiNode) -> Option<&str> {
    match node.props.get("image") {
        Some(PanelPropValue::PanelPropValueMember0(value)) => Some(value.as_str()),
        _ => None,
    }
}

/// Bundled image aliases under a goof's fixed assets directory; no URLs or paths.
pub fn bundled_panel_images(dir: &Path) -> GoofResult<BTreeMap<String, PathBuf>> {
    let assets = dir.join("assets");
    if !assets.exists() {
        return Ok(BTreeMap::new());
    }
    let assets = super::fsutil::resolve_confined(dir, "assets")?;
    let mut images = BTreeMap::new();
    let mut ambiguous = BTreeSet::new();
    let mut stack = vec![(assets, 0usize)];
    while let Some((current, depth)) = stack.pop() {
        let entries = std::fs::read_dir(&current).map_err(|error| {
            GoofError::new("io_error", format!("{}: {error}", current.display()))
        })?;
        for entry in entries {
            let entry = entry.map_err(|error| GoofError::new("io_error", error.to_string()))?;
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path)
                .map_err(|error| GoofError::new("io_error", error.to_string()))?;
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                if depth < 8 {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_PANEL_IMAGE_BYTES {
                continue;
            }
            let Some((stem, extension)) = name.rsplit_once('.') else {
                continue;
            };
            if stem.is_empty()
                || !PANEL_IMAGE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
            {
                continue;
            }
            for alias in [name.as_str(), stem] {
                if valid_panel_image_alias(alias)
                    && images.insert(alias.to_owned(), path.clone()).is_some()
                {
                    ambiguous.insert(alias.to_owned());
                }
            }
        }
    }
    images.retain(|alias, _| !ambiguous.contains(alias));
    Ok(images)
}

/// Checks every image prop resolves to a bundled image alias in the catalog.
pub fn validate_panel_image_aliases(
    tree: &PanelTree,
    images: &BTreeMap<String, PathBuf>,
) -> GoofResult<()> {
    for node in &tree.nodes {
        if let Some(alias) = image_alias_of(node)
            && !images.contains_key(alias)
        {
            return Err(GoofError::new(
                "panel_image_alias",
                "image alias must identify exactly one bundled image in assets/",
            )
            .with_path(format!("{}.image", node.id))
            .with_expected("bundled image under assets/"));
        }
    }
    Ok(())
}

/// Reads the bundled image aliases of a goof and checks every panel image prop.
pub fn validate_panel_images(
    tree: &PanelTree,
    dir: &Path,
) -> GoofResult<BTreeMap<String, PathBuf>> {
    let images = bundled_panel_images(dir)?;
    validate_panel_image_aliases(tree, &images)?;
    Ok(images)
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
    let mut rows = BTreeSet::new();
    let mut expanded = 0;
    let mut stack = vec![(tree.root_id.as_str(), 1usize, None)];
    while let Some((id, depth, copies)) = stack.pop() {
        if depth > MAX_PANEL_DEPTH {
            return Err(
                GoofError::new("panel_depth", "panel tree is nested too deeply")
                    .with_expected(format!("<= {MAX_PANEL_DEPTH}")),
            );
        }
        if !visited.insert(id) {
            return Err(GoofError::new("panel_tree", "panel tree has a cycle").with_path(id));
        }
        let node = by_id[id];
        expanded += copies.unwrap_or(1);
        if expanded > MAX_PANEL_NODES {
            return Err(GoofError::new(
                "panel_size",
                "expanded panel exceeds the node budget",
            ));
        }
        if copies.is_some() {
            rows.insert(id);
            if matches!(
                node.kind,
                PanelNodeKind::UiToggle
                    | PanelNodeKind::UiSlider
                    | PanelNodeKind::UiSelect
                    | PanelNodeKind::UiInput
                    | PanelNodeKind::UiTabs
            ) {
                return Err(GoofError::new(
                    "panel_item_control",
                    "use buttons with stable item IDs in repeated rows",
                ));
            }
        }
        let count = if let Some(source) = node.props.get("repeat") {
            let Some(PanelPropValue::PanelPropValueMember1(max)) = node.props.get("maxItems")
            else {
                return Err(GoofError::new("panel_repeat", "repeat needs maxItems"));
            };
            if copies.is_some()
                || !matches!(source, PanelPropValue::PanelPropValueMember3(_))
                || !(1.0..=64.0).contains(max)
                || max.fract() != 0.0
                || node.children.is_empty()
                || node.props.contains_key("items")
                || node.props.contains_key("bind")
            {
                return Err(GoofError::new(
                    "panel_repeat",
                    "use one state array, a child template and maxItems from 1 to 64",
                ));
            }
            Some(*max as usize)
        } else {
            copies
        };
        for child in &node.children {
            stack.push((child.as_str(), depth + 1, count));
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
            if (name == "action") != matches!(value, PanelPropValue::PanelPropValueMember4(_)) {
                return Err(GoofError::new(
                    "panel_action_path",
                    "use a fixed action ID on the action prop",
                ));
            }
            if name == "image" {
                let Some(alias) = (match value {
                    PanelPropValue::PanelPropValueMember0(value) => Some(value.as_str()),
                    _ => None,
                }) else {
                    return Err(GoofError::new(
                        "panel_image_alias",
                        "image must be a literal bundled image alias",
                    )
                    .with_path(format!("{}.image", node.id))
                    .with_expected("bundled image alias under assets/"));
                };
                if !valid_panel_image_alias(alias) {
                    return Err(GoofError::new(
                        "panel_image_alias",
                        "image must be a bundled alias, not a URL or path",
                    )
                    .with_path(format!("{}.image", node.id))
                    .with_expected("bundled image alias under assets/"));
                }
            }
            if matches!(name.as_str(), "visible" | "disabled")
                && !matches!(
                    value,
                    PanelPropValue::PanelPropValueMember2(_)
                        | PanelPropValue::PanelPropValueMember3(_)
                )
            {
                return Err(GoofError::new(
                    "panel_condition",
                    "condition requires a boolean or binding",
                ));
            }
            match value {
                PanelPropValue::PanelPropValueMember3(bind) => {
                    let prefix =
                        if rows.contains(node.id.as_str()) && bind.bind.starts_with("item.") {
                            "item."
                        } else {
                            "state."
                        };
                    check_path(&bind.bind, prefix)?;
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

#[cfg(feature = "rune-ui")]
#[derive(Debug, Clone)]
pub(crate) struct PanelBuild {
    tree: String,
    owner: String,
}

#[cfg(feature = "rune-ui")]
impl PanelBuild {
    pub(crate) fn new(record: &super::manifest::GoofRecord, tree: &str) -> Self {
        // A panel-only recompile may change layout and shortcuts, but not the logic behind an action.
        let panel = record.authoring.panel.as_deref();
        let files: Vec<_> = record
            .files
            .iter()
            .filter(|file| Some(file.path.as_str()) != panel)
            .collect();
        Self {
            tree: tree.to_owned(),
            owner: fingerprint(&serde_json::json!(files)),
        }
    }

    pub(crate) fn accepts(&self, active: &PanelManifest, reload: Option<&Self>) -> bool {
        self.tree == active.tree_fingerprint
            || reload.is_some_and(|p| p.tree == active.tree_fingerprint && p.owner == self.owner)
    }
}

/// Whether a panel contributes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PanelStatus {
    Active,
}

/// The result of compiling and activating a panel.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelOffer {
    pub status: PanelStatus,
    pub manifest: PanelManifest,
    pub active: Option<PanelManifest>,
    pub needs_consent: bool,
    pub changes: Vec<GoofConsentChange>,
}

/// The active panel of every goof or extension; consent is held by the owning package.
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
        if raw.is_empty() {
            return Ok(None);
        }
        let manifest: PanelManifest = serde_json::from_str(&raw)
            .map_err(|error| GoofError::new("invalid_panel", error.to_string()).with_path(key))?;
        manifest.validate()?;
        Ok(Some(manifest))
    }

    /// Makes one accepted panel tree contribute; the owning package already holds consent.
    pub fn activate(&self, manifest: &PanelManifest) -> GoofResult<()> {
        if let Some((key, value)) = self.change(&manifest.panel_id, Some(manifest))? {
            self.storage.set_setting(&key, &value)?;
        }
        Ok(())
    }

    pub(super) fn change(
        &self,
        id: &str,
        panel: Option<&PanelManifest>,
    ) -> GoofResult<Option<(String, String)>> {
        if let Some(manifest) = panel {
            manifest.validate()?;
            if manifest.panel_id != id {
                return Err(GoofError::new(
                    "invalid_panel",
                    "The panel belongs to another goof.",
                ));
            }
        }
        if self.active(id)?.as_ref() == panel {
            return Ok(None);
        }
        let value = panel
            .map(serde_json::to_string)
            .transpose()?
            .unwrap_or_default();
        Ok(Some((format!("{PANEL_ACTIVE_PREFIX}{id}"), value)))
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
    let action = checked_action(storage, panel_id, action_id, payload)?;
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

pub(crate) fn control_id(action: &str) -> &str {
    action.strip_prefix("action.").unwrap_or(action)
}

pub(crate) fn control(action: PanelAction) -> (String, Value) {
    let id = control_id(&action.action_id).to_owned();
    let value = match action.payload {
        Some(Value::Object(mut map)) if map.contains_key("value") => {
            map.remove("value").unwrap_or(Value::Null)
        }
        Some(value) => value,
        None => Value::Bool(true),
    };
    (id, value)
}

pub(crate) fn checked_action(
    storage: &Storage,
    panel_id: &str,
    action_id: &str,
    payload: Option<Value>,
) -> GoofResult<PanelAction> {
    let store = PanelStore::new(storage.clone());
    let active = store
        .active(panel_id)?
        .ok_or_else(|| GoofError::new("panel_inactive", "the panel does not contribute"))?;
    check_declared_action(&active, action_id, payload)
}

pub(crate) fn check_declared_action(
    active: &PanelManifest,
    action_id: &str,
    payload: Option<Value>,
) -> GoofResult<PanelAction> {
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
        panel_id: active.panel_id.clone(),
        action_id: action_id.to_string(),
        payload,
    };
    action.validate().map_err(|error| {
        GoofError::new("invalid_panel_action", error.message).with_path(action_id)
    })?;
    Ok(action)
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
