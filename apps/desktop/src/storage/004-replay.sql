CREATE TABLE session_routes (
    session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    digest TEXT NOT NULL
);
ALTER TABLE session_messages ADD COLUMN calls_json TEXT;
ALTER TABLE session_messages ADD COLUMN call_id TEXT;
