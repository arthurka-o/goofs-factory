CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE instances (
    id TEXT PRIMARY KEY,
    goof_id TEXT NOT NULL,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    state_json TEXT NOT NULL,
    state_fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE durable_state (
    instance_id TEXT PRIMARY KEY,
    goof_id TEXT NOT NULL,
    state_json TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE goof_workspace (
    goof_id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    digest TEXT NOT NULL,
    lineage TEXT,
    path TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE generation_jobs (
    id TEXT PRIMARY KEY,
    goof_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    request_json TEXT NOT NULL,
    result_json TEXT,
    error_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE scenarios (
    id TEXT PRIMARY KEY,
    goof_id TEXT NOT NULL,
    name TEXT NOT NULL,
    definition_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL,
    goof_id TEXT NOT NULL,
    build_id TEXT NOT NULL,
    parent_id TEXT,
    snapshot BLOB NOT NULL,
    fingerprint TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    title TEXT,
    status TEXT NOT NULL,
    model TEXT,
    goof_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE session_messages (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE codemode_snapshots (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    label TEXT NOT NULL,
    files_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE approvals (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    action TEXT NOT NULL,
    resource TEXT NOT NULL,
    effect TEXT NOT NULL,
    decision TEXT NOT NULL,
    decided_by TEXT,
    decided_at INTEGER NOT NULL
);
CREATE TABLE extension_installs (
    id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    tree_sha256 TEXT NOT NULL,
    capabilities_json TEXT NOT NULL,
    installed_at INTEGER NOT NULL
);
CREATE TABLE consents (
    id TEXT PRIMARY KEY,
    subject_type TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    action TEXT NOT NULL,
    resource TEXT NOT NULL,
    effect TEXT NOT NULL,
    granted_at INTEGER NOT NULL
);
CREATE TABLE obs_revert_journal (
    id TEXT PRIMARY KEY,
    instance_id TEXT NOT NULL,
    target TEXT NOT NULL,
    operation TEXT NOT NULL,
    before_json TEXT NOT NULL,
    after_json TEXT,
    reverted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE TABLE library_cache (
    id TEXT PRIMARY KEY,
    channel TEXT NOT NULL,
    version TEXT NOT NULL,
    digest TEXT NOT NULL,
    body BLOB NOT NULL,
    fetched_at INTEGER NOT NULL
);
CREATE TABLE usage_local (
    id TEXT PRIMARY KEY,
    vendor TEXT NOT NULL,
    account TEXT NOT NULL,
    operation TEXT NOT NULL,
    units REAL NOT NULL,
    kind TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE twitch_tokens (
    identity TEXT PRIMARY KEY,
    scopes TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE workspace_snapshots (
    id TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    digest TEXT NOT NULL,
    content BLOB NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE INDEX idx_checkpoints_instance ON checkpoints (instance_id);
CREATE INDEX idx_messages_session ON session_messages (session_id);
CREATE INDEX idx_consents_subject ON consents (subject_id);
CREATE INDEX idx_usage_vendor ON usage_local (vendor, account);
