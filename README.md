# Goofs Factory

A local-first desktop app for building, customizing, and running streamer goofs. The desktop app
owns goofs, state, generation, personalization, and live overlays; the optional server owns accounts,
billing, the managed vendor-key gateway, signed curated library assets, and update manifests.

## Start

    pnpm install
    pnpm build:harness
    pnpm build:overlay
    pnpm build:resources  # staged node, sidecar, harness packages, prompts, curated goofs and trust keys
    pnpm dev            # headless local service (work anywhere)
    pnpm dev:desktop    # native Rune window (needs a display/GPU and a larger build host)

## Check

    pnpm generate:check   # contract drift
    pnpm check            # guardrails, TS typecheck, Rust fmt/clippy/check
    pnpm e2e              # real desktop + server flows (Playwright headless Chromium)

## Shape

- `apps/desktop`: Rust desktop host (Rune UI, local loopback server, SQLite, GoofRunner, test host,
  in-app agent sessions, bundled sidecar).
- `apps/server`: Rust server (axum, Postgres, managed gateway, library, updates, Stripe).
- `packages/protocol`: Effect Schema contracts and generated TS/Rust/JSON Schema/OpenAPI artifacts.
- `packages/goof-sdk`, `packages/harness`, `packages/overlay-primitives`, `packages/overlay-runtime`.
- `goofs/`: curated goof library source. `e2e/`: end-to-end flows. `scripts/stage-resources.mjs`
  builds the read-only profile resources the desktop ships and runs from.

Architecture: `docs/Desktop Plan.md`. Contracts: `docs/Implementation Contracts.md`. Design
tokens: `docs/OpenCode Design Reference.md`.
