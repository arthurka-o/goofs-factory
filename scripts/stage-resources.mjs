#!/usr/bin/env node
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const out = resolve(outIndex >= 0 ? args[outIndex + 1] : join(repoRoot, "apps", "desktop", "resources"));
const stageVersion = 4;

function newestMtime(path) {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const name of readdirSync(path)) {
    if (name === "node_modules" || name === ".git") continue;
    newest = Math.max(newest, newestMtime(join(path, name)));
  }
  return newest;
}

function copyDir(source, target, filter) {
  const real = existsSync(source) ? realpathSync(source) : source;
  cpSync(real, target, { recursive: true, dereference: true, filter });
}

function copyFile(source, target) {
  const real = existsSync(source) ? realpathSync(source) : source;
  cpSync(real, target, { dereference: true });
}

const markerPath = join(out, ".staging.json");
const sources = [
  join(repoRoot, "packages", "harness", "dist", "sidecar.mjs"),
  join(repoRoot, "packages", "goof-sdk"),
  join(repoRoot, "packages", "overlay-primitives"),
  join(repoRoot, "packages", "harness", "prompts"),
  join(repoRoot, "goofs"),
];
const sourceMtime = Math.max(...sources.map(newestMtime));
const nodeVersion = process.version;
let marker = null;
try {
  marker = JSON.parse(readFileSync(markerPath, "utf8"));
} catch {}
const required = [
  "sidecar.mjs",
  join("node", "bin", "node"),
  join("node_modules", "esbuild", "package.json"),
  join("node_modules", "typescript", "package.json"),
  join("node_modules", "@esbuild", "linux-x64", "bin", "esbuild"),
  join("harness", "goof-sdk", "src"),
  join("harness", "overlay-primitives", "src"),
  join("harness", "node_modules", "react", "package.json"),
  join("harness", "node_modules", "react-dom", "package.json"),
  join("harness", "node_modules", "@types", "react", "package.json"),
  join("harness", "node_modules", "@types", "react-dom", "package.json"),
  join("prompts", "logic.md"),
  join("goofs", "sub-goal-tracker", "goof.json"),
];
if (
  marker &&
  marker.stageVersion === stageVersion &&
  marker.nodeVersion === nodeVersion &&
  marker.sourceMtime === sourceMtime &&
  required.every((entry) => existsSync(join(out, entry)))
) {
  process.stderr.write("resources: up to date at " + out + "\n");
  process.exit(0);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
copyFile(join(repoRoot, "packages", "harness", "dist", "sidecar.mjs"), join(out, "sidecar.mjs"));

mkdirSync(join(out, "node", "bin"), { recursive: true });
copyFile(process.execPath, join(out, "node", "bin", "node"));
chmodSync(join(out, "node", "bin", "node"), 0o755);

copyDir(
  join(repoRoot, "node_modules", "esbuild"),
  join(out, "node_modules", "esbuild"),
  (source) => !source.includes(join("esbuild", "node_modules")),
);
const esbuildRoot = dirname(realpathSync(join(repoRoot, "node_modules", "esbuild")));
copyDir(
  join(esbuildRoot, "@esbuild", "linux-x64"),
  join(out, "node_modules", "@esbuild", "linux-x64"),
);
copyDir(
  join(repoRoot, "node_modules", "typescript"),
  join(out, "node_modules", "typescript"),
);
const schedulerSource = join(
  dirname(realpathSync(join(repoRoot, "node_modules", "react-dom"))),
  "scheduler",
);
if (existsSync(schedulerSource)) {
  copyDir(schedulerSource, join(out, "node_modules", "scheduler"));
}

copyDir(join(repoRoot, "packages", "goof-sdk"), join(out, "harness", "goof-sdk"));
copyDir(
  join(repoRoot, "packages", "overlay-primitives"),
  join(out, "harness", "overlay-primitives"),
);
copyDir(join(repoRoot, "node_modules", "react"), join(out, "harness", "node_modules", "react"));
copyDir(join(repoRoot, "node_modules", "react-dom"), join(out, "harness", "node_modules", "react-dom"));
copyDir(join(repoRoot, "node_modules", "@types", "react"), join(out, "harness", "node_modules", "@types", "react"));
copyDir(join(repoRoot, "node_modules", "@types", "react-dom"), join(out, "harness", "node_modules", "@types", "react-dom"));
if (existsSync(schedulerSource)) {
  copyDir(schedulerSource, join(out, "harness", "node_modules", "scheduler"));
}
copyDir(join(repoRoot, "packages", "harness", "prompts"), join(out, "prompts"));
copyDir(join(repoRoot, "goofs"), join(out, "goofs"));

writeFileSync(
  markerPath,
  JSON.stringify({ stageVersion, nodeVersion, sourceMtime }, null, 2) + "\n",
);
process.stderr.write("resources: staged " + out + " (node " + nodeVersion + ")\n");

