use super::{TwitchEvent, TwitchEventKind};
use serde_json::{Value, json};

impl TwitchEventKind {
    pub(crate) const ALL: [Self; 11] = [
        Self::ChatMessage,
        Self::Subscription,
        Self::Raid,
        Self::Cheer,
        Self::Redemption,
        Self::StreamOnline,
        Self::StreamOffline,
        Self::Follow,
        Self::Gift,
        Self::Poll,
        Self::Prediction,
    ];

    pub(crate) fn wire(self) -> &'static str {
        match self {
            Self::ChatMessage => "chat",
            Self::Subscription => "subscription",
            Self::Raid => "raid",
            Self::Cheer => "cheer",
            Self::Redemption => "redemption",
            Self::StreamOnline => "stream.online",
            Self::StreamOffline => "stream.offline",
            Self::Follow => "follow",
            Self::Gift => "gift",
            Self::Poll => "poll",
            Self::Prediction => "prediction",
        }
    }

    fn count_field(self) -> Option<&'static str> {
        match self {
            Self::Cheer => Some("bits"),
            Self::Raid => Some("viewers"),
            Self::Gift => Some("total"),
            _ => None,
        }
    }

    fn user_field(self) -> Option<&'static str> {
        match self {
            Self::Raid => Some("from"),
            Self::StreamOnline | Self::StreamOffline | Self::Poll | Self::Prediction => None,
            _ => Some("user"),
        }
    }

    fn project_activity(self, payload: &mut Value) {
        payload["userName"] = json!(
            self.user_field()
                .and_then(|k| payload[k].as_str())
                .unwrap_or_default()
        );
        payload["amount"] = json!(
            self.count_field()
                .and_then(|k| payload[k].as_i64())
                .unwrap_or_default()
        );
    }

    pub(crate) fn scenario_example(self) -> Value {
        let (_, mut sample) = super::deterministic_event(self).for_host(0, "scenario-");
        sample["id"] = json!("event-1");
        if self == Self::Redemption {
            sample["redemptionId"] = sample["id"].clone();
            sample["rewardId"] = json!("reward-1");
        }
        sample
    }

    pub(crate) fn normalize_scenario(name: &str, payload: &mut Value) -> Result<(), String> {
        let Some(kind) = Self::activities().find(|kind| kind.wire() == name) else {
            return Ok(());
        };
        if !payload.is_object() {
            return Err(format!("twitch.{name} needs a payload object"));
        }
        let mut alias = |key: &str, other: &str, fallback: Value| {
            payload[key] = match (payload.get(key), payload.get(other)) {
                (Some(a), Some(b)) if a != b => {
                    return Err(format!("twitch.{name}: {key} and {other} disagree"));
                }
                (Some(v), _) | (_, Some(v)) => v.clone(),
                _ => fallback,
            };
            Ok(())
        };
        if let Some(field) = kind.count_field() {
            alias(field, "amount", json!(0))?;
        }
        if let Some(field) = kind.user_field() {
            alias(field, "userName", json!(""))?;
            if !payload[field].is_string() {
                return Err(format!("twitch.{name}: userName must be text"));
            }
        }
        if let Some(field) = kind.count_field()
            && !payload[field].as_i64().is_some_and(|count| count >= 0)
        {
            return Err(format!(
                "twitch.{name}: amount must be a nonnegative integer"
            ));
        }
        kind.project_activity(payload);
        Ok(())
    }

    pub(crate) fn activities() -> impl Iterator<Item = Self> {
        Self::ALL
            .into_iter()
            .filter(|kind| *kind != Self::ChatMessage)
    }

    pub(crate) fn activity_names() -> Vec<String> {
        Self::activities()
            .map(|kind| format!("twitch.{}", kind.wire()))
            .collect()
    }

    pub(crate) fn parse(raw: &str) -> Option<Self> {
        let name = normalized(raw);
        match name.as_str() {
            "chatmessage" | "message" => Some(Self::ChatMessage),
            "subscribe" | "sub" | "resubscription" => Some(Self::Subscription),
            "bits" => Some(Self::Cheer),
            "points"
            | "point"
            | "channelpoints"
            | "channelpoint"
            | "channelpointredemption"
            | "reward" => Some(Self::Redemption),
            "streamonline" | "stream" | "online" => Some(Self::StreamOnline),
            "streamoffline" | "offline" => Some(Self::StreamOffline),
            "giftsub" => Some(Self::Gift),
            _ => Self::ALL.into_iter().find(|kind| kind.wire() == name),
        }
    }
}

fn normalized(raw: &str) -> String {
    raw.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|ch| ch.to_ascii_lowercase())
        .collect()
}

impl TwitchEvent {
    pub(crate) fn for_host(&self, at_ms: i64, id_prefix: &str) -> (TwitchEventKind, Value) {
        use TwitchEventKind as Kind;
        let kind = match self {
            Self::ChatMessage { .. } => Kind::ChatMessage,
            Self::Subscription { .. } => Kind::Subscription,
            Self::Raid { .. } => Kind::Raid,
            Self::Cheer { .. } => Kind::Cheer,
            Self::Redemption { .. } => Kind::Redemption,
            Self::StreamOnline { .. } => Kind::StreamOnline,
            Self::StreamOffline { .. } => Kind::StreamOffline,
            Self::Follow { .. } => Kind::Follow,
            Self::Gift { .. } => Kind::Gift,
            Self::Poll { .. } => Kind::Poll,
            Self::Prediction { .. } => Kind::Prediction,
        };
        let mut payload = json!(self);
        let id = payload
            .get("redemptionId")
            .or_else(|| payload.get("id"))
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{id_prefix}{}", uuid::Uuid::new_v4()));
        kind.project_activity(&mut payload);
        payload["id"] = json!(id);
        payload["atMs"] = json!(at_ms);
        (kind, payload)
    }

    pub(crate) fn live_parts(&self, at_ms: i64) -> (TwitchEventKind, Value, Value) {
        let (kind, payload) = self.for_host(at_ms, "twitch-");
        let mut recent = json!({
            "kind": kind.wire(),
            "id": payload["id"],
            "userName": payload["userName"],
            "amount": payload["amount"],
            "atMs": at_ms,
            "payload": payload,
        });
        if let Some(user_id) = payload.get("userId") {
            recent["userId"] = user_id.clone();
        }
        (kind, payload, recent)
    }
}

#[cfg(feature = "test-tooling")]
impl super::FakeTwitchClient {
    pub(crate) fn emit_with(
        &self,
        params: &Value,
    ) -> crate::goofs::error::GoofResult<(TwitchEvent, serde_json::Map<String, Value>)> {
        use crate::goofs::error::GoofError;
        use crate::integrations::support::param_text;
        let raw_kind = params
            .get("kind")
            .or_else(|| params.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("follow");
        let kind = TwitchEventKind::parse(raw_kind).ok_or_else(|| {
            GoofError::new(
                "invalid_request",
                format!("unknown Twitch event kind: {raw_kind}"),
            )
            .with_path("kind")
        })?;
        let mut event = self.emit(kind);
        let mut extra = serde_json::Map::new();
        let user = params
            .get("user")
            .or_else(|| params.get("userName"))
            .and_then(Value::as_str);
        if kind == TwitchEventKind::Redemption && normalized(raw_kind) != kind.wire() {
            let points = params
                .get("points")
                .or_else(|| params.get("amount"))
                .and_then(Value::as_i64)
                .unwrap_or(100);
            extra.insert("points".to_string(), json!(points.max(0)));
            if let Some(reward) = params
                .get("reward")
                .or_else(|| params.get("title"))
                .and_then(Value::as_str)
            {
                extra.insert("reward".to_string(), json!(reward));
            }
            if let Some(user) = user {
                extra.insert("user".to_string(), json!(user));
                extra.insert("userName".to_string(), json!(user));
            }
        }
        match &mut event {
            TwitchEvent::ChatMessage { user: name, .. }
            | TwitchEvent::Subscription { user: name, .. }
            | TwitchEvent::Cheer { user: name, .. }
            | TwitchEvent::Redemption { user: name, .. }
            | TwitchEvent::Follow { user: name, .. }
            | TwitchEvent::Gift { user: name, .. } => {
                if let Some(value) = user {
                    *name = value.to_string();
                }
            }
            TwitchEvent::Raid { from, .. } => {
                if let Some(value) = user {
                    *from = value.to_string();
                }
            }
            TwitchEvent::Poll { .. } | TwitchEvent::Prediction { .. } => {
                let mut data = serde_json::to_value(&event).unwrap_or_default();
                if let Some(fields) = params.as_object() {
                    for (key, value) in fields {
                        data[key] = value.clone();
                    }
                }
                event = super::activity_event(
                    "goofs".into(),
                    kind == TwitchEventKind::Poll,
                    data["status"].as_str().unwrap_or("begin"),
                    &data,
                    params.get("id").and_then(Value::as_str),
                );
            }
            TwitchEvent::StreamOnline { .. } | TwitchEvent::StreamOffline { .. } => {}
        }
        if let TwitchEvent::Redemption {
            reward,
            reward_id,
            redemption_id,
            user_id,
            user_input,
            user,
            ..
        } = &mut event
        {
            *redemption_id = param_text(params, &["redemptionId", "id"])
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            *user_id = param_text(params, &["userId"])
                .unwrap_or_else(|| format!("sim:{}", user.to_lowercase()));
            *user_input = params
                .get("userInput")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into();
            if let Some(value) = params
                .get("reward")
                .or_else(|| params.get("title"))
                .and_then(Value::as_str)
            {
                *reward = value.to_string();
            }
            if let Some(value) = params.get("rewardId").and_then(Value::as_str) {
                *reward_id = value.to_string();
            }
        }
        if let TwitchEvent::ChatMessage { text, .. } = &mut event
            && let Some(body) = params.get("text").and_then(Value::as_str)
        {
            *text = body.chars().take(500).collect();
        }
        Ok((event, extra))
    }
}
