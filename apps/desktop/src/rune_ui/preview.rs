use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rune::{El, SurfaceFit, Waker};
use tokio::sync::oneshot;

mod chromium;
#[cfg(feature = "test-tooling")]
pub(super) use chromium::helper_pids;
#[cfg(all(feature = "embedded-preview", target_os = "linux"))]
mod wpe;

#[derive(Clone, PartialEq, Eq)]
pub struct Endpoint(pub String, pub String, pub PathBuf);

impl std::fmt::Debug for Endpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Private preview")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Loading,
    MissingShell,
    Ready,
    Unavailable,
    Failed,
}

const HEALTH: &str = include_str!("preview/health.js");

type Viewport = (u32, u32, f32);

struct Worker {
    stop: Box<dyn FnOnce() + Send>,
    done: oneshot::Receiver<()>,
}

// Renderer handles disappear on navigation, but their workers still own children and scratch files.
static WORKERS: Mutex<Vec<Worker>> = Mutex::new(Vec::new());

fn spawn_worker(
    name: &str,
    stop: impl FnOnce() + Send + 'static,
    run: impl FnOnce() + Send + 'static,
) -> std::io::Result<()> {
    let (finished, done) = oneshot::channel();
    let mut workers = WORKERS.lock().expect("preview workers");
    workers.retain_mut(|w| matches!(w.done.try_recv(), Err(oneshot::error::TryRecvError::Empty)));
    std::thread::Builder::new()
        .name(name.into())
        .spawn(move || {
            run();
            let _ = finished.send(());
        })?;
    workers.push(Worker {
        stop: Box::new(stop),
        done,
    });
    Ok(())
}

pub(crate) async fn shutdown_previews() {
    let workers = std::mem::take(&mut *WORKERS.lock().expect("preview workers"));
    let mut pending = Vec::with_capacity(workers.len());
    for worker in workers {
        (worker.stop)();
        pending.push(worker.done);
    }
    // One deadline for all workers, including the pipe drain, process-tree exit and profile retries.
    let drain = async {
        for done in pending {
            let _ = done.await;
        }
    };
    if tokio::time::timeout(Duration::from_secs(8), drain)
        .await
        .is_err()
    {
        tracing::warn!("Private preview shutdown timed out");
    }
}

#[derive(Default)]
pub(super) struct Preview {
    pub endpoint: Option<Endpoint>,
    pub waker: Option<Waker>,
    pub visible: Arc<AtomicBool>,
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    pub gpu: std::cell::Cell<bool>,
    active: Option<Session>,
}

struct Session {
    endpoint: Endpoint,
    viewport: Viewport,
    renderer: Renderer,
}

enum Renderer {
    #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
    Native(wpe::Native),
    Browser(chromium::Browser),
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
        if target != self.active.as_ref().map(|s| &s.endpoint) {
            self.active = None;
            if let (Some(endpoint), Some(wake)) = (target, &self.waker) {
                let viewport = (640, 360, 1.);
                self.active = Some(Session {
                    endpoint: endpoint.clone(),
                    viewport,
                    renderer: self.start_renderer(endpoint, viewport, wake),
                });
            }
            return true;
        }
        let Some(session) = &mut self.active else {
            return false;
        };
        match &mut session.renderer {
            #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
            Renderer::Native(native) => {
                if !self.gpu.get() || native.status() == Status::Failed {
                    let Some(wake) = &self.waker else {
                        return false;
                    };
                    session.renderer = Renderer::Browser(chromium::Browser::start(
                        &session.endpoint,
                        session.viewport,
                        wake,
                    ));
                    return true;
                }
                native.changed()
            }
            Renderer::Browser(browser) => browser.changed(),
        }
    }

    fn renderer(&self, id: &str) -> Option<&Renderer> {
        self.active
            .as_ref()
            .filter(|s| s.endpoint.0 == id)
            .map(|s| &s.renderer)
    }

    pub fn status(&self, id: &str) -> Status {
        match self.renderer(id) {
            #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
            Some(Renderer::Native(native)) => native.status(),
            Some(Renderer::Browser(browser)) => browser.status(),
            None if self.visible.load(Ordering::Acquire) && self.endpoint.is_none() => {
                Status::MissingShell
            }
            None => Status::Loading,
        }
    }

    pub fn paint(&self, id: &str, frame: El) -> El {
        match self.renderer(id) {
            #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
            Some(Renderer::Native(native)) => {
                if self.gpu.get() {
                    frame.native_surface(&native.surface, SurfaceFit::Fit)
                } else {
                    frame
                }
            }
            Some(Renderer::Browser(browser)) => match browser.image() {
                Some(image) => frame.pixels_fit(image.pixels(), SurfaceFit::Fit),
                None => frame,
            },
            None => frame,
        }
    }

    pub fn resize(&mut self, id: &str, width: f32, height: f32, scale: f32) {
        let Some(session) = self.active.as_mut() else {
            return;
        };
        if session.endpoint.0 != id
            || !width.is_finite()
            || !height.is_finite()
            || !scale.is_finite()
        {
            return;
        }
        let width = width.round().clamp(1., 2048.) as u32;
        let height = height.round().clamp(1., 2048.) as u32;
        let limit = 4.0f32.min(4096. / width.max(height) as f32);
        let viewport = (width, height, scale.clamp(0.25, limit));
        if viewport != session.viewport {
            session.viewport = viewport;
            match &mut session.renderer {
                #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
                Renderer::Native(native) => native.resize(viewport),
                Renderer::Browser(browser) => browser.resize(viewport),
            }
        }
    }

    fn start_renderer(&self, endpoint: &Endpoint, viewport: Viewport, wake: &Waker) -> Renderer {
        #[cfg(all(feature = "embedded-preview", target_os = "linux"))]
        if self.gpu.get()
            && let Some(native) = wpe::Native::start(endpoint, wake.clone())
        {
            return Renderer::Native(native);
        }
        Renderer::Browser(chromium::Browser::start(endpoint, viewport, wake))
    }
}
