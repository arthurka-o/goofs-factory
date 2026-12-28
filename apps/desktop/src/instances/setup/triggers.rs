use std::collections::HashSet;

use serde_json::Value;

use crate::integrations::twitch::TwitchEventKind;
use crate::runner::HostEvent;

// Keep shipped switch keys. Studio-only keys cannot collide with author controls or enter the VM.
const SWITCH: &str = "@enabled:";

pub(crate) fn project(values: &mut Value, off: &[String]) {
    for id in off {
        values[format!("{SWITCH}{id}")] = Value::Bool(false);
    }
}

pub(crate) fn disabled(defs: &Value, values: &Value) -> Vec<String> {
    bindings(defs, values)
        .filter(|b| b.get("enabled").is_null() && !b.enabled())
        .map(|b| b.id.to_owned())
        .collect()
}

#[cfg(feature = "rune-ui")]
pub(crate) fn studio_field(key: &str) -> bool {
    key.starts_with(SWITCH)
}

#[cfg(feature = "rune-ui")]
pub(super) fn toggle(defs: &Value, values: &mut Value, id: &str) {
    let Some(binding) = bindings(defs, values).find(|b| b.id == id) else {
        return;
    };
    let key = binding.switch();
    let enabled = binding.enabled();
    if !enabled && studio_field(&key) {
        if let Some(fields) = values.as_object_mut() {
            fields.remove(&key);
        }
    } else {
        values[key] = Value::Bool(!enabled);
    }
}

// Library rows without a loaded contract only have the saved trigger fields.
#[cfg(feature = "rune-ui")]
pub(crate) fn matches_saved(values: &Value, query: &str) -> Option<bool> {
    let fields = values.as_object()?;
    let mut configured = false;
    for (key, value) in fields {
        let matches = || {
            value
                .as_str()
                .is_some_and(|s| s.to_lowercase().contains(query))
        };
        if let Some(binding) = key.strip_suffix("_command")
            && let Some(enabled) = values[format!("{binding}_enabled")].as_bool()
            && let Some(audience) = values[format!("{binding}_audience")].as_str()
        {
            configured = true;
            if enabled && audience != "Nobody" && matches() {
                return Some(true);
            }
        }
        if let Some(binding) = key.strip_suffix("_reward_title")
            && values[format!("{binding}_reward_id")].is_string()
            && values[format!("{SWITCH}{binding}")] != false
            && matches()
        {
            return Some(true);
        }
        configured |= studio_field(key) && value == false;
    }
    configured.then_some(false)
}

pub(crate) struct Binding<'a> {
    pub id: &'a str,
    pub argument: &'a Value,
    controls: &'a [Value],
    values: &'a Value,
}

impl<'a> Binding<'a> {
    pub fn get(&self, suffix: &str) -> &'a Value {
        let key = format!("{}_{suffix}", self.id);
        if self
            .controls
            .iter()
            .any(|d| d["group"] == "ready.trigger" && d["bindingId"] == self.id && d["id"] == key)
        {
            &self.values[key]
        } else {
            &Value::Null
        }
    }

    pub fn command(&self) -> Option<&'a str> {
        let default = self.argument["command"].as_str()?;
        Some(self.get("command").as_str().unwrap_or(default))
    }

    pub fn reward(&self) -> Option<(&'a str, Option<&'a str>)> {
        let default = self.argument["reward"].as_str()?;
        let title = self.get("reward_title").as_str().unwrap_or(default);
        let id = self.get("reward_id").as_str().filter(|s| !s.is_empty());
        Some((title, id))
    }

    fn switch(&self) -> String {
        if self.get("enabled").is_boolean() {
            format!("{}_enabled", self.id)
        } else {
            format!("{SWITCH}{}", self.id)
        }
    }

    pub fn enabled(&self) -> bool {
        self.values[self.switch()] != false
    }

    #[cfg(feature = "rune-ui")]
    pub fn audience(&self) -> &'a str {
        self.get("audience").as_str().unwrap_or("Everyone")
    }

    #[cfg(feature = "rune-ui")]
    pub fn available(&self) -> bool {
        self.enabled() && (!self.argument["command"].is_string() || self.audience() != "Nobody")
    }
}

pub(crate) fn bindings<'a>(
    defs: &'a Value,
    values: &'a Value,
) -> impl Iterator<Item = Binding<'a>> {
    let controls = defs["controls"].as_array().map_or(&[][..], Vec::as_slice);
    let mut seen = HashSet::new();
    controls.iter().filter_map(move |argument| {
        let id = argument["bindingId"].as_str()?;
        (argument["group"] == "ready.argument" && seen.insert(id)).then_some(Binding {
            id,
            argument,
            controls,
            values,
        })
    })
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Gate {
    commands: Vec<String>,
    rewards: Vec<(bool, Reward)>,
    cheers_off: bool,
}

#[derive(Clone, Debug)]
enum Reward {
    Id(String),
    Title(String),
}

impl Gate {
    pub(crate) fn new(defs: &Value, values: &Value) -> Self {
        let mut gate = Self::default();
        let mut chat = Vec::new();
        let mut cheers = Vec::new();
        for b in bindings(defs, values) {
            if let Some(name) = b.command() {
                chat.push((b.enabled(), name.trim_start_matches(['!', '/'])));
            } else if let Some((title, linked)) = b.reward() {
                let reward = match linked {
                    Some(id) => Reward::Id(id.into()),
                    None => Reward::Title(title.trim().to_lowercase()),
                };
                gate.rewards.push((b.enabled(), reward));
            } else if b.argument["cheer"].is_u64() {
                cheers.push(b.enabled());
            }
        }
        // A shared event must still reach a handler with an enabled binding.
        for (enabled, name) in &chat {
            if !*enabled
                && !chat
                    .iter()
                    .any(|(on, other)| *on && name.eq_ignore_ascii_case(other))
            {
                gate.commands.push((*name).into());
            }
        }
        gate.cheers_off = !cheers.is_empty() && !cheers.contains(&true);
        gate
    }

    fn command(&self, word: &str) -> bool {
        let word = word.strip_prefix(['!', '/']).unwrap_or(word);
        self.commands
            .iter()
            .any(|name| word.eq_ignore_ascii_case(name))
    }

    fn redemption(&self, payload: &Value) -> bool {
        let field = |key: &str| {
            [payload, &payload["event"]].into_iter().find_map(|data| {
                let direct = if key == "id" {
                    data["rewardId"].as_str()
                } else {
                    data["reward"].as_str()
                };
                direct
                    .filter(|s| !s.is_empty())
                    .or_else(|| data["reward"][key].as_str().filter(|s| !s.is_empty()))
                    .or_else(|| {
                        if key == "title" {
                            data["title"].as_str()
                        } else {
                            None
                        }
                    })
            })
        };
        let id = field("id");
        let title = field("title").map(|s| s.trim().to_lowercase());
        let mut blocked = false;
        for (enabled, reward) in &self.rewards {
            let matches = match reward {
                Reward::Id(expected) => id == Some(expected.as_str()),
                Reward::Title(expected) => title.as_ref() == Some(expected),
            };
            if matches {
                if *enabled {
                    return false;
                }
                blocked = true;
            }
        }
        blocked
    }

    fn twitch(&self, kind: &str, payload: &Value) -> bool {
        let kind = match kind {
            "channel_points_custom_reward_redemption.add"
            | "channel.channel_points_custom_reward_redemption.add" => {
                Some(TwitchEventKind::Redemption)
            }
            "channel.cheer" => Some(TwitchEventKind::Cheer),
            _ => TwitchEventKind::parse(kind),
        };
        match kind {
            Some(TwitchEventKind::Redemption) => self.redemption(payload),
            Some(TwitchEventKind::Cheer) => self.cheers_off,
            _ => false,
        }
    }

    pub(crate) fn blocked(&self, event: &HostEvent) -> bool {
        match event {
            HostEvent::Chat { text, .. } => text
                .split_whitespace()
                .next()
                .is_some_and(|word| word.starts_with(['!', '/']) && self.command(word)),
            HostEvent::Command { command, .. } => {
                self.command(&command.name)
                    || command
                        .alias
                        .as_deref()
                        .is_some_and(|name| self.command(name))
            }
            HostEvent::Custom { name, payload } if name == "command" => payload["name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| payload["raw"].as_str()?.split_whitespace().next())
                .is_some_and(|word| self.command(word)),
            HostEvent::Twitch { kind, payload } => self.twitch(kind, payload),
            HostEvent::Custom { name, payload } => name
                .strip_prefix("twitch.")
                .is_some_and(|kind| self.twitch(kind, payload)),
            _ => false,
        }
    }
}

#[cfg(feature = "rune-ui")]
#[derive(Clone, Debug, Default)]
pub(crate) struct ViewerTriggers {
    pub kinds: Vec<TwitchEventKind>,
    pub complete: bool,
    pub terms: Vec<String>,
}

// A custom goof can have additional handlers, but its advertised triggers still need working subscriptions.
#[cfg(feature = "rune-ui")]
pub(crate) fn viewer_triggers(defs: &Value, values: &Value, bundled: bool) -> ViewerTriggers {
    let mut result = ViewerTriggers::default();
    let mut exhaustive = bundled;
    let mut declared = false;
    for binding in bindings(defs, values) {
        declared = true;
        let kind = if binding.argument["command"].is_string() {
            TwitchEventKind::ChatMessage
        } else if binding.argument["reward"].is_string() {
            TwitchEventKind::Redemption
        } else if binding.argument["cheer"].is_u64() {
            TwitchEventKind::Cheer
        } else {
            exhaustive = false;
            continue;
        };
        if binding.available() {
            if !result.kinds.contains(&kind) {
                result.kinds.push(kind);
            }
            if let Some(term) = binding
                .command()
                .or_else(|| binding.reward().map(|(title, _)| title))
            {
                result.terms.push(term.to_lowercase());
            }
        }
    }
    result.complete = exhaustive && declared;
    result
}
