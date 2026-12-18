#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
cd "$ROOT"

export PATH="$HOME/.cargo/bin:$HOME/.local/share/mise/shims:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
export CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}"
export CARGO_PROFILE_DEV_DEBUG="${CARGO_PROFILE_DEV_DEBUG:-0}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"

LOG_DIR="${XDG_STATE_HOME:-$HOME/.local/state}"
LOG="$LOG_DIR/goofs-factory-launch.log"
mkdir -p "$LOG_DIR"
log() { printf '[%s] %s\n' "$(date -Is)" "$*" >> "$LOG"; }

if [ -t 1 ]; then
  echo "Building latest Goofs Factory..."
  if ! cargo build -p goofs-desktop 2>&1 | tee -a "$LOG"; then
    echo "Build failed; see $LOG" >&2
    exit 1
  fi
else
  log "building latest goofs-factory"
  if command -v notify-send >/dev/null 2>&1; then
    notify-send -a "Goofs Factory" "Building latest version..." "The window will open when the build finishes."
  fi
  if ! cargo build -p goofs-desktop >> "$LOG" 2>&1; then
    log "build failed"
    if command -v notify-send >/dev/null 2>&1; then
      notify-send -a "Goofs Factory" "Build failed" "See $LOG"
    fi
    exit 1
  fi
fi

if command -v node >/dev/null 2>&1; then
  if ! node scripts/stage-resources.mjs >> "$LOG" 2>&1; then
    log "resource staging failed; launching with existing resources"
  fi
else
  log "node not found; skipping resource staging"
fi

if [ -t 1 ]; then
  exec node "$ROOT/scripts/dev-desktop.mjs" "$@"
else
  exec node "$ROOT/scripts/dev-desktop.mjs" "$@" >> "$LOG" 2>&1
fi
