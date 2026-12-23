//! The test-only control channel: newline-delimited JSON-RPC on stdin and stdout.

use std::collections::HashMap;
use std::io::{BufRead, Write};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::core::AppState;

/// The byte that ends one line of the test protocol.
const LINE_FEED: &[u8] = &[10];

/// One request read from stdin.
#[derive(Debug, Clone, Deserialize)]
pub struct RpcRequest {
    #[serde(default)]
    pub id: Value,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

/// The error payload of a failed request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcError {
    pub tag: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default)]
    pub retryable: bool,
}

impl RpcError {
    /// Builds an error with a stable tag.
    pub fn new(tag: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            tag: tag.into(),
            message: message.into(),
            path: None,
            retryable: false,
        }
    }

    /// The error of a method that is not implemented yet.
    pub fn not_implemented(method: &str) -> Self {
        Self::new(
            "not_implemented",
            format!("the method {method} is not implemented yet"),
        )
    }
}

/// One response written to stdout.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RpcResponse {
    pub id: Value,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<RpcError>,
}

impl RpcResponse {
    /// A successful response.
    pub fn success(id: Value, value: Value) -> Self {
        Self {
            id,
            ok: true,
            value: Some(value),
            error: None,
        }
    }

    /// A failed response.
    pub fn failure(id: Value, error: RpcError) -> Self {
        Self {
            id,
            ok: false,
            value: None,
            error: Some(error),
        }
    }
}

/// One handler of a test method.
type Handler = Box<dyn Fn(Option<Value>) -> Result<Value, RpcError> + Send + Sync>;

/// The registry of test methods; workers register their handlers here.
pub struct MethodRegistry {
    handlers: HashMap<String, Handler>,
}

impl std::fmt::Debug for MethodRegistry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut names: Vec<&String> = self.handlers.keys().collect();
        names.sort();
        f.debug_struct("MethodRegistry")
            .field("methods", &names)
            .finish()
    }
}

impl Default for MethodRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl MethodRegistry {
    /// Creates an empty registry.
    pub fn new() -> Self {
        Self {
            handlers: HashMap::new(),
        }
    }

    /// Registers a handler for a method.
    pub fn register(
        &mut self,
        method: &str,
        handler: impl Fn(Option<Value>) -> Result<Value, RpcError> + Send + Sync + 'static,
    ) {
        self.handlers.insert(method.to_string(), Box::new(handler));
    }

    /// Calls a method; unknown methods report `not_implemented`.
    pub fn call(&self, method: &str, params: Option<Value>) -> Result<Value, RpcError> {
        match self.handlers.get(method) {
            Some(handler) => handler(params),
            None => Err(RpcError::not_implemented(method)),
        }
    }

    /// The methods that are implemented.
    pub fn methods(&self) -> Vec<String> {
        let mut names: Vec<String> = self.handlers.keys().cloned().collect();
        names.sort();
        names
    }
}

/// Builds the registry with the methods the core owns.
pub fn default_registry(state: AppState) -> MethodRegistry {
    let mut registry = MethodRegistry::new();
    registry.register("ping", move |_| {
        Ok(json!({
            "pong": true,
            "version": crate::build_info::VERSION,
            "pid": std::process::id(),
        }))
    });
    let status_state = state.clone();
    registry.register("service.status", move |_| {
        Ok(status_state.core().service_status())
    });
    let shutdown_state = state.clone();
    registry.register("shutdown", move |_| {
        shutdown_state.request_shutdown();
        Ok(json!({ "shutdown": true }))
    });
    let goofs = state.services().goofs.clone();
    crate::goofs::service::register_test_methods(&mut registry, goofs.clone());
    let reset_instances = state.services().instances.clone();
    let reset_goofs = goofs;
    registry.register("goofs.resetState", move |params| {
        fn to_rpc(error: crate::goofs::error::GoofError) -> RpcError {
            RpcError {
                tag: error.tag,
                message: error.message.to_string(),
                path: error.path.map(|path| path.to_string()),
                retryable: error.retryable,
            }
        }
        let params = params.unwrap_or_else(|| json!({}));
        let instance_id = ["instanceId", "instance_id", "id"]
            .iter()
            .find_map(|key| params.get(*key).and_then(Value::as_str))
            .ok_or_else(|| {
                let mut error = RpcError::new("invalid_request", "instanceId is required");
                error.path = Some("instanceId".to_string());
                error
            })?
            .to_string();
        let confirm = params
            .get("confirm")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let preview = reset_goofs.reset_preview(&instance_id).map_err(to_rpc)?;
        let mutating = !preview.requires_confirmation || confirm;
        let was_running = reset_instances
            .get(&instance_id)
            .ok()
            .and_then(|info| {
                info.get("status")
                    .and_then(Value::as_str)
                    .map(|status| status == "running")
            })
            .unwrap_or(false);
        if was_running && mutating {
            reset_instances.stop(&instance_id).map_err(to_rpc)?;
        }
        let outcome = reset_goofs.reset_state(&instance_id, confirm);
        let restart = if was_running && mutating {
            Some(reset_instances.start(&instance_id))
        } else {
            None
        };
        match outcome {
            Ok(outcome) => {
                if let Some(Err(error)) = restart {
                    return Err(to_rpc(error));
                }
                serde_json::to_value(outcome)
                    .map_err(|error| RpcError::new("invalid_request", error.to_string()))
            }
            Err(error) => {
                let _ = restart;
                Err(to_rpc(error))
            }
        }
    });
    let agent = state.services().agent.clone();
    crate::agent::service::register_test_methods(&mut registry, agent);
    crate::creation::service::register_test_methods(
        &mut registry,
        state.services().creation.clone(),
    );
    crate::desktop::register_test_methods(&mut registry, state.clone());
    #[cfg(feature = "rune-ui")]
    crate::rune_ui::headless::register_test_methods(&mut registry, state.clone());
    registry
}

/// Reads requests from stdin and writes responses to stdout until the channel closes.
pub async fn run(state: AppState, registry: MethodRegistry) -> std::io::Result<()> {
    let (sender, mut lines) = mpsc::unbounded_channel::<String>();
    tokio::task::spawn_blocking(move || {
        let stdin = std::io::stdin();
        for line in stdin.lock().lines() {
            match line {
                Ok(line) => {
                    if sender.send(line).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    let mut stdout = std::io::stdout();
    while let Some(line) = lines.recv().await {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<RpcRequest>(trimmed) {
            Ok(request) => match registry.call(&request.method, request.params.clone()) {
                Ok(value) => RpcResponse::success(request.id, value),
                Err(error) => RpcResponse::failure(request.id, error),
            },
            Err(error) => RpcResponse::failure(
                Value::Null,
                RpcError::new("invalid_request", error.to_string()),
            ),
        };
        let payload = serde_json::to_string(&response)?;
        stdout.write_all(payload.as_bytes())?;
        stdout.write_all(LINE_FEED)?;
        stdout.flush()?;
        if state.is_shutting_down() {
            break;
        }
    }
    Ok(())
}

/// The ready line the test harness waits for.
pub fn ready_line(url: &str, port: u16) -> Value {
    json!({ "event": "ready", "url": url, "port": port, "pid": std::process::id() })
}
