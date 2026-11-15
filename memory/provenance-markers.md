Every comment, doc and memory file in this repo is written by an LLM that Arthur does not always
read. It all comes out in the same voice — the voice of a settled fact Arthur approved. He cannot
tell a measured result from a guess from something he actually said. Markers fix that.

## The five classes

| marker | means | review cost |
|---|---|---|
| *(none)* | just what the code does | free — read the line |
| `measured:` | evidence exists | cheap |
| `observed:` | Arthur hit it himself | cheap |
| `inferred:` | **my reasoning. Not approved.** | Arthur decides |
| `decided:` | Arthur asked for it or signed it off | trusted |

## Markers only ever add trust

**Absence is the lowest class.** An unmarked claim is an agent assertion, not a verified fact.

This is the whole design, and it is deliberate: the current failure is over-trust, so the default
has to be under-trust. An agent that forgets to mark produces something Arthur correctly
distrusts — safe. The reverse default would let laziness *upgrade* a claim, which is the bug.

So: do not mark `measured:`/`observed:`/`decided:` casually. To use them you must point at the
evidence, and `pnpm provenance` fails on the ones whose pointer does not resolve.

## What each marker obliges you to

- `measured:` — name the evidence. A path under `measurements/`, or a test name. **The path must
  exist.** A measurement you did not keep is an inference wearing a measurement's clothes.
- `observed:` — name when, and that it was Arthur. First-hand only.
- `inferred:` — no obligation. Say what you concluded and from what. This is the cheap one.
- `decided:` — Arthur said it. Quote or paraphrase him; do not upgrade a guess you think he
  would agree with. **Inferred-and-probably-right is still `inferred:`.**

## Unmarked prose may only describe the code

A comment states what the code *is*. Anything about the world, a preference, or a rationale needs
a marker. If a sentence cannot be checked against the lines next to it, it needs one.

This is also the volume rule, from [terse-responses](terse-responses.md) applied to source: the
review surface has to shrink, not just get annotated. `packages/goof-sdk/src/context.ts` is ~59%
comments; the fix is fewer, shorter, mechanical ones — not more prose with labels.

## memory/ is instructions, which makes it worse

`AGENTS.md` loads every file in `memory/` into every session, and restates each as a flat
assertion. An inference there is not a comment — it is standing instruction to every future run,
and the next agent will treat it as a ruling and build on it. That is how a guess compounds.

So in `memory/`:

- **An unmarked imperative is read as `inferred:`.** "Don't reopen this", "never do X", "this is
  the reason not to" — treat as a suggestion unless marked `decided:`. Several are, and they mean
  it; several are not, and they don't.
- `AGENTS.md`'s one-liners inherit the class of what they summarize. If the memory file's claim
  is `inferred:`, so is the line in `AGENTS.md`.

## Not history

This adds a class, not a changelog. `memory/no-history-in-code-comments.md` still holds: no who
changed what and when, no "used to be N", no links out to a run. A marker says *how this claim
got its authority*, never *what changed*.

## Where the marker text goes away

`packages/codegen/src/surface.ts` pastes `@goofs/goof-sdk` declarations into the generation
prompt. Markers there would cost tokens and leak "Arthur approved this" into generated bundles,
so they are stripped before the prompt is assembled — see `stripMarkers`. The vocabulary is
therefore free to live in the SDK's own doc comments, which is the only place it would have been
worth writing anyway.

**How to apply:** `pnpm provenance` prints every `inferred:` claim in the tree, grouped by file.
That queue is the review surface — not the comments.