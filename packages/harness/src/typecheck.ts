import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { BUNDLE_TEST, BUNDLE_VIEW, type PickedId } from "@goofs/goof-sdk";
import type { DriverInfo } from "@goofs/goof-sdk/driver";
import type { BundleFiles, Problem } from "./ports";

/** VIRTUAL_DIR does not exist and is never created; it only anchors TS's upward `node_modules` lookup. */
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

/** The core group that acts in public: posting in the streamer's chat. */
const CORE_PUBLIC_ACTING = ["chat.send"];

/** The message for a bundle whose context parameter is not typed: the checks cannot see what it calls. */
export const UNTYPED_CONTEXT =
  "The `goof` parameter must be typed as `GoofContext`, or the checks cannot see what this bundle calls.";

/**
 * A bundle may write `start` against any subset of the picked drivers, and every one of them must
 * typecheck. With nothing picked, only the plain signature is allowed.
 */
function genericForms(name: string, first: string, picked: readonly PickedId[]): string[] {
  const ids = [...new Set(picked)].sort();
  const forms: string[] = [];
  for (let mask = 0; mask < 1 << ids.length; mask++) {
    const subset = ids.filter((_, index) => (mask & (1 << index)) !== 0);
    const rest = subset.map((id) => `"${id}"`).join(" | ");
    forms.push(`${name}<${rest === "" ? first : `${first}, ${rest}`}>`);
  }
  return forms;
}

/**
 * The loader's contract, stated as types: `apps/runtime/src/goof/loader.ts` assembles the bundle at
 * runtime, and a bundle whose exports do not match the contract fails here.
 */
function contractSource(hasView: boolean, hasTests: boolean, picked: readonly PickedId[]): string {
  const start = genericForms("GoofStart", "typeof initialState", picked).join(" | ");
  const cases = genericForms("GoofTestCase", "typeof initialState", picked)
    .map((form) => `${form}[]`)
    .join(" | ");
  const view = hasView
    ? `import type { ComponentType } from "react";\nimport View from "./view";\n\nconst _view: ComponentType<GoofViewProps<typeof initialState>> = View;\n`
    : "";
  const tests = hasTests ? `import cases from "./logic.test";\n\nconst _tests: ${cases} = cases;\n` : "";

  return `import type { ControlDescriptor, GoofStart, GoofTestCase, GoofViewProps } from "@goofs/goof-sdk";
import start from "./logic";
import { initialState } from "./state";
import { controls } from "./controls";

const _start: ${start} = start;
const _controls: ControlDescriptor[] = controls;
${view}${tests}`;
}

const CONTRACT_FILE = "__platform-contract.ts";

/** Typecheck a bundle as the platform will assemble it. Problems rather than a throw: this feeds a repair loop. */
export function typecheckBundle(
  files: BundleFiles,
  picked: readonly PickedId[]
): { problems: Problem[]; program: ts.Program } {
  const virtual = new Map<string, string>();
  for (const [path, contents] of Object.entries(files)) {
    virtual.set(join(VIRTUAL_DIR, path), contents);
  }
  virtual.set(
    join(VIRTUAL_DIR, CONTRACT_FILE),
    contractSource(files[BUNDLE_VIEW] !== undefined, files[BUNDLE_TEST] !== undefined, picked)
  );
  const { problems, program } = diagnose(virtual, OPTIONS);
  return { problems: problems.map((problem) => attribute(problem, "")), program };
}

const TESTS_CONTRACT_FILE = "__tests-contract.ts";

/** `./state` does not exist yet, so unresolved relative imports and the implicit-any errors they cause are dropped. */
export function typecheckTestsFile(tests: string, picked: readonly PickedId[]): Problem[] {
  const virtual = new Map<string, string>([
    [join(VIRTUAL_DIR, BUNDLE_TEST), tests],
    // `GoofTestCase<any>` so the state type cannot narrow it: what is established is that the file
    // is a list of cases, not that its cases are right.
    [join(VIRTUAL_DIR, TESTS_CONTRACT_FILE), testsContractSource(picked)],
  ]);

  return diagnose(virtual, { ...OPTIONS, noImplicitAny: false }, (diagnostic) =>
    !isUnresolvedRelativeImport(diagnostic)
  ).problems.map((problem) => attribute(problem, BUNDLE_TEST));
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

function testsContractSource(picked: readonly PickedId[]): string {
  const cases = genericForms("GoofTestCase", "any", picked)
    .map((form) => `${form}[]`)
    .join(" | ");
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
): { problems: Problem[]; program: ts.Program } {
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
  return { problems: ts.getPreEmitDiagnostics(program).filter(keep).map(toProblem), program };
}

function scrubPaths(message: string): string {
  return message
    .replace(/import\("([^"]+)"\)/g, (_match, path: string) => {
      if (path.startsWith(VIRTUAL_DIR)) return `import("./${path.slice(VIRTUAL_DIR.length + 1)}")`;
      const workspace = /\/packages\/([^/]+)\/src\/(.+)$/.exec(path);
      return workspace ? `import("@goofs/${workspace[1]}/${workspace[2]}")` : `import("${basename(path)}")`;
    })
    // Not every diagnostic wraps its path in `import(...)`: a file holding only a comment
    // is reported as "File '<absolute path>' is not a module".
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

/** Where a bundle calls a function that acts in public. */
export interface PublicCall {
  file: string;
  line: number;
  message: string;
}

/**
 * Where the bundle calls a function that acts in public, or null when it calls none. A call through
 * an alias is the same call: the declaration the compiler resolved is the one that was targeted.
 */
export function publicCall(program: ts.Program, drivers: readonly DriverInfo[]): PublicCall | null {
  const checker = program.getTypeChecker();
  const contract = program.getSourceFile(join(VIRTUAL_DIR, CONTRACT_FILE));
  if (contract === undefined) return null;

  const declaration = findVariable(contract, "_start");
  if (declaration?.initializer === undefined) return null;

  const parameter = firstParameter(checker, declaration.initializer);
  if (parameter === undefined) return null;

  const context = checker.getTypeOfSymbolAtLocation(parameter, declaration.initializer);
  if ((context.flags & ts.TypeFlags.Any) !== 0) {
    return { ...positionOf(parameter.valueDeclaration), message: UNTYPED_CONTEXT };
  }

  const targets = publicTargets(checker, context, declaration.initializer, drivers);
  if (targets.size === 0) return null;

  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(VIRTUAL_DIR)) continue;
    const call = findCall(checker, file, targets);
    if (call === null) continue;
    return {
      file: file.fileName.slice(VIRTUAL_DIR.length + 1),
      line: call.line,
      message:
        `This calls \`goof.${call.path}\`, which acts in public, but no approved sentence says ` +
        "the goof does that. Do what the sentences say and drop the call.",
    };
  }
  return null;
}

function findVariable(file: ts.SourceFile, name: string): ts.VariableDeclaration | undefined {
  for (const statement of file.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) return declaration;
    }
  }
  return undefined;
}

function firstParameter(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  const signature = checker.getSignaturesOfType(checker.getTypeAtLocation(node), ts.SignatureKind.Call)[0];
  return signature?.parameters[0];
}

/** The declaration of every function that acts in public, by the node the compiler resolves a call to. */
function publicTargets(
  checker: ts.TypeChecker,
  context: ts.Type,
  location: ts.Node,
  drivers: readonly DriverInfo[]
): Map<ts.Node, string> {
  const paths = [
    ...CORE_PUBLIC_ACTING,
    ...drivers.flatMap((driver) => driver.publicActing.map((path) => `${driver.id}.${path}`)),
  ];
  const targets = new Map<ts.Node, string>();
  for (const path of paths) {
    const symbol = resolve(checker, context, location, path.split("."));
    if (symbol === undefined) continue;
    for (const declaration of symbol.declarations ?? []) targets.set(declaration, path);
  }
  return targets;
}

function resolve(
  checker: ts.TypeChecker,
  type: ts.Type,
  location: ts.Node,
  segments: string[]
): ts.Symbol | undefined {
  let current = type;
  for (let index = 0; index < segments.length; index++) {
    const property = checker.getPropertyOfType(current, segments[index]);
    if (property === undefined) return undefined;
    if (index === segments.length - 1) return property;
    current = checker.getTypeOfSymbolAtLocation(property, location);
  }
  return undefined;
}

function findCall(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
  targets: Map<ts.Node, string>
): { path: string; line: number } | null {
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);

  for (const call of calls) {
    const declaration = checker.getResolvedSignature(call)?.getDeclaration();
    if (declaration === undefined) continue;
    const path = targets.get(declaration);
    if (path === undefined) continue;
    return { path, line: file.getLineAndCharacterOfPosition(call.getStart(file)).line + 1 };
  }
  return null;
}

function positionOf(node: ts.Node | undefined): { file: string; line: number } {
  if (node === undefined) return { file: "", line: 0 };
  const file = node.getSourceFile();
  const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const name = file.fileName;
  return { file: name.startsWith(VIRTUAL_DIR) ? name.slice(VIRTUAL_DIR.length + 1) : name, line };
}
