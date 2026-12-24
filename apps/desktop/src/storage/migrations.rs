use std::collections::BTreeMap;

use rusqlite::{Connection, TransactionBehavior};

use super::{StorageError, StorageResult};

const MIGRATIONS: &[&str] = &[
    include_str!("001-profile.sql"),
    include_str!("002-creation.sql"),
    include_str!("003-agent-steps.sql"),
    include_str!("004-replay.sql"),
];

pub(super) fn run(conn: &mut Connection) -> StorageResult<()> {
    conn.pragma_update(None, "foreign_keys", "ON")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let found: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let latest = MIGRATIONS.len();
    if !(0..=latest as i64).contains(&found) {
        return Err(StorageError::UnsupportedVersion { found, latest });
    }
    let current = if found == 0 {
        adopt(&tx).map_err(|source| StorageError::Adoption { source })?
    } else {
        found as usize
    };
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let version = index + 1;
        tx.execute_batch(sql)
            .and_then(|()| tx.pragma_update(None, "user_version", version as i64))
            .map_err(|source| StorageError::Migration { version, source })?;
    }
    validate(&tx)?;
    tx.commit()?;
    Ok(())
}

// Only unversioned profiles can have the three independently added columns missing.
fn adopt(conn: &Connection) -> rusqlite::Result<usize> {
    let version: u8 = conn.query_row(
        "SELECT CASE
            WHEN EXISTS (SELECT 1 FROM sqlite_schema WHERE name='session_routes') THEN 4
            WHEN EXISTS (SELECT 1 FROM sqlite_schema WHERE name='agent_steps') THEN 3
            WHEN EXISTS (SELECT 1 FROM sqlite_schema WHERE name='creation_jobs') THEN 2
            WHEN EXISTS (SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*') THEN 1
            ELSE 0 END",
        [],
        |row| row.get(0),
    )?;
    if version > 0 {
        ensure_text(conn, "sessions", "goof_id")?;
        if version == 4 {
            ensure_text(conn, "session_messages", "calls_json")?;
            ensure_text(conn, "session_messages", "call_id")?;
        }
        conn.pragma_update(None, "user_version", version)?;
    }
    Ok(usize::from(version))
}

fn ensure_text(conn: &Connection, table: &str, column: &str) -> rusqlite::Result<()> {
    let present: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_xinfo(?1) WHERE name=?2)",
        [table, column],
        |row| row.get(0),
    )?;
    if !present {
        conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {column} TEXT"), [])?;
    }
    Ok(())
}

// Compare against a clean install. ALTER TABLE appended columns that fresh v0.3.6 placed first.
fn schema(conn: &Connection) -> rusqlite::Result<BTreeMap<String, String>> {
    let mut statement = conn.prepare(
        r#"SELECT s.name, CASE WHEN s.type='table' THEN json_array(
            (SELECT json_group_array(json_array(name,type,"notnull",dflt_value,pk,hidden) ORDER BY name)
             FROM pragma_table_xinfo(s.name)),
            (SELECT json_group_array(json_array("table","from","to",on_update,on_delete))
             FROM pragma_foreign_key_list(s.name))
        ) ELSE s.sql END
        FROM sqlite_schema s WHERE s.name NOT GLOB 'sqlite_*'"#,
    )?;
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect()
}

fn validate(conn: &Connection) -> StorageResult<()> {
    let reference = Connection::open_in_memory()?;
    for sql in MIGRATIONS {
        reference.execute_batch(sql)?;
    }
    let mut actual = schema(conn)?;
    for (name, expected) in schema(&reference)? {
        match actual.remove(&name) {
            Some(value) if value == expected => (),
            Some(_) => {
                return Err(StorageError::InvalidSchema(format!(
                    "unexpected definition of {name}"
                )));
            }
            None => return Err(StorageError::InvalidSchema(format!("missing {name}"))),
        }
    }
    if let Some(name) = actual.keys().next() {
        return Err(StorageError::InvalidSchema(format!(
            "unexpected object {name}"
        )));
    }
    Ok(())
}
