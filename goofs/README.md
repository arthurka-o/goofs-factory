# The two contract goofs

Hand-written bundles, in exactly the shape the LLM will be asked to produce in M6. They are
seeded into the database as goof definitions at boot and are the fixtures the contract harness
(`apps/runtime/test/contract.test.ts`) runs against.

**Why two, and why these two.** With one goof, "correctly generic" and "hardcoded to this goof"
are observationally identical — every test passes either way. That is exactly how the first build
shipped an `OverlayState` containing `selectedViewer` while every milestone passed. A second goof
is the only thing that makes the difference visible.

They differ on all four goof-owned parts:

| | `spotlight` | `bingo` |
|---|---|---|
| State | flat scalars | collections (`cells[]`, `marked[]`) |
| Controls | fixed, unparameterized | a 25-cell grid plus a square editor, re-declared as the board changes |
| Capabilities | declares `["chat", "pool", "tts"]` | declares `[]` |
| View | one avatar | a grid |

The capabilities row is the sharpest, and it is now a **declaration rather than a description**:
each bundle carries a `capabilities.ts`, read off the bundle at compile time and stored on the
version. A goof touching nothing external is the strongest available evidence that the runtime
lifecycle isn't welded to the Twitch socket or the TTS queue — and bingo's empty array says so in
a form the platform reads, instead of leaving it to a comment and a test that watches how the
fixture happens to behave. It is also why bingo can run in CI on every commit forever — no
credentials, no LLM tokens, no TTS spend, no live viewers.

Reaching for something undeclared logs a warning, once per instance, into the panel's log
section. It does not withhold the capability and does not throw.

The board's squares are editable from the panel: a `select` picks a square and a `text` field
renames it, and the picker's options, the grid's labels and the field's placeholder are all
rebuilt by the same `declare` call. Worth knowing as evidence rather than as a feature — it is a
new streamer-facing capability that needed no platform change at all, because a goof inventing
controls for whatever it needs is what the published-control contract is for. Editing by picker
rather than by clicking a square is not a preference: a grid press already means "mark", and the
only thing that could show a selected cell is its presentational `state`, which the panel styles
for `"marked"` and nothing else.

Neither is throwaway. Both are real entries in [the Goof Catalog](../docs/Goof%20Catalog.md), and
bingo is precisely the free-tier shape: server compute only, no metered spend.

Both now carry a `view.tsx` composed from `@goofs/overlay-primitives`. Neither writes a raw pixel
value, hex color, or keyframe — everything is a token reference, which is what lets a streamer's
theme restyle both of them without either bundle being touched.
