//! Headless Rune runtime driving the real UI state for realtime end-to-end tests.
//! The window thread logic runs on a background OS thread and answers snapshot requests.

use std::sync::mpsc::{self, Sender};
use std::thread;
use std::time::{Duration, Instant};

use rune::{App, AppSpec, Env, Key, KeyEvent, Runtime};
use serde_json::{Value, json};

use crate::core::AppState;

use super::model::CoreCtx;
use super::{Bridge, Ui, WINDOW};

/// One request answered by the headless UI thread.
enum Request {
    Snapshot {
        wait_ms: u64,
        reply: Sender<Result<Value, String>>,
    },
    Key {
        key: String,
        reply: Sender<Result<Value, String>>,
    },
    Click {
        target: String,
        reply: Sender<Result<Value, String>>,
    },
    Resize {
        width: f32,
        height: f32,
        reply: Sender<Result<Value, String>>,
    },
    SetInput {
        key: String,
        value: String,
        reply: Sender<Result<Value, String>>,
    },
    Stop,
}

/// A running headless Rune UI runtime.
pub struct HeadlessHandle {
    sender: Sender<Request>,
    join: Option<thread::JoinHandle<()>>,
}

impl HeadlessHandle {
    fn request(
        &self,
        make: impl FnOnce(Sender<Result<Value, String>>) -> Request,
    ) -> Result<Value, String> {
        let (reply, response) = mpsc::channel();
        self.sender
            .send(make(reply))
            .map_err(|_| "the headless Rune UI is not running".to_string())?;
        response
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "the headless Rune UI did not answer".to_string())?
    }

    /// Returns the current UI snapshot after pumping frames.
    pub fn snapshot(&self, wait_ms: u64) -> Result<Value, String> {
        self.request(|reply| Request::Snapshot { wait_ms, reply })
    }

    /// Sends a key chord through the Rune input path.
    pub fn key(&self, key: &str) -> Result<Value, String> {
        self.request(|reply| Request::Key {
            key: key.to_string(),
            reply,
        })
    }

    /// Clicks the first element carrying the target text or label.
    pub fn click(&self, target: &str) -> Result<Value, String> {
        self.request(|reply| Request::Click {
            target: target.to_string(),
            reply,
        })
    }

    /// Resizes the headless viewport and returns the settled snapshot.
    pub fn resize(&self, width: f32, height: f32) -> Result<Value, String> {
        self.request(|reply| Request::Resize {
            width,
            height,
            reply,
        })
    }

    /// Sets one UI input field and returns the settled snapshot.
    pub fn set_input(&self, key: &str, value: &str) -> Result<Value, String> {
        self.request(|reply| Request::SetInput {
            key: key.to_string(),
            value: value.to_string(),
            reply,
        })
    }
}

impl Drop for HeadlessHandle {
    fn drop(&mut self) {
        let _ = self.sender.send(Request::Stop);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

/// Starts the headless Rune UI over the running app state.
pub fn start(
    state: AppState,
    runtime: tokio::runtime::Handle,
) -> Result<(HeadlessHandle, Value), String> {
    let (sender, receiver) = mpsc::channel::<Request>();
    let (ready, ready_rx) = mpsc::channel::<Value>();
    let join = thread::Builder::new()
        .name("goofs-rune-headless".to_string())
        .spawn(move || {
            let ctx = CoreCtx::from_state(&state);
            let bridge = Bridge::start(&runtime, state, ctx);
            let initial = Ui::new(bridge);
            let spec = AppSpec {
                setup: Some(super::setup),
                poll: Some(super::poll),
                on_key: Some(super::on_key),
                ..AppSpec::without_init("Goofs Factory", WINDOW, super::view)
            };
            let app = App::new(spec).init(|| initial);
            let mut rt = app.headless_runtime(WINDOW, Env::new(true, 1.0));
            rt.frame(0.0);
            rt.settle_all();
            rt.frame(1.0 / 60.0);
            let _ = ready.send(snapshot(&mut rt, 20));
            loop {
                match receiver.recv_timeout(Duration::from_millis(16)) {
                    Ok(Request::Snapshot { wait_ms, reply }) => {
                        let _ = reply.send(Ok(snapshot(&mut rt, wait_ms)));
                    }
                    Ok(Request::Key { key, reply }) => {
                        let outcome = press_key(&mut rt, &key).map(|()| snapshot(&mut rt, 10));
                        let _ = reply.send(outcome);
                    }
                    Ok(Request::Click { target, reply }) => {
                        let outcome =
                            click_target(&mut rt, &target).map(|()| snapshot(&mut rt, 10));
                        let _ = reply.send(outcome);
                    }
                    Ok(Request::Resize {
                        width,
                        height,
                        reply,
                    }) => {
                        let outcome = resize_viewport(&mut rt, width, height);
                        let _ = reply.send(outcome);
                    }
                    Ok(Request::SetInput { key, value, reply }) => {
                        rt.update(|state, _| {
                            if key == "composer" {
                                state.composer.text = value;
                            } else if key == "customize.rename" {
                                state.rename_title.text = value;
                            } else if key == "palette" || key == "palette.query" {
                                state.palette_query.text = value;
                                state.palette_selected = 0;
                            } else {
                                state.input_mut(&key).text = value;
                            }
                        });
                        rt.frame(1.0 / 60.0);
                        let _ = reply.send(Ok(snapshot(&mut rt, 20)));
                    }
                    Ok(Request::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        rt.frame(1.0 / 60.0);
                    }
                }
            }
            rt.frame(1.0 / 60.0);
        })
        .map_err(|error| format!("starting the headless Rune UI: {error}"))?;
    let first = ready_rx
        .recv_timeout(Duration::from_secs(10))
        .map_err(|_| "the headless Rune UI did not become ready".to_string())?;
    Ok((
        HeadlessHandle {
            sender,
            join: Some(join),
        },
        first,
    ))
}

fn snapshot(rt: &mut Runtime<Ui>, wait_ms: u64) -> Value {
    let deadline = Instant::now() + Duration::from_millis(wait_ms.min(2000));
    loop {
        rt.frame(1.0 / 60.0);
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(5));
    }
    let shell = rt.take_shell_request().map(|shell| format!("{shell:?}"));
    let (viewport_width, viewport_height) = rt.window_viewport();
    let elements = rt.elements();
    let max_right = elements
        .iter()
        .filter(|element| !element.exiting)
        .filter(|element| element.rect[2] > 0.0 && element.rect[3] > 0.0)
        .map(|element| element.rect[0] + element.rect[2])
        .filter(|right| right.is_finite())
        .fold(0.0_f32, f32::max);
    let focused_key = elements
        .iter()
        .find(|element| element.focused && !element.exiting)
        .and_then(|element| element.key.clone());
    let ui = &rt.state;
    let (palette_selected, palette_label, palette_results) = super::palette::selection(ui);
    let mut pending: Vec<String> = ui
        .pending
        .keys()
        .filter(|key| ui.is_pending(key))
        .cloned()
        .collect();
    pending.sort();
    let texts: Vec<String> = elements
        .into_iter()
        .filter_map(|element| element.text.or(element.label))
        .filter(|text| !text.trim().is_empty())
        .take(300)
        .collect();
    json!({
        "screen": ui.screen.label(),
        "palette": ui.palette,
        "paletteQuery": ui.palette_query.text,
        "paletteSelected": palette_selected,
        "paletteLabel": palette_label,
        "paletteResults": palette_results,
        "focusedKey": focused_key,
        "settingsPage": ui.settings_page.label(),
        "sidePane": ui.side_pane,
        "sessionSearch": ui.input_text("customize.sessionSearch"),
        "renameTitle": ui.rename_title.text,
        "focus": {
            "sessionId": ui.focus.session_id,
            "goofId": ui.focus.goof_id,
            "instanceId": ui.focus.instance_id,
        },
        "quitted": rt.quitted(),
        "shell": shell,
        "viewport": {
            "width": viewport_width,
            "height": viewport_height,
            "right": max_right,
        },
        "toast": ui.toasts.last().map(|toast| json!({
            "title": toast.title,
            "detail": toast.detail,
        })),
        "toasts": ui.toasts.iter().map(|toast| json!({
            "id": toast.id,
            "level": level_name(toast.level),
            "title": toast.title,
            "detail": toast.detail,
            "action": toast.action.as_ref().map(|action| action.label.clone()),
        })).collect::<Vec<_>>(),
        "pending": pending,
        "confirm": ui.confirm.as_ref().map(|confirm| json!({
            "title": confirm.title,
            "body": confirm.body,
            "label": confirm.confirm_label,
        })),
        "pendingImport": ui.snapshot.pending_import.as_ref().map(|import| json!({
            "sessionId": import.session_id,
            "goofId": import.goof_id,
            "name": import.name,
            "ok": import.ok,
        })),
        "importError": ui.import_error,
        "goofs": ui.snapshot.goofs.iter().map(|goof| json!({
            "id": goof.id,
            "name": goof.name,
            "origin": goof.origin,
            "readOnly": goof.read_only,
        })).collect::<Vec<_>>(),
        "instances": ui.snapshot.instances.iter().map(|instance| json!({
            "id": instance.id,
            "goofId": instance.goof_id,
            "status": instance.status,
            "state": instance.state,
        })).collect::<Vec<_>>(),
        "curated": ui.snapshot.curated.iter().map(|row| row.id.clone()).collect::<Vec<_>>(),
        "candidates": ui.snapshot.candidates.len(),
        "extensions": ui.snapshot.extensions.len(),
        "attention": ui.snapshot.attention.iter().map(|row| json!({
            "kind": row.kind,
            "id": row.id,
            "title": row.title,
            "detail": row.detail,
            "sessionId": row.session_id,
            "goofId": row.goof_id,
            "instanceId": row.instance_id,
        })).collect::<Vec<_>>(),
        "sessions": ui.snapshot.sessions.iter().map(|session| json!({
            "id": session.id,
            "title": session.title,
            "kind": session.kind,
            "status": session.status,
        })).collect::<Vec<_>>(),
        "account": {
            "connected": ui.snapshot.integrations.server.connected,
            "email": ui.snapshot.integrations.server.email,
        },
        "twitchConnected": ui.snapshot.integrations.twitch.connected,
        "update": ui.snapshot.update.as_ref().map(|update| json!({
            "releaseId": update.release_id,
            "sequence": update.sequence,
            "available": update.available,
            "downloadedPath": update.downloaded_path,
            "installedReleaseId": update.installed_release_id,
            "installedSequence": update.installed_sequence,
            "rollbackAvailable": update.rollback_available,
        })),
        "texts": texts,
    })
}

fn level_name(level: super::Level) -> &'static str {
    match level {
        super::Level::Info => "info",
        super::Level::Success => "success",
        super::Level::Warning => "warning",
        super::Level::Error => "error",
    }
}

fn parse_key(key: &str) -> Result<KeyEvent, String> {
    let normalized = key.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "escape" => Ok(KeyEvent {
            key: Key::Escape,
            mods: Default::default(),
        }),
        "enter" => Ok(KeyEvent {
            key: Key::Enter,
            mods: Default::default(),
        }),
        "arrowup" | "up" => Ok(KeyEvent {
            key: Key::Up,
            mods: Default::default(),
        }),
        "arrowdown" | "down" => Ok(KeyEvent {
            key: Key::Down,
            mods: Default::default(),
        }),
        "arrowleft" | "left" => Ok(KeyEvent {
            key: Key::Left,
            mods: Default::default(),
        }),
        "arrowright" | "right" => Ok(KeyEvent {
            key: Key::Right,
            mods: Default::default(),
        }),
        "home" => Ok(KeyEvent {
            key: Key::Home,
            mods: Default::default(),
        }),
        "end" => Ok(KeyEvent {
            key: Key::End,
            mods: Default::default(),
        }),
        _ => {
            if let Some(chord) = normalized.strip_prefix("cmd+") {
                let mut chars = chord.chars();
                if let (Some(ch), None) = (chars.next(), chars.next()) {
                    return Ok(KeyEvent {
                        key: Key::Command(ch),
                        mods: rune::Mods::CMD,
                    });
                }
            }
            Err(format!("unsupported headless key {key}"))
        }
    }
}

fn press_key(rt: &mut Runtime<Ui>, key: &str) -> Result<(), String> {
    let event = parse_key(key)?;
    rt.key(event);
    rt.frame(1.0 / 60.0);
    Ok(())
}

fn resize_viewport(rt: &mut Runtime<Ui>, width: f32, height: f32) -> Result<Value, String> {
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return Err("width and height must be positive numbers".to_string());
    }
    rt.set_viewport((width, height), 1.0);
    rt.frame(1.0 / 60.0);
    rt.settle_all();
    rt.frame(1.0 / 60.0);
    Ok(snapshot(rt, 20))
}

fn click_target(rt: &mut Runtime<Ui>, target: &str) -> Result<(), String> {
    let elements = rt.elements();
    let matches = |element: &rune::ElementInfo| {
        !element.disabled
            && !element.exiting
            && element.rect[2] > 0.0
            && element.rect[3] > 0.0
            && (element.text.as_deref() == Some(target)
                || element.label.as_deref() == Some(target)
                || element.accessible_name.as_deref() == Some(target))
    };
    let index = elements
        .iter()
        .position(&matches)
        .or_else(|| {
            elements.iter().position(|element| {
                !element.disabled
                    && !element.exiting
                    && element.rect[2] > 0.0
                    && element.rect[3] > 0.0
                    && (element
                        .text
                        .as_deref()
                        .is_some_and(|text| text.contains(target))
                        || element
                            .label
                            .as_deref()
                            .is_some_and(|label| label.contains(target)))
            })
        })
        .ok_or_else(|| format!("no visible Rune element carries {target}"))?;
    let element = &elements[index];
    let mut rect = element.rect;
    let mut parent = element.parent;
    let mut guard = 0;
    while let Some(parent_index) = parent {
        guard += 1;
        if guard > 8 {
            break;
        }
        let Some(candidate) = elements.get(parent_index) else {
            break;
        };
        let larger =
            candidate.rect[2] * candidate.rect[3] > element.rect[2] * element.rect[3] * 1.5;
        let row_like = candidate.rect[3] <= 96.0 && candidate.rect[2] >= element.rect[2];
        if larger && row_like {
            rect = candidate.rect;
            break;
        }
        parent = candidate.parent;
    }
    let x = if rect[2] > element.rect[2] {
        rect[0] + 3.0
    } else {
        rect[0] + rect[2] / 2.0
    };
    let y = rect[1] + rect[3] / 2.0;
    rt.pointer_down(x, y);
    rt.frame(1.0 / 60.0);
    rt.pointer_up(x, y);
    rt.frame(1.0 / 60.0);
    Ok(())
}

#[cfg(feature = "test-tooling")]
pub fn register_test_methods(registry: &mut crate::test_rpc::MethodRegistry, state: AppState) {
    use std::sync::{Arc, Mutex};

    use crate::test_rpc::RpcError;

    let handle: Arc<Mutex<Option<HeadlessHandle>>> = Arc::new(Mutex::new(None));
    {
        let handle = handle.clone();
        let state = state.clone();
        registry.register("ui.start", move |_| {
            let runtime = tokio::runtime::Handle::try_current()
                .map_err(|_| RpcError::new("runtime_error", "no tokio runtime is running"))?;
            let mut guard = handle.lock().expect("headless ui lock");
            *guard = None;
            let (handle_new, first) =
                start(state.clone(), runtime).map_err(|error| RpcError::new("ui_error", error))?;
            *guard = Some(handle_new);
            Ok(first)
        });
    }
    {
        let handle = handle.clone();
        registry.register("ui.snapshot", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let wait_ms = params.get("waitMs").and_then(Value::as_u64).unwrap_or(20);
            let guard = handle.lock().expect("headless ui lock");
            let ui = guard
                .as_ref()
                .ok_or_else(|| RpcError::new("not_configured", "start the headless UI first"))?;
            ui.snapshot(wait_ms)
                .map_err(|error| RpcError::new("ui_error", error))
        });
    }
    {
        let handle = handle.clone();
        registry.register("ui.key", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let key = params
                .get("key")
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::new("invalid_request", "key is required"))?;
            let guard = handle.lock().expect("headless ui lock");
            let ui = guard
                .as_ref()
                .ok_or_else(|| RpcError::new("not_configured", "start the headless UI first"))?;
            ui.key(key)
                .map_err(|error| RpcError::new("ui_error", error))
        });
    }
    {
        let handle = handle.clone();
        registry.register("ui.click", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let target = params
                .get("target")
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::new("invalid_request", "target is required"))?;
            let guard = handle.lock().expect("headless ui lock");
            let ui = guard
                .as_ref()
                .ok_or_else(|| RpcError::new("not_configured", "start the headless UI first"))?;
            ui.click(target)
                .map_err(|error| RpcError::new("ui_error", error))
        });
    }
    {
        let handle = handle.clone();
        registry.register("ui.resize", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let width = params
                .get("width")
                .and_then(Value::as_f64)
                .ok_or_else(|| RpcError::new("invalid_request", "width is required"))?
                as f32;
            let height = params
                .get("height")
                .and_then(Value::as_f64)
                .ok_or_else(|| RpcError::new("invalid_request", "height is required"))?
                as f32;
            let guard = handle.lock().expect("headless ui lock");
            let ui = guard
                .as_ref()
                .ok_or_else(|| RpcError::new("not_configured", "start the headless UI first"))?;
            ui.resize(width, height)
                .map_err(|error| RpcError::new("ui_error", error))
        });
    }
    {
        let handle = handle.clone();
        registry.register("ui.setInput", move |params| {
            let params = params.unwrap_or_else(|| json!({}));
            let key = params
                .get("key")
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::new("invalid_request", "key is required"))?;
            let value = params
                .get("value")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let guard = handle.lock().expect("headless ui lock");
            let ui = guard
                .as_ref()
                .ok_or_else(|| RpcError::new("not_configured", "start the headless UI first"))?;
            ui.set_input(key, value)
                .map_err(|error| RpcError::new("ui_error", error))
        });
    }
    {
        let handle = handle.clone();
        registry.register("ui.stop", move |_| {
            let mut guard = handle.lock().expect("headless ui lock");
            *guard = None;
            Ok(json!({ "stopped": true }))
        });
    }
}
