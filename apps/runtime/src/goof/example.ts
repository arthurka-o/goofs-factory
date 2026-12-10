import { join } from "node:path";
import type { WorkedExample } from "@goofs/harness";
import { readBundleFiles } from "./bundle-files";
import { CONTRACT_GOOFS } from "./seed";

/** Description shown to the model must be the CONTRACT_GOOFS description, the same string the seeder writes onto the definition row. */
const DEFAULT_EXAMPLE_SLUG = "spotlight";

export async function loadWorkedExample(
  goofsDir: string,
  slug: string = DEFAULT_EXAMPLE_SLUG
): Promise<WorkedExample> {
  const seeded = CONTRACT_GOOFS.find((goof) => goof.slug === slug);
  if (!seeded) {
    throw new Error(
      `No description on record for ${slug} — add it to CONTRACT_GOOFS or pick another.`
    );
  }

  const dir = join(goofsDir, slug);
  const files = await readBundleFiles(dir).catch(() => {
    throw new Error(`No bundle at ${dir}`);
  });
  if (Object.keys(files).length === 0) {
    throw new Error(`No bundle files in ${dir}`);
  }

  return { description: seeded.description, files };
}
