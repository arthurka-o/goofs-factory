//! The approved creation contract: observable behaviour items and their edit rules.

use std::collections::{BTreeMap, HashSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::goofs::error::{GoofError, GoofResult};

/// The most active behaviour sentences a contract may carry.
pub const MAX_ACTIVE_ITEMS: usize = 7;
/// The longest one behaviour sentence may be, in characters.
pub const MAX_ITEM_CHARS: usize = 512;
/// The longest creation description, in characters.
pub const MAX_DESCRIPTION_CHARS: usize = 4_000;
/// The most characters of a generated goof name the service keeps.
pub const MAX_GENERATED_NAME_CHARS: usize = 48;
pub const MAX_CARD_CHARS: usize = 72;

/// A behaviour proposed by the interpreter before the server assigns an id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NewContractItem {
    /// One observable behaviour sentence for a streamer.
    pub text: String,
    /// True when the sentence acts under the streamer's identity.
    #[serde(default)]
    pub outward: bool,
}

/// One editable contract item as sent by a caller.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContractItemInput {
    #[serde(default)]
    pub id: Option<String>,
    pub text: String,
    #[serde(default)]
    pub outward: bool,
}

/// Whether an item still participates in the approved contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContractItemStatus {
    #[default]
    Active,
    Removed,
}

/// One observable behaviour of a goof.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContractItem {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub outward: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scenario_id: Option<String>,
    #[serde(default)]
    pub status: ContractItemStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub example: Option<super::example::Example>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
pub struct VisualChange {
    /// Concrete streamer-facing art direction for this build.
    pub direction: String,
    /// Broad redesigns should change the composition; targeted edits can retain it.
    pub redesign: bool,
}

/// A revisioned contract of one creation job or goof.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contract {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goof_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub card_description: Option<String>,
    pub revision: u32,
    pub description: String,
    pub platforms: Vec<String>,
    /// Whether the goof draws viewer-facing graphics; absent on legacy contracts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewer_overlay: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_change: Option<VisualChange>,
    pub items: Vec<ContractItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acceptance_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acceptance_source: Option<String>,
}

/// One per-item problem the interpreter parked on a contract edit.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContractItemProblem {
    pub id: String,
    pub reason: String,
}

/// The result of applying an edit to one contract.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContractEdit {
    pub contract: Contract,
    pub changed_ids: Vec<String>,
    pub added_ids: Vec<String>,
    pub removed_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub problems: Vec<ContractItemProblem>,
}

impl ContractEdit {
    /// Whether the edit changed any active item.
    pub fn changed(&self) -> bool {
        !self.changed_ids.is_empty() || !self.added_ids.is_empty() || !self.removed_ids.is_empty()
    }
}

/// Trims, removes empty/duplicate texts and keeps at most the active item limit.
pub fn clean_new_items(items: Vec<NewContractItem>) -> Vec<NewContractItem> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in items {
        let text = item.text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        if !seen.insert(text.to_lowercase()) {
            continue;
        }
        out.push(NewContractItem {
            text,
            outward: item.outward,
        });
        if out.len() == MAX_ACTIVE_ITEMS {
            break;
        }
    }
    out
}

/// Trims and bounds a model-generated goof name, keeping it to at most one line.
pub fn clean_generated_name(raw: Option<&str>) -> Option<String> {
    short_line(raw?, MAX_GENERATED_NAME_CHARS)
}

pub fn card_description(raw: &str, request: &str) -> Option<String> {
    let text = short_line(raw, MAX_CARD_CHARS)?;
    let request = request.split_whitespace().collect::<Vec<_>>().join(" ");
    (!request.starts_with(&text)).then_some(text)
}

fn short_line(raw: &str, limit: usize) -> Option<String> {
    let raw = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if raw.is_empty() {
        return None;
    }
    if raw.chars().count() <= limit {
        return Some(raw);
    }
    let mut out = String::new();
    for word in raw.split(' ') {
        let next = out.chars().count() + usize::from(!out.is_empty()) + word.chars().count();
        if next > limit {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    if out.is_empty() {
        return Some(raw.chars().take(limit).collect());
    }
    let trimmed = out.trim_end_matches([',', '.', ';', ':']).trim();
    Some(trimmed.to_string())
}

/// Checks a description is present and bounded.
pub fn validate_description(description: &str) -> GoofResult<String> {
    let text = description.trim().to_string();
    if text.is_empty() {
        return Err(
            GoofError::new("invalid_request", "a goof description is required")
                .with_path("description"),
        );
    }
    if text.chars().count() > MAX_DESCRIPTION_CHARS {
        return Err(GoofError::new(
            "invalid_request",
            format!("description exceeds {MAX_DESCRIPTION_CHARS} characters"),
        )
        .with_path("description"));
    }
    Ok(text)
}

fn validate_active_items(items: &[ContractItem]) -> GoofResult<()> {
    if items.is_empty() {
        return Err(GoofError::new(
            "invalid_contract",
            "a contract needs at least one active behaviour",
        )
        .with_path("items"));
    }
    if items.len() > MAX_ACTIVE_ITEMS {
        return Err(GoofError::new(
            "invalid_contract",
            format!("a contract may carry at most {MAX_ACTIVE_ITEMS} active behaviours"),
        )
        .with_path("items"));
    }
    for (index, item) in items.iter().enumerate() {
        if item.text.trim().is_empty() {
            return Err(
                GoofError::new("invalid_contract", "a contract item needs text")
                    .with_path(format!("items[{index}].text")),
            );
        }
        if item.text.chars().count() > MAX_ITEM_CHARS {
            return Err(GoofError::new(
                "invalid_contract",
                format!("contract item exceeds {MAX_ITEM_CHARS} characters"),
            )
            .with_path(format!("items[{index}].text")));
        }
    }
    Ok(())
}

fn next_item_id(all: &[ContractItem], extra: &HashSet<String>, next: &mut u32) -> String {
    loop {
        let candidate = format!("item-{}", *next);
        *next = next.saturating_add(1);
        let taken = all.iter().any(|item| item.id == candidate) || extra.contains(&candidate);
        if !taken {
            return candidate;
        }
    }
}

fn seed_next_id(items: &[ContractItem]) -> u32 {
    items
        .iter()
        .filter_map(|item| item.id.strip_prefix("item-"))
        .filter_map(|value| value.parse::<u32>().ok())
        .max()
        .map(|max| max.saturating_add(1))
        .unwrap_or(1)
}

impl Contract {
    /// Builds a fresh revision-1 contract with server-assigned item ids.
    pub fn new(
        id: impl Into<String>,
        name: Option<String>,
        description: &str,
        platforms: Vec<String>,
        items: Vec<NewContractItem>,
    ) -> GoofResult<Self> {
        let description = validate_description(description)?;
        let cleaned = clean_new_items(items);
        if cleaned.is_empty() {
            return Err(GoofError::new(
                "nothing_to_build",
                "the interpreter returned no behaviour sentences",
            )
            .with_path("items"));
        }
        let mut next = 1u32;
        let mut contract = Self {
            id: id.into(),
            goof_id: None,
            name: clean_generated_name(name.as_deref()),
            card_description: None,
            revision: 1,
            description,
            platforms,
            viewer_overlay: None,
            visual_change: None,
            items: Vec::new(),
            approved_at: None,
            acceptance_digest: None,
            acceptance_source: None,
        };
        let mut extra = HashSet::new();
        for item in cleaned {
            let item_id = next_item_id(&contract.items, &extra, &mut next);
            extra.insert(item_id.clone());
            contract.items.push(ContractItem {
                id: item_id,
                text: item.text,
                outward: item.outward,
                scenario_id: None,
                status: ContractItemStatus::Active,
                example: None,
            });
        }
        let active = contract
            .items
            .iter()
            .filter(|item| item.status == ContractItemStatus::Active)
            .cloned()
            .collect::<Vec<_>>();
        validate_active_items(&active)?;
        Ok(contract)
    }

    /// The active behaviour items, in contract order.
    pub fn active_items(&self) -> Vec<&ContractItem> {
        self.items
            .iter()
            .filter(|item| item.status == ContractItemStatus::Active)
            .collect()
    }

    pub fn card_text(&self) -> Option<String> {
        self.card_description.clone().or_else(|| {
            self.active_items()
                .into_iter()
                .find_map(|item| card_description(&item.text, &self.description))
        })
    }

    /// The number of active behaviour items.
    pub fn active_count(&self) -> usize {
        self.items
            .iter()
            .filter(|item| item.status == ContractItemStatus::Active)
            .count()
    }

    pub(super) fn fixed_audio(&self) -> Option<(&ContractItem, &super::example::Example)> {
        use super::example::Effect;
        if self.viewer_overlay != Some(false) || self.visual_change.is_some() {
            return None;
        }
        let mut active = self
            .items
            .iter()
            .filter(|item| item.status == ContractItemStatus::Active);
        let item = active.next()?;
        let example = item.example.as_ref()?;
        if active.next().is_some()
            || !item.outward
            || !example.direct
            || !example.input.is_discrete()
        {
            return None;
        }
        match &example.effect {
            Effect::Speech(line) if !line.trim().is_empty() => Some((item, example)),
            Effect::Clip => Some((item, example)),
            _ => None,
        }
    }

    pub(super) fn fixed_speech(&self) -> Option<(&ContractItem, &super::example::Input, &str)> {
        let (item, example) = self.fixed_audio()?;
        let super::example::Effect::Speech(line) = &example.effect else {
            return None;
        };
        Some((item, &example.input, line))
    }

    /// Whether the contract has been approved by the streamer.
    pub fn is_approved(&self) -> bool {
        self.approved_at.is_some()
    }

    /// Marks the contract approved when it has valid active items.
    pub fn approve(mut self, now: i64) -> GoofResult<Self> {
        let active = self.active_items().into_iter().cloned().collect::<Vec<_>>();
        validate_active_items(&active)?;
        self.approved_at = Some(now);
        Ok(self)
    }
}

/// Applies an edit to the active items, preserving ids for existing sentences and assigning ids to new ones.
pub fn apply_edit(existing: &Contract, inputs: Vec<ContractItemInput>) -> GoofResult<ContractEdit> {
    let existing_active: BTreeMap<&str, &ContractItem> = existing
        .items
        .iter()
        .filter(|item| item.status == ContractItemStatus::Active)
        .map(|item| (item.id.as_str(), item))
        .collect();
    let mut all_items = existing.items.clone();
    let mut next = seed_next_id(&existing.items);
    let mut added_ids = Vec::new();
    let mut added_set = HashSet::new();
    let mut used_ids = HashSet::new();
    let mut changed_ids = Vec::new();
    let mut added = Vec::new();
    let mut seen_texts = HashSet::new();

    for input in inputs {
        let text = input.text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        if !seen_texts.insert(text.to_lowercase()) {
            continue;
        }
        let existing_item = input
            .id
            .as_deref()
            .filter(|id| !used_ids.contains(*id))
            .and_then(|id| existing_active.get(id).copied());
        if let Some(item) = existing_item {
            used_ids.insert(item.id.clone());
            let text_changed = item.text != text;
            let outward_changed = item.outward != input.outward;
            if text_changed || outward_changed {
                changed_ids.push(item.id.clone());
            }
            added.push(ContractItem {
                id: item.id.clone(),
                text,
                outward: input.outward,
                scenario_id: if text_changed {
                    None
                } else {
                    item.scenario_id.clone()
                },
                status: ContractItemStatus::Active,
                example: if text_changed || outward_changed {
                    None
                } else {
                    item.example.clone()
                },
            });
            continue;
        }
        let new_id = next_item_id(&all_items, &added_set, &mut next);
        added_set.insert(new_id.clone());
        added_ids.push(new_id.clone());
        all_items.push(ContractItem {
            id: new_id.clone(),
            text: text.clone(),
            outward: input.outward,
            scenario_id: None,
            status: ContractItemStatus::Removed,
            example: None,
        });
        added.push(ContractItem {
            id: new_id,
            text,
            outward: input.outward,
            scenario_id: None,
            status: ContractItemStatus::Active,
            example: None,
        });
    }

    if added.len() > MAX_ACTIVE_ITEMS {
        return Err(GoofError::new(
            "invalid_contract",
            format!("a contract may carry at most {MAX_ACTIVE_ITEMS} active behaviours"),
        )
        .with_path("items"));
    }

    validate_active_items(&added)?;
    let removed_ids = existing
        .items
        .iter()
        .filter(|item| {
            item.status == ContractItemStatus::Active && !used_ids.contains(item.id.as_str())
        })
        .map(|item| item.id.clone())
        .collect::<Vec<_>>();

    if changed_ids.is_empty() && added_ids.is_empty() && removed_ids.is_empty() {
        return Ok(ContractEdit {
            contract: existing.clone(),
            changed_ids: Vec::new(),
            added_ids: Vec::new(),
            removed_ids: Vec::new(),
            problems: Vec::new(),
        });
    }

    let mut final_items = added;
    for item in &existing.items {
        if item.status == ContractItemStatus::Removed {
            final_items.push(item.clone());
        }
    }
    for item in &existing.items {
        if item.status == ContractItemStatus::Active && removed_ids.contains(&item.id) {
            let mut removed = item.clone();
            removed.status = ContractItemStatus::Removed;
            removed.scenario_id = None;
            final_items.push(removed);
        }
    }

    let mut contract = existing.clone();
    contract.revision = contract.revision.saturating_add(1);
    contract.card_description = None;
    contract.items = final_items;
    contract.approved_at = None;
    contract.acceptance_digest = None;
    contract.acceptance_source = None;

    Ok(ContractEdit {
        contract,
        changed_ids,
        added_ids,
        removed_ids,
        problems: Vec::new(),
    })
}
