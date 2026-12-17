//! Binding dispatch: the host functions a program reaches and the effects they produce.
//!
//! Every outward call goes through the capability gate inside the host function, on every
//! invocation, before an effect exists. Values crossing the boundary are bounded JSON.

use std::sync::Arc;

use psychoscript::{Call, HostFunction, HostResult, HostValue};
use serde_json::{Value, json};

use super::checkpoint::ReplayEntry;
use super::psycho::{HostWait, Ready, Shared, WaiterKind, host_error};
use super::scene;
use super::{EffectOutcome, GateDecision, HostEffect, HostEvent};

/// The host globals the driver binds, in a fixed order so a snapshot always resumes.
pub const GLOBAL_NAMES: &[&str] = &[
    "__goofs_init",
    "__goofs_state",
    "__goofs_controls",
    "__goofs_set_state",
    "__goofs_next_event",
    "__goofs_emit",
    "__goofs_request_permission",
    "__goofs_controls_update",
    "__goofs_clock_now",
    "__goofs_random_float",
    "__goofs_random_int",
    "__goofs_random_pick",
    "__goofs_chat_send",
    "__goofs_twitch_chat_read",
    "__goofs_twitch_chat_send",
    "__goofs_twitch_stream_read",
    "__goofs_twitch_events_read",
    "__goofs_twitch_poll_manage",
    "__goofs_twitch_prediction_manage",
    "__goofs_twitch_points_manage",
    "__goofs_llm_complete",
    "__goofs_tts_speak",
    "__goofs_obs_state_read",
    "__goofs_obs_scene_switch",
    "__goofs_obs_input_write",
    "__goofs_obs_filter_write",
    "__goofs_scene_draw",
    "__goofs_scene_emit",
    "__goofs_scene_batch",
    "__goofs_audio_play",
    "__goofs_task_failed",
];

/// One binding of the host surface.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BindingDescriptor {
    pub id: &'static str,
    pub integration: &'static str,
    pub action: &'static str,
    pub resource: &'static str,
    /// Whether the effect leaves the process and needs the outer host.
    pub outward: bool,
}

/// Every binding the runner exposes.
pub const BINDINGS: &[BindingDescriptor] = &[
    BindingDescriptor {
        id: "chat.send",
        integration: "chat",
        action: "chat.send",
        resource: "chat",
        outward: true,
    },
    BindingDescriptor {
        id: "twitch.chat.read",
        integration: "twitch",
        action: "twitch.chat.read",
        resource: "twitch/chat",
        outward: true,
    },
    BindingDescriptor {
        id: "twitch.chat.send",
        integration: "twitch",
        action: "twitch.chat.send",
        resource: "twitch/chat",
        outward: true,
    },
    BindingDescriptor {
        id: "twitch.stream.read",
        integration: "twitch",
        action: "twitch.stream.read",
        resource: "twitch/stream",
        outward: true,
    },
    BindingDescriptor {
        id: "twitch.events.read",
        integration: "twitch",
        action: "twitch.events.read",
        resource: "twitch/events",
        outward: true,
    },
    BindingDescriptor {
        id: "twitch.poll.manage",
        integration: "twitch",
        action: "twitch.poll.manage",
        resource: "twitch/poll",
        outward: true,
    },
    BindingDescriptor {
        id: "twitch.prediction.manage",
        integration: "twitch",
        action: "twitch.prediction.manage",
        resource: "twitch/prediction",
        outward: true,
    },
    BindingDescriptor {
        id: "twitch.points.manage",
        integration: "twitch",
        action: "twitch.points.manage",
        resource: "twitch/points",
        outward: true,
    },
    BindingDescriptor {
        id: "tts.speak",
        integration: "tts",
        action: "tts.speak",
        resource: "tts",
        outward: true,
    },
    BindingDescriptor {
        id: "llm.complete",
        integration: "llm",
        action: "llm.complete",
        resource: "llm",
        outward: true,
    },
    BindingDescriptor {
        id: "obs.state.read",
        integration: "obs",
        action: "obs.state.read",
        resource: "obs",
        outward: true,
    },
    BindingDescriptor {
        id: "obs.scene.switch",
        integration: "obs",
        action: "obs.scene.switch",
        resource: "obs/scene",
        outward: true,
    },
    BindingDescriptor {
        id: "obs.input.write",
        integration: "obs",
        action: "obs.input.write",
        resource: "obs/input",
        outward: true,
    },
    BindingDescriptor {
        id: "obs.filter.write",
        integration: "obs",
        action: "obs.filter.write",
        resource: "obs/filter",
        outward: true,
    },
    BindingDescriptor {
        id: "scene.draw",
        integration: "scene",
        action: "scene.draw",
        resource: "scene",
        outward: true,
    },
    BindingDescriptor {
        id: "scene.emit",
        integration: "scene",
        action: "scene.draw",
        resource: "scene",
        outward: true,
    },
    BindingDescriptor {
        id: "scene.batch",
        integration: "scene",
        action: "scene.draw",
        resource: "scene",
        outward: true,
    },
    BindingDescriptor {
        id: "audio.play",
        integration: "audio",
        action: "audio.play",
        resource: "audio",
        outward: true,
    },
    BindingDescriptor {
        id: "state.read",
        integration: "host",
        action: "state.read",
        resource: "state",
        outward: false,
    },
    BindingDescriptor {
        id: "state.write",
        integration: "host",
        action: "state.write",
        resource: "state",
        outward: false,
    },
    BindingDescriptor {
        id: "controls.update",
        integration: "host",
        action: "controls.update",
        resource: "controls",
        outward: false,
    },
];

/// A refusal of the binding layer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BindingError {
    pub tag: String,
    pub message: String,
}

impl BindingError {
    /// Builds a refusal with a stable tag.
    pub fn new(tag: &str, message: impl Into<String>) -> Self {
        Self {
            tag: tag.to_string(),
            message: message.into(),
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new("goofs_invalid_argument", message)
    }

    fn into_host(self) -> HostValue {
        host_error("TypeError", &self.tag, &self.message)
    }
}

/// The descriptor of one binding.
pub fn descriptor(id: &str) -> Option<&'static BindingDescriptor> {
    BINDINGS.iter().find(|binding| binding.id == id)
}

fn safe_segment(value: &str) -> String {
    value
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-' || *ch == '.')
        .take(64)
        .collect()
}

/// The resource a call is authorized against.
pub fn resource_for(id: &str, args: &Value) -> String {
    let field = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .map(safe_segment)
            .unwrap_or_default()
    };
    match id {
        "obs.scene.switch" => format!("obs/scene/{}", field("scene")),
        "obs.input.write" => format!("obs/input/{}", field("input")),
        "obs.filter.write" => format!("obs/filter/{}", field("filter")),
        "scene.draw" | "scene.emit" | "scene.batch" => {
            let scene_id = if field("sceneId").is_empty() {
                field("scene_id")
            } else {
                field("sceneId")
            };
            format!("scene/{scene_id}")
        }
        "audio.play" => format!("audio/{}", field("cue")),
        "controls.update" => format!("controls/{}", field("id")),
        other => descriptor(other)
            .map(|binding| binding.resource.to_string())
            .unwrap_or_else(|| "unknown".to_string()),
    }
}

fn string_field(args: &Value, key: &str) -> Result<String, BindingError> {
    match args.get(key) {
        Some(Value::String(value)) => {
            if value.chars().count() > 8_192 {
                return Err(BindingError::invalid(format!("{key} is too long")));
            }
            Ok(value.clone())
        }
        Some(_) => Err(BindingError::invalid(format!("{key} must be a string"))),
        None => Err(BindingError::invalid(format!("{key} is required"))),
    }
}

fn opt_string_field(args: &Value, key: &str) -> Result<Option<String>, BindingError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => {
            if value.chars().count() > 8_192 {
                return Err(BindingError::invalid(format!("{key} is too long")));
            }
            Ok(Some(value.clone()))
        }
        Some(_) => Err(BindingError::invalid(format!("{key} must be a string"))),
    }
}

fn opt_number_field(args: &Value, key: &str) -> Result<Option<f64>, BindingError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(value)) => value
            .as_f64()
            .filter(|number| number.is_finite())
            .map(Some)
            .ok_or_else(|| BindingError::invalid(format!("{key} must be a finite number"))),
        Some(_) => Err(BindingError::invalid(format!("{key} must be a number"))),
    }
}

fn opt_bool_field(args: &Value, key: &str) -> Result<Option<bool>, BindingError> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(_) => Err(BindingError::invalid(format!("{key} must be a boolean"))),
    }
}

fn opt_integer_field(args: &Value, key: &str) -> Result<Option<i64>, BindingError> {
    match opt_number_field(args, key)? {
        None => Ok(None),
        Some(number) => {
            if number.fract() != 0.0 || number.abs() > 9.0e15 {
                return Err(BindingError::invalid(format!("{key} must be an integer")));
            }
            Ok(Some(number as i64))
        }
    }
}

/// Builds the effect one binding call asks for.
pub fn build_effect(id: &str, args: &Value) -> Result<HostEffect, BindingError> {
    match id {
        "chat.send" => Ok(HostEffect::ChatSend {
            channel: opt_string_field(args, "channel")?.unwrap_or_default(),
            text: string_field(args, "body")?,
            reply_to: opt_string_field(args, "replyTo")?,
        }),
        "twitch.chat.send" => Ok(HostEffect::Twitch {
            binding: id.to_string(),
            args: args.clone(),
        }),
        "twitch.chat.read"
        | "twitch.stream.read"
        | "twitch.events.read"
        | "twitch.poll.manage"
        | "twitch.prediction.manage"
        | "twitch.points.manage" => Ok(HostEffect::Twitch {
            binding: id.to_string(),
            args: args.clone(),
        }),
        "tts.speak" => Ok(HostEffect::TtsSpeak {
            text: string_field(args, "text")?,
            voice: opt_string_field(args, "voice")?,
            rate: opt_number_field(args, "rate")?,
            pitch: opt_number_field(args, "pitch")?,
        }),
        "llm.complete" => Ok(HostEffect::LlmComplete {
            prompt: string_field(args, "prompt")?,
            system: opt_string_field(args, "system")?,
            model: opt_string_field(args, "model")?,
            max_tokens: opt_integer_field(args, "maxTokens")?,
            temperature: opt_number_field(args, "temperature")?,
        }),
        "obs.state.read" => Ok(HostEffect::ObsRead { args: args.clone() }),
        "obs.scene.switch" => {
            let scene_name = string_field(args, "scene")?;
            Ok(HostEffect::ObsWrite {
                target: scene_name,
                operation: "scene.switch".to_string(),
                value: args.clone(),
            })
        }
        "obs.input.write" => {
            let input = string_field(args, "input")?;
            Ok(HostEffect::ObsWrite {
                target: input,
                operation: "input.write".to_string(),
                value: args.get("value").cloned().unwrap_or(Value::Null),
            })
        }
        "obs.filter.write" => {
            let filter = string_field(args, "filter")?;
            Ok(HostEffect::ObsWrite {
                target: filter,
                operation: "filter.write".to_string(),
                value: args.get("value").cloned().unwrap_or(Value::Null),
            })
        }
        "scene.draw" => {
            let scene_id = opt_string_field(args, "sceneId")?
                .or(opt_string_field(args, "scene_id")?)
                .ok_or_else(|| BindingError::invalid("sceneId is required"))?;
            let spec = args
                .get("spec")
                .cloned()
                .ok_or_else(|| BindingError::invalid("spec is required"))?;
            scene::validate_scene_spec(&spec)
                .map_err(|error| BindingError::new(&error.tag, error.message))?;
            Ok(HostEffect::SceneDraw {
                scene_id,
                spec,
                generation: opt_integer_field(args, "generation")?,
            })
        }
        "scene.emit" => {
            let command = args
                .get("command")
                .cloned()
                .ok_or_else(|| BindingError::invalid("command is required"))?;
            scene::validate_scene_command(&command)
                .map_err(|error| BindingError::new(&error.tag, error.message))?;
            Ok(HostEffect::SceneCommand { command })
        }
        "audio.play" => Ok(HostEffect::AudioPlay {
            asset: string_field(args, "cue")?,
            volume: opt_number_field(args, "volume")?,
            looped: opt_bool_field(args, "loop")?,
            fade_ms: opt_integer_field(args, "fadeMs")?,
        }),
        "state.write" => Ok(HostEffect::SetState {
            patch: args.clone(),
        }),
        "controls.update" => Ok(HostEffect::ControlUpdate {
            id: string_field(args, "id")?,
            value: args.get("value").cloned().unwrap_or(Value::Null),
        }),
        other => Err(BindingError::new(
            "goofs_unknown_binding",
            format!("no binding named {other}"),
        )),
    }
}

fn arg_json(args: &[HostValue], index: usize) -> Result<Value, BindingError> {
    match args.get(index) {
        None | Some(HostValue::Undefined) | Some(HostValue::Null) => Ok(Value::Null),
        Some(value) => value
            .to_json()
            .ok_or_else(|| BindingError::invalid("the argument is not plain json")),
    }
}

fn binding_args_json(id: &str, args: &[HostValue]) -> Result<Value, BindingError> {
    if id == "controls.update" {
        let control = arg_json(args, 0)?;
        let value = arg_json(args, 1)?;
        let control_id = control
            .as_str()
            .ok_or_else(|| BindingError::invalid("the control id must be a string"))?;
        return Ok(json!({ "id": control_id, "value": value }));
    }
    arg_json(args, 0)
}

fn arg_bytes(args: &[HostValue], index: usize) -> Result<Vec<u8>, BindingError> {
    match args.get(index) {
        Some(HostValue::Bytes(bytes)) => Ok(bytes.clone()),
        Some(HostValue::Buffer(bytes)) => Ok(bytes.clone()),
        Some(HostValue::TypedArray(array)) => Ok(array.to_vec()),
        _ => Err(BindingError::invalid("the batch payload must be bytes")),
    }
}

fn effect_global(shared: Arc<Shared>, id: &'static str) -> HostValue {
    HostValue::from(
        HostFunction::new_async(move |args: Vec<HostValue>, call: Call| {
            let shared = shared.clone();
            let key = call.key();
            async move {
                match prepare_effect(&shared, id, &key, args) {
                    Ok(()) => {
                        HostWait {
                            shared: shared.clone(),
                            key,
                            kind: WaiterKind::Effect,
                        }
                        .await
                    }
                    Err(error) => Err(error),
                }
            }
        })
        .idempotent()
        .named(id),
    )
}

fn scene_batch_global(shared: Arc<Shared>) -> HostValue {
    HostValue::from(
        HostFunction::new_async(move |args: Vec<HostValue>, call: Call| {
            let shared = shared.clone();
            let key = call.key();
            async move {
                match prepare_scene_batch(&shared, &key, args) {
                    Ok(()) => {
                        HostWait {
                            shared: shared.clone(),
                            key,
                            kind: WaiterKind::Effect,
                        }
                        .await
                    }
                    Err(error) => Err(error),
                }
            }
        })
        .idempotent()
        .named("scene.batch"),
    )
}

fn next_event_global(shared: Arc<Shared>) -> HostValue {
    HostValue::from(
        HostFunction::new_async(move |_args: Vec<HostValue>, call: Call| {
            let shared = shared.clone();
            let key = call.key();
            async move {
                {
                    let mut inner = shared.lock();
                    let stop = inner.stop_requested;
                    inner.register_waiter(&key, WaiterKind::Event);
                    if stop {
                        inner.resolve(&key, Ready::Value(Value::Null));
                    }
                }
                HostWait {
                    shared: shared.clone(),
                    key,
                    kind: WaiterKind::Event,
                }
                .await
            }
        })
        .idempotent()
        .named("nextEvent"),
    )
}

fn sync_global<F>(shared: Arc<Shared>, name: &'static str, body: F) -> HostValue
where
    F: Fn(&mut super::psycho::Inner, Vec<HostValue>, &Call) -> HostResult + Send + Sync + 'static,
{
    HostValue::from(
        HostFunction::new(move |args: Vec<HostValue>, call: &Call| {
            let mut inner = shared.lock();
            body(&mut inner, args, call)
        })
        .named(name),
    )
}

fn permission_error(
    inner: &mut super::psycho::Inner,
    action: &str,
    resource: &str,
) -> Option<HostValue> {
    match inner.gate.authorize(action, resource) {
        GateDecision::Allow => None,
        GateDecision::Ask => {
            let message =
                format!("{action} on {resource} needs an approval the runner cannot take");
            inner.record_task_error("goofs_ask_required", &message);
            Some(host_error("Error", "goofs_ask_required", &message))
        }
        GateDecision::Deny => {
            let message = format!("{action} on {resource} is not granted");
            inner.record_task_error("goofs_denied", &message);
            Some(host_error("Error", "goofs_denied", &message))
        }
    }
}

fn limit_error(inner: &mut super::psycho::Inner, message: &str) -> HostValue {
    inner.record_task_error("goofs_limit_exceeded", message);
    host_error("RangeError", "goofs_limit_exceeded", message)
}

fn apply_state_patch(inner: &mut super::psycho::Inner, patch: &Value) -> Result<(), BindingError> {
    let bounds = inner.bounds();
    crate::contract::validate_json_bounds(patch, &bounds)
        .map_err(|error| BindingError::new(&error.tag, error.message))?;
    let source = patch
        .as_object()
        .ok_or_else(|| BindingError::invalid("a state patch must be an object"))?;
    if !inner.state.is_object() {
        inner.state = Value::Object(serde_json::Map::new());
    }
    if let Some(target) = inner.state.as_object_mut() {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
    let merged = inner.state.clone();
    crate::contract::validate_json_bounds(&merged, &bounds)
        .map_err(|error| BindingError::new(&error.tag, error.message))?;
    let encoded = serde_json::to_string(&merged).unwrap_or_default();
    if encoded.len() > inner.config.limits.max_result_bytes.max(1) {
        return Err(BindingError::new(
            "goofs_limit_exceeded",
            "the durable state exceeds its byte limit",
        ));
    }
    Ok(())
}

fn prepare_effect(
    shared: &Arc<Shared>,
    id: &'static str,
    key: &str,
    args: Vec<HostValue>,
) -> Result<(), HostValue> {
    let mut inner = shared.lock();
    if inner.stop_requested || inner.finished.is_some() {
        return Err(host_error(
            "Error",
            "goofs_cancelled",
            "the runner is not running",
        ));
    }
    if inner.effects.contains_key(key) {
        inner.register_waiter(key, WaiterKind::Effect);
        return Ok(());
    }

    let args_json = binding_args_json(id, &args).map_err(BindingError::into_host)?;
    let bounds = inner.bounds();
    crate::contract::validate_json_bounds(&args_json, &bounds)
        .map_err(|error| BindingError::new(&error.tag, error.message).into_host())?;

    let descriptor = descriptor(id)
        .ok_or_else(|| BindingError::new("goofs_unknown_binding", "unknown binding").into_host())?;
    let resource = resource_for(id, &args_json);
    if let Some(error) = permission_error(&mut inner, descriptor.action, &resource) {
        return Err(error);
    }
    if inner.tick_effects >= inner.config.limits.max_effects_per_tick {
        return Err(limit_error(
            &mut inner,
            "this tick already produced its maximum number of effects",
        ));
    }
    if inner.pending().len() >= inner.config.limits.max_pending_effects {
        return Err(limit_error(
            &mut inner,
            "too many effects are waiting for the host",
        ));
    }

    let effect = build_effect(id, &args_json).map_err(BindingError::into_host)?;
    let at_ms = inner.clock.now_ms();
    let task_id = inner.current_task.clone();
    let entry = super::psycho::EffectEntry {
        id: key.to_string(),
        effect: effect.clone(),
        task_id,
        at_ms,
        status: super::psycho::EffectStatus::Pending,
        reported: false,
    };
    inner.effects.insert(key.to_string(), entry);
    inner.effect_order.push(key.to_string());
    inner.tick_effects += 1;
    inner.register_waiter(key, WaiterKind::Effect);
    inner.replay.push(ReplayEntry::Effect {
        seq: 0,
        at_ms,
        id: key.to_string(),
        effect: effect.clone(),
    });

    match &effect {
        HostEffect::SetState { patch } => {
            if let Err(error) = apply_state_patch(&mut inner, patch) {
                inner.cancel_effect(key);
                return Err(error.into_host());
            }
            inner.settle(key, EffectOutcome::ok(Value::Null));
        }
        HostEffect::Emit { event, payload } => {
            inner.emitted.push(HostEvent::Custom {
                name: event.clone(),
                payload: payload.clone(),
            });
            inner.settle(key, EffectOutcome::ok(Value::Null));
        }
        HostEffect::ControlUpdate { id: control, value } => {
            if !inner.controls.is_object() {
                inner.controls = Value::Object(serde_json::Map::new());
            }
            if let Some(target) = inner.controls.as_object_mut() {
                target.insert(control.clone(), value.clone());
            }
            inner.settle(key, EffectOutcome::ok(Value::Null));
        }
        _ => {}
    }
    Ok(())
}

fn prepare_scene_batch(
    shared: &Arc<Shared>,
    key: &str,
    args: Vec<HostValue>,
) -> Result<(), HostValue> {
    let mut inner = shared.lock();
    if inner.stop_requested || inner.finished.is_some() {
        return Err(host_error(
            "Error",
            "goofs_cancelled",
            "the runner is not running",
        ));
    }
    if inner.effects.contains_key(key) {
        inner.register_waiter(key, WaiterKind::Effect);
        return Ok(());
    }

    let scene_id = match args.first() {
        Some(HostValue::String(value)) => value.to_string_lossy().into_owned(),
        _ => return Err(BindingError::invalid("the scene id must be a string").into_host()),
    };
    let bytes = arg_bytes(&args, 1).map_err(BindingError::into_host)?;
    if bytes.len() > inner.config.limits.max_batch_bytes.max(1) {
        return Err(limit_error(
            &mut inner,
            "the batch payload exceeds its byte limit",
        ));
    }
    let resource = format!("scene/{}", safe_segment(&scene_id));
    if let Some(error) = permission_error(&mut inner, "scene.draw", &resource) {
        return Err(error);
    }
    if inner.tick_effects >= inner.config.limits.max_effects_per_tick {
        return Err(limit_error(
            &mut inner,
            "this tick already produced its maximum number of effects",
        ));
    }
    if inner.pending().len() >= inner.config.limits.max_pending_effects {
        return Err(limit_error(
            &mut inner,
            "too many effects are waiting for the host",
        ));
    }

    let (_, summary) = scene::decode_batch(&scene_id, &bytes)
        .map_err(|error| BindingError::new(&error.tag, error.message).into_host())?;
    let summary_json = serde_json::to_value(&summary)
        .map_err(|error| BindingError::new("goofs_internal", error.to_string()).into_host())?;
    let effect = HostEffect::SceneBatch {
        scene_id,
        summary: summary_json,
        bytes_b64: super::checkpoint::encode_vm(&bytes),
    };
    let at_ms = inner.clock.now_ms();
    let task_id = inner.current_task.clone();
    inner.effects.insert(
        key.to_string(),
        super::psycho::EffectEntry {
            id: key.to_string(),
            effect: effect.clone(),
            task_id,
            at_ms,
            status: super::psycho::EffectStatus::Pending,
            reported: false,
        },
    );
    inner.effect_order.push(key.to_string());
    inner.tick_effects += 1;
    inner.register_waiter(key, WaiterKind::Effect);
    inner.replay.push(ReplayEntry::Effect {
        seq: 0,
        at_ms,
        id: key.to_string(),
        effect,
    });
    Ok(())
}

/// The host globals of one runner, in the fixed order a snapshot expects.
pub(crate) fn globals(shared: Arc<Shared>) -> Vec<(String, HostValue)> {
    let mut out: Vec<(String, HostValue)> = Vec::with_capacity(GLOBAL_NAMES.len());

    out.push((
        "__goofs_init".to_string(),
        sync_global(shared.clone(), "init", |inner, args, _call| {
            let state = arg_json(&args, 1).map_err(BindingError::into_host)?;
            if !state.is_null() && !inner.host_state_preset {
                let bounds = inner.bounds();
                crate::contract::validate_json_bounds(&state, &bounds)
                    .map_err(|error| BindingError::new(&error.tag, error.message).into_host())?;
                if !state.is_object() {
                    return Err(BindingError::invalid("initialState must be an object").into_host());
                }
                inner.state = state;
            }
            Ok(HostValue::Null)
        }),
    ));

    out.push((
        "__goofs_state".to_string(),
        sync_global(shared.clone(), "state", |inner, _args, _call| {
            if let Some(error) = permission_error(inner, "state.read", "state") {
                return Err(error);
            }
            Ok(HostValue::from_json(&inner.state))
        }),
    ));

    out.push((
        "__goofs_controls".to_string(),
        sync_global(shared.clone(), "controls", |inner, _args, _call| {
            if let Some(error) = permission_error(inner, "state.read", "controls") {
                return Err(error);
            }
            Ok(HostValue::from_json(&inner.controls))
        }),
    ));

    out.push((
        "__goofs_set_state".to_string(),
        effect_global(shared.clone(), "state.write"),
    ));

    out.push((
        "__goofs_next_event".to_string(),
        next_event_global(shared.clone()),
    ));

    out.push((
        "__goofs_emit".to_string(),
        sync_global(shared.clone(), "emit", |inner, args, call| {
            if inner.stop_requested || inner.finished.is_some() {
                return Err(host_error(
                    "Error",
                    "goofs_cancelled",
                    "the runner is not running",
                ));
            }
            let value = arg_json(&args, 0).map_err(BindingError::into_host)?;
            let bounds = inner.bounds();
            crate::contract::validate_json_bounds(&value, &bounds)
                .map_err(|error| BindingError::new(&error.tag, error.message).into_host())?;
            let name = value
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| BindingError::invalid("an emitted event needs a name").into_host())?
                .to_string();
            let payload = value.get("payload").cloned().unwrap_or(Value::Null);
            let key = call.key();
            let at_ms = inner.clock.now_ms();
            let effect = HostEffect::Emit {
                event: name.clone(),
                payload: payload.clone(),
            };
            inner.effects.insert(
                key.clone(),
                super::psycho::EffectEntry {
                    id: key.clone(),
                    effect: effect.clone(),
                    task_id: inner.current_task.clone(),
                    at_ms,
                    status: super::psycho::EffectStatus::Settled(Value::Null),
                    reported: true,
                },
            );
            inner.effect_order.push(key.clone());
            inner.tick_effects += 1;
            inner.replay.push(ReplayEntry::Effect {
                seq: 0,
                at_ms,
                id: key,
                effect,
            });
            inner.emitted.push(HostEvent::Custom { name, payload });
            Ok(HostValue::Undefined)
        }),
    ));

    let shared_for_permission = shared.clone();
    out.push((
        "__goofs_request_permission".to_string(),
        HostValue::from(
            HostFunction::new_async(move |args: Vec<HostValue>, _call: Call| {
                let shared = shared_for_permission.clone();
                async move {
                    let inner = shared.lock();
                    let request = arg_json(&args, 0).map_err(BindingError::into_host)?;
                    let action = request
                        .get("action")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let resource = request
                        .get("resource")
                        .and_then(Value::as_str)
                        .unwrap_or("*")
                        .to_string();
                    Ok(HostValue::Bool(inner.gate.allows(&action, &resource)))
                }
            })
            .idempotent()
            .named("requestPermission"),
        ),
    ));

    out.push((
        "__goofs_controls_update".to_string(),
        effect_global(shared.clone(), "controls.update"),
    ));

    out.push((
        "__goofs_clock_now".to_string(),
        sync_global(shared.clone(), "clock.now", |inner, _args, _call| {
            Ok(HostValue::Number(inner.clock.now_ms() as f64))
        }),
    ));

    out.push((
        "__goofs_random_float".to_string(),
        sync_global(shared.clone(), "random.float", |inner, _args, _call| {
            Ok(HostValue::Number(inner.random.next_f64()))
        }),
    ));

    out.push((
        "__goofs_random_int".to_string(),
        sync_global(shared.clone(), "random.int", |inner, args, _call| {
            let max = match args.first() {
                Some(HostValue::Number(value)) if value.is_finite() && *value > 0.0 => *value,
                _ => {
                    return Err(BindingError::invalid("max must be a positive number").into_host());
                }
            };
            let bound = max.min(9.0e15).floor() as u64;
            let value = inner.random.next_below(bound.max(1));
            Ok(HostValue::Number(value as f64))
        }),
    ));

    out.push((
        "__goofs_random_pick".to_string(),
        sync_global(shared.clone(), "random.pick", |inner, args, _call| {
            let items = arg_json(&args, 0).map_err(BindingError::into_host)?;
            let Some(array) = items.as_array() else {
                return Err(BindingError::invalid("pick needs an array").into_host());
            };
            if array.is_empty() {
                return Err(BindingError::invalid("pick needs a non-empty array").into_host());
            }
            let index = inner.random.next_below(array.len() as u64) as usize;
            Ok(HostValue::from_json(&array[index]))
        }),
    ));

    out.push((
        "__goofs_chat_send".to_string(),
        effect_global(shared.clone(), "chat.send"),
    ));
    out.push((
        "__goofs_twitch_chat_read".to_string(),
        effect_global(shared.clone(), "twitch.chat.read"),
    ));
    out.push((
        "__goofs_twitch_chat_send".to_string(),
        effect_global(shared.clone(), "twitch.chat.send"),
    ));
    out.push((
        "__goofs_twitch_stream_read".to_string(),
        effect_global(shared.clone(), "twitch.stream.read"),
    ));
    out.push((
        "__goofs_twitch_events_read".to_string(),
        effect_global(shared.clone(), "twitch.events.read"),
    ));
    out.push((
        "__goofs_twitch_poll_manage".to_string(),
        effect_global(shared.clone(), "twitch.poll.manage"),
    ));
    out.push((
        "__goofs_twitch_prediction_manage".to_string(),
        effect_global(shared.clone(), "twitch.prediction.manage"),
    ));
    out.push((
        "__goofs_twitch_points_manage".to_string(),
        effect_global(shared.clone(), "twitch.points.manage"),
    ));
    out.push((
        "__goofs_llm_complete".to_string(),
        effect_global(shared.clone(), "llm.complete"),
    ));
    out.push((
        "__goofs_tts_speak".to_string(),
        effect_global(shared.clone(), "tts.speak"),
    ));
    out.push((
        "__goofs_obs_state_read".to_string(),
        effect_global(shared.clone(), "obs.state.read"),
    ));
    out.push((
        "__goofs_obs_scene_switch".to_string(),
        effect_global(shared.clone(), "obs.scene.switch"),
    ));
    out.push((
        "__goofs_obs_input_write".to_string(),
        effect_global(shared.clone(), "obs.input.write"),
    ));
    out.push((
        "__goofs_obs_filter_write".to_string(),
        effect_global(shared.clone(), "obs.filter.write"),
    ));
    out.push((
        "__goofs_scene_draw".to_string(),
        effect_global(shared.clone(), "scene.draw"),
    ));
    out.push((
        "__goofs_scene_emit".to_string(),
        effect_global(shared.clone(), "scene.emit"),
    ));
    out.push((
        "__goofs_scene_batch".to_string(),
        scene_batch_global(shared.clone()),
    ));
    out.push((
        "__goofs_audio_play".to_string(),
        effect_global(shared.clone(), "audio.play"),
    ));
    out.push((
        "__goofs_task_failed".to_string(),
        sync_global(shared.clone(), "taskFailed", |inner, args, _call| {
            let tag = arg_json(&args, 0)
                .ok()
                .and_then(|value| value.as_str().map(str::to_string))
                .unwrap_or_else(|| "goofs_task_error".to_string());
            let message = arg_json(&args, 1)
                .ok()
                .and_then(|value| value.as_str().map(str::to_string))
                .unwrap_or_default();
            let at = inner.clock.now_ms();
            inner.tasks.record_error("task-run", tag, message, at);
            Ok(HostValue::Undefined)
        }),
    ));

    out
}
