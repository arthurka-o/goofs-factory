import { resolve } from "node:path";
import ts from "typescript";

import { diagnostic, type Diagnostic } from "./diagnostics";
import { loadGoof } from "./manifest";
import { fileExists } from "./paths";
import { environmentOverrides, resolveWorkspace, typescriptPaths, type PathOverrides } from "./resolve";

export interface TypecheckOptions {
  files?: string[];
  paths?: PathOverrides;
}

export interface TypecheckResult {
  ok: boolean;
  files: number;
  diagnostics: Diagnostic[];
}

function compilerPaths(goofDir: string, overrides: PathOverrides): Record<string, string[]> {
  const workspace = resolveWorkspace(goofDir, { ...environmentOverrides(), ...overrides });
  return typescriptPaths(workspace);
}

export function typecheckGoof(dir: string, options: TypecheckOptions = {}): TypecheckResult {
  const loaded = loadGoof(dir);
  const diagnostics: Diagnostic[] = [...loaded.diagnostics];
  const goof = loaded.goof;
  if (!goof) return { ok: false, files: 0, diagnostics };

  const explicit = options.files?.map((file) => resolve(dir, file));
  const rootNames = (explicit ?? [
    goof.files.logic,
    goof.files.state,
    goof.files.controls,
    goof.files.view,
    goof.files.panel,
    goof.files.test,
  ]).filter((file): file is string => typeof file === "string" && file.length > 0 && fileExists(file));

  if (rootNames.length === 0) {
    diagnostics.push(
      diagnostic("typecheck_no_files", "no goof source files were found to typecheck", {
        path: dir,
        expected: "logic.ts, state.ts, controls.ts, view.tsx",
      }),
    );
    return { ok: false, files: 0, diagnostics };
  }

  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    jsx: ts.JsxEmit.ReactJSX,
    jsxImportSource: "react",
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    resolveJsonModule: true,
    forceConsistentCasingInFileNames: true,
    types: [],
    baseUrl: dir,
    paths: compilerPaths(dir, options.paths ?? {}),
  };

  const program = ts.createProgram({ rootNames, options: compilerOptions });
  const programDiagnostics = ts.getPreEmitDiagnostics(program);

  for (const item of programDiagnostics) {
    const message = ts.flattenDiagnosticMessageText(item.messageText, " ");
    const severity = item.category === ts.DiagnosticCategory.Error ? "error" : "warning";
    const filePath = item.file ? item.file.fileName : undefined;
    let line: number | undefined;
    let column: number | undefined;
    if (item.file && item.start !== undefined) {
      const position = item.file.getLineAndCharacterOfPosition(item.start);
      line = position.line + 1;
      column = position.character + 1;
    }
    diagnostics.push(
      diagnostic("ts" + String(item.code), message, {
        severity,
        ...(filePath ? { path: filePath } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
      }),
    );
  }

  const errors = diagnostics.filter((d) => d.severity === "error");
  return { ok: errors.length === 0, files: rootNames.length, diagnostics };
}
