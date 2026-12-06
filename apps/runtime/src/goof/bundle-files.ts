import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GoofBundleFiles } from "@goofs/goof-sdk";

/**
 * Reading a bundle's files off disk.
 *
 * Two readers, because there are two questions, and the answers are not interchangeable.
 *
 * **Which files are bundle source** — the `.ts`/`.tsx` files a bundle is made of. What the
 * seeder stores as a version, and what the worked example shows the model.
 *
 * **What a bundle contains** — every file in the directory, whatever it is called. The test
 * harness asks this one, on purpose: the loader's job is to compile whatever a bundle
 * contains, and a reader that filtered by extension would quietly stop handing it the cases
 * it exists to handle.
 *
 * Two named functions rather than one with a flag, because a flag turns "which one is this?"
 * into a question every call site has to answer, and answering it wrong fails *quietly* — the
 * filtered reader hands the loader a bundle missing its fixtures, and the failure surfaces
 * somewhere else entirely.
 */

/**
 * The bundle source in a directory: its `.ts` and `.tsx` files, and nothing else.
 *
 * The extension is the rule because a bundle is source, and a bundle directory that also holds
 * a README or a fixture is still a bundle directory. Anything the loader is not meant to
 * compile stays out.
 */
export async function readBundleFiles(dir: string): Promise<GoofBundleFiles> {
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (!/\.(ts|tsx)$/.test(entry.name)) continue;
    files[entry.name] = await readFile(join(dir, entry.name), "utf8");
  }
  return files;
}

/**
 * Every file in a directory, whatever it is called.
 *
 * Deliberately wider than {@link readBundleFiles}, and the reason it exists rather than a
 * flag on it: the loader's job is to compile whatever a bundle contains, so a reader that
 * filtered by extension would quietly stop handing it the cases it exists to handle. The test
 * harness is the one caller that wants this.
 */
export async function readAllBundleFiles(dir: string): Promise<GoofBundleFiles> {
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    files[entry.name] = await readFile(join(dir, entry.name), "utf8");
  }
  return files;
}
