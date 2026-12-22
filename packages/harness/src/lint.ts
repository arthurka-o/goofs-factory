import ts from "typescript";

import { parseSource, positionOf } from "./ast";
import { diagnostic, type Diagnostic } from "./diagnostics";
import { loadGoof } from "./manifest";
import { fileExists, normalizeText, readText } from "./paths";
import { panelComponents, PANEL_ALIASES, PANEL_CAPITALIZED_ALIASES } from "./compilePanel";

export type LintFileKind = "logic" | "view" | "panel" | "data";

export interface LintOptions {
  files?: string[];
}

export interface LintResult {
  ok: boolean;
  diagnostics: Diagnostic[];
}

const NODE_BUILTINS = new Set([
  "node:fs",
  "node:path",
  "node:os",
  "node:http",
  "node:https",
  "node:net",
  "node:tls",
  "node:crypto",
  "node:child_process",
  "node:worker_threads",
  "node:vm",
  "node:zlib",
  "node:stream",
  "node:url",
  "node:util",
  "node:events",
  "node:buffer",
  "fs",
  "path",
  "os",
  "http",
  "https",
  "net",
  "tls",
  "crypto",
  "child_process",
  "worker_threads",
  "vm",
  "zlib",
  "stream",
]);

const NETWORK_GLOBALS = new Set([
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "navigator",
]);

const TIMER_GLOBALS = new Set(["setTimeout", "setInterval", "setImmediate", "requestAnimationFrame"]);

const PROCESS_GLOBALS = new Set([
  "process",
  "global",
  "globalThis",
  "Buffer",
  "__dirname",
  "__filename",
  "Deno",
  "Bun",
]);

const ALLOWED_IMPORTS: Record<LintFileKind, (specifier: string) => boolean> = {
  logic: (specifier) => specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/") || specifier.startsWith("."),
  view: (specifier) =>
    specifier === "@goofs/overlay-primitives" ||
    specifier.startsWith("@goofs/overlay-primitives/") ||
    specifier === "@goofs/goof-sdk" ||
    specifier.startsWith("@goofs/goof-sdk/") ||
    specifier === "react" ||
    specifier === "react/jsx-runtime" ||
    specifier.startsWith("."),
  panel: (specifier) =>
    specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/") || specifier.startsWith("."),
  data: (specifier) =>
    specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/") || specifier.startsWith("."),
};

function isIdentifierReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  if (ts.isJsxAttribute(parent) || ts.isJsxNamespacedName(parent)) return false;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return false;
  if (ts.isBindingElement(parent) && parent.name === node) return false;
  if (ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isParameter(parent)) return false;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isFunctionDeclaration(parent) && parent.name === node) return false;
  return true;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function lintSource(sf: ts.SourceFile, filePath: string, kind: LintFileKind): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const push = (
    code: string,
    message: string,
    node: ts.Node,
    expected?: string,
    severity: "error" | "warning" = "error",
  ): void => {
    const position = positionOf(node);
    diagnostics.push(
      diagnostic(code, message, {
        severity,
        ...(filePath ? { path: filePath } : {}),
        line: position.line,
        column: position.column,
        ...(expected ? { expected } : {}),
      }),
    );
  };

  const components = kind === "panel" ? panelComponents(sf) : undefined;
  const allowDomGlobals = sf.fileName.endsWith("bootstrap.tsx");

  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!ts.isStringLiteral(specifier)) continue;
    const value = specifier.text;
    if (NODE_BUILTINS.has(value) || value.startsWith("node:")) {
      push("import_node_builtin", "node builtins are not allowed in goof sources: " + value, specifier, "browser-safe imports");
      continue;
    }
    if (!ALLOWED_IMPORTS[kind](value)) {
      push("import_not_allowed", "import is not allowed here: " + value, specifier, "allowed: @goofs/goof-sdk, @goofs/overlay-primitives, relative files");
    }
  }

  walk(sf, (node) => {
    if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        push("dynamic_import", "dynamic import() is not allowed", node, "static imports only");
      } else if (ts.isIdentifier(node.expression)) {
        const callee = node.expression.text;
        if (callee === "eval") {
          push("eval_used", "eval() is not allowed", node, "no dynamic code execution");
        } else if (callee === "require") {
          push("require_used", "require() is not allowed", node, "static imports only");
        } else if (callee === "Function") {
          push("new_function", "Function() is not allowed", node, "no dynamic code execution");
        } else if (callee === "RegExp") {
          push("regexp_used", "RegExp is not allowed in generated logic", node, "no regular expressions");
        } else if (NETWORK_GLOBALS.has(callee)) {
          push("network_used", callee + "() is not allowed", node, "host bindings only");
        } else if (TIMER_GLOBALS.has(callee)) {
          push("timer_used", callee + "() is not allowed; host time comes from the runner", node, "no timers");
        }
      }
    }

    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const callee = node.expression.text;
      if (callee === "Function") {
        push("new_function", "new Function() is not allowed", node, "no dynamic code execution");
      } else if (callee === "RegExp") {
        push("regexp_used", "new RegExp() is not allowed in generated logic", node, "no regular expressions");
      } else if (callee === "WebSocket") {
        push("network_used", "new WebSocket() is not allowed", node, "host bindings only");
      } else if (callee === "XMLHttpRequest" || callee === "EventSource") {
        push("network_used", "new " + callee + "() is not allowed", node, "host bindings only");
      }
    }

    if (ts.isRegularExpressionLiteral(node)) {
      push("regexp_literal", "regular expression literals are not allowed in generated logic", node, "no regular expressions");
    }

    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) {
      push("import_meta", "import.meta is not allowed", node, "no environment access");
    }

    if (ts.isIdentifier(node) && isIdentifierReference(node)) {
      const name = node.text;
      if (PROCESS_GLOBALS.has(name)) {
        push("global_access", "access to '" + name + "' is not allowed", node, "host bindings only");
      } else if (kind === "view" && !allowDomGlobals && (name === "document" || name === "window")) {
        push("dom_access", "direct '" + name + "' access is not allowed in views", node, "props and host messages only");
      } else if (kind === "view" && (name === "localStorage" || name === "sessionStorage")) {
        push("storage_access", "browser storage is not available to views", node, "props and host messages only");
      }
    }

    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === "Math" && node.name.text === "random") {
        push("random_used", "Math.random() is not allowed; the host seeds randomness", node, "ctx.random");
      }
      if (node.expression.text === "window" && node.name.text === "open") {
        push("window_open", "window.open() is not allowed", node, "no navigation");
      }
    }

    if (ts.isJsxAttribute(node)) {
      if (node.name.getText() === "dangerouslySetInnerHTML") {
        push("dangerous_html", "dangerouslySetInnerHTML is not allowed", node, "text props only");
      }
    }

    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      if (kind === "panel") {
        const name = ts.isIdentifier(tag) ? tag.text : tag.getText();
        const dotted = name.startsWith("ui.") ? name : undefined;
        const alias = dotted ? PANEL_ALIASES[dotted.slice(3)] : PANEL_CAPITALIZED_ALIASES[name];
        if (!alias && !components?.has(name)) {
          push("panel_component_not_allowed", "use ui.* or a local function returning static JSX: " + name, tag, "ui.screen, ui.row, ui.column, ...");
        }
      }
    }
  });

  return diagnostics;
}

export function lintGoof(dir: string, options: LintOptions = {}): LintResult {
  const loaded = loadGoof(dir);
  const diagnostics: Diagnostic[] = [...loaded.diagnostics];
  const goof = loaded.goof;
  if (!goof) return { ok: false, diagnostics };

  const targets: { file: string; kind: LintFileKind }[] = [
    { file: goof.files.logic, kind: "logic" },
    { file: goof.files.state, kind: "data" },
    { file: goof.files.controls, kind: "data" },
    { file: goof.files.view, kind: "view" },
  ];
  if (goof.files.panel) targets.push({ file: goof.files.panel, kind: "panel" });
  if (goof.files.test) targets.push({ file: goof.files.test, kind: "data" });

  const explicit = options.files?.map((file) => file);
  for (const target of targets) {
    if (explicit && !explicit.includes(target.file)) continue;
    if (!fileExists(target.file)) continue;
    const text = normalizeText(readText(target.file));
    const kind = target.file.endsWith(".tsx") ? "tsx" : "ts";
    const sf = parseSource(target.file, text, kind);
    diagnostics.push(...lintSource(sf, target.file, target.kind));
  }

  const errors = diagnostics.filter((d) => d.severity === "error");
  return { ok: errors.length === 0, diagnostics };
}
