#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const binIndex = args.indexOf("--bin");
const out = resolve(outIndex >= 0 ? args[outIndex + 1] : join(repoRoot, "dist", "package"));
const binary = resolve(
  binIndex >= 0
    ? args[binIndex + 1]
    : process.env.GOOFS_DESKTOP_BIN ||
        join(repoRoot, "target", "debug", process.platform === "win32" ? "goofs-factory.exe" : "goofs-factory"),
);

const staged = spawnSync(process.execPath, [join(repoRoot, "scripts", "stage-resources.mjs")], {
  cwd: repoRoot,
  stdio: "inherit",
});
if (staged.status !== 0) process.exit(staged.status ?? 1);
if (!existsSync(binary)) {
  console.error("package: desktop binary not found at " + binary);
  process.exit(1);
}
const resources = join(repoRoot, "apps", "desktop", "resources");
for (const keyName of ["library.pub", "update.pub"]) {
  const value = readFileSync(join(resources, keyName), "utf8").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(value)) {
    console.error("package: " + keyName + " is not a 32-byte hex public key");
    process.exit(1);
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const binaryName = process.platform === "win32" ? "goofs-factory.exe" : "goofs-factory";
cpSync(binary, join(out, binaryName));
cpSync(resources, join(out, "resources"), { recursive: true, dereference: true });
mkdirSync(join(out, "share", "applications"), { recursive: true });
mkdirSync(join(out, "share", "icons"), { recursive: true });
cpSync(join(repoRoot, "packaging", "goofs-factory.desktop"), join(out, "share", "applications", "goofs-factory.desktop"));
cpSync(join(repoRoot, "assets", "goofs-factory.svg"), join(out, "share", "icons", "goofs-factory.svg"));
process.stderr.write("package: wrote " + out + " (" + process.platform + "-" + process.arch + ")\n");
