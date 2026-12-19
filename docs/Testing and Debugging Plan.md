# Testing and Debugging Upgrade Plan

Status: Slice A and Slice B implemented. Later remains the roadmap backlog.

Read with: `AGENTS.md`, `docs/Desktop Plan.md` (Testing), and `docs/Implementation Contracts.md` (Goofs and e2e).

## 0. Release posture

Before release we ship the practical debugging and testing layer, not every OpenCode mechanism.

- **In before release:** the debug CLI, committed scenarios, the agent skill, audio/overlay helpers, live smoke, and the remaining non-crazy migration work in Slice A and Slice B.
- **Deliberately later:** the heavy machinery listed in §6: fixture worlds and story/playground catalogs, the full `rune-drive` protocol, `.runecap` capture/inspect, cassettes, parity/normalization harnesses, video/trace recipes, and host audio capture/mixing seams. These stay on the roadmap; none blocks release.
- **Audio decision:** all goof audio stays overlay/OBS-only. The desktop shell never owns playback. Tools verify audio through overlay WebSocket messages, overlay `AudioBridge` events, and WAV decoding.
- **Background service direction:** goofs may run under a background server while the UI is closed. Tools address the running profile/server and overlay HTTP/WS/browser surfaces; they do not assume the native window is open and do not read SQLite in tests.

## 1. Goals and constraints

- Agents use one committed entry point (`pnpm debug` / `node scripts/debug.mjs`) and committed scenarios, not new throwaway scripts in `/tmp`.
- Reuse `e2e/lib` and the existing test RPC; create one shared layer, not a second harness.
- Keep e2e deterministic: temp profiles, port 0, fake external services, event/quiescence waits, no fixed sleeps, no direct database seeding.
- Live checks are explicit opt-in. Posting to a real channel requires a visible flag/message; secrets, tokens, capabilities and prompt/TTS text never print.
- Release builds keep test/inspection features behind Cargo features; `security-guardrails.mjs` continues to assert release rejection.
- Failures print structured state (screen, focus, toast, instance state, overlay health, console errors) instead of raw timeout strings.
- Every reusable behaviour added to a debug script either becomes a CLI feature or a committed scenario. Promote first, script second.

## 2. Current state

### 2.1 Official assets already in the repo

| Path | Role |
|---|---|
| `e2e/run.mjs`, `e2e/flows/*.mjs` | Deterministic flow runner; seventeen guarded flows; plain JS e2e. |
| `e2e/lib/desktop.mjs` | Test-mode desktop launcher, test JSON-RPC client, build/resource staging, profile lifecycle. |
| `e2e/lib/browser.mjs` | Playwright Chromium with software GL and autoplay flags. |
| `e2e/lib/fake-services.mjs`, `fake-ws.mjs` | Fake OBS/Twitch/LLM/TTS/HTTP/WS endpoints. |
| `e2e/lib/ws.mjs`, `util.mjs`, `zip.mjs`, `postgres.mjs`, `server.mjs` | WebSocket client, waits/assertions, zip, Postgres and server helpers. |
| `scripts/ui-shot.mjs` | Copied-profile Rune `--snap` screenshots for named screens. |
| `scripts/preview.mjs`, `dev-desktop.mjs` | Headless preview and watch/rebuild/restart loop. |
| `scripts/link-opencode-session.mjs`, `apps/desktop/src/opencode_session.rs` | Error-report bridge to an OpenCode session. |
| `apps/desktop/src/test_rpc.rs` | Feature-gated newline JSON-RPC for `--test-mode --test-rpc`. |
| `apps/desktop/src/rune_ui/headless.rs` | `ui.*` snapshot/click/key/setInput bridge used by Rune e2e. |

### 2.2 Ad-hoc scripts surveyed (outside the repo)

Inputs examined while planning live under `/tmp/opencode/` and `.agent-tmp/`; they are outside the repo and are not dependencies.

| Category | Examples | Repeated work | Replacement |
|---|---|---|---|
| UI driving | `debug-ui.mjs`, `debug-palette.mjs`, `test-error-bridge*.mjs`, `test-creation.mjs`, `test-real-prompt.mjs`, `prepare-review-shot.mjs` | Launch temp desktop, poll `ui.snapshot`, click/setInput, print creation/toasts, write scripted model JSON | `pnpm debug ui --script ...`, committed scenarios and fixtures |
| TTS download/progress | `test-tts-progress.mjs`, `test-local-tts.mjs` | Navigate Settings > TTS, download catalog model, poll progress, call `integrations.tts.speak` | Committed UI/live scenario plus `audio`/TTS checks |
| Candidate/goof validation | `debug-candidate.mjs` ... `debug-candidate6.mjs` | Copy candidate source to temp workspace, mutate logic/state/test, call `goofs.validate`, print scenario report | `pnpm debug validate --source ...` |
| Live integration probing | `live-chat-audio-test.mjs`, `live-overlay-audio-test.mjs`, `live-overlay-debug.mjs` | Read `service.json` port/capability, connect overlay WS/page, read keychain token, call Twitch Helix, decode WAV, inspect state | `pnpm debug live-smoke --instance ... --send-chat ...` |
| Overlay probing | `.agent-tmp/overlay-smoke*.mjs`, `overlay-eval.mjs`, `overlay-shot.mjs`, `list-targets.mjs` | Raw Chrome CDP launch, navigate, evaluate, screenshot, collect console errors | `pnpm debug overlay` using `e2e/lib/browser.mjs` and Playwright |
| Review screenshots | `prepare-review-shot.mjs`, `/tmp/opencode/ui-shots` | Seed creation/profile then call Rune `--snap` | Committed `shot` presets on top of `scripts/ui-shot.mjs` |
| View/recipe probes | `.agent-tmp/browser/runner.mjs`, `recipe-probe.mjs` | Bundle and evaluate one view or simulation function | Fold into e2e fixtures or the relevant scenario |

### 2.3 Gaps

- No documented agent-facing command; every session invents launch, polling and dump code.
- No committed UI action scripts or model-response fixtures outside specific e2e flows.
- No shared WAV/PCM assertion helper; live scripts each reimplemented parsing.
- No live-profile smoke path; previous live debugging read SQLite directly instead of state/WS surfaces.
- No single place to validate a candidate workspace copy and print scenario failures.
- No project skill telling agents which tool to reach for and what rules apply.
- Scripted debug output can print capabilities or service internals; no shared redaction helper.

## 3. OpenCode reference

Inspected checkout: `anomalyco/opencode` at `~/dev/anomalyco/opencode`, HEAD `1427dd4` (2026-12-18). Source patterns, not code to copy:

| Pattern | OpenCode paths | Goofs decision |
|---|---|---|
| Service discovery, dev API, logs | `.opencode/skills/opencode-dev/SKILL.md`, `packages/cli` service commands/API handlers | **Slice A:** `debug status`/`rpc` with profile discovery. **Later:** full daemon API/log streaming when the background server lands. |
| Committed drive scenarios with proof artifacts | `script/drive/*.ts`, `script/drive/*.md` | **Slice A:** committed `scripts/debug/scenarios/*`. |
| Isolated temp environments and cleanup conventions | `packages/cli/test/fixture/environment.ts`, `packages/core/script/test.ts`, unit/TUI skills | **Slice A:** shared desktop/profile/cleanup and env redaction in debug modules. |
| Redaction for debug output and captures | `packages/cli/.../debug/redact.ts`, `packages/http-recorder/src/redaction/secrets.ts`, trace sanitizer | **Slice A:** redaction helper for CLI/overlay/live output and env scrubbing. |
| Offline fixture worlds and stories/playground | `packages/desktop/apps/desktop/tools/fixture.py`, `apps/desktop/src/stories/`, `--fixture`, `--story`, `--playground`, `--list-stories` | **Slice A:** fixture model JSON only. **Later:** full fixture world, story/playground catalog, knobs/variants/triggers/replay. |
| Headless render/input and capture recipes | `--snap`, `--tree`, `--script`, `--settle`, committed `capture-*.sh` | **Slice A:** keep `scripts/ui-shot.mjs`; action scripts use `ui.*` RPC. **Slice B:** committed `debug shot` presets. **Later:** video/frame/trace recipes. |
| Semantic UI driver protocol | `packages/desktop/crates/rune-drive/`, `packages/simulation/`, `packages/cli-rs/parity/sim/drive.ts` | **Slice A:** stable action-script layer over existing `ui.*` RPC. **Later:** versioned socket/WS handshake, stable semantic IDs, capabilities, image capture, cross-profile reuse. |
| Inspector, `.runecap`, capture inspect/diff | `--inspect-socket`, `rune capture inspect/diff`, desktop diagnostic capture docs, rewind/traces | **Later.** |
| Browser diagnostics and semantic snapshots | `packages/desktop/crates/browser-pane/src/tools/` | **Slice A:** Playwright overlay console/error/audio/health collection. **Later:** bounded in-app console/network stores, profiling, redacted snapshots. |
| Deterministic audio seams | `packages/desktop/crates/opencode-plugin-runtime/src/audio/` | **Slice A:** WAV parser + overlay audio event assertions. **Later:** host PCM tap/recorder, pure mixing/resampling state machines, audio fixtures. |
| HTTP/WS cassette record/replay | `packages/http-recorder/README.md` | **Later.** |
| Parity/normalized scenario comparison | `packages/cli-rs/parity/` | **Later.** |
| Packaged-app smoke | `apps/desktop/scripts/smoke-app.sh` | **Later / release hardening.** |
| TUI PTY driving with `termctrl` | `termctrl` + TUI skill | Not applicable to native Rune UI; equivalent is the semantic UI/overlay driver. |

OpenCode’s desktop package deliberately has zero automated tests and substitutes fixtures, stories, headless snapshots, scripted input and inspector tooling. Goofs keeps its e2e suite; we adopt the reusable developer-tool surface around it.

## 4. Slice A — implement next session (first half)

Scope: replace the ad-hoc script categories above with a supported CLI, shared helpers, committed scenarios, a project skill and one e2e flow for the tooling itself.

### A1. `scripts/debug.mjs` and `scripts/debug/`

Suggested layout:

```text
scripts/
  debug.mjs
  debug/
    desktop.mjs   # wrap e2e/lib/desktop.mjs (temp, copied, live discovery)
    ui.mjs        # action runner, snapshot waits, structured failure dump
    goof.mjs      # candidate/workspace validation runner
    overlay.mjs   # Playwright overlay open/eval/health/console/audio
    audio.mjs     # WAV parsing, format, duration, RMS/peak/silence
    live.mjs      # service.json discovery, live overlay WS/page, opt-in Twitch send
    redact.mjs    # redact tokens, capabilities, installment keys, secret env
    scenarios/    # committed scripts and model fixtures
```

Commands for Slice A:

| Command | Behaviour | Acceptance |
|---|---|---|
| `pnpm debug status [--profile DIR]` | Print redacted profile/port/version/instances/log path; no capability values or tokens. | Works against live profile and temp profile. |
| `pnpm debug rpc <method> [--params JSON] [--profile new|copy|DIR] [--keep]` | Launch or attach to a test-mode profile, call one method (or read JSON lines from stdin), print JSON result and clear errors. | Replaces repeated `startDesktop` one-offs. |
| `pnpm debug ui --script <file>` | Run committed UI actions (`click`, `key`, `setInput`, `waitFor`, `read`) with waits and failure dumps; supports `--keep`. | Runs creation-review, palette and error-toast scenarios. |
| `pnpm debug validate --source DIR` | Copy a candidate/workspace goof into a temp profile, run `goofs.validate`, print check/scenario failures. | Replaces `debug-candidate*.mjs`. |
| `pnpm debug overlay --instance ID [--live] [--eval EXPR] [--screenshot PATH] [--audio]` | Open overlay via Playwright, wait ready, report health/console errors/audio events; optionally evaluate JS and capture image. | Replaces `.agent-tmp/overlay-*`. |
| `pnpm debug audio --file PATH` | Parse WAV and report format, duration, RMS, peak, silent/non-silent. | Same checks as live TTS capture. |
| `pnpm debug live-smoke --instance ID [--send-chat TEXT]` | Discover live profile from `service.json`, attach overlay page/WS, observe state + audio, decode clip, assert non-silent. Posting real chat happens only with `--send-chat`. | Real Twitch -> goof -> overlay audio check without DB inspection. |

Add `package.json`: `"debug": "node scripts/debug.mjs"`.

### A2. Committed scenarios and fixtures

- `scripts/debug/scenarios/ui-creation-review.json` plus scripted creation/agent fixtures (from `debug-ui.mjs`, `prepare-review-shot.mjs`).
- `scripts/debug/scenarios/ui-import-error.json` (from `test-error-bridge.mjs`).
- `scripts/debug/scenarios/ui-palette-settings.json` (from `debug-palette.mjs`).
- `scripts/debug/scenarios/live-tts-chat.json` (opt-in live smoke definition from `live-*.mjs`).
- Shared candidate fixture rules and validation input format for `debug validate`.

Each scenario declares its profile mode, actions, waits, assertions and kept artifacts. Scenario logic stays in `scripts/debug/scenarios/`, not inline CLI code.

### A3. Skill and instructions

- Add `.opencode/skills/goofs-dev/SKILL.md` (project-level skill) describing:
  - when to use `pnpm debug` versus an `e2e/` flow;
  - the command list, scenario format and where new scenarios go;
  - live-profile safety: explicit `--send-chat`, never print capabilities/tokens, cleanup temp profiles;
  - how failures are dumped and how to report them;
  - the rule that reusable debug logic is promoted into `scripts/debug/` or a scenario;
  - documentation and comment rules: allowlisted docs in `scripts/guardrails/docs.mjs`, `pnpm check`, and source/generated contracts as the reference for APIs.
- Add a short pointer in `AGENTS.md` to the plan, the CLI and the skill after Slice A lands.
- Keep this plan as the reference for deferred work; do not duplicate long command descriptions in multiple docs.

### A4. Tooling verification

- Extend/add an e2e flow for the debug tooling (if added, update `e2e/flows/security-guardrails.mjs` expected flow list) covering:
  - `debug status` redaction on a live-shaped profile;
  - `debug rpc` and `debug ui` against a temp profile;
  - `debug validate` on a fixture goof;
  - `debug overlay` health and audio event on a fixture instance;
  - `debug audio` on tone and silence WAV fixtures.
- Run `node scripts/check.mjs` and the affected e2e flows.
- Confirm release build still rejects test/tooling flags (`security-guardrails.mjs`).

## 5. Slice B — remaining practical work before release

Implemented. The Later section remains the roadmap backlog.

- Migrate every remaining ad-hoc script category: `test-real-prompt`, `test-error-bridge*`, `test-tts-progress`, `test-local-tts`, review-shot preparation, overlay probes; stop recreating them.
- Add `pnpm debug shot --preset <name>` on top of `scripts/ui-shot.mjs` with committed presets for dashboard, library, studio, creation review, and settings pages; parameterise fixture profile when needed.
- Expand `debug live-smoke`/scenarios for OBS events, Twitch non-chat events, local TTS catalog download/progress, and opt-in real-model creation; keep all live/network actions explicit.
- Add creation diagnostics: `pnpm debug creation list|show|replay`, test RPC `creation.trace`, durable `creation_events` model-call/verification metrics and `agent_steps` model/tool traces, and compact agent-visible validation results without embedded preview images.
- Improve `ui.snapshot` semantics: stable element IDs/roles for scripts, richer waiting predicates, structured state/a11y dumps; keep existing `rune-ui` RPC compatibility.
- Expand overlay diagnostics collection: console messages, page errors, config/asset errors, audio lifecycle, scene health; redact capabilities and headers in output.
- Commit audio fixtures (silence, tone, clipped, stereo/mono, differing rates/chunking) and assertions for cue allowlist/deny, rate limiting, max voices, fade, loop, stop, dispose and no leaked voices.
- Add redaction/secret-leak assertions for CLI and scenario output; verify temp profile cleanup and live profile read-only behaviour.
- Add a lightweight packaged-app smoke script when packaging is ready: throwaway HOME/profile, unreachable endpoints, app stays alive, graceful shutdown, expected release-mode behaviour.
- Convert useful debug scenarios into e2e assertions where deterministic and keep long live checks opt-in.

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

## 7. Decisions

- Tool entry point: `pnpm debug` / `node scripts/debug.mjs`; Rust-side debug commands join later when the background service exists.
- Project skill location: `.opencode/skills/goofs-dev/SKILL.md`.
- Live Twitch posting is explicit only (`--send-chat`); tests use fake services by default.
- Audio checks are overlay/WS/WAV/Playwright based; no desktop audio path.
- Slice A must not add repository unit tests; tooling coverage lives in e2e flows/scenarios.
