import ts from "typescript";

import { collectModuleConsts, getDefaultExport, parseSource } from "./ast";
import { canonicalJson, type JsonValue } from "./canonical";
import { diagnostic, hasErrors, type Diagnostic } from "./diagnostics";
import { fingerprint } from "./hash";
import { loadGoof, type GoofFiles, type LoadedGoof } from "./manifest";
import { fileExists, normalizeText, readText } from "./paths";
import { compilePanelFile } from "./compilePanel";
import { extractControls, type ControlsContract } from "./controls";
import { extractStateContract, type StateContract } from "./state";

export interface GoofFingerprints {
  state: string;
  controls: string;
  logic: string;
  view: string;
  panel?: string;
  test?: string;
  goof: string;
}

export interface ValidateGoofResult {
  ok: boolean;
  dir: string;
  manifest: LoadedGoof["manifest"] | null;
  fingerprints: GoofFingerprints | null;
  stateContract: StateContract | null;
  controlsContract: ControlsContract | null;
  panel: { tree: unknown; capabilities: unknown } | null;
  diagnostics: Diagnostic[];
}

function sourceOf(file: string): { text: string; sf: ts.SourceFile } {
  const raw = normalizeText(readText(file));
  const kind = file.endsWith(".tsx") ? "tsx" : "ts";
  return { text: raw, sf: parseSource(file, raw, kind) };
}

function validateLogic(sf: ts.SourceFile, filePath: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const exported = getDefaultExport(sf);
  if (!exported) {
    diagnostics.push(
      diagnostic("logic_export_missing", "logic.ts must have a default export", {
        path: filePath,
        expected: "export default defineGoof({ name, initialState, run })",
      }),
    );
    return diagnostics;
  }
  if (exported.fn) {
    diagnostics.push(
      diagnostic("logic_export_shape", "logic.ts default export must be defineGoof({...})", {
        path: filePath,
        expected: "export default defineGoof({ name, initialState, run })",
      }),
    );
    return diagnostics;
  }
  const expression = exported.expression;
  if (!expression) return diagnostics;

  let call: ts.CallExpression | undefined;
  if (ts.isCallExpression(expression)) call = expression;
  else if (ts.isParenthesizedExpression(expression) && ts.isCallExpression(expression.expression)) call = expression.expression;

  if (!call) {
    diagnostics.push(
      diagnostic("logic_export_shape", "logic.ts default export must call defineGoof", {
        path: filePath,
        expected: "export default defineGoof({ name, initialState, run })",
      }),
    );
    return diagnostics;
  }

  const callee = call.expression;
  const calleeName = ts.isIdentifier(callee) ? callee.text : undefined;
  if (calleeName !== "defineGoof") {
    diagnostics.push(
      diagnostic("logic_factory", "logic.ts default export must call defineGoof", {
        path: filePath,
        expected: "defineGoof",
      }),
    );
  }

  const argument = call.arguments[0];
  if (!argument || !ts.isObjectLiteralExpression(argument)) {
    diagnostics.push(
      diagnostic("logic_argument", "defineGoof needs one object literal argument", {
        path: filePath,
        expected: "{ name, initialState, run }",
      }),
    );
    return diagnostics;
  }

  const properties = new Map<string, ts.Node>();
  for (const property of argument.properties) {
    if (ts.isPropertyAssignment(property)) {
      const name = property.name;
      const key = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
      if (!key) continue;
      properties.set(key, property.initializer);
      continue;
    }
    if (ts.isMethodDeclaration(property) && ts.isIdentifier(property.name)) {
      properties.set(property.name.text, property);
    }
  }

  const nameExpression = properties.get("name");
  if (!nameExpression) {
    diagnostics.push(
      diagnostic("logic_name_missing", "defineGoof requires a name", { path: filePath, expected: "name" }),
    );
  } else if (!ts.isStringLiteral(nameExpression)) {
    diagnostics.push(diagnostic("logic_name_literal", "defineGoof name must be a string literal", { path: filePath }));
  }

  const initialState = properties.get("initialState");
  if (!initialState) {
    diagnostics.push(
      diagnostic("logic_initial_state_missing", "defineGoof requires initialState", {
        path: filePath,
        expected: "initialState",
      }),
    );
  } else if (!ts.isObjectLiteralExpression(initialState)) {
    diagnostics.push(
      diagnostic("logic_initial_state_shape", "defineGoof initialState must be an object literal", {
        path: filePath,
        expected: "{ ... }",
      }),
    );
  }

  const run = properties.get("run");
  if (!run) {
    diagnostics.push(
      diagnostic("logic_run_missing", "defineGoof requires a run function", { path: filePath, expected: "run" }),
    );
  } else if (!ts.isArrowFunction(run) && !ts.isFunctionExpression(run) && !ts.isMethodDeclaration(run)) {
    diagnostics.push(
      diagnostic("logic_run_shape", "defineGoof run must be a function expression", {
        path: filePath,
        expected: "async run(ctx) { ... }",
      }),
    );
  }

  let importsDefineGoof = false;
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== "@goofs/goof-sdk") continue;
    const clause = statement.importClause;
    if (!clause) continue;
    if (clause.name?.text === "defineGoof") importsDefineGoof = true;
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (element.name.text === "defineGoof") importsDefineGoof = true;
      }
    }
  }
  if (!importsDefineGoof) {
    diagnostics.push(
      diagnostic("logic_import_missing", "logic.ts must import defineGoof from @goofs/goof-sdk", {
        path: filePath,
        expected: "import { defineGoof } from '@goofs/goof-sdk'",
      }),
    );
  }

  return diagnostics;
}

function validateView(sf: ts.SourceFile, filePath: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const exported = getDefaultExport(sf);
  if (!exported) {
    diagnostics.push(
      diagnostic("view_export_missing", "view.tsx must have a default export", {
        path: filePath,
        expected: "export default function View(props) { ... }",
      }),
    );
    return diagnostics;
  }
  if (exported.fn) return diagnostics;
  const expression = exported.expression;
  if (!expression) {
    diagnostics.push(diagnostic("view_export_shape", "view.tsx default export must be a component", { path: filePath }));
    return diagnostics;
  }
  if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return diagnostics;
  if (ts.isIdentifier(expression)) {
    const consts = collectModuleConsts(sf);
    const resolved = consts.get(expression.text);
    if (resolved && (ts.isArrowFunction(resolved) || ts.isFunctionExpression(resolved))) return diagnostics;
  }
  diagnostics.push(
    diagnostic("view_export_shape", "view.tsx default export must be a React component", {
      path: filePath,
      expected: "export default function View(props) { ... }",
    }),
  );
  return diagnostics;
}

function fileFingerprint(file: string | undefined): string | undefined {
  if (!file || !fileExists(file)) return undefined;
  return fingerprint(normalizeText(readText(file)));
}

export function validateGoof(dir: string): ValidateGoofResult {
  const diagnostics: Diagnostic[] = [];
  const loaded = loadGoof(dir);
  diagnostics.push(...loaded.diagnostics);
  const goof = loaded.goof;
  if (!goof) {
    return {
      ok: false,
      dir,
      manifest: null,
      fingerprints: null,
      stateContract: null,
      controlsContract: null,
      panel: null,
      diagnostics,
    };
  }

  const files: GoofFiles = goof.files;
  let stateContract: StateContract | null = null;
  let controlsContract: ControlsContract | null = null;

  if (fileExists(files.state)) {
    const { sf } = sourceOf(files.state);
    const extracted = extractStateContract(sf, files.state);
    diagnostics.push(...extracted.diagnostics);
    stateContract = extracted.contract ?? null;
  }

  if (fileExists(files.controls)) {
    const { sf } = sourceOf(files.controls);
    const extracted = extractControls(sf, files.controls);
    diagnostics.push(...extracted.diagnostics);
    controlsContract = extracted.contract ?? null;
  }

  if (fileExists(files.logic)) {
    const { sf } = sourceOf(files.logic);
    diagnostics.push(...validateLogic(sf, files.logic));
  }

  if (fileExists(files.view)) {
    const { sf } = sourceOf(files.view);
    diagnostics.push(...validateView(sf, files.view));
  }

  let panel: ValidateGoofResult["panel"] = null;
  if (files.panel && fileExists(files.panel)) {
    const compiled = compilePanelFile(files.panel, dir);
    diagnostics.push(...compiled.diagnostics);
    if (compiled.tree) {
      panel = { tree: compiled.tree, capabilities: compiled.capabilities };
    }
  }

  const fingerprints: GoofFingerprints = {
    state: stateContract?.fingerprint ?? "",
    controls: controlsContract?.fingerprint ?? "",
    logic: fileFingerprint(files.logic) ?? "",
    view: fileFingerprint(files.view) ?? "",
    goof: "",
  };
  const panelFingerprint = fileFingerprint(files.panel);
  if (panelFingerprint) fingerprints.panel = panelFingerprint;
  const testFingerprint = fileFingerprint(files.test);
  if (testFingerprint) fingerprints.test = testFingerprint;

  fingerprints.goof = fingerprint(
    canonicalJson({
      id: goof.manifest.id,
      version: goof.manifest.version ?? "0.0.0",
      state: fingerprints.state,
      controls: fingerprints.controls,
      logic: fingerprints.logic,
      view: fingerprints.view,
      panel: fingerprints.panel ?? "",
      test: fingerprints.test ?? "",
    } as unknown as JsonValue),
  );

  return {
    ok: !hasErrors(diagnostics),
    dir,
    manifest: goof.manifest,
    fingerprints,
    stateContract,
    controlsContract,
    panel,
    diagnostics,
  };
}
