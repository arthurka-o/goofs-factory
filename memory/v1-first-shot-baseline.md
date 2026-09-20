# v1 codegen first-shot baseline — 2026-09-20

**The v1 codegen pipeline (one-shot generateObject, inlined SDK surface in the system prompt,
plus Phase A's callShape trim) converges 1 of 6 times on the Tier A battery at `--attempts 1`.**

## The numbers

From `measurements/2026-09-20-pre-v2-benchmark/runs/v1-first-shot/`, the 6 cases that ran
(cases 7 and 8 did not because of the bash apostrophe bug fixed in `9650dfc`'s follow-up):

| case | status | wall | input | output | cached |
|---|---|---|---|---|---|
| spotlight-worked-example | failed | 152s | 101,407 | 46,474 | 5,676 |
| chat-as-single-agent | failed | 535s | 103,333 | 104,775 | 48,532 |
| chat-as-individuals | failed | 237s | 101,581 | 103,743 | 24,576 |
| message-rewriting | **done** | 205s | 93,325 | 93,280 | 40,704 |
| chat-driven-counter | failed | 171s | 125,972 | 28,213 | 46,720 |
| soundboard | failed | 356s | 105,712 | 93,441 | 1,664 |

**6/6 attempted, 1/6 done = 17% first-shot convergence.** Total spend: ~2.5M tokens, ~$2.50
against MiniMax-M3 pricing.

## What the failures look like

Three first-round test failures visible in the logs:

- `spotlight`: `logic.test.ts: Pressing the pick button again chooses a new random viewer.:
  a viewer was picked on the first reroll` — model implemented pick without dedup
- `chat-as-single-agent`: `logic.test.ts:44: Cannot find name 'expect'` — model forgot the
  test framework import
- `chat-driven-counter`: round-1 not converged (problem visible in run.log)

The rest didn't write enough to even produce a test failure — they hit the schema-validation
retry path (`LlmAnswerUnusableError`, "answering outside the requested schema") one or more
times before the round closed.

## Why v2 should beat this

The v2 codegen path (`docs/The Generation Prompt.md`) gives the model a tool to look up SDK
members on demand. Three failure modes above are exactly what tools fix:

1. The spotlight reroll bug — the model could call `get_type("Pool")` to read
   `pickRandom`'s contract and notice it does not promise uniqueness.
2. The missing `expect` import — `get_member("test.*")` would show the test framework's
   surface, including the imports.
3. The schema-shape retry — `Output.object` validation happens server-side at decode time,
   so on Anthropic / OpenAI vendors the SDK rejects malformed JSON before billing the
   second attempt.

The v2 doc's Phase E gate (Beta.md ≥ 70% within one revision) is **stricter** than this
17% first-shot baseline. That's intentional: the gate is on the *real* Phase 0 metric
("ships after one revision"), and `withOneRetry` already gives v1 one retry on the
LlmAnswerUnusableError path, so 70% within one revision translates to ~50% first-shot plus
the retry budget. v2 has to clear both bars.

## How to reproduce

```
LLM_PROVIDER=minimax \
BETA_TOKENS_PER_USER_PER_DAY=10000000 \
  ./measurements/2026-09-20-pre-v2-benchmark/run.sh \
    --tier A --attempts 1 --tag v1-first-shot --out runs/v1-first-shot
```

Same fixture, same vendor, same `--attempts 1`. The first-shot tier is the right comparison
mode for v2's prompt-trim claim (which is about the first round's input cost, not the repair
loop's retry budget).

## What this is not

- **Not** the v1 Beta.md Phase 0 score. Phase 0 is the 25-description battery with the
  rubric (ships as-is / ships after one revision / needs hand-holding / can't build) applied
  by a human. This is a cold-cache first-shot measurement, automated.
- **Not** v1's warm-cache performance. The `2026-09-18-minimax-vendor` measurement showed
  99% cache hit on warm runs; this baseline is cold (one Node process per case, no shared
  prefix cache between them), which is the realistic cost for a single generation.

Both of those caveats are why a Tier A run at 17% is not a verdict on whether v1 is "good
enough" for the closed beta — it is one data point on a specific question: how often does
the first round of a v1 codegen call converge without a repair budget.
