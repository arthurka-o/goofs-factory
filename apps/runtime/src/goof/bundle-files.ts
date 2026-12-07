import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GoofBundleFiles } from "@goofs/goof-sdk";

/** readBundleFiles returns only .ts/.tsx source; the loader must compile every file in a bundle, so use readAllBundleFiles there or fixtures and READMEs are silently dropped. */
export async function readBundleFiles(dir: string): Promise<GoofBundleFiles> {
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!/\.(ts|tsx)$/.test(entry.name)) continue;
    files[entry.name] = await readFile(join(dir, entry.name), "utf8");
  }
  return files;
}

/** Returns every file in the directory, including non-source files like fixtures and READMEs. */
export async function readAllBundleFiles(dir: string): Promise<GoofBundleFiles> {
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files[entry.name] = await readFile(join(dir, entry.name), "utf8");
  }
  return files;
}
