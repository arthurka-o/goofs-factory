# Pre-M6 contract dry-run

The [Implementation Plan](Implementation%20Plan.md)'s first risk is that *the contract is still
too narrow, discovered on goof #3* — the two-goof rule catches most of it, but the catalog has
goofs whose needs aren't in `GoofContext`, and finding that out after codegen is tuned is
expensive. The mitigation it names is this exercise: dry-run the contract against three more
catalog entries before M6 and see what's missing.

This is that dry-run and its conclusions. Done on 2026-08-20, against the contract as built, not
as described — `packages/goof-sdk/src/context.ts` rather than the plan's prose copy of it.

## Method

Not on paper. Three bundles were written for real — `state.ts`, `controls.ts`,
`capabilities.ts`, `logic.ts` — against the actual SDK types, and typechecked with the same
`tsc --noEmit` M6's validation step will run. Where the contract could express the goof, the code
is ordinary. Where it could not, the code carries a `GAP(...)` comment saying what was
unavailable and what had to be written instead.

They all typechecked, which is the first result and a slightly misleading one: **the type-level
contract accommodates all three.** Every gap below is semantic. That is worth knowing before M6,
because it means `tsc` passing over a generated bundle proves less than it looks like it proves,
and the curtain goof below typechecks while being entirely dead code.

The bundles were deleted afterwards. They are not contract goofs — they don't run, nothing seeds
them, and leaving three half-goofs in `goofs/` would undermine the thing that directory says
about itself. The findings are the artifact.

## The three, and why these three

Named by the risk itself: chess board state, D&D personas with per-character voices, and the
viewer-count-driven curtain. They were chosen to be *unlike* spotlight and bingo, and they are:

| | What it stresses that neither contract goof does |
|---|---|
| **Only 8,000 people can watch this stream** (§4) | Input that is neither chat nor a control press — the stream's own state. Polling. A goof with no chat at all that is nonetheless entirely external. |
| **3 deranged Ai play D&D** (§2) | Multi-actor speech in sequence, structured LLM output driving durable stats, and a loop that runs unattended. |
| **Chess, but every piece is controlled by a viewer** (§3) | Stable viewer↔entity identity across restarts, structured chat commands, and a 64-cell board whose labels change per assignment. |

## What held up

Worth stating first, because it is most of the surface and it is the part that was expected to
break.

- **Voice aliases carry multi-actor casting with no change at all.** Three personas on three
  voices is `speak(line, { as: id, voice: id })` three times; the streamer binds three aliases,
  and since M4 each binding carries its own vendor, so a cast can mix providers per role. This
  was the single loudest demand in the catalog (§2 is built on it) and the contract already
  meets it.
- **Re-declared control families scale to both new shapes.** D&D generates three controls per
  cast member (`persona:noodle:prompt`, `:portrait`, `:hp`) and takes delivery of all of them
  with one `onPrefix`; chess re-declares a 64-cell grid every time an assignment changes, and
  grid dispatch needs no declared descriptor per cell. Neither needed anything bingo hadn't
  already forced.
- **Durable opaque collection state covers per-viewer entity state.** Chess's
  `assignments[]` and D&D's `history[]` are ordinary published arrays, and the shallow
  top-level merge is right for both.
- **The overlay vocabulary was already ahead of two of them.** `StatBar` exists for D&D's health
  bars and `Veil` for the curtain. Neither was added with these goofs in mind, which is mild
  evidence the component set generalizes better than the plan's ossification risk feared.
- **Stable viewer identity is less missing than the catalog claims.** The catalog lists it under
  "missing entirely from the current model"; in practice `Viewer.userId` is stable and goof state
  is durable, so the mapping persists across restarts with no platform change. What is genuinely
  absent is *reconciliation* — a viewer who leaves the pool leaves a dangling assignment, and
  every goof of this shape would re-implement the cleanup. That is a smaller problem than a
  missing primitive, and it is not M6-blocking.

## What broke

Four things, in the order they should be dealt with.

### 1. Speech has no completion signal, and four catalog goofs need one

**Fixed.** `tts.speak(text, { await: true })` now resolves on playback end. What follows is the
finding as it stood; see [Build Notes](Build%20Notes.md) for how it landed.

The sharpest finding, and the one that is not in the catalog's own gap list.

`tts.speak()` resolves when a line is **dispatched to a channel**, not when it finishes playing —
deliberately, and for a good reason: awaiting playback would block the goof's handler for the
length of the line and serialise every request, so the newest-first drop policy could never
engage. The channel is then held for an estimate, `text.length / 14 chars-per-second`, and
`platform-primitives/src/tts.ts` said plainly why it was an estimate: *the overlay does not report
playback-ended back to the runtime.*

So a goof that wants line B to start when line A ends cannot ask. In the D&D bundle the only
thing available was to guess:

```ts
await goof.tts.speak(line, { as: speaker.id, voice: speaker.id });
await new Promise((resolve) => setTimeout(resolve, line.length * 60));
```

The catalog names *cast + script player* — "named roles bound to voices, and a sequential walker
over `{speaker, line}` pairs" — as a confirmed primitive recurring across Garfield, D&D, Endless
Debate and Jokebot. **On this contract none of the four can sequence.** Every generated goof of
that shape will contain a hand-tuned sleep, they will all drift out of sync with the audio, and
the failure is invisible in review and obvious on stream.

This is the one finding that is genuinely M6-blocking, because the fix changes the shape of
`tts` on the context and M6 is where generated bundles start being written against that shape.
It also needs a path that does not exist: the overlay already hears the `ended` event on its own
audio element and tells nobody, so the runtime needs an overlay→runtime message before any of
the API options below can be honest rather than a better estimate.

Options, cheapest first:

- `speak(text, opts)` gains `opts.await` — resolves on playback end when set. One flag, back
  compatible, and the drop policy is untouched for everyone who doesn't set it.
- A separate `tts.speakAndWait()`. Same thing, more surface, easier for a model to pick right.
- A `script` primitive that takes `{speaker, line}[]` and walks it. Matches what the catalog
  actually observed, hides sequencing entirely, and is the option that leaves generated code
  with the least to get wrong — which is the stated reason the context is high-level in the
  first place.

Recommended: the flag now, the `script` primitive when a second goof of that shape is built.
That is what was done — `opts.await`, resolving on the overlay's report with the length
estimate plus a grace period as the backstop.

### 2. There is no `stats`, and the curtain goof cannot be written at all

**Half fixed:** the capability name is reserved so a goof of this shape can declare itself
honestly; the namespace is not built, for the reason given at the end of this section.

Not "awkward" — the goof's entire input is a number nothing on the context can produce. Grepping
`stats`, `viewerCount` and `poll(` across `goof-sdk`, `platform-primitives` and `apps/runtime`
returns nothing. The bundle typechecks because the polling body has nothing to read and evaluates
a hardcoded zero.

Its `capabilities.ts` is where this bites hardest. The honest declaration is `["stats"]`, which is
not a `GoofCapability`, so the only expressible declaration is `[]` — the empty array that bingo
uses to say *I touch nothing external*, on a goof that is nothing but external reach. A
declaration that can state the opposite of the truth is worse than no declaration, and
`capabilities.ts` was made required specifically so "declared nothing" and "said nothing" could
never be confused.

The catalog also already knows the shape this primitive wants, and it is not a raw number:
*direction is the whole goof* — the same primitive with the comparison flipped is two different
bits — and real counts are noisy and lag, so hysteresis is not optional polish. The dry-run
bundle bears that out; the hysteresis and direction logic is the bulk of it and would be
identical in every goof of the shape.

What not to do is build it now. M5 declined to fake stats for exactly the right reason — *neither
has a real provider either, so the fake would have been the only implementation of an interface
designed against nothing, which is precisely how the first build shipped `selectedViewer`* — and
nothing since has changed that. Twitch credentials now exist and chat is verified live, but that
buys nothing here: a viewer-count provider is a different endpoint from chat, and `stats` still
has nothing real behind it.

What is cheap and worth doing now is reserving the **name** in the `GoofCapability` union, because
that value is stored on every definition version and a union that has to grow later means every
stored bundle predates it. The context namespace itself follows the provider, with *Only N
people* as the goof that forces its shape honestly.

There is a mitigating fact worth putting on the record, because it lowers the stakes of this whole
document: **`SDK_VERSION` already exists to make context changes survivable.** It is stored on
every version row so an instance running months-old generated code is flagged as needing
regeneration on load. Changing `GoofContext` after M6 is therefore the designed path, not a
migration crisis. "Freeze the contract before M6" is the wrong framing; "know what is coming so
the shape you freeze isn't actively wrong" is the right one.

### 3. `llm.complete` returns a string, and the goofs that need it need objects

**Fixed.** `llm.generateObject(prompt, shape)` takes the shape as a plain data literal and
returns it typed. The finding as it stood:

The D&D turn loop's whole shape, per the catalog, is *updates stats from the structured result*.
The contract offers `complete(prompt): Promise<string>`, so the bundle prompts for JSON, parses it
in a `try`, validates each field by hand, and falls back to treating the raw text as the line:

```ts
const raw = await goof.llm.complete(`… Reply as JSON: {"line": string, "hpDelta": number}`, …);
let line = raw, hpDelta = 0;
try { const parsed = JSON.parse(raw) as { line?: unknown; hpDelta?: unknown }; … } catch { … }
```

That is thirteen lines of the most re-derivable, most silently-wrong code in the bundle, and every
persona goof will contain its own copy. Meanwhile `packages/llm` already has `generateObject` on
the provider interface, with real and fixture implementations, used by M5's rehearsal chatter. The
capability exists; the contract just doesn't hand it to goofs.

One design question stands between here and exposing it: `GenerateObjectOptions<T>` takes a Zod
schema, and putting `z.object({...})` in the contract means every generated bundle imports zod and
the model has to write schema code correctly. A plain descriptor the platform converts is likely
the better shape for generated code — more writable by a model, and it keeps a third-party
vocabulary out of the goof contract, which is the same rule `@goofs/llm` and `@goofs/tts` are
already under one axis over.

That is the way it was built. The descriptor also has to *infer* — a shape that returned
`unknown` would move the hand-written validation rather than remove it — so `InferObject` turns
the literal into the result type, and M6's `tsc --noEmit` can relate what the model was asked for
to what the logic does with it. See [Build Notes](Build%20Notes.md).

### 4. Goofs are non-deterministic by construction

Already flagged in [Build Notes](Build%20Notes.md) and confirmed here: `goofs/bingo/logic.ts`
calls `Math.random()`, `codegen/src/rules.ts` does not ban it, and the chess bundle reached
straight for it to shuffle assignments, as would every goof that picks, rolls, or shuffles. The
curtain bundle reached for `new Date()` the same way.

The consequence is not that random goofs are bad. It is that **a rehearsal cannot be replayed and
a repair round cannot reproduce the bug it is fixing** — which lands directly on M6, whose
self-repair loop is the thing the plan's risks section says to watch most closely, and on M7,
whose whole premise is a streamer describing a symptom someone then has to reproduce.

The fix is small and entirely within reach today: `goof.random()` and `goof.now()` on the context,
seeded per instance per run, plus lint rules in `rules.ts` banning the ambient equivalents. (Not
`no-restricted-globals` as originally written here — that rule matches *identifiers*, and the
globals are `Math` and `Date`, which bingo also uses two lines away for `Math.floor`. It needs
`no-restricted-syntax` selectors, the mechanism `rules.ts` already uses for `require` and node
imports, and it needs a third for `new Date()`.)

**Amended after M6 was designed: this finding is real but was overstated, and it is not a
blocker.** "A repair loop cannot reproduce the bug it is fixing" reads as though M6 depends on
determinism. It does not. M6's static validation is already deterministic, and the behavioural
half is answered by [generated tests](Goof%20Creation%20Flow.md#step-6--generate-tests-and-bundle)
— which catch the class of error this finding was built on, and a great deal more besides, while
seeded randomness catches nothing on its own. What determinism still genuinely buys is keeping
those generated tests from being *flaky*: a model asked to test a shuffle that calls
`Math.random()` writes either a weak assertion or an intermittent one, and an intermittent test
inside a capped repair loop lets the loop converge by luck. Worth doing when that is observed,
with the failing case in hand — not before.

## The deferred capability-typing work, now answerable

[Implementation Plan](Implementation%20Plan.md) defers three things — lazy construction of
capability subsystems, withholding undeclared capabilities from the context, and typing the
context as `GoofContext<TState, TCaps>` as a `Pick` over what was declared — and says explicitly
that all of them want this dry-run first, because *that exercise is what reveals whether the real
capability set is four namespaces or seventy*.

It is seven, not seventy: `chat:read`, `chat:send`, `pool`, `tts`, `llm`, `stats`, and a polls/channel-points pair
that is one abstraction wearing two names. Nothing in three structurally unlike catalog goofs
suggested a seventh, and the two that were missing were both already predicted by the catalog.

So the answer is that the `Pick` is viable, and it is worth doing **at** M6 rather than after:
typing the context as `GoofContext<TState, TCaps>` turns "bingo called `tts.speak()` despite
declaring nothing" from a runtime warning into a `tsc --noEmit` error inside M6's own validation
step, which is a repair round the model can act on rather than a warning a streamer sees at 2am.
Lazy construction and runtime withholding stay deferred; they are cost and safety optimisations,
and neither is load-bearing before sandboxing.

## What this dry-run did not settle

- **Polls and channel points** went unexercised — none of these three needs them. The catalog says
  AI Invasion and Endless Debate do. Same posture as stats: no provider, no design.
- **Unattended spend.** Endless Debate is a goof Doug starts and walks away from, and nothing
  bounds an autonomous loop — no budget, no run limit, no way to stop an instance burning tokens
  with nobody watching. The metering rows exist to see it happen; nothing acts on them. This is a
  platform concern rather than a context namespace, so it does not block M6, but it is the first
  thing that turns metering from a display into a control.
- **Structured command parsing.** `!move e2e4` was hand-rolled regex in the chess bundle, as the
  catalog predicted. Notably this needs no capability — it is a pure function, so it can ship in
  the SDK as a helper and be recommended by the M6 prompt. Cheap, and deliberately not on the
  context.
- **Timers.** Both the curtain and the autoplay loop reached for `setInterval`. The platform does
  honour a returned cleanup, so this works and leaks only if a goof forgets. What it cannot do is
  rehearse — a poll loop tied to the wall clock cannot be fast-forwarded — which folds into the
  determinism finding rather than standing alone.
- **The honest limitation, restated.** Three bundles that never ran prove less than two that run
  in CI on every commit. This exercise finds gaps in the *shape* of the contract; it cannot find
  the ones that only appear when real chat arrives at a real rate. That is what *Only N people*
  is for as the first post-MVP goof.
