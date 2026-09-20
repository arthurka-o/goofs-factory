# No history in code comments

Hard rule from Arthur on 2026-09-20, after I dumped a four-paragraph edit
provenance into `packages/codegen/src/tests.ts` and a matching paragraph
into `docs/STATUS.md`. He does not want changelog prose next to current code.

**Do not** add to a code comment:

- who changed a constant / line and when ("bumped from X to Y on DATE")
- which run or measurement motivated the change
- "previously this was N, now it's M"
- links out to a measurement README from a comment
- any narration of what *was* true

**Do**:

- describe only what the code is now and why *this code* needs to exist
- put the history in `measurements/`, git log, or a doc — not in the file
- keep comments proportional to the line they explain; one short sentence
  beats a paragraph every time

This applies to `docs/` too: STATUS prose can record a decision, but it
should not become a "recently I changed X because Y" letter next to
existing content. Same answer, shorter form.
