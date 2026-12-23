//! Hashing, HMAC, key derivation, canonical JSON and Ed25519 helpers shared by every module.

use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde_json::Value;
use sha2::{Digest, Sha256};
use thiserror::Error;

/// Seed of the deterministic test signing key. It signs test fixtures only.
pub const TEST_SIGNING_SEED: &[u8] = b"goofs-factory-test-signing-key-v1";

/// Failures of the key and signature helpers.
#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("cannot read the signing key at {path}: {source}")]
    Read {
        path: String,
        source: std::io::Error,
    },
    #[error("the signing key at {path} is not 32 or 64 hex-encoded bytes")]
    Format { path: String },
}

/// SHA-256 of `bytes`.
pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    let digest = Sha256::digest(bytes);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    out
}

/// Lowercase hex SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(sha256(bytes))
}

/// Base64url (no padding) SHA-256 of `bytes`, the PKCE code challenge form.
pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(sha256(verifier.as_bytes()))
}

/// HMAC-SHA256 (RFC 2104).
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut block = [0u8; 64];
    if key.len() > 64 {
        block[..32].copy_from_slice(&sha256(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(block.map(|byte| byte ^ 0x36));
    inner.update(message);
    let inner = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(block.map(|byte| byte ^ 0x5c));
    outer.update(inner);
    let mut out = [0u8; 32];
    out.copy_from_slice(&outer.finalize());
    out
}

/// PBKDF2-HMAC-SHA256 (RFC 8018) with a 32-byte output.
pub fn pbkdf2_sha256(password: &[u8], salt: &[u8], iterations: u32) -> [u8; 32] {
    let mut first = Vec::with_capacity(salt.len() + 4);
    first.extend_from_slice(salt);
    first.extend_from_slice(&1u32.to_be_bytes());
    let mut previous = hmac_sha256(password, &first);
    let mut result = previous;
    for _ in 1..iterations.max(1) {
        previous = hmac_sha256(password, &previous);
        for (slot, byte) in result.iter_mut().zip(previous) {
            *slot ^= byte;
        }
    }
    result
}

/// Compares two byte strings without leaking their contents through timing.
pub fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter()
        .zip(right)
        .fold(0u8, |acc, (a, b)| acc | (a ^ b))
        == 0
}

/// A 32-byte random token as 64 lowercase hex characters.
pub fn random_token() -> String {
    hex::encode(rand::random::<[u8; 32]>())
}

/// Canonical JSON: object keys sorted, no insignificant whitespace.
pub fn canonical_json(value: &Value) -> String {
    let mut out = String::new();
    write_canonical(value, &mut out);
    out
}

fn write_canonical(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Value::Number(number) => out.push_str(&number.to_string()),
        Value::String(text) => out.push_str(&Value::String(text.clone()).to_string()),
        Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                write_canonical(item, out);
            }
            out.push(']');
        }
        Value::Object(entries) => {
            let mut keys: Vec<&String> = entries.keys().collect();
            keys.sort();
            out.push('{');
            for (index, key) in keys.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                out.push_str(&Value::String((*key).clone()).to_string());
                out.push(':');
                write_canonical(&entries[*key], out);
            }
            out.push('}');
        }
    }
}

/// Loads a signing key from a text file holding 64 hex characters (seed) or 128 (seed + public).
pub fn load_signing_key(path: &Path) -> Result<SigningKey, CryptoError> {
    let text = std::fs::read_to_string(path).map_err(|source| CryptoError::Read {
        path: path.display().to_string(),
        source,
    })?;
    let trimmed = text.trim();
    let hex_text = trimmed.strip_prefix("ed25519:").unwrap_or(trimmed);
    let bytes = hex::decode(hex_text).map_err(|_| CryptoError::Format {
        path: path.display().to_string(),
    })?;
    match bytes.len() {
        32 => {
            let mut seed = [0u8; 32];
            seed.copy_from_slice(&bytes);
            Ok(SigningKey::from_bytes(&seed))
        }
        64 => {
            let mut pair = [0u8; 64];
            pair.copy_from_slice(&bytes);
            SigningKey::from_keypair_bytes(&pair).map_err(|_| CryptoError::Format {
                path: path.display().to_string(),
            })
        }
        _ => Err(CryptoError::Format {
            path: path.display().to_string(),
        }),
    }
}

/// The deterministic test signing key.
pub fn test_signing_key() -> SigningKey {
    SigningKey::from_bytes(&sha256(TEST_SIGNING_SEED))
}

/// Lowercase hex Ed25519 signature of `message`.
pub fn sign_hex(key: &SigningKey, message: &[u8]) -> String {
    hex::encode(key.sign(message).to_bytes())
}

/// Verifies a lowercase hex Ed25519 signature.
pub fn verify_hex(key: &VerifyingKey, message: &[u8], signature_hex: &str) -> bool {
    let Ok(bytes) = hex::decode(signature_hex) else {
        return false;
    };
    let Ok(signature) = Signature::from_slice(&bytes) else {
        return false;
    };
    key.verify_strict(message, &signature).is_ok()
}
