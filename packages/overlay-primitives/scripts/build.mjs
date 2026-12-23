#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const baseModule = await import(pathToFileURL(join(packageRoot, "src/css/base.ts")).href);
const css = String(baseModule.baseCss);
const header = "/* Generated from src/css/base.ts by scripts/build.mjs. Do not edit by hand. */\n";
const target = join(packageRoot, "src/css/base.css");
const next = header + css;

if (process.argv.includes("--check")) {
  const current = existsSync(target) ? readFileSync(target, "utf8") : "";
  if (current !== next) {
    console.error("base.css drifted from src/css/base.ts");
    process.exit(1);
  }
  console.log("base.css: ok");
} else {
  writeFileSync(target, next);
  console.log("base.css written");
}

async function buildBundle() {
  let esbuild;
  try {
    esbuild = await import("esbuild");
  } catch {
    console.log("esbuild not installed; skipped dist bundle");
    return;
  }
  const outdir = join(packageRoot, "dist");
  mkdirSync(outdir, { recursive: true });
  await esbuild.build({
    entryPoints: [join(packageRoot, "src/index.tsx")],
    bundle: true,
    format: "esm",
    jsx: "automatic",
    target: ["chrome150", "es2022"],
    platform: "browser",
    minify: true,
    sourcemap: false,
    external: ["react", "react-dom", "react-dom/client"],
    outfile: join(outdir, "overlay-primitives.js"),
  });
  writeFileSync(join(outdir, "base.css"), css);
  console.log("dist written");
}

if (!process.argv.includes("--check")) {
  await buildBundle();
}
