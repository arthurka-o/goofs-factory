# Creation

Durable goof creation jobs from request through contract, frozen acceptance, build verification and delivery.

## Files

| file | owns |
|---|---|
| `contract.rs` | item ids, limits, normalization, edit diff, approval, parked problems |
| `jobs.rs` | stage enum, allowed transitions, job/event JSON records |
| `interpret.rs` | raw model answer normalization: contract / narrow / blocked and delta validation |
| `acceptance.rs` | scenario coverage, supported event parsing, frozen source/digest |
| `model.rs` | creation model seam, gateway broker, scripted e2e broker, prompt loading |
| `build.rs` | build tool allow-list, verifier, verifier failure signature and feedback |
| `service.rs` | background workers, job lifecycle, token meter, persistence, test RPCs |

Prompts live in `packages/harness/prompts/creation/` and are staged into profile resources under `prompts/creation/`.

Storage lives in `src/storage.rs`: `creation_jobs`, `creation_events`, `goof_contracts`; the per-job meter uses a settings key.

## Lifecycle

`interpreting -> awaiting_contract -> accepting -> building -> verifying -> done`

Off-nominal stages: `blocked` (refusal or narrower proposal; `choose_narrow` re-enters `interpreting`), `failed`, `cancelled`, `interrupted`. `CreationService::new` marks active stages `interrupted` on startup and records the previous stage in `result.interruptedStage`; `resume_job` returns to it and restarts its worker. `awaiting_contract` survives restarts untouched.

At most `MAX_CONCURRENT_JOBS` background jobs run at once. `start_creation` starts the interpret worker; `create_job` is the manual test seam that leaves the job in `interpreting`.

## Workers

- Interpret calls `interpret.md`, normalizes the answer and lands `awaiting_contract` or `blocked`.
- Contract edits diff the list; changed/added ids go through the same interpret prompt in delta mode. Parked problems stay in `job.result` and do not bump the revision.
- Approval starts acceptance: `acceptance.md` returns `logic.test.ts`; structural validation plus sidecar validate/typecheck/lint run with one bounded correction retry. Failure is `acceptance_invalid`.
- Build creates a scoped `AgentService` session confined to the staged candidate source; writes are autonomous, apply/shell are denied, `logic.test.ts` mutations are denied, and `finish` ends the turn. Limits are 24 steps and 96k output tokens; the last step disables tools and asks for a summary.
- Verification checks the frozen test digest, coverage and passing scenarios through the existing pipeline. Failure feedback goes back into the same session; the same failure signature twice is `stuck`, exhausted budget is `budget_exhausted`.
- Delivery accepts the candidate through the existing `GoofService::accept` path and stores the contract snapshot.

## Test RPC

`creation.start`, `creation.create`, `creation.get`, `creation.list`, `creation.events`, `creation.applyInterpret`, `creation.edit`, `creation.approve`, `creation.narrow`, `creation.cancel`, `creation.resume`, `creation.contract`, `creation.freezeAcceptance`.

In test mode, `GOOFS_TEST_CREATION_SCRIPT` and `GOOFS_TEST_AGENT_SCRIPT` select the scripted brokers. Without them the creation model is absent and the manual seams above stay deterministic.

## Pending

- Target-goof revision deltas (E): answer-only classification, partial acceptance regeneration, editable changed scenario ids, no live repin.
- Bounded model retry and length-stop continuation (F2).
- Rune UI wiring and retirement of the old dashboard agent-session creation path (G4).
