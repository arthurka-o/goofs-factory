//! The local overlay server.

use std::collections::{BTreeMap, HashMap};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use anyhow::{Context, Result};
use axum::Json;
use axum::Router;
use axum::body::Body;
use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade, close_code};
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use goofs_protocol::{
    HealthResponse, OverlayPageConfig, OverlayServerMessage, SceneBatch, SceneBatchOp,
};
use hmac::{Hmac, KeyInit, Mac};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::sync::broadcast;

use crate::contract::{constant_time_eq, fingerprint_bytes};
use crate::core::{AppCore, PairingRegistry};
use crate::instances::{BootInfo, InstanceManager};

mod replay;

/// How many events an instance channel keeps before slow subscribers lose messages.
const EVENT_BUFFER: usize = 256;

/// The lifetime of a page, asset or socket ticket.
const TICKET_TTL_MINUTES: i64 = 5;

fn ticket_minute(_scope: &str) -> i64 {
    let now = crate::storage::now_ms() / 60_000;
    #[cfg(feature = "test-tooling")]
    if _scope.starts_with("assets:")
        && let Some(path) = std::env::var_os("GOOFS_TEST_OVERLAY_CLOCK")
        && let Ok(value) = std::fs::read_to_string(path)
        && let Ok(minutes) = value.trim().parse::<u16>()
    {
        return now + i64::from(minutes);
    }
    now
}

type HmacSha256 = Hmac<Sha256>;

/// Signs short-lived tickets for the local server.
#[derive(Clone)]
pub struct TicketSigner {
    secret: Arc<Vec<u8>>,
}

impl std::fmt::Debug for TicketSigner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TicketSigner").finish()
    }
}

impl TicketSigner {
    /// Creates a signer over a secret.
    pub fn new(secret: Vec<u8>) -> Self {
        Self {
            secret: Arc::new(secret),
        }
    }

    /// Issues a ticket for one scope. The ticket is short enough for the generated
    /// contracts: the scope is bound by its hash.
    pub fn issue(&self, scope: &str) -> String {
        let expires_at = ticket_minute(scope) + TICKET_TTL_MINUTES;
        let nonce: [u8; 4] = rand::random();
        let mut payload = Vec::with_capacity(16);
        payload.extend_from_slice(&scope_hash(scope));
        payload.extend_from_slice(&expires_at.to_be_bytes());
        payload.extend_from_slice(&nonce);
        let signature = self.sign(&payload);
        payload.extend_from_slice(&signature);
        URL_SAFE_NO_PAD.encode(payload)
    }

    /// Verifies a ticket for one scope.
    pub fn verify(&self, ticket: &str, scope: &str) -> bool {
        let Ok(bytes) = URL_SAFE_NO_PAD.decode(ticket) else {
            return false;
        };
        if bytes.len() != 32 {
            return false;
        }
        let (payload, signature) = bytes.split_at(16);
        if payload[0..4] != scope_hash(scope) {
            return false;
        }
        let Ok(expires_at) = <[u8; 8]>::try_from(&payload[4..12]) else {
            return false;
        };
        if ticket_minute(scope) > i64::from_be_bytes(expires_at) {
            return false;
        }
        constant_time_eq(&self.sign(payload), signature)
    }

    fn sign(&self, payload: &[u8]) -> [u8; 16] {
        let mut mac =
            HmacSha256::new_from_slice(&self.secret).expect("hmac accepts any key length");
        mac.update(payload);
        let full = mac.finalize().into_bytes();
        let mut signature = [0u8; 16];
        signature.copy_from_slice(&full[..16]);
        signature
    }
}

fn scope_hash(scope: &str) -> [u8; 4] {
    let digest = Sha256::digest(scope.as_bytes());
    let mut hash = [0u8; 4];
    hash.copy_from_slice(&digest[..4]);
    hash
}

/// One scene batch ready for the wire: the raw GFSB frame and its routing header.
#[derive(Clone, Debug)]
pub struct OverlayBatch {
    pub scene_id: String,
    pub generation: u64,
    pub seq: u64,
    pub bytes: Vec<u8>,
}

/// One event on the host-owned instance bus.
#[derive(Clone, Debug)]
pub enum OverlayEvent {
    Json(Value),
    Batch(OverlayBatch),
}

/// The latest scene spec and frame of one scene, kept so a reconnect can replay it.
#[derive(Clone, Debug, Default)]
struct SceneArchiveEntry {
    spec: Option<Value>,
    frame: Option<OverlayEvent>,
    sprites: Option<replay::Sprites>,
    seq: u64,
}

fn is_scene_clear(message: &Value) -> bool {
    message.get("type").and_then(Value::as_str) == Some("scene.command")
        && message.pointer("/command/_tag").and_then(Value::as_str) == Some("scene.clear")
}

/// The host-owned event bus: one channel per instance.
#[derive(Clone, Default)]
pub struct OverlayBus {
    preview: Arc<Mutex<Option<PrivatePreview>>>,
    channels: Arc<Mutex<HashMap<String, broadcast::Sender<OverlayEvent>>>>,
    scenes: Arc<Mutex<HashMap<String, BTreeMap<String, SceneArchiveEntry>>>>,
}

pub(crate) struct PrivatePreview {
    pub key: String,
    pub boot: BootInfo,
    pub rev: u64,
    pub assets: HashMap<String, (String, Vec<u8>)>,
}

impl OverlayBus {
    pub(crate) fn preview<T>(
        &self,
        id: &str,
        read: impl FnOnce(&PrivatePreview) -> T,
    ) -> Option<T> {
        self.preview
            .lock()
            .ok()?
            .as_ref()
            .filter(|p| p.boot.instance_id == id)
            .map(read)
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn set_preview(&self, preview: PrivatePreview) {
        let mut slot = self.preview.lock().expect("preview lock");
        if let Some(old) = slot.replace(preview) {
            self.retire_preview_channel(&old.boot.instance_id);
        }
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn end_preview(&self, id: &str) {
        let mut slot = self.preview.lock().expect("preview lock");
        if slot.take_if(|p| p.boot.instance_id == id).is_some() {
            self.retire_preview_channel(id);
        }
    }

    #[cfg(feature = "rune-ui")]
    fn retire_preview_channel(&self, id: &str) {
        self.clear_scenes(id);
        self.channels.lock().expect("overlay channels").remove(id);
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn reset_preview_scenes(&self, id: &str, state: &Value, controls: &Value) {
        let mut slot = self.preview.lock().expect("preview lock");
        if let Some(p) = slot.as_mut().filter(|p| p.boot.instance_id == id) {
            if p.boot.scene_spec.take().is_some() {
                // Flush the new scoreboard before reconnecting to replay reused scene sequences.
                p.update(state.clone(), controls.clone());
                self.publish_value(id, p.snapshot());
                self.retire_preview_channel(id);
            } else {
                self.clear_scenes(id);
            }
        }
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn preview_scene(&self, id: &str, message: Value) {
        let mut slot = self.preview.lock().expect("preview lock");
        if let Some(p) = slot.as_mut().filter(|p| p.boot.instance_id == id) {
            if message["type"] == "scene.spec" {
                p.boot.scene_spec = message.get("spec").cloned();
            }
            self.publish_value(id, message);
        }
    }

    #[cfg(feature = "rune-ui")]
    pub(crate) fn update_preview(&self, id: &str, state: Value, controls: Value) {
        let mut slot = self.preview.lock().expect("preview lock");
        if let Some(p) = slot.as_mut().filter(|p| p.boot.instance_id == id) {
            p.update(state, controls);
            self.publish_value(id, p.snapshot());
        }
    }
}

impl PrivatePreview {
    #[cfg(feature = "rune-ui")]
    fn update(&mut self, state: Value, controls: Value) {
        self.rev += 1;
        self.boot.initial_state = state;
        self.boot.controls = controls;
    }

    pub(crate) fn snapshot(&self) -> Value {
        json!({"type":"state", "rev":self.rev, "state": self.boot.initial_state, "controls":self.boot.controls, "theme":self.boot.theme})
    }
}

struct OverlayCredential {
    key: String,
    private: bool,
}

impl OverlayCredential {
    fn subscribe(
        &self,
        bus: &OverlayBus,
        instance: &str,
    ) -> Option<broadcast::Receiver<OverlayEvent>> {
        if !self.private {
            return Some(bus.subscribe(instance));
        }
        // End and reset retire channels under the preview lock. Register under that same lock.
        bus.preview(instance, |p| {
            (p.key == self.key).then(|| bus.subscribe(instance))
        })?
    }
}

impl std::fmt::Debug for OverlayBus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OverlayBus").finish()
    }
}

impl OverlayBus {
    #[cfg(feature = "rune-ui")]
    pub(crate) fn has_listener(&self, instance: &str) -> bool {
        self.channels
            .lock()
            .expect("overlay bus mutex poisoned")
            .get(instance)
            .is_some_and(|sender| sender.receiver_count() > 0)
    }

    /// Subscribes to the events of one instance.
    pub fn subscribe(&self, instance: &str) -> broadcast::Receiver<OverlayEvent> {
        let mut channels = self.channels.lock().expect("overlay bus mutex poisoned");
        let sender = channels
            .entry(instance.to_string())
            .or_insert_with(|| broadcast::channel(EVENT_BUFFER).0);
        sender.subscribe()
    }

    /// Publishes a generated protocol message to the subscribers of one instance.
    pub fn publish(&self, instance: &str, message: OverlayServerMessage) {
        if let Ok(value) = serde_json::to_value(&message) {
            self.publish_value(instance, value);
        }
    }

    /// Publishes a host event frame to the subscribers of one instance.
    pub fn publish_value(&self, instance: &str, message: Value) {
        if message.get("type").and_then(Value::as_str) == Some("scene.batch")
            && let Some(batch) = batch_from_message(&message)
        {
            if self.archive_batch(instance, &batch) {
                self.send(instance, OverlayEvent::Batch(batch));
            }
            return;
        }
        self.archive_scene(instance, &message);
        self.send(instance, OverlayEvent::Json(message));
    }

    fn send(&self, instance: &str, message: OverlayEvent) {
        let channels = self.channels.lock().expect("overlay bus mutex poisoned");
        if let Some(sender) = channels.get(instance) {
            let _ = sender.send(message);
        }
    }

    fn archive_scene(&self, instance: &str, message: &Value) {
        let clear = is_scene_clear(message);
        if !clear && message.get("type").and_then(Value::as_str) != Some("scene.spec") {
            return;
        }
        let Some(scene_id) = message.get("sceneId").and_then(Value::as_str) else {
            return;
        };
        if scene_id.is_empty() {
            return;
        }
        let mut scenes = self.scenes.lock().expect("overlay scene mutex poisoned");
        let entry = scenes
            .entry(instance.to_string())
            .or_default()
            .entry(scene_id.to_string())
            .or_default();
        if clear {
            entry.frame = Some(OverlayEvent::Json(message.clone()));
            entry.sprites = None;
            return;
        }
        let previous = entry
            .spec
            .as_ref()
            .and_then(|spec| spec.get("generation"))
            .and_then(Value::as_u64);
        let next = message.get("generation").and_then(Value::as_u64);
        if previous.is_some() && previous != next {
            entry.frame = None;
            entry.sprites = None;
            entry.seq = 0;
        }
        entry.spec = Some(message.clone());
    }

    fn archive_batch(&self, instance: &str, batch: &OverlayBatch) -> bool {
        if batch.scene_id.is_empty() {
            return false;
        }
        let mut scenes = self.scenes.lock().expect("overlay scene mutex poisoned");
        let Some(entry) = scenes
            .get_mut(instance)
            .and_then(|map| map.get_mut(&batch.scene_id))
        else {
            return false;
        };
        let spec_generation = entry
            .spec
            .as_ref()
            .and_then(|spec| spec.get("generation"))
            .and_then(Value::as_u64);
        // A reloaded client has the clear, but not the sequence of the batch it replaced.
        if spec_generation != Some(batch.generation) || batch.seq < entry.seq {
            return false;
        }
        if !entry.fold_batch(batch) {
            return false;
        }
        entry.seq = batch.seq;
        entry.frame = Some(OverlayEvent::Batch(batch.clone()));
        true
    }

    /// Replays each scene's spec before its most recent batch or clear.
    pub fn scene_replay(&self, instance: &str, scene_id: Option<&str>) -> Vec<OverlayEvent> {
        let scenes = self.scenes.lock().expect("overlay scene mutex poisoned");
        let Some(entries) = scenes.get(instance) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for (id, entry) in entries {
            if scene_id.is_some_and(|target| target != id) {
                continue;
            }
            if let Some(spec) = &entry.spec {
                out.push(OverlayEvent::Json(spec.clone()));
            }
            if let (Some(sprites), Some(OverlayEvent::Batch(last))) = (&entry.sprites, &entry.frame)
            {
                sprites.replay(last, &mut out);
            } else if let Some(frame) = &entry.frame {
                out.push(frame.clone());
            }
        }
        out
    }

    /// Drops the stored scene state of one instance.
    pub fn clear_scenes(&self, instance: &str) {
        let mut scenes = self.scenes.lock().expect("overlay scene mutex poisoned");
        scenes.remove(instance);
    }

    /// The instances that currently have a channel.
    pub fn instances(&self) -> Vec<String> {
        let channels = self.channels.lock().expect("overlay bus mutex poisoned");
        let mut names: Vec<String> = channels.keys().cloned().collect();
        names.sort();
        names
    }
}

fn batch_from_message(message: &Value) -> Option<OverlayBatch> {
    let scene_id = message.get("sceneId")?.as_str()?.to_string();
    let generation = message
        .get("generation")
        .and_then(Value::as_u64)
        .unwrap_or(1);
    let seq = message.get("seq").and_then(Value::as_u64).unwrap_or(1);
    let encoded = message.get("bytes")?.as_str()?;
    let bytes = STANDARD.decode(encoded).ok()?;
    if bytes.len() > crate::runner::scene::MAX_BATCH_BYTES {
        return None;
    }
    Some(OverlayBatch {
        scene_id,
        generation,
        seq,
        bytes,
    })
}

/// One asset the overlay shell may load.
#[derive(Clone, Debug)]
pub struct AssetEntry {
    pub file: PathBuf,
    pub content_type: String,
}

/// The manifest-listed assets of the overlay runtime.
#[derive(Clone, Debug, Default)]
pub struct AssetCatalog {
    entries: BTreeMap<String, AssetEntry>,
    shell: Option<String>,
    pixi: Option<String>,
}

impl AssetCatalog {
    /// Reads the asset manifest of the overlay runtime.
    pub fn load(dist_dir: &Path) -> Self {
        let mut catalog = AssetCatalog::default();
        let manifest = dist_dir.join("assets.json");
        let Ok(raw) = std::fs::read(&manifest) else {
            return catalog;
        };
        let Ok(value) = serde_json::from_slice::<Value>(&raw) else {
            return catalog;
        };
        // The runtime manifest lists files with path, sha256 and id, plus shell and pixi entries.
        if let Some(files) = value.get("files").and_then(Value::as_array) {
            for item in files {
                let Some(path) = item.get("path").and_then(Value::as_str) else {
                    continue;
                };
                let Some(hash) = item
                    .get("id")
                    .or_else(|| item.get("sha256"))
                    .and_then(Value::as_str)
                else {
                    continue;
                };
                if let Some(entry) = manifest_entry(dist_dir, path, hash) {
                    if path.ends_with("shell.js") {
                        catalog.shell = Some(hash.to_string());
                    } else if path.ends_with("pixi.backend.js") {
                        catalog.pixi = Some(hash.to_string());
                    }
                    catalog.entries.insert(hash.to_string(), entry);
                }
            }
        }
        for section in ["shell", "pixi"] {
            if let Some(object) = value.get(section).and_then(Value::as_object) {
                let path = object.get("path").and_then(Value::as_str);
                let hash = object
                    .get("id")
                    .or_else(|| object.get("sha256"))
                    .and_then(Value::as_str);
                if let (Some(path), Some(hash)) = (path, hash)
                    && let Some(entry) = manifest_entry(dist_dir, path, hash)
                {
                    if section == "shell" {
                        catalog.shell = Some(hash.to_string());
                    } else if section == "pixi" {
                        catalog.pixi = Some(hash.to_string());
                    }
                    catalog.entries.insert(hash.to_string(), entry);
                }
            }
        }
        if catalog.entries.is_empty() {
            match value {
                Value::Object(map) => {
                    for (hash, entry) in map {
                        if !is_safe_hash(&hash) {
                            continue;
                        }
                        let Some((file, content_type)) = asset_fields(&entry) else {
                            continue;
                        };
                        let Some(path) = safe_relative(&file) else {
                            continue;
                        };
                        if file.ends_with("shell.js") {
                            catalog.shell = Some(hash.clone());
                        } else if file.ends_with("pixi.backend.js") {
                            catalog.pixi = Some(hash.clone());
                        }
                        catalog.entries.insert(
                            hash,
                            AssetEntry {
                                file: dist_dir.join(path),
                                content_type,
                            },
                        );
                    }
                }
                Value::Array(items) => {
                    for item in items {
                        let Some(hash) = item.get("hash").and_then(Value::as_str) else {
                            continue;
                        };
                        if !is_safe_hash(hash) {
                            continue;
                        }
                        let Some((file, content_type)) = asset_fields(&item) else {
                            continue;
                        };
                        let Some(path) = safe_relative(&file) else {
                            continue;
                        };
                        if file.ends_with("shell.js") {
                            catalog.shell = Some(hash.to_string());
                        } else if file.ends_with("pixi.backend.js") {
                            catalog.pixi = Some(hash.to_string());
                        }
                        catalog.entries.insert(
                            hash.to_string(),
                            AssetEntry {
                                file: dist_dir.join(path),
                                content_type,
                            },
                        );
                    }
                }
                _ => {}
            }
        }
        catalog
    }

    /// Adds one manifest-listed file under a safe content hash.
    pub fn insert_file(&mut self, hash: &str, file: PathBuf, content_type: &str) -> bool {
        if !is_safe_hash(hash) {
            return false;
        }
        self.entries.insert(
            hash.to_string(),
            AssetEntry {
                file,
                content_type: content_type.to_string(),
            },
        );
        true
    }

    /// Whether the catalog holds any asset.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// The hash of the trusted shell script.
    pub fn shell(&self) -> Option<&str> {
        self.shell.as_deref()
    }

    /// The hash of the PixiJS WebGL2 backend module.
    pub fn pixi(&self) -> Option<&str> {
        self.pixi.as_deref()
    }

    /// One asset by hash.
    pub fn get(&self, hash: &str) -> Option<&AssetEntry> {
        self.entries.get(hash)
    }
}

fn manifest_entry(dist_dir: &Path, path: &str, hash: &str) -> Option<AssetEntry> {
    if !is_safe_hash(hash) {
        return None;
    }
    let relative = safe_relative(path)?;
    Some(AssetEntry {
        file: dist_dir.join(relative),
        content_type: content_type_for(path),
    })
}

fn safe_relative(path: &str) -> Option<PathBuf> {
    if path.is_empty() || path.starts_with('/') || path.starts_with('\\') {
        return None;
    }
    let mut out = PathBuf::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains('\\') {
            return None;
        }
        out.push(part);
    }
    Some(out)
}

fn asset_fields(entry: &Value) -> Option<(String, String)> {
    match entry {
        Value::String(file) => Some((file.clone(), content_type_for(file))),
        Value::Object(map) => {
            let file = map
                .get("file")
                .or_else(|| map.get("path"))
                .and_then(Value::as_str)?
                .to_string();
            let content_type = map
                .get("contentType")
                .or_else(|| map.get("content_type"))
                .or_else(|| map.get("type"))
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| content_type_for(&file));
            Some((file, content_type))
        }
        _ => None,
    }
}

/// The content type served for a file name.
pub fn content_type_for(file: &str) -> String {
    let extension = file
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    match extension.as_str() {
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "wasm" => "application/wasm",
        "html" => "text/html; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
    .to_string()
}

/// The state shared by the overlay handlers.
#[derive(Clone, Debug)]
pub struct OverlayState {
    pub core: AppCore,
    pub bus: OverlayBus,
    pub tickets: TicketSigner,
    pub assets: Arc<RwLock<AssetCatalog>>,
    pub instances: InstanceManager,
    pub pairing: Arc<Mutex<PairingRegistry>>,
}

/// The bound overlay server.
#[derive(Debug)]
pub struct OverlayServer {
    state: OverlayState,
    listener: TcpListener,
    port: u16,
}

impl OverlayServer {
    /// Binds the loopback interface, falling back to a free port when the preferred one is taken.
    pub async fn bind(state: OverlayState, preferred_port: u16) -> Result<Self> {
        let (listener, port, re_pair) = bind_listener(preferred_port).await?;
        state.core.set_bound_port(port, re_pair)?;
        Ok(Self {
            state,
            listener,
            port,
        })
    }

    /// The port the server listens on.
    pub fn port(&self) -> u16 {
        self.port
    }

    /// The base URL of the server.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// The state of the server.
    pub fn state(&self) -> &OverlayState {
        &self.state
    }

    /// The router of the server.
    pub fn router(&self) -> Router {
        build_router(self.state.clone())
    }

    /// Serves until the process stops.
    pub async fn serve(self) -> Result<()> {
        let router = self.router();
        axum::serve(self.listener, router)
            .await
            .context("serving the overlay server")
    }

    /// Serves in the background and returns a handle that stops the server.
    pub fn spawn(self) -> OverlayHandle {
        let router = self.router();
        let (shutdown, stop) = tokio::sync::oneshot::channel::<()>();
        let handle = tokio::spawn(async move {
            let server = axum::serve(self.listener, router).with_graceful_shutdown(async {
                let _ = stop.await;
            });
            let _ = server.await;
        });
        OverlayHandle {
            port: self.port,
            shutdown: Some(shutdown),
            handle,
        }
    }
}

/// A running overlay server.
#[derive(Debug)]
pub struct OverlayHandle {
    pub port: u16,
    shutdown: Option<tokio::sync::oneshot::Sender<()>>,
    handle: tokio::task::JoinHandle<()>,
}

impl OverlayHandle {
    /// Stops the server and waits for the task to finish.
    pub async fn stop(mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        let _ = self.handle.await;
    }
}

async fn bind_listener(preferred_port: u16) -> Result<(TcpListener, u16, bool)> {
    if preferred_port != 0 {
        match TcpListener::bind(("127.0.0.1", preferred_port)).await {
            Ok(listener) => return Ok((listener, preferred_port, false)),
            Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {}
            Err(error) => return Err(error).context("binding the overlay port"),
        }
        for candidate in preferred_port.saturating_add(1)..preferred_port.saturating_add(64) {
            if let Ok(listener) = TcpListener::bind(("127.0.0.1", candidate)).await {
                return Ok((listener, candidate, true));
            }
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .context("binding an ephemeral overlay port")?;
    let port = listener
        .local_addr()
        .map(|addr: SocketAddr| addr.port())
        .unwrap_or(0);
    Ok((listener, port, preferred_port != 0))
}

/// Builds the router of the overlay server.
pub fn build_router(state: OverlayState) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/pair", post(pair))
        .route("/obs/{instance}", get(obs_page))
        .route("/obs/{instance}/assets/{hash}", get(obs_asset))
        .route("/ws/obs/{instance}", get(obs_socket))
        .with_state(state)
}

#[derive(Debug, Deserialize)]
struct PairRequest {
    code: String,
}

async fn pair(
    State(state): State<OverlayState>,
    headers: HeaderMap,
    Json(body): Json<PairRequest>,
) -> Response {
    let port = state.core.config().port;
    if let Some(denied) = reject_request(&headers, port) {
        return denied;
    }
    let pairing = state
        .pairing
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .consume(body.code.trim());
    let Some(pairing) = pairing else {
        return forbidden("pairing code is invalid or expired");
    };
    match pairing.instance_id {
        Some(instance) => {
            let Some(capability) = state.core.known_instance_capability(&instance) else {
                return (StatusCode::NOT_FOUND, "unknown instance").into_response();
            };
            let base = format!("http://127.0.0.1:{port}");
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "install": false,
                    "instanceId": instance,
                    "key": capability,
                    "url": format!("{base}/obs/{instance}?key={capability}"),
                    "wsUrl": format!("ws://127.0.0.1:{port}/ws/obs/{instance}?key={capability}"),
                    "expiresAt": pairing.expires_at_ms,
                })),
            )
                .into_response()
        }
        None => {
            let capability = state.core.config().install_capability.clone();
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "install": true,
                    "instanceId": null,
                    "key": capability,
                    "url": format!("http://127.0.0.1:{port}/"),
                    "expiresAt": pairing.expires_at_ms,
                })),
            )
                .into_response()
        }
    }
}

async fn health() -> Response {
    let payload = HealthResponse {
        version: crate::build_info::VERSION.to_string(),
        app_release: format!("goofs-factory/{}", crate::build_info::VERSION),
        ok: true,
    };
    (StatusCode::OK, axum::Json(payload)).into_response()
}

async fn obs_page(
    State(state): State<OverlayState>,
    AxumPath(instance): AxumPath<String>,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let port = state.core.config().port;
    if let Some(denied) = reject_request(&headers, port) {
        return denied;
    }
    let credential = match check_credential(&state, &instance, &params, "obs") {
        Ok(credential) => credential,
        Err(denied) => return denied.into_response(),
    };
    let has_assets = !state
        .assets
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .is_empty();
    if !has_assets {
        return html_response(
            placeholder_html("the overlay runtime is not built"),
            "default-src 'none'; style-src 'unsafe-inline'",
        );
    }
    let Some(boot) = state
        .bus
        .preview(&instance, |p| p.boot.clone())
        .or_else(|| state.instances.overlay_boot(&instance))
    else {
        return html_response(
            placeholder_html("the instance has no compiled view"),
            "default-src 'none'; style-src 'unsafe-inline'",
        );
    };
    if boot.view_hash.is_none() {
        return html_response(
            placeholder_html("the instance has no compiled view"),
            "default-src 'none'; style-src 'unsafe-inline'",
        );
    }
    let (mut html, csp) = shell_page(&state, &instance, &credential.key, &boot);
    if let Some(mode @ ("scene" | "desktop" | "camera")) = params.get("mock").map(String::as_str)
        && state.bus.preview(&instance, |_| ()).is_some()
        && let Some(index) = html.rfind("</head>")
    {
        html.insert_str(index, &simulated_scene(mode));
    }
    html_response(html, &csp)
}

fn simulated_scene(mode: &str) -> String {
    let desktop = STANDARD.encode(include_bytes!("rune_ui/desktop.png"));
    let camera = STANDARD.encode(include_bytes!("rune_ui/webcam.png"));
    let layer = if mode == "desktop" { 10 } else { -1 };
    let crop = if mode == "camera" {
        ",#goofs-view-root,#goofs-scene-canvas"
    } else {
        ""
    };
    format!(
        r#"<style>
html{{background:#12141c;height:100%;display:grid;place-items:center}}
body{{position:relative;isolation:isolate;transform:translateZ(0);width:min(100vw,177.77778vh);aspect-ratio:16/9;background:url(data:image/png;base64,{desktop}) center/cover}}
body::after{crop}{{position:absolute;inset:62.22222% auto auto 65%;width:33.33333%;height:33.33333%;transform:translateZ(0)}}
body::after{{content:"";background:url(data:image/png;base64,{camera}) center/cover;z-index:{layer};pointer-events:none}}
</style>"#
    )
}

async fn obs_asset(
    State(state): State<OverlayState>,
    AxumPath((instance, hash)): AxumPath<(String, String)>,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let port = state.core.config().port;
    if let Some(denied) = reject_request(&headers, port) {
        return denied;
    }
    if let Err(denied) = check_credential(&state, &instance, &params, "assets") {
        return denied.into_response();
    }
    if !is_safe_hash(&hash) {
        return forbidden("invalid asset reference");
    }
    if let Some(Some((mime, bytes))) = state
        .bus
        .preview(&instance, |p| p.assets.get(&hash).cloned())
    {
        return (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "no-store".to_string()),
            ],
            bytes,
        )
            .into_response();
    }
    if let Some(digest) = hash.strip_prefix("media-") {
        let pinned = state
            .instances
            .boot_info(&instance)
            .and_then(|b| b.media.into_values().find(|a| a.hash == digest));
        if let Some(asset) = pinned
            && let Ok(bytes) = crate::instances::media::read(&state.core, &asset)
        {
            return (
                [
                    (header::CONTENT_TYPE, asset.mime),
                    (header::CACHE_CONTROL, "no-store".to_string()),
                ],
                bytes,
            )
                .into_response();
        }
        return (StatusCode::NOT_FOUND, "unknown media").into_response();
    }
    let entry = {
        let assets = state
            .assets
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        assets.get(&hash).cloned()
    };
    let Some(entry) = entry else {
        return (StatusCode::NOT_FOUND, "unknown asset").into_response();
    };
    let bytes = match std::fs::read(&entry.file) {
        Ok(bytes) => bytes,
        Err(_) => return (StatusCode::NOT_FOUND, "unknown asset").into_response(),
    };
    let mut response = Response::new(Body::from(bytes));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&entry.content_type)
            .unwrap_or(HeaderValue::from_static("application/octet-stream")),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=31536000, immutable"),
    );
    response
}

async fn obs_socket(
    State(state): State<OverlayState>,
    AxumPath(instance): AxumPath<String>,
    Query(params): Query<HashMap<String, String>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let port = state.core.config().port;
    if let Some(denied) = reject_request(&headers, port) {
        return denied;
    }
    let credential = match check_credential(&state, &instance, &params, "ws") {
        Ok(credential) => credential,
        Err(denied) => return denied.into_response(),
    };
    let Some(receiver) = credential.subscribe(&state.bus, &instance) else {
        return (StatusCode::NOT_FOUND, "unknown instance").into_response();
    };
    upgrade.on_upgrade(move |socket| run_socket(socket, receiver, instance, credential.key, state))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ClientProtocol {
    Runtime,
    Generated,
}

async fn send_json_frames(
    socket: &mut WebSocket,
    protocol: ClientProtocol,
    frame: &Value,
    instance: &str,
    snapshot: bool,
) -> bool {
    match protocol {
        ClientProtocol::Runtime => {
            let Ok(payload) = serde_json::to_string(frame) else {
                return true;
            };
            socket.send(Message::Text(payload.into())).await.is_ok()
        }
        ClientProtocol::Generated => {
            let frames = if snapshot {
                generated_snapshot_frames(instance, frame)
            } else {
                generated_frame(instance, frame).into_iter().collect()
            };
            for value in frames {
                let Ok(payload) = serde_json::to_string(&value) else {
                    continue;
                };
                if socket.send(Message::Text(payload.into())).await.is_err() {
                    return false;
                }
            }
            true
        }
    }
}

async fn send_event(
    socket: &mut WebSocket,
    protocol: ClientProtocol,
    event: OverlayEvent,
    instance: &str,
) -> bool {
    match event {
        OverlayEvent::Json(mut frame) => {
            if protocol == ClientProtocol::Runtime && is_scene_clear(&frame) {
                frame["command"] = json!({ "op": "clear" });
            }
            send_json_frames(socket, protocol, &frame, instance, false).await
        }
        OverlayEvent::Batch(batch) => {
            if protocol == ClientProtocol::Runtime {
                return socket
                    .send(Message::Binary(batch.bytes.into()))
                    .await
                    .is_ok();
            }
            let Some(header) = generated_batch_frame(&batch) else {
                return true;
            };
            let Ok(payload) = serde_json::to_string(&header) else {
                return true;
            };
            if socket.send(Message::Text(payload.into())).await.is_err() {
                return false;
            }
            socket
                .send(Message::Binary(batch.bytes.into()))
                .await
                .is_ok()
        }
    }
}

async fn send_scene_replay(
    socket: &mut WebSocket,
    protocol: ClientProtocol,
    state: &OverlayState,
    instance: &str,
    scene_id: Option<&str>,
) -> bool {
    for frame in state.bus.scene_replay(instance, scene_id) {
        if !send_event(socket, protocol, frame, instance).await {
            return false;
        }
    }
    true
}

fn generated_snapshot_frames(instance: &str, frame: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(state) = generated_state_frame(instance, frame, true) {
        out.push(state);
    }
    if let Some(controls) = generated_controls_frame(instance, frame) {
        out.push(controls);
    }
    out
}

fn generated_frame(instance: &str, frame: &Value) -> Option<Value> {
    let kind = frame.get("type")?.as_str()?;
    match kind {
        "state" => generated_state_frame(instance, frame, false),
        "controls" => generated_controls_frame(instance, frame),
        "scene.spec" => Some(json!({
            "_tag": "scene.spec",
            "spec": frame.get("spec").cloned()?,
        })),
        "scene.command" => Some(json!({
            "_tag": "scene.command",
            "command": frame.get("command").cloned()?,
        })),
        _ => None,
    }
}

fn generated_state_frame(instance: &str, frame: &Value, snapshot: bool) -> Option<Value> {
    let state = frame.get("state").cloned().unwrap_or(Value::Null);
    let rev = frame.get("rev").and_then(Value::as_u64).unwrap_or(0) as i64;
    let encoded = serde_json::to_string(&state).unwrap_or_default();
    let fingerprint = fingerprint_bytes(encoded.as_bytes());
    let publish = json!({
        "instanceId": instance,
        "seq": rev,
        "contractFingerprint": fingerprint,
        "state": state,
    });
    Some(if snapshot {
        json!({ "_tag": "state.snapshot", "publish": publish })
    } else {
        json!({ "_tag": "state.publish", "publish": publish })
    })
}

fn generated_controls_frame(instance: &str, frame: &Value) -> Option<Value> {
    let controls = frame.get("controls")?.as_object()?;
    let rev = frame.get("rev").and_then(Value::as_u64).unwrap_or(0) as i64;
    let mut values = serde_json::Map::new();
    for (key, value) in controls {
        let converted = match value {
            Value::Bool(flag) => json!({ "_tag": "boolean", "value": flag }),
            Value::Number(number) => {
                let Some(value) = number.as_f64() else {
                    continue;
                };
                json!({ "_tag": "number", "value": value })
            }
            Value::String(text) => json!({ "_tag": "text", "value": text }),
            Value::Array(items) => json!({ "_tag": "collection", "value": items }),
            _ => continue,
        };
        values.insert(key.clone(), converted);
    }
    Some(json!({
        "_tag": "controls.snapshot",
        "snapshot": {
            "instanceId": instance,
            "seq": rev,
            "values": values,
        }
    }))
}

fn generated_batch_frame(batch: &OverlayBatch) -> Option<Value> {
    let decoded = crate::runner::scene::decode_gfsb(&batch.bytes).ok()?;
    let first = decoded.ops.first()?;
    let op = match first.code {
        crate::runner::scene::OP_UPSERT => SceneBatchOp::Upsert,
        crate::runner::scene::OP_UPDATE => SceneBatchOp::Update,
        crate::runner::scene::OP_REMOVE => SceneBatchOp::Remove,
        _ => SceneBatchOp::Clear,
    };
    let count = decoded
        .ops
        .iter()
        .map(|op| {
            if op.code == crate::runner::scene::OP_CLEAR {
                0
            } else {
                op.entities.len().max(op.ids.len())
            }
        })
        .sum::<usize>()
        .min(1_000_000) as i64;
    let attributes: Vec<String> = [
        (crate::runner::scene::COLUMN_X, "x"),
        (crate::runner::scene::COLUMN_Y, "y"),
        (crate::runner::scene::COLUMN_SCALE, "scale"),
        (crate::runner::scene::COLUMN_ROTATION, "rotation"),
        (crate::runner::scene::COLUMN_RGBA, "rgba"),
        (crate::runner::scene::COLUMN_FRAME, "frame"),
        (crate::runner::scene::COLUMN_DEPTH, "depth"),
    ]
    .into_iter()
    .filter(|(bit, _)| decoded.header.column_mask & bit != 0)
    .map(|(_, name)| name.to_string())
    .collect();
    let stride = (4 + crate::runner::scene::padded_column_bytes(decoded.header.column_mask))
        .clamp(1, 64) as i64;
    let contract = SceneBatch {
        scene_id: batch.scene_id.clone(),
        frame: i64::from(decoded.header.tick),
        op,
        count,
        stride,
        attributes,
        byte_length: batch.bytes.len().min(268_435_456) as i64,
    };
    contract.validate().ok()?;
    serde_json::to_value(OverlayServerMessage::SceneBatch { batch: contract }).ok()
}

async fn run_socket(
    mut socket: WebSocket,
    mut receiver: broadcast::Receiver<OverlayEvent>,
    instance: String,
    capability: String,
    state: OverlayState,
) {
    let mut protocol = ClientProtocol::Runtime;
    let mut seq: i64 = 0;
    loop {
        tokio::select! {
            event = receiver.recv() => match event {
                Ok(message) => {
                    if !send_event(&mut socket, protocol, message, &instance).await {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    if state.bus.preview(&instance, |p| p.key == capability && p.boot.scene_spec.is_some()) == Some(true) {
                        let _ = socket.send(Message::Close(None)).await;
                        break;
                    }
                    continue;
                }
                Err(broadcast::error::RecvError::Closed) => {
                    // A reset retires the channel but keeps the rehearsal. End revokes it altogether.
                    let active = state.bus.preview(&instance, |p| p.key == capability) == Some(true);
                    let end = (!active).then(|| CloseFrame {
                        code: close_code::NORMAL,
                        reason: "Rehearsal ended".into(),
                    });
                    let _ = socket.send(Message::Close(end)).await;
                    break;
                }
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(frame)) => {
                    let text = match frame {
                        Message::Text(text) => text.to_string(),
                        Message::Binary(bytes) => match String::from_utf8(bytes.to_vec()) {
                            Ok(text) => text,
                            Err(_) => continue,
                        },
                        Message::Close(_) => break,
                        _ => continue,
                    };
                    let Ok(raw) = serde_json::from_str::<Value>(&text) else {
                        continue;
                    };
                    if let Some(tag) = raw.get("_tag").and_then(Value::as_str) {
                        match tag {
                            "hello" => {
                                let ticket = raw.get("ticket").and_then(Value::as_str).unwrap_or_default();
                                let install_key = state.core.config().install_capability.clone();
                                let matches = capability == ticket
                                    || ticket == install_key
                                    || state.tickets.verify(ticket, &format!("ws:{instance}"));
                                if !matches {
                                    break;
                                }
                                protocol = ClientProtocol::Generated;
                                seq += 1;
                                let hello = OverlayServerMessage::HelloOk {
                                    instance_id: instance.clone(),
                                    seq,
                                };
                                let Ok(payload) = serde_json::to_string(&hello) else {
                                    break;
                                };
                                if socket.send(Message::Text(payload.into())).await.is_err() {
                                    break;
                                }
                                while receiver.try_recv().is_ok() {}
                                if let Some(snapshot) = state.instances.overlay_snapshot(&instance)
                                    && !send_json_frames(
                                        &mut socket,
                                        protocol,
                                        &snapshot,
                                        &instance,
                                        true,
                                    )
                                    .await
                                {
                                    break;
                                }
                                if !send_scene_replay(
                                    &mut socket,
                                    protocol,
                                    &state,
                                    &instance,
                                    None,
                                )
                                .await
                                {
                                    break;
                                }
                            }
                            "ping" => {
                                seq += 1;
                                let pong = OverlayServerMessage::Pong { seq };
                                let Ok(payload) = serde_json::to_string(&pong) else {
                                    break;
                                };
                                if socket.send(Message::Text(payload.into())).await.is_err() {
                                    break;
                                }
                            }
                            "ack" => continue,
                            _ => continue,
                        }
                        continue;
                    }
                    let Some(kind) = raw.get("type").and_then(Value::as_str) else {
                        continue;
                    };
                    match kind {
                        "hello" => {
                            if let Some(id) = raw.get("instanceId").and_then(Value::as_str)
                                && id != instance
                            {
                                break;
                            }
                            protocol = ClientProtocol::Runtime;
                            while receiver.try_recv().is_ok() {}
                            if let Some(snapshot) = state.instances.overlay_snapshot(&instance)
                                && !send_json_frames(
                                    &mut socket,
                                    protocol,
                                    &snapshot,
                                    &instance,
                                    true,
                                )
                                .await
                            {
                                break;
                            }
                            if !send_scene_replay(
                                &mut socket,
                                protocol,
                                &state,
                                &instance,
                                None,
                            )
                            .await
                            {
                                break;
                            }
                        }
                        "scene.resync.request" => {
                            let scene_id = raw.get("sceneId").and_then(Value::as_str);
                            if !send_scene_replay(
                                &mut socket,
                                protocol,
                                &state,
                                &instance,
                                scene_id,
                            )
                            .await
                            {
                                break;
                            }
                        }
                        "ping" => {
                            seq += 1;
                            let _ = seq;
                            if socket
                                .send(Message::Text(json!({"type": "pong"}).to_string().into()))
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                        _ => continue,
                    }
                }
                _ => break,
            },
        }
    }
}

/// Rejects a request that fails the host, origin or fetch site checks.
fn reject_request(headers: &HeaderMap, port: u16) -> Option<Response> {
    if !host_is_allowed(headers, port) {
        return Some(forbidden("host is not allowed"));
    }
    if !origin_is_allowed(headers, port) {
        return Some(forbidden("origin is not allowed"));
    }
    if !fetch_site_is_allowed(headers) {
        return Some(forbidden("cross site requests are not allowed"));
    }
    None
}

/// Rejects a request without a matching capability key or ticket.
fn check_credential(
    state: &OverlayState,
    instance: &str,
    params: &HashMap<String, String>,
    scope: &str,
) -> Result<OverlayCredential, (StatusCode, &'static str)> {
    let preview_key = state.bus.preview(instance, |p| p.key.clone());
    let private = preview_key.is_some();
    let key = preview_key
        .or_else(|| state.core.known_instance_capability(instance))
        .ok_or((StatusCode::NOT_FOUND, "unknown instance"))?;
    let credential = OverlayCredential { key, private };
    if let Some(ticket) = params.get("ticket")
        && state.tickets.verify(ticket, &format!("{scope}:{instance}"))
    {
        return Ok(credential);
    }
    let install_key = state.core.config().install_capability.clone();
    match params.get("key").map(String::as_str) {
        Some(key) if constant_time_eq(credential.key.as_bytes(), key.as_bytes()) => Ok(credential),
        Some(key) if constant_time_eq(install_key.as_bytes(), key.as_bytes()) => Ok(credential),
        Some(_) => Err((StatusCode::FORBIDDEN, "capability key does not match")),
        None => Err((StatusCode::FORBIDDEN, "a capability key is required")),
    }
}

fn host_is_allowed(headers: &HeaderMap, port: u16) -> bool {
    let Some(host) = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

fn origin_is_allowed(headers: &HeaderMap, port: u16) -> bool {
    let Some(origin) = headers.get(header::ORIGIN) else {
        return true;
    };
    let Ok(origin) = origin.to_str() else {
        return false;
    };
    origin == format!("http://127.0.0.1:{port}") || origin == format!("http://localhost:{port}")
}

fn fetch_site_is_allowed(headers: &HeaderMap) -> bool {
    match headers
        .get("sec-fetch-site")
        .and_then(|value| value.to_str().ok())
    {
        None => true,
        Some(site) => site == "none" || site == "same-origin",
    }
}

fn is_safe_hash(hash: &str) -> bool {
    !hash.is_empty()
        && hash.len() <= 128
        && !hash.contains("..")
        && hash
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn forbidden(message: &str) -> Response {
    (StatusCode::FORBIDDEN, message.to_string()).into_response()
}

/// The content security policy of the overlay shell, matching overlay-runtime shellCsp.
fn content_security_policy(port: u16, nonce: Option<&str>) -> String {
    let script = match nonce {
        Some(nonce) => format!("script-src 'self' 'nonce-{nonce}'"),
        None => "script-src 'self'".to_string(),
    };
    format!(
        "default-src 'none'; {script}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:{port}; frame-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none';"
    )
}

fn html_response(html: String, csp: &str) -> Response {
    let mut response = Response::new(Body::from(html));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(
        HeaderName::from_static("content-security-policy"),
        HeaderValue::from_str(csp).unwrap_or(HeaderValue::from_static("default-src 'none'")),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response
}

/// Builds the trusted shell page of one instance with the overlay-runtime boot config.
pub fn shell_html(
    state: &OverlayState,
    instance: &str,
    capability: &str,
    boot: &BootInfo,
) -> String {
    shell_page(state, instance, capability, boot).0
}

fn shell_page(
    state: &OverlayState,
    instance: &str,
    capability: &str,
    boot: &BootInfo,
) -> (String, String) {
    let port = state.core.config().port;
    let nonce_bytes: [u8; 16] = rand::random();
    let nonce = hex::encode(nonce_bytes);
    let csp = content_security_policy(port, Some(&nonce));
    let meta_csp = csp.replace("; frame-ancestors 'none';", "");
    let assets_ticket = state.tickets.issue(&format!("assets:{instance}"));
    let (shell_hash, pixi_hash) = {
        let assets = state
            .assets
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        (
            assets.shell().map(str::to_string),
            assets.pixi().map(str::to_string),
        )
    };
    let shell_url = shell_hash
        .as_ref()
        .map(|hash| format!("/obs/{instance}/assets/{hash}?ticket={assets_ticket}"))
        .unwrap_or_default();
    let pixi_tag = pixi_hash
        .as_ref()
        .and_then(|hash| {
            serde_json::to_string(&format!(
                "/obs/{instance}/assets/{hash}?ticket={assets_ticket}"
            ))
            .ok()
        })
        .map(|url| {
            format!(r#"<script type="application/json" id="goofs-pixi-backend">{url}</script>"#)
        })
        .unwrap_or_default();
    let view_url = boot
        .view_hash
        .as_ref()
        .map(|hash| format!("/obs/{instance}/assets/{hash}?ticket={assets_ticket}"))
        .unwrap_or_else(|| shell_url.clone());
    let mut assets_config = serde_json::Map::new();
    for (id, original) in &boot.assets {
        let asset = boot.media.get(id).unwrap_or(original);
        let prefix = if boot.media.contains_key(id) {
            "media-"
        } else {
            ""
        };
        assets_config.insert(
            id.clone(),
            json!({
                "mime": asset.mime,
                "bytes": asset.bytes,
                "sha256": asset.sha256,
                "url": format!("/obs/{instance}/assets/{prefix}{}?ticket={assets_ticket}", asset.hash),
            }),
        );
    }
    let private = state.bus.preview(instance, |_| ()).is_some();
    let title = if private {
        "Private rehearsal"
    } else {
        "Goofs overlay"
    };
    let mut config = json!({
        "instanceId": instance,
        "nonce": nonce,
        "viewScriptUrl": view_url,
        "initialState": boot.initial_state,
        "controls": boot.controls,
        "theme": boot.theme,
        "wsUrl": format!("ws://127.0.0.1:{port}/ws/obs/{instance}?key={capability}"),
        "audioEnabled": !private,
        "audioCues": boot.audio_cues,
        "assets": assets_config,
        "backend": "auto",
    });
    if let Some(scene_spec) = &boot.scene_spec
        && let Some(object) = config.as_object_mut()
    {
        object.insert("sceneSpec".to_string(), scene_spec.clone());
    }
    let config_json = serde_json::to_string(&config).unwrap_or_else(|_| "{}".to_string());
    let config_json = config_json.replace("</", r"<\/");
    let html = format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<meta http-equiv="Content-Security-Policy" content="{meta_csp}">
<script type="application/json" id="goofs-overlay-config">{config_json}</script>
{pixi_tag}
<style>html,body{{margin:0;padding:0;background:transparent;overflow:hidden}}#goofs-scene-canvas{{position:fixed;inset:0;width:100%;height:100%;pointer-events:none}}#goofs-view-root{{position:fixed;inset:0;width:100%;height:100%;background:transparent}}#goofs-view-frame{{position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent}}</style>
<script src="{shell_url}" defer></script>
</head>
<body>
<canvas id="goofs-scene-canvas"></canvas>
<div id="goofs-view-root"></div>
</body>
</html>
"#
    );
    (html, csp)
}

/// The minimal page served when the overlay runtime is not built. It stays
/// transparent; the reason is a hidden diagnostic for the DOM inspector.
pub fn placeholder_html(reason: &str) -> String {
    let reason = reason
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;");
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Goofs overlay</title>
<style>html,body{{margin:0;padding:0;background:transparent;overflow:hidden}}</style>
</head>
<body>
<p id="goofs-overlay" hidden data-reason="{reason}">{reason}</p>
</body>
</html>
"#
    )
}

/// Prefer the packaged shell over a checkout in the launch directory.
pub fn find_overlay_dist() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok();
    if let Some(prefix) = exe.as_deref().and_then(Path::parent).and_then(Path::parent) {
        let bundled = prefix.join("share/goofs-factory/overlay");
        if bundled.is_dir() {
            return Some(bundled);
        }
    }
    let candidates = [
        exe.as_deref().and_then(Path::parent).map(Path::to_path_buf),
        std::env::current_dir().ok(),
    ];
    for start in candidates.into_iter().flatten() {
        let mut current = Some(start.as_path());
        while let Some(dir) = current {
            let dist = dir.join("packages").join("overlay-runtime").join("dist");
            if dist.join("assets.json").is_file() {
                return Some(dist);
            }
            current = dir.parent();
        }
    }
    None
}

/// The overlay page config of one instance, as the shell sees it.
pub fn page_config(state: &OverlayState, instance: &str) -> OverlayPageConfig {
    let assets = state
        .instances
        .boot_info(instance)
        .map(|boot| boot.assets.keys().cloned().collect())
        .unwrap_or_default();
    OverlayPageConfig {
        instance_id: instance.to_string(),
        capability_id: state
            .core
            .known_instance_capability(instance)
            .unwrap_or_default(),
        assets,
        ws_url: format!(
            "ws://127.0.0.1:{}/ws/obs/{instance}",
            state.core.config().port
        ),
    }
}
