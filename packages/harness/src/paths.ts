import { readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import { SidecarError } from "./errors";

export const MAX_FILE_BYTES = 4 * 1024 * 1024;

export function resolveDir(dir: unknown, root: string = process.cwd()): string {
  if (typeof dir !== "string" || dir.trim().length === 0) {
    throw new SidecarError("bad_request", "dir must be a non-empty string");
  }
  return isAbsolute(dir) ? resolve(dir) : resolve(root, dir);
}

export function isInside(base: string, target: string): boolean {
  const rel = relative(base, target);
  if (rel === "") return true;
  return !rel.startsWith("..") && !isAbsolute(rel);
}

export function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

export function readText(path: string): string {
  const size = statSync(path).size;
  if (size > MAX_FILE_BYTES) {
    throw new SidecarError("io_error", "file exceeds the sidecar file budget", {
      path,
      expected: "<= " + MAX_FILE_BYTES + " bytes",
    });
  }
  return readFileSync(path, "utf8");
}

export function normalizeText(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
}
