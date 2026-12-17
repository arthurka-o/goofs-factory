# Desktop app architecture

One process holds the local overlay server, the SQLite storage, the goof runner and the in-app
agent sessions. The native window is an optional layer on top of the same core.

## Crate

- Package `goofs-desktop`, library `goofs_desktop`, binary `goofs-factory`.
- Features: `rune-ui` (default, native window), `headless` (core only), `test-tooling`
  (the stdin/stdout control channel), `protocol` (re-export of the generated contract crate).

## Command line

`--profile DIR`, `--port N`, `--headless`, `--live`, `--test-mode`, `--test-rpc`,
`--print-url`, `--version`.

`--test-mode` and `--test-rpc` need the `test-tooling` feature; a build without it exits
with code 2. `--port 0` needs `--test-mode`. `--live` calls the live vendors; test mode
picks the fakes. The ready line is printed on stdout when `--print-url` or `--test-rpc` is
set: `{"event":"ready","url":...,"port":...,"pid":...}`. Logs always go to stderr.

The `tooling` feature turns on the Rune inspect tooling; release builds leave it off.

## Modules

| Module | Owns | Public API the next workers extend |
| --- | --- | --- |
| `core` | profile paths, persisted config, storage handle, secret store, shutdown | `AppCore::initialize`, `AppCore::service_status`, `AppCore::instance_capability`, `AppState::{request_shutdown,wait_for_shutdown}` |
| `storage` | one bundled SQLite file, WAL, one writer mutex, fresh schema | `Storage::open`, record structs, one method per table |
| `contract` | stable error envelope, canonical JSON, fingerprints, bounded JSON | `ErrorEnvelope`, `canonical_json`, `fingerprint`, `validate_json_bounds`, `constant_time_eq` |
| `overlay` | axum loopback server, CSP, capability checks, event bus | `OverlayServer::bind`, `OverlayState`, `OverlayBus::publish`, `AssetCatalog::load`, `TicketSigner` |
| `runner` | runner boundary, host events and effects, permission gate | `GoofRunner`, `HostEvent`, `HostEffect`, `PendingEffect`, `CapabilityGate::authorize`, `SimulationHost` |
| `sidecar` | Node sidecar process, stripped env, scratch dir, JSON-RPC | `Sidecar::spawn`, `Sidecar::request`, `Sidecar::kill_tree`, `resolve_script` |
| `integrations` | Twitch, OBS, TTS, LLM, usage, secrets | `TwitchClient`, `ObsClient`, `TtsClient`, `LlmClient`, `UsageAdapter`, `SecretStore` |
| `agent` | sessions, approvals, codemode batches, workspace tools | `Session`, `ApprovalRequest`, `CodeModeBatch`, `WorkspaceTool` |
| `goofs` | manifest, workspace layout, packages, extension consent | `GoofManifest`, `WorkspaceLoader`, `ExportPackage`, `ImportPackage`, `ExtensionConsent` |
| `rune_ui` | native window | `run_native` |
| `test_rpc` | the test control channel | `MethodRegistry::register`, `default_registry` |

## Profile layout

```
<profile>/goofs.db        SQLite database, WAL
<profile>/service.json    port, capabilities, ticket secret; mode 0600
<profile>/secrets.json    file secret store, test mode only; mode 0600
<profile>/resources/      bundled sidecar and overlay runtime
<profile>/scratch/        one scratch directory per sidecar job
<profile>/workspace/      the user workspace in test mode
```

Outside test mode the workspace is `~/Goofs` and the profile is
`~/.local/share/goofs-factory`.

## Local server

| Route | Purpose |
| --- | --- |
| `GET /health` | liveness, no capability needed |
| `GET /obs/{instance}` | the trusted overlay shell of one instance |
| `GET /obs/{instance}/assets/{hash}` | one manifest-listed asset |
| `GET /ws/obs/{instance}` | the event socket of one instance |

Every request is checked: the `Host` header must be the loopback host and port, an `Origin`
header must be the loopback origin, and `Sec-Fetch-Site` must be absent, `none` or
`same-origin`. The capability is the per-instance key in the `key` query parameter, or a
short-lived HMAC ticket in the `ticket` query parameter. A ticket is scoped to
`obs:{instance}`, `assets:{instance}` or `ws:{instance}`, lives for five minutes and
stays short enough for the generated contracts: the scope is bound by its hash.
Assets are served only when their hash is listed in the overlay runtime manifest; the hash may
not contain a path separator. No route changes state and no CORS header is sent.

The port is the persisted per-install port. When the port is taken the server binds the next
free port and marks the install as needing a new pairing.

## Wire shapes

The desktop speaks the generated contracts; `goofs-protocol` is a required dependency.

- `GET /health` answers the generated `HealthResponse`: `{ version, appRelease, ok }`.
- The overlay page carries the generated `OverlayPageConfig` as JSON in the
  `goofs-config` script element: `{ instanceId, capabilityId, assets, wsUrl }`.
- The socket speaks the generated `OverlayClientMessage` and `OverlayServerMessage`: the
  client sends `hello` with the capability, the server answers `hello.ok`, and `ping` is
  answered with `pong`. The bus carries `OverlayServerMessage` values.
- The sidecar speaks the generated `SidecarRpc`: a request carries `jsonrpc`, `id`,
  `method` and `params`, and the answer is a result or an error with the stable error
  triple.

## Storage schema

`settings`, `instances`, `durable_state`, `goof_workspace`, `generation_jobs`,
`scenarios`, `checkpoints`, `sessions`, `session_messages`, `codemode_snapshots`,
`approvals`, `extension_installs`, `consents`, `obs_revert_journal`, `library_cache`,
`usage_local`, `twitch_tokens`, `workspace_snapshots`.

The schema is created on a fresh profile; there is no migration history. Secrets never enter
the database: the table `twitch_tokens` holds metadata only.

## Test control channel

`goofs-factory --headless --test-mode --test-rpc --profile DIR --port 0` reads
newline-delimited JSON-RPC on stdin and writes `{ id, ok, value }` or
`{ id, ok, error }` on stdout. `ping`, `service.status` and `shutdown` are implemented;
every other method answers with the `not_implemented` error tag. The next workers register
their methods in `test_rpc::default_registry`.

## What is still open

- The native window: `rune_ui::run_native` reports that the UI is not built.
- The runner compiles no bundle yet: `LogicBundle` and the runner boundary are types only.
- The overlay shell comes from `packages/overlay-runtime/dist`; without it the server serves
  a placeholder page.
- The sidecar script, pinned node runtime and harness packages come from the profile resources
  staged by `scripts/stage-resources.mjs`.
