import * as esbuild from "esbuild";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BUNDLE_ENTRY,
  BUNDLE_VIEW,
  canonicalizeBundle,
  checkBundleShape,
  type ControlDescriptor,
  type GoofBundleFiles,
  type GoofStart,
} from "@goofs/goof-sdk";

const RUNTIME_PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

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
    readonly problems: string[]
  ) {
    super(message);
  }
}

export interface CompiledBundle {
  bundleHash: string;
  start: GoofStart<unknown>;
  /** The goof's declared starting state, used when an instance has no snapshot yet. */
  initialState: unknown;
  /** Stored on the version row so the panel can render before the goof has ever run. */
  controlsManifest: ControlDescriptor[];
  /** Browser ESM chunk for the overlay host, or null for a goof with no overlay presence. */
  viewChunkPath: string | null;
}

/**
 * The loader synthesizes this entry rather than requiring generated code to re-export
 * things. It keeps the authored bundle exactly as the contract describes it — `state.ts`
 * exports `initialState`, `controls.ts` exports `controls`, `logic.ts` default-exports
 * `start` — while giving the platform all three from one compiled module.
 */
const ENTRY_SOURCE = `
export { default as start } from "./logic";
export { initialState } from "./state";
export { controls } from "./controls";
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
  options: CompileOptions
): Promise<CompiledBundle> {
  const shapeProblems = checkBundleShape(files);
  if (shapeProblems.length > 0) {
    throw new BundleCompileError(
      "Bundle is not a valid shape",
      shapeProblems.map((p) => (p.file ? `${p.file}: ${p.message}` : p.message))
    );
  }

  const bundleHash = hashBundle(files);
  const outDir = join(options.cacheRoot, bundleHash);
  const logicOut = join(outDir, "logic.mjs");
  const viewOut = join(outDir, "view.mjs");
  const hasView = typeof files[BUNDLE_VIEW] === "string";

  const cached = !options.force && existsSync(logicOut);

  if (!cached) {
    const srcDir = join(outDir, "src");
    await rm(outDir, { recursive: true, force: true });
    await mkdir(srcDir, { recursive: true });

    for (const [path, contents] of Object.entries(files)) {
      const target = join(srcDir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, contents, "utf8");
    }
    await writeFile(join(srcDir, "__entry.ts"), ENTRY_SOURCE, "utf8");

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
          entryPoints: [join(srcDir, BUNDLE_VIEW)],
          outfile: viewOut,
          bundle: true,
          format: "esm",
          platform: "browser",
          target: "es2022",
          jsx: "automatic",
          sourcemap: true,
          nodePaths: NODE_PATHS,
          // The overlay host supplies React; a per-goof copy would break hooks outright.
          external: ["react", "react-dom", "react/jsx-runtime"],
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
  const specifier = pathToFileURL(logicOut).href + (options.force ? `?t=${Date.now()}` : "");
  const module = (await import(specifier)) as {
    start?: GoofStart<unknown>;
    initialState?: unknown;
    controls?: ControlDescriptor[];
  };

  if (typeof module.start !== "function") {
    throw new BundleCompileError("Bundle failed to compile", [
      `${BUNDLE_ENTRY} must default-export a start(goof) function`,
    ]);
  }

  return {
    bundleHash,
    start: module.start,
    initialState: module.initialState ?? {},
    controlsManifest: module.controls ?? [],
    viewChunkPath: hasView ? viewOut : null,
  };
}

function formatEsbuildError(error: esbuild.Message): string {
  const where = error.location
    ? `${error.location.file.replace(/^.*\/src\//, "")}:${error.location.line}: `
    : "";
  return `${where}${error.text}`;
}
