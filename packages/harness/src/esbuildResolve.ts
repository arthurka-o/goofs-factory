import type * as esbuild from "esbuild";

import { resolvePackageSpecifier, type WorkspacePaths } from "./resolve";

const BARE_SPECIFIER = /^[^./#]/;

/** Resolves workspace packages and their export subpaths without turning file entries into directory prefixes. */
export function workspaceResolverPlugin(workspace: WorkspacePaths): esbuild.Plugin {
  return {
    name: "goofs-workspace-resolver",
    setup(build) {
      build.onResolve({ filter: BARE_SPECIFIER }, (args) => {
        if (args.kind === "entry-point") return undefined;
        const resolved = resolvePackageSpecifier(workspace, args.path);
        if (!resolved) return undefined;
        return { path: resolved.entry };
      });
    },
  };
}
