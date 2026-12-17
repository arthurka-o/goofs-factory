# Goofs module

Owns the user workspace, the goof manifests, the fingerprints, staged regeneration, sharing,
extensions, panels and the generation jobs. The core calls it through `GoofService`; the test
channel calls the same service through `register_test_methods`.

## Entry points

| Call | What it does |
| --- | --- |
| `GoofService::new(core)` | Opens the workspace, refreshes unmodified curated copies, opens the stores. |
| `GoofService::with_hooks(core, hooks)` | The same with the host implementations the layer calls out to. |
| `goofs::service(core)` | `GoofService::new` under the module name. |

## Service API

| Method | Result |
| --- | --- |
| `list()` | The workspace goofs and the built-ins they do not shadow. |
| `record(goof_id)` | The manifest, the generated manifest, the lineage and the tree hash of one goof. |
| `validate(goof_id)` | Runs the checks on a scratch copy and reports the outcome; nothing is touched. |
| `fork_goof(goof_id, new_id)` | Copies a goof into the workspace under its own id with the lineage of the parent. |
| `prepare_edit(goof_id)` | Copies a curated built-in into the workspace on its first edit. |
| `export(goof_id, out)` | A deterministic `.goof` archive; `out` writes it to a file. |
| `import(bytes, signature)` | Unpacks, checks and previews an untrusted package; returns the import session. |
| `decide_import(request)` | Applies the decision: install disabled or enabled, replace with a backup, keep both or fork. |
| `consent_install(goof_id, digest, consents)` | Enables a disabled install once every permission is consented. |
| `consent_check(goof_id)` | What a package needs compared with what was accepted before. |
| `generate(request)` / `regenerate(request)` | Queues a draft or a regeneration; the work runs on its own thread. A draft asks `ModelBroker`, or writes a deterministic starter in test mode without one; regeneration keeps the old pin until accepted. |
| `job(id)` / `cancel(id)` | The state of one job; the cancel flag stops the sidecar and the checks. |
| `candidates(goof_id)` | The staged candidates, with their reports. |
| `accept(candidate_id, options)` | Repins the goof atomically; the old pin and the durable state stay on failure. |
| `reject(candidate_id)` | Drops a staged candidate and its files. |
| `reset_state(instance_id, confirm)` | Resets the durable state; a compatible contract only fills optional fields. |
| `pin_instance(instance_id)` | Pins the instance to the accepted state contract of its goof. |
| `evaluate_instance(instance_id)` | Whether the instance may start: `ready`, `needs_regeneration`, `needs_reset` or `blocked`. |
| `mark_needs_regeneration(instance_id, reason)` | Pauses an instance after a load failure. |
| `panel_compile(goof_id)` / `panel_consent(goof_id, fingerprint, granted)` | Compiles a panel and records the consent of its exact tree. |
| `extensions_install(path)` / `extensions_list()` / `extensions_reload(id, version)` / `extensions_consent(...)` | Installs, lists, reloads and consents to extension packs. |
| `library_list()` / `library_cache(...)` / `library_install(id)` | The cached curated artifacts and the import of one. |

## Test channel methods

`register_test_methods(registry, service)` adds these to `test_rpc::default_registry`; they
need the `test-tooling` feature. Request and response fields are camelCase; protocol enum
values such as import decisions stay in their generated form.

| Method | Parameters |
| --- | --- |
| `goofs.list` | none |
| `goofs.validate` | `goofId` |
| `goofs.fork` | `goofId`, `newId` (optional) |
| `goofs.edit` | `goofId` |
| `goofs.export` | `goofId`, `outPath` (optional) |
| `goofs.import` | `bytesBase64` or `path`, `signature` (optional) |
| `goofs.importDecide` | `sessionId`, `decision`, `consents`, `newId` (optional) |
| `goofs.consent` | `goofId`, `packageDigest`, `consents` |
| `goofs.generate` | `goal`, `id`, `name`, `hints`, `permissions`, `integrations` |
| `goofs.regenerate` | `goofId`, `redesignView`, `instructions` |
| `goofs.job` / `goofs.cancel` | `jobId` |
| `goofs.candidates` | `goofId` (optional) |
| `goofs.accept` | `candidateId`, `acceptTestChanges`, `acceptViewChange`, `skipPreview`, `resetState` |
| `goofs.reject` | `candidateId` |
| `goofs.resetState` | `instanceId`, `confirm` |
| `goofs.readiness` | `instanceId` |
| `extensions.install` | `path` |
| `extensions.list` | none |
| `extensions.reload` | `id`, `version` |
| `extensions.consent` | `id`, `version`, `treeSha256`, `granted` |
| `panel.compile` | `goofId` |
| `panel.consent` | `goofId`, `treeFingerprint`, `granted` |
| `library.list` | none |
| `library.cache` | `id`, `channel`, `version`, `digest`, `bodyBase64`, `signature` (optional) |
| `library.install` | `id` |

## Hooks

`Hooks` carries the three host implementations; each one is optional and the layer degrades
without it.

| Hook | Trait | Used for |
| --- | --- | --- |
| Test host | `GoofTestHost` | `run_scenarios`, `fork_preview_states` and `capture_preview`: runs the approved scenarios through the Rust runner with simulated bindings, forks preview states from checkpoints and captures the preview. |
| Model | `ModelBroker` | `complete(ModelRequest) -> ModelResponse`: one model request for a draft or a regeneration; the credentials stay in the broker, never in the goof layer. |
| Panel script | `PanelScriptValidator` | `validate(source)`: checks the confined script of a Rune UI panel plugin against the typed panel contract. |

The sidecar is not a hook: `SidecarLauncher::resolve(resources, workspace)` finds the pinned
node runtime, script, authoring packages and prompts in the read-only profile resources staged by
`scripts/stage-resources.mjs`. `SidecarJob` runs it under `bwrap` with no network, a masked
home, read-only resources, a scratch directory, rlimits and a node heap cap, kills its process group
when the job ends, and stages package aliases in the scratch directory so subpath imports bundle
and typecheck.

## Files

| File | Owns |
| --- | --- |
| `workspace.rs` | The workspace layout, curated copy materialization, refresh and copy-on-write fork. |
| `manifest.rs` | `goof.json`, the generated manifest and the lineage file. |
| `fingerprint.rs` | The tree hash, the used host surface and the check against the current surface. |
| `state.rs` | The bounded state schema and the compatibility comparison. |
| `candidate.rs` | The staged candidates and the checks that run against them. |
| `sidecar_job.rs` | One sidecar process and the calls it answers. |
| `package.rs` | The deterministic `.goof` archive, the bounded unpack and the digest check. |
| `extensions.rs` | The extension packs, their tree hash and their consent. |
| `panel.rs` | The declarative `ui.*` trees and their hash-bound consent. |
| `jobs.rs` | The generation and regeneration jobs with their progress and their cancel flag. |
| `library.rs` | The cached curated artifacts and their signature. |
| `records.rs` | The import sessions, the install states and the state backups. |
| `service.rs` | `GoofService`: the API above and the test channel methods. |
| `hooks.rs` | The runner test-host, model-broker and panel-script traits. |
| `error.rs` | The stable tagged errors and their envelope mapping. |
| `locks.rs` | One writer lock per goof and one for the workspace. |
| `runtime.rs` | Blocking bridge for job threads. |
| `fsutil.rs` | Confined file access: every path stays inside one root. |
| `literal.rs` | The reader for the static `initialState` object of a logic source, including local constants. |

## Rules

- The host capability gate stays authoritative; a fingerprint never grants a permission.
- Instance state, snapshots, credentials and chat logs never enter a `.goof` package.
- A candidate never replaces a working goof: the pin and the durable state move only on an
  explicit acceptance.
- Consent is bound to the bytes and the capabilities it covers; changed bytes ask again.
