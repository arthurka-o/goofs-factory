# The web path, a multi-feature description, and one more try at a failing test — 2026-08-31

Two runs of one description through the **web path** (`GenerationJobs`, headless via the new
`generate-web` script — triage → draft → approve → build), where every prior failing-test
attempt used `generate-goof` and wrote tests from the bare description.

The description, a 7-behaviour raid boss, verbatim:

> Viewers type !join to jump into a boss fight against a shared monster that starts at 150 HP.
> While someone is in the fight, every message they send in chat deals 1 damage to the boss. The
> overlay shows the boss's current HP as a bar and a list of everyone who has joined, with each
> fighter's total damage next to their name. When the boss hits 0 HP the overlay freezes on a
> 'DEFEATED by <name>' banner naming whoever dealt the final hit, and chat messages stop counting
> until I press a 'Summon new boss' button on my control panel, which puts the boss back to full
> HP and empties the fighter list. If a viewer types !join when they are already in the fight
> nothing changes, they don't get added twice. If a viewer types !leave they drop off the
> fighter list and their messages stop dealing damage, but the damage they already dealt still
> counts toward the boss.

Chosen against [the 2026-08-29 note](../2026-08-29-failing-tests): a repair round needs a
**multi-feature** description with a **state-visible** edge case. This has several — `!leave`
keeps dealt damage, counting freezes after defeat, idempotent join, killing-blow attribution.

## The two runs

| | model (rounds) | tests call | rounds | round 1 | wall | outcome |
|---|---|---|---|---|---|---|
| [run 1](web-run-1.log) | `deepseek-v4-pro`, `high` | flash-draft; pro `high` | **1** | valid | 389s | converged, stored |
| [run 2](web-run-2.log) | `deepseek-v4-flash`, `low` | flash `high` | **2** | 1 problem (typecheck) | 289s | converged round 2, stored |

Run 1: 4 calls, 41.4k in / 27.6k out, 9.9k cached. Run 2: 5 calls, 81.3k in / 38.8k out, 26.2k
cached. Triage and the second scenario pass in run 2 ran on flash too — `--model` sets
`LLM_MODEL`, which is one model per run; the description is an unambiguous `build` either way.

## Run 1 — all 7 sentences, one round, correct

Triage waved it through. Flash drafted 7 scenarios; approved untouched, so the second pass cost
nothing. All 7 arrived in [`logic.test.ts`](web-run-1.bundle/logic.test.ts) as verbatim `name:`
fields — the web-path property that had never been exercised since `tests` left `bundleSchema`.

[The bundle](web-run-1.bundle/logic.ts) got the subtle behaviour right: `!leave` filters the
fighter out and never touches `bossHp`; the handler returns early while `defeatedBy !== null`;
`summonBoss` publishes a partial patch so `bossMaxHp` survives. Round 1 passed its own tests.

## Run 2 — the repair loop ran, on a type error, not a test

Flash at `low` drafted more coarsely — join-idempotency and `!leave` merged into one sentence
(#6) — but still 7 verbatim case names.

[Round 1](web-run-2-round-1.bundle/logic.ts) line 46:

```ts
if (state.defeatedBy === null && state.bossHp > 0) {
  // ...
  let defeatedBy = state.defeatedBy;   // inferred `null` — narrowed by the guard above
  if (newHp === 0) defeatedBy = msg.displayName;   // string → null : does not typecheck
```

`logic.ts:46: Type 'string' is not assignable to type 'null'`.
[Round 2](web-run-2-round-2.bundle/logic.ts) fixed it with `let defeatedBy: string | null = …`
and changed nothing else. Behaviourally correct.

Static checks gate the test run (`pnpm test` has a case named exactly that), so round 1 never
reached its tests. The repair round saw `tsc`, not a red assertion.

## What this says

- **The web path works headless end to end, and approved sentences do come back as verbatim
  case names.** First confirmation since the split.
- **7/7 tests-first generations, and a repair round has still never been handed a failing
  test.** Prior five converged round one; these add a sixth and a round-2-off-a-*type*-error.
  The pattern: a strong model conforms to the tests-fixed interface and passes round one; a
  weaker one fails, but the tightly-pinned interface makes a **type error surface before a
  behavioural one**. Tests-first is built to remove interface ambiguity, which pushes failures
  upstream of behaviour.
- Chasing a real red-test repair round against `pro`/`flash` is looking like the wrong spend.
  `packages/codegen/test/pipeline.test.ts` covers "a round may not weaken a test" with scripted
  providers; that stays the coverage.

## The bundles

`web-run-1.bundle/` is `apps/runtime/generated/web/shared-boss-fight/round-1`.
`web-run-2-round-{1,2}.bundle/` are `apps/runtime/generated/web/boss-fight/round-{1,2}`.
Both runs also stored a real definition + instance in `data/goofs.db` — the web path installs
what it builds. Nothing loads the copies here.

## Reproducing

```
pnpm --filter @goofs/runtime llm-probe
pnpm --filter @goofs/runtime generate-web "<description>"
pnpm --filter @goofs/runtime generate-web --model <id> --reasoning low "<description>"
```
