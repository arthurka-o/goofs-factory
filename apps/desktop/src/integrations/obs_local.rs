//! Local OBS discovery: reads and enables the obs-websocket config and inspects OBS output logs.

use std::env;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

/// Overrides the OBS config directory; used by tests and portable installs.
pub const OBS_CONFIG_DIR_ENV: &str = "GOOFS_OBS_CONFIG_DIR";
/// Overrides process detection for tests.
pub const OBS_RUNNING_ENV: &str = "GOOFS_OBS_RUNNING";
/// Overrides the OBS executable used to open OBS.
pub const OBS_BIN_ENV: &str = "GOOFS_OBS_BIN";

const WEBSOCKET_CONFIG: &str = "plugin_config/obs-websocket/config.json";
const DEFAULT_PORT: u16 = 4455;
const STOP_TIMEOUT: Duration = Duration::from_secs(8);

/// What is known about the local OBS installation.
#[derive(Debug, Clone)]
pub struct Discovery {
    pub config_dir: PathBuf,
    pub config_path: PathBuf,
    pub config_found: bool,
    pub config_enabled: bool,
    pub config_error: Option<String>,
    pub server_port: u16,
    pub auth_required: bool,
    pub password: Option<String>,
    pub running: bool,
    pub outputs_known: bool,
    pub streaming: bool,
    pub recording: bool,
    pub replay_buffer: bool,
    pub virtual_camera: bool,
}

impl Discovery {
    /// Whether any output is active.
    pub fn active_outputs(&self) -> Vec<&'static str> {
        let mut active = Vec::new();
        if self.streaming {
            active.push("streaming");
        }
        if self.recording {
            active.push("recording");
        }
        if self.replay_buffer {
            active.push("replay buffer");
        }
        if self.virtual_camera {
            active.push("virtual camera");
        }
        active
    }
}

/// The config written to enable the WebSocket server.
#[derive(Debug, Clone)]
pub struct EnabledConfig {
    pub path: PathBuf,
    pub server_port: u16,
    pub auth_required: bool,
    pub password: Option<String>,
}

/// The outcome of closing OBS, enabling the server and launching OBS again.
#[derive(Debug, Clone)]
pub struct RestartOutcome {
    pub enabled: EnabledConfig,
    pub launched: bool,
    pub note: Option<String>,
}

struct Outputs {
    known: bool,
    streaming: bool,
    recording: bool,
    replay_buffer: bool,
    virtual_camera: bool,
}

impl Outputs {
    fn idle() -> Self {
        Self {
            known: true,
            streaming: false,
            recording: false,
            replay_buffer: false,
            virtual_camera: false,
        }
    }
}

/// Resolves the OBS user config directory.
pub fn config_dir() -> PathBuf {
    if let Some(raw) = env::var_os(OBS_CONFIG_DIR_ENV)
        && !raw.is_empty()
    {
        return PathBuf::from(raw);
    }
    let candidates = config_dir_candidates();
    candidates
        .iter()
        .find(|dir| dir.join(WEBSOCKET_CONFIG).is_file())
        .or_else(|| candidates.iter().find(|dir| dir.is_dir()))
        .or_else(|| candidates.first())
        .cloned()
        .unwrap_or_else(|| PathBuf::from("obs-studio"))
}

fn config_dir_candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let home = env::var_os("HOME").map(PathBuf::from);
    if cfg!(target_os = "windows") {
        if let Some(appdata) = env::var_os("APPDATA") {
            out.push(PathBuf::from(appdata).join("obs-studio"));
        }
        return out;
    }
    if cfg!(target_os = "macos") {
        if let Some(home) = &home {
            out.push(home.join("Library/Application Support/obs-studio"));
        }
        return out;
    }
    if let Some(xdg) = env::var_os("XDG_CONFIG_HOME")
        && !xdg.is_empty()
    {
        out.push(PathBuf::from(xdg).join("obs-studio"));
    }
    if let Some(home) = &home {
        out.push(home.join(".config/obs-studio"));
        out.push(home.join(".var/app/com.obsproject.Studio/config/obs-studio"));
        out.push(home.join("snap/obs-studio/current/.config/obs-studio"));
    }
    out
}

/// Reads the OBS config and process/output state.
pub fn discover() -> Discovery {
    let config_dir = config_dir();
    let config_path = config_dir.join(WEBSOCKET_CONFIG);
    let (config_found, config_enabled, config_error, server_port, auth_required, password) =
        read_config(&config_path);
    let running = running();
    let outputs = if running {
        read_outputs(&config_dir)
    } else {
        Outputs::idle()
    };
    Discovery {
        config_dir,
        config_path,
        config_found,
        config_enabled,
        config_error,
        server_port,
        auth_required,
        password,
        running,
        outputs_known: outputs.known,
        streaming: outputs.streaming,
        recording: outputs.recording,
        replay_buffer: outputs.replay_buffer,
        virtual_camera: outputs.virtual_camera,
    }
}

fn read_config(path: &Path) -> (bool, bool, Option<String>, u16, bool, Option<String>) {
    let Ok(raw) = fs::read_to_string(path) else {
        return (false, false, None, DEFAULT_PORT, true, None);
    };
    let value: Value = match serde_json::from_str(&raw) {
        Ok(value) => value,
        Err(error) => {
            return (
                true,
                false,
                Some(format!("OBS WebSocket config is not readable: {error}")),
                DEFAULT_PORT,
                true,
                None,
            );
        }
    };
    let enabled = value
        .get("server_enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let port = value
        .get("server_port")
        .and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok())
        .filter(|port| *port > 0)
        .unwrap_or(DEFAULT_PORT);
    let auth_required = value
        .get("auth_required")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let password = value
        .get("server_password")
        .and_then(Value::as_str)
        .filter(|password| !password.is_empty())
        .map(str::to_string);
    (true, enabled, None, port, auth_required, password)
}

/// Writes the OBS config with the WebSocket server enabled and a known password.
pub fn enable() -> Result<EnabledConfig, String> {
    let config_dir = config_dir();
    let path = config_dir.join(WEBSOCKET_CONFIG);
    let existing = match fs::read_to_string(&path) {
        Ok(raw) => Some(
            serde_json::from_str::<Value>(&raw)
                .map_err(|error| format!("OBS WebSocket config is not readable: {error}"))?,
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("reading the OBS config failed: {error}")),
    };
    let mut root = match existing {
        Some(Value::Object(object)) => object,
        Some(_) => return Err("OBS WebSocket config is not a JSON object".to_string()),
        None => Map::new(),
    };
    let server_port = root
        .get("server_port")
        .and_then(Value::as_u64)
        .and_then(|port| u16::try_from(port).ok())
        .filter(|port| *port > 0)
        .unwrap_or(DEFAULT_PORT);
    let auth_required = root
        .get("auth_required")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let existing_password = root
        .get("server_password")
        .and_then(Value::as_str)
        .filter(|password| !password.is_empty())
        .map(str::to_string);
    let password = if auth_required {
        Some(existing_password.unwrap_or_else(generate_password))
    } else {
        existing_password
    };
    root.insert("first_load".to_string(), Value::Bool(false));
    root.insert("server_enabled".to_string(), Value::Bool(true));
    root.insert("server_port".to_string(), json!(server_port));
    root.entry("alerts_enabled".to_string())
        .or_insert(Value::Bool(false));
    root.insert("auth_required".to_string(), Value::Bool(auth_required));
    root.insert(
        "server_password".to_string(),
        Value::String(password.clone().unwrap_or_default()),
    );
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("creating the OBS config directory failed: {error}"))?;
    }
    let mut body = serde_json::to_vec_pretty(&Value::Object(root))
        .map_err(|error| format!("encoding the OBS config failed: {error}"))?;
    body.push(b'\n');
    fs::write(&path, body).map_err(|error| format!("writing the OBS config failed: {error}"))?;
    Ok(EnabledConfig {
        path,
        server_port,
        auth_required,
        password,
    })
}

fn generate_password() -> String {
    let bytes: [u8; 24] = rand::random();
    hex::encode(bytes)
}

fn read_outputs(config_dir: &Path) -> Outputs {
    let logs_dir = config_dir.join("logs");
    let Ok(entries) = fs::read_dir(&logs_dir) else {
        return Outputs {
            known: false,
            streaming: false,
            recording: false,
            replay_buffer: false,
            virtual_camera: false,
        };
    };
    let mut newest: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("txt") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        if newest.as_ref().is_none_or(|(time, _)| modified > *time) {
            newest = Some((modified, path));
        }
    }
    let Some((_, path)) = newest else {
        return Outputs {
            known: false,
            streaming: false,
            recording: false,
            replay_buffer: false,
            virtual_camera: false,
        };
    };
    let mut outputs = Outputs {
        known: false,
        streaming: false,
        recording: false,
        replay_buffer: false,
        virtual_camera: false,
    };
    let Ok(file) = fs::File::open(&path) else {
        return outputs;
    };
    let mut reader = BufReader::new(file);
    let mut line = String::new();
    loop {
        line.clear();
        let Ok(read) = reader.read_line(&mut line) else {
            return outputs;
        };
        if read == 0 {
            break;
        }
        if line.contains("==== Streaming Start") {
            outputs.streaming = true;
        } else if line.contains("==== Streaming Stop") {
            outputs.streaming = false;
        } else if line.contains("==== Recording Start") {
            outputs.recording = true;
        } else if line.contains("==== Recording Stop") {
            outputs.recording = false;
        } else if line.contains("==== Replay Buffer Start") {
            outputs.replay_buffer = true;
        } else if line.contains("==== Replay Buffer Stop") {
            outputs.replay_buffer = false;
        } else if line.contains("==== Virtual Camera Start") {
            outputs.virtual_camera = true;
        } else if line.contains("==== Virtual Camera Stop") {
            outputs.virtual_camera = false;
        }
    }
    outputs.known = true;
    outputs
}

/// Whether a loopback WebSocket port answers quickly.
pub fn reachable(port: u16) -> bool {
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    std::net::TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok()
}

/// Whether OBS is running, honoring the test override.
pub fn running() -> bool {
    if let Some(value) = running_override() {
        return value;
    }
    find_process().is_some()
}

fn running_override() -> Option<bool> {
    let raw = env::var(OBS_RUNNING_ENV).ok()?;
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" | "on" => Some(true),
        "0" | "false" | "no" | "off" => Some(false),
        _ => None,
    }
}

/// Opens the local OBS executable, or asks for a test override.
pub fn launch(test_mode: bool) -> Result<(), String> {
    if let Some(path) = env::var_os(OBS_BIN_ENV).filter(|path| !path.is_empty()) {
        return launch_executable(Path::new(&path));
    }
    if test_mode {
        return Err("OBS is not opened in test mode".to_string());
    }
    launch_platform()
}

fn launch_executable(path: &Path) -> Result<(), String> {
    use std::process::{Command, Stdio};
    Command::new(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("opening OBS failed: {error}"))
}

#[cfg(target_os = "linux")]
fn launch_platform() -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    use std::process::{Command, Stdio};

    let mut candidates = Vec::new();
    if let Some(path) = env::var_os("PATH") {
        for dir in env::split_paths(&path) {
            candidates.push(dir.join("obs"));
            candidates.push(dir.join("obs-studio"));
        }
    }
    candidates.extend([
        PathBuf::from("/usr/bin/obs"),
        PathBuf::from("/snap/bin/obs-studio"),
    ]);
    if let Some(path) = candidates.into_iter().find(|path| {
        fs::metadata(path)
            .map(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }) {
        return launch_executable(&path);
    }
    let flatpak_installed = Command::new("flatpak")
        .args(["info", "com.obsproject.Studio"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false);
    if flatpak_installed {
        return Command::new("flatpak")
            .args(["run", "com.obsproject.Studio"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|error| format!("opening flatpak OBS failed: {error}"));
    }
    Err("OBS was not found in PATH or Flatpak".to_string())
}

#[cfg(target_os = "macos")]
fn launch_platform() -> Result<(), String> {
    let status = std::process::Command::new("open")
        .args(["-a", "OBS"])
        .status()
        .map_err(|error| format!("opening OBS failed: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err("OBS.app was not found in Applications".to_string())
    }
}

#[cfg(target_os = "windows")]
fn launch_platform() -> Result<(), String> {
    use std::process::Stdio;
    let mut candidates = Vec::new();
    for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
        if let Some(root) = env::var_os(var) {
            candidates.push(
                PathBuf::from(root)
                    .join("obs-studio")
                    .join("bin")
                    .join("64bit")
                    .join("obs64.exe"),
            );
        }
    }
    let exe = candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| "obs64.exe was not found".to_string())?;
    let mut command = hidden_command(&exe.to_string_lossy());
    if let Some(parent) = exe.parent() {
        command.current_dir(parent);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("opening OBS failed: {error}"))
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn launch_platform() -> Result<(), String> {
    Err("opening OBS is not supported on this platform".to_string())
}

/// Closes OBS, enables the WebSocket server and opens OBS again.
pub fn restart_and_enable() -> Result<RestartOutcome, String> {
    let discovery = discover();
    if !discovery.running {
        return Ok(RestartOutcome {
            enabled: enable()?,
            launched: false,
            note: None,
        });
    }
    if !discovery.outputs_known {
        return Err(
            "Could not verify whether OBS is streaming or recording; enable the WebSocket server in OBS instead"
                .to_string(),
        );
    }
    let active = discovery.active_outputs();
    if !active.is_empty() {
        return Err(format!(
            "OBS is {} right now; enable the WebSocket server in OBS instead of restarting it",
            active.join(", ")
        ));
    }
    let handle = find_process().ok_or_else(|| "OBS is not running".to_string())?;
    stop_process(&handle)?;
    let enabled = enable()?;
    let (launched, note) = match launch_process(&handle) {
        Ok(()) => (true, None),
        Err(error) => (
            false,
            Some(format!(
                "The WebSocket server is enabled, but reopening OBS failed: {error}"
            )),
        ),
    };
    Ok(RestartOutcome {
        enabled,
        launched,
        note,
    })
}

#[cfg(target_os = "linux")]
struct ProcessHandle {
    pids: Vec<u32>,
    exe: Option<PathBuf>,
    args: Vec<std::ffi::OsString>,
    cwd: Option<PathBuf>,
    flatpak: bool,
}

#[cfg(target_os = "linux")]
fn find_process() -> Option<ProcessHandle> {
    use std::os::unix::ffi::OsStringExt;

    let mut pids = Vec::new();
    let entries = fs::read_dir("/proc").ok()?;
    for entry in entries.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|name| name.parse::<u32>().ok())
        else {
            continue;
        };
        let comm = fs::read_to_string(entry.path().join("comm")).unwrap_or_default();
        let comm = comm.trim();
        if (matches!(comm, "obs" | "obs64" | "obs-studio") || comm.eq_ignore_ascii_case("obs"))
            && process_alive(pid)
        {
            pids.push(pid);
        }
    }
    if pids.is_empty() {
        return None;
    }
    let main = pids[0];
    let exe = fs::read_link(format!("/proc/{main}/exe")).ok();
    let args = fs::read(format!("/proc/{main}/cmdline"))
        .map(|raw| {
            raw.split(|byte| *byte == 0)
                .filter(|part| !part.is_empty())
                .map(|part| std::ffi::OsString::from_vec(part.to_vec()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let cwd = fs::read_link(format!("/proc/{main}/cwd")).ok();
    let cgroup = fs::read_to_string(format!("/proc/{main}/cgroup")).unwrap_or_default();
    let flatpak = cgroup.to_ascii_lowercase().contains("flatpak")
        || exe
            .as_ref()
            .is_some_and(|path| path.starts_with("/app") || !path.exists());
    Some(ProcessHandle {
        pids,
        exe,
        args,
        cwd,
        flatpak,
    })
}

#[cfg(target_os = "linux")]
fn stop_process(handle: &ProcessHandle) -> Result<(), String> {
    for pid in &handle.pids {
        let status = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .status()
            .map_err(|error| format!("signaling OBS failed: {error}"))?;
        if !status.success() && process_alive(*pid) {
            return Err(
                "OBS could not be asked to close; close it manually and open it again".to_string(),
            );
        }
    }
    let started = Instant::now();
    while started.elapsed() < STOP_TIMEOUT {
        if handle.pids.iter().all(|pid| !process_alive(*pid)) {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("OBS did not close in time; close it manually and open it again".to_string())
}

#[cfg(target_os = "linux")]
fn process_alive(pid: u32) -> bool {
    let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) else {
        return false;
    };
    let Some(after_name) = stat.rfind(')').map(|index| &stat[index + 1..]) else {
        return false;
    };
    let state = after_name.trim_start().chars().next().unwrap_or('Z');
    !matches!(state, 'Z' | 'X')
}

#[cfg(target_os = "linux")]
fn launch_process(handle: &ProcessHandle) -> Result<(), String> {
    use std::process::{Command, Stdio};

    if handle.flatpak {
        let mut command = Command::new("flatpak");
        command.args(["run", "com.obsproject.Studio"]);
        command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("starting flatpak OBS failed: {error}"))?;
        return Ok(());
    }
    let exe = handle
        .exe
        .clone()
        .ok_or_else(|| "the OBS executable path is unknown".to_string())?;
    let mut command = Command::new(&exe);
    if handle.args.len() > 1 {
        command.args(&handle.args[1..]);
    }
    if let Some(cwd) = &handle.cwd {
        command.current_dir(cwd);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("starting OBS failed: {error}"))?;
    Ok(())
}

#[cfg(target_os = "macos")]
struct ProcessHandle {
    app: String,
}

#[cfg(target_os = "macos")]
fn find_process() -> Option<ProcessHandle> {
    let output = std::process::Command::new("pgrep")
        .args(["-x", "OBS"])
        .output()
        .ok()?;
    if output.status.success() && !output.stdout.is_empty() {
        Some(ProcessHandle {
            app: "OBS".to_string(),
        })
    } else {
        None
    }
}

#[cfg(target_os = "macos")]
fn stop_process(_handle: &ProcessHandle) -> Result<(), String> {
    let _ = std::process::Command::new("osascript")
        .args(["-e", "tell application \"OBS\" to quit"])
        .status();
    let started = Instant::now();
    while started.elapsed() < STOP_TIMEOUT {
        let running = std::process::Command::new("pgrep")
            .args(["-x", "OBS"])
            .output()
            .map(|output| output.status.success() && !output.stdout.is_empty())
            .unwrap_or(false);
        if !running {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err("OBS did not close in time; close it manually and open it again".to_string())
}

#[cfg(target_os = "macos")]
fn launch_process(handle: &ProcessHandle) -> Result<(), String> {
    std::process::Command::new("open")
        .args(["-a", &handle.app])
        .spawn()
        .map_err(|error| format!("starting OBS failed: {error}"))?;
    Ok(())
}

#[cfg(target_os = "windows")]
struct ProcessHandle {
    exe: Option<PathBuf>,
}

#[cfg(target_os = "windows")]
fn hidden_command(program: &str) -> std::process::Command {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new(program);
    command.creation_flags(0x0800_0000);
    command
}

#[cfg(target_os = "windows")]
fn obs_running_now() -> bool {
    hidden_command("tasklist")
        .args(["/FI", "IMAGENAME eq obs64.exe", "/NH"])
        .output()
        .map(|output| String::from_utf8_lossy(&output.stdout).contains("obs64.exe"))
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn find_process() -> Option<ProcessHandle> {
    if !obs_running_now() {
        return None;
    }
    let output = hidden_command("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "(Get-Process obs64 -ErrorAction SilentlyContinue | Select-Object -First 1).Path",
        ])
        .output()
        .ok()?;
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let exe = if raw.is_empty() {
        None
    } else {
        Some(PathBuf::from(raw))
    };
    Some(ProcessHandle { exe })
}

#[cfg(target_os = "windows")]
fn stop_process(_handle: &ProcessHandle) -> Result<(), String> {
    let _ = hidden_command("taskkill")
        .args(["/IM", "obs64.exe"])
        .status();
    let started = Instant::now();
    while started.elapsed() < STOP_TIMEOUT {
        if !obs_running_now() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    Err("OBS did not close in time; close it manually and open it again".to_string())
}

#[cfg(target_os = "windows")]
fn launch_process(handle: &ProcessHandle) -> Result<(), String> {
    use std::process::Stdio;
    let exe = handle
        .exe
        .clone()
        .ok_or_else(|| "the OBS executable path is unknown".to_string())?;
    let mut command = hidden_command(&exe.to_string_lossy());
    if let Some(parent) = exe.parent() {
        command.current_dir(parent);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("starting OBS failed: {error}"))?;
    Ok(())
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
struct ProcessHandle;

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn find_process() -> Option<ProcessHandle> {
    None
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn stop_process(_handle: &ProcessHandle) -> Result<(), String> {
    Err("restarting OBS is not supported on this platform".to_string())
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn launch_process(_handle: &ProcessHandle) -> Result<(), String> {
    Err("launching OBS is not supported on this platform".to_string())
}
