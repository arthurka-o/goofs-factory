import type { ControlDescriptor } from "./controls";

/** Bump SDK_VERSION whenever the GoofContext shape or the bundle contract changes; instances running older generated code are flagged for regeneration on load. */
export const SDK_VERSION = "7";

/** A bundle is a set of files, always read and written as one unit. `path -> contents`. */
export type GoofBundleFiles = Record<string, string>;

export const BUNDLE_ENTRY = "logic.ts";
export const BUNDLE_VIEW = "view.tsx";
export const BUNDLE_STATE = "state.ts";
export const BUNDLE_CONTROLS = "controls.ts";
export const BUNDLE_CAPABILITIES = "capabilities.ts";
/** logic.test.ts is never loaded into a running instance; the generation pipeline runs its GoofTestCases against the goof before storing it. */
export const BUNDLE_TEST = "logic.test.ts";

/** `view.tsx` is optional. `capabilities.ts` is required: a bundle that omits it is indistinguishable from one that declares nothing. */
export const REQUIRED_BUNDLE_FILES = [
  BUNDLE_STATE,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_CAPABILITIES,
] as const;

/** A runaway model output shouldn't be able to fill the database. */
export const MAX_BUNDLE_BYTES = 256 * 1024;

export interface BundleProblem {
  file?: string;
  message: string;
}

/** Imported by Node runtime and browser view code alike, so this package uses no ambient globals such as Buffer or TextEncoder. */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4; // surrogate pair — one 4-byte code point
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/** Structural checks only — no typechecking, no linting. Those live in `@goofs/harness`. */
export function checkBundleShape(files: GoofBundleFiles): BundleProblem[] {
  const problems: BundleProblem[] = [];

  for (const required of REQUIRED_BUNDLE_FILES) {
    if (typeof files[required] !== "string") {
      problems.push({ file: required, message: `Missing required file ${required}` });
    }
  }

  let totalBytes = 0;
  for (const [path, contents] of Object.entries(files)) {
    totalBytes += utf8Bytes(contents);
    if (path.startsWith("/") || path.split("/").includes("..")) {
      problems.push({ file: path, message: "Bundle paths must be relative and contain no '..'" });
    }
  }
  if (totalBytes > MAX_BUNDLE_BYTES) {
    problems.push({
      message: `Bundle is ${totalBytes} bytes, over the ${MAX_BUNDLE_BYTES} byte cap`,
    });
  }

  return problems;
}

/** Keys are sorted so bundles with the same files in a different order hash identically; the hash is a dedup key, not just a change detector. */
export function canonicalizeBundle(files: GoofBundleFiles): string {
  const sorted = Object.keys(files).sort();
  return JSON.stringify(sorted.map((path) => [path, files[path]]));
}

/** Theme reaches the view as CSS custom properties on the host root, not as a prop; the view receives state and controls only. */
export interface GoofViewProps<TState = unknown> {
  state: TState;
  controls: Record<string, string | number | boolean | null>;
}

/**
 * A bundle's `controls.ts` default/initial declaration. Stored on the version as the
 * `controlsManifest` so the panel can render a goof's controls *before* it has started.
 */
export type GoofControlsManifest = ControlDescriptor[];
