import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GoofBundleFiles, PlatformId } from "@goofs/goof-sdk";

/**
 * The hand-written bundles, read off disk.
 *
 * They are the fixtures for both the validator and the pipeline, which is the same argument
 * the contract harness runs on: a check asserted only against bundles written to exercise it
 * will happily reject every real goof in the repo. These are real and structurally different
 * from each other — see `SHIPPED_BUNDLES` for the set and the platform each picked.
 *
 * `@goofs/contract-goofs` is a devDependency of this package for the sake of the build graph
 * rather than the import graph — nothing here imports it, but turbo hashes what a package
 * depends on, and without the edge a changed goof leaves these tests cached and green.
 */
export const GOOFS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "goofs");

export function readBundle(slug: string): GoofBundleFiles {
  const dir = join(GOOFS_DIR, slug);
  const files: GoofBundleFiles = {};
  for (const name of readdirSync(dir)) {
    if (/\.(ts|tsx)$/.test(name)) files[name] = readFileSync(join(dir, name), "utf8");
  }
  return files;
}

/**
 * Every hand-written bundle in `goofs/`, with the platform it picked at step 0.
 *
 * `validateBundle` is the gate the generation loop puts every round through, and a bundle that
 * lives in the repo, passes `pnpm typecheck`, and still fails that gate is a repair loop that
 * can never converge — which is exactly what a Twitch goof hit once the synthesized
 * `__platform-contract.ts` stopped matching the arity the goof was written against. `curtain`
 * being in this list is what turns that back into a caught test failure rather than burned
 * generation rounds.
 */
export const SHIPPED_BUNDLES: { slug: string; platforms: readonly PlatformId[] }[] = [
  { slug: "spotlight", platforms: [] },
  { slug: "bingo", platforms: [] },
  { slug: "soundboard", platforms: [] },
  { slug: "curtain", platforms: ["twitch"] },
];
