#!/usr/bin/env bash
set -euo pipefail

cargo build --locked --release -p goofs-server
export GOOFS_SERVER_BIN="${CARGO_TARGET_DIR:-$PWD/target}/release/goofs-server"
export GOOFS_E2E_NO_BUILD=1
for flow in postgres-migrations beta-access beta-quota beta-reports; do
  node e2e/run.mjs "$flow"
done
timeout 5m node --input-type=module -e 'import run from "./e2e/flows/server.mjs"; await run()'

mkdir -p target/server-release
install -m 755 "$GOOFS_SERVER_BIN" target/server-release/goofs-server
git ls-tree HEAD -- Cargo.lock Cargo.toml rust-toolchain.toml .cargo \
  apps/server/src apps/server/Cargo.toml apps/server/build.rs apps/diagnostics.rs packages/protocol/rust |
  sha256sum | cut -d' ' -f1 > target/server-release/inputs
git ls-tree HEAD -- apps/server/src/db.rs apps/server/src/db |
  sha256sum | cut -d' ' -f1 > target/server-release/schema
