//! Secret storage: the OS keychain in release, a profile file store in test mode.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Namespace every secret key of the app starts with.
pub const SECRET_NAMESPACE: &str = "goofs";
/// Longest key the platform stores accept without complaint.
pub const MAX_SECRET_KEY_LEN: usize = 200;

/// Failures of the secret store.
#[derive(Debug, Error)]
pub enum SecretStoreError {
    #[error("secret store unavailable: {0}")]
    Unavailable(String),
    #[error("secret store backend error: {0}")]
    Backend(String),
    #[error("secret key is not usable: {0}")]
    InvalidKey(String),
    #[error("secret store io error: {0}")]
    Io(#[from] std::io::Error),
}

/// Builds a namespaced secret key such as `goofs/twitch/default/token`.
pub fn secret_key(namespace: &str, owner: &str, name: &str) -> String {
    let mut parts = Vec::with_capacity(3);
    for part in [namespace, owner, name] {
        let trimmed = part.trim_matches('/');
        if !trimmed.is_empty() {
            parts.push(trimmed);
        }
    }
    parts.join("/")
}

/// Checks a key against the bounds the platform stores accept.
pub fn validate_secret_key(key: &str) -> Result<(), SecretStoreError> {
    if key.is_empty() {
        return Err(SecretStoreError::InvalidKey(
            "a secret key must not be empty".to_string(),
        ));
    }
    if key.len() > MAX_SECRET_KEY_LEN {
        return Err(SecretStoreError::InvalidKey(format!(
            "a secret key is at most {MAX_SECRET_KEY_LEN} bytes"
        )));
    }
    let allowed = key
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':' | '/'));
    if !allowed {
        return Err(SecretStoreError::InvalidKey(
            "a secret key uses letters, digits and - _ . : / only".to_string(),
        ));
    }
    Ok(())
}

/// Storage for credentials. Secrets never reach the database, the logs or the sidecar.
pub trait SecretStore: Send + Sync {
    /// Stores a secret under a key, replacing any previous value.
    fn set(&self, key: &str, secret: &str) -> Result<(), SecretStoreError>;
    /// Reads a secret, or `None` when the key is unknown.
    fn get(&self, key: &str) -> Result<Option<String>, SecretStoreError>;
    /// Removes a secret and reports whether one was stored.
    fn delete(&self, key: &str) -> Result<bool, SecretStoreError>;
    /// Lists the stored keys.
    fn keys(&self) -> Result<Vec<String>, SecretStoreError>;
}

/// Reads a JSON encoded secret.
pub fn read_json<T: DeserializeOwned>(
    store: &dyn SecretStore,
    key: &str,
) -> Result<Option<T>, SecretStoreError> {
    let Some(raw) = store.get(key)? else {
        return Ok(None);
    };
    serde_json::from_str(&raw).map(Some).map_err(|error| {
        SecretStoreError::Backend(format!("stored secret is not readable: {error}"))
    })
}

/// Writes a JSON encoded secret.
pub fn write_json<T: Serialize>(
    store: &dyn SecretStore,
    key: &str,
    value: &T,
) -> Result<(), SecretStoreError> {
    let raw = serde_json::to_string(value)
        .map_err(|error| SecretStoreError::Backend(format!("secret is not encodable: {error}")))?;
    store.set(key, &raw)
}

/// The OS keychain store used in release builds.
#[derive(Debug, Clone)]
pub struct KeychainSecretStore {
    service: String,
}

impl KeychainSecretStore {
    /// Creates a store bound to one service name.
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    /// The service name every entry of this store is filed under.
    pub fn service(&self) -> &str {
        &self.service
    }

    /// Whether the platform credential store can be used.
    pub fn available() -> bool {
        keyring::Entry::store_status().is_ok()
    }

    fn entry(&self, key: &str) -> Result<keyring::Entry, SecretStoreError> {
        validate_secret_key(key)?;
        keyring::Entry::new(&self.service, key).map_err(backend)
    }
}

impl SecretStore for KeychainSecretStore {
    fn set(&self, key: &str, secret: &str) -> Result<(), SecretStoreError> {
        self.entry(key)?.set_password(secret).map_err(backend)
    }

    fn get(&self, key: &str) -> Result<Option<String>, SecretStoreError> {
        match self.entry(key)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(backend(error)),
        }
    }

    fn delete(&self, key: &str) -> Result<bool, SecretStoreError> {
        match self.entry(key)?.delete_credential() {
            Ok(()) => Ok(true),
            Err(keyring::Error::NoEntry) => Ok(false),
            Err(error) => Err(backend(error)),
        }
    }

    fn keys(&self) -> Result<Vec<String>, SecretStoreError> {
        Err(SecretStoreError::Unavailable(
            "the OS keychain cannot enumerate entries".to_string(),
        ))
    }
}

/// A file store inside the profile; used by the test mode and as the fallback.
pub struct FileSecretStore {
    path: PathBuf,
    state: Mutex<BTreeMap<String, String>>,
}

impl std::fmt::Debug for FileSecretStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let keys = self
            .state
            .lock()
            .map(|state| state.len())
            .unwrap_or_default();
        f.debug_struct("FileSecretStore")
            .field("path", &self.path)
            .field("keys", &keys)
            .finish()
    }
}

impl FileSecretStore {
    /// Opens the store, loading any secrets already present.
    pub fn new(path: PathBuf) -> Self {
        let state = load_secrets(&path).unwrap_or_default();
        Self {
            path,
            state: Mutex::new(state),
        }
    }

    /// Path of the secret file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn persist(&self, state: &BTreeMap<String, String>) -> Result<(), SecretStoreError> {
        let file = SecretFile {
            secrets: state.clone(),
        };
        let payload = serde_json::to_vec_pretty(&file)
            .map_err(|error| SecretStoreError::Backend(error.to_string()))?;
        write_private(&self.path, &payload)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, String>> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SecretStore for FileSecretStore {
    fn set(&self, key: &str, secret: &str) -> Result<(), SecretStoreError> {
        validate_secret_key(key)?;
        let mut state = self.lock();
        state.insert(key.to_string(), secret.to_string());
        self.persist(&state)
    }

    fn get(&self, key: &str) -> Result<Option<String>, SecretStoreError> {
        validate_secret_key(key)?;
        Ok(self.lock().get(key).cloned())
    }

    fn delete(&self, key: &str) -> Result<bool, SecretStoreError> {
        validate_secret_key(key)?;
        let mut state = self.lock();
        let removed = state.remove(key).is_some();
        if removed {
            self.persist(&state)?;
        }
        Ok(removed)
    }

    fn keys(&self) -> Result<Vec<String>, SecretStoreError> {
        Ok(self.lock().keys().cloned().collect())
    }
}

/// A store that keeps secrets in memory only; used by previews and tests.
#[derive(Default)]
pub struct MemorySecretStore {
    state: Mutex<BTreeMap<String, String>>,
}

impl std::fmt::Debug for MemorySecretStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let keys = self
            .state
            .lock()
            .map(|state| state.len())
            .unwrap_or_default();
        f.debug_struct("MemorySecretStore")
            .field("keys", &keys)
            .finish()
    }
}

impl MemorySecretStore {
    /// Creates an empty store.
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of stored secrets.
    pub fn len(&self) -> usize {
        self.state
            .lock()
            .map(|state| state.len())
            .unwrap_or_default()
    }

    /// Whether the store holds no secret.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, String>> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl SecretStore for MemorySecretStore {
    fn set(&self, key: &str, secret: &str) -> Result<(), SecretStoreError> {
        validate_secret_key(key)?;
        self.lock().insert(key.to_string(), secret.to_string());
        Ok(())
    }

    fn get(&self, key: &str) -> Result<Option<String>, SecretStoreError> {
        validate_secret_key(key)?;
        Ok(self.lock().get(key).cloned())
    }

    fn delete(&self, key: &str) -> Result<bool, SecretStoreError> {
        validate_secret_key(key)?;
        Ok(self.lock().remove(key).is_some())
    }

    fn keys(&self) -> Result<Vec<String>, SecretStoreError> {
        Ok(self.lock().keys().cloned().collect())
    }
}

/// Maps a platform error to a store error without copying secret bytes into the message.
fn backend(error: keyring::Error) -> SecretStoreError {
    match error {
        keyring::Error::NoEntry => {
            SecretStoreError::Backend("no credential is stored for this key".to_string())
        }
        keyring::Error::NoDefaultStore => SecretStoreError::Unavailable(
            "the platform credential store could not be initialized".to_string(),
        ),
        keyring::Error::NoStorageAccess(inner) => SecretStoreError::Unavailable(format!(
            "the platform storage is not accessible: {inner}"
        )),
        keyring::Error::NotSupportedByStore(reason) => {
            SecretStoreError::Unavailable(format!("the platform store cannot do this: {reason}"))
        }
        keyring::Error::PlatformFailure(inner) => {
            SecretStoreError::Backend(format!("the platform store failed: {inner}"))
        }
        keyring::Error::TooLong(attribute, limit) => SecretStoreError::InvalidKey(format!(
            "{attribute} is longer than the platform limit of {limit}"
        )),
        keyring::Error::Invalid(attribute, _) => SecretStoreError::InvalidKey(format!(
            "{attribute} is not accepted by the platform store"
        )),
        keyring::Error::BadEncoding(_) | keyring::Error::BadDataFormat(_, _) => {
            SecretStoreError::Backend("the stored credential is not readable".to_string())
        }
        keyring::Error::Ambiguous(entries) => {
            SecretStoreError::Backend(format!("{} credentials match this key", entries.len()))
        }
        keyring::Error::BadStoreFormat(reason) => {
            SecretStoreError::Backend(format!("the platform store is malformed: {reason}"))
        }
        other => SecretStoreError::Backend(format!("the platform store failed: {other}")),
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct SecretFile {
    secrets: BTreeMap<String, String>,
}

fn load_secrets(path: &Path) -> Result<BTreeMap<String, String>, SecretStoreError> {
    if !path.exists() {
        return Ok(BTreeMap::new());
    }
    let raw = std::fs::read(path)?;
    if let Ok(file) = serde_json::from_slice::<SecretFile>(&raw) {
        return Ok(file.secrets);
    }
    serde_json::from_slice::<BTreeMap<String, String>>(&raw)
        .map_err(|error| SecretStoreError::Backend(error.to_string()))
}

/// Writes the secret file with owner-only permissions.
fn write_private(path: &Path, bytes: &[u8]) -> Result<(), SecretStoreError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(bytes)?;
        file.flush()?;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, bytes)?;
    }
    Ok(())
}
