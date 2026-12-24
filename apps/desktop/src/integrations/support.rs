//! Shared plumbing of the outward integrations: the blocking bridge, HTTP clients and limits.

use std::collections::{HashSet, VecDeque};
use std::future::Future;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::sync::watch;

pub(crate) fn param_text(params: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(value) = params.get(*key) {
            if let Some(text) = value.as_str() {
                return Some(text.to_string());
            }
            if let Some(number) = value.as_u64() {
                return Some(number.to_string());
            }
        }
    }
    None
}

/// Name of the thread that runs one blocking integration call.
const CALL_THREAD: &str = "goofs-integration-call";
/// Name of the thread that owns one long-lived integration socket.
const LOOP_THREAD: &str = "goofs-integration-loop";

/// Runs one future on a private runtime thread and returns its output.
pub fn run_blocking<F, T>(future: F) -> Result<T, String>
where
    F: Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name(CALL_THREAD.to_string())
        .spawn(move || {
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|error| format!("building the integration runtime failed: {error}"))?;
                Ok::<T, String>(runtime.block_on(future))
            }));
            let _ = sender.send(outcome);
        })
        .map_err(|error| format!("spawning the integration thread failed: {error}"))?;
    match receiver.recv() {
        Ok(Ok(Ok(value))) => Ok(value),
        Ok(Ok(Err(message))) => Err(message),
        Ok(Err(_)) => Err("the integration call panicked".to_string()),
        Err(_) => Err("the integration thread stopped before it finished".to_string()),
    }
}

/// A stop signal shared with a background loop.
#[derive(Debug, Clone)]
pub struct StopSignal {
    sender: watch::Sender<bool>,
}

impl Default for StopSignal {
    fn default() -> Self {
        Self::new()
    }
}

impl StopSignal {
    /// Creates a signal that is not stopped yet.
    pub fn new() -> Self {
        let (sender, _) = watch::channel(false);
        Self { sender }
    }

    /// Asks every loop that listens to the signal to stop.
    pub fn stop(&self) {
        let _ = self.sender.send(true);
    }

    /// Whether the signal is stopped.
    pub fn is_stopped(&self) -> bool {
        *self.sender.borrow()
    }

    /// A receiver that observes the signal.
    pub fn subscribe(&self) -> watch::Receiver<bool> {
        self.sender.subscribe()
    }
}

/// A long-lived integration loop running on its own thread.
pub struct Background {
    stop: StopSignal,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl std::fmt::Debug for Background {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Background")
            .field("stopped", &self.stop.is_stopped())
            .finish()
    }
}

impl Background {
    /// Asks the loop to stop without waiting for it.
    pub fn stop(&self) {
        self.stop.stop();
    }

    /// Whether the loop ended or was stopped.
    pub fn is_stopped(&self) -> bool {
        self.stop.is_stopped()
    }

    /// Waits until the loop thread ended.
    pub fn join(mut self) {
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for Background {
    fn drop(&mut self) {
        self.stop.stop();
    }
}

/// Runs one long-lived future on a private runtime thread until it ends or the signal stops it.
pub fn spawn_background<F>(stop: StopSignal, task: F) -> Result<Background, String>
where
    F: Future<Output = ()> + Send + 'static,
{
    let mut receiver = stop.subscribe();
    let signal = stop.clone();
    let handle = std::thread::Builder::new()
        .name(LOOP_THREAD.to_string())
        .spawn(move || {
            let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    return;
                };
                runtime.block_on(async move {
                    let mut task = Box::pin(task);
                    tokio::select! {
                        _ = &mut task => {}
                        _ = receiver.wait_for(|stopped| *stopped) => {}
                    }
                });
            }));
            if outcome.is_err() {
                tracing::error!("an integration loop panicked and ended");
            }
            signal.stop();
        })
        .map_err(|error| format!("spawning the integration loop failed: {error}"))?;
    Ok(Background {
        stop,
        handle: Some(handle),
    })
}

/// A fixed-window rate limit of `capacity` actions per window.
#[derive(Debug)]
pub struct RateLimiter {
    capacity: u32,
    window: Duration,
    state: Mutex<RateState>,
}

#[derive(Debug)]
struct RateState {
    used: u32,
    window_start: Instant,
}

impl RateLimiter {
    /// Creates a limiter; a capacity of zero denies every action.
    pub fn new(capacity: u32, window: Duration) -> Self {
        Self {
            capacity,
            window,
            state: Mutex::new(RateState {
                used: 0,
                window_start: Instant::now(),
            }),
        }
    }

    /// Creates a limiter of `capacity` actions per minute.
    pub fn per_minute(capacity: u32) -> Self {
        Self::new(capacity, Duration::from_secs(60))
    }

    /// Takes one action when the window still has room.
    pub fn try_acquire(&self) -> bool {
        let mut state = self.lock();
        let now = Instant::now();
        if now.duration_since(state.window_start) >= self.window {
            state.window_start = now;
            state.used = 0;
        }
        if state.used >= self.capacity {
            return false;
        }
        state.used += 1;
        true
    }

    /// Milliseconds until the current window ends.
    pub fn retry_after_ms(&self) -> u64 {
        let state = self.lock();
        let elapsed = state.window_start.elapsed();
        self.window
            .checked_sub(elapsed)
            .map(|remaining| remaining.as_millis() as u64)
            .unwrap_or(0)
    }

    fn lock(&self) -> MutexGuard<'_, RateState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// A bounded set of recently seen ids; the oldest id leaves first.
#[derive(Debug)]
pub struct RecentIds {
    order: VecDeque<String>,
    seen: HashSet<String>,
    capacity: usize,
}

impl RecentIds {
    /// Creates a set that remembers `capacity` ids.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            order: VecDeque::new(),
            seen: HashSet::new(),
            capacity: capacity.max(1),
        }
    }

    /// Records an id and reports whether it was new.
    pub fn insert(&mut self, id: &str) -> bool {
        if self.seen.contains(id) {
            return false;
        }
        self.seen.insert(id.to_string());
        self.order.push_back(id.to_string());
        while self.order.len() > self.capacity {
            if let Some(oldest) = self.order.pop_front() {
                self.seen.remove(&oldest);
            }
        }
        true
    }

    /// Number of remembered ids.
    pub fn len(&self) -> usize {
        self.order.len()
    }

    /// Whether no id is remembered.
    pub fn is_empty(&self) -> bool {
        self.order.is_empty()
    }
}

impl Default for RecentIds {
    fn default() -> Self {
        Self::with_capacity(2048)
    }
}

/// Builds an HTTP client with a bounded timeout and the app user agent.
pub fn http_client(timeout: Duration) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder();
    if super::server::beta_url().is_some() {
        builder = builder.redirect(reqwest::redirect::Policy::none());
    }
    builder
        .timeout(timeout)
        .user_agent(concat!("goofs-factory/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|error| format!("building the http client failed: {error}"))
}

/// The lowercased host of a URL.
pub fn url_host(url: &str) -> Option<String> {
    url::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(|host| host.to_ascii_lowercase()))
}

/// The scheme of a URL, lowercased.
pub fn url_scheme(url: &str) -> Option<String> {
    url::Url::parse(url)
        .ok()
        .map(|parsed| parsed.scheme().to_ascii_lowercase())
}

/// Whether a URL points at the local machine.
pub fn is_loopback_url(url: &str) -> bool {
    match url::Url::parse(url) {
        Ok(parsed) => parsed
            .host_str()
            .map(|host| {
                let host = host.to_ascii_lowercase();
                host == "127.0.0.1" || host == "::1" || host == "localhost" || host == "[::1]"
            })
            .unwrap_or(false),
        Err(_) => false,
    }
}

/// Joins a base URL and a path with exactly one slash between them.
pub fn join_url(base: &str, path: &str) -> String {
    format!(
        "{}/{}",
        base.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

/// Milliseconds since the unix epoch.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

/// Keeps at most `limit` characters of a message; vendor bodies may carry user content.
pub fn clip(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

/// Percent-encodes one query value.
pub fn encode_query(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(*byte as char)
            }
            other => encoded.push_str(&format!("%{other:02X}")),
        }
    }
    encoded
}
