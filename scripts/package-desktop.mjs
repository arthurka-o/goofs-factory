#!/usr/bin/env node
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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

function writeAppRun(path) {
  const lines = [
    "#!/bin/sh",
    "set -eu",
    'HERE="$(dirname "$(readlink -f "$0")")"',
    'PROFILE="${XDG_DATA_HOME:-$HOME/.local/share}/goofs-factory"',
    'RES="${PROFILE}/resources"',
    'SRC="${HERE}/usr/share/goofs-factory/resources"',
    'if [ -d "${SRC}" ]; then',
    '  mkdir -p "${PROFILE}"',
    '  if [ ! -d "${RES}" ] || ! cmp -s "${SRC}/.staging.json" "${RES}/.staging.json" 2>/dev/null; then',
    '    TMP="${RES}.tmp.$$"',
    '    rm -rf "${TMP}"',
    '    cp -a "${SRC}" "${TMP}"',
    '    rm -rf "${RES}"',
    '    mv "${TMP}" "${RES}"',
    "  fi",
    "fi",
    'exec "${HERE}/usr/bin/goofs-factory" "$@"',
  ];
  writeFileSync(path, lines.join("\n") + "\n", { mode: 0o755 });
}

function copyOverlay(overlay) {
  mkdirSync(overlay, { recursive: true });
  for (const asset of ["assets.json", "shell.js", "pixi.backend.js"]) {
    cpSync(join(repoRoot, "packages", "overlay-runtime", "dist", asset), join(overlay, asset));
  }
}

function packageAppImage() {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  const appDir = mkdtempSync(join(tmpdir(), "goofs-appdir-"));
  const image = join(out, "GoofsFactory-" + arch + ".AppImage");
  try {
    mkdirSync(join(appDir, "usr", "bin"), { recursive: true });
    mkdirSync(join(appDir, "usr", "share", "applications"), { recursive: true });
    mkdirSync(join(appDir, "usr", "share", "icons", "hicolor", "scalable", "apps"), { recursive: true });
    mkdirSync(join(appDir, "usr", "share", "goofs-factory"), { recursive: true });
    cpSync(binary, join(appDir, "usr", "bin", "goofs-factory"));
    chmodSync(join(appDir, "usr", "bin", "goofs-factory"), 0o755);
    if (args.includes("--embedded-preview")) {
      const helper = join(dirname(binary), "goofs-preview");
      cpSync(helper, join(appDir, "usr", "bin", "goofs-preview"));
    }
    copyOverlay(join(appDir, "usr", "share", "goofs-factory", "overlay"));
    cpSync(resources, join(appDir, "usr", "share", "goofs-factory", "resources"), {
      recursive: true,
      dereference: true,
    });
    cpSync(join(repoRoot, "packaging", "goofs-factory.desktop"), join(appDir, "goofs-factory.desktop"));
    cpSync(join(repoRoot, "assets", "goofs-factory.svg"), join(appDir, "goofs-factory.svg"));
    cpSync(
      join(repoRoot, "packaging", "goofs-factory.desktop"),
      join(appDir, "usr", "share", "applications", "goofs-factory.desktop"),
    );
    cpSync(
      join(repoRoot, "assets", "goofs-factory.svg"),
      join(appDir, "usr", "share", "icons", "hicolor", "scalable", "apps", "goofs-factory.svg"),
    );
    writeAppRun(join(appDir, "AppRun"));
    spawnSync("chmod", ["-R", "a+rX", appDir], { stdio: "inherit" });
    const tool = process.env.APPIMAGETOOL || "appimagetool";
    const result = spawnSync(tool, ["--no-appstream", appDir, image], {
      env: { ...process.env, ARCH: arch, APPIMAGE_EXTRACT_AND_RUN: "1" },
      stdio: "inherit",
    });
    if (result.error || result.status !== 0) {
      console.error("package: appimagetool failed: " + (result.error ? result.error.message : "exit " + result.status));
      process.exit(1);
    }
    process.stderr.write("package: wrote " + image + " (" + process.platform + "-" + process.arch + ")\n");
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
if (process.platform === "linux") {
  packageAppImage();
  process.exit(0);
}
const binaryName = process.platform === "win32" ? "goofs-factory.exe" : "goofs-factory";
cpSync(binary, join(out, binaryName));
cpSync(resources, join(out, "resources"), { recursive: true, dereference: true });
if (process.platform === "win32") {
  copyOverlay(join(out, "resources", "overlay"));
  process.stderr.write("package: wrote " + out + " (win32-" + process.arch + ")\n");
  process.exit(0);
}
mkdirSync(join(out, "share", "applications"), { recursive: true });
mkdirSync(join(out, "share", "icons"), { recursive: true });
cpSync(join(repoRoot, "packaging", "goofs-factory.desktop"), join(out, "share", "applications", "goofs-factory.desktop"));
cpSync(join(repoRoot, "assets", "goofs-factory.svg"), join(out, "share", "icons", "goofs-factory.svg"));
process.stderr.write("package: wrote " + out + " (" + process.platform + "-" + process.arch + ")\n");
