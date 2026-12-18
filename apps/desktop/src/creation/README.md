# Creation

Durable goof creation jobs, contract agreement, acceptance coverage and the test-channel surface.

## Files

| file | owns |
|---|---|
| `contract.rs` | item ids, limits, normalization, edit diff, approval |
| `jobs.rs` | stage enum, allowed transitions, job/event JSON records |
| `interpret.rs` | raw model answer normalization: contract / narrow / blocked |
| `acceptance.rs` | scenario coverage, frozen source/digest |
| `service.rs` | job lifecycle methods, per-job persistence, test RPC registration |

Storage lives in `src/storage.rs`: `creation_jobs`, `creation_events` and `goof_contracts`.

## Lifecycle

`interpreting -> awaiting_contract -> accepting -> building -> verifying -> done`

Off-nominal stages: `blocked` (refusal or narrower proposal; `choose_narrow` re-enters `interpreting`), `failed`, `cancelled`, `interrupted`. `CreationService::new` marks active stages `interrupted` on startup and stores the previous stage in `result.interruptedStage`; `resume_job` returns to it. `awaiting_contract` survives restarts untouched.

At most `MAX_CONCURRENT_JOBS` background jobs run at once; one job is expected per draft/goof.

## Test RPC

`creation.start`, `creation.get`, `creation.list`, `creation.events`, `creation.applyInterpret`, `creation.edit`, `creation.approve`, `creation.narrow`, `creation.cancel`, `creation.resume`, `creation.contract`, `creation.freezeAcceptance`.

`creation.applyInterpret` is the seam the interpret worker will call after the model returns. `creation.freezeAcceptance` is the seam the acceptance worker uses after validation; it does not yet move the job to `building`.

## Seams for the next sessions

- Interpret worker: prompt + broker call, then `apply_interpret`; delta mode calls the same normalizer with changed ids.
- Acceptance worker: prompt + deterministically validate source, call `freeze_acceptance`, move `accepting -> building`.
- Build/verify worker: uses `AgentService` over candidate source, verifier calls `Pipeline`/test host, moves `building <-> verifying -> done/failed`.
- Delivery: calls `store_contract_for_goof` and the existing candidate acceptance path.

E2e: `e2e/flows/creation-foundation.mjs`.
