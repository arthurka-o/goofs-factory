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
| Capabilities | declares `["chat:read", "pool", "tts"]` | declares `[]` |
| View | one avatar | a grid |

Spotlight declares `chat:read` and **not** `chat:send`: it observes chat and never posts under
the streamer's account. That split exists because a goof that posts as the streamer and one that
only listens used to declare themselves identically — see [Decisions](../docs/Decisions.md).

The capabilities row is the sharpest, and it is now a **declaration rather than a description**:
each bundle carries a `capabilities.ts`, read off the bundle at compile time and stored on the
version. A goof touching nothing external is the strongest available evidence that the runtime
lifecycle isn't welded to the Twitch socket or the TTS queue — and bingo's empty array says so in
a form the platform reads, instead of leaving it to a comment and a test that watches how the
fixture happens to behave. It is also why bingo can run in CI on every commit forever — no
credentials, no LLM tokens, no TTS spend, no live viewers.

Reaching for something undeclared logs a warning, once per instance, into the panel's log
section. It does not withhold the capability and does not throw.

The board is editable from the panel: a `number` sets the size (3×3 to 8×8) and a textarea
holds the squares, one per line. It ships **empty**, deliberately — stock squares would be us
writing the streamer's board for them, and on a bingo board the squares are the entire joke.
What the platform owes them is not content but memory: squares are instance state, so whatever
they write survives a reload, a restart, and the gap between two streams. Worth knowing as evidence rather than as a feature — a new
streamer-facing capability that needed no platform change, because a goof inventing controls for
whatever it needs is what the published-control contract is for.

It did surface one genuine gap, though. The board is the truth and the textarea is a view of it,
so shuffling or resizing has to write the text back — which a goof could not do, because values
were something a goof could only read. `controls.set` is that missing half. The panel places the
editor beside the board rather than in the rail because the goof declares it as a `group`, which
is how a goof says "this operates me" about a control whose kind would otherwise read as config.

Neither is throwaway. Both are real entries in [the Goof Catalog](../docs/Goof%20Catalog.md), and
bingo is precisely the free-tier shape: server compute only, no metered spend.

Both now carry a `view.tsx` composed from `@goofs/overlay-primitives`. Neither writes a raw pixel
value, hex color, or keyframe — everything is a token reference, which is what lets a streamer's
theme restyle both of them without either bundle being touched.
