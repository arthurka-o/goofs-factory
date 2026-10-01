# Measurements

**Raw output from runs against a real vendor, kept because they cost real money.**

Everything in `pnpm test` scripts the model's answer, so nothing there can say whether a prompt
change helped. These runs can, and each one is a few cents and several minutes that nobody should
have to spend twice. A conclusion drawn from them lives in the code or in
[docs/STATUS.md](../docs/STATUS.md); this is the evidence underneath it, unedited.

Read a directory for: what the vendor actually wrote, what it cost, and what it took to get it.

## What is here

| | |
|---|---|
| [`2026-08-25-tests-first/`](2026-08-25-tests-first) | The tests-before-code split: what a real generation does with it, where the prompt cache goes, and whether the tests call can think less. |
| [`2026-08-29-failing-tests/`](2026-08-29-failing-tests) | Trying to make a generated test fail on round one so a repair round is exercised. Two trapped descriptions, both converged round one — the finding is that they did. |
| [`2026-08-31-web-path-multi-feature/`](2026-08-31-web-path-multi-feature) | The same question one path over — a 7-feature description through the *web* path (triage → approve → build), once on `pro` and once on `flash`/`low`. Approved sentences do land as verbatim case names; `flash` took two rounds but failed round one on a type error, not a test. |
| [`2026-09-01-triage-premise-level/`](2026-09-01-triage-premise-level) | Does triage catch a buildable mechanic on top of something with no capability token to be *absent* — the stream's own video, then the internet? Battery + 8 cases, **11/16 → 19/19** over four prompt iterations. The fix is two prose boundaries (overlay/stream, no-outside-reach) written in the register streamers use, a "judge the premise" step, and an "adding is fine, changing is not" carve-out covering graphics and audio. `reasoning` stays `"none"`. v2 is kept for its lesson — tightening a boundary over-refuses a partial-yes until the carve-out goes in. |
| [`2026-09-18-minimax-vendor/`](2026-09-18-minimax-vendor) | MiniMax-M3 as a second vendor, and a 20-case battery corrected for Tier B (the airhorn case is buildable now; a subscriber-count case holds the aggregate-counter gap open). Both vendors over several runs: DeepSeek-pro 17–19/20, MiniMax-M3 19–20/20. Also the first `revise-web` against a real vendor — one round, one retry; the second run hit the 16k output cap on `reviseTests`, which is model-budget non-determinism, not a bug. |
| [`2026-09-20-pre-v2-benchmark/`](2026-09-20-pre-v2-benchmark) | The battery that gates shipping [v2 of the codegen prompt](../docs/The%20Generation%20Prompt.md) — Tier A (8 cases, the iteration battery) and Tier B (25 cases, the Beta.md Phase 0 gate). [`v1-first-shot/`](2026-09-20-pre-v2-benchmark/runs/v1-first-shot) is the v1 baseline; [`v2-first-shot/`](2026-09-20-pre-v2-benchmark/runs/v2-first-shot) is v2, **stopped at 5/8** because every captured case failed round 1 in the same shape. Read the v2 README before quoting its numbers: 0/8 vs v1's 2/8 is not the finding. |

## Conventions

- **One directory per question**, dated by when it was answered, named for the question.
- **Logs are verbatim.** Token counts, cache hits and wall times are the whole point; a tidied
  log is a log you cannot compare against the next one.
- **`.bundle/` directories are the goof a run produced**, exactly as written to disk. They are not
  goofs anyone installed — `goofs/` is where a real one lives — and nothing loads them. They are
  here to be read.
- **A run that failed is worth more than one that worked**, and stays.

## Reproducing

Every number here came from one of these, all of which spend real money against `.env`:

```
pnpm --filter @goofs/runtime generate-goof "<description>"      # the whole pipeline
pnpm --filter @goofs/runtime tests-probe                        # the tests call alone
pnpm --filter @goofs/runtime scenario-probe                     # drafting alone
pnpm --filter @goofs/runtime triage-probe                       # triage alone
```

Each takes `--print-prompt` and prints what it *would* send for free. `generate-goof` takes
`--reasoning` and `--tests-reasoning`; `tests-probe` takes `--reasoning`. Those dials exist so
the settings in the code can be re-measured rather than believed — a vendor changes a model
under a name it does not change.

**Re-measure before trusting anything here.** These are single runs against one vendor on one
day. They are evidence, not a benchmark.
