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
