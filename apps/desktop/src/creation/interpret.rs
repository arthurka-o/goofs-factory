//! Interpretation of a raw creation request or a contract edit delta.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::goofs::error::{GoofError, GoofResult};

use super::contract::{
    Contract, ContractItemProblem, MAX_ITEM_CHARS, NewContractItem, clean_new_items,
};

/// One behaviour sentence as returned by the model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawInterpretItem {
    #[serde(default)]
    pub id: Option<String>,
    pub text: String,
    #[serde(default)]
    pub outward: bool,
    #[serde(default)]
    pub problem: Option<String>,
}

/// The structured answer of the interpret stage.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterpretAnswer {
    #[serde(default)]
    pub outcome: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub missing: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dropped: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub buildable: Option<String>,
    #[serde(default)]
    pub items: Vec<RawInterpretItem>,
}

/// The normalized outcome the creation service acts on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum InterpretOutcome {
    Contract {
        items: Vec<NewContractItem>,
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

/// Normalizes a raw interpret answer into one of the three flow outcomes.
pub fn normalize(mut answer: InterpretAnswer) -> GoofResult<InterpretOutcome> {
    let outcome = answer.outcome.trim().to_ascii_lowercase();
    let missing = answer
        .missing
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    match outcome.as_str() {
        "contract" | "build" => Ok(InterpretOutcome::Contract {
            items: clean_items(&mut answer)?,
        }),
        "cannot_build" if missing.is_none() && !answer.items.is_empty() => {
            Ok(InterpretOutcome::Contract {
                items: clean_items(&mut answer)?,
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
            "outcome must be contract, narrow or blocked",
        )
        .with_path("outcome")),
    }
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
