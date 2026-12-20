# Testing and Debugging Upgrade Plan

Status: Slice A and Slice B implemented, plus creation diagnostics and benchmark metrics. Section 6 remains the deferred backlog.

Read with: `AGENTS.md`, `docs/Desktop Plan.md` (Testing), and `docs/Implementation Contracts.md` (Goofs, SQLite, test RPC). Current commands are in `node scripts/debug.mjs --help` and `.opencode/skills/goofs-dev/SKILL.md`.

## Resume verification

Last verified state: `node scripts/check.mjs` and all 17 flows of `node e2e/run.mjs` passed with fresh binaries and synthetic loopback providers only (no live services, credentials, or user profiles). The last 17/17 run predates Managed restoration, layout and OBS work. Newest OBS changes are unbuilt and untested; latest Studio layout changes still require test.

Run from `/home/arthur/dev/goofs-factory`; rebuild staging/harness outside the wrapper because it mounts the repo read-only, and use the wrapper for checks, builds, and tests:

```bash
node packages/harness/scripts/build.mjs
node scripts/stage-resources.mjs
/scratch/goofs-outer/outer-exec.sh node scripts/check.mjs
/scratch/goofs-outer/outer-exec.sh /bin/bash -c '
set -euo pipefail
cargo build -p goofs-desktop --no-default-features --features headless,test-tooling,rune-ui
cargo build -p goofs-server
CARGO_TARGET_DIR=/target/e2e-release-target cargo build -p goofs-desktop --no-default-features --features headless'
for flow in security-behavior rune-ui creation-flow live-integrations desktop-server; do
  /scratch/goofs-outer/outer-exec.sh node e2e/run.mjs "$flow"
done
/scratch/goofs-outer/outer-exec.sh node e2e/run.mjs
```

The wrapper supplies genuine nested signed Debian Bubblewrap 0.8.0 (`/scratch/goofs-bubblewrap-apt/root/usr/bin/bwrap`, package `bookworm 0.8.0-2+deb12u1` from authenticated apt metadata) at `/usr/bin/bwrap` while desktop sidecar isolation stays unmodified. It sets `/target` cargo (`CARGO_HOME=/target/cargo-home`, `CARGO_TARGET_DIR=/target`, `CARGO_BUILD_JOBS=1`, `CARGO_INCREMENTAL=0`, `CARGO_PROFILE_DEV_DEBUG=0`, `CARGO_NET_OFFLINE=true`, `RUSTUP_HOME=/usr/local/rustup`), fresh binaries `/target/debug/goofs-factory`, `/target/debug/goofs-server`, `/target/e2e-release-target/debug/goofs-factory`, browser env `LD_LIBRARY_PATH=/target/audit/sysroot/usr/lib/x86_64-linux-gnu`, `PLAYWRIGHT_BROWSERS_PATH=/target/audit/pw-browsers`, and PostgreSQL `GOOFS_EMBEDDED_POSTGRES_DIR=/target/audit/pg/package`. Tests use only loopback fakes from [`e2e/lib/fake-services.mjs`](../e2e/lib/fake-services.mjs); staging and cache rules live in [`scripts/stage-resources.mjs`](../scripts/stage-resources.mjs), [`scripts/check.mjs`](../scripts/check.mjs), and [`e2e/lib/desktop.mjs`](../e2e/lib/desktop.mjs). Do not set `GOOFS_E2E_NO_BUILD` with stale binaries.

Fallback if `/scratch/goofs-outer` or `/scratch/goofs-bubblewrap-apt` is gone: recreate the worker-owned signed apt extraction/wrapper (or use another disposable root-capable Linux VM/CI with distro `bubblewrap` at `/usr/bin/bwrap`), ensure `/scratch/goofs-outer/{tmp/{home,config,cache,data},repo-target}` exists, and export the same environment above. Supported Bubblewrap paths are in [`apps/desktop/src/sidecar.rs`](../apps/desktop/src/sidecar.rs).

## 0. Release posture

- **In before release:** the debug CLI, committed scenarios, the agent skill, creation diagnostics/metrics, audio/overlay helpers, live smoke, and the non-crazy migration work in Slice A and Slice B.
- **Deliberately later:** the heavy machinery in §6: fixture worlds and story/playground catalogs, the full `rune-drive` protocol, `.runecap` capture/inspect, cassettes, parity/normalization harnesses, video/trace recipes, and host audio capture/mixing seams. These stay on the roadmap; none blocks release.
- **Audio decision:** all goof audio stays overlay/OBS-only. The desktop shell never owns playback. Tools verify audio through overlay WebSocket messages, overlay `AudioBridge` events, and WAV decoding.
- **Background service direction:** goofs may run under a background server while the UI is closed. Tools address the running profile/server and overlay HTTP/WS/browser surfaces; e2e flows do not read SQLite directly. The read-only `debug creation` inspection commands read the profile database for offline diagnosis.

## 1. Goals and constraints

- Agents use one committed entry point (`pnpm debug` / `node scripts/debug.mjs`) and committed scenarios, not new throwaway scripts in `/tmp`.
- Reuse `e2e/lib` and the existing test RPC; create one shared layer, not a second harness.
- Keep e2e deterministic: temp profiles, port 0, fake external services, event/quiescence waits, no fixed sleeps, no direct database seeding.
- Live checks are explicit opt-in. Posting to a real channel requires a visible flag/message; secrets, tokens, capabilities and prompt/TTS text never print.
- Release builds keep test/inspection features behind Cargo features; `security-guardrails.mjs` asserts release rejection.
- Failures print structured state (screen, focus, toast, instance state, overlay health, console errors) instead of raw timeout strings.
- Reusable behaviour lives in the CLI or a committed scenario.

## 2. Current state

### 2.1 Official assets

| Path | Role |
|---|---|
| `e2e/run.mjs`, `e2e/flows/*.mjs` | Deterministic flow runner; seventeen guarded flows; plain JS e2e. |
| `e2e/lib/desktop.mjs` | Test-mode desktop launcher, test JSON-RPC client, build/resource staging, profile lifecycle. |
| `e2e/lib/browser.mjs`, `fake-services.mjs`, `fake-ws.mjs` | Playwright Chromium and fake OBS/Twitch/LLM/TTS/HTTP/WS endpoints. |
| `e2e/lib/{ws,util,zip,postgres,server}.mjs` | WebSocket client, waits/assertions, zip, Postgres and server helpers. |
| `scripts/debug.mjs`, `scripts/debug/*.mjs` | Debug CLI and modules: desktop, ui, goof, creation, overlay, audio, live, shot, create, tts, packaged, redact. |
| `scripts/debug/scenarios/` | Committed UI, creation, live, TTS, shot scenarios and fixtures. |
| `scripts/ui-shot.mjs`, `scripts/preview.mjs` | Copied-profile Rune screenshots and headless preview. |
| `apps/desktop/src/test_rpc.rs`, `rune_ui/headless.rs` | Feature-gated JSON-RPC and `ui.*` snapshot/click/key/setInput bridge. |
| `.opencode/skills/goofs-dev/SKILL.md` | Agent-facing command map and debug rules. |
| `creation_events`, `agent_steps` tables | Durable model-call/tool-call/verification metrics and traces for benchmark/debug. |

### 2.2 Implemented debug surfaces

- **CLI:** `status`, `rpc`, `ui`, `shot`, `validate`, `create`, `creation list|show|replay`, `tts`, `overlay`, `audio`, `live-smoke`, `packaged-smoke`. Exact flags live in `scripts/debug.mjs --help` and the project skill.
- **Creation diagnostics:** `creation list/show/replay` inspect failed/complete jobs offline from a profile database, including stage timings, model calls by stage/model with tokens and durations, tool calls, verifier rounds/failures, budgets, event timeline and optional agent step trace. Test RPC `creation.trace` exposes the same job data; `goofs.validateCandidate` returns the compact builder-visible validation result.
- **Agent tooling:** builder validation/test tool results are compact structured payloads with explicit errors and no embedded preview images; preview results omit screenshot bytes. Validation errors report the exact `initialState` path and offending expression.
- **Metrics:** creation events record `job_created` metadata, `model_call`/`model_error`, `acceptance_frozen`/`acceptance_rejected`, `verification`, `delivered` and `failed` details; agent steps record per-call model context/tokens/duration/tools and tool input/result sizes, check/test outcomes and error summaries.
- **Scenarios and safety:** committed scenario format and fixtures; redaction helpers; live profile read-only unless explicitly switched to a copy; explicit `--send-chat` only; temp profile cleanup.

### 2.3 Open gaps

- Deferred work is tracked in §6. No release-blocking gaps from Slice A/B remain.
- Live-profile network/vendor probes beyond `live-smoke` scenarios still need explicit opt-in flags as new integrations arrive.

## 3. OpenCode reference

Inspected checkout: `anomalyco/opencode` at `~/dev/anomalyco/opencode`, HEAD `1427dd4` (2026-12-18). Patterns, not code to copy:

- **Implemented:** profile/service discovery and debug CLI (`status`/`rpc`), committed drive scenarios, temp environments/cleanup, redaction, fixture model JSON, screenshot/preset capture, UI snapshot/input driver over test RPC, audio/overlay diagnostics, packaged smoke.
- **Later:** fixture worlds/stories/playground, full `rune-drive` protocol, `.runecap` capture/inspect, HTTP/WS cassettes, parity/normalized comparisons, host audio tap/recorder, browser capture recipes, background service developer API.

## 4. Slice A and Slice B — implemented

- `scripts/debug.mjs` and `scripts/debug/` replaced the ad-hoc scripts in every surveyed category; `pnpm debug` is the single entry point.
- Committed scenarios, fixtures, presets, WAV fixtures and the project skill landed.
- Added `shot`, `create`, `creation list|show|replay`, `tts`, structured `ui.snapshot` with stable selectors/waits, overlay/live diagnostics, audio lifecycle fixtures, packaged smoke, and redaction/cleanup/security assertions.
- Creation diagnostics/metrics landed: durable creation/agent traces, compact agent-visible validation results, path-aware static validation errors, replay and trace RPC, and failure-path e2e coverage.
- `e2e/flows/debug-tooling.mjs` covers the CLI; `creation-flow.mjs` covers validation feedback, metrics and repair; `security-guardrails.mjs` asserts the flow list and release test-flag rejection.

## 5. Verification

Run `node scripts/check.mjs` and the affected e2e flows (`node e2e/run.mjs <flow>`). The debug tooling flow covers status, rpc, ui, validation, audio, overlay, live smoke, shot, create, creation diagnostics, tts, redaction and cleanup.

---

## 6. Later — OpenCode ideas kept on the roadmap

None of these block release; collect them here so they are not lost.

### 6.1 Fixture worlds, stories and playground

- Deterministic fixture generator (fixed seed, synthetic projects/sessions/goofs/instances/chat/Twitch/OBS/audio/scenes/failures).
- App-level `--fixture <file> --scene <name>` with isolated reads/writes and no external side effects.
- Story/playground catalog with `--list-stories`, `--list-scenes`, `--story`, `--playground`, `--variant`, `--knob`, triggers, replay and deterministic clock.
- Fresh fixture state per story; production components only; local side effects only.

### 6.2 Full semantic UI driver (`rune-drive` style)

- Versioned loopback WebSocket/Unix-socket protocol with handshake, capabilities, server identity and surface.
- Stable semantic snapshot IDs/roles/parent/focus/selection; `ui.click.semantic`, `ui.type`, `ui.press`, `ui.resize`, `ui.mouse`, `ui.captureImage`, waits and state queries.
- Manifest discovery (`GOOFS_DRIVE` registry equivalent), origin rejection, same-user socket protections.
- One client library used by e2e flows, copied-profile debugging, live smoke and headless capture.
- Committed scenarios that output proof JSON/screenshots and can run against a base checkout for before/after proof.

### 6.3 Inspector, capture and traces

- `--inspect-socket` JSON-RPC for tree/snapshot/input/wait/clock/action.
- Privacy-strict bounded `.runecap`-style diagnostic capture with off-UI encoding, atomic save, truncation flags.
- `capture inspect` / `capture diff` tooling; in-app rewind/recent-frame capture; perf trace sanitizer with explicit key allowlist.
- Video/frame/trace capture recipes (ffmpeg/H.264, fps/duration/scale/theme/pointer/strip, trace JSONL).

### 6.4 HTTP/WebSocket cassettes

- Record/replay for Twitch Helix/EventSub, OBS WebSocket, LLM/TTS vendors, update/library feeds.
- Canonical JSON matching, frame causality, atomic claim/replay, unused-interaction failure, delete-to-refresh, pre-write secret scan and redaction.
- Keep stateful handcrafted fakes for interactive flows; use cassettes for wire-shape fidelity.

### 6.5 Parity and normalized scenario comparisons

- Scenario modules with declarative setup/routes/events/actions/expectations/masks for timestamps/IDs/paths.
- Compare stdout/stderr/requests/files/snapshots semantically where order is free and exactly where it matters.
- Negative controls, deterministic clock, standalone focused repros and before/after base comparisons.

### 6.6 Audio capture/mixing seams

- Pure speech/playback/capture state machines with explicit own/cancel/stop/reap lifecycle.
- Host audio tap/recorder in overlay debug mode: PCM16/WAV encoding, 20 Hz RMS levels, bounded buffers.
- Mixing/resampling pure functions; fixture PCM chunk tests; synthetic virtual-sink/monitor verification.
- Ducking, overlapping clips, fade/loop/stop/delete/reload and leak assertions against real browser audio where possible.

### 6.7 In-app/overlay browser diagnostics

- Bounded per-tab console/network stores with truncation flags and header redaction.
- Frame extraction, profiling summaries, semantic accessibility/DOM snapshot, guarded key/chord injection.
- Expose through debug capture/inspect surfaces without enabling release inspection.

### 6.8 Background service developer API

When the OpenCode-style background server lands:

- First-class profile/service discovery and `debug api` streaming/API operations with the same auth path as the client.
- Structured log filtering (`run=`, `role=server|client`), log tail/tee, service start/stop/restart in dev.
- Session/goof export/import with sanitisation for seeding and reproducing real state.
- Dedicated debug endpoints (read-only inspection, cache eviction, heap/dump) gated to dev builds.

### 6.9 Test runtime speed (low priority, deferred)

- Profile first: measure per flow, build, stage, browser startup and individual UI actions across `e2e/run.mjs`, `e2e/lib/*` and `scripts/debug.mjs` scenarios (`scripts/debug/scenarios/`), recording wall time and peak memory before changing anything.
- Reuse fresh build outputs and staged inputs only while invalidated by source/config/manifest changes, through `ensureDesktopBuilt`, `ensureResourcesStaged` and `linkProfileResources` in `e2e/lib/desktop.mjs`; bind parallel independent flows by RAM/CPU and stop flows from launching competing builds.
- Reuse isolated infrastructure across flows while preserving per-flow profile, ports, credentials and database separation; real isolation and all normal full gates stay unchanged.
- Run only affected flows while iterating; run the complete suite at integration checkpoints. Acceptance requires equal scenario/action coverage plus before/after wall time and peak memory measurements.

## 7. Decisions

- Tool entry point: `pnpm debug` / `node scripts/debug.mjs`; Rust-side debug commands join later when the background service exists.
- Project skill location: `.opencode/skills/goofs-dev/SKILL.md`.
- Live Twitch posting is explicit only (`--send-chat`); tests use fake services by default.
- Audio checks are overlay/WS/WAV/Playwright based; no desktop audio path.
- Repository unit tests remain forbidden; tooling coverage lives in e2e flows/scenarios.
