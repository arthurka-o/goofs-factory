# Rehearsal — how a streamer tests a goof before going live

> Status of the build is in [STATUS.md](STATUS.md) (M5). This doc is the **design and the
> plan**; once each phase lands, its rationale moves into code comments the way everything else
> in this repo does, and the corresponding section here shrinks to a pointer.
>
> **Phases 1 and 2 are built.** Phase 3 — streamer-authored takes — is **deferred** (see the
> Phase 3 section): the call is that LLM-written takes are enough *if they are the situations a
> streamer wants to watch*, so the current work is take quality, not an authoring UI. When the
> generated takes are verified good against a real generated goof, the built parts of this doc
> move to [`docs/archive/`](archive/) and STATUS.md's M5 line is the entry point.

## What rehearsal is for

A goof is model-built and can be wrong. Before it goes on a real stream the streamer needs to
answer two different questions, and the old design served neither well:

| Question | Needs | The old "fabricated cast" gave |
|---|---|---|
| *Does the overlay look right in the states this goof can reach?* | to **watch** specific situations play out | random LLM chatter — no control over what happens |
| *Does the logic do the right thing?* | **exact** inputs, **exact** expected outcome, replay identically | nothing — you can't assert on ambient chat |

The old model optimised for "make the feed look busy," which is the cheap part, and paid a real
LLM vendor for it on a `setInterval`.

## The model: three things

### 1. Takes — the primary tool

A **take** is a deterministic, replayable situation: a scripted sequence of viewer messages,
streamer presses and time passing, played from a clean slate **one observable moment at a
time** while the streamer watches the real overlay. Examples: *"the empty case"*, *"a contested
vote — the room splits"*, *"a join stampede"*, *"the same viewer plays twice"*.

**A take is a `logic.test.ts` case, replayed against the streamer's real running instance.**
This is the whole idea and the whole saving.

Every generated goof already ships `logic.test.ts` — a list of `GoofTestCase`s, each one a
script of `test.say()`, `test.press()`, `test.advance()` calls plus `test.assert()`s, each
**named by the scenario it demonstrates** (*"Rerolling before anyone has joined does
nothing"*). Playing a take:

1. **resets the instance** (`resetState()` — an operation that already exists, with its own
   control and guide entry) so the case starts from the `initialState` it was written against;
2. **runs `case.run(adapter)`** where `adapter` is a `GoofTest` whose methods drive the *live*
   instance — `say()` → `simulated.inject()`, `press()` → `runtime.dispatchControl()`,
   `state()`/`pool()` → the runtime's own accessors;
3. **waits a real beat between steps** so a human can watch, and streams each step + each
   assertion result to the panel.

The goof runs **exactly as it runs live** — real overlay, real TTS, real everything — because
it *is* the live instance. Nothing is stubbed. There is no isolated session and no second goof:
the abstractions to feed fake chat (`simulated.inject`) and to get back to a known state
(`resetState`) already exist, and that is all a take needs.

**No new data model, no second authoring path, no harness fork.** The cases the pipeline
already writes *are* the takes. Reuse is the `GoofTestCase` type and the case code; the adapter
is a small piece of runtime glue.

Deleted with this: the whole fabricated-cast machinery (auto-chatter, the LLM refill loop,
bursts as a live control).

### 2. Filler — ambient motion only

A dumb on/off toggle. When on, canned lines from a small fixed pool drip into simulated chat at
a fixed rate so the panel isn't frozen while the streamer eyeballs the overlay. **No LLM, no
cost, no pool joins.** It tests nothing and doesn't pretend to.

### 3. Manual inject — unchanged

The compose box in the chat panel. Send one specific message as a named fake viewer. For "let
me try exactly this weird thing."

## Architecture

### Playing a take — against the real instance

A `TakePlayer` in the runtime takes a compiled `GoofTestCase` (already available on every
running instance — `compileBundle()` returns `.tests`) and a live `GoofInstanceRuntime`, and
runs `case.run(adapter)`. The adapter is a `GoofTest` backed by the runtime:

| `GoofTest` method | backed by |
|---|---|
| `say(text, from)` | `simulated.inject(from, text)` — reaches the goof through its own router |
| `press(id, value)` | `runtime.dispatchControl(id, value)` |
| `state()`, `controls()`, `pool()` | the runtime's existing accessors |
| `spoken()` | speech events collected for the take's duration |
| `advance(ms)` | a clock offset the runtime applies to `now()`, plus a short real pause |
| `random([…])`, `llm([…])` | draws/answers the runtime pins for the take's duration |
| `assert`, `assertEqual` | recorded and streamed; a failure ends that take, as in CI |

New runtime surface, all small: an overridable `now`/`random` on `GoofInstanceRuntime` (the
context already accepts `now?`/`random?` as optional deps — the instance just doesn't pass them
yet), a speech-event tap, and the `TakePlayer` itself. Runs **in the runtime process** — the
bundle is already stored and already passed its tests, so the child-process isolation
`runBundleTests` needs for fresh model output doesn't apply.

**No isolation, no ephemeral session, no preview swap.** The take drives the real instance;
the real overlay renders it (in the preview, and in OBS if it happens to be connected — which
in Test mode is fine and arguably the point). `resetState()` before each take is what keeps it
deterministic; the panel notes once that playing a take clears the current pool.

### Pacing and stepping

A test case is `await`-driven code, and `LiveGoofTest` controls **when each `await`
resolves** — that is the entire pacing mechanism. Every `say` / `press` / `advance` is a step;
`random` / `llm` / `assert*` are not (nothing to see) and fold into the adjacent step.

- **Auto** — after firing a step, wait until the goof goes idle again (its TTS line finished,
  its state stopped changing) plus a small margin, then resolve. A four-second spoken line
  paces itself; a silent state change gets ~1s.
- **Step** — the `await` resolves only when the streamer presses **Next**. One overlay moment
  per click.

No rewind (you can't un-run a live goof): stepping is forward-only, plus **Restart** and
**Restart → fast-forward to step N** (reset, replay 1..N−1 with pacing off, then pause).

Per-`await` granularity is the Phase 1 default. **Phase 2 landed it** (`GoofTest.beat`): a case
written with `test.beat("the pool now has three viewers")` markers paces beat to beat — a no-op
in CI, a labelled pause point in a take — and the pipeline is prompted to place them where a
human would look and to let mechanical loops run between them. Cases with no `beat()` fall back
to per-step pacing, collapsing a run of identical consecutive actions. Rationale is now in
`packages/goof-sdk/src/testing.ts` and `apps/runtime/src/goof/takePlayer.ts`.

### The chat feed

The panel's `TwitchChat` feed is a fixed sample today because the socket never carried chat.
Rehearsal needs the feed to be real (take messages, filler, injects), so a `chat` `RuntimeEvent`
gets added to the push — useful for live chat too.

## Naming

- **take** — the playable unit, user-facing. Maps 1:1 to a `logic.test.ts` case. "Play a
  take", later "record a take".
- **filler** — the ambient-chatter toggle.
- **scenario** — unchanged: the prose sentence a take demonstrates. A take's name *is* its
  scenario.

Internally a take is a `GoofTestCase`; no new type unless play/stop needs a handle, in which
case it's the case's index in the compiled bundle.

## What gets deleted

Nothing of the old rehearsal system survives that isn't used.

- `SimulatedChatSource`: `startAutoChatter`, `stopAutoChatter`, `AutoChatterOptions`, `refill`,
  `buffer`/`refilling`/`tick`, `joined`/`nextJoin`/`step`, `burst`, `BATCH_SIZE`, the
  `@goofs/llm` and `zod` imports, the `poolCommands` dep. Left: `inject`, a small filler
  rotation, the cast names.
- `index.ts`: the `createFixtureProvider()` wired into `simulated`, the `poolCommands`
  closure, the `rehearsal.generation` closure.
- `PlatformAction`: `startAutoChatter`, `stopAutoChatter`, `burstChat` removed; `playTake`,
  `stopTake`, `takeStep`, `setFiller` added.
- `httpServer.ts`: those three cases and the definition-description lookup they did.
- `InstanceSnapshot.rehearsal`: `{ autoChatter, castSize, generation }` → `{ filler, takes:
  { index, name }[], playing: { index, name } | null }`. Live playback progress (current step,
  assertion results) rides a new `take` `RuntimeEvent`, not the snapshot.
- `apps/runtime/test/rehearsal.test.ts` rewritten around takes; `harness.ts` rehearsal dep +
  simulated wiring updated.
- Web: `CastControls` (rate, burst, per-command burst, provenance line) deleted; replaced by a
  take list (play / step / stop, assertion ticks) + filler toggle.
- Guide entry `cast` → `take`; `docs/STATUS.md` M5 + the "Rehearsal chat is fixture-only"
  known-incomplete note replaced.

## Phases

### Phase 1 — the core, existing takes

1. `@goofs/types`: `PlatformAction` (`playTake`/`stopTake`/`setFiller` in, auto-chatter/burst
   out) + `InstanceSnapshot.rehearsal` reshape; `chat` `RuntimeEvent`.
2. `apps/runtime`:
   - `GoofInstanceRuntime`: overridable `now`/`random`, a speech tap, `dispatchControl`
     already there; expose `initialState`/`tests` from its compiled bundle.
   - `LiveGoofTest` adapter + `TakePlayer`; `manager` methods `playTake` / `stopTake`,
     progress streamed over the instance's existing WS channel.
   - `SimulatedChatSource` gutted to `inject` + `startFiller`/`stopFiller` (canned rotation);
     `@goofs/llm`, `zod`, `poolCommands` dep gone. `index.ts` wiring trimmed.
   - `httpServer` action cases; push `chat` events from the per-instance router.
3. `apps/web`:
   - `TwitchChat`: real feed from the `chat` push; take list (play / stop, red-green ticks);
     filler toggle; keep compose. `CastControls` deleted.
   - a one-time note that playing a take resets goof state.
4. `contract.test.ts`, `chatMode.test.ts` updated. STATUS.md, guide, memory.

### Phase 2 — the pipeline owns takes — **landed**

`GoofTest.beat(label)` is the pacing unit; `GoofTestCase.demonstrates` tags a case with the
approved sentence it shows. Both are no-ops under `runGoofTests` and change no assertion. The
tests prompt (`renderWatchableGuidance` in `packages/codegen/src/prompt.ts`) asks for beats at
the moments worth watching, for mechanical loops to run between them, and for a `demonstrates`
number on each one-sentence case; `reviseTests` carries the markers through a revision. The
worked example (`goofs/spotlight/logic.test.ts`) shows the shape. **Not yet run against a real
generated goof** — the pipeline is prompted for it but no vendor has written a beat-paced file.

### Phase 3 — the streamer authors takes — **deferred**

Recording injects/presses/waits into a new `logic.test.ts` case, editing an existing take's
steps, replaying a slice of real chat. **Not being built.** The decision (2026-09-03): a
streamer-authored take is a lot of surface — a structured step model, a recorder, an editor, and
an LLM pass to turn a recording into an asserted case through the revision path — for a need
that a good *generated* take set covers. The observed problem was not "streamers can't write
takes", it was "the generated takes are empty/repeat/restart checks nobody wants to watch". So:

### Take quality — the actual work

Every approved scenario becomes one `logic.test.ts` case and every case is a take, so the take
list is only as good as the scenario list. Two prompt rules, both landed 2026-09-03:

- **Scenarios lead with the signature moment.** `buildScenariosPrompt`
  (`packages/codegen/src/scenarios.ts`) asks for the first two or three sentences to be what a
  viewer sees when the goof does its thing, and the empty/repeat/restart trio *after* them,
  phrased as checks rather than the show.
- **The first case is the headline take.** `renderWatchableGuidance`
  (`packages/codegen/src/prompt.ts`, used by both the tests call and the revise-tests call)
  asks for case one to play the signature moment start to finish with two or more
  `test.beat(...)` markers, and the edge-case cases to stay lean and last.

The panel reads the beat count back per take (`InstanceSnapshot.rehearsal.takes[].beats`, set in
`GoofManager.rehearsalState`) and features the takes with two or more beats, folding the rest
into a "quick checks" disclosure. The spotlight worked example
(`goofs/spotlight/logic.test.ts`) is ordered to match — headline first, empty-pool check last —
because that file is pasted into the generation prompt as the example.

Unverified: no goof generated through the web path has been rehearsed under these rules yet.
`tests-probe` flags a run whose case one has under two beats.

## Open questions

- **Idle detection.** Auto pacing waits for the goof to "go idle". First cut: settle
  microtasks, then wait on the last speech line's `speechEnded` (or its duration estimate),
  then a fixed margin. Good enough; tighten if it feels off.
- **Bursts.** ~~A case that does `for (i<200) say()` is 200 steps.~~ Fixed: `beat()` paces a
  case beat to beat so a loop between two beats is one pause, and a no-beat case collapses a run
  of identical consecutive actions into one step.
- **TTS cost.** Real TTS in a take is metered. Intended (the streamer wants to hear it) and far
  cheaper than the old always-on LLM chatter, but a "mute TTS during takes" toggle may be worth
  it later.
- **Takes for pre-`logic.test.ts` goofs.** Old generated goofs without a test file get filler +
  inject only. Acceptable.
