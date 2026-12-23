//! Runs one asynchronous job on a dedicated thread with its own runtime.

use super::error::{GoofError, GoofResult};

/// Blocks on a future from any thread, including a thread of another runtime.
pub fn block_on<T, F>(future: F) -> GoofResult<T>
where
    T: Send + 'static,
    F: std::future::Future<Output = GoofResult<T>> + Send + 'static,
{
    std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|error| GoofError::new("runtime", error.to_string()))?;
        runtime.block_on(future)
    })
    .join()
    .map_err(|_| GoofError::new("runtime", "the job thread panicked"))?
}
