# Overlay primitives

- React 19 component catalog for overlay views. Sources are consumed by esbuild; `dist/` is build output.
- Every visual value is a token. Raw CSS values belong to the `style` escape hatch only.
- `src/css/base.css` is generated from `src/css/base.ts` by `node scripts/build.mjs`; `node scripts/build.mjs --check` fails on drift.
- `SceneCanvas` posts a validated `scene.mount` envelope to the parent window; the shell owns the canvas and scene pixels.
- Extend the SDK catalog list before adding a component here, then run `pnpm --filter @goofs/overlay-primitives typecheck`.
