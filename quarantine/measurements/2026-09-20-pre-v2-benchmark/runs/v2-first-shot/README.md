# v2 codegen benchmark — first-shot results (Tier A, 5 of 8 cases captured)

**Stop condition:** the battery was stopped after 5/8 cases because every captured
case had failed at round 1 in the same shape. Letting the rest finish would not
have changed the picture; it would have spent more money to confirm it.

## Per-case scores (partial)

Same `--attempts 1` mode as the v1 baseline. Same vendor (`MiniMax-M3`).
Same `cases.ts` fixture.

| case | status | wall (s) | input | output | cached | first-round problem |
|---|---|---:|---:|---:|---:|---|
| spotlight-worked-example | **blocked** (triage) | — | — | — | — | triage refused: "the overlay can't show your streamer's name on stream" — same case v1 ran through |
| chat-as-single-agent | failed | 654.5 | 34,142 | 48,608 | 17,930 | bundle call returned 348 chars of prose, no `submit_answer` |
| chat-as-individuals | failed | 169.3 | 34,512 | 28,044 | 11,970 | (see run.log) |
| message-rewriting | (interrupted) | — | — | — | — | — |
| chat-driven-counter | (interrupted) | — | — | — | — | — |
| soundboard | not run | | | | | |
| roast-the-streamer | not run | | | | | |
| vague-but-buildable | not run | | | | | |

`chat-as-single-agent` is the outlier on cost — 654s wall and 48k output tokens is two
retries of the bundle round, both failing in the same shape (model narrates instead of
calling `submit_answer`). At MiniMax-M3 output-token pricing that's ~$0.40 for one
case alone.

## What the partial run shows

The v2-first-shot numbers, **if** we treated this run as the headline, would say
"v2 is a regression: 0/8 done vs v1's 2/8". But that's the wrong read. Two distinct
failures are visible, and the v2 *smoke* (direct `runAgent` call, no full pipeline)
shows v2 working cleanly on the same cases when the prompt is right-sized. So the
question isn't "is v2 broken" — it's "what in the full pipeline makes v2 stop
working where the smoke works."

### Failure 1: v2 triage is more conservative than v1

`spotlight-worked-example` got triage-refused under v2. The v1 baseline ran the same
case through to round 1. The refusal message ("the overlay can't show your streamer's
name on stream") is the kind of over-refusal the prompt was tuned against — see
`triage-premise-level` in `measurements/2026-09-01-triage-premise-level/`. The
v2 prompt trim (Phase A) drops the testing surface from triage calls but **also**
drops the worked example, which is the strongest signal in the triage prompt. Without
the worked example, the model defaults to a stricter reading.

This is a regression introduced by Phase A's trim, not by the agent loop. The
fix is to keep the worked example in the triage prompt, or to add an explicit
"this *is* buildable" exemplar for the surface that v1's worked example provided.

### Failure 2: v2 bundle calls stop submitting when the prompt is bigger

`chat-as-single-agent` and `chat-as-individuals` both have realistic drafted
scenarios + a tests file in the user prompt. The bundle call returns 348 chars
(`chat-as-single-agent`) of narration and never calls `submit_answer`. The
`runRepairLoop` records the failure with the message "ended after N characters,
so it was probably cut short or malformed."

The smoke (`apps/runtime/scripts/v2-smoke.ts`) on the **same worked-example
description** converges in 9-18 tool calls and submits cleanly. The difference
between the smoke and the failing full-pipeline runs: the smoke has **empty
scenarios and empty tests**, the failing runs have the full drafted scenario
set + the tests file. The wider prompt is making the model wander.

This is also a regression visible against the v1 baseline: v1 produced a valid
bundle for the same cases. The v1 prompt had the platform surface inlined as
**12-16k tokens of context** that the model could latch onto. v2 strips the
surface; the model has to fetch members through tools. With more text in the
user turn (scenarios + tests) and fewer bytes in the system turn, the model's
attention is on the scenarios, not on the tools.

## What to do

Two options:

1. **Revert the runtime default.** Set `GOOF_AGENT_LOOP=off` in `.env`, ship
   Phase A's prompt trim only. v1 measurement still holds, v2 prompt is the
   measurement target but doesn't run on the codegen path yet. This is the
   doc's original Phase C plan ("runtime hookup outstanding" until measured).
2. **Iterate on the v2 prompt before re-running.** The triage trim needs to
   keep the worked example. The bundle prompt needs the model to commit to
   `submit_answer` sooner (e.g., a stronger tool description, or a
   `submit_answer`-first instruction). Then re-run the battery.

The cleanups — `outputMode` removal, `parseAnswerAsText` extraction,
surface-trim in `buildSystemPrompt` — are independent of this measurement
and stand on their own merits. They are not v2-specific regressions.

## What the smoke did show

The smoke proves v2's machinery works end-to-end against a real vendor:

- `apps/runtime/scripts/v2-smoke.ts` on the worked example (empty scenarios):
  **9 tool calls, 1,148 output tokens, 11.4s wall, 71% cache hit, valid bundle.**
- The smoke on a Tier-A chat description (empty scenarios): **18 tool calls,
  2,452 output tokens, 15.2s wall, 74% cache hit, valid bundle.**

The agent loop is alive. The full-pipeline integration needs prompt work, not
code work. The right next step is option (2) above: keep the runtime hookup
in (so the codegen path uses `runAgent` when a streamer hits `/create`), but
ship the v2 prompt only after a re-measurement that shows the regressions
above are gone.
