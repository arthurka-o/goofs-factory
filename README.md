SaaS that lets Twitch streamers produce interactive stream segments ("goofs") without building
them from scratch — LLMs combine tested primitives into the goof a streamer describes. See
[docs/Vision.md](docs/Vision.md).

## Status: M2 (the contract) is done

A first MVP was built end to end and then deleted. It worked, but it encoded one specific goof
into the shared type packages, so a second goof would have required editing our own source — the
opposite of the product. [docs/Implementation Plan.md](docs/Implementation%20Plan.md) has the
diagnosis and the replacement contract; that document is the thing to read first.

The tree builds, typechecks, and its contract harness passes. What exists now:

- **M0/M1 (partial)** — monorepo scaffold, SQLite + token crypto, Twitch OAuth routes, EventSub
  chat source. `TwitchChatSource` has still never run against a live Twitch app, and
  `docker compose build` has still never been run.
- **M2 — done.** The goof↔platform contract, both hand-written contract goofs running on it, and
  the automated harness for all three of M2's "done when" conditions.
- **M3 onward** — not started. Overlay host, control panel, graphics library, then TTS delivery,
  dry-mode UI, and the codegen pipeline.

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
  web/                      Next.js — API routes today; panel + overlay host land in M3
  runtime/                  Persistent Node process — chat sources, WS server, goof execution
packages/
  goof-sdk/                 GoofContext + bundle/control/state contracts (types only, no state)
  platform-primitives/      Our implementations behind GoofContext
  codegen/                  Generate -> validate -> repair -> compile -> store (M6)
  llm/                      Provider-agnostic model interface (only place a vendor SDK is imported)
  db/                       Drizzle schema, SQLite client, token encryption
  types/                    Platform-level types ONLY
goofs/
  spotlight/                Contract goof: chat + pool + TTS, flat scalar state
  bingo/                    Contract goof: collection state, grid controls, zero capabilities
```

`packages/types` is under a hard rule: if a type in it names a concept from one specific goof, it
is in the wrong package. The harness checks this mechanically.

`packages/overlay-primitives` (the graphics library) is the one package in the target layout that
does not exist yet — it lands in M3 together with the overlay host that can mount it. Until then
the contract goofs ship without a `view.tsx`, which the bundle format already treats as optional.

## Commands

- `pnpm dev` — run web (:3000) and runtime (:4001) via turbo
- `pnpm build` — turbo build across the monorepo
- `pnpm typecheck` — `tsc --noEmit` across all packages
- `pnpm test` — the contract harness (no credentials, no metered spend, no network)
- `pnpm --filter @goofs/db generate` — regenerate migrations after editing `schema.ts`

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

It needs no Twitch connection, no ElevenLabs key, no LLM key, and no live viewers — TTS is faked
at the platform seam and bingo touches nothing external — so it runs on a fresh checkout and can
stay in CI forever rather than being run twice and abandoned.

## What's real vs. not yet

Real: the capability-passing contract, published controls with dynamic re-declaration, durable
opaque state with coalesced write-through, persisted instance lifecycle, the definition/instance
split with immutable pinned versions, content-addressed bundle compilation, the TTS channel
budget and drop policy, encrypted Twitch tokens, per-instance WS fan-out.

Not yet: the overlay host and control panel UI (M3), real TTS delivery to a browser and the
audio-reactive animation (M4), the codegen pipeline (M6). Deliberately out of MVP scope:
sandboxing of generated code, billing, and any auth layer beyond one seeded streamer.

## Docs

- [Vision](docs/Vision.md) — problem, solution, audience
- [Architecture](docs/Architecture.md) — components, the platform/goof boundary, security model
- [MVP](docs/MVP.md) — scope of the first shippable thing
- [Implementation Plan](docs/Implementation%20Plan.md) — the contract, stack, storage, build sequence
- [Goof Catalog](docs/Goof%20Catalog.md) — concrete goofs shaping what primitives we need
- [Business Model](docs/Business%20Model.md) — tiers, metering, open pricing questions
- [Build Notes](docs/Build%20Notes.md) — historical, from the deleted build; findings still useful
- [reference/v1-harvest.md](reference/v1-harvest.md) — code fragments saved from the deleted build
