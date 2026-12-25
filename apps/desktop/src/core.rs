//! Application state: profile paths, persisted configuration, storage and the service facade.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::Instant;

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::desktop::DesktopServices;
use crate::integrations::keychain::{FileSecretStore, KeychainSecretStore, SecretStore};
use crate::storage::{Storage, now_ms};

/// Name of the persisted service file inside a profile.
pub const SERVICE_FILE_NAME: &str = "service.json";
/// Name of the database file inside a profile.
pub const DATABASE_FILE_NAME: &str = "goofs.db";
pub const UI_LANGUAGE: &str = "ui.language";
/// Range the loopback port is drawn from.
pub const PORT_RANGE: (u16, u16) = (41000, 41999);

/// Everything that lives inside one profile directory.
#[derive(Debug, Clone)]
pub struct ProfilePaths {
    pub root: PathBuf,
    pub database: PathBuf,
    pub service_file: PathBuf,
    pub resources: PathBuf,
    pub scratch: PathBuf,
    pub secrets: PathBuf,
    pub workspace: PathBuf,
}

impl ProfilePaths {
    /// Resolves the paths of a profile. The workspace lives outside the
    /// profile unless the app runs in test mode.
    pub fn resolve(profile: Option<&Path>, test_mode: bool) -> Result<Self> {
        let root = profile_root(profile)?;
        let workspace = if test_mode {
            root.join("workspace")
        } else if let Some(dir) = std::env::var_os("GOOFS_WORKSPACE")
            .map(PathBuf::from)
            .filter(|path| !path.as_os_str().is_empty())
        {
            dir
        } else {
            default_workspace_dir()?
        };
        Ok(Self {
            database: root.join(DATABASE_FILE_NAME),
            service_file: root.join(SERVICE_FILE_NAME),
            resources: resource_dir(&root)?,
            scratch: root.join("scratch"),
            secrets: root.join("secrets.json"),
            workspace,
            root,
        })
    }
}

/// The per-install configuration persisted next to the database.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub version: u32,
    pub port: u16,
    pub install_capability: String,
    pub ticket_secret: String,
    pub instances: BTreeMap<String, String>,
    pub re_pair_required: bool,
    #[serde(default)]
    pub updated_at: i64,
}

impl AppConfig {
    fn new(port: u16) -> Self {
        Self {
            version: 1,
            port,
            install_capability: random_capability(),
            ticket_secret: hex::encode(rand::random::<[u8; 32]>()),
            instances: BTreeMap::new(),
            re_pair_required: false,
            updated_at: now_ms(),
        }
    }

    /// Capability key of one instance, created on first use.
    pub fn instance_capability(&mut self, instance_id: &str) -> String {
        self.instances
            .entry(instance_id.to_string())
            .or_insert_with(random_capability)
            .clone()
    }
}

/// Random capability key for the loopback server.
pub fn random_capability() -> String {
    let bytes: [u8; 24] = rand::random();
    hex::encode(bytes)
}

/// A short-lived single-use pairing code.
#[derive(Debug, Clone)]
pub struct PairingCode {
    pub code: String,
    pub instance_id: Option<String>,
    pub expires_at_ms: i64,
}

/// Registry of pairing codes; codes are single use and expire quickly.
#[derive(Debug, Clone, Default)]
pub struct PairingRegistry {
    codes: Vec<PairingCode>,
}

impl PairingRegistry {
    /// Issues a pairing code valid for one minute.
    pub fn issue(&mut self, instance_id: Option<String>) -> PairingCode {
        self.expire();
        let code = loop {
            let candidate = format!("{:06}", rand::random::<u32>() % 1_000_000);
            if !self.codes.iter().any(|existing| existing.code == candidate) {
                break candidate;
            }
        };
        let pairing = PairingCode {
            code,
            instance_id,
            expires_at_ms: now_ms() + 60_000,
        };
        self.codes.push(pairing.clone());
        pairing
    }

    /// Consumes a pairing code when it is valid and unused.
    pub fn consume(&mut self, code: &str) -> Option<PairingCode> {
        self.expire();
        let index = self.codes.iter().position(|existing| {
            crate::contract::constant_time_eq(existing.code.as_bytes(), code.as_bytes())
        })?;
        Some(self.codes.remove(index))
    }

    fn expire(&mut self) {
        let now = now_ms();
        self.codes.retain(|c| c.expires_at_ms > now);
    }
}

/// How the app was started.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunMode {
    pub headless: bool,
    pub live: bool,
    pub test_mode: bool,
}

impl RunMode {
    /// Mode used when no flags are given.
    pub fn standard() -> Self {
        Self {
            headless: false,
            live: true,
            test_mode: false,
        }
    }
}

/// Options that shape the initialized core.
#[derive(Debug, Clone)]
pub struct CoreOptions {
    pub profile: Option<PathBuf>,
    pub mode: RunMode,
    pub requested_port: Option<u16>,
}

impl CoreOptions {
    /// Options for a standard run.
    pub fn new(mode: RunMode) -> Self {
        Self {
            profile: None,
            mode,
            requested_port: None,
        }
    }
}

/// The initialized application core.
#[derive(Clone)]
pub struct AppCore {
    paths: ProfilePaths,
    config: Arc<RwLock<AppConfig>>,
    storage: Storage,
    secrets: Arc<dyn SecretStore>,
    mode: RunMode,
    started_at: Instant,
}

impl std::fmt::Debug for AppCore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AppCore")
            .field("root", &self.paths.root)
            .field("port", &self.config().port)
            .field("mode", &self.mode)
            .finish()
    }
}

impl AppCore {
    /// Creates the profile, opens the database and loads or creates the service file.
    pub fn initialize(options: &CoreOptions) -> Result<Self> {
        let paths = ProfilePaths::resolve(options.profile.as_deref(), options.mode.test_mode)?;
        std::fs::create_dir_all(&paths.root)
            .with_context(|| format!("creating profile {}", paths.root.display()))?;
        std::fs::create_dir_all(&paths.resources)?;
        std::fs::create_dir_all(&paths.scratch)?;
        std::fs::create_dir_all(&paths.workspace)
            .with_context(|| format!("creating workspace {}", paths.workspace.display()))?;
        crate::diagnostics::init(&paths.root.join("diagnostics"));

        let storage = Storage::open(&paths.database)
            .with_context(|| format!("opening database {}", paths.database.display()))?;

        let mut config = load_config(&paths.service_file)?;
        if let Some(port) = options.requested_port.filter(|port| *port != 0) {
            config.port = port;
        }
        if config.port == 0 {
            config.port = PORT_RANGE.0;
        }
        save_config(&paths.service_file, &config)?;

        let requested_file_store = std::env::var("GOOFS_FILE_SECRETS")
            .map(|value| value == "1" || value.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let allow_env_store = options.mode.test_mode || cfg!(debug_assertions);
        if requested_file_store && !allow_env_store {
            tracing::warn!("GOOFS_FILE_SECRETS is ignored in release builds");
        }
        let force_file_store = requested_file_store && allow_env_store;
        let secrets: Arc<dyn SecretStore> = if options.mode.test_mode || force_file_store {
            Arc::new(FileSecretStore::new(paths.secrets.clone()))
        } else if KeychainSecretStore::available() {
            let service =
                if cfg!(target_os = "linux") && crate::integrations::server::beta_url().is_some() {
                    "goofs-factory-beta"
                } else {
                    "goofs-factory"
                };
            Arc::new(KeychainSecretStore::new(service))
        } else {
            tracing::warn!("no OS keychain available; secrets fall back to the profile file store");
            Arc::new(FileSecretStore::new(paths.secrets.clone()))
        };

        Ok(Self {
            paths,
            config: Arc::new(RwLock::new(config)),
            storage,
            secrets,
            mode: options.mode,
            started_at: Instant::now(),
        })
    }

    /// Paths of the profile.
    pub fn paths(&self) -> &ProfilePaths {
        &self.paths
    }

    /// The persisted configuration.
    pub fn config(&self) -> RwLockReadGuard<'_, AppConfig> {
        self.config.read().expect("config lock poisoned")
    }

    /// Mutable access to the configuration.
    pub fn config_mut(&self) -> RwLockWriteGuard<'_, AppConfig> {
        self.config.write().expect("config lock poisoned")
    }

    /// The signer for short-lived server tickets.
    pub fn ticket_signer(&self) -> crate::overlay::TicketSigner {
        let secret = hex::decode(self.config().ticket_secret.clone()).unwrap_or_default();
        crate::overlay::TicketSigner::new(secret)
    }

    /// The local database.
    pub fn storage(&self) -> &Storage {
        &self.storage
    }

    /// The secret store.
    pub fn secrets(&self) -> &Arc<dyn SecretStore> {
        &self.secrets
    }

    /// How the app was started.
    pub fn mode(&self) -> RunMode {
        self.mode
    }

    /// The workspace directory holding the user files.
    pub fn workspace(&self) -> &Path {
        &self.paths.workspace
    }

    /// Persists the configuration.
    pub fn save_config(&self) -> Result<()> {
        let config = self.config();
        save_config(&self.paths.service_file, &config)
    }

    /// Records the port the server actually bound and whether re-pairing is needed.
    pub fn set_bound_port(&self, port: u16, re_pair_required: bool) -> Result<()> {
        {
            let mut config = self.config_mut();
            config.port = port;
            config.re_pair_required = re_pair_required;
            config.updated_at = now_ms();
        }
        self.save_config()
    }

    /// Rotates the per-install capability key and invalidates existing tickets.
    pub fn rotate_install_capability(&self) -> Result<String> {
        let key = random_capability();
        {
            let mut config = self.config_mut();
            config.install_capability = key.clone();
            config.ticket_secret = hex::encode(rand::random::<[u8; 32]>());
            config.updated_at = now_ms();
        }
        self.save_config()?;
        Ok(key)
    }

    /// Replaces the capability key of one instance.
    pub fn rotate_instance_capability(&self, instance_id: &str) -> Result<String> {
        let key = random_capability();
        {
            let mut config = self.config_mut();
            config
                .instances
                .insert(instance_id.to_string(), key.clone());
            config.updated_at = now_ms();
        }
        self.save_config()?;
        Ok(key)
    }

    /// Capability key of one instance.
    pub fn instance_capability(&self, instance_id: &str) -> Result<String> {
        let key = self.config_mut().instance_capability(instance_id);
        self.save_config()?;
        Ok(key)
    }

    /// Capability key of an instance without creating one.
    pub fn known_instance_capability(&self, instance_id: &str) -> Option<String> {
        self.config().instances.get(instance_id).cloned()
    }

    /// The base URL of the local server.
    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.config().port)
    }

    /// The status payload of the local service.
    pub fn service_status(&self) -> Value {
        let uptime_ms = self.started_at.elapsed().as_millis() as i64;
        let config = self.config();
        json!({
            "status": "running",
            "pid": std::process::id(),
            "version": crate::build_info::VERSION,
            "profile": self.paths.root.to_string_lossy(),
            "workspace": self.paths.workspace.to_string_lossy(),
            "port": config.port,
            "url": self.base_url(),
            "headless": self.mode.headless,
            "live": self.mode.live,
            "test_mode": self.mode.test_mode,
            "re_pair_required": config.re_pair_required,
            "uptime_ms": uptime_ms,
            "instances": config.instances.len(),
        })
    }
}

/// The runtime state of the app: the core, services and the mutable session state.
#[derive(Clone)]
pub struct AppState {
    core: AppCore,
    services: Arc<DesktopServices>,
    shutdown: Arc<AtomicBool>,
    notify: Arc<tokio::sync::Notify>,
}

impl AppState {
    /// Builds the state around an initialized core, returning service startup failures.
    pub fn try_new(core: AppCore) -> Result<Self> {
        let services = DesktopServices::new(core.clone())?;
        Ok(Self {
            core,
            services: Arc::new(services),
            shutdown: Arc::new(AtomicBool::new(false)),
            notify: Arc::new(tokio::sync::Notify::new()),
        })
    }

    /// Builds the state around an initialized core.
    pub fn new(core: AppCore) -> Self {
        Self::try_new(core).expect("initializing the desktop services")
    }

    /// The desktop services of the app.
    pub fn services(&self) -> &DesktopServices {
        &self.services
    }

    /// The overlay server state sharing the live event bus and asset catalog.
    pub fn overlay_state(&self) -> crate::overlay::OverlayState {
        crate::overlay::OverlayState {
            core: self.core.clone(),
            bus: self.services.bus.clone(),
            tickets: self.core.ticket_signer(),
            assets: self.services.assets.clone(),
            instances: self.services.instances.clone(),
            pairing: self.services.pairing.clone(),
        }
    }

    /// The core of the app.
    pub fn core(&self) -> &AppCore {
        &self.core
    }

    /// Mutable access to the core.
    pub fn core_mut(&mut self) -> &mut AppCore {
        &mut self.core
    }

    /// The shared pairing code registry.
    pub fn pairing(&self) -> Arc<std::sync::Mutex<PairingRegistry>> {
        self.services.pairing.clone()
    }

    /// Whether a shutdown was requested.
    pub fn is_shutting_down(&self) -> bool {
        self.shutdown.load(Ordering::SeqCst)
    }

    /// Requests a graceful shutdown.
    pub fn request_shutdown(&self) {
        self.shutdown.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    /// Waits until a shutdown is requested.
    pub async fn wait_for_shutdown(&self) {
        loop {
            if self.is_shutting_down() {
                return;
            }
            self.notify.notified().await;
        }
    }
}

pub(crate) fn profile_root(profile: Option<&Path>) -> Result<PathBuf> {
    match profile {
        Some(path) => Ok(path.to_path_buf()),
        None => default_profile_dir(),
    }
}

#[cfg(update_windows)]
fn resource_dir(root: &Path) -> Result<PathBuf> {
    let resources = root.join("resources").join(crate::build_info::VERSION);
    if resources.is_dir() {
        return Ok(resources);
    }
    // A single signed executable carries the matching compiler, overlay and examples.
    let bytes = include_bytes!(env!("GOOFS_UPDATE_RESOURCES"));
    let staged = root.join(format!(".resources-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&staged)?;
    let result = (|| -> Result<()> {
        zip::ZipArchive::new(std::io::Cursor::new(bytes.as_slice()))?.extract(&staged)?;
        anyhow::ensure!(
            staged.join("overlay/assets.json").is_file(),
            "missing packaged overlay"
        );
        std::fs::create_dir_all(root.join("resources"))?;
        std::fs::rename(&staged, &resources)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&staged);
        result?;
    }
    Ok(resources)
}

#[cfg(not(update_windows))]
fn resource_dir(root: &Path) -> Result<PathBuf> {
    #[cfg(target_os = "linux")]
    if let Some(version) = option_env!("GOOFS_UPDATE_VERSION") {
        return Ok(root.join("resources").join(version));
    }
    #[cfg(windows)]
    if let Some(dir) = std::env::current_exe()?.parent() {
        let bundled = dir.join("resources");
        if bundled.is_dir() {
            return Ok(bundled);
        }
    }
    Ok(root.join("resources"))
}

#[cfg(windows)]
fn default_profile_dir() -> Result<PathBuf> {
    Ok(
        PathBuf::from(std::env::var_os("LOCALAPPDATA").context("LOCALAPPDATA is not set")?)
            .join("Goofs Factory"),
    )
}

#[cfg(not(windows))]
fn default_profile_dir() -> Result<PathBuf> {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .context("HOME is not set")?;
    Ok(home.join(".local").join("share").join("goofs-factory"))
}

fn default_workspace_dir() -> Result<PathBuf> {
    let key = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    let home = std::env::var_os(key).with_context(|| format!("{key} is not set"))?;
    Ok(PathBuf::from(home).join("Goofs"))
}

fn load_config(path: &Path) -> Result<AppConfig> {
    if path.exists() {
        let raw =
            std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
        let config: AppConfig =
            serde_json::from_str(&raw).with_context(|| format!("parsing {}", path.display()))?;
        return Ok(config);
    }
    Ok(AppConfig::new(PORT_RANGE.0))
}

/// Writes the service file with owner-only permissions.
pub fn save_config(path: &Path, config: &AppConfig) -> Result<()> {
    let payload = serde_json::to_vec_pretty(config)?;
    write_private(path, &payload)
}

/// Writes a file with owner-only permissions.
pub fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)
            .with_context(|| format!("opening {}", path.display()))?;
        file.write_all(bytes)?;
        file.flush()?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, bytes)?;
    }
    Ok(())
}
