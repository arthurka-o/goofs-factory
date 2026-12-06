# Architecture

The rules below are the ones this codebase has to hold. Where a rule is mechanical, the check
that holds it is named: the prose is the reasoning, the check is the enforcement, and the check
is what fails when the rule is broken.

## Components

Every goof is made of three parts, and **all three are generated** — they ship together as one
bundle (a goof *definition*, see below):

- **OBS overlay** — the goof's own view code, mounted into a generic host page we serve. Gated to
  a per-goof-instance URL, not publicly accessible.
- **Backend script** — the code driving the goof's logic, combining our primitives.
- **Control panel** — the goof *publishes* its controls (reroll, start/stop listening, mark a
  square); our panel renders whatever it currently publishes. Published rather than statically
  declared, because a goof should be able to invent controls for whatever the streamer described
  — a bingo square per cell, a chess piece per viewer — which no fixed list can express.

## Platform vs goof: the ownership boundary

The single rule the codebase has to hold: **nothing goof-specific may live in a shared package.**
If adding a second goof means editing our source, the boundary has been broken.

*Enforced by* `apps/runtime/test/contract-shared-code-isolation.test.ts`. The check exists
because the rule was violated silently once: `packages/types` shipped an `OverlayState` whose
fields were one goof's, and every test still passed.

A goof owns four things: its **state shape**, its **backend logic**, its **overlay view**, and its
**declared controls**. The platform owns everything else — streamer auth (Twitch OAuth) and
sessions, the dashboard, chat and stats connections, dry/live switching, chat input filtering,
realtime fan-out, state persistence, TTS queueing, the overlay host shell, the control panel
shell.

The platform treats goof state as **opaque**: it stores `{ version, data }` and never reads inside
`data` (`packages/goof-sdk/src/schema.ts`). It never enumerates a goof's controls in its own
types; the control wire format is `{ controlId, value }`, open by construction.

**Capabilities are passed into generated code, never imported by it.** A goof's entry point
receives one context object carrying everything it may do. No module-level registries the goof
reaches into — those cannot survive an isolate boundary, which makes them incompatible with the
sandbox below; they quietly cap the product at one goof per streamer; and they make it impossible
to run one definition as many instances, since the same loaded module could not serve two
streamers at once.

*Enforced by* `packages/harness/src/lint.ts`: a bundle may import the SDK, the overlay library
and its own files, and nothing else.

State is **durable**. Neither an overlay reload nor a runtime restart may lose it — a streamer
should not lose a half-marked board because we deployed mid-stream. Resetting is an explicit
platform control, never something that happens by accident of process lifetime.

Audio is **the platform's**, end to end: a goof asks for text to be spoken *as* a named speaker,
and delivery, playback, autoplay policy, channel concurrency, and the audio-reactive animation
are ours. A goof never handles an audio URL. It never names a vendor's voice either — it names a
**voice alias** for a role, which the streamer binds to a concrete voice on their instance, so one
definition runs with different voices per streamer and changing speech vendor rebinds config
rather than breaking every goof that ever asked for a voice. Several speakers may be voiced at
once, so the platform runs a small fixed number of channels and enforces what happens when they
are full — none of which generated code should have to reason about. This is what makes consistent
TTS presentation a property of the system rather than something each generated goof is trusted to
get right.

Owning audio end to end includes knowing when it *stops*, which is the one fact the browser holds
and the server does not — so the overlay reports a line's ending back to the runtime, and it is
the only thing in the product that travels that direction. A goof asks to be told rather than
being handed a duration to sleep on, because a duration is a guess and a guess drifts out of sync
with the audio: invisible in review, obvious on stream. A cast reading a script is a recurring
shape in the [Goof Catalog](Goof%20Catalog.md), and it is unbuildable without this.

## Generation vs runtime

Not every goof needs an LLM running live:

- **Static goofs**: the LLM generates the goof's code once, at creation time. From then on it just
  runs deterministically during the stream — no LLM involved live.
- **LLM-enabled goofs**: the LLM is part of the live runtime itself (e.g. AI personas reacting to
  chat in real time).

"Static" describes the *runtime*, not the authorship: a static goof's logic is still generated, and
a lot of it should be. Board rules, scoring, elimination, turn order, win conditions — that's
ordinary deterministic logic the LLM writes once, and expecting it to come from a fixed library
would be the plugin system [Vision](Vision.md) rejects, just moved earlier. So static goofs need
**their own primitives** — durable collection state, grids and boards, timers, counters, structured
command parsing — and those are as much a part of the library as chat and speech are. It's a
mistake to treat the primitive set as being mostly about external services; the free tier is built
out of static goofs, and they cost us nothing but compute.

Future: analyze what goofs users generate, and promote the most common ones into a permanent,
tested roster — reviewed manually and optimized, rather than staying as one-off LLM output per
user.

## Definitions vs instances

That roster only works if **a goof's code is a separate entity from a streamer's use of it**:

- a **definition** is the bundle (state shape, logic, view, controls) — authored once, whether
  generated for one user or curated into the library;
- an **instance** is one streamer's installation of a definition, holding *their* state, *their*
  config (voice, theme, position), and *their* overlay URL.

One definition, many instances. This is what lets a library goof be run by every streamer at once
without their boards, viewers, or overlays colliding — and it's why the free tier's "3 goofs picked
from the library" ([Business Model](Business%20Model.md)) is a row per streamer rather than a copy
of the code per streamer. Instances pin a definition version, so improving a shared goof never
changes it underneath someone's live stream.

This also raises the stakes on the sandbox below: shared code running for many tenants *is* the
multi-tenant untrusted case.

## Data sources & dry-mode

**Chat is a provider abstraction, not "Twitch."** Twitch is the first implementation; YouTube,
Kick, and whatever comes next are additional ones behind the same interface. A goof reads `chat`,
not `twitch`, and one definition then runs unchanged for a streamer on any supported service. This
is the same posture as speech synthesis and LLM inference below — a vendor's vocabulary leaking
into the goof contract makes it unswappable exactly when adding a second one becomes attractive.

> **Under revision (2026-09-07).** The "same holds for stats and polls" extension is being
> reversed: platforms have no parity and never will (channel points, hype trains, bits are
> Twitch-only), so everything platform-specific beyond chat goes *per-platform* under a
> `goof.twitch` namespace rather than a neutral abstraction — the streamer picks the target
> platform before describing. Chat stays neutral (it's genuinely isomorphic and the versus goof
> needs the unified stream). The speech/LLM vendor ban is unaffected: those are swappable backends,
> not product choices.

Dry-mode falls out of this rather than being a separate mechanism: **simulated chat is just
another provider.** It isn't a sandboxed environment — it's the same live goof runtime with the
simulated source bound instead of a real one. A goof shouldn't need to know or care whether its
chat/stats input is real, simulated, or from a different platform than last stream; that's the
runtime's business, not something the goof's code branches on.

### Which connection a message came from is not the same question

A streamer broadcasting to two places at once makes "one chat versus the other" a goof worth
building — and origin is the *content* of that bit, so hiding it would make the goof impossible
rather than portable. So a message carries the identity of the connection that delivered it: an
opaque id to group by, and a label to render.

The distinction that keeps this from undoing the abstraction: a goof may learn **which** source a
message came from, never **what kind** of thing that source is. It groups by an id it never spells
out and displays the label the platform supplies, which makes the goof "whichever sources are
connected, in competition" — working for two platforms, or two channels on one, with the streamer's
connections as the only configuration. A goof that instead matches the id against a platform's name
is unswappable in exactly the way this section exists to prevent, and silently does nothing the
moment a streamer connects something else.

Dry-mode stays undetectable under this: the simulated source reports the identity of whatever it
stands in for, rather than announcing itself. Rehearsing a versus goof is then two simulated
sources with two identities, which is also the only practical way to test one — nobody
multi-streams to two live platforms to try a bit out.

### Chat input is filtered by the platform

Every goof that consumes chat gets filtered input — not just the ones that speak it aloud.
Filtering is a property of the chat primitive, applied on ingestion, so a goof cannot opt out and
generated code cannot forget it.

This is deliberately broader than the TTS path, which is only the most obvious hazard: viewer text
reaches a live audience through overlay rendering, LLM prompts, and speech alike, and a
goof-by-goof filter would be exactly the kind of thing an LLM omits on the seventh goof. The
streamer configures the policy on their instance — they know their channel and their platform's
rules better than we do — and the platform enforces whatever they set. Note this is a *content*
concern and entirely separate from the escaping rules in the security model below, which exist to
stop markup injection; escaping a slur renders it safely and still puts it on stream.

## Primitives & hosting

Primitives are the ready-to-go TS scripts/types we build and maintain (chat, speech synthesis,
LLMs, platform reach, others). LLMs combine them to produce a goof; they're the only way a goof's
code touches the outside world. Where a primitive fronts a **commodity service with interchangeable
vendors** — speech synthesis, LLM inference, and chat (Twitch/YouTube/Kick chat really is the
same message shape everywhere) — that vendor sits behind a provider interface in its own package,
and **no vendor's name or vocabulary appears anywhere else**. That spend is metered and marked up
([Business Model](Business%20Model.md)), so being able to shop cost and quality per vendor is a
business capability; and a vendor's vocabulary leaking into the goof contract would make it
unswappable exactly when leaving becomes attractive. They come in two halves: **server-side
primitives**, reached through the context object passed into a goof's backend logic, and **overlay
primitives**, the client-side components a goof's view composes.

*Enforced by* the vendor check in `contract-shared-code-isolation.test.ts` (no shared package and
no goof contract names a vendor) and by `packages/harness/src/lint.ts` (a bundle imports nothing but
the SDK).

Platform *reach beyond chat* — viewer count, follows/subs/raids, channel points — is the exception,
and deliberately: those aren't interchangeable (see the revision note under "Data sources &
dry-mode"). They live in a per-platform package (`packages/twitch`) that owns the platform's
vocabulary, surfaced to goofs as `goof.twitch.*`.

Primitives should stay high-level (not thin `fetch` wrappers): the narrower the surface, the less
the LLM has room to reinvent. The test is whether every caller has to finish the job by hand — if
they do, the primitive stopped one step short, and each generated goof will finish it differently in
code nothing can check. Asking a model for structured data is the clearest case: handed only a
string, every goof re-invents prompting for JSON, parsing it, and validating it, so a goof declares
the *shape* it wants instead and gets it back typed.

The same swappability rule that keeps vendor names out of the goof contract applies to libraries
in it. A goof describes a shape as a data literal rather than as a schema object, so no generated
bundle depends on the validation library we happen to use, and the model writes an example rather
than an API call — which is the thing it is best at.

## The overlay graphics library

Generated overlays must not each invent their own look. A streamer running three goofs should see
one coherent visual system, not three; so the overlay half of the primitives is a **graphics
library**, not just a handful of components — a shared vocabulary of layout anchors, components,
motion, and design tokens (sizes, spacing, type scale, colors, easings, durations).

A generated view composes that library and references tokens; it does not write raw pixel values,
colors, or its own keyframes. This is enforced at validation, not left to habit — the same posture
as escaping chat-derived text — because "the LLM chose 24px this time and 31px next time" is
exactly how visual consistency dies.

Tokens are **data, not code**: the overlay host resolves a theme at runtime, so restyling every
goof at once is a value change with no regeneration. The streamer-facing UI for editing a theme is
a later feature; keeping the theme layer addressable from day one is what makes it cheap to add
rather than a retrofit through every goof ever generated.

The library also narrows what codegen has to get right. A view assembled from known components is
shorter, more likely to compile, and more likely to *look* correct than one built from arbitrary
markup — so the design system is a codegen-reliability mechanism as much as a design one.

## Security model

Backend scripts are LLM-generated, running multi-tenant on our infra — that needs real isolation,
independent of who can view any given page:

1. **Sandbox the execution** — each goof's backend script runs isolated per tenant: no filesystem
   access, no raw network, resource/time limits.
2. **Capability-restricted API surface** — generated code can only call our primitives; it never
   gets raw network egress (e.g. `fetch`) of its own. Primitives are the only thing with real API
   access.
3. **Sanitize anything chat-derived** before it's rendered — Twitch chat is attacker-controlled
   input by nature, independent of who can open the overlay page. Since the overlay view is itself
   generated, this has to be structural rather than a habit: escape-by-default rendering, plus
   banning raw-HTML injection and network calls in view code at validation time.

Items 2 and 3 are enforced by `packages/harness/src/lint.ts` and checked by
`packages/harness/test/lint.test.ts`: a bundle may not fetch, may not import a node built-in, may
not touch `process`, may not use `dangerouslySetInnerHTML` or the DOM, and may import nothing but
the SDK. Item 1 is the platform's own isolation and is not code in this repository.

Gating overlay/control-panel URLs to the streamer is still good hygiene (stops someone stealing a
streamer's private page), but it isn't the security boundary — the sandbox and the primitive-only
API surface are.
