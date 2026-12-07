import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { formatProblems, lintBundle } from "@goofs/harness";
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
  /** Tests are compiled unconditionally: the cache key is the bundle hash, so a build that sometimes included tests would return whichever variant was cached first. */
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

const ENTRY_SOURCE = `
export { default as start } from "./logic";
export { initialState } from "./state";
export { controls } from "./controls";
export { capabilities } from "./capabilities";
`;

/** Appended when the bundle carries tests. `logic.test.ts` is optional; the rest are not. */
const TEST_ENTRY_SOURCE = `export { default as tests } from "./logic.test";\n`;

/** The chunk bundles its own React copy; sharing the host's copy makes hooks call a different React instance and breaks the view. */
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
}

function hashBundle(files: GoofBundleFiles): string {
  return createHash("sha256").update(canonicalizeBundle(files)).digest("hex");
}

/** The fingerprint must change whenever the entry sources or SDK version change: `bundleHash` covers only the goof's files, so platform changes would reuse stale artifacts. */
function compilerFingerprint(): string {
  return createHash("sha256")
    .update(ENTRY_SOURCE)
    .update(TEST_ENTRY_SOURCE)
    .update(VIEW_ENTRY_SOURCE)
    .update(SDK_VERSION)
    .digest("hex")
    .slice(0, 12);
}

/** Compilation is a precondition of storage: a version row is written only after a successful compile, so any stored version is compilable by construction. */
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

  // The banned-API lint runs at the shape check's choke point: anything past this line is esbuilt and imported, so banned network or filesystem access must never reach it.
  const lintProblems = lintBundle(files);
  if (lintProblems.length > 0) {
    throw new BundleCompileError(
      "Bundle uses a banned API",
      formatProblems(lintProblems),
    );
  }

  const bundleHash = hashBundle(files);
  // The compiler fingerprint is a separate path segment, not folded into `bundleHash`: the hash is the dedup key, version identity, and chunk URL.
  const outDir = join(options.cacheRoot, compilerFingerprint(), bundleHash);
  const logicOut = join(outDir, "logic.mjs");
  const viewOut = join(outDir, "view.mjs");
  const hasView = typeof files[BUNDLE_VIEW] === "string";

  const cached = existsSync(logicOut) && (!hasView || existsSync(viewOut));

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

  const specifier = pathToFileURL(logicOut).href;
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

/** Required exports throw when missing: defaulting a missing export (`?? []`) turns an unloadable bundle into one that silently declares nothing. */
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
