# Testing and Debugging Upgrade Plan

Status: Slice A and Slice B implemented, plus creation diagnostics and benchmark metrics. Section 6 is deferred. Section 8 specifies the proposed QA runner and worker tickets.

Read with: `AGENTS.md`, `docs/Desktop Plan.md` (Testing), and `docs/Implementation Contracts.md` (Goofs, SQLite, test RPC). Current commands are in `node scripts/debug.mjs --help` and `.opencode/skills/goofs-dev/SKILL.md`.

## Local diagnostic telemetry

Start with `node scripts/debug.mjs diagnostics latest` or replace `latest` with the creation job ID.
Use `creation show <id> --trace` for durable job history. See `node scripts/debug.mjs --help` for profile overrides.

Compare runs of the same task with `node scripts/debug.mjs creation benchmark latest --baseline <id>`.
Use the two USD rate flags for a list-price estimate. Compare whole-request usage separately from
estimated prompt growth; reconcile managed charges by request ID against the gateway ledger.

1. Follow the job through the candidate and agent session to the actual gateway request ID. Use
   the reservation log reference to locate a provider failure. Preserve separate attempts.
2. Record timings, counts, limits and failure categories at the model, tool and checker boundaries.
   For rejected responses, identify the offending field and compare the measured size with the bound.
3. Keep metadata on this machine for the current UTC day and the preceding two days. Set
   `GOOFS_DIAGNOSTICS=0` for each process to opt out. Retention covers these files only;
   the job database, launcher logs and OpenCode error bridge have separate lifetimes.
4. Set `GOOFS_DIAGNOSTIC_CONTENT=1` on the desktop only for a supervised run with a non-secret
   brief. Treat `<profile>/diagnostics/content-*.jsonl` as private: filtering is heuristic. The CLI
   reads metadata only. Startup and UTC day rollover on write prune prior days' excerpts.
5. Set `GOOFS_SERVER_DIAGNOSTICS_DIR` to a dedicated private directory for a custom gateway.
   Pass that same path to `diagnostics --server-dir`. See `apps/diagnostics.rs` for storage limits.
6. Verify with `e2e/flows/{server,desktop-server,creation-flow}.mjs`: use isolated profiles and synthetic
   vendors, reproduce the invalid response, check correlation and expiry, and check for sensitive data
   in the files as well as in the CLI output.

## Resume verification

Run from the repository root with Bubblewrap available to the checker
([sidecar.rs](../apps/desktop/src/sidecar.rs)). Use a dedicated Cargo target to keep
test binaries separate from the desktop launcher. Leave build detection enabled.

```bash
export CARGO_TARGET_DIR="$PWD/target/sidecar-e2e"
node packages/harness/scripts/build.mjs
node scripts/stage-resources.mjs
pnpm check
pnpm e2e
```

Run one desktop flow at a time: concurrent flows share `apps/desktop/resources` and race during resource staging.
Overlay rendering and empty secret-phrase output are checked by `pnpm e2e overlay-scene`.
`node scripts/debug.mjs diagnostics latest` includes `overlay.review` pixel counts without screenshots.

For a focused pass, use `pnpm e2e <flow>`. See [desktop.mjs](../e2e/lib/desktop.mjs)
for profile isolation, [fake-services.mjs](../e2e/lib/fake-services.mjs) for OBS/Twitch,
and [postgres.mjs](../e2e/lib/postgres.mjs) for `GOOFS_EMBEDDED_POSTGRES_DIR`.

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

## 8. Agent QA implementation plan

Use `.opencode/skills/goofs-qa/SKILL.md` for the working commands. Start at `scripts/debug/qa/phrase.mjs` for the first offline case and `e2e/flows/debug-tooling.mjs` for CLI acceptance. Treat the remaining entries as specifications until registered in `node scripts/debug.mjs --help` and verified by a flow.

**Outcome:** given a job ID or named case, return the first divergence, a reproducible test, and a small set of inspected frames. Ask the streamer to judge timing or preference only after proving the mechanics. Make the runner enforce ordering, budgets, isolation, redaction and verdicts so a worker can follow one returned instruction at a time.

### 8.1 Proposed interface and evidence contract

Add `qa` to `scripts/debug.mjs`. Put reusable plain JS in `scripts/debug/qa/` and synthetic cases in `scripts/debug/scenarios/qa/`. Extend test-only Rust seams as needed. Keep production verification, permission checks, timers and UI reducers on the execution path.

| Proposed invocation after `pnpm debug` | Required result |
| --- | --- |
| `qa inspect --job ID` | Read-only inventory, exact resolved job and base version, possible modes, missing inputs and one safe next command |
| `qa run --case phrase-revision` | Fresh offline scripted journey with mandatory checkpoints; first useful vertical slice |
| `qa run --job ID --mode recorded` | Reapply captured responses through the current app, checking request and tool sequence |
| `qa run --job ID --mode reconstructed` | Exercise explicitly identified saved inputs and substitutions; label every inferred step |
| `qa compare --before DIR --after DIR` | Match scenario and input hashes, show first changed outcome, image pairs and usage deltas |
| `qa report --run DIR` | Rebuild a redacted human summary from local evidence without starting a desktop or model |

Require exactly one target. Resolve abbreviations only when unique. Pin the ID before any write. Validate flags, case version, file roots, fixture hashes and required assertions before launch. Reject unknown fields, duplicate checkpoint IDs, unbounded waits, external URLs and arbitrary shell/JS actions. Print usage and one corrective action on invalid input. Keep the command surface small: use named cases for defaults, explicit options for exceptions.

One private output directory per attempt, outside the repo, owner-only. Write the manifest first and update it atomically at each checkpoint. Emit one JSON result on stdout; progress goes to stderr. Keep stable keys even on failure:

```json
{
  "schemaVersion": 1, "runId": "example", "caseId": "phrase-revision",
  "mode": "scripted", "sourceRevision": "commit+diff-hash", "inputHash": "fixture-hash",
  "status": "blocked", "firstIssue": "missing_base", "nextAction": "supply_base_fixture",
  "checks": [{"id":"base.version","required":true,"status":"blocked","expected":"pinned","actual":"missing","evidence":[]}],
  "effects": {"providerCalls":0,"livePosts":0,"liveStops":0,"fakeStops":0},
  "usage": null, "visualReview": "not_run"
}
```

- Store build fingerprint, dirty state, scenario revision, base tree/version, frozen digest, model-script hash, viewport, clock mode, durations and a relative evidence index. Use opaque aliases for sensitive IDs. Redact before writing; omit raw prompts, chats, secret values, auth, local paths and embedded screenshots. Check images separately. Keep shareable reports separate from replay inputs.
- Derive the verdict from required checks. Exit 0 = all required checks ran and passed; 1 = product assertion failed; 2 = invalid request, missing evidence, drift or environment blocked; 3 = safety boundary triggered. Safety wins. Preserve an earlier proven product failure if a later check blocks. Treat missing checks, zero matched scenarios, unexpected retries, truncated traces and missing artifacts as incomplete. Record the last reached checkpoint and skip dependents with a reason.
- Use named expectations for negative paths: a specified verifier refusal with unchanged installed version is a passing negative test. An unrelated error or earlier timeout fails to prove the refusal. Distinguish machine checks from image inspection and human preference. A green run means only the named scope passed.
- A case declares its start state, inputs, mandatory milestones, expected side effects, time bounds and artifact policy. Give the worker a single `nextAction` enum plus safe parameters, never commands from logs or generated content. Re-run the same pinned case to compare; changing the oracle requires independent review.

### 8.2 Delivery order and acceptance gates

**Q0 — isolate first.** Start in `scripts/debug/desktop.mjs`, `scripts/debug/redact.mjs`, `e2e/lib/desktop.mjs` and `e2e/flows/debug-tooling.mjs`.

1. Launch with a fresh home/profile, allowlisted environment, scripted creation and builder adapters, fake Twitch/OBS and local overlay. Enforce loopback-only test destinations at the transport boundary; allow only allocated fake endpoints. Fail closed on missing scripts, unexpected provider attempts and real integration configuration. Collect attempted as well as successful outward calls.
2. Seed a minimal allowlist from synthetic files or an authorized read-only snapshot. Verify canonical paths and content hashes before and after copying. Refuse escaping symlinks, absolute destinations and traversal. Keep user-owned paths outside cleanup. Close browser, desktop, child processes and fake servers in reverse order on success, error, interrupt and deadline.
3. Prove with canary credentials, an escaping symlink, invalid schema, exhausted fixture, forced interruption and an unavailable fake endpoint. Assert zero live traffic, unchanged seed files, clean output, bounded exit and no surviving children. Exercise fakes only. Gate every later slice on Q0.

**Q1 — ship one working journey before building a recorder.** Use `scripts/debug/scenarios/ui-creation-review.json`, `e2e/flows/creation-flow.mjs` (`caseRevisionControlAlignment`, `caseStuck`), `rune-ui.mjs`, `host-timers.mjs` and `live-integrations.mjs` as seams. Build the case in §8.3 with synthetic fixtures. Run from a fresh profile twice. Require identical normalized checkpoints and side-effect counts. Deliberately break one expected value in a disposable copy: require exit 1 and the right checkpoint. Test CLI output in `debug-tooling`, product invariants in the relevant flow. Keep one scenario definition shared by CLI and e2e.

**Q2 — inspect and reconstruct.** Start at `scripts/debug/creation.mjs`, `apps/desktop/src/storage.rs`, `creation/{service,acceptance,build}.rs` under the desktop source tree.

1. Join job, events, contract lineage, base tree, candidate, session and verifier rounds by IDs. Verify artifact existence and digest, not just row presence. Inventory the original request, approved edits, acceptance source, each builder response, tool inputs and intermediate files. Report missing items individually.
2. Select the strongest supported claim: metadata only → diagnosis; candidate files → candidate checks; pinned base plus known proposal and file edits → reconstruction; complete ordered tape → recorded replay. Require explicit selection for lower fidelity. A rejected candidate can lose its files; a current installation can differ from its base. Return `missing_candidate`, `base_mismatch` or `missing_turn` instead of silently substituting.
3. Restore only the pinned base into the isolated instance. Submit the revision via Studio, feed known responses, execute real local tools, freeze acceptance, verify and deliver through normal services. Check `verify_candidate_for`, installed contract/version and instance behavior independently. Capture the first differing phase, expected vs actual category and any synthetic substitutions.
4. Cover ambiguous IDs, missing files after rejection, prior contracts with legacy IDs, multiple revisions, interrupted jobs and malformed traces. Verify a generic `ready` plus failed parity remains un-installable after restart. Keep legitimate manual Workbench acceptance working.

**Q3 — opt-in recording for future failures.** Inspect `CreationService::call_model` and the agent completion/tool dispatch boundaries in `apps/desktop/src/{creation,agent}/service.rs`. Metrics and tool summaries alone cannot reconstruct a response. Keep recording separate from normal diagnostics.

- Begin with supervised synthetic runs only. Obtain explicit consent per capture, before the first turn. Record normalized request fingerprints, ordered structured responses/tool calls, tool-result digests, model route/settings, schema and app versions, base source digest, approved deltas, per-round file changes and deterministic time/ID bindings. Bound bytes, turns and lifetime; report gaps on overflow. Keep recordings private, outside `.goof`, logs, reports and Git. Provide inspect/expire/delete by recording ID.
- Replay at model boundaries only. Recompute tool results, verifier and UI from code. Match stage, ordinal, tool schema, normalized arguments and request digest before consuming a turn. Normalize only declared volatile fields. On prompt drift, unexpected call, unused tail, altered tool result or missing turn, stop with the first mismatch. A deliberate prompt change can use a separately labeled scripted comparison. Preserve the observed failure instead of retrying to green.
- Round-trip a multi-turn creation and revision with a repair. Tamper one turn, reorder two calls, change the base, expire a tape and interrupt a write. Require specific blocked reasons and zero provider fallback. Graduate to private real cases only after review of retention, deletion and redaction.

**Q4 — same-session visual checkpoints.** Start at `scripts/debug/{ui,shot,overlay}.mjs`, `scripts/ui-shot.mjs` and `apps/desktop/src/rune_ui/headless.rs`. Use the Q1 journey. A preset in another process is a layout reference only.

1. Add a named capture action to the running UI driver. Match current job, instance and screen; wait for stable layout across two observations with a deadline. Record viewport, scale, semantic snapshot, accessibility results and actual rendered PNG from that state. Where a renderer cannot capture that state, mark the frame unavailable. Require the frame to correspond to a unique synthetic marker from this run.
2. Attach Playwright to the same test instance before firing chat. Save alpha-preserving overlay PNG, nonzero-alpha count, visible bounds, console failures and logical time. Keep checkerboard composites separate. Check browser readiness before interpreting zero pixels. Use simulated time for exact boundary assertions, plus a real idle host wake test without injected events. Label wall time and simulated time separately.
3. Capture wide and compact layouts, compare matching checkpoints, and index the first divergence plus neighboring frames. Use semantic gates for hidden controls, overflow, duplicated prompts, leaks and missing pixels. Treat raw pixel differences as review evidence unless a stable threshold has been calibrated. Retain blank frames with errors; collapse only confirmed clean transparent frames in the summary.
4. **Review gate:** open the rendered files. For every finding supply frame ID, observed defect, user consequence and reproduction step. Include the next action a streamer would see. If vision is unavailable, assign an image-capable reviewer or mark unverified. Ask the streamer only for subjective calls such as celebration pacing.

**Q5 — authorized model comparison, last.** Keep offline QA the default. Use `scripts/debug/{create,creation,diagnostics}.mjs` for routing and accounting. Require separate user approval of case list, run count, total spend ceiling and expiry. Enforce limits before dispatch, including retries, at the managed gateway. Block when budget enforcement or pricing is unavailable. Use the local Managed route to MiniMax DeepSeek-Flash, server-side credentials, fake integrations and isolated inputs. Keep TTS separate. Preserve builder limits and approval gates.

Compare the same base, prompt set, environment and verification rules. Report attempts, first-pass and final successes over all trials, repairs, failure classes, elapsed time, input/output tokens, estimated prompt growth by section, configured limits, gateway charges and separately labeled estimates. Correlate by request ID, deduplicate retries only when they are the same request, and report covered vs unknown cache statistics. Compute weighted hits over eligible covered input tokens. Show unknown for a missing denominator or invoice. An offline replay measures zero new provider spend, not future model quality. Test budget exhaustion and telemetry gaps against synthetic gateway data first.

### 8.3 Reference case: phrase revision

Use synthetic phrases and users. Fix the fixture contract before implementing the runner: a five-second countdown reveals the phrase only after a match, and a stop requires live mode, explicit grant and current-instance arm. This is a new regression case, not a claim about a historical recording.

| Checkpoint | Drive | Required observation |
| --- | --- | --- |
| `base` | Install pinned nonvisual goof, start A, open Studio | Correct base version and controls; ready overlay with zero visible pixels |
| `proposal` | Type revision, Send, inspect contract | Correct goof, requested delta, unchanged items and visible approval; base still installed |
| `approve` | Approve once using Rune | Inherited camelCase control event maps to compatible declared snake_case; unrelated text unchanged; invalid unmatched ID rejected before builder |
| `delivery` | Wait for that job's verifier and delivery | Every expected scenario ran, frozen digest matches, parity passed, version changed once, no second manual Accept; A still on old assets |
| `start` | Stop and Start A; start B separately | New assets loaded; both disarmed; explicitly grant and arm only A in the positive case |
| `idle` | Wrong chat, then observe | No phrase leak, audience chrome, pixels or stop calls |
| `match` | Correct chat at logical t=0 | Celebration visible, approved reveal only, countdown 5, zero stops |
| `countdown` | Advance to 1, 2, 3, 4 and 4.999 seconds without chat | Display 4, 3, 2, 1, 1 respectively; zero stops. Check rendered values as well as deadlines |
| `deadline` | Reach 5 seconds; advance again, duplicate event, restart | Exactly one fake stop for A, none for B; arm consumed, restart disarmed, no automatic repeat |
| `refusal` | Fresh runs: omit grant, omit arm, disable live mode, disarm during delay, stop before deadline | Zero fake stops in each run, including after restart; verify each branch reached the intended gate |
| `failed-build` | Force same verifier mismatch twice despite generic readiness; restart test app | Failure explains mismatch, base unchanged, candidate absent from manual list, direct acceptance refused by ID |
| `manual` | Stage an independent genuine Workbench change | Review available; clean blank previews summarized, visible/error/unknown states retained, original screenshot index opens without repeated path notices |

Keep the successful delivery, invalid-ID rejection and verifier-failure branches in separate fresh runs. Capture `proposal`, `delivery`, `failed-build` and `manual` at 1280×800 and 900×700; capture audience `idle`, `match`, intermediate, final second and post-deadline at the same overlay size. A passing expiry assertion alone misses a frozen countdown.

### 8.4 Coordinator and swarm dispatch

One case per coordinator. For a requested swarm, use `opencode-go/subq-savant-1.4-free` for implementation, at most five concurrent workers. Use fewer when files overlap. Assign a single writer per path and one runner for all shared builds and desktop commands. Keep these roles sequential for a single agent. Give workers the relevant gate text, not the whole conversation.

**Copy this ticket, replacing every bracket before dispatch:**

```text
Case [ID], slice [Q#], role [one role], base [commit + dirty paths].
Goal: [one observable invariant]. Current failure: [checkpoint and symptom].
Read first: [two or three exact files/functions]. Inputs: [sanitized fixture IDs].
Write only: [exact paths or read-only]. Coordinator owns: [shared paths].
Perform in order: [numbered actions]. Positive control: [observable].
Negative control: [expected refusal or deliberate mismatch]. Done when: [specific assertions].
Allowed checks: [exact commands or static inspection only]. Runner: [owner].
Use isolated synthetic data and fake services. Keep work local. Leave commits, builds,
live profiles, credentials, paid calls, network and desktop lifecycle to the coordinator's gates.
Stop for missing inputs, unsafe access, conflicting edits, unknown API or scope expansion.
Return: status; changed paths; checkpoint → evidence; commands with exits; gaps; one next action.
```

| Wave / role | Scope and handoff |
| --- | --- |
| 0 coordinator | Pin revision, inspect dirty files, define case and oracle, reserve paths. Own CLI registration, shared schema, integration tests, generated output, builds and final verdict. |
| 1 evidence scout | Read-only. Trace the first mismatch to producer and consumer. Return file/function pointers, available inputs, gaps and strongest justified mode. |
| 1 regression author | Own one named fixture or flow. Encode the reported failure plus success control. Return exact command and expected first red assertion. Coordinator runs it before the fix. |
| 2 implementation worker | Own one invariant and its exact production or runner files. Preserve the approved oracle. Return changed behavior and boundary cases. |
| 2 capture worker | Own only specified capture adapter files. Return checkpoint IDs, artifact paths and unsupported states. Serialize with implementation if sharing files. |
| 3 independent reviewer | Read-only, after integration. Compare the ticket against diff and actual outputs. Check for vacuous passes, synthetic substitutions, unsafe side effects and missing visual evidence. Return only evidence-backed findings. |

Coordinator checks each diff against reserved paths, freezes the failing fixture, then runs the identical case after integration. On disagreement, reproduce the smallest disputed assertion. On a blocked worker, supply the missing input or narrow the claim; keep failed attempts in the report. Stop after two identical failures and investigate the cause before another run. Run repository checks and affected flows sequentially, inspect actual frames, check redaction, then report using the skill template. Give the user a verdict, the smallest useful visual comparison and any unresolved choice.
