#!/usr/bin/env node

// src/sidecar.ts
import { createInterface } from "node:readline";
import * as esbuild2 from "esbuild";

// src/bundleLogic.ts
import { basename, dirname as dirname2 } from "node:path";
import ts2 from "typescript";

// src/ast.ts
import ts from "typescript";
function parseSource(file, text, kind = "ts") {
  return ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.ES2022,
    true,
    kind === "tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
}
function collectModuleConsts(sf) {
  const consts = /* @__PURE__ */ new Map();
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
    if (!isConst) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      if (!declaration.initializer) continue;
      consts.set(declaration.name.text, declaration.initializer);
    }
  }
  return consts;
}
function hasModifier(node, kind) {
  if (!ts.canHaveModifiers(node)) return false;
  return (ts.getModifiers(node) ?? []).some((modifier) => modifier.kind === kind);
}
function getDefaultExport(sf) {
  for (const statement of sf.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      return { expression: statement.expression };
    }
    if (ts.isFunctionDeclaration(statement)) {
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) return { fn: statement };
    }
    if (ts.isClassDeclaration(statement)) {
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) return {};
    }
    if (ts.isVariableStatement(statement)) {
      if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
        const declaration = statement.declarationList.declarations.find((d) => ts.isIdentifier(d.name));
        if (declaration?.initializer) return { expression: declaration.initializer };
      }
    }
  }
  return void 0;
}
function getNamedExport(sf, name) {
  const locals = /* @__PURE__ */ new Map();
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        locals.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  for (const statement of sf.statements) {
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    if (exported && ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name && declaration.initializer) {
          return declaration.initializer;
        }
      }
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        if (element.name.text !== name) continue;
        const local = element.propertyName?.text ?? element.name.text;
        const localExpression = locals.get(local);
        if (localExpression) return localExpression;
      }
    }
  }
  return void 0;
}
function unwrapExpression(node) {
  let current = node;
  for (; ; ) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isAsExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isTypeAssertionExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isSatisfiesExpression(current)) {
      current = current.expression;
      continue;
    }
    if (ts.isNonNullExpression(current)) {
      current = current.expression;
      continue;
    }
    return current;
  }
}
var MAX_EVAL_DEPTH = 32;
function evaluateJson(node, context2) {
  if (context2.depth > MAX_EVAL_DEPTH) return void 0;
  const current = unwrapExpression(node);
  const child = { consts: context2.consts, depth: context2.depth + 1 };
  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) return current.text;
  if (ts.isNumericLiteral(current)) return Number(current.text);
  if (current.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (current.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (current.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isPrefixUnaryExpression(current)) {
    const operand = evaluateJson(current.operand, child);
    if (typeof operand !== "number") return void 0;
    if (current.operator === ts.SyntaxKind.MinusToken) return -operand;
    if (current.operator === ts.SyntaxKind.PlusToken) return operand;
    return void 0;
  }
  if (ts.isArrayLiteralExpression(current)) {
    const out = [];
    for (const element of current.elements) {
      if (ts.isSpreadElement(element)) return void 0;
      const value = evaluateJson(element, child);
      if (value === void 0) return void 0;
      out.push(value);
    }
    return out;
  }
  if (ts.isObjectLiteralExpression(current)) {
    const out = {};
    for (const property of current.properties) {
      if (ts.isPropertyAssignment(property)) {
        const key = propertyName(property.name);
        if (key === void 0) return void 0;
        const value = evaluateJson(property.initializer, child);
        if (value === void 0) return void 0;
        out[key] = value;
        continue;
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        const value = evaluateJson(property.name, child);
        if (value === void 0) return void 0;
        out[property.name.text] = value;
        continue;
      }
      return void 0;
    }
    return out;
  }
  if (ts.isIdentifier(current)) {
    if (current.text === "undefined") return void 0;
    const initializer = context2.consts.get(current.text);
    if (!initializer) return void 0;
    return evaluateJson(initializer, child);
  }
  if (ts.isPropertyAccessExpression(current) && ts.isIdentifier(current.expression)) {
    const base = evaluateJson(current.expression, child);
    if (base && typeof base === "object" && !Array.isArray(base)) {
      const value = base[current.name.text];
      return value === void 0 ? void 0 : value;
    }
    return void 0;
  }
  return void 0;
}
function propertyName(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const literal = ts.isStringLiteral(name.expression) ? name.expression.text : void 0;
    return literal;
  }
  return void 0;
}
function positionOf(node) {
  const source = node.getSourceFile();
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return { line: line + 1, column: character + 1 };
}

// src/bundle.ts
import * as esbuild from "esbuild";

// src/errors.ts
var SidecarError = class extends Error {
  tag;
  path;
  expected;
  retryable;
  constructor(tag, message, options = {}) {
    super(message);
    this.name = "SidecarError";
    this.tag = tag;
    this.path = options.path;
    this.expected = options.expected;
    this.retryable = options.retryable ?? false;
  }
  toRpc(logRef) {
    const out = { tag: this.tag, message: this.message, retryable: this.retryable };
    if (this.path !== void 0) out.path = this.path;
    if (this.expected !== void 0) out.expected = this.expected;
    if (logRef !== void 0) out.logRef = logRef;
    return out;
  }
};
function asRpcError(error, logRef) {
  if (error instanceof SidecarError) return error.toRpc(logRef);
  const message = error instanceof Error ? error.message : String(error);
  const out = { tag: "internal", message, retryable: false };
  if (logRef !== void 0) out.logRef = logRef;
  return out;
}

// src/bundle.ts
var MAX_ERROR_LENGTH = 4e3;
async function bundleWithEsbuild(options, signal) {
  let context2;
  try {
    context2 = await esbuild.context(options);
    const onAbort = () => {
      void context2?.cancel();
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const result = await context2.rebuild();
      if (signal.aborted) throw new SidecarError("cancelled", "bundling was cancelled");
      const file = result.outputFiles?.[0];
      if (!file) throw new SidecarError("bundle_failed", "esbuild produced no output file");
      return {
        code: file.text,
        bytes: file.contents.byteLength,
        warnings: result.warnings.map((warning) => warning.text),
        inputs: Object.keys(result.metafile?.inputs ?? {}).sort()
      };
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  } catch (error) {
    if (signal.aborted) throw new SidecarError("cancelled", "bundling was cancelled");
    if (error instanceof SidecarError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new SidecarError("bundle_failed", message.slice(0, MAX_ERROR_LENGTH), {
      path: options.absWorkingDir
    });
  } finally {
    if (context2) await context2.dispose();
  }
}

// src/hash.ts
import { createHash } from "node:crypto";
function sha256(data) {
  return createHash("sha256").update(data).digest("hex");
}
function fingerprint(data) {
  return "sha256:" + sha256(data);
}

// src/resolve.ts
import { existsSync, readdirSync, readFileSync as readFileSync2, statSync as statSync2 } from "node:fs";
import { dirname, join, resolve as resolve2 } from "node:path";

// src/paths.ts
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
var MAX_FILE_BYTES = 4 * 1024 * 1024;
function resolveDir(dir, root = process.cwd()) {
  if (typeof dir !== "string" || dir.trim().length === 0) {
    throw new SidecarError("bad_request", "dir must be a non-empty string");
  }
  return isAbsolute(dir) ? resolve(dir) : resolve(root, dir);
}
function isInside(base, target) {
  const rel = relative(base, target);
  if (rel === "") return true;
  return !rel.startsWith("..") && !isAbsolute(rel);
}
function fileExists(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
function readText(path) {
  const size = statSync(path).size;
  if (size > MAX_FILE_BYTES) {
    throw new SidecarError("io_error", "file exceeds the sidecar file budget", {
      path,
      expected: "<= " + MAX_FILE_BYTES + " bytes"
    });
  }
  return readFileSync(path, "utf8");
}
function normalizeText(text) {
  return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}

// src/resolve.ts
var RUNTIME_CONDITIONS = ["import", "browser", "default", "node", "require", "react-server"];
var TYPES_CONDITIONS = ["types", "import", "default", "node", "require"];
function readJson(path) {
  if (!fileExists(path)) return void 0;
  try {
    const parsed = JSON.parse(readFileSync2(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    return void 0;
  }
  return void 0;
}
function findWorkspaceRoot(start) {
  let current = resolve2(start);
  for (; ; ) {
    if (existsSync(join(current, "pnpm-workspace.yaml"))) return current;
    const parent = dirname(current);
    if (parent === current) return void 0;
    current = parent;
  }
}
function pickConditional(node, conditions) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || Array.isArray(node)) return void 0;
  const record = node;
  for (const condition of conditions) {
    if (!(condition in record)) continue;
    const picked = pickConditional(record[condition], conditions);
    if (picked) return picked;
  }
  return void 0;
}
function exportsFor(manifest) {
  if (!manifest) return void 0;
  const field = manifest["exports"];
  if (!field || typeof field !== "object" || Array.isArray(field)) return void 0;
  return field;
}
function exportTarget(manifest, subpath, conditions) {
  const field = manifest["exports"];
  if (typeof field === "string") return subpath === "" ? field : void 0;
  const map = exportsFor(manifest);
  if (!map) return void 0;
  const key = subpath === "" ? "." : "./" + subpath;
  if (key in map) return pickConditional(map[key], conditions);
  if (subpath.length > 0) {
    for (const pattern of Object.keys(map)) {
      const star = pattern.indexOf("*");
      if (star < 0) continue;
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (!key.startsWith(prefix) || !key.endsWith(suffix)) continue;
      if (key.length < prefix.length + suffix.length) continue;
      const matched = key.slice(prefix.length, key.length - suffix.length);
      const target = pickConditional(map[pattern], conditions);
      if (target) return target.split("*").join(matched);
    }
    return void 0;
  }
  if (!Object.keys(map).some((entry) => entry.startsWith("."))) {
    return pickConditional(field, conditions);
  }
  return void 0;
}
function resolveFileCandidate(dir, candidate) {
  const absolute = resolve2(dir, candidate);
  return fileExists(absolute) ? absolute : void 0;
}
function runtimeTarget(manifest, dir, subpath) {
  if (manifest) {
    const target = exportTarget(manifest, subpath, RUNTIME_CONDITIONS);
    if (target) {
      const resolved = resolve2(dir, target);
      if (fileExists(resolved)) return resolved;
    }
    if (subpath === "") {
      for (const field of ["module", "main"]) {
        const value = manifest[field];
        if (typeof value !== "string" || value.length === 0) continue;
        const resolved = resolve2(dir, value);
        if (fileExists(resolved)) return resolved;
      }
    }
  }
  if (subpath === "") {
    for (const candidate of ["src/index.ts", "src/index.tsx", "index.ts", "index.tsx", "index.js", "index.mjs"]) {
      const hit = resolveFileCandidate(dir, candidate);
      if (hit) return hit;
    }
    return void 0;
  }
  for (const candidate of [
    subpath,
    subpath + ".js",
    subpath + ".mjs",
    subpath + ".cjs",
    subpath + ".ts",
    subpath + ".tsx",
    subpath + "/index.js",
    subpath + "/index.ts",
    subpath + "/index.tsx"
  ]) {
    const hit = resolveFileCandidate(dir, candidate);
    if (hit) return hit;
  }
  return void 0;
}
function typesTarget(manifest, dir, subpath) {
  if (!manifest) return void 0;
  const target = exportTarget(manifest, subpath, TYPES_CONDITIONS);
  if (target) {
    const resolved = resolve2(dir, target);
    if (fileExists(resolved)) return resolved;
  }
  if (subpath !== "") return void 0;
  for (const field of ["types", "typings"]) {
    const value = manifest[field];
    if (typeof value !== "string" || value.length === 0) continue;
    const resolved = resolve2(dir, value);
    if (fileExists(resolved)) return resolved;
  }
  return void 0;
}
function resolutionFor(manifest, dir, subpath, name) {
  const entry = runtimeTarget(manifest, dir, subpath) ?? typesTarget(manifest, dir, subpath);
  if (!entry) return void 0;
  const types = typesTarget(manifest, dir, subpath) ?? (/\.(?:d\.)?[cm]?tsx?$/.test(entry) ? entry : void 0);
  const out = { dir, entry };
  if (types) out.types = types;
  if (name) out.name = name;
  if (manifest) out.manifest = manifest;
  return out;
}
function splitPackageName(name) {
  if (name.startsWith("@")) {
    const scopeEnd = name.indexOf("/");
    if (scopeEnd < 0) return { packageName: name };
    const rest = name.slice(scopeEnd + 1);
    const subpathStart = rest.indexOf("/");
    if (subpathStart < 0) return { packageName: name };
    return { packageName: name.slice(0, scopeEnd + 1 + subpathStart), subpath: rest.slice(subpathStart + 1) };
  }
  const slash = name.indexOf("/");
  if (slash < 0) return { packageName: name };
  return { packageName: name.slice(0, slash), subpath: name.slice(slash + 1) };
}
function packageResolution(pkgDir) {
  const manifest = readJson(join(pkgDir, "package.json"));
  if (!manifest) return void 0;
  const name = typeof manifest["name"] === "string" ? manifest["name"] : void 0;
  return resolutionFor(manifest, pkgDir, "", name);
}
function findPackageIn(baseDir, name) {
  const { packageName, subpath = "" } = splitPackageName(name);
  let current = resolve2(baseDir);
  for (; ; ) {
    const dir = join(current, "node_modules", packageName);
    const manifest = readJson(join(dir, "package.json"));
    if (manifest) {
      const resolution = resolutionFor(manifest, dir, subpath, packageName);
      if (resolution) return resolution;
    }
    const parent = dirname(current);
    if (parent === current) return void 0;
    current = parent;
  }
}
function manifestForDirectory(dir, expectedName) {
  let current = resolve2(dir);
  for (; ; ) {
    const manifest = readJson(join(current, "package.json"));
    if (manifest) {
      const name = typeof manifest["name"] === "string" ? manifest["name"] : void 0;
      if (!expectedName || !name || name === expectedName) return { manifest, dir: current };
      if (expectedName) return { dir: current };
    }
    const parent = dirname(current);
    if (parent === current) return { dir: resolve2(dir) };
    current = parent;
  }
}
function findWorkspacePackage(root, name) {
  if (!root) return void 0;
  const direct = join(root, "packages", name.split("/").pop() ?? name);
  const directManifest = readJson(join(direct, "package.json"));
  if (directManifest && directManifest["name"] === name) {
    const resolution = packageResolution(direct);
    if (resolution) return resolution;
  }
  let entries;
  try {
    entries = readdirSync(join(root, "packages")).sort();
  } catch {
    return void 0;
  }
  for (const entry of entries) {
    const dir = join(root, "packages", entry);
    const manifest = readJson(join(dir, "package.json"));
    if (!manifest || manifest["name"] !== name) continue;
    const resolution = packageResolution(dir);
    if (resolution) return resolution;
  }
  return void 0;
}
function overridePackage(path, expectedName, subpath = "") {
  const absolute = resolve2(path);
  if (!existsSync(absolute)) return void 0;
  let isDir = false;
  try {
    isDir = statSync2(absolute).isDirectory();
  } catch {
    return void 0;
  }
  if (isDir) {
    const manifest2 = readJson(join(absolute, "package.json"));
    const resolution = resolutionFor(manifest2, absolute, subpath, expectedName);
    if (resolution) return resolution;
    return packageResolution(absolute);
  }
  const parent = dirname(absolute);
  const found = manifestForDirectory(parent, expectedName);
  const manifest = found.manifest;
  const dir = manifest ? found.dir : parent;
  const types = manifest ? typesTarget(manifest, dir, subpath) : void 0;
  const out = { dir, entry: absolute, name: expectedName };
  if (types) out.types = types;
  if (manifest) out.manifest = manifest;
  return out;
}
function subpathResolution(base, subpath) {
  const resolution = resolutionFor(base.manifest, base.dir, subpath, base.name);
  if (resolution) return resolution;
  const entry = runtimeTarget(void 0, base.dir, subpath);
  if (!entry) return void 0;
  return { dir: base.dir, entry, name: base.name };
}
function resolvePackageSpecifier(workspace, specifier) {
  const { packageName, subpath = "" } = splitPackageName(specifier);
  if (packageName === "@goofs/goof-sdk") {
    return withSubpath(workspace.sdk, specifier, subpath);
  }
  if (packageName === "@goofs/overlay-primitives") {
    return withSubpath(workspace.primitives, specifier, subpath);
  }
  if (packageName === "react") {
    return withSubpath(workspace.react, specifier, subpath);
  }
  if (packageName === "react-dom") {
    if (specifier === "react-dom/client" && workspace.reactDomClient) return workspace.reactDomClient;
    return withSubpath(workspace.reactDom ?? rootFromSubpath(workspace.reactDomClient), specifier, subpath);
  }
  return void 0;
}
function rootFromSubpath(resolution) {
  if (!resolution || !resolution.manifest) return void 0;
  const root = resolutionFor(resolution.manifest, resolution.dir, "", resolution.name);
  return root;
}
function withSubpath(base, specifier, subpath) {
  if (!base) return void 0;
  if (!subpath) return base;
  return subpathResolution(base, subpath);
}
function resolveWorkspace(goofDir, overrides = {}) {
  const out = {};
  const root = overrides.root ? resolve2(overrides.root) : findWorkspaceRoot(goofDir) ?? findWorkspaceRoot(process.cwd());
  if (root) out.root = root;
  const find = (name) => {
    const fromGoof = findPackageIn(goofDir, name);
    if (fromGoof) return fromGoof;
    if (root) {
      const fromRoot = findPackageIn(root, name);
      if (fromRoot) return fromRoot;
    }
    return findWorkspacePackage(root, name);
  };
  out.sdk = (overrides.sdk ? overridePackage(overrides.sdk, "@goofs/goof-sdk") : void 0) ?? find("@goofs/goof-sdk");
  out.primitives = (overrides.primitives ? overridePackage(overrides.primitives, "@goofs/overlay-primitives") : void 0) ?? find("@goofs/overlay-primitives");
  out.react = (overrides.react ? overridePackage(overrides.react, "react") : void 0) ?? find("react");
  const reactDomOverride = overrides.reactDomClient ? overridePackage(overrides.reactDomClient, "react-dom", "client") : void 0;
  out.reactDom = find("react-dom") ?? rootFromSubpath(reactDomOverride);
  out.reactDomClient = reactDomOverride ?? (out.reactDom ? subpathResolution(out.reactDom, "client") : find("react-dom/client"));
  out.reactTypes = (overrides.reactTypes ? overridePackage(overrides.reactTypes, "@types/react") : void 0) ?? find("@types/react");
  out.reactDomTypes = find("@types/react-dom");
  if (out.reactTypes) {
    const jsxRuntime = typesTarget(out.reactTypes.manifest, out.reactTypes.dir, "jsx-runtime");
    if (jsxRuntime) {
      out.reactJsxRuntimeTypes = { dir: out.reactTypes.dir, entry: jsxRuntime, name: "@types/react" };
    }
  }
  return out;
}
function addSourcePackagePaths(paths, prefix, pkg) {
  const rootTypes = pkg.types ?? pkg.entry;
  paths[prefix] = [rootTypes];
  const map = exportsFor(pkg.manifest);
  if (map) {
    for (const key of Object.keys(map)) {
      if (!key.startsWith("./") || key === "./package.json") continue;
      const subpath = key.slice(2);
      if (!subpath || subpath.includes("*")) continue;
      const resolved = subpathResolution(pkg, subpath);
      if (!resolved) continue;
      paths[prefix + "/" + subpath] = [resolved.types ?? resolved.entry];
    }
  }
  const rootDir = dirname(rootTypes);
  if (/\.(?:d\.)?[cm]?tsx?$/.test(rootTypes)) {
    paths[prefix + "/*"] = [join(rootDir, "*"), join(pkg.dir, "*")];
  }
}
function addTypesPackagePaths(paths, prefix, pkg) {
  paths[prefix] = [pkg.types ?? pkg.entry];
  const map = exportsFor(pkg.manifest);
  if (map) {
    for (const key of Object.keys(map)) {
      if (!key.startsWith("./") || key === "./package.json") continue;
      const subpath = key.slice(2);
      if (!subpath || subpath.includes("*")) continue;
      const resolved = subpathResolution(pkg, subpath);
      if (!resolved) continue;
      paths[prefix + "/" + subpath] = [resolved.types ?? resolved.entry];
    }
  }
}
function typescriptPaths(workspace) {
  const paths = {};
  if (workspace.sdk) addSourcePackagePaths(paths, "@goofs/goof-sdk", workspace.sdk);
  if (workspace.primitives) addSourcePackagePaths(paths, "@goofs/overlay-primitives", workspace.primitives);
  if (workspace.reactTypes) addTypesPackagePaths(paths, "react", workspace.reactTypes);
  if (workspace.reactDomTypes) addTypesPackagePaths(paths, "react-dom", workspace.reactDomTypes);
  return paths;
}
function environmentOverrides() {
  const env = process.env;
  const out = {};
  if (env["GOOFS_WORKSPACE_ROOT"]) out.root = env["GOOFS_WORKSPACE_ROOT"];
  if (env["GOOFS_SDK_PATH"]) out.sdk = env["GOOFS_SDK_PATH"];
  if (env["GOOFS_PRIMITIVES_PATH"]) out.primitives = env["GOOFS_PRIMITIVES_PATH"];
  if (env["GOOFS_REACT_PATH"]) out.react = env["GOOFS_REACT_PATH"];
  if (env["GOOFS_REACT_DOM_PATH"]) out.reactDomClient = env["GOOFS_REACT_DOM_PATH"];
  return out;
}

// src/esbuildResolve.ts
var BARE_SPECIFIER = /^[^./#]/;
function workspaceResolverPlugin(workspace) {
  return {
    name: "goofs-workspace-resolver",
    setup(build) {
      build.onResolve({ filter: BARE_SPECIFIER }, (args) => {
        if (args.kind === "entry-point") return void 0;
        const resolved = resolvePackageSpecifier(workspace, args.path);
        if (!resolved) return void 0;
        return { path: resolved.entry };
      });
    }
  };
}

// src/manifest.ts
import { resolve as resolve3 } from "node:path";

// src/diagnostics.ts
function diagnostic(code, message, extra = {}) {
  const out = { code, severity: extra.severity ?? "error", message };
  if (extra.path !== void 0) out.path = extra.path;
  if (extra.line !== void 0) out.line = extra.line;
  if (extra.column !== void 0) out.column = extra.column;
  if (extra.expected !== void 0) out.expected = extra.expected;
  return out;
}
function hasErrors(diagnostics) {
  return diagnostics.some((d) => d.severity === "error");
}

// src/metadata.generated.ts
var STATE_KEYWORDS = ["type", "properties", "required", "additionalProperties", "items", "enum", "const", "default", "description", "title", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "nullable"];
var STATE_TYPES = ["object", "array", "string", "number", "integer", "boolean", "null"];
var MAX_SCHEMA_PROPERTIES = 128;
var MAX_SCHEMA_DEPTH = 12;
var MAX_ENUM_ITEMS = 64;
var MAX_STRING_LENGTH = 4096;
var CONTROL_KINDS = ["slider", "toggle", "select", "button", "text", "collection"];
var MAX_CONTROLS = 64;
var MAX_CONTROL_OPTIONS = 64;
var MAX_COLLECTION_ITEMS = 64;
var MAX_COLLECTION_TEXT = 128;
var MAX_CONTROL_ID_LENGTH = 64;
var CONTROL_ID_INITIAL = "abcdefghijklmnopqrstuvwxyz0123456789";
var CONTROL_ID_CONTINUATION = "abcdefghijklmnopqrstuvwxyz0123456789_";
function validControlId(id) {
  if (id.length === 0 || id.length > MAX_CONTROL_ID_LENGTH) return false;
  if (!CONTROL_ID_INITIAL.includes(id.charAt(0))) return false;
  for (let index = 1; index < id.length; index += 1) {
    if (!CONTROL_ID_CONTINUATION.includes(id.charAt(index))) return false;
  }
  return true;
}
var GOOF_API = 1;
var HOST_ACTIONS = [
  "chat.send",
  "twitch.chat.read",
  "twitch.chat.send",
  "twitch.stream.read",
  "twitch.events.read",
  "twitch.poll.manage",
  "twitch.prediction.manage",
  "twitch.points.manage",
  "tts.speak",
  "llm.complete",
  "obs.state.read",
  "obs.scene.switch",
  "obs.input.write",
  "obs.filter.write",
  "obs.stream.stop",
  "scene.draw",
  "audio.play",
  "state.read",
  "state.write",
  "controls.update"
];
var PANEL_NODE_PROPS = {
  "ui.screen": ["id", "title", "padding", "visible"],
  "ui.row": ["id", "gap", "align", "justify", "wrap", "visible"],
  "ui.column": ["id", "gap", "align", "justify", "visible"],
  "ui.stack": ["id", "gap", "align", "direction", "visible"],
  "ui.card": ["id", "title", "subtitle", "tone", "visible"],
  "ui.text": ["id", "value", "bind", "tone", "size", "visible"],
  "ui.stat": ["id", "label", "value", "bind", "unit", "tone", "visible"],
  "ui.button": ["id", "label", "action", "variant", "tone", "value", "disabled", "image", "visible"],
  "ui.toggle": ["id", "label", "bind", "value", "tone", "action", "visible"],
  "ui.slider": ["id", "label", "bind", "min", "max", "step", "action", "visible"],
  "ui.select": ["id", "label", "bind", "options", "action", "visible"],
  "ui.input": ["id", "label", "bind", "placeholder", "value", "action", "visible"],
  "ui.badge": ["id", "label", "value", "bind", "tone", "visible"],
  "ui.divider": ["id", "orientation", "visible"],
  "ui.spacer": ["id", "size", "visible"],
  "ui.scroll": ["id", "height", "visible"],
  "ui.tabs": ["id", "tabs", "bind", "visible"],
  "ui.list": ["id", "items", "label", "bind", "repeat", "maxItems", "empty", "visible"]
};
var PANEL_REQUIRED_PROPS = {
  "ui.screen": [],
  "ui.row": [],
  "ui.column": [],
  "ui.stack": [],
  "ui.card": [],
  "ui.text": [],
  "ui.stat": ["label"],
  "ui.button": ["label", "action"],
  "ui.toggle": [],
  "ui.slider": [],
  "ui.select": [],
  "ui.input": [],
  "ui.badge": [],
  "ui.divider": [],
  "ui.spacer": [],
  "ui.scroll": [],
  "ui.tabs": [],
  "ui.list": []
};
var PANEL_ALIASES = {
  "screen": "ui.screen",
  "row": "ui.row",
  "column": "ui.column",
  "stack": "ui.stack",
  "card": "ui.card",
  "text": "ui.text",
  "stat": "ui.stat",
  "button": "ui.button",
  "toggle": "ui.toggle",
  "slider": "ui.slider",
  "select": "ui.select",
  "input": "ui.input",
  "badge": "ui.badge",
  "divider": "ui.divider",
  "spacer": "ui.spacer",
  "scroll": "ui.scroll",
  "tabs": "ui.tabs",
  "list": "ui.list"
};
var PANEL_CAPITALIZED_ALIASES = {
  "Screen": "ui.screen",
  "Row": "ui.row",
  "Column": "ui.column",
  "Stack": "ui.stack",
  "Card": "ui.card",
  "Text": "ui.text",
  "Stat": "ui.stat",
  "Button": "ui.button",
  "Toggle": "ui.toggle",
  "Slider": "ui.slider",
  "Select": "ui.select",
  "Input": "ui.input",
  "Badge": "ui.badge",
  "Divider": "ui.divider",
  "Spacer": "ui.spacer",
  "Scroll": "ui.scroll",
  "Tabs": "ui.tabs",
  "List": "ui.list"
};
var componentCatalog = [
  { name: "Stage", category: "layout", props: ["width", "height", "fit", "background", "safeArea", "children"], description: "Root scaling box for the stream canvas." },
  { name: "Layer", category: "layout", props: ["z", "style", "className", "children"], description: "Absolute full-bleed stacking layer." },
  { name: "Anchor", category: "layout", props: ["to", "inset", "children"], description: "Positions children against one stage edge." },
  { name: "Box", category: "layout", props: ["padding", "margin", "background", "radius", "border", "shadow", "width", "height", "children"], description: "Generic box primitive." },
  { name: "Stack", category: "layout", props: ["direction", "gap", "align", "justify", "wrap", "children"], description: "Flex layout." },
  { name: "Row", category: "layout", props: ["gap", "align", "justify", "wrap", "children"], description: "Row-oriented stack." },
  { name: "Grid", category: "layout", props: ["columns", "rows", "gap", "align", "children"], description: "Grid layout." },
  { name: "Spacer", category: "layout", props: ["size", "grow"], description: "Flexible gap." },
  { name: "Divider", category: "layout", props: ["orientation", "inset", "color", "thickness"], description: "Hairline separator." },
  { name: "Text", category: "typography", props: ["as", "size", "weight", "color", "align", "maxLines", "uppercase", "shadow", "tabular", "children"], description: "Text run." },
  { name: "Icon", category: "typography", props: ["name", "size", "color", "strokeWidth"], description: "16x16 line glyph." },
  { name: "Card", category: "content", props: ["padding", "radius", "background", "border", "shadow", "accentBar", "children"], description: "Raised surface." },
  { name: "Badge", category: "content", props: ["tone", "size", "children"], description: "Small tag." },
  { name: "Image", category: "content", props: ["asset", "alt", "fit", "width", "height", "radius", "children"], description: "Manifest asset image." },
  { name: "Avatar", category: "content", props: ["asset", "name", "size", "speaking", "ringColor", "fallbackColor", "children"], description: "Circular identity." },
  { name: "Stat", category: "data", props: ["label", "value", "delta", "suffix", "tone", "size", "children"], description: "Number with a label." },
  { name: "ProgressBar", category: "data", props: ["value", "max", "min", "tone", "showValue", "label", "animated", "size"], description: "Bounded progress track." },
  { name: "BarChart", category: "data", props: ["data", "max", "height", "showAxis", "children"], description: "DOM bar chart." },
  { name: "Sparkline", category: "data", props: ["values", "width", "height", "stroke", "fill", "min", "max", "children"], description: "Compact trend line." },
  { name: "Timer", category: "data", props: ["remainingMs", "totalMs", "label", "urgentBelowMs", "format", "paused"], description: "Logic-time countdown." },
  { name: "Scoreboard", category: "data", props: ["rows", "maxRows", "highlightFirst", "children"], description: "Ranked list." },
  { name: "KeyValue", category: "data", props: ["label", "value", "align", "children"], description: "Label and value pair." },
  { name: "ChatList", category: "content", props: ["messages", "max", "dense", "empty", "children"], description: "Chat tail." },
  { name: "List", category: "content", props: ["items", "dense", "empty", "maxItems", "children"], description: "Vertical list of rows." },
  { name: "Table", category: "content", props: ["columns", "rows", "empty", "maxRows", "children"], description: "Tabular rows." },
  { name: "SceneCanvas", category: "scene", props: ["sceneId", "fit", "z", "visible", "pointerEvents", "children"], description: "Placeholder rect for the privileged scene canvas." },
  { name: "SpriteLayer", category: "scene", props: ["sceneId", "count", "atlas", "blend", "children"], description: "Declarative sprite batch hint." },
  { name: "Confetti", category: "scene", props: ["preset", "count", "seed", "intensity", "children"], description: "Pure visual recipe." },
  { name: "AudioPlayer", category: "media", props: ["cue", "volume", "loop", "autoplay", "fadeMs", "onEnd", "children"], description: "Proxy to the host audio engine." },
  { name: "WebcamFrame", category: "media", props: ["source", "width", "height", "radius", "border", "mirror", "placeholder", "children"], description: "Camera feed behind a capability grant." },
  { name: "Drawing", category: "content", props: ["width", "height", "viewBox", "style", "children"], description: "SVG canvas for Shape and ArtText; coordinates default to pixels." },
  { name: "Shape", category: "content", props: ["kind", "x", "y", "rotate", "opacity", "fill", "stroke", "strokeWidth", "shadow", "width", "height", "radius", "r", "rx", "ry", "points", "innerR", "start", "sweep", "d"], description: "Inside Drawing: x/y set local origin (center for radial shapes). Arc degrees clockwise from top." },
  { name: "ArtText", category: "typography", props: ["x", "y", "rotate", "opacity", "fill", "stroke", "strokeWidth", "shadow", "size", "weight", "mono", "italic", "spacing", "anchor", "path", "children"], description: "Inside Drawing: baseline text with outer stroke and optional SVG path." },
  { name: "Motion", category: "layout", props: ["show", "trigger", "frames", "exit", "shake", "durationMs", "delayMs", "staggerMs", "index", "easing", "loop", "children"], description: "Animate children on mount or trigger change. Sequence frames {x,y,scale,rotate,opacity}; easing spring/out/inOut/linear, shake in px, delayMs + index * staggerMs. Keep mounted for show=false exit." },
  { name: "Particles", category: "content", props: ["trigger", "seed", "count", "durationMs", "x", "y", "angle", "spread", "speed", "gravity", "bounce", "attract", "size", "colors", "shape", "trail"], description: "Local particle burst. Change trigger to replay; false stops. Fractional x/y, clockwise degrees from right, pixel/second physics." }
];
var componentNames = componentCatalog.map((entry) => entry.name);

// src/manifest.ts
var INTEGRATION_IDS = ["twitch", "tts", "llm", "obs", "host", "audio", "scene", "workspace"];
var PERMISSION_EFFECTS = ["allow", "ask", "deny"];
var PERMISSION_ACTIONS = HOST_ACTIONS;
var ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
var VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
function isGoofId(value) {
  return typeof value === "string" && ID_PATTERN.test(value);
}
function readManifestFile(dir) {
  for (const name of ["goof.json", "manifest.json"]) {
    const candidate = resolve3(dir, name);
    if (fileExists(candidate)) return { path: candidate, raw: readText(candidate) };
  }
  throw new SidecarError("missing_file", "goof.json is missing", {
    path: resolve3(dir, "goof.json"),
    expected: "goof.json"
  });
}
function parseManifest(raw, path) {
  const diagnostics = [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    diagnostics.push(
      diagnostic("manifest_json", "manifest is not valid JSON: " + (error instanceof Error ? error.message : String(error)), {
        path
      })
    );
    return { diagnostics };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    diagnostics.push(diagnostic("manifest_shape", "manifest must be a JSON object", { path }));
    return { diagnostics };
  }
  const record = parsed;
  if (record["goofApi"] !== GOOF_API) {
    diagnostics.push(diagnostic("unsupported_goof_api", "Expected Goof API " + GOOF_API, { path }));
    return { diagnostics };
  }
  const manifest = {
    goofApi: record["goofApi"],
    id: typeof record["id"] === "string" ? record["id"] : "",
    name: typeof record["name"] === "string" ? record["name"] : ""
  };
  for (const key of ["description", "version", "author", "license", "provenance"]) {
    const value = record[key];
    if (value === void 0) continue;
    if (typeof value !== "string") {
      diagnostics.push(diagnostic("manifest_field", key + " must be a string", { path }));
      continue;
    }
    manifest[key] = value;
  }
  for (const key of ["entry", "state", "controls", "view", "panel"]) {
    const value = record[key];
    if (value === void 0) continue;
    if (typeof value !== "string" || value.length === 0) {
      diagnostics.push(diagnostic("manifest_field", key + " must be a non-empty string", { path }));
      continue;
    }
    if (value.includes("..") || value.startsWith("/")) {
      diagnostics.push(diagnostic("manifest_path", key + " must be a relative path inside the goof", { path }));
      continue;
    }
    manifest[key] = value;
  }
  for (const key of ["scenes", "scenarios", "integrations"]) {
    const value = record[key];
    if (value === void 0) continue;
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      diagnostics.push(diagnostic("manifest_field", key + " must be an array of strings", { path }));
      continue;
    }
    if (key === "integrations") {
      for (const item of value) {
        if (!INTEGRATION_IDS.includes(item)) {
          diagnostics.push(
            diagnostic("manifest_integration", "unknown integration id: " + String(item), {
              path,
              expected: INTEGRATION_IDS.join(", ")
            })
          );
        }
      }
    }
    manifest[key] = value;
  }
  const permissions = record["permissions"];
  if (permissions !== void 0) {
    if (!Array.isArray(permissions)) {
      diagnostics.push(diagnostic("manifest_field", "permissions must be an array", { path }));
    } else {
      const parsedPermissions = [];
      permissions.forEach((item, index) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          diagnostics.push(diagnostic("manifest_permission", "permission must be an object", { path }));
          return;
        }
        const entry = item;
        const action = entry["action"];
        const resource = entry["resource"];
        const effect = entry["effect"];
        if (typeof action !== "string" || !PERMISSION_ACTIONS.includes(action)) {
          diagnostics.push(
            diagnostic("manifest_permission", "unknown permission action: " + String(action), {
              path,
              expected: PERMISSION_ACTIONS.join(", ")
            })
          );
          return;
        }
        if (typeof resource !== "string" || resource.length === 0) {
          diagnostics.push(diagnostic("manifest_permission", "permission resource must be a non-empty string", { path }));
          return;
        }
        if (typeof effect !== "string" || !PERMISSION_EFFECTS.includes(effect)) {
          diagnostics.push(
            diagnostic("manifest_permission", "unknown permission effect: " + String(effect), {
              path,
              expected: PERMISSION_EFFECTS.join(", ")
            })
          );
          return;
        }
        parsedPermissions.push({ action, resource, effect });
      });
      manifest.permissions = parsedPermissions;
    }
  }
  const extensions = record["extensions"];
  if (extensions !== void 0) {
    if (!Array.isArray(extensions)) {
      diagnostics.push(diagnostic("manifest_field", "extensions must be an array", { path }));
    } else {
      const parsedExtensions = [];
      for (const item of extensions) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          diagnostics.push(diagnostic("manifest_field", "extension entry must be an object", { path }));
          continue;
        }
        const entry = item;
        if (typeof entry["id"] !== "string" || typeof entry["version"] !== "string") {
          diagnostics.push(diagnostic("manifest_field", "extension entry needs id and version", { path }));
          continue;
        }
        parsedExtensions.push({ id: entry["id"], version: entry["version"] });
      }
      manifest.extensions = parsedExtensions;
    }
  }
  if (!isGoofId(manifest.id)) {
    diagnostics.push(
      diagnostic("manifest_id", "goof id must match " + ID_PATTERN.source, {
        path,
        expected: ID_PATTERN.source
      })
    );
  }
  if (manifest.name.trim().length === 0) {
    diagnostics.push(diagnostic("manifest_name", "goof name must not be empty", { path }));
  }
  if (manifest.version !== void 0 && !VERSION_PATTERN.test(manifest.version)) {
    diagnostics.push(
      diagnostic("manifest_version", "goof version must be semver", { path, expected: VERSION_PATTERN.source })
    );
  }
  return { manifest, diagnostics };
}
function loadGoof(dir) {
  const diagnostics = [];
  const { path, raw } = readManifestFile(dir);
  const parsed = parseManifest(raw, path);
  diagnostics.push(...parsed.diagnostics);
  const manifest = parsed.manifest;
  if (!manifest) return { diagnostics };
  const files = {
    logic: resolve3(dir, manifest.entry ?? "logic.ts"),
    state: resolve3(dir, manifest.state ?? "state.ts"),
    controls: resolve3(dir, manifest.controls ?? "controls.ts"),
    view: resolve3(dir, manifest.view ?? "view.tsx")
  };
  if (manifest.panel) files.panel = resolve3(dir, manifest.panel);
  if (manifest.scenarios && manifest.scenarios.length > 0) files.test = resolve3(dir, manifest.scenarios[0]);
  for (const [label2, file] of Object.entries(files)) {
    if (!file) continue;
    if (!isInside(dir, file)) {
      diagnostics.push(
        diagnostic("manifest_path", "goof file escapes the goof directory: " + label2, {
          path: file,
          expected: "a file inside " + dir
        })
      );
    }
  }
  for (const [label2, file] of Object.entries(files)) {
    if (!file) continue;
    if (!fileExists(file)) {
      diagnostics.push(
        diagnostic("missing_file", "goof file is missing: " + label2, {
          path: file,
          expected: label2
        })
      );
    }
  }
  return { goof: { dir, manifest, manifestPath: path, files }, diagnostics };
}

// src/bundleLogic.ts
var LOGIC_ENTRY = `import goof from "__GOOF_LOGIC__";
const source = goof && typeof goof === "object" && "goof" in goof ? (goof as any).goof : goof;
(globalThis as any).__goofsLogic = {
  name: source?.name,
  initialState: source?.initialState,
  run: source?.run,
};
`;
function importsSdk(sf) {
  for (const statement of sf.statements) {
    if (!ts2.isImportDeclaration(statement)) continue;
    if (!ts2.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/")) return true;
  }
  return false;
}
async function bundleLogic(dir, options = {}, signal) {
  const loaded = loadGoof(dir);
  const goof = loaded.goof;
  if (!goof) {
    throw new SidecarError("invalid_manifest", "goof.json is missing or invalid", { path: dir });
  }
  const logicFile = goof.files.logic;
  const source = normalizeText(readText(logicFile));
  const sf = parseSource(logicFile, source, "ts");
  const overrides = { ...environmentOverrides(), ...options.paths ?? {} };
  const workspace = resolveWorkspace(dir, overrides);
  if (importsSdk(sf) && !workspace.sdk) {
    throw new SidecarError("missing_dependency", "@goofs/goof-sdk could not be resolved", {
      path: logicFile,
      expected: "@goofs/goof-sdk"
    });
  }
  const entry = LOGIC_ENTRY.replace("__GOOF_LOGIC__", "./" + basename(logicFile));
  const outcome = await bundleWithEsbuild(
    {
      stdin: { contents: entry, resolveDir: dirname2(logicFile), loader: "ts", sourcefile: "goofs-harness://logic-entry.ts" },
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: ["es2020"],
      sourcemap: false,
      minify: false,
      legalComments: "none",
      charset: "utf8",
      treeShaking: true,
      metafile: true,
      logLevel: "silent",
      absWorkingDir: dir,
      plugins: [workspaceResolverPlugin(workspace)],
      define: { "process.env.NODE_ENV": '"production"' }
    },
    signal
  );
  if (/\bimport\s*\(/.test(outcome.code) || /\brequire\s*\(/.test(outcome.code)) {
    throw new SidecarError("bundle_failed", "bundled logic still contains a dynamic import or require call", {
      path: logicFile
    });
  }
  return {
    code: outcome.code,
    fingerprint: fingerprint(outcome.code),
    bytes: outcome.bytes,
    warnings: outcome.warnings
  };
}

// src/bundleView.ts
import { readFileSync as readFileSync3, readdirSync as readdirSync2, realpathSync, statSync as statSync3 } from "node:fs";
import { basename as basename2, dirname as dirname3, isAbsolute as isAbsolute2, join as join2, relative as relative2, resolve as resolve4 } from "node:path";
import ts3 from "typescript";
var MAX_VIEW_BUNDLE_BYTES = 512 * 1024;
var MAX_VIEW_ASSET_BYTES = 8 * 1024 * 1024;
var MEDIA_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".json": "application/json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf"
};
var ASSET_EXTENSIONS = new Set(Object.keys(MEDIA_TYPES));
var VIEW_ENTRY = `import * as React from "react";
import { createRoot } from "react-dom/client";
import View from "__GOOF_VIEW__";
__GOOF_PRIMITIVES_IMPORT__
const viewComponent = View as any;

function mount(root: any, env: any) {
  const hasEnvState = !!env && Object.prototype.hasOwnProperty.call(env, "state") && env.state !== undefined;
  const state = hasEnvState ? env.state : {};
  const controls = env && env.controls ? env.controls : {};
  const mountView = __GOOF_PRIMITIVES__;
  if (typeof mountView === "function") {
    return mountView(viewComponent, {
      root,
      env,
      state: hasEnvState ? state : undefined,
      controls: env && env.controls ? controls : undefined,
    });
  }
  const target = root ?? (typeof document !== "undefined" ? document.getElementById("root") ?? document.body : null);
  if (!target) return undefined;
  const renderer = createRoot(target);
  renderer.render(React.createElement(viewComponent, { state, controls }));
  return { unmount() { renderer.unmount(); } };
}

if (typeof document !== "undefined") {
  void mount(undefined, undefined);
}
(globalThis as any).__goofsView = { mount };
`;
function collectLocalFiles(dir) {
  const out = [];
  const walk2 = (current) => {
    let entries;
    try {
      entries = readdirSync2(current);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      const full = join2(current, entry);
      let stats;
      try {
        stats = statSync3(full);
      } catch {
        continue;
      }
      if (stats.isDirectory()) walk2(full);
      else out.push(full);
    }
  };
  walk2(dir);
  return out;
}
function collectImports(sf) {
  const out = [];
  for (const statement of sf.statements) {
    if (!ts3.isImportDeclaration(statement)) continue;
    if (!ts3.isStringLiteral(statement.moduleSpecifier)) continue;
    const names = [];
    const clause = statement.importClause;
    if (clause) {
      if (clause.name) names.push("default");
      const bindings = clause.namedBindings;
      if (bindings && ts3.isNamedImports(bindings)) {
        for (const element of bindings.elements) names.push(element.name.text);
      } else if (bindings && ts3.isNamespaceImport(bindings)) {
        names.push("*" + bindings.name.text);
      }
    }
    out.push({ specifier: statement.moduleSpecifier.text, names });
  }
  return out;
}
function isNodeModulesPath(file) {
  return file.includes("/node_modules/") || file.includes("\\node_modules\\");
}
async function bundleView(dir, options = {}, signal) {
  dir = realpathSync(dir);
  const loaded = loadGoof(dir);
  const goof = loaded.goof;
  if (!goof) {
    throw new SidecarError("invalid_manifest", "goof.json is missing or invalid", { path: dir });
  }
  const viewFile = goof.files.view;
  const overrides = { ...environmentOverrides(), ...options.paths ?? {} };
  const workspace = resolveWorkspace(dir, overrides);
  if (!workspace.react) {
    throw new SidecarError("missing_dependency", "react could not be resolved for the view bundle", {
      path: viewFile,
      expected: "react"
    });
  }
  if (!workspace.reactDomClient) {
    throw new SidecarError("missing_dependency", "react-dom/client could not be resolved for the view bundle", {
      path: viewFile,
      expected: "react-dom/client"
    });
  }
  const primitivesImport = workspace.primitives ? 'import * as primitives from "@goofs/overlay-primitives";' : "";
  const primitivesRef = workspace.primitives ? "primitives.mountView" : "undefined";
  const entry = VIEW_ENTRY.replace("__GOOF_VIEW__", "./" + basename2(viewFile)).replace("__GOOF_PRIMITIVES_IMPORT__", primitivesImport).replace("__GOOF_PRIMITIVES__", primitivesRef);
  const outcome = await bundleWithEsbuild(
    {
      stdin: { contents: entry, resolveDir: dirname3(viewFile), loader: "tsx", sourcefile: "goofs-harness://view-entry.tsx" },
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: ["es2022", "chrome110"],
      sourcemap: false,
      minify: options.minify ?? true,
      legalComments: "none",
      charset: "utf8",
      treeShaking: true,
      metafile: true,
      logLevel: "silent",
      absWorkingDir: dir,
      jsx: "automatic",
      jsxImportSource: "react",
      plugins: [workspaceResolverPlugin(workspace)],
      define: { "process.env.NODE_ENV": '"production"' }
    },
    signal
  );
  if (outcome.bytes > MAX_VIEW_BUNDLE_BYTES) {
    throw new SidecarError("bundle_failed", "view bundle exceeds the 512 KiB budget", {
      path: viewFile,
      expected: "<= " + MAX_VIEW_BUNDLE_BYTES + " bytes"
    });
  }
  const localInputs = outcome.inputs.filter((file) => !isNodeModulesPath(file) && !file.includes("goofs-harness:")).map((file) => isAbsolute2(file) ? file : resolve4(dir, file));
  const usedPrimitives = /* @__PURE__ */ new Set();
  const usedStatePaths = /* @__PURE__ */ new Set();
  const usedAudioCues = /* @__PURE__ */ new Set();
  const assetCandidates = /* @__PURE__ */ new Set();
  for (const input of localInputs) {
    if (!fileExists(input)) continue;
    const text = normalizeText(readText(input));
    const kind = input.endsWith(".tsx") ? "tsx" : "ts";
    const sf = parseSource(input, text, kind);
    for (const entryImport of collectImports(sf)) {
      if (entryImport.specifier === "@goofs/overlay-primitives") {
        for (const name of entryImport.names) usedPrimitives.add(name);
      }
      if (entryImport.specifier.startsWith(".") && ASSET_EXTENSIONS.has(extensionOf(entryImport.specifier))) {
        assetCandidates.add(resolve4(dirname3(input), entryImport.specifier));
      }
    }
    for (const match of text.matchAll(/\bstate\.([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*)/g)) {
      if (match[1]) usedStatePaths.add("state." + match[1]);
    }
    for (const match of text.matchAll(/\b(?:playCue|audioCue|cue)\s*[:(=]\s*["'`]([A-Za-z0-9_-]{1,64})["'`]/g)) {
      if (match[1]) usedAudioCues.add(match[1]);
    }
    for (const match of text.matchAll(/\.play\s*\(\s*["'`]([A-Za-z0-9_-]{1,64})["'`]/g)) {
      if (match[1]) usedAudioCues.add(match[1]);
    }
  }
  for (const input of localInputs) {
    const text = normalizeText(readText(input));
    if (/\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bimport\s*\(/.test(text)) {
      throw new SidecarError("bundle_failed", "view source uses a network or dynamic import API: " + input, {
        path: input
      });
    }
    if (/https?:\/\//.test(text) && !/https?:\/\/127\.0\.0\.1|https?:\/\/localhost/.test(text)) {
      throw new SidecarError("bundle_failed", "view source references a remote URL: " + input, { path: input });
    }
  }
  const assets = [];
  const readAsset = (file) => {
    const bytes = readFileSync3(file);
    if (bytes.byteLength > MAX_VIEW_ASSET_BYTES) {
      throw new SidecarError("bundle_failed", "view asset exceeds the 8 MiB budget", {
        path: file
      });
    }
    return bytes;
  };
  const assetsDir = resolve4(dir, "assets");
  for (const file of collectLocalFiles(assetsDir)) {
    const extension = extensionOf(file);
    if (!ASSET_EXTENSIONS.has(extension)) continue;
    const contents = readAsset(file);
    assets.push({
      path: relative2(dir, file).split("\\").join("/"),
      bytes: contents.byteLength,
      sha256: sha256(contents),
      mediaType: MEDIA_TYPES[extension] ?? "application/octet-stream"
    });
  }
  for (const candidate of assetCandidates) {
    if (!fileExists(candidate)) continue;
    const extension = extensionOf(candidate);
    if (!ASSET_EXTENSIONS.has(extension)) continue;
    const path = relative2(dir, candidate).split("\\").join("/");
    if (assets.some((asset) => asset.path === path)) continue;
    const contents = readAsset(candidate);
    assets.push({
      path,
      bytes: contents.byteLength,
      sha256: sha256(contents),
      mediaType: MEDIA_TYPES[extension] ?? "application/octet-stream"
    });
  }
  assets.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const primitivesFingerprint = fingerprint(
    JSON.stringify(Array.from(usedPrimitives).sort()) + "|" + (workspace.primitives?.entry ?? "none")
  );
  const manifest = {
    entry: relative2(dir, viewFile).split("\\").join("/"),
    bundleSha256: fingerprint(outcome.code),
    bundleBytes: outcome.bytes,
    usedPrimitives: Array.from(usedPrimitives).sort(),
    usedStatePaths: Array.from(usedStatePaths).sort(),
    usedAssets: assets.map((asset) => asset.path),
    usedAudioCues: Array.from(usedAudioCues).sort(),
    primitivesFingerprint
  };
  return {
    code: outcome.code,
    hash: fingerprint(outcome.code),
    bytes: outcome.bytes,
    assets,
    manifest,
    warnings: outcome.warnings
  };
}
function extensionOf(path) {
  const index = path.lastIndexOf(".");
  if (index < 0) return "";
  return path.slice(index).toLowerCase();
}

// src/compilePanel.ts
import { lstatSync, readdirSync as readdirSync3 } from "node:fs";
import { dirname as dirname4, join as join3 } from "node:path";
import ts4 from "typescript";

// src/canonical.ts
function isJsonObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function canonicalJson(value) {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number is not canonical JSON");
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  const keys = Object.keys(value).sort();
  const parts = keys.map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key]));
  return "{" + parts.join(",") + "}";
}

// src/compilePanel.ts
var ALLOWED_PROPS = PANEL_NODE_PROPS;
var REQUIRED_PROPS = PANEL_REQUIRED_PROPS;
var MAX_PANEL_NODES = 256;
var MAX_PANEL_DEPTH = 16;
var MAX_PANEL_CHILDREN = 64;
var MAX_PANEL_PROPS = 24;
var MAX_PANEL_STRING = 1024;
var MAX_PANEL_IMAGE_BYTES = 8 * 1024 * 1024;
var STATE_PATH_PATTERN = /^state\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
var ACTION_PATH_PATTERN = /^action\.[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
var IMAGE_ALIAS_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
var IMAGE_EXTENSIONS = /* @__PURE__ */ new Set([".png", ".jpg", ".jpeg", ".svg"]);
function validPanelImageAlias(value) {
  return IMAGE_ALIAS_PATTERN.test(value) && !value.includes("..");
}
function panelImageAliases(root) {
  const aliases = /* @__PURE__ */ new Set();
  const ambiguous = /* @__PURE__ */ new Set();
  const assets = join3(root, "assets");
  try {
    const meta = lstatSync(assets);
    if (meta.isSymbolicLink() || !meta.isDirectory()) return aliases;
  } catch {
    return aliases;
  }
  const stack = [{ dir: assets, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync3(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join3(current.dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (current.depth < 8) stack.push({ dir: full, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      const dot = entry.name.lastIndexOf(".");
      if (dot <= 0) continue;
      const extension = entry.name.slice(dot).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(extension)) continue;
      let size = 0;
      try {
        size = lstatSync(full).size;
      } catch {
        continue;
      }
      if (size <= 0 || size > MAX_PANEL_IMAGE_BYTES) continue;
      const stem = entry.name.slice(0, dot);
      for (const alias of [entry.name, stem]) {
        if (!validPanelImageAlias(alias)) continue;
        if (aliases.has(alias)) ambiguous.add(alias);
        aliases.add(alias);
      }
    }
  }
  for (const alias of ambiguous) aliases.delete(alias);
  return aliases;
}
function panelComponents(sf) {
  const components = /* @__PURE__ */ new Map();
  for (const fn of sf.statements) {
    if (!ts4.isFunctionDeclaration(fn) || !fn.name || !/^[A-Z]/.test(fn.name.text) || !fn.body || fn.body.statements.length !== 1 || fn.asteriskToken || fn.modifiers?.some((m) => m.kind === ts4.SyntaxKind.DefaultKeyword || m.kind === ts4.SyntaxKind.AsyncKeyword)) continue;
    const statement = fn.body.statements[0];
    if (!statement || !ts4.isReturnStatement(statement) || !statement.expression) continue;
    const body = ts4.isParenthesizedExpression(statement.expression) ? statement.expression.expression : statement.expression;
    if (!ts4.isJsxElement(body) && !ts4.isJsxSelfClosingElement(body)) continue;
    const param = fn.parameters[0];
    const params = [];
    if (param) {
      if (fn.parameters.length !== 1 || param.initializer || param.dotDotDotToken || !ts4.isObjectBindingPattern(param.name)) continue;
      for (const entry of param.name.elements) {
        if (!ts4.isIdentifier(entry.name) || entry.propertyName || entry.initializer || entry.dotDotDotToken) break;
        params.push(entry.name.text);
      }
      if (params.length !== param.name.elements.length || params.length > MAX_PANEL_PROPS) continue;
    }
    components.set(fn.name.text, { params, body });
  }
  return components;
}
function expandComponent(name, component, element, children, context2, depth) {
  const fail = (message) => {
    context2.diagnostics.push(diagnostic("panel_component", name + ": " + message, {
      path: context2.path,
      ...positionOf(element)
    }));
    return void 0;
  };
  if (context2.stack.includes(name)) return fail("recursive component");
  if (context2.stack.length >= MAX_PANEL_DEPTH) return fail("component nesting limit reached");
  if (children.some((child) => !ts4.isJsxText(child) || child.text.trim())) return fail("pass props only");
  const args = /* @__PURE__ */ new Map();
  for (const attr of element.attributes.properties) {
    if (!ts4.isJsxAttribute(attr)) return fail("use named props");
    const key = attr.name.getText();
    if (!component.params.includes(key) || args.has(key)) return fail("unexpected prop " + key);
    const { value } = attributeValue(attr, context2);
    if (value === void 0) return fail("use a static value for " + key);
    args.set(key, value);
  }
  for (const key of component.params) if (!args.has(key)) return fail("missing prop " + key);
  const local = { ...context2, args, stack: [...context2.stack, name] };
  const body = component.body;
  return ts4.isJsxElement(body) ? lowerElement(body.openingElement, body.children, local, depth) : lowerElement(body, [], local, depth);
}
function kindOf(tagName) {
  if (ts4.isIdentifier(tagName)) {
    const direct = PANEL_CAPITALIZED_ALIASES[tagName.text];
    if (typeof direct === "string") return direct;
    if (tagName.text.startsWith("ui.")) {
      const alias = PANEL_ALIASES[tagName.text.slice(3)];
      if (alias) return alias;
    }
    return void 0;
  }
  if (ts4.isPropertyAccessExpression(tagName)) {
    const object = tagName.expression.getText();
    if (object !== "ui") return void 0;
    const alias = PANEL_ALIASES[tagName.name.text];
    return typeof alias === "string" ? alias : void 0;
  }
  return void 0;
}
function descriptorOf(value) {
  if (!isJsonObject(value)) return void 0;
  const keys = Object.keys(value);
  if (keys.length !== 1) return void 0;
  const key = keys[0];
  const inner = value[key];
  if (typeof inner !== "string") return void 0;
  if (key === "$bind") return { bind: inner };
  if (key === "$action") return { action: inner };
  return void 0;
}
function attributeValue(attribute, context2) {
  const initializer = attribute.initializer;
  if (!initializer) return { value: true };
  if (ts4.isStringLiteral(initializer)) return { value: initializer.text };
  if (!ts4.isJsxExpression(initializer)) return { unsupported: true };
  const expression = initializer.expression;
  if (!expression) return { value: true };
  const unwrapped = ts4.isParenthesizedExpression(expression) ? expression.expression : expression;
  if (ts4.isIdentifier(unwrapped) && context2.args.has(unwrapped.text)) {
    return { value: context2.args.get(unwrapped.text) };
  }
  const literal = evaluateJson(unwrapped, { consts: context2.consts, depth: 0 });
  if (literal !== void 0) return { value: literal };
  return { unsupported: true };
}
function collectTextChildren(children) {
  let out = "";
  for (const child of children) {
    if (ts4.isJsxText(child)) out += child.text;
  }
  return out.trim();
}
function lowerElement(element, children, context2, depth) {
  if (--context2.budget.remaining < 0) {
    if (context2.budget.remaining === -1) context2.diagnostics.push(diagnostic("panel_size", "panel expansion limit reached", { path: context2.path }));
    return void 0;
  }
  if (ts4.isIdentifier(element.tagName)) {
    const name = element.tagName.text;
    const component = context2.components.get(name);
    if (component) return expandComponent(name, component, element, children, context2, depth);
  }
  const kind = kindOf(element.tagName);
  if (!kind) {
    const position = positionOf(element.tagName);
    context2.diagnostics.push(
      diagnostic("panel_unknown_component", "unsupported panel component: " + element.tagName.getText(), {
        path: context2.path,
        line: position.line,
        column: position.column,
        expected: "ui." + Object.keys(PANEL_ALIASES).sort().join(", ui.")
      })
    );
    return void 0;
  }
  if (depth >= MAX_PANEL_DEPTH) {
    context2.diagnostics.push(
      diagnostic("panel_depth", "panel tree is nested deeper than " + MAX_PANEL_DEPTH, {
        path: context2.path,
        expected: "<= " + MAX_PANEL_DEPTH
      })
    );
    return void 0;
  }
  if (context2.nodes.length >= MAX_PANEL_NODES) {
    context2.diagnostics.push(
      diagnostic("panel_size", "panel tree has more than " + MAX_PANEL_NODES + " nodes", {
        path: context2.path,
        expected: "<= " + MAX_PANEL_NODES
      })
    );
    return void 0;
  }
  const props = {};
  let explicitId;
  for (const attribute of element.attributes.properties) {
    if (!ts4.isJsxAttribute(attribute)) {
      context2.diagnostics.push(
        diagnostic("panel_spread_props", "spread attributes cannot be lowered statically", { path: context2.path })
      );
      continue;
    }
    const name = attribute.name.getText();
    if (name === "key") continue;
    if (name === "id") {
      const resolved2 = attributeValue(attribute, context2);
      if (typeof resolved2.value === "string") explicitId = resolved2.value;
      else context2.diagnostics.push(diagnostic("panel_node_id", "use a static text ID", { path: context2.path }));
      continue;
    }
    if (!ALLOWED_PROPS[kind].includes(name)) {
      context2.diagnostics.push(
        diagnostic("panel_unknown_prop", kind + " does not accept the prop '" + name + "'", {
          path: context2.path,
          expected: ALLOWED_PROPS[kind].join(", ")
        })
      );
      continue;
    }
    const resolved = attributeValue(attribute, context2);
    if (resolved.unsupported || resolved.value === void 0) {
      const position = positionOf(attribute);
      context2.diagnostics.push(
        diagnostic("panel_unsupported_prop", "prop '" + name + "' must be a literal or a $bind/$action descriptor", {
          path: context2.path,
          line: position.line,
          column: position.column,
          expected: "literal | { $bind: 'state.x' } | { $action: 'action.id' }"
        })
      );
      continue;
    }
    let value = resolved.value;
    if ((name === "bind" || name === "repeat") && typeof value === "string") value = { $bind: value };
    if (name === "action" && typeof value === "string") value = { $action: value };
    const descriptor = descriptorOf(value);
    if (name === "action" !== (descriptor?.action !== void 0)) {
      context2.diagnostics.push(diagnostic("panel_action_path", "use a fixed action ID on the action prop", { path: context2.path }));
      continue;
    }
    if (descriptor?.bind !== void 0) {
      const rowPath = context2.copies && descriptor.bind.startsWith("item.");
      if (descriptor.bind.length > 128 || !STATE_PATH_PATTERN.test(rowPath ? "state." + descriptor.bind.slice(5) : descriptor.bind)) {
        context2.diagnostics.push(
          diagnostic("panel_bind_path", "bind path must start with 'state.': " + descriptor.bind, {
            path: context2.path,
            expected: STATE_PATH_PATTERN.source
          })
        );
        continue;
      }
      context2.binds.add(descriptor.bind);
    }
    if (descriptor?.action !== void 0) {
      if (descriptor.action.length > 128 || !ACTION_PATH_PATTERN.test(descriptor.action)) {
        context2.diagnostics.push(
          diagnostic("panel_action_path", "action id must start with 'action.': " + descriptor.action, {
            path: context2.path,
            expected: ACTION_PATH_PATTERN.source
          })
        );
        continue;
      }
      context2.actions.add(descriptor.action);
    }
    if (name === "image") {
      if (typeof value !== "string" || !validPanelImageAlias(value)) {
        context2.diagnostics.push(
          diagnostic("panel_image_alias", "image must be a literal bundled image alias, without URLs or paths", {
            path: context2.path,
            expected: "bundled alias under assets/"
          })
        );
        continue;
      }
      if (context2.imageAliases && !context2.imageAliases.has(value)) {
        context2.diagnostics.push(
          diagnostic("panel_image_alias", "image alias must identify exactly one bundled image: " + value, {
            path: context2.path,
            expected: "bundled image under assets/"
          })
        );
        continue;
      }
    }
    if (typeof value === "string" && Array.from(value).length > MAX_PANEL_STRING) {
      context2.diagnostics.push(
        diagnostic("panel_prop_size", "prop '" + name + "' is longer than " + MAX_PANEL_STRING + " characters", {
          path: context2.path,
          expected: "<= " + MAX_PANEL_STRING
        })
      );
      continue;
    }
    if ((name === "visible" || name === "disabled") && typeof value !== "boolean" && !descriptor?.bind) {
      context2.diagnostics.push(diagnostic("panel_condition", name + " requires a boolean or binding", { path: context2.path }));
    }
    props[name] = value;
  }
  if (context2.copies && ["ui.toggle", "ui.input", "ui.select", "ui.slider", "ui.tabs"].includes(kind)) {
    context2.diagnostics.push(diagnostic("panel_item_control", "use buttons with stable item IDs inside a repeated row", { path: context2.path }));
  }
  context2.budget.nodes += context2.copies || 1;
  if (context2.budget.nodes > MAX_PANEL_NODES) {
    context2.diagnostics.push(diagnostic("panel_size", "expanded panel exceeds 256 nodes", { path: context2.path }));
    return void 0;
  }
  if (props.repeat !== void 0) {
    const max = props.maxItems;
    if (context2.copies || !descriptorOf(props.repeat)?.bind?.startsWith("state.") || typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > 64 || props.items !== void 0 || props.bind !== void 0) {
      context2.diagnostics.push(diagnostic("panel_repeat", "use a single state array and maxItems={1..64} per non-nested repeat", { path: context2.path }));
      return void 0;
    }
    context2 = { ...context2, copies: max };
  }
  const id = explicitId ?? "n" + String(context2.nodes.length + 1);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    context2.diagnostics.push(
      diagnostic("panel_node_id", "panel node id must match [A-Za-z0-9_-]{1,64}", {
        path: context2.path,
        expected: "[A-Za-z0-9_-]{1,64}"
      })
    );
  }
  const node = { id, kind, props, children: [] };
  context2.nodes.push(node);
  for (const required of REQUIRED_PROPS[kind] ?? []) {
    if (props[required] === void 0) {
      context2.diagnostics.push(
        diagnostic("panel_required_prop", kind + " requires the prop '" + required + "'", {
          path: context2.path,
          expected: required
        })
      );
    }
  }
  const text = collectTextChildren(children);
  if (Array.from(text).length > MAX_PANEL_STRING) context2.diagnostics.push(diagnostic("panel_prop_size", "text child too long", { path: context2.path }));
  if (text.length > 0) {
    if (kind === "ui.text" && props["value"] === void 0) {
      props["value"] = text;
    } else {
      context2.diagnostics.push(
        diagnostic("panel_text_child", kind + " does not accept text children", {
          path: context2.path,
          expected: "props"
        })
      );
    }
  }
  for (const child of children) {
    if (context2.budget.remaining < 0) break;
    if (ts4.isJsxElement(child)) {
      const childId = lowerElement(child.openingElement, child.children, context2, depth + 1);
      if (childId) node.children.push(childId);
      continue;
    }
    if (ts4.isJsxSelfClosingElement(child)) {
      const childId = lowerElement(child, [], context2, depth + 1);
      if (childId) node.children.push(childId);
      continue;
    }
    if (ts4.isJsxFragment(child)) {
      for (const fragmentChild of child.children) {
        if (context2.budget.remaining < 0) break;
        if (ts4.isJsxElement(fragmentChild)) {
          const childId = lowerElement(fragmentChild.openingElement, fragmentChild.children, context2, depth + 1);
          if (childId) node.children.push(childId);
          continue;
        }
        if (ts4.isJsxSelfClosingElement(fragmentChild)) {
          const childId = lowerElement(fragmentChild, [], context2, depth + 1);
          if (childId) node.children.push(childId);
          continue;
        }
        if (ts4.isJsxText(fragmentChild)) {
          const fragmentText = fragmentChild.text.trim();
          if (fragmentText.length > 0) {
            context2.diagnostics.push(
              diagnostic("panel_text_child", "panel fragments may not contain text", { path: context2.path })
            );
          }
          continue;
        }
        context2.diagnostics.push(
          diagnostic("panel_dynamic_child", "fragment children must be static elements", { path: context2.path })
        );
      }
      continue;
    }
    if (ts4.isJsxExpression(child)) {
      const expression = child.expression;
      if (expression && ts4.isJsxElement(expression)) {
        const childId = lowerElement(expression.openingElement, expression.children, context2, depth + 1);
        if (childId) node.children.push(childId);
        continue;
      }
      if (expression && ts4.isJsxSelfClosingElement(expression)) {
        const childId = lowerElement(expression, [], context2, depth + 1);
        if (childId) node.children.push(childId);
        continue;
      }
      const position = positionOf(child);
      context2.diagnostics.push(
        diagnostic("panel_dynamic_child", "conditional or expression children cannot be lowered statically", {
          path: context2.path,
          line: position.line,
          column: position.column,
          expected: "static elements"
        })
      );
      continue;
    }
    if (ts4.isJsxText(child)) continue;
  }
  if (node.children.length > MAX_PANEL_CHILDREN) {
    context2.diagnostics.push(diagnostic("panel_children_size", "panel node has more than " + MAX_PANEL_CHILDREN + " children", { path: context2.path }));
  }
  if (props.repeat && !node.children.length) context2.diagnostics.push(diagnostic("panel_repeat", "repeat needs a row template", { path: context2.path }));
  return id;
}
function returnedJsx(fn) {
  const body = fn.body;
  if (!body) return void 0;
  if (!ts4.isBlock(body)) {
    const expression2 = ts4.isParenthesizedExpression(body) ? body.expression : body;
    if (ts4.isJsxElement(expression2) || ts4.isJsxSelfClosingElement(expression2) || ts4.isJsxFragment(expression2)) {
      return expression2;
    }
    return void 0;
  }
  const returns = [];
  const visit = (node) => {
    if (ts4.isReturnStatement(node)) returns.push(node);
    ts4.forEachChild(node, visit);
  };
  ts4.forEachChild(body, visit);
  if (returns.length !== 1) return void 0;
  const expression = returns[0]?.expression;
  if (!expression) return void 0;
  const unwrapped = ts4.isParenthesizedExpression(expression) ? expression.expression : expression;
  if (ts4.isJsxElement(unwrapped) || ts4.isJsxSelfClosingElement(unwrapped) || ts4.isJsxFragment(unwrapped)) {
    return unwrapped;
  }
  return void 0;
}
function compilePanelSource(sf, filePath, options = {}) {
  const diagnostics = [];
  const context2 = {
    path: filePath,
    nodes: [],
    diagnostics,
    binds: /* @__PURE__ */ new Set(),
    actions: /* @__PURE__ */ new Set(),
    consts: collectModuleConsts(sf),
    components: panelComponents(sf),
    args: /* @__PURE__ */ new Map(),
    stack: [],
    budget: { remaining: MAX_PANEL_NODES * 4, nodes: 0 },
    copies: 0,
    imageAliases: options.imageAliases
  };
  const exported = getDefaultExport(sf);
  if (!exported) {
    diagnostics.push(
      diagnostic("panel_export_missing", "panel.tsx must have a default export", {
        path: filePath,
        expected: "export default function Panel() { return <ui.screen>...</ui.screen>; }"
      })
    );
    return { tree: null, capabilities: { binds: [], actions: [] }, diagnostics };
  }
  let jsx;
  if (exported.fn) jsx = returnedJsx(exported.fn);
  else if (exported.expression) {
    const expression = exported.expression;
    if (ts4.isArrowFunction(expression) || ts4.isFunctionExpression(expression)) jsx = returnedJsx(expression);
    else if (ts4.isJsxElement(expression) || ts4.isJsxSelfClosingElement(expression) || ts4.isJsxFragment(expression)) {
      jsx = expression;
    }
  }
  if (!jsx) {
    diagnostics.push(
      diagnostic("panel_export_shape", "panel.tsx must return a single static ui.* tree", {
        path: filePath,
        expected: "return (<ui.screen>...</ui.screen>);"
      })
    );
    return { tree: null, capabilities: { binds: [], actions: [] }, diagnostics };
  }
  let rootId;
  if (ts4.isJsxFragment(jsx)) {
    diagnostics.push(
      diagnostic("panel_root", "panel root must be a ui.* element, not a fragment", {
        path: filePath,
        expected: "ui.screen"
      })
    );
  } else if (ts4.isJsxElement(jsx)) {
    rootId = lowerElement(jsx.openingElement, jsx.children, context2, 0);
  } else {
    rootId = lowerElement(jsx, [], context2, 0);
  }
  if (rootId) {
    const ids = new Set(context2.nodes.map((node) => node.id));
    if (ids.size !== context2.nodes.length) {
      diagnostics.push(diagnostic("panel_duplicate_id", "panel node ids must be unique", { path: filePath }));
    }
    for (const node of context2.nodes) {
      for (const child of node.children) {
        if (!ids.has(child)) {
          diagnostics.push(diagnostic("panel_child_ref", "panel child reference is dangling: " + child, { path: filePath }));
        }
      }
    }
  }
  const tree = rootId ? { rootId, nodes: context2.nodes } : null;
  const capabilities = {
    binds: Array.from(context2.binds).sort(),
    actions: Array.from(context2.actions).sort()
  };
  return { tree, capabilities, diagnostics };
}
function compilePanelFile(filePath, rootDir) {
  const text = normalizeText(readText(filePath));
  const sf = parseSource(filePath, text, "tsx");
  return compilePanelSource(sf, filePath, {
    imageAliases: panelImageAliases(rootDir ?? dirname4(filePath))
  });
}

// src/generateDraft.ts
function stateTemplate(id) {
  return `export type State = {
  score: number;
  label: string;
  active: boolean;
};

export const stateContract = {
  id: ${JSON.stringify(id)},
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["score", "label", "active"],
    properties: {
      score: { type: "number", minimum: 0 },
      label: { type: "string", maxLength: 64 },
      active: { type: "boolean" },
    },
  },
};
`;
}
function controlsTemplate() {
  return `export const controls = [
  { id: "intensity", label: "Intensity", kind: "slider", min: 0, max: 10, step: 1, default: 5 },
  { id: "enabled", label: "Enabled", kind: "toggle", default: true },
];
`;
}
function logicTemplate(id) {
  return `import { defineGoof } from "@goofs/goof-sdk";

export default defineGoof({
  name: ${JSON.stringify(id)},
  initialState: {
    score: 0,
    label: "idle",
    active: false,
  },
  async run(ctx) {
    ctx.setState({ label: "listening" });
    const event = await ctx.nextEvent();
    if (!event) {
      ctx.setState({ label: "idle" });
      return;
    }
    ctx.setState({ score: ctx.state.score + 1, label: "counting", active: true });
  },
});
`;
}
function viewTemplate() {
  return `import { Stat, Text } from "@goofs/overlay-primitives";

import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Text>
      <Stat label="Score" value={state.score} />
    </Text>
  );
}
`;
}
function panelTemplate(name) {
  return `import { ui } from "@goofs/goof-sdk/panel";

export default function Panel() {
  return (
    <ui.screen>
      <ui.column>
        <ui.text value=${JSON.stringify(name)} />
        <ui.stat label="Score" bind="state.score" />
        <ui.button label="Reset" action="action.reset" />
      </ui.column>
    </ui.screen>
  );
}
`;
}
function testTemplate() {
  return `export const scenarios = [
  {
    id: "initial",
    title: "Initial state",
    events: [],
  },
  {
    id: "score-updates",
    title: "One chat event raises the score",
    events: [{ kind: "chat.message", payload: { message: "hello" } }],
  },
];
`;
}
function generateDraft(params) {
  const id = params.id;
  if (!isGoofId(id)) {
    throw new SidecarError("bad_request", "goof id must match ^[a-z0-9][a-z0-9-]{0,63}$", {
      expected: "^[a-z0-9][a-z0-9-]{0,63}$"
    });
  }
  const name = params.name?.trim() ? params.name.trim() : id;
  const manifest = {
    goofApi: GOOF_API,
    id,
    name,
    description: params.description ?? "Starter goof generated by the Goofs Factory harness.",
    version: params.version ?? "0.1.0",
    author: params.author ?? "Goofs Factory",
    license: params.license ?? "MIT",
    entry: "logic.ts",
    state: "state.ts",
    controls: "controls.ts",
    view: "view.tsx",
    panel: "panel.tsx",
    permissions: params.permissions ?? [],
    integrations: params.integrations ?? [],
    scenarios: ["logic.test.ts"]
  };
  return {
    files: {
      "goof.json": JSON.stringify(manifest, null, 2) + "\n",
      "state.ts": stateTemplate(id),
      "controls.ts": controlsTemplate(),
      "logic.ts": logicTemplate(id),
      "view.tsx": viewTemplate(),
      "panel.tsx": panelTemplate(name),
      "logic.test.ts": testTemplate()
    }
  };
}

// src/lint.ts
import ts5 from "typescript";
var NODE_BUILTINS = /* @__PURE__ */ new Set([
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
  "stream"
]);
var NETWORK_GLOBALS = /* @__PURE__ */ new Set([
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "navigator"
]);
var TIMER_GLOBALS = /* @__PURE__ */ new Set(["setTimeout", "setInterval", "setImmediate", "requestAnimationFrame"]);
var PROCESS_GLOBALS = /* @__PURE__ */ new Set([
  "process",
  "global",
  "globalThis",
  "Buffer",
  "__dirname",
  "__filename",
  "Deno",
  "Bun"
]);
var ALLOWED_IMPORTS = {
  logic: (specifier) => specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/") || specifier.startsWith("."),
  view: (specifier) => specifier === "@goofs/overlay-primitives" || specifier.startsWith("@goofs/overlay-primitives/") || specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/") || specifier === "react" || specifier === "react/jsx-runtime" || specifier.startsWith("."),
  panel: (specifier) => specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/") || specifier.startsWith("."),
  data: (specifier) => specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/") || specifier.startsWith(".")
};
function isIdentifierReference(node) {
  const parent = node.parent;
  if (!parent) return true;
  if (ts5.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts5.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts5.isQualifiedName(parent) && parent.right === node) return false;
  if (ts5.isJsxAttribute(parent) || ts5.isJsxNamespacedName(parent)) return false;
  if (ts5.isImportSpecifier(parent) || ts5.isExportSpecifier(parent)) return false;
  if (ts5.isBindingElement(parent) && parent.name === node) return false;
  if (ts5.isMethodDeclaration(parent) || ts5.isPropertyDeclaration(parent) || ts5.isParameter(parent)) return false;
  if (ts5.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts5.isFunctionDeclaration(parent) && parent.name === node) return false;
  return true;
}
function walk(node, visit) {
  visit(node);
  ts5.forEachChild(node, (child) => walk(child, visit));
}
function lintSource(sf, filePath, kind) {
  const diagnostics = [];
  const push = (code, message, node, expected, severity = "error") => {
    const position = positionOf(node);
    diagnostics.push(
      diagnostic(code, message, {
        severity,
        ...filePath ? { path: filePath } : {},
        line: position.line,
        column: position.column,
        ...expected ? { expected } : {}
      })
    );
  };
  const components = kind === "panel" ? panelComponents(sf) : void 0;
  const allowDomGlobals = sf.fileName.endsWith("bootstrap.tsx");
  for (const statement of sf.statements) {
    if (!ts5.isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!ts5.isStringLiteral(specifier)) continue;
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
    if (ts5.isCallExpression(node)) {
      if (node.expression.kind === ts5.SyntaxKind.ImportKeyword) {
        push("dynamic_import", "dynamic import() is not allowed", node, "static imports only");
      } else if (ts5.isIdentifier(node.expression)) {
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
    if (ts5.isNewExpression(node) && ts5.isIdentifier(node.expression)) {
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
    if (ts5.isRegularExpressionLiteral(node)) {
      push("regexp_literal", "regular expression literals are not allowed in generated logic", node, "no regular expressions");
    }
    if (ts5.isMetaProperty(node) && node.keywordToken === ts5.SyntaxKind.ImportKeyword) {
      push("import_meta", "import.meta is not allowed", node, "no environment access");
    }
    if (ts5.isIdentifier(node) && isIdentifierReference(node)) {
      const name = node.text;
      if (PROCESS_GLOBALS.has(name)) {
        push("global_access", "access to '" + name + "' is not allowed", node, "host bindings only");
      } else if (kind === "view" && !allowDomGlobals && (name === "document" || name === "window")) {
        push("dom_access", "direct '" + name + "' access is not allowed in views", node, "props and host messages only");
      } else if (kind === "view" && (name === "localStorage" || name === "sessionStorage")) {
        push("storage_access", "browser storage is not available to views", node, "props and host messages only");
      }
    }
    if (ts5.isPropertyAccessExpression(node) && ts5.isIdentifier(node.expression)) {
      if (node.expression.text === "Math" && node.name.text === "random") {
        push("random_used", "Math.random() is not allowed; the host seeds randomness", node, "ctx.random");
      }
      if (node.expression.text === "window" && node.name.text === "open") {
        push("window_open", "window.open() is not allowed", node, "no navigation");
      }
    }
    if (ts5.isJsxAttribute(node)) {
      if (node.name.getText() === "dangerouslySetInnerHTML") {
        push("dangerous_html", "dangerouslySetInnerHTML is not allowed", node, "text props only");
      }
    }
    if (ts5.isJsxOpeningElement(node) || ts5.isJsxSelfClosingElement(node)) {
      const tag = node.tagName;
      if (kind === "panel") {
        const name = ts5.isIdentifier(tag) ? tag.text : tag.getText();
        const dotted = name.startsWith("ui.") ? name : void 0;
        const alias = dotted ? PANEL_ALIASES[dotted.slice(3)] : PANEL_CAPITALIZED_ALIASES[name];
        if (!alias && !components?.has(name)) {
          push("panel_component_not_allowed", "use ui.* or a local function returning static JSX: " + name, tag, "ui.screen, ui.row, ui.column, ...");
        }
      }
    }
  });
  return diagnostics;
}
function lintGoof(dir, options = {}) {
  const loaded = loadGoof(dir);
  const diagnostics = [...loaded.diagnostics];
  const goof = loaded.goof;
  if (!goof) return { ok: false, diagnostics };
  const targets = [
    { file: goof.files.logic, kind: "logic" },
    { file: goof.files.state, kind: "data" },
    { file: goof.files.controls, kind: "data" },
    { file: goof.files.view, kind: "view" }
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

// src/typecheck.ts
import { resolve as resolve5 } from "node:path";
import ts6 from "typescript";
function compilerPaths(goofDir, overrides) {
  const workspace = resolveWorkspace(goofDir, { ...environmentOverrides(), ...overrides });
  return typescriptPaths(workspace);
}
function typecheckGoof(dir, options = {}) {
  const loaded = loadGoof(dir);
  const diagnostics = [...loaded.diagnostics];
  const goof = loaded.goof;
  if (!goof) return { ok: false, files: 0, diagnostics };
  const explicit = options.files?.map((file) => resolve5(dir, file));
  const rootNames = (explicit ?? [
    goof.files.logic,
    goof.files.state,
    goof.files.controls,
    goof.files.view,
    goof.files.panel,
    goof.files.test
  ]).filter((file) => typeof file === "string" && file.length > 0 && fileExists(file));
  if (rootNames.length === 0) {
    diagnostics.push(
      diagnostic("typecheck_no_files", "no goof source files were found to typecheck", {
        path: dir,
        expected: "logic.ts, state.ts, controls.ts, view.tsx"
      })
    );
    return { ok: false, files: 0, diagnostics };
  }
  const compilerOptions = {
    target: ts6.ScriptTarget.ES2022,
    module: ts6.ModuleKind.ESNext,
    moduleResolution: ts6.ModuleResolutionKind.Bundler,
    lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
    jsx: ts6.JsxEmit.ReactJSX,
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
    paths: compilerPaths(dir, options.paths ?? {})
  };
  const program = ts6.createProgram({ rootNames, options: compilerOptions });
  const programDiagnostics = ts6.getPreEmitDiagnostics(program);
  for (const item of programDiagnostics) {
    const message = ts6.flattenDiagnosticMessageText(item.messageText, " ");
    const severity = item.category === ts6.DiagnosticCategory.Error ? "error" : "warning";
    const filePath = item.file ? item.file.fileName : void 0;
    let line;
    let column;
    if (item.file && item.start !== void 0) {
      const position = item.file.getLineAndCharacterOfPosition(item.start);
      line = position.line + 1;
      column = position.character + 1;
    }
    diagnostics.push(
      diagnostic("ts" + String(item.code), message, {
        severity,
        ...filePath ? { path: filePath } : {},
        ...line !== void 0 ? { line } : {},
        ...column !== void 0 ? { column } : {}
      })
    );
  }
  const errors = diagnostics.filter((d) => d.severity === "error");
  return { ok: errors.length === 0, files: rootNames.length, diagnostics };
}

// src/validate.ts
import ts7 from "typescript";

// src/controls.ts
var CONTROL_ID_RULE = "[" + CONTROL_ID_INITIAL + "][" + CONTROL_ID_CONTINUATION + "]{0," + String(MAX_CONTROL_ID_LENGTH - 1) + "}";
function validId(value) {
  return typeof value === "string" && validControlId(value);
}
function label(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 256;
}
function integer(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && Math.abs(value) <= 1e12;
}
function fields(value, keys) {
  return isJsonObject(value) && Object.keys(value).every((key) => keys.includes(key));
}
var TRIGGER_AUDIENCES = [
  "Everyone",
  "Subscribers",
  "VIPs",
  "Moderators",
  "Subscribers or VIPs",
  "Subscribers or Moderators",
  "VIPs or Moderators",
  "Subscribers or VIPs or Moderators",
  "Nobody"
];
var EDITABLE_COMMAND_PATTERN = /^![a-zA-Z0-9_]{1,32}$/;
var MAX_TRIGGER_COOLDOWN = 3600;
var MAX_CHEER_BITS = 1e6;
function validEditableCommand(value) {
  return typeof value === "string" && EDITABLE_COMMAND_PATTERN.test(value);
}
function validAudience(value) {
  return typeof value === "string" && TRIGGER_AUDIENCES.includes(value);
}
function validTriggerCooldown(value) {
  return integer(value) && value >= 0 && value <= MAX_TRIGGER_COOLDOWN;
}
function validCheerBits(value) {
  return integer(value) && value >= 1 && value <= MAX_CHEER_BITS;
}
function expandActions(raw, controls, seen) {
  if (!Array.isArray(raw)) return "Export actions as a static array";
  const actions = /* @__PURE__ */ new Set();
  const bindings = /* @__PURE__ */ new Set();
  const claim = (id) => {
    if (seen.has(id) || !validControlId(id)) return false;
    seen.add(id);
    return true;
  };
  for (const action of raw) {
    if (!fields(action, ["id", "label", "parameters", "bindings"]) || !validId(action.id) || !label(action.label)) {
      return "Each action needs a valid id and label, parameters and bindings";
    }
    const { id: actionId, label: actionLabel, parameters, bindings: triggers } = action;
    if (actions.has(actionId)) return "Duplicate action: " + actionId;
    actions.add(actionId);
    if (!Array.isArray(parameters) || !parameters.length || !Array.isArray(triggers) || !triggers.length) {
      return actionId + ": supply non-empty parameters and bindings";
    }
    const params = /* @__PURE__ */ new Map();
    for (const p of parameters) {
      if (!fields(p, ["id", "label", "min", "max", "default"]) || !validId(p.id) || !label(p.label)) {
        return actionId + ": expected parameter id, label, min, max and default";
      }
      if (params.has(p.id)) return actionId + ": duplicate parameter " + p.id;
      const { min, max, default: initial } = p;
      if (!integer(min) || !integer(max) || !integer(initial) || min >= max || initial < min || initial > max) {
        return actionId + "." + p.id + ": use integer min < max and a default in range";
      }
      params.set(p.id, { label: p.label, min, max, initial });
    }
    const plans = [];
    for (const b of triggers) {
      if (!isJsonObject(b) || !validId(b.id)) {
        return actionId + ": expected binding id, trigger and optional values";
      }
      if (bindings.has(b.id)) return "Duplicate binding: " + b.id;
      bindings.add(b.id);
      let kind;
      if (Object.hasOwn(b, "cheer")) kind = "cheer";
      else if (Object.hasOwn(b, "reward") && !Object.hasOwn(b, "command")) kind = "reward";
      else if (b.editable === true) kind = "editableCommand";
      else kind = "command";
      const editableReward = kind === "reward" && b.editable === true;
      const allowed = kind === "cheer" ? ["id", "cheer", "enabled", "values"] : kind === "editableCommand" ? ["id", "command", "editable", "enabled", "cooldown", "globalCooldown", "audience", "values"] : kind === "reward" ? editableReward ? ["id", "reward", "editable", "values"] : ["id", "reward", "values"] : ["id", "command", "values"];
      if (!Object.keys(b).every((key) => allowed.includes(key))) return b.id + ": invalid binding fields for " + kind;
      const values = b.values === void 0 ? {} : b.values;
      if (!isJsonObject(values) || Object.keys(values).some((key) => !params.has(key))) {
        return b.id + ": values must map declared parameter ids to integers";
      }
      if (kind === "cheer") {
        if (!validCheerBits(b.cheer)) return b.id + ": cheer must be an integer from 1 to " + MAX_CHEER_BITS;
        const enabled = b.enabled === void 0 ? true : b.enabled;
        if (typeof enabled !== "boolean") return b.id + ": enabled must be a boolean";
        plans.push({ id: b.id, kind, cheer: b.cheer, enabled, values });
      } else if (kind === "editableCommand") {
        if (!validEditableCommand(b.command)) return b.id + ": command must match !name with 1-32 letters, digits or underscores";
        const enabled = b.enabled === void 0 ? true : b.enabled;
        if (typeof enabled !== "boolean") return b.id + ": enabled must be a boolean";
        const cooldown = b.cooldown === void 0 ? 0 : b.cooldown;
        if (!validTriggerCooldown(cooldown)) return b.id + ": cooldown must be an integer from 0 to " + MAX_TRIGGER_COOLDOWN;
        const globalCooldown = b.globalCooldown === void 0 ? 0 : b.globalCooldown;
        if (!validTriggerCooldown(globalCooldown)) return b.id + ": globalCooldown must be an integer from 0 to " + MAX_TRIGGER_COOLDOWN;
        const audience = b.audience === void 0 ? "Everyone" : b.audience;
        if (!validAudience(audience)) return b.id + ": use Everyone, Nobody or one or more of Subscribers, VIPs, Moderators in that order joined with or";
        plans.push({ id: b.id, kind, command: b.command, enabled, cooldown, globalCooldown, audience, values });
      } else if (kind === "reward") {
        if (!label(b.reward)) return b.id + ": specify a reward";
        plans.push({ id: b.id, kind, reward: b.reward, editable: editableReward, values });
      } else {
        if (!label(b.command)) return b.id + ": specify a command";
        plans.push({ id: b.id, kind, command: b.command, values });
      }
    }
    let actionControls = 0;
    for (const plan of plans) {
      actionControls += params.size + (plan.kind === "editableCommand" ? 5 : plan.kind === "cheer" ? 2 : plan.kind === "reward" && plan.editable ? 2 : 0);
    }
    if (controls.length + actionControls > MAX_CONTROLS) {
      return actionId + ": controls and bound arguments together exceed " + MAX_CONTROLS;
    }
    for (const plan of plans) {
      const source = plan.kind === "cheer" ? { cheer: plan.cheer } : plan.kind === "reward" ? { reward: plan.reward } : { command: plan.command };
      for (const [key, p] of params) {
        const id = plan.id + "_" + key;
        if (!claim(id)) return "Invalid or duplicate control id: " + id;
        const value = Object.hasOwn(plan.values, key) ? plan.values[key] : p.initial;
        if (!integer(value) || value < p.min || value > p.max) {
          return id + ": expected an integer from " + p.min + " to " + p.max;
        }
        controls.push({
          id,
          kind: "slider",
          group: "ready.argument",
          label: p.label,
          min: p.min,
          max: p.max,
          step: 1,
          default: value,
          actionId,
          actionLabel,
          bindingId: plan.id,
          ...source
        });
      }
      if (plan.kind === "editableCommand") {
        const meta = { actionId, actionLabel, bindingId: plan.id, command: plan.command };
        const triggerDefs = [
          { id: plan.id + "_enabled", kind: "toggle", group: "ready.trigger", label: "Enabled", default: plan.enabled, ...meta },
          { id: plan.id + "_command", kind: "text", group: "ready.trigger", label: "Command", default: plan.command, ...meta },
          { id: plan.id + "_audience", kind: "select", group: "ready.trigger", label: "Audience", options: [...TRIGGER_AUDIENCES], default: plan.audience, ...meta },
          { id: plan.id + "_cooldown", kind: "slider", group: "ready.trigger", label: "Cooldown (seconds)", min: 0, max: MAX_TRIGGER_COOLDOWN, step: 1, default: plan.cooldown, ...meta },
          { id: plan.id + "_global_cooldown", kind: "slider", group: "ready.trigger", label: "Global cooldown (seconds)", min: 0, max: MAX_TRIGGER_COOLDOWN, step: 1, default: plan.globalCooldown, ...meta }
        ];
        for (const def of triggerDefs) {
          if (!claim(def.id)) return "Invalid or duplicate control id: " + def.id;
          controls.push(def);
        }
      } else if (plan.kind === "cheer") {
        const meta = { actionId, actionLabel, bindingId: plan.id, cheer: plan.cheer };
        const triggerDefs = [
          { id: plan.id + "_enabled", kind: "toggle", group: "ready.trigger", label: "Enabled", default: plan.enabled, ...meta },
          { id: plan.id + "_bits", kind: "slider", group: "ready.trigger", label: "Cheer bits", min: 1, max: MAX_CHEER_BITS, step: 1, default: plan.cheer, ...meta }
        ];
        for (const def of triggerDefs) {
          if (!claim(def.id)) return "Invalid or duplicate control id: " + def.id;
          controls.push(def);
        }
      } else if (plan.kind === "reward" && plan.editable) {
        const meta = { actionId, actionLabel, bindingId: plan.id, reward: plan.reward };
        const triggerDefs = [
          { id: plan.id + "_reward_id", kind: "text", group: "ready.trigger", label: "Reward ID", default: "", ...meta },
          { id: plan.id + "_reward_title", kind: "text", group: "ready.trigger", label: "Reward title", default: plan.reward, ...meta }
        ];
        for (const def of triggerDefs) {
          if (!claim(def.id)) return "Invalid or duplicate control id: " + def.id;
          controls.push(def);
        }
      }
    }
  }
}
function normalizeKind(raw) {
  if (raw === "number") return { kind: "slider", renamed: "slider" };
  if (raw === "input") return { kind: "text", renamed: "text" };
  if (CONTROL_KINDS.includes(raw)) return { kind: raw };
  return { kind: "slider" };
}
function extractControls(sf, filePath) {
  const diagnostics = [];
  const consts = collectModuleConsts(sf);
  const context2 = { consts, depth: 0 };
  let raw;
  for (const name of ["controls", "controlDefs", "default"]) {
    const expression = getNamedExport(sf, name);
    if (!expression) continue;
    const value = evaluateJson(expression, context2);
    if (value !== void 0) {
      raw = value;
      break;
    }
  }
  if (raw === void 0) {
    diagnostics.push(
      diagnostic("controls_missing", "controls.ts must export a static controls array", {
        path: filePath,
        expected: "export const controls = [{ id, kind, ... }]"
      })
    );
    return { diagnostics };
  }
  let list;
  if (Array.isArray(raw)) list = raw;
  else if (isJsonObject(raw) && Array.isArray(raw["controls"])) list = raw["controls"];
  if (!list) {
    diagnostics.push(
      diagnostic("controls_shape", "controls must be an array of control definitions", {
        path: filePath,
        expected: "ControlDef[]"
      })
    );
    return { diagnostics };
  }
  if (list.length > MAX_CONTROLS) {
    diagnostics.push(
      diagnostic("controls_size", "controls list has more than " + MAX_CONTROLS + " entries", {
        path: filePath,
        expected: "<= " + MAX_CONTROLS
      })
    );
  }
  const controls = [];
  const seen = /* @__PURE__ */ new Set();
  list.forEach((entry, index) => {
    if (!isJsonObject(entry)) {
      diagnostics.push(diagnostic("control_shape", "control definition must be an object", { path: filePath }));
      return;
    }
    const id = entry["id"];
    if (typeof id !== "string" || !validControlId(id)) {
      diagnostics.push(
        diagnostic("control_id", "control id must match " + CONTROL_ID_RULE, {
          path: filePath,
          expected: CONTROL_ID_RULE
        })
      );
      return;
    }
    if (seen.has(id)) {
      diagnostics.push(diagnostic("control_duplicate", "duplicate control id: " + id, { path: filePath }));
      return;
    }
    seen.add(id);
    const rawKind = entry["kind"];
    if (typeof rawKind !== "string") {
      diagnostics.push(
        diagnostic("control_kind", "control kind must be a string", {
          path: filePath,
          expected: CONTROL_KINDS.join(", ")
        })
      );
      return;
    }
    const { kind, renamed } = normalizeKind(rawKind);
    if (renamed) {
      diagnostics.push(
        diagnostic("control_kind_renamed", "control kind '" + rawKind + "' was read as '" + renamed + "'", {
          path: filePath,
          severity: "warning",
          expected: CONTROL_KINDS.join(", ")
        })
      );
    }
    const control = { id, kind };
    const label2 = entry["label"];
    if (typeof label2 === "string") control.label = label2;
    const group = entry["group"];
    if (group === "ready.argument") {
      diagnostics.push(diagnostic("control_group", "Declare action arguments in the actions export", { path: filePath }));
      return;
    }
    if (group === "ready.trigger") {
      diagnostics.push(diagnostic("control_group", "Declare action triggers in the actions export", { path: filePath }));
      return;
    }
    if (typeof group === "string") control.group = group;
    const defaultValue = entry["default"];
    if (defaultValue !== void 0) control.default = defaultValue;
    if (kind === "collection") {
      const { min, max } = entry;
      if (group !== "ready.setting" || !integer(min) || !integer(max) || min < 1 || min >= max || max > MAX_COLLECTION_ITEMS || !Array.isArray(defaultValue) || defaultValue.length < min || defaultValue.length > max || defaultValue.some((item) => typeof item !== "string" || !item.trim() || item.length > MAX_COLLECTION_TEXT || /[\r\n\0]/.test(item))) {
        diagnostics.push(diagnostic(
          "control_collection",
          id + ": use ready.setting, whole counts 1 <= min < max <= " + MAX_COLLECTION_ITEMS + " and a default array in range with nonblank single-line strings up to " + MAX_COLLECTION_TEXT + " characters",
          { path: filePath }
        ));
        return;
      }
      control.min = min;
      control.max = max;
    }
    if (kind === "slider") {
      const min = entry["min"];
      const max = entry["max"];
      if (typeof min !== "number" || typeof max !== "number") {
        diagnostics.push(
          diagnostic("control_bounds", "slider control needs numeric min and max", {
            path: filePath,
            expected: "min and max"
          })
        );
        return;
      }
      if (min >= max) {
        diagnostics.push(diagnostic("control_bounds", "slider control needs min < max", { path: filePath }));
        return;
      }
      control.min = min;
      control.max = max;
      const step = entry["step"];
      if (typeof step === "number") control.step = step;
    }
    if (kind === "select") {
      const options = entry["options"];
      if (!Array.isArray(options) || options.length === 0) {
        diagnostics.push(
          diagnostic("control_options", "select control needs a non-empty options array", {
            path: filePath,
            expected: "options"
          })
        );
        return;
      }
      if (options.length > MAX_CONTROL_OPTIONS) {
        diagnostics.push(
          diagnostic("control_options", "select control has more than " + MAX_CONTROL_OPTIONS + " options", {
            path: filePath,
            expected: "<= " + MAX_CONTROL_OPTIONS
          })
        );
        return;
      }
      if (options.some((option) => typeof option !== "string")) {
        diagnostics.push(diagnostic("control_options", "select options must be strings", { path: filePath }));
        return;
      }
      control.options = options;
    }
    controls.push(control);
  });
  const actions = getNamedExport(sf, "actions");
  if (actions) {
    const error = expandActions(evaluateJson(actions, context2), controls, seen);
    if (error) {
      diagnostics.push(diagnostic("action_invalid", error, { path: filePath }));
      return { diagnostics };
    }
  }
  const contract = {
    controls,
    fingerprint: fingerprint(canonicalJson(controls))
  };
  return { contract, diagnostics };
}

// src/state.ts
var STATE_SCHEMA_KEYWORDS = new Set(STATE_KEYWORDS);
var SCHEMA_TYPES = new Set(STATE_TYPES);
function validateSchemaNode(node, path, depth, diagnostics) {
  if (depth > MAX_SCHEMA_DEPTH) {
    diagnostics.push(diagnostic("state_schema_depth", "state schema is nested too deeply", { path }));
    return;
  }
  if (!isJsonObject(node)) {
    diagnostics.push(diagnostic("state_schema_shape", "state schema nodes must be objects", { path }));
    return;
  }
  for (const key of Object.keys(node)) {
    if (!STATE_SCHEMA_KEYWORDS.has(key)) {
      diagnostics.push(
        diagnostic("state_schema_keyword", "unknown state schema keyword: " + key, {
          path,
          expected: Array.from(STATE_SCHEMA_KEYWORDS).sort().join(", ")
        })
      );
    }
  }
  const type = node["type"];
  if (typeof type === "string" && !SCHEMA_TYPES.has(type)) {
    diagnostics.push(
      diagnostic("state_schema_type", "unknown schema type: " + type, {
        path,
        expected: Array.from(SCHEMA_TYPES).sort().join(", ")
      })
    );
  }
  if (type === "object" || node["properties"] !== void 0) {
    const properties = node["properties"];
    if (properties !== void 0) {
      if (!isJsonObject(properties)) {
        diagnostics.push(diagnostic("state_schema_shape", "properties must be an object", { path }));
      } else {
        const keys = Object.keys(properties);
        if (keys.length > MAX_SCHEMA_PROPERTIES) {
          diagnostics.push(
            diagnostic("state_schema_size", "state schema has more than " + MAX_SCHEMA_PROPERTIES + " properties", {
              path,
              expected: "<= " + MAX_SCHEMA_PROPERTIES
            })
          );
        }
        for (const key of keys) {
          validateSchemaNode(properties[key], path + "." + key, depth + 1, diagnostics);
        }
      }
    }
    const required = node["required"];
    if (required !== void 0) {
      if (!Array.isArray(required) || required.some((item) => typeof item !== "string")) {
        diagnostics.push(diagnostic("state_schema_shape", "required must be an array of strings", { path }));
      }
    }
    const additional = node["additionalProperties"];
    if (additional !== void 0 && additional !== false) {
      diagnostics.push(
        diagnostic("state_schema_additional", "additionalProperties must be false in generated state schemas", {
          path,
          expected: "false"
        })
      );
    }
  }
  if (type === "array") {
    const items = node["items"];
    if (items !== void 0) validateSchemaNode(items, path + "[]", depth + 1, diagnostics);
  }
  const enumeration = node["enum"];
  if (enumeration !== void 0) {
    if (!Array.isArray(enumeration)) {
      diagnostics.push(diagnostic("state_schema_shape", "enum must be an array", { path }));
    } else if (enumeration.length > MAX_ENUM_ITEMS) {
      diagnostics.push(
        diagnostic("state_schema_size", "enum has more than " + MAX_ENUM_ITEMS + " items", {
          path,
          expected: "<= " + MAX_ENUM_ITEMS
        })
      );
    }
  }
  for (const key of ["description", "title"]) {
    const value = node[key];
    if (typeof value === "string" && value.length > MAX_STRING_LENGTH) {
      diagnostics.push(diagnostic("state_schema_size", key + " is longer than the allowed length", { path }));
    }
  }
}
function extractStateContract(sf, filePath) {
  const diagnostics = [];
  const consts = collectModuleConsts(sf);
  const context2 = { consts, depth: 0 };
  let raw;
  for (const name of ["stateContract", "state", "default"]) {
    const expression = getNamedExport(sf, name);
    if (!expression) continue;
    const value = evaluateJson(expression, context2);
    if (value !== void 0) {
      raw = value;
      break;
    }
  }
  if (raw === void 0) {
    diagnostics.push(
      diagnostic("state_contract_missing", "state.ts must export a static stateContract object", {
        path: filePath,
        expected: "export const stateContract = { schema: { type: 'object', properties: {...} } }"
      })
    );
    return { diagnostics };
  }
  if (!isJsonObject(raw)) {
    diagnostics.push(diagnostic("state_contract_shape", "stateContract must be an object", { path: filePath }));
    return { diagnostics };
  }
  let schema;
  let id;
  const nested = raw["schema"];
  if (isJsonObject(nested)) {
    schema = nested;
    const nestedId = raw["id"];
    if (nestedId !== void 0) {
      if (typeof nestedId !== "string") {
        diagnostics.push(diagnostic("state_contract_id", "stateContract.id must be a string", { path: filePath }));
      } else {
        id = nestedId;
      }
    }
  } else if (raw["type"] !== void 0 || raw["properties"] !== void 0) {
    schema = raw;
  }
  if (schema === void 0) {
    diagnostics.push(
      diagnostic("state_contract_shape", "stateContract must carry a schema object", {
        path: filePath,
        expected: "stateContract.schema"
      })
    );
    return { diagnostics };
  }
  validateSchemaNode(schema, filePath, 0, diagnostics);
  const contract = {
    schema,
    fingerprint: fingerprint(canonicalJson(schema))
  };
  if (id !== void 0) contract.id = id;
  return { contract, diagnostics };
}

// src/validate.ts
function sourceOf(file) {
  const raw = normalizeText(readText(file));
  const kind = file.endsWith(".tsx") ? "tsx" : "ts";
  return { text: raw, sf: parseSource(file, raw, kind) };
}
function validateLogic(sf, filePath) {
  const diagnostics = [];
  const exported = getDefaultExport(sf);
  if (!exported) {
    diagnostics.push(
      diagnostic("logic_export_missing", "logic.ts must have a default export", {
        path: filePath,
        expected: "export default defineGoof({ name, initialState, run })"
      })
    );
    return diagnostics;
  }
  if (exported.fn) {
    diagnostics.push(
      diagnostic("logic_export_shape", "logic.ts default export must be defineGoof({...})", {
        path: filePath,
        expected: "export default defineGoof({ name, initialState, run })"
      })
    );
    return diagnostics;
  }
  const expression = exported.expression;
  if (!expression) return diagnostics;
  let call;
  if (ts7.isCallExpression(expression)) call = expression;
  else if (ts7.isParenthesizedExpression(expression) && ts7.isCallExpression(expression.expression)) call = expression.expression;
  if (!call) {
    diagnostics.push(
      diagnostic("logic_export_shape", "logic.ts default export must call defineGoof", {
        path: filePath,
        expected: "export default defineGoof({ name, initialState, run })"
      })
    );
    return diagnostics;
  }
  const callee = call.expression;
  const calleeName = ts7.isIdentifier(callee) ? callee.text : void 0;
  if (calleeName !== "defineGoof") {
    diagnostics.push(
      diagnostic("logic_factory", "logic.ts default export must call defineGoof", {
        path: filePath,
        expected: "defineGoof"
      })
    );
  }
  const argument = call.arguments[0];
  if (!argument || !ts7.isObjectLiteralExpression(argument)) {
    diagnostics.push(
      diagnostic("logic_argument", "defineGoof needs one object literal argument", {
        path: filePath,
        expected: "{ name, initialState, run }"
      })
    );
    return diagnostics;
  }
  const properties = /* @__PURE__ */ new Map();
  for (const property of argument.properties) {
    if (ts7.isPropertyAssignment(property)) {
      const name = property.name;
      const key = ts7.isIdentifier(name) || ts7.isStringLiteral(name) ? name.text : void 0;
      if (!key) continue;
      properties.set(key, property.initializer);
      continue;
    }
    if (ts7.isMethodDeclaration(property) && ts7.isIdentifier(property.name)) {
      properties.set(property.name.text, property);
    }
  }
  const nameExpression = properties.get("name");
  if (!nameExpression) {
    diagnostics.push(
      diagnostic("logic_name_missing", "defineGoof requires a name", { path: filePath, expected: "name" })
    );
  } else if (!ts7.isStringLiteral(nameExpression)) {
    diagnostics.push(diagnostic("logic_name_literal", "defineGoof name must be a string literal", { path: filePath }));
  }
  const initialState = properties.get("initialState");
  if (!initialState) {
    diagnostics.push(
      diagnostic("logic_initial_state_missing", "defineGoof requires initialState", {
        path: filePath,
        expected: "initialState"
      })
    );
  } else if (!ts7.isObjectLiteralExpression(initialState)) {
    diagnostics.push(
      diagnostic("logic_initial_state_shape", "defineGoof initialState must be an object literal", {
        path: filePath,
        expected: "{ ... }"
      })
    );
  }
  const run = properties.get("run");
  if (!run) {
    diagnostics.push(
      diagnostic("logic_run_missing", "defineGoof requires a run function", { path: filePath, expected: "run" })
    );
  } else if (!ts7.isArrowFunction(run) && !ts7.isFunctionExpression(run) && !ts7.isMethodDeclaration(run)) {
    diagnostics.push(
      diagnostic("logic_run_shape", "defineGoof run must be a function expression", {
        path: filePath,
        expected: "async run(ctx) { ... }"
      })
    );
  }
  let importsDefineGoof = false;
  for (const statement of sf.statements) {
    if (!ts7.isImportDeclaration(statement)) continue;
    if (!ts7.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== "@goofs/goof-sdk") continue;
    const clause = statement.importClause;
    if (!clause) continue;
    if (clause.name?.text === "defineGoof") importsDefineGoof = true;
    const bindings = clause.namedBindings;
    if (bindings && ts7.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (element.name.text === "defineGoof") importsDefineGoof = true;
      }
    }
  }
  if (!importsDefineGoof) {
    diagnostics.push(
      diagnostic("logic_import_missing", "logic.ts must import defineGoof from @goofs/goof-sdk", {
        path: filePath,
        expected: "import { defineGoof } from '@goofs/goof-sdk'"
      })
    );
  }
  return diagnostics;
}
function validateView(sf, filePath) {
  const diagnostics = [];
  const exported = getDefaultExport(sf);
  if (!exported) {
    diagnostics.push(
      diagnostic("view_export_missing", "view.tsx must have a default export", {
        path: filePath,
        expected: "export default function View(props) { ... }"
      })
    );
    return diagnostics;
  }
  if (exported.fn) return diagnostics;
  const expression = exported.expression;
  if (!expression) {
    diagnostics.push(diagnostic("view_export_shape", "view.tsx default export must be a component", { path: filePath }));
    return diagnostics;
  }
  if (ts7.isArrowFunction(expression) || ts7.isFunctionExpression(expression)) return diagnostics;
  if (ts7.isIdentifier(expression)) {
    const consts = collectModuleConsts(sf);
    const resolved = consts.get(expression.text);
    if (resolved && (ts7.isArrowFunction(resolved) || ts7.isFunctionExpression(resolved))) return diagnostics;
  }
  diagnostics.push(
    diagnostic("view_export_shape", "view.tsx default export must be a React component", {
      path: filePath,
      expected: "export default function View(props) { ... }"
    })
  );
  return diagnostics;
}
function fileFingerprint(file) {
  if (!file || !fileExists(file)) return void 0;
  return fingerprint(normalizeText(readText(file)));
}
function validateGoof(dir) {
  const diagnostics = [];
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
      diagnostics
    };
  }
  const files = goof.files;
  let stateContract = null;
  let controlsContract = null;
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
  let panel = null;
  if (files.panel && fileExists(files.panel)) {
    const compiled = compilePanelFile(files.panel, dir);
    diagnostics.push(...compiled.diagnostics);
    if (compiled.tree) {
      panel = { tree: compiled.tree, capabilities: compiled.capabilities };
    }
  }
  const fingerprints = {
    state: stateContract?.fingerprint ?? "",
    controls: controlsContract?.fingerprint ?? "",
    logic: fileFingerprint(files.logic) ?? "",
    view: fileFingerprint(files.view) ?? "",
    goof: ""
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
      test: fingerprints.test ?? ""
    })
  );
  return {
    ok: !hasErrors(diagnostics),
    dir,
    manifest: goof.manifest,
    fingerprints,
    stateContract,
    controlsContract,
    panel,
    diagnostics
  };
}

// src/dispatch.ts
var HARNESS_VERSION = "0.1.0";
function requireString(params, key) {
  const value = params[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SidecarError("bad_request", "params." + key + " must be a non-empty string", { expected: key });
  }
  return value;
}
function optionalObject(params, key) {
  const value = params[key];
  if (value === void 0 || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new SidecarError("bad_request", "params." + key + " must be an object", { expected: key });
  }
  return value;
}
var ping = async (_params, context2) => {
  context2.progress("ping", "sidecar is alive", 100);
  return {
    pong: true,
    version: HARNESS_VERSION,
    methods: Object.keys(METHODS).sort()
  };
};
var validateGoofMethod = async (params) => {
  const dir = resolveDir(requireString(params, "dir"));
  return validateGoof(dir);
};
var bundleLogicMethod = async (params, context2) => {
  const dir = resolveDir(requireString(params, "dir"));
  const options = optionalObject(params, "options");
  context2.progress("bundle", "bundling logic", 10);
  const result = await bundleLogic(dir, { paths: options }, context2.signal);
  context2.progress("bundle", "logic bundle ready", 100);
  return result;
};
var bundleViewMethod = async (params, context2) => {
  const dir = resolveDir(requireString(params, "dir"));
  const options = optionalObject(params, "options");
  context2.progress("bundle", "bundling view", 10);
  const result = await bundleView(dir, { paths: options }, context2.signal);
  context2.progress("bundle", "view bundle ready", 100);
  return result;
};
var compilePanelMethod = async (params) => {
  const dir = resolveDir(requireString(params, "dir"));
  const loaded = loadGoof(dir);
  if (!loaded.goof) {
    throw new SidecarError("invalid_manifest", "goof.json is missing or invalid", { path: dir });
  }
  const panelFile = loaded.goof.files.panel;
  if (!panelFile) {
    throw new SidecarError("missing_file", "the goof declares no panel file", {
      path: dir,
      expected: "panel.tsx"
    });
  }
  const compiled = compilePanelFile(panelFile, dir);
  return {
    ok: compiled.diagnostics.every((item) => item.severity !== "error"),
    tree: compiled.tree,
    capabilities: compiled.capabilities,
    diagnostics: compiled.diagnostics
  };
};
var typecheckMethod = async (params) => {
  const dir = resolveDir(requireString(params, "dir"));
  const options = optionalObject(params, "options");
  return typecheckGoof(dir, { paths: options });
};
var lintMethod = async (params) => {
  const dir = resolveDir(requireString(params, "dir"));
  const options = optionalObject(params, "options");
  return lintGoof(dir, { files: Array.isArray(options["files"]) ? options["files"] : void 0 });
};
var generateDraftMethod = async (params) => {
  const id = requireString(params, "id");
  const result = generateDraft({
    id,
    name: typeof params["name"] === "string" ? params["name"] : void 0,
    description: typeof params["description"] === "string" ? params["description"] : void 0,
    version: typeof params["version"] === "string" ? params["version"] : void 0,
    author: typeof params["author"] === "string" ? params["author"] : void 0,
    license: typeof params["license"] === "string" ? params["license"] : void 0,
    permissions: Array.isArray(params["permissions"]) ? params["permissions"] : void 0,
    integrations: Array.isArray(params["integrations"]) ? params["integrations"] : void 0
  });
  return result;
};
var METHODS = {
  ping,
  validateGoof: validateGoofMethod,
  bundleLogic: bundleLogicMethod,
  bundleView: bundleViewMethod,
  compilePanel: compilePanelMethod,
  typecheck: typecheckMethod,
  lint: lintMethod,
  generateDraft: generateDraftMethod
};

// src/log.ts
function formatField(value) {
  if (typeof value === "string") return value.includes(" ") ? JSON.stringify(value) : value;
  if (value === void 0) return "undefined";
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
function createLogger(correlationId) {
  return {
    log(level, message, fields2) {
      const parts = ["[" + correlationId + "]", level.toUpperCase(), message];
      if (fields2) {
        for (const key of Object.keys(fields2).sort()) parts.push(key + "=" + formatField(fields2[key]));
      }
      process.stderr.write(parts.join(" ") + "\n");
    }
  };
}

// src/sidecar.ts
var MAX_LINE_BYTES = 16 * 1024 * 1024;
var SHUTDOWN_GRACE_MS = 3e4;
var inflight = /* @__PURE__ */ new Map();
var pending = /* @__PURE__ */ new Set();
var pendingWrites = [];
var correlation = 0;
var closing = false;
function send(message) {
  const line = JSON.stringify(message) + "\n";
  const written = new Promise((resolve6) => {
    process.stdout.write(line, () => resolve6());
  });
  pendingWrites.push(written);
  void written.then(() => {
    const index = pendingWrites.indexOf(written);
    if (index >= 0) pendingWrites.splice(index, 1);
  });
}
function reportError(id, error, logRef) {
  send({ id, ok: false, error: asRpcError(error, logRef) });
}
async function runRequest(message) {
  const id = message["id"] ?? null;
  const method = message["method"];
  const key = String(id);
  correlation += 1;
  const logRef = "sc-" + String(correlation);
  const log = createLogger(logRef);
  const controller = new AbortController();
  inflight.set(key, controller);
  const context2 = {
    id,
    signal: controller.signal,
    progress: (stage, text, percent) => {
      send({ id, stage, message: text, percent });
    },
    log
  };
  try {
    if (typeof method !== "string") {
      throw new SidecarError("bad_request", "request method must be a string", { expected: "method" });
    }
    const handler = METHODS[method];
    if (!handler) {
      throw new SidecarError("unsupported", "unknown method: " + method, {
        expected: Object.keys(METHODS).sort().join(", ")
      });
    }
    const params = message["params"];
    if (params !== void 0 && (typeof params !== "object" || params === null || Array.isArray(params))) {
      throw new SidecarError("bad_request", "request params must be an object", { expected: "params" });
    }
    log.log("info", "request", { method });
    const value = await handler(params ?? {}, context2);
    send({ id, ok: true, value });
  } catch (error) {
    log.log("error", "request failed", { method: String(method) });
    reportError(id, error, logRef);
  } finally {
    inflight.delete(key);
  }
}
function runCancel(message) {
  const id = message["id"];
  const controller = inflight.get(String(id));
  if (!controller) return;
  controller.abort();
}
function handleLine(line) {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  if (Buffer.byteLength(trimmed, "utf8") > MAX_LINE_BYTES) {
    reportError(null, new SidecarError("bad_request", "request line exceeds the sidecar line budget"));
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    reportError(null, new SidecarError("bad_request", "request line is not valid JSON"));
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    reportError(null, new SidecarError("bad_request", "request must be a JSON object"));
    return;
  }
  const message = parsed;
  if (typeof message["method"] === "string") {
    if (message["method"] === "cancel") {
      runCancel(message);
      return;
    }
    const running = runRequest(message);
    pending.add(running);
    void running.then(() => pending.delete(running));
    return;
  }
  if (message["id"] !== void 0) {
    runCancel(message);
    return;
  }
  reportError(null, new SidecarError("bad_request", "request needs a method and an id"));
}
async function shutdown() {
  if (closing) return;
  closing = true;
  const timer = setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS);
  timer.unref?.();
  await Promise.allSettled(Array.from(pending));
  await Promise.allSettled(pendingWrites.slice());
  esbuild2.stop();
  process.exit(0);
}
function main() {
  const reader = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  reader.on("line", (line) => handleLine(line));
  reader.on("close", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
}
main();
