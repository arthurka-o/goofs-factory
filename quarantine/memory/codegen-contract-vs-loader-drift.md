Generated goof bundles are described by a synthesized "entry module" in **two** places:

- `apps/runtime/src/goof/loader.ts` `ENTRY_SOURCE` — re-exports only, no type annotations, compiled by esbuild (transpile, never typechecked).
- `packages/codegen/src/typecheck.ts` `contractSource` → `__platform-contract.ts` — the **only** place a generated bundle is actually typechecked, run every repair round by `validateBundle`.

A stale comment in `typecheck.ts` claims the loader "builds an entry module exactly like this." It doesn't.

**The 2026-09-08 burn:** commit `89cad96` added the `goof.twitch` per-platform generic (`GoofContext<State, "twitch">`) to the SDK, the loader, and the prompt — but not to `contractSource`, which kept `GoofStart<State>`. Every Twitch-goof generation then failed non-convergent (3 paid reasoning rounds) on the contract file alone. `goofs/curtain` still passed `pnpm typecheck` (repo tsconfig) and `contract.test.ts` (loader path, no typecheck), so nothing caught it. Fixed in `4506e3d`.

**How to apply:** when adding a platform, capability, or anything that changes what a generated bundle's `logic.ts`/`logic.test.ts` may look like: update `contractSource` too, and add the new bundle shape to `SHIPPED_BUNDLES` in `packages/codegen/test/bundles.ts` (every entry there is run through `validateBundle` at its picked platform). Prevention item still open: unify the two synthesized entry modules, or add a test asserting they agree. See [platform-provider abstractions](../../docs/Platforms.md).
