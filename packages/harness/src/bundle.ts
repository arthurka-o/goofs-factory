import * as esbuild from "esbuild";

import { SidecarError } from "./errors";

export interface BundleOutcome {
  code: string;
  bytes: number;
  warnings: string[];
  inputs: string[];
}

const MAX_ERROR_LENGTH = 4000;

export function relativeSpecifier(fromDir: string, target: string): string {
  const parts = target.split("/");
  const fromParts = fromDir.split("/");
  let common = 0;
  while (common < parts.length && common < fromParts.length && parts[common] === fromParts[common]) common++;
  const up = fromParts.length - common;
  const down = parts.slice(common);
  const specifier = up > 0 ? "../".repeat(up) + down.join("/") : down.join("/");
  return specifier.startsWith(".") ? specifier : "./" + specifier;
}

export async function bundleWithEsbuild(
  options: esbuild.BuildOptions,
  signal: AbortSignal,
): Promise<BundleOutcome> {
  let context: esbuild.BuildContext | undefined;
  try {
    context = await esbuild.context(options);
    const onAbort = (): void => {
      void context?.cancel();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const result = await context.rebuild();
      if (signal.aborted) throw new SidecarError("cancelled", "bundling was cancelled");
      const file = result.outputFiles?.[0];
      if (!file) throw new SidecarError("bundle_failed", "esbuild produced no output file");
      return {
        code: file.text,
        bytes: file.contents.byteLength,
        warnings: result.warnings.map((warning) => warning.text),
        inputs: Object.keys(result.metafile?.inputs ?? {}).sort(),
      };
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  } catch (error) {
    if (signal.aborted) throw new SidecarError("cancelled", "bundling was cancelled");
    if (error instanceof SidecarError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new SidecarError("bundle_failed", message.slice(0, MAX_ERROR_LENGTH), {
      path: options.absWorkingDir,
    });
  } finally {
    if (context) await context.dispose();
  }
}
