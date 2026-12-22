import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import ts from "typescript";

import { parseSource } from "./ast";
import { bundleWithEsbuild, relativeSpecifier } from "./bundle";
import { SidecarError } from "./errors";
import { fingerprint, sha256 } from "./hash";
import { workspaceResolverPlugin } from "./esbuildResolve";
import { loadGoof } from "./manifest";
import { fileExists, normalizeText, readText } from "./paths";
import { environmentOverrides, resolveWorkspace, type PathOverrides } from "./resolve";

export interface BundleViewOptions {
  paths?: PathOverrides;
  minify?: boolean;
}

export const MAX_VIEW_BUNDLE_BYTES = 512 * 1024;
const MAX_VIEW_ASSET_BYTES = 8 * 1024 * 1024;

export interface ViewAsset {
  path: string;
  bytes: number;
  sha256: string;
  mediaType: string;
}

export interface ViewManifest {
  entry: string;
  bundleSha256: string;
  bundleBytes: number;
  usedPrimitives: string[];
  usedStatePaths: string[];
  usedAssets: string[];
  usedAudioCues: string[];
  primitivesFingerprint: string;
}

export interface BundleViewResult {
  code: string;
  hash: string;
  bytes: number;
  assets: ViewAsset[];
  manifest: ViewManifest;
  warnings: string[];
}

const MEDIA_TYPES: Record<string, string> = {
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
  ".otf": "font/otf",
};

const ASSET_EXTENSIONS = new Set(Object.keys(MEDIA_TYPES));

const VIEW_ENTRY = `import * as React from "react";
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

function collectLocalFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry === "node_modules" || entry.startsWith(".")) continue;
      const full = join(current, entry);
      let stats;
      try {
        stats = statSync(full);
      } catch {
        continue;
      }
      if (stats.isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(dir);
  return out;
}

function collectImports(sf: ts.SourceFile): { specifier: string; names: string[] }[] {
  const out: { specifier: string; names: string[] }[] = [];
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const names: string[] = [];
    const clause = statement.importClause;
    if (clause) {
      if (clause.name) names.push("default");
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) names.push(element.name.text);
      } else if (bindings && ts.isNamespaceImport(bindings)) {
        names.push("*" + bindings.name.text);
      }
    }
    out.push({ specifier: statement.moduleSpecifier.text, names });
  }
  return out;
}

function isNodeModulesPath(file: string): boolean {
  return file.includes("/node_modules/") || file.includes("\\node_modules\\");
}

export async function bundleView(
  dir: string,
  options: BundleViewOptions = {},
  signal: AbortSignal,
): Promise<BundleViewResult> {
  // esbuild resolves the working directory before reporting relative metafile inputs.
  dir = realpathSync(dir);
  const loaded = loadGoof(dir);
  const goof = loaded.goof;
  if (!goof) {
    throw new SidecarError("invalid_manifest", "goof.json is missing or invalid", { path: dir });
  }
  const viewFile = goof.files.view;

  const overrides = { ...environmentOverrides(), ...(options.paths ?? {}) };
  const workspace = resolveWorkspace(dir, overrides);

  if (!workspace.react) {
    throw new SidecarError("missing_dependency", "react could not be resolved for the view bundle", {
      path: viewFile,
      expected: "react",
    });
  }
  if (!workspace.reactDomClient) {
    throw new SidecarError("missing_dependency", "react-dom/client could not be resolved for the view bundle", {
      path: viewFile,
      expected: "react-dom/client",
    });
  }

  const primitivesImport = workspace.primitives
    ? 'import * as primitives from "' + relativeSpecifier(dirname(viewFile), workspace.primitives.entry) + '";'
    : "";
  const primitivesRef = workspace.primitives ? "primitives.mountView" : "undefined";

  const entry = VIEW_ENTRY.replace("__GOOF_VIEW__", relativeSpecifier(dirname(viewFile), viewFile))
    .replace("__GOOF_PRIMITIVES_IMPORT__", primitivesImport)
    .replace("__GOOF_PRIMITIVES__", primitivesRef);

  const outcome = await bundleWithEsbuild(
    {
      stdin: { contents: entry, resolveDir: dirname(viewFile), loader: "tsx", sourcefile: "goofs-harness://view-entry.tsx" },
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
      define: { "process.env.NODE_ENV": '"production"' },
    },
    signal,
  );

  if (outcome.bytes > MAX_VIEW_BUNDLE_BYTES) {
    throw new SidecarError("bundle_failed", "view bundle exceeds the 512 KiB budget", {
      path: viewFile,
      expected: "<= " + MAX_VIEW_BUNDLE_BYTES + " bytes",
    });
  }

  const localInputs = outcome.inputs
    .filter((file) => !isNodeModulesPath(file) && !file.includes("goofs-harness:"))
    .map((file) => (isAbsolute(file) ? file : resolve(dir, file)));
  const usedPrimitives = new Set<string>();
  const usedStatePaths = new Set<string>();
  const usedAudioCues = new Set<string>();
  const assetCandidates = new Set<string>();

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
        assetCandidates.add(resolve(dirname(input), entryImport.specifier));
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
        path: input,
      });
    }
    if (/https?:\/\//.test(text) && !/https?:\/\/127\.0\.0\.1|https?:\/\/localhost/.test(text)) {
      throw new SidecarError("bundle_failed", "view source references a remote URL: " + input, { path: input });
    }
  }

  const assets: ViewAsset[] = [];
  const readAsset = (file: string): Buffer => {
    const bytes = readFileSync(file);
    if (bytes.byteLength > MAX_VIEW_ASSET_BYTES) {
      throw new SidecarError("bundle_failed", "view asset exceeds the 8 MiB budget", {
        path: file,
      });
    }
    return bytes;
  };
  const assetsDir = resolve(dir, "assets");
  for (const file of collectLocalFiles(assetsDir)) {
    const extension = extensionOf(file);
    if (!ASSET_EXTENSIONS.has(extension)) continue;
    const contents = readAsset(file);
    assets.push({
      path: relative(dir, file).split("\\").join("/"),
      bytes: contents.byteLength,
      sha256: sha256(contents),
      mediaType: MEDIA_TYPES[extension] ?? "application/octet-stream",
    });
  }
  for (const candidate of assetCandidates) {
    if (!fileExists(candidate)) continue;
    const extension = extensionOf(candidate);
    if (!ASSET_EXTENSIONS.has(extension)) continue;
    const path = relative(dir, candidate).split("\\").join("/");
    if (assets.some((asset) => asset.path === path)) continue;
    const contents = readAsset(candidate);
    assets.push({
      path,
      bytes: contents.byteLength,
      sha256: sha256(contents),
      mediaType: MEDIA_TYPES[extension] ?? "application/octet-stream",
    });
  }
  assets.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const primitivesFingerprint = fingerprint(
    JSON.stringify(Array.from(usedPrimitives).sort()) + "|" + (workspace.primitives?.entry ?? "none"),
  );

  const manifest: ViewManifest = {
    entry: relative(dir, viewFile).split("\\").join("/"),
    bundleSha256: fingerprint(outcome.code),
    bundleBytes: outcome.bytes,
    usedPrimitives: Array.from(usedPrimitives).sort(),
    usedStatePaths: Array.from(usedStatePaths).sort(),
    usedAssets: assets.map((asset) => asset.path),
    usedAudioCues: Array.from(usedAudioCues).sort(),
    primitivesFingerprint,
  };

  return {
    code: outcome.code,
    hash: fingerprint(outcome.code),
    bytes: outcome.bytes,
    assets,
    manifest,
    warnings: outcome.warnings,
  };
}

function extensionOf(path: string): string {
  const index = path.lastIndexOf(".");
  if (index < 0) return "";
  return path.slice(index).toLowerCase();
}
