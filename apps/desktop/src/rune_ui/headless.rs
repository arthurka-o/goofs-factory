//! Headless Rune runtime driving the real UI state for realtime end-to-end tests.
//! The window thread logic runs on a background OS thread and answers snapshot requests.

use std::sync::mpsc::{self, Sender};
use std::thread;
use std::time::{Duration, Instant};

use rune::{App, ChromeInsets, Env, Key, KeyEvent, Runtime};
use serde_json::{Value, json};

use crate::core::AppState;

use super::model::CoreCtx;
use super::{Bridge, Ui, WINDOW};

/// One request answered by the headless UI thread.
enum Request {
    CopyText {
        target: String,
        reply: Sender<Result<Value, String>>,
    },
    FieldInk {
        key: String,
        reply: Sender<Result<Value, String>>,
    },
    Snapshot {
        wait_ms: u64,
        reply: Sender<Result<Value, String>>,
    },
    Key {
        key: String,
        reply: Sender<Result<Value, String>>,
    },
    DragTitlebar {
        reply: Sender<Result<Value, String>>,
    },
    Click {
        target: String,
        reply: Sender<Result<Value, String>>,
    },
    Resize {
        width: f32,
        height: f32,
        chrome: ChromeInsets,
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
    fn resize(&self, width: f32, height: f32, chrome: ChromeInsets) -> Result<Value, String> {
        self.request(|reply| Request::Resize {
            width,
            height,
            chrome,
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
            let language = ctx.language();
            let bridge = Bridge::start(&runtime, state, ctx);
            let initial = Ui::new(bridge, language);
            if super::capture_preview() {
                initial
                    .preview
                    .visible
                    .store(true, std::sync::atomic::Ordering::Release);
            }
            let spec = super::spec();
            let app = App::new(spec).init(|| initial).tab_visits_controls(true);
            let mut rt = app.headless_runtime(WINDOW, Env::new(true, 1.0));
            rt.frame(0.0);
            rt.settle_all();
            rt.frame(1.0 / 60.0);
            let _ = ready.send(snapshot(&mut rt, 20));
            loop {
                match receiver.recv_timeout(Duration::from_millis(16)) {
                    Ok(Request::CopyText { target, reply }) => {
                        let _ = reply.send(copy_text(&mut rt, &target));
                    }
                    Ok(Request::FieldInk { key, reply }) => {
                        let _ = reply.send(field_ink(&mut rt, &key));
                    }
                    Ok(Request::Snapshot { wait_ms, reply }) => {
                        let _ = reply.send(Ok(snapshot(&mut rt, wait_ms)));
                    }
                    Ok(Request::Key { key, reply }) => {
                        let outcome = press_key(&mut rt, &key).map(|()| snapshot(&mut rt, 10));
                        let _ = reply.send(outcome);
                    }
                    Ok(Request::DragTitlebar { reply }) => {
                        let y = super::app::titlebar_height() / 2.;
                        rt.pointer_move(8., y);
                        rt.pointer_down(8., y);
                        let press = rt.take_titlebar_action();
                        // Linux defers the drag until the pointer moves past the threshold.
                        rt.pointer_move(28., y);
                        let action = press.or(rt.take_titlebar_action());
                        rt.pointer_up(28., y);
                        let _ = reply.send(Ok(json!({
                            "drag": action == Some(rune::TitlebarAction::Drag),
                        })));
                    }
                    Ok(Request::Click { target, reply }) => {
                        let outcome =
                            click_target(&mut rt, &target).map(|()| snapshot(&mut rt, 10));
                        let _ = reply.send(outcome);
                    }
                    Ok(Request::Resize {
                        width,
                        height,
                        chrome,
                        reply,
                    }) => {
                        let outcome = resize_viewport(&mut rt, width, height, chrome);
                        let _ = reply.send(outcome);
                    }
                    Ok(Request::SetInput { key, value, reply }) => {
                        rt.update(|state, _| {
                            if key == "composer" || key == "studio.change" {
                                if let Some(id) = state
                                    .workbench_selected
                                    .as_deref()
                                    .and_then(|k| k.strip_prefix("changes:"))
                                {
                                    let field = Ui::change_key(id);
                                    *state.input_mut(&field) = rune::TextEdit::new(value);
                                }
                            } else if key == "dashboard.prompt" || key == "dashboard_prompt" {
                                state.dashboard_prompt.text = value;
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

fn field_ink(rt: &mut Runtime<Ui>, key: &str) -> Result<Value, String> {
    rt.settle_all();
    rt.frame(1.0 / 60.0);
    if !rt
        .elements()
        .iter()
        .any(|e| e.key.as_deref() == Some(key) && e.role == "textbox")
    {
        return Err(format!("missing textbox: {key}"));
    }
    let pixels = rt.capture_subtree_pixels(key)?;
    pixels
        .with_rgba(|w, h, bytes| {
            if w < 24 || h < 8 {
                return None;
            }
            let stride = w as usize * 4;
            let bg = &bytes[(h as usize / 2 * stride + 16)..][..3];
            // Ignore the border, rounded corners and thin caret; report margins only, never pixels.
            let mut rows = bytes
                .chunks_exact(stride)
                .enumerate()
                .filter_map(|(y, row)| {
                    if y < 2 || y + 2 >= h as usize {
                        return None;
                    }
                    let (pixels, _) = row.as_chunks::<4>();
                    let mut ink = pixels[6..pixels.len() - 6].iter().filter(|px| {
                        px[3] > 128 && px[..3].iter().zip(bg).any(|(a, b)| a.abs_diff(*b) > 40)
                    });
                    ink.nth(2).map(|_| y)
                });
            let top = rows.next()?;
            let bottom = h as usize - 1 - rows.next_back()?;
            Some(json!({"top":top,"bottom":bottom,"height":h}))
        })
        .flatten()
        .ok_or_else(|| format!("no measurable text in {key}"))
}

fn preview_frame(rt: &mut Runtime<Ui>) -> Option<Value> {
    if !super::capture_preview()
        || rt.state.workspace != super::Workspace::Rehearse
        || rt.state.screen != super::Screen::Studio
    {
        return None;
    }
    let rehearsal = rt.state.snapshot.rehearsal.as_ref().filter(|r| r.visual)?;
    let status = rt.state.preview.status(&rehearsal.id);
    let mut frame = json!({"status":format!("{status:?}")});
    if status == super::preview::Status::Ready
        && let Ok(pixels) = rt.capture_subtree_pixels("rehearsal-overlay")
    {
        pixels.with_rgba(|w, h, bytes| {
            let count = bytes
                .as_chunks::<4>()
                .0
                .iter()
                .filter(|px| px[3] > 0)
                .count();
            frame["width"] = w.into();
            frame["height"] = h.into();
            frame["visiblePixels"] = count.into();
        });
    }
    Some(frame)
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
    let copied_device_code = rt.take_copy_request().is_some_and(|copy| {
        rt.state.snapshot.integrations.twitch.user_code.as_deref() == Some(&*copy)
    });
    let shell = rt.take_shell_request().map(|shell| format!("{shell:?}"));
    let preview = preview_frame(rt);
    let (viewport_width, viewport_height) = rt.window_viewport();
    let elements = rt.elements();
    let max_right = elements
        .iter()
        .filter(|element| !element.exiting)
        .filter(|element| element.rect[2] > 0.0 && element.rect[3] > 0.0)
        .map(|element| element.rect[0] + element.rect[2])
        .filter(|right| right.is_finite())
        .fold(0.0_f32, f32::max);
    let focused = elements
        .iter()
        .find(|element| element.focused && !element.exiting)
        .map(|element| {
            json!({
                "key": element.key,
                "path": element.path,
                "role": element.role,
                "label": element.label,
                "description": element.description,
                "accessibleName": element.accessible_name,
                "name": element
                    .accessible_name
                    .clone()
                    .or_else(|| element.label.clone())
                    .or_else(|| element.text.clone()),
                "text": element.text,
                "focusVisible": element.focus_visible,
                "focusable": element.focusable,
            })
        });
    let focused_key = elements
        .iter()
        .find(|element| element.focused && !element.exiting)
        .and_then(|element| element.key.clone());
    let interactive: Vec<&rune::ElementInfo> = elements
        .iter()
        .filter(|element| {
            !element.exiting
                && element.focusable
                && element.rect[2] > 0.0
                && element.rect[3] > 0.0
                && element.test_id.as_deref() != Some("secure-field")
        })
        .collect();
    let unnamed: Vec<Value> = interactive
        .iter()
        .filter(|element| {
            element.role.trim().is_empty()
                || element
                    .accessible_name
                    .as_deref()
                    .or(element.label.as_deref())
                    .or(element.text.as_deref())
                    .map(str::trim)
                    .unwrap_or_default()
                    .is_empty()
        })
        .map(|element| {
            json!({
                "key": element.key,
                "role": element.role,
                "text": element.text.clone().or_else(|| element.label.clone()),
            })
        })
        .take(20)
        .collect();
    let interactive_count = interactive.len();
    let element_rows: Vec<Value> = elements
        .iter()
        .enumerate()
        .filter(|(_, element)| {
            !element.exiting
                && element.rect[2] > 0.0
                && element.rect[3] > 0.0
                && element.test_id.as_deref() != Some("secure-field")
        })
        // A full activity feed has 40 rows. Keep its newest entries and the controls below it inspectable.
        .take(1024)
        .map(|(index, element)| {
            json!({
                "index": index,
                "parent": element.parent,
                "key": element.key,
                "path": element.path,
                "role": element.role,
                "testId": element.test_id,
                "label": element.label,
                "description": element.description,
                "accessibleName": element.accessible_name,
                "name": element
                    .accessible_name
                    .clone()
                    .or_else(|| element.label.clone())
                    .or_else(|| element.text.clone()),
                "text": element.text,
                "rect": element.rect,
                "target": element.target,
                "visible": element.visible,
                "textSize": element.text_size,
                "inset": element.inset,
                "wrap": element.wrap,
                "truncate": element.truncate,
                "textCut": element.text_cut,
                "focused": element.focused,
                "focusable": element.focusable,
                "disabled": element.disabled,
                "selected": element.item_selected,
                "expanded": element.expanded,
                "busy": element.busy,
            })
        })
        .collect();
    let overflow_warnings: Vec<Value> = rt
        .overflow_warnings()
        .into_iter()
        .map(|warning| {
            let mut ancestor_keys = Vec::new();
            let mut cursor = elements
                .iter()
                .position(|element| element.path == warning.path);
            let mut seen = Vec::new();
            while let Some(index) = cursor {
                if index >= elements.len() || seen.contains(&index) {
                    break;
                }
                seen.push(index);
                if let Some(key) = elements[index].key.as_deref().filter(|key| !key.is_empty()) {
                    ancestor_keys.push(key.to_string());
                }
                cursor = elements[index].parent;
            }
            ancestor_keys.reverse();
            json!({
                "path": warning.path,
                "ancestorKeys": ancestor_keys,
                "kind": format!("{:?}", warning.kind),
                "overflowPt": warning.overflow_pt,
            })
        })
        .collect();
    let issues: Vec<Value> = rt
        .a11y_audit()
        .into_iter()
        .map(|issue| {
            json!({
                "key": issue.key,
                "role": issue.role,
                "rule": issue.rule.as_str(),
                "detail": issue.detail,
            })
        })
        .collect();
    let ui = &rt.state;
    let candidate_rows: Vec<Value> = ui
        .snapshot
        .candidates
        .iter()
        .map(|candidate| {
            let preview_states: Vec<Value> = candidate
                .preview_states
                .iter()
                .map(|state| {
                    json!({
                        "label": state.label,
                        "source": state.source,
                        "hasScreenshot": state.has_screenshot,
                        "screenshotPath": state.screenshot_path,
                        "visiblePixels": state.visible_pixels,
                        "console": state.console,
                        "errors": state.errors,
                    })
                })
                .collect();
            json!({
                "id": candidate.id,
                "goofId": candidate.goof_id,
                "kind": candidate.kind,
                "status": candidate.status,
                "ready": candidate.ready,
                "previewStatus": candidate.preview_status,
                "previewOk": candidate.preview_ok,
                "testDiff": candidate.test_diff,
                "viewChanged": candidate.view_changed,
                "requiresReset": candidate.requires_reset,
                "errors": candidate.errors,
                "previewStates": preview_states,
            })
        })
        .collect();
    let creation_rows: Vec<Value> = ui
        .snapshot
        .creation
        .iter()
        .map(|job| {
            let items: Vec<Value> = job
                .items
                .iter()
                .map(|item| {
                    json!({
                        "id": item.id,
                        "text": item.text,
                        "outward": item.outward,
                        "status": item.status,
                    })
                })
                .collect();
            json!({
                "id": job.id,
                "draftId": job.draft_id,
                "goofId": job.goof_id,
                "name": job.name,
                "mode": job.mode,
                "stage": job.stage,
                "revision": job.revision,
                "viewerOverlay": job.viewer_overlay,
                "description": job.description,
                "outcome": job.outcome(),
                "items": items,
                "result": job.result,
                "error": job.error,
                "errorTag": job.error_tag,
            })
        })
        .collect();
    let (palette_selected, palette_label, palette_results) = super::palette::selection(ui);
    let mut pending: Vec<String> = ui
        .pending
        .keys()
        .filter(|key| ui.is_pending(key))
        .cloned()
        .collect();
    pending.sort();
    let texts: Vec<String> = elements
        .iter()
        .filter(|element| !element.exiting && element.test_id.as_deref() != Some("secure-field"))
        .filter_map(|element| element.text.clone().or_else(|| element.label.clone()))
        .filter(|text| !text.trim().is_empty())
        .take(300)
        .collect();
    json!({
        "screen": ui.screen.label(),
        "palette": ui.palette,
        "panelShortcuts": super::panel_actions::snapshot_shortcuts(ui),
        "paletteQuery": ui.palette_query.text,
        "paletteSelected": palette_selected,
        "paletteLabel": palette_label,
        "paletteResults": palette_results,
        "focusedKey": focused_key,
        "settingsPage": ui.settings_page.label(),
        "ttsCatalogOpen": ui.tts_catalog_open,
        "ttsSort": ui.tts_sort.label(),
        "tts": {
            "mode": ui.snapshot.integrations.tts.mode,
            "vendor": ui.snapshot.integrations.tts.vendor,
            "keySet": ui.snapshot.integrations.tts.key_set,
            "activeModel": ui.snapshot.integrations.tts_local.active_model,
            "activeName": ui.snapshot.integrations.tts_local.active_name,
            "engineReady": ui.snapshot.integrations.tts_local.engine_ready,
            "catalog": ui.sorted_tts_catalog().iter().map(|model| json!({
                "id": model.id,
                "name": model.name,
                "engine": model.engine,
                "license": model.license,
                "sizeMb": model.size_mb,
                "ramMb": model.ram_mb,
                "rtf": model.rtf,
                "inApp": model.in_app,
                "installed": model.installed,
                "active": model.active,
                "downloading": model.downloading,
                "downloadPhase": model.download_phase,
                "downloadPercent": model.download_percent,
                "downloadedBytes": model.download_downloaded_bytes,
                "downloadTotalBytes": model.download_total_bytes,
                "downloadUrl": model.download_url,
            })).collect::<Vec<_>>(),
        },
        "focus": {
            "goofId": ui.focus.goof_id,
            "instanceId": ui.focus.instance_id,
            "creationId": ui.focus.creation_id,
        },
        "quitted": rt.quitted(),
        "shell": shell,
        "copiedDeviceCode": copied_device_code,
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
            "version": goof.version,
            "origin": goof.origin,
            "readOnly": goof.read_only,
            "visual": goof.visual,
        })).collect::<Vec<_>>(),
        "instances": ui.snapshot.instances.iter().map(|instance| json!({
            "id": instance.id,
            "goofId": instance.goof_id,
            "status": instance.status,
            "state": instance.state,
            "streamStopArmed": instance.stream_stop_armed,
            "canArmStreamStop": instance.can_arm_stream_stop,
            "placement": {
                "instanceId": instance.placement.instance_id,
                "scenes": instance.placement.scenes,
                "scene": instance.placement.scene,
                "sources": instance.placement.sources,
                "preview": instance.placement.preview,
                "status": instance.placement.status,
                "following": instance.placement.following(),
            },
        })).collect::<Vec<_>>(),
        "curated": ui.snapshot.curated.iter().map(|row| row.id.clone()).collect::<Vec<_>>(),
        "candidates": ui.snapshot.candidates.len(),
        "candidateRows": candidate_rows,
        "extensions": ui.snapshot.extensions.len(),
        "alertsOpen": ui.alerts_open,
        "alerts": ui.snapshot.alerts.iter().map(|alert| json!({
            "kind": alert.kind.wire(),
            "id": alert.id,
            "title": alert.title,
            "description": alert.description,
            "actions": alert.actions.iter().map(|action| action.label()).collect::<Vec<_>>(),
            "links": alert.links.iter().map(|link| link.label()).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "creation": creation_rows,
        "account": {
            "connected": ui.snapshot.integrations.server.connected,
            "email": ui.snapshot.integrations.server.email,
        },
        "rehearsal": ui.snapshot.rehearsal,
        "inlinePreview": preview,
        "previewHelpers": super::preview::helper_pids(),
        "workspace":format!("{:?}",ui.workspace),
        "obsConnected": ui.snapshot.integrations.obs.online,
        "twitchConnected": ui.snapshot.integrations.twitch.connected,
        "twitchScopes": ui.snapshot.integrations.twitch.scopes,
        "updateReady": matches!(ui.snapshot.update, crate::updater::Status::Ready(_)),
        "texts": texts,
        "elements": element_rows,
        "overflowWarnings": overflow_warnings,
        "controls": elements.iter().filter(|element| !element.exiting && element.focusable).map(|element| json!({
            "role": element.role,
            "name": element.accessible_name.clone().or_else(|| element.label.clone()).or_else(|| element.text.clone()),
            "rect": element.rect,
            "visible": element.visible,
            "focused": element.focused,
        })).collect::<Vec<_>>(),
        "focused": focused,
        "a11y": {
            "interactive": interactive_count,
            "unnamedInteractive": unnamed,
            "issues": issues,
        },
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
    // Panel text lives in the focused Rune editor, not in the host fields addressed by ui.setInput.
    if let Some(text) = key.strip_prefix("text:") {
        return Ok(KeyEvent {
            key: Key::Text(text.into()),
            mods: Default::default(),
        });
    }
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
        "tab" => Ok(KeyEvent {
            key: Key::Tab,
            mods: Default::default(),
        }),
        "shift+tab" => Ok(KeyEvent {
            key: Key::Tab,
            mods: rune::Mods::SHIFT,
        }),
        _ => {
            if let Some(chord) = normalized
                .strip_prefix("cmd+")
                .or_else(|| normalized.strip_prefix("mod+"))
            {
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

fn resize_viewport(
    rt: &mut Runtime<Ui>,
    width: f32,
    height: f32,
    chrome: ChromeInsets,
) -> Result<Value, String> {
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return Err("width and height must be positive numbers".to_string());
    }
    if chrome.leading < 0. || chrome.trailing < 0. || chrome.leading + chrome.trailing >= width {
        return Err("chrome insets must leave room for the titlebar".to_string());
    }
    rt.set_viewport((width, height), 1.0);
    rt.set_chrome_insets(chrome);
    rt.frame(1.0 / 60.0);
    rt.settle_all();
    rt.frame(1.0 / 60.0);
    Ok(snapshot(rt, 20))
}

fn element_name_matches(element: &rune::ElementInfo, name: &str) -> bool {
    element.text.as_deref() == Some(name)
        || element.label.as_deref() == Some(name)
        || element.accessible_name.as_deref() == Some(name)
        || element
            .text
            .as_deref()
            .is_some_and(|text| text.contains(name))
        || element
            .label
            .as_deref()
            .is_some_and(|label| label.contains(name))
        || element
            .accessible_name
            .as_deref()
            .is_some_and(|value| value.contains(name))
}

fn selector_index(elements: &[rune::ElementInfo], target: &str) -> Option<usize> {
    let visible = |element: &rune::ElementInfo| {
        !element.disabled && !element.exiting && element.rect[2] > 0.0 && element.rect[3] > 0.0
    };
    if let Some(rest) = target.strip_prefix("testid:") {
        return elements
            .iter()
            .position(|element| visible(element) && element.test_id.as_deref() == Some(rest));
    }
    if let Some(rest) = target.strip_prefix("key:") {
        return elements
            .iter()
            .position(|element| visible(element) && element.key.as_deref() == Some(rest));
    }
    if let Some(rest) = target.strip_prefix("path:") {
        return elements
            .iter()
            .position(|element| visible(element) && element.path == rest);
    }
    if let Some(rest) = target.strip_prefix("role:") {
        let (role, name) = rest.split_once(':').unwrap_or((rest, ""));
        return elements.iter().position(|element| {
            visible(element)
                && element.role == role
                && (name.is_empty() || element_name_matches(element, name))
        });
    }
    elements
        .iter()
        .position(|element| visible(element) && element.text.as_deref() == Some(target))
        .or_else(|| {
            elements.iter().position(|element| {
                visible(element)
                    && (element.label.as_deref() == Some(target)
                        || element.accessible_name.as_deref() == Some(target))
            })
        })
        .or_else(|| {
            elements
                .iter()
                .position(|element| visible(element) && element_name_matches(element, target))
        })
}

fn copy_text(rt: &mut Runtime<Ui>, target: &str) -> Result<Value, String> {
    let elements = rt.elements();
    let index = selector_index(&elements, target).ok_or("text not visible")?;
    let element = &elements[index];
    let expected = element.text.as_deref().ok_or("not a text element")?;
    let [x, y, w, h] = element.rect;
    let y = y + h / 2.;
    let _ = rt.take_copy_request();
    rt.pointer_move(x + 1., y);
    rt.pointer_down(x + 1., y);
    rt.pointer_move(x + w - 1., y);
    rt.pointer_up(x + w - 1., y);
    rt.frame(1. / 60.);
    press_key(rt, "cmd+c")?;
    Ok(json!(rt.take_copy_request().as_deref() == Some(expected)))
}

fn click_target(rt: &mut Runtime<Ui>, target: &str) -> Result<(), String> {
    let elements = rt.elements();
    let index = selector_index(&elements, target)
        .ok_or_else(|| format!("no visible Rune element matches {target}"))?;
    let target_path = elements[index].path.clone();
    scroll_into_view(rt, &target_path);
    let elements = rt.elements();
    let index = elements
        .iter()
        .position(|element| element.path == target_path)
        .ok_or_else(|| format!("the target {target} scrolled away"))?;
    let mut click_index = index;
    let mut parent = elements[index].parent;
    while let Some(parent_index) = parent {
        let Some(candidate) = elements.get(parent_index) else {
            break;
        };
        if candidate.role == "button" || candidate.focusable {
            click_index = parent_index;
            break;
        }
        parent = candidate.parent;
    }
    let element = &elements[click_index];
    let point = interaction_point(element);
    rt.pointer_move(point.0, point.1);
    rt.frame(1.0 / 60.0);
    rt.pointer_down(point.0, point.1);
    rt.frame(1.0 / 60.0);
    rt.pointer_up(point.0, point.1);
    rt.frame(1.0 / 60.0);
    Ok(())
}

fn visible_point(element: &rune::ElementInfo) -> Option<(f32, f32)> {
    let visible = element.visible;
    if visible[2] < 2.0 || visible[3] < 2.0 {
        return None;
    }
    Some((visible[0] + visible[2] / 2.0, visible[1] + visible[3] / 2.0))
}

fn interaction_point(element: &rune::ElementInfo) -> (f32, f32) {
    let visible = element.visible;
    let (x, y, width, height) = if visible[2] >= 2.0 && visible[3] >= 2.0 {
        (visible[0], visible[1], visible[2], visible[3])
    } else {
        (
            element.rect[0],
            element.rect[1],
            element.rect[2],
            element.rect[3],
        )
    };
    (x + width / 2.0, y + 3.0_f32.min(height / 2.0))
}

fn scroll_into_view(rt: &mut Runtime<Ui>, target_path: &str) {
    for _ in 0..10 {
        let (viewport_w, viewport_h) = rt.window_viewport();
        let elements = rt.elements();
        let Some(index) = elements
            .iter()
            .position(|element| element.path == target_path)
        else {
            return;
        };
        let target = &elements[index];
        if visible_point(target)
            .is_some_and(|(x, y)| x >= 0.0 && y >= 0.0 && x <= viewport_w && y <= viewport_h)
        {
            return;
        }
        let mut parent = target.parent;
        let mut scroller = None;
        while let Some(parent_index) = parent {
            let Some(candidate) = elements.get(parent_index) else {
                break;
            };
            if candidate.scroll_axes[1] && candidate.visible[3] > 20.0 {
                scroller = Some(candidate);
                break;
            }
            parent = candidate.parent;
        }
        let Some(scroller) = scroller else {
            return;
        };
        let center_x =
            (scroller.visible[0] + scroller.visible[2] / 2.0).clamp(1.0, viewport_w - 1.0);
        let center_y =
            (scroller.visible[1] + scroller.visible[3] / 2.0).clamp(1.0, viewport_h - 1.0);
        let target_y = target.rect[1] + target.rect[3] / 2.0;
        let delta = (center_y - target_y).clamp(-400.0, 400.0);
        if delta.abs() < 1.0 {
            return;
        }
        rt.wheel(center_x, center_y, delta);
        rt.frame(1.0 / 60.0);
        rt.settle_all();
        rt.frame(1.0 / 60.0);
    }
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
        registry.register("ui.copyText", move |params| {
            let target = params
                .as_ref()
                .and_then(|v| v.get("target"))
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::new("invalid_request", "target is required"))?;
            let guard = handle.lock().expect("headless ui lock");
            let ui = guard
                .as_ref()
                .ok_or_else(|| RpcError::new("not_configured", "start the headless UI first"))?;
            ui.request(|reply| Request::CopyText {
                target: target.to_owned(),
                reply,
            })
            .map_err(|error| RpcError::new("ui_error", error))
        });
    }
    {
        let handle = handle.clone();
        registry.register("ui.fieldInk", move |params| {
            let key = params
                .as_ref()
                .and_then(|v| v.get("key"))
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::new("invalid_request", "key is required"))?;
            let guard = handle.lock().expect("headless ui lock");
            let ui = guard
                .as_ref()
                .ok_or_else(|| RpcError::new("not_configured", "start the headless UI first"))?;
            ui.request(|reply| Request::FieldInk {
                key: key.to_owned(),
                reply,
            })
            .map_err(|error| RpcError::new("ui_error", error))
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
        registry.register("ui.dragTitlebar", move |_| {
            let guard = handle.lock().expect("headless ui lock");
            let ui = guard
                .as_ref()
                .ok_or_else(|| RpcError::new("not_configured", "start the headless UI first"))?;
            ui.request(|reply| Request::DragTitlebar { reply })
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
            let inset =
                |key: &str| params.get(key).and_then(Value::as_f64).unwrap_or_default() as f32;
            let chrome = ChromeInsets::new(
                inset("chromeLeading"),
                inset("chromeTrailing"),
                super::app::titlebar_height(),
            );
            ui.resize(width, height, chrome)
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
