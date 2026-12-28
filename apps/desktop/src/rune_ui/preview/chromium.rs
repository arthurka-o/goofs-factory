use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use rune::{Image, ImageCache, ImageLimits, Waker};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{oneshot, watch};
use tokio::time::{Instant, timeout, timeout_at};

use super::{Endpoint, Status, Viewport};

#[cfg(windows)]
mod windows;

type Frame = (Status, Option<Image>);

#[cfg(feature = "test-tooling")]
static HELPERS: std::sync::Mutex<Vec<u32>> = std::sync::Mutex::new(Vec::new());

#[cfg(feature = "test-tooling")]
pub(in crate::rune_ui) fn helper_pids() -> Vec<u32> {
    HELPERS.lock().expect("preview helpers").clone()
}

struct Profile(PathBuf);

impl Profile {
    fn create() -> io::Result<Self> {
        let path = std::path::absolute(std::env::temp_dir())?
            .join(format!("goofs-preview-{}", uuid::Uuid::new_v4()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new().mode(0o700).create(&path)?;
        }
        #[cfg(not(unix))]
        std::fs::create_dir(&path)?;
        Ok(Self(path))
    }
}

impl Drop for Profile {
    fn drop(&mut self) {
        // Windows can retain file locks briefly after the browser exits.
        for delay in [0, 25, 100, 250, 500] {
            std::thread::sleep(Duration::from_millis(delay));
            match std::fs::remove_dir_all(&self.0) {
                Ok(()) => return,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return,
                Err(_) => {}
            }
        }
        tracing::warn!("Private preview profile cleanup failed");
    }
}

struct Helper {
    child: tokio::process::Child,
    #[cfg(windows)]
    job: windows::Job,
}

impl Helper {
    #[cfg(unix)]
    #[allow(unsafe_code)]
    fn kill_group(&self) -> io::Result<()> {
        if let Some(pid) = self.child.id() {
            // SAFETY: process_group(0) gave this unreaped helper an exclusive, still-reserved PGID.
            if unsafe { libc::killpg(pid as i32, libc::SIGKILL) } != 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(libc::ESRCH) {
                    return Err(error);
                }
            }
        }
        Ok(())
    }

    async fn shutdown(&mut self, mut output: tokio::process::ChildStdout) -> Result<()> {
        // stdin EOF requests Browser.close. Drain in-flight PNGs without reaping the group leader.
        let _ = timeout(
            Duration::from_secs(3),
            tokio::io::copy(&mut output, &mut tokio::io::sink()),
        )
        .await;
        #[cfg(unix)]
        self.kill_group()?;
        #[cfg(windows)]
        timeout(Duration::from_secs(3), self.job.terminate()).await??;
        self.child.wait().await?;
        Ok(())
    }
}

#[cfg(unix)]
impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.kill_group();
    }
}

#[cfg(all(unix, feature = "test-tooling"))]
#[allow(unsafe_code)]
async fn group_exited(pid: u32) -> io::Result<()> {
    loop {
        // SAFETY: signal zero only checks whether the former process group still exists.
        if unsafe { libc::killpg(pid as i32, 0) } != 0 {
            let error = io::Error::last_os_error();
            return if error.raw_os_error() == Some(libc::ESRCH) {
                Ok(())
            } else {
                Err(error)
            };
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

pub(super) struct Browser {
    viewport: watch::Sender<Viewport>,
    frame: watch::Receiver<Frame>,
}

impl Browser {
    pub fn start(endpoint: &Endpoint, size: Viewport, wake: &Waker) -> Self {
        let (viewport, sizes) = watch::channel(size);
        let (frames, mut frame) = watch::channel((Status::Loading, None));
        let endpoint = endpoint.clone();
        let wake = wake.clone();
        let (stop, exit) = oneshot::channel();
        let worker = super::spawn_worker(
            "private-chromium",
            move || {
                let _ = stop.send(());
            },
            move || {
                let status = match (
                    crate::sidecar::resolve_node(&endpoint.2),
                    crate::goofs::preview::browser_candidates(4),
                ) {
                    (Some(node), browsers) if !browsers.is_empty() => {
                        let _ = run(&node, browsers, &endpoint.1, sizes, &frames, &wake, exit);
                        Status::Failed
                    }
                    _ => Status::Unavailable,
                };
                let current = frames.borrow().0;
                if current != status && frames.send((status, None)).is_ok() {
                    wake();
                }
            },
        );
        if worker.is_err() {
            frame = watch::channel((Status::Failed, None)).1;
        }
        Self { viewport, frame }
    }

    pub fn resize(&self, size: Viewport) {
        self.viewport.send_replace(size);
    }

    pub fn changed(&mut self) -> bool {
        self.frame.borrow_and_update().has_changed()
    }

    pub fn status(&self) -> Status {
        self.frame.borrow().0
    }

    pub fn image(&self) -> Option<Image> {
        self.frame.borrow().1.clone()
    }
}

#[allow(
    clippy::disallowed_types,
    reason = "Private preview launches the pinned Node runtime"
)]
fn command(node: &Path, browser: &Path, profile: &Profile) -> Result<tokio::process::Command> {
    let mut command = tokio::process::Command::new(std::path::absolute(node)?);
    command
        .args([
            "--max-old-space-size=96",
            "-e",
            include_str!("../preview.cjs"),
            "--",
        ])
        .arg(std::path::absolute(browser)?)
        .arg(super::HEALTH)
        .env_clear()
        .current_dir(&profile.0)
        .env("HOME", &profile.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    command
        .env("PATH", "/usr/bin:/bin")
        .env("TMPDIR", &profile.0)
        .process_group(0);
    #[cfg(windows)]
    {
        let system = std::env::var_os("SystemRoot").ok_or_else(|| anyhow::anyhow!("SystemRoot"))?;
        command
            .creation_flags(0x0800_0000)
            .env("PATH", Path::new(&system).join("System32"))
            .env("SystemRoot", system)
            .env("USERPROFILE", &profile.0)
            .env("TMP", &profile.0)
            .env("TEMP", &profile.0);
    }
    Ok(command)
}

fn run(
    node: &Path,
    browsers: Vec<PathBuf>,
    url: &str,
    sizes: watch::Receiver<Viewport>,
    frames: &watch::Sender<Frame>,
    wake: &Waker,
    mut exit: oneshot::Receiver<()>,
) -> Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let deadline = Instant::now() + Duration::from_secs(12);
    for browser in browsers {
        if frames.is_closed()
            || !matches!(exit.try_recv(), Err(oneshot::error::TryRecvError::Empty))
            || Instant::now() >= deadline
        {
            break;
        }
        let profile = Profile::create()?;
        let mut command = command(node, &browser, &profile)?;
        let retry = runtime.block_on(async {
            #[cfg(windows)]
            let job = windows::Job::new()?;
            let mut helper = Helper {
                child: command.spawn()?,
                #[cfg(windows)]
                job,
            };
            // The pinned helper can spawn Chromium only after receiving its first line on stdin.
            #[cfg(windows)]
            if let Err(error) = helper.job.attach(&helper.child) {
                let _ = helper.child.kill().await;
                return Err(error.into());
            }
            #[cfg(feature = "test-tooling")]
            let pid = helper.child.id().expect("fresh helper");
            #[cfg(feature = "test-tooling")]
            HELPERS.lock().expect("preview helpers").push(pid);
            let mut stdin = helper.child.stdin.take().expect("piped input");
            let mut stdout = helper.child.stdout.take().expect("piped output");
            let retry = tokio::select! {
                biased;
                _ = &mut exit => false,
                _ = frames.closed() => false,
                retry = async {
                    let until = deadline.min(Instant::now() + Duration::from_secs(4));
                    let setup = async {
                        stdin.write_all(viewport_line(&sizes).as_bytes()).await?;
                        stdout.read_u8().await
                    };
                    if !matches!(timeout_at(until, setup).await, Ok(Ok(b'R'))) {
                        return true;
                    }
                    let _ = capture(stdin, &mut stdout, url, &sizes, frames, wake).await;
                    if frames.send((Status::Failed, None)).is_ok() {
                        wake();
                    }
                    false
                } => retry,
            };
            helper.shutdown(stdout).await?;
            #[cfg(all(unix, feature = "test-tooling"))]
            timeout(Duration::from_secs(3), group_exited(pid)).await??;
            drop(profile);
            #[cfg(feature = "test-tooling")]
            HELPERS
                .lock()
                .expect("preview helpers")
                .retain(|p| *p != pid);
            Ok::<_, anyhow::Error>(retry)
        })?;
        if !retry {
            break;
        }
    }
    Ok(())
}

fn viewport_line(sizes: &watch::Receiver<Viewport>) -> String {
    let (w, h, scale) = *sizes.borrow();
    format!("[{w},{h},{scale}]\n")
}

async fn capture(
    mut input: tokio::process::ChildStdin,
    output: &mut tokio::process::ChildStdout,
    url: &str,
    sizes: &watch::Receiver<Viewport>,
    frames: &watch::Sender<Frame>,
    wake: &Waker,
) -> Result<()> {
    let cache = ImageCache::new(Arc::new(|| {}));
    let limits = ImageLimits::new()
        .with_max_side(1440)
        .with_max_pixels(1440 * 1440);
    let mut deadline = Duration::from_secs(15);
    input.write_all(format!("{url}\n").as_bytes()).await?;
    loop {
        // One request in flight. A zero length reuses the last decoded, transparent frame.
        let bytes = timeout(deadline, async {
            input.write_all(viewport_line(sizes).as_bytes()).await?;
            let len = output.read_u32_le().await?;
            anyhow::ensure!(len <= 9 * 1024 * 1024, "oversize preview");
            let mut bytes = vec![0; len as usize];
            output.read_exact(&mut bytes).await?;
            Ok::<_, anyhow::Error>(bytes)
        })
        .await??;
        if bytes.is_empty() {
            anyhow::ensure!(
                frames.borrow().0 == Status::Ready,
                "missing initial preview"
            );
            continue;
        }
        let image = cache.load_with_limits(bytes, limits);
        anyhow::ensure!(image.wait().is_ok(), "invalid preview");
        if frames.send((Status::Ready, Some(image))).is_err() {
            return Ok(());
        }
        wake();
        deadline = Duration::from_secs(5);
    }
}
