# Goof SDK

Authoring contract for generated goofs: logic, views, panels, scenes and scenarios. Browser
importable, no runtime dependency.

- `src/index.ts` re-exports the contract. `src/logic.ts` holds `defineGoof` and the context,
  `src/props.ts` the component prop types, `src/catalog.ts` the catalog metadata.
- `src/view.ts` holds the host/view envelopes, `src/panel.ts` the declarative panel tree,
  `src/scene.ts` the scene spec and the mount validation, `src/testing.ts` the scenario types.
- The host capability gate decides every outward call. Types here never grant a permission.
- The component catalog and panel props come from `packages/protocol/src/metadata.ts`; run
  `pnpm generate` after changing them and before adding the component in the overlay implementation.
- Run `pnpm --filter @goofs/goof-sdk typecheck`.
