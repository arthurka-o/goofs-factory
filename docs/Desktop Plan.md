# Desktop Plan

The desktop app owns the runtime, goofs, state, generation and user-owned personalization. The
server owns accounts, billing, a metered vendor-key gateway, signed curated-library downloads and
update manifests; it persists no user goofs, state or stream content. Goofs are shareable as
self-contained packages. TypeScript is kept to a minimal footprint; contracts use Effect Schema with
generated Rust/TS artifacts; heavy overlay scenes use a host-owned GPU scene primitive.

## Review workflow

1. **Research and critique (complete):** the critique swarm and follow-up research swarms on
   TypeScript, declarative views, performance scenes and OpenCode operations are recorded in
   Research references below.
2. **Review gate:** Arthur reviews this plan before implementation swarms start.
3. **Foundation Swarm:** once approved, swarms build the foundation.
4. **Integrations Swarm:** swarms remake all integrations (Twitch, TTS, LLM and the rest) on the new
   architecture.

## Decisions and rationale

This section records why the shape is what it is, including Arthur's reasoning and research
outcomes, so later sessions review the reasoning rather than just execute it.

### Desktop app with an optional server, not a hosted web app

Arthur's reasoning: the streamer already runs OBS on their own PC; a web app makes us responsible for
user data and server costs for no product reason; a subscription can still live online the way
OpenCode Go and BYOK do. The server is kept only where it is inherently shared: accounts, billing, a
metered vendor-key gateway and the curated library download. It stores no user goofs, state or
stream content; curated library artifacts are signed downloads, not user data.

Critique outcome: there is no cross-device, phone or browser control in v1, so control stays in the
native Rune UI. The user's PC is the attack surface; packaging, code signing and signed updates are
our job. The server stores only allowlisted billing/abuse metadata with stated retention and
deletion. Gateway payloads are transient, excluded from logs/traces/crash reports, and normalized
errors never echo content.

### Open source, user-owned personalization and no prompt secrecy

Arthur's reasoning: the app is open source and users own it. In a post-AI world tokens are cheap,
everyone has their own agent, and people should be able to type into an in-app AI session and
change their own app, goofs, views, components and extensions the way OpenCode lets users start
writing. Goofs must be shareable and remixable. Prompt secrecy is not a moat: if this gets even
semi-popular, generation can be reverse-engineered and prompts replicated anyway. The moat is the
one-button, all-in-one streamer product: managed keys, one bill, install UX and a curated library
without buying separate TTS/LLM keys. The harness and prompts may live on the client and be
readable; no obfuscation; no human support promise (an automated support bot can be part of the
subscription). We compete on managed keys, billing, install UX and curated content.

Outcome: user personalization is a first-class product surface, not a hidden config file. A
signed app install stays read-only while a user workspace holds goofs, views, components, themes,
prompts/skills/agents/commands and config; copy-on-write built-ins/curated items never get
overwritten by updates. Goofs are shareable self-contained packages; sharing is local export/import
plus signed curated downloads in v1. Any public client IDs or local artifacts are not secrets.

### Local generation with the server as a key gateway

Arthur's reasoning: everything is generated on the user's PC; the server only provides the keys.
The existing TypeScript harness runs there as a Node sidecar spawned only for a create/edit job, so
the typecheck/lint/surface pipeline does not need a server or a Rust port. In managed mode the
desktop calls the server gateway, which holds the real vendor key, meters tokens/characters and
applies quota; in BYOK mode the key stays in the OS keychain and calls the vendor directly. Managed
vendor keys never reach the client, and BYOK keys never leave the user's keychain. BYOK usage is
metered from vendor-specific usage APIs where the vendor supports them (using the user's local
key, or an optional user-supplied admin/usage credential stored in the keychain), with local Rust
fallback from vendor responses and request/response counts (reported tokens, character counts;
estimated where omitted), shown in the UI with optional local budget and run limits; it never
contacts our server.

Critique outcome: the sidecar is control-only. It prompts, derives surfaces, typechecks, lints and
bundles generated code, but it executes no generated logic or tests, holds no vendor credentials
and makes no network calls. Model calls and test runs are cancellable stdio RPCs to the desktop;
Rust owns keychain keys, gateway credentials, vendor HTTP, cancellation and metering. Generated
logic and scenarios run through the Rust runner and test host, never Node. A pinned Node runtime,
compiled sidecar JS, esbuild binary, declarations and prompts ship as read-only desktop resources;
jobs get stripped environments, scratch directories, heap/time limits and process-tree termination.
The gateway sees prompt content in transit, which is why its transient payload rule is enforced.
The Node sidecar stays the default; porting the harness to Rust is optional later only if removing
shipped Node becomes a separately valued goal.

### No SDK versions or compatibility matrix; exact fingerprints and regeneration

Arthur's reasoning: SDK versions and capability ranges were built for hand-written consumers. In
the AI era every goof is generated; an LLM can rewrite it against current primitives. There are no
third-party humans hand-writing against an SDK, and the app and generated goofs ship together. Drop
SDK_VERSION, ranges and compat shims. The app has one current contract; generated code is
disposable. The integration list stays as the LLM surface, runtime wiring and permission
declaration, not as a version.

Research outcome: generated artifacts carry an exact fingerprint of the primitives and host
surface they actually use. This is staleness detection, not a compatibility range; additive
primitives do not change an existing goof's used-surface fingerprint. A mismatch or load failure
pauses the instance as needs_regeneration and never calls a model automatically at boot. Explicit
user-started regeneration stages a candidate, runs capped checks/tests through the Rust runner,
keeps the old pin and state intact on failure, and repins atomically after user acceptance.
Regeneration is non-deterministic and costs tokens, so it never silently replaces a working goof or
runs in a boot loop; curated library goofs are regenerated centrally per release. External
extension packs use one additive api: 1 contract with no ranges or resolver. State loss rules are in
Goofs.

### Rust core, Rune UI, minimal TypeScript harness

Arthur chose Rune explicitly and wants a Rust runtime for low RAM compared with Node/Next/Electron.
Rune is a native Rust UI framework, so dashboard and control panel are Rune views in the same
process as the local axum server, SQLite and the runner. Rust is also chosen for the resident
runtime, vendor networking and server; porting the generation harness to Rust would mean rebuilding
the TypeScript compiler surface and is not worth the complexity.

Minimal TypeScript footprint (approved): TypeScript lives only in generated goof artifacts
(.ts/.tsx), packages/goof-sdk authoring contracts/declarations, generation harness compiler
consumers, and packages/protocol Effect Schema definitions plus their TS generated consumers. The
desktop, Rust server, runtime validation, protocol runtime and e2e are Rust or plain JS; no
TypeScript server, desktop runtime or e2e. A JSDoc + checkJs escape hatch remains an option if
generated source later must be .js/.jsx; Flow/ReScript/Elm and similar rewrites are not used.

Critique outcome: Rune's UI thread performs no VM, SQLite or blocking network work; axum,
integrations and runner work run on background tasks; each VM instance runs on a dedicated worker
or bounded executor; SQLite uses one writer with WAL; instance and handler panics are contained
with release unwinding retained. A GoofRunner boundary keeps a supervised subprocess as an
escalation path if in-process containment fails its spike. Pin Rune to an exact revision. Prefer
Rune's bundling and signed update path if the cross-OS spike passes; the server hosts signed feeds
only. The release build excludes Rune tooling, while the e2e build enables it. Rune is pre-release;
its single-thread frame model and virtual-clock headless mode require realtime e2e and packaging
spikes. There is no browser control panel in v1 and Rune's experimental web target is not used for
overlays.

### Goofs stay TypeScript, executed by psychoscript

The goof contract stays TypeScript because logic and React views share state/control types, the
harness typechecks and derives surfaces with the TypeScript Compiler API, and LLMs generate and
repair TypeScript well. Rust's stronger type system does not offset rewriting that pipeline or
duplicating the contract for browser views. View code remains HTML/React because OBS renders a
browser source.

Generated logic is typechecked and bundled by the sidecar to one plain JS script, then compiled and
run in the pinned raw psychoscript Rust crate VM behind a narrow GoofRunner boundary (not coupled to
rune-psychoscript). The host owns ordered bounded event queues, timers with deadline-plus-sequence
ordering, virtual/wall clocks, randomness, state, cancellation, permissions, effect IDs and retry
policy. Programs are long-lived async and pull events; each event starts or resumes a bounded
concurrent task so a slow TTS or LLM effect never blocks chat, controls or timers. State and control
values enter as JSON projections; writes are ordered and acknowledged with read-your-writes;
per-task errors are contained; stop/dispose aborts outstanding effects and settles every await;
values crossing the boundary are bounded JSON. Durable state is host-owned JSON; VM snapshots are
ephemeral same-build checkpoints for recovery, sandboxed test/preview forks, replay and stepping,
never upgrades, regeneration or package data. Arbitrary regex is excluded
from generated logic; chat commands are parsed by a typed host command parser derived from Effect
Schema (command names, aliases, typed arguments and bounds) that emits structured command events.
Bounded regex support is added only if later proven necessary.

Critique decision: keep psychoscript behind the runner boundary, with these gates before the SDK is
locked: interleaving a slow TTS-like effect with chat/control/timer events; cancel during CPU work
and during each effect; throw containment; restart from JSON at event/effect boundaries;
limit/RSS/queue/log-flood tests; regex bounds; compiler parity with useful source locations;
deterministic clock/random; and a representative 24-hour soak. If the gates fail, revise the
contract (reducer/effects or rquickjs behind the same GoofRunner boundary) rather than shipping a
different contract to goofs. Generated scenarios run through the same Rust runner and test host
with fake clock, randomness and effects.

### Forkable checkpoints for tests, previews and replay

A psychoscript run suspends to bytes and resumes in a fresh same-build VM; one snapshot can be
resumed multiple times, each fork getting independent randomness. Tooling uses this for scenario
tests, representative preview states, fuzzed event sequences, stress/soak runs and old-vs-candidate
behavior comparisons without replaying setup: run to a checkpoint, suspend, fork sandboxed branches
with simulated bindings and seeded clock/random/effects. Forked branches never get live outward
capabilities; a live goof has one authoritative branch because chat, TTS, Twitch and OBS effects
are not cloneable. Comparing changed logic exports canonical durable state JSON into each candidate
run rather than resuming old program bytes under new code.

A checkpoint plus an ordered host/effect event log and seeded clock/random/recorded results gives
reproducible replay: preview/developer tooling can resume a branch and single-step instructions or
expressions, inspect values and pending host calls. Only sandboxed test/preview branches are
steppable; live outward-capable instances are not. Snapshots and replay logs may hold viewer/chat
data and are treated as private code because editing one controls resumed execution. Snapshots stay
same-build only: never exported in goof packages, never resumed across app updates/regeneration, and
resumed pending effects use host effect IDs/idempotency so they cannot double-send.

### TSX-first views; no fixed declarative catalog in v1

The user's own AI-agent workflow and the goof catalog argue against a fixed view.json catalog as
the v1 format. It limits imagination (maps, scorecards, leaderboards, large grids, custom
game-style visuals, charts, SVG/CSS compositions and third-party components), makes users depend on
host releases for new visuals, and was never A/B tested against TSX. The A/B compared TSX with
untyped JS views; the view failures were prop/import/state mistakes, not evidence that JSON views
work.

Decision: generated view.tsx is the single generated view format in v1. The trusted overlay
catalog stays as a typed component library/foundation in overlay-primitives; generated views may
also include bundle-local components and declared user extension components. A fixed declarative
view.json may return later only as an optional format if an A/B proves it covers at least ~90% of
real requests with materially fewer repairs.

View safety and quality: TypeScript typecheck catches state/view-prop mismatches; lint and esbuild
catch banned APIs and compile errors; a mandatory browser preview with representative states
(empty, non-empty, nullable, long text, winning state) and explicit user acceptance catches runtime
and visual problems; the trusted shell owns WebSocket/audio/GPU scene, while generated view code
runs in an opaque-origin sandboxed iframe with strict CSP and no network. Preserved views stay
checked against changed state contracts; regeneration preserves the view unless an explicit
redesign or typecheck/preview incompatibility is accepted.

### High-performance overlay scenes

Some goofs will need hundreds of thousands of objects on screen; React/DOM and 100k-element JSON
state cannot do that. Switching UI frameworks does not solve it: DOM paint/layout is the wall, and
Solid/Svelte/Preact only reduce script time. React 19 stays for normal overlay UI and views.

Decision: goof logic owns all game rules and simulation in the logic layer (Rust GoofRunner). The
trusted overlay renderer owns only drawing: typed arrays, GPU buffers, batching/instancing, quality
tiers and context-loss redraw. Logic sends compact scene specs/commands and, for logic-simulated
scenes, compact binary typed-array batch updates (never per-object JSON, state publishes or
per-object WebSocket messages); the renderer never decides outcomes or owns game state. Pure
visual effects (particles, confetti, rain) may animate from a declarative recipe and seed inside
the renderer as a draw primitive, with no game rules or entity identity. Durable goof state stays
authoritative for logical facts needed for recovery (units, assignments, alive/dead, round), with
declared size limits; high-volume visual-effect arrays are derived, never stored. Tests simulate
logic with fake clock/random/effects and assert observable behavior and deterministic render
summaries/hashes/counts, not 100k-element snapshots; on reconnect, restart or context loss the
renderer rebuilds from current logic state/spec/commands.

Renderer: PixiJS v8 with its WebGL2 renderer as the default (ParticleContainer, batching and
instancing); raw WebGL2 instanced rendering as the fallback fast lane; Canvas 2D for low counts;
WebGPU optional only where OBS/CEF supports it, never required. OBS 33+ (CEF 150) and WebGL2 are the
baseline; WebGPU is optional on Windows OBS 33.0.2+ and macOS, not Linux. One OBS browser source per
instance; transparent canvas; hidden browser sources pause rendering, so logic ticks use host time
and renderer visual effects use timestamps rather than frame counts; context loss rebuilds from
current logic state/spec.

Rejected for v1: full game engines (Godot/Defold/Ebitengine/Bevy, Phaser only if a specific goof
genuinely needs full game systems), native OBS plugins, generated Rust/WASM views, generated engine
code/shaders/per-frame JS in the privileged page, and generated per-goof compiled Rust. Fixed
host-shipped Rust/WASM math helpers are optional later only if profiling proves logic simulation
CPU-bound.

Budgets to gate before locking: 100k visual-effect sprites/particles at 60 fps on integrated GPU
and 300k–500k on discrete GPU; p95 overlay frame budget at most ~8 ms (scene at most ~5 ms); memory
at most ~150 MB per CEF source; startup under 300 ms after page load; benchmark in real OBS 33
while recording/streaming 1080p60 over the Linux/Windows/macOS hardware matrix. Adaptive quality
tiers reduce count, effect update rate, DPR and sprite size; fallbacks must degrade cleanly.
Logic-simulated interactive scenes gate against a representative RPS Battle Royale benchmark (tick
latency, batch transfer cost, recovery from logic state) rather than the 100k visual-effect budget.

### OpenCode-style personalization, extensions and shareable goofs

Research into OpenCode's actual repo (commit 7895e1de, 2026-12-17) shows its changeability comes
from user-owned files outside the binary, local hot-reloaded plugins with capability/hash trust,
short scoped AGENTS.md files, hard package boundaries, generated contracts with drift checks and
fast deterministic automation. Copy those mechanisms, not its unsafe defaults: OpenCode's server
plugins are trusted in-process and its permissions are UX, not a sandbox; OBS CEF also runs with
no_sandbox=true.

User workspace and in-app AI sessions: the signed install is read-only; the user owns a workspace
outside it containing goofs, components, themes, prompts, skills, agents, commands, config.jsonc
and AGENTS.md. Internal SQLite/state/snapshots stay outside the agent's working directory. Editing a
built-in/curated goof copies it into the workspace with lineage (copy-on-write); updates never
overwrite user files. The in-app Rust session engine uses the existing managed-gateway/BYOK broker
so credentials never reach tools or extensions; sessions are durable, support queue/cancel/steer,
per-step file snapshots, diff and undo; tools cover workspace file operations, Goof
validate/test/preview/apply and resumable codemode batches over the same permission-gated tools,
with no general shell or network in release (developer mode later with per-command approval). Live
instances stay pinned to an accepted artifact; edits build a candidate
with checks/tests/preview screenshot and console capture, and apply atomically repins after
explicit user review. One writer lock per goof/workspace prevents generation/session clobbering.

Extensions and Rune UI plugins: v1 uses versioned local packs with manifests, capabilities,
host-computed tree SHA-256, side-by-side versions and hash-bound consent that re-asks when bytes
or capabilities change. Kinds: data packs (themes/tokens, prompts/skills/agent presets, scene
presets), typed overlay React component packs, and Rune UI panel plugins (declarative ui.* trees
plus optional confined Psychoscript view code validated against one typed component contract).
Hot reload follows OpenCode: editing a workspace plugin or panel reloads it live, prompts for new
capabilities, withdraws old contributions, and re-asks consent on byte/capability change; failed
candidates never replace a working version. Goof streamer control panels are generated as
goof-scoped Rune UI panel plugins, hot-reloaded in preview and applied atomically after acceptance;
they bind goof state/controls and dispatch actions, with no arbitrary Rust/native code, host
services, secrets or direct network. Goofs pin exact extension id/version/tree hash; when compiling
a goof, the sidecar bundles needed installed overlay extension component code/assets into its view
artifact so live goofs do not change when an extension updates. Overlay extension code runs only in
the sandboxed view iframe; Rune UI plugins are declarative/confined and cannot widen a goof's
grants; extensions own no durable state/migrations. No in-process npm/Node plugins, mutable host
hooks, automatic @latest updates or native/dylib/WASM plugins; the Rune UI plugin host exposes only
the panel/UI contract and declared capabilities. External extensions use one additive api: 1
contract.

Sharing: a goof package is a deterministic .goof ZIP/source tree with manifest.json: durable
intent, scenarios/tests, state/controls contracts, logic, view.tsx, panel.tsx, scene specs, assets,
explicit integration/permission declarations, license/provenance and exact used-surface fingerprints. Exclude
instance state, voice bindings, credentials, overlay tokens and chat logs; no remote asset URLs.
v1 channels are local file export/import plus manually curated signed library downloads; no hosted
gallery, share URLs, URL/git fetching, moderation or control relay yet. Imported packages are
untrusted: bounded unpack, digest verification, confined sidecar compile/typecheck, tests only in
the Rust test host with simulated bindings/clock/randomness/effects, capability-free preview, then
disabled install until explicit per-permission consent pinned to the package digest; changed bytes
re-ask. Curated signatures prove origin, not extra runtime authority. Duplicate imports default to
Keep both; Replace archives the old definition/state backup; edits create forks with parent
lineage, preserved scenario IDs/tests/attribution, and curated updates never overwrite forks.
Extension dependency entries are declarations only and never auto-installed/bundled by import.

### Resumable codemode for in-app AI sessions

The in-app Rust session engine also supports codemode: the model can write a short confined
Psychoscript program that batches host tools (workspace file operations, Goof validate/test/preview/
apply and model calls) through the existing ordered action/resource/effect permission rules instead
of one tool round trip per step. The program runs with a narrow agent capability set, no ambient
fs/network/timers, the same VM limits and bounded result/log capture as goofs; tools stay host
functions checked by Rust, so a script cannot self-approve, widen grants, read internal state/secrets
or bypass workspace/lock boundaries. The Node sidecar remains generation-only and never runs
codemode.

When the program reaches an ask-rule tool or long-running job it suspends to bytes stored in SQLite
with a pending-call record; the session shows a waiting-approval item and survives app restart or
sleep. Approval binds to the exact pending action/resource and workspace snapshot, and on resume
Rust rechecks current rules, workspace state and digests so a changed workspace or widened action
requires fresh approval or fails closed. Approved calls run once through effect IDs; queued
approvals are not a bypass. Pending codemode snapshots are same-build: after an app update or tool
contract change they do not resume; the UI marks the job expired, cancels remaining execution and
keeps the transcript and completed workspace snapshots. Queue/cancel/steer apply as for sessions.

### Contracts, validation and security

Use Effect Schema (https://effect.website/) for TypeScript-side contract definitions, with one
canonical owner per contract family and generated checked-in artifacts:

1. **Host surface:** Rust integration/host registry owns host bindings, argument/result schemas,
   docs, integration IDs, outward permissions, limits and used-surface fingerprint inputs. It
   exports JSON Schema/manifests and generates TS declarations for goof-sdk, harness operation maps,
   prompt docs, Rust dispatch coverage and runtime validators. Overlay component prop metadata is
   generated from the trusted component catalog the same way.
2. **Goof artifacts:** state/controls/views/scenes contracts. Generated schemas validate initial
   state, every state publish, control values, scene specs, iframe messages and preservation; the
   schema subset is strict and bounded (no regex, declared numeric/string/array/object limits,
   unknown keywords rejected at generation). state.ts/controls.ts remain the authoring form;
   canonical exported state contracts drive compatibility and fingerprints.
3. **Wire/manifests:** sidecar stdio RPC, desktop HTTP/WS, server HTTP/gateway/library/update
   manifests and IntegrationId. Effect Schema/JSON Schema/OpenAPI artifacts generate Rust DTOs and
   validators plus TS types/clients; both ends validate before acting, with request IDs,
   cancellation/progress, strict status/error enums and payload bounds. Sidecar output is
   revalidated in Rust before staging.

Generated artifacts are never hand-edited; generate --check + git diff is a required CI gate, and
generators validate their own input (duplicate IDs, missing references, unsupported schema
keywords, handlerless operations). Errors are actionable for agents: stable tag/status, field path,
expected schema/signature, retryability and a log reference; never echo prompts, TTS text, stream
content or keys. Use canonical JSON (RFC 8785 style) for fingerprints and state comparison.

State compatibility: compare canonical exported state contracts, not file formatting. Compatible
additive optional fields fill from initialState; required additions, removals, type changes,
narrowing/enum/constraint changes, renames and unknown stored properties require explicit reset
with loss preview and retained backup; invalid initial state is rejected before comparison. No
migration engine; reset-state is separate from delete-instance. Durable state stays host-owned JSON.

Permissions and trust: the Rust host capability gate is authoritative at every outward host
binding; permissions are explicit grants declared per goof/import and never inferred solely from
scenario prose or model output; static checks are early feedback only. Ban eval/dynamic imports and
dangerous DOM/HTML; adversarial negative e2e covers aliases, dynamic access, reflection, container
extraction, unauthorized chat.send and dormant paths. Permission rules for the in-app agent are
ordered action/resource/effect rules with fail-closed defaults, deny > ask > allow, saved approvals
as fallback, explicit actions not grantable by blanket allow, and fail-closed shell parsing in
developer mode; unattended runs default-deny. Workspace reads/edits are allowed with snapshots,
while live apply, state reset, shell/network/installs, paths outside workspace and rule/provider/
grant/model changes require approval; internal state, app resources and secret paths are denied.
The agent cannot widen its own permissions. Codemode programs call only the same permission-gated
host tools; ask-rule approval binds to the pending action/resource and is rechecked on resume, and
snapshots or replay logs are untrusted code and private data.

Containment and secrets: generated view code runs in an opaque-origin sandboxed iframe with strict
CSP and no same-origin/network; trusted shell owns WS/audio/GPU scene; OBS CEF no_sandbox=true.
Sidecar runs under OS confinement with no keychain/DB/secret access, stripped env, scratch dirs,
heap/time limits and process-tree termination. Keys, OAuth tokens, gateway credentials and
keychain access stay in Rust; extensions and generated goofs never see them. Local server binds
127.0.0.1 on a stable per-install loopback port persisted across launches (if occupied, fallback
port with a re-pair URL shown in Rune), serves only manifest-listed overlay assets and instance-scoped
event sockets, uses exact Host/Origin/Sec-Fetch-Site checks, per-install/per-instance random capabilities rotatable
by the user, 0600 service files, HMAC session/file tickets, short-lived single-use pairing codes,
no wildcard CORS/credentials, no state-changing GET and strict CSP. Offline Ed25519 signing with
monotonic release sequence stays enabled for updates, curated artifacts and manifests; hash-bound
consent re-prompts on byte/capability changes.

### Start with e2e, no generated unit tests, fast quality gates and AI-friendly repository

Arthur's directive stands: do not generate repository unit tests. Other test types (integration,
contract, scenario, performance, soak, end-to-end) are allowed, and v1 starts with the end-to-end
suite in e2e/. Generated-goof scenario tests, deterministic test host, simulated sources and
validation workers are product behavior, not repository unit tests. OpenCode's scale shows the
contrast: it relies on thousands of unit tests plus fast static gates; Goofs Factory starts with
static guardrails, generated-contract drift checks and e2e instead, so those checks must be fast
and mechanically enforced.

Approved quality model: PR tier runs TypeScript typecheck/lint (changed-only where possible),
generate --check contract drift, Rust fmt/clippy/check/build, executable structural guardrails
(package boundaries, sidecar isolation, OBS/overlay rules, no generated unit tests, no secret
leakage), curated-goof validation and a Linux smoke e2e flow against the real test binary. Full
cross-OS builds, deeper e2e flows, performance/soak and release checks run on main/merge
queue/release. Generated contracts and artifacts are never hand-edited. One command interface
mirrors CI: dev, check, check:changed, generate --check, e2e [flow], preview. Root and package
AGENTS.md files are short and scoped; deterministic fake vendors and cassette HTTP/WS replay;
--json diagnostics for agents. Do not generate repository unit tests.

Release and contribution safety: build jobs run repo code with no secrets; signing/publishing runs
in a separate protected environment using allowlisted releasers, OIDC and only committed trusted
scripts on digest-verified artifacts; staged desktop rollout; update signing and monotonic
sequence enforced. Start open-source operations lean: GitHub rulesets, issue/PR templates,
CODEOWNERS for .github and deploy/secret paths, required aggregate checks, deterministic bots
(dependency updates, curated catalog refresh, release version PR never auto-merged). AI review/fix
PRs are opt-in and maintainer-triggered: a read-only agent with no write token or unrelated secrets
produces a candidate patch; a deterministic publisher validates it, runs checks, and opens a PR; no
untrusted issue/PR text ever triggers an agent holding secrets. Auto-merge only for scoped
mechanical branches with a required path/schema bot-scope check. Defer generic AI triage/auto-closers
and hosted bots until later; no AI-generated security reports. OpenCode learned this the hard way:
its /oc and /review workflows were removed after prompt-injection secret-exfiltration incidents
(issues/PRs #57369/#57566, fixes #57798/#57796/#57793) where untrusted item text could have handed
an agent tokens.

### Fresh schema, curated library and shareable goofs

The repository is not deployed, so the new SQLite schema starts clean with no migration history or
backward-compat shims. Arthur creates the curated library manually at the start, so v1 has no
community publishing, moderation or remote control relay. Curated artifacts are pre-generated and
validated centrally for an exact app release and imported locally; the desktop never spends tokens
refreshing them and never overwrites user forks. The shareable .goof package format and local
export/import are the v1 sharing mechanism; community gallery/URL/git fetching is a later roadmap
item.

## Terminology

The list of drivers a goof can reach is its **integration list** everywhere: schema column and types
use integrations / IntegrationId, prompt slots and UI copy say integrations. Rename verb-based
identifiers in SDK, harness, database, runtime and web code when touched. One integration registry
distinguishes optional integrations from always-available core capabilities; outward-acting
permissions are explicit grants, never inferred solely from scenario prose.

**Runner** means the Rust VM and host bindings; **sidecar** means the generation-only control
process; **durable state** means host-owned JSON; **VM snapshot** means an ephemeral same-build
checkpoint used for recovery, sandboxed test/preview forks or replay and instruction stepping, never
durable data or a package format; **codemode** means an in-app-agent Psychoscript program calling
host tools through the session permission gate; **approved scenarios** have stable IDs and are
executable through logic.test.ts.
**User workspace** is the user-owned editable folder outside the signed app install; **goof package
(.goof)** is the self-contained shareable source package and manifest; **extension pack** is a
versioned local data/component pack pinned by id/version/tree hash; **host surface** is the
Rust-owned registry and generated artifacts for host bindings/schemas/permissions/prompt surface;
**scene** is the host-owned GPU primitive for high-volume objects; **TSX-first** means generated
views are view.tsx with no fixed declarative view format in v1; **contract families** are host
surface, goof artifacts, and wire/manifests.

## Shape

### Desktop

One Rust process: Rune native UI, local axum server, SQLite, GoofRunner and test host, with the
generation sidecar spawned only for jobs. Rune's UI thread performs no VM, SQLite or blocking
network work; axum, integrations and runner work run on background tasks; each VM instance runs on
a worker or bounded executor; SQLite has one writer with WAL; instances are panic-contained. Pin
Rune to an exact revision.

- **Desktop UI and in-app sessions:** Rune views for dashboard/control panel and the Customize
  session UI; goof streamer control panels are generated hot-reloaded Rune UI panel plugins
  (declarative ui.* trees, capability/hash consent, no generated Rust/native code). Native control
  stays in-process. No Tauri, Electron or React dashboard. Rune's
  headless inspect/script mode in a realtime test build drives UI in e2e; release excludes tooling.
  The Rust session engine is durable, uses the desktop model broker (managed gateway or keychain
  BYOK; credentials never reach tools), snapshots workspace files per step outside the agent cwd,
  and exposes workspace file tools plus Goof validate/test/preview/apply. Codemode batches run
  model-authored programs over those same gated tools in a separate capability-scoped Psychoscript
  VM; ask-rule pauses persist in SQLite across restarts and recheck policy and workspace on resume.
  No general shell/network in release; developer-mode shell only with per-command approval. Live
  apply is a separate approved atomic repin; a writer lock covers each goof/workspace.
- **User workspace:** signed install and curated/built-in assets are read-only. The user workspace
  (platform-chosen location, e.g. ~/Goofs) holds goofs/<id>/, components/, themes/, prompts/,
  skills/<name>/SKILL.md, agents/, commands/, config.jsonc and AGENTS.md. Internal SQLite, durable
  state, snapshots and logs live outside the agent cwd. Editing a built-in/curated item copies it
  into the workspace with lineage; user files never get overwritten by app updates. Optional git
  is user-owned; local snapshots/diff/undo are built in.
- **Local server:** axum HTTP + WebSocket binds 127.0.0.1 on a stable per-install loopback port
  persisted across launches (fallback port shows a re-pair URL in Rune when occupied) and serves
  only manifest-listed overlay assets plus instance-scoped overlay event sockets. No browser
  control API. Exact Host/Origin/Sec-Fetch-Site checks, stable per-install and per-instance
  capabilities rotatable by the user, 0600 service files, HMAC session/file tickets, short-lived
  single-use pairing codes, no state-changing GET, strict CSP, no wildcard CORS or credentials.
- **Storage:** one local SQLite file via rusqlite with a fresh schema and no migration history. App
  sessions, Twitch refresh tokens and BYOK keys live in the OS keychain; SQLite holds nonsecret
  metadata, durable state and session/snapshot metadata.
- **Goof runner:** pinned raw psychoscript crate behind GoofRunner; sidecar bundles logic to one
  plain JS script, Rust compiles/runs it per instance. Confined to explicit host bindings (chat and
  typed command parsing, Twitch, TTS, LLM, state, controls, scene commands) with heap, step, slice,
  time, source/result and object/string/array limits. No ambient fs, network, timers or env. Durable
  state is host JSON; snapshots are optional same-build checkpoints used for recovery and sandboxed
  test/preview fork, replay and stepping; arbitrary regex is excluded. Tooling can suspend one
  checkpoint into multiple simulated branches while live instances keep one authoritative branch.
  The Rust host checks explicit grants at every outward binding invocation.
- **Goof logic shape:** long-lived async program pulling host events; events start or resume
  bounded concurrent tasks; host owns queues, timers, clock/random, cancellation, permissions,
  effect IDs and retry policy. State and control reads are synchronous projections; writes are
  ordered and acknowledged with read-your-writes; per-task errors are contained; stop aborts
  outstanding effects and settles awaits; values are bounded JSON.
- **Views:** generated view.tsx is the single generated view format v1; typed core component catalog
  in overlay-primitives plus optional bundle-local components and declared user extension
  components. No fixed view.json catalog in v1. Typecheck/lint/bundle then mandatory browser preview
  with representative states (optionally forked from scenario checkpoints) and explicit acceptance;
  trusted overlay shell owns WS/audio/GPU;
  generated view code runs in an opaque-origin sandboxed iframe with strict CSP/no network.
  Preserved views are preserved by default and rechecked against changed state; optional
  declarative format only after a proven A/B.
- **Scenes:** goof logic owns simulation/rules; the trusted overlay renderer is draw-only as
  described above. Scene specs/commands and compact binary batch updates are validated data; no
  per-object JSON state, per-object WebSocket messages, generated engine code, shaders or
  per-frame JS in the privileged page. Renderer owns typed arrays/GPU buffers, deterministic render
  summaries for tests, quality tiers, context-loss redraw and resource budgets; logic state is
  authoritative for recovery. PixiJS v8 WebGL2 default, raw WebGL2 instanced fallback, Canvas 2D
  low-count, optional WebGPU where OBS supports it; React 19 stays for UI. OBS 33+ CEF 150 WebGL2
  baseline, transparent canvas, one source per instance, timestamp-based renderer effects for
  hidden sources.
- **Extensions:** v1 local versioned packs: data packs (themes/tokens, prompts/skills/agent presets,
  scene presets), typed overlay React component packs and Rune UI panel plugins (declarative ui.*
  trees; goof streamer panels are generated goof-scoped plugins). Manifest capabilities, tree
  SHA-256, side-by-side versions, hash-bound consent, hot reload with capability prompts and failed-
  candidate rollback; goofs pin exact id/version/tree hash and sidecar bundles installed overlay
  extension components into the compiled goof view; overlay extension code only in the sandboxed
  view iframe; Rune UI plugins declarative/confined, no native/dylib/WASM/npm plugins, no host
  services/secrets/network, no durable state/migrations; additive external api: 1.
- **Sharing:** deterministic .goof ZIP/source tree with manifest.json (durable files, scenarios/tests,
  assets, view.tsx, panel.tsx, scene specs, permissions, license/provenance, fingerprints; no state,
  voice bindings, credentials or tokens). v1 local export/import + signed curated downloads; no gallery/
  URL/git fetch/moderation/relay. Import: bounded unpack, digests, confined sidecar compile,
  Rust test host with simulated bindings, capability-free preview, disabled install until
  per-permission consent pinned to digest; changed bytes re-ask. Keep both by default; replace
  archives old definition/state backup; forks preserve lineage; curated updates never overwrite
  forks. Extension dependencies are declarations only and never auto-installed by import.
- **Integrations:** Twitch, TTS, LLM and OBS calls live in Rust. Twitch is Tier A across chat, viewer
  count polling, stream lifecycle, raids/follows/subs/resubs/gifts/cheers, polls, predictions and
  channel-point redemptions (read and manage actions), each with explicit minimal scopes and
  permissions. Twitch OAuth uses the bundled public client ID with loopback PKCE by default and
  device-code fallback; one multiplexed EventSub WebSocket per Twitch identity and transactional
  refresh-token rotation, with tokens in the OS keychain. BYOK keys stay in the keychain and call
  vendors directly from Rust; per-vendor usage adapters use vendor usage APIs where supported and
  fall back to local counting from vendor responses, with optional local budget/run limits. Managed
  calls go through the gateway authenticated with the app session; the sidecar never sees
  credentials. Current integration packages are inventoried and remade by the Integrations Swarm.
- **OBS:** first-class `obs` integration over local obs-websocket 5 (default `ws://127.0.0.1:4455`,
  configurable) spoken directly by the Rust desktop; no server relay or local agent needed. OBS
  password/pairing stays local in keychain/config and never leaves the machine. Allowlisted reads
  (scenes/current scene/items, inputs/mute/volume, filters, stream/record, link state), writes
  (switch scene, set item enabled, set input mute/volume, set filter enabled) and change
  subscriptions; no arbitrary protocol requests. Explicit per-goof permissions, per-instance write
  mode, rate limits, normalized result enum instead of rejected writes, offline neutral reads and a
  confirmed-write revert journal for undo. Overlay browser sources remain the rendering path; this
  integration controls the streamer's OBS scenes and sources.
- **Generation sidecar:** existing TypeScript harness (prompts, surface, typecheck, lint, checks,
  bundling) entry lives in packages/harness and is compiled/bundled into desktop resources; it is
  spawned per generation/edit job over request-ID stdio RPC, supports progress/cancel/nested
  model/test calls, then exits. It never runs a live goof, generated logic/tests, or network calls.
  Rust brokers model requests and runs generated scenarios through the production runner/test
  host. Jobs get stripped env, scratch dir, heap/time limits and process-tree kill. The pinned Node
  runtime, compiled sidecar, esbuild binary, declarations and prompts ship read-only. Keep Node
  sidecar initially; optional Rust harness port later only if removing Node is separately valued.
- **OBS pages:** static trusted HTML/JS/React overlay shell (with hashed view chunk) served on
  loopback; the shell owns WebSocket/audio/GPU scene and mounts generated view code in a sandboxed
  opaque-origin iframe without same-origin or direct network access; strict CSP. OBS setup is a
  manual stable browser-source URL with health in Rune; reconnect is explicit because OBS page
  refresh destroys state. Require OBS 33+; no native OBS plugin v1.

### Server

A small Rust service (axum + sqlx/Postgres + reqwest) for desktop account auth, subscription/
billing, the vendor key gateway, the curated library catalog/artifact download and the app update
manifest. The account website is checkout/login only. Effect Schema/OpenAPI contract artifacts
generate/validate DTOs; server runtime validates every boundary.

- **Account auth:** system-browser authorization-code PKCE with loopback redirect, rotating
  keychain-held sessions, logout/revocation and recovery. It is separate from Twitch authorization.
  The desktop works logged out for local and BYOK use.
- **Managed gateway:** receives prompts and TTS text only in transit; never persists user content
  at rest and excludes payloads from logs, traces, APM and crash reports. Normalized errors never
  echo content. Stores only allowlisted billing/abuse metadata with explicit retention and deletion;
  no analytics SDK receives payloads. Exposes operation/model allowlists (never arbitrary URLs,
  headers or models), counts TTS characters server-side, uses transactional Postgres with an
  append-only usage ledger, reserves worst-case before an upstream call, settles vendor-reported
  usage, refunds the difference and makes retries idempotent. Enforces per-account spend,
  concurrency, rate and request-size caps plus a global kill switch, aborts upstream on cancel and
  states whether partial/failed calls are charged. v1 ships buffered managed calls; streaming only
  after usage and cancellation accounting is proven.
- **Library and updates:** curated artifacts and update manifests are immutable, content-hashed and
  signed with offline Ed25519 keys, bound to an exact app release; desktop verifies signature, hash
  and monotonic release with rollback/freeze protection. Server hosts signed feeds only. Signing/
  publishing runs in a protected environment separate from no-secret build jobs.
- **Stripe and payments:** no official Stripe Rust SDK; use small typed reqwest REST calls and
  hand-written HMAC webhook verification (or pin async-stripe only if a spike proves worthwhile).
  Fallback trigger: switch server to Node/JS only if real Stripe checkout/portal integration takes
  more than ~1–2 focused days. Gate before launch: real Postgres transaction/concurrency tests,
  Stripe test-mode checkout/portal/webhook end-to-end, key rotation/revocation.

### Contracts and validation

TypeScript-side contracts use Effect Schema (https://effect.website/); Rust consumes generated
artifacts. Three families each have one canonical owner, generated checked-in outputs and one CI
drift check:

- **Host surface:** Rust registry exports host bindings, argument/result schemas, docs, IntegrationId,
  outward grants, limits, cancellation/retry metadata and fingerprint inputs. Generates TS
  declarations for goof-sdk, prompt docs, harness operation maps, Rust dispatch coverage tables,
  JSON Schema/validators, overlay component prop metadata and Rune panel component metadata. No
  hand-maintained second API list.
- **Goof artifacts:** state/controls/views/scenes/panels. Harness emits state/control/scene/panel
  manifests and validation schemas; Rust validates initial state, every state publish, control values, scene
  payloads and iframe messages with strict bounded schema subset (no regex; explicit numeric/string/
  array/object limits; unknown keywords rejected at generation). Canonical exported state contracts
  drive compatibility and fingerprints.
- **Wire/manifests:** sidecar stdio RPC, desktop HTTP/WS, server HTTP/gateway/library/update
  manifests and IntegrationId. Effect Schema/JSON Schema/OpenAPI 3.1 artifacts generate Rust DTOs/
  validators and TS client/types; both ends validate before acting; request IDs, progress/cancel,
  strict status/error enums and payload bounds. Sidecar output is revalidated in Rust before staging.

Contract generators validate their own input (duplicate IDs, missing refs, unsupported keywords,
handlerless operations) and fail on drift with generate --check; artifacts are never hand-edited.
Errors carry stable tag/status, field path, expected schema/signature, retryability and log ref for
agent repair; never echo prompts, TTS text, stream content or keys. Use canonical JSON (RFC 8785
style) for comparison/fingerprints.

### Security

The Rust host capability gate is authoritative at every outward host-binding invocation; grants
are explicit and pinned per goof/package digest, never inferred solely from prose or model output,
and static checks are early feedback only. Permissions use ordered action/resource/effect rules with
fail-closed defaults, deny > ask > allow, explicit actions not grantable by blanket allow, saved
approvals as fallback and fail-closed shell parsing in developer mode; unattended runs default-deny.
Workspace edits are allowed with snapshots; live apply, state reset, shell/network/installs, paths
outside workspace and permission/provider/grant/model edits require approval; internal state, app
resources and secret paths are denied; an agent cannot widen its own permissions.

Generated views run only in opaque-origin sandboxed iframes with strict CSP and no network; trusted
shell owns WS/audio/GPU; OBS CEF no_sandbox=true is treated as hostile. Extension code runs only in
the view iframe and never in the Rust host or trusted shell. Sidecar jobs use OS confinement,
stripped env, scratch dirs, heap/time limits, process-tree kill, and no keychain/DB/secret access.
Keys, OAuth tokens, gateway credentials and keychain live in Rust only; generated code cannot
reach them. Local server uses exact Host/Origin/Sec-Fetch-Site checks, loopback 127.0.0.1 on a
persisted per-install port (fallback re-pair URL when occupied), per-install/per-instance random
capabilities, 0600 service files, HMAC session/file tickets,
short-lived single-use pairing codes, strict CSP, no wildcard CORS/credentials and no
state-changing GET.

Artifacts/updates/library/curated feeds use offline Ed25519 signing with monotonic release
sequence and rollback/freeze protection; build jobs have no secrets and sign/publish uses a
separate protected environment with allowlisted releasers, OIDC and trusted scripts only. Package
trust is hash-bound and re-consented on byte/capability changes; curated signatures prove origin
never extra authority. Negative e2e tests cover unauthorized outward calls (aliases/dynamic/
reflection/containers/eval), stale fingerprints, bad sidecar/channel output, path traversal,
origin/CORS/CSRF failures, secret exfiltration and scope-check escapes.

### Goofs

The durable goof is its description, stable-ID approved scenarios with approved behavioral tests
(logic.test.ts as executable projection), canonical state contract (state.ts plus generated schema/
fingerprint), controls.ts, generated streamer panel (panel.tsx compiled to a validated declarative
Rune UI tree), explicit integration list/permission grants, last accepted view.tsx, referenced
scene specs/assets and extension dependency declarations (id/version/tree hash).
logic.ts is routinely disposable. view.tsx is preserved by default and regenerated only on explicit
redesign or overlay-contract/typecheck/preview incompatibility after preview and acceptance;
regenerating logic preserves the view and typechecks it against current state. Regeneration may
propose a visible test diff when primitives or contract semantics change; approved tests are never
silently mutated. Tests assert observable behavior and scenarios, not control IDs, shuffle
algorithms or other internals.

Compatibility and regeneration: exact used-surface fingerprints, no SDK version field/ranges. A
mismatch or load failure pauses an instance as needs_regeneration and never calls a model at boot.
Regeneration is explicit user-started: stage candidate, run checks/tests through the Rust runner,
validate scenes/views and preview with representative states, keep old pin and state intact on
failure, repin atomically on acceptance. State compatibility compares canonical exported state
contracts: compatible additive optional fields fill from initialState; required additions,
removals, type/narrowing/constraint changes, renames and unknown stored properties require explicit
reset with loss preview and retained backup; invalid initial state is rejected before comparison;
no migration engine; reset-state is separate from delete-instance. Curated library artifacts are
published/validated per app release and refreshed by app update; desktop never spends tokens
refreshing them and never overwrites user forks. Shareable .goof packages and imported forks follow
the package/import rules above.

### Layout

    apps/desktop/                 Rust: Rune UI, axum overlay server, SQLite, GoofRunner, test host, in-app agent sessions, bundled sidecar
    apps/server/                  Rust (axum/sqlx/Postgres/reqwest): auth, billing, gateway, library, update manifest
    packages/protocol/            Effect Schema contract definitions + generated TS/Rust/JSON Schema/OpenAPI artifacts; IntegrationId; manifests
    packages/goof-sdk/            TS authoring contract/types for logic/views/panels + test types; browser-importable
    packages/harness/             prompts, surface, typecheck, lint, bundling; Node sidecar entry bundled into desktop
    packages/overlay-primitives/  React overlay component catalog, Scene primitive/types, tokens, audio bridge
    packages/overlay-runtime/     trusted overlay shell + PixiJS v8 WebGL2 scene renderer + iframe sandbox mount
    goofs/                        curated library source
    e2e/                          end-to-end test suite (plain JS); other test layers allowed when needed

Root Cargo workspace plus pnpm/turbo for TS sidecar/overlay/e2e/harness; apps/desktop has no Node
package and is excluded from the pnpm workspace. Pin the psychoscript revision and keep its wrapper
under the desktop crate. packages/goof-sdk is the generated-goof authoring contract; packages/
protocol owns Effect Schema definitions and generated Rust/TS/JSON Schema/OpenAPI artifacts with
CI drift checks; packages/harness has no vendor-networking dependency after model calls move to
parent RPC. The deterministic test host lives in apps/desktop and runs generated tests through the
same runner as live logic. Generated artifacts are never hand-edited.

Engineering conventions copied from OpenCode: short scoped AGENTS.md at root and packages; one
command surface (dev, check, check:changed, generate --check, e2e [flow], preview); generated
contracts and drift checks; executable guardrails for package boundaries/sidecar/OBS/no-generated-
unit-tests/no-secret invariants; deterministic fake vendors and cassette HTTP/WS replay; --json diagnostics;
read-only built-in assets over the user data workspace; changed-only lint/package-local builds;
zero-compile hot reload for user overlay components in the host preview.

Deleted: apps/web Next server, apps/runtime Node server, packages/platform-primitives, TS
integration packages, obsolete runtime-era packages/db, packages/types and packages/config layers,
Caddy, docker-compose.yml, SDK_VERSION and obsolete test trees tied to deleted code. All existing
goofs are disposable; none are important to preserve, so delete and rewrite them freely for the new
architecture.

## Testing

The rule is: do not generate repository unit tests. Other test types (integration, contract,
scenario, performance, soak, end-to-end) are allowed; v1 starts with the end-to-end suite in e2e/.
Delete obsolete test trees tied to deleted code. Generated-goof scenario tests, deterministic test
host, simulated sources and validation workers are product behavior, not repository unit tests.

PR tier (mirrors one check command): TypeScript typecheck/lint (changed-only where possible),
generate --check contract drift, Rust fmt/clippy/check/build, executable structural guardrails
(package direction, sidecar isolation, OBS/overlay rules, no generated unit tests, no secret
leakage), curated-goof validation and a Linux smoke e2e flow against the real test binary. Full
Windows/macOS/Linux builds, deep/tagged e2e flows, performance/soak and release gates run on
main/merge queue/release; nightly soak/perf. Keep CI fast and mechanically enforced; start by
verifying behavior with an e2e flow, and add integration/contract/performance tests where e2e is
the wrong tool.

E2E drives a tooling-enabled test build of the real desktop binary and built server, Playwright
Chromium for real overlay pages, and fake external HTTP/WS/LLM/TTS endpoints. Rune's virtual-clock
capture mode alone cannot interleave with live axum/WS/Playwright traffic, so the test build uses a
realtime launch mode plus Rune inspect/script JSON-RPC (proven by spike). The shipped release build
excludes Rune tooling and must reject inspection flags. Each test gets a temporary profile, database
and ports (prefer port 0 with reported URLs); seed through UI/import or a test-only CLI, never by
importing product source or opening its database directly. Use event/quiescence waits, fixture
media and virtual runner time instead of fixed sleeps. Linux/Windows/macOS smoke jobs are required,
with deeper flows sharded on Linux.

Core flows cover account/Twitch PKCE connect, create/import goof, preview/render with
representative states including forked checkpoint branches, checkpoint replay/step, OBS URL and OBS
pairing/control/revert/permission denial, live control, hot reload/capability consent, codemode
approval pause/resume across restart with changed-workspace re-approval and update expiry, failure
recovery, timeout/kill/restart, state reset, staged regeneration, quota denial, BYOK direct egress,
library/update rollback, .goof import
untrusted consent and permission summary, extension hash trust, view sandbox/CSP, runtime
permission denial (aliases/dynamic/reflection/containers/eval), scene quality fallback/context
loss, and absence of release tooling. Performance gates: 100k sprites at 60 fps integrated GPU,
300k–500k discrete GPU, p95 overlay ≤8 ms (scene ≤5 ms), memory ≤150 MB/source, startup <300 ms in
real OBS 33 while recording/streaming 1080p60.

Foundation proves these gates before locking interfaces: psychoscript acceptance tests above
including RSS/queue/log-flood, 24-hour soak, suspend/resume/fork/step, replay determinism and
idempotent pending host calls; Rune realtime e2e and cross-OS packaging, code
signing, keychain and update rollback; sidecar process-tree cleanup, cancellation, confinement and
no-secret/no-network behavior; loopback capability, exact Host/Origin/Sec-Fetch-Site/CSP and iframe
isolation; Twitch loopback PKCE plus EventSub reconnect/no-replay; OBS obs-websocket allowlist/
revert/rate-limit/offline behavior with fake OBS and real OBS; gateway reserve/settle/refund/
cancel accounting against fake and real vendor calls; signed update/library rejection and rollback;
effect-schema contract generation/drift and runtime boundary rejection; TSX view and Rune panel
preview with representative states; OBS visual-effect benchmarks and context-loss/quality fallback;
logic-owned RPS simulation tick/batch/recovery benchmark; codemode approval pause/restart,
policy recheck and update invalidation; and negative security/import/agent permission flows.

## Research references

Local research reports (paths relative to the repository root):

- `.agent-tmp/research-2026-12-17/views-swarm/01-opencode-customization.md`
- `.agent-tmp/research-2026-12-17/views-swarm/02-view-expressiveness.md`
- `.agent-tmp/research-2026-12-17/views-swarm/03-extensions-architecture.md`
- `.agent-tmp/research-2026-12-17/views-swarm/04-in-app-agent-editing.md`
- `.agent-tmp/research-2026-12-17/views-swarm/05-goof-sharing-trust.md`
- `.agent-tmp/research-2026-12-17/views-swarm/06-view-decision-devil.md`
- `.agent-tmp/research-2026-12-17/opencode-swarm/01-architecture-contracts.md`
- `.agent-tmp/research-2026-12-17/opencode-swarm/02-quality-gates-ci.md`
- `.agent-tmp/research-2026-12-17/opencode-swarm/03-issue-pr-bots.md`
- `.agent-tmp/research-2026-12-17/opencode-swarm/04-security-permissions.md`
- `.agent-tmp/research-2026-12-17/opencode-swarm/05-ai-changeability.md`
- `.agent-tmp/research-2026-12-17/opencode-swarm/06-scaling-operations.md`
- `.agent-tmp/research-2026-12-16-overhead/` (ab-method-audit, llm-type-feedback, typed-js-alternatives, rust-browser-obs, declarative-views/report)
- `.agent-tmp/research-2026-12-16-performance/` (dom-ui-frameworks, gpu-render-engines, game-engines-runtimes, rust-wasm-render, heavy-scene-architecture/report)
- `.agent-tmp/ts-ab-2026-12-16/report.md` and `.agent-tmp/ts-spikes-2026-12-16/*/report.md`
- `.agent-tmp/research-2026-12-16/` (psychoscript documentation and runner research)
- Psychoscript pause/suspend/fork/step article: https://jamesbox.exe.xyz/vmblog/
- OpenCode research snapshot: commit 7895e1de (2026-12-17), local clone `/tmp/opencode/opencode-repo`; GitHub issues/PRs referenced above.