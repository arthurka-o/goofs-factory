# Goof SDK

- Browser-importable authoring contract for generated goofs: logic, views, panels, scenes and scenarios. No runtime dependency.
- Types here never grant a permission; the host capability gate decides every outward call.
- The component catalog and panel props come from `packages/protocol/src/metadata.ts`; run `pnpm generate` after changing them and before adding the component in the overlay implementation.
- Run `pnpm --filter @goofs/goof-sdk typecheck`.
