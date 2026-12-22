//! The user workspace: layout, confined file access and copy-on-write import of built-ins.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::contract::fingerprint_bytes;
use crate::storage::now_ms;

use super::error::{GoofError, GoofResult};
use super::fsutil::{self, FileEntry, Skip};
use super::manifest::{
    AuthoringManifest, GENERATED_FILE, LINEAGE_FILE, Lineage, is_goof_id, read_lineage,
    write_lineage,
};
use super::panel::PANEL_FILE;

/// Environment variable that points at the curated goof sources.
pub const CURATED_ENV: &str = "GOOFS_CURATED_GOOFS";

const CONFIG_SEED: &str =
    "{\n  // Goofs Factory workspace configuration (JSONC).\n  \"version\": 1\n}\n";

const AGENTS_SEED: &str = "# Goofs workspace\n\nThis folder is yours: goofs/, components/, themes/, prompts/, skills/, agents/, commands/, extensions/ and config.jsonc.\n\n- Edit files here; the app copies a built-in or curated item into goofs/ on first edit and never overwrites what you changed.\n- Keep instance state, snapshots, logs and secrets out of this folder; the app keeps them in its profile.\n- Live apply, state reset and paths outside this folder need your approval in the app.\n";

/// The directories and files of a workspace.
#[derive(Debug, Clone)]
pub struct WorkspaceLayout {
    pub root: PathBuf,
    pub goofs: PathBuf,
    pub components: PathBuf,
    pub themes: PathBuf,
    pub prompts: PathBuf,
    pub skills: PathBuf,
    pub agents: PathBuf,
    pub commands: PathBuf,
    pub extensions: PathBuf,
    pub config: PathBuf,
    pub agents_file: PathBuf,
}

impl WorkspaceLayout {
    /// Resolves the layout of a workspace root.
    pub fn of(root: &Path) -> Self {
        Self {
            goofs: root.join("goofs"),
            components: root.join("components"),
            themes: root.join("themes"),
            prompts: root.join("prompts"),
            skills: root.join("skills"),
            agents: root.join("agents"),
            commands: root.join("commands"),
            extensions: root.join("extensions"),
            config: root.join("config.jsonc"),
            agents_file: root.join("AGENTS.md"),
            root: root.to_path_buf(),
        }
    }

    /// The directories every workspace has.
    pub fn directories(&self) -> Vec<&Path> {
        vec![
            &self.goofs,
            &self.components,
            &self.themes,
            &self.prompts,
            &self.skills,
            &self.agents,
            &self.commands,
            &self.extensions,
        ]
    }
}

/// One entry of a workspace listing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceEntry {
    pub path: String,
    /// "file" or "dir".
    pub kind: String,
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub digest: Option<String>,
}

/// The result of copying a built-in or curated goof into the workspace.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkOutcome {
    pub id: String,
    pub path: PathBuf,
    pub lineage: Lineage,
    pub tree_sha256: String,
}

/// The user workspace plus the read-only built-in sources it shadows.
#[derive(Debug, Clone)]
pub struct Workspace {
    root: PathBuf,
    layout: WorkspaceLayout,
    builtin: Option<PathBuf>,
}

impl Workspace {
    /// Opens a workspace, creates the layout and seeds the files that are missing. Existing files are never
    /// overwritten; an optional git repository in the root is left alone.
    pub fn open(root: &Path, builtin: Option<PathBuf>) -> GoofResult<Self> {
        fsutil::ensure_dir(root)?;
        let root = std::fs::canonicalize(root)
            .map_err(|error| GoofError::new("io_error", format!("{}: {error}", root.display())))?;
        let layout = WorkspaceLayout::of(&root);
        for directory in layout.directories() {
            fsutil::ensure_dir(directory)?;
        }
        for (path, seed) in [
            (&layout.config, CONFIG_SEED),
            (&layout.agents_file, AGENTS_SEED),
        ] {
            if !path.exists() {
                fsutil::write_atomic(path, seed.as_bytes())?;
            }
        }
        Ok(Self {
            root,
            layout,
            builtin,
        })
    }

    /// The root of the workspace.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The layout of the workspace.
    pub fn layout(&self) -> &WorkspaceLayout {
        &self.layout
    }

    /// The read-only built-in and curated sources, when they exist.
    pub fn builtin(&self) -> Option<&Path> {
        self.builtin.as_deref()
    }

    /// Lists the workspace: relative paths only, with digests for files.
    pub fn list(&self) -> GoofResult<Vec<WorkspaceEntry>> {
        let mut entries = Vec::new();
        let mut stack = vec![(self.root.clone(), String::new())];
        while let Some((dir, prefix)) = stack.pop() {
            let reading = std::fs::read_dir(&dir).map_err(|error| {
                GoofError::new("io_error", format!("{}: {error}", dir.display()))
            })?;
            for entry in reading.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name == ".git" {
                    continue;
                }
                let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
                    continue;
                };
                if meta.file_type().is_symlink() {
                    continue;
                }
                let relative = if prefix.is_empty() {
                    name
                } else {
                    format!("{prefix}/{name}")
                };
                if meta.is_dir() {
                    entries.push(WorkspaceEntry {
                        path: relative.clone(),
                        kind: "dir".to_string(),
                        size: 0,
                        digest: None,
                    });
                    stack.push((entry.path(), relative));
                } else if meta.is_file() {
                    let bytes = fsutil::read_bounded(&entry.path(), fsutil::MAX_FILE_BYTES)?;
                    entries.push(WorkspaceEntry {
                        path: relative,
                        kind: "file".to_string(),
                        size: meta.len(),
                        digest: Some(fingerprint_bytes(&bytes)),
                    });
                }
                if entries.len() > fsutil::MAX_TREE_FILES {
                    return Err(GoofError::new(
                        "too_large",
                        "workspace listing exceeds the budget",
                    ));
                }
            }
        }
        entries.sort_by(|left, right| left.path.cmp(&right.path));
        Ok(entries)
    }

    /// Reads one file of the workspace.
    pub fn read(&self, relative: &str) -> GoofResult<Vec<u8>> {
        let path = fsutil::resolve_confined(&self.root, relative)?;
        fsutil::read_bounded(&path, fsutil::MAX_FILE_BYTES)
    }

    /// Writes one file of the workspace; parents are created inside the root.
    pub fn write(&self, relative: &str, bytes: &[u8]) -> GoofResult<WorkspaceEntry> {
        if bytes.len() as u64 > fsutil::MAX_FILE_BYTES {
            return Err(GoofError::new("too_large", "file exceeds the size budget"));
        }
        let normalized = fsutil::normalize_relative(relative)?;
        self.materialize_for_path(&normalized)?;
        let path = fsutil::resolve_confined(&self.root, &normalized)?;
        fsutil::write_atomic(&path, bytes)?;
        Ok(WorkspaceEntry {
            path: normalized,
            kind: "file".to_string(),
            size: bytes.len() as u64,
            digest: Some(fingerprint_bytes(bytes)),
        })
    }

    /// Copies a curated built-in into the workspace when a write targets its files.
    pub fn materialize_for_path(&self, relative: &str) -> GoofResult<Option<ForkOutcome>> {
        let Some(id) = goof_id_of_path(relative) else {
            return Ok(None);
        };
        self.materialize_goof(id)
    }

    /// Copies a curated built-in into the workspace under the same id; an existing copy is left alone.
    pub fn materialize_goof(&self, id: &str) -> GoofResult<Option<ForkOutcome>> {
        if !is_goof_id(id) || self.goof_dir(id)?.is_dir() || self.builtin_goof_dir(id).is_none() {
            return Ok(None);
        }
        match self.import_builtin(id, None, "curated") {
            Ok(outcome) => Ok(Some(outcome)),
            Err(error) if error.tag == "conflict" => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The directory of a workspace goof.
    pub fn goof_dir(&self, id: &str) -> GoofResult<PathBuf> {
        if !is_goof_id(id) {
            return Err(GoofError::new(
                "invalid_id",
                "goof id must match ^[a-z0-9][a-z0-9-]{0,63}$",
            )
            .with_path(id.to_string()));
        }
        Ok(self.layout.goofs.join(id))
    }

    /// The ids of the goofs in the workspace, sorted.
    pub fn workspace_ids(&self) -> Vec<String> {
        directory_names(&self.layout.goofs)
    }

    /// The ids of the built-in and curated goofs, sorted.
    pub fn builtin_ids(&self) -> Vec<String> {
        match self.builtin_dir() {
            Some(dir) => directory_names(&dir),
            None => Vec::new(),
        }
    }

    /// The directory that holds the built-in and curated goofs.
    pub fn builtin_dir(&self) -> Option<PathBuf> {
        let root = self.builtin.as_ref()?;
        let nested = root.join("goofs");
        if nested.is_dir() {
            Some(nested)
        } else {
            Some(root.clone())
        }
    }

    /// The directory of one built-in or curated goof.
    pub fn builtin_goof_dir(&self, id: &str) -> Option<PathBuf> {
        if !is_goof_id(id) {
            return None;
        }
        let dir = self.builtin_dir()?.join(id);
        dir.join("goof.json").is_file().then_some(dir)
    }

    /// Copies a built-in or curated goof into the workspace with lineage; the target must be free.
    pub fn import_builtin(
        &self,
        id: &str,
        new_id: Option<&str>,
        kind: &str,
    ) -> GoofResult<ForkOutcome> {
        let source = self
            .builtin_goof_dir(id)
            .ok_or_else(|| GoofError::new("not_found", "built-in goof is missing").with_path(id))?;
        let target_id = new_id.unwrap_or(id);
        let manifest = AuthoringManifest::read(&source)?;
        let parent_version = manifest.version_or_default();
        let (parent_digest, _) = fsutil::tree_sha256_of(&source, super::manifest::tree_skip())?;
        let lineage = Lineage {
            kind: kind.to_string(),
            parent_id: manifest.id.clone(),
            parent_version: Some(parent_version),
            parent_digest: Some(parent_digest),
            created_at_ms: now_ms(),
        };
        self.fork(&source, target_id, lineage)
    }

    /// Copies a goof into the workspace under its own id and records the lineage of the copy. The
    /// source is never touched and the target must be free.
    pub fn fork(&self, source: &Path, new_id: &str, lineage: Lineage) -> GoofResult<ForkOutcome> {
        let target = self.goof_dir(new_id)?;
        if target.exists() {
            return Err(
                GoofError::new("conflict", "workspace already holds this goof id")
                    .with_path(new_id.to_string()),
            );
        }
        if fsutil::has_symlinks(source, Skip::TREE) {
            return Err(
                GoofError::new("symlink_not_allowed", "a goof holds no symbolic links")
                    .with_path(new_id.to_string()),
            );
        }
        let manifest = AuthoringManifest::read(source)?;
        let skip = if manifest.id != new_id {
            Skip::new(&[".git", "node_modules"], &[GENERATED_FILE, LINEAGE_FILE])
        } else {
            Skip::new(&[".git", "node_modules"], &[LINEAGE_FILE])
        };
        fsutil::copy_tree(source, &target, skip)?;
        if manifest.id != new_id {
            AuthoringManifest::set_id(&target, new_id)?;
        }
        write_lineage(&target, &lineage)?;
        let (tree_sha256, _) = fsutil::tree_sha256_of(&target, super::manifest::tree_skip())?;
        Ok(ForkOutcome {
            id: new_id.to_string(),
            path: target,
            lineage,
            tree_sha256,
        })
    }

    /// Refreshes unmodified curated copies from their built-in source; edited copies are kept.
    pub fn refresh_curated_copies(&self) -> GoofResult<Vec<String>> {
        let mut refreshed = Vec::new();
        for id in self.workspace_ids() {
            let Ok(target) = self.goof_dir(&id) else {
                continue;
            };
            let Some(lineage) = read_lineage(&target) else {
                continue;
            };
            if lineage.kind != "curated" || lineage.parent_id != id {
                continue;
            }
            let Some(source) = self.builtin_goof_dir(&id) else {
                continue;
            };
            let Ok((current, _)) = fsutil::tree_sha256_of(&target, super::manifest::tree_skip())
            else {
                continue;
            };
            let Some(parent) = lineage.parent_digest.as_deref() else {
                continue;
            };
            if parent.to_ascii_lowercase() != current {
                continue;
            }
            let Ok((builtin_digest, _)) =
                fsutil::tree_sha256_of(&source, super::manifest::tree_skip())
            else {
                continue;
            };
            if builtin_digest == current {
                continue;
            }
            let Ok(manifest) = AuthoringManifest::read(&source) else {
                continue;
            };
            let token = uuid::Uuid::new_v4().to_string();
            let staging = self.layout.goofs.join(format!(".{id}.{token}.new"));
            let retired = self.layout.goofs.join(format!(".{id}.{token}.old"));
            let prepared = (|| -> GoofResult<()> {
                fsutil::copy_tree(
                    &source,
                    &staging,
                    Skip::new(
                        &[".git", "node_modules"],
                        &[GENERATED_FILE, LINEAGE_FILE, PANEL_FILE],
                    ),
                )?;
                write_lineage(
                    &staging,
                    &Lineage {
                        kind: "curated".to_string(),
                        parent_id: id.clone(),
                        parent_version: Some(manifest.version_or_default()),
                        parent_digest: Some(builtin_digest.clone()),
                        created_at_ms: now_ms(),
                    },
                )?;
                Ok(())
            })();
            if let Err(error) = prepared {
                let _ = fsutil::remove_tree(&staging);
                tracing::warn!(goof = %id, %error, "the curated copy was not refreshed");
                continue;
            }
            let swapped = (|| -> GoofResult<()> {
                fsutil::remove_tree(&retired)?;
                if target.exists() {
                    std::fs::rename(&target, &retired).map_err(|error| {
                        GoofError::new("io_error", format!("retiring the curated copy: {error}"))
                    })?;
                }
                if let Err(error) = std::fs::rename(&staging, &target) {
                    if retired.exists() {
                        let _ = std::fs::rename(&retired, &target);
                    }
                    return Err(GoofError::new(
                        "io_error",
                        format!("installing the curated copy: {error}"),
                    ));
                }
                fsutil::remove_tree(&retired)?;
                Ok(())
            })();
            match swapped {
                Ok(()) => refreshed.push(id),
                Err(error) => {
                    let _ = fsutil::remove_tree(&staging);
                    tracing::warn!(goof = %id, %error, "the curated copy was not refreshed");
                }
            }
        }
        Ok(refreshed)
    }

    /// Removes a workspace goof; built-in sources are never touched.
    pub fn remove_goof(&self, id: &str) -> GoofResult<()> {
        let dir = self.goof_dir(id)?;
        if !dir.exists() {
            return Err(GoofError::new("not_found", "workspace goof is missing").with_path(id));
        }
        fsutil::remove_tree(&dir)
    }

    /// The files of a workspace goof, with digests.
    pub fn goof_files(&self, id: &str) -> GoofResult<Vec<FileEntry>> {
        let dir = self.goof_dir(id)?;
        fsutil::list_files(&dir, super::manifest::tree_skip())
    }

    /// The lineage recorded for a workspace goof.
    pub fn lineage(&self, id: &str) -> Option<Lineage> {
        let dir = self.goof_dir(id).ok()?;
        read_lineage(&dir)
    }
}

/// The goof id a workspace relative path belongs to, when it targets a goof directory.
pub fn goof_id_of_path(relative: &str) -> Option<&str> {
    let rest = relative.strip_prefix("goofs/")?;
    let id = rest.split('/').next()?;
    is_goof_id(id).then_some(id)
}

/// Copies a curated built-in into a workspace root when a path edit targets it.
pub fn materialize_builtin_for_path(
    root: &Path,
    builtin: Option<&Path>,
    relative: &str,
) -> GoofResult<Option<ForkOutcome>> {
    let Some(builtin) = builtin else {
        return Ok(None);
    };
    let Some(id) = goof_id_of_path(relative) else {
        return Ok(None);
    };
    let workspace = Workspace {
        root: root.to_path_buf(),
        layout: WorkspaceLayout::of(root),
        builtin: Some(builtin.to_path_buf()),
    };
    workspace.materialize_goof(id)
}

/// Resolves the read-only built-in sources: the option, the environment, or the profile resources.
pub fn resolve_builtin(explicit: Option<&Path>, profile_resources: &Path) -> Option<PathBuf> {
    let candidates = [
        explicit.map(Path::to_path_buf),
        std::env::var_os(CURATED_ENV)
            .map(PathBuf::from)
            .filter(|path| !path.as_os_str().is_empty()),
        Some(profile_resources.join("goofs")),
    ];
    candidates.into_iter().flatten().find(|path| path.is_dir())
}

fn directory_names(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| is_goof_id(name))
        .collect();
    names.sort();
    names
}

/// Whether a file belongs to a workspace listing (the lineage file is part of a goof).
pub fn is_lineage_file(relative: &str) -> bool {
    relative == LINEAGE_FILE
}
