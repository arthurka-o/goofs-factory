# Overlay primitives

React 19 component catalog for overlay views. Sources are consumed by esbuild; `dist/` is build output.

- `src/index.tsx` is the barrel. Components live in `src/components/`, tokens in `src/tokens.ts`,
  the host bridge in `src/bridge.ts`, hooks in `src/hooks.ts`, the iframe entry in `src/bootstrap.tsx`.
- `src/css/base.ts` is the canonical stylesheet. `src/css/base.css` is generated from it by
  `node scripts/build.mjs`; `node scripts/build.mjs --check` fails on drift.
- Every visual value is a token. Raw CSS values belong to the `style` escape hatch only.
- `SceneCanvas` posts a validated `scene.mount` envelope to the parent window. The shell owns the
  canvas; the iframe never draws scene pixels.
- The catalog metadata comes from `@goofs/goof-sdk/catalog`. Extend the SDK list before adding a
  component here.
- Run `pnpm --filter @goofs/overlay-primitives typecheck`.
