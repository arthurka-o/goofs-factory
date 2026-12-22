use std::io::IoSliceMut;
use std::mem::MaybeUninit;
use std::os::fd::OwnedFd;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use rune::native_surface::linux::{self, Dmabuf, DmabufBuffer, DmabufPlane};
use rune::{NativeSurface, Waker};
use rustix::net::{
    self, RecvAncillaryBuffer, RecvAncillaryMessage, RecvFlags, SendFlags, Shutdown,
};

pub struct Endpoint(pub String, pub String);

impl std::fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Private preview")
    }
}

#[derive(Default)]
pub(super) struct Preview {
    pub endpoint: Option<Endpoint>,
    pub waker: Option<Waker>,
    pub visible: Arc<AtomicBool>,
    active: Option<Renderer>,
}

impl Preview {
    pub fn stop(&mut self) {
        self.active = None;
    }

    pub fn sync(&mut self, id: Option<&str>) -> bool {
        let target = self
            .endpoint
            .as_ref()
            .filter(|e| self.visible.load(Ordering::Acquire) && Some(e.0.as_str()) == id);
        if target.map(|e| &e.0) != self.active.as_ref().map(|r| &r.id) {
            self.active = None;
            if let (Some(e), Some(wake)) = (target, &self.waker) {
                self.active = Some(Renderer::start(e, wake.clone()));
            }
            return true;
        }
        if let Some(renderer) = &mut self.active
            && renderer.failed.load(Ordering::Acquire)
            && renderer.socket.take().is_some()
        {
            renderer.surface.clear();
            return true;
        }
        false
    }

    pub fn surface(&self, id: &str) -> Option<&NativeSurface> {
        self.active
            .as_ref()
            .filter(|r| r.id == id && r.socket.is_some())
            .map(|r| &r.surface)
    }
}

struct Renderer {
    id: String,
    socket: Option<Arc<OwnedFd>>,
    surface: NativeSurface,
    failed: Arc<AtomicBool>,
}

impl Drop for Renderer {
    fn drop(&mut self) {
        if let Some(socket) = &self.socket {
            let _ = net::shutdown(socket, Shutdown::Both);
        }
        self.surface.clear();
    }
}

impl Renderer {
    fn start(endpoint: &Endpoint, wake: Waker) -> Self {
        let mut renderer = Self {
            id: endpoint.0.clone(),
            socket: None,
            surface: NativeSurface::new(),
            failed: Arc::new(AtomicBool::new(false)),
        };
        let Some(node) = linux::import_target().and_then(|gpu| gpu.render_node) else {
            return renderer;
        };
        let Ok((host, peer)) = net::socketpair(
            net::AddressFamily::UNIX,
            net::SocketType::SEQPACKET,
            net::SocketFlags::CLOEXEC,
            None,
        ) else {
            return renderer;
        };
        renderer.surface.set_waker(wake.clone());
        let host = Arc::new(host);
        let socket = host.clone();
        let surface = renderer.surface.clone();
        let failed = renderer.failed.clone();
        let url = endpoint.1.clone();
        let task = std::thread::Builder::new()
            .name("private-preview".into())
            .spawn(move || {
                let result = run(&socket, peer, &node, &url, &surface);
                if result.is_err() {
                    failed.store(true, Ordering::Release);
                    wake();
                }
            });
        if task.is_ok() {
            renderer.socket = Some(host);
        }
        renderer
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
    url: &str,
    surface: &NativeSurface,
) -> anyhow::Result<()> {
    let path = std::env::current_exe()?.with_file_name("goofs-preview");
    let mut command = std::process::Command::new(path);
    command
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
    let result = frames(socket, url, surface);
    let _ = child.kill();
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

fn frames(socket: &Arc<OwnedFd>, url: &str, surface: &NativeSurface) -> anyhow::Result<()> {
    use net::sockopt::{Timeout, set_socket_timeout};
    set_socket_timeout(socket, Timeout::Recv, Some(Duration::from_secs(8)))?;
    net::send(socket, url.as_bytes(), SendFlags::NOSIGNAL)?;
    let formats = linux::import_formats();
    for frame in 1u64.. {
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
            msg.bytes == bytes.len()
                && !msg
                    .flags
                    .intersects(net::ReturnFlags::TRUNC | net::ReturnFlags::CTRUNC),
            "preview ended"
        );
        let word = |i: usize| u32::from_ne_bytes(bytes.as_chunks::<4>().0[i]);
        let modifier = u64::from(word(4)) | (u64::from(word(5)) << 32);
        let n = word(6) as usize;
        anyhow::ensure!(
            word(0) < 8
                && [word(1), word(2)] == [640, 360]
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
        let buffer =
            DmabufBuffer::from_planes(planes, [640, 360], word(3)).map_err(anyhow::Error::msg)?;
        let lease = Lease(socket.clone(), word(0));
        let image = Dmabuf::new(Arc::new(buffer))
            .acquire_fence(fence)
            .on_read(move |result| {
                if result.is_err() {
                    let _ = net::shutdown(&lease.0, Shutdown::Both);
                }
                drop(lease);
            });
        surface
            .push_dmabuf(image, frame)
            .map_err(anyhow::Error::msg)?;
        if frame == 1 {
            set_socket_timeout(socket, Timeout::Recv, None)?;
        }
    }
    Ok(())
}
