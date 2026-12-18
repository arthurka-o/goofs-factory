//! Interpretation of a raw creation request or a contract edit delta.

use serde::{Deserialize, Serialize};

use crate::goofs::error::{GoofError, GoofResult};

use super::contract::{MAX_ITEM_CHARS, NewContractItem, clean_new_items};

/// One behaviour sentence as returned by the model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawInterpretItem {
    pub text: String,
    #[serde(default)]
    pub outward: bool,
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

fn non_empty(value: Option<&str>, field: &str, message: &str) -> GoofResult<String> {
    let trimmed = value.unwrap_or_default().trim();
    if trimmed.is_empty() {
        return Err(GoofError::new("invalid_interpret", message).with_path(field));
    }
    Ok(trimmed.to_string())
}

/// Normalizes a raw interpret answer into one of the three flow outcomes.
pub fn normalize(answer: InterpretAnswer) -> GoofResult<InterpretOutcome> {
    let outcome = answer.outcome.trim().to_ascii_lowercase();
    match outcome.as_str() {
        "contract" | "build" => {
            let raw = answer
                .items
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
            Ok(InterpretOutcome::Contract { items })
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
            let missing = answer
                .missing
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string);
            Ok(InterpretOutcome::Blocked { reason, missing })
        }
        _ => Err(GoofError::new(
            "invalid_interpret",
            "outcome must be contract, narrow or blocked",
        )
        .with_path("outcome")),
    }
}
