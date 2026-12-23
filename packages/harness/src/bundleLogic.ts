import { dirname } from "node:path";
import ts from "typescript";

import { parseSource } from "./ast";
import { bundleWithEsbuild, relativeSpecifier } from "./bundle";
import { SidecarError } from "./errors";
import { fingerprint } from "./hash";
import { workspaceResolverPlugin } from "./esbuildResolve";
import { loadGoof } from "./manifest";
import { normalizeText, readText } from "./paths";
import { environmentOverrides, resolveWorkspace, type PathOverrides } from "./resolve";

export interface BundleLogicOptions {
  paths?: PathOverrides;
}

export interface BundleLogicResult {
  code: string;
  fingerprint: string;
  bytes: number;
  warnings: string[];
}

const LOGIC_ENTRY = `import goof from "__GOOF_LOGIC__";
const source = goof && typeof goof === "object" && "goof" in goof ? (goof as any).goof : goof;
(globalThis as any).__goofsLogic = {
  name: source?.name,
  initialState: source?.initialState,
  run: source?.run,
};
`;

function importsSdk(sf: ts.SourceFile): boolean {
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier === "@goofs/goof-sdk" || specifier.startsWith("@goofs/goof-sdk/")) return true;
  }
  return false;
}

export async function bundleLogic(
  dir: string,
  options: BundleLogicOptions = {},
  signal: AbortSignal,
): Promise<BundleLogicResult> {
  const loaded = loadGoof(dir);
  const goof = loaded.goof;
  if (!goof) {
    throw new SidecarError("invalid_manifest", "goof.json is missing or invalid", { path: dir });
  }
  const logicFile = goof.files.logic;
  const source = normalizeText(readText(logicFile));
  const sf = parseSource(logicFile, source, "ts");

  const overrides = { ...environmentOverrides(), ...(options.paths ?? {}) };
  const workspace = resolveWorkspace(dir, overrides);

  if (importsSdk(sf) && !workspace.sdk) {
    throw new SidecarError("missing_dependency", "@goofs/goof-sdk could not be resolved", {
      path: logicFile,
      expected: "@goofs/goof-sdk",
    });
  }

  const entry = LOGIC_ENTRY.replace("__GOOF_LOGIC__", relativeSpecifier(dirname(logicFile), logicFile));

  const outcome = await bundleWithEsbuild(
    {
      stdin: { contents: entry, resolveDir: dirname(logicFile), loader: "ts", sourcefile: "goofs-harness://logic-entry.ts" },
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
      define: { "process.env.NODE_ENV": '"production"' },
    },
    signal,
  );

  if (/\bimport\s*\(/.test(outcome.code) || /\brequire\s*\(/.test(outcome.code)) {
    throw new SidecarError("bundle_failed", "bundled logic still contains a dynamic import or require call", {
      path: logicFile,
    });
  }

  return {
    code: outcome.code,
    fingerprint: fingerprint(outcome.code),
    bytes: outcome.bytes,
    warnings: outcome.warnings,
  };
}
