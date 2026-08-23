Handoff notes, written for whoever (human or Claude) picks this up next. Describes the tree as it
stands.

(An earlier version of this file documented the first MVP build, which was deleted. It was
removed once the rebuild superseded it — the two findings from it that still constrain this tree
are carried below, under "Two constraints inherited from the first build.")

Read [Implementation Plan](Implementation%20Plan.md) first — it is the design. This document is
what actually happened, what is genuinely verified, and the decisions whose reasoning is not
obvious from the code alone.

## Where we are

| Milestone | State |
|---|---|
| M0 Foundations | **Partial.** Scaffold, SQLite, secrets, both processes run. No `litestream`, nothing deployed to a box, `docker compose build` still never run. |
| M1 Twitch auth + chat | **Done.** OAuth completed against a real Twitch app and `TwitchChatSource` received a real chat message from a real channel. See [the live run](#the-first-live-twitch-run). |
| M2 The contract | **Done.** All three "done when" conditions automated and passing. |
| M3 Overlay host + panel + graphics library | **Done.** All three "done when" conditions verified against both goofs on real processes. |
| TTS provider abstraction | **Done, and now verified against a real account** — Azure. A `fixture` provider returns checked-in real speech with no credentials, so the overlay's analyser is exercisable for free. |
| M4 TTS + audio-reactive animation | **Done.** All three "done when" conditions met. Real speech (Azure) verified against a live account; one speaker animating and two speakers animating independently are both asserted by an automated browser harness; metering now records every TTS and LLM call per instance, and the panel shows the spend. |
| LLM provider abstraction | **Done, and now verified against a real account** — DeepSeek. `@goofs/llm` is a registry shaped like `@goofs/tts`, resolved once at boot and passed down. A deterministic `fixture` provider answers with no credentials, which is what makes rehearsal and CI credential-free. Three vendors: DeepSeek has answered real `generateText` and `generateObject` calls through `llm-probe`; Anthropic and OpenAI still typecheck and resolve without ever having been called. |
| M5 Dry-mode | **Done.** All of the "done when" verified against a real runtime process and asserted in `apps/runtime/test/rehearsal.test.ts`. A fabricated cast fills a goof's pool unprompted and drives the whole speech path with no real viewer and no API key. |
| M6 LLM codegen pipeline | **Partial.** Describe → generate → validate → repair → compile runs headless against a real vendor. On `deepseek-v4-pro` bingo's description produces a plausibly usable bingo first try; on `deepseek-v4-flash` it does not. The "done when" is still not met — spotlight is untried and is the worked example, so regenerating it would prove little, and nothing generated has ever been run. No storage, no triage, no generated tests, no screens. |
| M7–M9 | Not started. |

Git: branch **`m2-contract`**, 33 commits ahead of **`master`** (the default branch is `master`,
not `main` — an earlier version of this line said otherwise) and not yet merged.

Gate as of the last commit: **12 packages typechecking, 158 tests passing, web build clean, plus
2 browser tests.** Measured with `--force` rather than off a cached Turbo run — the counts are
runtime 56, codegen 35, tts 19, platform-primitives 33, llm 15, 0 failing. (This line has gone
stale twice; re-measure rather than trusting it.) The browser tests are a
separate command (`pnpm test:browser`, ~20s) because they need Playwright's Chromium on the
machine, which `pnpm test`'s "runs on a fresh checkout" promise cannot cover.

## Deployment status: none, and what that buys us

**This project is not deployed. It runs on one laptop, it is not on GitHub, it has no users, no
streamers, and no data anyone would miss.** Deployment is coming, but it has not happened.

The consequence is worth stating plainly, because several sections of these docs and of
[Implementation Plan](Implementation%20Plan.md) reason about change being expensive:

- **Breaking changes are free right now.** Goof-facing contract changes, `GoofContext` additions
  and removals, schema migrations, renames across every package — take them now rather than
  designing around them. There is nobody to break.
- **The database is disposable**, on one condition: everything in it must be reproducible from
  seed. `seedContractGoofs` rebuilds both contract goofs from `goofs/` on boot, so wiping
  `data/` and starting over is a normal move, not a recovery event. The moment something exists
  that seed cannot reproduce, that stops being true — and that is the thing to notice, not the
  wipe itself.
- **The "point of no return" reasoning is sound but not yet binding.** "The goof-facing contract
  is the expensive thing to change once bundles are generated and stored" stays true as written.
  It simply does not apply yet: no bundles have been generated, nothing is stored that matters,
  and M6 is where it starts to bite. Until then, prefer the correct change over the compatible
  one.

**What this does not license.** `.env` holds real credentials against real accounts, and TTS and
LLM calls are real money. Free to break is not free to spend — a rehearsal loop left running
against a paid vendor costs exactly as much as a live one.

**This ends on an explicit say-so.** Arthur will state when the project moves to staging or
production. Until that sentence has been said, assume everything above holds. After it, assume
none of it does.

## What exists now

The contract (`packages/goof-sdk`), our implementations behind it
(`packages/platform-primitives`), the graphics library (`packages/overlay-primitives`),
provider-agnostic speech (`packages/tts`), the definition/instance schema (`packages/db`), the
runtime's goof execution layer (`apps/runtime/src/goof/`), and the overlay host + control panel
(`apps/web`). Two contract goofs in `goofs/` are seeded as ordinary definitions with no
special-casing anywhere.

The control panel is laid out as a **desk**: the overlay preview is the largest thing on the
page, the goof's published actions sit directly beneath it, and everything configured once
moved to a rail tabbed by how often it is touched (Rehearse / Setup / Developer) rather than by
which subsystem owns it. `GoofControls.tsx` became `ActionDeck.tsx`; `OverlayPreview.tsx` and
`RailTabs.tsx` are new. The contract underneath did not move — the panel still renders whatever
the instance publishes, names no goof's vocabulary, and a grid press is still an undeclared
`<gridId>:<cellId>` id taking no special case.

Two explanation layers ship alongside the product, and they are deliberately different things.
The control panel's **guide layer** (`app/control/[instanceId]/guide/`) annotates the panel a
streamer is using. The **plumbing pages** (`app/dev/`) explain the machine underneath: a system
map of six lanes and every wire between them, six hop-by-hop traces (a press, starting a goof,
the overlay mount, chat, speech, restart), bundle/table anatomy, the ownership rules, and a live
wire page per instance that annotates real WS frames with the call that produced them and offers
a raw `{ controlId, value }` dispatch with no descriptor lookup in the way. Content is data
(`app/dev/content/*.ts`) for the same reason the guide's is — explaining a new surface must not
require touching component code. Gated by `devPagesEnabled` (`lib/dev.ts`): off in production
unless `ENABLE_DEV_PAGES=1`, because there is no auth layer to put in front of them.

`packages/codegen` is now the M6 pipeline rather than only its static bans: `rules.ts` (the
banned-API lint carried over from the first build), `surface.ts` (the platform's type surface,
emitted from the packages themselves), `prompt.ts`, `typecheck.ts` (an in-memory `tsc --noEmit`
over a bundle), `validate.ts`, `generate.ts` and `pipeline.ts` (the capped repair loop). It
stops at "these files are valid" — compilation and storage belong to whoever is about to store
the result — which is what lets the whole loop be tested against a scripted provider with no
credentials. `apps/runtime/scripts/generate-goof.ts` drives it end to end from a description,
and compiles the result through the real loader. What the model is actually sent, and which
file to edit to change it, is [The Generation Prompt](The%20Generation%20Prompt.md) — and
`generate-goof --print-prompt` dumps the real text for free, since four fifths of it is
generated from the packages and a bundle on disk.

## Decisions whose reasoning isn't obvious from the code

### The loader synthesizes its own entry points

`apps/runtime/src/goof/loader.ts` writes two files that no goof author ever sees:

- `__entry.ts` re-exports `start` from `logic.ts`, `initialState` from `state.ts`, and
  `controls` from `controls.ts`, so the platform gets all three from one compiled module while
  the authored bundle keeps exactly the shape the contract describes.
- `__view-entry.jsx` wraps `view.tsx` in a `mount(container, { audio })` that creates its own
  React root.

**Bundling is safe now**, unlike v1. That build needed `external: ["@goofs/primitives"]` because
inlining the package duplicated a module-level session registry. With capabilities passed in as
an argument there is no shared mutable module state to duplicate. Do not reintroduce a registry.

### The view chunk carries its own React

A view rendered by a *different* React instance than the one its components' hooks call into
breaks outright, and `SpeakingAvatar` uses hooks. So the chunk bundles React + ReactDOM (~195KB
minified, loaded once per OBS source) and owns its root. This also removes any need for an import
map or cross-origin module loading.

The same choice is what lets the **audio bridge be passed into `mount()`** rather than read off a
`window` global — the host installs it into the chunk's own module scope. React context cannot
cross the boundary for the same reason hooks can't.

### `suspend()` vs `stop()`

`GoofInstanceRuntime.stop()` persists `running = false`; `suspend()` tears down in memory and
leaves the flag alone. Process shutdown calls `suspend()`. Getting this backwards means a deploy
looks like the streamer stopping every goof, and boot comes back up with nothing running.

### State merge is shallow, top-level, and must stay that way

`GoofStateHandle.publish` does `{ ...current, ...patch }`. A published array *replaces* the array.
A deep merge would index-merge two arrays into a board that is neither the old one nor the new
one. This is the specific bug bingo exists to catch, and a flat-scalar goof could never surface it.

### Grid dispatch takes no special case

A grid press arrives as `"<gridId>:<cellId>"` — an id matching no declared descriptor. The
dispatch path deliberately does not require an id to have been declared; prefix handlers are how
a goof takes delivery of a control family. If you ever find yourself adding a lookup that rejects
undeclared ids, that is the closed-union mistake coming back.

### The overlay preview is the real overlay, in an iframe, at OBS's size

`OverlayPreview` loads `/overlay/{id}/{token}` — the same route OBS loads — rather than
rendering the state itself. A preview that re-renders state can agree with the panel while
disagreeing with the stream, which is the one failure a preview exists to prevent.

It is sized to a 1280×720 canvas and scaled with a transform, never stretched to the panel's
width. The overlay is responsive, so a frame allowed to size itself lays out to *that* width and
composes differently from the stream — the preview then disagrees with OBS while looking
perfectly fine.

It stays blank while the goof is stopped, and that is the platform being honest rather than a
missing feature: the manager compiles a bundle on start, so a stopped instance has no view chunk
to serve.

### The desk/rail split is one predicate, and the goof gets a say in it

`deskControls` and `settingControls` in `ActionDeck.tsx` are complements of a single
`belongsInRail` test. Written instead as two hand-maintained lists of kinds, an eighth control
kind lands in both halves and renders twice, or in neither and silently disappears. The hotkey
handler and the rendered tiles also derive their numbering from one exported helper, or pressing
`2` and clicking the second tile drift apart.

Placement was originally derived from kind alone — valued controls were assumed to be config and
sent to the rail. That is wrong for controls that *operate* a goof, and bingo's square editor is
what proved it: a text field renaming a square is not a setting, and it landed a tab away from
the board it edits. A kind cannot distinguish the two cases and only the goof knows, so the goof
says: a control carrying `group` renders on the desk in a titled block. `ControlBase.group` was
already in the contract as a "grouping hint for the panel" and had never been read by anything;
this is what it is for. Ungrouped controls keep the kind-based split.

### Chat filtering has a place to happen, and does nothing there

`FilteredChatSource` wraps the source handed to each instance's context; `resolveChatFilter`
returns a pass-through. The docs require content policy on ingestion for every goof that reads
chat, and that requirement previously had nowhere in the code to live.

A decorator rather than a method on `ChatSourceRouter`: the router is one per process, policy is
instance config, so they cannot be the same object. Wrapping the router still buys the property
that matters — every provider is filtered by construction, simulated chat included. `ChatFilter`
returns `ChatMessage | null` because a real policy needs both masking and refusal, and widening
that signature later means revisiting every filter written against it.

### A goof can write its own control values, not only read them

`controls.set(id, value)` persists a valued control exactly as a press does, and deliberately
does not dispatch that control's handler.

It exists because a control can *edit* something the goof also changes by other means. Bingo's
board is a textarea of one square per line, and it is also shuffled, resized and restored — with
values write-only from the streamer's side, the field would go on showing what was last typed
while the board said something else. The goof holds the truth, so the goof has to be able to
push it back.

Not dispatching is the load-bearing half: a handler that normalizes its own control is the
ordinary case rather than an exotic one — bingo's textarea handler pads or truncates to the
board's size and writes the result back — and dispatching on `set` would recurse forever.

The panel side needed one change to match: a committed field is keyed by its persisted value, so
a value the goof wrote lands in the box. Safe mid-typing, because the value only moves on commit.

### Stale control values are dropped on a version change, and only then

A valued control's value persists on the instance — that is the point, since a streamer's board
or threshold has to survive a restart and the gap between two streams. The cost is that a value
outlives its control: remove or rename one in a new bundle version and the value sits in the row
forever, invisible in the panel.

`pruneControlValues` drops exactly what the *previous* version declared and the new one does not,
at the moment an instance repins. Two exclusions are load-bearing:

- **Values from no manifest at all are left alone.** A goof may declare valued controls at
  runtime that appear in no manifest — a field per persona, a threshold per team — and those are
  the values a streamer would most resent losing. The platform cannot tell a runtime-invented id
  from a stale one, so it only acts on what two manifests disagree about.
- **Not pruned against whatever the goof last declared.** That looks equivalent and is not: a
  goof that declares a control conditionally, present in one mode and absent in another, would
  have the streamer's setting deleted by a mode switch.

Values left behind by versions that predate this rule are not reachable by it — both manifests
already agree they are gone. Two such keys on the bingo fixture were cleared by hand, against a
*stopped* instance: `teardown()` no-ops when an instance isn't running, so a stopped one cannot
flush its in-memory copy back over the edit. A running instance will, and `load()` reuses a
cached runtime object across stop/start, so the process has to come back up for a hand-edited
row to be read at all.

### Voice aliases, not vendor voice ids

A goof names a *role* (`voice: "spotlight"`); the streamer binds it to a concrete voice on their
instance (`goof_instances.voice_bindings`). Unbound aliases fall back to the provider's default
rather than failing — a config gap must not silence a live stream. This is what makes switching
speech vendors a rebind rather than a break.

Resolution happens at synthesis time, not queue time, so rebinding affects anything still pending.

### The browser harness owns a third goof, and it is not a third contract goof

`test/browser/fixtures/duet` voices two speakers at once. It is seeded *only* by the harness,
through the runtime's own `seedGoofBundle` rather than a lookalike, so a passing run cannot be
testing a seeding path the product does not use.

It exists because M4's second "done when" — two speakers voiced simultaneously animating
independently — had nothing in `goofs/` that could produce the condition. Spotlight speaks as one
speaker and mounts one avatar; bingo does not speak. The per-speaker analyser demux in
`OverlayAudio` was real code with no caller.

It does not weaken the two-goof rule and is not a candidate for joining it. That rule is about
the *platform* not being shaped like any one goof, and it is enforced by the contract harness
against spotlight and bingo. This is a fixture for one specific claim, and it lives with the test
that makes the claim.

**The load-bearing assertion is the one where a speaker stays still.** "Both avatars moved" is
satisfied by a single global amplitude fanned out to every subscriber — precisely the design the
per-speaker analysers replace — so the test voices alpha alone first and asserts bravo never
leaves rest. Confirmed by breaking it: collapsing `emit` into a fan-out over every listener set
makes bravo peak at 1.27 instead of 1.000, and the test says so by name.

### A voice binds to a vendor, not just to a voice id

`TTS_PROVIDER` used to select **one vendor for the whole process**, resolved once at boot and
handed to every instance of every goof. That was wrong, and the metering built just before it is
what made the wrongness legible: `provider` is recorded on every usage row and justified by
"rates differ per vendor" — but under a process-global provider every row in a deploy carried the
same value, so the column could not earn its place.

A `voiceBindings` entry is now `{ provider, voiceId }`. One goof can voice a cheap filler line on
one vendor and the punchline on another, because **which vendor is worth paying for is a
judgement per role**, not per deployment. Four things fall out that are worth knowing:

- **`TTS_PROVIDER` narrowed rather than died.** It is now the vendor an *unbound* voice falls
  back to. Nothing in an existing deployment has to change.
- **Failure isolation is free.** One vendor being down costs the roles bound to it, not every
  spoken line on the platform.
- **An unreachable vendor falls back rather than throwing.** A binding outlives the credentials
  it was made against; revoking a key must cost a different-sounding voice, not a silent stream.
  Same choice already made for an unbound alias, same reason.
- **`provider` on the binding is a plain string, not a union of vendor names.** It is stored on
  an instance and read by the panel, so a closed union would mean a schema change per vendor —
  the shape of mistake the first build made with its closed control union. The registry validates
  at synthesis time and degrades.

**No DDL migration**, because the column is JSON: the shape changed with no SQL change, and
`normalizeVoiceBindings` reads a bare string as "the default vendor, this voice" — which is
exactly what it meant when it was written. Bindings rewrite themselves the first time a streamer
saves one.

**The test harness now fakes two vendors, not one**, for precisely the reason the two contract
goofs exist: with a single provider in the registry, "resolves the bound vendor" and "uses the
only vendor there is" are observationally identical.

### Usage rows carry no foreign keys, and that is the whole design

`goof_usage_events` records the streamer, the instance and the definition as **plain columns**.
Every other table in the schema cascades from the streamer or the instance, which is right for
state and wrong for a financial record: deleting a goof would erase the evidence of what it
already spent, and re-adding it would come back with a clean slate. So the row carries every id
a bill could need at the moment it is written and outlives all three.

Three more choices in the same table are easy to get backwards:

- **`provider` is on every row and is not optional.** Rates differ per vendor, and switching TTS
  vendor here is a config rebind by design — so the moment a count that only knew "characters"
  starts mispricing is an expected event, not a hypothetical one. `model` is the provider-side
  SKU the rate actually hangs off: an LLM model id, or the concrete voice id for speech, since
  a vendor's premium voices are not priced like its ordinary ones.
- **The billed units stay apart** rather than collapsing into one `units` number. TTS bills
  characters; an LLM bills input and output at different rates, and a single total cannot be
  priced back out into them.
- **Written straight through, not coalesced like state.** The asymmetry is deliberate and is the
  mirror image of `persistence.ts`'s rule: state publishes at chat frequency and must be
  coalesced, while a metered call is already rate-limited by the speech channel budget and by
  how fast a vendor answers. There is nothing here worth batching, and a billing row lost to a
  crash costs more than the write it saved.

The totals the panel shows are read back from the table on every snapshot rather than tallied on
the runtime object. An in-memory counter passes every other test and silently resets to zero on
each deploy, which is the one failure mode a billing number may not have — there is a test that
restarts the platform and asserts exactly that.

### Only the browser knows when a line ends, so it is the browser that says so

The [contract dry-run](Contract%20Dry-Run.md)'s one blocking finding. `tts.speak` resolved on
dispatch and nothing anywhere knew when playback stopped — the channel hold was
`text.length / 14 chars-per-second`, an estimate whose own comment said why it was one. A goof
sequencing a cast could only sleep and hope, which is four catalog goofs (D&D, Endless Debate,
Garfield, Jokebot) that could not be built correctly.

`speak(text, { await: true })` resolves on playback end. Three things about how it landed:

**The socket became two-way, narrowly.** `OverlayEvent` is its own union rather than a member
of `RuntimeEvent`, because the direction is the point: it is untrusted browser input arriving
at a process that trusts its own events, and the two must not be confusable at a glance. It
carries one message type, validated by hand rather than cast. It also grants no authority —
the worst a forged `speechEnded` does is let a goof's next scripted line start early.

**It is a completion signal, not a success signal.** The promise settles on every path a line
can take: played out, superseded by a newer line for the same speaker, dropped from the queue,
refused by autoplay policy, failed at the vendor, or interrupted by the instance stopping. A
walker that hangs is worse than one that speaks over itself, and most of the test file is about
the unhappy paths for that reason. `await speak()` means *this line is over*, and says nothing
about whether anyone heard it.

**The estimate stayed.** The channel budget still frees on length, not on the real signal,
because the budget is a liveness mechanism: no Browser Source open, OBS closed, a page
reloading mid-line — in all three the signal never comes, and a channel held on it would go
permanently quiet. The real signal is used where a stall is survivable (an awaiting caller,
which has the estimate plus a grace period as its backstop) and not where it isn't.

### A goof declares the shape it wants as data, not as a schema object

The dry-run's third gap. `llm.complete` returns a string, and most of what the catalog's
model-driven goofs want from a model is not a string — the D&D cast needs a line *and* a damage
number, because the number drives durable state.

What that cost, precisely, is worth writing down because it is the argument for every primitive
on the context being high-level. A bundle had to prompt for JSON in prose, `JSON.parse` in a
`try`, hand-check each field, and invent a fallback — **once per call site**, with the same
shape stated three times inside each one: in the prompt string, in the `as` cast, and in the
`typeof` checks. Nothing relates those three. A repair round that adds a field to the prompt and
not to the checks compiles, lints, passes cross-file coherence — that check reads `controls.ts`
against `logic.ts` and `view.tsx` against `State`, and this is three claims inside one
expression in one file — and silently ignores the field forever.

`goof.llm.generateObject(prompt, shape)` takes the shape as a data literal:

```ts
const turn = await goof.llm.generateObject("What does Noodle do?", {
  line: "string", hpDelta: "number", mood: "smug|panicked|bored", note: "string?",
});
```

**Why a descriptor rather than the Zod schema the provider already takes.** Handing goofs a
`z.object({...})` would put a library's vocabulary inside the goof contract — the rule
`@goofs/llm` and `@goofs/tts` are under, one axis over — and would mean every generated bundle
imports zod and the model writes it correctly. `@goofs/goof-sdk` also has to stay
dependency-free, because browser view code imports it. A descriptor is a data literal, which is
what a model is best at emitting, and the conversion stops in `platform-primitives`.

Three things about how it landed:

**Inference is the load-bearing half.** `InferObject` turns the descriptor into the result type,
so `turn.hpDelta` is a `number` and `turn.mood` is the union of what was declared. A descriptor
that inferred `unknown` would have *moved* the hand-written validation rather than removed it,
and would leave M6's `tsc --noEmit` unable to relate what the model was asked for to what the
logic does with it. The type-level assertions in `test/schema.test.ts` are checked by
`pnpm typecheck` rather than at runtime, which is why that file has a function nothing calls.

**A pipe is mandatory in an enum.** `"smug|bored"` is an enum; `"strng"` is a compile error.
Allowing single-alternative enums would make a misspelled scalar into a schema that accepts only
the literal text `"strng"` — a goof that fails on every call for a reason nothing reports.

**One retry, then throw.** A model that answers off-shape usually answers in shape the second
time; absorbing that is the point, since the alternative is every goof inventing a fallback.
Two failures means a prompt that cannot be satisfied, and there is no value worth inventing —
a fabricated default is exactly what the old `catch` branch produced, and what put raw JSON on
stream. The retry is logged rather than silent.

The one thing this does not do is meter a failed call. A generation that threw still cost
tokens, and `LlmProvider` only reports usage on success — true of `complete` since M4, not
introduced here. Fixing it means the provider interface reporting usage on the error path.

### A goof's handler cannot take the process down any more

Found while building the above, and older than it. `GoofContext` handed goof callbacks straight
to the chat source and the control registry, so a handler that threw escaped into whatever was
calling it — and an `async` one that rejected became an unhandled rejection. Nothing anywhere
installs a process-level handler for those, and Node exits by default, so one goof's bad turn
would have taken down every goof for every streamer on the box.

It had never been stood on because no goof calls `goof.llm` at all, and every other primitive
either cannot fail or reports failures rather than throwing (`tts.speak` catches and calls
`onError`). `generateObject` throwing *by contract* is what made it urgent.

Goof callbacks are now wrapped where they cross into the platform — in `createGoofContext`,
which is the boundary itself, rather than at each call site. Contained, not swallowed: the
failure lands in the instance's log, which is the panel's error surface and M7's raw material.

### `stats` is a reserved name with nothing behind it

The same dry-run found that the viewer-count goofs cannot *declare* themselves: their whole
input is external and the only expressible declaration was `[]`, which is what bingo uses to
mean the opposite. So `"stats"` is now in `GoofCapability` — and `GoofContext` has no `stats`
namespace, deliberately. There is still no viewer-count provider to design against, and an
interface whose only implementation is a fake is how the first build shipped `selectedViewer`.

The name is worth reserving on its own because it is stored on every definition version: a
union that grows later means every bundle generated before then predates it. The namespace
arrives with *Only N people can watch this stream*, which forces its shape against a real API.

### A usage row names the voice the vendor billed, not the one we resolved

An unbound voice alias resolves to `undefined`, and the provider falls back to its own default.
That is correct for synthesis — a config gap must not silence a stream — and it is wrong for a
usage row, because the vendor still charged for a specific voice and vendors do not price their
voice tiers alike. `SpeechDirector` therefore meters `voiceId ?? provider.defaultVoiceId`.

Worth stating because the first version of this shipped the other way and looked fine: with no
bindings set — which is the default state of every instance — every Azure row recorded a null
model while Azure billed `en-US-AndrewMultilingualNeural`. Resolving it afterwards cannot work
either: the provider's default is configuration and moves, so a row priced later would be priced
against whatever the env var says then.

### Metering happens after the call, and it is wrapped

Two bugs are designed out here, and neither is obvious from the code.

**After, not before.** The LLM path used to meter `prompt.length` *before* dispatching, which
charged for calls that never happened and charged them in a unit nobody bills on: prompt
characters miss the system message entirely and are blind to the completion, which is the
expensive half. `@goofs/llm` now returns the vendor's own reported usage alongside the text —
that package is the only file allowed to see a vendor response, so it is the only place the real
counts exist. The goof still gets a plain string back; naming usage in the SDK would invite
generated code to reason about its own cost.

**Wrapped, because of where the callback runs.** `onMetered` fires inside `SpeechDirector.run`,
*before* the line is delivered and inside the try that reports synthesis failures. An exception
escaping there would drop the speech and then report the drop as "TTS failed" — a metering fault
silencing the stream and lying about the cause. Usage we could not record is worth a log line and
nothing more.

### `tokens.ts` must stay DOM-free

`@goofs/overlay-primitives/tokens` is imported by the Node runtime and by server components. The
one function that touches the DOM (`readNumericToken`) lives in `readToken.ts` for that reason.
The barrel (`.`) pulls in hook-using components and will break a server component — import the
`/tokens` subpath there.

### Migrations apply on database open

`createDb()` runs the drizzle migrator by default. After editing `schema.ts`, run
`pnpm --filter @goofs/db generate`; there is no separate setup step before `pnpm dev`.

### DeepSeek uses its own SDK package even though it is an OpenAI-compatible API

`createOpenAI({ baseURL: "https://api.deepseek.com" })` would have connected, and it is the
obvious move. `@ai-sdk/deepseek` is used instead, because the value of a vendor package is not
that it *connects* — it is that it knows where the compatibility stops:

- **Structured output.** `@ai-sdk/openai` sends `response_format: json_schema` and constrains
  decoding to the schema. DeepSeek does not honour that, so the DeepSeek package sends plain
  `json_object` and injects the schema into the system prompt instead. Pointed at the OpenAI
  client, `generateObject` would either be rejected or — worse — quietly ignored.
- **Cache accounting.** DeepSeek reports `prompt_cache_hit_tokens`, which the OpenAI usage
  mapping has no field for and drops. Since a usage row is a financial record that outlives the
  code, silently discarding the field that distinguishes a cached prompt from a fresh one is the
  kind of loss there is no going back and fixing.

The consequence worth carrying: **`generateObject` is not equally enforced across vendors.**
On Anthropic and OpenAI the schema constrains decoding, so a shape violation is nearly
impossible. On DeepSeek the schema is a request in a prompt, so well-formed JSON of the wrong
shape is a normal outcome and validation failure is a case callers must expect. Nothing is
retried inside `packages/llm` — retry and repair are platform policy per that package's contract
— but M6's repair loop should assume it will see this, and any goof reaching for
`llm.generateObject` on DeepSeek is one bad parse from an error it would never see on Anthropic.

The three parallel `Record<VendorName, …>` maps in `vendor.ts` collapsed into one `VENDORS`
table with this change. Three maps keyed by the same union is a shape that drifts the moment a
fourth vendor lands and only two of them get edited.

### `LLM_MODEL` is vendor-blind, deliberately, and that is a trap worth knowing

One deployment generates with one provider, so there is no `ANTHROPIC_MODEL`/`DEEPSEEK_MODEL`
split — `LLM_MODEL` overrides the default for whichever provider resolves, and it is not checked
against that vendor's catalogue. Switching `LLM_PROVIDER` therefore means clearing or changing
`LLM_MODEL` in the same edit, or the old vendor's model id is sent verbatim to the new one and
rejected at the first call. That failure is loud and names the model, which is why it is left as
a documented trap rather than fixed with config nobody needs: a per-vendor override would be
solving a case that does not exist yet. `packages/llm/test/providers.test.ts` asserts the
behaviour so the day it changes, it changes on purpose.

### Three defects in `TwitchChatSource`, found by reading rather than by running

The Twitch source was written early, typechecked, and never executed. Wiring it for a real
connection meant reading it against Twurple's actual source, which turned up three faults that
a first live run would have hit in order of increasing subtlety. Recorded here because all
three are invisible in a diff and none would have produced an error message.

**The token would never have refreshed.** The stored pair was handed to Twurple as
`expiresIn: null`, which reads as "this token does not expire" — `accessTokenIsExpired` returns
`false` when the expiry is unknown, so nothing would ever have triggered a refresh. A Twitch
user token lives about four hours. Chat would have worked through setup, through the first
segment, and gone silent mid-stream with nothing logged. It is now `expiresIn: 0`: already
expired, so the refresh happens at connect, and the rotated pair is persisted by the existing
`onRefresh` hook. That rotation is the other half of it — Twitch invalidates the old refresh
token on use, so a refresh whose result is not stored makes the *stored* credential invalid.

**Connecting twice delivered every message twice.** `connectLive` memoises the source with
`twitch ??=` and calls `connect()` on it; the old code built a second `EventSubWsListener`
without stopping the first. Both stayed subscribed, and each message reached each goof twice —
not as an obvious duplicate, but as two viewers saying the same thing, which is precisely what
a vote or a pool counts rather than de-duplicates. `connect()` now tears down first.

**`connect()` resolved before Twitch had agreed to anything.** It opened a socket, registered a
subscription and returned — so a missing scope or a revoked authorization failed *after* the
router had already swapped to live. The panel would show live chat and the goof would receive
nothing for the rest of the stream. `connect()` now waits for Twitch to confirm the
subscription and rejects with the reason if it does not.

The third one generalises past Twitch, and is why `twitch-probe` exists at all. LLM and TTS
degrade to a fixture, which is detectable by asking what answered. Chat degrades to *silence*,
and silence is what an idle channel looks like too. No amount of care in the source can
distinguish them from the inside; only connecting for real and checking that Twitch accepted
the subscription can. That is the probe's actual job — the message printing is secondary.

### Splitting `chat` into `chat:read` and `chat:send`

Found by a streamer, not by us, and that is the interesting part. Spotlight announced each pick
in the channel — `goofs/spotlight/logic.ts` called `goof.chat.send` on reroll — and the first
time it ran on a real channel the reaction was *why is it talking as me*. Nothing was
malfunctioning. The goof had always done it, the code was plainly visible, and the streamer had
no way to have known.

Three things had to be true at once for that to be invisible, and the split only fixes the
first:

1. **One `chat` capability covered both acts.** A goof that reads chat and a goof that posts
   under the streamer's account declared themselves identically, so the manifest could not
   express "reads, never speaks" and the panel could not show the difference. Now `chat:read`
   and `chat:send` are separate entries, and `context.ts` gates them separately.
2. **The Step 4 worked example omitted it.** The scenario list in
   [Goof Creation Flow](Goof%20Creation%20Flow.md#step-4--scenarios-in-the-streamers-language)
   is written for this exact goof, and the announcement was not among its five sentences — in
   the document whose entire purpose is showing a streamer what a goof will do before it does
   it. The omission has a shape worth remembering: every scenario that *was* listed describes
   something happening on the streamer's own screen, and the one that went missing is the only
   one where the goof acts outward. Corrected in place rather than quietly, with the rule that
   anything done under the streamer's identity gets its own sentence.
3. **`useCapability` warns; it does not block** — and the manifest is the bundle's own
   declaration, not a grant the streamer issues. This is unchanged and deliberate
   (`context.ts`, and the test named "warning does not withhold the capability"), but it means
   the split buys *honesty* rather than *consent*. A goof that declares `chat:send` still
   posts; a goof that declares nothing still posts, with a warning. The streamer-side grant is
   the real fix and is not built: it needs somewhere for a grant to live, a panel surface, and
   a decision about what a withheld capability does at the call site — a no-op is a lie to the
   goof, and a throw is a mid-stream crash.

**The announcement itself was then deleted**, which is worth separating from the split. The
streamer's answer to "should a goof be able to do this" was "not this goof, not this line" —
everything it announced was already on the overlay, so it was telling chat what the stream had
just shown them. The capability outlived the line that motivated it, which is the right way
round: spotlight now declares `["chat:read", "pool", "tts"]` and states in its own manifest why
`chat:send` is absent. The cost is that nothing in the contract set exercises `chat:send` any
more, so the Step 7 check it enables is itself unexercised until a goof genuinely wants to post.

`packages/platform-primitives/test/context.test.ts` gained "reading chat does not imply
permission to post as the streamer", which is the property the split exists for. The two
existing capability tests failed on the change, correctly — one declared `chat` and called
`send`, the other matched capability names with `\w+` and a colon is not a word character.

Worth stating plainly: this was a two-token type change that cost an afternoon of doc edits,
and the type change is the least valuable part. What mattered is that a streamer looked at
their own chat and asked a question the architecture had no answer to.

### The prompt is derived from the packages, not transcribed from them

`surface.ts` runs the TypeScript compiler over `@goofs/goof-sdk` and
`@goofs/overlay-primitives`, emits their declarations, and pastes those into the system prompt.
It never holds a copy of the contract.

A hand-written copy would be a second source of truth, and the failure it produces is the worst
kind available here: a model prompted with a stale surface writes bundles that are wrong in
exactly the way the prompt taught it to be, and the repair loop then spends its whole budget
arguing with `tsc` about a method the prompt promised exists. The prompt is the one artifact
that cannot be allowed to drift from the contract, because it is the only one nobody reads.

Declarations rather than source, because bodies are noise paid for by the token — but the
**doc comments come along**, and that is the point rather than a side effect. Most of what a
goof author has to get right is unstateable in a type: that `pickRandom` returning null is
ordinary rather than exceptional, that `publish` replaces an array instead of merging it, that
a voice name is a role the streamer binds and not a vendor's id. All of it is already written
next to the types it constrains, because a human reading those packages needed it too.

`@goofs/overlay-primitives` is therefore a dependency of `@goofs/codegen` — a React library
depended on by a Node package that never imports it. It is there to be located and read, and a
dependency edge is a more honest way to say that than joining a path from the repo root.

### Cross-file coherence is a module the compiler checks, not a pass that walks the AST

The plan called for "cross-file coherence checks — every declared control has a handler, every
field the view reads exists on `State`". `typecheck.ts` gets most of that class for free by
typechecking the bundle *together with the entry module the loader synthesizes around it*:

```ts
const _start: GoofStart<typeof initialState> = start;
const _controls: ControlDescriptor[] = controls;
const _capabilities: GoofCapabilityManifest = capabilities;
const _view: ComponentType<GoofViewProps<typeof initialState>> = View;
```

Four lines, and four failure modes become ordinary type errors: a missing or misnamed export,
controls that are not descriptors, logic written against a different state than `state.ts`
declares, and a view whose props disagree with that same state. The last one is "every field
the view reads exists on `State`", obtained structurally.

The first is the one worth the trouble. The loader reads `initialState ?? {}` and
`capabilities ?? []`, so a bundle that forgot its capability declaration loads *successfully*
and reads as "reaches for nothing" — the exact inversion the declaration exists to prevent.
Nothing else in the system would have said a word.

Two things follow. Whatever the loader synthesizes and this file synthesizes must stay the same
module, or validation stops describing what actually gets compiled. And errors reported against
`__platform-contract.ts` name a file the model did not write, so the prompt shows it and says
so: not yours to edit, still yours to fix.

### The pipeline stops at "valid", and that is where the package boundary is

`@goofs/codegen` generates, validates and repairs. It does not compile and does not store.
`compileBundle` imports code into the running process and is the precondition of storage, so it
belongs to whoever is about to store the thing — and keeping it out means the entire loop needs
no database, no cache directory, no credentials, and can therefore be tested on every commit
against a scripted provider. The generation pipeline is the part of this system most expensive
to test by running it for real, which is the argument for making everything around the model
free to test.

## Two constraints inherited from the first build

Both were re-verified against the current tree. They look like things a tidy-minded person would
"fix", and both fixes break the repo.

### Module resolution is `Bundler` everywhere, and relative imports are extensionless

`tsconfig.base.json` sets `moduleResolution: "Bundler"` and nothing overrides it; every package's
internal imports are extensionless (`./schema`, `./controls`).

Do not switch to `NodeNext`. It breaks in both directions:

- NodeNext requires explicit `.js` extensions on relative imports, which none of these packages
  use.
- Adding the extensions to satisfy it then breaks Next.js: Turbopack transpiles the workspace
  packages directly (`transpilePackages`) with its own resolver, which does not apply TypeScript's
  "`.js` resolves to `.ts`" convention — it looks for a literal `schema.js` and fails.

`Bundler` is the mode that matches what actually executes: `tsx` (runtime, dev and prod) and
Turbopack (web) are both lenient bundler-style resolvers, and `tsc` is only ever used for
typechecking, never to produce what runs.

### `apps/runtime` has no build step, and runs under `tsx` in "production"

`"start": "tsx src/index.ts"`, and the Dockerfile's `CMD` runs `tsx` too. This is deliberate, not
an unfinished shortcut.

The runtime imports workspace packages that ship TS source with no build step of their own —
their `main`/`exports` point straight at `.ts` files. `tsx`'s loader transpiles those
transparently, identically in dev and in the container, which is one code path instead of two. A
`tsc`-compiled `dist/` importing raw TS out of `node_modules` would not work without also giving
every package its own build step. Right tradeoff at single-streamer scale; revisit if this ever
needs to ship as a lean image.

## Traps that cost time here

- **The overlay's audio element was never in the document, and every line was silently
  dropped.** `OverlayAudio.play` built a detached `new Audio()`, and Chrome collects a detached
  media element while its `play()` promise is still pending — the promise rejects with
  *"The play() request was interrupted because the media was removed from the document"*. The
  `catch` around it reads every rejection as a refused autoplay and drops the line by design, so
  the failure had no symptom at all: no console error, no network failure, `AudioContext` in
  `running`, the audio file fetched and served correctly. Nothing distinguished it from working.
  The element is now appended to `document.body` (hidden, and removed again in `Channel.stop`).

  Two things kept this invisible for as long as it existed. The only TTS provider that had ever
  run was the silent one, so "no motion" was already the expected outcome and had a standing
  explanation. And the `catch` is deliberately quiet, which is right for autoplay refusal and
  wrong for everything else — worth remembering that it still cannot tell the two apart, so a
  future playback failure will look exactly like this one did.
- **The root `.env` was never loaded in local dev, by either app.** `apps/runtime/src/env.ts`
  imported `dotenv/config`, which reads `process.cwd()`, and turbo runs every task from its own
  package directory — so `pnpm dev` looked for `apps/runtime/.env`, found nothing, and fell
  through to the defaults in that file. Nothing reported it, because every var there has a
  fallback and the one that does not (`TTS_PROVIDER`) degrades to silence by design. That is the
  real reason TTS "had never run against a real account": credentials in the root file were
  invisible to the process that needed them, so setting `TTS_PROVIDER=azure` changed nothing.
  Docker was unaffected — `docker-compose.yml` passes `env_file: .env` — which is exactly what
  made it survive this long. Both apps now load `resolve(REPO_ROOT, ".env")` explicitly. For
  `apps/web` that has to happen in `next.config.ts` rather than in `src/lib/env.ts`: the env
  module is reached from Server Components and Turbopack will not resolve `dotenv` into that
  graph, while the config file is plain Node evaluated before the app starts.

  **Loading the file was only half of it, and the second half bites harder.** The root `.env`
  holds *relative* paths — `DATABASE_PATH=./data/goofs.db`, `TTS_AUDIO_DIR=./data/tts` — which
  are only meaningful from the repo root, and each process runs from its own package directory.
  Resolved against `process.cwd()`, the runtime opened `apps/runtime/data/goofs.db` while the
  web app opened `data/goofs.db`: two halves of one system, silently not sharing a database. The
  symptom is deeply misleading — the runtime logs that it seeded `inst-spotlight`, the API serves
  it, and every overlay and panel route 404s on it. Both apps now anchor relative config paths to
  the repo root. `TTS_AUDIO_DIR` is normalized in place in the runtime's `env.ts` because two
  independent readers derive it, one of them inside `@goofs/platform-primitives`; left relative
  it reaches `res.sendFile` as a 500 rather than as a wrong directory.

  The general shape, worth keeping: **fixing where config is read exposes every place that
  config was never actually applied.** All three of these were dormant behind the same bug, and
  each one surfaced only once the previous was fixed.

- **The compiled-bundle cache was keyed only by bundle hash**, which covers the goof's own files
  and nothing about how the platform compiles them. Adding the `capabilities` export to the
  synthesized entry silently reused every existing artifact, and the failure mode was the worst
  available: the stale artifact has no such export, `?? []` reads that as a *valid* declaration
  meaning "reaches for nothing", and a correctly-declared goof then warns about everything it
  does. Artifacts now live under `cacheRoot/<compiler fingerprint>/<bundle hash>`, the
  fingerprint derived from the entry sources themselves so it cannot be forgotten. The bundle
  hash is untouched — it is the dedup key, the version's identity and the overlay's chunk URL,
  and none of those should move because the platform changed how it builds.
- **Platform-derived columns on a version row go stale the same way.** `files` and `bundleHash`
  are immutable, but `controlsManifest` and `capabilities` are *derived* from them by whichever
  platform version compiled first — a cache, not user data. Seed now re-derives them when they
  disagree with a fresh compile, compared by value rather than gated on an `sdkVersion` bump,
  since making the repair depend on someone remembering to bump a constant reintroduces exactly
  the failure it exists to fix.
- **A goof's answer to a control is usually a re-declaration, so the panel cannot rely on push
  alone.** Bingo rebuilds its board and re-declares it, which means the marks live in the
  descriptor list rather than in anything the press returns. With the socket down, a press still
  reaches the runtime and still marks the square — and the panel sits there unmoved with no
  error, which reads as a broken control rather than a stale one. Two fixes, both needed: the
  panel resyncs after every successful dispatch, and a dead socket is now visible in the header
  instead of being something you find out about mid-segment. Worth remembering when adding any
  surface that renders declared state: push is the live channel, not the only one.
- **Next's dev server 403s `/_next/*` for any host it doesn't recognise, and `127.0.0.1` is
  one of them.** The harness originally addressed both servers by IP. The overlay page served
  200, rendered its server HTML, and then never hydrated — the blocked chunk is the client
  runtime — so the view chunk, which mounts from an effect, never loaded and the overlay was
  permanently empty. The only evidence was a 403 on a filename nobody was looking at. Use
  `localhost`; `allowedDevOrigins` is the other fix and needs a production config change to
  suit a test.
- **Next refuses to run two dev servers against one `distDir`, and getting the harness its own
  is three traps in a row.** *"Another next dev server is already running"* — the lock lives
  inside `.next`, so the browser harness cannot run at all on a machine with `pnpm dev` up
  unless it builds elsewhere. `distDir` must then be a **relative** path: Next resolves it
  inside the app directory, so pointing it at a temp dir quietly produces `apps/web/tmp/...`
  instead. And Next rewrites the tracked `next-env.d.ts` to name whichever `distDir` last ran,
  so a harness run leaves a checked-in file pointing at a directory only the tests build, and
  the next `pnpm typecheck` reads its types from there. The harness captures that file before
  starting and restores it in `stop()`.
- **esbuild's `keepNames` helper leaks into `page.evaluate`.** Playwright serializes the
  function to source, but it is *this repo's* source, already transpiled by `tsx` — and esbuild
  rewrites any function whose name would be lost into a call to its own `__name` helper, which
  stays behind in Node. The page dies with `ReferenceError: __name is not defined`, naming
  nothing in this codebase. Named function expressions do not dodge it. `test/browser` installs
  `globalThis.__name = (fn) => fn` per page via `addInitScript({ content })` — as a literal
  string, or it would need the helper it is defining.
- **The compiled view chunk inlines `@goofs/overlay-primitives`, and the cache key does not
  cover it.** `bundleHash` covers the goof's files; the compiler fingerprint covers the
  synthesized entries and `SDK_VERSION`. Editing a component in the graphics library invalidates
  neither, so `.goof-cache` serves a chunk built from the old component. The browser harness
  never hits this — it gets a fresh temp cache per run — but a dev iterating on
  `overlay-primitives` will, and it is the same failure shape as the fingerprint bug below.
- **`tsx watch` only watches `apps/runtime/src`.** Editing a bundle under `goofs/` does not
  restart the runtime, so a changed goof appears to have no effect. Touch a runtime source file.
- **CORS on `/tts/*` is load-bearing.** The overlay is served by Next on a different origin than
  the runtime. Without the header, `AnalyserNode` reads the cross-origin stream as pure silence —
  which presents as *audible speech with a motionless avatar and no error anywhere*.
- **The overlay route forces a transparent background** (`apps/web/src/app/overlay/layout.tsx`).
  The root layout paints an opaque panel background, which in OBS composites as a solid rectangle
  over gameplay.
- **Express 5 / path-to-regexp v8** cannot express `/view.:hash.mjs`. The view chunk route is
  `/instances/:id/view/:hash` with an explicit content type instead.
- **Next 16 route `params` are Promises** — `await params` in every handler and page.
- **`pkill -f "index.ts"` matches the agent's own shell** and kills the session. Kill by captured
  PID. This bit twice.
- **Check for a stale listener before trusting a port.** A leftover process on the port produced a
  boot log and an HTTP response from two *different* runtimes, which looked exactly like a config
  bug that did not exist.

## Verified for real vs. only written

Actually executed and observed, not merely typechecked:

- Full dry-mode loop: `!play` → pool → reroll → viewer selected → chat message → speech dispatched
  → WS push → REST snapshot agrees.
- **The same loop with nobody typing anything.** Against a real runtime process on a scratch
  database: `startAutoChatter` filled the spotlight goof's `!play` pool with all twelve cast
  members in four seconds, a reroll selected `sim-sir_yaps_a_lot`, and their generated line was
  spoken through Azure — no real viewer, no hand-typed message, no LLM key. A 200-message
  commanded burst put exactly twelve people in the pool, which is the pool's `userId` dedupe
  behaving under a stampede rather than a coincidence.
- **The LLM fallback chain, observed at boot:** with no `ANTHROPIC_API_KEY`, the runtime logs
  `anthropic is not configured — falling back to fixture` and reports `real: false` on the
  snapshot, which is what the panel renders rather than implying a model answered.
- **A real LLM vendor answering, through `llm-probe`** — DeepSeek, `real=true`, both call shapes
  in one run. `generateText` returned in 1.6s for 24 in / 29 out; `generateObject` returned in
  2.7s for 195 in / 139 out and satisfied a schema carrying a bounded integer, an enum, a
  `min(2)` array and a nested object. Two findings came out of it that reading the SDK source
  had only predicted:

  **The vendor resolved the model alias, and the usage row caught it.** We asked for
  `deepseek-chat` and were billed as `deepseek-v4-flash`. `usageOf` records
  `result.response.modelId` rather than the requested id for exactly this reason, and this is
  the first time that distinction has been anything but theoretical. Note the visible seam:
  `LlmProvider.model` — which the panel shows — says `deepseek-chat`, while the usage rows say
  `deepseek-v4-flash`. That is correct, since the two answer different questions ("what did you
  ask for" vs "what is billable"), but a panel that shows one and a bill computed from the other
  will look inconsistent to a streamer, and pricing is the layer that has to reconcile them.

  **The compatibility-mode warning fires, confirming the structured-output gap is real** and not
  an inference from reading the provider source: `AI SDK Warning (deepseek.chat /
  deepseek-chat): The feature "responseFormat JSON schema" is used in a compatibility mode. JSON
  response schema is injected into the system message.` It fires per call, so an M6 repair loop
  will emit it repeatedly; it is left on because the thing it warns about is a real difference in
  guarantee, not noise.
- **A goof generated from a sentence, against a real vendor — three runs, two models.** `generate-goof` was given bingo's own seed description, bingo being
  deliberately *not* the worked example in the prompt, with spotlight as the only example
  shown. Both runs converged in two rounds for about two cents each: round 1 failed on
  three missing-import errors the first time and on a `capabilities.ts` holding only a comment
  the second, round 2 validated both times, and both results compiled through the runtime's
  own `compileBundle`.

  Everything structural landed unprompted, both times: `capabilities: []`, controls re-declared
  on every change, `onPrefix` for the board, tokens-only in the view, content shipped empty.
  Those are the properties the contract exists to force and the ones the first build got wrong.

  **Neither bundle is a usable bingo, and the second is unusable for a different reason than
  the first.** Run 1 had no way to write the squares at all — the panel offered a size, a grid
  and a reset, with cells labelled `Cell 1`…`Cell 25` forever. That traced to a real hole in
  the prompt: the authoring rules said a goof should ship empty and never said it must declare
  the control the streamer fills it *with*, and the only worked example, spotlight, never
  demonstrates a control that edits goof-owned content. So the rule gained its missing half and
  run 2 changed exactly one variable.

  It worked, in the narrow sense. Run 2 declares an editor — pick a square, type text, apply —
  correctly `group`ed so the panel puts it on the desk. It is also worse in a new way: the
  grid it declares hardcodes `label: "Square N"` and never shows the streamer what they typed,
  so text goes into state and onto the overlay while the panel's board denies it exists. Run 1,
  for all its faults, at least rendered `cells[i] || "Cell N"`. Neither run writes the applied
  text back with `controls.set`, and both keep marks by index across a resize, which the
  hand-written bundle deliberately does not do because at a different width index 7 is a
  different square.

  **The lesson is not "the prompt needs another rule".** The hypothesis was right and the fix
  was causal — three controls became five, the affordance appeared — and the same area broke
  somewhere else immediately. Patching per observed failure is whack-a-mole against a surface
  with no edge, and each patch is a rule written from one sample. Nothing static can see any of
  these: they are the goof doing the wrong thing correctly, they typecheck, they lint, they
  load. This is the first-build failure restated in the new build — *it passed every check the
  system has while being unusable* — and it is the concrete case for
  [Goof Creation Flow](Goof%20Creation%20Flow.md)'s scenarios and generated tests being
  load-bearing rather than nice to have. The prompt's authoring-judgement section should grow
  from *failures a test caught*, which is what the Implementation Plan already says and what
  these two runs are the argument for.

  One thing the runs did fix outright: a repair round was being handed
  `File '/abs/path/to/packages/codegen/src/__bundle__/capabilities.ts' is not a module`,
  because the diagnostic scrubber only rewrote paths wrapped in `import(...)`. A bundle whose
  `capabilities.ts` holds only a comment is now reported against `./capabilities.ts`, and a
  test asserts no quoted absolute path reaches the model.

  **Run 3 changed the model, not the prompt, and the answer changed.** `deepseek-v4-pro` on
  the same description and the same fixed prompt came back **valid on the first round, no
  repair**, with both of flash's defects absent: one text control per square so the board is
  writable, `label: cell.label` on the grid so the panel shows what was typed, `controls.set`
  write-back in a `syncControls` helper, and a resize that clears the board rather than letting
  marks drift onto different squares. It also restructured the state from parallel
  `cells[]`/`marked[]` arrays into `board: { id, label, marked }[]`, which makes the desync it
  avoided structurally impossible. 13,450 in / 13,787 out — most of the output is reasoning
  tokens — and 272s against flash's ~30s.

  It has two faults of its own. **Resizing destroys every square the streamer wrote**, because
  it publishes a fresh `emptyBoard(size)`; the hand-written bundle deliberately keeps the text
  and clears only the marks, and going 5×5 → 6×6 here wipes twenty-five hand-written jokes.
  And `controls.ts` and `logic.ts` each carry their own copy of the control builder and of
  `SIZES`, where the hand-written bundle imports one from the other. Neither is visible to any
  check the pipeline has.

  So the question run 2 raised — prompt gap or model capability — is answerable: **both, and
  mostly the model.** The prompt fix was necessary, since it is what made flash grow an editor
  at all, and it was not sufficient. A model that could hold the whole contract got it right
  with no repair on the same words. That is worth knowing before any more effort goes into
  prompt rules: at n=1 per model it is not a reliability claim, but it does say the ceiling is
  not where flash put it.

  Nothing was run. All three compiled; none has started, been rehearsed, or had a single
  assertion made about whether it marks a square.
- Both goofs running concurrently on one platform; stopping one leaves the other untouched.
- Two instances of one definition with fully independent state.
- **A genuinely killed process** restarted and resumed only what was running, board still marked.
- Control dispatch and WS push over real HTTP against real processes.
- **The overlay reporting a line's end back up its socket**, in Chromium, asserted on every run
  of `pnpm test:browser` and verified to fail when the send is removed. The runtime's side of
  `{ await: true }` — including all five ways a line can end without playing out — is covered
  in-process by `apps/runtime/test/speech.test.ts`.
- One panel route and one overlay route serving entirely different goofs; wrong overlay token
  → 404 on both page and chunk.
- Bingo re-declaring its board pushed an updated 25-cell grid over WS.
- A theme override on one column restyled both goofs with both bundle hashes unchanged.
- View chunks compile, serve with the right content type, and import cleanly as ESM exporting
  `mount`.
- TTS provider selection: `TTS_PROVIDER=azure` changes the resolved provider with no code change.
- **`SpeakingAvatar` actually animating, in a real browser.** Headless Chromium over CDP against
  the dev servers with `TTS_PROVIDER=fixture`: one spoken line drove 180 samples of the avatar's
  inline transform, all 180 distinct, `scale` rising from 1.000 to 1.337 and lift from 0 to
  ~9px, with the audio element mid-playback at 9.0s of a 15.9s file. Bingo's board renders
  alongside with no errors, so the overlay host is still not TTS-shaped. The only console noise
  is `favicon.ico` 404ing and Chrome extension "disconnected port object" errors from the
  browser profile — neither is ours.

  This is the last thing M3 built that had never been observed working, and it did not work: see
  the detached-media-element trap below. It is now the cheapest check in the repo — no
  credentials, no spend — which is the whole reason the fixture provider exists.
- **Azure AI Speech against a real account.** One line synthesized in ~0.8s to a 24kHz mono MP3,
  15.9s long, mean -22.2dB and peaking at -2.4dB. Nothing in the call shape needed changing —
  the SSML body, the subscription-key header and the explicit output format were all right on
  the first real request, which is a better outcome than the file's own docstring predicted.
  `apps/runtime/scripts/tts-probe.ts` is what made the call and is kept for the next provider.
- **The audio-reactive path, automated and repeatable** — `pnpm test:browser`, ~20s, no
  credentials and no metered spend. Both real servers on OS-assigned ports against a scratch
  database with `TTS_PROVIDER=fixture`; three Playwright tests — two sampling avatar transforms
  every animation frame for two seconds a press, and one watching the frames the overlay sends
  back up its socket.

  Spotlight, one line: 122 frames, peak scale 1.251, 118 distinct transforms. Duet with alpha
  voiced alone: alpha 1.250, **bravo 1.000** — still, on the same frames. Duet with both voiced
  at once: alpha 1.300, bravo 1.239, 118 and 117 distinct, not frame-for-frame identical. That
  last one is M4's second "done when", met.

  **Verified by breaking things, which is the part worth trusting.** Collapsing `OverlayAudio.emit`
  into a fan-out over every listener set → the two-speaker test fails with bravo at 1.27.
  Removing the CORS grant from `/tts/*` → both tests fail at peak scale 1.000, which is the
  documented trap that presents as audible speech with a motionless avatar and no error anywhere.
  Removing the overlay's `speechEnded` send → the third test fails with no frames sent.

  **And one it does not catch deterministically, stated plainly:** reverting the
  detached-media-element fix leaves both tests green. Whether Chrome collects the element while
  `play()` is pending is a GC race, and headless Chromium did not lose it here. The tests assert
  the observable end state, so they fail whenever that bug actually fires — they are not a
  deterministic guard against the race itself. Anyone tempted to treat the harness as coverage
  for that specific bug should read this line first.
- **Two vendors offered and routed, in a real browser.** The harness run with `fixture` as the
  default and an Azure key present reports
  `providers: [azure, fixture], defaultProvider: fixture`; the Voices rail renders a vendor
  dropdown whose options read exactly `["azure", "fixture"]`; selecting one persists
  `{"spotlight":{"provider":"fixture","voiceId":""}}` and the next spoken line is metered against
  that vendor. No console or page errors. In-process, the contract harness additionally asserts
  a line routed to the *non-default* vendor with the usage row agreeing, and a binding naming a
  vendor that no longer resolves falling back instead of failing.

- **Metering, end to end through both real servers.** Spotlight driven to one spoken line with
  `TTS_PROVIDER=fixture`, then the control panel opened in headless Chromium at 1440px: the
  Setup rail's Spend section reads *"Speech — 29 characters over 1 line · Via fixture"*, which
  is exactly the length of the line that was spoken, and the snapshot the API served agrees
  (`{"tts":{"calls":1,"characters":29},"providers":["fixture"]}`). No console errors, no page
  errors, no failed requests.

  **Verified by breaking it, which is the part worth trusting.** Attributing a row to the
  definition instead of the instance fails 4 tests by name; attributing every row to one
  streamer fails the "two instances of one definition are billed separately" test; moving the
  LLM meter back *before* the call fails both LLM metering tests, one of which exists precisely
  because the old code billed for calls that never happened.

- **A real browser has now rendered both overlays** (headless Chromium via Playwright, 1280x720).
  Bingo's 25-square board and spotlight's avatar, name tag and subtitle all mount and paint; a
  square marked from the panel repaints the overlay over WS; no console errors, no page errors, no
  failed requests on either overlay.

  It had never worked before, and could not have: `res.sendFile` defaults to `dotfiles: "ignore"`,
  and the compiled cache lives in `.goof-cache`, so `/instances/:id/view/:hash` 404'd on every
  request and the dynamic import always failed. Fixed in `httpServer.ts` with `dotfiles: "allow"`.

  Two traps that cost time getting here. The view chunk 404s unless the instance is *running* —
  the manager only compiles on start and `viewChunkPath` reads that map, so a stopped goof's
  overlay cannot mount. And `/* webpackIgnore */` was suspected as the cause; it was not.
  Turbopack leaves a fully-dynamic import alone in dev and in build even without the hint;
  `turbopackIgnore` was added as belt-and-braces but changed no emitted output.

- **The plumbing pages in a real browser** (headless Chromium over CDP, 1440px). All six traces,
  the map, anatomy and boundaries render; the live wire page subscribes and rendered annotated
  `state` and `controls` frames produced by a real dispatch, and the raw dispatch form returned
  `handled: true` for `board:7` and `handled: false` for both `nonsense` and the bare declared
  grid id `board` — declared is not the same as handled, since a grid takes delivery by prefix.
- **The desk in a real browser** (headless Chromium over CDP, 1440px, against the dev servers).
  Bingo's 25 cells render and mark, pressing `1` fired Shuffle and the labels reordered, all
  three rail tabs render their own pane, and the preview iframe carries the token-gated overlay
  route at 1280×720 scaled to fit. No console errors and no page exceptions.
- **A control press with the runtime socket dead**, which is how the panel's worst failure was
  found — see the trap below. Stubbing only the `:4001` socket (Next's own HMR socket left
  alone, or hydration dies and the test proves nothing) reproduced it exactly: the press reached
  the runtime and marked the square, the panel showed nothing, and no error appeared anywhere.
  With the fix, the same probe marks the cell and shows the reconnecting banner.
- **Capability declarations, end to end in the running app.** Both goofs seeded new immutable
  versions when the fourth bundle file changed their hash, instances repinned with no special
  casing, and the stored declarations read back correctly. Stripping `tts` from spotlight's
  `capabilities.ts` produced exactly one warning across four spoken lines, delivered over WS to
  the panel's log section; restoring it silenced the warning and repinned back to the *existing*
  version rather than minting a new one, since the bytes — and so the hash — were identical
  again.

### The first live Twitch run

M1 had been open since the first build. It closed in one run, and the details are worth keeping
because they confirm two of the three defects above were real rather than theoretical.

```
token ok: login=arthurka_o expires_in=15764s scopes=[user:read:chat, user:write:chat]
[twitch] socket connected for arthurka_o
subscription confirmed by Twitch in 1231ms
  [twitch] Arthurka_O: test
ok: received 1 message(s) — the live read path works end to end
```

**`expires_in=15764s` is the defect-1 window, measured.** Four hours and twenty-two minutes.
Under the old `expiresIn: null` that is exactly how long live chat would have worked before
going silent with nothing logged — long enough to set up, start a stream, and lose chat partway
through the first segment. The number is not a guess about Twitch's token lifetime any more.

**The subscription took 1231ms to confirm.** That is time `connect()` previously returned
*during*, which is what made the old "resolved before Twitch agreed" defect reachable rather
than a race nobody would hit — over a second of window on every single connect.

**What the panel showing nothing turned out to mean.** Chat was arriving the whole time; the
message was `test`, and `goofs/spotlight/logic.ts` builds its pool from `!play` alone, so the
goof correctly ignored it. Worth recording as the shape of the confusion rather than the
incident: with a live source, "the goof did nothing" has one more candidate explanation than it
does in dry-mode, where the rehearsal cast only ever sends commands the goof reacts to. The
probe is what separated "chat is broken" from "chat is fine and the goof wasn't addressed" —
and it did so without touching the goof at all.

**Still unexercised: the write path.** `sendMessage` has never run against Twitch. It is behind
the probe's `--send` because it posts into a real channel that real viewers can read, and the
dropped-message branch (`ChatMessageDroppedError`, AutoMod and friends) is therefore also
unproven. Same standard as everything else in this section: written is not verified.

**Never run, and the honest gaps:**

- ~~**`TwitchChatSource`** against a live Twitch app~~ — **done**, see
  [the live run](#the-first-live-twitch-run). This was the oldest entry in this section.
- **`docker compose build`** — still never run.
- The codegen pipeline does not exist.

## How far the provider abstractions actually go

The docs were rewritten to say chat and stats are provider abstractions rather than "Twitch".
Chat mostly already was; stats does not exist at all. Worth stating precisely, because the two
look like one change and are not.

**The audit, as of M5.** Chat, TTS and LLM are all provider abstractions with a credential-free
stand-in each; pool is derived from chat and correctly not a provider; stats, polls and channel
points do not exist; and neither the clock nor randomness is abstracted at all. That last pair
is not a stylistic gap — `goofs/bingo/logic.ts` calls `Math.random()` and nothing bans it, so
goofs are non-deterministic by construction and a replayable rehearsal is impossible until
`random()` and `now()` are context methods with a lint rule behind them.

**Dry-mode is a property, not a feature, and that is the useful way to hold it.** Any capability
behind a provider abstraction gets rehearsal for free — bind the stand-in instead of the vendor
and nothing above notices. The corollary is the part worth remembering: *wherever rehearsal is
hard to build, an abstraction is missing*. Building M5 is what surfaced the LLM asymmetry below,
because dry-mode's own chatter was the caller that could not swap its provider.

**LLM: now real, and it was the last exception.** `platform-primitives/context.ts` imported
`llmGenerateText` at module scope while chat and TTS were both injected, so the LLM was the one
capability that could not be faked, swapped, or reasoned about from outside — and the one that
could not have survived the sandbox boundary the pass-it-in shape exists to make possible. It is
now `LlmProvider`, resolved once at boot and passed down like `TtsRegistry`, with a
deterministic `fixture` that ships as product. Every caller's `isLlmConfigured()` branch and its
private bank of canned fallbacks went away with it — a vendor check had no business in a chat
source. It stops one step short of `@goofs/tts`: a single provider rather than a registry,
because a *voice alias binds to a vendor* and nothing binds an LLM call to one yet. When
something does, it becomes `resolveLlmRegistry` and looks identical.

Three vendors now, not two: DeepSeek was added as the first test of whether "adding a provider
is a small file" was true, and it was — one entry in a table, one factory, five tests, no change
above `packages/llm` and none at the goof boundary. It also produced the first case where the
providers are *not* interchangeable to a caller: see the DeepSeek entry under decisions for why
`generateObject`'s schema is enforced on two of them and merely requested on the third.

**Stats and polls were deliberately not faked.** The obvious move during M5 was "do for stats
what we did for chat", and it was declined: stats has no real provider either, so the fake would
have been the only implementation of an interface designed against nothing — which is exactly
how the first build shipped `selectedViewer`. Chat and TTS earned their abstractions by having
two real implementations each. Stats arrives with *Only N people can watch this stream*, which
forces the shape honestly, and the catalog already constrains it: a threshold with direction and
hysteresis, not a raw number.

**Chat, at the goof boundary: real.** `ChatMessage` is normalized and carries no vendor's
vocabulary, `ChatSource` is implemented by both the simulated and the Twitch source, and
`GoofContext.chat` is fed by the router, so nothing generated can tell — or branch on — what
*kind* of provider is bound. The contract harness greps for vendor vocabulary outside
`packages/llm` and `packages/tts` and finds none. Adding a provider needs no goof change and no
contract change.

**A message now says which connection delivered it**, because a streamer live on two platforms
makes "one chat versus the other" worth building and origin is the content of that bit.
`ChatMessage.source` is `{ id, label }`: an opaque id to group by, a label to render. The split
is the point — a goof that matches the id against `"twitch"` is unswappable in exactly the way
the abstraction exists to prevent, while one that groups by whatever ids arrive is
"whichever sources are connected, in competition" and works for any pair.

Two things fall out of that and are easy to get backwards:

- **The simulator wears the identity of what it replaces.** `SimulatedChatSource` takes an
  identity; `index.ts` hands it `TWITCH_SOURCE`. A simulator that announced itself would hand
  generated code a way to detect it is being rehearsed, which is the one thing dry-mode may not
  do. `REHEARSAL_SOURCE` is only the fallback for standing in for nothing.
- **Rehearsing a versus goof means two simulated sources**, not two live platforms. Nobody
  multi-streams to two services to try a bit out, which is why the identity is a constructor
  argument rather than a constant.

The field landed now, ahead of any multi-source plumbing, for the same reason the capability
declaration did: the goof-facing contract is the expensive thing to change once bundles are
generated and stored, and this is the cheapest it will ever be.

**Chat, at the selection layer: still one source at a time, and Twitch-shaped.** The router
binds one active source; `ChatMode` is `"dry" | "live"`; the panel renders that as a two-button
segment; `connectLive` in `apps/runtime/src/index.ts` constructs a `TwitchChatSource`
specifically. So "adding YouTube is a new `ChatSource` implementation and nothing else" is true
of the *contract* and not yet true of the *plumbing*, and a goof can carry a source identity
today but can only ever receive one of them.

Multi-source turns the router from a switch into a fan-in over N bound sources, replaces the
mode binary with a set of connections each of which is real or simulated, and grows per-
connection panel controls. Two smaller things to remember when it lands: the viewer pool is
keyed by `userId`, which is only unique *within* a source, and the chat filter is per instance
where it may want to be per connection, since platforms differ in what they require.

Deliberately not generalized yet. A provider registry designed against exactly one real provider
would be guessing, and it is the same trap as the first build's: with one implementation,
"correctly generic" and "hardcoded" are indistinguishable. That one provider has now actually
connected, which strengthens rather than weakens the argument — what a second provider would
need is still unknown, and now there is a working first one to design the second against when
it arrives. The
seam that would be expensive to retrofit (the goof-facing contract) is already right; the part
still shaped like Twitch is a small amount of platform plumbing, and the honest trigger for
changing it is a second real provider, not a doc sentence.

**Stats: absent.** `stats` is in `GoofCapability` (`chat:read | chat:send | pool | tts | llm |
stats`) as a reserved name only — there is no `stats` namespace on `GoofContext`, no provider
interface, and no viewer-count source behind it. This is not a leak to clean up, it is a
capability nobody has built. The Implementation Plan already schedules it: *Only N people can
watch this stream* is named as the first post-MVP goof precisely because it forces a second data
source into the contract, which is the gap bingo structurally cannot reveal. The catalog now
sharpens what it needs — a threshold with direction and hysteresis, not a raw number, since the
same primitive with the comparison flipped is two entirely different bits.

## Known incomplete, deliberately

- **Dry-mode's generated chatter is still attributed to nobody**, but it is no longer silently
  expensive. The call belongs to the rehearsal harness rather than to any one goof, so there is
  no instance to bill it to, and charging it to whichever goof happens to be open would
  overstate that goof's cost — so the usage is returned by `generateObject` and dropped. Three
  things now bound the damage that reasoning used to leave open: with no key configured the
  provider is the fixture, so the default case costs nothing at all; lines are generated one
  batch of eight per call rather than one per message; and the panel names the provider and
  says whether it is real, so a streamer rehearsing against a paid vendor can see that they
  are. Platform-level spend still wants its own attribution.
- **Rehearsal speech is real speech, and that is deliberate.** With Azure credentials present,
  running the cast against the spotlight goof calls Azure — the probe that verified M5 spent 62
  characters. Faking TTS in rehearsal would mean the one thing a streamer most wants to
  rehearse, *how the voice sounds*, is the one thing rehearsal cannot show. The cost is visible
  in the panel's usage tally like any other, and `TTS_PROVIDER=fixture` is there for anyone who
  wants motion without spend.
- **Nothing prices a usage row.** The table records raw quantities and the panel shows them as
  raw quantities, because the token conversion rates are an open question in
  [Business Model](Business%20Model.md) — a placeholder currency figure on a streamer's screen
  would be believed. Pricing is a layer above this, and it can read history because the vendor
  and the SKU are on every row.
- **`goof_usage_events` grows without bound**, like generation attempts, and is prunable the
  same way: aggregate to a period and drop the detail once that period is billed.
- **Chat filtering filters nothing.** The seam is wired into every instance and does the one
  thing a pass-through does. The bet is that Twitch already drops the worst of it channel-side,
  which is a reasonable first implementation and not a verified fact. What is missing above the
  filter is the config: policy is meant to be per-instance and streamer-configured, and there is
  no column, no panel surface, and no default policy to configure. `resolveChatFilter` already
  takes the instance id, so that work lands in one function.
- Auth is one seeded streamer from env config. The control panel is reachable by anyone who can
  reach the box. Fine for a self-dogfooded MVP, not past that.
- **`/api/uploads` is an unauthenticated write-to-disk endpoint.** It validates content type,
  caps each file at 8MB, randomises the filename, and now refuses with 507 once the uploads
  directory passes 500MB. That ceiling bounds the damage; it does not close the hole. Anyone who
  can reach the box can still fill 500MB, and the real fix is the auth layer above, not a tighter
  cap here.
- **Two of the three LLM vendors have still never answered a real call.** DeepSeek has, and the
  path it exercised is shared — resolution, both call shapes, usage mapping, metering — so what
  is left unproven for Anthropic and OpenAI is narrower than it was: their own auth, their own
  model ids, and their own structured-output behaviour, which is precisely the axis the three
  differ on. `pnpm --filter @goofs/runtime llm-probe` closes each one the same way it closed
  DeepSeek.
- **The fixture's schema coverage is bounded and now known to be so.** It honours `minimum`,
  `maximum`, exclusive bounds on both integers and floats, `minItems`/`maxItems`, and
  `minLength`/`maxLength`. It does *not* honour string formats — `z.string().email()` or
  `.uuid()` gets a chat line and throws on `safeParse`. Left unbuilt because no caller declares
  one, but it is the next hole of the same kind. Worth knowing that `maximum` was silently
  unhandled until `llm-probe` asked for the shape a real goof would declare (`min(2).max(8)`),
  which is an argument for the probe existing rather than a footnote: a fixture that fails on
  ordinary schemas fails in CI, on the free path, at M6, for reasons that look like the model's
  fault.
- **`llm.generateObject` has no caller in a shipped bundle.** Neither contract goof uses a model
  at all — spotlight is static by design and bingo declares `[]` — so the primitive is exercised
  only by tests. They do drive it through the real context against the real fixture provider,
  which is more than the per-speaker analyser demux had before `duet` existed, but it is not a
  goof. The first bundle to use it will be a generated one at M6, which is the wrong time to
  find out something is off.
- **A failed generation is not metered.** It cost tokens and no row records it, because
  `LlmProvider` reports usage only on success. Pre-existing — `complete` has had this since M4 —
  and now slightly likelier, since `generateObject` retries once. The fix is usage on the error
  path in the provider interface.
- **The generation pipeline has no attribution, no storage, and no way in but a CLI.** Every
  call `generate-goof` makes is unbilled — `goofInstanceId` is not nullable, and there is no
  instance yet when the tokens are spent — so the pipeline is the largest unmetered spender in
  the system. The [creation flow](Goof%20Creation%20Flow.md) lists it early in dependency order
  for that reason. A validated bundle is written to disk and nothing writes it to the database,
  so nothing can run a generated goof yet without seeding it by hand.
- **Validation says a bundle is well-formed, never that it is right.** It typechecks, lints and
  loads; whether it does what the streamer asked is unchecked, and the first real run produced a
  bingo board with no way to write the squares on it. Generated tests are the answer and they do
  not exist yet.
- **Nothing measures whether the prompt is any good.** One vendor, one worked example, two goofs
  it was written against, and no record of what was asked or how it went — the request log the
  creation flow calls for is what would turn "it worked on bingo" into something with an error
  rate. Until then, the authoring-judgement section of the prompt is written from the two
  hand-written bundles and the docs, not from failures, which the Implementation Plan explicitly
  warns is the weaker source.
- No sandboxing of generated code. Explicitly out of MVP scope; the capability-passing contract is
  what keeps it a swap rather than a rewrite.

## Suggested next steps

M6 is open and the headless pipeline works. What it needs next, roughly in the order the
[creation flow](Goof%20Creation%20Flow.md) needs it:

1. **Generated tests, and a runner for them.** The first real generation produced a bingo board
   with no way to write the squares on it — well-formed, compiling, and wrong. That class is
   invisible to every check that exists, and `logic.test.ts` as an optional bundle file is what
   the flow already specifies to catch it. It also drags in the determinism fix
   (`goof.random()`/`goof.now()`), which is the one thing that keeps a generated test from
   being flaky inside a capped repair loop, and nothing else cares about it.
2. **Pre-install usage attribution.** `goofInstanceId` nullable, rows gain a definition and keep
   the streamer, usage reported on the error path. Until this lands, every token the pipeline
   spends is unbilled, and the repair loop is what makes that expensive.
3. **Storage**: write a validated bundle as a definition version and auto-create an instance, so
   a generated goof can be rehearsed without being seeded by hand. `seedGoofBundle` already does
   every part of this except being reachable from anywhere but a fixture list.
4. **The three screens** — describe, scenarios, escalation — and the triage call in front of
   them. The pipeline is what they drive; there is nothing to design against until it works,
   and now it does.
5. **The request log**, cheap and worth having before volume rather than after: every
   description with its verdict, its definition and its outcome. It is the only thing that will
   ever say whether a prompt change helped.

Still open from before, unchanged:

- `docker compose build` once, before assuming the deploy path works. It has never run.
- The Twitch write path (`sendMessage`) is unexercised; `twitch-probe --send` posts into a real
  channel and nobody has opted in.

## The rule, restated

Nothing goof-specific in a shared package; no vendor's vocabulary outside `packages/llm` and
`packages/tts`. Both are checked mechanically by the harness
(`apps/runtime/test/contract.test.ts`), and both scans strip comments first — explaining *why* a
boundary exists, including by naming the goofs that stress it, is what those comments are for.

Two structurally different goofs run at all times. With one goof, "correctly generic" and
"hardcoded to this goof" are observationally identical, which is exactly how the first build
passed every milestone while being wrong.
