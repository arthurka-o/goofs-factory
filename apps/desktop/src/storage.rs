//! Local SQLite storage. See [`Storage::open`] for profile initialization and upgrades.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;

mod migrations;

/// Failures raised by the storage layer.
#[derive(Debug, Error)]
pub enum StorageError {
    #[error("storage database error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error(
        "could not adopt unversioned SQLite profile: {source}; back up the profile before retrying"
    )]
    Adoption { source: rusqlite::Error },
    #[error(
        "SQLite migration {version} failed: {source}. Close the app and back up the profile before retrying."
    )]
    Migration {
        version: usize,
        source: rusqlite::Error,
    },
    #[error(
        "unsupported SQLite profile version {found} (supported: 0–{latest}); open this profile with a compatible Goofs Factory release"
    )]
    UnsupportedVersion { found: i64, latest: usize },
    #[error(
        "invalid SQLite profile schema: {0}; back up the profile and restore a known-good copy"
    )]
    InvalidSchema(String),
    #[error("storage payload error: {0}")]
    Payload(#[from] serde_json::Error),
    #[error("storage lock poisoned")]
    LockPoisoned,
    #[error("storage io error: {0}")]
    Io(#[from] std::io::Error),
}

/// Result alias for storage calls.
pub type StorageResult<T> = Result<T, StorageError>;

/// Milliseconds since the unix epoch.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// A live instance of a goof.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstanceRecord {
    pub id: String,
    pub goof_id: String,
    pub name: String,
    pub status: String,
    pub state_json: String,
    pub state_fingerprint: String,
    pub created_at: i64,
    pub updated_at: i64,
}

impl InstanceRecord {
    // A persisted running flag requests recovery. Only an active runner can confirm that it succeeded.
    pub(crate) fn inactive_status(&self) -> &str {
        if self.status == "running" {
            "stopped"
        } else {
            &self.status
        }
    }
}

/// Durable state of an instance, revisioned.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DurableStateRecord {
    pub instance_id: String,
    pub goof_id: String,
    pub state_json: String,
    pub fingerprint: String,
    pub revision: i64,
    pub updated_at: i64,
}

/// Workspace copy of a goof, with its lineage.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GoofWorkspaceRecord {
    pub goof_id: String,
    pub version: String,
    pub digest: String,
    pub lineage: Option<String>,
    pub path: String,
    pub updated_at: i64,
}

/// A generation or edit job tracked by the host.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobRecord {
    pub id: String,
    pub goof_id: String,
    pub kind: String,
    pub status: String,
    pub request_json: String,
    pub result_json: Option<String>,
    pub error_json: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// An approved scenario of a goof.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScenarioRecord {
    pub id: String,
    pub goof_id: String,
    pub name: String,
    pub definition_json: String,
    pub updated_at: i64,
}

/// A durable goof creation job.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreationJobRecord {
    pub id: String,
    pub draft_id: String,
    pub goof_id: Option<String>,
    pub stage: String,
    pub contract_revision: i64,
    pub request_json: String,
    pub contract_json: Option<String>,
    pub result_json: Option<String>,
    pub error_json: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One append-only event of a creation job.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreationEventRecord {
    pub job_id: String,
    pub seq: i64,
    pub kind: String,
    pub payload_json: String,
    pub created_at: i64,
}

/// One append-only metric or trace step of an agent session.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentStepRecord {
    pub session_id: String,
    pub seq: i64,
    pub kind: String,
    pub payload_json: String,
    pub created_at: i64,
}

/// An accepted contract snapshot of one goof version.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GoofContractRecord {
    pub goof_id: String,
    pub version: String,
    pub revision: i64,
    pub contract_json: String,
    pub acceptance_digest: Option<String>,
    pub acceptance_source: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// A same-build checkpoint of an instance.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckpointRecord {
    pub id: String,
    pub instance_id: String,
    pub goof_id: String,
    pub build_id: String,
    pub parent_id: Option<String>,
    pub snapshot: Vec<u8>,
    pub fingerprint: String,
    pub created_at: i64,
}

/// An in-app agent session.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionRecord {
    pub id: String,
    pub kind: String,
    pub title: Option<String>,
    pub status: String,
    pub model: Option<String>,
    pub goof_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// One message of a session.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MessageRecord {
    pub calls_json: Option<String>,
    pub call_id: Option<String>,
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub created_at: i64,
}

/// A workspace snapshot taken for a session step.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CodeModeSnapshotRecord {
    pub id: String,
    pub session_id: String,
    pub label: String,
    pub files_json: String,
    pub created_at: i64,
}

/// A recorded approval decision.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApprovalRecord {
    pub id: String,
    pub session_id: Option<String>,
    pub action: String,
    pub resource: String,
    pub effect: String,
    pub decision: String,
    pub decided_by: Option<String>,
    pub decided_at: i64,
}

/// A hash-bound consent for a subject.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsentRecord {
    pub id: String,
    pub subject_type: String,
    pub subject_id: String,
    pub digest: String,
    pub action: String,
    pub resource: String,
    pub effect: String,
    pub granted_at: i64,
}

/// An installed extension pack.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtensionInstallRecord {
    pub id: String,
    pub version: String,
    pub tree_sha256: String,
    pub capabilities_json: String,
    pub installed_at: i64,
}

/// A confirmed OBS write kept for revert.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsRevertRecord {
    pub id: String,
    pub instance_id: String,
    pub target: String,
    pub operation: String,
    pub before_json: String,
    pub after_json: Option<String>,
    pub reverted: bool,
    pub created_at: i64,
}

fn obs_revert_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ObsRevertRecord> {
    Ok(ObsRevertRecord {
        id: row.get(0)?,
        instance_id: row.get(1)?,
        target: row.get(2)?,
        operation: row.get(3)?,
        before_json: row.get(4)?,
        after_json: row.get(5)?,
        reverted: row.get::<_, i64>(6)? != 0,
        created_at: row.get(7)?,
    })
}

/// A cached library artifact.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryEntryRecord {
    pub id: String,
    pub channel: String,
    pub version: String,
    pub digest: String,
    pub body: Vec<u8>,
    pub fetched_at: i64,
}

/// A local usage ledger entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageRecord {
    pub id: String,
    pub vendor: String,
    pub account: String,
    pub operation: String,
    pub units: f64,
    pub kind: String,
    pub idempotency_key: String,
    pub created_at: i64,
}

/// Twitch token metadata; the secret itself lives in the keychain.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TwitchTokenMeta {
    pub identity: String,
    pub scopes: String,
    pub expires_at: i64,
    pub updated_at: i64,
}

/// A snapshot of a workspace file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkspaceSnapshotRecord {
    pub id: String,
    pub path: String,
    pub digest: String,
    pub content: Vec<u8>,
    pub created_at: i64,
}

fn approval_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ApprovalRecord> {
    Ok(ApprovalRecord {
        id: row.get(0)?,
        session_id: row.get(1)?,
        action: row.get(2)?,
        resource: row.get(3)?,
        effect: row.get(4)?,
        decision: row.get(5)?,
        decided_by: row.get(6)?,
        decided_at: row.get(7)?,
    })
}

/// The local database: one file, one writer.
#[derive(Clone)]
pub struct Storage {
    conn: Arc<Mutex<Connection>>,
    path: PathBuf,
}

impl std::fmt::Debug for Storage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Storage").field("path", &self.path).finish()
    }
}

impl Storage {
    /// Opens a new or existing profile database.
    pub fn open(path: &Path) -> StorageResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        migrations::run(&mut conn)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: path.to_path_buf(),
        })
    }

    /// Opens an in-memory database; used by the deterministic test host.
    pub fn open_in_memory() -> StorageResult<Self> {
        let mut conn = Connection::open_in_memory()?;
        migrations::run(&mut conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: PathBuf::from(":memory:"),
        })
    }

    /// Path of the database file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn conn(&self) -> MutexGuard<'_, Connection> {
        self.conn.lock().expect("storage mutex poisoned")
    }

    /// Runs a closure with the single writer connection.
    pub fn with_writer<T>(
        &self,
        f: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> StorageResult<T> {
        let conn = self.conn();
        Ok(f(&conn)?)
    }

    /// Runs a closure inside one SQLite transaction.
    pub fn with_transaction<T>(
        &self,
        f: impl FnOnce(&Connection) -> StorageResult<T>,
    ) -> StorageResult<T> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let value = f(&tx)?;
        tx.commit()?;
        Ok(value)
    }

    pub(crate) fn write_profile<T>(
        &self,
        write: impl FnOnce(&ProfileWriter<'_>) -> StorageResult<T>,
    ) -> StorageResult<T> {
        self.with_transaction(|conn| write(&ProfileWriter(conn)))
    }

    /// Stores a setting value.
    pub fn set_setting(&self, key: &str, value: &str) -> StorageResult<()> {
        self.with_writer(|conn| upsert_setting(conn, key, value))
    }

    /// Reads a setting value.
    pub fn setting(&self, key: &str) -> StorageResult<Option<String>> {
        self.with_writer(|conn| ProfileWriter(conn).setting(key))
    }

    /// Lists every setting.
    pub fn settings(&self) -> StorageResult<Vec<(String, String)>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare("SELECT key, value FROM settings ORDER BY key")?;
            let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Inserts or updates an instance.
    pub fn upsert_instance(&self, record: &InstanceRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO instances (id, goof_id, name, status, state_json, state_fingerprint, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET goof_id = excluded.goof_id, name = excluded.name,
                    status = excluded.status, state_json = excluded.state_json,
                    state_fingerprint = excluded.state_fingerprint, updated_at = excluded.updated_at",
                params![
                    record.id,
                    record.goof_id,
                    record.name,
                    record.status,
                    record.state_json,
                    record.state_fingerprint,
                    record.created_at,
                    record.updated_at
                ],
            )?;
            Ok(())
        })
    }

    // A readiness check can outlast a start, a stop or a new save. Only mark the row we checked.
    pub(crate) fn set_checked_status(
        &self,
        before: &InstanceRecord,
        status: &str,
    ) -> StorageResult<bool> {
        self.with_writer(|conn| {
            let changed = conn.execute(
                "UPDATE instances SET status = ?1, updated_at = ?2
                 WHERE id = ?3 AND goof_id = ?4 AND status = ?5 AND updated_at = ?6 AND created_at = ?7",
                params![status, now_ms(), before.id, before.goof_id, before.status, before.updated_at, before.created_at],
            )?;
            Ok(changed != 0)
        })
    }

    /// Reads one instance.
    pub fn instance(&self, id: &str) -> StorageResult<Option<InstanceRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, goof_id, name, status, state_json, state_fingerprint, created_at, updated_at
                 FROM instances WHERE id = ?1",
            )?;
            let record = stmt
                .query_row(params![id], |row| {
                    Ok(InstanceRecord {
                        id: row.get(0)?,
                        goof_id: row.get(1)?,
                        name: row.get(2)?,
                        status: row.get(3)?,
                        state_json: row.get(4)?,
                        state_fingerprint: row.get(5)?,
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                })
                .optional()?;
            Ok(record)
        })
    }

    /// Lists every instance.
    pub fn instances(&self) -> StorageResult<Vec<InstanceRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, goof_id, name, status, state_json, state_fingerprint, created_at, updated_at
                 FROM instances ORDER BY created_at, id",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(InstanceRecord {
                    id: row.get(0)?,
                    goof_id: row.get(1)?,
                    name: row.get(2)?,
                    status: row.get(3)?,
                    state_json: row.get(4)?,
                    state_fingerprint: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Deletes an instance and returns whether a row was removed.
    pub fn delete_instance(&self, id: &str) -> StorageResult<bool> {
        self.with_writer(|conn| {
            let removed = conn.execute("DELETE FROM instances WHERE id = ?1", params![id])?;
            Ok(removed > 0)
        })
    }

    /// Writes the durable state of an instance and bumps its revision.
    pub fn save_durable_state(
        &self,
        instance_id: &str,
        goof_id: &str,
        state: &Value,
        fingerprint: &str,
    ) -> StorageResult<()> {
        let state_json = serde_json::to_string(state)?;
        self.with_writer(|conn| {
            upsert_durable_state(conn, instance_id, goof_id, &state_json, fingerprint)
        })
    }

    /// Reads the durable state of an instance.
    pub fn durable_state(&self, instance_id: &str) -> StorageResult<Option<(Value, String, i64)>> {
        let row = self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT state_json, fingerprint, revision FROM durable_state WHERE instance_id = ?1",
            )?;
            stmt.query_row(params![instance_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })
            .optional()
        })?;
        match row {
            Some((state_json, fingerprint, revision)) => {
                let state = serde_json::from_str(&state_json)?;
                Ok(Some((state, fingerprint, revision)))
            }
            None => Ok(None),
        }
    }

    /// Records the workspace copy of a goof.
    pub fn upsert_goof_workspace(&self, record: &GoofWorkspaceRecord) -> StorageResult<()> {
        self.with_writer(|conn| ProfileWriter(conn).upsert_goof_workspace(record))
    }

    /// Reads the workspace copy of a goof.
    pub fn goof_workspace(&self, goof_id: &str) -> StorageResult<Option<GoofWorkspaceRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT goof_id, version, digest, lineage, path, updated_at FROM goof_workspace WHERE goof_id = ?1",
            )?;
            let record = stmt
                .query_row(params![goof_id], |row| {
                    Ok(GoofWorkspaceRecord {
                        goof_id: row.get(0)?,
                        version: row.get(1)?,
                        digest: row.get(2)?,
                        lineage: row.get(3)?,
                        path: row.get(4)?,
                        updated_at: row.get(5)?,
                    })
                })
                .optional()?;
            Ok(record)
        })
    }

    /// Removes the pin and installation permissions of one workspace copy together.
    pub fn delete_goof_workspace(&self, goof_id: &str, install_key: &str) -> StorageResult<()> {
        self.with_transaction(|conn| {
            conn.execute("DELETE FROM settings WHERE key = ?1", params![install_key])?;
            conn.execute(
                "DELETE FROM goof_workspace WHERE goof_id = ?1",
                params![goof_id],
            )?;
            Ok(())
        })
    }

    /// Inserts or updates a generation job.
    pub fn upsert_job(&self, record: &JobRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO generation_jobs (id, goof_id, kind, status, request_json, result_json, error_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET status = excluded.status, request_json = excluded.request_json,
                    result_json = excluded.result_json, error_json = excluded.error_json,
                    updated_at = excluded.updated_at",
                params![
                    record.id,
                    record.goof_id,
                    record.kind,
                    record.status,
                    record.request_json,
                    record.result_json,
                    record.error_json,
                    record.created_at,
                    record.updated_at
                ],
            )?;
            Ok(())
        })
    }

    /// Reads a generation job.
    pub fn job(&self, id: &str) -> StorageResult<Option<JobRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, goof_id, kind, status, request_json, result_json, error_json, created_at, updated_at
                 FROM generation_jobs WHERE id = ?1",
            )?;
            let record = stmt
                .query_row(params![id], |row| {
                    Ok(JobRecord {
                        id: row.get(0)?,
                        goof_id: row.get(1)?,
                        kind: row.get(2)?,
                        status: row.get(3)?,
                        request_json: row.get(4)?,
                        result_json: row.get(5)?,
                        error_json: row.get(6)?,
                        created_at: row.get(7)?,
                        updated_at: row.get(8)?,
                    })
                })
                .optional()?;
            Ok(record)
        })
    }

    /// Inserts or updates a creation job.
    pub fn upsert_creation_job(&self, record: &CreationJobRecord) -> StorageResult<()> {
        self.with_writer(|conn| write_creation_job(conn, record))
    }

    pub(crate) fn commit_creation_step(
        &self,
        record: &CreationJobRecord,
        kind: &str,
        payload_json: &str,
    ) -> StorageResult<()> {
        self.write_profile(|tx| tx.creation_step(record, kind, payload_json))
    }

    /// Reads a creation job.
    pub fn creation_job(&self, id: &str) -> StorageResult<Option<CreationJobRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, draft_id, goof_id, stage, contract_revision, request_json, contract_json, result_json, error_json, created_at, updated_at
                 FROM creation_jobs WHERE id = ?1",
            )?;
            let record = stmt
                .query_row(params![id], |row| {
                    Ok(CreationJobRecord {
                        id: row.get(0)?,
                        draft_id: row.get(1)?,
                        goof_id: row.get(2)?,
                        stage: row.get(3)?,
                        contract_revision: row.get(4)?,
                        request_json: row.get(5)?,
                        contract_json: row.get(6)?,
                        result_json: row.get(7)?,
                        error_json: row.get(8)?,
                        created_at: row.get(9)?,
                        updated_at: row.get(10)?,
                    })
                })
                .optional()?;
            Ok(record)
        })
    }

    /// Studio owns these candidates even after a failed job or an app restart.
    pub fn creation_candidate_ids(&self) -> StorageResult<std::collections::HashSet<String>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT json_extract(result_json, '$.candidateId') FROM creation_jobs
                 WHERE json_type(result_json, '$.candidateId') = 'text'",
            )?;
            stmt.query_map([], |row| row.get(0))?.collect()
        })
    }

    /// Lists creation jobs, oldest first.
    pub fn creation_jobs(&self) -> StorageResult<Vec<CreationJobRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, draft_id, goof_id, stage, contract_revision, request_json, contract_json, result_json, error_json, created_at, updated_at
                 FROM creation_jobs ORDER BY created_at, id",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(CreationJobRecord {
                    id: row.get(0)?,
                    draft_id: row.get(1)?,
                    goof_id: row.get(2)?,
                    stage: row.get(3)?,
                    contract_revision: row.get(4)?,
                    request_json: row.get(5)?,
                    contract_json: row.get(6)?,
                    result_json: row.get(7)?,
                    error_json: row.get(8)?,
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Appends one event to a creation job, assigning the next sequence number.
    pub fn append_creation_event(
        &self,
        job_id: &str,
        kind: &str,
        payload_json: &str,
        created_at: i64,
    ) -> StorageResult<CreationEventRecord> {
        self.with_writer(|conn| insert_creation_event(conn, job_id, kind, payload_json, created_at))
    }

    /// Lists the events of a creation job, oldest first.
    pub fn creation_events(&self, job_id: &str) -> StorageResult<Vec<CreationEventRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT job_id, seq, kind, payload_json, created_at
                 FROM creation_events WHERE job_id = ?1 ORDER BY seq",
            )?;
            let rows = stmt.query_map(params![job_id], |row| {
                Ok(CreationEventRecord {
                    job_id: row.get(0)?,
                    seq: row.get(1)?,
                    kind: row.get(2)?,
                    payload_json: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Appends one metric or trace step to an agent session.
    pub fn append_agent_step(
        &self,
        session_id: &str,
        kind: &str,
        payload_json: &str,
        created_at: i64,
    ) -> StorageResult<AgentStepRecord> {
        self.with_writer(|conn| {
            let seq: i64 = conn.query_row(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM agent_steps WHERE session_id = ?1",
                params![session_id],
                |row| row.get(0),
            )?;
            conn.execute(
                "INSERT INTO agent_steps (session_id, seq, kind, payload_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![session_id, seq, kind, payload_json, created_at],
            )?;
            Ok(AgentStepRecord {
                session_id: session_id.to_string(),
                seq,
                kind: kind.to_string(),
                payload_json: payload_json.to_string(),
                created_at,
            })
        })
    }

    /// Lists the metric and trace steps of an agent session, oldest first.
    pub fn agent_steps(&self, session_id: &str) -> StorageResult<Vec<AgentStepRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT session_id, seq, kind, payload_json, created_at
                 FROM agent_steps WHERE session_id = ?1 ORDER BY seq",
            )?;
            let rows = stmt.query_map(params![session_id], |row| {
                Ok(AgentStepRecord {
                    session_id: row.get(0)?,
                    seq: row.get(1)?,
                    kind: row.get(2)?,
                    payload_json: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Lists the contract snapshots of a goof, oldest version/revision first.
    pub fn goof_contracts(&self, goof_id: &str) -> StorageResult<Vec<GoofContractRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT goof_id, version, revision, contract_json, acceptance_digest, acceptance_source, created_at, updated_at
                 FROM goof_contracts WHERE goof_id = ?1 ORDER BY version, revision",
            )?;
            let rows = stmt.query_map(params![goof_id], |row| {
                Ok(GoofContractRecord {
                    goof_id: row.get(0)?,
                    version: row.get(1)?,
                    revision: row.get(2)?,
                    contract_json: row.get(3)?,
                    acceptance_digest: row.get(4)?,
                    acceptance_source: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// The latest contract snapshot of a goof, if any.
    pub fn latest_goof_contract(&self, goof_id: &str) -> StorageResult<Option<GoofContractRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT goof_id, version, revision, contract_json, acceptance_digest, acceptance_source, created_at, updated_at
                 FROM goof_contracts WHERE goof_id = ?1 ORDER BY updated_at DESC, revision DESC LIMIT 1",
            )?;
            let record = stmt
                .query_row(params![goof_id], |row| {
                    Ok(GoofContractRecord {
                        goof_id: row.get(0)?,
                        version: row.get(1)?,
                        revision: row.get(2)?,
                        contract_json: row.get(3)?,
                        acceptance_digest: row.get(4)?,
                        acceptance_source: row.get(5)?,
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                })
                .optional()?;
            Ok(record)
        })
    }

    /// Inserts or updates a scenario.
    pub fn upsert_scenario(&self, record: &ScenarioRecord) -> StorageResult<()> {
        self.with_writer(|conn| ProfileWriter(conn).upsert_scenario(record))
    }

    /// Lists the scenarios of a goof.
    pub fn scenarios(&self, goof_id: &str) -> StorageResult<Vec<ScenarioRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, goof_id, name, definition_json, updated_at FROM scenarios
                 WHERE goof_id = ?1 ORDER BY id",
            )?;
            let rows = stmt.query_map(params![goof_id], |row| {
                Ok(ScenarioRecord {
                    id: row.get(0)?,
                    goof_id: row.get(1)?,
                    name: row.get(2)?,
                    definition_json: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Stores a checkpoint.
    pub fn insert_checkpoint(&self, record: &CheckpointRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO checkpoints (id, instance_id, goof_id, build_id, parent_id, snapshot, fingerprint, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    record.id,
                    record.instance_id,
                    record.goof_id,
                    record.build_id,
                    record.parent_id,
                    record.snapshot,
                    record.fingerprint,
                    record.created_at
                ],
            )?;
            Ok(())
        })
    }

    /// Reads a checkpoint.
    pub fn checkpoint(&self, id: &str) -> StorageResult<Option<CheckpointRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, goof_id, build_id, parent_id, snapshot, fingerprint, created_at
                 FROM checkpoints WHERE id = ?1",
            )?;
            let record = stmt
                .query_row(params![id], |row| {
                    Ok(CheckpointRecord {
                        id: row.get(0)?,
                        instance_id: row.get(1)?,
                        goof_id: row.get(2)?,
                        build_id: row.get(3)?,
                        parent_id: row.get(4)?,
                        snapshot: row.get(5)?,
                        fingerprint: row.get(6)?,
                        created_at: row.get(7)?,
                    })
                })
                .optional()?;
            Ok(record)
        })
    }

    /// Lists the checkpoints of an instance, newest last.
    pub fn checkpoints(&self, instance_id: &str) -> StorageResult<Vec<CheckpointRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, goof_id, build_id, parent_id, snapshot, fingerprint, created_at
                 FROM checkpoints WHERE instance_id = ?1 ORDER BY created_at, id",
            )?;
            let rows = stmt.query_map(params![instance_id], |row| {
                Ok(CheckpointRecord {
                    id: row.get(0)?,
                    instance_id: row.get(1)?,
                    goof_id: row.get(2)?,
                    build_id: row.get(3)?,
                    parent_id: row.get(4)?,
                    snapshot: row.get(5)?,
                    fingerprint: row.get(6)?,
                    created_at: row.get(7)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Stores a session.
    pub fn upsert_session(&self, record: &SessionRecord) -> StorageResult<()> {
        self.with_writer(|conn| upsert_session_record(conn, record))
    }

    pub(crate) fn session_route_digest(&self, id: &str) -> StorageResult<Option<String>> {
        self.with_writer(|conn| {
            conn.query_row(
                "SELECT digest FROM session_routes WHERE session_id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
        })
    }

    pub(crate) fn pin_session_route(&self, id: &str, digest: &str) -> StorageResult<bool> {
        self.with_writer(|conn| {
            conn.execute("INSERT INTO session_routes(session_id, digest) VALUES (?1, ?2) ON CONFLICT DO NOTHING", params![id,digest])?;
            conn.query_row("SELECT digest = ?2 FROM session_routes WHERE session_id = ?1", params![id,digest], |row| row.get(0))
        })
    }

    /// Reads a session.
    pub fn session(&self, id: &str) -> StorageResult<Option<SessionRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, kind, title, status, model, goof_id, created_at, updated_at FROM sessions WHERE id = ?1",
            )?;
            let record = stmt
                .query_row(params![id], |row| {
                    Ok(SessionRecord {
                        id: row.get(0)?,
                        kind: row.get(1)?,
                        title: row.get(2)?,
                        status: row.get(3)?,
                        model: row.get(4)?,
                        goof_id: row.get(5)?,
                        created_at: row.get(6)?,
                        updated_at: row.get(7)?,
                    })
                })
                .optional()?;
            Ok(record)
        })
    }

    /// Lists every session.
    pub fn sessions(&self) -> StorageResult<Vec<SessionRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, kind, title, status, model, goof_id, created_at, updated_at FROM sessions ORDER BY created_at, id",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(SessionRecord {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    title: row.get(2)?,
                    status: row.get(3)?,
                    model: row.get(4)?,
                    goof_id: row.get(5)?,
                    created_at: row.get(6)?,
                    updated_at: row.get(7)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Appends a message to a session.
    pub fn append_message(&self, record: &MessageRecord) -> StorageResult<()> {
        self.with_writer(|conn| insert_message(conn, record))
    }

    /// Lists the messages of a session.
    pub fn messages(&self, session_id: &str) -> StorageResult<Vec<MessageRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, session_id, role, content, created_at, calls_json, call_id FROM session_messages
                 WHERE session_id = ?1 ORDER BY created_at, id",
            )?;
            let rows = stmt.query_map(params![session_id], |row| {
                Ok(MessageRecord {
                    calls_json: row.get(5)?,
                    call_id: row.get(6)?,
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    role: row.get(2)?,
                    content: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Stores a workspace snapshot for a codemode step.
    pub fn insert_codemode_snapshot(&self, record: &CodeModeSnapshotRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO codemode_snapshots (id, session_id, label, files_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    record.id,
                    record.session_id,
                    record.label,
                    record.files_json,
                    record.created_at
                ],
            )?;
            Ok(())
        })
    }

    /// Lists the codemode snapshots of a session.
    pub fn codemode_snapshots(
        &self,
        session_id: &str,
    ) -> StorageResult<Vec<CodeModeSnapshotRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, session_id, label, files_json, created_at FROM codemode_snapshots
                 WHERE session_id = ?1 ORDER BY created_at, id",
            )?;
            let rows = stmt.query_map(params![session_id], |row| {
                Ok(CodeModeSnapshotRecord {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    label: row.get(2)?,
                    files_json: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Records an approval decision.
    pub fn record_approval(&self, record: &ApprovalRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO approvals (id, session_id, action, resource, effect, decision, decided_by, decided_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(id) DO UPDATE SET decision = excluded.decision,
                    decided_by = excluded.decided_by, decided_at = excluded.decided_at",
                params![
                    record.id,
                    record.session_id,
                    record.action,
                    record.resource,
                    record.effect,
                    record.decision,
                    record.decided_by,
                    record.decided_at
                ],
            )?;
            Ok(())
        })
    }

    /// Lists approvals, optionally filtered by session.
    pub fn approvals(&self, session_id: Option<&str>) -> StorageResult<Vec<ApprovalRecord>> {
        let all =
            "SELECT id, session_id, action, resource, effect, decision, decided_by, decided_at
                   FROM approvals ORDER BY decided_at, id";
        let by_session =
            "SELECT id, session_id, action, resource, effect, decision, decided_by, decided_at
                   FROM approvals WHERE session_id = ?1 ORDER BY decided_at, id";
        self.with_writer(|conn| {
            let mut stmt = match session_id {
                Some(_) => conn.prepare(by_session)?,
                None => conn.prepare(all)?,
            };
            let rows = match session_id {
                Some(id) => stmt.query_map(params![id], approval_from_row)?,
                None => stmt.query_map([], approval_from_row)?,
            };
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Records a hash-bound consent.
    pub fn record_consent(&self, record: &ConsentRecord) -> StorageResult<()> {
        self.with_writer(|conn| ProfileWriter(conn).record_consent(record))
    }

    /// Lists the consents of a subject.
    pub fn consents(&self, subject_id: &str) -> StorageResult<Vec<ConsentRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, subject_type, subject_id, digest, action, resource, effect, granted_at
                 FROM consents WHERE subject_id = ?1 ORDER BY granted_at, id",
            )?;
            let rows = stmt.query_map(params![subject_id], |row| {
                Ok(ConsentRecord {
                    id: row.get(0)?,
                    subject_type: row.get(1)?,
                    subject_id: row.get(2)?,
                    digest: row.get(3)?,
                    action: row.get(4)?,
                    resource: row.get(5)?,
                    effect: row.get(6)?,
                    granted_at: row.get(7)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Records an installed extension.
    pub fn upsert_extension(&self, record: &ExtensionInstallRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO extension_installs (id, version, tree_sha256, capabilities_json, installed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET version = excluded.version,
                    tree_sha256 = excluded.tree_sha256, capabilities_json = excluded.capabilities_json,
                    installed_at = excluded.installed_at",
                params![
                    record.id,
                    record.version,
                    record.tree_sha256,
                    record.capabilities_json,
                    record.installed_at
                ],
            )?;
            Ok(())
        })
    }

    /// Lists installed extensions.
    pub fn extensions(&self) -> StorageResult<Vec<ExtensionInstallRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, version, tree_sha256, capabilities_json, installed_at
                 FROM extension_installs ORDER BY id",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(ExtensionInstallRecord {
                    id: row.get(0)?,
                    version: row.get(1)?,
                    tree_sha256: row.get(2)?,
                    capabilities_json: row.get(3)?,
                    installed_at: row.get(4)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Records a confirmed OBS write for later revert.
    pub fn insert_obs_revert(&self, record: &ObsRevertRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO obs_revert_journal (id, instance_id, target, operation, before_json, after_json, reverted, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    record.id,
                    record.instance_id,
                    record.target,
                    record.operation,
                    record.before_json,
                    record.after_json,
                    i64::from(record.reverted),
                    record.created_at
                ],
            )?;
            Ok(())
        })
    }

    /// Marks a journalled OBS write as reverted.
    pub fn mark_obs_reverted(&self, id: &str) -> StorageResult<bool> {
        self.with_writer(|conn| {
            let updated = conn.execute(
                "UPDATE obs_revert_journal SET reverted = 1 WHERE id = ?1 AND reverted = 0",
                params![id],
            )?;
            Ok(updated > 0)
        })
    }

    /// Lists the OBS revert journal of an instance.
    pub fn obs_reverts(&self, instance_id: &str) -> StorageResult<Vec<ObsRevertRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, target, operation, before_json, after_json, reverted, created_at
                 FROM obs_revert_journal WHERE instance_id = ?1 ORDER BY created_at, rowid",
            )?;
            let rows = stmt.query_map(params![instance_id], obs_revert_row)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Lists the OBS revert journal across every instance in insertion order.
    pub fn all_obs_reverts(&self) -> StorageResult<Vec<ObsRevertRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, instance_id, target, operation, before_json, after_json, reverted, created_at
                 FROM obs_revert_journal ORDER BY created_at, rowid",
            )?;
            let rows = stmt.query_map([], obs_revert_row)?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Caches a library artifact.
    pub fn upsert_library(&self, record: &LibraryEntryRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO library_cache (id, channel, version, digest, body, fetched_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(id) DO UPDATE SET channel = excluded.channel, version = excluded.version,
                    digest = excluded.digest, body = excluded.body, fetched_at = excluded.fetched_at",
                params![
                    record.id,
                    record.channel,
                    record.version,
                    record.digest,
                    record.body,
                    record.fetched_at
                ],
            )?;
            Ok(())
        })
    }

    /// Reads a cached library artifact.
    pub fn library(&self, id: &str) -> StorageResult<Option<LibraryEntryRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, channel, version, digest, body, fetched_at FROM library_cache WHERE id = ?1",
            )?;
            let record = stmt
                .query_row(params![id], |row| {
                    Ok(LibraryEntryRecord {
                        id: row.get(0)?,
                        channel: row.get(1)?,
                        version: row.get(2)?,
                        digest: row.get(3)?,
                        body: row.get(4)?,
                        fetched_at: row.get(5)?,
                    })
                })
                .optional()?;
            Ok(record)
        })
    }

    /// Appends a usage ledger entry.
    pub fn record_usage(&self, record: &UsageRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO usage_local (id, vendor, account, operation, units, kind, idempotency_key, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    record.id,
                    record.vendor,
                    record.account,
                    record.operation,
                    record.units,
                    record.kind,
                    record.idempotency_key,
                    record.created_at
                ],
            )?;
            Ok(())
        })
    }

    /// Sums the settled usage of a vendor account; reservations and refunds do not add up.
    pub fn settled_usage(&self, vendor: &str, account: &str) -> StorageResult<f64> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT COALESCE(SUM(units), 0.0) FROM usage_local
                 WHERE vendor = ?1 AND account = ?2 AND kind = 'settle'",
            )?;
            let total: f64 = stmt.query_row(params![vendor, account], |row| row.get(0))?;
            Ok(total)
        })
    }

    /// Lists the local usage ledger entries, oldest first.
    pub fn usage_entries(&self) -> StorageResult<Vec<UsageRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, vendor, account, operation, units, kind, idempotency_key, created_at
                 FROM usage_local ORDER BY created_at, id",
            )?;
            let rows = stmt
                .query_map([], |row| {
                    Ok(UsageRecord {
                        id: row.get(0)?,
                        vendor: row.get(1)?,
                        account: row.get(2)?,
                        operation: row.get(3)?,
                        units: row.get(4)?,
                        kind: row.get(5)?,
                        idempotency_key: row.get(6)?,
                        created_at: row.get(7)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows)
        })
    }

    /// Stores Twitch token metadata; the secret stays in the keychain.
    pub fn upsert_twitch_token(&self, meta: &TwitchTokenMeta) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO twitch_tokens (identity, scopes, expires_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(identity) DO UPDATE SET scopes = excluded.scopes,
                    expires_at = excluded.expires_at, updated_at = excluded.updated_at",
                params![meta.identity, meta.scopes, meta.expires_at, meta.updated_at],
            )?;
            Ok(())
        })
    }

    /// Reads Twitch token metadata.
    pub fn twitch_token(&self, identity: &str) -> StorageResult<Option<TwitchTokenMeta>> {
        self.with_writer(|conn| {
            let mut stmt =
                conn.prepare("SELECT identity, scopes, expires_at, updated_at FROM twitch_tokens WHERE identity = ?1")?;
            let meta = stmt
                .query_row(params![identity], |row| {
                    Ok(TwitchTokenMeta {
                        identity: row.get(0)?,
                        scopes: row.get(1)?,
                        expires_at: row.get(2)?,
                        updated_at: row.get(3)?,
                    })
                })
                .optional()?;
            Ok(meta)
        })
    }

    /// Stores a workspace snapshot.
    pub fn insert_workspace_snapshot(&self, record: &WorkspaceSnapshotRecord) -> StorageResult<()> {
        self.with_writer(|conn| {
            conn.execute(
                "INSERT INTO workspace_snapshots (id, path, digest, content, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    record.id,
                    record.path,
                    record.digest,
                    record.content,
                    record.created_at
                ],
            )?;
            Ok(())
        })
    }

    /// Lists the snapshots of a workspace path.
    pub fn workspace_snapshots(&self, path: &str) -> StorageResult<Vec<WorkspaceSnapshotRecord>> {
        self.with_writer(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, path, digest, content, created_at FROM workspace_snapshots
                 WHERE path = ?1 ORDER BY rowid",
            )?;
            let rows = stmt.query_map(params![path], |row| {
                Ok(WorkspaceSnapshotRecord {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    digest: row.get(2)?,
                    content: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }
}

/// Inserts one session message on an open connection.
pub(crate) fn insert_message(conn: &Connection, record: &MessageRecord) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO session_messages (id, session_id, role, content, created_at, calls_json, call_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            record.id,
            record.session_id,
            record.role,
            record.content,
            record.created_at,
            record.calls_json,
            record.call_id
        ],
    )?;
    Ok(())
}

pub(crate) fn upsert_durable_state(
    conn: &Connection,
    instance_id: &str,
    goof_id: &str,
    state_json: &str,
    fingerprint: &str,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO durable_state (instance_id, goof_id, state_json, fingerprint, revision, updated_at)
         VALUES (?1, ?2, ?3, ?4, 1, ?5)
         ON CONFLICT(instance_id) DO UPDATE SET state_json = excluded.state_json,
            fingerprint = excluded.fingerprint, revision = durable_state.revision + 1,
            updated_at = excluded.updated_at",
        params![instance_id, goof_id, state_json, fingerprint, now_ms()],
    )?;
    Ok(())
}

pub(crate) struct ProfileWriter<'a>(&'a Connection);

impl ProfileWriter<'_> {
    pub(crate) fn creation_step(
        &self,
        record: &CreationJobRecord,
        kind: &str,
        payload_json: &str,
    ) -> StorageResult<()> {
        write_creation_job(self.0, record)?;
        insert_creation_event(self.0, &record.id, kind, payload_json, record.updated_at)?;
        Ok(())
    }

    /// Inserts or updates a contract snapshot of a goof version.
    pub(crate) fn upsert_goof_contract(&self, record: &GoofContractRecord) -> StorageResult<()> {
        self.0.execute(
                "INSERT INTO goof_contracts (goof_id, version, revision, contract_json, acceptance_digest, acceptance_source, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                 ON CONFLICT(goof_id, version, revision) DO UPDATE SET
                    contract_json = excluded.contract_json,
                    acceptance_digest = excluded.acceptance_digest,
                    acceptance_source = excluded.acceptance_source,
                    updated_at = excluded.updated_at",
                params![
                    record.goof_id,
                    record.version,
                    record.revision,
                    record.contract_json,
                    record.acceptance_digest,
                    record.acceptance_source,
                    record.created_at,
                    record.updated_at
                ],
            )?;
        Ok(())
    }
    pub(crate) fn set_setting(&self, key: &str, value: &str) -> rusqlite::Result<()> {
        upsert_setting(self.0, key, value)
    }

    pub(crate) fn still_stopped(
        &self,
        row: &InstanceRecord,
        revision: Option<i64>,
    ) -> rusqlite::Result<bool> {
        self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM instances WHERE id = ?1 AND goof_id = ?2
             AND created_at = ?3 AND updated_at = ?4 AND status = ?5 AND status != 'running'
             AND (SELECT revision FROM durable_state WHERE instance_id = ?1) IS ?6)",
            params![
                row.id,
                row.goof_id,
                row.created_at,
                row.updated_at,
                row.status,
                revision
            ],
            |r| r.get(0),
        )
    }

    pub(crate) fn reset_progress(
        &self,
        row: &InstanceRecord,
        state: &str,
        fingerprint: &str,
        contract: &str,
    ) -> rusqlite::Result<()> {
        let now = now_ms();
        upsert_durable_state(self.0, &row.id, &row.goof_id, state, contract)?;
        self.0.execute(
            "UPDATE instances SET state_json = ?2, state_fingerprint = ?3, updated_at = ?4 WHERE id = ?1",
            params![row.id, state, fingerprint, now],
        )?;
        self.0.execute(
            "UPDATE settings SET value = json_set(value, '$.initialState', json(?2)), updated_at = ?3
             WHERE key = 'instance.boot.' || ?1",
            params![row.id, state, now],
        )?;
        Ok(())
    }

    pub(crate) fn upsert_goof_workspace(
        &self,
        record: &GoofWorkspaceRecord,
    ) -> rusqlite::Result<()> {
        self.0.execute(
            "INSERT INTO goof_workspace (goof_id, version, digest, lineage, path, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(goof_id) DO UPDATE SET version = excluded.version, digest = excluded.digest,
                lineage = excluded.lineage, path = excluded.path, updated_at = excluded.updated_at",
            params![
                record.goof_id,
                record.version,
                record.digest,
                record.lineage,
                record.path,
                record.updated_at
            ],
        )?;
        Ok(())
    }

    pub(crate) fn upsert_scenario(&self, record: &ScenarioRecord) -> rusqlite::Result<()> {
        self.0.execute(
            "INSERT INTO scenarios (id, goof_id, name, definition_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET goof_id = excluded.goof_id, name = excluded.name,
                definition_json = excluded.definition_json, updated_at = excluded.updated_at",
            params![
                record.id,
                record.goof_id,
                record.name,
                record.definition_json,
                record.updated_at
            ],
        )?;
        Ok(())
    }

    pub(crate) fn record_consent(&self, record: &ConsentRecord) -> rusqlite::Result<()> {
        self.0.execute(
            "INSERT INTO consents (id, subject_type, subject_id, digest, action, resource, effect, granted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET digest = excluded.digest, effect = excluded.effect,
                granted_at = excluded.granted_at",
            params![
                record.id,
                record.subject_type,
                record.subject_id,
                record.digest,
                record.action,
                record.resource,
                record.effect,
                record.granted_at
            ],
        )?;
        Ok(())
    }

    pub(crate) fn setting(&self, key: &str) -> rusqlite::Result<Option<String>> {
        self.0
            .query_row(
                "SELECT value FROM settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
    }
}

fn write_creation_job(conn: &Connection, record: &CreationJobRecord) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO creation_jobs (id, draft_id, goof_id, stage, contract_revision, request_json, contract_json, result_json, error_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT(id) DO UPDATE SET draft_id = excluded.draft_id, goof_id = excluded.goof_id,
            stage = excluded.stage, contract_revision = excluded.contract_revision,
            request_json = excluded.request_json, contract_json = excluded.contract_json,
            result_json = excluded.result_json, error_json = excluded.error_json,
            updated_at = excluded.updated_at",
        params![
            record.id,
            record.draft_id,
            record.goof_id,
            record.stage,
            record.contract_revision,
            record.request_json,
            record.contract_json,
            record.result_json,
            record.error_json,
            record.created_at,
            record.updated_at
        ],
    )?;
    Ok(())
}

fn insert_creation_event(
    conn: &Connection,
    job_id: &str,
    kind: &str,
    payload_json: &str,
    created_at: i64,
) -> rusqlite::Result<CreationEventRecord> {
    let seq: i64 = conn.query_row(
        "SELECT COALESCE(MAX(seq), 0) + 1 FROM creation_events WHERE job_id = ?1",
        params![job_id],
        |row| row.get(0),
    )?;
    conn.execute(
        "INSERT INTO creation_events (job_id, seq, kind, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![job_id, seq, kind, payload_json, created_at],
    )?;
    Ok(CreationEventRecord {
        job_id: job_id.to_string(),
        seq,
        kind: kind.to_string(),
        payload_json: payload_json.to_string(),
        created_at,
    })
}

/// Upserts one setting on an open connection.
pub(crate) fn upsert_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_ms()],
    )?;
    Ok(())
}

/// Upserts one session row on an open connection.
pub(crate) fn upsert_session_record(
    conn: &Connection,
    record: &SessionRecord,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO sessions (id, kind, title, status, model, goof_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, title = excluded.title,
            status = excluded.status, model = excluded.model, goof_id = excluded.goof_id,
            updated_at = excluded.updated_at",
        params![
            record.id,
            record.kind,
            record.title,
            record.status,
            record.model,
            record.goof_id,
            record.created_at,
            record.updated_at
        ],
    )?;
    Ok(())
}
