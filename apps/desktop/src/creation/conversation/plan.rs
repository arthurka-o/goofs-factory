//! Turn the settled decisions into the exact contract shown for approval.

use super::{
    Contribution, Decisions, Effect, Example, Step, assistant_reply, clean_generated_name,
    evidence, finish, invalid, mentions, reviewing, short, source_text,
};
use crate::creation::contract::{
    Contract, ContractItem, MAX_ACTIVE_ITEMS, MAX_CARD_CHARS, NewContractItem, card_description,
};
use crate::creation::interpret::{
    RevisionAnswer, RevisionChange, RevisionOutcome, normalize_revision,
};
use crate::creation::jobs::{CreationJob, CreationMode, JobStage};
use crate::goofs::error::GoofResult;
use serde_json::{Value, json};

impl Decisions {
    fn example(&self, local: bool) -> Option<Example> {
        let input = self.input.as_ref()?.value.clone();
        let effect = match self.effect.as_ref().map(|d| &d.value) {
            Some(Effect::Speech(_)) => Effect::Speech(
                self.line
                    .as_ref()
                    .map(|l| l.value.clone())
                    .unwrap_or_default(),
            ),
            Some(effect) => effect.clone(),
            None if local && self.viewer_overlay == Some(true) => Effect::Overlay,
            None if local => Effect::Panel,
            None => return None,
        };
        Some(Example {
            input,
            effect,
            direct: false,
            after: None,
        })
    }

    fn has_condition(&self, review: &[Value]) -> bool {
        let line = self.line.as_ref().map_or("", |l| l.value.as_str());
        [
            self.input.as_ref().map(|d| d.turn),
            self.effect.as_ref().map(|d| d.turn),
            self.line.as_ref().map(|d| d.turn),
            review.len().checked_sub(1),
        ]
        .into_iter()
        .flatten()
        .filter_map(|i| review.get(i))
        .flat_map(evidence::user_sources)
        .any(|s| evidence::extra_rule(s, line))
    }
}

// An explicit replacement may be proposed as an addition. Reuse the one matching rule.
fn source_edit(base: &Contract, c: &mut Contribution, example: &Example, review: &[Value]) {
    let [addition] = c.additions.as_slice() else {
        return;
    };
    if !addition.outward
        || !c.changes.is_empty()
        || !c.removals.is_empty()
        || !c.also.is_empty()
        || !review
            .last()
            .into_iter()
            .flat_map(evidence::user_sources)
            .any(|s| {
                matches!(
                    evidence::source_choice(s, c.line.as_deref()),
                    Some(evidence::Source::Chosen { replaces: true, .. })
                )
            })
    {
        return;
    }
    let mut matching = base.active_items().into_iter().filter(|item| {
        item.example.as_ref().is_some_and(|old| {
            old.input == example.input
                && matches!(
                    (&old.effect, &example.effect),
                    (Effect::Speech(_), Effect::Clip) | (Effect::Clip, Effect::Speech(_))
                )
        })
    });
    let Some(item) = matching.next() else { return };
    if matching.next().is_some() {
        return;
    }
    if base.fixed_audio().is_none() || c.condition.is_some() {
        c.changes.push(RevisionChange {
            id: item.id.clone(),
            text: addition.text.clone(),
            outward: true,
        });
    }
    c.additions.clear();
}

fn fixed_rule(
    base: Option<&Contract>,
    c: &mut Contribution,
    facts: &mut Decisions,
    example: &mut Example,
    review: &[Value],
    ru: bool,
) -> GoofResult<()> {
    if !example.input.is_discrete() || facts.viewer_overlay == Some(true) {
        return Ok(());
    }
    if let Some((_, prior)) = base.and_then(Contract::fixed_audio)
        && c.changes.is_empty()
        && c.additions.len() == 1
        && c.additions[0].outward
        && c.removals.is_empty()
        && c.visual_change.is_none()
        && c.condition.is_none()
    {
        if c.input.is_none()
            || prior.input == example.input
            || (c.effect.is_none() && c.line.is_none())
        {
            return Err(invalid(
                "additions",
                "For a new trigger, keep the old rule. Send the new input {kind, value, quote}, effect, exact spoken line and one outward addition together.",
            ));
        }
        return Ok(());
    }
    let field = if base.is_some() { "changes" } else { "items" };
    match &example.effect {
        Effect::Speech(line)
            if !line.is_empty() && base.is_none_or(|b| b.fixed_audio().is_some()) =>
        {
            if !c.items.is_empty() || c.edits() {
                let condition = c.condition.as_deref().unwrap_or_default();
                let quoted = short(condition, 240)
                    && !source_text(review, condition).is_empty()
                    && !line.contains(condition);
                let displayed = c
                    .items
                    .iter()
                    .chain(&c.additions)
                    .map(|rule| &rule.text)
                    .chain(c.changes.iter().map(|rule| &rule.text))
                    .any(|rule| evidence::extra_rule(rule, line));
                if !(quoted || displayed && facts.has_condition(review)) {
                    return Err(invalid(
                        field,
                        "For one exact phrase once per trigger send only the input, effect and line fields. Omit items and changes. For an extra rule like a cooldown, quote the additional request in condition and use items or changes. Once or один раз alone means once per trigger.",
                    ));
                }
                return Ok(());
            }
            if facts.has_condition(review) {
                return Err(invalid(
                    field,
                    "The request includes an extra condition. Quote it in condition and include a rule giving that timing or restriction.",
                ));
            }
        }
        // Keep generated tests for recordings, including when the model repeats the single rule.
        Effect::Clip
            if (facts.line.is_none() || base.is_some_and(|b| b.fixed_audio().is_some()))
                && facts.viewer_overlay == Some(false)
                && !facts.has_condition(review)
                && c.condition.is_none()
                && c.additions.is_empty()
                && c.removals.is_empty()
                && c.visual_change.is_none() =>
        {
            let once = match base {
                Some(base) => base.fixed_audio().is_some(),
                None => facts.effect.as_ref().is_some_and(|d| {
                    mentions(source_text(review, &d.quote), &["once", "один раз"])
                }),
            };
            if !once {
                return Ok(());
            }
            if !c.items.is_empty() || !c.changes.is_empty() {
                let mut rules = c
                    .items
                    .iter()
                    .map(|i| &i.text)
                    .chain(c.changes.iter().map(|i| &i.text));
                example.direct = rules
                    .next()
                    .is_some_and(|text| !evidence::extra_rule(text, ""))
                    && rules.next().is_none();
                return Ok(());
            }
        }
        _ => return Ok(()),
    }
    example.direct = true;
    let text = example
        .sentence(ru)
        .ok_or_else(|| invalid("input", "Use a Studio button or exact chat command."))?;
    c.viewer_overlay = Some(false);
    facts.viewer_overlay = Some(false);
    if let Some(base) = base {
        c.changes.push(RevisionChange {
            id: base.active_items()[0].id.clone(),
            text,
            outward: true,
        });
    } else {
        c.items.push(NewContractItem {
            text,
            outward: true,
        });
    }
    Ok(())
}

fn attach<'a>(
    targets: impl Iterator<Item = &'a mut ContractItem>,
    example: Example,
    also: Vec<super::FurtherAction>,
    review: &[Value],
) -> GoofResult<()> {
    let mut targets = targets.peekable();
    let Some(first) = targets.next() else {
        return Err(invalid(
            "changes",
            "Include the rule that uses the new action.",
        ));
    };
    let outward = example.effect.outward();
    let item = if first.outward == outward || targets.peek().is_none() {
        first
    } else {
        targets.find(|item| item.outward == outward).ok_or_else(|| {
            invalid("items", "Mark the rule that makes the requested external call outward true. Keep local actions false.")
        })?
    };
    let input = example.input.clone();
    let first_effect = example.effect.clone();
    let mut previous = item.id.clone();
    item.outward = outward;
    item.example = Some(example);
    let mut remaining = targets.filter(|item| item.outward);
    for action in also {
        let target = remaining.next().ok_or_else(|| {
            invalid(
                "effect",
                "Use also only for additional outward rules, in their displayed order.",
            )
        })?;
        let mut facts = Decisions::default();
        let chained = action.input.is_none();
        if chained {
            facts.input = Some(super::inherited(input.clone()));
        }
        let proposal = Contribution {
            input: action.input,
            effect: Some(action.effect),
            line: action.line,
            ..Default::default()
        };
        if facts.update(&proposal, review)?.is_some() {
            return Err(invalid(
                "effect",
                "Quote the user's choice of trigger and source for each additional action.",
            ));
        }
        let mut next = facts
            .example(false)
            .filter(|ex| ex.effect.outward())
            .ok_or_else(|| {
                invalid(
                    "effect",
                    "Give each additional outward rule its own effect.",
                )
            })?;
        if chained || (input.is_discrete() && next.input == input && next.effect == first_effect) {
            next.after = Some(previous);
            previous = target.id.clone();
        }
        target.example = Some(next);
    }
    Ok(())
}

fn brief_summary(raw: &str) -> &str {
    if raw.chars().count() <= MAX_CARD_CHARS {
        return raw;
    }
    raw.match_indices(". ")
        .map(|(i, _)| &raw[..=i])
        .take_while(|s| s.chars().count() <= MAX_CARD_CHARS)
        .last()
        .unwrap_or_default()
}

pub(super) fn ready(
    job: &CreationJob,
    mut c: Contribution,
    mut decisions: Decisions,
    mut review: Vec<Value>,
    ru: bool,
    tts_ready: bool,
) -> GoofResult<Step> {
    let local = c.items.iter().chain(&c.additions).all(|i| !i.outward)
        && c.changes.iter().all(|i| !i.outward);
    let mut example = decisions.example(local);
    if let Some(ex) = &mut example {
        if let Some(base) = &job.contract {
            source_edit(base, &mut c, ex, &review);
        }
        fixed_rule(
            job.contract.as_ref(),
            &mut c,
            &mut decisions,
            ex,
            &review,
            ru,
        )?;
    }
    let direct = example.as_ref().is_some_and(|ex| ex.direct);
    let mut next = job.clone();
    let mut result = json!({"decisions":decisions});
    let mut contract = if let Some(base) = &job.contract {
        let answer = RevisionAnswer {
            outcome: "delta".into(),
            card_description: brief_summary(&c.summary).to_owned(),
            changes: c.changes,
            additions: c.additions,
            removals: c.removals,
            viewer_overlay: c.viewer_overlay,
            visual_change: c.visual_change,
            ..Default::default()
        };
        let RevisionOutcome::Delta {
            mut contract,
            changed_ids,
            added_ids,
            removed_ids,
        } = normalize_revision(base, answer)?
        else {
            return Err(invalid(
                "changes",
                "Use an existing item ID to change a rule.",
            ));
        };
        // Edits to the wording or timing keep the input and effect unless this turn replaces them.
        for item in contract
            .items
            .iter_mut()
            .filter(|i| changed_ids.contains(&i.id))
        {
            if let Some(old) = base.items.iter().find(|old| old.id == item.id)
                && old.outward == item.outward
                && let Some(mut ex) = old.example.clone()
            {
                ex.direct = false;
                item.example = Some(ex);
            }
        }
        let source_chosen = decisions
            .effect
            .as_ref()
            .is_some_and(|d| !d.quote.is_empty() && d.turn + 1 == review.len());
        if let Some(example) = example
            && (direct
                || c.input.is_some()
                || c.effect.is_some()
                || c.line.is_some()
                || source_chosen)
        {
            let targets = contract
                .items
                .iter_mut()
                .filter(|i| changed_ids.contains(&i.id) || added_ids.contains(&i.id));
            attach(targets, example, c.also, &review)?;
        }
        result["changedIds"] = json!(changed_ids);
        result["addedIds"] = json!(added_ids);
        result["removedIds"] = json!(removed_ids);
        if !c.reply.trim().is_empty() {
            review.push(assistant_reply(c.reply.trim(), &[]));
        }
        result["outcome"] = json!(if reviewing(job) { "updated" } else { "delta" });
        *contract
    } else {
        let prior = job.result.as_ref().unwrap_or(&Value::Null);
        let name = clean_generated_name(Some(&c.name))
            .or_else(|| clean_generated_name(prior["draftPlan"]["name"].as_str()));
        let count = c.items.len();
        if count == 0 || count > MAX_ACTIVE_ITEMS {
            return Err(invalid(
                "items",
                "Supply 1–7 observable rules. A single fixed line or recording once per press or exact chat command can omit items.",
            ));
        }
        let mut contract = Contract::new(
            format!("contract-{}", job.id),
            name,
            &job.description,
            job.platforms.clone(),
            c.items,
        )?;
        if contract.active_count() != count {
            return Err(invalid(
                "items",
                "Use distinct, non-empty behaviour sentences.",
            ));
        }
        contract.viewer_overlay = Some(decisions.viewer_overlay.unwrap_or(false));
        contract.card_description = card_description(brief_summary(&c.summary), &job.description);
        if contract.items.iter().any(|i| i.outward) && decisions.effect.is_none() {
            return Err(invalid(
                "effect",
                "An outward rule needs effect: {kind, quote}. For speech set effect.kind to tts and line to the exact words. For a cooldown include condition and its rule. Receiving chat, poll updates or other events is local: mark these rules outward false and omit effect.",
            ));
        }
        if let Some(example) = example {
            attach(contract.items.iter_mut(), example, c.also, &review)?;
        }
        contract
    };
    if job.mode == CreationMode::Create
        && let Some(name) = clean_generated_name(Some(&c.name))
    {
        contract.name = Some(name);
    }
    if direct {
        contract.card_description =
            card_description(brief_summary(&contract.active_items()[0].text), "");
    }
    for item in contract.active_items() {
        if item.outward
            && item.example.is_none()
            && !job.contract.as_ref().is_some_and(|base| {
                base.active_items()
                    .iter()
                    .any(|old| old.id == item.id && old.outward && old.example.is_none())
            })
        {
            return Err(invalid(
                "effect",
                "Give the first external rule its effect. For each further outward rule, supply one also entry with effect, including kind and quote. Keep local rules outward false.",
            ));
        }
        match item.example.as_ref().map(|e| &e.effect) {
            Some(Effect::Speech(_)) if !tts_ready && result["setup"].is_null() => {
                result["setup"] = json!("tts")
            }
            Some(Effect::Clip) => result["setup"] = json!("clip"),
            _ => {}
        }
    }
    result["review"] = json!(review);
    let count = contract.active_count();
    next.contract_revision = contract.revision;
    next.contract = Some(contract);
    let event = if reviewing(job) {
        "contract_refined"
    } else {
        "contract_ready"
    };
    finish(
        next,
        JobStage::AwaitingContract,
        result,
        event,
        json!({"items":count,"direct":direct}),
    )
}
