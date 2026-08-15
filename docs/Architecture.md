## Components

Every goof is made of three parts, and **all three are generated** — they ship together as one bundle (a goof *definition*, see below):

- **OBS overlay** — the goof's own view code, mounted into a generic host page we serve. Gated to a per-goof-instance URL, not publicly accessible.
- **Backend script** — the code driving the goof's logic, combining our primitives.
- **Control panel** — the goof *publishes* its controls (reroll, start/stop listening, mark a square); our panel renders whatever it currently publishes. Published rather than statically declared, because a goof should be able to invent controls for whatever the streamer described — a bingo square per cell, a chess piece per viewer — which no fixed list can express.

## Platform vs goof: the ownership boundary

The single rule the codebase has to hold: **nothing goof-specific may live in a shared package.** If adding a second goof means editing our source, the boundary has been broken.

A goof owns four things: its **state shape**, its **backend logic**, its **overlay view**, and its **declared controls**. The platform owns everything else — Twitch connection, dry/live switching, realtime fan-out, state persistence, TTS queueing, the overlay host shell, the control panel shell.

The platform treats goof state as **opaque**: it stores `{ version, updatedAt, data }` and never reads inside `data`. It never enumerates a goof's controls in its own types; the control wire format is `{ controlId, value }`, open by construction.

State is **durable**. Neither an overlay reload nor a runtime restart may lose it — a streamer should not lose a half-marked board because we deployed mid-stream. Resetting is an explicit platform control, never something that happens by accident of process lifetime.

Audio is **the platform's**, end to end: a goof asks for text to be spoken *as* a named speaker, and delivery, playback, autoplay policy, channel concurrency, and the audio-reactive animation are ours. A goof never handles an audio URL. It never names a vendor's voice either — it names a **voice alias** for a role, which the streamer binds to a concrete voice on their instance, so one definition runs with different voices per streamer and changing speech vendor rebinds config rather than breaking every goof that ever asked for a voice. Several speakers may be voiced at once, so the platform runs a small fixed number of channels and enforces what happens when they're full — none of which generated code should have to reason about. This is what makes consistent TTS presentation a property of the system rather than something each generated goof is trusted to get right.

Corollary: **capabilities are passed into generated code, never imported by it.** A goof's entry point receives one context object carrying everything it may do. No module-level registries the goof reaches into — those cannot survive an isolate boundary, which makes them incompatible with the sandbox below; they quietly cap the product at one goof per streamer; and they make it impossible to run one definition as many instances (below), since the same loaded module could not serve two streamers at once.

(This is written down because the first MVP build got it wrong in exactly these ways — see [Implementation Plan](Implementation%20Plan.md).)

## Generation vs runtime

Not every goof needs an LLM running live:

- **Static goofs**: the LLM generates the goof's code once, at creation time. From then on it just runs deterministically during the stream — no LLM involved live.
- **LLM-enabled goofs**: the LLM is part of the live runtime itself (e.g. AI personas reacting to chat in real time).

Future: analyze what goofs users generate, and promote the most common ones into a permanent, tested roster — reviewed manually and optimized, rather than staying as one-off LLM output per user.

## Definitions vs instances

That roster only works if **a goof's code is a separate entity from a streamer's use of it**:

- a **definition** is the bundle (state shape, logic, view, controls) — authored once, whether generated for one user or curated into the library;
- an **instance** is one streamer's installation of a definition, holding *their* state, *their* config (voice, theme, position), and *their* overlay URL.

One definition, many instances. This is what lets a library goof be run by every streamer at once without their boards, viewers, or overlays colliding — and it's why the free tier's "3 goofs picked from the library" ([Business Model](Business%20Model.md)) is a row per streamer rather than a copy of the code per streamer.

Instances pin a definition version, so improving a shared goof never changes it underneath someone's live stream.

This also raises the stakes on the sandbox below: shared code running for many tenants *is* the multi-tenant untrusted case.

## Data sources & dry-mode

Dry-mode isn't a separate sandboxed environment — it's the same live goof runtime, but the Twitch chat / Twitch stats data source is swapped for a simulated one. A goof shouldn't need to know or care whether its chat/stats input is real or simulated; that's an abstraction the runtime provides, not something the goof's code branches on.

## Primitives & hosting

Primitives are the ready-to-go TS scripts/types we build and maintain (Twitch, speech synthesis, LLMs, others). LLMs combine them to produce a goof; they're the only way a goof's code touches the outside world. Where a primitive fronts a commodity service with several vendors — speech synthesis, LLM inference — the vendor sits behind a provider interface in its own package, and **no vendor's name or vocabulary appears anywhere else**. That spend is metered and marked up ([Business Model](Business%20Model.md)), so being able to shop cost and quality per vendor is a business capability; and a vendor's vocabulary leaking into the goof contract would make it unswappable exactly when leaving becomes attractive. They come in two halves: **server-side primitives**, reached through the context object passed into a goof's backend logic, and **overlay primitives**, the client-side components a goof's view composes.

Primitives should stay high-level (not thin `fetch` wrappers): the narrower the surface, the less the LLM has room to reinvent.

## The overlay graphics library

Generated overlays must not each invent their own look. A streamer running three goofs should see one coherent visual system, not three; so the overlay half of the primitives is a **graphics library**, not just a handful of components — a shared vocabulary of layout anchors, components, motion, and design tokens (sizes, spacing, type scale, colors, easings, durations).

A generated view composes that library and references tokens; it does not write raw pixel values, colors, or its own keyframes. This is enforced at validation, not left to habit — the same posture as escaping chat-derived text — because "the LLM chose 24px this time and 31px next time" is exactly how visual consistency dies.

Tokens are **data, not code**: the overlay host resolves a theme at runtime, so restyling every goof at once is a value change with no regeneration. The streamer-facing UI for editing a theme is a later feature; keeping the theme layer addressable from day one is what makes it cheap to add rather than a retrofit through every goof ever generated.

The library also narrows what codegen has to get right. A view assembled from known components is shorter, more likely to compile, and more likely to *look* correct than one built from arbitrary markup — so the design system is a codegen-reliability mechanism as much as a design one.

## Security model

Backend scripts are LLM-generated, running multi-tenant on our infra — that needs real isolation, independent of who can view any given page:

1. **Sandbox the execution** — each goof's backend script runs isolated per tenant: no filesystem access, no raw network, resource/time limits.
2. **Capability-restricted API surface** — generated code can only call our primitives; it never gets raw network egress (e.g. `fetch`) of its own. Primitives are the only thing with real API access.
3. **Sanitize anything chat-derived** before it's rendered — Twitch chat is attacker-controlled input by nature, independent of who can open the overlay page. Since the overlay view is itself generated, this has to be structural rather than a habit: escape-by-default rendering, plus banning raw-HTML injection and network calls in view code at validation time.

Gating overlay/control-panel URLs to the streamer is still good hygiene (stops someone stealing a streamer's private page), but it isn't the security boundary — the sandbox and the primitive-only API surface are.
