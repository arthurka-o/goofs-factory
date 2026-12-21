# Prompt and model architecture — implementation handoff

**Resume here.** Inspect `git status` and the working diff on `overnight/desktop-rewrite`.
Arthur runs real goofs and controls restarts. Use isolated synthetic providers for verification.
The local managed server holds the MiniMax credentials; select Managed on the desktop.
Keep speech independent of the model route.

1. For a creation failure, start with `node scripts/debug.mjs diagnostics latest`.
   Follow the request ID across desktop and gateway; distinguish model retries from
   transport retries after authentication refresh. See [Testing and Debugging Plan](Testing%20and%20Debugging%20Plan.md).
2. Exercise stream-stop permissions, one-shot arming and stale approvals with fake OBS in
   `e2e/flows/live-integrations.mjs`. Check Studio controls and geometry in `e2e/flows/rune-ui.mjs`.
3. Keep reasoning disabled for native DeepSeek-Flash conversations until continuation
   data survives the gateway, checkpoints and restart. Compare modes against the catalog
   once Arthur approves real-model evaluation.
4. Creation approval records whether viewers see graphics. Verification checks browser preview alpha and rejects debug UI or opaque frames.
   Nonvisual goofs must keep the empty view in [build.rs](../apps/desktop/src/creation/build.rs).
   Runtime transparency is checked in [overlay-scene.mjs](../e2e/flows/overlay-scene.mjs). Real-model generation of both cases remains for Arthur to test.
5. Defer GPU simulations, viewer apps and training.

Read [Product Principles](Product%20Principles.md), [Goof Catalog](Goof%20Catalog.md),
[Desktop Plan](Desktop%20Plan.md), [Implementation Contracts](Implementation%20Contracts.md)
and [Creation Flow Plan](Creation%20Flow%20Plan.md). Follow `AGENTS.md` and package instructions.
Use desktop code for available features, catalog entries for intended behaviour and the
[business draft](Business%20Model.md) for product questions, not quota constants.

## Decisions the orchestrator owns

- **Two operations.** Ask for a typed answer or plain text; take an agent turn with native tools.
  Structured answers and tool support are independent. Use a schema footer only for a
  text-based structured answer. Native calls alone trigger actions. Treat DSML, fenced JSON
  and prose as text. Unsupported routes fail clearly.
- **Two callers.** Creation may edit a staged workspace. Running goofs use restricted host
  bindings. Share transport, validation machinery and accounting; isolate rights, histories,
  budgets and cancellation. The Rust host checks every outward invocation.
- **Provider ownership.** Desktop translates BYOK calls; the server translates managed calls.
  Select behaviour from explicit route configuration before the first call. Require a versioned
  managed contract that detects incompatible servers. Pin the route per conversation.
  `default` is an alias, not a capability. Keep the server stateless for user conversations.
- **Durable history.** Store ordered messages with assistant text, original call IDs, names,
  arguments and matching results. Isolate provider-required continuation data from displayed
  text, diagnostics and goof exports. Support only modes compatible with local privacy rules.
- **One tool definition.** Derive names, input schemas, descriptions and eligibility from
  executable Rust types and attached metadata. Intersect eligibility with session scope.
  Frozen tests stay read-only and live apply stays outside builder scope. `finish` requests
  verification; the deterministic verifier decides acceptance.
- **Typed Rust composition.** Generate technical facts from code. Keep handwritten instructions
  for tone, judgement and design policy. Use the same API definitions for tests and builds.
  Package matching assets with the binary so stale profile files cannot change contracts.
- **Product invariants.** Preserve Workbench, quick titles, read-only behaviour and plain
  feedback. New titles can evolve; existing names change only by explicit rename. Keep
  approval, frozen acceptance, unchanged-scenario guards, scoped repair and candidate delivery.
  Keep TSX views flexible. Playback belongs exclusively to the overlay/OBS.

## Evidence and open questions

Bingo job `2cb7802a-45f8-4881-9582-594f99b518fe` on `5883a30` had six model steps,
zero executed tools and a textual `bash` request. Matching verifier signatures prove
repetition, not why the first response was wrong. The JSON grammar restored in `3097a66`
came **after** this failure. Missing history affects later turns; it cannot explain a first
turn by itself. Deployment version, upstream model, thinking mode and actual forwarding
remain unverified. Separate these unknowns from local findings.

- Trace `apps/desktop/src/{model_broker.rs,agent/service.rs,integrations/llm.rs}`,
  `packages/protocol/src/server.ts`, `apps/server/src/{config.rs,gateway.rs}`. Check
  `parse_native_tool_calls`, `run_turn`, `call_gateway`, model override and both token estimates.
  The baseline loses call IDs, flattens history and counts message content without call arguments.
- Check [DeepSeek tools](https://api-docs.deepseek.com/guides/tool_calls) and
  [thinking mode](https://api-docs.deepseek.com/guides/thinking_mode) for the actual route.
  Thinking with tools can require replay of `reasoning_content`; counting characters is
  insufficient. Keep the provider's private fields out of reports and user-facing history.
- Trace failing attempts with `node scripts/debug.mjs diagnostics latest` and the local telemetry
  section of `docs/Testing and Debugging Plan.md`. Check the gateway's effective effort before
  comparing reasoning modes; exercise continuation and recovery against the reference goofs.
- Web comparisons: `git show 8300f57:packages/harness/src/model.ts` separates answers from
  chat; `prompts.ts` rejects missing inputs. See `docs/harness/{knowledge-base,use-cases}.md`
  and `apps/runtime/scripts/batteries/` at that revision. Borrow the behaviour, not the web
  stack, one-shot build, approval order or assumptions about OBS and polls.

## What each stage gets

| Stage | Required input and output |
| --- | --- |
| Title | Idea only; short text, bounded, safe fallback. |
| Interpret / review | Idea or feedback, current behaviour, compact capability overview including new integrations. Ask one plain question when needed. Validate typed answers. |
| Acceptance | Approved items, test surface and relevant simulated effects. Validate and freeze source. |
| Build | Approved scope, starter identity, frozen tests, relevant SDK and view/panel surface. Tools travel in the API. |
| Repair / revise | Continue complete exchanges with concise verifier failures. For a cold revision use approved contract, tests, source and requested change. Reassess capabilities before narrowing. |

Trace `creation/{model,interpret,build,service}.rs`, `agent/tools.rs`, `runner/{bindings,sim}.rs`,
`packages/goof-sdk/src/logic.ts`, `packages/protocol/{src/metadata.ts,scripts/generate.ts}`,
`packages/harness/prompts/` and `scripts/stage-resources.mjs`. Generate guidance from the
actual answer types, including optional fields and valid outcome combinations. Keep domain
validation authoritative. Distinguish supported, connected, permitted and simulated.
Expose real limits; treat unmeasured scale as unknown.

## Execution and handoff ledger

The orchestrator fixes interfaces, owns integration and checks diffs. Give each worker exact
allowed files, types/signatures, error behaviour, scope, check command and pass condition.
A worker encountering a missing decision reports it and stops. Assign each shared file to
one owner. Use `minimax-coding-plan/DeepSeek-Flash` only for workers, at most five concurrent,
fewer when tasks overlap. Preserve quota: zero automatic retries; pause on limits and ask
before switching models. Phase 1 used ten short excerpt-based responses, not a cost estimate
for coding. Bring architecture changes back to Arthur.

| Wave | Status | Exit evidence required |
| --- | --- | --- |
| W0 — baseline, orchestrator | Reproduced | Synthetic live-integrations run: two native requests, zero tool-role messages on the second. Deployed gateway unknown. |
| W1 — foundations | Integrated | See `agent/tools.rs`, `creation/interpret.rs` and `packages/protocol/scripts/generate.ts`. |
| W2 — persistence and inputs | Integrated | SQLite linkage and route pinning. Still exercise process death during a native batch. |
| W3 — transport | Local checks passed | Direct MiniMax DeepSeek-Flash fixed route, synthetic loopback replay and wire checks; no managed deployment. |
| W4 — creation | Local checks passed | Creation, revision, inert text and missing finish checks. |
| W5 — evaluation | Partial | 16 scripted cases check real prompt assembly and result handling, not live model quality or all builds. |
| W6 — independent review | Partial | Three excerpt reviews: approval identity, partial usage and unsupported continuation. Complete recovery checks below. |

**Decision.** Project local only. The desktop defaults to the local managed server,
which already holds MiniMax DeepSeek-Flash credentials; no second direct key is needed.
TTS stays independent. No paid/live deployment. Arthur tests real goofs manually.

**Scope limits.** Seeded SQLite checkpoints and scripted restart tests cover seeded and
scripted recovery paths, not native crash recovery. Scripted catalog and synthetic-provider
tests check prompt assembly, fixed route/model wire format and result handling, not real
model quality or all builds. Arthur tests real goofs manually. Pending: representative
catalog builds and revisions with independent assertions, native crash-recovery coverage,
and interruption at each durable boundary in a synthetic multi-call build.

### W0–W1: establish the boundaries first

First slice: orchestrator owns protocol, broker, persistence and wiring. Use `GatewayMessage`
with optional `toolCalls` and `toolCallId`. Call IDs optional only for legacy v1; require
unique nonempty IDs per batch on `/v2/gateway/llm/complete`. Bound IDs to 256 characters,
calls to 64 and messages to 256. Reject incomplete pairs before forwarding. Use ordinary
non-thinking tool routes; reject modes requiring unsupported continuation. Store linkage
beside local session messages. Workers own tool schemas, answer schemas, direct transport,
managed transport and synthetic wire checks separately.

1. Reproduce the baseline with synthetic fixtures through committed `e2e/` tooling. Record
   field presence, counts, finish reason, route/protocol version and error category only.
   Distinguish unsupported tools, malformed replies, missing IDs and ordinary final text.
2. Before delegating, write the exact interfaces and ownership split into the ledger.
   `packages/protocol` owns cross-boundary contracts. Specify request bounds, call IDs,
   assistant text plus calls, result linkage, incompatible-version response and provider
   continuation handling. Plan a server-first rollout with old-client coverage.
3. Derive native schemas and build scope from `WorkspaceTool`. Verify valid arguments round
   trip, malformed arguments fail, and a restricted tool stays denied even if requested.
   Derive answer guidance from `InterpretAnswer` and `RevisionAnswer`. Run `pnpm generate`
   for schema changes and commit generator outputs together.

### W2–W4: prove a complete loop

1. Persist the assistant batch before execution. Track each call through approval, execution
   and result. Resume by ID, including denials, cancellation, partial batches and an early
   finish. Reconcile uncertain effects before retrying. Keep legacy sessions readable; start
   fresh from verified artifacts when old call IDs are absent. Trim complete exchanges only
   in the request view. Preserve required context and never send orphan results.
2. Record synthetic outbound requests in memory. Assert on turn two: original assistant calls,
   matching tool results exactly once, same eligible tools, required provider fields, no
   duplicated user turn or JSON tool instructions. Exercise parallel calls, interruption,
   denied and unknown tools, invalid IDs, text pretending to be calls, truncation and old gateways.
3. Count tool schemas, arguments, results and any billable continuation data in limits,
   reservations and fallback usage. Reconcile provider usage. Bound retries, total tokens,
   time and spend. Stop incomplete builds before repeatedly verifying untouched source.
   Keep invalid transport, no progress, budget exhaustion and real test failures distinct.
4. Switch creation stages and repair to the verified path. Test an unsupported route as an
   explicit error. Confirm deployed compatibility before enabling managed rollout. Keep
   diagnostics to safe metadata, including a version of static prompt assets.

### W5–W6: prove the product, not just serialization

Use all 16 [catalog](Goof%20Catalog.md) entries as interpretation cases. Assert expected
mechanics and honest limitations rather than exact prose. Treat catalog videos as references
for original goofs. Exercise representative builds and revisions with independent assertions:

- Chat aggregation and AI General: timed collection, one decision, optional speech.
- Invasion, D&D, debate, Jokebot and scripted scenes: manual shortlist and override, separate
  characters, typed scores, stop controls and sequential speech. Flag missing runtime support.
- Chess, mass simulation and viewer web games: persistent identity versus unproven throughput
  versus a separate viewer application. Offer realistic alternatives before building.
- Curtain, bingo and OBS: both threshold directions; chat suggestions with manual pick,
  placement, marking and reset; permissions, cooldown and recovery for OBS changes.
- Rewriting, training and stream direction: bounded costs, distinguish inference from training,
  require human control over consequential actions. Run two different instances in isolation.

Use `pnpm check`, `node e2e/run.mjs creation-flow`, `node e2e/run.mjs live-integrations`,
`node e2e/run.mjs server` and the full `pnpm e2e` before completion. Check PostgreSQL
`initdb`/`pg_ctl` availability for server tests. Register new flows with the security guardrail.
Use the `goofs-dev` skill and committed `pnpm debug` scenarios. Keep live profiles read-only,
use isolated test workspaces and leave app restart to Arthur. Real provider calls, live
integrations and deployment require explicit approval; real Twitch posting additionally
requires `--send-chat TEXT`. Keep secrets, prompts, chat, speech and instance data private.

## Separate follow-up work

### Measure prompt cache hits

Compare cold and repeated runs of the same task before changing prompt order or compaction.
Use `node scripts/debug.mjs diagnostics <job-id>` to check cache reporting coverage and hit
rates by model and stage alongside the [creation benchmark](../scripts/debug/creation.mjs).

### Compact “Ask for a change” history

Extend `revision_history` in [service.rs](../apps/desktop/src/creation/service.rs) to fit a token
budget. Keep recent turns verbatim and summarize older requests, corrections, unresolved references
and outcomes per goof and contract lineage. Save the last covered turn so compaction resumes after
restart. Keep the full Studio transcript and use the approved contract as the source of truth.

Extend [creation-flow.mjs](../e2e/flows/creation-flow.mjs) with a follow-up that refers to a
pre-compaction request after restart. Check isolation across goofs and distinguish proposed,
failed and installed changes.

### Runtime and product scope

Provide restricted runtime structured answers, bounded per-character memories, turn cancellation,
spend limits and overlay playback completion/skip/failure signals. A synthesized clip is not
proof of playback. Keep game rules, casting and manual curation in generated goofs.
Treat large simulations, viewer-hosted pages and dataset training as separate product decisions.
The current work must describe these limits honestly rather than promise those features.
