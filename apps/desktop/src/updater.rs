#[cfg(any(windows, target_os = "linux"))]
use rune_update::machine::Target;
use rune_update::platform::Platform;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, mpsc};

#[derive(Default, Clone, Debug, PartialEq)]
pub enum Status {
    #[default]
    Disabled,
    Idle,
    Checking,
    Current,
    Downloading,
    Ready(String),
    Installing,
    Installed,
    Retry,
    RestartRequired,
    ManualUpdate,
}

#[derive(Debug)]
enum Failure {
    Connection,
    Check,
    Download,
    Install,
    Startup,
}

impl Status {
    pub(crate) fn can_check(&self) -> bool {
        matches!(self, Self::Idle | Self::Current | Self::Retry)
    }

    fn failed(reason: Failure) -> Self {
        tracing::warn!(?reason, "desktop update failed");
        match reason {
            Failure::Startup => Self::RestartRequired,
            Failure::Connection | Failure::Check | Failure::Download | Failure::Install => {
                Self::Retry
            }
        }
    }
}

#[cfg(any(windows, target_os = "linux"))]
mod native;
pub(crate) mod resources;

static STATUS: Mutex<Status> = Mutex::new(Status::Disabled);
enum Check {
    Automatic,
    Focus,
    Manual,
}

static WORKER: OnceLock<mpsc::SyncSender<Check>> = OnceLock::new();
#[cfg(windows)]
type Backend = rune_update::windows::WindowsPlatform;
#[cfg(not(windows))]
type Backend = dyn Platform;
static PLATFORM: OnceLock<Arc<Backend>> = OnceLock::new();

fn state() -> MutexGuard<'static, Status> {
    STATUS.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn status() -> Status {
    state().clone()
}

pub fn start(profile: &Path) {
    #[cfg(any(windows, target_os = "linux"))]
    {
        let Some(config) = native::config() else {
            return;
        };
        let (tx, rx) = mpsc::sync_channel(1);
        let _ = tx.try_send(Check::Automatic);
        if WORKER.set(tx).is_err() {
            return;
        }
        let profile = profile.to_owned();
        *state() = Status::Idle;
        let result = std::thread::Builder::new()
            .name("desktop-updater".into())
            .spawn(move || {
                let interval = config.check_interval;
                let Some(platform) = native::build(config, &profile) else {
                    *state() = Status::Disabled;
                    return;
                };
                let _ = PLATFORM.set(platform.clone());
                let mut last = std::time::SystemTime::now();
                loop {
                    let elapsed = last.elapsed().unwrap_or(interval);
                    let trigger = match rx.recv_timeout(interval.saturating_sub(elapsed)) {
                        Ok(Check::Focus) if last.elapsed().is_ok_and(|age| age < interval / 2) => {
                            continue;
                        }
                        Ok(trigger) => trigger,
                        Err(mpsc::RecvTimeoutError::Timeout) => Check::Automatic,
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    };
                    {
                        let mut status = state();
                        if matches!(
                            *status,
                            Status::Ready(_) | Status::Installing | Status::Installed
                        ) {
                            last = std::time::SystemTime::now();
                            continue;
                        }
                        *status = Status::Checking;
                    }
                    if matches!(trigger, Check::Manual) {
                        platform.clear_last_apply_failure();
                    }
                    let next = stage(platform.as_ref()).unwrap_or_else(Status::failed);
                    last = std::time::SystemTime::now();
                    *state() = next;
                }
            });
        if result.is_err() {
            *state() = Status::failed(Failure::Startup);
        }
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    let _ = profile;
}

pub fn on_focus() {
    request(Check::Focus);
}

pub fn check() {
    request(Check::Manual);
}

fn request(trigger: Check) {
    if status().can_check()
        && let Some(worker) = WORKER.get()
    {
        let _ = worker.try_send(trigger);
    }
}

#[cfg(any(windows, target_os = "linux"))]
fn stage(platform: &dyn Platform) -> Result<Status, Failure> {
    let offer = platform.check().map_err(|error| match error.as_str() {
        native::UNREACHABLE => Failure::Connection,
        _ => Failure::Check,
    })?;
    let version = match offer {
        Some(Target::Restart(version)) => version,
        Some(Target::Installed(_)) => return Ok(Status::Installed),
        Some(Target::External { .. }) => return Ok(Status::ManualUpdate),
        None => return Ok(Status::Current),
    };
    if let Some(failure) = platform.peek_last_apply_failure() {
        let digest = platform
            .pending_version_digest()
            .and_then(|(_, digest)| digest);
        if failure.version == version && (failure.digest.is_none() || failure.digest == digest) {
            return Err(Failure::Install);
        }
        platform.clear_last_apply_failure();
    }
    *state() = Status::Downloading;
    platform
        .stage(&|_, _, _| {})
        .map_err(|_| Failure::Download)?;
    let Some((candidate, Some(digest))) = platform.pending_version_digest() else {
        return Err(Failure::Download);
    };
    if candidate != version || platform.staged_digest().as_ref() != Some(&digest) {
        return Err(Failure::Download);
    }
    Ok(Status::Ready(version))
}

// Called by the quit gate on a worker. Only the caller may close the window.
pub fn install(restart: bool) -> bool {
    let Some(platform) = PLATFORM.get() else {
        return false;
    };
    {
        let mut status = state();
        if !matches!(*status, Status::Ready(_)) {
            return false;
        }
        *status = Status::Installing;
    }
    #[cfg(windows)]
    let result = platform.hand_off_child(restart).and_then(|child| {
        child
            .map(drop)
            .ok_or_else(|| "Update was already installed.".to_owned())
    });
    #[cfg(not(windows))]
    let result = if restart {
        platform.install()
    } else {
        platform.install_on_quit();
        if platform.staged_digest().is_some() || platform.take_last_error().is_some() {
            Err("Could not hand off the staged update.".to_owned())
        } else {
            Ok(())
        }
    };
    if result.is_err() {
        *state() = Status::failed(Failure::Install);
        return false;
    }
    true
}

pub fn run_helper() -> bool {
    #[cfg(any(windows, target_os = "linux"))]
    if let Some(config) = native::config() {
        if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--apply-update")) {
            native::apply(config);
            return true;
        }
        // The replacement must wait for the supervisor before touching the profile.
        rune::handoff::enter_if_not_yet();
    }
    false
}
