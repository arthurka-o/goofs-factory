# v1 codegen benchmark — 2026-09-20

The battery that gates shipping [v2 of the codegen prompt](../../docs/The%20Generation%20Prompt.md).

## What this is

Two tiers, both run on the same vendor with the same prompt:

- **Tier A** — 8 cases, ~$0.50 cold, ~3 min. The iteration battery. Run after every
  prompt edit. Defensible enough to catch a regression, not enough to defend the
  Beta.md 70% rule.
- **Tier B** — 25 cases (the full Beta.md Phase 0 set), ~$2 cold, ~10 min. The
  gate. Run once on v1, once on v2, diff the score sheets.

The mechanical score the runner prints: status, round count, input/output/cache
tokens. The human score: Beta.md Phase 0 rubric — *ships as-is / ships after one
revision / needs hand-holding / can't build*. Apply the rubric to each
`<out>/<slug>/` directory after the run.

## What's here

| file | what |
|---|---|
| `cases.ts` | the fixture. Tier A and Tier B, both source-of-truth. |
| `run.sh` | the runner. One `generate-web` call per case, real money. |
| `runs/<tag>/` | created by `run.sh`. Each case gets a directory with `run.log` (the full `generate-web` output), the round artifacts from `generate-web`'s `--out`, and a `run.json` with the full job state. |

## Running

```bash
# Tier A against the current vendor, write to the default runs/<date>/ dir.
LLM_PROVIDER=minimax ./measurements/2026-09-20-pre-v2-benchmark/run.sh --tier A

# One specific case.
LLM_PROVIDER=minimax ./measurements/2026-09-20-pre-v2-benchmark/run.sh --tier B --case chat-driven-counter

# All 25, writing to a named directory so v2 can run to a sibling dir.
LLM_PROVIDER=minimax ./measurements/2026-09-20-pre-v2-benchmark/run.sh --tier B --tag v1-2026-09-20

# Same battery, but stop after the first model round — what converges wins,
# what does not gets marked failed. This is the v1-vs-v2 comparison mode: the
# v2 doc claims the 3.6x win on the *first* round's input cost, and the repair
# loop's tokens would swamp that signal.
LLM_PROVIDER=minimax ./measurements/2026-09-20-pre-v2-benchmark/run.sh --tier A --attempts 1 --tag v1-first-shot
```

The runner refuses to start if `LLM_PROVIDER` is unset — running against the fixture
proves nothing about the codegen path. Verify with `llm-probe` first if the env is
cold.

## Scoring

Mechanical score from `runs/<date>/summary.json`:

| metric | what it tells you |
|---|---|
| `status` | `done` / `failed-stuck` / `failed-compile` / `failed-error` / `cancelled` |
| `rounds` | 1 = first-try success; >1 = the repair loop fired; `failed-stuck` after 3 = gave up |
| `usage.input` | cold-cache input cost dominates; warm runs amortize |
| `usage.cached` | higher is better; means prefix cache hit on the system prompt |

Human score, per the Beta.md rubric:

| verdict | meaning |
|---|---|
| ships as-is | bundle compiles, tests pass, would install on stream |
| ships after one revision | bundle compiles, tests don't pass, the failure is mechanical — a repair round would close it |
| needs hand-holding | bundle compiles but the mechanic is wrong; a re-prompt is needed |
| can't build | triage refused, or the bundle does not compile and the failure is not mechanical |

Apply the rubric to `runs/<date>/<slug>/` after the run. The mechanical score is a
useful filter but is not the rubric — a `done` on round 1 can still be "needs
hand-holding" if the mechanic is wrong.

## What v2 needs to beat

The Beta.md decision rule for the closed beta is **≥70% usable within one
revision** against Tier B. v2 needs to clear the same bar with the same vendor;
the docs/The Generation Prompt.md Phase E gate forbids shipping v2 without a
head-to-head.

Diff procedure:

1. Run Tier B against `pre-v2-agent-loop` (this is the v1 baseline; tag was made
   2026-09-20).
2. Land v2 on a feature branch.
3. Run Tier B against the branch.
4. Compare `summary.json` row-by-row. Pass: v2 ≥ v1 on every Tier B case where v1
   scored `ships as-is` or `ships after one revision`. Fail: any case v1 ships and
   v2 does not. Tie: re-run the case twice on each side before declaring a
   regression — these are stochastic measurements.

Re-run before trusting anything here. Same caveat as the rest of `measurements/`.
