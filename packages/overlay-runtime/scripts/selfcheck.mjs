#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const esbuildCandidates = ["esbuild", "/tmp/opencode/pnpm-probe/node_modules/esbuild/lib/main.js"];

async function loadEsbuild() {
  for (const candidate of esbuildCandidates) {
    try {
      const loaded = await import(candidate);
      if (loaded && typeof loaded.build === "function") return loaded;
    } catch {
      continue;
    }
  }
  return null;
}

const esbuild = await loadEsbuild();
if (!esbuild) {
  console.error("selfcheck: esbuild is not installed; run pnpm install in the workspace root");
  process.exit(1);
}

const workdir = await mkdtemp(join(tmpdir(), "goofs-overlay-selfcheck-"));
const bundle = join(workdir, "selfcheck.mjs");
try {
  await esbuild.build({
    entryPoints: [join(root, "scripts/selfcheck-entry.ts")],
    outfile: bundle,
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node20",
    sourcemap: false,
    logLevel: "warning",
  });
  const run = spawnSync(process.execPath, [bundle], { stdio: "inherit" });
  process.exit(run.status ?? 1);
} finally {
  await rm(workdir, { recursive: true, force: true });
}
