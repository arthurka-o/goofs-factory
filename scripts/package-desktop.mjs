#!/usr/bin/env node
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkRelease } from "./release-version.mjs";
import { copyOverlay, stageResources } from "./release-resources.mjs";
import { execFileSync } from "node:child_process";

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

const channel = process.env.GOOFS_UPDATE_CHANNEL;
const version = process.env.GOOFS_UPDATE_VERSION;
const update = channel !== undefined || version !== undefined;
const resources = join(repoRoot, "apps", "desktop", "resources");
if (update) {
  checkRelease(channel, version);
  const banner = execFileSync(binary, ["--version"], { encoding: "utf8", timeout: 15000 }).trim();
  if (banner !== `goofs-factory ${version} (${channel})`) {
    throw new Error("Rebuild the desktop with this update channel and version before packaging");
  }
  if (process.platform === "linux" && !process.env.APPIMAGE_RUNTIME) {
    throw new Error("Set APPIMAGE_RUNTIME to the pinned AppImage runtime file");
  }
} else {
  execFileSync(process.execPath, [join(repoRoot, "scripts", "stage-resources.mjs")], { stdio: "inherit" });
}
if (!existsSync(binary)) throw new Error("Missing desktop binary: " + binary);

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
    const share = join(appDir, "usr", "share", "goofs-factory");
    if (update) {
      stageResources(join(share, "resources"), join(share, "overlay"));
      const launcher = readFileSync(join(repoRoot, "packaging", "AppRun"), "utf8")
        .replaceAll("@CHANNEL@", channel).replace("@VERSION@", version);
      writeFileSync(join(appDir, "AppRun"), launcher, { mode: 0o755 });
    } else {
      copyOverlay(join(share, "overlay"));
      cpSync(resources, join(share, "resources"), { recursive: true, dereference: true });
      writeAppRun(join(appDir, "AppRun"));
    }
    // Keep the checker in the mounted image instead of copying it into every saved resource version.
    renameSync(join(share, "resources/verifier"), join(share, "verifier"));
    const desktop = readFileSync(join(repoRoot, "packaging", "goofs-factory.desktop"), "utf8");
    const entry = channel === "beta" ? desktop.replace("Name=Goofs Factory", "Name=Goofs Factory Beta") : desktop;
    const desktopPath = join(appDir, "goofs-factory.desktop");
    writeFileSync(desktopPath, entry.replace(/^TryExec=.*\n/m, ""));
    cpSync(desktopPath, join(appDir, "usr", "share", "applications", "goofs-factory.desktop"));
    cpSync(join(repoRoot, "assets", "goofs-factory.svg"), join(appDir, "goofs-factory.svg"));
    cpSync(join(repoRoot, "packaging", "goofs-factory.png"), join(appDir, "goofs-factory.png"));
    cpSync(
      join(repoRoot, "assets", "goofs-factory.svg"),
      join(appDir, "usr", "share", "icons", "hicolor", "scalable", "apps", "goofs-factory.svg"),
    );
    execFileSync("chmod", ["-R", "a+rX", appDir]);
    const tool = process.env.APPIMAGETOOL || "appimagetool";
    const runtime = process.env.APPIMAGE_RUNTIME;
    const flags = runtime ? ["--runtime-file", runtime] : [];
    if (update) {
      // Larger blocks compress the embedded checker better without changing how the mounted app runs.
      flags.push("--comp", "zstd", ...["-b", "1M", "-Xcompression-level", "19"]
        .flatMap(value => ["--mksquashfs-opt", value]));
    }
    execFileSync(tool, ["--no-appstream", ...flags, appDir, image], {
      env: { SOURCE_DATE_EPOCH: "946684800", ...process.env, ARCH: arch, APPIMAGE_EXTRACT_AND_RUN: "1" },
      stdio: "inherit",
    });
    process.stderr.write("package: wrote " + image + " (" + process.platform + "-" + process.arch + ")\n");
  } finally {
    rmSync(appDir, { recursive: true, force: true });
  }
}

if (update) {
  mkdirSync(out, { recursive: true });
  if (readdirSync(out).length) throw new Error("Choose an empty package output directory: " + out);
} else {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
}
if (process.platform === "linux") {
  packageAppImage();
  process.exit(0);
}
const binaryName = process.platform === "win32" ? "goofs-factory.exe" : "goofs-factory";
cpSync(binary, join(out, binaryName));
if (process.platform === "win32" && update) {
  cpSync(binary, join(out, "goofs-factory.bin"));
  process.exit(0);
}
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
