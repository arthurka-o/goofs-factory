CREATE TABLE creation_jobs (
    id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL,
    goof_id TEXT,
    stage TEXT NOT NULL,
    contract_revision INTEGER NOT NULL DEFAULT 0,
    request_json TEXT NOT NULL,
    contract_json TEXT,
    result_json TEXT,
    error_json TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE TABLE creation_events (
    job_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (job_id, seq)
);
CREATE TABLE goof_contracts (
    goof_id TEXT NOT NULL,
    version TEXT NOT NULL,
    revision INTEGER NOT NULL,
    contract_json TEXT NOT NULL,
    acceptance_digest TEXT,
    acceptance_source TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (goof_id, version, revision)
);
CREATE INDEX idx_creation_jobs_draft ON creation_jobs (draft_id);
CREATE INDEX idx_creation_jobs_goof ON creation_jobs (goof_id);
CREATE INDEX idx_goof_contracts_goof ON goof_contracts (goof_id);
