use serde_json::Value;

use crate::runner::{CommandEvent, HostEvent};

pub(super) const FEED_LIMIT: usize = 40;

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
            _ => return None,
        })
    })
}

pub(super) enum PendingEntry {
    Chat {
        actor: String,
        body: String,
    },
    Command {
        actor: String,
        summary: String,
        raw: String,
    },
    Entry {
        actor: String,
        summary: String,
        outcome: String,
    },
}

pub(super) fn clip(value: &str, max: usize) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        trimmed.chars().take(max).collect()
    }
}

pub(super) fn pending_entry(event: &HostEvent, defs: &Value) -> Option<PendingEntry> {
    match event {
        HostEvent::Chat { user, text, .. } if text.trim_start().starts_with(['!', '/']) => {
            let name = text.split_whitespace().next().unwrap_or("");
            Some(PendingEntry::Entry {
                actor: actor(user, "Viewer"),
                summary: clip(name, 48),
                outcome: "Command received".into(),
            })
        }
        HostEvent::Chat { user, text, .. } => Some(PendingEntry::Chat {
            actor: actor(user, "Viewer"),
            body: clip(text, 200),
        }),
        HostEvent::Command { user, command, .. } => Some(PendingEntry::Command {
            actor: actor(user, &command.user),
            summary: command_summary(command),
            raw: clip(&command.raw, 200),
        }),
        HostEvent::Control { id, .. } => Some(PendingEntry::Entry {
            actor: "Panel".into(),
            summary: clip(
                defs["controls"]
                    .as_array()
                    .and_then(|list| list.iter().find(|def| def["id"] == *id))
                    .and_then(|def| def["label"].as_str())
                    .unwrap_or(id),
                60,
            ),
            outcome: "Applied".into(),
        }),
        HostEvent::Twitch { kind, payload } => {
            let (actor, summary, outcome) = twitch_entry(kind, payload);
            Some(PendingEntry::Entry {
                actor,
                summary,
                outcome,
            })
        }
        HostEvent::Obs { kind, .. } => Some(PendingEntry::Entry {
            actor: "OBS".into(),
            summary: format!("OBS {}", human_kind(kind)),
            outcome: "OBS event".into(),
        }),
        HostEvent::Custom { name, .. } => Some(PendingEntry::Entry {
            actor: "Host".into(),
            summary: format!("Event {}", clip(&human_kind(name), 80)),
            outcome: "Event".into(),
        }),
        HostEvent::Scene { .. } => Some(PendingEntry::Entry {
            actor: "Goof".into(),
            summary: "Scene updated".into(),
            outcome: "Scene".into(),
        }),
        HostEvent::Timer { id, .. } => Some(PendingEntry::Entry {
            actor: "Timer".into(),
            summary: id
                .as_deref()
                .map(|id| clip(id, 60))
                .filter(|id| !id.is_empty())
                .unwrap_or_else(|| "Timer fired".into()),
            outcome: "Timer".into(),
        }),
        HostEvent::Cancelled { .. } => Some(PendingEntry::Entry {
            actor: "Goof".into(),
            summary: "Task cancelled".into(),
            outcome: "Cancelled".into(),
        }),
        HostEvent::Tick { .. } => None,
    }
}

fn actor(value: &str, fallback: &str) -> String {
    let clipped = clip(value, 60);
    if clipped.is_empty() {
        clip(fallback, 60)
    } else {
        clipped
    }
}

fn command_summary(command: &CommandEvent) -> String {
    let name = command
        .name
        .trim_start_matches(['!', '?', '/', '.', '$', ':', '-']);
    if name.is_empty() {
        "Command".into()
    } else {
        format!("!{}", clip(name, 60))
    }
}

fn field_str<'a>(payload: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|key| payload.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())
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

fn normalize_kind(kind: &str) -> String {
    kind.chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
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

pub(super) fn twitch_entry(kind: &str, payload: &Value) -> (String, String, String) {
    match normalize_kind(kind).as_str() {
        "subscription" | "subscribe" | "sub" | "resubscription" | "resub" => {
            let user = actor(
                field_str(payload, &["user", "userName"]).unwrap_or(""),
                "Twitch",
            );
            let tier = subscription_tier(payload);
            let months = field_i64(payload, &["months"]).unwrap_or(0).max(0);
            let mut parts = vec!["Subscribed".to_string()];
            if let Some(tier) = tier {
                parts.push(format!("tier {tier}"));
            }
            if months > 0 {
                parts.push(format!("for {months} months"));
            }
            (user, parts.join(" "), "Subscription".into())
        }
        "raid" => {
            let from = actor(
                field_str(payload, &["from", "user", "userName"]).unwrap_or(""),
                "Twitch",
            );
            let viewers = field_i64(payload, &["viewers"]).unwrap_or(0).max(0);
            let summary = if viewers > 0 {
                format!("Raided with {viewers} viewers")
            } else {
                "Raided the channel".into()
            };
            (from, summary, "Raid".into())
        }
        "cheer" | "bits" => {
            let user = actor(
                field_str(payload, &["user", "userName"]).unwrap_or(""),
                "Twitch",
            );
            let bits = field_i64(payload, &["bits"]).unwrap_or(0).max(0);
            let summary = if bits > 0 {
                format!("Cheered {bits} bits")
            } else {
                "Cheered".into()
            };
            (user, summary, "Cheer".into())
        }
        "redemption"
        | "points"
        | "point"
        | "channelpoints"
        | "channelpoint"
        | "channelpointredemption"
        | "reward" => {
            let user = actor(
                field_str(payload, &["user", "userName"]).unwrap_or(""),
                "Twitch",
            );
            let reward = field_str(payload, &["reward", "title"]).map(|value| clip(value, 80));
            let points = field_i64(payload, &["points", "amount"])
                .unwrap_or(0)
                .max(0);
            let mut summary = match reward {
                Some(reward) => format!("Redeemed {reward}"),
                None => "Redeemed a reward".into(),
            };
            if points > 0 {
                summary.push_str(&format!(" ({points} points)"));
            }
            (user, summary, "Redemption".into())
        }
        "streamonline" | "stream" | "online" => (
            "Twitch".into(),
            "Stream went online".into(),
            "Stream online".into(),
        ),
        "streamoffline" | "offline" => (
            "Twitch".into(),
            "Stream went offline".into(),
            "Stream offline".into(),
        ),
        "follow" => {
            let user = actor(
                field_str(payload, &["user", "userName"]).unwrap_or(""),
                "Twitch",
            );
            (user, "Followed the channel".into(), "Follow".into())
        }
        "gift" | "giftsub" | "giftsubscription" => {
            let anonymous = field_bool(payload, &["anonymous"]);
            let user = if anonymous {
                "Anonymous".into()
            } else {
                actor(
                    field_str(payload, &["user", "userName"]).unwrap_or(""),
                    "Twitch",
                )
            };
            let total = field_i64(payload, &["total", "amount"]).unwrap_or(0).max(0);
            let tier = subscription_tier(payload);
            let mut parts = vec![if total > 0 {
                format!("Gifted {total} subscriptions")
            } else {
                "Gifted a subscription".into()
            }];
            if let Some(tier) = tier {
                parts.push(format!("tier {tier}"));
            }
            (user, parts.join(" "), "Gift".into())
        }
        "poll" => {
            let status = field_str(payload, &["status"]).map(|value| clip(value, 32));
            let title = field_str(payload, &["title"]).map(|value| clip(value, 80));
            let summary = match (status, title) {
                (Some(status), Some(title)) => format!("Poll {status}: {title}"),
                (None, Some(title)) => format!("Poll: {title}"),
                (Some(status), None) => format!("Poll {status}"),
                (None, None) => "Poll updated".into(),
            };
            ("Twitch".into(), summary, "Poll".into())
        }
        "prediction" => {
            let status = field_str(payload, &["status"]).map(|value| clip(value, 32));
            let title = field_str(payload, &["title"]).map(|value| clip(value, 80));
            let summary = match (status, title) {
                (Some(status), Some(title)) => format!("Prediction {status}: {title}"),
                (None, Some(title)) => format!("Prediction: {title}"),
                (Some(status), None) => format!("Prediction {status}"),
                (None, None) => "Prediction updated".into(),
            };
            ("Twitch".into(), summary, "Prediction".into())
        }
        "chat" | "chatmessage" | "message" => {
            let user = actor(
                field_str(payload, &["user", "userName"]).unwrap_or(""),
                "Twitch",
            );
            (user, "Chat message".into(), "Chat".into())
        }
        _ => {
            let label = clip(&human_kind(kind), 60);
            (
                "Twitch".into(),
                format!("Twitch {label}"),
                "Twitch event".into(),
            )
        }
    }
}
