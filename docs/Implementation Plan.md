MVP implementation plan for the goof described in [MVP](MVP.md): a randomly chosen Twitch viewer gets TTS + audio-reactive presence on stream. Grounded in [Vision](Vision.md), [Architecture](Architecture.md), and [Goof Catalog](Goof%20Catalog.md); business model ([Business Model](Business%20Model.md)) is out of scope per MVP.md.

**This is a rewrite of the first plan.** The first version was built to completion, and the result was too rigid to be the product: the shared type packages ended up encoding one specific goof, so a second goof would have required editing our source rather than being generated. The [Contract](#the-contract-platform-vs-goof) section below is the fix and is the part of this document that matters most. Everything else is downstream of it.

**Nothing here is deployed yet, and that changes what "expensive" means.** This document
reasons in several places about changes being costly once code is generated, stored, or running
in front of viewers. None of that binds today: the project runs on one machine, is not published
anywhere, and has no users. Breaking changes — to the goof-facing contract, to the schema, to
anything — are free until further notice, and the database is disposable as long as the seeds
reproduce it. See [Build Notes](Build%20Notes.md#deployment-status-none-and-what-that-buys-us)
for the full statement and the one caveat (real credentials, real spend).

---

## What went wrong the first time, in one paragraph

The plan listed four primitives but never said **who owns the goof's state shape, its overlay markup, and its controls**. Left unstated, they all landed in shared, hand-written code: `OverlayState` in `packages/types` was literally the viewer-spotlight goof's fields, `ControlPanelAction` was a closed union containing `reroll` and `setViewerImage`, the overlay page was a React component rendering one image and one name, and the control panel was JSX with those buttons hardcoded. Of the three components a goof is made of ([Architecture](Architecture.md)), only the backend script was generated — the smallest one, ~40 lines. A build sequence whose milestone was "a hand-written script runs the goof end to end" made this outcome close to inevitable. The plumbing that got built is good and mostly survives; the goof↔platform seam is what has to change.

## The contract: platform vs goof

The rule everything else follows: **nothing goof-specific may live in a shared package.** If adding a second goof requires editing `packages/*` or `apps/*`, the contract is wrong.

A goof instance is a **generated bundle** owning all of its goof-specific parts:

| Part | Owned by | Platform's view of it |
|---|---|---|
| State shape | The goof (a `type State` in its own bundle) | Opaque. Platform stores `{ version, updatedAt, data: unknown }` and never reads inside `data`. |
| Backend logic | The goof (`logic.ts`) | Called once with a capability object; platform knows nothing about what it does. |
| Overlay view | The goof (`view.tsx`) | A module the overlay host mounts and feeds `data` into. |
| Controls | The goof (a declared manifest) | Rendered generically by the control panel from the declaration. |
| Capabilities | The goof (`capabilities.ts`) | Read off the bundle at compile time and pinned to the version, so the platform can reason about a goof before it runs. |

Everything else — Twitch connection, dry/live switching, WS fan-out, snapshot persistence, TTS queueing, token storage, the overlay page shell, the control panel shell — is platform, hand-written by us, and identical for every goof.

### Capabilities are passed in, never imported

```ts
// The generated bundle's logic.ts
import type { GoofContext } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function start(goof: GoofContext<State>) {
  const pool = goof.pool.create("!play");

  goof.controls.declare([
    { id: "reroll",   kind: "button", label: "Reroll viewer" },
    { id: "setImage", kind: "text",   label: "Viewer image URL" },
  ]);

  goof.controls.on("reroll", () => {
    goof.state.publish({ selected: goof.pool.pickRandom(pool) });
  });

  goof.chat.onMessage(async (msg) => {
    if (msg.userId !== goof.state.get().selected?.userId) return;
    await goof.tts.speak(msg.text);   // platform handles delivery, playback, animation
  });
}
```

`GoofContext` carries `chat`, `pool`, `tts`, `state`, `controls`, `llm`, `log` — and it is the *only* way generated code reaches anything. No module-level singletons, no `getSession(streamerId)` lookup, no ambient registry.

This is not a style preference. [Architecture](Architecture.md)'s security model names sandboxed execution as the real boundary, and **a sandboxed isolate cannot share a module-level `Map` with the host process** — so an import-and-look-up-the-registry API shape makes the eventual sandbox migration a rewrite of every generated goof ever produced. Passing one object in means that object becomes an RPC proxy under a sandbox and generated code is untouched. It also removes the reason the first build needed an `external: ["@goofs/primitives"]` esbuild workaround — bundling that package inlined a second copy of its module-level session registry, so the runtime bound a session into its copy and the goof looked for one in its own and found nothing. With no shared mutable module state, bundling is no longer load-bearing.

`streamerId` is not a parameter of anything a goof calls. The context is already scoped to one goof instance for one streamer; a goof cannot name another streamer to reach them.

### Bundles declare what they reach for

Passing the context in solves *how* a goof reaches the outside world. It does not address *how much* of the outside world every goof is handed, which is currently all of it. Bingo — the goof that exists specifically to prove the platform assumes nothing about what a goof consumes — receives a working `goof.llm.complete()` and `goof.tts.speak()`. The harness asserts it doesn't call them; nothing prevents it. That is an assertion about a fixture's behaviour, not a property of the platform.

So a bundle carries a fourth required file:

```ts
// capabilities.ts
import type { GoofCapabilityManifest } from "@goofs/goof-sdk";
export const capabilities: GoofCapabilityManifest = ["chat:read", "pool", "tts"];
```

Only capabilities with **external reach or metered cost** are declarable — `chat:read`, `chat:send`, `pool`, `tts`, `llm`, and `stats`, which is a reserved name with no namespace behind it yet (see [the context surface](#the-goofcontext-surface)). `state`, `controls` and `log` are universal, free and always present; declaring them would be ceremony every bundle repeats and nobody reads. Bingo declares `[]`, which is a meaningful declaration rather than a missing one, and turns its sharpest property from a comment into something the platform can read.

Required rather than optional, because a bundle that may omit its declaration defeats the purpose: "declared nothing" and "said nothing" would be indistinguishable. It is required now, while there are two hand-written bundles and none have been generated, because this is the cheapest it will ever be — the bundle contract is the expensive thing to change once bundles are generated and stored.

**Warn-only for now.** Undeclared use logs once per instance through `goof.log`, so it reaches the panel's log section and the streamer sees it. Nothing is withheld and nothing throws, so no goof can break mid-stream as a result.

Deliberately deferred: lazy construction of capability subsystems, withholding undeclared capabilities from the context, and typing the context as `GoofContext<TState, TCaps>` — a `Pick` over what was declared, so `tsc --noEmit` catches violations at M6 validation time rather than at runtime. All three waited on the pre-M6 dry-run against more catalog entries, because that exercise is what reveals whether the real capability set is four namespaces or seventy, and designing the machinery against today's four risks being wrong for the real set. [It has since been done](Contract%20Dry-Run.md), and the answer is six — so the `Pick` is viable and moves *into* M6, where it turns a capability violation into a validation-time type error the repair loop can act on. Lazy construction and runtime withholding stay deferred; both are optimisations, and neither is load-bearing before sandboxing.

One guard rail, because the two look superficially alike: a platform-side registry of capability *factories* is **not** the v1 mistake. v1 failed because goof code imported a module-level registry and looked itself up in it. A registry the platform reads to assemble an object it then passes in keeps the contract intact.

### Controls are published, not statically declared

Controls are a **published surface, exactly like overlay state** — the goof calls `goof.controls.declare(list)` at startup and may call it again at any time. The panel renders whatever the current list is and re-renders when it changes.

```ts
goof.controls.declare([
  { id: "reroll",   kind: "button", label: "Reroll viewer" },
  { id: "setImage", kind: "text",   label: "Viewer image URL", placeholder: "https://..." },
]);

goof.controls.on("reroll", () => { /* ... */ });
```

A static list was the obvious first design and it is wrong. Bingo needs to mark one of 25 squares; chess needs a control per piece; and beyond the catalog, a goof should be able to invent controls for whatever the streamer described. A compile-time constant can express none of that, and the whole premise is that the LLM adds controls as it sees fit. Publishing makes the static case a degenerate dynamic one — declare once, never again — at no cost to simple goofs.

Control **ids are free-form strings**, so `cell:7` or `piece:e4` are normal. Handlers may be registered per id, or with a prefix handler for generated families.

Kinds for MVP: `button`, `text`, `number`, `toggle`, `select`, `image` (upload), and `grid` (rows × cols with per-cell labels and state, value = the clicked cell). `grid` exists because board-shaped goofs are common enough in the catalog (bingo, chess) that 25 loose buttons would be a bad panel — the vocabulary is expected to grow the same way the graphics library's does. Wire format stays `{ goofInstanceId, controlId, value }`: open, never an enumerated union.

**Valued controls double as per-instance config.** A `button` (and a `grid` press) is a transient action. Every other kind carries a value that persists on the instance and is restored on next start — so "which voice", "board size", "viewer cap" need no separate config mechanism, and `goof.controls.value(id)` reads the current one at startup. This is what lets two streamers run the same library definition with different voices.

Because the list is dynamic, the current declaration is **persisted alongside instance state**, so the panel can render a goof's controls before it has started — and so a page reload doesn't show an empty panel while waiting for the runtime.

**Platform controls stay separate from goof controls.** Dry/live toggle, simulated chat injection, regenerate, reset state, overlay URL — these belong to the harness and render in their own panel section. The first build mixed them into the same union as `reroll`, which is part of why closing that union felt natural.

### The overlay view is generated, and it renders through primitives

Per [Vision](Vision.md), custom HTML is explicitly something the LLM should be able to write; the restriction is on *network egress*, not on markup vocabulary. So the view is a generated React component receiving the goof's own state:

```tsx
// The generated bundle's view.tsx
import { SpeakingAvatar } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  if (!state.selected) return null;
  // No audio wiring: the platform plays TTS and supplies amplitude via context.
  return <SpeakingAvatar name={state.selected.displayName} imageUrl={state.imageUrl} />;
}
```

Rendering posture: React escapes interpolated text by default, which is most of the [Architecture](Architecture.md) "sanitize anything chat-derived" requirement met structurally. Validation additionally bans `dangerouslySetInnerHTML`, direct `document`/DOM escape hatches, and any network call in view code. Chat text is attacker-controlled by nature and generated view code is the place that renders it, so this check is not optional.

What the view composes is the subject of the section after next, and it is a bigger deal than "a few shared components."

## Overlay host ↔ view: the second contract

`GoofContext` defines how generated *logic* meets the platform. The view needs the same treatment, or the seam gets improvised per goof.

The host mounts the view's default export and passes it exactly:

```tsx
<View state={state} controls={controlValues} />
```

State and persisted control values, nothing else. Theme reaches the view as CSS custom properties on the host root, not as props — that's what lets a theme change restyle without re-rendering anything.

### The platform owns audio, end to end

The goof never touches an audio URL and never sets a `speaking` flag. `goof.tts.speak(text, { as })` goes through the platform already, so the platform generates the audio, delivers it to that instance's overlay, plays it, and drives the `AudioContext` → `AnalyserNode` graph. A generated view asks for a speaking avatar; it does not wire up audio.

**Speech is multi-channel, with a concurrency budget.** Several voices may play at once — D&D personas talking over each other, multiple chess pieces reacting — so the platform runs a fixed number of audio channels (**5 to start**, tunable per instance) rather than serializing everything through one.

That makes *speaker identity* part of the contract. The goof names a speaker; the platform assigns it a channel:

```ts
await goof.tts.speak(msg.text, { as: "spotlight" });
await goof.tts.speak(line, { as: `persona:${id}`, voice: `persona:${id}` });
```

And the view binds a component to that speaker, so each avatar animates to **its own** voice rather than to a global amplitude:

```tsx
<SpeakingAvatar speaker={`persona:${id}`} name={p.name} imageUrl={p.portrait} />
```

Platform responsibilities that follow from multi-channel, and that no generated goof should have to think about: enforcing the concurrency cap (queue or drop when all channels are busy, per the policy below), and keeping simultaneous voices intelligible — ducking and per-channel gain, so five speakers don't become mush.

**Throughput is still far below chat volume**, even at five channels: roughly 60-100 spoken messages per minute against hundreds of chatters per second during a burst. So a drop policy is part of the design, not an afterthought — a queue that grows unboundedly is worse than one that drops, because TTS arriving 90 seconds late is actively confusing on stream. Default: newest-first with one-in-flight per speaker, drop the backlog.

Three reasons this is the right split:

1. **Autoplay policy is a platform problem.** Browsers block audio without a user gesture. OBS's Browser Source can be configured to allow it, but a streamer previewing the overlay URL in Chrome gets silence — a confusing failure that has nothing to do with the goof. The host handles it once (gesture capture on the control panel's "test audio", documented OBS setting) instead of every generated view rediscovering it.
2. **[Vision](Vision.md) requires TTS-driven overlays to look consistent.** That only holds if the platform drives the animation, not if each generated view is trusted to call the same component correctly.
3. **It resolves a contradiction in the state model.** The platform is not allowed to read inside `data`, so it cannot find an `audioUrl` a goof published there. Audio as its own channel removes the conflict rather than carving an exception into it.

This visibly simplifies the MVP goof: no `audioUrl`, no `speaking`, no async plumbing in generated logic — just `await goof.tts.speak(msg.text)`.

## `@goofs/overlay-primitives`: the graphics library

Generated overlays must not each invent their own look. A streamer running three goofs should see one coherent visual system, not three — so this package is a **design system**, not a component grab-bag: layout anchors, a component vocabulary, motion, and design tokens.

It earns its keep twice. For streamers it's visual consistency (and eventually customization). For us it's **codegen reliability**: a view assembled from known components is shorter, more likely to typecheck, and far more likely to *look* right than one built from arbitrary markup and ad-hoc CSS. It is the single highest-leverage thing we can do to make M6 converge.

### Tokens, and why they're data

Sizes, spacing, type scale, colors, radii, easings, durations, and the audio-reactive motion constants are **tokens**, exposed as CSS custom properties on the overlay host root and as typed constants for view code.

Generated views reference tokens; they never write raw pixel values, hex colors, or their own `@keyframes`. Validation enforces this (see below) rather than trusting the model to be consistent — "the LLM picked 24px this time and 31px next time" is exactly how a design system dies.

Because tokens resolve at runtime on the host, **a theme is a value change, not a regeneration**: restyling every goof a streamer owns touches one row, and no generated bundle is rewritten. Per the user-facing intent that overlays be "modifiable later," the streamer-facing theme editor is deferred — but the theme has to be addressable from day one, since retrofitting it means reaching back through every goof ever generated. Same argument as capability-passing: build the seam now, build the UI later.

### Layout: anchors, not absolute pixels

An OBS canvas is a known-size, transparent stage with regions the streamer has already spent on webcam, gameplay, and chat. So views position through anchors and safe areas — `<Stage>` / `<Anchor at="bottom-center">` — not absolute coordinates. Two payoffs: generated code stops guessing pixel offsets, and repositioning a goof on stream becomes a setting the streamer changes rather than a code change.

### Component vocabulary, derived from the catalog

Taken from the **Overlay** line of every entry in the [Goof Catalog](Goof%20Catalog.md), so the set is grounded in real goofs rather than invented:

| Component | Covers (catalog entry) |
|---|---|
| `Stage`, `Anchor` | layout substrate for all of them |
| `Avatar` / `SpeakingAvatar` | viewer spotlight (MVP); chatter in "1 guy fights all of chat"; D&D character portraits |
| `NameTag` | spotlight name; chess piece labels; chosen chatter's name |
| `Board` / `Grid` + `Cell` | Bingo board (marked squares); chess board |
| `StatBar` | D&D health/stat bars |
| `Subtitle` | D&D current line of dialogue |
| `Callout` | chat's current submitted answer ("Chat vs Anyone") |
| `Veil` | the curtain in "Only N people can watch this stream" |
| `Panel`, `Stack` | generic framed surface + arrangement, for whatever the catalog doesn't cover yet |

`SpeakingAvatar` absorbs the audio-reactive animation the first build got right (Web Audio `AnalyserNode` → RMS → decay-smoothed transform, reset on `ended`), moved out of the one-off overlay page. It takes a `speaker` so it animates to its own channel — several may be speaking at once. That's where [Vision](Vision.md)'s "all TTS-driven stuff should have consistent style on the OBS overlay layer" is actually enforced: every goof that voices a viewer moves identically because it's the same component, not because each generated view re-derived the math.

### Motion

Enter/exit/emphasis transitions live in the library with token-driven durations and easings, so a viewer being spotlighted, a bingo square being marked, and a curtain dropping all share a timing feel. Generated views trigger named transitions; they don't hand-roll animation.

### Enforcement

Validation adds, for `view.tsx`: no raw color literals, no raw dimension literals outside token references, no `@keyframes`/inline animation definitions, and no DOM element it could have used a library component for where one exists (warn-level — a nudge into the vocabulary, not a hard failure, since the catalog will always outrun the component set).

Deliberately *not* forbidden: plain layout markup and one-off styling for things genuinely outside the vocabulary. [Vision](Vision.md) wants custom HTML to remain possible; the goal is a strong default that's inconvenient to leave, not a closed plugin system by another name — that's precisely the failure mode Vision.md rejects.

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
| Streamer auth | Twitch OAuth itself | Doubles as site login and chat authorization — no separate auth provider for MVP. |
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

## System architecture

```
Streamer's browser              OBS (Browser Source)
   │  control panel                │  overlay host page
   │  renders goof's declared       │  mounts goof's generated view
   │  controls generically          │  + @goofs/overlay-primitives
   │        │  REST snapshot        │        │  REST snapshot
   │        │  + WS subscribe       │        │  + WS subscribe
   ▼        ▼                       ▼        ▼
      Runtime WebSocket server: wss://.../goof/{goofInstanceId}
                    ▲
                    │ same process
        ┌───────────┴────────────┐
        │   Goof runtime process  │  ← persistent Node/TS, one VPS
        │  (Twurple EventSub WS   │
        │   + WS server           │
        │   + GoofContext impl    │
        │   + loaded goof bundle) │
        └───────┬───────┬─────────┘
                │       │
          Twitch API   TTS provider
```

One VPS hosts the Next.js app and the runtime process as separate Docker containers sharing one SQLite file on a mounted volume. The runtime process is the only source of truth for a goof's live state and the only thing with real API egress — matching [Architecture](Architecture.md)'s "primitives are the only way a goof's code touches the outside world," even before sandboxing exists.

Control actions go: browser → Next.js API route → internal HTTP call to the runtime (auth'd with an internal token) → runtime dispatches to the goof's registered control handler → goof publishes state → runtime pushes over WS → overlay and control panel both update. Both pages GET a REST snapshot on mount before subscribing — OBS reloads its Browser Source on restart or manual refresh, so the overlay can never rely on push-only sync.

The generated view bundle is served **through the Next app** (proxying the runtime), not fetched cross-origin from the runtime directly — keeps the overlay token gate in one place and avoids CORS on module imports.

## The GoofContext surface

Hand-written and tested by us (per [Vision](Vision.md)'s "make a lot of testing of primitives to ensure they always work"), and the only thing a generated bundle can reach:

```ts
interface GoofContext<TState> {
  chat: {
    /** Platform-agnostic. Twitch is the first provider; YouTube, Kick and the
     *  simulated dry-mode source sit behind the same interface, and a goof can
     *  never tell what *kind* of source is bound. `ChatMessage` carries no
     *  vendor's vocabulary.
     *
     *  It does carry `source` — the identity of the connection that delivered
     *  it, as an opaque id plus a display label — so a multi-streaming
     *  streamer can run "one chat versus the other". Group by the id, render
     *  the label, never match the id against a literal: a goof that names a
     *  platform in its own source stops working on every other one, and
     *  dry-mode reports the identity of whatever it stands in for.
     *
     *  Messages are **already filtered** when they reach a handler — content
     *  policy is applied by the platform on ingestion, per the streamer's
     *  configuration, for every goof that consumes chat rather than only the
     *  ones that speak it aloud. A goof cannot opt out and generated code
     *  cannot forget it.
     *
     *  As built, that filter passes everything through — the seam exists, the
     *  policy does not. See [Build Notes](Build%20Notes.md). */
    onMessage(handler: (msg: ChatMessage) => void): Unsubscribe;
    send(text: string): Promise<void>;
  };
  pool: {
    create(command: string): Pool;          // opt-in via chat command, e.g. "!play"
    pickRandom(pool: Pool): Viewer | null;
  };
  tts: {
    /** Platform generates, delivers to the overlay, plays, and drives the animation.
     *  `as` names a speaker, which the view binds a component to; the platform maps
     *  speakers onto a fixed number of audio channels (5 by default) and enforces the
     *  drop policy when they're all busy. The goof never sees an audio URL.
     *
     *  `voice` is a **platform voice alias** — a name the goof invents for a role
     *  ("narrator", "villain"), never a TTS vendor's voice id. The streamer binds
     *  aliases to concrete voices on their instance, so one definition runs with
     *  different voices per streamer and changing provider rebinds config instead of
     *  invalidating every goof that ever named a voice. An unbound alias falls back to
     *  the provider's default rather than failing.
     *
     *  `await` resolves on playback end instead of on dispatch, for a cast reading a script.
     *  Off by default: a goof voicing chat wants each line dispatched and dropped when the
     *  channels are full, and awaiting there would rebuild the unbounded queue the drop
     *  policy exists to prevent. It is a *completion* signal — a line that was superseded,
     *  dropped or failed settles it too, because a walker that hangs is worse than one that
     *  speaks over itself. Added after the pre-M6 dry-run; see
     *  [Contract Dry-Run](Contract%20Dry-Run.md). */
    speak(text: string, opts?: { as?: string; voice?: string; await?: boolean }): Promise<void>;
  };
  state: {
    get(): TState;                            // rehydrated from storage on restart
    publish(patch: Partial<TState>): Promise<void>;
  };
  controls: {
    declare(list: ControlDescriptor[]): void; // callable any time; re-renders the panel
    on(id: string, handler: (value: ControlValue) => void): Unsubscribe;
    onPrefix(prefix: string, handler: (id: string, value: ControlValue) => void): Unsubscribe;
    value(id: string): ControlValue | undefined;   // persisted per instance
    /** The goof writing a value back — for controls that *edit* something the goof
     *  also changes by other means. Bingo's board is editable as a block of text and
     *  is also shuffled and resized; without this the field would keep showing what
     *  was last typed while the board said something else. Persists like a press,
     *  never dispatches the handler (a handler normalizing its own control is the
     *  ordinary case, and dispatching would recurse). */
    set(id: string, value: ControlValue): void;
  };
  llm: {                                     // llm-enabled goofs only
    complete(prompt: string, opts?: LlmOpts): Promise<string>;
    /** Asks for a declared shape instead of prose, and returns it typed. The shape is a data
     *  literal — `{ line: "string", hpDelta: "number", mood: "smug|bored", note: "string?" }` —
     *  never a schema object, so no generated bundle imports a schema library and the model
     *  writes an example rather than an API call. The platform states the shape to the model,
     *  enforces it coming back, and retries once; a second failure throws, because a
     *  fabricated default is the failure this replaced. Added after the pre-M6 dry-run. */
    generateObject<const S extends ObjectSpec>(
      prompt: string, shape: S, opts?: LlmOpts
    ): Promise<InferObject<S>>;
  };
  log(level: "info" | "warn" | "error", message: string): void;
}
```

Keeping these high-level (not thin `fetch` wrappers) is deliberate — it narrows what the LLM has room to reinvent. `tts.speak` queues per streamer internally; a TTS vendor's real ceiling for live-chat volume is concurrency rather than per-message rate, and a goof should not have to know that — or know which vendor it is.

Note what is *not* here: no `streamerId` argument anywhere, no overlay-shape-specific method (`publishOverlayState` became generic `state.publish`), no way to enumerate other sessions.

Also not here, and reserved rather than absent: **`stats`**. It is a declarable `GoofCapability` with no namespace behind it, so a viewer-count goof can state what it reaches for without the platform pretending to offer it yet. The [dry-run](Contract%20Dry-Run.md) has the reasoning; the short version is that the declaration is stored on every definition version and is therefore expensive to add later, while the namespace wants a real provider to be designed against and does not have one.

## LLM codegen pipeline

The steps below are the *machine* half. The user-facing flow around them — the clarifying
questions, the plain-language scenarios a streamer approves before any code is written, and the
generated tests those scenarios become — is specified in
[Goof Creation Flow](Goof%20Creation%20Flow.md). Read that first; it changes what step 3 checks
and what step 6 escalates.

1. **Prompt**: goof description (plain language) + the `@goofs/goof-sdk` type surface + `@goofs/overlay-primitives` component signatures + one complete worked example bundle, as context. Still missing, and worth writing when M6 starts rather than before: the authoring judgement the types cannot carry — when to re-declare, when a control belongs on the desk, why a board ships empty. It should be derived from bundles that actually went wrong, not assumed up front.
2. **Generate**: through `packages/llm`'s abstraction (never a vendor SDK directly). Output is a **bundle**, not a file: `state.ts`, `logic.ts`, `view.tsx`, `controls.ts`.
3. **Validate**:
   - `tsc --noEmit` over the whole bundle together against the SDK types (this is what makes the goof's own `State` type meaningfully checked across logic and view);
   - lint bans: `fetch`, `XMLHttpRequest`, `node:http`, `node:fs`, `node:child_process`, dynamic `import()`, `dangerouslySetInnerHTML`, raw `document`/`window` access in the view;
   - **cross-file coherence check**: every control declared in `controls.ts` has a handler in `logic.ts` and vice versa; every field `view.tsx` reads exists on `State`. Cheap static checks that catch a real class of LLM mistake the compiler alone misses.
4. **Self-repair loop**: on failure, feed errors back prescriptively ("call X instead of Y", not just "type error at line 12"); cap at ~3 rounds.
5. **Compile, then store**: esbuild both halves; only on success write a new immutable `GoofDefinitionVersion` and cache the compiled artifacts by `bundleHash`. Load logic into the runtime, serve the view chunk to the overlay host. See [Storing generated code](#storing-generated-code) — the ordering matters: nothing that hasn't already compiled ever reaches the database.
6. **Escalate**: if repair doesn't converge, surface the last error in plain language on the control panel and let the streamer restate the problem — that becomes the next generation round (M7).

Static vs. LLM-enabled ([Architecture](Architecture.md)) maps onto this directly: a static goof stops after step 5 and just runs; an LLM-enabled goof's generated logic calls `goof.llm.complete` live, rather than the codegen pipeline running again.

## Data model

The load-bearing split: **a goof's code is a separate entity from a streamer's use of it.**

[Architecture](Architecture.md) already anticipates promoting popular goofs into a curated, tested roster, and [Business Model](Business%20Model.md)'s free tier is "3 static goofs per month, picked from the library" — both of which mean one goof's code is run by many streamers, each with their own state, their own overlay URL, their own config. If code and state share a row, that future is a migration through every goof ever generated. The split costs nothing now.

- `Streamer` — id, twitchUserId, twitchLogin, twitchAccessToken (enc), twitchRefreshToken (enc).
- `GoofDefinition` — id, name, description, kind (`static` | `llm-enabled`), origin (`generated` | `library`), authorStreamerId (null for library goofs), visibility (`private` | `library`). *Identity only.*
- `GoofDefinitionVersion` — (definitionId, version), files (JSON `path → contents`), bundleHash, controlsManifest, capabilities, sdkVersion, compiledAt. *The code. Immutable. No streamer's data in here.* See [Storing generated code](#storing-generated-code).
- `GoofInstance` — id, streamerId, goofDefinitionId, **pinnedVersion**, **running** (persisted, so a runtime restart resumes what was live), controlValues (persisted values of valued controls — see [Controls](#controls-are-published-not-statically-declared)), themeOverrides, **voiceBindings** (voice alias → `{ provider, voiceId }` — the vendor is part of the binding, so one goof can voice two roles on two vendors), anchor, overlayToken. *One streamer's installation of a definition.*
- `GoofStateSnapshot` — keyed by goofInstanceId: `{ version, updatedAt, data, controls, pool }`. `data` is the opaque state blob the platform never parses; `controls` is the goof's currently published control list, stored so the panel can render before the goof starts; `pool` is the opt-in viewer pool, stored so a mid-stream restart doesn't force everyone to `!play` again. Written through on publish, coalesced to at most one write per instance per ~250ms plus a flush on shutdown.
- `GoofUsageEvent` — streamerId, goofInstanceId, goofDefinitionId, kind (`tts` | `llm`), provider, model, voiceAlias, characters, inputTokens, outputTokens, createdAt. One row per metered external call. *Deliberately holds no foreign keys* — everything else cascades from the streamer or the instance, which is right for state and wrong for a financial record: deleting a goof must not erase what it already spent, and a re-added goof must not come back with a clean slate. `provider` is on every row because rates differ per vendor and switching TTS vendor here is a config rebind by design; `model` is the provider-side SKU the rate hangs off (an LLM model id, or the concrete voice id for speech). Raw quantities only — no rate is applied, since the goof-token conversion rates are an open question in [Business Model](Business%20Model.md) and a markup baked in at this layer would have to be un-applied to reprice history.
- `GoofGenerationAttempt` — definitionId, round, files, errors, model, token counts. Failed and successful attempts alike; never a load path.
- Viewer pool is the runtime's working copy in memory, persisted with the state snapshot above (changed from the first plan, which made it ephemeral — losing it on a mid-stream restart is user-visible in a way losing it never justified).

Notes on the shape:

- **`overlayToken` lives on the instance**, not the streamer and not the definition — so revoking one goof's Browser Source URL doesn't invalidate every other one the streamer has configured, and two streamers running the same library goof never share a URL.
- **Instances pin a definition version.** A curated library goof getting a fix must not change under someone's live stream; upgrades are an explicit action between streams. This is the whole reason `version` exists.
- **Config is instance-level, state is instance-level, code is definition-level.** Voice bindings, theme overrides, and anchor position belong to the streamer's installation — baking them into the bundle would make a shared goof unshareable the moment two streamers want different voices. Since valued controls persist per instance, goof-owned config needs no separate declaration mechanism; voice bindings are *platform*-owned instead, because audio is the platform's end to end and a goof publishing a voice picker would be publishing a vendor's vocabulary.
- **One compiled module serves many instances.** Because a goof holds no module state and receives its context as an argument, the runtime compiles a definition once and calls it once per instance with a different `GoofContext`. This falls straight out of capability-passing — the first build's `Map<streamerId, session>` singleton, which goof code reached into by ID, could not have supported it at all. Worth noting as concrete evidence that contract choice pays off beyond sandboxing.
- **Sandboxing gets more urgent here**, not less: shared library code running for many tenants is exactly the multi-tenant/untrusted case [Architecture](Architecture.md) says needs real isolation. Still deferred for a self-dogfooded MVP; the point is the deferral has a clear expiry.

**In MVP scope**: the schema split, and the runtime running instances rather than streamers. **Out of scope**: publishing/curation flow, a library browser, version-upgrade UX, cross-streamer sharing. We build the shape, not the feature.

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

## Dry-mode

Unchanged from v1, which got this right: a `ChatSource` interface with `TwitchChatSource` (real EventSub) and `SimulatedChatSource`, behind a `ChatSourceRouter` that is what's actually bound into the session. Mode switching calls `router.setActive(newSource)`, so a goof's handler registrations — made once at startup against the router — never move and the goof never restarts. Generated code cannot tell which source is live, per [Architecture](Architecture.md).

**One source at a time is a limit, not the design.** The router binds exactly one active source, which is right for "Twitch or the simulator" and wrong for a streamer live on two platforms at once — and "one chat versus the other" is a goof worth having, which is why `ChatMessage` carries its origin from now on. Getting there means the router becomes a fan-in over N bound sources rather than a switch between two, `ChatMode`'s `"dry" | "live"` binary becomes a set of connections each of which is real or simulated, and the panel grows per-connection controls instead of one toggle. Two smaller consequences worth remembering when it lands: the viewer pool is keyed by `userId` alone, which is only unique *within* a source, and content policy is per instance where it may want to be per connection, since platforms differ in what they require. The contract half is done now because it is the half that would be expensive to retrofit through generated goofs; the plumbing waits for a second real provider.

**This same router is the multi-platform seam**, which is worth stating because v1's framing of it as "real vs. simulated" undersells what it already is. Chat is a provider abstraction over Twitch, YouTube, Kick and whatever follows; `SimulatedChatSource` is simply one more provider rather than a special case. Adding YouTube is then a new `ChatSource` implementation and nothing else — no goof changes, no contract change, and dry-mode works for it on arrival for free. Two consequences for the near term: `ChatMessage` must stay free of Twitch's vocabulary (no `badges`, no raw IRC tags — a normalized shape only), and the filter below belongs on the router rather than inside any one provider, so every source is filtered by construction rather than each one remembering.

**Filtering sits between the router and the goof.** Content policy is applied once on ingestion, configured per instance by the streamer, covering every goof that reads chat rather than only those that voice it. This is separate from the XSS escaping in the security posture section: escaping renders hostile markup harmlessly and still puts the words on stream, which is not the problem being solved here.

The seam is built and applies no policy: `FilteredChatSource` wraps the source each instance's context is given, and the filter it is handed passes everything through. Placement first, rule later — the placement is what a goof cannot opt out of and generated code cannot forget, and it is the part that would be expensive to retrofit through every consumer of chat. Twitch already drops the worst of it channel-side, which makes a pass-through a tolerable first implementation; per-instance policy configuration is the missing half.

The control panel's platform section gets the dry/live toggle plus simulated message and `!play` injection. Per [Main (Draft)](archive/Main%20(Draft).md) (archived), the LLM generating dry-mode chatter is given the goof's description so simulated chat is plausible for *that* goof rather than generic filler.

## Twitch integration

- **OAuth**: Authorization Code flow from a "Connect Twitch" button. Scopes: `user:read:chat`, `user:write:chat` (+ `moderator:read:chatters` only if we fall back to that pool source). Tokens encrypted at rest in SQLite, keyed by Twitch user ID; refresh proactively rather than on a mid-stream 401.
- **Chat ingestion**: Twurple EventSub WebSocket, `channel.chat.message`, inside the runtime process. Handle `session_reconnect` correctly — open the new session before closing the old one.
- **Random viewer selection**: opt-in pool via chat command (`!play`), not the raw `chatters` API — being TTS'd and shown on stream is high-visibility, so consent-by-opt-in is the right default. `chatters` stays a documented fallback if the opt-in pool runs dry.

## Security posture for MVP

Real now: encrypted tokens at rest, per-goof overlay URL gating, egress restricted structurally (capabilities-only surface + lint) even though nothing is sandboxed, chat-derived text escaped by construction in generated views, and — new, and the point of the rewrite — **a capability-passing API shape that a sandbox can slot behind without changing a single generated goof**.

Explicitly not real yet, per [MVP](MVP.md): actual sandboxed/isolated execution. Acceptable while the runtime is single-tenant and self-dogfooded and generated code isn't attacker-controlled.

**Auth for MVP is deliberately thin**: one seeded streamer, identified by env config, with Twitch OAuth used for *chat authorization* rather than as a login system. [MVP](MVP.md)'s success criterion is explicitly self-dogfooded with no external users, so a signup/session layer would be scope with no one to serve. Worth stating plainly because the schema now carries multi-streamer, multi-instance shapes and could otherwise be misread as implying real multi-tenancy already exists. The control panel is reachable by anyone who can reach the box until that layer lands — fine for a single-user dogfood on a URL nobody has, not fine the moment a second person gets an account.

## Build sequence

The guardrail that was missing last time: **every milestone from M2 on is "done when" it works for two structurally different goofs** — the MVP viewer-spotlight goof *and* Bingo Board from the [Goof Catalog](Goof%20Catalog.md). If a milestone can be satisfied by hardcoding the spotlight goof, its "done when" is written wrong.

### Why two goofs, and why Bingo

With one goof, "correctly generic" and "hardcoded to this goof" are observationally identical — every test passes either way. That is exactly how the first build shipped an `OverlayState` containing `selectedViewer` while every milestone passed. A second goof is the only thing that makes the difference visible; a generalization can't be validated against a single instance.

Bingo differs from the spotlight goof on all four goof-owned parts, and each difference stresses something that broke or would break:

| Difference | What it catches |
|---|---|
| State is a collection (`cells[]`, `marked[]`), not flat scalars | The first build's `publishOverlayState` shallow-spread merge quietly does the wrong thing on arrays. Spotlight would never surface it. |
| Controls carry payloads ("mark square 7") | Parameterized actions are the most likely place a "generic" control system turns out not to be. The old closed union never had to handle one. |
| The view is a grid | Forces `Board`/`Cell` into the graphics library; proves the overlay host isn't avatar-shaped. |
| **It uses no capabilities at all** — no chat, no pool, no TTS | The sharpest property: proves the runtime lifecycle isn't welded to the Twitch socket or the TTS queue. A goof touching nothing external is the strongest available evidence the platform assumes nothing about what a goof consumes. |

And it is nearly free to run: no LLM tokens, no ElevenLabs characters, no Twitch connection, no live viewers, **no credentials**. That is what makes it a test rather than a ceremony — it runs in CI on every commit, forever. A contract test requiring a live Twitch stream with real viewers gets run twice and then never again. Given that the first build could exercise neither Twitch nor codegen for lack of credentials, "runs in any environment including a fresh checkout" is worth a great deal here.

It is also not throwaway. Per [Business Model](Business%20Model.md) it is precisely the free-tier shape — server compute only, no metered spend — and the fixture ships as product.

One clarification, since the [Goof Catalog](Goof%20Catalog.md) entry was later corrected: Doug's actual Bingo goof has *chat fill the board*, so the real catalog entry needs chat and optionally an LLM. The contract fixture is a deliberately **reduced, static** variant — the board, the marking, the win lines, and nothing external. That reduction is the point rather than a compromise: a goof declaring `[]` capabilities is the strongest available evidence the platform assumes nothing about what a goof consumes, and it is what keeps the test runnable in CI with no credentials. It also exercises the half of the primitive set that has nothing to do with external services — durable collection state, grid controls, board rendering — which the free tier is built out of and which a spotlight-shaped platform would leave untested. Adding the chat-submission layer later upgrades the fixture into the full catalog goof without invalidating anything below.

Alternatives lose on cost, not merit. *Only N people can watch this stream* is arguably a better stressor — it needs Twitch viewer-count stats, a capability `GoofContext` lacks, so it would force a second data source into the abstraction — but exercising it needs live Twitch and real viewers, so it can't be the continuous test. *Chess* would confound "the contract is wrong" with "chess is hard." *Chat vs Anyone* burns LLM tokens per run.

**The honest limitation**: Bingo is *less* demanding than spotlight on nearly every axis — no async, no external I/O, no timing. It proves the platform isn't spotlight-shaped; it does not prove the platform is broad enough for the hard catalog goofs. Hence [the dry-run against three more catalog entries](Contract%20Dry-Run.md) before M6 (see [Risks](#risks)), and hence *Only N people* as the first post-MVP goof — it forces the stats capability in, which is the gap Bingo structurally cannot reveal.

Status: **M0 partial, M1 partial, M2–M5 done, M6 partial, M7 onward not started.** Marked per milestone below.

- **M0 — Foundations.** *(Partial.)* Scaffold, SQLite, and secrets are wired and the two processes run; `litestream` is not set up, nothing has been deployed to a box, and `docker compose build` has still never been run. Turborepo scaffold with the package layout above, Docker + Caddy on the Hetzner box, Twitch dev app registered, ElevenLabs account, SQLite + `litestream` initialized, secrets wired. *Done when*: web app and runtime both deploy on the box and can make one HTTP call to each other. **Also: `docker compose build` actually runs** — it never has.
- **M1 — Twitch auth + chat plumbing.** *(Done.)* OAuth connect flow, encrypted token storage + refresh, EventSub listener in the runtime. *Done when*: a message typed in a real Twitch chat produces a log line in the runtime process — met, see [Build Notes](Build%20Notes.md#the-first-live-twitch-run). The suspicion that "the Twurple call shapes need fixing" was correct: three defects came out of it, none of which would have produced an error message. `sendMessage` remains unexercised, since it posts into a live channel.
- **M2 — The contract.** *(Done.)* All three "done when" conditions are automated in `apps/runtime/test/contract.test.ts` and pass; the restart condition was additionally verified against a real killed-and-restarted process. `packages/goof-sdk` types, `packages/platform-primitives` implementations, `runGoofBundle(bundle, context)` loader, published-control declaration → dispatch path, durable opaque state with rehydration, instance start/stop lifecycle, definition/instance schema split. *Done when*: (a) two hand-written bundles (spotlight and bingo) both run against the same platform with **zero goof-specific code in any shared package** — verified by grepping `packages/types` and `packages/platform-primitives` for goof concepts and finding none; (b) **two instances of the same definition run concurrently with fully independent state** — the cheapest possible proof the definition/instance split and the context-passing actually hold; and (c) **killing and restarting the runtime mid-session restores state, controls, and viewer pool** for both goofs, with a half-marked bingo board still half-marked.
- **M3 — Generic overlay host + control panel + graphics library.** *(Done.)* All three "done when" conditions verified against both goofs running on real processes. Two deviations worth knowing: a view chunk bundles its own React and exports a synthesized `mount()` rather than being rendered by the host's React — a view whose components use hooks cannot be rendered by a different React instance — and the audio bridge is passed into that `mount()` rather than reaching the view through context, keeping the same capability-passing shape as the backend. The host's audio graph landed here too, since `SpeakingAvatar` is meaningless without it; what remains for M4 is real ElevenLabs delivery, simultaneous speakers, and the metering hooks. Host mounts a bundle's view with the `<View state controls />` contract; panel renders published controls (including `grid`) and persists valued ones; platform controls section (dry/live, inject, reset state, start/stop); `@goofs/overlay-primitives` with tokens, `Stage`/`Anchor`, and the components both test goofs need (`SpeakingAvatar`, `NameTag`, `Board`); WS + snapshot on `goofInstanceId`, with pushes coalesced to frame rate. *Done when*: (a) switching which goof instance is loaded changes both the overlay and the panel's controls **with no redeploy and no code change**; (b) **a goof re-declaring its controls at runtime re-renders the panel live**, with bingo's grid as the case; and (c) **changing one theme token value visibly restyles both goofs, with no bundle regenerated**.
- **M4 — TTS + audio-reactive animation.** *(Done.)* All three "done when" conditions verified in a real browser against both real servers, and the first two are asserted on every run of `pnpm test:browser`. Platform-owned audio delivery; 5-channel concurrency budget with newest-first drop policy; speaker-bound `SpeakingAvatar`; per-instance metering hooks on every TTS/LLM call. Two things worth knowing about how the metering landed: usage rows carry **no foreign keys**, because every other table cascades from the streamer or the instance and a financial record must not be erased by deleting the goof that spent it; and the LLM meter fires *after* the call, from the vendor's own reported tokens, replacing a pre-call `prompt.length` that billed for calls which never happened. Pricing is deliberately not in the runtime — the rows hold raw characters and tokens, since the goof-token rates are still an open question in [Business Model](Business%20Model.md). *Done when*: a real chat message from the selected viewer produces spoken TTS with visible motion **without the goof's code touching an audio URL**; two speakers voiced simultaneously animate independently; and bingo still renders correctly alongside (proving the overlay host isn't TTS-shaped).
- **M5 — Dry-mode.** *(Done.)* Verified against a real runtime process as well as in the harness: starting the cast fills the spotlight goof's pool with twelve fabricated viewers, a reroll selects one, and that viewer's generated chatter is spoken — with no real viewer, no hand-typed message, and no API key. `ChatSourceRouter` + simulated injection from the control panel + description-aware chatter generation. *Done when*: the full M4 flow works with zero real viewers.

  Three things about how it landed. **Dry-mode turned out to be a property, not a feature**: any capability behind a provider abstraction gets rehearsal for free by swapping the implementation, so wherever rehearsal was hard to build, that was a missing abstraction reporting itself. That is what surfaced the one place the capability-passing rule was still broken — `platform-primitives` *imported* `llmGenerateText` while chat and TTS were both injected — and `@goofs/llm` is now a provider registry shaped like `@goofs/tts`, with a deterministic `fixture` that ships as product rather than as a test hack. Second, **rehearsal fabricates an audience rather than a message**: a cast of twelve viewers with stable ids who read the goof's own registered pool commands and opt in unprompted, because a pool-based goof does nothing until its pool is populated and the old inject form meant typing `!play` twelve times by hand. Third, **bursts exist because nothing else exercises the load path** — frame-rate coalescing, the TTS channel budget and newest-first drop never engage at a conversational rate, so they had never been exercised by anything.

  Deliberately *not* built: stats and polls. Both were candidates for "fake it the same way", and both were declined — neither has a real provider either, so the fake would have been the only implementation of an interface designed against nothing, which is precisely how the first build shipped `selectedViewer`. Chat and TTS earned their abstractions by having two real implementations each. Stats arrives with *Only N people can watch this stream*, which forces its shape honestly.
- **M6 — LLM codegen pipeline.** *(Partial. The headless half runs: `@goofs/codegen` turns a description into a validated bundle through a capped repair loop, and `pnpm --filter @goofs/runtime generate-goof` drives it and compiles the result. Given bingo's seed description — bingo being deliberately not the worked example — `deepseek-v4-pro` produces a plausibly usable bingo on the first round and `deepseek-v4-flash` does not, across three runs; see [Build Notes](Build%20Notes.md#verified-for-real-vs-only-written) for what each got wrong and why the answer is generated tests rather than more prompt rules. The "done when" is still not met: spotlight is untried and is the worked example, so regenerating it would prove little, and nothing generated has ever been run. What the model is sent is [The Generation Prompt](The%20Generation%20Prompt.md). What is missing is everything that makes it a product rather than a command: generated tests, usage attribution, storage, the screens, triage. See [Build Notes](Build%20Notes.md#suggested-next-steps).)* *(Gated on the [contract dry-run](Contract%20Dry-Run.md), which is done, as is its one blocking finding — speech now has a completion signal. The user-facing flow this milestone builds is specified in [Goof Creation Flow](Goof%20Creation%20Flow.md), which supersedes the sketch below on two points: generated bundles carry their own tests, and M7 collapses into this milestone rather than following it.)* Prompting, bundle generation, validation incl. cross-file coherence, repair loop, storage, esbuild compilation of both halves. One dry-run leftover belongs inside this milestone rather than before it: the determinism fix (`goof.random()`/`goof.now()`, with the globals banned in `rules.ts`) — a repair loop that cannot reproduce the bug it is fixing is the risk this milestone is most exposed to. The prompt also has to teach `llm.generateObject`'s descriptor, which is new since the dry-run and is the shape every model-driven goof will reach for. *Done when*: **deleting both hand-written bundles and describing each goof in plain language regenerates them both** — spotlight *and* bingo — end to end. Two goofs, not one; a pipeline that only reproduces the goof it was tuned on has proven nothing.
- **M7 — Debugging UX.** Plain-language error surfacing, symptom → repair round as a distinct flow (not just re-submitting the same generate form). *Done when*: a deliberately broken description produces a visible actionable error and a follow-up round fixes it.
- **M8 — Dogfood.** Arthur (or a friend) runs the spotlight goof live — dry-mode tested first, then real. *Done when*: [MVP](MVP.md)'s success criteria is met.
- **M9 — Remaining tests.** Unit tests on platform-primitives (pool selection, state merging, coalesced writes) and codegen (validation + repair loop against a mocked LLM). The first build found both of its real bugs by manually walking the dry-mode flow, which is the argument for automating it.

**The contract harness is M2's deliverable, not M9's.** M2's three "done when" conditions — two goofs on one platform, two instances of one definition, restart preserving state — are exactly the regression suite for the thing that failed last time, and Bingo was chosen partly so they can run in CI with no credentials and no metered spend. Writing them as an automated harness at M2 costs little and means every later milestone is checked against them for free; leaving them as manual checks at M9 means they're run once. This is a change from the first plan's ordering, and the reason for it is that the contract is the artifact most worth protecting.

## What survives from the first build

The first build has been deleted — this section is a record of what was kept and why, not a proposal.

**Still on disk**, because none of it depends on the old contract:

- `apps/runtime/src/chatSource/{router,simulated,twitch}.ts` — the ChatSourceRouter design was the one thing v1 got unambiguously right. (`twitch.ts` remains unverified against a live Twitch app.)
- `apps/runtime/src/{env,db,wsServer}.ts` — `wsServer` needs rekeying from `streamerId` to `goofInstanceId`, otherwise intact.
- `packages/db/src/{client,crypto}.ts` — SQLite/Drizzle setup and token encryption.
- `packages/primitives/src/tts.ts` — the ElevenLabs call and the silent-WAV dev fallback; moves to `platform-primitives` and gains the per-streamer queue.
- `packages/llm/src/index.ts` — provider abstraction, contract-independent.
- `apps/web/src/app/api/twitch/{connect,callback}` — OAuth flow.
- Root scaffolding: Docker, Caddyfile, turbo, pnpm workspace, tsconfigs, `.env.example`.

**Deleted**: `packages/types` (the source of the failure), all of `packages/primitives` except `tts.ts`, all of `packages/codegen`, `db/schema.ts`, the runtime's `index`/`httpServer`/`goofSession`/`goofRunner`/`goofs`, both web pages (control + overlay), `api/actions`, `api/goofs`, `lib/runtimeClient.ts`, and the v1 SQLite database and generated artifacts.

**Harvested** before deletion, and since re-homed as working code rather than notes: the audio-reactive animation math (now `apps/web`'s overlay audio graph plus `SpeakingAvatar`), the opt-in viewer pool logic (now `platform-primitives/pool.ts`), and the banned-API lint rules (now `packages/codegen/src/rules.ts`, with tests asserting each ban fires). The staging file they passed through is gone.

### Known dangling references — resolved in M2

The tree built again once M2 landed. Kept as a record of what the rebuild had to reconnect:

- ~~`chatSource/*` imports `ChatMessage` from `@goofs/types` and `ChatSource`/`Unsubscribe` from `@goofs/primitives`~~ — all three now come from `@goofs/goof-sdk`.
- ~~`wsServer.ts` keys subscribers by `streamerId`~~ — rekeyed to `goofInstanceId`.
- ~~`web/src/app/page.tsx` and `api/twitch/callback` redirect to `/control/{streamerId}`~~ — both now point at `/`; the goof-instance-aware control panel is M3's, so pointing at a route that doesn't exist yet was replaced rather than left dangling.
- `env.ts` in both apps still carries `STREAMER_ID` from v1's single-tenant seeding — **still true, and still correct** for a self-dogfooded MVP with no auth layer. `.env` remains untouched (it holds real secrets).
- ~~`packages/db/src/index.ts` no longer re-exports `./schema`~~ — restored, alongside generated migrations that apply on database open.

Every package in the target layout now exists. `packages/overlay-primitives` landed in M3 with the overlay host that mounts it, and both contract goofs gained their `view.tsx` at the same time.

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
- **TTS audio accumulates on local disk** unboundedly; needs a TTL, then object storage.
- **The one that would change the architecture most, and isn't a problem today**: WS fan-out is currently ~3 connections per streamer, because viewers interact through Twitch chat rather than our site. The moment a goof needs a viewer-facing page — a voting UI, a "you're on stream" page — that becomes 10,000 connections and the dominant scaling problem, ahead of everything above. Worth treating as a deliberate architectural decision when it comes up, not something a goof can introduce casually.

## Risks

- **The contract is still too narrow, discovered on goof #3.** *(Dry-run done; four gaps found, see [Contract Dry-Run](Contract%20Dry-Run.md).)* The two-goof rule catches most of it, but the catalog has goofs (chess board state, D&D personas with per-character voices, viewer-count-driven curtain) whose needs aren't in `GoofContext` yet. The mitigation — dry-run the contract against three more catalog entries before codegen is tuned — was carried out against those exact three, by writing and typechecking real bundles rather than reasoning on paper. Most of the surface held: voice aliases carry a three-persona cast unchanged, re-declared control families cover both new shapes, and durable opaque state covers per-viewer entity state. What broke: **speech has no completion signal**, so the *cast + script player* primitive the catalog confirms across four entries cannot sequence its lines on any of them; **there is no `stats`**, so the curtain goof cannot be written at all and cannot even declare itself honestly; **`llm.complete` returns a string**, so every persona goof hand-rolls prompt-for-JSON while `@goofs/llm` already has `generateObject`; and **goofs are non-deterministic by construction**, so no rehearsal replays and no repair round reproduces. Only the first is genuinely M6-blocking. The residual risk is unchanged in kind: three bundles that never ran find gaps in the contract's shape, not the ones that appear at a real chat rate.
- **Generated views are an XSS surface** — chat text is attacker-controlled and generated code renders it. Mitigated structurally (React escaping + lint bans), but this is the one place where "the LLM wrote something weird" has a security consequence rather than just a broken goof.
- **The graphics library ossifies too early.** A component vocabulary drawn from six catalog entries will be wrong for the seventh, and a too-rigid library recreates the plugin-system failure [Vision](Vision.md) rejects — just at the view layer instead of the logic layer. Mitigation: the enforcement rules are warn-level for "you could have used a component," hard-fail only for raw values and unsafe rendering; and the vocabulary is expected to grow as catalog goofs get built, not to be right on the first pass.
- **EventSub reconnect races** dropping chat mid-stream — dual-socket reconnect handoff, plus basic alerting on the runtime.
- **TTS concurrency ceiling** under bursty chat — our own 5-channel budget plus a drop policy sits inside `tts.speak` from the start, never a goof's responsibility. Ceilings differ per provider and per plan, so the channel count is worth re-checking against whichever provider is configured before raising it; it belongs on the provider, not hardcoded in the director.
- **Self-repair loop not converging** on M6, now harder than v1 because the LLM writes four coordinated files instead of one. Mitigations: the worked example in the prompt, the cross-file coherence checks, and overlay-primitives being high-level enough that view code stays short. Watch this closely — if it doesn't converge, the fallback is generating `view.tsx` against a tighter component vocabulary, not going back to a fixed overlay.
- **Self-hosting means no managed platform safety net** — we own uptime, TLS, backups, monitoring. Acceptable for margin at dogfood scale.
- **Single VPS is a single point of failure** — fine for a self-dogfooded stream, not a shape to carry into a paying multi-tenant product without re-costing redundancy.
