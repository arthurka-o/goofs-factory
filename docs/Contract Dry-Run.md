# Pre-M6 contract dry-run

Done 2026-08-20 against the contract **as built** (`packages/goof-sdk/src/context.ts`). The
[Implementation Plan](Implementation%20Plan.md)'s first risk was that *the contract is still
too narrow, discovered on goof #3*; the mitigation was this exercise.

**Method.** Not on paper. Three bundles were written for real (`state.ts`, `controls.ts`,
`capabilities.ts`, `logic.ts`) and typechecked with the same `tsc --noEmit` M6 runs. Where the
contract could not express the goof, the code carried a `GAP(...)` comment. The bundles were
deleted afterwards; the findings are the artifact.

**They all typechecked, which is the first result and a misleading one.** Every gap below was
semantic. `tsc` passing over a generated bundle proves less than it looks like it proves — the
curtain goof typechecked while being entirely dead code.

## The three, and why these three

| | What it stresses that neither contract goof does |
|---|---|
| **Only 8,000 people can watch this stream** | Input that is neither chat nor a control press — the stream's own state. A goof with no chat at all that is nonetheless entirely external. |
| **3 deranged Ai play D&D** | Multi-actor speech in sequence, structured LLM output driving durable stats, an unattended loop. |
| **Chess, every piece controlled by a viewer** | Stable viewer↔entity identity across restarts, structured chat commands, a 64-cell board whose labels change per assignment. |

## What held up

Most of the surface. Voice aliases carried multi-actor casting unchanged; re-declared control
families scaled to both new shapes; durable opaque collection state covered per-viewer entity
state; the overlay vocabulary was ahead of two of them (`StatBar`, `Veil`). Stable viewer
identity was less missing than the catalog claimed — `Viewer.userId` is stable, goof state is
durable, so the mapping persists; what is genuinely absent is *reconciliation* (a viewer who
leaves the pool leaves a dangling assignment), not M6-blocking.

## What broke, and where it landed

1. **Speech had no completion signal** — **fixed.** `speak(text, { await: true })` resolves on
   playback end via the overlay reporting `speechEnded` back up its socket (the only thing in
   the product that travels that direction). Why it resolves on every way a line can end, not
   just success: `packages/goof-sdk/src/context.ts:43`.
2. **There was no `stats`** — **half fixed, deliberately.** **Superseded in part
   (2026-09-07), [Platforms.md](Platforms.md):** the reserved name is now `twitch:viewers`, not
   neutral `stats` — platform reach beyond chat goes per-platform under `goof.twitch`. The
   reasoning below (a fake as the only implementation is the `selectedViewer` trap) is
   unchanged and is why the primitive is still not built.
   The catalog wanted the platform to own the threshold comparison (direction, a flap-guard). It
   was built that way (`goof.twitch.viewers.gate`) and then **removed 2026-09-08**: that was
   one goof's logic in a shared package, and its hysteresis floor broke a real "threshold of 5"
   request. The platform gives the raw count; `count >= threshold` is the goof's own few lines.
3. **`llm.complete` returned only a string** — **fixed.** `llm.generateObject(prompt, shape)`
   takes the shape as a data literal and returns it typed. Why a descriptor rather than the
   Zod schema the provider already takes: `packages/goof-sdk/src/schema.ts:28`.
4. **Goofs are non-deterministic by construction** — **settled.** `goof.random()` and
   `goof.now()` are the goof-facing sources; `packages/codegen/src/rules.ts` rejects the
   ambient ones. What determinism genuinely buys is keeping generated tests from being flaky —
   an intermittent test inside a capped repair loop lets the loop converge by luck.

## The capability set

Seven namespaces, not seventy: `chat:read`, `chat:send`, `pool`, `tts`, `llm`, `stats`, and a
polls/channel-points pair that is one abstraction wearing two names. (Stats was later replaced
by per-platform `twitch:*` tokens — see Platforms.md.) `GoofContext<TState, TCaps>` was built
at M6: typing the context turns "bingo called `tts.speak()` despite declaring nothing" from a
runtime warning into a `tsc --noEmit` error inside M6's own validation.

`SDK_VERSION` already exists to make context changes survivable — changing `GoofContext` after
M6 is the designed path, not a migration crisis.

## What this dry-run did not settle

- **Polls and channel points** went unexercised. Same posture as stats: no provider, no design.
- **Unattended spend.** Endless Debate is a goof you start and walk away from, and nothing
  bounds an autonomous loop — no budget, no run limit, no way to stop an instance burning
  tokens with nobody watching. The metering rows exist to *see* it happen; nothing acts on
  them. This is the first thing that turns metering from a display into a control.
- **Structured command parsing.** `!move e2e4` was hand-rolled regex. Notably this needs no
  capability — it is a pure function, so it can ship in the SDK as a helper.
- **Timers.** Both the curtain and the autoplay loop reached for `setInterval`. The platform
  honours a returned cleanup, so this works and leaks only if a goof forgets. What it cannot
  do is *rehearse* — a poll loop tied to the wall clock cannot be fast-forwarded.
- **The honest limitation.** Three bundles that never ran prove less than two that run in CI
  on every commit. This finds gaps in the *shape* of the contract, not the ones that appear
  only when real chat arrives at a real rate.
