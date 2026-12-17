import { resolve } from "node:path";

import { diagnostic, type Diagnostic } from "./diagnostics";
import { SidecarError } from "./errors";
import { fileExists, isInside, readText } from "./paths";

export const INTEGRATION_IDS = ["twitch", "tts", "llm", "obs", "host", "audio", "scene", "workspace"] as const;
export type IntegrationId = (typeof INTEGRATION_IDS)[number];

export const PERMISSION_EFFECTS = ["allow", "ask", "deny"] as const;

export const PERMISSION_ACTIONS = [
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
  "scene.draw",
  "audio.play",
  "state.read",
  "state.write",
  "controls.update",
] as const;

export interface PermissionRequest {
  action: string;
  resource: string;
  effect: string;
}

export interface GoofManifest {
  id: string;
  name: string;
  description?: string;
  version?: string;
  author?: string;
  license?: string;
  provenance?: string;
  entry?: string;
  state?: string;
  controls?: string;
  view?: string;
  panel?: string;
  scenes?: string[];
  permissions?: PermissionRequest[];
  integrations?: string[];
  extensions?: { id: string; version: string }[];
  scenarios?: string[];
}

export interface GoofFiles {
  logic: string;
  state: string;
  controls: string;
  view: string;
  panel?: string;
  test?: string;
}

export interface LoadedGoof {
  dir: string;
  manifest: GoofManifest;
  manifestPath: string;
  files: GoofFiles;
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function isGoofId(value: unknown): boolean {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function readManifestFile(dir: string): { path: string; raw: string } {
  for (const name of ["goof.json", "manifest.json"]) {
    const candidate = resolve(dir, name);
    if (fileExists(candidate)) return { path: candidate, raw: readText(candidate) };
  }
  throw new SidecarError("missing_file", "goof.json is missing", {
    path: resolve(dir, "goof.json"),
    expected: "goof.json",
  });
}

export function parseManifest(raw: string, path: string): { manifest?: GoofManifest; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    diagnostics.push(
      diagnostic("manifest_json", "manifest is not valid JSON: " + (error instanceof Error ? error.message : String(error)), {
        path,
      }),
    );
    return { diagnostics };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    diagnostics.push(diagnostic("manifest_shape", "manifest must be a JSON object", { path }));
    return { diagnostics };
  }
  const record = parsed as Record<string, unknown>;
  const manifest: GoofManifest = {
    id: typeof record["id"] === "string" ? record["id"] : "",
    name: typeof record["name"] === "string" ? record["name"] : "",
  };
  for (const key of ["description", "version", "author", "license", "provenance"] as const) {
    const value = record[key];
    if (value === undefined) continue;
    if (typeof value !== "string") {
      diagnostics.push(diagnostic("manifest_field", key + " must be a string", { path }));
      continue;
    }
    manifest[key] = value;
  }
  for (const key of ["entry", "state", "controls", "view", "panel"] as const) {
    const value = record[key];
    if (value === undefined) continue;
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
  for (const key of ["scenes", "scenarios", "integrations"] as const) {
    const value = record[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      diagnostics.push(diagnostic("manifest_field", key + " must be an array of strings", { path }));
      continue;
    }
    if (key === "integrations") {
      for (const item of value) {
        if (!INTEGRATION_IDS.includes(item as IntegrationId)) {
          diagnostics.push(
            diagnostic("manifest_integration", "unknown integration id: " + String(item), {
              path,
              expected: INTEGRATION_IDS.join(", "),
            }),
          );
        }
      }
    }
    manifest[key] = value as string[];
  }
  const permissions = record["permissions"];
  if (permissions !== undefined) {
    if (!Array.isArray(permissions)) {
      diagnostics.push(diagnostic("manifest_field", "permissions must be an array", { path }));
    } else {
      const parsedPermissions: PermissionRequest[] = [];
      permissions.forEach((item, index) => {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          diagnostics.push(diagnostic("manifest_permission", "permission must be an object", { path }));
          return;
        }
        const entry = item as Record<string, unknown>;
        const action = entry["action"];
        const resource = entry["resource"];
        const effect = entry["effect"];
        if (typeof action !== "string" || !PERMISSION_ACTIONS.includes(action as (typeof PERMISSION_ACTIONS)[number])) {
          diagnostics.push(
            diagnostic("manifest_permission", "unknown permission action: " + String(action), {
              path,
              expected: PERMISSION_ACTIONS.join(", "),
            }),
          );
          return;
        }
        if (typeof resource !== "string" || resource.length === 0) {
          diagnostics.push(diagnostic("manifest_permission", "permission resource must be a non-empty string", { path }));
          return;
        }
        if (typeof effect !== "string" || !PERMISSION_EFFECTS.includes(effect as (typeof PERMISSION_EFFECTS)[number])) {
          diagnostics.push(
            diagnostic("manifest_permission", "unknown permission effect: " + String(effect), {
              path,
              expected: PERMISSION_EFFECTS.join(", "),
            }),
          );
          return;
        }
        parsedPermissions.push({ action, resource, effect });
      });
      manifest.permissions = parsedPermissions;
    }
  }
  const extensions = record["extensions"];
  if (extensions !== undefined) {
    if (!Array.isArray(extensions)) {
      diagnostics.push(diagnostic("manifest_field", "extensions must be an array", { path }));
    } else {
      const parsedExtensions: { id: string; version: string }[] = [];
      for (const item of extensions) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          diagnostics.push(diagnostic("manifest_field", "extension entry must be an object", { path }));
          continue;
        }
        const entry = item as Record<string, unknown>;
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
        expected: ID_PATTERN.source,
      }),
    );
  }
  if (manifest.name.trim().length === 0) {
    diagnostics.push(diagnostic("manifest_name", "goof name must not be empty", { path }));
  }
  if (manifest.version !== undefined && !VERSION_PATTERN.test(manifest.version)) {
    diagnostics.push(
      diagnostic("manifest_version", "goof version must be semver", { path, expected: VERSION_PATTERN.source }),
    );
  }
  return { manifest, diagnostics };
}

export function loadGoof(dir: string): { goof?: LoadedGoof; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const { path, raw } = readManifestFile(dir);
  const parsed = parseManifest(raw, path);
  diagnostics.push(...parsed.diagnostics);
  const manifest = parsed.manifest;
  if (!manifest) return { diagnostics };

  const files: GoofFiles = {
    logic: resolve(dir, manifest.entry ?? "logic.ts"),
    state: resolve(dir, manifest.state ?? "state.ts"),
    controls: resolve(dir, manifest.controls ?? "controls.ts"),
    view: resolve(dir, manifest.view ?? "view.tsx"),
  };
  if (manifest.panel) files.panel = resolve(dir, manifest.panel);
  if (manifest.scenarios && manifest.scenarios.length > 0) files.test = resolve(dir, manifest.scenarios[0] as string);

  for (const [label, file] of Object.entries(files)) {
    if (!file) continue;
    if (!isInside(dir, file)) {
      diagnostics.push(
        diagnostic("manifest_path", "goof file escapes the goof directory: " + label, {
          path: file,
          expected: "a file inside " + dir,
        }),
      );
    }
  }

  for (const [label, file] of Object.entries(files)) {
    if (!file) continue;
    if (!fileExists(file)) {
      diagnostics.push(
        diagnostic("missing_file", "goof file is missing: " + label, {
          path: file,
          expected: label,
        }),
      );
    }
  }

  return { goof: { dir, manifest, manifestPath: path, files }, diagnostics };
}
