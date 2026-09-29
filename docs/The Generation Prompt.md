What the model is actually sent when a goof is generated, where each part comes from, and which
file to edit to change it. As of late September 2026, **v1.5 → v2 wires**: Phase A (callShape
trim) and Phase C (tools + agent loop + call-site wire-up) have landed. **v2 is the default
everywhere a generation is started** — the runtime's own bootstrap, `generate-web` and
`revise-web` all take `@goofs/codegen`'s `codegenTools` from one helper, `agentLoopTools()` in
`apps/runtime/src/goof/generation.ts`, and `GOOF_AGENT_LOOP=off` returns an empty list, which
is what drops a run back to the v1 one-shot path.

That helper is one function because the check used to be at only one of the three construction
sites: the runtime passed the registry and both CLI scripts did not, so a battery run through
`generate-web` measured **v1** while every artifact it wrote was filed under a
`v2-first-shot` tag. A v1 run and a v2 run are indistinguishable from outside — both produce
bundles — which is why nothing in that week's output said so.
`apps/runtime/test/agent-loop-wiring.test.ts` holds all three sites to it.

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

**Status as of 2026-09-29**: Phase C's bodies are built out — `tools.ts` returns JSDoc +
signature for any member/type/overlay-primitive by name, `agent.ts` drives an
`aiGenerateText({ tools, stopWhen, output })` loop with the right vendor split, and the
tool registry + lifecycle hooks are threaded through every codegen call site (`writeTests`,
`generateBundle`, `repairBundle`, `reviseBundle`, `reviseTests`). **The runtime hookup is in,
and so is the CLI one**: `apps/runtime/src/index.ts`, `generate-web` and `revise-web` all pass
`agentLoopTools()` into `GenerationJobs`, and `generationRun.ts` builds an `onToolEvent` that
forwards rows to `generation_events` as new `kind: "tool-call"` / `kind: "tool-result"`
events. The SDK + lifecycle hooks + tool registry are tested via 7 smoke tests in
`packages/codegen/test/tools.test.ts` and `agent.test.ts` that don't talk to a real vendor.

## Where it lives

| file | what it owns |
|---|---|
| `packages/codegen/src/prompt.ts` | assembles the system prompt; authored prose lives here |
| `packages/codegen/src/tools.ts` | the tool registry the model sees, plus the AST walker that turns a dotted path into a JSDoc + declaration |
| `packages/codegen/src/agent.ts` | `runAgent` — the agent loop body (`aiGenerateText` + `stepCountIs` + `Output.object/json` + JSON-text-path parse/validate), the `tool-call`/`tool-result` lifecycle shapes, and the `CodegenTool → SDK tool()` translation |
| `packages/codegen/src/surface.ts` | emits the platform's full type surface (used by `prompt.ts` to inline `## The platform` in pre-v2 prompts; unused under v2) |
| `packages/codegen/src/typecheck.ts` | `contractModuleSource()` — the module the prompt shows and the compiler enforces |
| `packages/codegen/src/generate.ts` | the answer schema the model fills in; `generateBundleOnce`/`repairBundleOnce` route to `runAgent` when `tools` is non-empty, `provider.generateObject` otherwise |
| `packages/llm/src/vendor.ts` | builds the per-vendor `LlmProvider`; sets `agentModel` + `agentView` (with `schemaLeadsTheRequest`, `reasoningDefault`, `reasoningOptions`) the agent reads |
| `packages/llm/src/types.ts` | `LlmProvider` contract; `AgentVendorView` is the v2-facing shape the agent consumes |
| `goofs/<slug>/` | the worked example's files |
| `apps/runtime/src/goof/seed.ts` | `CONTRACT_GOOFS` — the description each example bundle is paired with |

## Status — 2026-09-21

The branch is `feature/v2-agent-loop`. The clean pre-v2 reference is `pre-v2-agent-loop`.
**v2 is the active codegen path at every entry point** — the runtime's `bootstrap()`,
`generate-web` and `revise-web` all pass `agentLoopTools()` into `GenerationJobs`, and
`GOOF_AGENT_LOOP=off` is the one switch that drops a run back to the v1 one-shot
`provider.generateObject` path. `LlmProvider.generateObject({ tools })` now throws (the v1
dispatcher no longer handles that arm — v2 routes through `runAgent`), which is the loud
failure if a caller hits the old path. **The remaining gap is measurement, not wiring** —
Phase E, below.

| Phase | Doc claim | State | Commit |
|---|---|---|---|
| **A. Tier 1 trim** | callShape argument; testing.d.ts only on tests calls; worked example only on round 0 and tests | **Done.** `buildSystemPrompt` takes `callShape`. Repair rounds skip the worked example; tests calls include the testing surface. ~2.6k tokens saved per repair round. | `d000a5a` |
| **B. JSDoc trim** | Drop essay-style JSDoc from the SDK; keep behavioral | **Skipped.** High regression risk, low gain (~5k tokens) vs Phase C (~10k tokens). Revisit after v2 lands if the prompt-size estimate is wrong. | — |
| **C. v2 agent loop** | tools.ts, agent.ts, vendor.ts extension, prompt trim, wire-up, event log | **Built, wired, runtime hookup in.** `tools.ts` returns JSDoc + signature for any member/type/overlay-primitive by name. `agent.ts` drops `Output.object()` / `Output.json()` and exposes the schema as a `submit_answer` tool on the agent loop (`aiGenerateText({ tools, stopWhen: stepCountIs(12) })` with `toolChoice: "auto"`); on every vendor the model calls `submit_answer` with schema-typed arguments and the SDK parses them, so no text-side fence-stripping or vendor-split output mode is needed. Lifecycle hooks fire `tool-call` + `tool-result` rows via the caller's `onToolEvent`. Pipeline threading: `writeTests`/`generateBundle`/`repairBundle`/`reviseBundle`/`reviseTests` all accept `tools?: CodegenTool[]` + `onToolEvent?`; routes through `runAgent` when `tools.length > 0`, falls back to v1 `provider.generateObject` otherwise. **Runtime hookup is in** (`apps/runtime/src/index.ts` passes `codegenTools` to `GenerationJobs` by default; `GOOF_AGENT_LOOP=off` opts out; `generationRun.ts` builds an `onToolEvent` that forwards rows to `generation_events` as new `kind: "tool-call"` / `kind: "tool-result"` events). **Smoke** (`apps/runtime/scripts/v2-smoke.ts`) drives `runAgent` directly and converges on real bundles in ~10–15s. | this commit |
| **D. UI** | Dashboard "model activity" timeline | **Unblocked.** Phase C lands rows in `generation_events` (`tool-call` + `tool-result` kinds). The dashboard renderer is what is left — read rows in `seq` order, render tool name / args / result / duration. | — |
| **E. Measurement** | Phase-0 battery against v1 and v2; ship only on parity or improvement | **The battery is finally wired to v2 and has not been run.** `run.sh` shells out to `generate-web`, which until 2026-09-29 built `GenerationJobs` without `tools` and therefore measured the v1 one-shot path while filing every artifact under a `v2-first-shot` tag; all three entry points now take `agentLoopTools()` and `generate-web` prints `pipeline=` in its header, so a run log records which path produced it. v1 baseline stays at `runs/v1-first-shot/` (8 cases, 2 converged first-shot, ~$3.50 at `--attempts 1`). **One production run is in** — `done` in 3 rounds, 330s — which is a smoke, not a battery. Next: `--tier A --attempts 1 --tag v2-first-shot`. | `5e5cec5`, `e6122cc`, `c942065`, `02d28c4`, plus the 2026-09-29 wiring |

**Measured prompt sizes, v2 vs v1** (`goofs/spotlight` worked example, in characters
and approximate tokens at 4.1 chars/token):

| shape | v1 tokens | v2 tokens | savings |
|---|---:|---:|---:|
| `bundleFirst` (round 0 of generation, revise round 0) | 22,552 | 4,919 | -78% |
| `bundle` (repair round 1+) | 19,899 | 2,265 | -89% |
| `tests` / `reviseTests` | ~24,628 | ~5,000 | -80% |

(v1 figures include the full inlined platform surface — the doc's earlier "3–4k tokens"
estimate was off by ~5×, the platform surface alone is ~18k tokens. v2 drops the
surface and replaces it with a 6-line pointer to the tools.)

The real v2 win is not these callShape trims (those save ~10% on the inlined surface);
it is dropping the surface entirely on v2 and letting the agent loop fetch what it
needs. **The runtime hookup is in** — `apps/runtime/src/index.ts` passes `codegenTools`
to `GenerationJobs` by default; `GOOF_AGENT_LOOP=off` opts out; `generationRun.ts` builds
an `onToolEvent` that forwards rows to `generation_events` as new
`kind: "tool-call"` / `kind: "tool-result"` events. Re-run the Tier A battery with
`--tag v2-first-shot` and diff against `runs/v1-first-shot/`.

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
| `lookup(name)` | JSDoc + signature of one method, type, or overlay component — one tool covers all three sources (e.g. `lookup("chat.onMessage")`, `lookup("ControlDescriptor")`, `lookup("Stage")`) | ~150–700 |

**Per-call sizing** (typical "Flame a Chatter" goof, post-trim):

| call | tokens |
|------|-------:|
| `lookup("chat.onMessage")` | 250 |
| `lookup("pool.create")` / `pickRandom` | 600 |
| `lookup("tts.speak")` | 700 |
| `lookup("llm.generateObject")` | 600 |
| `lookup("state.publish")` | 500 |
| `lookup("controls.declare")` | 300 |
| `lookup("audio.play")` | 400 |
| `lookup("random")` / `now` / `log` | 600 |
| several `lookup("...")` for overlay components | 1 000 |
| **total** | **~5 000** |

vs. 18 k inline. **~3.6× smaller.** Cold-cache input cost on the same call drops from
~$0.04 → ~$0.01. Repair rounds see a smaller win because the bundle is in the user prompt
either way — the surface was a smaller share of their bill to begin with.

Tool descriptions are part of the system prompt on every call — a fixed cost per call, not a
savings. Keep the one tool terse, and measure the description cost on real calls before
adding more.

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

**What a repair round answers with changed on 2026-09-29** (`1c10eb4`). It used to answer with
all five files again — `buildRepairPrompt` and `bundleSchema`, unchanged — which is the v1 habit
the agent loop was meant to replace. Now a repair round holds a **working copy** seeded from the
last validated bundle, changes it with `edit_file`, and `submit_answer`s `{caveats}` and nothing
else (`buildEditRepairPrompt`, `editAnswerSchema`). The answer having one field is the mechanism:
there is nowhere to *return* a rewritten file through. Round 1 is untouched — there is nothing to
edit yet — and `buildRepairPrompt` / `bundleSchema` still serve the v1 one-shot path when no
tools are passed.

Two measured reasons, and the numbers are worth keeping because they reversed an assumption:
in a 73.7s generation **two thirds of the wall clock was `submit_answer`**, the model emitting
whole files at ~100-300 output tokens/second; and a round that re-emits everything can rewrite a
file it was not asked about, which is how the 2026-09-28 fullscreen-image goof got two racing
CSS animations and an invisible picture. A file *not* named in a problem must come out of the
round byte-for-byte identical, and there is a test for it.

Related: **the bundle is only 6% of a repair round's input** (measured on that same run — the
platform type surface is 64%, the rules and index 14%, the worked example 9%). So "send the
round less of the bundle" is not a lever, and a related plan was dropped for it. The 20.5k
platform surface is the one that is large, and whether `lookup` can replace it — the original
v2 thesis — has still never been measured.

**Measured on the first v2 production run (2026-09-29).** `done` in three rounds, 330s, then
compiled, stored and installed. Nine `edit_file` calls across the two repair rounds, **all of
them `logic.ts`** — the safety claim demonstrated rather than asserted. A repair round that
made one edit cost **589 output tokens and ~10s**, against the 3,350 tokens the v1 shape spent
re-emitting five files for the same job. The other direction is now measured too: a repair
round whose first attempt **exhausted its 12-step budget without calling `submit_answer`**
discarded 405k input and 9.9k output and redid the whole thing, so the cheap-repair claim holds
for a round that edits once and not for a round that wanders.

**`edit_file` had never reached a vendor before that run, because it could not.** Its
`newString` was declared `z.describe("…")` — zod's namespace call with no type, a description
attached to nothing — and the AI SDK's conversion of `inputSchema` to JSON Schema throws on
that before a request leaves the process. Two runs failed with zero tool events and a
`status: failed` indistinguishable from a model giving up. `tools.test.ts` now converts every
tool's schema rather than only calling it, because `execute` re-parses against a
separately-written schema and a test that calls a tool never reads the declared one.

**A revision's first round was the last v1-shaped round, and is this shape too** (2026-09-29).
`reviseBundle` ran through `runAgent` — it could `lookup` — but answered with `bundleSchema`,
re-emitting five whole files, under a closing instruction that said *"Answer with the complete
bundle again — every file, including the ones you did not touch."* That is the highest-risk
round in the product: a streamer watching their own overlay while it happens.
`buildEditRevisePrompt` is the same content with a working copy, `edit_file`, and a `{caveats}`
answer; the name and summary move from the answer to the input, which is no loss since
`storeGoofVersion` already took the name off the definition row. Measured: a revise round went
from 36 tool calls and no answer (586k in / 54.6k out) to **5 tool calls and a clean
`{caveats: []}`** (123k in / 1.7k out), fixing a real behaviour defect in `logic.ts` alone.

Three things the edit shape needed and did not have, all from that run:

- **`edit_file` returns the file** when a change touched 8+ lines. Its result used to be one
  line, and no tool reads a working copy — so a long round edited text that was up to three
  edits stale, twice sending an `oldString` equal to its `newString` and once breaking the
  parse. It held the file the whole time.
- **The stale-text error is told apart from a no-op.** "oldString and newString are identical"
  has two causes: the model thought of a no-op, or it already made that edit and its copy is
  stale. The message now checks whether the text is in the file *now*.
- **Edit-shaped rounds get their own output ceiling** (`MAX_EDIT_OUTPUT_TOKENS`, 12k). The
  ceiling is per *call*, and a v2 call is the whole agent loop — thinking and every `edit_file`
  argument share it. Sized to a bundle the round never sends, it is a licence to think for 32k
  tokens: every failing round landed on exactly 32,000 output tokens, at 1.9 chars/token, i.e.
  prose rather than code, cut off mid-thought before a single tool call.

## The answer

`bundleSchema` in `generate.ts`: `name`, `summary`, and one required flat string per file
(`state`, `controls`, `logic`, `capabilities`, `view`, the last empty for a goof with no
overlay). Fixed fields rather than a filename→contents map, because the file set is closed and
an open map only buys the model the freedom to invent `helpers.ts`. All required and all flat,
because optional fields and nesting are exactly where OpenAI-compatible vendors stop being
compatible.

`logic.test.ts` is deliberately **not** a field, and that absence is a mechanism rather than an
omission: the tests come from their own earlier call, so a round told its test is failing has
no channel to return a different one through. `edit_file` holds the same line from the other
direction — its `file` is an enum of the five implementation files, so there is no way to
rewrite a test in place either.

**A repair round's answer is `{caveats}` only** — see above. Not a whole-bundle schema, because
a round that edits a working copy has no files to send back.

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

The dispatcher in `agent.ts:runAgent` reads the same `view.schemaLeadsTheRequest` flag
(via `LlmProvider.agentView`, set on every real-vendor provider in `vendor.ts`) and picks
`Output.object({ schema })` or `Output.json()` accordingly. The v1 dispatcher in
`LlmProvider.generateObject` no longer sees tool-using calls: that arm throws with a
message naming `@goofs/codegen`'s `runAgent`, because the v2 path wants lifecycle hooks
the v1 surface doesn't carry.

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

1. The agent runner in `agent.ts` invokes the caller's `onToolEvent` twice per tool
   invocation: a `tool-call` row (shape: `{ name, args, t }`) before the work, a
   `tool-result` row (shape: `{ name, ok, result, t, durationMs, error? }`) after. The
   `runtime_events` insert that consumes those rows is **the remaining half-mile of
   Phase C** — see "Status" above. When the runtime wires `onToolEvent` through
   `generationRun.ts`, rows land in the existing `generation_events` table alongside the
   existing `kind: "round"` blob. No DB migration.
2. `MakeGoof.tsx` already polls the run state; Phase D adds a "model activity" timeline
   panel that lists the calls in order, with the model's reasoning summary (one short
   sentence via `result.reasoningText`) inline.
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
- A new vendor that needs different v2 behaviour (different output mode, different default
  reasoning, different reasoning-options translation) → `vendor.ts:VENDORS`. `AgentVendorView`
  is the shape the agent reads; `VendorSpec.jsonSafeReasoning` is the rule for "this vendor's
  thinking breaks parseable JSON" and surfaces on `view.reasoningDefault`.
- What comes back → `bundleSchema` in `generate.ts`, remembering the loader synthesizes its
  entry against exactly these names.
