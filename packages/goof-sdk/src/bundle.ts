import type { ControlDescriptor } from "./controls";

/**
 * Bumped when the shape of `GoofContext` or the bundle contract changes. Stored on every
 * definition version so an instance running months-old generated code is flagged as needing
 * regeneration *on load*, rather than failing in an interesting way mid-stream.
 */
export const SDK_VERSION = "7";

/** A bundle is a set of files, always read and written as one unit. `path -> contents`. */
export type GoofBundleFiles = Record<string, string>;

export const BUNDLE_ENTRY = "logic.ts";
export const BUNDLE_VIEW = "view.tsx";
export const BUNDLE_STATE = "state.ts";
export const BUNDLE_CONTROLS = "controls.ts";
export const BUNDLE_CAPABILITIES = "capabilities.ts";
/**
 * Optional, and the one file that is never loaded into a running instance. It exports
 * `GoofTestCase`s that the generation pipeline runs against the goof before storing it; see
 * `./testing`.
 */
export const BUNDLE_TEST = "logic.test.ts";

/**
 * `view.tsx` is optional: a goof with no overlay presence is legitimate, and the overlay
 * host renders nothing for it.
 *
 * `capabilities.ts` is required rather than optional. A bundle that may omit its declaration
 * defeats the point — "declared nothing" and "said nothing" would be indistinguishable, and
 * the platform could never tell a goof that touches nothing from one that forgot to say.
 *
 * inferred: the *cheapness* argument is a claim about this repo's state — two hand-written
 * bundles and nothing generated — not a property of the contract. That part should be re-argued
 * once real bundles exist. The requirement itself above is not up for that re-argument: it falls
 * out of the indistinguishability, which holds whatever is in `goofs/`.
 */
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

/**
 * Counted by hand rather than with `Buffer` or `TextEncoder`: this package is the contract,
 * imported by Node runtime code and browser view code alike, so it reaches for no ambient
 * global that belongs to only one of them.
 */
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

/**
 * Stable serialization used as the input to `bundleHash`. Keys are sorted so two bundles
 * with the same files in a different insertion order hash identically — that is what makes
 * the hash a dedup key and not just a change detector.
 */
export function canonicalizeBundle(files: GoofBundleFiles): string {
  const sorted = Object.keys(files).sort();
  return JSON.stringify(sorted.map((path) => [path, files[path]]));
}

/**
 * What a bundle's `view.tsx` default export receives, and the entirety of it. Theme reaches
 * the view as CSS custom properties on the host root rather than as a prop — that is what
 * lets a theme change restyle without re-rendering anything.
 */
export interface GoofViewProps<TState = unknown> {
  state: TState;
  controls: Record<string, string | number | boolean | null>;
}

/**
 * A bundle's `controls.ts` default/initial declaration. Stored on the version as the
 * `controlsManifest` so the panel can render a goof's controls *before* it has started.
 */
export type GoofControlsManifest = ControlDescriptor[];
