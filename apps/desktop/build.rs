#![allow(clippy::disallowed_types)]

use std::path::PathBuf;
use std::process::Command;

fn git(args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .args(args)
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn check_update_build() {
    println!("cargo:rustc-check-cfg=cfg(update_windows)");
    let vars = [
        "GOOFS_UPDATE_CHANNEL",
        "GOOFS_UPDATE_VERSION",
        "GOOFS_UPDATE_URL",
        "GOOFS_UPDATE_KEY",
    ];
    for key in vars {
        println!("cargo:rerun-if-env-changed={key}");
    }
    if vars.iter().all(|key| std::env::var_os(key).is_none()) {
        return;
    }
    for key in vars {
        assert!(
            std::env::var(key).is_ok_and(|s| !s.trim().is_empty()),
            "set {key} for update builds"
        );
    }
    let channel = std::env::var("GOOFS_UPDATE_CHANNEL").expect("checked GOOFS_UPDATE_CHANNEL");
    assert!(matches!(channel.as_str(), "beta" | "stable"));
    let version = std::env::var("GOOFS_UPDATE_VERSION").expect("checked GOOFS_UPDATE_VERSION");
    assert!(
        version.split('.').count() == 3
            && version
                .split('.')
                .all(|n| n.parse::<u32>().is_ok_and(|v| v.to_string() == n)),
        "use a numeric major.minor.patch release"
    );
    let url = std::env::var("GOOFS_UPDATE_URL").expect("checked GOOFS_UPDATE_URL");
    assert!(
        url.starts_with("https://")
            || (std::env::var("PROFILE").as_deref() == Ok("debug")
                && url.starts_with("http://127.0.0.1:")),
        "use an HTTPS feed for distributed updates"
    );
    let key = std::env::var("GOOFS_UPDATE_KEY").expect("checked GOOFS_UPDATE_KEY");
    assert!(
        key.len() == 44
            && key.ends_with('=')
            && key[..43]
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/')),
        "use the base64 public key printed by scripts/update-feed.mjs"
    );
    if std::env::var_os("GOOFS_BETA_URL").is_some() {
        assert_eq!(channel, "beta");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rustc-cfg=update_windows");
    }
}

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=icon.rc");
        println!("cargo:rerun-if-changed=../../assets/icons/goofs-factory.ico");
        winresource::WindowsResource::new()
            .set_resource_file(concat!(env!("CARGO_MANIFEST_DIR"), "/icon.rc"))
            .compile_for("goofs-factory")
            .expect("embed the Goofs Factory icon");
    }
    println!("cargo:rerun-if-env-changed=GOOFS_CHANGELOG");
    println!("cargo:rustc-check-cfg=cfg(release_notes)");
    if let Some(path) = std::env::var_os("GOOFS_CHANGELOG") {
        println!("cargo:rerun-if-changed={}", PathBuf::from(path).display());
        println!("cargo:rustc-cfg=release_notes");
    }
    check_update_build();
    println!("cargo:rerun-if-env-changed=GOOFS_BETA_URL");
    println!("cargo:rustc-check-cfg=cfg(beta_windows)");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("GOOFS_BETA_URL").as_deref() == Ok("https://goofs.arthurka.eu")
    {
        println!("cargo:rustc-cfg=beta_windows");
    }
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src");
    println!("cargo:rerun-if-changed=../../Cargo.toml");

    if let Some(git_dir) = git(&["rev-parse", "--absolute-git-dir"]) {
        let dir = PathBuf::from(git_dir);
        let head = dir.join("HEAD");
        println!("cargo:rerun-if-changed={}", head.display());
        if let Ok(content) = std::fs::read_to_string(&head)
            && let Some(reference) = content.trim().strip_prefix("ref: ")
        {
            println!("cargo:rerun-if-changed={}", dir.join(reference).display());
        }
        println!("cargo:rerun-if-changed={}", dir.join("index").display());
        println!(
            "cargo:rerun-if-changed={}",
            dir.join("packed-refs").display()
        );
    }

    let commit = git(&["rev-parse", "--short=7", "HEAD"]).unwrap_or_else(|| "unknown".to_string());
    let number = git(&["rev-list", "--count", "HEAD"]).unwrap_or_else(|| "0".to_string());
    let dirty = git(&["status", "--porcelain"])
        .map(|status| !status.is_empty())
        .unwrap_or(false);
    let suffix = if dirty { ".dirty" } else { "" };

    println!("cargo:rustc-env=GOOFS_BUILD_COMMIT={commit}");
    println!("cargo:rustc-env=GOOFS_BUILD_NUMBER={number}");
    println!("cargo:rustc-env=GOOFS_BUILD_SUFFIX={suffix}");
}
