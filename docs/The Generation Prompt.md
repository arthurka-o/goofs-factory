What the model is actually sent when a goof is generated, where each part comes from, and which
file to edit to change it. As of late September 2026, **v1.5**: Phase A (callShape trim) and
Phase C's tool/agent scaffold have landed. The codegen path is still **v1** under the hood —
the agent loop's bodies throw `// TODO(Phase C)`, so no codegen call site passes `tools:` yet.
This doc describes the target shape (v2); the build-out is in progress on
`feature/v2-agent-loop` (tagged `feature/v2-agent-loop-scaffold`).

## Print it, don't read about it

```
pnpm --filter @goofs/runtime generate-goof "a bingo board" --print-prompt
```

Contacts nothing, spends nothing, needs no key. **Four fifths of the prompt used to be
generated from the packages and from a bundle on disk** — that still holds, but the surface is
now loaded by the model on demand rather than inlined. Any copy of the prompt pasted into a
document is stale as soon as either moves. That is the whole reason there is no full transcript
in this file.

## The shape of a v2 call

A generation is an **`ai@7` `ToolLoopAgent`** with `output: Output.object({ schema })` and
a small registry of lookup tools. Concretely, a single round looks like:

1. Model reads the system prompt — role, authoring rules, answer schema, worked example.
2. Model emits a *batch* of `tool_use` calls in one turn. The SDK runs them in parallel.
3. Results come back. Model either asks for more, or emits the structured answer.
4. We validate against the schema; the `LlmProvider` rewraps `NoObjectGeneratedError` as
   `LlmAnswerUnusableError` exactly as before.

The lifecycle hooks (`onStepStart`, `onStepEnd`, `onToolExecutionStart`, `onToolExecutionEnd`,
`onEnd`) forward into `runtime_events` as new `kind: "tool-call"` and `kind: "tool-result"`
rows, supplementing the existing `kind: "round"` blob. No DB migration.

**Status as of 2026-09-20**: the scaffolding is in place (see "Status" below); the bodies
that actually drive the loop are `// TODO(Phase C)`. A v2 codegen call is not yet possible.
Until Phase C ships, codegen still runs the v1 one-shot `generateObject` path on a shorter
system prompt (Phase A's `callShape` trim) — the same call shape, fewer tokens.

## Where it lives

| file | what it owns |
|---|---|
| `packages/codegen/src/prompt.ts` | assembles the system prompt; authored prose lives here |
| `packages/codegen/src/tools.ts` | the tool registry the model sees |
| `packages/codegen/src/agent.ts` | thin wrapper around `ToolLoopAgent`; forwards hooks into `runtime_events` |
| `packages/codegen/src/surface.ts` | still emits the platform's type surface — but for tools, not the prompt |
| `packages/codegen/src/typecheck.ts` | `contractModuleSource()` — the module the prompt shows and the compiler enforces |
| `packages/codegen/src/generate.ts` | the answer schema the model fills in |
| `goofs/<slug>/` | the worked example's files |
| `apps/runtime/src/goof/seed.ts` | `CONTRACT_GOOFS` — the description each example bundle is paired with |

## Status — 2026-09-20

The branch is `feature/v2-agent-loop` (tagged `feature/v2-agent-loop-scaffold`). The clean
pre-v2 reference is `pre-v2-agent-loop`. **v1 is the active codegen path** — the v2 wiring
scaffolds are in place but the agent loop's bodies throw `not yet implemented`, so nothing
reaches them yet.

| Phase | Doc claim | State | Commit |
|---|---|---|---|
| **A. Tier 1 trim** | callShape argument; testing.d.ts only on tests calls; worked example only on round 0 and tests | **Done.** `buildSystemPrompt` takes `callShape`. Repair rounds skip the worked example; tests calls include the testing surface. ~2.6k tokens saved per repair round. | `d000a5a` |
| **B. JSDoc trim** | Drop essay-style JSDoc from the SDK; keep behavioral | **Skipped.** High regression risk, low gain (~5k tokens) vs Phase C (~10k tokens). Revisit after v2 lands if the doc's prompt-size estimate is wrong. | — |
| **C. v2 agent loop** | tools.ts, agent.ts, vendor.ts extension, prompt trim, wire-up, event log | **Scaffold only.** Three files committed (`tools.ts`, `agent.ts`, vendor.ts extension) with the right shapes; bodies throw `// TODO(Phase C)`. No codegen call site passes `tools:` yet. | `5b56be1` |
| **D. UI** | Dashboard "model activity" timeline | **Not started.** Gated on Phase C shipping. | — |
| **E. Measurement** | Phase-0 battery against v1 and v2; ship only on parity or improvement | **v1 baseline captured**, v2 measurement blocked on Phase C. Tier A (8 cases) at `--attempts 1`: ~17% first-shot convergence, ~$2.50 spent. See `measurements/2026-09-20-pre-v2-benchmark/runs/v1-first-shot/`. | `5e5cec5`, `e6122cc`, `c942065` |

**Measured prompt sizes post-Phase A** (`goofs/spotlight` worked example, in characters
and approximate tokens at 4.1 chars/token):

| shape | chars | tokens |
|---|---:|---:|
| `bundleFirst` (round 0 of generation, revise round 0) | 80,221 | 19,566 |
| `bundle` (repair round 1+) | 69,510 | 16,954 |
| `tests` / `reviseTests` | 88,735 | 21,643 |

The doc's earlier "3–4k tokens" estimate was off by ~5×: the platform surface alone is
16k tokens. The real v2 win is Phase C's tool-driven discovery, not these callShape trims.

**What lands next**: Phase C's bodies (the four `// TODO(Phase C)` comments in `tools.ts`,
`agent.ts`, `vendor.ts`), then wire `tools: codegenTools` into the bundle and tests call sites
in `pipeline.ts`. Then re-run the Tier A battery with `--tag v2-first-shot` and diff against
`runs/v1-first-shot/`. Estimated 6–10 hours agent + 2 hours human review on tool descriptions.

## The system prompt, by section

The post-trim system prompt is ~3–4 k tokens: role, authoring rules, answer schema, worked
example. The `## The platform` section is gone — the model discovers the SDK through `tools`
instead of through the prompt. The 18 k it used to cost is now 0 k for call shapes that don't
need a specific member.

| section | source |
|---|---|
| Role and framing | authored, `prompt.ts` |
| **What you produce** | authored, plus `contractModuleSource()` |
| **How a goof is written** | authored — `AUTHORING_RULES` |
| **A complete bundle** | *read off disk* — the example bundle and its description |

The `testing.d.ts` surface and the worked-example bundle are emitted only for the call shapes
that use them: `testing.d.ts` for `tests` / `reviseTests`; the example on round 0 of a
generation and on tests calls. The system prompt takes a `callShape` argument; drift-proof,
~5 k tokens returned.

## The tools

Each tool is a named lookup over the same TS program `surface.ts` already compiles. The
reasoning trace naturally shows what the model asked for and why — that *is* the visibility.

| tool | what it returns | typical tokens |
|------|-----------------|---------------:|
| `get_member(name)` | JSDoc + signature of one method on `GoofContext` (e.g. `chat.onMessage`) | ~250 |
| `get_type(name)` | JSDoc + full declaration of one named type | ~400 |
| `get_member("twitch.<member>")` | the Twitch namespace surface, one member at a time | ~250 |
| `get_overlay_primitive(name)` | one component's props + a usage example | ~150 |

**Per-call sizing** (typical "Flame a Chatter" goof, post-trim):

| call | tokens |
|------|-------:|
| `get_member("chat.onMessage")` | 250 |
| `get_member("pool.create")` / `pickRandom` | 600 |
| `get_member("tts.speak")` | 700 |
| `get_member("llm.generateObject")` | 600 |
| `get_member("state.publish")` | 500 |
| `get_member("controls.declare")` | 300 |
| `get_member("audio.play")` | 400 |
| `get_member("random")` / `now` / `log` | 600 |
| several `get_overlay_primitive("...")` calls | 1 000 |
| **total** | **~5 000** |

vs. 18 k inline. **~3.6× smaller.** Cold-cache input cost on the same call drops from
~$0.04 → ~$0.01. Repair rounds see a smaller win because the bundle is in the user prompt
either way — the surface was a smaller share of their bill to begin with.

Tool descriptions are part of the system prompt on every call — a fixed cost per call, not a
savings. Keep them terse, prefer one tool over several, and measure the description cost on
real calls before adding more.

## The user turn

Everything above is the *system* half and is byte-identical for every goof and every repair
round, so a vendor's prompt cache sees the same prefix each time. Only this half changes.

- **Generating**: `buildGenerationPrompt` — the description, and nothing else.
- **Repairing**: `buildRepairPrompt` — the description, the whole bundle, and the problems as
  `file:line: message`, capped at 25 so one mistake's cascade cannot bury its own cause.

A repair round is a *fresh call*, not a continued conversation: it needs the contract, the
description, the current bundle and what is wrong with it, and nothing is served by carrying
every earlier wrong answer along and paying for it again. Under v2, the loop is multi-turn
*within* a round — but each round still starts a fresh agent.

## The answer

`bundleSchema` in `generate.ts`: `name`, `summary`, and one required flat string per file
(`state`, `controls`, `logic`, `capabilities`, `view`, the last empty for a goof with no
overlay). Fixed fields rather than a filename→contents map, because the file set is closed and
an open map only buys the model the freedom to invent `helpers.ts`. All required and all flat,
because optional fields and nesting are exactly where OpenAI-compatible vendors stop being
compatible.

## Vendors: where v2 changes the path

The agent loop, the tools, and `Output.object` are all SDK-native. Three of our four vendors
behave the same way they did before — Anthropic and OpenAI can take `Output.object` natively;
the model emits the structured answer at the end of the loop and the SDK validates it.

**MiniMax is the exception, and it is not a small one.** `vendor.ts:165-178` records that
`MiniMax-M3` returns JSON as plain `text` content rather than as a `tool_use` block — the same
shape of mismatch DeepSeek had on its OpenAI-compat path. The fix there was
`schemaLeadsTheRequest`: ask for JSON without a tool, put the schema at the tail of the prompt,
validate the answer in our code. The same reasoning applies to v2: `Output.object` is built on
tool use, so on MiniMax the v2 path is to keep `Output.json` (raw text + footer + manual
validate) rather than reach for the prettier native mode. DeepSeek behaves the same way and
gets the same treatment.

The dispatcher in `LlmProvider.generateObject` already knows which is which (`schemaLeadsTheTheRequest`
on the spec), and the v2 wiring preserves that split — it does not collapse it.

## What is deliberately not in it

No catalog retrieval, no scenarios, no streamer-specific context, no record of what previous
generations got wrong. All of it is [Goof Creation Flow](Goof%20Creation%20Flow.md)'s, and
retrieval in particular is additive on top of a prompt that already works.

Nor triage, which now exists but is a **separate call with its own prompt** — deliberately, and
not only for cost. This prompt's whole job is to make a model write a correct bundle; triage's
is to decide whether one should be written at all. Folding the second into the first would mean
a model that has already been handed the entire SDK deciding whether it can build something,
which is a great deal of context arguing one way.

## Visibility design

The streamer-facing change: the runtime panels and the create screen log out every tool the
model called — name, args, result, token cost, time — and a short reasoning summary sits
beside each call.

In code terms:

1. The agent runner emits `runtime_events` rows of `kind: "tool-call"` (shape: `{ name, args, t }`)
   and `kind: "tool-result"` (shape: `{ name, ok, result, t, usageDelta }`), supplementing the
   existing `kind: "round"` blob. Existing rows still exist for non-v2 callers (tests, draft,
   triage). No DB migration.
2. `MakeGoof.tsx` already polls the run state; we add a "model activity" timeline panel that
   lists the calls in order, with the model's reasoning summary (one short sentence via
   `result.reasoningText`) inline.
3. The display works the same whether the round was a one-shot model or a multi-turn agent —
   the events look the same.

This is the visible payoff of v2 for streamers; everything else is invisible.

## Changing it

- A rule about how goofs should be written → `AUTHORING_RULES` in `prompt.ts`.
- Something the model should know about the platform → change the **package**, not the prompt.
  The tools follow automatically, and a doc comment on the type is where a human would look
  for it too.
- A different worked example → `--example <slug>`, and add the slug to `CONTRACT_GOOFS` if it
  has no description on record.
- A new tool → `tools.ts`. Keep the description short; measure on real calls.
- What comes back → `bundleSchema` in `generate.ts`, remembering the loader synthesizes its
  entry against exactly these names.
