#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { stageResources } from "./release-resources.mjs";

if (process.platform !== "win32") throw new Error("Build the Windows resource archive on Windows to bundle native Node and esbuild");

const [option, file, ...extra] = process.argv.slice(2);
if ((option !== undefined && (option !== "--out" || !file?.endsWith(".zip"))) || extra.length) {
  throw new Error("Usage: node scripts/package-resources.mjs [--out dist/resources.zip]");
}
const out = resolve(file ?? join(import.meta.dirname, "../dist/resources.zip"));
mkdirSync(dirname(out), { recursive: true });
const staging = mkdtempSync(join(dirname(out), ".goofs-"));
try {
  const resources = join(staging, "resources");
  stageResources(resources);
  const zip = join(staging, "resources.zip");
  // Windows ships libarchive tar; list the children so entries start at the resource root.
  execFileSync("tar.exe", [
    "-acf", zip, ...readdirSync(resources),
  ], { cwd: resources, stdio: "inherit" });
  renameSync(zip, out);
  console.log(out);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
