import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  BUNDLE_TEST,
  BUNDLE_VIEW,
  type GoofBundleFiles,
  type PlatformId,
} from "@goofs/goof-sdk";

/**
 * `tsc --noEmit` over a generated bundle, without the bundle ever touching a disk.
 *
 * This is the half of validation that makes the typed contract pay for itself. Everything
 * `@goofs/goof-sdk` spends type-level machinery on — `InferObject` relating a descriptor to
 * what comes back, `GoofContext<TState>` relating `state.get()` to what the view renders — is
 * only worth having if something *runs the compiler* before a bundle is stored. Otherwise the
 * types are documentation and the errors arrive on stream.
 *
 * In-memory rather than through a temp directory: a repair loop typechecks the same bundle
 * three or four times, and a compiler host over a `Map` is the difference between that being
 * free and being a filesystem round-trip each round.
 */

const require = createRequire(import.meta.url);

/**
 * Where the virtual bundle is resolved *from*. It does not exist and is never created — TS
 * only needs a starting point to walk upward from looking for `node_modules`, and this
 * package's own is where `@goofs/goof-sdk`, `@goofs/overlay-primitives` and `@types/react`
 * are. That is why those are dependencies of a package that imports none of them at runtime:
 * a generated bundle is typechecked here, so the things a generated bundle imports have to
 * resolve here.
 */
const VIRTUAL_DIR = join(dirname(fileURLToPath(import.meta.url)), "__bundle__");

/**
 * The file the platform synthesizes around a bundle, typechecked *with* it.
 *
 * The loader builds an entry module exactly like this at compile time and imports it — so
 * every claim it makes about a bundle is a claim the compiler can check first, and the four
 * ways a bundle can be structurally wrong all become ordinary type errors:
 *
 * - a missing or misnamed export (the loader reads `initialState ?? {}` and `capabilities ??
 *   []`, so a bundle that forgot one loads *successfully* and is silently wrong — an omitted
 *   capability declaration reads as "reaches for nothing", which is the exact inversion the
 *   declaration exists to prevent);
 * - `controls` that is not a list of control descriptors;
 * - `logic.ts` written against a different state type than `state.ts` declares;
 * - a view whose props disagree with that same state — which is "every field the view reads
 *   exists on State", got structurally instead of by walking the AST for property accesses.
 *
 * Cross-file coherence, in other words, is not a separate pass here. It is what happens when
 * the four files are checked as the one module the platform actually assembles.
 */
function contractSource(
  hasView: boolean,
  hasTests: boolean,
  platforms: readonly PlatformId[] = []
): string {
  // A Twitch goof may write `start` and its tests against `GoofContext<State, "twitch">` to
  // reach `goof.twitch` — or against the plain `GoofContext<State>` if it never needs the
  // namespace. Both are valid, so for a Twitch goof the contract accepts either arity; without
  // this a goof that took the typed signature failed every repair round here. A goof that
  // picked no platform gets the neutral shape only — a stray `"twitch"` generic is a mistake.
  const startType = platforms.includes("twitch")
    ? `GoofStart<typeof initialState> | GoofStart<typeof initialState, "twitch">`
    : `GoofStart<typeof initialState>`;
  const testsType = platforms.includes("twitch")
    ? `GoofTestCase<typeof initialState>[] | GoofTestCase<typeof initialState, "twitch">[]`
    : `GoofTestCase<typeof initialState>[]`;

  const tests = `
import cases from "./logic.test";

/* Tests drive this goof's own state, or they are testing something else. */
const _tests: ${testsType} = cases;
void _tests;
`;

  const view = `
import type { ComponentType } from "react";
import View from "./view";

/* A view renders this goof's own state, or it is not this goof's view. */
const _view: ComponentType<GoofViewProps<typeof initialState>> = View;
void _view;
`;

  return `
import type {
  ControlDescriptor,
  GoofCapabilityManifest,
  GoofStart,
  GoofTestCase,
  GoofViewProps,
} from "@goofs/goof-sdk";
import start from "./logic";
import { initialState } from "./state";
import { controls } from "./controls";
import { capabilities } from "./capabilities";

/* What the platform loads out of a compiled bundle, and the shapes it loads them as. */
const _start: ${startType} = start;
const _controls: ControlDescriptor[] = controls;
const _capabilities: GoofCapabilityManifest = capabilities;
void _start;
void _controls;
void _capabilities;
${hasView ? view : ""}${hasTests ? tests : ""}`.trimStart();
}

/** The synthesized module's name, as it appears in a problem the model is asked to fix. */
export const CONTRACT_FILE = "__platform-contract.ts";

/**
 * The text of that module, so a repair prompt can show what the bundle failed against.
 *
 * Defaults to the fullest form — view and tests both present — because the prompt shows this
 * before the model has decided whether to write either, and the optional halves are exactly
 * the ones it needs to see the shape of.
 */
export function contractModuleSource(
  hasView = true,
  hasTests = true,
  platforms: readonly PlatformId[] = []
): string {
  return contractSource(hasView, hasTests, platforms);
}

export interface TypeProblem {
  file: string;
  line: number;
  message: string;
}

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  // DOM rather than `@types/node`: `logic.ts` runs under Node and `view.tsx` runs in a
  // browser, so the only globals a bundle may assume are the ones both have. Timers and
  // `console` come from here; `process`, `Buffer` and `require` deliberately do not exist.
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  types: [],
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  strict: true,
  skipLibCheck: true,
  esModuleInterop: true,
  // The bundle is transpiled per-file by esbuild, so anything that needs whole-program
  // knowledge to emit correctly has to be an error here rather than a surprise there.
  isolatedModules: true,
  noEmit: true,
};

/**
 * Typecheck a bundle as the platform will assemble it.
 *
 * Returns problems rather than throwing: this feeds a repair loop, and every problem it can
 * report in one pass is a round the model does not have to spend rediscovering the next one.
 */
export function typecheckBundle(
  files: GoofBundleFiles,
  platforms: readonly PlatformId[] = []
): TypeProblem[] {
  const hasView = typeof files[BUNDLE_VIEW] === "string";
  const hasTests = typeof files[BUNDLE_TEST] === "string";
  const virtual = new Map<string, string>();
  for (const [path, contents] of Object.entries(files)) {
    virtual.set(join(VIRTUAL_DIR, path), contents);
  }
  virtual.set(join(VIRTUAL_DIR, CONTRACT_FILE), contractSource(hasView, hasTests, platforms));

  const host = ts.createCompilerHost(OPTIONS, true);
  const readRealFile = host.readFile.bind(host);
  const realFileExists = host.fileExists.bind(host);
  const realGetSourceFile = host.getSourceFile.bind(host);
  // `VIRTUAL_DIR` is not on disk, and TS skips resolving relative imports inside a directory
  // it believes does not exist — which is how `./state` comes back unresolvable while
  // `@goofs/goof-sdk` resolves fine.
  const realDirectoryExists = host.directoryExists?.bind(host);

  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const contents = virtual.get(fileName);
    return contents === undefined
      ? realGetSourceFile(fileName, languageVersion, onError, shouldCreate)
      : ts.createSourceFile(fileName, contents, languageVersion, true);
  };
  host.readFile = (fileName) => virtual.get(fileName) ?? readRealFile(fileName);
  host.fileExists = (fileName) => virtual.has(fileName) || realFileExists(fileName);
  host.directoryExists = (name) =>
    name === VIRTUAL_DIR || (realDirectoryExists?.(name) ?? false);
  host.writeFile = () => {};

  const program = ts.createProgram({
    rootNames: [...virtual.keys()],
    options: OPTIONS,
    host,
  });

  return ts.getPreEmitDiagnostics(program).map((diagnostic) => toProblem(diagnostic));
}

/**
 * Absolute paths out of a message the model is asked to act on.
 *
 * A mismatch between two `State` types renders as two `import("/abs/path/to/state")` forms,
 * which is the compiler being precise about something a bundle author cannot see: the model
 * did not choose where its files were checked and cannot use the answer. Named the way the
 * bundle names them, the same message reads as what it is.
 */
function scrubPaths(message: string): string {
  return message
    .replace(/import\("([^"]+)"\)/g, (_match, path: string) => {
      if (path.startsWith(VIRTUAL_DIR)) {
        return `import("./${path.slice(VIRTUAL_DIR.length + 1)}")`;
      }
      const workspace = /\/packages\/([^/]+)\/src\/(.+)$/.exec(path);
      return workspace
        ? `import("@goofs/${workspace[1]}/${workspace[2]}")`
        : `import("${basename(path)}")`;
    })
    // Not every diagnostic wraps its path in `import(...)`. A bundle whose `capabilities.ts`
    // holds only a comment is reported as "File '<absolute path>' is not a module", and a
    // repair round was observed being handed a path into this package's own source tree —
    // which is at best noise and at worst an invitation to reason about a directory that does
    // not exist.
    .replaceAll(`${VIRTUAL_DIR}/`, "./");
}

function toProblem(diagnostic: ts.Diagnostic): TypeProblem {
  const message = scrubPaths(ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
  if (!diagnostic.file || diagnostic.start === undefined) {
    return { file: "", line: 0, message };
  }
  const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  const name = diagnostic.file.fileName;
  return {
    file: name.startsWith(VIRTUAL_DIR) ? name.slice(VIRTUAL_DIR.length + 1) : name,
    line: line + 1,
    message,
  };
}
