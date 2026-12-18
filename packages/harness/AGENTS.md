# Harness (Node sidecar)

- The sidecar is control-only: it reads goof sources, typechecks, lints, bundles and lowers panels. It never executes generated logic, never runs generated tests, and never touches the network.
- `prompts/` holds the authoring prompts sent to the model; `view.md` and `panel.md` are generated from `packages/protocol/src/metadata.ts` by `pnpm generate`.
- `dist/sidecar.mjs` is built by `scripts/build.mjs`; `scripts/stage-resources.mjs` stages it with `esbuild` and `typescript` beside the pinned node runtime.
- Run `pnpm --filter @goofs/harness typecheck` and `pnpm build:harness`.
