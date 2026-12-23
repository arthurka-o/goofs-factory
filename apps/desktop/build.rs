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

fn main() {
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
