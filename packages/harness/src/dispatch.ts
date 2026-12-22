import { bundleLogic } from "./bundleLogic";
import { bundleView } from "./bundleView";
import { compilePanelFile } from "./compilePanel";
import { generateDraft } from "./generateDraft";
import { SidecarError } from "./errors";
import { lintGoof } from "./lint";
import type { Logger } from "./log";
import { loadGoof } from "./manifest";
import { resolveDir } from "./paths";
import { typecheckGoof } from "./typecheck";
import { validateGoof } from "./validate";

export const HARNESS_VERSION = "0.1.0";

export interface RequestContext {
  id: string | number | null;
  signal: AbortSignal;
  progress(stage: string, message: string, percent: number): void;
  log: Logger;
}

export type MethodHandler = (params: Record<string, unknown>, context: RequestContext) => Promise<unknown>;

function requireString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SidecarError("bad_request", "params." + key + " must be a non-empty string", { expected: key });
  }
  return value;
}

function optionalObject(params: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = params[key];
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new SidecarError("bad_request", "params." + key + " must be an object", { expected: key });
  }
  return value as Record<string, unknown>;
}

const ping: MethodHandler = async (_params, context) => {
  context.progress("ping", "sidecar is alive", 100);
  return {
    pong: true,
    version: HARNESS_VERSION,
    methods: Object.keys(METHODS).sort(),
  };
};

const validateGoofMethod: MethodHandler = async (params) => {
  const dir = resolveDir(requireString(params, "dir"));
  return validateGoof(dir);
};

const bundleLogicMethod: MethodHandler = async (params, context) => {
  const dir = resolveDir(requireString(params, "dir"));
  const options = optionalObject(params, "options");
  context.progress("bundle", "bundling logic", 10);
  const result = await bundleLogic(dir, { paths: options as never }, context.signal);
  context.progress("bundle", "logic bundle ready", 100);
  return result;
};

const bundleViewMethod: MethodHandler = async (params, context) => {
  const dir = resolveDir(requireString(params, "dir"));
  const options = optionalObject(params, "options");
  context.progress("bundle", "bundling view", 10);
  const result = await bundleView(dir, { paths: options as never }, context.signal);
  context.progress("bundle", "view bundle ready", 100);
  return result;
};

const compilePanelMethod: MethodHandler = async (params) => {
  const dir = resolveDir(requireString(params, "dir"));
  const loaded = loadGoof(dir);
  if (!loaded.goof) {
    throw new SidecarError("invalid_manifest", "goof.json is missing or invalid", { path: dir });
  }
  const panelFile = loaded.goof.files.panel;
  if (!panelFile) {
    throw new SidecarError("missing_file", "the goof declares no panel file", {
      path: dir,
      expected: "panel.tsx",
    });
  }
  const compiled = compilePanelFile(panelFile, dir);
  return {
    ok: compiled.diagnostics.every((item) => item.severity !== "error"),
    tree: compiled.tree,
    capabilities: compiled.capabilities,
    diagnostics: compiled.diagnostics,
  };
};

const typecheckMethod: MethodHandler = async (params) => {
  const dir = resolveDir(requireString(params, "dir"));
  const options = optionalObject(params, "options");
  return typecheckGoof(dir, { paths: options as never });
};

const lintMethod: MethodHandler = async (params) => {
  const dir = resolveDir(requireString(params, "dir"));
  const options = optionalObject(params, "options");
  return lintGoof(dir, { files: Array.isArray(options["files"]) ? (options["files"] as string[]) : undefined });
};

const generateDraftMethod: MethodHandler = async (params) => {
  const id = requireString(params, "id");
  const result = generateDraft({
    id,
    name: typeof params["name"] === "string" ? params["name"] : undefined,
    description: typeof params["description"] === "string" ? params["description"] : undefined,
    version: typeof params["version"] === "string" ? params["version"] : undefined,
    author: typeof params["author"] === "string" ? params["author"] : undefined,
    license: typeof params["license"] === "string" ? params["license"] : undefined,
    permissions: Array.isArray(params["permissions"]) ? (params["permissions"] as never) : undefined,
    integrations: Array.isArray(params["integrations"]) ? (params["integrations"] as string[]) : undefined,
  });
  return result;
};

export const METHODS: Record<string, MethodHandler> = {
  ping,
  validateGoof: validateGoofMethod,
  bundleLogic: bundleLogicMethod,
  bundleView: bundleViewMethod,
  compilePanel: compilePanelMethod,
  typecheck: typecheckMethod,
  lint: lintMethod,
  generateDraft: generateDraftMethod,
};
