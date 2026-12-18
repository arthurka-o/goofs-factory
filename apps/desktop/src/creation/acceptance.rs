//! Acceptance checks derived from an approved contract: coverage and frozen digest.

use std::collections::HashSet;

use crate::contract::fingerprint_bytes;
use crate::goofs::error::{GoofError, GoofResult};
use crate::goofs::manifest::extract_scenarios;

use super::contract::{Contract, ContractItemStatus};

/// The coverage report of one acceptance test file.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcceptanceReport {
    pub scenario_ids: Vec<String>,
    pub missing: Vec<String>,
}

/// The digest of one acceptance source file.
pub fn digest(source: &str) -> String {
    fingerprint_bytes(source.as_bytes())
}

/// Checks that every active contract item has a scenario named with its id.
pub fn validate_source(contract: &Contract, source: &str) -> GoofResult<AcceptanceReport> {
    let scenarios = extract_scenarios(source, &digest(source));
    let mut scenario_ids = Vec::new();
    let mut seen = HashSet::new();
    for scenario in scenarios {
        if !seen.insert(scenario.id.clone()) {
            return Err(GoofError::new(
                "invalid_acceptance",
                format!("duplicate acceptance scenario id: {}", scenario.id),
            )
            .with_path("scenarios"));
        }
        scenario_ids.push(scenario.id);
    }
    let missing = contract
        .active_items()
        .into_iter()
        .map(|item| item.id.clone())
        .filter(|id| !seen.contains(id))
        .collect::<Vec<_>>();
    Ok(AcceptanceReport {
        scenario_ids,
        missing,
    })
}

/// Freezes the acceptance source and digest on an approved contract.
pub fn freeze(contract: &Contract, source: &str) -> GoofResult<Contract> {
    if !contract.is_approved() {
        return Err(GoofError::new(
            "contract_not_approved",
            "a contract must be approved before acceptance is frozen",
        ));
    }
    if source.trim().is_empty() {
        return Err(
            GoofError::new("invalid_acceptance", "acceptance source is empty")
                .with_path("acceptance"),
        );
    }
    let report = validate_source(contract, source)?;
    if !report.missing.is_empty() {
        return Err(GoofError::new(
            "invalid_acceptance",
            format!(
                "acceptance is missing scenarios for: {}",
                report.missing.join(", ")
            ),
        )
        .with_path("scenarios"));
    }
    let mut frozen = contract.clone();
    frozen.acceptance_digest = Some(digest(source));
    frozen.acceptance_source = Some(source.to_string());
    for item in &mut frozen.items {
        if item.status == ContractItemStatus::Active {
            item.scenario_id = Some(item.id.clone());
        }
    }
    Ok(frozen)
}

/// Whether a source still matches the digest frozen on the contract.
pub fn matches_frozen(contract: &Contract, source: &str) -> bool {
    contract
        .acceptance_digest
        .as_deref()
        .is_some_and(|expected| expected == digest(source))
}
