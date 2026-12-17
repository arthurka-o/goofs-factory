# CI workflows

Source reference: `anomalyco/opencode` GitHub Actions (inspected 2026-12-17).

This is a reference inventory, not a target. Goofs Factory is maintained by one
person, so only changes that remove CI failures or repeated manual work belong
in `.github/workflows`.

## OpenCode inventory

| Workflow / file | Purpose | What we use |
| --- | --- | --- |
| `check.yml` | Lint and TS typecheck on push to `dev`, PRs (`opened`, `synchronize`, `reopened`, `ready_for_review`), dispatch; draft PRs skipped. | Adopted triggers, PR/revision concurrency, dispatch input. |
| `check-test.yml` | Tests and compiled builds; PR/release gate plus Linux/Windows matrix; cacheable test and wasm builds; reusable via `workflow_call`. | Adopted permissions, pnpm setup/cache, Rust cache, action pinning. Reusable build matrix is future. |
| `check-desktop.yml` | Path-filtered desktop guardrails on PR/push. | Future: path filters and a dedicated desktop check. |
| `check-cli-rs.yml` | Path-filtered Rust fmt, clippy, tests and drift on `cli-rs`. | Rust checks live in `pnpm check` and `cross-os`; separate path-filtered Rust workflow is future. |
| `check-ai-rs.yml` | Path-filtered Rust checks for the AI crate; feature matrix, rustdoc, publish dry run. | Not applicable until we publish crates. |
| `check-nix.yml` | Flake eval and conditional desktop build/smoke. | Not applicable. |
| `check-process-daemon.yml` | Zig/Rust sidecar daemon tests across Linux/macOS/Windows and Miri. | Not applicable. |
| `check-docs.yml` | Docs build on docs changes. | Future if docs become a site. |
| `check-bot-scope.yml` | Restricts bot PR diffs to the hash file. | Future only if a bot opens PRs. |
| `release.yml` | Scheduled/dispatch release planner: verify gate, tag, build, sign, verify, publish, revoke, staging; protected `environment: release`, OIDC, least-privilege publish jobs. | Future release pipeline. |
| `_build-desktop.yml` | Reusable desktop build matrix across OS/arch; Linux AppImage/deb/rpm/tar.zst, macOS `.app` zip, Windows zip; verified smoke and artifact digests. | Linux AppImage exists in `package-desktop.mjs`. Reusable matrix, macOS archive and digest pipeline are future. |
| `_build-engines.yml` | Reusable sidecar engine build matrix. | Not applicable. |
| `release-cli-rs.yml` | PR rehearsal and dispatch publish for the Rust CLI. | Not applicable. |
| `release-ai-rs.yml` | Crate publish rehearsal/publish via OIDC trusted publishing. | Future only if we publish crates. |
| `release-process-daemon.yml` | Tag-triggered daemon binaries and npm publish. | Not applicable. |
| `bot-catalog-refresh.yml` | Daily catalog generation separated from a write-token publish job; never auto-merges. | Future if we automate curated catalog refreshes. |
| `bot-nix-hashes.yml` | Bot job matrix and restricted publish commit. | Not applicable. |
| `deploy.yml`, `deploy-files.yml`, `deploy-site.yml`, `deploy-update.yml` | Build without secrets, deploy with environment/OIDC and verified artifacts. | Future web/server deployment only. |
| `triage-close-issues.yml`, `triage-close-linked.yml`, `triage-close-prs.yml`, `triage-compliance-close.yml`, `triage-contributor.yml`, `triage-pr-standards.yml`, `triage-slop.yml` | Scheduled and `pull_request_target` issue/PR triage automation. | Not needed while contributions are low; revisit with outside contributors. |
| `.github/actions/setup-bun` | Single-source Bun setup, cache keys, skips Windows cache, saves only outside PRs. | Pattern adopted via pnpm setup/cache; composite action is future cleanup. |
| `.github/actions/prefetch-ghostty` | Cached, retried fetch of a pinned dependency. | Pattern adopted by pinning appimagetool with SHA-256. |
| `.github/release/upload`, `.github/release/download` plus shell scripts | Checksums, artifact manifests, digest verification, release signing/packaging/publishing. | Future release pipeline. |

## Implemented here

### `check.yml`

- Runs on pushes to `master`, PRs to `master` (`opened`/`synchronize`/`reopened`/`ready_for_review`), and `workflow_dispatch`; feature-branch pushes do not trigger CI until there is a PR or manual run.
- PR runs cancel stale runs; `master` pushes get unique `run_id` groups.
- Read-only workflow permissions, SHA-pinned actions, checkout without persisted credentials.
- `pnpm/action-setup` reads `packageManager` from `package.json`; Node uses pnpm cache.
- `Swatinem/rust-cache` keyed to the workspace and saved only on `master`.
- Playwright Chromium cached by lockfile hash; system dependencies installed separately.
- Step timeouts around `pnpm check` and `pnpm e2e`.

### `cross-os.yml`

- Same triggers, concurrency and pinned action setup as `check.yml` (master push, PR to master, manual dispatch).
- Matrix remains Linux (`ubuntu-24.04`), Windows, macOS.
- pnpm and Rust caching; Windows `core.longpaths`.
- Rust commands use `--locked`.
- `appimagetool` pinned to `1.9.1` with SHA-256 verification; Linux packaging emits only `GoofsFactory-*.AppImage`.
- Windows smoke uses `cygpath -m` for `GOOFS_DESKTOP_BIN`; each OS uploads `dist/package` as an artifact.
- Generator drift check normalizes paths to POSIX separators on Windows.
- Sidecar rlimit setup uses portable resource inference for macOS.

### `nightly.yml`

- Non-cancelling concurrency group.
- Typed `soak_seconds` dispatch input; flow timeout allows the full soak instead of the 300s default.
- pnpm cache, explicit Rust toolchain install, step timeouts.

### E2E runtime

- `e2e/lib/desktop.mjs` defaults to `$HOME/.cargo` and repo `target/` when `/target` does not exist, so GitHub runners no longer fail on `/target` permissions.

## Future / optional

These are useful OpenCode practices but add maintenance surface; add them only
when a concrete failure or release need appears:

- Shared `.github/actions` composite setup and reusable desktop build workflow.
- Path-filtered desktop/Rust checks; splitting `cross-os` checks from `check.yml`.
- Checksummed upload/download actions with artifact digest verification.
- Protected release workflow: plan/tag/build/sign/verify/publish/revoke, `dry_run`, staging percentage, OIDC, release environment.
- macOS `.app` zip, Windows zip, other Linux package formats, update deltas.
- Bot-PR scoping and automated published-catalog refresh.
- Triage/issue automation.
- Paid runners (Blacksmith) and Zig glibc baseline cross-compilation.
