# Session status — 2026-09-21, end of v2 agent-loop session

This is a handoff doc for the next session, not a plan. It records where v2 landed,
what we measured, and where the open questions are. Decisions about what to do next
belong to the next session.

## What's done in code

Cleanups landed on the `feature/v2-agent-loop` branch:

- `packages/codegen/src/agent.ts` rewritten around a `submit_answer` tool. The structured
  answer is a real `tool_use` block, not parsed text. Schema is the tool's
  `inputSchema`, so the SDK parses the model's arguments. No more
  `Output.object()` / `Output.json()` machinery, no more fence-stripping, no more
  vendor-split output mode. Same path on every vendor.
- `packages/codegen/src/prompt.ts` drops the inlined `## The platform` section (~72k
  chars / ~18k tokens) and replaces it with a 6-line pointer to the tools. `contractSurface`
  no longer called from this file.
- `packages/codegen/test/pipeline.test.ts` updated to assert the v2 contract: the prompt
  has the pointer, not the surface; the contract comes through `codegenTools`.
- `packages/llm/src/vendor.ts` and `types.ts`: removed the unused `outputMode` field;
  removed the dead `generateObjectViaAgent` tripwire; extracted `parseAnswerAsText` as
  a shared helper between the v1 text path and (historically) the v2 path.
- `packages/types/src/index.ts`: added `"tool-call"` / `"tool-result"` to
  `GenerationEventKind`; added `ToolEventPayload`.
- `apps/runtime/src/goof/generation.ts` and `generationRun.ts`: `GenerationDeps.tools`
  and an `onToolEvent` closure that writes tool rows to `generation_events`.
- `apps/runtime/src/index.ts`: `bootstrap()` passes `codegenTools` to `GenerationJobs`
  by default. `GOOF_AGENT_LOOP=off` opts out for measurement.
- `apps/runtime/scripts/v2-smoke.ts`: new smoke that drives `runAgent` directly,
  prints every tool call/result in order, writes the bundle to disk.

All 13 packages typecheck. All 362 unit tests pass. Smoke converges on real bundles
against `MiniMax-M3` in 9-18 tool calls, 1.1-2.5k output tokens, 11-15s wall, ~70-80%
cache hit rate.

## What we measured

`measurements/2026-09-20-pre-v2-benchmark/runs/v2-first-shot/` (5 of 8 cases
captured; battery stopped because every captured case failed at round 1 in the same
shape). Per-case log lives there. v1 baseline at `runs/v1-first-shot/` for comparison.

Headline: v2 is not winning first-shot convergence on Tier A. The smoke proves the
machinery works; the full pipeline reveals that v2 trips in two distinct ways.

The "v2 is broken" reading would be wrong, and the "v2 is ready" reading would be
wrong. The honest read is in the run's README — there are two distinct failures
visible in the partial run, neither one of which is "the agent loop is broken."
Both are about prompt shape rather than agent-loop mechanics.

## Open questions

1. **Triage refusal regression.** v1 ran spotlight through to round 1; v2 triage
   refused it as "cannot_build — the overlay can't show your streamer's name on
   stream." The refusal message is the over-refusal pattern that the triage prompt
   was tuned against in the `triage-premise-level` measurement (2026-09-01).
2. **Bundle-call regression under drafted scenarios.** v1 produced bundles for the
   same cases; v2 returns narration without calling `submit_answer`. The smoke
   converges on the same worked example in 9-18 tool calls — the difference is the
   user-turn size (5 drafted scenarios + tests file vs empty in the smoke). The
   wider prompt is making the model wander.
3. **Step budget default.** Bumped `maxSteps` from 8 to 12 mid-run. Real fix would
   either re-tighten once prompt work lands, or stay at 12 if the wider prompt
   needs the headroom. Unknown.
4. **The doc's framing.** `docs/The Generation Prompt.md` was written as if v2 was
   a single decision that improved everything; reality is more like "agent loop is
   correct, prompt trim is partially correct, integration is partially complete."
   The doc claims a 78% prompt-size win that holds; it claims first-shot
   convergence improvements that don't yet hold.
5. **Runtime default.** Right now v2 is on by default. If a streamer hits `/create`
   today, they get triage refusals on cases v1 would have built. Either v2 needs to
   be fixed before beta or the runtime default needs to flip.

## What the next session might want to do

(Idea, not prescription.)

The shape of the failure is clear from the partial run: the smoke proves the
agent loop works on its own, and the full pipeline breaks in two specific ways
(triage refusal, bundle-call wanders). Both are about prompt shape rather than
agent-loop mechanics. A small, dedicated test set — the cases where v2 failed
plus the two v1 cases that converged first-shot, so we don't regress what v1 had —
would let the next session iterate on prompt shape quickly without spending a full
battery's worth of money on every change. The work is "make the prompt work the way
the pipeline needs it to" rather than "add more machinery to the agent loop."

A few things worth keeping in mind:

- The smoke (`apps/runtime/scripts/v2-smoke.ts`) is a faster way to iterate than
  the full pipeline. It exercises the agent loop with the same worked example
  shape; it doesn't exercise the triage call or the tests-call prompt. A
  parallel prompt-iteration loop for those two calls is probably needed too.
- The triage call's prompt is short. Whatever made it over-refuse is probably a
  small edit.
- The bundle call's prompt is what grew (5 drafted scenarios + tests file). The
  model needs to commit to `submit_answer` sooner, or the wider context needs to
  be smaller, or both.
- The `feature/v2-agent-loop` branch is in a workable state. Whatever the next
  session decides — ship as-is with `GOOF_AGENT_LOOP=off`, ship after prompt
  work, or roll back part of the surface trim — the cleanups and the agent loop
  itself stand on their own.

## Branch state

`feature/v2-agent-loop`, working tree clean. `master` does not have the agent
loop or the runtime hookup yet — that's the merge the next session will do, or
not, depending on the decision above. Files changed (not committed in this
session; would be a single feature commit):

- `apps/runtime/package.json`
- `apps/runtime/scripts/v2-smoke.ts` (new)
- `apps/runtime/src/goof/generation.ts`
- `apps/runtime/src/goof/generationRun.ts`
- `apps/runtime/src/index.ts`
- `docs/Future Work.md` — added section on a future `edit_file` tool for the agent loop
- `docs/The Generation Prompt.md` — status table updated to reflect runtime hookup in
- `measurements/2026-09-20-pre-v2-benchmark/SESSION-STATUS-2026-09-21.md` (this file)
- `measurements/2026-09-20-pre-v2-benchmark/runs/v2-first-shot/` — partial battery
- `packages/codegen/src/agent.ts`
- `packages/codegen/src/prompt.ts`
- `packages/codegen/test/pipeline.test.ts`
- `packages/llm/src/index.ts`
- `packages/llm/src/types.ts`
- `packages/llm/src/vendor.ts`
- `packages/types/src/index.ts`
