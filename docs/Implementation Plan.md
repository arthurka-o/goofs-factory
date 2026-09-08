MVP implementation plan for the goof described in [MVP](MVP.md): a randomly chosen Twitch
viewer gets TTS + audio-reactive presence on stream.

**Scope of this document.** It holds the decisions that live nowhere else: **the stack and why
each piece was chosen**, **how generated code is stored**, **the milestone "done when"
definitions**, and **the scaling bottlenecks worth building for now**.

It deliberately does *not* restate:

| For | Read |
|---|---|
| The platform/goof ownership boundary, capability passing, dry-mode, the security model, definitions vs instances | [Architecture](Architecture.md) |
| What a goof may actually do | [`packages/goof-sdk/src/context.ts`](../packages/goof-sdk/src/context.ts) — the contract itself, ~64% comments, and the text the codegen prompt is built from |
| The creation flow: describe → triage → scenarios → generate → repair → install | [Goof Creation Flow](Goof%20Creation%20Flow.md), which supersedes this document's codegen sketch |
| Current state of any milestone | [Status](STATUS.md) |
| Why any individual piece of code is the way it is | [Decisions](Decisions.md) |
| How a request actually flows through the system | `/dev` in the running app — six hop-by-hop traces against real files |

**Nothing here is deployed yet, and that changes what "expensive" means.** This document reasons
in places about changes being costly once code is generated, stored, or running in front of
viewers. None of that binds today — see [Status](STATUS.md#deployment-none-and-what-that-buys).

---

## What went wrong the first time, in one paragraph

The plan listed four primitives but never said **who owns the goof's state shape, its overlay markup, and its controls**. Left unstated, they all landed in shared, hand-written code: `OverlayState` in `packages/types` was literally the viewer-spotlight goof's fields, `ControlPanelAction` was a closed union containing `reroll` and `setViewerImage`, the overlay page was a React component rendering one image and one name, and the control panel was JSX with those buttons hardcoded. Of the three components a goof is made of ([Architecture](Architecture.md)), only the backend script was generated — the smallest one, ~40 lines. A build sequence whose milestone was "a hand-written script runs the goof end to end" made this outcome close to inevitable. The plumbing that got built is good and mostly survives; the goof↔platform seam is what has to change.

## The contract, in one screen

The rule everything follows: **nothing goof-specific may live in a shared package.** A goof owns
four things — its **state shape**, its **backend logic**, its **overlay view**, and its **declared
controls** — plus a **capability manifest** naming what it reaches for. The platform owns
everything else and treats goof state as opaque, storing `{ version, updatedAt, data }` and never
reading inside `data`.

| Part | Owned by | Platform's view of it |
|---|---|---|
| State shape | goof (`state.ts`) | Opaque blob. Never parsed. |
| Backend logic | goof (`logic.ts`) | Called once with a capability object. |
| Overlay view | goof (`view.tsx`, optional) | A module the host mounts and feeds `data` into. |
| Controls | goof (declared at runtime) | Rendered generically from the declaration. |
| Capabilities | goof (`capabilities.ts`) | Read at compile time, pinned to the version. |
| Acceptance criteria | goof (`logic.test.ts`, optional) | Run before a bundle is kept; stored with it. |

Three properties are load-bearing and easy to get wrong on a rewrite:

- **Capabilities are passed in, never imported.** Not a style preference — a sandboxed isolate
  cannot share a module-level registry with the host, so an import-and-look-up shape would make
  the eventual sandbox a rewrite of every goof ever generated. It is also what lets one compiled
  definition serve many instances at once.
- **Controls are published, not statically declared.** Bingo needs 25 squares, chess a control per
  piece, and a generated goof should be able to invent controls for whatever the streamer
  described. Ids are free-form strings (`cell:7`), the wire format is `{ controlId, value }`, and
  it is never an enumerated union — closing that union is exactly what broke the first build.
  Valued controls double as per-instance config, so "which voice" and "board size" need no
  separate mechanism.
- **The platform owns audio end to end.** The goof names a speaker and a voice *alias*; delivery,
  playback, autoplay policy, channel concurrency and the audio-reactive animation are the
  platform's. Five channels, newest-first drop — a queue that grows is worse than one that drops,
  because TTS arriving 90 seconds late is actively confusing on stream.

Full reasoning for each: [Architecture](Architecture.md) and the SDK's own doc comments.

## State, lifecycle, and the unit of everything

### State is durable, and survives both kinds of restart

Two different restarts, both of which must preserve state:

- **The overlay page reloads** (OBS restart, manual cache refresh, streamer opening the URL in a browser). Handled by REST-snapshot-then-subscribe: the page asks for current state on mount and only then subscribes. The overlay is a *view* of state, never an owner of it.
- **The runtime process restarts** (deploy, crash, VPS reboot — possibly mid-stream). Handled by persisting state to SQLite, so a goof rehydrates rather than starting from nothing. A streamer should not lose a half-marked bingo board because we deployed.

So yes — **every instance's state is stored in the database**, not just held in memory. The runtime keeps memory as the working copy and writes through on publish, coalesced (at most one write per instance per ~250ms, plus an immediate flush on shutdown) so a chatty goof doesn't turn every chat message into a disk write. SQLite in WAL mode absorbs this comfortably at one-streamer scale, and the row is tiny.

On start, `goof.state.get()` returns the rehydrated state; a fresh instance gets the goof's declared initial state. Some fields shouldn't survive a restart — nothing is speaking after the process died — but this needs no special mechanism: `start()` runs on every boot and the goof normalizes whatever it wants there. (With audio owned by the platform, per [Overlay host ↔ view](#overlay-host--view-the-second-contract), there's very little of this left.)

The **viewer pool persists too**, for the same reason: losing it mid-stream would mean asking every viewer to `!play` again, which is exactly the visible failure this section exists to prevent. It's small, and it's the platform's to store, not the goof's.

**Resetting is explicit.** Since nothing auto-clears, a *platform* control — "Reset goof state" — restores the instance to the goof's declared initial state and restarts it. Platform-level rather than per-goof, so no generated code has to remember to provide it, and every goof gets it for free.

### Goof lifecycle

An instance is either running or stopped, and that is a persisted property of the instance, not a fact about process uptime. The runtime starts every instance marked running when it boots, and the control panel can start and stop one explicitly. This is what makes "the runtime restarted mid-stream" a recoverable event rather than a manual repair, and it removes v1's assumption that exactly one goof exists because exactly one was seeded.

### Goof instance, not streamer, is the unit

A streamer has many goof instances. Everything keys off `goofInstanceId`: the WS channel, the state snapshot, the overlay URL (`/overlay/{goofInstanceId}/{token}` — one OBS Browser Source per goof, same shape as Streamlabs/StreamElements widgets), the control panel route. The first build keyed a module-global `Map` by `streamerId`, capping the product at one goof per streamer.

And an instance is distinct from the **definition** it runs: a definition is the code, an instance is one streamer's installation of it, with its own state, config, and overlay URL. Many instances of one definition is how the curated library in [Architecture](Architecture.md) and the free tier in [Business Model](Business%20Model.md) work at all. See [Data model](#data-model).

## Stack decisions

Per [Business Model](Business%20Model.md), only LLM/TTS/external-API spend is metered and marked up — server compute is a cost *we* eat, most sharply on the free tier ("these only cost us server compute, no LLM/TTS spend"). That makes raw hosting bill a first-order business constraint, not an engineering nicety, so the bias below is toward infra we already pay for handling more, over adding metered third-party platforms.

These held up in the first build and are carried forward unchanged unless noted.

| Layer | Choice | Why |
|---|---|---|
| Web app (control panel, overlay pages, marketing, API routes) | Next.js (App Router, TS), self-hosted (`next start`, standalone output, Docker) | No Vercel platform markup. Runs on the same box(es) as everything else at MVP scale. |
| Goof runtime | Standalone persistent Node/TS process on a cheap VPS (Hetzner/DigitalOcean, ~$5-20/mo) | Holds the Twitch chat connection + live goof state for the duration of a stream (hours) — needs a real always-on process regardless of platform, so it may as well be flat-rate compute we control rather than metered function time. |
| Twitch integration | [Twurple](https://github.com/twurple/twurple) — EventSub WebSocket (chat) + Helix (send/actions) | TS-native, actively maintained, handles OAuth token refresh and EventSub session setup. IRC/tmi.js is being phased out in favor of EventSub. **Unverified against a live Twitch app as of the first build** — treat as the first thing to debug when real creds exist. |
| Realtime fan-out (runtime → overlay + control panel) | Self-hosted WebSocket server (`ws`) on the runtime process | The runtime is *already* a persistent process holding the Twitch socket — adding a WS endpoint is ~free marginal cost. Paying Ably/Pusher here would be paying twice for the same fact. |
| TTS | Provider-agnostic `packages/tts`, default provider by env var; ElevenLabs (Flash v2.5, non-streaming) as the default, Azure AI Speech as the second implementation, plus a silent provider for credential-free local dev | Low-latency model; non-streaming is simpler and fine given chat messages are short. **Nothing outside `packages/tts` names a TTS vendor** — same rule and same reason as `packages/llm`: TTS spend is metered and marked up, so shopping cost and quality per provider is a business capability, not a nicety. A second implementation exists because an interface with one implementation is indistinguishable from that implementation's shape. |
| Audio-reactive animation | Hand-rolled Web Audio (`AudioContext` + `AnalyserNode`), living in `@goofs/overlay-primitives` | No OBS plugin needed since we own the overlay page. ~30-60 lines; no library earns its keep. **Change from v1**: it lives in a shared overlay primitive, not in a per-goof page. |
| Generated-bundle compilation | esbuild, in the runtime process: `logic.ts` → Node ESM, `view.tsx` → browser ESM chunk | Already a dependency; fast enough to run inside the generate request. With capabilities passed in rather than imported from shared mutable state, bundling mode is no longer correctness-critical. |
| LLM (codegen + live LLM calls) | Provider-agnostic `packages/llm` wrapping the Vercel AI SDK's unified model interface, default provider by env var | Nothing outside `packages/llm` imports a vendor SDK. Keeps provider a config change; matters for avoiding lock-in and for shopping cost/quality per model as goof tokens are metered pass-through. |
| Database | SQLite (`better-sqlite3`, WAL), single file on local disk, shared by web app and runtime | One streamer, few rows, low write concurrency. Drizzle ORM (dialect-portable) so a later Postgres move is config, not rewrite. WAL needs true local disk (fine on Hetzner), not a network mount. |
| Backups | `litestream` → Hetzner Object Storage | Real user data (Twitch tokens) shouldn't vanish if the VPS dies; near-zero overhead. |
| Streamer auth | Twitch OAuth itself | Doubles as site login and chat authorization — no separate auth provider for MVP. **Built** (`apps/web/src/lib/auth.ts`): one grant, DB-backed sessions, per-tenant scoping. |
| Monorepo tooling | Turborepo + pnpm workspaces | See package layout below. |
| Deployment | Docker Compose on the Hetzner box + Caddy for automatic TLS | Simplest thing at single-streamer scale. **Never actually run** as of the first build — `docker compose build` is unproven. |

### Package layout

```
apps/web        Next.js — control panel shell, overlay host shell, API routes
apps/runtime    persistent Node process — chat sources, WS server, goof execution
packages/goof-sdk              GoofContext types + control/state/bundle contracts (types only, no state)
packages/platform-primitives   our implementations behind GoofContext (twitch, pool, tts, llm, state)
packages/overlay-primitives    client-side view components incl. SpeakingAvatar
packages/codegen               prompt, validation, repair loop, bundle compilation
packages/llm                   provider-agnostic model interface
packages/tts                   provider-agnostic speech synthesis (the only place a TTS vendor is named)
packages/db                    Drizzle schema, client, token crypto
packages/types                 platform-level types ONLY (Streamer, GoofInstance, wire envelopes)
```

`packages/types` is now under a hard rule: if a type in it names a concept from one specific goof, it is in the wrong package. That single rule, enforced in review, is what would have prevented the first build's failure.

## Data model

**The live schema is [`packages/db/src/schema.ts`](../packages/db/src/schema.ts)**, where each
table carries its own rationale. The load-bearing split, which is the part worth stating in a
plan: **a goof's code is a separate entity from a streamer's use of it.**

- **`GoofDefinition`** — identity only. **`GoofDefinitionVersion`** — the code: `files`,
  `bundleHash`, `controlsManifest`, `capabilities`, `sdkVersion`. Immutable; regeneration writes
  N+1.
- **`GoofInstance`** — one streamer's installation: pinned version, `running`, control values,
  theme overrides, voice bindings, anchor, overlay token.
- **`GoofStateSnapshot`** — `{ version, updatedAt, data, controls, pool }` per instance.
- **`GoofUsageEvent`** — one row per metered call, **holding no foreign keys**, because every
  other table cascades from the streamer or the instance and that is wrong for a financial
  record: deleting a goof must not erase what it spent.
- **`GoofGenerationAttempt`** — every round, failed and successful alike. Never a load path.

Why it matters: [Architecture](Architecture.md)'s curated library and [Business Model](Business%20Model.md)'s
free tier both mean one goof's code is run by many streamers, each with their own state and
overlay URL. If code and state shared a row, that future is a migration through every goof ever
generated. The split costs nothing now.

**`overlayToken` lives on the instance**, so revoking one goof's Browser Source URL doesn't
invalidate every other one, and two streamers running the same library goof never share a URL.
**Instances pin a version**, so improving a shared goof never changes it under someone's live
stream.

## Storing generated code

A bundle is a *set* of files, it must be immutable once an instance pins it, and two compiled artifacts derive from it (Node ESM for logic, browser ESM for the view). That rules out "a string column with the code in it," which is what the first build did.

### Source of truth: SQLite. Compiled output: a disposable disk cache.

Canonical source lives in the database as a JSON map of `path → contents`, written atomically with the version row. Compiled output lives on disk under a content-addressed path and can be deleted at any moment without losing anything.

Why this way round:

- **One backup story.** `litestream` already streams SQLite continuously; canonical state stays inside that boundary rather than splitting across a DB and a directory tree with separate backup semantics.
- **Atomic definitions.** A definition version and its files land in one transaction. Files-on-disk-as-truth has a real failure mode where a crash mid-write leaves a definition whose code is half-there.
- **Crash-safe cache.** A corrupt or missing compiled artifact is re-derived from source in ~10-30ms (esbuild, four small files). A corrupt source of truth is a lost goof.
- **Small.** A bundle is a few KB. There is no scale argument for object storage here, and adding one puts a network hop inside goof loading.

Files are stored as one JSON column rather than a row per file — a bundle is always read and written as a whole unit, so per-file rows would buy diffing convenience at the cost of atomicity being something we implement rather than get.

### Compilation is a precondition of storage, not a step at load time

Generation order: generate → typecheck + lint → **compile both halves** → only then write the version row.

A definition version that exists is therefore compilable by construction. This moves the entire class of "it didn't build" from stream time (catastrophic — the streamer is live) to generation time (a repair round, which is the normal path). Nothing ever compiles for the first time while someone is broadcasting.

### Content addressing

`bundleHash = sha256(canonical serialization of the file set)`, stored on the version and used as the cache path. Three payoffs:

- **Dedup**: identical bundles — likely once library goofs exist and many streamers run the same definition — share one compiled artifact.
- **Integrity**: a cache entry either matches its hash or is discarded.
- **OBS cache-busting, solved for free.** The view chunk is served at `/overlay/{instanceId}/{token}/view.{bundleHash}.mjs` — token-gated as ever, but the filename changes exactly when the code changes. Browser Sources cache aggressively and stale overlay JS is a classic way to lose an hour debugging something already fixed; a content-addressed URL makes that structurally impossible, and lets us set a long `max-age` rather than fighting it.

### Versioning

- `GoofDefinition` — identity and metadata (name, description, kind, origin, visibility, author).
- `GoofDefinitionVersion` — `(definitionId, version)`, holding `files`, `bundleHash`, `controlsManifest`, `sdkVersion`, `compiledAt`. **Never mutated.** Regeneration writes version N+1.

Instances pin `(definitionId, version)`. Immutability is what makes "improving a shared library goof never changes it under a live stream" a property of the schema rather than a promise someone has to remember.

`sdkVersion` earns its place operationally: a goof generated once may run for months, and if `@goofs/goof-sdk` changes shape underneath it, we want the instance flagged as needing regeneration on load rather than failing in an interesting way mid-stream.

### Generation attempts are stored separately

`GoofGenerationAttempt` — definitionId, round, files, validation errors, model, token counts. Deliberately *not* in the definition tables, so code that failed validation can never be loaded by any path.

It's worth keeping because three later things need it: M7's debugging UX (showing the streamer what actually went wrong), prompt tuning (real failure data beats reasoning about the prompt, which is exactly what the first build never got to do), and [Business Model](Business%20Model.md)'s metering — token counts per generation are the raw input to goof-token accounting. Prunable on a retention window; it's the only table here that grows without bound.

### Loose ends worth fixing cheaply

- **Cap bundle size** (~256KB across all files). A runaway model output shouldn't be able to fill the database.
- **Store source maps** alongside compiled output in the cache. M7 wants errors pointing at `logic.ts:12`, not an offset into a bundled artifact.
- **Nothing sensitive is in stored code, by construction** — generated code receives credentials-free capabilities and never sees an API key, which is what makes it safe to show the source back to the streamer in a debugging UI.

## Build sequence

**Current status is in [Status](STATUS.md)**, not here — it changes every session and must only
be stale in one place. What follows is what each milestone *is*, and the "done when" that
defines it.

- **M0 — Foundations.** Turborepo scaffold, Docker + Caddy on the box, Twitch dev app, SQLite +
  `litestream`, secrets. *Done when*: web app and runtime both deploy on the box and can make one
  HTTP call to each other — **and `docker compose build` actually runs**, which it never has.
- **M1 — Twitch auth + chat plumbing.** OAuth connect flow, encrypted token storage + refresh,
  EventSub listener. *Done when*: a message typed in a real Twitch chat produces a log line in the
  runtime process. (The same OAuth is now the site sign-in — sessions in `apps/web/src/lib/auth.ts`.)
- **M2 — The contract.** `packages/goof-sdk` types, `packages/platform-primitives`
  implementations, the bundle loader, published-control dispatch, durable opaque state, instance
  lifecycle, the definition/instance split. *Done when*: (a) two hand-written bundles run against
  the same platform with **zero goof-specific code in any shared package**; (b) **two instances of
  one definition run concurrently with fully independent state**; (c) **killing and restarting the
  runtime restores state, controls and viewer pool**, with a half-marked board still half-marked.
- **M3 — Generic overlay host + control panel + graphics library.** *Done when*: (a) switching
  which instance is loaded changes both overlay and panel **with no redeploy and no code change**;
  (b) **a goof re-declaring its controls re-renders the panel live**; (c) **changing one theme
  token restyles both goofs, with no bundle regenerated**.
- **M4 — TTS + audio-reactive animation.** Platform-owned audio delivery, a 5-channel concurrency
  budget with newest-first drop, speaker-bound `SpeakingAvatar`, per-instance metering on every
  metered call. *Done when*: a real chat message from the selected viewer produces spoken TTS with
  visible motion **without the goof's code touching an audio URL**; two speakers voiced at once
  animate independently; and bingo still renders alongside, proving the host isn't TTS-shaped.
- **M5 — Dry-mode.** `ChatSourceRouter` + simulated injection + description-aware chatter.
  *Done when*: the full M4 flow works with zero real viewers.

  Two things worth carrying forward. **Dry-mode turned out to be a property, not a feature**: any
  capability behind a provider abstraction gets rehearsal for free by swapping the implementation,
  so wherever rehearsal was hard to build, that was a missing abstraction reporting itself — which
  is what surfaced the one place the capability-passing rule was still broken. And **stats and
  polls were deliberately not faked**: neither has a real provider, so the fake would have been the
  only implementation of an interface designed against nothing, which is precisely how the first
  build shipped `selectedViewer`.
- **M6 — LLM codegen pipeline.** Prompting, generation, validation incl. cross-file coherence, the
  repair loop, storage, esbuild compilation of both halves. The user-facing flow it builds is
  [Goof Creation Flow](Goof%20Creation%20Flow.md), which supersedes the sketch above on two points:
  generated bundles carry their own tests, and M7 collapses into this milestone. *Done when*:
  **deleting both hand-written bundles and describing each goof in plain language regenerates them
  both** — spotlight *and* bingo. Two goofs, not one; a pipeline that only reproduces the goof it
  was tuned on has proven nothing.
- **M7 — Debugging UX.** Plain-language error surfacing, symptom → repair round as a distinct flow (not just re-submitting the same generate form). *Done when*: a deliberately broken description produces a visible actionable error and a follow-up round fixes it.
- **M8 — Closed beta.** Deploy, harden multi-tenancy, guard spend, build the first-run flow, and get the pipeline in front of a handful of cold-contacted small streamers — no metering, no payment. Full plan and sequence in [Beta.md](Beta.md); dogfood (Arthur runs generated goofs live, dry-mode first) is the checkpoint inside it. *Done when*: [MVP](MVP.md)'s success criteria is met and one external streamer has run a generated goof live.
- **M9 — Remaining tests.** Unit tests on platform-primitives (pool selection, state merging, coalesced writes) and codegen (validation + repair loop against a mocked LLM). The first build found both of its real bugs by manually walking the dry-mode flow, which is the argument for automating it.

**The contract harness is M2's deliverable, not M9's.** M2's three "done when" conditions — two goofs on one platform, two instances of one definition, restart preserving state — are exactly the regression suite for the thing that failed last time, and Bingo was chosen partly so they can run in CI with no credentials and no metered spend. Writing them as an automated harness at M2 costs little and means every later milestone is checked against them for free; leaving them as manual checks at M9 means they're run once. This is a change from the first plan's ordering, and the reason for it is that the contract is the artifact most worth protecting.

## Explicitly deferred

- Billing / goof tokens (Business Model still has open TBDs).
- The rest of the Goof Catalog beyond the two contract-test goofs; promoting goofs to the permanent tested roster.
- **Backend-script sandboxing** — needed once code runs multi-tenant/untrusted. The capability-passing contract above is specifically what keeps this a swap rather than a rewrite. When we get there, weigh self-hosted isolation (gVisor, Firecracker) against pay-per-use options like Vercel Sandbox on their margin math at that point.
- **Durable step-based orchestration** for the LLM/TTS call chain per chat turn — worth it once retry/orchestration complexity outgrows a plain function call; doesn't help with holding the live Twitch socket regardless of vendor.
- Multi-tenant scale-out of the runtime process.
- **Streamer-facing theme editor** and per-goof visual customization UI. The token layer and `themeOverrides` column exist from M3; the UI on top of them is a later feature.
- **Library / sharing flow**: publishing a definition, browsing curated goofs, version-upgrade UX. The definition/instance split exists from M2; the product surface on top of it is later.

## Scaling: known bottlenecks

Post-MVP, aimed at streamers around 10k concurrent viewers with hundreds actively chatting. Recorded now because three of these are cheap to build in and expensive to retrofit.

**The load shape is bursty by design.** Average chat at 10k viewers is maybe 5-30 messages/sec, but this product *deliberately causes* spikes — `!play`, votes, "type your guess" all make everyone type simultaneously. Several hundred messages/sec for 10-20 seconds is the case to design for, not the average.

### Build in now

- **Throttle state pushes to frame rate.** A goof publishing per chat message means hundreds of WS pushes/sec into an OBS Browser Source, re-rendering on the same machine that's encoding video. Our bottleneck surfaces as *the streamer's* dropped frames, and they'll blame their encoder. The platform coalesces pushes to ~30-60/sec; nobody can perceive more. Generated code will never think about this, so it can't be the goof's job.
- **TTS concurrency budget + drop policy.** Five channels, tunable per instance (see [Overlay host ↔ view](#overlay-host--view-the-second-contract)). Even so, ~60-100 spoken messages/minute against a burst of hundreds/sec means most eligible messages are never voiced — so newest-first with one-in-flight per speaker and a dropped backlog, because late TTS is worse than no TTS.
- **Meter every metered call, attributed per instance.** Every LLM and TTS call already routes through `platform-primitives`, so counting them is nearly free *if the hooks exist from the start*. Retrofitting per-instance attribution later means touching every primitive. This is the prerequisite for everything in the next section, and for [Business Model](Business%20Model.md)'s stated requirement that streamers can see what they're actually spending on.
- **Windowed aggregation for live LLM goofs.** Per-message LLM calls are impossible at burst rate on both latency and cost. The catalog already implies the right shape — "chat's top answer", "aggregate chat's votes" are window operations. Collect 3-5s, make one call, and cost stays flat in viewer count. Worth encoding in the codegen prompt, because a model writing a goof will reach for per-message calls unless told not to.

### Future: goof cost profiling

Dry-mode already simulates chat, so it can simulate it *at scale*: run a goof against synthetic loads of 5 / 20 / 50 / 100 / 500 chatters and measure the LLM and TTS calls it actually makes. That produces a cost curve per goof — "this one is cheap at 50 chatters and ruinous at 500" — before it ever runs live.

Two things this gives that nothing else does: a streamer sees what a goof will cost them at their channel size rather than discovering it mid-stream, and we get a check on generated code being economical, which is not something an LLM can be trusted to be on its own. It also composes with per-instance spend caps enforced by the platform: a badly-written goof calling TTS per message should hit a ceiling, not drain a subscription in minutes.

Deferred, but it needs no new infrastructure — dry-mode plus the metering hooks above is the whole thing.

### Further out

- **One event loop shared by all streamers.** A generated goof doing heavy per-message work stalls every other instance on the box. This is the sandboxing argument arriving from the reliability side rather than the security side, and it's the point where isolation stops being optional.
- **State writes.** Coalescing already prevents a write per message, but each write serializes the whole snapshot — a 300-entry viewer pool means rewriting tens of KB several times a second to record one new entrant. Split the pool into its own append-mostly table when that starts to matter.
- **SQLite's single writer, shared by two processes.** Web app and runtime writing one local file is fine at dogfood scale. Drizzle makes the Postgres *dialect* move cheap, but the shared-local-file assumption is a topology change, and it's what actually breaks first on multi-box.
- **Sharding the runtime.** It's stateful (sockets + live state), so scale-out means streamer affinity routing. The definition/instance split helps here: instance state is already instance-scoped, so the shard boundary falls naturally.
- **TTS audio accumulates on local disk** unboundedly; needs a TTL, then object storage. The
  asset library (`/api/assets`) writes into the same directory and has the same problem plus a
  per-streamer quota that is a flat 250MB rather than anything billed.
- **Audio and asset follow-ups**, from the `audio` control kind landing:
  - **Parallel audio for goofs — a design question, not just a flag.** `goof.audio.play` /
    `goof.audio.stop`, the `audio` capability, and per-clip `gain`/`loop` are done
    (`goofs/spotlight` fires a fanfare on a pick), on a "one channel per control, newest
    restarts it" model. The obvious next step is an `overlap: "layer"` flag (event gains
    `overlap?`, overlay keys `sfx:<controlId>:<nonce>` when layering) — but that patches a model
    that may be wrong. What streamers likely want is *simultaneous tracks* — a music bed under
    stingers under TTS — which is named tracks with independent gain and lifecycle, a different
    shape. **Research what goof audio is actually for (DougDoug catalog, streamer soundboard/OBS
    conventions) before designing this.**
  - **A clip that fires on a stream event.** Needs an event source the platform does not have —
    subscriptions, cheers, redeems. Related to the reserved `stats` namespace.
  - **Multi-clip / repeating asset controls.** Each `image`/`audio` control is one slot; a goof
    with a cast of six, or a set of reaction sounds to pick from, has no way to say so. A
    repeating control or an instance-level named asset set, unsettled.
  - **Video assets.** Real demand ("play this clip on redeem") but a bigger lift: `<video>` in
    the overlay, a layout decision (fullscreen vs PiP), the platform-audio question again, and
    file sizes that force object storage before the other items do.
  - **Library management UI.** The per-control picker is the only surface — no browse, rename,
    or delete screen, and `LibraryPreview` in the dashboard is a different (goof) library.
- **The one that would change the architecture most, and isn't a problem today**: WS fan-out is currently ~3 connections per streamer, because viewers interact through Twitch chat rather than our site. The moment a goof needs a viewer-facing page — a voting UI, a "you're on stream" page — that becomes 10,000 connections and the dominant scaling problem, ahead of everything above. Worth treating as a deliberate architectural decision when it comes up, not something a goof can introduce casually.

## Risks

- **The contract is still too narrow, discovered on goof #3.** Mitigated by the pre-M6 dry-run
  against three unlike catalog goofs — four gaps found, three fixed. See
  [Contract Dry-Run](Contract%20Dry-Run.md). Residual risk unchanged in kind: bundles that never
  ran find gaps in the contract's *shape*, not the ones that appear at a real chat rate.
- **Generated views are an XSS surface** — chat text is attacker-controlled and generated code renders it. Mitigated structurally (React escaping + lint bans), but this is the one place where "the LLM wrote something weird" has a security consequence rather than just a broken goof.
- **The graphics library ossifies too early.** A component vocabulary drawn from six catalog entries will be wrong for the seventh, and a too-rigid library recreates the plugin-system failure [Vision](Vision.md) rejects — just at the view layer instead of the logic layer. Mitigation: the enforcement rules are warn-level for "you could have used a component," hard-fail only for raw values and unsafe rendering; and the vocabulary is expected to grow as catalog goofs get built, not to be right on the first pass.
- **EventSub reconnect races** dropping chat mid-stream — dual-socket reconnect handoff, plus basic alerting on the runtime.
- **TTS concurrency ceiling** under bursty chat — our own 5-channel budget plus a drop policy sits inside `tts.speak` from the start, never a goof's responsibility. Ceilings differ per provider and per plan, so the channel count is worth re-checking against whichever provider is configured before raising it; it belongs on the provider, not hardcoded in the director.
- **Self-repair loop not converging** on M6, now harder than v1 because the LLM writes four coordinated files instead of one. Mitigations: the worked example in the prompt, the cross-file coherence checks, and overlay-primitives being high-level enough that view code stays short. Watch this closely — if it doesn't converge, the fallback is generating `view.tsx` against a tighter component vocabulary, not going back to a fixed overlay.
- **Self-hosting means no managed platform safety net** — we own uptime, TLS, backups, monitoring. Acceptable for margin at dogfood scale.
- **Single VPS is a single point of failure** — fine for a self-dogfooded stream, not a shape to carry into a paying multi-tenant product without re-costing redundancy.
