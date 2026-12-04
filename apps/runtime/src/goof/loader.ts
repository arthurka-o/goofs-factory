import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formatProblems, lintBundle } from "@goofs/codegen";
import {
  BUNDLE_CAPABILITIES,
  BUNDLE_CONTROLS,
  BUNDLE_ENTRY,
  BUNDLE_STATE,
  BUNDLE_TEST,
  BUNDLE_VIEW,
  canonicalizeBundle,
  checkBundleShape,
  SDK_VERSION,
  type ControlDescriptor,
  type GoofBundleFiles,
  type GoofCapability,
  type GoofStart,
  type GoofTestCase,
  type PlatformId,
} from "@goofs/goof-sdk";

const RUNTIME_PKG_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/**
 * Node module resolution for generated code. Bundle sources are written under a cache
 * directory that may live outside this package (tests use a temp dir), so point esbuild at
 * the places `@goofs/*` actually resolves rather than relying on directory ancestry.
 */
const NODE_PATHS = [
  join(RUNTIME_PKG_DIR, "node_modules"),
  join(RUNTIME_PKG_DIR, "..", "..", "node_modules"),
];

export class BundleCompileError extends Error {
  constructor(
    message: string,
    readonly problems: string[],
  ) {
    super(message);
  }
}

export interface CompiledBundle {
  bundleHash: string;
  start: GoofStart<unknown, PlatformId>;
  /**
   * What `logic.test.ts` exported, or empty when the bundle has none.
   *
   * Compiled in unconditionally rather than behind a flag: the cache key is the bundle hash,
   * so a build that sometimes includes the tests and sometimes does not would hand back
   * whichever variant was cached first. The cost is some dead code inside a compiled module
   * that no running instance ever calls.
   */
  tests: GoofTestCase<unknown, PlatformId>[];
  /** The goof's declared starting state, used when an instance has no snapshot yet. */
  initialState: unknown;
  /** Stored on the version row so the panel can render before the goof has ever run. */
  controlsManifest: ControlDescriptor[];
  /** What the bundle declared it will reach for. Stored alongside the controls manifest. */
  capabilities: GoofCapability[];
  /** Browser ESM chunk for the overlay host, or null for a goof with no overlay presence. */
  viewChunkPath: string | null;
}

/**
 * The loader synthesizes this entry rather than requiring generated code to re-export
 * things. It keeps the authored bundle exactly as the contract describes it — `state.ts`
 * exports `initialState`, `controls.ts` exports `controls`, `capabilities.ts` exports
 * `capabilities`, `logic.ts` default-exports `start` — while giving the platform all four
 * from one compiled module.
 */
const ENTRY_SOURCE = `
export { default as start } from "./logic";
export { initialState } from "./state";
export { controls } from "./controls";
export { capabilities } from "./capabilities";
`;

/** Appended when the bundle carries tests. `logic.test.ts` is optional; the rest are not. */
const TEST_ENTRY_SOURCE = `export { default as tests } from "./logic.test";\n`;

/**
 * The view chunk owns its own React root, and gets the audio bridge handed to it.
 *
 * Bundling React into the chunk rather than sharing the host's copy is deliberate. A view
 * rendered by a *different* React instance than the one its components' hooks call into
 * breaks outright — `SpeakingAvatar` uses hooks, so this is not hypothetical. Giving the
 * chunk its own root sidesteps the whole class of problem with no import map and no
 * cross-origin module loading, at the cost of one React copy per chunk, which an OBS source
 * loads once per session.
 *
 * The same choice is what lets the audio bridge be *passed in* at mount rather than read off
 * a window global: the host installs it into the chunk's own module scope. Capability
 * passing on the view side, matching the backend contract.
 */
const VIEW_ENTRY_SOURCE = `
import { createRoot } from "react-dom/client";
import { installAudioBridge } from "@goofs/overlay-primitives";
import View from "./view";

export function mount(container, options) {
  if (options && options.audio) installAudioBridge(options.audio);
  const root = createRoot(container);
  return {
    render(props) {
      root.render(<View state={props.state} controls={props.controls} />);
    },
    unmount() {
      root.unmount();
    },
  };
}
`;

export interface CompileOptions {
  /** Content-addressed cache root. Disposable: anything here re-derives from source. */
  cacheRoot: string;
  /** Skip the cache and rebuild. Only useful while iterating on a hand-written bundle. */
  force?: boolean;
}

export function hashBundle(files: GoofBundleFiles): string {
  return createHash("sha256").update(canonicalizeBundle(files)).digest("hex");
}

/**
 * Identifies *how* a bundle was compiled, as opposed to what was compiled.
 *
 * The cache is keyed by `bundleHash`, which covers the goof's own files and nothing else — so
 * a platform change to the synthesized entry silently reused every existing artifact. Adding
 * the `capabilities` export is exactly that change, and it failed in the worst available way:
 * the stale artifact has no such export, `?? []` reads that as a *valid* declaration meaning
 * "reaches for nothing", and a correctly-declared goof then warns about everything it does.
 *
 * Deriving this from the entry sources themselves rather than from `SDK_VERSION` means it
 * cannot be forgotten — a change to what the platform compiles invalidates the cache whether
 * or not anyone remembered to bump a constant.
 */
function compilerFingerprint(): string {
  return createHash("sha256")
    .update(ENTRY_SOURCE)
    .update(TEST_ENTRY_SOURCE)
    .update(VIEW_ENTRY_SOURCE)
    .update(SDK_VERSION)
    .digest("hex")
    .slice(0, 12);
}

/**
 * Compile a bundle and load its logic.
 *
 * Compilation is a **precondition of storage**, not something that happens at load time: a
 * definition version only gets written after this succeeds, so a version that exists is
 * compilable by construction. That moves the entire class of "it didn't build" from stream
 * time — catastrophic, the streamer is live — to generation time, where it is just another
 * repair round.
 *
 * Bundling is no longer correctness-critical the way it was in the first build. That build
 * had to mark the primitives package external, because inlining it created a second copy of
 * a module-level session registry and the goof looked for its session in the wrong one. With
 * capabilities passed in as an argument there is no shared mutable module state to duplicate.
 */
export async function compileBundle(
  files: GoofBundleFiles,
  options: CompileOptions,
): Promise<CompiledBundle> {
  const shapeProblems = checkBundleShape(files);
  if (shapeProblems.length > 0) {
    throw new BundleCompileError(
      "Bundle is not a valid shape",
      shapeProblems.map((p) =>
        p.file ? `${p.file}: ${p.message}` : p.message,
      ),
    );
  }

  // The banned-API lint runs *here*, at the same choke point as the shape check, because
  // "compilation is a precondition of storage" is what makes the bans structural rather than
  // advisory. Anything past this line is esbuilt and imported into this process; a bundle
  // that opens its own door to the network or the filesystem must never reach that point.
  const lintProblems = lintBundle(files);
  if (lintProblems.length > 0) {
    throw new BundleCompileError(
      "Bundle uses a banned API",
      formatProblems(lintProblems),
    );
  }

  const bundleHash = hashBundle(files);
  // Fingerprint *above* the hash rather than folded into it: `bundleHash` is the dedup key,
  // the stored version's identity and the overlay's content-addressed chunk URL, and none of
  // those should move because the platform changed how it builds.
  const outDir = join(options.cacheRoot, compilerFingerprint(), bundleHash);
  const logicOut = join(outDir, "logic.mjs");
  const viewOut = join(outDir, "view.mjs");
  const hasView = typeof files[BUNDLE_VIEW] === "string";

  const cached = !options.force && existsSync(logicOut) && (!hasView || existsSync(viewOut));

  if (!cached) {
    const srcDir = join(outDir, "src");
    await rm(outDir, { recursive: true, force: true });
    await mkdir(srcDir, { recursive: true });

    for (const [path, contents] of Object.entries(files)) {
      const target = join(srcDir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents, "utf8");
    }
    const entry =
      typeof files[BUNDLE_TEST] === "string"
        ? ENTRY_SOURCE + TEST_ENTRY_SOURCE
        : ENTRY_SOURCE;
    await writeFile(join(srcDir, "__entry.ts"), entry, "utf8");
    if (hasView) {
      await writeFile(
        join(srcDir, "__view-entry.jsx"),
        VIEW_ENTRY_SOURCE,
        "utf8",
      );
    }

    try {
      await esbuild.build({
        entryPoints: [join(srcDir, "__entry.ts")],
        outfile: logicOut,
        bundle: true,
        format: "esm",
        platform: "node",
        target: "node22",
        sourcemap: true,
        nodePaths: NODE_PATHS,
        logLevel: "silent",
      });

      if (hasView) {
        await esbuild.build({
          entryPoints: [join(srcDir, "__view-entry.jsx")],
          outfile: viewOut,
          bundle: true,
          format: "esm",
          platform: "browser",
          target: "es2022",
          jsx: "automatic",
          sourcemap: true,
          minify: true,
          nodePaths: NODE_PATHS,
          // React is bundled in, not external — see VIEW_ENTRY_SOURCE for why.
          define: { "process.env.NODE_ENV": '"production"' },
          logLevel: "silent",
        });
      }
    } catch (err) {
      const problems =
        err && typeof err === "object" && "errors" in err
          ? (err as esbuild.BuildFailure).errors.map(formatEsbuildError)
          : [err instanceof Error ? err.message : String(err)];
      throw new BundleCompileError("Bundle failed to compile", problems);
    }
  }

  // Cache-bust the ESM module registry: a rebuilt bundle at the same hash is the same code,
  // but `force` exists precisely to load changed code without restarting the process.
  const specifier =
    pathToFileURL(logicOut).href + (options.force ? `?t=${Date.now()}` : "");
  const module = (await import(specifier)) as {
    start?: GoofStart<unknown, PlatformId>;
    initialState?: unknown;
    controls?: ControlDescriptor[];
    capabilities?: GoofCapability[];
    tests?: GoofTestCase<unknown, PlatformId>[];
  };

  if (typeof module.start !== "function") {
    throw new BundleCompileError("Bundle failed to compile", [
      `${BUNDLE_ENTRY} must default-export a start(goof) function`,
    ]);
  }

  return {
    bundleHash,
    start: module.start,
    tests: module.tests ?? [],
    initialState: requiredExport(BUNDLE_STATE, "initialState", module.initialState),
    controlsManifest: requiredExport(BUNDLE_CONTROLS, "controls", module.controls),
    capabilities: requiredExport(BUNDLE_CAPABILITIES, "capabilities", module.capabilities),
    viewChunkPath: hasView ? viewOut : null,
  };
}

/**
 * `?? []` read "the bundle declared nothing" out of an artifact that said nothing at all —
 * the inversion of why `capabilities.ts` is required rather than optional. An export that is
 * not there is a bundle that does not load.
 */
function requiredExport<T>(file: string, name: string, value: T | undefined): T {
  if (value === undefined) {
    throw new BundleCompileError("Bundle is missing a required export", [
      `${file} must export ${name}`,
    ]);
  }
  return value;
}

function formatEsbuildError(error: esbuild.Message): string {
  const where = error.location
    ? `${error.location.file.replace(/^.*\/src\//, "")}:${error.location.line}: `
    : "";
  return `${where}${error.text}`;
}
