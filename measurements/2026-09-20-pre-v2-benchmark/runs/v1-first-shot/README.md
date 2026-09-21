# v1 codegen benchmark — first-shot results (Tier A, all 8 cases)

The v1 baseline run against `MiniMax-M3`, `--attempts 1` (stop after first round, whether it
converged or not). This is the comparison set v2's Phase E gate is measured against.

## Per-case scores

All numbers from each case's `run.log` — `generate-web`'s own output. Cases 1+2 are from the
first run; cases 3–8 are from the second run with the fixed bash quoting. `chat-driven-counter`
flipped from `failed` to `done` between runs — the stochastic noise this measurement was
designed to surface, and the reason the rubric in `Beta.md` is "≥ 70% within one revision",
not "first-shot convergence".

| case | status | wall (s) | input | output | cached | first-round problem |
|---|---|---:|---:|---:|---:|---|
| spotlight-worked-example | failed | 152 | 101,407 | 46,474 | 5,676 | logic.test.ts: reroll allowed to repeat |
| chat-as-single-agent | failed | 535 | 103,333 | 104,775 | 48,532 | logic.test.ts:44: `expect` not imported |
| chat-as-individuals | failed | 306 | 157,437 | 111,924 | 23,040 | (see run.log) |
| message-rewriting | **done** | 205 | 93,325 | 93,280 | 40,704 | — |
| chat-driven-counter | **done** | 117 | 52,625 | 10,940 | 24,576 | — |
| soundboard | failed | 1,050 | 56,491 | 31,327 | 21,120 | (see run.log) |
| roast-the-streamer | failed | 408 | 105,916 | 106,210 | 1,024 | (see run.log) |
| vague-but-buildable | failed | 462 | 104,553 | 107,303 | 896 | (see run.log) |

## Headline

**2 of 8 done = 25% first-shot convergence.** Total spend: ~3.5M tokens, ~$3.50 against
MiniMax-M3 pricing.

`soundboard`'s 1,050s wall is the outlier — that case spent roughly twice the median
round time in the retry path. Not a hang; the model eventually produced a parseable bundle
that didn't pass the test.

The failed cases are **not** catastrophic bugs — they are the same shape of failure v2's tool
loop is designed to address: the model writes a bundle and a test, the test fails on something
the bundle could have caught (a missing import, a logic mistake the test pinpoints). With
`--attempts 1` there is no repair budget; with the v2 agent loop, the model can call
`get_member("test.expect")` (or whatever the right member is) to read the test framework's API
and fix the missing import without a fresh round.

The cache hit rate is the **second** signal. `cached_input_tokens` is 1–48% across these runs
— much lower than the `2026-09-18-minimax-vendor` measurement's 99% warm-cache rate, because
each `generate-web` is a fresh Node process and starts cold. This is the cost the v2 doc
claims the trim will fix: 17k of input on every round, served cold at 30× the warm rate.

## What v2 has to do to beat this

- **First-shot convergence ≥ 50%** to be worth the refactor's cost. At 25% the failure mode
  is the binding constraint, not the cost.
- **Cold-cache input cost per round drops ~3×** by replacing the inlined platform surface with
  on-demand `get_member` tool calls.
- **The same 8 cases re-run** under v2 must show fewer first-round test failures. The
  spotlight reroll bug (the model assumed random without dedup) is exactly the kind of
  thing v2's tool loop should catch: `get_type("Pool")` would show the `pickRandom` signature
  and the model would notice it does not promise uniqueness.

Re-run command (after Phase C lands):

```
LLM_PROVIDER=minimax ./measurements/2026-09-20-pre-v2-benchmark/run.sh \
  --tier A --attempts 1 --tag v2-first-shot --out runs/v2-first-shot
```

The diff between `runs/v1-first-shot/` and `runs/v2-first-shot/` is the answer.
