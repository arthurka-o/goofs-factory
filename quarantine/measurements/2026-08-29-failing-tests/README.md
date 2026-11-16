# A repair round handed a failing test — 2026-08-29

One question, against `deepseek-v4-pro` via `generate-goof`: **when a generated `logic.test.ts`
fails on round one, does the repair round fix the code and converge — rather than weaken the
test it is structurally barred from editing?**

It could not be answered, because **neither attempt to make a round-one test fail succeeded.**
Both descriptions were written with a behavioural trap the first bundle was expected to miss;
both converged on round one with the tests passing, no repair round. That is the finding.

## The two runs

| | description | tests call | round 1 | rounds | wall | outcome |
|---|---|---|---|---|---|---|
| [run 1](cli-run-1.log) | vote tally, switching *moves* a vote, reset to zero | 63 lines, 16.8k / 3.8k | valid | **1** | 244s | converged, compiled |
| [run 2](cli-run-2.log) | same, plus "highlight whichever option is ahead — tied, neither" | 73 lines, 16.8k / 5.1k | valid | **1** | 213s | converged, compiled |

`--attempts 3` both times; defaults otherwise (`--reasoning high`, `--tests-reasoning high`).
Cost ~$0.10 each (run 2's input was 94% cached off run 1 minutes earlier).

## Run 1 — the trap was tested, and round 1 passed it

The description's trap was "switch your vote": a viewer typing `!a` then `!b` should end at
`a:0 b:1`, not `a:1 b:1`. The naive first pass is `if (!a) counts.a++`.

The [tests call](cli-run-1.bundle/logic.test.ts) wrote a case for it verbatim —
*"typing !b moves that viewer's vote from A to B"* — plus the repeat-vote no-op and the
empty-state case. [Round 1](cli-run-1.bundle/logic.ts) then kept a `voters: Record<userId, "a"|"b">`
map in state, decremented the old option on a switch, and **cleared that map on reset too** (the
subtle bug — reset clears counts but not the memory — that the trap was hoping for). It got
everything right.

## Run 2 — the trap sat in the view, where a test cannot reach it

Trap: "highlight whichever is ahead, tied = neither." `a > b ? "a" : "b"` botches the tie; the
0–0 start is a tie too.

But [the tests call](cli-run-2.bundle/logic.test.ts) did not put a leader/ahead field in state.
Its tie case asserts only `counts.a === counts.b` — that the counts are equal, not that anything
is un-highlighted. [The view](cli-run-2.bundle/view.tsx) computes `leader` locally
(`a === b ? null : a > b ? "a" : "b"`) and it is **correct** — but `logic.test.ts` runs against
`logic.ts` + `state.ts` via `runGoofTests`, which sees `state`, `spoken`, `pool`, `controls`,
`logs` and not the rendered overlay. So round 1 had nothing to fail.

## What this says

- **Tests-first is very effective at round-one convergence.** The tests fix the interface —
  field names, control ids, the exact assertions — and a strong model conforms. Every real
  generation through tests-first has now converged on round one (hype-counter, bingo ×2, and
  these two). The repair-round rule remains covered only by the two scripted tests in
  `packages/codegen/test/pipeline.test.ts`.
- **Derived-display behaviour is outside what tests-first can catch, by construction.** "Show
  the winner", "show percentages", "fade the card when idle" — the tests call correctly declines
  to invent a state field for a pure function of already-tested state, and once it is in the
  view, `runGoofTests` cannot assert it. A sharper trap has to be a *state-visible* behaviour,
  and it has to be one a good model gets wrong even with a test naming it — which run 1 shows is
  a high bar.
- To actually exercise a repair round, the next attempt should be a **multi-feature** goof (the
  one description on record that failed round one — Burning Chatter — had six sentences and
  failed on an empty-list case), or a scripted-but-real path.

## Reproducing

```
pnpm --filter @goofs/runtime llm-probe          # confirm the vendor is live first
pnpm --filter @goofs/runtime generate-goof "<description>" --attempts 3
```

Bundles under `cli-run-*.bundle/` are exactly what was written to
`apps/runtime/generated/<slug>/`. Nothing loads them.
