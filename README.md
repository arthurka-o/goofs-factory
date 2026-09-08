SaaS that lets Twitch streamers produce interactive stream segments ("goofs") without building
them from scratch — LLMs combine tested primitives into the goof a streamer describes. See
[docs/Vision.md](docs/Vision.md).

## Status

**M0 partial · M1–M5 done · M6 partial · M7 onward not started.** The contract, the overlay
host, the control panel, speech, rehearsal and the codegen pipeline all work, and one goof
described in a browser has been generated, stored and run on stream. Nothing is deployed.

[docs/STATUS.md](docs/STATUS.md) is the single source of truth — milestones, what is genuinely
verified versus only written, what is deliberately incomplete, and what comes next. It is not
restated here or in the Implementation Plan, so it can only be stale in one place.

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

A bundle is four required files plus two optional ones: `state.ts` exports `initialState`,
`controls.ts` exports `controls`, `capabilities.ts` exports `capabilities`, `logic.ts`
default-exports `start`, `view.tsx` is optional because a goof with no overlay presence is
legitimate, and `logic.test.ts` is optional because it is the goof's own acceptance criteria —
tests that drive it from outside and are stored with the version, so a goof carries the record
of what it was supposed to do. The capability declaration names only what reaches outside or costs money — `chat:read`,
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
- `pnpm --filter @goofs/runtime generate-goof "<description>"` — the **codegen half** on its
  own: generate, validate, repair, compile, write the bundle to `apps/runtime/generated/<slug>`.
  No triage, no scenarios, and **nothing reaches the DB**, so the result cannot be opened on the
  platform — use `generate-web` for anything end to end. `--example <slug>` picks the worked
  example (default `spotlight`), `--attempts <n>` the round budget. Refuses the fixture provider.
- `pnpm --filter @goofs/runtime generate-web "<description>"` — the **full path** a browser
  drives: triage → scenarios → build → compile → store a real definition + instance.
  `--attempts <n>` caps the rounds (`--attempts 1` stops after one, to inspect a failure first).
- `pnpm --filter @goofs/runtime validate-bundle <dir> [--platform twitch]` — free, no vendor:
  runs the platform's own checks (`validateBundle` + `compileBundle` + `runBundleTests`) against
  a bundle on disk. Tells you whether a failed round is the contract's fault or the model's.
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

See [docs/STATUS.md](docs/STATUS.md). Kept there rather than here because it changes every
session, and a claim about what works is the one thing that must not be duplicated.

The short version: the capability-passing contract, the generic overlay host and control panel,
durable opaque state, per-instance metering, live Twitch chat, real speech, Twitch OAuth sign-in
with per-tenant scoping, and describing a goof into existence are all verified against real
processes or real accounts. Pricing, chat-filter policy, and a feedback pass over a generated
goof are not built.

## Docs

- [Status](docs/STATUS.md) — **start here.** Milestones, what is verified, what is next.
- [Decisions](docs/Decisions.md) — an index into where each design decision is documented *in
  the code*, plus the arguments that span too many files to live in one.
- [CLAUDE.md](CLAUDE.md) — the rule, repo constraints that look like bugs, workflow traps.
- [Vision](docs/Vision.md) — problem, solution, audience
- [Architecture](docs/Architecture.md) — components, the platform/goof boundary, security model
- [MVP](docs/MVP.md) — scope of the first shippable thing
- [Beta](docs/Beta.md) — the path to a closed beta with real streamers (M8)
- [Implementation Plan](docs/Implementation%20Plan.md) — the contract, stack, storage, build sequence
- [Goof Catalog](docs/Goof%20Catalog.md) — concrete goofs shaping what primitives we need
- [Contract Dry-Run](docs/Contract%20Dry-Run.md) — what three catalog goofs found missing in the contract
- [Goof Creation Flow](docs/Goof%20Creation%20Flow.md) — the end-to-end user flow M6 builds against
- [The Generation Prompt](docs/The%20Generation%20Prompt.md) — what the model is sent
- [Business Model](docs/Business%20Model.md) — tiers, metering, open pricing questions

Design rationale lives in code comments, not here — see [Decisions](docs/Decisions.md) for why.