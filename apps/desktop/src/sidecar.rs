//! The generation sidecar: a Node process per job, spoken to over
//! newline-delimited JSON.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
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
    pub node: PathBuf,
    pub scratch_dir: PathBuf,
    pub timeout: Duration,
}

impl SidecarConfig {
    /// Builds a configuration for a script, pinned node binary and scratch directory.
    pub fn new(script: PathBuf, node: PathBuf, scratch_dir: PathBuf) -> Self {
        Self {
            script,
            node,
            scratch_dir,
            timeout: Duration::from_secs(300),
        }
    }
}

/// One path a confined sidecar may see; writable paths are bound read-write.
#[derive(Debug, Clone)]
pub struct SidecarBind {
    pub path: PathBuf,
    pub writable: bool,
}

/// Heap limit of one generation sidecar process.
pub const SIDECAR_HEAP_MB: u32 = 384;
/// File size a sidecar may write.
const SIDECAR_FSIZE_BYTES: u64 = 64 * 1024 * 1024;
/// Open files a sidecar may hold.
const SIDECAR_NOFILE: u64 = 256;

/// Finds the pinned node runtime in the profile resources.
pub fn resolve_node(resources: &Path) -> Option<PathBuf> {
    let candidates = [
        resources.join("node").join("bin").join("node"),
        resources.join("node").join("bin").join("node.exe"),
        resources.join("node").join("node"),
        resources.join("node").join("node.exe"),
    ];
    candidates.into_iter().find(|path| path.is_file())
}

pub(crate) fn find_bwrap() -> Option<PathBuf> {
    ["/usr/bin/bwrap", "/bin/bwrap", "/usr/local/bin/bwrap"]
        .into_iter()
        .map(PathBuf::from)
        .find(|path| path.is_file())
}

fn masked_root(path: &Path) -> bool {
    ["/home", "/root", "/run", "/var", "/tmp"]
        .iter()
        .any(|root| path.starts_with(root))
}

fn ensure_masked_parents(args: &mut Vec<OsString>, created: &mut HashSet<PathBuf>, path: &Path) {
    if !masked_root(path) {
        return;
    }
    let components: Vec<_> = path.components().collect();
    let mut current = PathBuf::new();
    for (index, component) in components.iter().enumerate() {
        current.push(component.as_os_str());
        let textual = current.to_string_lossy().to_string();
        if index == 0
            || ["/home", "/root", "/run", "/var", "/tmp"].contains(&textual.as_str())
            || current == path
        {
            continue;
        }
        if created.insert(current.clone()) {
            args.push(OsString::from("--dir"));
            args.push(current.clone().into_os_string());
        }
    }
}

#[cfg(unix)]
fn apply_limits(command: &mut Command, timeout: Duration) {
    let cpu = timeout.as_secs().saturating_add(30);
    // SAFETY: pre_exec runs between fork and exec; setrlimit is async-signal-safe.
    unsafe {
        command.pre_exec(move || {
            let set = |resource, value: u64| {
                let limit = libc::rlimit {
                    rlim_cur: value as libc::rlim_t,
                    rlim_max: value as libc::rlim_t,
                };
                libc::setrlimit(resource, &limit);
            };
            set(libc::RLIMIT_CORE, 0);
            set(libc::RLIMIT_FSIZE, SIDECAR_FSIZE_BYTES);
            set(libc::RLIMIT_NOFILE, SIDECAR_NOFILE);
            set(libc::RLIMIT_CPU, cpu);
            Ok(())
        });
    }
}

/// Builds the confined node command for one sidecar job.
pub fn confined_command(
    program: &Path,
    script: &Path,
    scratch: &Path,
    binds: &[SidecarBind],
) -> Result<Command, String> {
    let program = std::fs::canonicalize(program).map_err(|error| error.to_string())?;
    let script = std::fs::canonicalize(script).map_err(|error| error.to_string())?;
    let scratch = std::fs::canonicalize(scratch).map_err(|error| error.to_string())?;
    let mut all: Vec<SidecarBind> = binds.to_vec();
    all.push(SidecarBind {
        path: script.clone(),
        writable: false,
    });
    if let Some(parent) = script.parent() {
        all.push(SidecarBind {
            path: parent.to_path_buf(),
            writable: false,
        });
    }
    all.push(SidecarBind {
        path: program.clone(),
        writable: false,
    });
    all.push(SidecarBind {
        path: scratch.clone(),
        writable: true,
    });
    let heap = format!("--max-old-space-size={SIDECAR_HEAP_MB}");
    let mut command = if let Some(bwrap) = find_bwrap() {
        let mut args: Vec<OsString> = Vec::new();
        let push = |args: &mut Vec<OsString>, value: &str| args.push(OsString::from(value));
        push(&mut args, "--die-with-parent");
        push(&mut args, "--new-session");
        push(&mut args, "--unshare-all");
        push(&mut args, "--clearenv");
        push(&mut args, "--ro-bind");
        push(&mut args, "/");
        push(&mut args, "/");
        for root in ["/home", "/root", "/run", "/var", "/tmp"] {
            push(&mut args, "--tmpfs");
            push(&mut args, root);
        }
        push(&mut args, "--dev");
        push(&mut args, "/dev");
        push(&mut args, "--proc");
        push(&mut args, "/proc");
        let mut created = HashSet::new();
        let mut merged: Vec<SidecarBind> = Vec::new();
        for bind in &all {
            let Ok(source) = std::fs::canonicalize(&bind.path) else {
                continue;
            };
            if let Some(existing) = merged.iter_mut().find(|entry| entry.path == source) {
                existing.writable |= bind.writable;
            } else {
                merged.push(SidecarBind {
                    path: source,
                    writable: bind.writable,
                });
            }
        }
        for bind in &merged {
            ensure_masked_parents(&mut args, &mut created, &bind.path);
            args.push(OsString::from(if bind.writable {
                "--bind"
            } else {
                "--ro-bind"
            }));
            args.push(bind.path.clone().into_os_string());
            args.push(bind.path.clone().into_os_string());
        }
        for (key, value) in [
            ("PATH", "/usr/bin:/bin".to_string()),
            ("HOME", scratch.to_string_lossy().to_string()),
            ("TMPDIR", scratch.to_string_lossy().to_string()),
            ("GOOFS_SCRATCH_DIR", scratch.to_string_lossy().to_string()),
            ("NO_COLOR", "1".to_string()),
            ("NODE_NO_WARNINGS", "1".to_string()),
        ] {
            push(&mut args, "--setenv");
            push(&mut args, key);
            args.push(OsString::from(value));
        }
        push(&mut args, "--chdir");
        args.push(scratch.clone().into_os_string());
        push(&mut args, "--");
        args.push(program.clone().into_os_string());
        args.push(OsString::from(&heap));
        args.push(script.clone().into_os_string());
        let mut command = Command::new(bwrap);
        command.args(args);
        command.env_clear();
        command
    } else {
        let mut command = Command::new(&program);
        command
            .arg(&heap)
            .arg(&script)
            .env_clear()
            .env("HOME", &scratch)
            .env("TMPDIR", &scratch)
            .env("GOOFS_SCRATCH_DIR", &scratch)
            .env("NO_COLOR", "1")
            .env("NODE_NO_WARNINGS", "1");
        #[cfg(windows)]
        {
            // The packaged GUI starts a compiler per job; keep its piped console invisible.
            #[cfg(beta_windows)]
            command.creation_flags(0x0800_0000);
            let system = std::env::var_os("SystemRoot").ok_or("SystemRoot is not set")?;
            command
                .env("PATH", Path::new(&system).join("System32"))
                .env("SystemRoot", system)
                .env("USERPROFILE", &scratch)
                .env("TEMP", &scratch)
                .env("TMP", &scratch);
        }
        #[cfg(not(windows))]
        command.env("PATH", "/usr/bin:/bin");
        command
    };
    command
        .current_dir(&scratch)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    {
        command.process_group(0);
        apply_limits(&mut command, Duration::from_secs(300));
    }
    Ok(command)
}

/// Runs a confined probe script that checks the sandbox boundary from inside node.
#[cfg(feature = "test-tooling")]
pub async fn probe_confinement(
    resources: &Path,
    scratch: &Path,
    secret_path: &Path,
    port: u16,
) -> Result<Value, String> {
    let node =
        resolve_node(resources).ok_or_else(|| "the pinned node runtime is missing".to_string())?;
    std::fs::create_dir_all(scratch).map_err(|error| error.to_string())?;
    std::fs::write(secret_path, b"probe-secret-value").map_err(|error| error.to_string())?;
    let script = scratch.join("probe.mjs");
    let resource_file = std::fs::canonicalize(resources.join("sidecar.mjs"))
        .map_err(|error| format!("the sidecar script is missing: {error}"))?;
    let source = format!(
        r#"import {{ readFileSync, writeFileSync }} from "node:fs";
const out = {{}};
out.envSecret = process.env.GOOFS_TEST_SECRET ?? null;
try {{ out.secretRead = readFileSync({secret:?}, "utf8"); }} catch (error) {{ out.secretRead = error.code ?? String(error); }}
try {{ writeFileSync("scratch-write.txt", "ok"); out.scratchWrite = readFileSync("scratch-write.txt", "utf8"); }} catch (error) {{ out.scratchWrite = error.code ?? String(error); }}
try {{ out.resourceRead = readFileSync({resource:?}, "utf8").length > 0; }} catch (error) {{ out.resourceRead = error.code ?? String(error); }}
try {{ writeFileSync({ro:?}, "x"); out.resourceWrite = "allowed"; }} catch (error) {{ out.resourceWrite = error.code ?? String(error); }}
try {{ const response = await fetch("http://127.0.0.1:{port}/", {{ signal: AbortSignal.timeout(800) }}); out.network = response.status; }} catch (error) {{ out.network = error.code ?? error.name ?? String(error); }}
console.log(JSON.stringify(out));
"#,
        secret = secret_path.to_string_lossy().to_string(),
        resource = resource_file.to_string_lossy().to_string(),
        ro = resource_file.to_string_lossy().to_string(),
        port = port,
    );
    std::fs::write(&script, source).map_err(|error| error.to_string())?;
    let mut command = confined_command(
        &node,
        &script,
        scratch,
        &[SidecarBind {
            path: resource_file.clone(),
            writable: false,
        }],
    )?;
    let output = tokio::time::timeout(Duration::from_secs(15), command.output())
        .await
        .map_err(|_| "the confinement probe timed out".to_string())?
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "the confinement probe exited {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        ));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let line = stdout
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .ok_or_else(|| "the confinement probe printed nothing".to_string())?;
    serde_json::from_str(line).map_err(|error| format!("the probe output is not JSON: {error}"))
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
    /// Starts the sidecar process inside the confined node sandbox.
    pub async fn spawn(config: &SidecarConfig) -> Result<Self, SidecarError> {
        std::fs::create_dir_all(&config.scratch_dir)
            .map_err(|error| SidecarError::Spawn(error.to_string()))?;
        let mut command = confined_command(&config.node, &config.script, &config.scratch_dir, &[])
            .map_err(SidecarError::Spawn)?;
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
            // SAFETY: the child is its own process-group leader, so killpg reaches only its tree.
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
                // SAFETY: the child is its own process-group leader, so killpg reaches only its tree.
                unsafe {
                    libc::killpg(pid as i32, libc::SIGKILL);
                }
            }
            let _ = child.start_kill();
        }
    }
}

/// Finds the sidecar script in the read-only profile resources.
pub fn resolve_script(profile_resources: &Path) -> Option<PathBuf> {
    let candidates = [
        profile_resources.join("sidecar.mjs"),
        profile_resources.join("harness").join("sidecar.mjs"),
    ];
    candidates.into_iter().find(|path| path.is_file())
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
