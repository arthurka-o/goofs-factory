#!/usr/bin/env bash
set -euo pipefail
export CARGO_PROFILE_DEV_DEBUG=0
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-1}"
export CARGO_INCREMENTAL=0
cargo fmt --all -- --check
cargo clippy -p goofs-protocol --all-targets -- -D warnings
cargo clippy -p goofs-server --all-targets -- -D warnings
cargo clippy -p goofs-desktop --no-default-features --features headless,test-tooling --all-targets -- -D warnings
cargo clippy -p goofs-desktop --no-default-features --features headless,test-tooling,rune-ui --all-targets -- -D warnings
if [[ $(uname -s) == Linux ]]; then
  cargo clippy -p goofs-desktop --features headless,test-tooling,embedded-preview --all-targets -- -D warnings
fi
cargo check -p goofs-protocol --all-targets
cargo check -p goofs-server --all-targets
cargo check -p goofs-desktop --no-default-features --features headless,test-tooling --all-targets
cargo check -p goofs-desktop --no-default-features --features headless,test-tooling,rune-ui --all-targets
