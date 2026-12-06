# Goofs Factory

A streamer describes a goof — a chat-driven game, a TTS viewer takeover, an AI persona — and an
LLM builds it out of our primitives: an OBS overlay, a backend script, and a control panel.
[docs/Vision.md](docs/Vision.md) says why. The one rule this codebase exists to keep: nothing
goof-specific may live in a shared package — if adding a second goof means editing our source,
the boundary has broken.

## Layout

| Path | What lives there |
|---|---|
| `apps/` | The two deployable processes: `runtime` (runs goofs, owns generation, HTTP + WebSocket) and `web` (dashboard, control panel, overlay host). |
| `packages/` | Libraries, one per boundary: `goof-sdk` (the contract a goof is written against), `platform-primitives` (its implementation), `overlay-primitives` (the view library), `db`, `types`, `harness` (the generation pipeline), and one package per vendor or platform (`llm`, `tts`, `twitch`). |
| `goofs/` | The shipped goofs. Seeded into the database at boot, and the fixtures the contract tests run against. |
| `e2e/` | Browser tests that drive the real runtime and the real web app together. |
| `docs/` | All prose: product docs at the top, `docs/harness/` for the generation design, `docs/research/` for the literature behind it. |

If it deploys, it is under `apps/`. If it is imported, it is under `packages/`. If it is a goof,
it is under `goofs/`. If it is prose, it is under `docs/`.

Every package ships TypeScript source with no build step — `tsx` and Next transpile workspace
imports as they load them, so there is one code path in dev and in the container.

## Quickstart

Needs Node 22.23.4 (`.nvmrc`) and pnpm 11 (`packageManager`).

```sh
cp .env.example .env   # every variable has a working local default
pnpm install
pnpm dev               # runtime on :4001, web on :3000
```

With no credentials at all the platform still runs: simulated chat, a silent TTS provider and a
scripted LLM stand in, which is dry-mode. Real chat needs Twitch sign-in — `.env.example` says
which variables that takes and which probe proves it worked.

## Checks

```sh
pnpm typecheck
pnpm test              # unit and contract tests, per package
pnpm test:browser      # e2e; install Playwright's Chromium once:
                       # pnpm --filter @goofs/e2e exec playwright install chromium
pnpm db:push           # apply schema changes to the local database
```

## Deploy

`docker compose up --build` runs the runtime, the web app and Caddy; `docker-compose.yml` and
`Caddyfile` are the whole deployment.
