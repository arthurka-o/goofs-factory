//! The workspace snapshots of a session step: what a file held before it changed, and how to undo it.

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::storage::{Storage, WorkspaceSnapshotRecord, now_ms};

use super::error::{AgentError, AgentResult};
use super::tools::WorkspaceTools;

/// The digest stored for a path that did not exist before the change.
pub const MISSING_DIGEST: &str = "<missing>";

/// What changed between the last snapshot and the file on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffReport {
    pub path: String,
    /// The digest the snapshot holds.
    pub before_digest: Option<String>,
    /// The digest the file holds now.
    pub after_digest: Option<String>,
    pub added: Vec<String>,
    pub removed: Vec<String>,
    pub changed: bool,
    /// The diff was cut because the file is too long.
    pub truncated: bool,
}

impl DiffReport {
    /// The JSON shape the UI shows.
    pub fn to_json(&self) -> serde_json::Value {
        json!({
            "path": self.path,
            "beforeDigest": self.before_digest,
            "afterDigest": self.after_digest,
            "added": self.added,
            "removed": self.removed,
            "changed": self.changed,
            "truncated": self.truncated,
        })
    }
}

/// What an undo did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UndoOutcome {
    pub path: String,
    pub restored: bool,
    pub digest: Option<String>,
    pub message: String,
}

/// The snapshots of the workspace files.
#[derive(Clone)]
pub struct SnapshotStore {
    storage: Storage,
}

impl SnapshotStore {
    /// Builds the store over the database.
    pub fn new(storage: Storage) -> Self {
        Self { storage }
    }

    /// Stores the content a file holds now.
    pub fn capture(&self, path: &str, bytes: &[u8]) -> AgentResult<String> {
        let digest = crate::contract::fingerprint_bytes(bytes);
        self.storage
            .insert_workspace_snapshot(&WorkspaceSnapshotRecord {
                id: uuid::Uuid::new_v4().to_string(),
                path: path.to_string(),
                digest: digest.clone(),
                content: bytes.to_vec(),
                created_at: now_ms(),
            })?;
        Ok(digest)
    }

    /// Stores the content a path holds now; a path that does not exist records a missing marker.
    pub fn capture_file(&self, tools: &WorkspaceTools, path: &str) -> AgentResult<Option<String>> {
        let resolved = tools.resolve(path)?;
        let meta = match std::fs::symlink_metadata(&resolved) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let digest = self.capture_missing(path)?;
                return Ok(Some(digest));
            }
            Err(error) => return Err(error.into()),
        };
        if !meta.is_file() {
            return Ok(None);
        }
        let bytes = tools.read(path)?;
        Ok(Some(self.capture(path, &bytes)?))
    }

    /// Records that the path did not exist before the change.
    pub fn capture_missing(&self, path: &str) -> AgentResult<String> {
        self.storage
            .insert_workspace_snapshot(&WorkspaceSnapshotRecord {
                id: uuid::Uuid::new_v4().to_string(),
                path: path.to_string(),
                digest: MISSING_DIGEST.to_string(),
                content: Vec::new(),
                created_at: now_ms(),
            })?;
        Ok(MISSING_DIGEST.to_string())
    }

    /// The snapshots of one path, oldest first.
    pub fn list(&self, path: &str) -> AgentResult<Vec<WorkspaceSnapshotRecord>> {
        Ok(self.storage.workspace_snapshots(path)?)
    }

    /// The newest snapshot of one path.
    pub fn latest(&self, path: &str) -> AgentResult<Option<WorkspaceSnapshotRecord>> {
        Ok(self.list(path)?.pop())
    }

    /// The newest snapshot of one path that does not hold the current content.
    pub fn previous(
        &self,
        path: &str,
        current: Option<&str>,
    ) -> AgentResult<Option<WorkspaceSnapshotRecord>> {
        Ok(self
            .list(path)?
            .into_iter()
            .rev()
            .find(|record| Some(record.digest.as_str()) != current))
    }

    /// The diff between the newest snapshot and the file on disk.
    pub fn diff(&self, tools: &WorkspaceTools, path: &str) -> AgentResult<DiffReport> {
        let snapshot = self.latest(path)?;
        let current = tools.path_digest(path)?;
        let after = tools.read(path).unwrap_or_default();
        let before = snapshot
            .as_ref()
            .map(|record| record.content.clone())
            .unwrap_or_default();
        let (added, removed, truncated) = line_diff(&before, &after);
        let before_digest = snapshot.and_then(|record| {
            if record.digest == MISSING_DIGEST {
                None
            } else {
                Some(record.digest)
            }
        });
        Ok(DiffReport {
            path: path.to_string(),
            before_digest,
            after_digest: current,
            added,
            removed,
            changed: before != after,
            truncated,
        })
    }

    /// Restores the content of the newest snapshot that differs from the file on disk.
    pub fn undo(&self, tools: &WorkspaceTools, path: &str) -> AgentResult<UndoOutcome> {
        let current = tools.path_digest(path)?;
        let Some(record) = self.previous(path, current.as_deref())? else {
            return Ok(UndoOutcome {
                path: path.to_string(),
                restored: false,
                digest: current,
                message: "there is nothing to undo for this path".to_string(),
            });
        };
        if record.digest == MISSING_DIGEST {
            if current.is_none() {
                return Ok(UndoOutcome {
                    path: path.to_string(),
                    restored: false,
                    digest: None,
                    message: "there is nothing to undo for this path".to_string(),
                });
            }
            let resolved = tools.resolve(path)?;
            if std::fs::symlink_metadata(&resolved)
                .map(|meta| meta.is_file())
                .unwrap_or(false)
            {
                std::fs::remove_file(&resolved)?;
            }
            return Ok(UndoOutcome {
                path: path.to_string(),
                restored: true,
                digest: None,
                message: "the created file was removed".to_string(),
            });
        }
        tools.write(path, &record.content)?;
        Ok(UndoOutcome {
            path: path.to_string(),
            restored: true,
            digest: Some(record.digest),
            message: "the file was restored from its snapshot".to_string(),
        })
    }
}

/// The longest file the diff compares line by line.
const MAX_DIFF_LINES: usize = 5_000;

/// Compares two texts line by line; the common head and tail are cut away first.
fn line_diff(before: &[u8], after: &[u8]) -> (Vec<String>, Vec<String>, bool) {
    let before_lines = split_lines(before);
    let after_lines = split_lines(after);
    if before_lines.len() > MAX_DIFF_LINES || after_lines.len() > MAX_DIFF_LINES {
        return (Vec::new(), Vec::new(), true);
    }
    let mut head = 0usize;
    while head < before_lines.len()
        && head < after_lines.len()
        && before_lines[head] == after_lines[head]
    {
        head += 1;
    }
    let mut tail = 0usize;
    while tail < before_lines.len() - head
        && tail < after_lines.len() - head
        && before_lines[before_lines.len() - 1 - tail] == after_lines[after_lines.len() - 1 - tail]
    {
        tail += 1;
    }
    let removed = before_lines[head..before_lines.len() - tail].to_vec();
    let added = after_lines[head..after_lines.len() - tail].to_vec();
    (added, removed, false)
}

fn split_lines(bytes: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(str::to_string)
        .collect()
}

/// The digest of a file that does not exist.
pub fn missing_digest() -> Option<String> {
    None
}

/// The error of a path the agent may not reach.
pub fn denied(path: &str) -> AgentError {
    AgentError::new("path_denied", "the path is not part of the agent workspace")
        .with_path(path.to_string())
}
