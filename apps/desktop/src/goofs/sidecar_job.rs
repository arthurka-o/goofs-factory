//! One sidecar job: a Node process per job, spoken to over newline-delimited JSON.
//!
//! The process runs with a stripped environment in a scratch directory and its whole process
//! group is killed when the job ends. Requests carry the protocol fields plus the `dir` and
//! `options` keys the harness reads, and both result shapes the harness and the protocol use are
//! accepted; every result is revalidated here before anything is staged.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use goofs_protocol::{SidecarCheckResult, SidecarDiagnostic, SidecarDiagnosticSeverity};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::watch;

use crate::contract::fingerprint_bytes;

use super::error::{GoofError, GoofResult};
use super::fsutil::{self, Skip, truncate_chars};

/// Largest bundle the host accepts from the sidecar.
pub const MAX_BUNDLE_BYTES: u64 = 16 * 1024 * 1024;
/// Most files a generated draft may hold.
pub const MAX_DRAFT_FILES: usize = 64;
/// Largest generated draft in bytes.
pub const MAX_DRAFT_BYTES: u64 = 8 * 1024 * 1024;

/// One diagnostic reported by the sidecar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Diagnostic {
    pub code: String,
    pub severity: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected: Option<String>,
}

/// Whether any diagnostic is an error.
pub fn has_errors(diagnostics: &[Diagnostic]) -> bool {
    diagnostics.iter().any(|item| item.severity == "error")
}

/// The result of a typecheck or lint call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CheckOutcome {
    pub ok: bool,
    pub diagnostics: Vec<Diagnostic>,
}

/// A bundle the sidecar produced.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BundleArtifact {
    pub out_file: PathBuf,
    pub digest: String,
    pub byte_length: u64,
    pub warnings: Vec<String>,
    /// The asset list of a view bundle; the shell serves only these files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assets: Option<Value>,
    /// The audio cues the view bundle uses, from the sidecar manifest.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub audio_cues: Vec<String>,
}

fn audio_cues_of(value: &Value) -> Vec<String> {
    value
        .get("manifest")
        .and_then(|manifest| manifest.get("usedAudioCues"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// Where the harness resolves the authoring packages from.
#[derive(Debug, Clone, Default)]
pub struct HarnessPaths {
    pub root: Option<PathBuf>,
    pub sdk: Option<PathBuf>,
    pub primitives: Option<PathBuf>,
    pub react: Option<PathBuf>,
    pub react_dom: Option<PathBuf>,
    pub react_types: Option<PathBuf>,
}

impl HarnessPaths {
    /// Resolves the packages: environment overrides, bundled copies, then a checkout.
    pub fn resolve(resources: &Path) -> Self {
        let checkout = crate::sidecar::find_checkout_root();
        let pick = |env: &str, bundled: &str, repo: Option<PathBuf>| -> Option<PathBuf> {
            std::env::var_os(env)
                .map(PathBuf::from)
                .filter(|path| path.exists())
                .or_else(|| {
                    let path = resources.join("harness").join(bundled);
                    path.exists().then_some(path)
                })
                .or_else(|| repo.filter(|path| path.exists()))
        };
        Self {
            root: checkout.clone(),
            sdk: pick(
                "GOOFS_SDK_PATH",
                "goof-sdk",
                checkout
                    .as_ref()
                    .map(|root| root.join("packages").join("goof-sdk")),
            ),
            primitives: pick(
                "GOOFS_PRIMITIVES_PATH",
                "overlay-primitives",
                checkout
                    .as_ref()
                    .map(|root| root.join("packages").join("overlay-primitives")),
            ),
            react: pick(
                "GOOFS_REACT_PATH",
                "react",
                checkout
                    .as_ref()
                    .map(|root| root.join("node_modules").join("react")),
            ),
            react_dom: pick(
                "GOOFS_REACT_DOM_PATH",
                "react-dom",
                checkout.as_ref().map(|root| {
                    root.join("node_modules")
                        .join("react-dom")
                        .join("client.js")
                }),
            ),
            react_types: pick(
                "GOOFS_REACT_TYPES_PATH",
                "react-types",
                checkout
                    .as_ref()
                    .map(|root| root.join("node_modules").join("@types").join("react")),
            ),
        }
    }

    /// Whether every package a bundle needs was found.
    pub fn complete(&self) -> bool {
        self.sdk.is_some()
            && self.primitives.is_some()
            && self.react.is_some()
            && self.react_dom.is_some()
    }

    /// Options for esbuild bundling: the harness aliases package names to this entry path,
    /// and esbuild treats an entry file as a directory for subpath imports. Stage package
    /// directories whose root resolves to a directory so subpaths such as react/jsx-runtime
    /// and @goofs/goof-sdk/tokens resolve.
    pub fn bundle_options(&self, scratch: &Path) -> GoofResult<Value> {
        let base = scratch.join("harness-alias");
        fsutil::remove_tree(&base)?;
        let mut options = serde_json::Map::new();
        if let Some(root) = &self.root {
            options.insert("root".to_string(), json!(root.to_string_lossy()));
        }
        let stage_source = |name: &str, source: Option<&PathBuf>| -> GoofResult<Option<PathBuf>> {
            let Some(source) = source else {
                return Ok(None);
            };
            let Some(dir) = package_dir(source) else {
                return Ok(None);
            };
            let target = base.join(name);
            let source_dir = if dir.join("src").is_dir() {
                dir.join("src")
            } else {
                dir
            };
            fsutil::copy_tree(&source_dir, &target, Skip::TREE)?;
            let types = if target.join("index.ts").is_file() {
                "./index.ts"
            } else {
                "./index.tsx"
            };
            fsutil::write_atomic(
                &target.join("package.json"),
                format!(
                    "{{\"name\":\"goofs-{name}-alias\",\"type\":\"module\",\"types\":\"{types}\",\"exports\":{{\".\":\".\"}}}}"
                )
                .as_bytes(),
            )?;
            Ok(Some(target))
        };
        if let Some(sdk) = stage_source("sdk", self.sdk.as_ref())? {
            options.insert("sdk".to_string(), json!(sdk.to_string_lossy()));
        }
        if let Some(primitives) = stage_source("primitives", self.primitives.as_ref())? {
            options.insert(
                "primitives".to_string(),
                json!(primitives.to_string_lossy()),
            );
        }
        if let Some(react) = self.react.as_ref().and_then(|path| package_dir(path)) {
            let target = base.join("react");
            stage_package_links(&react, &target, &["package.json"])?;
            fsutil::write_atomic(
                &target.join("package.json"),
                br#"{"name":"goofs-react-alias","exports":{".":"."}}"#,
            )?;
            options.insert("react".to_string(), json!(target.to_string_lossy()));
        }
        if let Some(dom) = self.react_dom.as_ref().and_then(|path| package_dir(path)) {
            let target = base.join("react-dom");
            stage_package_links(&dom, &target, &["package.json", "index.js"])?;
            fsutil::write_atomic(
                &target.join("package.json"),
                br#"{"name":"goofs-react-dom-alias","exports":{".":"."}}"#,
            )?;
            let index = "'use strict';\nmodule.exports = require('./cjs/react-dom.production.js');\nObject.assign(module.exports, require('./cjs/react-dom-client.production.js'));\n";
            fsutil::write_atomic(&target.join("index.js"), index.as_bytes())?;
            options.insert(
                "reactDomClient".to_string(),
                json!(target.to_string_lossy()),
            );
        }
        Ok(Value::Object(options))
    }

    /// The path overrides the harness options accept.
    pub fn to_options(&self) -> Value {
        let mut options = serde_json::Map::new();
        let mut put = |key: &str, value: &Option<PathBuf>| {
            if let Some(path) = value {
                options.insert(
                    key.to_string(),
                    Value::String(path.to_string_lossy().to_string()),
                );
            }
        };
        put("root", &self.root);
        put("sdk", &self.sdk);
        put("primitives", &self.primitives);
        put("react", &self.react);
        put("reactDomClient", &self.react_dom);
        put("reactTypes", &self.react_types);
        Value::Object(options)
    }
}

/// How sidecar jobs are started.
#[derive(Debug, Clone)]
pub struct SidecarLauncher {
    pub script: Option<PathBuf>,
    pub node: String,
    pub timeout: Duration,
    pub paths: HarnessPaths,
}

impl SidecarLauncher {
    /// Resolves the sidecar script and the authoring packages for a profile.
    pub fn resolve(resources: &Path) -> Self {
        Self {
            script: crate::sidecar::resolve_script(resources),
            node: std::env::var("GOOFS_NODE").unwrap_or_else(|_| "node".to_string()),
            timeout: Duration::from_secs(300),
            paths: HarnessPaths::resolve(resources),
        }
    }

    /// Whether a sidecar can be started.
    pub fn available(&self) -> bool {
        self.script.is_some()
    }
}

type Progress<'a> = &'a mut (dyn FnMut(&str, &str, u8) + Send);

/// A running sidecar process.
pub struct SidecarJob {
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    child: Arc<Mutex<Option<Child>>>,
    pid: Option<u32>,
    cancel_tx: watch::Sender<bool>,
    cancel_rx: watch::Receiver<bool>,
    cancelled: Arc<AtomicBool>,
    stderr: Arc<Mutex<String>>,
    counter: u32,
    timeout: Duration,
    paths: HarnessPaths,
    scratch: PathBuf,
}

impl SidecarJob {
    /// Starts a sidecar in a scratch directory with a stripped environment.
    ///
    /// The cancel flag is shared with whoever owns the job: setting it kills the process group.
    pub async fn spawn(
        launcher: &SidecarLauncher,
        scratch: &Path,
        cancelled: Arc<AtomicBool>,
    ) -> GoofResult<Self> {
        let script = launcher.script.clone().ok_or_else(|| {
            GoofError::new("sidecar_unavailable", "the sidecar script is not installed")
        })?;
        if cancelled.load(Ordering::SeqCst) {
            return Err(GoofError::new("cancelled", "the sidecar job was cancelled"));
        }
        fsutil::ensure_dir(scratch)?;
        let mut command = Command::new(&launcher.node);
        command
            .arg(&script)
            .current_dir(scratch)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env_clear()
            .env(
                "PATH",
                std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".to_string()),
            )
            .env("HOME", scratch)
            .env("TMPDIR", scratch)
            .env("GOOFS_SCRATCH_DIR", scratch)
            .env("NO_COLOR", "1")
            .env("NODE_NO_WARNINGS", "1");
        #[cfg(unix)]
        {
            command.process_group(0);
        }
        let mut child = command
            .spawn()
            .map_err(|error| GoofError::new("sidecar_unavailable", error.to_string()))?;
        let pid = child.id();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| GoofError::new("sidecar_failed", "the sidecar has no stdout"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| GoofError::new("sidecar_failed", "the sidecar has no stdin"))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| GoofError::new("sidecar_failed", "the sidecar has no stderr"))?;
        let log = Arc::new(Mutex::new(String::new()));
        let sink = log.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let mut guard = sink.lock().expect("stderr mutex poisoned");
                guard.push_str(&line);
                guard.push('\n');
                if guard.len() > 4096 {
                    let keep = guard.len() - 4096;
                    guard.drain(..keep);
                }
            }
        });
        let (cancel_tx, cancel_rx) = watch::channel(false);
        Ok(Self {
            stdin,
            lines: BufReader::new(stdout).lines(),
            child: Arc::new(Mutex::new(Some(child))),
            pid,
            cancel_tx,
            cancel_rx,
            cancelled,
            stderr: log,
            counter: 0,
            timeout: launcher.timeout,
            paths: launcher.paths.clone(),
            scratch: scratch.to_path_buf(),
        })
    }

    /// Asks the running call to stop; the process group is killed.
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let _ = self.cancel_tx.send(true);
    }

    /// The last lines the sidecar wrote to stderr.
    pub fn stderr_tail(&self) -> String {
        self.stderr.lock().expect("stderr mutex poisoned").clone()
    }

    fn kill_now(&self) {
        let mut guard = self.child.lock().expect("sidecar mutex poisoned");
        if let Some(child) = guard.as_mut() {
            if let Some(pid) = self.pid {
                #[cfg(unix)]
                // The child owns its process group, so the signal reaches the whole job tree.
                unsafe {
                    libc::killpg(pid as i32, libc::SIGKILL);
                }
            }
            let _ = child.start_kill();
        }
    }

    /// Kills the sidecar and its whole process group.
    pub async fn shutdown(self) {
        let child = {
            let mut guard = self.child.lock().expect("sidecar mutex poisoned");
            guard.take()
        };
        if let Some(pid) = self.pid {
            #[cfg(unix)]
            // The child owns its process group, so the signal reaches the whole job tree.
            unsafe {
                libc::killpg(pid as i32, libc::SIGKILL);
            }
        }
        if let Some(mut child) = child {
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
    }

    /// Sends one request and waits for its result, reporting progress as it arrives.
    pub async fn call(
        &mut self,
        method: &str,
        params: Value,
        progress: Progress<'_>,
    ) -> GoofResult<Value> {
        self.counter += 1;
        let id = format!("r{}", self.counter);
        let request = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        let mut payload = serde_json::to_string(&request)?;
        payload.push('\n');
        if self.stdin.write_all(payload.as_bytes()).await.is_err() {
            return Err(
                GoofError::new("sidecar_failed", "the sidecar stopped reading")
                    .with_log_ref(self.log_ref()),
            );
        }
        let _ = self.stdin.flush().await;
        let deadline = tokio::time::Instant::now() + self.timeout;
        loop {
            let line = tokio::select! {
                changed = self.cancel_rx.changed() => {
                    if changed.is_ok() && *self.cancel_rx.borrow() {
                        self.kill_now();
                        return Err(GoofError::new("cancelled", "the sidecar job was cancelled"));
                    }
                    continue;
                }
                line = self.lines.next_line() => line,
                _ = tokio::time::sleep_until(deadline) => {
                    self.kill_now();
                    return Err(GoofError::new("sidecar_timeout", "the sidecar request timed out")
                        .retryable()
                        .with_log_ref(self.log_ref()));
                }
                _ = tokio::time::sleep(Duration::from_millis(100)) => {
                    if self.cancelled.load(Ordering::SeqCst) {
                        self.kill_now();
                        return Err(GoofError::new("cancelled", "the sidecar job was cancelled"));
                    }
                    continue;
                }
            };
            let Some(line) = line.map_err(|error| {
                GoofError::new("sidecar_failed", error.to_string()).with_log_ref(self.log_ref())
            })?
            else {
                return Err(
                    GoofError::new("sidecar_failed", "the sidecar closed its output")
                        .with_log_ref(self.log_ref()),
                );
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(message) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            if message.get("id").and_then(Value::as_str) != Some(id.as_str()) {
                continue;
            }
            if let Some(stage) = message.get("stage").and_then(Value::as_str) {
                let text = message
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let percent = message
                    .get("percent")
                    .and_then(Value::as_u64)
                    .unwrap_or(0)
                    .min(100) as u8;
                progress(stage, text, percent);
                continue;
            }
            match message.get("ok") {
                Some(Value::Bool(true)) => {
                    return Ok(message.get("value").cloned().unwrap_or(Value::Null));
                }
                Some(Value::Bool(false)) => {
                    let error = message.get("error").cloned().unwrap_or(Value::Null);
                    let tag = error
                        .get("tag")
                        .and_then(Value::as_str)
                        .unwrap_or("sidecar_error")
                        .to_string();
                    let text = error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("the sidecar reported an error")
                        .to_string();
                    let mut failure = GoofError::new(tag, text).with_log_ref(self.log_ref());
                    if let Some(path) = error.get("path").and_then(Value::as_str) {
                        failure = failure.with_path(path);
                    }
                    if let Some(expected) = error.get("expected").and_then(Value::as_str) {
                        failure = failure.with_expected(expected);
                    }
                    return Err(failure);
                }
                _ => continue,
            }
        }
    }

    fn log_ref(&self) -> String {
        fingerprint_bytes(self.stderr_tail().as_bytes())
    }

    /// Validates a goof directory with the harness.
    pub async fn validate_goof(&mut self, dir: &Path, progress: Progress<'_>) -> GoofResult<Value> {
        let params = json!({
            "_tag": "validateGoof",
            "packagePath": dir.to_string_lossy(),
            "dir": dir.to_string_lossy(),
        });
        self.call("validateGoof", params, progress).await
    }

    /// Typechecks the files of a goof directory.
    pub async fn typecheck(
        &mut self,
        dir: &Path,
        files: &[String],
        progress: Progress<'_>,
    ) -> GoofResult<CheckOutcome> {
        let mut options = self.paths.bundle_options(&self.scratch)?;
        if let Some(types) = &self.paths.react_types {
            options["reactTypes"] = json!(types.to_string_lossy());
        }
        options["files"] = json!(files);
        let params = json!({
            "_tag": "typecheck",
            "files": files,
            "dir": dir.to_string_lossy(),
            "options": options,
        });
        let value = self.call("typecheck", params, progress).await?;
        check_outcome(value)
    }

    /// Lints the files of a goof directory.
    pub async fn lint(
        &mut self,
        dir: &Path,
        files: &[String],
        progress: Progress<'_>,
    ) -> GoofResult<CheckOutcome> {
        let absolute: Vec<String> = files
            .iter()
            .map(|file| dir.join(file).to_string_lossy().to_string())
            .collect();
        let params = json!({
            "_tag": "lint",
            "files": files,
            "dir": dir.to_string_lossy(),
            "options": { "files": absolute },
        });
        let value = self.call("lint", params, progress).await?;
        check_outcome(value)
    }

    /// Bundles the logic of a goof into one plain script.
    pub async fn bundle_logic(
        &mut self,
        dir: &Path,
        entry: &str,
        out: &Path,
        progress: Progress<'_>,
    ) -> GoofResult<BundleArtifact> {
        self.bundle("bundleLogic", "bundleLogic", dir, entry, out, progress)
            .await
    }

    /// Bundles the view of a goof, with the installed overlay extension components.
    pub async fn bundle_view(
        &mut self,
        dir: &Path,
        entry: &str,
        out: &Path,
        progress: Progress<'_>,
    ) -> GoofResult<BundleArtifact> {
        self.bundle("bundleView", "bundleView", dir, entry, out, progress)
            .await
    }

    async fn bundle(
        &mut self,
        method: &str,
        tag: &str,
        dir: &Path,
        entry: &str,
        out: &Path,
        progress: Progress<'_>,
    ) -> GoofResult<BundleArtifact> {
        let options = self.paths.bundle_options(&self.scratch)?;
        let params = json!({
            "_tag": tag,
            "entryFile": entry,
            "outFile": out.to_string_lossy(),
            "dir": dir.to_string_lossy(),
            "options": options,
        });
        let value = self.call(method, params, progress).await?;
        if let Some(code) = value.get("code").and_then(Value::as_str) {
            if code.len() as u64 > MAX_BUNDLE_BYTES {
                return Err(GoofError::new(
                    "bundle_failed",
                    "bundle exceeds the size budget",
                ));
            }
            fsutil::write_atomic(out, code.as_bytes())?;
            return Ok(BundleArtifact {
                out_file: out.to_path_buf(),
                digest: fingerprint_bytes(code.as_bytes()),
                byte_length: code.len() as u64,
                warnings: string_list(value.get("warnings")),
                assets: value.get("assets").cloned(),
                audio_cues: audio_cues_of(&value),
            });
        }
        let out_file = value
            .get("outFile")
            .and_then(Value::as_str)
            .ok_or_else(|| GoofError::new("sidecar_output", "bundle result carries no output"))?;
        if Path::new(out_file) != out {
            return Err(GoofError::new(
                "sidecar_output",
                "bundle result names another file",
            ));
        }
        let bytes = fsutil::read_bounded(out, MAX_BUNDLE_BYTES)?;
        let digest = fingerprint_bytes(&bytes);
        if let Some(declared) = value.get("digest").and_then(Value::as_str)
            && super::fingerprint::normalize_digest(declared) != digest
        {
            return Err(GoofError::new(
                "sidecar_output",
                "bundle digest does not match its bytes",
            ));
        }
        Ok(BundleArtifact {
            out_file: out.to_path_buf(),
            digest,
            byte_length: bytes.len() as u64,
            warnings: string_list(value.get("warnings")),
            assets: value.get("assets").cloned(),
            audio_cues: audio_cues_of(&value),
        })
    }

    /// Lowers a panel file to a declarative tree without executing it.
    pub async fn compile_panel(
        &mut self,
        dir: &Path,
        panel_file: &str,
        out: &Path,
        progress: Progress<'_>,
    ) -> GoofResult<Value> {
        let params = json!({
            "_tag": "compilePanel",
            "entryFile": panel_file,
            "outFile": out.to_string_lossy(),
            "dir": dir.to_string_lossy(),
        });
        let value = self.call("compilePanel", params, progress).await?;
        let diagnostics = diagnostics_of(&value);
        if has_errors(&diagnostics) {
            return Err(
                GoofError::new("panel_compile_failed", "the panel did not compile")
                    .with_path(panel_file.to_string()),
            );
        }
        Ok(value)
    }

    /// Generates a starter draft; the harness never calls a model itself.
    pub async fn generate_draft(
        &mut self,
        params: Value,
        progress: Progress<'_>,
    ) -> GoofResult<BTreeMap<String, String>> {
        let mut request = params;
        if let Some(object) = request.as_object_mut() {
            object.insert(
                "_tag".to_string(),
                Value::String("generateDraft".to_string()),
            );
            if !object.contains_key("hints") {
                object.insert("hints".to_string(), Value::Array(Vec::new()));
            }
        }
        let value = self.call("generateDraft", request, progress).await?;
        let files = value
            .get("files")
            .and_then(Value::as_object)
            .ok_or_else(|| GoofError::new("sidecar_output", "draft result carries no files"))?;
        if files.len() > MAX_DRAFT_FILES {
            return Err(GoofError::new(
                "sidecar_output",
                "draft holds too many files",
            ));
        }
        let mut out = BTreeMap::new();
        let mut total = 0u64;
        for (name, content) in files {
            let path = fsutil::normalize_relative(name)
                .map_err(|error| error.with_path("generateDraft.files"))?;
            let text = content.as_str().ok_or_else(|| {
                GoofError::new("sidecar_output", "draft file is not text").with_path(path.clone())
            })?;
            total = total.saturating_add(text.len() as u64);
            if text.len() as u64 > fsutil::MAX_FILE_BYTES || total > MAX_DRAFT_BYTES {
                return Err(
                    GoofError::new("sidecar_output", "draft exceeds the size budget")
                        .with_path(path),
                );
            }
            out.insert(path, text.to_string());
        }
        Ok(out)
    }
}

impl Drop for SidecarJob {
    fn drop(&mut self) {
        self.kill_now();
    }
}

fn string_list(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(|text| truncate_chars(text, 256))
                .collect()
        })
        .unwrap_or_default()
}

fn package_dir(path: &Path) -> Option<PathBuf> {
    let resolved = std::fs::canonicalize(path).ok()?;
    if resolved.is_dir() {
        return Some(resolved);
    }
    let parent = resolved.parent()?;
    if parent.join("package.json").is_file() {
        return Some(parent.to_path_buf());
    }
    let grand = parent.parent()?;
    grand
        .join("package.json")
        .is_file()
        .then(|| grand.to_path_buf())
}

/// Links (or copies) the entries of a real package into a staged alias package directory.
fn stage_package_links(source: &Path, target: &Path, skip: &[&str]) -> GoofResult<()> {
    fsutil::ensure_dir(target)?;
    let entries = std::fs::read_dir(source)
        .map_err(|error| GoofError::new("io_error", format!("{}: {error}", source.display())))?;
    for entry in entries {
        let entry = entry.map_err(|error| {
            GoofError::new("io_error", format!("{}: {error}", source.display()))
        })?;
        let name = entry.file_name().to_string_lossy().to_string();
        if skip.contains(&name.as_str()) {
            continue;
        }
        let from = entry.path();
        let to = target.join(&name);
        #[cfg(unix)]
        {
            if std::os::unix::fs::symlink(&from, &to).is_ok() {
                continue;
            }
        }
        if from.is_dir() {
            fsutil::copy_tree(&from, &to, Skip::TREE)?;
        } else {
            let bytes = fsutil::read_bounded(&from, fsutil::MAX_FILE_BYTES)?;
            fsutil::write_atomic(&to, &bytes)?;
        }
    }
    Ok(())
}

/// The diagnostics of a sidecar result.
pub fn diagnostics_of(value: &Value) -> Vec<Diagnostic> {
    value
        .get("diagnostics")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| serde_json::from_value::<Diagnostic>(item.clone()).ok())
                .collect()
        })
        .unwrap_or_default()
}

fn check_outcome(value: Value) -> GoofResult<CheckOutcome> {
    let diagnostics = diagnostics_of(&value);
    let ok = value.get("ok").and_then(Value::as_bool).unwrap_or(false);
    let outcome = CheckOutcome {
        ok: ok && !has_errors(&diagnostics),
        diagnostics,
    };
    let protocol = protocol_diagnostics(&outcome.diagnostics)?;
    let result = SidecarCheckResult {
        ok: outcome.ok,
        diagnostics: protocol,
        duration_ms: 0,
    };
    result.validate()?;
    Ok(outcome)
}

/// Converts diagnostics to the generated contract shape and checks them.
pub fn protocol_diagnostics(diagnostics: &[Diagnostic]) -> GoofResult<Vec<SidecarDiagnostic>> {
    let mut out = Vec::new();
    for item in diagnostics.iter().take(256) {
        let severity = serde_json::from_value::<SidecarDiagnosticSeverity>(Value::String(
            item.severity.clone(),
        ))
        .unwrap_or(SidecarDiagnosticSeverity::Error);
        out.push(SidecarDiagnostic {
            code: truncate_chars(&item.code, 64),
            path: truncate_chars(item.path.as_deref().unwrap_or("sidecar"), 256),
            severity,
            expected: item
                .expected
                .as_ref()
                .filter(|text| !text.is_empty())
                .map(|text| truncate_chars(text, 256)),
            message: truncate_chars(&item.message, 512),
        });
    }
    Ok(out)
}
