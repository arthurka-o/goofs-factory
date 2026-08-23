import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GoofBundleFiles } from "@goofs/goof-sdk";

/**
 * The two hand-written bundles, read off disk.
 *
 * They are the fixtures for both the validator and the pipeline, which is the same argument
 * the contract harness runs on: a check asserted only against bundles written to exercise it
 * will happily reject every real goof in the repo. These two are real and structurally
 * different from each other.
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
