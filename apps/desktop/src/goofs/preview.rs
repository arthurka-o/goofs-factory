//! Real browser preview capture: representative states rendered by a headless Chromium.

use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{Value, json};

use super::error::{Cause, GoofError, GoofResult};
use super::hooks::{
    PreviewCapture, PreviewCaptureRequest, PreviewOverlayEvidence, PreviewStateReport,
};

const PREVIEW_WIDTH: u32 = 1280;
const PREVIEW_HEIGHT: u32 = 720;
const PREVIEW_NONCE: &str = "goofs-preview-nonce";

pub(crate) fn unavailable() -> GoofError {
    GoofError::new(
        "preview_unavailable",
        "The built-in overlay check could not run.",
    )
    .retryable()
}

fn checker_dir(resources: &Path) -> PathBuf {
    // AppImages mount the runtime next to the versioned resources instead of copying it on each update.
    #[cfg(target_os = "linux")]
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| Some(exe.parent()?.parent()?.join("share/goofs-factory/verifier")))
        && (dir.is_dir() || option_env!("GOOFS_UPDATE_VERSION").is_some())
    {
        return dir;
    }
    resources.join("verifier")
}

// Use the same render path as a real goof, including the deferred state, DOM handshake and alpha.
pub(crate) fn check_ready(resources: &Path, cancel: &AtomicBool) -> GoofResult<()> {
    const PROBE: &str = r#"
window.addEventListener("message", event => {
  const port = event.ports[0];
  port.onmessage = () => {
    document.getElementById("root").style.cssText = "width:8px;height:8px;background:red";
    port.postMessage({tag:"ready"});
  };
});"#;
    let frame = capture_state(&checker_dir(resources), PROBE, &Value::Null, cancel)?;
    if frame.errors.is_empty()
        && frame
            .overlay
            .is_some_and(|o| o.opaque_pixels == 64 && o.visible_pixels == 64)
    {
        Ok(())
    } else {
        Err(unavailable().with_cause(Cause::VerificationFailed))
    }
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

fn preview_html(bundle: &str, state: &Value, controls: &Value) -> String {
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
    const controls = {controls};
    const send = () => port.postMessage({{ tag: "state", rev: 1, state: state, controls: controls }});
    setTimeout(send, 30);
    setTimeout(send, 120);
    setTimeout(send, 260);
    setTimeout(finish, 420);
  }} catch (error) {{
    log.errors.push("preview harness: " + String(error && error.stack || error));
    finish();
  }}
  setTimeout(finish, 900);
}})();"#,
        state = json_for_script(state),
        controls = json_for_script(controls),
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

fn checker_command(runtime: &Path, dir: &Path) -> Command {
    #[cfg(target_os = "linux")]
    if let Some(bwrap) = crate::sidecar::find_bwrap() {
        let mut command = Command::new(bwrap);
        command
            .env_clear()
            .env("HOME", "/check")
            .env("TMPDIR", "/check");
        command.args([
            "--die-with-parent",
            "--unshare-all",
            "--dev",
            "/dev",
            "--proc",
            "/proc",
            "--tmpfs",
            "/tmp",
        ]);
        for root in ["/usr", "/etc", "/bin", "/lib", "/lib64"] {
            command.args(["--ro-bind-try", root, root]);
        }
        command.arg("--ro-bind").arg(runtime).arg("/verifier");
        command.arg("--bind").arg(dir).args([
            "/check",
            "--chdir",
            "/check",
            "--",
            "/verifier/electron",
        ]);
        return command;
    }
    let program = if cfg!(windows) {
        "electron.exe"
    } else {
        "electron"
    };
    let mut command = Command::new(runtime.join(program));
    command
        .current_dir(dir)
        .env_clear()
        .env("HOME", dir)
        .env("TMPDIR", dir);
    command
}

fn run_checker(runtime: &Path, dir: &Path, cancel: &AtomicBool) -> std::io::Result<ExitStatus> {
    use process_wrap::std::{CommandWrap, KillOnDrop};

    // Let recovery flows change the runtime between launches, even on a slow test runner.
    #[cfg(feature = "test-tooling")]
    if let Some(gate) = std::env::var_os("GOOFS_TEST_CHECKER_BARRIER") {
        let proceed = dir.join("proceed");
        let start = Instant::now();
        while Path::new(&gate).is_file() && !proceed.is_file() && !cancel.load(Ordering::Relaxed) {
            if start.elapsed() > Duration::from_secs(30) {
                return Err(std::io::Error::other("waiting for the checker test"));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    // Missing ICU crashes Electron before its profile or log path is set. Only launch the packaged app.
    for file in [
        "icudtl.dat",
        "resources/app/package.json",
        "resources/app/verifier.cjs",
    ] {
        let meta = runtime.join(file).metadata()?;
        if !meta.is_file() || meta.len() == 0 {
            return Err(std::io::ErrorKind::InvalidData.into());
        }
    }
    let mut command = checker_command(runtime, dir);
    #[cfg(windows)]
    {
        let system = std::env::var_os("SystemRoot")
            .ok_or_else(|| std::io::Error::other("missing SystemRoot"))?;
        command
            .env("SystemRoot", &system)
            .env("WINDIR", &system)
            .env("PATH", Path::new(&system).join("System32"))
            .env("TMP", dir)
            .env("TEMP", dir)
            .env("USERPROFILE", dir)
            .env("LOCALAPPDATA", dir)
            .env("APPDATA", dir);
    }
    #[cfg(unix)]
    command.env("PATH", "/usr/bin:/bin");
    #[cfg(target_os = "linux")]
    command.args([
        "--ozone-platform=headless",
        "--ozone-override-screen-size=1920,1080",
    ]);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .arg("--disable-dev-shm-usage")
        .arg("--force-device-scale-factor=1")
        .arg("--disable-extensions")
        .arg("--disable-background-networking")
        .arg("--disable-component-update")
        .arg("--host-resolver-rules=MAP * ~NOTFOUND")
        .arg("--mute-audio")
        .arg("--lang=en-US")
        .arg("--user-data-dir=profile")
        .arg(format!("--window-size={PREVIEW_WIDTH},{PREVIEW_HEIGHT}"));
    let mut command = CommandWrap::from(command);
    #[cfg(unix)]
    command.wrap(process_wrap::std::ProcessGroup::leader());
    #[cfg(windows)]
    command
        .wrap(process_wrap::std::CreationFlags(0x0800_0000))
        .wrap(process_wrap::std::JobObject);
    command.wrap(KillOnDrop);
    // Cold Windows launches can spend more than ten seconds in the system's executable scan.
    let timeout = Duration::from_secs(if cfg!(windows) { 45 } else { 10 });
    let started = Instant::now();
    if cancel.load(Ordering::Relaxed) {
        return Err(std::io::ErrorKind::Interrupted.into());
    }
    let mut child = command.spawn()?;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(std::io::ErrorKind::Interrupted.into());
        }
        if let Some(status) = child.try_wait()? {
            tracing::debug!(ms = started.elapsed().as_millis(), "overlay check");
            return Ok(status);
        }
        if started.elapsed() >= timeout {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    console: Vec<String>,
    errors: Vec<String>,
    ready: bool,
    debug_ui: bool,
}

fn decode_frame(bytes: &[u8]) -> Option<(png::OutputInfo, Vec<u8>)> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    if reader.info().width != PREVIEW_WIDTH || reader.info().height != PREVIEW_HEIGHT {
        return None;
    }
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

fn capture_state(
    runtime: &Path,
    bundle: &str,
    state: &Value,
    cancel: &AtomicBool,
) -> GoofResult<PreviewStateReport> {
    let io = |error: std::io::Error| unavailable().with_cause(Cause::io(error.kind()));
    let temp = tempfile::Builder::new()
        .prefix("goofs-preview-")
        .tempdir()
        .map_err(io)?;
    let dir = temp.path();
    std::fs::write(
        dir.join("preview.html"),
        preview_html(bundle, state, &json!({})),
    )
    .map_err(io)?;
    let status = run_checker(runtime, dir, cancel).map_err(|error| {
        if cancel.load(Ordering::Relaxed) {
            GoofError::new("cancelled", "The overlay check was cancelled.")
        } else {
            io(error)
        }
    })?;
    if !status.success() {
        return Err(unavailable().with_cause(Cause::VerificationFailed));
    }
    let output = |name, limit| {
        super::fsutil::read_bounded(&dir.join(name), limit).map_err(|error| {
            unavailable().with_cause(error.cause.unwrap_or(Cause::InvalidResponse))
        })
    };
    let bytes = output("report.json", 1024 * 1024)?;
    let mut report: Report = serde_json::from_slice(&bytes).unwrap_or_default();
    if !report.ready {
        report
            .errors
            .push("the view did not answer the preview handshake".into());
    }
    let png = output("preview.png", 4 * 1024 * 1024)?;
    let mut overlay = overlay_evidence(&png).ok_or_else(unavailable)?;
    overlay.debug_ui = report.debug_ui;
    Ok(PreviewStateReport {
        label: String::new(),
        source: String::new(),
        screenshot: Some(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&png)
        )),
        overlay: Some(overlay),
        console: report.console,
        errors: report.errors,
    })
}

/// Captures the preview of every representative state through a real headless browser.
pub fn capture(
    resources: &Path,
    request: &PreviewCaptureRequest,
    cancel: &AtomicBool,
) -> GoofResult<PreviewCapture> {
    let Some(bundle_path) = request.view_bundle.as_ref() else {
        return Err(GoofError::new(
            "preview_unavailable",
            "the candidate has no view bundle to preview",
        ));
    };
    let bundle = std::fs::read_to_string(bundle_path)
        .map_err(|error| GoofError::new("io_error", format!("reading the view bundle: {error}")))?;
    let runtime = checker_dir(resources);
    let mut reports = Vec::with_capacity(request.states.len());
    let mut ok = !request.states.is_empty();
    for state in &request.states {
        let mut report = match capture_state(&runtime, &bundle, &state.state, cancel) {
            Ok(report) => report,
            Err(error)
                if matches!(
                    error.cause,
                    Some(Cause::RequestTimedOut | Cause::VerificationFailed)
                ) =>
            {
                // A stuck view needs a repair, not another resume of the same submitted code.
                check_ready(resources, cancel)?;
                return Err(GoofError::new(
                    "preview_failed",
                    "The overlay stopped responding or crashed. Fix loops and excessive work in the view.",
                ));
            }
            Err(error) => return Err(error),
        };
        report.label = state.label.clone();
        report.source = state.source.clone();
        if report.screenshot.is_none() || !report.errors.is_empty() {
            ok = false;
        }
        reports.push(report);
    }
    if !request.states.is_empty() && !ok {
        tracing::warn!(
            candidate = %request.candidate_id,
            "the preview captured errors; the candidate cannot be accepted"
        );
    }
    Ok(PreviewCapture {
        ok,
        states: reports,
    })
}
