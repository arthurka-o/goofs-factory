use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::time::Instant;

use rune::App;
use serde_json::json;

use super::Ui;

pub(super) fn observe(app: App<Ui>, entered: Instant, entered_ms: i64) -> App<Ui> {
    let Some(start) = std::env::var("GOOFS_LAUNCH_START_MS")
        .ok()
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|v| (1..=entered_ms).contains(v))
    else {
        return app;
    };
    let Some(dir) = std::env::var_os("XDG_STATE_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local/state")))
    else {
        return app;
    };
    let path = dir.join("goofs-factory-iterations.jsonl");
    let runtime = tokio::runtime::Handle::current();
    let record = move |event: &'static str, at: Instant| {
        let path = path.clone();
        let native_ms = at.saturating_duration_since(entered).as_millis();
        runtime.spawn_blocking(move || {
            let row = json!({
                "schema": 1, "source":"desktop", "stack":"rust-rune",
                "event":event, "runId":format!("{start}-{}",std::process::id()),
                "startedAtMs":start, "version":crate::build_info::VERSION,
                "elapsedMs":(entered_ms-start) as u128 + native_ms,
                "nativeWindowMs":native_ms
            });
            if let Ok(mut file) = OpenOptions::new().append(true).create(true).open(path) {
                let _ = file.write_all(format!("{row}\n").as_bytes());
            }
        });
    };
    let presented = record.clone();
    let mut first = true;
    let mut populated = false;
    let mut visible = false;
    app.on_frame_drawn(move |rt| {
        if populated {
            return;
        }
        let now = Instant::now();
        if first {
            first = false;
            record("firstDraw", now);
        }
        if rt.state.snapshot.generated_at > 0 {
            populated = true;
            record("firstDataDraw", now);
        }
    })
    .on_frame_presented(move |frame| {
        // Only a compositor timestamp is evidence that a frame reached the screen.
        if !visible && let Some(at) = frame.presented_at() {
            visible = true;
            presented("firstPresent", at);
        }
    })
}
