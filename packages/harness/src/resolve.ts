import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { fileExists } from "./paths";

export interface PackageResolution {
  dir: string;
  entry: string;
  types?: string;
  name?: string;
  manifest?: Record<string, unknown>;
}

export interface WorkspacePaths {
  root?: string;
  sdk?: PackageResolution;
  primitives?: PackageResolution;
  react?: PackageResolution;
  reactDom?: PackageResolution;
  reactDomClient?: PackageResolution;
  reactTypes?: PackageResolution;
  reactDomTypes?: PackageResolution;
  reactJsxRuntimeTypes?: PackageResolution;
}

export interface PathOverrides {
  root?: string;
  sdk?: string;
  primitives?: string;
  react?: string;
  reactDomClient?: string;
  reactTypes?: string;
}

const RUNTIME_CONDITIONS = ["import", "browser", "default", "node", "require", "react-server"];
const TYPES_CONDITIONS = ["types", "import", "default", "node", "require"];

function readJson(path: string): Record<string, unknown> | undefined {
  if (!fileExists(path)) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function findWorkspaceRoot(start: string): string | undefined {
  let current = resolve(start);
  for (;;) {
    if (existsSync(join(current, "pnpm-workspace.yaml"))) return current;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

function pickConditional(node: unknown, conditions: readonly string[]): string | undefined {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || Array.isArray(node)) return undefined;
  const record = node as Record<string, unknown>;
  for (const condition of conditions) {
    if (!(condition in record)) continue;
    const picked = pickConditional(record[condition], conditions);
    if (picked) return picked;
  }
  return undefined;
}

function exportsFor(manifest: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!manifest) return undefined;
  const field = manifest["exports"];
  if (!field || typeof field !== "object" || Array.isArray(field)) return undefined;
  return field as Record<string, unknown>;
}

function exportTarget(
  manifest: Record<string, unknown>,
  subpath: string,
  conditions: readonly string[],
): string | undefined {
  const field = manifest["exports"];
  if (typeof field === "string") return subpath === "" ? field : undefined;
  const map = exportsFor(manifest);
  if (!map) return undefined;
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
    return undefined;
  }
  if (!Object.keys(map).some((entry) => entry.startsWith("."))) {
    return pickConditional(field, conditions);
  }
  return undefined;
}

function resolveFileCandidate(dir: string, candidate: string): string | undefined {
  const absolute = resolve(dir, candidate);
  return fileExists(absolute) ? absolute : undefined;
}

function runtimeTarget(manifest: Record<string, unknown> | undefined, dir: string, subpath: string): string | undefined {
  if (manifest) {
    const target = exportTarget(manifest, subpath, RUNTIME_CONDITIONS);
    if (target) {
      const resolved = resolve(dir, target);
      if (fileExists(resolved)) return resolved;
    }
    if (subpath === "") {
      for (const field of ["module", "main"]) {
        const value = manifest[field];
        if (typeof value !== "string" || value.length === 0) continue;
        const resolved = resolve(dir, value);
        if (fileExists(resolved)) return resolved;
      }
    }
  }
  if (subpath === "") {
    for (const candidate of ["src/index.ts", "src/index.tsx", "index.ts", "index.tsx", "index.js", "index.mjs"]) {
      const hit = resolveFileCandidate(dir, candidate);
      if (hit) return hit;
    }
    return undefined;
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
    subpath + "/index.tsx",
  ]) {
    const hit = resolveFileCandidate(dir, candidate);
    if (hit) return hit;
  }
  return undefined;
}

function typesTarget(manifest: Record<string, unknown> | undefined, dir: string, subpath: string): string | undefined {
  if (!manifest) return undefined;
  const target = exportTarget(manifest, subpath, TYPES_CONDITIONS);
  if (target) {
    const resolved = resolve(dir, target);
    if (fileExists(resolved)) return resolved;
  }
  if (subpath !== "") return undefined;
  for (const field of ["types", "typings"]) {
    const value = manifest[field];
    if (typeof value !== "string" || value.length === 0) continue;
    const resolved = resolve(dir, value);
    if (fileExists(resolved)) return resolved;
  }
  return undefined;
}

function resolutionFor(
  manifest: Record<string, unknown> | undefined,
  dir: string,
  subpath: string,
  name?: string,
): PackageResolution | undefined {
  const entry = runtimeTarget(manifest, dir, subpath) ?? typesTarget(manifest, dir, subpath);
  if (!entry) return undefined;
  const types = typesTarget(manifest, dir, subpath) ?? (/\.(?:d\.)?[cm]?tsx?$/.test(entry) ? entry : undefined);
  const out: PackageResolution = { dir, entry };
  if (types) out.types = types;
  if (name) out.name = name;
  if (manifest) out.manifest = manifest;
  return out;
}

function splitPackageName(name: string): { packageName: string; subpath?: string } {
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

function packageResolution(pkgDir: string): PackageResolution | undefined {
  const manifest = readJson(join(pkgDir, "package.json"));
  if (!manifest) return undefined;
  const name = typeof manifest["name"] === "string" ? manifest["name"] : undefined;
  return resolutionFor(manifest, pkgDir, "", name);
}

function findPackageIn(baseDir: string, name: string): PackageResolution | undefined {
  const { packageName, subpath = "" } = splitPackageName(name);
  let current = resolve(baseDir);
  for (;;) {
    const dir = join(current, "node_modules", packageName);
    const manifest = readJson(join(dir, "package.json"));
    if (manifest) {
      const resolution = resolutionFor(manifest, dir, subpath, packageName);
      if (resolution) return resolution;
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

export function findPackage(baseDir: string, name: string): PackageResolution | undefined {
  return findPackageIn(baseDir, name);
}

function manifestForDirectory(dir: string, expectedName?: string): { manifest?: Record<string, unknown>; dir: string } {
  let current = resolve(dir);
  for (;;) {
    const manifest = readJson(join(current, "package.json"));
    if (manifest) {
      const name = typeof manifest["name"] === "string" ? manifest["name"] : undefined;
      if (!expectedName || !name || name === expectedName) return { manifest, dir: current };
      if (expectedName) return { dir: current };
    }
    const parent = dirname(current);
    if (parent === current) return { dir: resolve(dir) };
    current = parent;
  }
}

export function findWorkspacePackage(root: string | undefined, name: string): PackageResolution | undefined {
  if (!root) return undefined;
  const direct = join(root, "packages", name.split("/").pop() ?? name);
  const directManifest = readJson(join(direct, "package.json"));
  if (directManifest && directManifest["name"] === name) {
    const resolution = packageResolution(direct);
    if (resolution) return resolution;
  }
  let entries: string[];
  try {
    entries = readdirSync(join(root, "packages")).sort();
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    const dir = join(root, "packages", entry);
    const manifest = readJson(join(dir, "package.json"));
    if (!manifest || manifest["name"] !== name) continue;
    const resolution = packageResolution(dir);
    if (resolution) return resolution;
  }
  return undefined;
}

function overridePackage(path: string, expectedName: string, subpath = ""): PackageResolution | undefined {
  const absolute = resolve(path);
  if (!existsSync(absolute)) return undefined;
  let isDir = false;
  try {
    isDir = statSync(absolute).isDirectory();
  } catch {
    return undefined;
  }
  if (isDir) {
    const manifest = readJson(join(absolute, "package.json"));
    const resolution = resolutionFor(manifest, absolute, subpath, expectedName);
    if (resolution) return resolution;
    return packageResolution(absolute);
  }
  const parent = dirname(absolute);
  const found = manifestForDirectory(parent, expectedName);
  const manifest = found.manifest;
  const dir = manifest ? found.dir : parent;
  const types = manifest ? typesTarget(manifest, dir, subpath) : undefined;
  const out: PackageResolution = { dir, entry: absolute, name: expectedName };
  if (types) out.types = types;
  if (manifest) out.manifest = manifest;
  return out;
}

function subpathResolution(base: PackageResolution, subpath: string): PackageResolution | undefined {
  const resolution = resolutionFor(base.manifest, base.dir, subpath, base.name);
  if (resolution) return resolution;
  const entry = runtimeTarget(undefined, base.dir, subpath);
  if (!entry) return undefined;
  return { dir: base.dir, entry, name: base.name };
}

export function resolvePackageSpecifier(workspace: WorkspacePaths, specifier: string): PackageResolution | undefined {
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
  return undefined;
}

function rootFromSubpath(resolution: PackageResolution | undefined): PackageResolution | undefined {
  if (!resolution || !resolution.manifest) return undefined;
  const root = resolutionFor(resolution.manifest, resolution.dir, "", resolution.name);
  return root;
}

function withSubpath(
  base: PackageResolution | undefined,
  specifier: string,
  subpath: string,
): PackageResolution | undefined {
  if (!base) return undefined;
  if (!subpath) return base;
  return subpathResolution(base, subpath);
}

export function resolveWorkspace(goofDir: string, overrides: PathOverrides = {}): WorkspacePaths {
  const out: WorkspacePaths = {};
  const root = overrides.root ? resolve(overrides.root) : (findWorkspaceRoot(goofDir) ?? findWorkspaceRoot(process.cwd()));
  if (root) out.root = root;

  const find = (name: string): PackageResolution | undefined => {
    const fromGoof = findPackageIn(goofDir, name);
    if (fromGoof) return fromGoof;
    if (root) {
      const fromRoot = findPackageIn(root, name);
      if (fromRoot) return fromRoot;
    }
    return findWorkspacePackage(root, name);
  };

  out.sdk =
    (overrides.sdk ? overridePackage(overrides.sdk, "@goofs/goof-sdk") : undefined) ??
    find("@goofs/goof-sdk");

  out.primitives =
    (overrides.primitives ? overridePackage(overrides.primitives, "@goofs/overlay-primitives") : undefined) ??
    find("@goofs/overlay-primitives");

  out.react = (overrides.react ? overridePackage(overrides.react, "react") : undefined) ?? find("react");

  const reactDomOverride = overrides.reactDomClient
    ? overridePackage(overrides.reactDomClient, "react-dom", "client")
    : undefined;
  out.reactDom = find("react-dom") ?? rootFromSubpath(reactDomOverride);
  out.reactDomClient = reactDomOverride ?? (out.reactDom ? subpathResolution(out.reactDom, "client") : find("react-dom/client"));

  out.reactTypes = (overrides.reactTypes ? overridePackage(overrides.reactTypes, "@types/react") : undefined) ?? find("@types/react");
  out.reactDomTypes = find("@types/react-dom");

  if (out.reactTypes) {
    const jsxRuntime = typesTarget(out.reactTypes.manifest, out.reactTypes.dir, "jsx-runtime");
    if (jsxRuntime) {
      out.reactJsxRuntimeTypes = { dir: out.reactTypes.dir, entry: jsxRuntime, name: "@types/react" };
    }
  }

  return out;
}

function addSourcePackagePaths(paths: Record<string, string[]>, prefix: string, pkg: PackageResolution): void {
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

function addTypesPackagePaths(paths: Record<string, string[]>, prefix: string, pkg: PackageResolution): void {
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

export function typescriptPaths(workspace: WorkspacePaths): Record<string, string[]> {
  const paths: Record<string, string[]> = {};
  if (workspace.sdk) addSourcePackagePaths(paths, "@goofs/goof-sdk", workspace.sdk);
  if (workspace.primitives) addSourcePackagePaths(paths, "@goofs/overlay-primitives", workspace.primitives);
  if (workspace.reactTypes) addTypesPackagePaths(paths, "react", workspace.reactTypes);
  if (workspace.reactDomTypes) addTypesPackagePaths(paths, "react-dom", workspace.reactDomTypes);
  return paths;
}

export function environmentOverrides(): PathOverrides {
  const env = process.env;
  const out: PathOverrides = {};
  if (env["GOOFS_WORKSPACE_ROOT"]) out.root = env["GOOFS_WORKSPACE_ROOT"];
  if (env["GOOFS_SDK_PATH"]) out.sdk = env["GOOFS_SDK_PATH"];
  if (env["GOOFS_PRIMITIVES_PATH"]) out.primitives = env["GOOFS_PRIMITIVES_PATH"];
  if (env["GOOFS_REACT_PATH"]) out.react = env["GOOFS_REACT_PATH"];
  if (env["GOOFS_REACT_DOM_PATH"]) out.reactDomClient = env["GOOFS_REACT_DOM_PATH"];
  return out;
}
