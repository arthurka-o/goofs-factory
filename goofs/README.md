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
| Controls | fixed, unparameterized | a 25-cell grid, re-declared as the board changes |
| Capabilities | chat, pool, TTS | **none at all** |
| View | one avatar | a grid |

The last row is the sharpest: a goof touching nothing external is the strongest available
evidence that the runtime lifecycle isn't welded to the Twitch socket or the TTS queue. It is
also why bingo can run in CI on every commit forever — no credentials, no LLM tokens, no
ElevenLabs characters, no live viewers.

Neither is throwaway. Both are real entries in [the Goof Catalog](../docs/Goof%20Catalog.md), and
bingo is precisely the free-tier shape: server compute only, no metered spend.

Both now carry a `view.tsx` composed from `@goofs/overlay-primitives`. Neither writes a raw pixel
value, hex color, or keyframe — everything is a token reference, which is what lets a streamer's
theme restyle both of them without either bundle being touched.
