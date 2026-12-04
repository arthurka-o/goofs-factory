/**
 * `tsc --noEmit` over a generated bundle, without the bundle ever touching a disk. The SDK's
 * type-level machinery only pays for itself if something runs the compiler before a bundle is
 * stored; in memory because a repair loop typechecks the same bundle several times.
 */
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { BUNDLE_TEST, BUNDLE_VIEW, type PlatformId } from "@goofs/goof-sdk";
import type { BundleFiles, Problem } from "./ports";

/**
 * Where the virtual bundle is resolved *from*. It does not exist and is never created — TS only
 * needs a starting point to walk upward from looking for `node_modules`, and this package's own is
 * where the SDK, the overlay primitives and `@types/react` are.
 */
const VIRTUAL_DIR = join(dirname(fileURLToPath(import.meta.url)), "__bundle__");

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  // DOM rather than `@types/node`: `logic.ts` runs under Node and `view.tsx` in a browser, so the
  // only globals a bundle may assume are the ones both have. `process` and `require` do not exist.
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts"],
  types: [],
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  strict: true,
  skipLibCheck: true,
  esModuleInterop: true,
  // Transpiled per-file by esbuild, so anything needing whole-program knowledge to emit correctly
  // has to be an error here rather than a surprise there.
  isolatedModules: true,
  noEmit: true,
};

/**
 * A Twitch goof may write `start` and its tests against either arity — the plain one, or the one that
 * buys it `goof.twitch` — and without both, a goof that took the typed signature failed every repair
 * round here. No platform picked means the neutral shape only.
 */
function eitherArity(platforms: readonly PlatformId[], plain: string, twitch: string): string {
  return platforms.includes("twitch") ? `${plain} | ${twitch}` : plain;
}

/**
 * The module the platform synthesizes around a bundle, typechecked *with* it — the loader builds an
 * entry exactly like this at compile time. Every claim it makes is one the compiler can check first,
 * so cross-file coherence (a missing export, `logic.ts` against another `State`, a view reading a field
 * the state does not have) is an ordinary type error rather than a pass of its own.
 */
function contractSource(hasView: boolean, hasTests: boolean, platforms: readonly PlatformId[]): string {
  const start = eitherArity(platforms, `GoofStart<typeof initialState>`, `GoofStart<typeof initialState, "twitch">`);
  const cases = eitherArity(platforms, `GoofTestCase<typeof initialState>[]`, `GoofTestCase<typeof initialState, "twitch">[]`);
  const view = hasView
    ? `import type { ComponentType } from "react";\nimport View from "./view";\n\nconst _view: ComponentType<GoofViewProps<typeof initialState>> = View;\n`
    : "";
  const tests = hasTests ? `import cases from "./logic.test";\n\nconst _tests: ${cases} = cases;\n` : "";

  return `import type { ControlDescriptor, GoofCapabilityManifest, GoofStart, GoofTestCase, GoofViewProps } from "@goofs/goof-sdk";
import start from "./logic";
import { initialState } from "./state";
import { controls } from "./controls";
import { capabilities } from "./capabilities";

const _start: ${start} = start;
const _controls: ControlDescriptor[] = controls;
const _capabilities: GoofCapabilityManifest = capabilities;
${view}${tests}`;
}

const CONTRACT_FILE = "__platform-contract.ts";

/** Typecheck a bundle as the platform will assemble it. Problems rather than a throw: this feeds a repair loop. */
export function typecheckBundle(files: BundleFiles, platforms: readonly PlatformId[]): Problem[] {
  const virtual = new Map<string, string>();
  for (const [path, contents] of Object.entries(files)) {
    virtual.set(join(VIRTUAL_DIR, path), contents);
  }
  virtual.set(
    join(VIRTUAL_DIR, CONTRACT_FILE),
    contractSource(files[BUNDLE_VIEW] !== undefined, files[BUNDLE_TEST] !== undefined, platforms)
  );
  return diagnose(virtual, OPTIONS).map((problem) => attribute(problem, ""));
}

const TESTS_CONTRACT_FILE = "__tests-contract.ts";

/**
 * `tsc` over `logic.test.ts` alone, for the call that wrote it: nothing else exists yet, and nothing
 * after it may touch the file. What it can check is the SDK surface, which is most of what goes wrong
 * — a method invented on the handle, a name the SDK does not export, a default export that is not a
 * list of cases. What it cannot check is the state, and it must not pretend to: `./state` does not
 * exist yet, so an unresolved relative import and the implicit-any errors that follow are dropped.
 */
export function typecheckTestsFile(tests: string, platforms: readonly PlatformId[]): Problem[] {
  const virtual = new Map<string, string>([
    [join(VIRTUAL_DIR, BUNDLE_TEST), tests],
    // `GoofTestCase<any>` so the state type cannot narrow it: what is established is that the file
    // is a list of cases, not that its cases are right.
    [join(VIRTUAL_DIR, TESTS_CONTRACT_FILE), testsContractSource(platforms)],
  ]);

  return diagnose(virtual, { ...OPTIONS, noImplicitAny: false }, (diagnostic) =>
    !isUnresolvedRelativeImport(diagnostic)
  ).map((problem) => attribute(problem, BUNDLE_TEST));
}

/**
 * A diagnostic against synthesized scaffolding is a statement about what the platform loads out of
 * the bundle, not about a file the model can open, and its line points into a module no prompt shows.
 */
function attribute(problem: Problem, file: string): Problem {
  return problem.file === CONTRACT_FILE || problem.file === TESTS_CONTRACT_FILE
    ? { file, line: 0, message: problem.message }
    : problem;
}

function testsContractSource(platforms: readonly PlatformId[]): string {
  const cases = eitherArity(platforms, `GoofTestCase<any>[]`, `GoofTestCase<any, "twitch">[]`);
  return `import type { GoofTestCase } from "@goofs/goof-sdk";
import cases from "./${BUNDLE_TEST.replace(/\.ts$/, "")}";

const _tests: ${cases} = cases;
`;
}

/** TS2307 naming a `./…` or `../…` specifier: the sibling file the round has not written. An unresolved non-relative module is kept — a missing package is a real error. */
function isUnresolvedRelativeImport(diagnostic: ts.Diagnostic): boolean {
  return (
    diagnostic.code === 2307 &&
    /'\.\.?[/\\]/.test(ts.flattenDiagnosticMessageText(diagnostic.messageText, " "))
  );
}

/** `tsc` over a set of files that exist only in memory, and nothing else. */
function diagnose(
  virtual: Map<string, string>,
  options: ts.CompilerOptions,
  keep: (diagnostic: ts.Diagnostic) => boolean = () => true
): Problem[] {
  const host = ts.createCompilerHost(options, true);
  const readRealFile = host.readFile.bind(host);
  const realFileExists = host.fileExists.bind(host);
  const realGetSourceFile = host.getSourceFile.bind(host);
  // `VIRTUAL_DIR` is not on disk, and TS skips relative imports inside a directory it believes does not exist.
  const realDirectoryExists = host.directoryExists?.bind(host);

  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const contents = virtual.get(fileName);
    return contents === undefined
      ? realGetSourceFile(fileName, languageVersion, onError, shouldCreate)
      : ts.createSourceFile(fileName, contents, languageVersion, true);
  };
  host.readFile = (fileName) => virtual.get(fileName) ?? readRealFile(fileName);
  host.fileExists = (fileName) => virtual.has(fileName) || realFileExists(fileName);
  host.directoryExists = (name) => name === VIRTUAL_DIR || (realDirectoryExists?.(name) ?? false);
  host.writeFile = () => {};

  const program = ts.createProgram({ rootNames: [...virtual.keys()], options, host });
  return ts.getPreEmitDiagnostics(program).filter(keep).map(toProblem);
}

/**
 * Absolute paths out of a message the model is asked to act on: a mismatch between two `State` types
 * renders as two `import("/abs/path/state")` forms, and the model did not choose where they were checked.
 */
function scrubPaths(message: string): string {
  return message
    .replace(/import\("([^"]+)"\)/g, (_match, path: string) => {
      if (path.startsWith(VIRTUAL_DIR)) return `import("./${path.slice(VIRTUAL_DIR.length + 1)}")`;
      const workspace = /\/packages\/([^/]+)\/src\/(.+)$/.exec(path);
      return workspace ? `import("@goofs/${workspace[1]}/${workspace[2]}")` : `import("${basename(path)}")`;
    })
    // Not every diagnostic wraps its path in `import(...)`: a `capabilities.ts` holding only a
    // comment is reported as "File '<absolute path>' is not a module".
    .replaceAll(`${VIRTUAL_DIR}/`, "./");
}

function toProblem(diagnostic: ts.Diagnostic): Problem {
  const message = scrubPaths(ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
  if (!diagnostic.file || diagnostic.start === undefined) return { file: "", line: 0, message };
  const { line } = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
  const name = diagnostic.file.fileName;
  const file = name.startsWith(VIRTUAL_DIR) ? name.slice(VIRTUAL_DIR.length + 1) : name;
  return { file, line: line + 1, message };
}
