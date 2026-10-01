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
 *
 * Runs the compiler once, over one virtual file set, for the whole bundle — including the
 * synthesized contract module, so a defect that only shows up as cross-file disagreement (a
 * `logic.ts` written against a different `State` than `state.ts` declares) is an ordinary type
 * error rather than a separate pass.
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

  return diagnose(virtual, OPTIONS);
}

/**
 * `tsc` over `logic.test.ts` **alone**, before any bundle exists to check it with.
 *
 * This exists because of the one file no round may touch. `writeTests` runs before round one,
 * the pipeline writes its answer back over the working copy afterwards, and `edit_file`'s `file`
 * enum does not contain it — so every error in this file is invisible to the repair loop by
 * construction. A test file that does not compile is therefore not a failed round: it is a run
 * whose every remaining round reports the same problem, in a file the model is forbidden to
 * open. The recorded instance died on `Property 'restart' does not exist on type 'GoofTest<State>
 * & TwitchTestSteps'` — a method invented on the handle, surfaced after a round had been paid
 * for, in the one file that could not answer it.
 *
 * **What it can check without the bundle is the SDK surface**, which is most of what goes wrong:
 * a method that does not exist on `GoofTest`, an argument of the wrong type, a name imported from
 * `@goofs/goof-sdk` that is not exported, a `twitch:*` take step on a goof that did not pick
 * Twitch, a default export that is not `GoofTestCase[]`. Every one of those is decided by the
 * SDK's own types and needs nothing from the files the round has yet to write.
 *
 * **What it cannot check is the state**, and must not pretend to: `./state` does not exist yet,
 * so `State` resolves to nothing and every read through it is `any`. That is why the compiler
 * runs with `noImplicitAny` off — otherwise `cells.some((cell, index) => …)` in bingo's own test
 * file reports two errors about parameters it cannot type *only* because the state it indexes
 * has not been written, and a gate that fires on a shipped fixture is a gate whose every firing
 * costs a model call to explain a non-problem.
 *
 * Two things are dropped on purpose, both for the same reason — the bundle does not exist yet, so
 * neither is a fact about the file the model wrote:
 *
 * - **an unresolved relative import** (`./state`, `./controls`), which is the sibling file the
 *   round has not written. See {@link isUnresolvedRelativeImport}.
 * - **the implicit-any errors that follow from it**, which is what the relaxed
 *   `noImplicitAny` covers.
 *
 * Costs 50–150ms and no tokens. That is the argument for it existing at all: one more model call
 * when it fires, against a whole run's rounds when it does not.
 */
export function typecheckTestsFile(
  tests: string,
  platforms: readonly PlatformId[] = []
): TypeProblem[] {
  const virtual = new Map<string, string>([
    [join(VIRTUAL_DIR, BUNDLE_TEST), tests],
    // The same default-export assertion the bundle check makes, over `GoofTestCase<any>` so the
    // state type cannot narrow it: what is being established is that the file is *a list of
    // cases*, not that its cases are right.
    [join(VIRTUAL_DIR, TESTS_CONTRACT_FILE), testsContractSource(platforms)],
  ]);

  return diagnose(virtual, { ...OPTIONS, noImplicitAny: false }, (diagnostic) =>
    !isUnresolvedRelativeImport(diagnostic)
  ).map((problem) =>
    // A diagnostic against the synthesized contract is a statement about the test file — that is
    // what the contract is for — so it is reported against the file the model actually wrote,
    // at no line, since the line would point into scaffolding it has never seen.
    problem.file === TESTS_CONTRACT_FILE
      ? { file: BUNDLE_TEST, line: 0, message: problem.message }
      : problem
  );
}

/** The synthesized module a standalone test file is checked against. */
const TESTS_CONTRACT_FILE = "__tests-contract.ts";

/**
 * TS2307 naming a `./…` or `../…` specifier.
 *
 * The one diagnostic dropped on purpose, and the reason is narrow: at the moment this runs the
 * bundle does not exist, so a test file importing `./state` or `./controls` cannot resolve, and
 * that is the pipeline's shape rather than a defect. `import type { State } from "./state"` is
 * close to universal in real test files — the SDK's own example does it, and so do all four
 * bundles in `goofs/` — so keeping this would make the gate fire on essentially every healthy
 * generation.
 *
 * An unresolved *non-relative* module is kept: a missing package is a real error.
 */
function isUnresolvedRelativeImport(diagnostic: ts.Diagnostic): boolean {
  if (diagnostic.code !== 2307) return false;
  return /'\.\.?[/\\]/.test(ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
}

/**
 * Just the half of the contract that a lone test file can be held to: that its default export is
 * `GoofTestCase[]`, in either platform arity, since a Twitch goof may write the arity that buys
 * it `goof.twitch` steps.
 */
function testsContractSource(platforms: readonly PlatformId[]): string {
  const casesType = platforms.includes("twitch")
    ? `GoofTestCase<any>[] | GoofTestCase<any, "twitch">[]`
    : `GoofTestCase<any>[]`;
  return `
import type { GoofTestCase } from "@goofs/goof-sdk";
import cases from "./${BUNDLE_TEST.replace(/\.ts$/, "")}";

/* What the test runner loads out of this file, and the shape it loads it as. */
const _tests: ${casesType} = cases;
void _tests;
`.trimStart();
}

/** `tsc` over a set of files that exist only in memory, and nothing else. */
function diagnose(
  virtual: Map<string, string>,
  options: ts.CompilerOptions,
  keep: (diagnostic: ts.Diagnostic) => boolean = () => true
): TypeProblem[] {
  const host = ts.createCompilerHost(options, true);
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
    options,
    host,
  });

  return ts
    .getPreEmitDiagnostics(program)
    .filter(keep)
    .map((diagnostic) => toProblem(diagnostic));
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
