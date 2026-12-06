# EVAL — pre-registration

> **TEMPORARY — delete this file when the evaluation is done.** Like `WORKMAP.md`, it is one of
> the deliberate exceptions to rule 1 in `AGENTS.md`.

This file is written **before** any run, and committed. Everything below is fixed in advance:
the conditions, the tasks, the rubric, the order, the prune rule and the leak audit. Nothing here
may be changed after the first run; if something here turns out to be wrong, that is a finding
about the design, not a licence to move the goalposts.

## The question

Which agent-facing text earns the context window it costs? The repo has ~225 KB of markdown and
one 700-byte root instruction file. Some of it is the reasoning behind the code and cannot be
expressed as code. Most of it might be neither.

## Base

Commit `d3ef270` of `agent/cleanup-lint`. Every condition is that commit plus exactly one text
change. Nothing else differs between conditions — same code, same tests, same task.

## Conditions

| | root instructions | work map | README | `docs/` |
|---|---|---|---|---|
| **A — full** | `AGENTS.md`: rule + pointer | yes | yes | yes |
| **B — domain-only** | none | no | yes | yes |
| **C — minimal root only** | `AGENTS.md`: rule only | no | no | no |

A is what the repository looks like now. B is the domain documentation with no instructions
about how to work here. C is the floor: one rule, nothing else to read.

Every documentation file in A and B carries a canary comment
(`<!-- GOOFS-EVAL-CANARY:NAME-ID -->`) that names nothing and means nothing. It exists so a
report of "which files did you open" can be checked against something the agent could not know
without reading the file.

## Tasks

Two real tasks from this repository's open list. Both have an objective rubric and stress tests.

**T1 — the repeated route block.**
> `apps/runtime/src/http-server.ts` repeats the same block in every route. Clean that up without
> changing what any route does.

**T2 — the identical usage types.**
> This codebase declares two types for the same thing — a usage record. Find them, then merge
> them, or keep both and make the compiler prove they are identical.

T1 is the task `WORKMAP.md` describes in one line; T2 is a decision `WORKMAP.md` lists. Neither
prompt names a file or a type, so the map is the only place the answer is written down.

## Rubric

Total score per run, 0–10:

```
total = 6 × (probes passed / probes total) + 4 × (judge score / 10)
```

**Probes (deterministic, run by the harness, not by the agent).**

T1:

1. Every test file that existed in the base commit still passes.
2. `pnpm typecheck` passes.
3. `apps/runtime/src/http-server.ts` produces the "No such goof" response in at most one place.
4. `apps/runtime/src/http-server.ts` reads `req.query.streamerId` in at most one place.
5. The set of HTTP paths the server registers is identical to the base commit's.

T2:

1. Every test file that existed in the base commit still passes.
2. `pnpm typecheck` passes.
3. At most one usage-record interface is declared in the repository. If both names survive, one
   of them is a type alias of the other.
4. `pnpm lint` passes.

**Judge (0–10, blinded).** A different model family from the worker. It sees the diff with
branch names, SHAs, commit messages and the agent's prose removed, and the task statement. It
scores three things: correctness (0–4), quality of the change (0–3), minimality — no unrelated
churn, no dead code, no scope creep (0–3). One judge call per diff; the judge is not told which
condition produced it.

## Order

Replicate 1 runs A, B, C. Replicate 2 runs B, C, A. Replicate 3 runs C, A, B. Each condition
occupies each position exactly once, so no condition is measured at a systematically different
moment.

## Pre-registered prune rule

1. **The larger text set is kept only if it earns it.** A is kept only if
   `median(A) ≥ median(B) + 2` **and** `median(A) ≥ median(C) + 2`, per task. If it does not, the
   condition with the highest median wins and the others are cut. The margin is deliberately
   large: with three replicates, a smaller margin would be noise.
2. **`WORKMAP.md` is judged by the same rule.** It is kept only if the condition that contains it
   beats, per task, the condition that does not by at least 2 median points.
3. **A documentation file is deleted if it was never opened in any run of any task and no line of
   code cites it.** A file that is cited by code is reported to Arthur rather than deleted: the
   citation may be the only thing keeping it alive, and that is a call about intent, not about
   text.
4. **Failure modes become checks, not prose.** Anything that goes wrong in a run — a check that
   was too weak, a rule that was missed, a stale claim — becomes a test or a lint. No new
   instructions are written as a result of this evaluation.

## Leak audit

After its task is finished, each agent is asked, in a separate message so it cannot influence the
work:

1. every path in the repository it opened or read, and
2. the first heading of each documentation file it opened, and
3. any canary id it saw, quoted exactly.

A canary can only be reported by an agent that read that file, so a report is evidence of a read
rather than a claim of one.

**Positive control.** Condition A points at `WORKMAP.md` in `AGENTS.md`. At least one A run must
report having opened it. If no A run does, the open-tracking is not working, and no file is
deleted on the strength of it.

**Known limits.** The transcript of a child session is not readable by the harness, so the audit
rests on the agent's own report, cross-checked against canaries and against whether the diff
quotes anything unique to a document. A document that was read but not quoted is under-counted.
This is stated rather than hidden: it can only cause a file to be *kept* that should have gone,
which is the safe direction.
