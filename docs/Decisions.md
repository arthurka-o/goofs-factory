# Decisions — where the reasoning actually lives

Most of this project's non-obvious reasoning is **commented next to the code it constrains**, not
written down here. That is deliberate: `packages/codegen/src/surface.ts` compiles the SDK with
`removeComments: false` and pastes the declarations into the generation prompt, so a doc comment
in `@goofs/goof-sdk` is *shipped to the model*. A prose copy in `docs/` cannot be consumed and
drifts out of sync — which is exactly what happened to the 1,300-line document this replaced.

So this file is an **index**, plus the few arguments that span too many files to live in any one
of them.

## How the system actually works

Don't read prose for this — the app explains itself. `pnpm dev`, then **`/dev`** (gated by
`devPagesEnabled`; on in development, needs `ENABLE_DEV_PAGES=1` in production — there is a
session layer now but no admin role to gate these pages on).

Six hop-by-hop traces, each naming the real files: **a press on the panel**, **starting a goof**,
**how OBS gets pixels**, **a chat message reaching a goof**, **from `speak()` to sound and
motion**, and **what survives a restart**. Plus a system map, bundle/table anatomy, the ownership
rules, and a live wire page per instance that annotates real WS frames and offers a raw
`{ controlId, value }` dispatch with no descriptor lookup in the way.

Content is data so explaining a new surface never requires touching component code.

## Index: why is X the way it is?

| Question | Read |
|---|---|
| Why is the context *passed in* rather than imported? | `packages/goof-sdk/src/context.ts:52` |
| Why does `publish` replace an array instead of merging it? | `packages/platform-primitives/src/state.ts:21` |
| Why can a goof write its own control values? | `packages/goof-sdk/src/context.ts:134` |
| Why doesn't `controls.set` dispatch the handler? | same |
| Why is a voice a *role alias*, not a vendor's voice id? | `packages/goof-sdk/src/context.ts:19` |
| Why does `speak({ await })` resolve on failure too? | `packages/goof-sdk/src/context.ts:43` |
| Why a data descriptor instead of a Zod schema? | `packages/goof-sdk/src/schema.ts:28` |
| Why is `stats` a capability with no namespace? | `packages/goof-sdk/src/capabilities.ts:15` |
| Why does an undeclared capability only warn? | `packages/platform-primitives/src/context.ts:153` |
| Why are goof callbacks wrapped at the boundary? | `packages/platform-primitives/src/context.ts:286` |
| Why is metering *after* the call, and wrapped? | `packages/platform-primitives/src/context.ts:368` |
| Why do usage rows carry no foreign keys? | `packages/db/src/schema.ts:190` |
| Why is a session a DB row, not a signed token? | `apps/web/src/lib/auth.ts:17` |
| Why does sign-in claim the seeded streamer row? | `apps/web/src/lib/auth.ts` (`resolveStreamerForTwitch`) |
| Why is `require-session` split from `auth`? | `apps/web/src/lib/require-session.ts:10` |
| Why does `suspend()` differ from `stop()`? | `apps/runtime/src/goof/instance.ts:229` |
| Why are stale control values dropped only on a version change? | `apps/runtime/src/goof/controlValues.ts:23` |
| Why does the loader synthesize its own entry points? | `apps/runtime/src/goof/loader.ts:59` |
| Why does the view chunk bundle its own React? | `apps/runtime/src/goof/loader.ts:73` |
| Why does Twitch get `expiresIn: 0`? | `apps/runtime/src/chatSource/twitch.ts:110` |
| Why must the audio element be in the document? | `apps/web/src/app/overlay/[instanceId]/[token]/overlayAudio.ts:65` |
| Why is CORS on `/tts/*` load-bearing? | `…/overlayAudio.ts:62` |
| Why is the overlay background forced transparent? | `apps/web/src/app/overlay/layout.tsx:6` |
| Why is the preview an iframe at 1920×1080? | `apps/web/src/app/control/[instanceId]/OverlayPreview.tsx` |
| Why is the desk/rail split one predicate? | `apps/web/src/app/control/[instanceId]/ActionDeck.tsx:47` |
| Why must `tokens.ts` stay DOM-free? | `packages/overlay-primitives/src/readToken.ts:11` |
| Why is the prompt derived from the packages? | `packages/codegen/src/surface.ts:51` |
| Why is coherence a module the compiler checks? | `packages/codegen/src/typecheck.ts:88` |
| Why does a goof's test get its driver rather than import one? | `packages/goof-sdk/src/testing.ts:5` |
| Why do generated tests run on the real context? | `packages/platform-primitives/src/testing.ts:15` |
| Why does the pipeline take `runTests` as a capability? | `packages/codegen/src/pipeline.ts:70` |
| Why is there no timeout around a generated test? | `apps/runtime/src/goof/testRunner.ts:10` |
| Why does DeepSeek get its own SDK package? | `packages/llm/src/vendor.ts:56` |
| Why is `LLM_MODEL` vendor-blind? | `packages/llm/src/vendor.ts:39` |
| Why does step 13 repair rather than regenerate? | `packages/codegen/src/revise.ts:1`, [`Goof Creation Flow.md`](Goof%20Creation%20Flow.md) "Step 13" |
| Why no version *tree*, just a counter? | `packages/db/src/schema.ts` (`parentVersion`), [`Goof Creation Flow.md`](Goof%20Creation%20Flow.md) "Step 14" |
| Why does revising a library goof fork it? | `apps/runtime/src/goof/library.ts` (`canReviseInPlace`) |
| Where does the *editable* scenario list live? | `packages/db/src/schema.ts` (`goof_definitions.scenarios`) vs `goof_definition_versions.spec` |
| Why does a version switch sometimes reset goof state? | `apps/runtime/src/goof/manager.ts` (`repin`) |
| Why does deleting a custom goof warn harder than a library one? | `apps/runtime/src/goof/library.ts` (`deleteImpact`, `deleteInstance`) |
| Why is there a third goof in the browser harness? | [`test/browser/README.md`](../test/browser/README.md) |
| Why bingo, specifically? | [`goofs/README.md`](../goofs/README.md) |
| Why `Bundler` resolution, why no build step? | [`CLAUDE.md`](../CLAUDE.md) |
| Why is a polled control excused from the panel warning? | `packages/platform-primitives/src/controls.ts` (`dispatch`) |
| Why does the panel excuse `image`/`audio` by kind? | `apps/web/src/app/control/[instanceId]/controlListeners.ts` |

If you change one of these, **change the comment, not this table.** The table is a pointer; the
comment is the truth.

## The arguments that span too many files

### The pipeline stops at "valid", and that is where the package boundary is

`@goofs/codegen` generates, validates and repairs. It does **not** compile and does **not** store.

`compileBundle` imports code into the running process and is the precondition of storage, so it
belongs to whoever is about to store the result. Keeping it out means the entire generation loop
needs no database, no cache directory and no credentials — so it can be tested on every commit
against a scripted provider. The generation pipeline is the part of this system most expensive to
test by running it for real, which is precisely the argument for making everything around the
model free to test.

### The split between `chat:read` and `chat:send` buys honesty, not consent

Spotlight used to announce each pick in the channel. The first time it ran on a real channel the
streamer's reaction was *why is it talking as me* — nothing was malfunctioning, the code was
plainly visible, and they had no way to have known.

Three things had to be true at once, and the capability split only fixes the first:

1. One `chat` capability covered both acts, so "reads chat" and "posts as the streamer" declared
   identically. Now separate, and gated separately.
2. The worked example's scenario list omitted it — in the document whose entire purpose is showing
   a streamer what a goof will do. The omission has a shape worth remembering: **every scenario
   that was listed describes something on the streamer's own screen, and the one that went missing
   is the only one where the goof acts outward.** Hence the rule that anything done under the
   streamer's identity gets its own sentence.
3. **`useCapability` warns; it does not withhold**, and the manifest is the bundle's own
   declaration, not a grant the streamer issues. So a goof declaring `chat:send` still posts, and
   one declaring nothing still posts with a warning.

The streamer-side grant is the real fix and **is not built**. It needs somewhere for a grant to
live, a panel surface, and a decision about what a withheld capability does at the call site — a
no-op lies to the goof, a throw is a mid-stream crash.

The announcement itself was deleted: everything it announced was already on the overlay. So
nothing in the contract set exercises `chat:send` any more, and the check it enables is itself
unexercised until a goof genuinely wants to post.

Worth stating plainly: this was a two-token type change, and the type change is the least valuable
part. What mattered is that a streamer looked at their own chat and asked a question the
architecture had no answer to.

### Static checks cannot see whether a goof is any good

Three real generation runs produced bundles that typechecked, linted, passed cross-file coherence,
compiled, and loaded — and were unusable. One had no way to write the squares on a bingo board.
One hardcoded grid labels so the panel denied what the streamer had typed. One destroyed every
square on a resize.

Nothing static can see any of these: **the goof is doing the wrong thing correctly.** This is the
first build's failure restated — *it passed every check the system has while being unusable* — and
it is the concrete argument for generated tests being load-bearing rather than nice to have.

The corollary matters as much: patching the prompt per observed failure is whack-a-mole against a
surface with no edge, and each patch is a rule written from one sample. The prompt's
authoring-judgement section should grow from *failures a test caught*, not from imagination.
