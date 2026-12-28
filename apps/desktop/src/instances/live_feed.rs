use serde_json::Value;

use super::{ActivityKind, TwitchEventKind};
use crate::runner::{CommandEvent, HostEvent, TaskError};

pub(super) const FEED_LIMIT: usize = 40;

// Keep app copy separate from viewer names, chat and goof data until the window renders.
#[derive(Clone, Debug, PartialEq)]
pub enum FeedText {
    Label(std::borrow::Cow<'static, str>),
    Data(String),
    Message(&'static str, Vec<Self>),
}

impl From<&'static str> for FeedText {
    fn from(key: &'static str) -> Self {
        Self::Label(key.into())
    }
}

impl From<String> for FeedText {
    fn from(value: String) -> Self {
        Self::Data(value)
    }
}

impl FeedText {
    pub(super) fn arg(template: &'static str, value: impl Into<Self>) -> Self {
        Self::Message(template, vec![value.into()])
    }

    #[cfg(feature = "rune-ui")]
    pub(super) fn english(&self) -> String {
        self.render(|key| key)
    }

    #[cfg(feature = "rune-ui")]
    pub fn render(&self, translate: fn(&str) -> &str) -> String {
        match self {
            Self::Label(key) => translate(key).to_owned(),
            Self::Data(value) => value.clone(),
            Self::Message(template, args) => {
                let mut rest = translate(template);
                let mut text = String::new();
                for arg in args {
                    let Some((prefix, slot)) = rest.split_once('{') else {
                        break;
                    };
                    let Some((_, suffix)) = slot.split_once('}') else {
                        break;
                    };
                    text.push_str(prefix);
                    text.push_str(&arg.render(translate));
                    rest = suffix;
                }
                text.push_str(rest);
                text
            }
        }
    }
}

pub(super) fn replayable(event: &HostEvent) -> bool {
    matches!(
        event,
        HostEvent::Chat { .. }
            | HostEvent::Command { .. }
            | HostEvent::Twitch { .. }
            | HostEvent::Control { .. }
    ) && serde_json::to_vec(event).is_ok_and(|bytes| bytes.len() <= 16 * 1024)
}

pub(super) fn ignored(events: &[HostEvent]) -> Option<&'static str> {
    events.iter().find_map(|event| {
        let HostEvent::Custom { name, payload } = event else {
            return None;
        };
        if name != "trigger.ignored" {
            return None;
        }
        Some(match payload.as_str()? {
            "disabled" => "Ignored · Trigger is off",
            "audience" => "Ignored · Viewer role not selected",
            "cooldown" => "Ignored · Viewer cooldown",
            "global_cooldown" => "Ignored · Global cooldown",
            "threshold" => "Ignored · Below the minimum",
            "reward" => "Ignored · Different reward",
            "duplicate" => "Ignored · Already processed",
            "paused" => "Ignored · Paused",
            _ => "Ignored",
        })
    })
}

pub(super) fn clip(value: &str, max: usize) -> String {
    value.trim().chars().take(max).collect()
}

pub(super) fn control_label(bundled: bool, defs: &Value, id: &str) -> FeedText {
    let Some(def) = control(defs, id) else {
        return "Control".into();
    };
    let label = clip(def["label"].as_str().unwrap_or(id), 60);
    if bundled {
        FeedText::Label(label.into())
    } else {
        FeedText::Data(label)
    }
}

fn control<'a>(defs: &'a Value, id: &str) -> Option<&'a Value> {
    defs["controls"].as_array()?.iter().find(|d| d["id"] == id)
}

pub(super) fn control_summary(bundled: bool, defs: &Value, id: &str, value: &Value) -> FeedText {
    let label = control_label(bundled, defs, id);
    let Some(def) = control(defs, id) else {
        return label;
    };
    // Only public choices and bounded scalar settings belong in the transcript.
    let detail = match def["kind"].as_str() {
        Some("toggle") if value == true => "On".into(),
        Some("toggle") if value == false => "Off".into(),
        Some("slider") if value.is_number() => value.to_string().into(),
        Some("select")
            if def["options"]
                .as_array()
                .is_some_and(|options| options.contains(value)) =>
        {
            clip(value.as_str().unwrap_or_default(), 60).into()
        }
        _ => return label,
    };
    FeedText::Message("{} = {}", vec![label, detail])
}

pub(super) fn tomato_result(
    example: Option<&str>,
    before: &Value,
    after: &Value,
) -> Option<FeedText> {
    if example != Some("tomato-throw") {
        return None;
    }
    if after["splats"] == 0 && after["cleared"] == true {
        return match before["splats"].as_u64()? {
            0 if before["seq"] != after["seq"] => Some("Overlay already clear".into()),
            0 => None,
            _ => Some("Overlay cleared".into()),
        };
    }
    let delta = |key: &str| after[key].as_u64()?.checked_sub(before[key].as_u64()?);
    let count = after["lastCount"].as_u64()?;
    if delta("throws") != Some(1) || delta("splats") != Some(count) || after["cleared"] != false {
        return None;
    }
    match count {
        1 => Some("1 tomato thrown".into()),
        2 | 3 => Some(FeedText::arg("{} tomatoes thrown", count.to_string())),
        _ => None,
    }
}

pub(super) fn outcomes(example: Option<&str>, before: &Value, after: &Value) -> Vec<FeedText> {
    match tomato_result(example, before, after) {
        Some(result) => vec![result],
        None => results(before, after),
    }
}

// The display allowlist is not a match detector: a private trigger can change an arbitrary field.
pub(super) fn chat_bookkeeping(before: &Value, after: &Value) -> bool {
    let (Some(old), Some(new)) = (before.as_object(), after.as_object()) else {
        return before == after;
    };
    old.len() == new.len()
        && new.iter().all(|(key, value)| {
            let Some(previous) = old.get(key) else {
                return false;
            };
            previous == value
                || match key.as_str() {
                    "chats" | "chatCount" => previous
                        .as_u64()
                        .is_some_and(|n| n.checked_add(1) == value.as_u64() && value.is_u64()),
                    "lastChat" | "lastBody" => value.is_string(),
                    "lastChatAt" => value.is_number(),
                    _ => false,
                }
        })
}

// State can contain chat and private answers. Only project known counters and flags.
pub(super) fn results(before: &Value, after: &Value) -> Vec<FeedText> {
    [
        "splats",
        "hits",
        "score",
        "meter",
        "threshold",
        "points",
        "count",
        "round",
        "alive",
        "eliminations",
        "draws",
        "blocked",
        "cleared",
        "paused",
        "marked",
        "total",
        "commands",
    ]
    .into_iter()
    .filter_map(|key| {
        let value = after.get(key)?;
        if before.get(key) == Some(value) {
            return None;
        }
        let display = match value {
            Value::Number(n) => n.to_string().into(),
            Value::Bool(true) => "yes".into(),
            Value::Bool(false) => "no".into(),
            _ => return None,
        };
        Some(FeedText::Message("{}: {}", vec![key.into(), display]))
    })
    .take(2)
    .collect()
}

pub(super) fn failure(tag: &str) -> &'static str {
    match tag {
        "goofs_denied" | "permission_denied" => "Permission denied",
        "integration_unavailable" => "Unavailable",
        "control_pinned" => "Edit this action in Configure for the next run.",
        "control_invalid" | "control_unknown" => "Control unavailable",
        _ => "Failed",
    }
}

pub(super) fn task_failure(before: &[TaskError], after: &[TaskError]) -> Option<&'static str> {
    let last = after.last()?;
    if before.len() == after.len()
        && before.last().is_some_and(|prev| {
            prev.task_id == last.task_id && prev.at_ms == last.at_ms && prev.tag == last.tag
        })
    {
        return None;
    }
    Some(failure(&last.tag))
}

pub(super) fn chat_command(text: &str) -> Option<String> {
    let first = text.split_whitespace().next()?;
    first.starts_with(['!', '/']).then(|| clip(first, 48))
}

pub(super) fn describe(
    event: &HostEvent,
    bundled: bool,
    defs: &Value,
) -> Option<(ActivityKind, FeedText, FeedText)> {
    let (kind, who, summary) = match event {
        HostEvent::Chat { user, text, .. } => {
            if let Some(first) = chat_command(text) {
                (ActivityKind::Command, actor(user, "Viewer"), first.into())
            } else {
                (
                    ActivityKind::Chat,
                    actor(user, "Viewer"),
                    clip(text, 200).into(),
                )
            }
        }
        HostEvent::Command { user, command, .. } => (
            ActivityKind::Command,
            actor(
                if user.trim().is_empty() {
                    &command.user
                } else {
                    user
                },
                "Viewer",
            ),
            command_summary(command),
        ),
        HostEvent::Control { id, value } => (
            ActivityKind::Manual,
            "You".into(),
            control_summary(bundled, defs, id, value),
        ),
        HostEvent::Twitch { kind, payload } => {
            let (who, summary) = twitch_entry(kind, payload);
            (ActivityKind::Twitch, who, summary)
        }
        HostEvent::Obs { kind, .. } => (
            ActivityKind::Event,
            "OBS".into(),
            clip(&human_kind(kind), 80).into(),
        ),
        HostEvent::Custom { name, .. } => (
            ActivityKind::Event,
            "Goofs Factory".into(),
            FeedText::arg("Event {}", clip(&human_kind(name), 80)),
        ),
        HostEvent::Scene { .. } => (ActivityKind::Event, "Goof".into(), "Scene updated".into()),
        HostEvent::Cancelled { .. } => {
            (ActivityKind::Event, "Goof".into(), "Task cancelled".into())
        }
        HostEvent::Timer { .. } | HostEvent::Tick { .. } => return None,
    };
    Some((kind, who, summary))
}

fn actor(value: &str, fallback: &'static str) -> FeedText {
    let clipped = clip(value, 60);
    if clipped.is_empty() {
        fallback.into()
    } else {
        clipped.into()
    }
}

fn command_summary(command: &CommandEvent) -> FeedText {
    let name = command
        .name
        .split_whitespace()
        .next()
        .unwrap_or_default()
        .trim_start_matches(['!', '?', '/', '.', '$', ':', '-']);
    if name.is_empty() {
        "Command".into()
    } else {
        format!("!{}", clip(name, 60)).into()
    }
}

fn field_str<'a>(payload: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .filter_map(|key| payload.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .find(|value| !value.is_empty())
}

fn subscription_tier(payload: &Value) -> Option<&'static str> {
    match field_str(payload, &["tier"])? {
        "1000" | "1" => Some("1"),
        "2000" | "2" => Some("2"),
        "3000" | "3" => Some("3"),
        _ => None,
    }
}

fn field_i64(payload: &Value, keys: &[&str]) -> Option<i64> {
    keys.iter().find_map(|key| {
        payload.get(*key).and_then(|value| {
            value
                .as_i64()
                .or_else(|| value.as_f64().map(|number| number as i64))
        })
    })
}

fn field_bool(payload: &Value, keys: &[&str]) -> bool {
    keys.iter()
        .find_map(|key| payload.get(*key).and_then(Value::as_bool))
        .unwrap_or(false)
}

fn human_kind(kind: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for ch in kind.chars() {
        if ch.is_ascii_alphanumeric() {
            if gap && !out.is_empty() {
                out.push(' ');
            }
            out.push(ch.to_ascii_lowercase());
            gap = false;
        } else {
            gap = true;
        }
    }
    if out.is_empty() { "event".into() } else { out }
}

pub(super) fn twitch_entry(kind: &str, payload: &Value) -> (FeedText, FeedText) {
    use TwitchEventKind as Kind;
    let Some(kind) =
        Kind::parse(kind).or_else(|| match human_kind(kind).replace(' ', "").as_str() {
            "resub" => Some(Kind::Subscription),
            "giftsubscription" => Some(Kind::Gift),
            _ => None,
        })
    else {
        return ("Twitch".into(), clip(&human_kind(kind), 60).into());
    };
    let who = match kind {
        Kind::Poll | Kind::Prediction | Kind::StreamOnline | Kind::StreamOffline => "Twitch".into(),
        Kind::Cheer | Kind::Gift if field_bool(payload, &["anonymous"]) => "Anonymous".into(),
        Kind::Raid => actor(
            field_str(payload, &["from", "user", "userName"]).unwrap_or(""),
            "Twitch",
        ),
        _ => actor(
            field_str(payload, &["user", "userName"]).unwrap_or(""),
            "Twitch",
        ),
    };
    let count = |field| field_i64(payload, &[field, "amount"]).unwrap_or(0).max(0);
    let with_tier = |label: FeedText| match subscription_tier(payload) {
        Some(tier) => FeedText::Message("{} · {}", vec![label, FeedText::arg("tier {tier}", tier)]),
        None => label,
    };
    let summary = match kind {
        Kind::Subscription => {
            let label = with_tier("Subscribed".into());
            match field_i64(payload, &["months"]) {
                Some(n) if n > 1 => {
                    FeedText::Message("{} · {} months total", vec![label, n.to_string().into()])
                }
                _ => label,
            }
        }
        Kind::Raid => match count("viewers") {
            0 => "Raided the channel".into(),
            1 => "Raided with 1 viewer".into(),
            n => FeedText::arg("Raided with {} viewers", n.to_string()),
        },
        Kind::Cheer => match count("bits") {
            0 => "Cheered".into(),
            1 => "Cheered 1 bit".into(),
            n => FeedText::arg("Cheered {} bits", n.to_string()),
        },
        Kind::Redemption => {
            let reward = match field_str(payload, &["reward", "title"]) {
                Some(title) => FeedText::arg("Redeemed {reward}", clip(title, 80)),
                None => "Redeemed a reward".into(),
            };
            match count("points") {
                0 => reward,
                1 => FeedText::arg("{} (1 point)", reward),
                n => FeedText::Message("{} ({} points)", vec![reward, n.to_string().into()]),
            }
        }
        Kind::Gift => with_tier(match count("total") {
            0 => "Gifted subscriptions".into(),
            1 => "Gifted a subscription".into(),
            n => FeedText::arg("Gifted {} subscriptions", n.to_string()),
        }),
        Kind::StreamOnline => "Stream went online".into(),
        Kind::StreamOffline => "Stream went offline".into(),
        Kind::Follow => "Followed the channel".into(),
        Kind::Poll | Kind::Prediction => {
            let label = match (kind, field_str(payload, &["status"])) {
                (Kind::Poll, Some("begin")) => "Poll started",
                (Kind::Poll, Some("end")) => "Poll ended",
                (Kind::Poll, _) => "Poll updated",
                (_, Some("begin")) => "Prediction started",
                (_, Some("lock")) => "Prediction locked",
                (_, Some("end")) => "Prediction ended",
                _ => "Prediction updated",
            };
            match field_str(payload, &["title"]) {
                Some(title) => {
                    FeedText::Message("{}: {}", vec![label.into(), clip(title, 80).into()])
                }
                None => label.into(),
            }
        }
        Kind::ChatMessage => "Chat message".into(),
    };
    (who, summary)
}
