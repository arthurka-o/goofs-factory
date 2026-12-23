//! Shared local diagnostics store. Metadata is on by default; brief capture needs explicit opt-in.
//! Callers own allowlisted fields; this module bounds, sanitizes and writes them best effort.

use std::fs::{self, OpenOptions};
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

const ENV_DIAGNOSTICS: &str = "GOOFS_DIAGNOSTICS";
const ENV_CONTENT: &str = "GOOFS_DIAGNOSTIC_CONTENT";
const BRIEF_EVENT: &str = "creation.brief";
const DAY_MS: i64 = 86_400_000;
const MAX_EVENT_LEN: usize = 64;
const MAX_KEY_LEN: usize = 64;
const MAX_FIELDS: usize = 32;
const MAX_ARRAY_ITEMS: usize = 32;
const MAX_STRING_CHARS: usize = 256;
const MAX_BRIEF_CHARS: usize = 512;
const MAX_RECORD_BYTES: usize = 16 * 1024;
const MAX_TOTAL_BYTES: u64 = 16 * 1024 * 1024;
const RAW: &str = "content rawcontent body text prompt prompttext promptbody system systemprompt brief description message messages errormessage error errorstring errortext errordetail errordetails detail details reason data payload stdout stderr output response reply transcript";
const SENSITIVE: &str = "password passwd passphrase secret credential authorization cookie bearer header apikey privatekey accesskey secretkey";
const BLOCKED: &str = "password passwd passphrase secret credential authorization cookie bearer apikey api_key private_key -----begin";
const PREFIXES: &str =
    "sk- ghp_ gho_ ghu_ ghs_ github_pat_ xoxb- xoxp- glpat- akia asia aiza eyj -----begin";
const WORDS: &str = "password passwd passphrase secret secrets token tokens key keys apikey credential credentials authorization cookie cookies bearer auth privatekey accesskey";
const RESERVED: &str = "tsms event proto constructor prototype key auth session jwt";

struct State {
    dir: Option<PathBuf>,
    day: Option<i64>,
    retained: u64,
}

static STATE: Mutex<State> = Mutex::new(State {
    dir: None,
    day: None,
    retained: 0,
});

#[derive(serde::Serialize)]
struct Line<'a> {
    #[serde(rename = "tsMs")]
    ts_ms: i64,
    event: &'a str,
    #[serde(flatten)]
    fields: &'a Map<String, Value>,
}

pub fn init(dir: &Path) {
    let mut state = lock_state();
    state.dir = None;
    state.day = None;
    state.retained = 0;
    if !ensure_dir(dir) {
        return;
    }
    let (_, day) = now_ms_and_day();
    state.retained = prune_and_measure(dir, day);
    state.dir = Some(dir.to_path_buf());
    state.day = Some(day);
}

pub fn record(event: &str, fields: Value) {
    let _ = write_entry(event, fields, false);
}

pub fn capture(event: &str, fields: Value) {
    let _ = (event == BRIEF_EVENT).then(|| write_entry(event, fields, true));
}

pub fn capture_enabled() -> bool {
    metadata_enabled() && std::env::var(ENV_CONTENT).ok().as_deref() == Some("1")
}

fn metadata_enabled() -> bool {
    std::env::var(ENV_DIAGNOSTICS).ok().as_deref() != Some("0")
}

fn lock_state() -> std::sync::MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

fn write_entry(event: &str, fields: Value, content: bool) -> Option<()> {
    let event = valid_event(event)?;
    let fields = sanitize_fields(fields, content)?;
    let (ts_ms, day) = now_ms_and_day();
    let mut state = lock_state();
    let dir = state.dir.clone()?;
    if state.day != Some(day) {
        state.retained = prune_and_measure(&dir, day);
        state.day = Some(day);
    }
    let allowed = if content {
        capture_enabled()
    } else {
        metadata_enabled()
    };
    allowed.then_some(())?;
    let line = encode_line(ts_ms, &event, &fields)?;
    let line_len = u64::try_from(line.len()).ok()?;
    (state.retained.saturating_add(line_len) <= MAX_TOTAL_BYTES).then_some(())?;
    let name = format!("{}-{day}.jsonl", if content { "content" } else { "events" });
    let written = append_line(&dir, &name, &line)?;
    state.retained = state.retained.saturating_add(written);
    Some(())
}

fn now_ms_and_day() -> (i64, i64) {
    let elapsed = SystemTime::now().duration_since(UNIX_EPOCH);
    let millis = elapsed.map_or(0, |e| e.as_millis());
    let ts_ms = i64::try_from(millis).unwrap_or(i64::MAX);
    (ts_ms, ts_ms / DAY_MS)
}

fn key_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.')
}

fn valid_event(event: &str) -> Option<String> {
    let valid = !event.is_empty()
        && event.len() <= MAX_EVENT_LEN
        && event.chars().all(|c| key_char(c) || c == ':');
    valid.then(|| event.to_string())
}

fn encode_line(ts_ms: i64, event: &str, fields: &Map<String, Value>) -> Option<Vec<u8>> {
    let line = Line {
        ts_ms,
        event,
        fields,
    };
    let mut bytes = serde_json::to_vec(&line).ok()?;
    bytes.push(b'\n');
    (bytes.len() <= MAX_RECORD_BYTES).then_some(bytes)
}

fn safe_key(key: &str, value: &Value) -> bool {
    let norm: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    !key.is_empty()
        && key.len() <= MAX_KEY_LEN
        && key.chars().all(key_char)
        && !RESERVED.split_whitespace().any(|part| part == norm)
        && !RAW.split_whitespace().any(|part| part == norm)
        && !norm.starts_with("raw")
        && !SENSITIVE.split_whitespace().any(|part| norm.contains(part))
        && (!norm.contains("token") || value.is_number())
}

fn take_brief(map: &mut Map<String, Value>, brief: bool) -> Option<Option<String>> {
    if !brief {
        return Some(None);
    }
    let Some(Value::String(text)) = map.remove("brief") else {
        return None;
    };
    let ok = !text.trim().is_empty()
        && !text
            .chars()
            .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
        && !brief_unsafe(&text);
    ok.then(|| Some(text.chars().take(MAX_BRIEF_CHARS).collect()))
}

fn sanitize_fields(value: Value, brief: bool) -> Option<Map<String, Value>> {
    let mut map = match value {
        Value::Object(map) => map,
        Value::Null if !brief => return Some(Map::new()),
        _ => return None,
    };
    let excerpt = take_brief(&mut map, brief)?;
    let limit = MAX_FIELDS.saturating_sub(usize::from(excerpt.is_some()));
    let mut out: Map<String, Value> = map
        .into_iter()
        .take(limit)
        .filter_map(|(key, value)| sanitize_field(&key, value).map(|clean| (key, clean)))
        .collect();
    out.extend(excerpt.map(|text| ("brief".to_string(), Value::String(text))));
    Some(out)
}

fn sanitize_field(key: &str, value: Value) -> Option<Value> {
    safe_key(key, &value)
        .then(|| match value {
            Value::Null | Value::Bool(_) | Value::Number(_) => Some(value),
            Value::String(text) => sanitize_metadata_string(&text).map(Value::String),
            Value::Array(items) if items.len() <= MAX_ARRAY_ITEMS => items
                .into_iter()
                .map(|item| match item {
                    Value::String(text) => sanitize_metadata_string(&text).map(Value::String),
                    Value::Null | Value::Bool(_) | Value::Number(_) => Some(item),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()
                .map(Value::Array),
            _ => None,
        })
        .flatten()
}

fn sanitize_metadata_string(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let ok = !text.contains("://")
        && text
            .chars()
            .all(|ch| key_char(ch) || ":/@[]$#".contains(ch))
        && !BLOCKED.split_whitespace().any(|part| lower.contains(part))
        && !secret_token(&lower);
    ok.then(|| text.chars().take(MAX_STRING_CHARS).collect())
}

fn brief_unsafe(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("://")
        || lower.contains("www.")
        || secret_token(&lower)
        || lower
            .split(|ch: char| !ch.is_ascii_alphanumeric())
            .any(|word| WORDS.split_whitespace().any(|bad| word == bad))
}

fn secret_token(lower: &str) -> bool {
    for prefix in PREFIXES.split_whitespace() {
        for (index, _) in lower.match_indices(prefix) {
            let before = lower[..index].chars().next_back();
            if before.is_none_or(|c| !c.is_ascii_alphanumeric()) {
                return true;
            }
        }
    }
    false
}

fn ensure_dir(dir: &Path) -> bool {
    if fs::symlink_metadata(dir).is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound) {
        let _ = fs::create_dir_all(dir);
    }
    let Ok(meta) = fs::symlink_metadata(dir) else {
        return false;
    };
    let safe = meta.is_dir() && !meta.file_type().is_symlink();
    #[cfg(unix)]
    let mode_ok = !safe || fs::set_permissions(dir, fs::Permissions::from_mode(0o700)).is_ok();
    #[cfg(not(unix))]
    let mode_ok = true;
    safe && mode_ok
}

#[cfg(unix)]
fn multi_linked(meta: &fs::Metadata) -> bool {
    meta.nlink() > 1
}

#[cfg(not(unix))]
fn multi_linked(_meta: &fs::Metadata) -> bool {
    false
}

fn append_line(dir: &Path, name: &str, line: &[u8]) -> Option<u64> {
    ensure_dir(dir).then_some(())?;
    let path = dir.join(name);
    let existing_ok = fs::symlink_metadata(&path)
        .map(|meta| meta.is_file() && !multi_linked(&meta))
        .unwrap_or(true);
    existing_ok.then_some(())?;
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    let _ = options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    let mut file = options.open(&path).ok()?;
    let meta = file.metadata().ok()?;
    (meta.is_file() && !multi_linked(&meta)).then_some(())?;
    #[cfg(unix)]
    file.set_permissions(fs::Permissions::from_mode(0o600))
        .ok()?;
    file.write_all(line).ok()?;
    u64::try_from(line.len()).ok()
}

fn prune_and_measure(dir: &Path, today: i64) -> u64 {
    if !ensure_dir(dir) {
        return MAX_TOTAL_BYTES;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return MAX_TOTAL_BYTES;
    };
    let cutoff = today.saturating_sub(2);
    entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let (content, day) = classify(&name)?;
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).ok()?;
            (meta.is_file() && !multi_linked(&meta)).then_some(())?;
            let stale = if content { day != today } else { day < cutoff };
            if stale && fs::remove_file(&path).is_ok() {
                return None;
            }
            Some(meta.len())
        })
        .fold(0u64, u64::saturating_add)
}

fn classify(name: &str) -> Option<(bool, i64)> {
    let (content, rest) = name
        .strip_prefix("events-")
        .map(|rest| (false, rest))
        .or_else(|| name.strip_prefix("content-").map(|rest| (true, rest)))?;
    Some((content, parse_day(rest.strip_suffix(".jsonl")?)?))
}

fn parse_day(text: &str) -> Option<i64> {
    let digits = !text.is_empty() && text.len() <= 18 && text.bytes().all(|b| b.is_ascii_digit());
    digits
        .then(|| text.parse::<i64>().ok())
        .flatten()
        .filter(|day| *day >= 0)
}
