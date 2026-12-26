use std::fs;
use std::io;
use std::path::Path;

const PENDING: &str = ".pending-launch";

fn version(name: &str) -> Option<[u32; 3]> {
    let mut parts = name.split('.');
    let mut result = [0; 3];
    for part in &mut result {
        let raw = parts.next()?;
        *part = raw.parse().ok()?;
        if part.to_string() != raw {
            return None;
        }
    }
    parts.next().is_none().then_some(result)
}

fn directory(path: &Path) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.is_dir()
}

// Older packages have no launch marker. Recognize their shipped files and leave mixed directories alone.
fn package(path: &Path) -> bool {
    let node = path.join("node");
    let runtime = if cfg!(windows) {
        node.join("node.exe")
    } else {
        node.join("bin/node")
    };
    directory(path)
        && only_packaged_files(path)
        && ["goofs", "harness", "prompts", "node_modules"]
            .iter()
            .all(|dir| directory(&path.join(dir)))
        && ["sidecar.mjs", "update.pub", "library.pub"]
            .iter()
            .all(|file| path.join(file).is_file())
        && (cfg!(windows) || directory(&node.join("bin")))
        && runtime.symlink_metadata().is_ok_and(|meta| meta.is_file())
        && (!cfg!(windows) || path.join("overlay/assets.json").is_file())
}

fn only_packaged_files(path: &Path) -> bool {
    fs::read_dir(path).is_ok_and(|mut entries| {
        entries.all(|entry| {
            let Ok(entry) = entry else { return false };
            match entry.file_name().to_str() {
                Some("sidecar.mjs" | "update.pub" | "library.pub" | PENDING) => {
                    entry.file_type().is_ok_and(|ty| ty.is_file())
                }
                Some("node" | "node_modules" | "harness" | "goofs" | "prompts" | "overlay") => {
                    directory(&entry.path())
                }
                #[cfg(windows)]
                Some("verifier") => {
                    directory(&entry.path())
                        && entry.path().join("electron.exe").is_file()
                        && entry.path().join("resources/app/verifier.cjs").is_file()
                }
                _ => false,
            }
        })
    })
}

pub(crate) fn after_launch(current: &Path) {
    if let Err(error) = prune(current) {
        tracing::warn!(%error, "could not check old app resources");
    }
}

fn prune(current: &Path) -> io::Result<()> {
    let Some(active) = current
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(version)
    else {
        return Ok(());
    };
    let Some(root) = current.parent().filter(|root| directory(root)) else {
        return Ok(());
    };
    if !package(current) {
        return Ok(());
    }
    let marker = current.join(PENDING);
    if marker.try_exists()? {
        fs::remove_file(marker)?;
    }
    let mut older = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let path = entry.path();
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if let Some(id) = name.strip_prefix(".goofs-retired-")
            && uuid::Uuid::try_parse(id).is_ok_and(|uuid| uuid.to_string() == id)
            && directory(&path)
            && only_packaged_files(&path)
        {
            if let Err(error) = fs::remove_dir_all(&path) {
                tracing::warn!(%error, "could not finish deleting retired app resources");
            }
            continue;
        }
        let Some(number) = version(name) else {
            continue;
        };
        if number < active && package(&path) {
            let launched = !path.join(PENDING).try_exists()?;
            older.push((launched, number, path));
        }
    }
    older.sort_unstable();
    if older.last().is_some_and(|(launched, ..)| *launched) {
        older.pop();
    }
    for (_, _, path) in older {
        // AppRun and Windows treat an existing version directory as complete, even after a crash.
        let retired = root.join(format!(".goofs-retired-{}", uuid::Uuid::new_v4()));
        if let Err(error) = fs::rename(&path, &retired).and_then(|()| fs::remove_dir_all(&retired))
        {
            tracing::warn!(%error, "could not retire old app resources");
        }
    }
    Ok(())
}
