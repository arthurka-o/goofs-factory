What the model is actually sent when a goof is generated, where each part comes from, and which
file to edit to change it.

## Print it, don't read about it

```
pnpm --filter @goofs/runtime generate-goof "a bingo board" --print-prompt
```

Contacts nothing, spends nothing, needs no key. **Four fifths of this prompt is generated from
the packages and from a bundle on disk**, so any copy of it pasted into a document is stale as
soon as either moves. That is the whole reason there is no full transcript in this file.

## Where it lives

| file | what it owns |
|---|---|
| `packages/codegen/src/prompt.ts` | assembles everything below; the authored prose lives here |
| `packages/codegen/src/surface.ts` | emits the platform's type surface from the packages |
| `packages/codegen/src/typecheck.ts` | `contractModuleSource()` — the module the prompt shows and the compiler enforces |
| `packages/codegen/src/generate.ts` | the answer schema the model fills in |
| `goofs/<slug>/` | the worked example's files |
| `apps/runtime/src/goof/seed.ts` | `CONTRACT_GOOFS` — the description each example bundle is paired with |

## The system prompt, by section

Byte counts from a real dump — 64.0k characters, so roughly 15.5k tokens at the 4.1 characters
per token this prompt measured when a vendor last billed it. That measurement predates generated
tests, which added about 9k characters; re-measure it on the next real generation rather than
trusting this line.

| section | share | source |
|---|---|---|
| Role and framing | 0.7% | authored, `prompt.ts` |
| **What you produce** | 3.1% | authored, plus `contractModuleSource()` |
| **How a goof is written** | 7.6% | authored — `AUTHORING_RULES` |
| **The platform** | **76.2%** | *generated* — `contractSurface()` |
| **A complete bundle** | 12.3% | *read off disk* — the example bundle and its description |

**What you produce** states the file and export contract, then shows the module the loader
synthesizes around a bundle, labelled as not the model's to edit but its to fix. The same text
is what `typecheck.ts` compiles, so the prompt cannot promise a contract validation does not
enforce.

**How a goof is written** is the judgement no type can carry: capabilities declared honestly,
state as the overlay's only input, controls re-declared rather than fixed, `controls.set` for
write-back, `group` for what operates rather than configures, ship empty *and declare the pen*,
audio owned by the platform, voice names as roles, `generateObject` for answers that are used
rather than spoken, nulls handled, views composed from primitives with tokens only, dice and
clocks taken from `goof` rather than the ambient ones, and a `logic.test.ts` that drives the goof
from outside.

Per the Implementation Plan this section is meant to be **derived from bundles that actually
went wrong**. Only one rule in it is so far — "declare the pen" was added after a generated
bingo shipped a board with no way to write on it. Two more restate something validation now
rejects outright, which is the second-best source: a model that reads them saves a round it
would otherwise lose to a lint error. The rest is written from the two hand-written bundles and
the docs, which is the weakest source, and it should be rewritten against real failures as the
request log gets some.

**The platform** is every `.d.ts` reachable from `@goofs/goof-sdk` and
`@goofs/overlay-primitives`, emitted by the TypeScript compiler and sorted so the text is
byte-identical run to run. Declarations rather than source: signatures and doc comments carry
the contract, bodies are noise paid for by the token. The comments coming along is the point —
that `pickRandom` returning null is ordinary, that `publish` replaces an array rather than
merging it, that a voice name is a role and not a vendor's id.

**A complete bundle** is one real bundle with the description that would have asked for it.
`spotlight` by default; `--example <slug>` picks another. **Bingo is deliberately not an
example**, so regenerating it proves something. The example is passed in as an argument rather
than read as a constant, because which one is shown is the strongest signal in the prompt — a
goof generated beside spotlight looks like spotlight.

## The user turn

Everything above is the *system* half and is byte-identical for every goof and every repair
round, so a vendor's prompt cache sees the same prefix each time. Only this half changes.

- **Generating**: `buildGenerationPrompt` — the description, and nothing else.
- **Repairing**: `buildRepairPrompt` — the description, the whole bundle, and the problems as
  `file:line: message`, capped at 25 so one mistake's cascade cannot bury its own cause.

A repair round is a *fresh call*, not a continued conversation: it needs the contract, the
description, the current bundle and what is wrong with it, and nothing is served by carrying
every earlier wrong answer along and paying for it again.

## The answer

`bundleSchema` in `generate.ts`: `name`, `summary`, and one required flat string per file
(`state`, `controls`, `logic`, `capabilities`, `view`, the last empty for a goof with no
overlay). Fixed fields rather than a filename→contents map, because the file set is closed and
an open map only buys the model the freedom to invent `helpers.ts`. All required and all flat,
because optional fields and nesting are exactly where OpenAI-compatible vendors stop being
compatible.

## What is deliberately not in it

No catalog retrieval, no scenarios, no streamer-specific context, no record of what previous
generations got wrong. All of it is [Goof Creation Flow](Goof%20Creation%20Flow.md)'s, and
retrieval in particular is additive on top of a prompt that already works.

Nor triage, which now exists but is a **separate call with its own prompt** — deliberately, and
not only for cost. This prompt's whole job is to make a model write a correct bundle; triage's
is to decide whether one should be written at all. Folding the second into the first would mean
a model that has already been handed the entire SDK deciding whether it can build something,
which is a great deal of context arguing one way.

## Changing it

- A rule about how goofs should be written → `AUTHORING_RULES` in `prompt.ts`.
- Something the model should know about the platform → change the **package**, not the prompt.
  The surface follows automatically, and a doc comment on the type is where a human would look
  for it too.
- A different worked example → `--example <slug>`, and add the slug to `CONTRACT_GOOFS` if it
  has no description on record.
- What comes back → `bundleSchema` in `generate.ts`, remembering the loader synthesizes its
  entry against exactly these names.
