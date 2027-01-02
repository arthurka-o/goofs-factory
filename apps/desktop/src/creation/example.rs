//! The part of an approved behaviour the host can exercise without trusting generated state.

use goofs_protocol::{HOST_BINDINGS, valid_control_id};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::goofs::jobs::slugify;
use crate::integrations::{obs::TRACKED_EVENTS, twitch::TwitchEventKind};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Input {
    Button(String),
    Chat(String),
    Command(String),
    Event(String),
    Clock(u64),
    Start,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Effect {
    Speech(String),
    Clip,
    Overlay,
    Panel,
    Sound,
    Binding(String),
    Activity { binding: String, operation: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Example {
    pub input: Input,
    pub effect: Effect,
    // A standalone exact request is different from one effect inside a game.
    pub direct: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
}

pub(crate) fn live_notification(name: &str) -> bool {
    TwitchEventKind::activity_names()
        .iter()
        .any(|id| *id == name)
        || name
            .strip_prefix("obs.")
            .is_some_and(|kind| TRACKED_EVENTS.contains(&kind))
}

impl Input {
    pub(super) fn is_discrete(&self) -> bool {
        matches!(self, Self::Button(_)) || matches!(self, Self::Chat(body) if !body.is_empty())
    }

    pub fn control_id(&self) -> Option<String> {
        let Self::Button(label) = self else {
            return None;
        };
        let id = slugify(label).replace('-', "_");
        Some(if valid_control_id(&id) {
            id
        } else {
            "trigger".into()
        })
    }

    pub(super) fn demonstrated(&self, case: &crate::runner::Scenario, index: usize) -> bool {
        let step = &case.steps[index];
        // An independent wakeup is measured from startup, not from an earlier button or message.
        if matches!(self, Self::Clock(_) | Self::Start)
            && (step.event.is_some() || case.steps[..index].iter().any(|s| s.event.is_some()))
        {
            return false;
        }
        let event = step.event.as_ref().unwrap_or(&Value::Null);
        match self {
            Self::Button(_) => event["type"] == "control",
            Self::Chat(body) => {
                event["type"] == "chat"
                    && event["message"]["body"].as_str().is_some_and(|text| {
                        !text.trim().is_empty() && (body.is_empty() || body == text)
                    })
            }
            Self::Command(prefix) => {
                event["type"] == "chat"
                    && event["message"]["body"]
                        .as_str()
                        .and_then(|text| text.strip_prefix(prefix))
                        .is_some_and(|argument| {
                            argument.starts_with(' ') && !argument.trim().is_empty()
                        })
            }
            Self::Event(name) => event["type"] == "custom" && event["name"] == name.as_str(),
            Self::Clock(ms) => step.event.is_none() && step.at_ms == Some(*ms as i64),
            Self::Start => step.event.is_none() && step.at_ms.unwrap_or_default() == 0,
        }
    }

    pub fn event(&self) -> Option<Value> {
        match self {
            Self::Chat(body) if !body.is_empty() => Some(chat_event(body, "viewer-1")),
            Self::Button(_) => Some(json!({"type":"control","id":self.control_id()?,"value":true})),
            Self::Event(name) => Some(json!({"type":"custom","name":name,"payload":{}})),
            _ => None,
        }
    }
}

pub(super) fn chat_event(body: &str, id: &str) -> Value {
    json!({"type":"chat","message":{"channel":"stream","author":"Viewer","authorId":"42","id":id,"body":body}})
}

impl Effect {
    pub fn binding(&self) -> Option<&str> {
        match self {
            Self::Speech(_) => Some("tts.speak"),
            Self::Clip | Self::Sound => Some("audio.play"),
            Self::Binding(id) | Self::Activity { binding: id, .. } => Some(id),
            _ => None,
        }
    }

    pub fn outward(&self) -> bool {
        self.binding()
            .is_some_and(|id| HOST_BINDINGS.iter().any(|b| b.id == id && b.outward))
    }
}

impl Example {
    pub fn sentence(&self, ru: bool) -> Option<String> {
        if self.effect == Effect::Clip {
            return Some(match (&self.input, ru) {
                (Input::Button(label), false) => {
                    format!("Press “{label}” in Studio to play your recording once.")
                }
                (Input::Button(label), true) => {
                    format!("По нажатию кнопки «{label}» в Студии один раз проиграть вашу запись.")
                }
                (Input::Chat(body), false) => format!(
                    "Play your recording once for each chat message matching “{body}” exactly."
                ),
                (Input::Chat(body), true) => format!(
                    "На каждое сообщение в чате с точным текстом «{body}» один раз проиграть вашу запись."
                ),
                _ => return None,
            });
        }
        let Effect::Speech(line) = &self.effect else {
            return None;
        };
        let text = match (&self.input, ru) {
            (Input::Button(label), false) => format!(
                "Press “{label}” in Studio to say “{line}” once using text-to-speech. Chat can’t trigger it."
            ),
            (Input::Button(label), true) => format!(
                "Нажмите «{label}» в Студии, чтобы синтезатор речи один раз произнёс «{line}». Чат не запускает озвучку."
            ),
            (Input::Chat(message), false) if !message.is_empty() => format!(
                "Each chat message exactly matching “{message}” says “{line}” once using text-to-speech."
            ),
            (Input::Chat(message), true) if !message.is_empty() => format!(
                "На каждое сообщение в чате с точным текстом «{message}» синтезатор речи один раз произносит «{line}»."
            ),
            _ => return None,
        };
        Some(text)
    }
}
