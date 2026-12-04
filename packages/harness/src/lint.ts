/** Unit B. The APIs a generated bundle may not reach. */
import type { BundleFiles, Problem } from "./ports";

export function lintBundle(_files: BundleFiles): Problem[] {
  throw new Error("not implemented");
}
