# Creation

Durable goof creation and revision jobs from request through contract, frozen acceptance, build verification and delivery.

## Files

| file | owns |
|---|---|
| `contract.rs` | item ids, limits, normalization, edit diff, approval, parked problems |
| `jobs.rs` | stage/mode enum, allowed transitions, job/event JSON records |
| `interpret.rs` | raw model answer normalization: contract / narrow / blocked, deltas and target revisions |
| `acceptance.rs` | scenario coverage, supported event parsing, frozen source/digest, revision merge and guards |
| `model.rs` | creation model seam, gateway broker, scripted e2e broker, prompt loading |
| `build.rs` | build tool allow-list, creation/revision prompts, verifier, verifier failure signature and feedback |
| `service.rs` | background workers, job lifecycle, target lock, token meter, persistence, test RPCs |

Prompts live in `packages/harness/prompts/creation/` and are staged into profile resources under `prompts/creation/`.

Storage lives in `src/storage.rs`: `creation_jobs`, `creation_events`, `goof_contracts`; the per-job meter uses a settings key.

## Lifecycle

`interpreting -> awaiting_contract -> accepting -> building -> verifying -> done`

Off-nominal stages: `answered` (answer-only revision), `blocked` (refusal or narrower proposal; `choose_narrow` re-enters `interpreting`), `failed`, `cancelled`, `interrupted`. `CreationService::new` marks active stages `interrupted` on startup and records the previous stage in `result.interruptedStage`; `resume_job` returns to it and restarts its worker. `awaiting_contract` survives restarts untouched.

At most `MAX_CONCURRENT_JOBS` background jobs run at once and one non-terminal job may hold a target id. `start_creation` starts the interpret worker; `create_job` is the manual test seam. `start_revision` starts a target-goof job; `create_revision_job` is its manual seam.

## Workers

- Interpret calls `interpret.md`, normalizes the answer and lands `awaiting_contract` or `blocked`. Target-goof jobs load the goof's latest contract snapshot and classify the message as answer-only or contract delta; answer-only ends in `answered` with no version.
- Contract edits diff the list; changed/added ids go through the same interpret prompt in delta mode. Parked problems stay in `job.result` and do not bump the revision.
- Approval starts acceptance: `acceptance.md` returns `logic.test.ts`; structural validation plus sidecar validate/typecheck/lint run with one bounded correction retry. Failure is `acceptance_invalid`. Revision acceptance merges scenarios by id, keeps unchanged scenario bodies and rejects edits to them.
- Build creates a scoped `AgentService` session on the staged candidate source; writes are autonomous, apply/shell are denied, `logic.test.ts` mutations are denied for creation and allowed for revision under the verifier guard, and `finish` ends the turn. Limits are 24 steps and 96k output tokens; the last step disables tools and asks for a summary.
- Verification checks the frozen digest for creation, coverage and unchanged scenario bodies for revision, then candidate checks and passing scenarios. Failure feedback goes back into the same session; the same failure signature twice is `stuck`, exhausted budget is `budget_exhausted`.
- Model calls retry retryable failures up to `MODEL_MAX_RETRIES` and continue length stops up to `MODEL_LENGTH_CONTINUATIONS`; non-retryable failures and certificate failures are not retried. Agent turns apply the same rule and record a length-stopped reply before continuing.
- Delivery accepts the candidate through the existing `GoofService::accept` path, stores the contract snapshot with the final acceptance source and revision, and leaves live instances unpinned.

## Test RPC

`creation.start`, `creation.create`, `creation.revise`, `creation.reviseCreate`, `creation.applyRevision`, `creation.get`, `creation.list`, `creation.events`, `creation.applyInterpret`, `creation.edit`, `creation.approve`, `creation.narrow`, `creation.cancel`, `creation.resume`, `creation.contract`, `creation.freezeAcceptance`.

In test mode, `GOOFS_TEST_CREATION_SCRIPT` and `GOOFS_TEST_AGENT_SCRIPT` select the scripted brokers. Without them the creation model is absent and the manual seams above stay deterministic.

## UI

The Rune UI starts creation from the Dashboard prompt, reviews and edits the contract in `screens/customize.rs`, and starts revisions from the Studio change card. Both use the same job RPCs and the `creation` rows of the snapshot.
