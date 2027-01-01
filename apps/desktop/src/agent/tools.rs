//! The workspace tools of the agent: typed calls the host checks before they touch anything. Every path is
//! confined to the workspace root: no traversal, no symlink, no internal app path.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::goofs::fsutil::{self, Skip};
use crate::goofs::service::{GoofService, compact_validation_report};

use super::error::{AgentError, AgentResult};
use super::model::{AgentModelBroker, AgentModelRequest};
use super::permissions::{
    ACTION_DELETE, ACTION_FINISH, ACTION_GOOF_APPLY, ACTION_GOOF_PREVIEW, ACTION_GOOF_TEST,
    ACTION_GOOF_VALIDATE, ACTION_LIST, ACTION_MODEL, ACTION_MOVE, ACTION_READ, ACTION_WRITE,
};

/// The names the agent never reaches, whatever the rules say.
pub const DENIED_NAMES: &[&str] = &[
    "state",
    "states",
    "snapshot",
    "snapshots",
    "secrets",
    "secrets.json",
    "internal",
    ".internal",
    ".git",
    "goofs.db",
    "goofs.db-wal",
    "goofs.db-shm",
    "service.json",
];

/// The file kinds the agent never reaches.
pub const DENIED_EXTENSIONS: &[&str] = &[
    "db", "db-wal", "db-shm", "sqlite", "sqlite3", "key", "pem", "p12", "pfx",
];

/// The largest prompt the model tool forwards.
pub const MAX_MODEL_PROMPT_BYTES: usize = 256 * 1024;

/// The largest file the agent reads or writes.
pub const MAX_TOOL_FILE_BYTES: u64 = 1024 * 1024;
/// The most entries one listing returns.
pub const MAX_LIST_ENTRIES: usize = 2_000;

macro_rules! workspace_tool_enum {
    ($(
        $(#[$doc:meta])*
        $variant:ident { $($field:tt)* } => $name:literal, $availability:ident;
    )*) => {
        /// One tool the agent may call.
        #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
        #[serde(tag = "tool", rename_all = "snake_case", deny_unknown_fields)]
        pub enum WorkspaceTool {
            $(
                $(#[$doc])*
                #[serde(rename = $name)]
                $variant { $($field)* }
            ),*
        }

        const WORKSPACE_TOOL_TABLE: &[(&str, ToolAvailability)] = &[
            $(($name, ToolAvailability::$availability)),*
        ];
    };
}

#[derive(Clone, Copy)]
enum ToolAvailability {
    App,
    Build,
    Never,
}

fn scoped_diagnostics(report: &mut Value, root: &Path) {
    if report["preview"]["states"]
        .as_array()
        .is_some_and(|states| {
            states
                .iter()
                .any(|state| state["overlay"]["widgetOverlap"] == true)
        })
    {
        report["ok"] = json!(false);
        if let Some(errors) = report["errors"].as_array_mut() {
            errors.push(json!(crate::goofs::preview::WIDGET_OVERLAP));
        }
    }
    for name in ["validate", "typecheck", "lint"] {
        let Some(items) = report
            .pointer_mut(&format!("/checks/{name}/diagnostics"))
            .and_then(Value::as_array_mut)
        else {
            continue;
        };
        for item in items.iter_mut() {
            if let Some(path) = item["path"].as_str().map(Path::new)
                && path.is_absolute()
                && let Some(local) = path
                    .strip_prefix(root)
                    .ok()
                    .or_else(|| path.file_name().map(Path::new))
            {
                item["path"] = json!(local.to_string_lossy().replace('\\', "/"));
            }
        }
        items.dedup();
    }
}

fn workspace_root() -> String {
    ".".to_owned()
}

workspace_tool_enum! {
    /// Read one UTF-8 file from the goof workspace.
    ReadFile { path: String } => "read_file", App;
    /// Create or replace one file in the goof workspace.
    WriteFile { path: String, content: String } => "write_file", Build;
    /// Replace one exact, unique old_string in a UTF-8 file. Include enough context to match just once.
    EditFile {
        #[serde(alias = "file_path")]
        path: String,
        old_string: String,
        new_string: String,
    } => "edit_file", Build;
    /// List one directory, defaulting to the goof workspace root.
    ListFiles {
        #[serde(default = "workspace_root")]
        path: String,
    } => "list_files", App;
    /// Delete one file or directory from the goof workspace.
    Delete { path: String } => "delete", Build;
    /// Move or rename one path in the goof workspace.
    Move { from: String, to: String } => "move", Build;
    /// Check the staged goof, run its scenarios and return diagnostics, test results and preview status.
    ValidateGoof { goof_id: String } => "validate_goof", Build;
    /// Run the approved scenarios against the staged goof.
    TestGoof { goof_id: String } => "test_goof", Never;
    /// Capture the preview states of the staged goof.
    PreviewGoof { goof_id: String } => "preview_goof", Never;
    /// Apply the staged goof candidate to the workspace.
    ApplyGoof {
        goof_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        candidate_id: Option<String>,
    } => "apply_goof", Never;
    /// Ask the brokered model for a completion.
    ModelComplete { prompt: String } => "model_complete", Never;
    /// Report that the build finished, with a summary and caveats.
    Finish {
        summary: String,
        #[serde(default)]
        caveats: Vec<String>,
    } => "finish", Build;
}

impl WorkspaceTool {
    /// The permission action of the tool.
    pub fn action(&self) -> &'static str {
        match self {
            Self::ReadFile { .. } => ACTION_READ,
            Self::WriteFile { .. } | Self::EditFile { .. } => ACTION_WRITE,
            Self::ListFiles { .. } => ACTION_LIST,
            Self::Delete { .. } => ACTION_DELETE,
            Self::Move { .. } => ACTION_MOVE,
            Self::ValidateGoof { .. } => ACTION_GOOF_VALIDATE,
            Self::TestGoof { .. } => ACTION_GOOF_TEST,
            Self::PreviewGoof { .. } => ACTION_GOOF_PREVIEW,
            Self::ApplyGoof { .. } => ACTION_GOOF_APPLY,
            Self::ModelComplete { .. } => ACTION_MODEL,
            Self::Finish { .. } => ACTION_FINISH,
        }
    }

    /// The stable name of the tool.
    pub fn id(&self) -> &'static str {
        self.action()
    }

    /// The outward effect the tool has.
    pub fn effect(&self) -> &'static str {
        self.action()
    }

    /// The resource the rule matches.
    pub fn resource(&self) -> String {
        match self {
            Self::ReadFile { path }
            | Self::WriteFile { path, .. }
            | Self::EditFile { path, .. }
            | Self::ListFiles { path }
            | Self::Delete { path } => path.clone(),
            Self::Move { from, .. } => from.clone(),
            Self::ValidateGoof { goof_id }
            | Self::TestGoof { goof_id }
            | Self::PreviewGoof { goof_id }
            | Self::ApplyGoof { goof_id, .. } => goof_id.clone(),
            Self::ModelComplete { .. } => "model".to_string(),
            Self::Finish { .. } => "finish".to_string(),
        }
    }

    /// Whether the tool changes the workspace.
    pub fn mutates(&self) -> bool {
        matches!(
            self,
            Self::WriteFile { .. }
                | Self::EditFile { .. }
                | Self::Delete { .. }
                | Self::Move { .. }
                | Self::ApplyGoof { .. }
        )
    }

    /// The paths the tool touches, so a snapshot can be taken before it runs.
    pub fn paths(&self) -> Vec<String> {
        match self {
            Self::ReadFile { path }
            | Self::WriteFile { path, .. }
            | Self::EditFile { path, .. }
            | Self::ListFiles { path }
            | Self::Delete { path } => vec![path.clone()],
            Self::Move { from, to } => vec![from.clone(), to.clone()],
            Self::ValidateGoof { goof_id }
            | Self::TestGoof { goof_id }
            | Self::PreviewGoof { goof_id }
            | Self::ApplyGoof { goof_id, .. } => vec![format!("goofs/{goof_id}")],
            Self::ModelComplete { .. } | Self::Finish { .. } => Vec::new(),
        }
    }
}

/// What one tool call produced.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ToolOutcome {
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
}

impl ToolOutcome {
    /// A successful outcome.
    pub fn ok(value: Value) -> Self {
        Self {
            ok: true,
            tag: None,
            message: None,
            value: Some(value),
        }
    }

    /// A failed outcome.
    pub fn failed(tag: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            ok: false,
            tag: Some(tag.into()),
            message: Some(message.into()),
            value: None,
        }
    }

    /// The JSON shape the transcript carries.
    pub fn to_json(&self) -> Value {
        json!({
            "ok": self.ok,
            "tag": self.tag,
            "message": self.message,
            "value": self.value,
        })
    }
}

/// The candidate a scoped build session checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuildScope {
    pub goof_id: String,
    pub candidate_id: String,
}

/// What a tool call needs besides the tool itself.
pub struct ToolContext<'a> {
    pub tools: &'a WorkspaceTools,
    pub goofs: Option<&'a GoofService>,
    pub model: &'a dyn AgentModelBroker,
    pub scope: Option<&'a BuildScope>,
}

/// The largest tool result the model transcript keeps.
pub const MAX_TOOL_OUTPUT_BYTES: usize = 50 * 1024;
/// The most lines a tool result preview keeps.
pub const MAX_TOOL_OUTPUT_LINES: usize = 2_000;

/// Truncates a large tool text result with an explicit marker.
pub fn truncate_tool_output(text: &str) -> (String, bool) {
    let lines = text.lines().count();
    if text.len() <= MAX_TOOL_OUTPUT_BYTES && lines <= MAX_TOOL_OUTPUT_LINES {
        return (text.to_string(), false);
    }
    let mut out = String::new();
    let mut kept_lines = 0usize;
    for line in text.lines() {
        if kept_lines >= MAX_TOOL_OUTPUT_LINES {
            break;
        }
        let next_len = out.len() + line.len() + 1;
        if next_len > MAX_TOOL_OUTPUT_BYTES {
            break;
        }
        if !out.is_empty() {
            out.push('\n');
        }
        out.push_str(line);
        kept_lines += 1;
    }
    if kept_lines == 0 && !text.is_empty() {
        let mut end = MAX_TOOL_OUTPUT_BYTES.min(text.len());
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        out.push_str(&text[..end]);
        kept_lines = 1;
    }
    let omitted_bytes = text.len().saturating_sub(out.len());
    out.push_str(&format!(
        "\n... [truncated: kept {kept_lines} of {lines} lines, omitted {omitted_bytes} bytes]"
    ));
    (out, true)
}

struct ToolSchema {
    name: String,
    description: String,
    parameters: Value,
}

fn tool_schemas() -> &'static [ToolSchema] {
    static SCHEMAS: OnceLock<Vec<ToolSchema>> = OnceLock::new();
    SCHEMAS.get_or_init(|| {
        let schema = serde_json::to_value(schemars::schema_for!(WorkspaceTool))
            .unwrap_or_else(|_| json!({}));
        let branches = schema
            .get("oneOf")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        branches
            .into_iter()
            .filter_map(|mut branch| {
                let name = branch
                    .pointer("/properties/tool/const")
                    .and_then(Value::as_str)?
                    .to_string();
                let description = branch
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                if let Some(object) = branch.as_object_mut() {
                    object.remove("description");
                }
                if let Some(properties) =
                    branch.get_mut("properties").and_then(Value::as_object_mut)
                {
                    properties.remove("tool");
                }
                if let Some(required) = branch.get_mut("required").and_then(Value::as_array_mut) {
                    required.retain(|value| value.as_str() != Some("tool"));
                }
                Some(ToolSchema {
                    name,
                    description,
                    parameters: branch,
                })
            })
            .collect()
    })
}

/// JSON-schema tool definitions for one allow-list of workspace tools.
pub fn tool_definitions(tools: &[String]) -> Vec<Value> {
    tools
        .iter()
        .filter_map(|tool| {
            tool_schemas()
                .iter()
                .find(|schema| schema.name == *tool)
                .map(|schema| {
                    json!({
                        "name": schema.name,
                        "description": schema.description,
                        "parameters": schema.parameters,
                    })
                })
        })
        .collect()
}

/// The tool names a scoped build session may call.
pub fn build_tool_names() -> Vec<String> {
    WORKSPACE_TOOL_TABLE
        .iter()
        .filter(|(_, availability)| {
            matches!(
                availability,
                ToolAvailability::App | ToolAvailability::Build
            )
        })
        .map(|(name, _)| (*name).to_string())
        .collect()
}

/// The tool names an in-app agent session may call.
pub fn app_tool_names() -> Vec<String> {
    WORKSPACE_TOOL_TABLE
        .iter()
        .filter(|(_, availability)| matches!(availability, ToolAvailability::App))
        .map(|(name, _)| (*name).to_string())
        .collect()
}

/// The workspace the tools work on.
#[derive(Debug, Clone)]
pub struct WorkspaceTools {
    root: PathBuf,
    profile_root: PathBuf,
    builtin: Option<PathBuf>,
    max_file_bytes: u64,
}

impl WorkspaceTools {
    /// Opens the tools of a workspace root; the root is created when it does not exist.
    pub fn new(root: &Path, profile_root: &Path, builtin: Option<PathBuf>) -> AgentResult<Self> {
        std::fs::create_dir_all(root)?;
        let root = std::fs::canonicalize(root)?;
        let profile_root =
            std::fs::canonicalize(profile_root).unwrap_or_else(|_| profile_root.to_path_buf());
        Ok(Self {
            root,
            profile_root,
            builtin,
            max_file_bytes: MAX_TOOL_FILE_BYTES,
        })
    }

    /// Copies a curated built-in into the workspace when a tool mutates one of its paths.
    fn materialize_builtin(&self, relative: &str) -> AgentResult<()> {
        crate::goofs::workspace::materialize_builtin_for_path(
            &self.root,
            self.builtin.as_deref(),
            relative,
        )
        .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?;
        Ok(())
    }

    /// The canonical workspace root.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The largest file the tools read or write.
    pub fn max_file_bytes(&self) -> u64 {
        self.max_file_bytes
    }

    /// Resolves a relative path inside the workspace. The path may not traverse,
    /// cross a symlink or name an internal app path.
    pub fn resolve(&self, relative: &str) -> AgentResult<PathBuf> {
        let normalized = fsutil::normalize_relative(relative)
            .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?;
        self.deny_internal(&normalized)?;
        let path = fsutil::resolve_confined(&self.root, &normalized)
            .map_err(|error| AgentError::from(error).with_path(normalized.clone()))?;
        if path.starts_with(&self.profile_root) && !path.starts_with(&self.root) {
            return Err(AgentError::new(
                "path_denied",
                "the path is inside the app profile and not part of the workspace",
            )
            .with_path(normalized));
        }
        Ok(path)
    }

    /// Rejects the names and kinds the agent never reaches.
    pub fn deny_internal(&self, relative: &str) -> AgentResult<()> {
        for part in relative.split('/') {
            let lower = part.to_ascii_lowercase();
            if DENIED_NAMES.contains(&lower.as_str())
                || lower.starts_with("secrets.")
                || lower.starts_with("goofs.db")
            {
                return Err(AgentError::new(
                    "path_denied",
                    "this path holds app state and is never part of the agent workspace",
                )
                .with_path(relative.to_string()));
            }
        }
        let extension = Path::new(relative)
            .extension()
            .map(|value| value.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        if DENIED_EXTENSIONS.contains(&extension.as_str()) {
            return Err(AgentError::new(
                "path_denied",
                "this file kind is never part of the agent workspace",
            )
            .with_path(relative.to_string()));
        }
        Ok(())
    }

    /// Reads one file of the workspace.
    pub fn read(&self, relative: &str) -> AgentResult<Vec<u8>> {
        let path = self.resolve(relative)?;
        let bytes = fsutil::read_bounded(&path, self.max_file_bytes)
            .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?;
        Ok(bytes)
    }

    /// Writes one file of the workspace; the parents are created inside the root.
    pub fn write(&self, relative: &str, bytes: &[u8]) -> AgentResult<()> {
        if bytes.len() as u64 > self.max_file_bytes {
            return Err(
                AgentError::new("too_large", "the file exceeds the size budget")
                    .with_path(relative.to_string()),
            );
        }
        let path = self.resolve(relative)?;
        self.materialize_builtin(relative)?;
        if let Some(parent) = path.parent() {
            fsutil::ensure_dir(parent)
                .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?;
            let parent = std::fs::canonicalize(parent)
                .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?;
            if !parent.starts_with(&self.root) {
                return Err(AgentError::new(
                    "path_denied",
                    "the parent directory escaped the agent workspace",
                )
                .with_path(relative.to_string()));
            }
        }
        fsutil::write_atomic(&path, bytes)
            .map_err(|error| AgentError::from(error).with_path(relative.to_string()))
    }

    /// Lists one directory of the workspace.
    pub fn list(&self, relative: &str) -> AgentResult<Vec<Value>> {
        let normalized = if relative.is_empty() || relative == "." {
            String::new()
        } else {
            fsutil::normalize_relative(relative)
                .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?
        };
        let dir = if normalized.is_empty() {
            self.root.clone()
        } else {
            self.resolve(&normalized)?
        };
        let mut entries = Vec::new();
        let reading = std::fs::read_dir(&dir)
            .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?;
        for entry in reading.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            let path = if normalized.is_empty() {
                name.clone()
            } else {
                format!("{normalized}/{name}")
            };
            if self.deny_internal(&path).is_err() {
                continue;
            }
            if meta.is_dir() {
                entries.push(json!({ "path": path, "kind": "dir", "size": 0 }));
            } else if meta.is_file() {
                let digest = fsutil::read_bounded(&entry.path(), self.max_file_bytes)
                    .map(|bytes| crate::contract::fingerprint_bytes(&bytes))
                    .unwrap_or_default();
                entries.push(json!({
                    "path": path,
                    "kind": "file",
                    "size": meta.len(),
                    "digest": digest,
                }));
            }
            if entries.len() >= MAX_LIST_ENTRIES {
                return Err(AgentError::new(
                    "too_large",
                    "the listing exceeds the entry budget",
                ));
            }
        }
        entries.sort_by(|left, right| {
            left.get("path")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .cmp(
                    right
                        .get("path")
                        .and_then(Value::as_str)
                        .unwrap_or_default(),
                )
        });
        Ok(entries)
    }

    /// Deletes one file or directory of the workspace.
    pub fn delete(&self, relative: &str) -> AgentResult<()> {
        let path = self.resolve(relative)?;
        self.materialize_builtin(relative)?;
        let meta = std::fs::symlink_metadata(&path)
            .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?;
        if meta.is_dir() {
            fsutil::remove_tree(&path)
                .map_err(|error| AgentError::from(error).with_path(relative.to_string()))
        } else {
            std::fs::remove_file(&path)
                .map_err(|error| AgentError::from(error).with_path(relative.to_string()))
        }
    }

    /// Moves one path of the workspace.
    pub fn move_path(&self, from: &str, to: &str) -> AgentResult<()> {
        let source = self.resolve(from)?;
        let target = self.resolve(to)?;
        self.materialize_builtin(from)?;
        if target.exists() {
            return Err(
                AgentError::new("conflict", "the target path already exists")
                    .with_path(to.to_string()),
            );
        }
        if let Some(parent) = target.parent() {
            fsutil::ensure_dir(parent)
                .map_err(|error| AgentError::from(error).with_path(to.to_string()))?;
        }
        std::fs::rename(&source, &target)
            .map_err(|error| AgentError::from(error).with_path(from.to_string()))
    }

    /// The writer-lock key of one tool call.
    pub fn lock_key(&self, tool: &WorkspaceTool) -> String {
        match tool {
            WorkspaceTool::ValidateGoof { goof_id }
            | WorkspaceTool::TestGoof { goof_id }
            | WorkspaceTool::PreviewGoof { goof_id }
            | WorkspaceTool::ApplyGoof { goof_id, .. } => format!("goof:{goof_id}"),
            _ => format!("workspace:{}", self.root.display()),
        }
    }

    /// The digest of the whole workspace; approvals are bound to it.
    pub fn digest(&self) -> AgentResult<String> {
        let entries = fsutil::read_tree(&self.root, Skip::TREE).map_err(AgentError::from)?;
        Ok(fsutil::tree_sha256(&entries))
    }

    /// The digest of one path of the workspace.
    pub fn path_digest(&self, relative: &str) -> AgentResult<Option<String>> {
        let path = self.resolve(relative)?;
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            return Ok(None);
        };
        if !meta.is_file() {
            return Ok(None);
        }
        let bytes = fsutil::read_bounded(&path, self.max_file_bytes)
            .map_err(|error| AgentError::from(error).with_path(relative.to_string()))?;
        Ok(Some(crate::contract::fingerprint_bytes(&bytes)))
    }

    fn read_text(&self, path: &str) -> AgentResult<String> {
        String::from_utf8(self.read(path)?).map_err(|_| {
            AgentError::new("not_text", "the file is not text").with_path(path.to_owned())
        })
    }

    fn write_text(&self, path: &str, content: &str) -> AgentResult<ToolOutcome> {
        self.write(path, content.as_bytes())?;
        Ok(ToolOutcome::ok(json!({
            "path": path,
            "bytes": content.len(),
            "digest": crate::contract::fingerprint_bytes(content.as_bytes()),
        })))
    }

    /// Runs one tool.
    pub fn execute(&self, tool: &WorkspaceTool, ctx: &ToolContext<'_>) -> AgentResult<ToolOutcome> {
        match tool {
            WorkspaceTool::ReadFile { path } => {
                let text = self.read_text(path)?;
                let (content, truncated) = truncate_tool_output(&text);
                Ok(ToolOutcome::ok(json!({
                    "path": path,
                    "content": content,
                    "truncated": truncated,
                })))
            }
            WorkspaceTool::WriteFile { path, content } => self.write_text(path, content),
            WorkspaceTool::EditFile {
                path,
                old_string,
                new_string,
            } => {
                let mut text = self.read_text(path)?;
                let start = text.find(old_string).filter(|i| {
                    !old_string.is_empty() && old_string != new_string && text.rfind(old_string) == Some(*i)
                }).ok_or_else(|| AgentError::new(
                    "edit_mismatch",
                    "File unchanged. Use a different replacement and copy one exact, unique old_string from the current file, including surrounding lines if necessary.",
                ).with_path(path.clone()))?;
                text.replace_range(start..start + old_string.len(), new_string);
                self.write_text(path, &text)
            }
            WorkspaceTool::ListFiles { path } => {
                let entries = self.list(path)?;
                Ok(ToolOutcome::ok(json!({ "path": path, "entries": entries })))
            }
            WorkspaceTool::Delete { path } => {
                self.delete(path)?;
                Ok(ToolOutcome::ok(json!({ "path": path, "deleted": true })))
            }
            WorkspaceTool::Move { from, to } => {
                self.move_path(from, to)?;
                Ok(ToolOutcome::ok(json!({ "from": from, "to": to })))
            }
            WorkspaceTool::ValidateGoof { goof_id } | WorkspaceTool::TestGoof { goof_id } => {
                let goofs = ctx.goofs.ok_or_else(|| {
                    AgentError::new("goofs_unavailable", "the goof layer is not loaded")
                })?;
                if let Some(scope) = ctx.scope {
                    let mut report = goofs.validate_candidate_summary(&scope.candidate_id)?;
                    scoped_diagnostics(&mut report, self.root());
                    return Ok(ToolOutcome::ok(report));
                }
                if matches!(tool, WorkspaceTool::ValidateGoof { .. }) {
                    let report = serde_json::to_value(goofs.validate(goof_id)?)?;
                    return Ok(ToolOutcome::ok(compact_validation_report(&report)));
                }
                let candidates = goofs.candidates(Some(goof_id))?;
                let candidate = candidates.into_iter().next().ok_or_else(|| {
                    AgentError::new("not_found", "the goof has no staged candidate to test")
                        .with_path(goof_id.clone())
                })?;
                Ok(ToolOutcome::ok(json!({
                    "goofId": goof_id,
                    "candidateId": candidate.id,
                    "status": candidate.status,
                    "testHost": candidate.report.test_host,
                    "tests": candidate.report.tests,
                    "errors": candidate.report.checks.errors,
                })))
            }
            WorkspaceTool::PreviewGoof { goof_id } => {
                let goofs = ctx.goofs.ok_or_else(|| {
                    AgentError::new("goofs_unavailable", "the goof layer is not loaded")
                })?;
                let candidates = goofs.candidates(Some(goof_id))?;
                let candidate = candidates.into_iter().next().ok_or_else(|| {
                    AgentError::new("not_found", "the goof has no staged candidate to preview")
                        .with_path(goof_id.clone())
                })?;
                let preview = candidate.report.preview.as_ref();
                let states: Vec<Value> = preview
                    .map(|capture| {
                        capture
                            .states
                            .iter()
                            .map(|state| {
                                json!({
                                    "label": state.label,
                                    "source": state.source,
                                    "hasScreenshot": state.screenshot.as_deref().is_some_and(|shot| !shot.is_empty()),
                                    "overlay": state.overlay,
                                    "errors": state.errors,
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                Ok(ToolOutcome::ok(json!({
                    "goofId": goof_id,
                    "candidateId": candidate.id,
                    "previewStatus": candidate.report.preview_status,
                    "previewOk": preview.map(|capture| capture.ok),
                    "states": states,
                })))
            }
            WorkspaceTool::ApplyGoof {
                goof_id,
                candidate_id,
            } => {
                let goofs = ctx.goofs.ok_or_else(|| {
                    AgentError::new("goofs_unavailable", "the goof layer is not loaded")
                })?;
                let id = match candidate_id {
                    Some(id) => id.clone(),
                    None => goofs
                        .candidates(Some(goof_id))?
                        .into_iter()
                        .next()
                        .map(|candidate| candidate.id)
                        .ok_or_else(|| {
                            AgentError::new(
                                "not_found",
                                "the goof has no staged candidate to apply",
                            )
                            .with_path(goof_id.clone())
                        })?,
                };
                let outcome = goofs.accept(
                    &id,
                    crate::goofs::service::AcceptOptions {
                        accept_test_changes: false,
                        accept_view_change: false,
                        skip_preview: false,
                        reset_state: false,
                    },
                )?;
                Ok(ToolOutcome::ok(serde_json::to_value(outcome)?))
            }
            WorkspaceTool::Finish { summary, caveats } => Ok(ToolOutcome::ok(json!({
                "summary": summary,
                "caveats": caveats,
            }))),
            WorkspaceTool::ModelComplete { prompt } => {
                if prompt.len() > MAX_MODEL_PROMPT_BYTES {
                    return Err(AgentError::new(
                        "too_large",
                        "the model prompt exceeds the size budget",
                    ));
                }
                let request = AgentModelRequest {
                    model_attempt: 1,
                    session_id: "codemode".to_string(),
                    prompt: prompt.clone(),
                    history: Vec::new(),
                    tools: Vec::new(),
                    system: None,
                };
                let response = ctx.model.complete(&request)?;
                Ok(ToolOutcome::ok(serde_json::to_value(response)?))
            }
        }
    }
}
