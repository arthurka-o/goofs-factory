/** Unit B. An in-memory `tsc` over a bundle, against the SDK surface. */
import type { PlatformId } from "@goofs/goof-sdk";
import type { BundleFiles, Problem } from "./ports";

/** The whole bundle, including `view.tsx` and `logic.test.ts`. */
export function typecheckBundle(
  _files: BundleFiles,
  _platforms: readonly PlatformId[]
): Problem[] {
  throw new Error("not implemented");
}

/** One test file on its own, for the call that wrote it: nothing else exists yet. */
export function typecheckTestsFile(
  _tests: string,
  _platforms: readonly PlatformId[]
): Problem[] {
  throw new Error("not implemented");
}
