//! Development error bridge: sends Goofs Factory errors to an OpenCode session.

use std::collections::HashSet;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::build_info;

const ENV_SESSION: &str = "GOOFS_OPENCODE_SESSION";
const ENV_BIN: &str = "GOOFS_OPENCODE_BIN";
const ENV_DIRECTORY: &str = "GOOFS_OPENCODE_DIRECTORY";
const ENV_DELIVERY: &str = "GOOFS_OPENCODE_DELIVERY";
const ENV_CONFIG: &str = "GOOFS_OPENCODE_CONFIG";
const REPORT_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_DETAIL: usize = 4000;
const MAX_CONTEXT: usize = 4000;

#[derive(Debug, Default, Deserialize)]
struct BridgeConfig {
    #[serde(alias = "sessionID", alias = "session_id")]
    session: Option<String>,
    bin: Option<String>,
    directory: Option<String>,
    delivery: Option<String>,
    enabled: Option<bool>,
}

struct Target {
    session: String,
    bin: String,
    directory: Option<String>,
    delivery: String,
}

fn config_path() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os(ENV_CONFIG) {
        return Some(PathBuf::from(path));
    }
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".config")))?;
    Some(base.join("goofs-factory").join("opencode.json"))
}

fn load_config() -> BridgeConfig {
    let Some(path) = config_path() else {
        return BridgeConfig::default();
    };
    let Ok(raw) = std::fs::read_to_string(path) else {
        return BridgeConfig::default();
    };
    match serde_json::from_str(&raw) {
        Ok(config) => config,
        Err(error) => {
            tracing::debug!(%error, "the OpenCode error bridge config is invalid");
            BridgeConfig::default()
        }
    }
}

fn env_value(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn default_bin() -> String {
    if let Some(home) = std::env::var_os("HOME") {
        let path = PathBuf::from(home)
            .join(".opencode")
            .join("bin")
            .join("opencode");
        if path.is_file() {
            return path.to_string_lossy().to_string();
        }
    }
    "opencode".to_string()
}

fn target() -> Option<Target> {
    let config = load_config();
    if config.enabled == Some(false) {
        return None;
    }
    let session = env_value(ENV_SESSION)
        .or_else(|| config.session.map(|value| value.trim().to_string()))
        .filter(|value| !value.is_empty())?;
    let bin = env_value(ENV_BIN)
        .or_else(|| config.bin.filter(|value| !value.trim().is_empty()))
        .unwrap_or_else(default_bin);
    let directory = env_value(ENV_DIRECTORY)
        .or_else(|| config.directory.filter(|value| !value.trim().is_empty()));
    let delivery = env_value(ENV_DELIVERY)
        .or_else(|| config.delivery.map(|value| value.trim().to_string()))
        .filter(|value| value == "steer" || value == "queue")
        .unwrap_or_else(|| "steer".to_string());
    Some(Target {
        session,
        bin,
        directory,
        delivery,
    })
}

fn should_report(key: &str) -> bool {
    static REPORTED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let mut reported = REPORTED
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if reported.contains(key) {
        return false;
    }
    if reported.len() >= 512 {
        reported.clear();
    }
    reported.insert(key.to_string());
    true
}

fn truncate(value: &str, max: usize) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= max {
        trimmed.to_string()
    } else {
        let mut out: String = trimmed.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

fn message(file: &str, line: u32, title: &str, detail: &str, context: &str) -> String {
    let location = if line > 0 {
        format!("{file}:{line}")
    } else {
        file.to_string()
    };
    let mut out = String::from("Goofs Factory reported an error.\n\n");
    out.push_str(&format!("File: {location}\n"));
    out.push_str(&format!("Message: {title}\n"));
    let detail = truncate(detail, MAX_DETAIL);
    if !detail.is_empty() {
        out.push_str(&format!("Detail: {detail}\n"));
    }
    let context = truncate(context, MAX_CONTEXT);
    if !context.is_empty() {
        out.push_str(&format!("Context:\n{context}\n"));
    }
    out.push_str(&format!("Version: {}\n\n", build_info::VERSION));
    out.push_str("Investigate and fix this error in the Goofs Factory app.");
    out
}

// The dev error bridge runs the OpenCode CLI to reach the local service.
#[allow(clippy::disallowed_types)]
fn send(target: &Target, payload: &Value) {
    let Ok(data) = serde_json::to_string(payload) else {
        return;
    };
    let endpoint = format!("/api/session/{}/prompt", target.session);
    let mut command = std::process::Command::new(&target.bin);
    command.args(["api", "POST", &endpoint, "-d", &data]);
    if let Some(directory) = target.directory.as_deref() {
        command.current_dir(directory);
    }
    let Ok(mut child) = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        tracing::debug!(bin = %target.bin, "could not start the OpenCode error bridge");
        return;
    };
    let deadline = Instant::now() + REPORT_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    tracing::debug!(%status, "the OpenCode error bridge returned an error");
                }
                return;
            }
            Ok(None) if Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                tracing::debug!("the OpenCode error bridge timed out");
                return;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(error) => {
                tracing::debug!(%error, "could not wait for the OpenCode error bridge");
                return;
            }
        }
    }
}

fn submit(file: &str, line: u32, title: &str, detail: &str, context: &str, blocking: bool) {
    if crate::integrations::server::beta_url().is_some() {
        return;
    }
    if cfg!(feature = "headless") && env_value(ENV_SESSION).is_none() {
        return;
    }
    let Some(target) = target() else {
        return;
    };
    let location = if line > 0 {
        format!("{file}:{line}")
    } else {
        file.to_string()
    };
    let key = format!("{location}\n{title}\n{detail}\n{context}");
    if !should_report(&key) {
        return;
    }
    let payload = json!({
        "text": message(file, line, title, detail, context),
        "delivery": target.delivery,
        "metadata": {
            "source": "goofs-factory",
            "file": file,
            "line": line,
            "location": location,
            "title": title,
            "detail": truncate(detail, MAX_DETAIL),
            "context": truncate(context, MAX_CONTEXT),
            "version": build_info::VERSION,
        }
    });
    if blocking {
        send(&target, &payload);
        return;
    }
    let spawn = std::thread::Builder::new()
        .name("goofs-error-report".to_string())
        .spawn(move || send(&target, &payload));
    if let Err(error) = spawn {
        tracing::debug!(%error, "could not start the OpenCode error bridge thread");
    }
}

/// Sends one error notice to the configured OpenCode session, without blocking the caller.
pub fn report(file: &str, line: u32, title: &str, detail: &str, context: &str) {
    submit(file, line, title, detail, context, false);
}

/// Installs a panic hook that forwards panics to the configured OpenCode session.
pub fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info.payload();
        let panic_message = if let Some(message) = payload.downcast_ref::<&str>() {
            (*message).to_string()
        } else if let Some(message) = payload.downcast_ref::<String>() {
            message.clone()
        } else {
            "panic".to_string()
        };
        let (file, line) = info
            .location()
            .map(|location| (location.file(), location.line()))
            .unwrap_or(("<unknown>", 0));
        let thread = std::thread::current()
            .name()
            .unwrap_or("unnamed")
            .to_string();
        submit(
            file,
            line,
            &format!("Panic: {panic_message}"),
            &format!("thread '{thread}' panicked"),
            "",
            true,
        );
        previous(info);
    }));
}
