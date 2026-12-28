use super::{GoofRow, Setup, Ui, Value, Workspace, current, input_key, message, tr};
use std::collections::HashMap;

#[derive(Clone, Copy, Eq, PartialEq, Ord, PartialOrd)]
pub(super) enum Kind {
    Chat,
    Reward,
    Cheer,
}

pub(super) struct Rule {
    pub id: String,
    pub kind: Kind,
    pub name: String,
    pub detail: String,
    pub enabled: bool,
    pub quantity: String,
    instruction: Option<String>,
}

pub(super) struct Draft {
    pub values: Value,
    pub errors: HashMap<String, String>,
}

pub(super) fn draft(state: &Ui, setup: &Setup) -> Draft {
    let (defs, values) = setup.controls(true);
    let mut draft = Value::Object(Default::default());
    let triggers = crate::instances::setup::triggers::disabled(defs, values);
    crate::instances::setup::triggers::project(&mut draft, &triggers);
    let mut errors = HashMap::new();
    let mut commands = HashMap::new();
    for f in setup
        .fields
        .iter()
        .filter(|f| f.group == "trigger" || f.argument.is_some())
    {
        draft[&f.id] = values[&f.id].clone();
        if !f.input() && !setup.unlinked_title(f) {
            continue;
        }
        if let Some(edit) = state.inputs.get(&input_key(setup, f)) {
            draft[&f.id] = if f.reward() {
                Value::String(edit.text.trim().to_owned())
            } else if f.text {
                Value::String(edit.text.clone())
            } else {
                edit.text
                    .trim()
                    .parse::<u64>()
                    .ok()
                    .map_or(Value::Null, Value::from)
            };
        }
        let value = &draft[&f.id];
        if crate::instances::validate_control_update(defs, &f.id, value).is_err() {
            let problem = if let Some((min, max, _)) = f.range {
                message("Enter a whole number from {min} to {max}.", &[&min, &max])
            } else if f.reward() {
                tr("Enter a reward title of up to 256 bytes.").into()
            } else {
                tr("Start with ! and use 1–32 letters, numbers or underscores.").into()
            };
            errors.insert(f.id.clone(), problem);
            draft[&f.id] = values[&f.id].clone();
        } else if f.text
            && !f.reward()
            && let Some(previous) = commands.insert(
                value.as_str().unwrap_or_default().to_ascii_lowercase(),
                f.id.as_str(),
            )
        {
            let problem = tr("Choose a different command for each chat trigger.");
            errors.insert(previous.to_owned(), problem.into());
            errors.insert(f.id.clone(), problem.into());
        }
    }
    Draft {
        values: draft,
        errors,
    }
}

fn outcome(goof: Option<&GoofRow>, def: &Value, args: &[(&str, f64)]) -> (String, String) {
    let action = def["actionLabel"].as_str().unwrap_or_default();
    if goof.is_some_and(|g| g.id == "tomato-throw")
        && def["actionId"] == "throw"
        && action == "Throw tomatoes"
        && let [("Tomatoes", count @ (1. | 2. | 3.))] = args
    {
        let quantity = if *count == 1. {
            tr("1 tomato").to_owned()
        } else {
            message("{n} tomatoes", &[count])
        };
        let effect = message("for {tomatoes}", &[&quantity]);
        return (quantity, effect);
    }
    let quantity = args
        .iter()
        .map(|(label, n)| format!("{label}: {n}"))
        .collect::<Vec<_>>()
        .join(", ");
    let effect = if quantity.is_empty() {
        message("to trigger “{action}”", &[&action])
    } else {
        message("to trigger “{action}” ({quantity})", &[&action, &quantity])
    };
    (quantity, effect)
}

pub(super) fn bindings(goof: Option<&GoofRow>, defs: &Value, values: &Value) -> Vec<Rule> {
    build_rules(goof, defs, values, goof.is_none_or(|g| g.event_grant), None)
}

fn build_rules(
    goof: Option<&GoofRow>,
    defs: &Value,
    values: &Value,
    accepts_events: bool,
    live: Option<&crate::rune_ui::model::TwitchRow>,
) -> Vec<Rule> {
    let Some(controls) = defs["controls"].as_array() else {
        return Vec::new();
    };
    let mut rules = Vec::new();
    for binding in crate::instances::setup::triggers::bindings(defs, values) {
        let id = binding.id;
        let def = binding.argument;
        let get = |suffix| binding.get(suffix);
        let enabled = binding.enabled();
        let arguments = controls
            .iter()
            .filter(|d| d["group"] == "ready.argument" && d["bindingId"] == id)
            .filter_map(|arg| {
                let key = arg["id"].as_str()?;
                Some((arg["label"].as_str().unwrap_or(key), values[key].as_f64()?))
            })
            .collect::<Vec<_>>();
        let (quantity, effect) = outcome(goof, def, &arguments);
        let (kind, name, detail, instruction) = if let Some((title, linked)) = binding.reward() {
            let reward = match (live, linked) {
                (Some(twitch), Some(id)) => twitch
                    .subscribed
                    .as_ref()
                    .and_then(|session| session.rewards.get(id))
                    .map(String::as_str),
                _ => Some(title),
            };
            (
                Kind::Reward,
                reward.unwrap_or(title).into(),
                tr("Channel Points").into(),
                reward
                    .filter(|_| accepts_events && binding.available())
                    .map(|reward| message("Redeem {reward} {effect}.", &[&reward, &effect])),
            )
        } else if let Some(default) = def["cheer"].as_u64() {
            let bits = get("bits").as_u64().unwrap_or(default);
            (
                Kind::Cheer,
                message("Cheer · {bits}+ bits", &[&bits]),
                tr("Twitch Cheers").into(),
                (accepts_events && binding.available())
                    .then(|| message("Cheer {bits}+ bits {effect}.", &[&bits, &effect])),
            )
        } else if let Some(command) = binding.command() {
            let audience = binding.audience();
            let who = audience
                .split(" or ")
                .map(tr)
                .collect::<Vec<_>>()
                .join(tr(" or "));
            let mut details = vec![who.clone()];
            for (key, format) in [
                ("cooldown", "{n}s per viewer"),
                ("global_cooldown", "{n}s shared"),
            ] {
                if let Some(n) = get(key).as_u64().filter(|n| *n > 0) {
                    details.push(message(format, &[&n]));
                }
            }
            (
                Kind::Chat,
                command.into(),
                details.join(" · "),
                binding.available().then(|| {
                    message(
                        "{audience}: type {command} {effect}.",
                        &[&who, &command, &effect],
                    )
                }),
            )
        } else {
            continue;
        };
        rules.push(Rule {
            id: id.into(),
            kind,
            name,
            detail,
            enabled,
            quantity,
            instruction,
        });
    }
    rules.sort_by_key(|r| r.kind);
    rules
}

pub(super) fn example(defs: &Value, values: &Value) -> Option<String> {
    let mut bindings = crate::instances::setup::triggers::bindings(defs, values).peekable();
    bindings.peek()?;
    Some(
        bindings
            .find_map(|b| b.command().filter(|_| b.available()))
            .unwrap_or_default()
            .into(),
    )
}

pub(super) fn viewer_text(state: &Ui, goof: &GoofRow, rules: &[Rule]) -> Option<String> {
    if rules.is_empty() {
        return original_instructions(state, goof);
    }
    let text = rules
        .iter()
        .filter_map(|r| r.instruction.as_deref())
        .collect::<Vec<_>>()
        .join(" ");
    (!text.is_empty()).then_some(text)
}

pub(super) fn instructions(state: &Ui, goof: &GoofRow) -> Option<String> {
    let summary = |defs, controls| viewer_text(state, goof, &bindings(Some(goof), defs, controls));
    match state.workspace {
        Workspace::Live => {
            if let Some(live) = state
                .focused_instance(&goof.id)
                .filter(|i| i.status == "running")
            {
                return viewer_text(
                    state,
                    goof,
                    &build_rules(
                        Some(goof),
                        &live.defs,
                        &live.controls,
                        live.access.as_ref().is_some_and(|a| a.event_grant),
                        Some(&state.snapshot.integrations.twitch),
                    ),
                );
            }
        }
        Workspace::Rehearse => {
            if let Some(r) = state
                .snapshot
                .rehearsal
                .as_ref()
                .filter(|r| r.goof_id == goof.id)
            {
                return summary(&r.defs, &r.controls);
            }
        }
        Workspace::Configure => {}
    }
    let Some(setup) = current(state, goof) else {
        if goof
            .saved_triggers
            .as_ref()
            .is_some_and(|fields| fields.as_object().is_some_and(|v| !v.is_empty()))
        {
            return None;
        }
        return original_instructions(state, goof);
    };
    let (defs, saved) = setup.controls(false);
    if state.workspace == Workspace::Configure {
        let draft = draft(state, setup);
        return if draft.errors.is_empty() {
            summary(defs, &draft.values)
        } else {
            None
        };
    }
    summary(defs, saved)
}

fn original_instructions(state: &Ui, goof: &GoofRow) -> Option<String> {
    if goof.id == "rps-battle-royale" {
        let closed = |state: &Value| state["joining"] == false || state["phase"] == "finished";
        let unavailable = match state.workspace {
            Workspace::Live => state.focused_instance(&goof.id).is_some_and(|i| {
                i.access.as_ref().is_some_and(|run| run.bundled) && closed(&i.state)
            }),
            Workspace::Rehearse => {
                goof.bundled_content
                    && state
                        .snapshot
                        .rehearsal
                        .as_ref()
                        .is_some_and(|r| r.goof_id == goof.id && closed(&r.state))
            }
            Workspace::Configure => false,
        };
        if unavailable {
            return None;
        }
    }
    let run = state
        .focused_instance(&goof.id)
        .filter(|_| state.workspace == Workspace::Live)
        .and_then(|i| i.access.as_ref());
    let bundled = run.map_or(goof.bundled_content, |r| r.bundled);
    let (_, example) = match run {
        Some(run) => run.example.as_ref()?,
        None => goof.example.as_ref()?,
    };
    Some(match (bundled, goof.id.as_str()) {
        (true, "chat-chaos-meter") => {
            tr("Type !chaos +1 to raise the meter or !calm to lower it by 10.").into()
        }
        (true, "rps-battle-royale") => {
            tr("Type !join rock 50 50 to enter the arena. Choose rock, paper or scissors.").into()
        }
        _ => message("Type “{example}” in chat.", &[example]),
    })
}
