//! One writer lock per goof and one for the whole workspace.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};

use super::error::{GoofError, GoofResult};

/// The locks currently held in this process.
#[derive(Clone, Default)]
pub struct Locks {
    held: Arc<Mutex<HashSet<String>>>,
}

/// A held lock; the key is released when the guard is dropped.
pub struct LockGuard {
    locks: Locks,
    key: String,
}

impl Locks {
    /// Takes a lock without waiting; a held lock is a retryable conflict.
    pub fn try_acquire(&self, key: &str) -> GoofResult<LockGuard> {
        let mut held = self.held.lock().expect("locks mutex poisoned");
        if !held.insert(key.to_string()) {
            return Err(GoofError::new("locked", "another job holds this lock")
                .with_path(key.to_string())
                .retryable());
        }
        Ok(LockGuard {
            locks: self.clone(),
            key: key.to_string(),
        })
    }

    /// Whether a lock is held.
    pub fn is_held(&self, key: &str) -> bool {
        self.held
            .lock()
            .expect("locks mutex poisoned")
            .contains(key)
    }
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        self.locks
            .held
            .lock()
            .expect("locks mutex poisoned")
            .remove(&self.key);
    }
}
