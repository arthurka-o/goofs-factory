# Goofs Factory

Open-source desktop app for streamer goofs. Verify current behavior in the implementation,
its callers and the relevant `e2e/flows/` scenario. Resolve conflicts in favor of the code.
Start with `apps/desktop/src/desktop.rs` for wiring and `packages/protocol/src/` for shared contracts.
Use [Product Principles](docs/Product%20Principles.md) for intent and future work. Treat plans as
proposals until verified, and implement only the scope of the current task.

## Feature review

- Implement each feature on a branch from the latest `origin/master`. Verify it, push the
  branch and open a pull request against `master` for Arthur to review.
- Embed screenshots from the running app in the PR body. Show the changed states, with
  before and after views for visual changes. Use an isolated profile with sample data
  and check that the images render on GitHub. For nonvisual changes, give verification
  evidence instead and say why screenshots don't apply.
- Send Arthur the PR link, address feedback in the same PR and leave the merge to him.

## Working here

- For bug reproduction, job-ID investigations and visual QA, follow `.opencode/skills/goofs-qa/SKILL.md`.

- Run `pnpm check` before pushing; it runs generated-contract drift, structural guardrails,
  TypeScript typecheck, and Rust fmt/clippy/check. A failure exits non-zero.
- Run `pnpm e2e` for the end-to-end flows; add or extend a flow in `e2e/` when behavior changes.
- Debug the app with `pnpm debug` (`scripts/debug.mjs`, scenarios in `scripts/debug/scenarios/`); use the
  `goofs-dev` skill at `.opencode/skills/goofs-dev/SKILL.md` and `docs/Testing and Debugging Plan.md` for deferred tooling.
- Run `pnpm generate` after changing a schema in `packages/protocol/src`; commit the generated
  artifacts. `pnpm generate:check` fails when they drift.
- Keep generated files out of hand edits: `packages/protocol/generated/` and
  `packages/protocol/rust/src/generated/` belong to the generator.

## Rules

- During stealth development, Arthur is the only user. Treat existing goofs as disposable.
  Design for the current contract and update bundled examples and fixtures directly. Prefer
  breaking changes over compatibility layers, legacy paths or migrations for old goofs.
- For changes to goof contracts, installation or startup, follow the [upgrade policy](docs/Product%20Principles.md#updating-the-app-and-updating-a-goof).
  Update the [upgrade checks](docs/Testing%20and%20Debugging%20Plan.md#goof-upgrades) alongside the flows that prove them.
- Use only GPT Astra or an equally capable high-reasoning model for all design, UI and UX
  work, including planning, implementation, review and visual QA. For mixed tasks, delegate
  only clearly separate non-design work to lower-cost models such as DeepSeek.
- Do not add repository unit tests. Integration, scenario, contract, performance, soak, and e2e
  tests belong in `e2e/` or under the relevant package's `integration/` or `scenarios/` directory.
- TypeScript footprint stays minimal: generated goofs, `packages/goof-sdk` declarations,
  `packages/harness` compiler consumers, `packages/protocol` schemas, and the overlay packages.
  Desktop and server logic is Rust or plain JS.
- Put documentation in an allowlisted file in `scripts/guardrails/docs.mjs`; an unlisted markdown
  file fails `pnpm check`. Use source files and generated contracts as the truth for APIs, schemas and routes.
- Write code comments only for a reason, constraint or trap; a line or block comment over two lines or
  200 characters fails `pnpm check`.
- The Rust host capability gate is authoritative at every outward binding invocation. Generated
  code, models, and prompts never grant permissions.
- Never put credentials, tokens, chat logs, instance state, or VM snapshots in a `.goof` package.
- `apps/desktop` is not part of the pnpm workspace. `packages/protocol` is the single owner of
  cross-boundary contracts.
