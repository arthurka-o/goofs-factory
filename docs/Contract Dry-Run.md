# Pre-M6 contract dry-run

The [Implementation Plan](Implementation%20Plan.md)'s first risk is that *the contract is still
too narrow, discovered on goof #3*. The mitigation it names is this exercise: dry-run the contract
against three more catalog entries before M6 and see what is missing. Done 2026-08-20 against the
contract **as built** (`packages/goof-sdk/src/context.ts`), not as described.

**Method.** Not on paper. Three bundles were written for real — `state.ts`, `controls.ts`,
`capabilities.ts`, `logic.ts` — and typechecked with the same `tsc --noEmit` M6 runs. Where the
contract could not express the goof, the code carried a `GAP(...)` comment. The bundles were
deleted afterwards; the findings are the artifact.

**They all typechecked, which is the first result and a misleading one:** the type-level contract
accommodated all three. Every gap below was semantic. Worth knowing before M6, because it means
`tsc` passing over a generated bundle proves less than it looks like it proves — the curtain goof
typechecked while being entirely dead code.

## The three, and why these three

| | What it stresses that neither contract goof does |
|---|---|
| **Only 8,000 people can watch this stream** | Input that is neither chat nor a control press — the stream's own state. A goof with no chat at all that is nonetheless entirely external. |
| **3 deranged Ai play D&D** | Multi-actor speech in sequence, structured LLM output driving durable stats, an unattended loop. |
| **Chess, every piece controlled by a viewer** | Stable viewer↔entity identity across restarts, structured chat commands, a 64-cell board whose labels change per assignment. |

## What held up

Most of the surface, including the part expected to break.

- **Voice aliases carry multi-actor casting unchanged.** Three personas on three voices is
  `speak(line, { as: id, voice: id })` three times, and since each binding carries its own vendor,
  a cast can mix providers per role. This was the loudest demand in the catalog and the contract
  already met it.
- **Re-declared control families scale to both new shapes** — D&D's three-controls-per-cast-member
  via one `onPrefix`, chess's 64-cell grid re-declared per assignment. Neither needed anything
  bingo had not already forced.
- **Durable opaque collection state covers per-viewer entity state.** Ordinary published arrays;
  the shallow top-level merge is right for both.
- **The overlay vocabulary was ahead of two of them** — `StatBar` for D&D, `Veil` for the curtain,
  neither added with these goofs in mind. Mild evidence the component set generalizes better than
  the ossification risk feared.
- **Stable viewer identity is less missing than the catalog claims.** `Viewer.userId` is stable and
  goof state is durable, so the mapping persists. What is genuinely absent is *reconciliation* — a
  viewer who leaves the pool leaves a dangling assignment — which is smaller than a missing
  primitive and not M6-blocking.

## What broke, and where it landed

### 1. Speech had no completion signal — **fixed**

`tts.speak()` resolved on dispatch, so a goof wanting line B to start when line A ends could only
guess a duration and sleep. The catalog names *cast + script player* as a confirmed primitive
across four entries (Garfield, D&D, Endless Debate, Jokebot), and **none of the four could
sequence.** The estimate drifts out of sync with the audio: invisible in review, obvious on stream.

Now `speak(text, { await: true })` resolves on playback end, which required a new path — the
overlay reporting `speechEnded` back up its socket, the only thing in the product that travels
that direction. Why it resolves on *every* way a line can end, not just success:
`packages/goof-sdk/src/context.ts:43`.

### 2. There was no `stats` — **half fixed, deliberately**

> **Superseded in part (2026-09-07), [Platforms.md](Platforms.md).** The reserved name is now
> `twitch:viewers`, not neutral `stats` — platform reach beyond chat goes per-platform under
> `goof.twitch` rather than behind one cross-platform interface. The reasoning below (a fake as
> the only implementation is the `selectedViewer` trap; the shape gets forced honestly by the
> curtain goof) is unchanged and is why the primitive still isn't built yet.

The curtain goof's entire input is a number nothing on the context can produce. Worse, its honest
declaration was `["stats"]`, which was not a `GoofCapability` — so the only expressible
declaration was `[]`, the empty array bingo uses to mean *I touch nothing external*, on a goof
that is nothing but external reach. A declaration that can state the opposite of the truth is
worse than none.

The **name** is now reserved, because it is stored on every definition version and a union that
grows later means every stored bundle predates it. The **namespace is deliberately not built**: a
fake would be the only implementation of an interface designed against nothing, which is exactly
how the first build shipped `selectedViewer`. It arrives with *Only N people can watch this
stream*, which forces its shape honestly. See `packages/goof-sdk/src/capabilities.ts:15`.

The catalog wanted the platform to own the threshold comparison (direction, a flap-guard). It
was built that way (`goof.twitch.viewers.gate`) and then removed 2026-09-08 — that is one goof's
logic in a shared package, and its hysteresis floor broke a real "threshold of 5" request. The
platform gives the raw count; `count >= threshold` is the goof's own few lines.

### 3. `llm.complete` returned only a string — **fixed**

The D&D turn loop needs a line *and* a damage number, because the number drives durable state.
With only `complete`, every persona goof prompts for JSON in prose, parses in a `try`, hand-checks
each field and invents a fallback — thirteen lines of the most re-derivable, most silently-wrong
code in the bundle, with the same shape stated three times inside each call site and nothing
relating them.

Now `llm.generateObject(prompt, shape)` takes the shape as a data literal and returns it typed.
Why a descriptor rather than the Zod schema the provider already takes:
`packages/goof-sdk/src/schema.ts:28`.

### 4. Goofs are non-deterministic by construction

**Settled.** `goof.random()` and `goof.now()` are the goof-facing sources, and
`packages/codegen/src/rules.ts` rejects the ambient ones, so a generated bundle cannot reach past
them.

**This finding was overstated when first written**, and the correction matters. It read as though
M6 depends on determinism. It does not: M6's static validation is already deterministic, and the
behavioural half is answered by [generated tests](Goof%20Creation%20Flow.md#step-6--generate-tests-and-bundle),
which catch the class of error this finding was built on and much more, while seeded randomness
catches nothing on its own. What determinism genuinely buys is keeping those generated tests from
being **flaky** — a model testing a shuffle that calls `Math.random()` writes either a weak
assertion or an intermittent one, and an intermittent test inside a capped repair loop lets the
loop converge by luck.

## The deferred capability-typing work, now answerable

The Plan defers three things and says all of them want this dry-run first, because it is what
reveals whether the real capability set is *four namespaces or seventy*.

**It is seven**: `chat:read`, `chat:send`, `pool`, `tts`, `llm`, `stats`, and a polls/channel-points
pair that is one abstraction wearing two names. Nothing in three structurally unlike goofs
suggested an eighth.

So the `Pick` is viable and worth doing **at** M6: typing the context as
`GoofContext<TState, TCaps>` turns "bingo called `tts.speak()` despite declaring nothing" from a
runtime warning into a `tsc --noEmit` error inside M6's own validation — a repair round the model
can act on rather than a warning a streamer sees at 2am. Lazy construction and runtime withholding
stay deferred; neither is load-bearing before sandboxing.

One mitigating fact that lowers the stakes of this whole document: **`SDK_VERSION` already exists
to make context changes survivable.** Changing `GoofContext` after M6 is the designed path, not a
migration crisis. "Freeze the contract before M6" is the wrong framing; "know what is coming so
the shape you freeze isn't actively wrong" is the right one.

## What this dry-run did not settle

- **Polls and channel points** went unexercised. Same posture as stats: no provider, no design.
- **Unattended spend.** Endless Debate is a goof you start and walk away from, and nothing bounds
  an autonomous loop — no budget, no run limit, no way to stop an instance burning tokens with
  nobody watching. The metering rows exist to *see* it happen; nothing acts on them. This is the
  first thing that turns metering from a display into a control.
- **Structured command parsing.** `!move e2e4` was hand-rolled regex, as the catalog predicted.
  Notably this needs no capability — it is a pure function, so it can ship in the SDK as a helper.
- **Timers.** Both the curtain and the autoplay loop reached for `setInterval`. The platform
  honours a returned cleanup, so this works and leaks only if a goof forgets. What it cannot do is
  *rehearse* — a poll loop tied to the wall clock cannot be fast-forwarded.
- **The honest limitation.** Three bundles that never ran prove less than two that run in CI on
  every commit. This finds gaps in the *shape* of the contract, not the ones that appear only when
  real chat arrives at a real rate.
