# Goof Creation Flow Plan

Implementation plan for the creation/revision pipeline described in the flow review. UI and UX work is out of scope in this phase; this covers backend state, contracts, jobs, agent integration and verification.

The desktop keeps its existing goof artifact contract (`goof.json`, TypeScript files, `view.tsx`, `panel.tsx`, `logic.test.ts`, Rust runner/test host). Flow semantics are defined below; the artifact format is desktop-owned.

## Implementation status

Implemented in `apps/desktop/src/creation/`:

- Contract model, normalization, stable ids, edit diff, parked problems, approval, acceptance validation/freeze.
- Durable `creation_jobs`, `creation_events` and `goof_contracts` tables with storage helpers and a per-job model meter.
- Interpret, delta edit validation, acceptance generation with one correction retry, scoped build session, deterministic verifier, same-session repair and delivery through `GoofService::accept`.
- Scoped build permissions, locked acceptance path, finish tool, tool schema, step/token budgets, last-step summary and tool-output truncation.
- Target-goof revision jobs: answer-only versus contract delta, per-target lock, partial acceptance merge, unchanged-scenario verifier guard, editable changed scenario ids and unpinned delivery.
- Bounded model retries and length-stop continuations for creation and agent turns.
- `CreationService` wired into `DesktopServices` and the test channel; restart interrupts active jobs and preserves `awaiting_contract`.
- Rune UI creation and revision flow wired in `rune_ui`; the old dashboard agent-session creation path, `goofs.generate`/`goofs.regenerate` RPCs and old generator broker are retired.
- E2e flows `e2e/flows/creation-foundation.mjs` and `e2e/flows/creation-flow.mjs` cover the lifecycle, retries, repair, denied test write, stuck, budget stop, cancel, restart/resume, target-goof revision and the creation UI flow.

## Flow decisions

The web flow's stages are collapsed into six backend phases:

1. **Request** — description + platform saved as a durable creation job.
2. **Interpret** — one model call combines feasibility and contract drafting.
3. **Contract** — streamer approval/edits; delta validation reuses the interpret validator.
4. **Acceptance** — generate executable scenarios from the approved contract and freeze them.
5. **Build + verify** — one agent session implements and repairs against frozen acceptance; a deterministic verifier decides success.
6. **Deliver** — persist contract, accept the staged candidate, record version/caveats.

Removed or combined:

- Triage and scenario drafting are one **Interpret** call, not two stages. Refusal/narrowing and contract items return from the same schema.
- The edit re-check uses the same validator as Interpret with a delta input, not a separate prompt path.
- Bundle generation and the repair session are one **Build** session with `validate`/`test` tools. There is no harness-owned patch loop or separate repair prompt stage.
- Verification runs inside the agent's tool loop (so it can iterate) and again deterministically outside it (so it cannot declare success itself).
- Creation and later changes share one engine: creation proposes a whole contract; a change proposes a contract delta.

Kept as hard invariants:

- Contract approval is the only user consent gate for a build.
- Acceptance checks are derived after approval and are immutable during build/repair.
- The build agent sees the acceptance tests; it cannot modify them.
- Only changed/new contract items are re-validated and re-tested.
- Failures have typed exits: blocked, narrow, parked-item problem, verification failure, stuck, cancelled, interrupted, budget.
- Job/contract/acceptance state is durable and survives app restart.

## Acceptance tests: visibility and editability

The build agent sees the tests:

- The bundle prompt embeds the full `logic.test.ts`.
- The repair prompt embeds the full `logic.test.ts`.
- During repair, `logic.test.ts` is removed from the tool path enum, so the model still reads it in the prompt but cannot write or edit it.
- In chat/change sessions (`testsEditable: true`), tools may edit it, guarded by deterministic checks for missing cases and rewritten unchanged cases.

Desktop applies the same distinction:

- **Creation build session:** acceptance test source is included in the system/context prompt and readable through `read_file`; all mutating tools deny that path. The verifier compares the file digest with the frozen acceptance digest.
- **Change session:** test edits are allowed only for changed/new contract items. Unchanged scenario bodies must remain equivalent after whitespace normalisation, and every approved item must still have its scenario.
- Hiding tests from the build agent is rejected: the tests define the State fields, control ids and observable behaviour the implementation must satisfy.

## Types and state

### Contract

`apps/desktop/src/creation/contract.rs`:

- `ContractItem`: stable server-assigned `id`, `text`, `outward`, optional `scenario_id`, `status` (`active`, `removed`).
- `Contract`: `id`, optional `goof_id`, `revision`, `description`, `platforms`, `items`, `approved_at`, `acceptance_digest`, `acceptance_source`.
- IDs are assigned by the server; model output never chooses them. Editing keeps the id; adding allocates a new one; removing marks it removed so diff/acceptance guards can see it.
- Limits: max 7 active items, non-empty trimmed text, deduplicated case-insensitively, matching web normalisation.

### Job

New durable tables (safe `CREATE TABLE IF NOT EXISTS`, no alteration of existing tables):

- `creation_jobs`: job id, draft/goof id, stage, contract revision, request/result/error JSON, timestamps.
- `creation_events`: job id, seq, kind, payload JSON, created timestamp.
- `goof_contracts`: goof id, version, contract revision, contract JSON, acceptance digest/source, timestamps.

Stages: `interpreting`, `awaiting_contract`, `accepting`, `building`, `verifying`, `done`, `blocked`, `failed`, `cancelled`, `interrupted`.

Rules:

- One active job per draft/goof at a time; different goofs may run concurrently within a global concurrency cap (start with 1–2; keep the lock keyed by target id, not account).
- A global token/budget check runs before a job and before every model call; a job-level token meter caps total spend.
- On restart, `awaiting_contract` stays resumable; active stages become `interrupted` with the saved contract/acceptance/candidate/session so they can resume or restart the stage.

## Model calls and phases

Prompt files live under `packages/harness/prompts/creation/` and are staged into profile resources under `prompts/creation/`. They are data and are bundled with desktop resources; they extend the existing authoring prompts (`manifest.md`, `state-controls.md`, `logic.md`, `view.md`, `panel.md`).

### 1. Interpret

Input: streamer description, platform, capability/integration metadata, current contract (for delta mode), edited item ids (delta mode).

Output schema:

- `outcome`: `contract` | `narrow` | `blocked`
- `reason`, optional `missing`, optional `dropped`, optional `buildable`
- `items`: array of `{ text, outward }` (empty unless outcome is `contract` or `narrow`)

Rules copied from web prompts:

- `cannot_build` must name `missing` or downgrades to buildable.
- `will_not_build` only for policy/ToS; not overridable; otherwise downgrade.
- `partial/narrow` needs both `dropped` and `buildable`; the streamer chooses the narrower description.
- Contract items are observable streamer-language behaviours; include defaults, empty/repeat/restart cases; restart state survives; any action under the streamer's identity is marked `outward`.
- Delta mode judges only listed changed/added items, sees the whole list as context, and recomputes `outward` for judged items only.

Backend operations:

- `start_creation(description, platform)` runs Interpret and ends in `awaiting_contract` or `blocked`.
- `edit_contract(job_id, items)` diffs items; if changed/added ids are present, runs delta validation through the same Interpret validator; returns parked per-item problems or saves the revised draft.
- `approve_contract(job_id)` freezes the revision and moves to Acceptance.
- `choose_narrow(job_id)` replaces the description with `buildable` and re-runs Interpret only when the user asks to narrow.

### 2. Acceptance

One model call after contract approval.

- Writes `logic.test.ts` in the project's existing scenario format (scenario objects with stable ids matching contract item ids/titles).
- Prompt includes approved contract items, platform/runner surface, and test authoring rules: one scenario per item, bound scenario id = item id, observable steps/assertions, deterministic clock/randomness, no implementation internals.
- Deterministic validation: parser/extractor finds one scenario per active item; TypeScript/harness typecheck passes; scenario uses supported runner fields.
- On invalid output, send one correction prompt; still invalid is `failed` with `acceptance_invalid` (no build starts).
- Freeze source digest and source text on the contract; create the staged candidate source with the frozen test file.

### 3. Build + verify

Use the existing durable Rust agent session engine instead of adding a second loop.

- Create a scoped build session for the staged candidate workspace:
  - Tools: `read_file`, `write_file`, `list_files`, `delete`, `move`, `validate_goof`, `test_goof`, plus a finish/report tool carrying `summary` and `caveats`.
  - No shell, no network, no `apply_goof`; apply is delivery's job.
  - Writes/deletes/moves inside the candidate workspace are allowed without per-tool prompts (contract approval is consent).
  - Acceptance test path is denied for `write_file`, `delete`, `move`; reading it is allowed.
- Build prompt includes contract items + full frozen test source + authoring reference. Scoped tools and `finish` come from native definitions in `apps/desktop/src/agent/tools.rs` (`WorkspaceTool`); keep the prompt free of hand-written JSON grammar.
- Agent loop:
  - Model calls tools and runs `validate_goof`/`test_goof` itself.
  - Step budget and total output-token budget are enforced per session (start with 24 steps and 96k output; constants in one place).
  - Last allowed step disables tools and asks for a summary, as in OpenCode's runner.
  - `finish` requests verification; a plain stop or budget end does not automatically verify. The deterministic verifier runs on finish (`apps/desktop/src/creation/service.rs`, `build.rs::verify_candidate_for`):
    - test file digest equals frozen digest;
    - all contract items have a passing scenario;
    - candidate static checks and scenario tests pass;
    - no new files/permissions beyond the candidate workspace.
  - If verification fails, remaining budget exists and the failure signature differs from the last one, append the verifier's structured failure message to the same session and continue. Same signature twice is `stuck`; budget exhaustion is `failed`.
  - Cancel sets the session cancel flag and marks `cancelled`; vendor failure keeps last verifier evidence and is retryable.
- Tool results are bounded: truncate large read/list/test outputs to a preview with a marker (port OpenCode's 2000-line / 50 KiB cap). The full transcript keeps tool names/status; large artifacts stay on disk only.

### 4. Delivery

- On verified success, persist the contract with the accepted goof/version, accept the staged candidate through the existing goof acceptance path, record caveats/summary/result.
- No capability/permission gate is bypassed: if the candidate requires permissions, existing consent/install rules still apply.
- Failure results carry typed fields: stage, reason tag, per-item scenario failures, stuck flag, caveats, log ref.

## Reusing OpenCode without growing the codebase

Research snapshot: local clone `/home/arthur/dev/anomalyco/opencode`, commit `56f0891f1b` (2026-12-18). Use patterns/small ports; do not add OpenCode as a dependency.

Take:

- **Step budget + last-step summary**: `packages/core/src/session/runner/llm.ts` and `runner/step.ts` — step cap removes tools on the final step and asks for a summary instead of letting a runaway loop continue.
- **Tool output truncation**: `packages/core/src/tool-output.ts` — line/byte-limited preview plus marker; small Rust helper for agent tool results.
- **Per-session permission overlay**: `packages/core/src/permission/policy.ts` — layered rules with explicit deny taking precedence; maps to desktop's existing `PermissionPolicy` plus a session-scoped overlay for locked acceptance paths.
- **Retry policy ideas**: `packages/core/src/model-retry.ts` and runner `retry.ts` — bounded backoff, retry-after cap, no retry for certificate failures, and a length-stop continuation instruction. Port only the small policy, not the transport layer.
- **Finish/step outcome shape**: `runner/step.ts` outcome variants are a useful reference for typed build failure results.

Do not take:

- OpenCode's TypeScript Effect runtime, provider/model catalog, MCP/plugins, compaction, worktrees, PTY/shell, web UI or SDK. Desktop already has its own durable agent sessions, snapshots, codemode, model broker and per-tool permissions.
- OpenCode's Rust `opencode-ai` crate: it is model-protocol/transport infrastructure, not the goof harness, and would duplicate the desktop gateway client.

## Action points

### A. Foundation

- [x] A1. Add `apps/desktop/src/creation/` with `contract.rs`, `jobs.rs`, `interpret.rs`, `acceptance.rs`, `service.rs`, `mod.rs` and `README.md`. `build.rs`, `verify.rs` and `delivery.rs` stay part of D; their seams are in the README.
- [x] A2. Add the three SQLite tables from "Types and state" to `Storage` schema plus read/write/index helpers; add durable job-event append/read APIs.
- [x] A3. Wire `CreationService` into `DesktopServices` and expose mechanism-level RPC methods for e2e: start, get, list, events, applyInterpret, edit, approve, narrow, cancel, resume, contract, freezeAcceptance. Do not wire the Rune UI yet.
- [x] A4. Add a per-job model budget/token meter using the existing usage ledger and a per-target lock keyed by draft/goof id.

### B. Interpret and contract

- [x] B1. Add `interpret.md` prompt + structured broker call (one call for initial and delta modes) using the existing model broker/gateway path; include platform/capability metadata and current authoring prompts.
- [x] B2. Implement normalization/limits/ID assignment and outcome handling: `contract`, `narrow`, `blocked`; delta mode returns per-item problems and outward changes only for changed/added ids.
- [x] B3. Implement `start_creation`, `edit_contract`, `approve_contract`, `choose_narrow` and all stage/event persistence. Approval freezes a contract revision and rejects empty contracts.
- [x] B4. Add failure mapping for blocked/narrow/parked item and ensure no expensive stage starts before approval.

### C. Acceptance

- [x] C1. Add `acceptance.md` prompt using the existing scenario/test format; require scenario id = contract item id and one scenario per active item.
- [x] C2. Implement deterministic validation: parse scenarios, check one-per-item and supported fields; run harness typecheck/lint/validation on the test file without running implementation.
- [x] C3. Implement one bounded correction retry, then `acceptance_invalid`; persist frozen test source/digest on the contract and copy it into the candidate workspace.
- [x] C4. Add contract-to-scenario validation helper usable by both acceptance and verifier (same coverage rule).

### D. Build agent and verifier

- [x] D1. Add per-session workspace root + permission policy overlay to `AgentService`/`WorkspaceTools` so a build session is confined to the staged candidate source with autonomous writes, denied apply/shell, and denied mutation of the acceptance test path. Add `SessionKind::Build` or equivalent scoped-session constructor.
- [x] D2. Add `finish` tool (`summary`, `caveats`) and validate tool calls against the native scoped `WorkspaceTool` definitions in `apps/desktop/src/agent/tools.rs`.
- [x] D3. Add step budget, total output-token cap, last-step tool disabling/summary, and a durable stopping reason to `agent/service.rs` turn loop; keep existing sessions' behavior unchanged.
- [x] D4. Add tool-result truncation helper (lines/bytes preview marker) and apply it to `read_file`, listings and `test_goof` results.
- [x] D5. Implement verifier: frozen digest equality, scenario coverage, candidate static validation, scenario test run through the existing Rust runner; return per-item failures and a failure signature.
- [x] D6. Implement build orchestration: create session, send contract/tests/tool prompt, loop within one session with verifier feedback only when budget remains and signature changed, classify `stuck`/cancelled/vendor failure/budget, persist events/progress.
- [x] D7. Implement delivery: persist contract with goof version, accept candidate through existing goof path, record summary/caveats/result; leave live instance pinning to existing acceptance semantics.

### E. Revision delta (same engine, phase 2)

- [x] E1. Add target-goof mode to Interpret: load existing contract + acceptance, classify a message as answer-only or contract delta, and return changes/removals/additions. Answer-only ends without version.
- [x] E2. On approved delta, regenerate acceptance only for changed/new items; preserve unchanged scenario source/body and reject diff changes to unchanged items.
- [x] E3. Run the same build/verify session on a copy of the current goof with test edits allowed only for changed/new scenario ids; guard unchanged scenario bodies and coverage in the verifier.
- [x] E4. Persist new contract revision + candidate/version without repinning live instances.

### F. OpenCode-derived small ports

- [x] F1. Port step budget/final-step behavior into the agent turn loop (part of D3) and tool-output truncation (D4).
- [x] F2. Add bounded model retry classification and length-stop continuation guidance in the desktop LLM/agent path only where the current gateway already exposes retryable/error data; cap retries and never retry certificate/non-retryable errors.
- [x] F3. Keep permission policy extension in desktop `agent/permissions.rs`; add tests through e2e, not repository unit tests.

### G. Verification gates

- [x] G1. Add an e2e flow under `e2e/flows/` using a deterministic scripted broker covering: interpret contract, narrow/blocked, edit-only-changed revalidation, approval freeze, acceptance coverage failure/retry, happy build, repair inside one session, denied test-file write, stuck, cancel, restart/resume from awaiting_contract/interrupted, budget stop, delta revision.
- [x] G2. Update `scripts/check.mjs` guardrails only if new module boundaries/rules need them; run `node scripts/check.mjs` and the relevant e2e flow before merge.
- [x] G3. Keep `goofs.validate/test` and sidecar checks as the single deterministic checks; do not add generated-code execution in Node or new TypeScript test runners.
- [x] G4. After UI wiring later, retire the old `goofs.generate`/dashboard agent-session creation path and its obsolete prompts/model broker code so two creation paths do not coexist.
