import { createRequire } from "node:module";
import { dirname, relative } from "node:path";
import ts from "typescript";

/**
 * The half of the prompt that describes the platform: every type a bundle is written
 * against, and every component a view may render.
 *
 * It is **derived from the packages themselves**, never transcribed. A hand-written copy of
 * the contract is a second source of truth that drifts silently — and the failure it produces
 * is the worst kind here, because a model prompted with a stale surface writes bundles that
 * are wrong in exactly the way the prompt taught it to be, and the repair loop then burns its
 * whole budget arguing with `tsc` about a method the prompt promised exists.
 *
 * Declarations rather than source: signatures and doc comments carry the contract, bodies
 * are noise the model pays for by the token. `checkBundleShape`'s implementation teaches a
 * goof author nothing; the comment above `SpeakOptions.await` teaches them the one thing
 * they cannot infer from its type.
 *
 * The comments are the point, and not an accident of the mechanism. Most of what a goof
 * author has to get right is unstateable in a type — that `pickRandom` returning null is
 * normal rather than exceptional, that `publish` replaces an array instead of merging it,
 * that a voice name is a role the streamer binds and not a vendor's id. Those are all written
 * down already, next to the types they constrain, because a human reading this package needed
 * them too.
 */

const require = createRequire(import.meta.url);

/**
 * Packages a bundle may import from. Nothing else resolves inside a generated bundle.
 *
 * Both are dependencies of this package purely so their source can be located and read —
 * nothing here imports `@goofs/overlay-primitives` at runtime, it being a React library and
 * this a Node package. But it is genuinely part of the contract this package's whole job is
 * to state, and a dependency edge is the honest way to say "I need that package's files"
 * instead of joining a path from the repo root and hoping the layout never moves.
 */
export const CONTRACT_PACKAGES = ["@goofs/goof-sdk", "@goofs/overlay-primitives"] as const;

const EMIT_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  skipLibCheck: true,
  jsx: ts.JsxEmit.ReactJSX,
  declaration: true,
  emitDeclarationOnly: true,
  declarationMap: false,
  removeComments: false,
};

/**
 * Every `.d.ts` reachable from a package's entry point, keyed by its path relative to that
 * package's source directory.
 *
 * Rooted at the entry rather than at a curated file list, because a list is the drift risk
 * again in smaller form: a type added to the SDK next month would be missing from the prompt
 * and nobody would notice until a model failed to use it.
 */
function emitDeclarations(packageName: string): Map<string, string> {
  const entry = require.resolve(packageName);
  const srcDir = dirname(entry);
  const emitted = new Map<string, string>();

  const host = ts.createCompilerHost(EMIT_OPTIONS, true);
  host.writeFile = (fileName, text) => {
    emitted.set(relative(srcDir, fileName), text);
  };

  const program = ts.createProgram({ rootNames: [entry], options: EMIT_OPTIONS, host });
  const result = program.emit(undefined, undefined, undefined, true);

  if (result.diagnostics.length > 0) {
    throw new Error(
      `Cannot describe ${packageName} to a model — it does not emit declarations:\n` +
        result.diagnostics
          .map((d) => `  ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`)
          .join("\n")
    );
  }
  if (emitted.size === 0) {
    throw new Error(`Emitted nothing for ${packageName}`);
  }

  return emitted;
}

function renderPackage(packageName: string): string {
  const emitted = emitDeclarations(packageName);
  // Sorted, so the same tree always produces byte-identical prompt text. Prompt caching and
  // any future comparison between two generation runs both depend on it.
  return [...emitted.keys()]
    .sort()
    .map((path) => `// ===== ${packageName}/${path} =====\n${emitted.get(path)!.trim()}`)
    .join("\n\n");
}

let cached: string | undefined;

/**
 * The full platform surface, as TypeScript declarations. Memoized: it costs a compiler
 * program per package and cannot change while the process is alive.
 */
export function contractSurface(): string {
  cached ??= CONTRACT_PACKAGES.map(renderPackage).join("\n\n");
  return cached;
}
