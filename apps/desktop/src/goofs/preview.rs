//! Real browser preview capture: representative states rendered by a headless Chromium.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use base64::Engine as _;
use serde_json::{Value, json};

use super::error::{GoofError, GoofResult};
use super::hooks::{
    PreviewCapture, PreviewCaptureRequest, PreviewOverlayEvidence, PreviewState, PreviewStateReport,
};
use crate::runner::sim::VisualCue;

const PREVIEW_WIDTH: u32 = 1280;
const PREVIEW_HEIGHT: u32 = 720;
const PREVIEW_NONCE: &str = "goofs-preview-nonce";

/// Finds a Chromium browser for headless preview capture.
pub fn find_browser() -> Option<PathBuf> {
    for name in ["GOOFS_CHROMIUM", "GOOFS_BROWSER"] {
        if let Some(value) = std::env::var_os(name)
            .map(PathBuf::from)
            .filter(|path| !path.as_os_str().is_empty())
        {
            if value.is_file() {
                return Some(value);
            }
            return None;
        }
    }
    #[cfg(windows)]
    for base in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"]
        .into_iter()
        .filter_map(std::env::var_os)
    {
        for relative in [
            "Microsoft/Edge/Application/msedge.exe",
            "Google/Chrome/Application/chrome.exe",
        ] {
            let path = PathBuf::from(&base).join(relative);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(root) = std::env::var_os("PLAYWRIGHT_BROWSERS_PATH") {
        roots.push(PathBuf::from(root));
    }
    roots.push(PathBuf::from("/target/audit/pw-browsers"));
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(PathBuf::from(&home).join(".cache/ms-playwright"));
    }
    if let Some(cache) = std::env::var_os("XDG_CACHE_HOME") {
        roots.push(PathBuf::from(cache).join("ms-playwright"));
    }
    for root in roots {
        if let Ok(entries) = std::fs::read_dir(&root) {
            let mut dirs: Vec<PathBuf> = entries
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name.starts_with("chromium"))
                })
                .collect();
            dirs.sort();
            dirs.reverse();
            for dir in dirs {
                for relative in [
                    "chrome-headless-shell-win64/chrome-headless-shell.exe",
                    "chrome-win64/chrome.exe",
                    "chrome-headless-shell-linux64/chrome-headless-shell",
                    "chrome-linux/chrome-headless-shell",
                    "chrome-linux/chrome",
                    "chrome-linux64/chrome",
                    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
                    "chrome-win/chrome.exe",
                ] {
                    let candidate = dir.join(relative);
                    if candidate.is_file() {
                        return Some(candidate);
                    }
                }
            }
        }
    }
    for name in [
        "chromium",
        "chromium-browser",
        "google-chrome",
        "google-chrome-stable",
        "chrome-headless-shell",
    ] {
        if let Some(path) = find_in_path(name) {
            return Some(path);
        }
    }
    None
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

fn escape_script(text: &str) -> String {
    text.replace("</script", "<\\/script")
        .replace("</SCRIPT", "<\\/SCRIPT")
}

fn json_for_script(value: &Value) -> String {
    let encoded = serde_json::to_string(value).unwrap_or_else(|_| "null".to_string());
    encoded
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
}

fn preview_html(bundle: &str, state: &PreviewState, initial: &Value) -> String {
    let policy = [
        "default-src 'none';".to_string(),
        format!("script-src 'nonce-{PREVIEW_NONCE}';"),
        "style-src 'unsafe-inline';".to_string(),
        "img-src data: blob:;".to_string(),
        "media-src data: blob:;".to_string(),
        "font-src data:;".to_string(),
        "connect-src 'none';".to_string(),
        "frame-src 'none';".to_string(),
        "child-src 'none';".to_string(),
        "worker-src 'none';".to_string(),
        "object-src 'none';".to_string(),
        "base-uri 'none';".to_string(),
        "form-action 'none';".to_string(),
    ]
    .join(" ");
    let nonce_attr = format!("nonce=\"{PREVIEW_NONCE}\"");
    let boot = escape_script(&format!(
        "window.__GOOF_BOOT__={{protocol:1,nonce:\"{PREVIEW_NONCE}\",viewKey:\"preview\"}};"
    ));
    let log_script = escape_script(
        r#"window.__previewLog={errors:[],console:[],ready:false};
for (const level of ["error","warn"]) {
  const original = console[level];
  console[level] = function() {
    try {
      const text = Array.prototype.map.call(arguments, (item) => {
        try { return typeof item === "string" ? item : JSON.stringify(item); }
        catch (_) { return String(item); }
      }).join(" ");
      window.__previewLog.console.push(level + ": " + text);
    } catch (_) {}
    return original.apply(console, arguments);
  };
}
window.addEventListener("error", (event) => {
  window.__previewLog.errors.push("unhandled: " + String(event.message || event.error));
});
window.addEventListener("unhandledrejection", (event) => {
  const reason = event.reason && event.reason.message ? event.reason.message : String(event.reason);
  window.__previewLog.errors.push("unhandled rejection: " + reason);
});"#,
    );
    let harness = escape_script(&format!(
        r#"(function() {{
  const log = window.__previewLog;
  {probe}
  const cue = {cue};
  function finish() {{
    let report = document.getElementById("preview-report");
    if (!report) {{
      report = document.createElement("pre");
      report.id = "preview-report";
      report.style.display = "none";
      document.body.appendChild(report);
    }}
    const root = document.getElementById("root");
    const text = root?.innerText || "";
    log.debugUi = /(?:^|\n)\s*(?:debug(?:\s+(?:info|panel|mode))?|diagnostics|stack trace|connection status|websocket|obs connection|last error|stream stop armed|disarmed|armed|fps)\s*(?:$|[:=])/im.test(text)
      || /\b(?:ctx\.state|state|controls)\.\w+\s*[:=]/.test(text)
      || Array.from(root?.querySelectorAll("[data-debug],.debug-panel,#debug-panel,.lil-gui,.dg.main") || [])
        .some(node => node.checkVisibility({{opacityProperty:true,visibilityProperty:true}}));
    report.textContent = JSON.stringify(log);
  }}
  try {{
    const channel = new MessageChannel();
    const port = channel.port1;
    port.onmessage = (event) => {{
      const message = event.data;
      if (!message || typeof message !== "object") return;
      if (message.tag === "error") log.errors.push(String(message.phase || "error") + ": " + String(message.message || ""));
      if (message.tag === "ready") log.ready = true;
    }};
    port.start();
    const hello = {{ tag: "hello", protocol: 1, nonce: "{PREVIEW_NONCE}", capabilities: [], viewport: {{ width: {PREVIEW_WIDTH}, height: {PREVIEW_HEIGHT}, dpr: 1 }} }};
    window.dispatchEvent(new MessageEvent("message", {{ data: hello, source: window, ports: [channel.port2] }}));
    const state = {state};
    const send = (state, rev) => port.postMessage({{ tag: "state", rev, state, controls: {{}} }});
    if (cue) {{
      const previous = new Set();
      setTimeout(() => send({initial}, 1), 30);
      setTimeout(() => {{
        for (const a of document.getAnimations()) previous.add(a);
        send(state, 2);
      }}, 120);
      setTimeout(() => {{
        log.cue = probeCue(document.getElementById("root"), cue, previous);
      }}, 165);
      setTimeout(() => {{
        for (const a of document.getAnimations()) {{
          if (a.effect?.getComputedTiming().endTime <= 500 && a.playbackRate > 0) a.finish();
        }}
      }}, 400);
    }} else {{
      for (const ms of [30, 120, 260]) setTimeout(() => send(state, 1), ms);
    }}
    setTimeout(finish, 420);
  }} catch (error) {{
    log.errors.push("preview harness: " + String(error && error.stack || error));
    finish();
  }}
  setTimeout(finish, 900);
}})();"#,
        probe = include_str!("probe-cue.js"),
        cue = json_for_script(&json!(state.visual)),
        state = json_for_script(&state.state),
        initial = json_for_script(initial),
    ));
    let bundle = escape_script(bundle);
    format!(
        r#"<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="{policy}">
<title>Goof preview</title>
<style>html,body{{margin:0;padding:0;width:100%;height:100%;background:transparent;overflow:hidden}}#root{{width:100%;height:100%}}</style>
</head>
<body>
<div id="root"></div>
<script {nonce_attr}>{log_script}</script>
<script {nonce_attr}>{boot}</script>
<script {nonce_attr}>{bundle}</script>
<script {nonce_attr}>{harness}</script>
</body>
</html>"#
    )
}

fn browser_command(browser: &Path, profile: &Path, html: &url::Url) -> Command {
    let mut command = Command::new(browser);
    #[cfg(not(windows))]
    command.arg("--no-sandbox");
    command
        .arg("--headless=new")
        .arg("--disable-gpu")
        .arg("--disable-dev-shm-usage")
        .arg("--hide-scrollbars")
        .arg("--force-device-scale-factor=1")
        .arg("--disable-extensions")
        .arg("--disable-background-networking")
        .arg("--metrics-recording-only")
        .arg("--no-first-run")
        .arg("--mute-audio")
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg(format!("--window-size={PREVIEW_WIDTH},{PREVIEW_HEIGHT}"))
        .arg("--virtual-time-budget=1200")
        .arg(html.as_str());
    command
}

fn unescape_dom(text: &str) -> String {
    text.replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn parse_report(dom: &str) -> (Vec<String>, Vec<String>, bool, Value) {
    let report = dom
        .split_once("id=\"preview-report\"")
        .and_then(|(_, rest)| rest.split_once('>'))
        .and_then(|(_, body)| body.split_once("</pre>"));
    let Some((encoded, _)) = report else {
        return (
            Vec::new(),
            vec!["the browser returned no preview report".to_string()],
            false,
            Value::Null,
        );
    };
    let text = unescape_dom(encoded);
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return (
            Vec::new(),
            vec!["the preview report is malformed".to_string()],
            false,
            Value::Null,
        );
    };
    let console = value
        .get("console")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let mut errors = value
        .get("errors")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let ready = value.get("ready").and_then(Value::as_bool).unwrap_or(false);
    if !ready {
        errors.push("the view did not answer the preview handshake".to_string());
    }
    (
        console,
        errors,
        value
            .get("debugUi")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        value["cue"].clone(),
    )
}

fn decode_frame(bytes: &[u8]) -> Option<(png::OutputInfo, Vec<u8>)> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let size = reader.output_buffer_size()?;
    if size > (PREVIEW_WIDTH * PREVIEW_HEIGHT * 4) as usize {
        return None;
    }
    let mut pixels = vec![0; size];
    let frame = reader.next_frame(&mut pixels).ok()?;
    Some((frame, pixels))
}

fn overlay_evidence(bytes: &[u8]) -> Option<PreviewOverlayEvidence> {
    let (frame, pixels) = decode_frame(bytes)?;
    let total_pixels = u64::from(frame.width) * u64::from(frame.height);
    let mut visible_pixels = total_pixels;
    let mut opaque_pixels = total_pixels;
    if matches!(
        frame.color_type,
        png::ColorType::Rgba | png::ColorType::GrayscaleAlpha
    ) {
        let stride = frame.color_type.samples();
        for pixel in pixels[..frame.buffer_size()].chunks_exact(stride) {
            let alpha = pixel[stride - 1];
            visible_pixels -= u64::from(alpha == 0);
            opaque_pixels -= u64::from(alpha < 255);
        }
    }
    Some(PreviewOverlayEvidence {
        visible_pixels,
        opaque_pixels,
        total_pixels,
        debug_ui: false,
    })
}

fn screenshot_pixels(state: &PreviewStateReport) -> Option<Vec<u8>> {
    let data = state
        .screenshot
        .as_ref()?
        .strip_prefix("data:image/png;base64,")?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .ok()?;
    let (frame, pixels) = decode_frame(&bytes)?;
    (frame.color_type == png::ColorType::Rgba
        && frame.width == PREVIEW_WIDTH
        && frame.height == PREVIEW_HEIGHT)
        .then_some(pixels)
}

// Compare boundaries between flat regions so a palette swap retains the same geometry.
pub(crate) fn changed_edges(
    before: &PreviewStateReport,
    after: &PreviewStateReport,
) -> Option<(usize, usize)> {
    let before = screenshot_pixels(before)?;
    let after = screenshot_pixels(after)?;
    let mut changed = 0;
    let mut total = 0;
    for offset in [4, PREVIEW_WIDTH as usize * 4] {
        for i in (offset..before.len()).step_by(4) {
            if offset == 4 && i.is_multiple_of(PREVIEW_WIDTH as usize * 4) {
                continue;
            }
            let old = before[i..i + 4] != before[i - offset..i - offset + 4];
            let new = after[i..i + 4] != after[i - offset..i - offset + 4];
            total += usize::from(old || new);
            changed += usize::from(old != new);
        }
    }
    Some((changed, total))
}

fn review_cue(cue: &VisualCue, probe: &Value, report: &PreviewStateReport) -> Result<(), String> {
    let size = if cue.large { 48 } else { 24 };
    match probe["failure"].as_str() {
        Some("missing") => return Err("Render the expected text in a visible DOM element.".into()),
        Some("clipped") => return Err("Keep the full cue inside the viewport.".into()),
        Some("size") => {
            return Err(format!(
                "Make the rendered cue at least {size}px at 1280×720."
            ));
        }
        Some("color") => {
            return Err(format!(
                "Apply {} to the visible text.",
                cue.color.as_deref().unwrap_or("the requested color")
            ));
        }
        Some("pop") => return Err(
            "Animate the cue's entrance with CSS scale keyframes growing over 10% in 80–2000 ms."
                .into(),
        ),
        _ => {}
    }
    let missing = || "The browser could not measure the rendered cue.".to_string();
    let [x, y, right, bottom]: [i32; 4] =
        serde_json::from_value(probe["bounds"].clone()).map_err(|_| missing())?;
    let pixels = screenshot_pixels(report).ok_or_else(missing)?;
    if cue.bar {
        let bar: Option<[usize; 4]> = serde_json::from_value(probe["bar"].clone()).ok();
        if !bar.is_some_and(|[x, y, w, h]| {
            w >= 160
                && h >= 8
                && x.saturating_add(w) <= PREVIEW_WIDTH as usize
                && y.saturating_add(h) <= PREVIEW_HEIGHT as usize
                && (x..x + w)
                    .filter(|col| {
                        pixels[((y + h / 2) * PREVIEW_WIDTH as usize + col) * 4 + 3] >= 128
                    })
                    .count()
                    >= w * 3 / 4
        }) {
            return Err(
                "Render a visible horizontal comparison bar (role=meter, at least 160×8px).".into(),
            );
        }
    }
    let color = cue
        .color
        .as_ref()
        .and_then(|hex| u32::from_str_radix(&hex[1..], 16).ok())
        .map(u32::to_be_bytes);
    let mut ink = 0;
    for row in y.max(0)..bottom.min(PREVIEW_HEIGHT as i32) {
        for col in x.max(0)..right.min(PREVIEW_WIDTH as i32) {
            let i = (row as usize * PREVIEW_WIDTH as usize + col as usize) * 4;
            if pixels[i + 3] >= 128
                && color.is_none_or(|rgb| {
                    pixels[i..i + 3]
                        .iter()
                        .zip(&rgb[1..])
                        .all(|(a, b)| a.abs_diff(*b) <= 24)
                })
            {
                ink += 1;
                if ink >= 16 {
                    return Ok(());
                }
            }
        }
    }
    Err("The screenshot lacks visible pixels in the expected cue area and color.".into())
}

fn capture_state(
    browser: &Path,
    root: &Path,
    index: usize,
    bundle: &str,
    state: &PreviewState,
    initial: &Value,
) -> GoofResult<PreviewStateReport> {
    let dir = root.join(format!("state-{index}"));
    std::fs::create_dir_all(&dir).map_err(|error| {
        GoofError::new("io_error", format!("creating the preview dir: {error}"))
    })?;
    let html = dir.join("preview.html");
    let png = dir.join("preview.png");
    std::fs::write(&html, preview_html(bundle, state, initial)).map_err(|error| {
        GoofError::new("io_error", format!("writing the preview page: {error}"))
    })?;
    let html = url::Url::from_file_path(&html)
        .map_err(|()| GoofError::new("preview_failed", "invalid preview file path"))?;
    let profile = dir.join("profile");
    let timing = |label: &str, started: std::time::Instant| {
        tracing::debug!(label, ms = started.elapsed().as_millis(), "preview step");
    };

    let started = std::time::Instant::now();
    let screenshot_status = browser_command(browser, &profile, &html)
        .arg("--default-background-color=00000000")
        .arg(format!("--screenshot={}", png.display()))
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map_err(|error| {
            GoofError::new(
                "preview_failed",
                format!("launching the preview browser: {error}"),
            )
        })?;
    timing("screenshot", started);
    let mut console = Vec::new();
    let mut errors = Vec::new();
    let mut overlay = None;
    let screenshot = if screenshot_status.success() && png.is_file() {
        let bytes = std::fs::read(&png).map_err(|error| {
            GoofError::new("io_error", format!("reading the screenshot: {error}"))
        })?;
        if bytes.is_empty() {
            errors.push("the preview screenshot is empty".to_string());
            None
        } else {
            overlay = overlay_evidence(&bytes);
            Some(format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(&bytes)
            ))
        }
    } else {
        errors.push(format!(
            "the preview browser exited with {screenshot_status}"
        ));
        None
    };

    let started = std::time::Instant::now();
    let dom = browser_command(browser, &profile, &html)
        .arg("--dump-dom")
        .stderr(std::process::Stdio::null())
        .output();
    timing("dump-dom", started);
    let mut probe = Value::Null;
    match dom {
        Ok(output) if output.status.success() => {
            let text = String::from_utf8_lossy(&output.stdout);
            let (parsed_console, parsed_errors, debug_ui, result) = parse_report(&text);
            probe = result;
            console.extend(parsed_console);
            errors.extend(parsed_errors);
            if let Some(frame) = &mut overlay {
                frame.debug_ui = debug_ui;
            }
        }
        Ok(output) => errors.push(format!(
            "the preview report command exited with {}",
            output.status
        )),
        Err(error) => errors.push(format!("reading the preview report: {error}")),
    }

    let mut report = PreviewStateReport {
        visual_review: None,
        label: String::new(),
        source: String::new(),
        screenshot,
        overlay,
        console,
        errors,
    };
    report.visual_review = state
        .visual
        .as_ref()
        .map(|cue| review_cue(cue, &probe, &report));
    Ok(report)
}

/// Captures the preview of every representative state through a real headless browser.
pub fn capture(request: &PreviewCaptureRequest) -> GoofResult<PreviewCapture> {
    let Some(bundle_path) = request.view_bundle.as_ref() else {
        return Err(GoofError::new(
            "preview_unavailable",
            "the candidate has no view bundle to preview",
        ));
    };
    let bundle = std::fs::read_to_string(bundle_path)
        .map_err(|error| GoofError::new("io_error", format!("reading the view bundle: {error}")))?;
    let Some(browser) = find_browser() else {
        return Err(GoofError::new(
            "preview_unavailable",
            "no headless browser is available for the preview",
        ));
    };
    let root = std::env::temp_dir().join(format!("goofs-preview-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).map_err(|error| {
        GoofError::new("io_error", format!("creating the preview root: {error}"))
    })?;
    let initial = request.states.first().map_or(&Value::Null, |s| &s.state);
    let mut reports = Vec::with_capacity(request.states.len());
    let mut ok = !request.states.is_empty();
    for (index, state) in request.states.iter().enumerate() {
        let mut report = capture_state(&browser, &root, index, &bundle, state, initial)?;
        report.label = state.label.clone();
        report.source = state.source.clone();
        if report.screenshot.is_none() || !report.errors.is_empty() {
            ok = false;
        }
        reports.push(report);
    }
    let _ = std::fs::remove_dir_all(&root);
    if !request.states.is_empty() && !ok {
        tracing::warn!(
            candidate = %request.candidate_id,
            "the preview captured errors; the candidate cannot be accepted"
        );
    }
    let _ = Duration::from_millis(0);
    Ok(PreviewCapture {
        ok,
        states: reports,
    })
}
