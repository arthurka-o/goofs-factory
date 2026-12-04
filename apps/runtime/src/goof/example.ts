import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { WorkedExample } from "@goofs/harness";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { CONTRACT_GOOFS } from "./seed";

/**
 * The bundle shown to the model as the worked example, read off `goofs/`.
 *
 * Shared by the CLI and the create surface rather than owned by either, because the example is
 * the strongest single signal in the prompt — a goof generated beside spotlight looks like
 * spotlight — and two callers that each load their own would be two products whose output
 * differs for a reason nobody would think to look for.
 *
 * The description comes from `CONTRACT_GOOFS`, which is also what the seeder writes onto the
 * definition row. Inventing a second one here would teach the model a mapping from description
 * to code that nothing else in the system agrees with.
 */
export const DEFAULT_EXAMPLE_SLUG = "spotlight";

export class NoSuchExampleError extends Error {}

async function readBundle(dir: string): Promise<GoofBundleFiles> {
  const files: GoofBundleFiles = {};
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      files[entry.name] = await readFile(join(dir, entry.name), "utf8");
    }
  }
  return files;
}

export async function loadWorkedExample(
  goofsDir: string,
  slug: string = DEFAULT_EXAMPLE_SLUG
): Promise<WorkedExample> {
  const seeded = CONTRACT_GOOFS.find((goof) => goof.slug === slug);
  if (!seeded) {
    throw new NoSuchExampleError(
      `No description on record for ${slug} — add it to CONTRACT_GOOFS or pick another.`
    );
  }

  const dir = join(goofsDir, slug);
  const files = await readBundle(dir).catch(() => {
    throw new NoSuchExampleError(`No bundle at ${dir}`);
  });
  if (Object.keys(files).length === 0) {
    throw new NoSuchExampleError(`No bundle files in ${dir}`);
  }

  return { description: seeded.description, files };
}

/**
 * The description that is known to produce the example bundle, shown to a streamer as the
 * placeholder on the describe screen.
 *
 * It is the same string the example teaches from, and that is the point rather than a
 * coincidence: the placeholder's job is to set the register for a description that works, so
 * the one description we can most confidently say works is the honest choice. It also makes
 * the screen's "start from this" the cheapest end-to-end test available — one description in,
 * a running goof out.
 *
 * Bingo cannot be used for either, since regenerating bingo from its own seed description is
 * half of what M6 is trying to prove.
 */
export function placeholderDescription(slug: string = DEFAULT_EXAMPLE_SLUG): string {
  const seeded = CONTRACT_GOOFS.find((goof) => goof.slug === slug);
  if (!seeded) throw new NoSuchExampleError(`No description on record for ${slug}`);
  return seeded.description;
}
