use std::io::IoSliceMut;
use std::mem::MaybeUninit;
use std::os::fd::OwnedFd;
use std::os::unix::process::CommandExt;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use rune::native_surface::linux::{self, Dmabuf, DmabufBuffer, DmabufPlane};
use rune::{NativeSurface, Waker};
use rustix::net::{
    self, RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags, SendFlags, Shutdown,
};

use super::{Endpoint, Status, Viewport};

const RESIZE_MAGIC: u32 = 0x5750_4552;
const READY_MAGIC: u32 = 0x5750_4548;
const MAX_FRAME_EDGE: u32 = 4096;

pub(super) struct Native {
    socket: Arc<OwnedFd>,
    pub surface: NativeSurface,
    failed: Arc<AtomicBool>,
    ready: Arc<AtomicBool>,
    presented: bool,
}

impl Drop for Native {
    fn drop(&mut self) {
        let _ = net::shutdown(&self.socket, Shutdown::Both);
        self.surface.clear();
    }
}

impl Native {
    pub fn start(endpoint: &Endpoint, wake: Waker) -> Option<Self> {
        let node = linux::import_target()?.render_node?;
        let (host, peer) = net::socketpair(
            net::AddressFamily::UNIX,
            net::SocketType::SEQPACKET,
            net::SocketFlags::CLOEXEC,
            None,
        )
        .ok()?;
        net::send(
            &host,
            endpoint.1.as_bytes(),
            SendFlags::NOSIGNAL | SendFlags::DONTWAIT,
        )
        .ok()?;
        let native = Self {
            socket: Arc::new(host),
            surface: NativeSurface::new(),
            failed: Arc::new(AtomicBool::new(false)),
            ready: Arc::new(AtomicBool::new(false)),
            presented: false,
        };
        native.surface.set_waker(wake.clone());
        let socket = native.socket.clone();
        let surface = native.surface.clone();
        let failed = native.failed.clone();
        let ready = native.ready.clone();
        let stop = Arc::downgrade(&socket);
        super::spawn_worker(
            "private-preview",
            move || {
                if let Some(socket) = stop.upgrade() {
                    let _ = net::shutdown(&socket, Shutdown::Both);
                }
            },
            move || {
                if run(&socket, peer, &node, &surface, &ready, &wake).is_err() {
                    failed.store(true, Ordering::Release);
                    let _ = net::shutdown(&socket, Shutdown::Both);
                    surface.clear();
                    wake();
                }
            },
        )
        .ok()?;
        Some(native)
    }

    pub fn status(&self) -> Status {
        if self.failed.load(Ordering::Acquire) || self.surface.last_error().is_some() {
            Status::Failed
        } else if self.ready.load(Ordering::Acquire) {
            Status::Ready
        } else {
            Status::Loading
        }
    }

    pub fn changed(&mut self) -> bool {
        let ready = self.ready.load(Ordering::Acquire);
        std::mem::replace(&mut self.presented, ready) != ready
    }

    pub fn resize(&self, (width, height, scale): Viewport) {
        let mut message = [0u8; 16];
        for (index, word) in [RESIZE_MAGIC, width, height, scale.to_bits()]
            .into_iter()
            .enumerate()
        {
            message[index * 4..index * 4 + 4].copy_from_slice(&word.to_ne_bytes());
        }
        if net::send(
            &self.socket,
            &message,
            SendFlags::NOSIGNAL | SendFlags::DONTWAIT,
        )
        .is_err()
        {
            let _ = net::shutdown(&self.socket, Shutdown::Both);
        }
    }
}

#[allow(
    clippy::disallowed_types,
    reason = "The preview worker launches only the sibling WebKit helper"
)]
fn run(
    socket: &Arc<OwnedFd>,
    peer: OwnedFd,
    node: &str,
    surface: &NativeSurface,
    ready: &AtomicBool,
    wake: &Waker,
) -> anyhow::Result<()> {
    let path = std::env::current_exe()?.with_file_name("goofs-preview");
    let mut command = std::process::Command::new(path);
    command
        .arg(super::HEALTH)
        .process_group(0)
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("WPE_DRM_DEVICE", node)
        .env("WEBKIT_WEB_RENDER_DEVICE_FILE", node);
    for name in ["HOME", "LANG", "XDG_RUNTIME_DIR", "XDG_DATA_DIRS"] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    let mut child = command
        .stdin(Stdio::from(peer))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    drop(command);
    let result = frames(socket, surface, ready, wake);
    #[allow(unsafe_code)]
    // SAFETY: The unreaped helper owns a private process group, including its WebKit children.
    if unsafe { libc::killpg(child.id() as i32, libc::SIGKILL) } != 0 {
        let _ = child.kill();
    }
    let _ = child.wait();
    result
}

// Rune may discard an undrawn frame without calling on_read. Its closure still drops.
struct Lease(Arc<OwnedFd>, u32);
impl Drop for Lease {
    fn drop(&mut self) {
        if net::send(
            &self.0,
            &self.1.to_ne_bytes(),
            SendFlags::NOSIGNAL | SendFlags::DONTWAIT,
        )
        .is_err()
        {
            let _ = net::shutdown(&self.0, Shutdown::Both);
        }
    }
}

fn frames(
    socket: &Arc<OwnedFd>,
    surface: &NativeSurface,
    ready: &AtomicBool,
    wake: &Waker,
) -> anyhow::Result<()> {
    use net::sockopt::{Timeout, set_socket_timeout};
    let formats = linux::import_formats();
    let mut deadline = Instant::now() + Duration::from_secs(8);
    let mut frame = 0u64;
    let mut pending = None;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        anyhow::ensure!(!remaining.is_zero(), "preview timed out");
        set_socket_timeout(socket, Timeout::Recv, Some(remaining))?;
        let mut bytes = [0u8; 60];
        let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(5))];
        let mut control = RecvAncillaryBuffer::new(&mut space);
        let msg = net::recvmsg(
            socket,
            &mut [IoSliceMut::new(&mut bytes)],
            &mut control,
            RecvFlags::CMSG_CLOEXEC,
        )?;
        anyhow::ensure!(
            Instant::now() < deadline
                && !msg
                    .flags
                    .intersects(net::ReturnFlags::TRUNC | net::ReturnFlags::CTRUNC),
            "preview ended"
        );
        let word = |i: usize| u32::from_ne_bytes(bytes.as_chunks::<4>().0[i]);
        if msg.bytes == 4 && word(0) == READY_MAGIC {
            anyhow::ensure!(control.drain().next().is_none(), "unexpected preview fds");
            if frame == 0 {
                continue;
            }
            // Static views need not repaint. Only a fresh shell check extends the deadline.
            deadline = Instant::now() + Duration::from_secs(5);
            if let Some(image) = pending.take() {
                surface
                    .push_dmabuf(image, frame)
                    .map_err(anyhow::Error::msg)?;
                ready.store(true, Ordering::Release);
                wake();
            }
            continue;
        }
        anyhow::ensure!(msg.bytes == bytes.len(), "invalid preview packet");
        let modifier = u64::from(word(4)) | (u64::from(word(5)) << 32);
        let n = word(6) as usize;
        let width = word(1);
        let height = word(2);
        anyhow::ensure!(
            word(0) < 8
                && (1..=MAX_FRAME_EDGE).contains(&width)
                && (1..=MAX_FRAME_EDGE).contains(&height)
                && (1..=4).contains(&n)
                && formats.contains(&(word(3), modifier)),
            "unsupported frame"
        );
        let mut fds = Vec::new();
        for msg in control.drain() {
            if let RecvAncillaryMessage::ScmRights(rights) = msg {
                fds.extend(rights);
            }
        }
        anyhow::ensure!(fds.len() == n + 1, "missing planes");
        let fence = fds.pop().expect("frame includes a fence after the planes");
        let planes = fds
            .into_iter()
            .enumerate()
            .map(|(i, fd)| DmabufPlane {
                fd,
                offset: word(7 + 2 * i),
                stride: word(8 + 2 * i),
                modifier,
            })
            .collect();
        let buffer = DmabufBuffer::from_planes(planes, [width, height], word(3))
            .map_err(anyhow::Error::msg)?;
        let lease = Lease(socket.clone(), word(0));
        let image = Dmabuf::new(Arc::new(buffer))
            .acquire_fence(fence)
            .on_read(move |result| {
                if result.is_err() {
                    let _ = net::shutdown(&lease.0, Shutdown::Both);
                }
                drop(lease);
            });
        frame += 1;
        if ready.load(Ordering::Relaxed) {
            surface
                .push_dmabuf(image, frame)
                .map_err(anyhow::Error::msg)?;
        } else {
            // Keep the latest frame even if the transparent shell never draws again.
            pending = Some(image);
        }
    }
}
