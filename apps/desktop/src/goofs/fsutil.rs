//! Confined file helpers: every path stays inside one root, symlinks are never followed.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use crate::contract::fingerprint_bytes;

use super::error::{GoofError, GoofResult};

/// Largest single file the goof layer reads or writes.
pub const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
/// Largest number of files in one tree.
pub const MAX_TREE_FILES: usize = 4096;
/// Largest total size of one tree.
pub const MAX_TREE_BYTES: u64 = 64 * 1024 * 1024;
/// Longest relative path.
pub const MAX_PATH_LEN: usize = 256;
/// Deepest relative path.
pub const MAX_PATH_DEPTH: usize = 16;

/// One file of a tree.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct FileEntry {
    pub path: String,
    pub size: u64,
    pub digest: String,
}

#[derive(Debug, Clone)]
struct WalkedFile {
    path: String,
    absolute: PathBuf,
    size: u64,
}

/// Checks a relative path: no absolute prefix, no traversal, no separators other than `/`.
pub fn normalize_relative(path: &str) -> GoofResult<String> {
    if path.is_empty() {
        return Err(GoofError::new("invalid_path", "path must not be empty"));
    }
    if path.len() > MAX_PATH_LEN {
        return Err(
            GoofError::new("invalid_path", "path exceeds the length limit")
                .with_expected(format!("length <= {MAX_PATH_LEN}")),
        );
    }
    if path.contains('\0') || path.contains('\\') || path.starts_with('/') {
        return Err(GoofError::new(
            "invalid_path",
            "path must be relative and use '/'",
        ));
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        return Err(GoofError::new(
            "invalid_path",
            "path must not carry a drive prefix",
        ));
    }
    let mut parts = Vec::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return Err(GoofError::new(
                "invalid_path",
                "path must not traverse or repeat separators",
            ));
        }
        if part.chars().any(char::is_control) {
            return Err(GoofError::new(
                "invalid_path",
                "path contains control characters",
            ));
        }
        parts.push(part);
    }
    if parts.len() > MAX_PATH_DEPTH {
        return Err(GoofError::new("invalid_path", "path is nested too deeply")
            .with_expected(format!("depth <= {MAX_PATH_DEPTH}")));
    }
    Ok(parts.join("/"))
}

/// Resolves a relative path inside a root; no component may be a symlink.
pub fn resolve_confined(root: &Path, relative: &str) -> GoofResult<PathBuf> {
    let normalized = normalize_relative(relative)?;
    let base = std::fs::canonicalize(root)
        .map_err(|error| GoofError::new("io_error", format!("workspace root: {error}")))?;
    let mut current = base;
    for part in normalized.split('/') {
        current.push(part);
        if let Ok(meta) = std::fs::symlink_metadata(&current)
            && meta.file_type().is_symlink()
        {
            return Err(
                GoofError::new("symlink_not_allowed", "path crosses a symbolic link")
                    .with_path(normalized),
            );
        }
    }
    Ok(current)
}

/// Names skipped while walking a tree.
#[derive(Debug, Clone, Copy)]
pub struct Skip<'a> {
    pub dirs: &'a [&'a str],
    pub files: &'a [&'a str],
}

impl Skip<'static> {
    /// Directories and files that never belong to a goof tree.
    pub const TREE: Skip<'static> = Skip {
        dirs: &[".git", "node_modules"],
        files: &[],
    };
}

impl<'a> Skip<'a> {
    /// Builds a skip list.
    pub const fn new(dirs: &'a [&'a str], files: &'a [&'a str]) -> Self {
        Self { dirs, files }
    }
}

fn walk(root: &Path, skip: Skip<'_>) -> GoofResult<Vec<WalkedFile>> {
    let mut out = Vec::new();
    let mut total = 0u64;
    let mut stack = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = stack.pop() {
        let entries = std::fs::read_dir(&dir)
            .map_err(|error| GoofError::new("io_error", format!("{}: {error}", dir.display())))?;
        for entry in entries {
            let entry = entry.map_err(|error| {
                GoofError::new("io_error", format!("{}: {error}", dir.display()))
            })?;
            let name = entry.file_name().to_string_lossy().to_string();
            let meta = std::fs::symlink_metadata(entry.path()).map_err(|error| {
                GoofError::new("io_error", format!("{}: {error}", entry.path().display()))
            })?;
            let file_type = meta.file_type();
            if file_type.is_symlink() {
                continue;
            }
            let relative = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            if relative.matches('/').count() > MAX_PATH_DEPTH {
                return Err(
                    GoofError::new("invalid_path", "tree is nested too deeply").with_path(relative)
                );
            }
            if file_type.is_dir() {
                if skip.dirs.contains(&name.as_str()) {
                    continue;
                }
                stack.push((entry.path(), relative));
            } else if file_type.is_file() {
                if skip.files.contains(&relative.as_str()) || skip.files.contains(&name.as_str()) {
                    continue;
                }
                total = total.saturating_add(meta.len());
                out.push(WalkedFile {
                    path: relative,
                    absolute: entry.path(),
                    size: meta.len(),
                });
                if out.len() > MAX_TREE_FILES || total > MAX_TREE_BYTES {
                    return Err(GoofError::new(
                        "too_large",
                        "tree exceeds the file count or size budget",
                    ));
                }
            }
        }
    }
    out.sort_by(|left, right| left.path.cmp(&right.path));
    Ok(out)
}

/// Whether a tree holds at least one symbolic link below the root.
pub fn has_symlinks(root: &Path, skip: Skip<'_>) -> bool {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                return true;
            }
            if meta.is_dir() && !skip.dirs.contains(&name.as_str()) {
                stack.push(entry.path());
            }
        }
    }
    false
}

/// Lists the regular files of a tree with their digests; symlinks are skipped.
pub fn list_files(root: &Path, skip: Skip<'_>) -> GoofResult<Vec<FileEntry>> {
    let mut out = Vec::new();
    for file in walk(root, skip)? {
        let bytes = read_bounded(&file.absolute, MAX_FILE_BYTES)?;
        out.push(FileEntry {
            path: file.path,
            size: file.size,
            digest: fingerprint_bytes(&bytes),
        });
    }
    Ok(out)
}

/// Reads the contents of every regular file of a tree, sorted by relative path.
pub fn read_tree(root: &Path, skip: Skip<'_>) -> GoofResult<Vec<(String, Vec<u8>)>> {
    let mut out = Vec::new();
    for file in walk(root, skip)? {
        out.push((file.path, read_bounded(&file.absolute, MAX_FILE_BYTES)?));
    }
    Ok(out)
}

/// The SHA-256 of a tree: sorted relative paths with the digest of every file.
pub fn tree_sha256(entries: &[(String, Vec<u8>)]) -> String {
    let mut sorted: Vec<&(String, Vec<u8>)> = entries.iter().collect();
    sorted.sort_by(|left, right| left.0.cmp(&right.0));
    let mut payload = Vec::new();
    for (path, bytes) in sorted {
        payload.extend_from_slice(path.as_bytes());
        payload.push(0);
        payload.extend_from_slice(fingerprint_bytes(bytes).as_bytes());
        payload.push(b'\n');
    }
    fingerprint_bytes(&payload)
}

/// The SHA-256 of the tree below a root, with the file listing it covers.
pub fn tree_sha256_of(root: &Path, skip: Skip<'_>) -> GoofResult<(String, Vec<FileEntry>)> {
    let entries = read_tree(root, skip)?;
    let digest = tree_sha256(&entries);
    let listing = entries
        .into_iter()
        .map(|(path, bytes)| FileEntry {
            path,
            size: bytes.len() as u64,
            digest: fingerprint_bytes(&bytes),
        })
        .collect();
    Ok((digest, listing))
}

/// Reads one file with a size bound.
pub fn read_bounded(path: &Path, max: u64) -> GoofResult<Vec<u8>> {
    let meta = std::fs::metadata(path)
        .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display())))?;
    if !meta.is_file() {
        return Err(GoofError::new("not_a_file", "path is not a regular file")
            .with_path(path.display().to_string()));
    }
    if meta.len() > max {
        return Err(GoofError::new("too_large", "file exceeds the size budget")
            .with_path(path.display().to_string())
            .with_expected(format!("<= {max} bytes")));
    }
    let file = std::fs::File::open(path)
        .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display())))?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display())))?;
    if bytes.len() as u64 > max {
        return Err(GoofError::new("too_large", "file exceeds the size budget")
            .with_path(path.display().to_string()));
    }
    Ok(bytes)
}

/// Writes a file atomically: a sibling temporary file is renamed over the target.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> GoofResult<()> {
    let parent = path
        .parent()
        .ok_or_else(|| GoofError::new("invalid_path", "path has no parent directory"))?;
    std::fs::create_dir_all(parent)
        .map_err(|error| GoofError::new("io_error", format!("{}: {error}", parent.display())))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    let temporary = parent.join(format!(".{}.{}.tmp", name, uuid::Uuid::new_v4()));
    let result = (|| -> GoofResult<()> {
        let mut file = std::fs::File::create(&temporary).map_err(|error| {
            GoofError::new("io_error", format!("{}: {error}", temporary.display()))
        })?;
        file.write_all(bytes).map_err(|error| {
            GoofError::new("io_error", format!("{}: {error}", temporary.display()))
        })?;
        file.sync_all().map_err(|error| {
            GoofError::new("io_error", format!("{}: {error}", temporary.display()))
        })?;
        set_mode(&temporary, 0o644)?;
        std::fs::rename(&temporary, path)
            .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display())))?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

/// Sets permissions on unix; other platforms keep the default.
pub fn set_mode(path: &Path, mode: u32) -> GoofResult<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
            .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display())))?;
    }
    #[cfg(not(unix))]
    {
        let _ = (path, mode);
    }
    Ok(())
}

/// Creates a directory and its parents.
pub fn ensure_dir(path: &Path) -> GoofResult<()> {
    std::fs::create_dir_all(path)
        .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display())))
}

/// Removes a directory tree or a file when it exists.
pub fn remove_tree(path: &Path) -> GoofResult<()> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => std::fs::remove_file(path)
            .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display()))),
        Ok(meta) if meta.is_dir() => std::fs::remove_dir_all(path)
            .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display()))),
        Ok(_) => std::fs::remove_file(path)
            .map_err(|error| GoofError::new("io_error", format!("{}: {error}", path.display()))),
        Err(_) => Ok(()),
    }
}

/// Copies the regular files of a tree; the destination must be absent or empty.
pub fn copy_tree(source: &Path, destination: &Path, skip: Skip<'_>) -> GoofResult<Vec<String>> {
    if destination.exists()
        && std::fs::read_dir(destination)
            .map(|mut entries| entries.next().is_some())
            .unwrap_or(true)
    {
        return Err(
            GoofError::new("conflict", "destination already holds files")
                .with_path(destination.display().to_string()),
        );
    }
    ensure_dir(destination)?;
    let mut copied = Vec::new();
    for file in walk(source, skip)? {
        let target = destination.join(&file.path);
        if let Some(parent) = target.parent() {
            ensure_dir(parent)?;
        }
        let bytes = read_bounded(&file.absolute, MAX_FILE_BYTES)?;
        write_atomic(&target, &bytes)?;
        copied.push(file.path);
    }
    Ok(copied)
}

/// Whether a path names a text file the package rules scan.
pub fn is_text_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [
        ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".jsonc", ".md", ".css", ".html",
        ".txt", ".svg", ".yaml", ".yml", ".toml", ".psy",
    ]
    .iter()
    .any(|suffix| lower.ends_with(suffix))
}

/// The first remote URL in a text, if any; loopback hosts are not remote.
pub fn find_remote_url(text: &str) -> Option<String> {
    const SCHEMES: [&str; 5] = ["http://", "https://", "ws://", "wss://", "ftp://"];
    const STOP: [char; 15] = [
        '/', '?', '#', '"', '\'', ')', '<', '>', ' ', '\\', '\n', '\r', '\t', '`', ',',
    ];
    let lower = text.to_ascii_lowercase();
    let mut best: Option<(usize, String)> = None;
    for scheme in SCHEMES {
        let mut from = 0;
        while let Some(offset) = lower[from..].find(scheme) {
            let start = from + offset;
            let rest = &text[start + scheme.len()..];
            let host: String = rest.chars().take_while(|c| !STOP.contains(c)).collect();
            let host_lower = host.to_ascii_lowercase();
            let loopback = host_lower == "127.0.0.1"
                || host_lower.starts_with("127.0.0.1:")
                || host_lower == "localhost"
                || host_lower.starts_with("localhost:")
                || host_lower == "[::1]"
                || host_lower.starts_with("[::1]:");
            if !host.is_empty() && !loopback {
                let end = start + scheme.len() + host.len();
                if best.as_ref().is_none_or(|(position, _)| start < *position) {
                    best = Some((start, text[start..end].to_string()));
                }
            }
            from = start + scheme.len();
        }
    }
    best.map(|(_, url)| url)
}

/// Truncates a string to a character budget without splitting a character.
pub fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max).collect()
}
