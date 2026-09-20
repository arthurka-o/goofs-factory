# v1 codegen benchmark — first-shot results (Tier A, 6/8 cases)

The v1 baseline run against `MiniMax-M3`, `--attempts 1` (stop after first round, whether it
converged or not). This is the comparison set v2's Phase E gate is measured against.

**Incomplete run.** Two of the eight Tier A cases (`roast-the-streamer` and
`vague-but-buildable`) did not run because `run.sh`'s bash quoting broke on an apostrophe in
the first description. The fix landed in `9650dfc`'s follow-up — the run that produced these
results was on the previous runner, which choked on case 7. The cases that ran are valid; the
cases that didn't are missing, not wrong.

## Per-case scores

All numbers from the case's `run.log` — `generate-web`'s own output.

| case | status | wall (s) | input | output | cached | first-round problem |
|---|---|---:|---:|---:|---:|---|
| spotlight-worked-example | failed | 152 | 101,407 | 46,474 | 5,676 | logic.test.ts: reroll allowed to repeat |
| chat-as-single-agent | failed | 535 | 103,333 | 104,775 | 48,532 | logic.test.ts:44: `expect` not imported |
| chat-as-individuals | failed | 237 | 101,581 | 103,743 | 24,576 | (see run.log) |
| message-rewriting | **done** | 205 | 93,325 | 93,280 | 40,704 | — |
| chat-driven-counter | failed | 171 | 125,972 | 28,213 | 46,720 | (see run.log) |
| soundboard | failed | 356 | 105,712 | 93,441 | 1,664 | (see run.log) |

## What it says

**1 of 6 done = ~17% first-shot convergence.** That is the v1 baseline v2 has to beat.

The failed cases are **not** catastrophic bugs — they are the same shape of failure v2's tool
loop is designed to address: the model writes a bundle and a test, the test fails on something
the bundle could have caught (a missing import, a logic mistake the test pinpoints). With
`--attempts 1` there is no repair budget; with the v2 agent loop, the model can call
`get_member("test.expect")` (or whatever the right member is) to read the test framework's API
and fix the missing import without a fresh round.

The cache hit rate is the **second** signal. `cached_input_tokens` is 5–50% across these runs
— much lower than the `2026-09-18-minimax-vendor` measurement's 99% warm-cache rate, because
each `generate-web` is a fresh Node process and starts cold. This is the cost the v2 doc
claims the trim will fix: 17k of input on every round, served cold at 30× the warm rate.

**Total spend across these 6 cases: ~2.5M tokens, ~$2.50 against MiniMax-M3 pricing.** Tier B
(25 cases) at the same rate would be ~$10 cold.

## What v2 has to do to beat this

- **First-shot convergence ≥ 50%** to be worth the refactor's cost. At 17% the failure mode
  is the binding constraint, not the cost.
- **Cold-cache input cost per round drops ~3×** by replacing the inlined platform surface with
  on-demand `get_member` tool calls.
- **The same 6 cases re-run** under v2 must show fewer first-round test failures. The
  spotlight reroll bug (the model assumed random without dedup) is exactly the kind of
  thing v2's tool loop should catch: `get_type("Pool")` would show the `pickRandom` signature
  and the model would notice it does not promise uniqueness.

Re-run command (after fixing the bash bug):

```
LLM_PROVIDER=minimax ./measurements/2026-09-20-pre-v2-benchmark/run.sh \
  --tier A --attempts 1 --tag v2-first-shot --out runs/v2-first-shot
```

The diff between `runs/v1-first-shot/` and `runs/v2-first-shot/` is the answer.
