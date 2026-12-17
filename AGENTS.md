# Goofs Factory

Open-source desktop app for streamer goofs. Read `docs/Desktop Plan.md` for the architecture and
`docs/Implementation Contracts.md` for the interfaces between crates and packages.

## Working here

- Run `pnpm check` before pushing; it runs generated-contract drift, TypeScript typecheck/lint,
  structural guardrails, and Rust fmt/clippy/check. A failure exits non-zero.
- Run `pnpm e2e` for the end-to-end flows; add or extend a flow in `e2e/` when behavior changes.
- Run `pnpm generate` after changing a schema in `packages/protocol/src`; commit the generated
  artifacts. `pnpm generate:check` fails when they drift.
- Keep generated files out of hand edits: `packages/protocol/generated/` and
  `packages/protocol/rust/src/generated/` belong to the generator.

## Rules

- Do not add repository unit tests. Integration, scenario, contract, performance, soak, and e2e
  tests belong in `e2e/` or under the relevant package's `integration/` or `scenarios/` directory.
- TypeScript footprint stays minimal: generated goofs, `packages/goof-sdk` declarations,
  `packages/harness` compiler consumers, `packages/protocol` schemas, and the overlay packages.
  Desktop and server logic is Rust or plain JS.
- A comment block is at most two lines and 200 characters. Keep the reason, a constraint, or a trap;
  delete comments that restate the code.
- The Rust host capability gate is authoritative at every outward binding invocation. Generated
  code, models, and prompts never grant permissions.
- Never put credentials, tokens, chat logs, instance state, or VM snapshots in a `.goof` package.
- `apps/desktop` is not part of the pnpm workspace. `packages/protocol` is the single owner of
  cross-boundary contracts.
