SaaS that lets Twitch streamers produce interactive stream segments ("goofs") without building
them from scratch — LLMs combine tested primitives into the goof a streamer describes. See
[docs/Vision.md](docs/Vision.md).

## Status: M5 done — the contract, the overlay host, the control panel, speech, and rehearsal

A first MVP was built end to end and then deleted. It worked, but it encoded one specific goof
into the shared type packages, so a second goof would have required editing our own source — the
opposite of the product. [docs/Implementation Plan.md](docs/Implementation%20Plan.md) has the
diagnosis and the replacement contract; that document is the thing to read first.

The tree builds, typechecks, and its contract harness passes. What exists now:

- **M0 — done, M1 — done.** Monorepo scaffold, SQLite + token crypto, Twitch OAuth routes, and
  an EventSub chat source that has now connected to a real Twitch app and received a real
  message. `docker compose build` has still never been run. `sendMessage` is the one part of M1
  still unexercised — it posts into a live channel, so it is opt-in behind `twitch-probe --send`.
- **M2 — done.** The goof↔platform contract, both hand-written contract goofs running on it, and
  the automated harness for all three of M2's "done when" conditions.
- **M3 — done.** The graphics library, the generic overlay host, and the control panel that
  renders whatever a goof publishes. Both goofs have views; a theme change restyles both from one
  column with no bundle regenerated.
- **TTS provider abstraction — done** (out of band, after M3). `packages/tts` fronts ElevenLabs,
  Azure, and local fixture/silent providers. A **voice binds to a vendor**, so one goof can voice
  two speakers on two vendors — which vendor is worth paying for is a judgement per role, not per
  deployment. `TTS_PROVIDER` is now just the fallback for a voice that names none.
- **M4 — done.** Real speech (Azure) is verified against a live account, and the audio-reactive
  half is automated: [`test/browser`](test/browser/README.md) drives both overlays in Chromium
  and asserts one speaker animating and two speakers animating independently. Every TTS and LLM
  call is now metered per instance and carries the vendor that served it, and the control panel
  shows a streamer what they have spent.
- **M5 — done.** Rehearsal fills the spotlight goof's pool with a fabricated cast of twelve
  viewers who opt in unprompted, a reroll selects one, and that viewer's generated chatter is
  spoken — no real viewer, no hand-typed message, no API key. `@goofs/llm` became a provider
  registry shaped like `@goofs/tts` along the way, which is the last place the
  capability-passing rule was still broken.
- **Pre-M6 contract dry-run — done, and its blocking gaps closed.** Three more catalog goofs
  (chess, the D&D cast, the viewer-count curtain) written as real bundles and typechecked
  against the SDK, to find what the contract cannot express before codegen is tuned against
  it. Four gaps, three now fixed. `tts.speak(text, { await: true })` resolves on playback end,
  so a cast can read a script instead of guessing at durations — the overlay reports the end
  back up its socket, which is the only thing in the product the browser tells the runtime.
  `stats` is a reserved capability name, so a viewer-count goof can declare itself honestly.
  And `llm.generateObject(prompt, shape)` takes the shape as a data literal and returns it
  typed, so a goof that needs a number back from a model stops hand-rolling prompt-for-JSON.
  One remains, inside M6: `goof.random()`/`goof.now()`, so a rehearsal can be replayed. See
  [docs/Contract Dry-Run.md](docs/Contract%20Dry-Run.md).
- **M6 — partial.** The codegen pipeline runs headless: describe a goof in plain language,
  `@goofs/codegen` generates a bundle, validates it (shape, banned APIs, and a `tsc --noEmit`
  that compiles the bundle together with the entry module the loader synthesizes around it),
  repairs it inside a capped loop, and `generate-goof` compiles the result through the real
  loader. Given bingo's own one-sentence description — bingo being deliberately not the worked
  example in the prompt — `deepseek-v4-pro` produces a plausibly usable bingo on the first
  round, while `deepseek-v4-flash` needs two rounds and produces one you cannot write squares
  on. Both faults flash showed, and the one pro shows instead, are invisible to every static
  check there is, which is why generated tests are next rather than another prompt rule. The
  milestone's "done when" is not met: spotlight is untried and is the worked example, and
  nothing generated has ever been run. No storage, no attribution, no screens.
  [docs/The Generation Prompt.md](docs/The%20Generation%20Prompt.md) covers what the model is
  sent; `generate-goof --print-prompt` dumps it for free.
- **M7 onward** — not started.

[docs/Build Notes.md](docs/Build%20Notes.md) is the handoff document: what is genuinely verified,
what is only written, and the decisions worth not re-deriving.

## The rule this codebase exists to hold

Nothing goof-specific may live in a shared package. If adding a second goof requires editing
`packages/*` or `apps/*`, the contract is wrong. A goof owns its state shape, its backend logic,
its overlay view, and its declared controls; the platform owns everything else and treats goof
state as opaque.

Two structurally different goofs run at all times, because with only one goof "generic" and
"hardcoded" are indistinguishable — which is exactly how the first build passed every milestone
while being wrong. They live in [`goofs/`](goofs/README.md) and are seeded as ordinary goof
definitions, with no special-casing anywhere in the runtime.

## Layout

```
apps/
  web/                      Next.js — control panel, overlay host, API routes
  runtime/                  Persistent Node process — chat sources, WS server, goof execution
packages/
  goof-sdk/                 GoofContext + bundle/control/state/shape contracts (types only, no deps)
  platform-primitives/      Our implementations behind GoofContext
  overlay-primitives/       Graphics library: tokens, anchors, components, motion
  codegen/                  Generate -> validate -> repair (M6; compile and store are the runtime's)
  llm/                      Provider-agnostic model interface (only place an LLM vendor is named)
  tts/                      Provider-agnostic speech synthesis (only place a TTS vendor is named)
  db/                       Drizzle schema, SQLite client, token encryption
  types/                    Platform-level types ONLY
goofs/
  spotlight/                Contract goof: chat + pool + TTS, flat scalar state
  bingo/                    Contract goof: collection state, grid controls, zero capabilities
test/
  browser/                  Playwright harness: the overlay's audio-reactive path, in Chromium
```

`packages/types` is under a hard rule: if a type in it names a concept from one specific goof, it
is in the wrong package. `packages/llm` and `packages/tts` are under the matching rule one axis
over: no vendor's name or vocabulary may appear outside them. The harness checks both
mechanically — a goof names a *voice alias* like `"spotlight"`, and the streamer binds that alias
to a concrete voice on their instance, so switching speech vendors rebinds one column instead of
invalidating every goof that ever asked for a voice.

A bundle is four required files plus an optional view: `state.ts` exports `initialState`,
`controls.ts` exports `controls`, `capabilities.ts` exports `capabilities`, `logic.ts`
default-exports `start`, and `view.tsx` is optional because a goof with no overlay presence is
legitimate. The capability declaration names only what reaches outside or costs money — `chat:read`,
`chat:send`, `pool`, `tts`, `llm`, plus `stats`, which is a reserved name with no namespace
behind it yet — and reaching for something undeclared warns once per instance without
withholding it. Reading chat and posting to it are separate declarations because they are
separate acts: `chat:send` writes into the streamer's channel under the streamer's own name.

A compiled view chunk bundles its own React and exports a `mount()` synthesized by the runtime's
loader, rather than being rendered by the host's React — a view whose components use hooks cannot
be rendered by a different React instance. The same choice lets the audio bridge be handed to the
chunk at mount time instead of read off a window global, so capabilities are passed in on the view
side exactly as they are on the backend side.

## Commands

- `pnpm dev` — run web (:3000) and runtime (:4001) via turbo
- `pnpm build` — turbo build across the monorepo
- `pnpm typecheck` — `tsc --noEmit` across all packages
- `pnpm test` — the contract harness (no credentials, no metered spend, no network)
- `pnpm test:browser` — the overlay's audio-reactive path in a real browser (~20s; needs
  Playwright's Chromium, and likewise no credentials and no metered spend)
- `pnpm --filter @goofs/db generate` — regenerate migrations after editing `schema.ts`
- `pnpm --filter @goofs/runtime llm-probe` — send one prompt and one schema through the
  *configured* LLM vendor and print what came back. Exits non-zero if the provider fell back to
  the fixture, which is the only way to tell a working key from a missing one: resolution
  degrades silently by design. Runs credential-free against `LLM_PROVIDER=fixture` too.
- `pnpm --filter @goofs/runtime generate-goof "<description>"` — the M6 pipeline, end to end
  from a sentence: generate, validate, repair, compile, and write the bundle to
  `apps/runtime/generated/<slug>`. `--example <slug>` picks the worked example shown to the
  model (default `spotlight`), `--attempts <n>` sets the round budget. Refuses to run against
  the fixture provider, which returns canned text and would only look like a failed generation.
- `pnpm --filter @goofs/runtime tts-probe -- <out-dir> [text]` — the same check for speech
- `pnpm --filter @goofs/runtime twitch-probe -- [seconds] [--send]` — connect to real Twitch
  chat with the stored credentials, confirm Twitch *accepted* the subscription, and print the
  messages that arrive. It exists because Twitch's failure mode is worse than the other two
  vendors': they degrade to a fixture, Twitch degrades to silence that looks exactly like an
  idle channel. Read-only unless `--send` is passed, which posts one line into the real channel.

Local setup: `pnpm install`, `cp .env.example .env`, then generate a real
`TOKEN_ENCRYPTION_KEY` with `openssl rand -base64 32`. Migrations apply automatically when the
database is opened, so there is no separate setup step before `pnpm dev`.

## The contract harness

`apps/runtime/test/contract.test.ts` is M2's actual deliverable, and it is the regression suite
for the failure that caused the rewrite. It asserts the three things M2 is "done when":

1. **Two structurally different goofs run against the same platform** — spotlight (chat, viewer
   pool, TTS, flat state) and bingo (collections, payload-carrying grid controls, and no external
   capabilities at all) — with no goof-specific code in any shared package.
2. **Two instances of one definition run concurrently with fully independent state.**
3. **Killing and restarting the runtime restores state, controls, and the viewer pool**, with a
   half-marked bingo board still half-marked.

It needs no Twitch connection, no TTS key, no LLM key, and no live viewers — speech is faked
at the platform seam and bingo touches nothing external — so it runs on a fresh checkout and can
stay in CI forever rather than being run twice and abandoned.

## The browser harness

[`test/browser`](test/browser/README.md) is the same argument one layer out. Everything above
this line can be checked from Node; the overlay's audio-reactive path cannot, because it is
bytes over HTTP into a media element into an `AnalyserNode` into a transform, and every failure
it has actually had was invisible from Node. The worst of them produced no console error, no
failed request, and an `AudioContext` in `running` — nothing distinguished it from working.

It boots both real servers against a scratch database with `TTS_PROVIDER=fixture`, which returns
checked-in real speech for any text, so it needs no credentials and spends nothing metered. Three
assertions: a spoken chat message visibly animates the selected viewer's avatar; two speakers
voiced at once animate independently; and the overlay reports a line's end back up its socket.
The second is M4's "done when", and it needs a bundle that voices two speakers —
`test/browser/fixtures/duet`, seeded only by the harness. The third is the browser half of
`tts.speak(text, { await: true })`, and it is the only place the page tells the runtime
anything — which is precisely why no in-process test can stand in for it.

## What's real vs. not yet

Real: the capability-passing contract, published controls with dynamic re-declaration, durable
opaque state with coalesced write-through, persisted instance lifecycle, the definition/instance
split with immutable pinned versions, content-addressed bundle compilation, the TTS channel
budget and drop policy, per-instance usage metering, encrypted Twitch tokens, per-instance WS
fan-out, the token-gated overlay
host, the generic control panel — laid out as a desk around a live preview of the real overlay
route, with a guide layer over it and dev-only plumbing pages behind it — and runtime theming.
Chat filtering has a seam every instance reads through, which currently applies no policy.

The audio-reactive path is verified in a real browser on every run of `pnpm test:browser`: one
speaker animating to a real spoken line, and two speakers voiced at once animating independently.

Metered spend is real and attributed: one row per external call, carrying the instance, the
vendor and the provider-side SKU, with the panel reading the totals back off the table so a
restart cannot forget them. What is *not* real is pricing — the rows hold raw characters and
tokens, because the goof-token conversion rates are still an open question and a placeholder
currency figure on a streamer's screen would be believed. Dry-mode's generated chatter is real
LLM spend that belongs to the rehearsal harness rather than to any goof, so it is deliberately
attributed to nobody.

Live Twitch chat is now real. `TwitchChatSource` has run against a real Twitch app: OAuth
completed, Twitch confirmed the EventSub subscription in 1231ms, and a message typed in the
channel arrived stamped with the Twitch source identity. Getting there fixed three defects a
first live run would have hit — a token Twurple would never have refreshed, a double-connect
that delivered every message twice, and a `connect()` that resolved before Twitch had accepted
the subscription. What is still unexercised is the *write* path: `sendMessage` posts into a real
channel, so it sits behind `twitch-probe --send` and nobody has opted in yet.

Not verified against the real thing: `docker compose build` has still never been run. The LLM path *is* now real — DeepSeek
has answered both `generateText` and `generateObject` through `llm-probe` — but Anthropic and
OpenAI have not been called, and structured output is the axis the three vendors differ on, so
`llm-probe` is worth a run per vendor rather than once overall.

Not yet built: the creation flow's screens, triage, generated tests and storage around the codegen pipeline (M6), and the one contract gap the dry-run turned up that is still open — `goof.random()`/`goof.now()`, with the globals banned, so a rehearsal replays. Deliberately out of MVP
scope: sandboxing of generated code, billing, and any auth layer beyond one seeded streamer —
the control panel is reachable by anyone who can reach the box.

## Docs

- [Vision](docs/Vision.md) — problem, solution, audience
- [Architecture](docs/Architecture.md) — components, the platform/goof boundary, security model
- [MVP](docs/MVP.md) — scope of the first shippable thing
- [Implementation Plan](docs/Implementation%20Plan.md) — the contract, stack, storage, build sequence
- [Goof Catalog](docs/Goof%20Catalog.md) — concrete goofs shaping what primitives we need
- [Contract Dry-Run](docs/Contract%20Dry-Run.md) — three catalog goofs walked through the contract, and what broke
- [Goof Creation Flow](docs/Goof%20Creation%20Flow.md) — the end-to-end user flow: describe →
  clarify → approve scenarios → generate tests and bundle → validate → repair → install →
  rehearse → live → fix. The design M6 builds against
- [The Generation Prompt](docs/The%20Generation%20Prompt.md) — what the model is sent when a
  goof is generated, what is derived vs. authored, and which file to edit to change it
- [Business Model](docs/Business%20Model.md) — tiers, metering, open pricing questions
- [Build Notes](docs/Build%20Notes.md) — **start here to pick the work up**: current state,
  non-obvious decisions, what's verified vs. only written, next steps
