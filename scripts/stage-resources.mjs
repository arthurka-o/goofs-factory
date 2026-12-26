#!/usr/bin/env node
import {
  accessSync,
  chmodSync,
  constants,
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
import { packageVerifier, verifierExe, verifierSource } from "./package-verifier.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const out = resolve(outIndex >= 0 ? args[outIndex + 1] : join(repoRoot, "apps", "desktop", "resources"));
const stageVersion = 6;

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

function sameFile(source, target) {
  if (!existsSync(target)) return false;
  const real = existsSync(source) ? realpathSync(source) : source;
  return readFileSync(real).equals(readFileSync(target));
}

const markerPath = join(out, ".staging.json");
const sources = [
  verifierSource,
  join(repoRoot, "scripts", "package-verifier.mjs"),
  join(repoRoot, "packages", "harness", "dist", "sidecar.mjs"),
  join(repoRoot, "packages", "goof-sdk"),
  join(repoRoot, "packages", "overlay-primitives"),
  join(repoRoot, "packages", "harness", "prompts"),
  join(repoRoot, "goofs"),
  join(repoRoot, "packaging", "keys", "library.pub"),
  join(repoRoot, "packaging", "keys", "update.pub"),
];
const sourceMtime = Math.max(...sources.map(newestMtime));
const nodeVersion = process.version;
let marker = null;
try {
  marker = JSON.parse(readFileSync(markerPath, "utf8"));
} catch {}
const platformPackage = "@esbuild/" + process.platform + "-" + process.arch;
const platformPackageName = platformPackage.split("/")[1];
const esbuildBinary = process.platform === "win32" ? "esbuild.exe" : join("bin", "esbuild");
const nodeTarget = process.platform === "win32" ? join("node", "node.exe") : join("node", "bin", "node");
const esbuildTarget = join("node_modules", platformPackage, esbuildBinary);
function runnable(target) {
  try {
    accessSync(join(out, target), constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
const esbuildRoot = dirname(realpathSync(join(repoRoot, "node_modules", "esbuild")));
if (!existsSync(join(esbuildRoot, "@esbuild", platformPackageName, esbuildBinary))) {
  throw new Error("missing esbuild binary for " + platformPackage + "; run pnpm install on this platform");
}
for (const keyName of ["library.pub", "update.pub"]) {
  const value = readFileSync(join(repoRoot, "packaging", "keys", keyName), "utf8").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(value)) throw new Error("packaging/keys/" + keyName + " must hold one 32-byte hex public key");
}
const required = [
  "verifier/LICENSE",
  "verifier/NOTICE.txt",
  "verifier/LICENSES.chromium.html",
  "verifier/locales/en-US.pak",
  "verifier/icudtl.dat",
  "verifier/resources/app/package.json",
  process.platform === "win32" ? "verifier/ffmpeg.dll" : "verifier/libffmpeg.so",
  "sidecar.mjs",
  "library.pub",
  "update.pub",
  nodeTarget,
  join("node_modules", "esbuild", "package.json"),
  join("node_modules", "typescript", "package.json"),
  esbuildTarget,
  join("harness", "goof-sdk", "src"),
  join("harness", "overlay-primitives", "src"),
  join("harness", "node_modules", "react", "package.json"),
  join("harness", "node_modules", "react-dom", "package.json"),
  join("harness", "node_modules", "@types", "react", "package.json"),
  join("harness", "node_modules", "@types", "react-dom", "package.json"),
  join("prompts", "logic.md"),
  join("goofs", "chat-chaos-meter", "goof.json"),
];
if (
  marker &&
  marker.stageVersion === stageVersion &&
  marker.nodeVersion === nodeVersion &&
  marker.sourceMtime === sourceMtime &&
  sameFile(
    join(repoRoot, "packages", "harness", "dist", "sidecar.mjs"),
    join(out, "sidecar.mjs"),
  ) &&
  required.every((entry) => existsSync(join(out, entry))) &&
  runnable(nodeTarget) && runnable(esbuildTarget) && runnable(join("verifier", verifierExe)) &&
  sameFile(verifierSource, join(out, "verifier/resources/app/verifier.cjs"))
) {
  process.stderr.write("resources: up to date at " + out + "\n");
  process.exit(0);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
copyFile(join(repoRoot, "packages", "harness", "dist", "sidecar.mjs"), join(out, "sidecar.mjs"));

for (const keyName of ["library.pub", "update.pub"]) {
  copyFile(join(repoRoot, "packaging", "keys", keyName), join(out, keyName));
}
if (process.platform === "win32") {
  mkdirSync(join(out, "node"), { recursive: true });
  copyFile(process.execPath, join(out, "node", "node.exe"));
} else {
  mkdirSync(join(out, "node", "bin"), { recursive: true });
  copyFile(process.execPath, join(out, "node", "bin", "node"));
  chmodSync(join(out, "node", "bin", "node"), 0o755);
}

copyDir(
  join(repoRoot, "node_modules", "esbuild"),
  join(out, "node_modules", "esbuild"),
  (source) => !source.includes(join("esbuild", "node_modules")),
);
copyDir(
  join(esbuildRoot, "@esbuild", platformPackageName),
  join(out, "node_modules", "@esbuild", platformPackageName),
);
if (process.platform !== "win32") chmodSync(join(out, esbuildTarget), 0o755);
if (!runnable(nodeTarget) || !runnable(esbuildTarget)) {
  throw new Error("staged Node and esbuild must be executable; check the resources filesystem");
}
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
await packageVerifier(out);

writeFileSync(
  markerPath,
  JSON.stringify({ stageVersion, nodeVersion, sourceMtime }, null, 2) + "\n",
);
process.stderr.write("resources: staged " + out + " (node " + nodeVersion + ")\n");

