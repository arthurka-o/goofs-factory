#!/usr/bin/env node
import { build } from "esbuild";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

mkdirSync(resolve(packageRoot, "dist"), { recursive: true });

await build({
  entryPoints: [resolve(packageRoot, "src/sidecar.ts")],
  outfile: resolve(packageRoot, "dist/sidecar.mjs"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  packages: "external",
  sourcemap: false,
  minify: false,
  legalComments: "none",
  logLevel: "info",
  absWorkingDir: packageRoot,
});

process.stderr.write("harness: wrote " + resolve(packageRoot, "dist/sidecar.mjs") + "\n");
