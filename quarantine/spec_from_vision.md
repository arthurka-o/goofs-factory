# Spec — Goofs Factory, from the product up

*This document states the product and its forced requirements. It deliberately describes no
existing implementation. It exists so that an architect can design this system from first
principles and be judged against the result.*

---

## 1. The product

**Problem.** Streamers run elaborate interactive stream segments — chat-driven games, TTS-powered
viewer takeovers, AI personas. Someone like Doug Doug can do this because he has accumulated a
toolkit of reusable scripts over years and can code new segments on top of it. Most streamers
have no toolkit, no engineering skill, and no time. Every segment still needs three things to
work: an OBS overlay, a backend script, and a control panel.

**Solution.** A SaaS where a streamer *describes* an interactive segment in plain language and the
platform produces all three parts, working, ready to go live.

**Audience.** Any Twitch streamer who wants DougDoug-style interactive segments without building
them from scratch.

**Reference set.** Doug Doug's real goofs are the reference catalog — each entry pinned to the
actual video. They are evidence of the *behaviour* that must be achievable, never templates for
how to achieve it.

---

## 2. What a produced segment is

Every segment ("goof") has exactly three parts, all produced together as one artifact:

1. **Overlay** — a browser page the streamer points OBS at. Renders the segment's visuals.
2. **Backend** — the logic driving the segment. Listens to chat, reacts, calls out to the platform.
3. **Control panel** — the streamer's page. The segment *publishes* its controls; the panel
   renders whatever is currently published.

Controls are **published, not declared**. A segment may invent controls for whatever it needs — a
bingo square per cell, a chess piece per viewer — which no fixed control list can express. The
control wire format is `{ controlId, value }`, open by construction. The panel never enumerates a
segment's controls in its own types.

---

## 3. How the artifact is produced

**The backend and overlay code is written by an LLM, per segment, at creation time.** Not by a
human. A fixed plugin system cannot be flexible enough to cover every creative segment, so
instead the platform maintains a library of tested primitives and an LLM combines and lightly
extends them to produce the requested segment.

The generation loop is iterative and **paid per round**: the model produces a candidate, the
platform validates it (type-level and behavioural), failures are fed back as structured
problems, and the model repairs. A candidate that fails validation costs a round; the budget is
capped. Generation quality is therefore a direct money cost, and validation feedback quality
directly determines how many rounds are needed.

**The platform surface is derived from the platform's own source packages.** The exact set of
types and functions a generated segment may use, together with the documentation comments on
them, is extracted mechanically from the platform packages at build time and inserted into the
generation prompt. A hand-transcribed copy of that surface would be a second source of truth
that drifts silently, and the failure it produces is the worst kind: a model prompted with a
stale surface writes segments that are wrong in exactly the way the prompt taught it to be, and
the repair loop then burns its whole budget arguing with the type checker about a method the
prompt promised exists. **This is a fixed architectural commitment: the surface and the prompt
are never written twice.**

---

## 4. Requirements the product forces

### 4.1 The platform/goof ownership boundary

**Nothing segment-specific may live in shared platform code.** If producing a second segment
would require editing shared platform source, the boundary is broken.

A segment owns exactly four things: its **state shape**, its **backend logic**, its **overlay
view**, and its **declared controls**. The platform owns everything else — streamer
authentication, the dashboard, chat and stats connections, dry/live switching, chat filtering,
realtime fan-out, state persistence, speech queueing, the overlay host shell, the control panel
shell.

The platform treats segment state as **opaque**: it stores `{ version, updatedAt, data }` and
never reads inside `data`.

Two structurally different segments must be able to run at all times. With only one, "correctly
generic" and "hardcoded to this one segment" are observationally identical.

### 4.2 Generated code is untrusted, multi-tenant code

Generated code runs on the platform's infrastructure, for multiple streamers who did not write
it and did not read it. Requirements:

- No filesystem access.
- No raw network egress.
- Resource and time limits — a runaway segment must cost one failed round, not the platform.
- Credentials for paid services must not be reachable by generated code.

Nothing is deployed yet and there are no users, so no compatibility burden exists — but the
security requirement is real, not hypothetical, and the target is multi-tenant SaaS.

### 4.3 Capabilities are passed in, never imported

A segment's entry point receives one context object carrying everything it may do. No
module-level registries it reaches into. Segments are written against capabilities, not against
vendors or services: a segment asks to *speak*, and the platform decides how, when, and with
which voice.

### 4.4 Vendor swappability

Speech synthesis and LLM inference are commodities with interchangeable vendors. Each sits
behind a provider interface in its own package, and **no vendor's name or vocabulary appears
anywhere else** — not in a segment, not in the shared platform, not in another provider package.
Switching vendors is a config change, not a rewrite, and no segment that ever used a voice
breaks when it happens.

A segment names a **voice alias** for a role (e.g. `"spotlight"`), never a vendor's voice id.
The streamer binds that alias to a concrete voice on their instance.

Chat is also a provider abstraction — but with a deliberate exception: chat *is* genuinely
isomorphic across platforms, while platform-specific reach (viewer counts, follows, subs, raids,
channel points) is **not**. So chat stays neutral, and platform-specific reach lives in a
per-platform namespace that the segment opts into by naming a platform.

### 4.5 Durable state

Neither an overlay reload nor a runtime restart may lose state. A streamer should not lose a
half-marked board because the platform restarted mid-stream. Resetting is an explicit control,
never a side effect of process lifetime.

### 4.6 Speech is the platform's, end to end

Delivery, playback, browser autoplay policy, concurrent speaker channels, what happens when
channels are full, and the audio-reactive animation are all the platform's. A segment never
handles an audio URL and never names a voice.

**The platform must know when a line ends.** That is the one fact the browser holds and the
server does not — so the overlay reports a line's ending back to the platform, and it is the
only thing in the product that travels that direction. A segment asks to be *told* when its
speech ends, rather than being handed a duration to sleep on, because a duration is a guess and
a guess drifts out of sync with the audio: invisible in review, obvious on stream.

Several speakers may be voiced at once, so the platform runs a small fixed number of channels
and enforces what happens when they are full.

### 4.7 Dry mode is not a separate mechanism

Simulated chat is just another chat provider. A segment must not be able to tell whether its
chat input is real, simulated, or from a different platform than last stream. A dry-mode run is
the same live runtime with the simulated source bound instead of the real one.

### 4.8 One definition, many instances

A segment's code is a separate entity from a streamer's use of it. A **definition** is authored
once — generated for one user, or curated into a shared library. An **instance** is one
streamer's installation of a definition, holding their state, their config (voice, theme,
position) and their overlay URL. One definition runs for many instances at once, and each
instance's state is independent.

Instances pin a definition version, so improving a shared segment never changes it underneath
someone's live stream.

### 4.9 The overlay has one visual system

Generated overlays must not each invent their own look. Three segments on one stream should look
like one product. So the overlay half of the primitives is a **graphics library** — a shared
vocabulary of layout anchors, components, motion, and design tokens (sizes, spacing, type
scale, colours, easings, durations). A generated view composes that library and references
tokens; it does not write raw pixel values, colours, or its own keyframes. Tokens are **data,
not code**, so restyling every segment at once is a value change with no regeneration.

### 4.10 Chat is attacker-controlled input

Viewer text reaches a live audience through overlay rendering, LLM prompts, and speech. Chat
filtering is a property of the chat primitive, applied on ingestion, so a segment cannot opt out
and generated code cannot forget it. Separately, rendering must escape chat-derived text by
construction rather than by habit, because the overlay view is itself generated.

### 4.11 Spend is metered per instance

LLM and speech calls cost real money and are metered per instance and marked up. Metering must
survive a crash without losing the charge, and must not be forgeable or double-counted by
generated code.

---

## 5. Cost and scale considerations

- Generation is paid per round, per segment, per attempt. Rounds are the dominant cost.
- Speech is metered per character and per instance. A segment that runs unattended and
  indefinitely is a real cost shape, not a hypothetical.
- LLM calls happen both at creation time and, for some segment types, live during the stream.
- The overlay is served to OBS and may sit idle for hours, then be hit by a burst.
- Multi-tenancy means every tenant's generated code shares infrastructure.

---

## 6. Explicitly in scope for this exercise

Produce an **architecture** for this system, with these goals:

1. **Lean.** Minimum viable set of components, services, processes and concepts. No component
   that does not earn its existence.
2. **Understandable.** A competent new engineer should be able to hold the whole system in their
   head and explain any request end to end. Few concepts, few moving parts, no hidden
   machinery.
3. **Honest about the untrusted-code boundary.** The isolation mechanism for generated code must
   be a real one, and its cost should be visible and justified.

Constraints held fixed: the platform surface is derived from the platform's own packages and
shipped to the model (§3); generated code is LLM-authored per segment (§3); the platform/goof
ownership boundary holds (§4.1); vendor swappability holds (§4.4); one definition serves many
instances (§4.8).

Everything else — language, runtime, process model, storage, transport, deployment shape — is
open.

---

## 7. What to produce

- The component decomposition, and why that cut.
- **Where generated code runs, and how it is isolated.** Be specific about the mechanism and its
  cost.
- How the platform surface reaches the model, concretely.
- How a segment's state is stored and made durable.
- How the overlay and the panel are served, and what the streamer sees.
- What runs where, and what the deployment shape is.
- The concepts a new engineer must learn, listed.
- What you deliberately rejected, and why.
