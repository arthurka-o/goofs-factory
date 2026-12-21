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

# A second click should surface the current build without disturbing its server or resources.
desktop="$ROOT/target/debug/goofs-factory"
if [[ $# == 0 && -x "$desktop" ]] && "$desktop" --reopen 2>/dev/null; then
  exit 0
fi

restart="$HOME/.config/goofs-factory/restart-server.sh"
build=(cargo build -p goofs-desktop)
if [[ -x "$restart" ]]; then
  build+=(-p goofs-server)
fi

ensure_local_postgres() {
  # Other setups supply Postgres independently of Podman.
  command -v podman >/dev/null 2>&1 || return 0
  local db=goofs-postgres status rc=0
  podman container exists "$db" || rc=$?
  case "$rc" in
    0) status=$(podman inspect --type container --format '{{.State.Status}}' "$db") || return 1 ;;
    1) return 0 ;;
    *) return 1 ;;
  esac
  if [[ "$status" != running ]]; then
    log "starting $db"
    podman start "$db" >/dev/null || return 1
  fi
  local deadline=$((SECONDS + 30))
  until podman exec "$db" pg_isready -q -h 127.0.0.1 -p 5432 -t 1; do
    rc=$?
    (( rc == 1 || rc == 2 )) || return 1
    (( SECONDS < deadline )) || return 1
    sleep 0.5
  done
  log "$db ready"
}

restart_local_server() {
  local pidfile="$HOME/.local/share/goofs-factory-server/server.pid"
  local binary="$ROOT/target/debug/goofs-server" pid exe
  # The local helper signals the saved PID, which may have been reused since reboot.
  if [[ -f "$pidfile" ]]; then
    pid=$(<"$pidfile")
    [[ "$pid" =~ ^[1-9][0-9]*$ ]] || return 1
    if [[ -d "/proc/$pid" ]]; then
      exe=$(readlink "/proc/$pid/exe") || return 1
      [[ "$exe" == "$binary" || "$exe" == "$binary (deleted)" ]] || return 1
    fi
  fi
  "$restart" >/dev/null || return 1
  pid=$(<"$pidfile") || return 1
  [[ "/proc/$pid/exe" -ef "$binary" ]] || return 1
  curl -fsS --max-time 5 --noproxy '*' http://127.0.0.1:8787/healthz >/dev/null
}

if [ -t 1 ]; then
  echo "Building latest Goofs Factory..."
  if ! "${build[@]}" 2>&1 | tee -a "$LOG"; then
    echo "Build failed; see $LOG" >&2
    exit 1
  fi
else
  log "building latest goofs-factory"
  if command -v notify-send >/dev/null 2>&1; then
    notify-send -a "Goofs Factory" "Building latest version..." "The window will open when the build finishes."
  fi
  if ! "${build[@]}" >> "$LOG" 2>&1; then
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

if [[ -x "$restart" ]]; then
  if ! ensure_local_postgres 2>> "$LOG"; then
    log "goofs-postgres unavailable; check podman logs goofs-postgres"
    echo "Local Postgres unavailable; see $LOG" >&2
    if command -v notify-send >/dev/null 2>&1; then
      notify-send -a "Goofs Factory" "Local Postgres unavailable" "See $LOG"
    fi
    exit 1
  fi
  log "restarting local goofs-server"
  if ! restart_local_server 2>> "$LOG"; then
    log "local server restart failed; check the server PID and server.log"
    echo "Local server restart failed; see $LOG" >&2
    if command -v notify-send >/dev/null 2>&1; then
      notify-send -a "Goofs Factory" "Local server restart failed" "See $LOG"
    fi
    exit 1
  fi
  log "local goofs-server ready"
fi

exec "$desktop" "$@"
