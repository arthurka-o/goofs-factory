//! Fingerprints: tree hashes, the used host surface and the host surface it is checked against.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use goofs_protocol::{
    HostBindingDescriptor, HostBindingFingerprintInput, HostBindingLimits, HostBindingRetryPolicy,
    HostSurfaceManifest, IntegrationId, PermissionAction, UsedSurfaceFingerprint, UsedSurfaceToken,
};
use serde_json::Value;

use crate::contract::{canonical_json, fingerprint, fingerprint_bytes};

use super::error::{GoofError, GoofResult};

/// Every host binding id of the v1 surface.
pub const BINDING_IDS: [&str; 19] = [
    "chat.send",
    "twitch.chat.read",
    "twitch.chat.send",
    "twitch.stream.read",
    "twitch.events.read",
    "twitch.poll.manage",
    "twitch.prediction.manage",
    "twitch.points.manage",
    "tts.speak",
    "llm.complete",
    "obs.state.read",
    "obs.scene.switch",
    "obs.input.write",
    "obs.filter.write",
    "scene.draw",
    "audio.play",
    "state.read",
    "state.write",
    "controls.update",
];

/// Strips an optional `sha256:` prefix and lowercases a digest.
pub fn normalize_digest(value: &str) -> String {
    let trimmed = value.trim();
    trimmed
        .strip_prefix("sha256:")
        .unwrap_or(trimmed)
        .to_ascii_lowercase()
}

/// Whether a string is 64 hexadecimal characters.
pub fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// The fingerprint of one binding: its declared fingerprint inputs, canonical and sorted.
pub fn binding_fingerprint(descriptor: &HostBindingDescriptor) -> String {
    let mut inputs: Vec<(String, String)> = descriptor
        .fingerprint_inputs
        .iter()
        .map(|input| (input.name.clone(), input.value.clone()))
        .collect();
    inputs.sort();
    let payload = serde_json::to_value(inputs).unwrap_or(Value::Null);
    fingerprint_bytes(canonical_json(&payload).as_bytes())
}

/// Builds the used-surface fingerprint of a set of tokens.
pub fn used_surface(tokens: Vec<UsedSurfaceToken>) -> UsedSurfaceFingerprint {
    let mut tokens = tokens;
    tokens.sort_by(|left, right| left.binding_id.cmp(&right.binding_id));
    tokens.dedup_by(|left, right| left.binding_id == right.binding_id);
    let payload = serde_json::to_value(&tokens).unwrap_or(Value::Null);
    UsedSurfaceFingerprint {
        tokens,
        sha256: fingerprint(&payload),
    }
}

/// The result of checking a used surface against the host surface.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct SurfaceCheck {
    pub ok: bool,
    pub missing: Vec<String>,
    pub changed: Vec<String>,
    pub malformed: bool,
}

/// Checks that every binding a goof used still exists with the same fingerprint.
///
/// Additive bindings the goof never used do not change the result.
pub fn check_used_surface(
    used: &UsedSurfaceFingerprint,
    surface: &HostSurfaceManifest,
) -> SurfaceCheck {
    let expected = used_surface(used.tokens.clone());
    let malformed = expected.sha256 != normalize_digest(&used.sha256);
    let mut missing = Vec::new();
    let mut changed = Vec::new();
    for token in &used.tokens {
        match surface
            .bindings
            .iter()
            .find(|binding| binding.id == token.binding_id)
        {
            None => missing.push(token.binding_id.clone()),
            Some(descriptor) => {
                if binding_fingerprint(descriptor) != normalize_digest(&token.schema_fingerprint) {
                    changed.push(token.binding_id.clone());
                }
            }
        }
    }
    SurfaceCheck {
        ok: !malformed && missing.is_empty() && changed.is_empty(),
        missing,
        changed,
        malformed,
    }
}

/// The host bindings a source uses, found by a static scan of member chains.
///
/// The scan is early feedback for staleness detection; the runtime capability gate stays
/// authoritative for every call.
pub fn scan_used_bindings(source: &str) -> BTreeSet<String> {
    let mut used = BTreeSet::new();
    for chain in member_chains(source) {
        let last = chain.rsplit('.').next().unwrap_or_default();
        if last == "setState" {
            used.insert("state.write".to_string());
            continue;
        }
        let Some(remainder) = chain.strip_prefix("ctx.") else {
            if BINDING_IDS.contains(&chain.as_str()) {
                used.insert(chain.clone());
            }
            continue;
        };
        if BINDING_IDS.contains(&remainder) {
            used.insert(remainder.to_string());
        } else if remainder == "state" || remainder.starts_with("state.") {
            used.insert("state.read".to_string());
        } else if remainder == "controls" || remainder.starts_with("controls.") {
            used.insert("controls.update".to_string());
        }
    }
    used
}

#[derive(PartialEq)]
enum Token {
    Ident(String),
    Dot,
    Other,
    Space,
}

/// The member chains of a source: `ctx.llm.complete` and the like.
///
/// Whitespace is transparent, so a chain may span a line break; punctuation ends it.
fn member_chains(source: &str) -> Vec<String> {
    let mut chains: Vec<String> = Vec::new();
    let mut pending: Option<String> = None;
    let mut after_dot = false;
    for token in tokenize(source) {
        match token {
            Token::Ident(name) => {
                if after_dot && let Some(chain) = pending.as_mut() {
                    chain.push('.');
                    chain.push_str(&name);
                    after_dot = false;
                    continue;
                }
                if let Some(chain) = pending.take() {
                    chains.push(chain);
                }
                pending = Some(name);
            }
            Token::Dot => {
                if pending.is_some() {
                    after_dot = true;
                }
            }
            Token::Space => {}
            Token::Other => {
                if let Some(chain) = pending.take() {
                    chains.push(chain);
                }
                after_dot = false;
            }
        }
    }
    if let Some(chain) = pending {
        chains.push(chain);
    }
    chains
}

fn tokenize(source: &str) -> Vec<Token> {
    let bytes = source.as_bytes();
    let mut tokens: Vec<Token> = Vec::new();
    let mut index = 0usize;
    while index < bytes.len() {
        let byte = bytes[index];
        match byte {
            b'/' if index + 1 < bytes.len() && bytes[index + 1] == b'/' => {
                while index < bytes.len() && bytes[index] != b'\n' {
                    index += 1;
                }
            }
            b'/' if index + 1 < bytes.len() && bytes[index + 1] == b'*' => {
                index += 2;
                while index + 1 < bytes.len() && !(bytes[index] == b'*' && bytes[index + 1] == b'/')
                {
                    index += 1;
                }
                index += 2;
            }
            b'"' | b'\'' | b'`' => {
                let quote = byte;
                index += 1;
                while index < bytes.len() && bytes[index] != quote {
                    if bytes[index] == b'\\' {
                        index += 1;
                    }
                    index += 1;
                }
                index += 1;
                tokens.push(Token::Other);
            }
            b'.' if index + 1 < bytes.len() && bytes[index + 1].is_ascii_digit() => {
                while index < bytes.len() && (bytes[index].is_ascii_digit() || bytes[index] == b'.')
                {
                    index += 1;
                }
                tokens.push(Token::Other);
            }
            b'?' if index + 1 < bytes.len() && bytes[index + 1] == b'.' => {
                tokens.push(Token::Dot);
                index += 2;
            }
            b'.' => {
                tokens.push(Token::Dot);
                index += 1;
            }
            _ if byte.is_ascii_alphabetic() || byte == b'_' || byte == b'$' => {
                let start = index;
                while index < bytes.len()
                    && (bytes[index].is_ascii_alphanumeric()
                        || bytes[index] == b'_'
                        || bytes[index] == b'$')
                {
                    index += 1;
                }
                tokens.push(Token::Ident(source[start..index].to_string()));
            }
            _ => {
                tokens.push(if byte.is_ascii_whitespace() {
                    Token::Space
                } else {
                    Token::Other
                });
                index += 1;
            }
        }
    }
    tokens
}

/// The used surface of a source against a host surface.
pub fn used_surface_of(source: &str, surface: &HostSurfaceManifest) -> UsedSurfaceFingerprint {
    used_surface_of_ids(scan_used_bindings(source), surface)
}

/// The used surface of a set of binding ids against a host surface.
pub fn used_surface_of_ids(
    ids: impl IntoIterator<Item = String>,
    surface: &HostSurfaceManifest,
) -> UsedSurfaceFingerprint {
    let tokens = ids
        .into_iter()
        .filter_map(|binding_id| {
            surface
                .bindings
                .iter()
                .find(|binding| binding.id == binding_id)
                .map(|binding| UsedSurfaceToken {
                    binding_id,
                    schema_fingerprint: binding_fingerprint(binding),
                })
        })
        .collect();
    used_surface(tokens)
}

/// A source of the host surface manifest.
pub trait HostSurfaceSource: Send + Sync {
    /// The current host surface.
    fn surface(&self) -> HostSurfaceManifest;
}

/// A host surface held in memory or loaded once from a file.
#[derive(Debug, Clone)]
pub struct StaticHostSurface {
    manifest: HostSurfaceManifest,
}

impl StaticHostSurface {
    /// Wraps a manifest.
    pub fn new(manifest: HostSurfaceManifest) -> Self {
        Self { manifest }
    }

    /// Loads a manifest from a JSON file.
    pub fn from_file(path: &Path) -> GoofResult<Self> {
        let bytes = super::fsutil::read_bounded(path, super::fsutil::MAX_FILE_BYTES)?;
        let manifest: HostSurfaceManifest = serde_json::from_slice(&bytes).map_err(|error| {
            GoofError::new("invalid_host_surface", error.to_string())
                .with_path(path.display().to_string())
        })?;
        manifest.validate()?;
        Ok(Self { manifest })
    }

    /// The built-in surface: one binding per permission action of the v1 contract.
    pub fn builtin() -> Self {
        Self {
            manifest: builtin_surface(),
        }
    }
}

impl HostSurfaceSource for StaticHostSurface {
    fn surface(&self) -> HostSurfaceManifest {
        self.manifest.clone()
    }
}

/// Resolves the host surface: the manifest the host registry writes into the profile resources,
/// otherwise the built-in surface.
pub fn resolve_surface(resources: &Path) -> Arc<dyn HostSurfaceSource> {
    let path: PathBuf = resources.join("host-surface.json");
    match StaticHostSurface::from_file(&path) {
        Ok(surface) => Arc::new(surface),
        Err(error) => {
            tracing::debug!(%error, "using the built-in host surface");
            Arc::new(StaticHostSurface::builtin())
        }
    }
}

fn integration_of(binding_id: &str) -> IntegrationId {
    match binding_id.split('.').next().unwrap_or("host") {
        "chat" => IntegrationId::Chat,
        "twitch" => IntegrationId::Twitch,
        "tts" => IntegrationId::Tts,
        "llm" => IntegrationId::Llm,
        "obs" => IntegrationId::Obs,
        "scene" => IntegrationId::Scene,
        "audio" => IntegrationId::Audio,
        _ => IntegrationId::Host,
    }
}

/// The built-in host surface of the v1 contract.
pub fn builtin_surface() -> HostSurfaceManifest {
    let mut bindings = Vec::new();
    let mut actions = Vec::new();
    for id in BINDING_IDS {
        let Ok(action) = serde_json::from_value::<PermissionAction>(Value::String(id.to_string()))
        else {
            continue;
        };
        actions.push(action);
        bindings.push(HostBindingDescriptor {
            id: id.to_string(),
            integration: integration_of(id),
            action,
            resource_pattern: "*".to_string(),
            args_schema_ref: format!("goofs://host/{id}/args"),
            result_schema_ref: format!("goofs://host/{id}/result"),
            limits: HostBindingLimits {
                max_bytes: 65_536,
                max_items: 1_024,
                timeout_ms: 30_000,
                rate_per_minute: 600,
            },
            cancellable: true,
            retry_policy: HostBindingRetryPolicy {
                max_attempts: 2,
                backoff_ms: 250,
                retryable_tags: vec!["rate_limited".to_string(), "unavailable".to_string()],
            },
            fingerprint_inputs: vec![
                HostBindingFingerprintInput {
                    name: "args".to_string(),
                    value: format!("goofs://host/{id}/args"),
                },
                HostBindingFingerprintInput {
                    name: "result".to_string(),
                    value: format!("goofs://host/{id}/result"),
                },
                HostBindingFingerprintInput {
                    name: "limits".to_string(),
                    value: "bytes=65536;items=1024;timeoutMs=30000;ratePerMinute=600".to_string(),
                },
            ],
        });
    }
    let payload = serde_json::to_value(&bindings).unwrap_or(Value::Null);
    HostSurfaceManifest {
        bindings,
        permission_actions: actions,
        fingerprint: fingerprint(&payload),
    }
}
