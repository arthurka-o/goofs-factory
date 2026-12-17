//! The generation sidecar: a Node process per job, spoken to over newline-delimited JSON.
//!
//! The sidecar never sees credentials: it runs with a stripped environment and a scratch
//! directory, and the host kills its whole process group when the job ends. The wire shapes
//! come from the generated protocol crate.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Result;
use goofs_protocol::wire_sidecar::{
    SidecarCancel, SidecarErrorBody, SidecarMethod, SidecarParams, SidecarProgress, SidecarRequest,
    SidecarRpc,
};
use serde_json::Value;
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, oneshot};

/// Environment variable that overrides the sidecar script.
pub const SIDECAR_ENV: &str = "GOOFS_SIDECAR";

/// The byte that ends one line of the sidecar protocol.
const LINE_FEED: &[u8] = &[10];

/// Failures of the sidecar.
#[derive(Debug, Error)]
pub enum SidecarError {
    #[error("sidecar script not found: {0}")]
    ScriptMissing(String),
    #[error("sidecar failed to start: {0}")]
    Spawn(String),
    #[error("sidecar request {0} timed out")]
    Timeout(String),
    #[error("sidecar was killed")]
    Killed,
    #[error("sidecar transport error: {0}")]
    Transport(String),
    #[error("sidecar reported an error: {0}")]
    Reported(String),
}

/// The outcome of one sidecar request.
#[derive(Debug, Clone)]
pub enum SidecarOutcome {
    Value(Value),
    Error(SidecarErrorBody),
}

/// Configuration of one sidecar job.
#[derive(Debug, Clone)]
pub struct SidecarConfig {
    pub script: PathBuf,
    pub node: String,
    pub scratch_dir: PathBuf,
    pub timeout: Duration,
}

impl SidecarConfig {
    /// Builds a configuration for a script and a scratch directory.
    pub fn new(script: PathBuf, scratch_dir: PathBuf) -> Self {
        Self {
            script,
            node: std::env::var("GOOFS_NODE").unwrap_or_else(|_| "node".to_string()),
            scratch_dir,
            timeout: Duration::from_secs(300),
        }
    }
}

/// A running sidecar process.
#[derive(Debug)]
pub struct Sidecar {
    writer: mpsc::UnboundedSender<SidecarRpc>,
    pending: Arc<Mutex<HashMap<String, oneshot::Sender<SidecarOutcome>>>>,
    progress: mpsc::UnboundedReceiver<SidecarProgress>,
    child: Arc<Mutex<Option<Child>>>,
}

impl Sidecar {
    /// Starts the sidecar process with a stripped environment.
    pub async fn spawn(config: &SidecarConfig) -> Result<Self, SidecarError> {
        std::fs::create_dir_all(&config.scratch_dir)
            .map_err(|error| SidecarError::Spawn(error.to_string()))?;
        let mut command = Command::new(&config.node);
        command
            .arg(&config.script)
            .current_dir(&config.scratch_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env_clear()
            .env(
                "PATH",
                std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_string()),
            )
            .env("HOME", &config.scratch_dir)
            .env("TMPDIR", &config.scratch_dir)
            .env("GOOFS_SCRATCH_DIR", &config.scratch_dir)
            .env("NO_COLOR", "1")
            .env("NODE_NO_WARNINGS", "1");
        #[cfg(unix)]
        {
            command.process_group(0);
        }
        let child = command
            .spawn()
            .map_err(|error| SidecarError::Spawn(error.to_string()))?;
        let child = Arc::new(Mutex::new(Some(child)));
        let (stdout, stdin) = {
            let mut guard = child.lock().expect("sidecar mutex poisoned");
            let inner = guard
                .as_mut()
                .ok_or_else(|| SidecarError::Spawn("the sidecar process is gone".to_string()))?;
            let stdout = inner
                .stdout
                .take()
                .ok_or_else(|| SidecarError::Spawn("the sidecar has no stdout".to_string()))?;
            let stdin = inner
                .stdin
                .take()
                .ok_or_else(|| SidecarError::Spawn("the sidecar has no stdin".to_string()))?;
            (stdout, stdin)
        };

        let (writer, mut outbox) = mpsc::unbounded_channel::<SidecarRpc>();
        let (progress_tx, progress_rx) = mpsc::unbounded_channel::<SidecarProgress>();
        let pending: Arc<Mutex<HashMap<String, oneshot::Sender<SidecarOutcome>>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let reader_pending = pending.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(message) = serde_json::from_str::<SidecarRpc>(trimmed) else {
                    continue;
                };
                match message {
                    SidecarRpc::SidecarRpcMember3(result) => {
                        let outcome = SidecarOutcome::Value(result.value);
                        if let Some(sender) = send_to(&reader_pending, &result.id) {
                            let _ = sender.send(outcome);
                        }
                    }
                    SidecarRpc::SidecarRpcMember4(error) => {
                        let outcome = SidecarOutcome::Error(error.error);
                        if let Some(sender) = send_to(&reader_pending, &error.id) {
                            let _ = sender.send(outcome);
                        }
                    }
                    SidecarRpc::SidecarRpcMember1(progress) => {
                        let _ = progress_tx.send(progress);
                    }
                    _ => {}
                }
            }
        });

        tokio::spawn(async move {
            let mut stdin = stdin;
            while let Some(message) = outbox.recv().await {
                let Ok(payload) = serde_json::to_string(&message) else {
                    continue;
                };
                if stdin.write_all(payload.as_bytes()).await.is_err() {
                    break;
                }
                if stdin.write_all(LINE_FEED).await.is_err() {
                    break;
                }
                let _ = stdin.flush().await;
            }
        });

        Ok(Self {
            writer,
            pending,
            progress: progress_rx,
            child,
        })
    }

    /// Sends a request and waits for its result.
    pub async fn request(
        &mut self,
        id: &str,
        method: SidecarMethod,
        params: SidecarParams,
        timeout: Duration,
    ) -> Result<Value, SidecarError> {
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .expect("sidecar mutex poisoned")
            .insert(id.to_string(), tx);
        let message = SidecarRpc::SidecarRpcMember0(SidecarRequest {
            jsonrpc: "2.0".to_string(),
            id: id.to_string(),
            method,
            params,
        });
        self.writer
            .send(message)
            .map_err(|_| SidecarError::Transport("the sidecar stopped reading".to_string()))?;

        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(SidecarOutcome::Value(value))) => Ok(value),
            Ok(Ok(SidecarOutcome::Error(error))) => Err(SidecarError::Reported(format!(
                "{}: {}",
                error.tag, error.message
            ))),
            Ok(Err(_)) => Err(SidecarError::Transport(
                "the sidecar closed the request".to_string(),
            )),
            Err(_) => {
                let _ = self.cancel(id, None).await;
                self.kill_tree().await;
                Err(SidecarError::Timeout(id.to_string()))
            }
        }
    }

    /// Asks the sidecar to cancel a request.
    pub async fn cancel(&mut self, id: &str, reason: Option<String>) -> Result<(), SidecarError> {
        let message = SidecarRpc::SidecarRpcMember2(SidecarCancel {
            id: id.to_string(),
            reason,
        });
        self.writer
            .send(message)
            .map_err(|_| SidecarError::Transport("the sidecar stopped reading".to_string()))
    }

    /// Takes the next progress report, if one is waiting.
    pub fn try_progress(&mut self) -> Option<SidecarProgress> {
        self.progress.try_recv().ok()
    }

    /// Kills the sidecar and its whole process group.
    pub async fn kill_tree(&self) {
        let child = {
            let mut guard = self.child.lock().expect("sidecar mutex poisoned");
            guard.take()
        };
        let Some(mut child) = child else {
            return;
        };
        if let Some(pid) = child.id() {
            #[cfg(unix)]
            // The child owns its process group, so the signal reaches the whole job tree.
            unsafe {
                libc::killpg(pid as i32, libc::SIGKILL);
            }
        }
        let _ = child.start_kill();
        let _ = child.wait().await;
    }
}

fn send_to(
    pending: &Arc<Mutex<HashMap<String, oneshot::Sender<SidecarOutcome>>>>,
    id: &str,
) -> Option<oneshot::Sender<SidecarOutcome>> {
    pending.lock().expect("sidecar mutex poisoned").remove(id)
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        let mut guard = self.child.lock().expect("sidecar mutex poisoned");
        if let Some(child) = guard.as_mut() {
            if let Some(pid) = child.id() {
                #[cfg(unix)]
                // The child owns its process group, so the signal reaches the whole job tree.
                unsafe {
                    libc::killpg(pid as i32, libc::SIGKILL);
                }
            }
            let _ = child.start_kill();
        }
    }
}

/// Finds the sidecar script: the environment override, the bundled copy, then the checkout.
pub fn resolve_script(profile_resources: &Path) -> Option<PathBuf> {
    if let Ok(path) = std::env::var(SIDECAR_ENV)
        && !path.trim().is_empty()
    {
        return Some(PathBuf::from(path));
    }
    let bundled = profile_resources.join("sidecar.mjs");
    if bundled.is_file() {
        return Some(bundled);
    }
    find_checkout_root()
        .map(|root| {
            root.join("packages")
                .join("harness")
                .join("dist")
                .join("sidecar.mjs")
        })
        .filter(|path| path.is_file())
}

/// Finds the root of a repository checkout from the working directory or the binary path.
pub fn find_checkout_root() -> Option<PathBuf> {
    let starts = [
        std::env::current_dir().ok(),
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf)),
    ];
    for start in starts.into_iter().flatten() {
        let mut current = Some(start.as_path());
        while let Some(dir) = current {
            let is_root =
                dir.join("pnpm-workspace.yaml").is_file() || dir.join("Cargo.toml").is_file();
            if is_root && dir.join("packages").is_dir() {
                return Some(dir.to_path_buf());
            }
            current = dir.parent();
        }
    }
    None
}

/// Creates a scratch directory for one job.
pub fn create_scratch_dir(profile_scratch: &Path, job_id: &str) -> Result<PathBuf> {
    let safe: String = job_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let path = profile_scratch.join(if safe.is_empty() {
        "job".to_string()
    } else {
        safe
    });
    std::fs::create_dir_all(&path)?;
    Ok(path)
}
