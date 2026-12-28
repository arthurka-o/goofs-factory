# Goofs Factory

Open-source desktop app for streamer goofs. Verify current behavior in the implementation,
its callers and the relevant `e2e/flows/` scenario. Resolve conflicts in favor of the code.
Use `apps/desktop/AGENTS.md` for desktop entry points and `packages/protocol/src/` for shared contracts.
Implement only the scope of the current task.

## Feature review

- Implement each feature on a branch from the latest `origin/master`. Verify it, push the
  branch and open a pull request against `master` for Arthur to review.
- Embed screenshots from the running app in the PR body. Show the changed states, with
  before and after views for visual changes. Use an isolated profile with sample data
  and check that the images render on GitHub. For nonvisual changes, give verification
  evidence instead and say why screenshots don't apply.
- Start each PR's “What changed” with the tester-visible effect in plain language.
  `scripts/generate-release-notes.mjs` uses that section and the PR title to write both translations.
- Apply the GitHub label `minor-fix` only when every visible change is a small fix that
  requires no action from the streamer. Leave important, mixed or uncertain PRs unlabelled
  so they keep their own entry.
- Send Arthur the PR link, address feedback in the same PR and leave the merge to him.

## Working here

- For bug reproduction, job-ID investigations and visual QA, follow `.opencode/skills/goofs-qa/SKILL.md`.

- Run `pnpm check` before pushing; it runs generated-contract drift, structural guardrails,
  TypeScript typecheck, and Rust fmt/clippy/check. A failure exits non-zero.
- Run `pnpm e2e` for the end-to-end flows; add or extend a flow in `e2e/` when behavior changes.
- Debug the app with `pnpm debug` (`scripts/debug.mjs`, scenarios in `scripts/debug/scenarios/`); use the
  `goofs-dev` skill at `.opencode/skills/goofs-dev/SKILL.md`.
- Run `pnpm generate` after changing a schema in `packages/protocol/src`; commit the generated
  artifacts. `pnpm generate:check` fails when they drift.
- Keep generated files out of hand edits: `packages/protocol/generated/` and
  `packages/protocol/rust/src/generated/` belong to the generator.

## Closed beta compatibility

- Treat shipped profiles, goofs and server data as user-owned. Preserve saved work, settings,
  instance state and permission boundaries across updates. Use isolated fixtures for destructive tests.
- Keep deployed clients working during server rollouts. Add compatible protocol changes first
  and get Arthur's approval for a retirement plan before removing a published contract.
- For persisted format changes, provide a versioned migration that is safe to retry after an
  interruption. Cover desktop SQLite, server PostgreSQL and on-disk files as applicable.
  Keep the original data recoverable on failure and surface an actionable error.
- For changes to storage, goof contracts, installation or startup, extend `e2e/` with a populated
  fixture from a shipped version. Verify fresh install, upgrade across skipped releases, restart
  and preservation of existing data. Keep the old fixture as the migration input.
- In the PR, identify affected versions, upgrade checks and recovery steps. Before destructive
  migrations, verify a restorable backup and get Arthur's approval.

## Rules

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
