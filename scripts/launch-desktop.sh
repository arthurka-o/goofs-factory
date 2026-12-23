#!/usr/bin/env bash
set -euo pipefail
started_ms=$(( ${EPOCHREALTIME/./} / 1000 ))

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

TIMINGS="$LOG_DIR/goofs-factory-iterations.jsonl"
run_id="$started_ms-$$"
revision=null dirty=null cargo_ms=null build_ms=null resources_ms=null db_ms=null restart_ms=null ready_ms=null
resources=skipped

now_ms() {
  local stamp=${EPOCHREALTIME/./}
  now=$((stamp / 1000))
}

record() {
  now_ms
  local total=$((now - started_ms))
  (( total >= 0 )) || return 0
  local row
  printf -v row '{"schema":1,"source":"launcher","event":"launcher","stack":"rust-rune","profile":"dev","runId":"%s","startedAtMs":%s,"status":"%s","revision":%s,"dirty":%s,"buildMs":%s,"cargoReportedMs":%s,"resources":"%s","resourcesMs":%s,"databaseMs":%s,"serverRestartMs":%s,"serverReadyMs":%s,"elapsedMs":%s}' \
    "$run_id" "$started_ms" "$1" "$revision" "$dirty" "$build_ms" "$cargo_ms" "$resources" "$resources_ms" "$db_ms" "$restart_ms" "$ready_ms" "$total"
  printf '%s\n' "$row" >> "$TIMINGS" || :
}

# A second click should surface the current build without disturbing its server or resources.
desktop="$ROOT/target/debug/goofs-factory"
if [[ $# == 0 && -x "$desktop" ]] && "$desktop" --reopen 2>/dev/null; then
  record reopened
  exit 0
fi

if oid=$(git rev-parse --verify HEAD 2>/dev/null) && [[ $oid =~ ^[0-9a-f]{40,64}$ ]]; then
  revision="\"$oid\""
  if changes=$(git status --porcelain --untracked-files=normal 2>/dev/null); then
    if [[ -z "$changes" ]]; then dirty=false; else dirty=true; fi
  fi
fi

restart="$HOME/.config/goofs-factory/restart-server.sh"
build=(cargo build -p goofs-desktop)
preview="$ROOT/target/debug/goofs-preview"
local_preview="$HOME/.local/lib/goofs-factory-dev/goofs-preview"
if [[ ! -e "$preview" && ! -L "$preview" && -x "$local_preview" ]]; then
  mkdir -p "$ROOT/target/debug"
  ln -s "$local_preview" "$preview"
fi
if [[ -x "$preview" ]]; then
  build+=(--features goofs-desktop/embedded-preview)
fi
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
  now_ms; before_build=$now
  if ! "${build[@]}" 2>&1 | tee -a "$LOG"; then
    now_ms; build_ms=$((now - before_build))
    record build_failed
    echo "Build failed; see $LOG" >&2
    exit 1
  fi
else
  log "building latest goofs-factory"
  if command -v notify-send >/dev/null 2>&1; then
    notify-send -a "Goofs Factory" "Building latest version..." "The window will open when the build finishes."
  fi
  now_ms; before_build=$now
  if ! "${build[@]}" >> "$LOG" 2>&1; then
    now_ms; build_ms=$((now - before_build))
    record build_failed
    log "build failed"
    if command -v notify-send >/dev/null 2>&1; then
      notify-send -a "Goofs Factory" "Build failed" "See $LOG"
    fi
    exit 1
  fi
fi

now_ms
build_ms=$((now - before_build))
# Keep Cargo's own duration comparable to historical launch logs.
cargo_line=$(tail -n 1 "$LOG" 2>/dev/null || :)
if [[ $cargo_line =~ Finished.*[[:space:]]in[[:space:]](([0-9]+)m[[:space:]])?([0-9]+)(\.([0-9]+))?s$ ]]; then
  fraction="${BASH_REMATCH[5]:-}000"
  cargo_ms=$(( (${BASH_REMATCH[2]:-0} * 60 + ${BASH_REMATCH[3]}) * 1000 + 10#${fraction:0:3} ))
fi
now_ms
before_stage=$now
if command -v node >/dev/null 2>&1; then
  if ! node scripts/stage-resources.mjs >> "$LOG" 2>&1; then
    resources=failed
    log "resource staging failed; launching with existing resources"
  else
    case "$(tail -n 1 "$LOG" 2>/dev/null || :)" in
      "resources: up to date"*) resources=cached ;;
      "resources: staged"*) resources=staged ;;
      *) resources=unknown ;;
    esac
  fi
  now_ms
  resources_ms=$((now - before_stage))
else
  log "node not found; skipping resource staging"
fi

now_ms
if [[ -x "$restart" ]]; then
  before_db=$now
  if ! ensure_local_postgres 2>> "$LOG"; then
    now_ms; db_ms=$((now - before_db))
    record database_failed
    log "goofs-postgres unavailable; check podman logs goofs-postgres"
    echo "Local Postgres unavailable; see $LOG" >&2
    if command -v notify-send >/dev/null 2>&1; then
      notify-send -a "Goofs Factory" "Local Postgres unavailable" "See $LOG"
    fi
    exit 1
  fi
  now_ms
  db_ms=$((now - before_db))
  before_restart=$now
  log "restarting local goofs-server"
  if ! restart_local_server 2>> "$LOG"; then
    now_ms; restart_ms=$((now - before_restart))
    record server_failed
    log "local server restart failed; check the server PID and server.log"
    echo "Local server restart failed; see $LOG" >&2
    if command -v notify-send >/dev/null 2>&1; then
      notify-send -a "Goofs Factory" "Local server restart failed" "See $LOG"
    fi
    exit 1
  fi
  now_ms
  restart_ms=$((now - before_restart))
  ready_ms=$((now - started_ms))
  log "local goofs-server ready"
fi

record desktop_exec
export GOOFS_LAUNCH_START_MS=$started_ms
exec "$desktop" "$@"
