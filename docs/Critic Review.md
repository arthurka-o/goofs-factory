# Critic review and fix status — Goofs Factory desktop rewrite

Branch: `overnight/desktop-rewrite`
Critic pass date: 2026-12-17
Critic verdict at review: ~50% of `docs/Desktop Plan.md` implemented.
Fixed since critic pass: commits `c4acc83`, `93459bd`, `21fe522` (on top of `5992539`).

Legend: **Fixed** / **Partial** / **Open**.

---

## 1. Status after fixes

### Critical findings

| ID | Finding | Status | What changed / what remains |
|---|---|---|---|
| C1 | Desktop never integrates with the server: no account auth, managed gateway, curated library download, or update client. | **Fixed** | `apps/desktop/src/integrations/server.rs` adds PKCE loopback account auth, token exchange/rotation, session sync/logout; `desktop.rs` routes managed LLM/TTS through `/v1/gateway/*`, syncs/verifies curated library artifacts, checks and downloads signed updates with monotonic sequence/rollback refusal; Settings has a Server account card; `e2e/flows/desktop-server.mjs` covers the flow. |
| C2 | BYOK keys saved in the Rune Settings UI are not found by calls. | **Fixed** | Shared defaults in `integrations/mod.rs` (`DEFAULT_LLM_VENDOR`, `DEFAULT_TTS_VENDOR`, `DEFAULT_BYOK_ACCOUNT`) used by both `desktop.rs` and `rune_ui/model.rs`; integration mode setting is honored and defaults to `byok`. |
| C3 | Mandatory preview gate is a stub. | **Fixed** | `goofs/preview.rs` captures real Chromium screenshots/console/errors per representative state; scenario step states fork preview states; `goofs.accept` requires a clean captured preview unless `skipPreview` is explicit; `goofs-sharing.mjs` asserts captured PNGs and no preview errors. |
| C4 | Imported goofs installed disabled can be created/started without consent. | **Fixed** | `GoofService::runtime_consent` gates `validate`, `instances.create`, `instances.start`, readiness evaluation; runtime grants come from accepted install capabilities, not raw manifest; `goofs-sharing.mjs` asserts disabled import cannot create an instance. |
| C5 | Effect concurrency model does not match the plan; slow effects block everything. | **Fixed (live path)** | Runner supports bounded concurrent event loops (`RunnerConfig::concurrency`, 4 live, overridable per goof via `concurrency`, scenario tests 1; RPS opts into 1); driver catches per-task failures; `InstanceManager` resolves live outward effects on background threads outside the instance mutex and settles asynchronously; `live-integrations.mjs` + `e2e/fixtures/slow-effect` prove chat flows while an LLM effect is pending. Remaining: test-mode stays synchronous (by design), VM tick still holds the shared map lock during slices. |

### High findings

| ID | Finding | Status | Notes / next work |
|---|---|---|---|
| H6 | Release builds include Rune `tooling`/`devtools`. | **Fixed** | Workspace `rune` dependency and `apps/desktop` default features exclude `tooling`/`devtools`; they are opt-in through the desktop `tooling` feature. `security-guardrails.mjs` checks the default feature graph with `cargo tree`. |
| H7 | Generation and in-app AI are fake in release. | **Fixed** | `model_broker.rs` wires `DesktopModelBroker` and `DesktopAgentModelBroker` over the managed/BYOK LLM path, reads the harness prompt docs (with bundled fallbacks), parses JSON file maps and agent responses. `DesktopServices::new` selects the real brokers outside test mode and keeps deterministic fakes/starter drafts in test mode. `live-integrations.mjs` exercises broker draft generation and an agent turn against a local vendor endpoint. |
| H8 | Goof control panels are not reachable in the Rune UI and panel actions do nothing. | **Fixed** | Compiled panel trees are installed as workspace `panel.json` on workspace copy creation, acceptance, import and `panel.compile` (excluded from goof tree hashes/packages); Studio discovers and renders them. Panel dispatch moved into `goofs::panel` with implicit control actions for sliders/toggles/selects/inputs; `InstanceManager::drain_panel_actions` drains journals into instance controls (also on start), and the Rune bridge/test RPC invoke it. `goofs-sharing.mjs` asserts installed panel files, button and slider panel actions, and refusal of undeclared actions. |
| H9 | Overlay audio/TTS/assets path is stubbed or unwired. | **Fixed** | `bundle_view` stages manifest-listed goof assets in the shared `AssetCatalog`, verifies their sizes/digests, records audio cues (sidecar manifest plus audio asset aliases), and the overlay shell boot config now carries hashed asset URLs and `audioCues`. Logic `audio.play` publishes shell audio events; the shell handles host audio and plays asset cues or raw clip bytes via `AudioBridge`. Live `tts.speak` effects decode/validate the vendor audio base64, return the clip metadata and publish `tts-*` audio bytes to the overlay. Harness bundleView reads binary assets safely and detects `cue=`/`.play()` cues. `overlay-scene.mjs` asserts the boot asset config, served WAV bytes, view cue playback, host `audio.play` delivery and a `live-integrations.mjs` TTS audio-event assertion covers the live vendor clip bytes. |
| H10 | Scene transport and renderer defaults deviate from plan. | **Fixed** | Runtime scene batches travel as raw `GFSB` binary WebSocket frames decoded once on the bus; the overlay socket parses binary headers and `WsClient` asserts binary replay/resync. The generated protocol branch now replays state/controls/scene, maps state/controls/spec/command and sends a validated `scene.batch` header followed by the binary `GFSB` payload. The overlay boot config defaults to `auto` and serves a hashed Pixi backend URL via `#goofs-pixi-backend`; the Pixi backend loads CSP-safe polyfills and context-loss rebuild uses a fresh canvas. `overlay-scene.mjs` asserts the Pixi WebGL2 default, recovery and generated protocol replay. |
| H11 | OBS integration is partial and confirm/journal semantics are broken. | **Fixed** | `ObsRuntime` now queues confirm-mode writes as pending decisions with `obs.confirm` allow/deny and Rune Settings Allow/Deny controls; confirmed writes persist to `obs_revert_journal` across restarts, `obs.revert` marks rows reverted, and per-instance write modes persist under `integration.obs.write_mode.<instance>`. OBS change events are forwarded to running instances granted `obs.state.read`; `scene.item.enabled` is implemented, read and revertable. `obs-twitch-usage.mjs` covers confirm/deny, scene item enable/disable/revert, journal persistence and restart revert; `live-integrations.mjs` covers live OBS event forwarding and per-instance ReadOnly/Confirm modes. |
| H12 | Twitch live surface has missing operations and untested PKCE. | **Fixed** | TwitchRuntime keeps a bounded chat history cache fed by EventSub so `twitch.chat.read` returns messages and cursors; `twitch.poll.manage` and `twitch.prediction.manage` create, read, end, lock, resolve and cancel; `twitch.points.manage` reads/updates custom rewards, reads redemptions and fulfills/cancels them. Test RPCs `twitch.authBegin`/`twitch.authPoll` drive loopback PKCE and device-code flows; fake Twitch serves the Helix endpoints and session reconnect. `live-integrations.mjs` covers cached chat, poll/prediction/points operations, device-code pending-then-token, loopback PKCE callback/verifier exchange, EventSub reconnect resubscription and replayed-message dedup. |
| H13 | Sidecar confinement and resource shipping fall short. | **Fixed** | `scripts/stage-resources.mjs` stages the pinned node runtime, sidecar bundle, esbuild/typescript, harness packages and prompts under profile resources; sidecar resolution reads only those resources and has no checkout or PATH node fallbacks. `sidecar::confined_command` runs each job under Linux `bwrap` with unshared namespaces (no network), masked home/var/tmp, ro-bound resources/workspace and writable scratch/candidates, cleared env, node heap cap and rlimits (CPU/fsize/nofile/core), on top of process-group kill and timeouts. `security-guardrails.mjs` asserts the confinement and resource-only resolution. |
| H14 | No desktop update/library trust path; library accepts unsigned artifacts by default. | **Fixed** | Library fails closed without a pinned key and verifies digest/Ed25519 signatures; `packaging/keys/{library,update}.pub` are staged into profile resources. The update client verifies signature, channel, exact size/digest, monotonic sequence and publication time, rejects stale manifests beyond the 30-day freshness window (freeze protection), installs verified artifacts into a staged slot with the previous release retained, and rolls back. Rune Settings exposes install and rollback; `desktop-server.mjs` covers signed library cache plus full consented install, update install/rollback, stale and rollback rejection and channel validation. |
| H15 | Instance readiness/fingerprint gating not enforced on start; no restart recovery. | **Fixed** | `InstanceManager::start` runs `GoofService::evaluate_instance` and refuses non-ready instances with `instance_not_ready` (manifest staleness, surface fingerprints, extension deps, consent, contract compatibility, stored state validity); `create` pins the instance contract; `DesktopServices::new` calls `recover_running` to restart instances left running or leave them paused. The test-channel reset wrapper previews compatibility first so a non-mutating confirmation check does not stop a running instance. `live-integrations.mjs` asserts stale start refusal/readiness and restart recovery. |
| H16 | Runtime state/control contracts are not validated on publish. | **Fixed** | `instances.rs` validates initial state and controls at create, stored state/controls on start, every finalized publish (rejecting and restoring the previous projection on violation), restore/step outputs, and every control update against the goof's control defs. `e2e/fixtures/contract-violation` plus `live-integrations.mjs` assert invalid state and control writes are rejected while valid ones continue. |

### Medium / Low findings

| ID | Finding | Status | Notes |
|---|---|---|---|
| M17 | Rune UI lacks most product workflows (import/export, generate, candidates, extensions, library install, updates, accounts). | **Fixed** | Library offers goof export to workspace `exports/`, package import with staged review decisions, and cached curated-library install; Studio lists staged candidates with Accept (carrying test/view/reset flags) and Reject; Settings lists extension packs with install/reload/consent/withdraw, update check/download and the local service card. RPC/service paths for these workflows are covered by `goofs-sharing.mjs` and `desktop-server.mjs`. |
| M18 | Built-in/curated goofs auto-copied into workspace. | **Fixed** | Startup no longer seeds workspace copies: curated goofs stay read-only in profile resources and instances run from the read-only source (with validation on demand for readiness). First edit materializes a workspace copy with curated lineage via `goofs.edit`, workspace writes, agent tools and regeneration; `Workspace::refresh_curated_copies` updates unmodified curated copies at startup and leaves user-edited copies untouched. `desktop-smoke.mjs` and `curated-refresh.mjs` cover read-only startup, first-edit copy and refresh. |
| M19 | Host surface/component/panel metadata hand-duplicated. | **Fixed** | `packages/protocol/src/metadata.ts` is the single owner of host bindings/actions, panel kinds/props and the component catalog; `pnpm generate` emits the shared TS metadata for goof-sdk and harness, the Rust metadata module used by runner bindings, fingerprint IDs and panel validation, and the view/panel authoring prompts. Protocol schemas derive PermissionAction and PanelNodeKind from the same source; guardrails assert the derivatives. |
| M20 | Usage budgets/vendor adapters not wired. | **Fixed** | `UsageLedger` now persists entries through `StorageUsageSink` into `usage_local`, reloads the per-kind settings budgets (`integration.llm.budget`/`integration.tts.budget`) at startup and when the Rune settings change, enforces lifetime settled usage per vendor account, and `usage.vendor` runs `HttpVendorUsageClient` (OpenAI/Anthropic/OpenRouter) through `VendorUsageReader` with local-ledger fallback. `obs-twitch-usage.mjs` covers `usage_local`, vendor API auth/parse, fallback and saved-budget denial. |
| M21 | Loopback pairing/capability protections incomplete. | **Fixed** | `PairingRegistry` is shared with the overlay server and exposed through `overlay.pair` plus `POST /pair` (same-origin/Host checked, single-use, one minute); Settings shows re-pair URLs when the port fell back and issues pairing codes; `overlay.rotate` and Settings rotate install/instance capabilities (install rotation also rotates ticket signing). `GOOFS_FILE_SECRETS` is honored only in test or debug builds. `desktop-smoke.mjs` covers pairing exchange/reuse/rotation; `security-guardrails.mjs` asserts the gating and rotation code. |
| M22 | E2E/CI gates do not cover plan foundation gates. | **Fixed** | Added `rune-ui.mjs` (headless Rune runtime driving real bridge, keys, clicks and live instance updates), `perf-soak.mjs` (startup, event/tick p95, bounded state and RSS growth, configurable soak via `GOOFS_SOAK_SECONDS`; nightly workflow), `security-behavior.mjs` (runtime bwrap no-network/no-secret/read-only-binds probe and bundled-key fail-closed library test), and the earlier `desktop-server.mjs`/`curated-refresh.mjs`. CI now runs `pnpm check` (including all TS typechecks), installs Chromium/PostgreSQL for the Linux suite, and a cross-OS workflow builds, stages resources and smoke-tests on Ubuntu, Windows and macOS. |
| L23 | Documentation drift. | **Fixed** | `apps/desktop/ARCHITECTURE.md` now matches the shipped features, modules, profile resources, `POST /pair`, capability rotation and test control registration; README lists `pnpm build:resources`; root AGENTS drops the stale TypeScript lint claim; `packages/harness/AGENTS.md` describes staged esbuild and path overrides; the desktop launcher uses `Exec=goofs-factory` without a hardcoded checkout path. |
| L24 | Comment-length violations and small consistency issues. | **Fixed** | Comment blocks across Rust/TS/JS are trimmed to at most two lines and 200 characters and enforced by `scripts/guardrails/comment-length.mjs`; `ScenarioRunner::new` starts empty and test/scenario hosts use `grants_for_digest` from manifest permissions instead of `*`; the standalone overlay bridge returns `unsupported` for audio instead of faking `played`. `security-guardrails.mjs` asserts the scenario grants and audio result. |

### Current verification commands

```bash
node scripts/check.mjs
export GOOFS_E2E_NO_BUILD=1 GOOFS_DESKTOP_BIN=/home/arthur/dev/goofs-factory/target/debug/goofs-factory
node e2e/run.mjs desktop-server
node e2e/run.mjs rune-ui
node e2e/run.mjs perf-soak
node e2e/run.mjs security-behavior
node e2e/run.mjs goofs-sharing
node e2e/run.mjs live-integrations
node e2e/run.mjs obs-twitch-usage
node e2e/run.mjs overlay-scene
node e2e/run.mjs security-guardrails
```

`server.mjs` needs embedded Postgres (`/target/audit/pg/package`), unavailable on the host at the last run.

---

## 2. Original critic review (verbatim record)

# Critique — `overnight/desktop-rewrite` vs `docs/Desktop Plan.md`

## 1. Verdict

**Overall: ~50% of the plan implemented.** Strong foundation: a real Rust desktop core, Effect-Schema contract generator with drift checks, psychoscript runner boundary, checkpoint/fork/step machinery, SQLite schema, loopback overlay server with strict CSP/sandbox, Markdown-sparse Goof SDK/harness, and a fairly complete standalone Rust server. But several plan-defining product and safety paths are missing or inert: desktop↔server integration (account auth, managed gateway, library/update client), live AI generation/agent broker, mandatory preview gate, working goof control panels, runtime effect concurrency, imported-goof consent enforcement, sidecar confinement, release packaging/updates, and much of the user-facing UI surface. A large portion of working code is reachable only through test-only RPC or fabricated happy paths, and several e2e assertions pass because the implementation is a stub.

## 2. Compliance matrix

| Plan area | Status | Evidence | Notes |
|---|---|---|---|
| Desktop runtime (one Rust process, shared state, background work) | **Partial / Deviation** | `apps/desktop/src/lib.rs:27-68`, `apps/desktop/src/core.rs:340-410`, `apps/desktop/src/rune_ui/bridge.rs:1242-1326`, `apps/desktop/src/desktop.rs:1292-1370` | One process, `AppState` shared with Rune bridge; window thread offloads to `spawn_blocking`. No server client; instance readiness not enforced; effects run synchronously; no restart recovery of running instances. |
| Rune native UI | **Partial** | `apps/desktop/src/rune_ui/app.rs`, `screens/{dashboard,library,studio,customize,settings}.rs`, `bridge.rs:39-145` | Dashboard/library/studio/customize/settings exist with tokens. Missing UI for import/export, generation, candidates/accept, extensions, curated library downloads, updates, account/auth. Studio “Validate” only validates manifest (`bridge.rs:581-603`), not the sidecar pipeline. |
| Server (auth, billing, gateway, library, updates, Stripe) | **Implemented standalone / Missing desktop integration** | `apps/server/src/{auth,gateway,stripe,library,updates}.rs`, `e2e/flows/server.mjs` | Real Postgres-backed server with PKCE auth, reserve/settle/refund ledger, caps/kill switch, signed feeds, Stripe test path. Desktop never calls any of it. |
| Goofs / psychoscript contract | **Partial** | `packages/goof-sdk/src/*`, `packages/harness/src/*`, `apps/desktop/src/runner/psycho.rs`, `apps/desktop/src/goofs/*`, `goofs/*` | TS authoring/typecheck/lint/bundle and psychoscript execution exist. Runtime state/control schema validation absent; no concurrent task model; panels not wired into UI; extension/component metadata hand-duplicated. |
| GoofRunner boundary | **Partial / Deviation** | `runner/psycho.rs:789-832`, `runner/bindings.rs:52-210,584-608`, `instances.rs:574-846` | Pinned `psychoscript =0.10.0`, gate on every binding, snapshots/fork/step/replay. Single long-lived `run` with one event waiter; all effects resolved synchronously under instance lock; `max_steps` disabled in VM limits (`psycho.rs:753-770`). |
| Generation harness & model generation | **Partial / Missing model path** | `packages/harness/src/{dispatch,sidecar,bundleLogic,bundleView,compilePanel,lint}.ts`, `apps/desktop/src/desktop.rs:1314`, `goofs/jobs.rs:440-457,650-660` | Sidecar checks/bundles/lowers panels correctly and is network-free. No model broker wired: release draft/regenerate fails `model_unavailable`; agent always uses `FakeModelBroker`; `packages/harness/prompts/*` are unused; `generateDraft.ts` is a deterministic template; no nested model/test RPCs. |
| Overlay UI, iframe sandbox, GPU scenes | **Partial / Deviation** | `overlay.rs:614-1219`, `packages/overlay-runtime/src/{shell,sandbox,csp,scene,ws}.ts`, `e2e/flows/{desktop-smoke,overlay-scene}.mjs` | Real shell, opaque-origin `allow-scripts` iframe, strict CSP, scene renderer with Pixi/raw WebGL2/Canvas2D, context-loss handling, replay. Host forces `raw-webgl2` not Pixi default (`overlay.rs:1139`); batches sent as base64 JSON (`instances.rs:~677-700`, `ws.ts:83-94`); audio/TTS not wired; generated wire protocol incomplete (`overlay.rs:783-838`); page config has empty assets. |
| Personalization & workspace | **Partial / Deviation** | `goofs/workspace.rs:107-145,230-345`, `goofs/service.rs:146-185`, `agent/{tools,snapshots,service}.rs` | Workspace layout, lineage forks, confined file tools, snapshots/diff/undo. But all builtins are auto-copied into workspace at first run rather than staying read-only until edit (`service.rs:168`, `workspace.rs:326`); prompts/skills/agents/commands dirs are created but never consumed; agent conversation is fake. |
| Extensions & panel plugins | **Partial** | `goofs/extensions.rs`, `goofs/panel.rs`, `rune_ui/panel_host.rs`, `goofs/service.rs:1570-1730` | Packs validate tree SHA, reject native/secret/banned code, consent, reload/re-consent; overlay component staging exists. No Rune UI extension management/consent; goof panels never compiled to workspace `panel.json`; panel action journal never drained; `panel.logic.js` always rejected because `panel_script_validator: None` (`desktop.rs:1315`, `extensions.rs:477-489`). |
| Integrations: Twitch / OBS / TTS / LLM | **Partial** | `integrations/{twitch,obs,tts,llm,usage}.rs`, `desktop.rs:128-1095,1553-1733`, `instances.rs:744-846` | BYOK LLM/TTS direct calls real; Twitch PKCE/device/EventSub/Helix real; OBS websocket auth/allowlist real. Managed mode and vendor usage adapters unwired; Twitch chat.read empty and points.manage unavailable; OBS confirm writes always reject and journal not persisted; budget ignored; UI key account/vendor mismatch. |
| Local state / SQLite / keychain | **Partial** | `storage.rs:1-460,1100-1155`, `core.rs:210-250`, `desktop.rs:1340-1343` | Bundled SQLite, WAL, one writer mutex, fresh schema; keychain with file fallback. `obs_revert_journal` and `usage_local` tables unused; runtime state/control contract not enforced; release accepts `GOOFS_FILE_SECRETS=1`. |
| Security & permissions | **Partial / Critical gaps** | `runner/mod.rs:166-216`, `overlay.rs:977-1070`, `instances.rs:1327-1349`, `Cargo.toml:48`, `sidecar_job.rs:309-333`, `agent/tools.rs` | Binding gate, fail-closed default, iframe/CSP, loopback Host/Origin/Sec-Fetch-Site, 0600 service file, HMAC tickets work. Disabled imported goofs can still start (`service.rs:908-954` + `instances.rs:355`); sidecar lacks OS confinement/heap limits/pinned Node; release includes Rune `tooling`/`devtools`; pairing/rotation dead code. |
| Packaging / release / updates | **Missing** | `packaging/goofs-factory.desktop`, `assets/goofs-factory.svg`, `.github/workflows/check.yml` | Only a `.desktop` file with hardcoded `/home/arthur/dev/...`; no resource staging, code signing, cross-OS builds, release workflows, updater client/signature/rollback. Release includes Rune tooling. |
| e2e / tests / quality gates | **Partial** | `e2e/flows/*` (8 flows), `scripts/check.mjs`, `.github/workflows/check.yml`, `docs/Implementation Contracts.md` “Goofs and e2e” | Real desktop test binary + server + Playwright + fake vendors; no fixed sleeps guardrail; good coverage of sharing, codemode pause/restart, basic overlay/security. Missing Rune UI realtime e2e, real PKCE/device flow, EventSub reconnect, desktop managed/account/library/update, preview acceptance, performance/soak, cross-OS CI; some guardrails are source-regex assertions. |
| Docs / contracts / generator | **Partial / Drift** | `packages/protocol/scripts/generate.ts`, `generated/*`, `packages/protocol/src/host.ts`, `runner/bindings.rs`, `apps/desktop/ARCHITECTURE.md`, `packages/harness/src/compilePanel.ts:85` vs `goof-sdk/src/panel.ts:64` vs `goofs/panel.rs:106` | Protocol generator + drift check real and bounded. Host surface is canonical in TS schema, duplicated in Rust binding lists and fingerprint IDs; goof-sdk declarations/panel props/prompt docs/component catalog hand-maintained; `ARCHITECTURE.md` stale. |

## 3. Prioritized findings

### Critical

1. **Desktop never integrates with the server: no account auth, managed gateway, curated library download, or update client.** Evidence: `desktop.rs:1623` always builds `LlmProvider::Byok`; `desktop.rs:1706` always `TtsVendor::External`; no auth/library/update HTTP client; Settings defaults managed while cosmetic; budget saved never loaded.
2. **BYOK keys saved in the Rune Settings UI are not found by calls.** UI defaults account `"local"` and stores `goofs/byok/<vendor>/local/key`; call path defaults account `"default"`; TTS UI defaults `elevenlabs` vs runtime `openai-speech`.
3. **Mandatory preview gate is a stub.** `fork_preview_states` returned empty, `capture_preview` returned `ok: true` with `screenshot: None`, accept only rejected `unavailable`; e2e passed with `skipPreview: false`.
4. **Imported goofs installed disabled can be created/started without consent.** `enabled = false` install state never consulted; grants derived from manifest.
5. **Effect concurrency model does not match the plan; slow effects block everything.** One VM loop/one waiter; `drain_effects/resolve_effect` performed LLM/TTS/Twitch/OBS calls synchronously under the global instance mutex.

### High

6. **Release builds include Rune `tooling`/`devtools`** (`Cargo.toml:48`).
7. **Generation and in-app AI are fake in release** (`model_broker: None`, `FakeModelBroker`, unused prompts, fixed draft template).
8. **Goof control panels are not reachable in the Rune UI, and panel actions do nothing.**
9. **Overlay audio/TTS/assets path is stubbed or unwired.**
10. **Scene transport and renderer defaults deviate from the plan** (raw-webgl2 forced, base64 JSON batches, incomplete generated protocol).
11. **OBS integration is partial; confirm/journal semantics broken** (no confirm hook, in-memory journal, per-instance mode missing).
12. **Twitch live surface has missing operations and untested PKCE** (`chat.read` empty, `points.manage` unavailable, e2e injects token).
13. **Sidecar confinement and resource shipping fall short** (system node/PATH retained, no OS confinement/heap limits/pinned Node/resources).
14. **No desktop update/library trust path; library accepts unsigned artifacts by default.**
15. **Instance readiness/fingerprint gating not enforced on start; no recovery on restart.**
16. **Runtime state/control contracts are not validated (only JSON bounds).**

### Medium

17. **Rune UI lacks most product workflows; many capabilities only exist behind test RPC.**
18. **Built-in/curated goofs are auto-copied into the workspace.**
19. **Host surface/component/panel metadata are hand-duplicated rather than generated.**
20. **Usage budgets/vendor adapters are not wired.**
21. **Loopback capability/pairing protections are incomplete** (dead pairing registry, no rotation UI, file secrets override honored in release).
22. **E2E and CI gates do not cover the plan’s required foundation gates** (no Rune UI e2e, perf/soak, cross-OS, CI typecheck; source-regex guardrails).

### Low

23. **Documentation drift** (`ARCHITECTURE.md`, agent README, harness AGENTS, launcher path).
24. **Comment-length rule violations and small consistency issues** (multi-line module docs; `ScenarioRunner` grants `*`; audio success stub).

## 4. Overstated claims / mismatches between docs/commits and code

- “Wire live twitch obs and native ui” / “live Twitch PKCE”: PKCE code existed but only token injection was e2e-tested; `twitch.chat.read` empty; `points.manage` unavailable; OBS Confirm rejects writes; EventSub reconnect untested.
- Settings “Managed” mode and default managed chip were cosmetic; UI BYOK keys stored under different account/vendor than calls read.
- Preview capture/acceptance passed against a stub.
- “PixiJS v8 WebGL2 default” false (host forced `raw-webgl2`); “compact binary typed-array batches” false (base64 JSON).
- “Managed keys, one bill…” server existed, desktop had no account/gateway path.
- “Desktop release excludes Rune tooling” false (`Cargo.toml:48`).
- “Sidecar confinement with stripped env, heap limits, pinned Node” false.
- “e2e covers performance/soak” false; README said `pnpm check` runs TS lint, `scripts/check.mjs` runs tsc only/no lint; CI did not run tsc; `check:changed` stub.
- `goofs/README.md` readiness claims not wired into start/boot.
- Preview/forked representative states claim false (empty fork).

## 5. What the critic could not verify

- Real Rune window behavior/rendering (read-only pass; no GUI launch/rebuild; no Rune inspect/script e2e).
- Real Twitch OAuth with the embedded public client ID.
- Real OBS 33 / obs-websocket behavior (only fake server).
- Real Postgres/server e2e execution (read-only pass; server flow correctness based on reading code/fixtures).
- Release packaging/signing/updates/cross-OS (absent).
- Performance/soak budgets (absent).
- Vendor usage APIs / real LLM/TTS providers.
- Keychain on real OSes (abstraction read only; e2e forced FileSecretStore).
- Generated artifacts hand-edit history (generator/drift check exist; not executed by critic).
- Pixel/token-by-token OpenCode design fidelity.
