#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const dist = join(root, "dist");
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

async function pixiAvailable() {
  try {
    const resolved = import.meta.resolve("pixi.js");
    return typeof resolved === "string" && resolved.length > 0;
  } catch {
    return false;
  }
}

async function hashFile(path) {
  const bytes = await (await import("node:fs/promises")).readFile(path);
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

const esbuild = await loadEsbuild();
if (!esbuild) {
  console.error("build: esbuild is not installed; run pnpm install in the workspace root");
  process.exit(1);
}

await mkdir(dist, { recursive: true });

const shared = {
  bundle: true,
  minify: true,
  sourcemap: false,
  legalComments: "none",
  target: ["chrome150", "es2022"],
  logOverride: { "unsupported-dynamic-import": "silent" },
  define: { "process.env.NODE_ENV": '"production"' },
};

await esbuild.build({
  ...shared,
  entryPoints: [join(root, "src/boot.ts")],
  outfile: join(dist, "shell.js"),
  format: "iife",
});

const pixiPath = join(dist, "pixi.backend.js");
let pixiBuilt = false;
if (await pixiAvailable()) {
  await esbuild.build({
    ...shared,
    entryPoints: [join(root, "src/backends/pixi.ts")],
    outfile: pixiPath,
    format: "esm",
  });
  pixiBuilt = true;
} else {
  await writeFile(
    pixiPath,
    [
      "// The pixi backend is not installed; the shell falls back to raw webgl2 or canvas2d.",
      "export function createPixiBackend() {",
      '  throw new Error("the pixi backend was not built");',
      "}",
      "",
    ].join("\n"),
  );
}

const shell = await hashFile(join(dist, "shell.js"));
const pixi = await hashFile(pixiPath);

const assets = {
  version: 1,
  shell: { path: "shell.js", bytes: shell.bytes, sha256: shell.sha256, id: shell.sha256 },
  pixi: pixiBuilt
    ? { path: "pixi.backend.js", bytes: pixi.bytes, sha256: pixi.sha256, id: pixi.sha256 }
    : null,
  files: [
    { path: "shell.js", bytes: shell.bytes, sha256: shell.sha256, id: shell.sha256 },
    { path: "pixi.backend.js", bytes: pixi.bytes, sha256: pixi.sha256, id: pixi.sha256 },
  ],
};

await writeFile(join(dist, "assets.json"), JSON.stringify(assets, null, 2) + "\n");

console.log("build: dist/shell.js " + shell.bytes + " bytes");
console.log("build: dist/pixi.backend.js " + pixi.bytes + " bytes" + (pixiBuilt ? "" : " (stub)"));
console.log("build: dist/assets.json written");
