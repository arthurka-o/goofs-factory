# Implementation Contracts

Frozen v1 interfaces. Read `docs/Desktop Plan.md` for rationale. Every
worker owns only its paths; generated artifacts are never hand-edited.

## Workspaces and names

- Cargo workspace members: `apps/desktop` (`goofs-desktop`, bin `goofs-factory`),
  `apps/server` (`goofs-server`, bin `goofs-server`), `packages/protocol/rust`
  (`goofs-protocol`).
- pnpm workspace packages: `packages/protocol`, `packages/goof-sdk`, `packages/harness`,
  `packages/overlay-primitives`, `packages/overlay-runtime`, `e2e`.
- `apps/desktop` has features: `headless` (always-on core server/runner/agent; no Rune) and
  `rune-ui` (default native Rune UI; optional so the 3 GiB VM can check/build the core).
  Binary name `goofs-factory`. `apps/desktop` is excluded from pnpm.
- `apps/server` binary `goofs-server`.

## Protocol (packages/protocol)

Canonical definitions in `packages/protocol/src/*.ts` using Effect Schema v4 (import `Schema` from the root `effect` package, not `effect/schema`).
`pnpm generate` runs `packages/protocol/scripts/generate.ts` via `scripts/generate.mjs` and emits:

- `packages/protocol/generated/json-schema/<Family>.schema.json`
- `packages/protocol/generated/ts/index.ts` (types + strict validators; no regex)
- `packages/protocol/generated/openapi/openapi.json` (OpenAPI 3.1)
- `packages/protocol/rust/src/generated/*.rs` (serde structs/enums + `validate_*" functions)

`generate --check` regenerates in memory and exits 1 on any byte difference. Bounded subset: no
regex, explicit numeric/string/array/object limits, unknown keywords rejected, canonical JSON
(sorted object keys, no whitespace) for fingerprints. Generated gateway protocol: canonical
`packages/protocol/src/server.ts` emits `WireServer.schema.json`, OpenAPI and Rust bindings
under `packages/protocol/generated/` and `packages/protocol/rust/src/generated/`.

Contract families:

1. **Host surface:** `IntegrationId` enum (`twitch`, `tts`, `llm`, `obs`, `host`, `audio`,
   `scene`, `workspace`); `Effect` (`allow`, `ask`, `deny`); ordered rule
   `{ action: string, resource: string, effect: Effect }` with deny > ask > allow;
   `PermissionGrant`; `HostBindingDescriptor` (id, integration, action, resourcePattern, args
   schema, result schema, limits, cancellation/retry metadata, fingerprint inputs);
   `HostSurfaceManifest`. Binding ids: `chat.send`, `twitch.chat.read`, `twitch.chat.send`,
   `twitch.stream.read`, `twitch.events.read`, `twitch.poll.manage`,
   `twitch.prediction.manage`, `twitch.points.manage`, `tts.speak`, `llm.complete`,
   `obs.state.read`, `obs.scene.switch`, `obs.input.write`, `obs.filter.write`,
   `scene.draw`, `audio.play`, `state.read`, `state.write`, `controls.update`.
2. **Goof artifacts:** `GoofManifest` (id, name, description, version, author, license,
   provenance, entry/state/controls/view/panel/scene/spec files, permissions, integration ids,
   extension deps, fingerprints, scenarios), `PermissionRequest`, `StateContract` (bounded JSON
   schema + fingerprint), `ControlDef` (`slider|toggle|select|button|text` + bounds),
   `PanelTree` (declarative `ui.*` nodes: `ui.screen`, `ui.row`, `ui.column`, `ui.stack`,
   `ui.card`, `ui.text`, `ui.stat`, `ui.button`, `ui.toggle`, `ui.slider`, `ui.select`,
   `ui.input`, `ui.badge`, `ui.divider`, `ui.spacer`, `ui.scroll`, `ui.tabs`, `ui.list`;
   props are literals or `{ "$bind": "state.x" }` / `{ "$action": "action.id" }`),
   `SceneSpec`, `SceneCommand`, `SceneBatch` (typed array ops: `upsert`, `update`, `remove`,
   `clear` with f32/u32 columns), `ViewMessage` (host<->iframe envelopes tagged `hello`,
   `state`, `controls`, `resize`, `ready`, `error`, `audio`, `scene.mount`,
   `scene.spec`, `scene.batch`, `scene.summary`), `CheckpointRef`.
3. **Wire/manifests:** `SidecarRpc` newline-delimited JSON over stdio: `request`
   `{ id, method, params }`, `progress` `{ id, stage, message, percent }`, `cancel`
   `{ id }`, `result` `{ id, ok: true, value }`, `error` `{ id, ok: false, error: { tag,
   message, path?, expected?, retryable, logRef? } }`; methods `ping`, `validateGoof`,
   `bundleLogic`, `bundleView`, `compilePanel`, `typecheck`, `lint`, `generateDraft`.
   Desktop local HTTP: `GET /health`, `GET /obs/<instance>`, `GET /obs/<instance>/assets/<hash>`,
   `GET /ws/obs/<instance>` WebSocket. Server DTOs: `AuthAuthorizeQuery`, `AuthTokenRequest`,
   `AuthSession`, `GatewayRequest` (operation/model allowlisted, input, idempotencyKey),
   `GatewayResult`, `UsageLedgerEntry` (`reserve|settle|refund`, worst-case reserve before call,
   settle vendor usage, refund difference), `LibraryIndex`, `SignedArtifact`, `UpdateManifest`
   (channel, release sequence monotonic, artifacts, ed25519 signature), `StripeWebhook`.
   `.goof` package: deterministic ZIP containing `manifest.json`, durable source files, assets,
   scenarios; excludes state, credentials, tokens, chat logs, snapshots, replay logs, remote URLs.

## Desktop core (apps/desktop)

Modules, each owned separately where possible: `storage`, `contract` (re-export goofs-protocol +
strict validation), `runner` (GoofRunner + host bindings + typed command parser + checkpoint/
replay/step), `overlay` (axum loopback server + CSP + WS), `integrations` (twitch, obs, tts,
llm, usage, keychain), `agent` (sessions, workspace tools, codemode, approvals), `goofs`
(workspace/manifests/fingerprints/regeneration/sharing/extensions), `sidecar` (spawn, confined env,
JSON-RPC, kill tree), `core` (application state/service facade), `rune_ui` (Rune feature).

- SQLite (rusqlite bundled, WAL, one writer mutex, fresh schema, no migrations): tables
  `settings`, `instances`, `durable_state`, `goof_workspace`, `generation_jobs`,
  `scenarios`, `creation_jobs`, `creation_events` (job milestones, model_call/model_error,
  verification and failure metrics), `goof_contracts`, `checkpoints`, `sessions`,
  `session_messages`, `agent_steps` (per-session model_call/tool_call/model_retry traces),
  `codemode_snapshots`, `approvals`, `extension_installs`, `consents`,
  `obs_revert_journal`, `library_cache`, `usage_local`, `twitch_tokens` (metadata only;
  secret in keychain), `workspace_snapshots`.
- Keychain abstraction `SecretStore` (OS keychain in release; file/mock store under profile in
  `--test-mode`). No secrets in SQLite, logs, or sidecar env.
- Workspace `~/Goofs` layout: `goofs/<id>/`, `components/`, `themes/`, `prompts/`,
  `skills/<name>/SKILL.md`, `agents/`, `commands/`, `config.jsonc`, `AGENTS.md`. Internal
  data lives in the profile dir outside the workspace. Built-ins/curated are read-only;
  editing copies into workspace with lineage.
- Logic authoring contract (`packages/goof-sdk`): `export default defineGoof({ name,
  initialState, async run(ctx) { ... } })`; `ctx.nextEvent()` pulls bounded host events;
  `ctx.state` sync projection; `ctx.setState(patch)` ordered ack; `ctx.controls`; bindings on
  `ctx` (`ctx.llm.complete`, `ctx.tts.speak`, `ctx.obs.*`, `ctx.scene.draw`, `ctx.audio.play`,
  `ctx.emit(...)`). Sidecar bundles `logic.ts` to one plain JS script; GoofRunner compiles/runs
  it in psychoscript behind explicit bindings. Simulated test host supplies bindings, seeded
  clock/random, effect IDs.
- GoofRunner boundary: `load(bundle, config, grants)`, `start()`, `push_event(Event)`,
  `tick(now_ms)`, `snapshot() -> bytes`, `restore(bytes)`, `fork() -> branch`,
  `step()`, `stop()`; host checks grants on every binding call; limits enforced; errors are
  stable tags. Checkpoints same-build only, persisted privately; replay log ordered events/effects;
  pending effects carry idempotency ids.
- Panel compile: sidecar statically lowers `panel.tsx` JSX AST to `PanelTree` (no execution);
  Rust validates against generated schema and Rune UI plugin host renders declarative `ui.*`.
  A goof panel is part of its package: its state/control capabilities join the goof's consent and
  it activates whenever the owning goof is accepted or approved.
- Extensions: local versioned packs with manifest capabilities, tree SHA-256, hash-bound consent;
  hot reload with candidate rollback; Rune UI panel plugins only declarative; overlay React
  component packs bundled by sidecar into view artifact; no native/dylib/WASM/npm plugins.
- Sharing: deterministic `.goof` ZIP export/import; bounded unpack, digest check, confined sidecar
  compile, tests in Rust test host; one preview lists logic permissions, integrations and panel
  capabilities; one approval installs enabled pinned to the package digest; decline adds nothing;
  changed bytes re-ask; Replace archives backup; forks preserve lineage.
- Integrations in Rust: Twitch OAuth loopback PKCE + device code fallback, token in keychain,
  multiplexed EventSub WS, Helix calls for polls/predictions/channel points/chat/etc, explicit
  scopes; OBS obs-websocket 5 client (`ws://127.0.0.1:4455` configurable, password local),
  allowlisted reads/writes/subscriptions, normalized result enum, offline neutral reads, rate
  limits, per-instance write mode, confirmed-write revert journal, and irreversible `stream.stop`
  (no undo/retry); both OBS stop and journal recovery are pending verification. TTS and LLM:
  desktop defaults to Managed through the local managed server (already holds MiniMax
  DeepSeek-Flash credentials); direct MiniMax BYOK remains optional, not required. Local
  open-source TTS catalog/installer, vendor usage adapters/local counting fallback, managed
  gateway via desktop app session, local budget/run limits. Fakes selected by test mode/config
  (never in release env).
- Local loopback server: stable per-install port saved in profile (fallback port + re-pair URL
  when occupied; `--port 0` only in test mode), 0600 service files, HMAC tickets, short-lived
  single-use pairing codes, exact Host/Origin/Sec-Fetch-Site checks, no state-changing GET, strict
  CSP, manifest-listed assets only, instance-scoped overlay WS. Health route `/health`.
- Test-only control (compiled only with test-tooling feature; release rejects
  `--test-mode`/`--test-rpc`): `goofs-factory --headless --test-mode --profile <dir> --port 0
  --test-rpc` reads newline-delimited JSON-RPC on stdin and writes responses/events on stdout.
  Methods include `ping`, `service.status`, `goofs.list/import/export/validate/validateCandidate/edit`,
  `instances.create/start/stop/delete/event/controls/preview`, `runner.scenario/fork/step/
  snapshot/restore`, `workspace.tree/read/write/apply`, `session.create/message/approve/
  resume/cancel`, `codemode.approve/list`, `obs.connect/read/write/revert/confirm/pending/status`,
  `twitch.connect/status/scopes/emit/chatRead/authBegin/authPoll`, `extensions.install/list/reload/consent`,
  `creation.start/create/revise/reviseCreate/get/list/events/trace/edit/approve/narrow/cancel/
  resume/contract/freezeAcceptance`, `agent.session.*`, `panel.compile`, `library.*`,
  `usage.read`, `usage.vendor`, `settings.set`,
  `account.authBegin/authPoll/cancel/sync/logout/status`, `server.library.sync`,
  `server.updates.check/download/install/rollback/status`, `ui.start/snapshot/key/click/stop`,
  `sidecar.confinementProbe`, `overlay.pair/rotate`, `shutdown`. Responses
  `{ id, ok, value? / error? }`; ready line `{ event: "ready", url, port, pid }`.

## Server (apps/server)

Rust axum + tokio-postgres + reqwest + ed25519-dalek. Config from env/flags: `DATABASE_URL`,
`BIND_ADDR` (default `127.0.0.1:8787`), `APP_PUBLIC_URL`, `KILL_SWITCH`, vendor base URLs (fake
test mode), signing key path (test key in repo fixtures/flag). Fresh schema created idempotently;
no migrations. Tables: `accounts`, `auth_codes`, `sessions`, `refresh_tokens`, `usage_ledger`
(append-only; reserve/settle/refund entries with idempotency keys), `usage_accounts` caps,
`library_artifacts`, `update_releases`, `stripe_events`. Endpoints as in plan:
auth PKCE loopback flow + rotating refresh/revoke, gateway ops allowlist with reserve before
upstream/settle/refund, per-account spend/concurrency/rate/request-size caps + global kill switch,
idempotent retries + upstream cancel, no content in logs/errors; signed library/update manifests
with monotonic release and rollback protection; Stripe checkout/portal REST + HMAC webhook
verification (test-mode gated); `/healthz`. Never persist prompt/TTS content. Node/JS fallback
only if Stripe blocks; use Rust.

## Overlay and views

- `packages/overlay-primitives`: React 19 TSX components using OpenCode-derived tokens; exports
  `Text, Box, Stack, Row, Card, Badge, ProgressBar, BarChart, Stat, Timer, Avatar, Image,
  ChatList, Sparkline, Divider, Spacer, SceneCanvas, Confetti, AudioPlayer` etc.; browser ESM
  source plus `dist/` built by esbuild. Core component and panel metadata generated from `packages/protocol/src/metadata.ts`
  for the SDK, harness, prompts and Rust host metadata.
- `packages/overlay-runtime`: trusted overlay shell (`src/shell.ts`), iframe sandbox bridge,
  audio bridge, Scene renderer (`src/scene.ts`) using PixiJS v8 WebGL2 default + Canvas2D
  fallback + raw WebGL2 instanced fast lane for high-count batches; deterministic render summary;
  build emits `dist/shell.js` and `dist/assets.json`. Shell serves manifest-listed hashed assets
  only; mounts generated view bundle in opaque-origin sandboxed iframe (`sandbox="allow-scripts"`,
  no same-origin, CSP no network); validates structured message envelopes and nonce; scene canvas
  lives in privileged shell, iframe sends validated mount/spec/batch commands.
- Preview: browser preview with representative states (including checkpoint-forked states),
  console/error capture, explicit acceptance record; hot reload of overlay extension components.

## Goofs and e2e

- Curated goofs in `goofs/`: `rps-battle-royale` (logic-owned simulation + scene) and
  `chat-chaos-meter` (typed chat commands/state/view/panel). Each includes `goof.json`, `state.ts`, `controls.ts`, `logic.ts`,
  `logic.test.ts` (scenarios with stable IDs), `view.tsx`, `panel.tsx`, `manifest.json`
  if generated, license/provenance, permissions.
- `e2e/`: plain JS (ESM), Playwright Chromium + Node fetch/WS; `run.mjs [flow]`; launches real
  test-mode desktop binary and server with temp profiles/ports; fake external endpoints; event/
  quiescence waits; no fixed sleeps; asserts real behavior and security/CSP/permission/release
  tooling absence; includes performance smoke where hardware allows (skip-with-reason only when
  measured unavailable).
