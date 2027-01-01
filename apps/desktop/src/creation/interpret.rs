//! Interpretation of a raw creation request or a contract edit delta.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::goofs::error::{GoofError, GoofResult};

use super::contract::{
    Contract, ContractEdit, ContractItemInput, ContractItemProblem, MAX_ITEM_CHARS,
    NewContractItem, apply_edit, clean_generated_name, clean_new_items,
};

#[derive(Clone, Copy)]
pub enum AnswerKind {
    Create,
    Delta,
    Revise,
    Review,
}

/// One behaviour sentence as returned by the model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RawInterpretItem {
    /// Existing item id to judge in delta mode.
    #[serde(default)]
    pub id: Option<String>,
    /// One observable behaviour sentence for a streamer.
    pub text: String,
    /// True when the sentence acts under the streamer's identity.
    #[serde(default)]
    pub outward: bool,
    /// Per-item issue that parks this edit instead of refusing it.
    #[serde(default)]
    pub problem: Option<String>,
}

/// The structured answer of the interpret stage.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InterpretAnswer {
    #[serde(default)]
    #[schemars(!default)]
    pub outcome: String,
    /// Two creative directions or a follow-up for a new goof.
    #[serde(default)]
    pub reply: Option<String>,
    #[serde(
        default,
        deserialize_with = "deserialize_choices",
        skip_serializing_if = "Vec::is_empty"
    )]
    #[schemars(skip)]
    pub choices: Vec<Choice>,
    /// Short goof name for contract.
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub card_description: String,
    /// Why narrow or blocked; empty for contract.
    #[serde(default)]
    pub reason: String,
    /// Missing capability when blocked for lack of one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing: Option<String>,
    /// Dropped clause for narrow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dropped: Option<String>,
    /// Standalone buildable alternative for narrow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buildable: Option<String>,
    /// True when the goof draws graphics viewers see; false for automation or audio alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewer_overlay: Option<bool>,
    /// Observable behaviour sentences for contract.
    #[serde(default)]
    pub items: Vec<RawInterpretItem>,
}

/// The normalized outcome the creation service acts on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InterpretOutcome {
    Brainstorm {
        reply: String,
        choices: Vec<Choice>,
        name: Option<String>,
        summary: Vec<String>,
        viewer_overlay: Option<bool>,
    },
    Contract {
        name: Option<String>,
        card_description: String,
        items: Vec<NewContractItem>,
        viewer_overlay: Option<bool>,
    },
    Narrow {
        reason: String,
        dropped: String,
        buildable: String,
    },
    Blocked {
        reason: String,
        missing: Option<String>,
    },
}

/// The result of validating the edited or added ids of one contract.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DeltaValidation {
    pub outward: BTreeMap<String, bool>,
    pub problems: Vec<ContractItemProblem>,
}

/// One changed sentence of a target-goof revision.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RevisionChange {
    /// Existing item id being replaced.
    #[serde(default)]
    pub id: String,
    /// Replacement behaviour sentence.
    pub text: String,
    /// True when the sentence acts under the streamer's identity.
    #[serde(default)]
    pub outward: bool,
}

/// The structured answer of target-goof interpretation.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RevisionAnswer {
    #[serde(default)]
    #[schemars(!default)]
    pub outcome: String,
    /// Updated goof name during creation review when the main purpose changes.
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub card_description: String,
    /// Short plain-language reply for answer or delta.
    #[serde(default, alias = "answer", alias = "text")]
    pub reply: String,
    #[serde(
        default,
        deserialize_with = "deserialize_choices",
        skip_serializing_if = "Vec::is_empty"
    )]
    #[schemars(skip)]
    pub choices: Vec<Choice>,
    /// Why narrow or blocked.
    #[serde(default)]
    pub reason: String,
    /// Missing capability when blocked for lack of one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing: Option<String>,
    /// Dropped clause for narrow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dropped: Option<String>,
    /// Standalone buildable alternative for narrow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buildable: Option<String>,
    /// New viewer overlay decision; omitted keeps the current one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewer_overlay: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visual_change: Option<super::contract::VisualChange>,
    /// Changed existing items; keep their ids and leave unrelated items untouched.
    #[serde(default)]
    pub changes: Vec<RevisionChange>,
    /// Ids of existing items to remove.
    #[serde(default, deserialize_with = "deserialize_removals")]
    #[schemars(with = "Vec<String>")]
    pub removals: Vec<String>,
    /// New behaviour sentences to add.
    #[serde(default, deserialize_with = "deserialize_additions")]
    #[schemars(with = "Vec<NewContractItem>")]
    pub additions: Vec<NewContractItem>,
}

const MAX_CHOICES: usize = 4;
const MAX_CHOICE_CHARS: usize = 80;
const MAX_CHOICE_DETAIL: usize = 160;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    pub label: String,
    pub description: String,
}

fn short_text(value: &serde_json::Value, max: usize) -> Option<&str> {
    value
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control))
}

// Accept earlier plain labels and discard malformed options without losing a valid question.
fn deserialize_choices<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Choice>, D::Error> {
    let raw = serde_json::Value::deserialize(d)?;
    let mut choices = Vec::<Choice>::new();
    for item in raw.as_array().into_iter().flatten().take(MAX_CHOICES) {
        let (label, description) = if let Some(label) = short_text(item, MAX_CHOICE_CHARS) {
            (label, "")
        } else if let (Some(label), Some(detail)) = (
            short_text(&item["label"], MAX_CHOICE_CHARS),
            short_text(&item["description"], MAX_CHOICE_DETAIL),
        ) {
            (label, detail)
        } else {
            continue;
        };
        if !choices.iter().any(|c| c.label == label) {
            choices.push(Choice {
                label: label.to_owned(),
                description: description.to_owned(),
            });
        }
    }
    Ok(choices)
}

fn deserialize_removals<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = Vec::<serde_json::Value>::deserialize(deserializer)?;
    Ok(raw
        .into_iter()
        .filter_map(|value| match value {
            serde_json::Value::String(id) => Some(id),
            serde_json::Value::Object(map) => map
                .get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::to_string),
            _ => None,
        })
        .collect())
}

fn deserialize_additions<'de, D>(deserializer: D) -> Result<Vec<NewContractItem>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = Vec::<serde_json::Value>::deserialize(deserializer)?;
    let mut out = Vec::new();
    for value in raw {
        match value {
            serde_json::Value::String(text) => out.push(NewContractItem {
                text,
                outward: false,
            }),
            other => {
                let item: NewContractItem =
                    serde_json::from_value(other).map_err(serde::de::Error::custom)?;
                out.push(item);
            }
        }
    }
    Ok(out)
}

/// The normalized outcome of target-goof interpretation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RevisionOutcome {
    Answer {
        reply: String,
    },
    Delta {
        contract: Box<Contract>,
        changed_ids: Vec<String>,
        added_ids: Vec<String>,
        removed_ids: Vec<String>,
    },
    Narrow {
        reason: String,
        dropped: String,
        buildable: String,
    },
    Blocked {
        reason: String,
        missing: Option<String>,
    },
}

fn non_empty(value: Option<&str>, field: &str, message: &str) -> GoofResult<String> {
    let trimmed = value.unwrap_or_default().trim();
    if trimmed.is_empty() {
        return Err(GoofError::new("invalid_interpret", message).with_path(field));
    }
    Ok(trimmed.to_string())
}

fn clean_items(answer: &mut InterpretAnswer) -> GoofResult<Vec<NewContractItem>> {
    let raw = std::mem::take(&mut answer.items)
        .into_iter()
        .map(|item| NewContractItem {
            text: item.text,
            outward: item.outward,
        })
        .collect::<Vec<_>>();
    let items = clean_new_items(raw);
    if items.is_empty() {
        return Err(GoofError::new(
            "nothing_to_build",
            "the interpreter returned no behaviour sentences",
        )
        .with_path("items"));
    }
    for (index, item) in items.iter().enumerate() {
        if item.text.chars().count() > MAX_ITEM_CHARS {
            return Err(GoofError::new(
                "invalid_interpret",
                format!("contract item exceeds {MAX_ITEM_CHARS} characters"),
            )
            .with_path(format!("items[{index}].text")));
        }
    }
    Ok(items)
}

/// The JSON schema of the structured answer for creation or revision modes.
pub fn answer_schema(kind: AnswerKind) -> serde_json::Value {
    use super::contract::{MAX_ACTIVE_ITEMS, MAX_GENERATED_NAME_CHARS};
    let mut schema = match kind {
        AnswerKind::Create | AnswerKind::Delta => schemars::schema_for!(InterpretAnswer),
        AnswerKind::Revise | AnswerKind::Review => schemars::schema_for!(RevisionAnswer),
    }
    .to_value();
    let outcomes: &[&str] = match kind {
        AnswerKind::Create => &["brainstorm", "contract", "narrow", "blocked"],
        AnswerKind::Delta => &["contract", "narrow", "blocked"],
        AnswerKind::Revise => &["answer", "delta", "narrow", "blocked"],
        AnswerKind::Review => &["answer", "delta", "clarify"],
    };
    if matches!(kind, AnswerKind::Create) {
        schema["properties"]["reply"]["maxLength"] = 1000.into();
    }
    if matches!(kind, AnswerKind::Create | AnswerKind::Review) {
        schema["properties"]["choices"] = serde_json::json!({
            "type": "array", "minItems": 2, "maxItems": MAX_CHOICES, "uniqueItems": true,
            "items": {
                "type": "object", "required": ["label", "description"], "additionalProperties": false,
                "properties": {
                    "label": {"type": "string", "minLength": 1, "maxLength": MAX_CHOICE_CHARS},
                    "description": {"type": "string", "minLength": 1, "maxLength": MAX_CHOICE_DETAIL}
                }
            }
        });
    }
    schema["properties"]["outcome"]["enum"] = serde_json::json!(outcomes);
    schema["properties"]["name"]["maxLength"] = MAX_GENERATED_NAME_CHARS.into();
    schema["properties"]["cardDescription"]["maxLength"] = super::contract::MAX_CARD_CHARS.into();
    if let Some(items) = schema.pointer_mut("/properties/items") {
        items["maxItems"] = MAX_ACTIVE_ITEMS.into();
    }
    schema
}

/// Normalizes a raw interpret answer into a creation outcome.
pub fn normalize(mut answer: InterpretAnswer) -> GoofResult<InterpretOutcome> {
    let outcome = answer.outcome.trim().to_ascii_lowercase();
    let missing = answer
        .missing
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let name = clean_generated_name(Some(answer.name.as_str()));
    let viewer_overlay = answer.viewer_overlay;
    match outcome.as_str() {
        "brainstorm" | "clarify" | "question" => {
            let reply = non_empty(
                answer.reply.as_deref(),
                "reply",
                "a brainstorm needs a reply",
            )?;
            if reply.chars().count() > 1000 || !answer.items.is_empty() {
                return Err(GoofError::new(
                    "invalid_interpret",
                    "a brainstorm requires a short reply and no contract items",
                ));
            }
            Ok(InterpretOutcome::Brainstorm {
                reply,
                choices: answer.choices,
                name,
                summary: answer
                    .card_description
                    .lines()
                    .map(str::trim)
                    .filter(|line| {
                        !line.is_empty() && line.chars().count() <= super::contract::MAX_CARD_CHARS
                    })
                    .take(2)
                    .map(str::to_owned)
                    .collect(),
                viewer_overlay,
            })
        }
        "contract" | "build" | "cannot_build"
            if outcome != "cannot_build" || (missing.is_none() && !answer.items.is_empty()) =>
        {
            Ok(InterpretOutcome::Contract {
                name,
                items: clean_items(&mut answer)?,
                card_description: answer.card_description,
                viewer_overlay,
            })
        }
        "narrow" | "partial" => {
            let reason = non_empty(
                Some(answer.reason.as_str()),
                "reason",
                "a narrower proposal needs a reason",
            )?;
            let dropped = non_empty(
                answer.dropped.as_deref(),
                "dropped",
                "a narrower proposal needs the dropped clause",
            )?;
            let buildable = non_empty(
                answer.buildable.as_deref(),
                "buildable",
                "a narrower proposal needs the buildable description",
            )?;
            Ok(InterpretOutcome::Narrow {
                reason,
                dropped,
                buildable,
            })
        }
        "blocked" | "cannot_build" | "will_not_build" => {
            let reason = non_empty(
                Some(answer.reason.as_str()),
                "reason",
                "a blocked request needs a reason",
            )?;
            Ok(InterpretOutcome::Blocked { reason, missing })
        }
        _ => Err(GoofError::new(
            "invalid_interpret",
            "outcome must be brainstorm, contract, narrow or blocked",
        )
        .with_path("outcome")),
    }
}

/// Normalizes a target-goof answer into an answer, a contract delta or a refusal.
pub fn normalize_revision(base: &Contract, answer: RevisionAnswer) -> GoofResult<RevisionOutcome> {
    let outcome = answer.outcome.trim().to_ascii_lowercase();
    let missing = answer
        .missing
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    match outcome.as_str() {
        "answer" | "answered" | "no_change" => {
            let reply = answer.reply.trim().to_string();
            if reply.is_empty() {
                return Err(
                    GoofError::new("invalid_interpret", "an answer needs reply text")
                        .with_path("reply"),
                );
            }
            Ok(RevisionOutcome::Answer { reply })
        }
        "delta" | "contract" | "build" | "change" => revision_delta(base, answer),
        "narrow" | "partial" => {
            let reason = non_empty(
                Some(answer.reason.as_str()),
                "reason",
                "a narrower proposal needs a reason",
            )?;
            let dropped = non_empty(
                answer.dropped.as_deref(),
                "dropped",
                "a narrower proposal needs the dropped clause",
            )?;
            let buildable = non_empty(
                answer.buildable.as_deref(),
                "buildable",
                "a narrower proposal needs the buildable description",
            )?;
            Ok(RevisionOutcome::Narrow {
                reason,
                dropped,
                buildable,
            })
        }
        "blocked" | "cannot_build" | "will_not_build" => {
            let reason = non_empty(
                Some(answer.reason.as_str()),
                "reason",
                "a blocked request needs a reason",
            )?;
            Ok(RevisionOutcome::Blocked { reason, missing })
        }
        _ => Err(GoofError::new(
            "invalid_interpret",
            "outcome must be answer, delta, narrow or blocked",
        )
        .with_path("outcome")),
    }
}

fn revision_delta(base: &Contract, answer: RevisionAnswer) -> GoofResult<RevisionOutcome> {
    let viewer_overlay = answer.viewer_overlay;
    let active: BTreeMap<&str, &super::contract::ContractItem> = base
        .active_items()
        .into_iter()
        .map(|item| (item.id.as_str(), item))
        .collect();
    let mut removals = std::collections::HashSet::new();
    for raw in &answer.removals {
        let id = raw.trim();
        if id.is_empty() {
            continue;
        }
        if !active.contains_key(id) {
            return Err(GoofError::new(
                "invalid_interpret",
                format!("removal names an unknown item: {id}"),
            )
            .with_path("removals"));
        }
        if !removals.insert(id.to_string()) {
            return Err(
                GoofError::new("invalid_interpret", format!("duplicate removal: {id}"))
                    .with_path("removals"),
            );
        }
    }
    let mut changes: BTreeMap<String, RevisionChange> = BTreeMap::new();
    for change in answer.changes {
        let id = change.id.trim().to_string();
        if !active.contains_key(id.as_str()) {
            return Err(GoofError::new(
                "invalid_interpret",
                format!("change names an unknown item: {id}"),
            )
            .with_path("changes"));
        }
        if removals.contains(&id) {
            return Err(GoofError::new(
                "invalid_interpret",
                format!("item {id} is both changed and removed"),
            )
            .with_path("changes"));
        }
        if changes.contains_key(&id) {
            return Err(
                GoofError::new("invalid_interpret", format!("duplicate change for {id}"))
                    .with_path("changes"),
            );
        }
        let text = change.text.trim().to_string();
        if text.is_empty() {
            return Err(
                GoofError::new("invalid_interpret", "a changed item needs text")
                    .with_path(format!("changes.{id}.text")),
            );
        }
        if text.chars().count() > MAX_ITEM_CHARS {
            return Err(GoofError::new(
                "invalid_interpret",
                format!("a changed item exceeds {MAX_ITEM_CHARS} characters"),
            )
            .with_path(format!("changes.{id}.text")));
        }
        changes.insert(
            id,
            RevisionChange {
                id: String::new(),
                text,
                outward: change.outward,
            },
        );
    }
    let mut additions = Vec::new();
    for addition in answer.additions {
        let text = addition.text.trim().to_string();
        if text.is_empty() {
            continue;
        }
        if text.chars().count() > MAX_ITEM_CHARS {
            return Err(GoofError::new(
                "invalid_interpret",
                format!("an added item exceeds {MAX_ITEM_CHARS} characters"),
            )
            .with_path("additions"));
        }
        additions.push(NewContractItem {
            text,
            outward: addition.outward,
        });
    }
    let mut inputs = Vec::new();
    for item in base.active_items() {
        if removals.contains(&item.id) {
            continue;
        }
        match changes.remove(&item.id) {
            Some(change) => inputs.push(ContractItemInput {
                id: Some(item.id.clone()),
                text: change.text,
                outward: change.outward,
            }),
            None => inputs.push(ContractItemInput {
                id: Some(item.id.clone()),
                text: item.text.clone(),
                outward: item.outward,
            }),
        }
    }
    for addition in additions {
        inputs.push(ContractItemInput {
            id: None,
            text: addition.text,
            outward: addition.outward,
        });
    }
    let edit: ContractEdit = apply_edit(base, inputs).map_err(|error| {
        GoofError::new("invalid_interpret", error.message.to_string()).with_path("changes")
    })?;
    let changed = edit.changed();
    let overlay_changed = viewer_overlay.is_some_and(|value| base.viewer_overlay != Some(value));
    let mut visual_change = answer.visual_change;
    if let Some(change) = &mut visual_change {
        change.direction = change.direction.trim().to_owned();
        if change.direction.is_empty()
            || change.direction.chars().count() > MAX_ITEM_CHARS
            || viewer_overlay.or(base.viewer_overlay) != Some(true)
        {
            return Err(GoofError::new("invalid_interpret",
                format!("visualChange requires a visible overlay and a direction of 1–{MAX_ITEM_CHARS} characters"))
                .with_path("visualChange"));
        }
    }
    if !changed && !overlay_changed && visual_change.is_none() {
        return Err(GoofError::new(
            "invalid_interpret",
            "a delta needs at least one change, removal, addition or viewer overlay change (use visualChange for styling)",
        )
        .with_path("changes"));
    }
    let mut contract = edit.contract;
    if changed || overlay_changed {
        contract.card_description =
            super::contract::card_description(&answer.card_description, &base.description);
    }
    if !changed {
        // An overlay-only decision starts a fresh unapproved revision.
        contract.revision = contract.revision.saturating_add(1);
        contract.approved_at = None;
        contract.acceptance_digest = None;
        contract.acceptance_source = None;
    }
    if let Some(value) = viewer_overlay {
        contract.viewer_overlay = Some(value);
    }
    if contract.viewer_overlay == Some(false) {
        contract.visual_change = None;
    } else if visual_change.is_some() {
        contract.visual_change = visual_change;
    }
    Ok(RevisionOutcome::Delta {
        contract: Box::new(contract),
        changed_ids: edit.changed_ids,
        added_ids: edit.added_ids,
        removed_ids: edit.removed_ids,
    })
}

/// Normalizes a delta answer, judging only the changed and added ids.
pub fn normalize_delta(
    contract: &Contract,
    judged_ids: &[String],
    answer: InterpretAnswer,
) -> GoofResult<DeltaValidation> {
    let outcome = answer.outcome.trim().to_ascii_lowercase();
    if matches!(
        outcome.as_str(),
        "blocked" | "cannot_build" | "will_not_build" | "narrow" | "partial"
    ) {
        let reason = answer.reason.trim();
        let reason = if reason.is_empty() {
            "the edit was not accepted by the interpreter"
        } else {
            reason
        };
        let problems = judged_ids
            .iter()
            .map(|id| ContractItemProblem {
                id: id.clone(),
                reason: reason.to_string(),
            })
            .collect();
        return Ok(DeltaValidation {
            outward: BTreeMap::new(),
            problems,
        });
    }
    if !matches!(outcome.as_str(), "contract" | "build") {
        return Err(GoofError::new(
            "invalid_interpret",
            "a delta answer must use outcome contract",
        )
        .with_path("outcome"));
    }
    let mut returned = BTreeMap::new();
    for item in answer.items {
        let Some(id) = item
            .id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
        else {
            continue;
        };
        let active = contract.items.iter().any(|existing| {
            existing.id == id && existing.status == super::contract::ContractItemStatus::Active
        });
        if !active {
            continue;
        }
        returned.insert(id.to_string(), item);
    }
    let mut outward = BTreeMap::new();
    let mut problems = Vec::new();
    for id in judged_ids {
        let Some(item) = returned.get(id) else {
            return Err(GoofError::new(
                "invalid_interpret",
                format!("the delta answer did not judge {id}"),
            )
            .with_path("items"));
        };
        let problem = item
            .problem
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty());
        if let Some(reason) = problem {
            problems.push(ContractItemProblem {
                id: id.clone(),
                reason: reason.to_string(),
            });
        } else {
            outward.insert(id.clone(), item.outward);
        }
    }
    Ok(DeltaValidation { outward, problems })
}
