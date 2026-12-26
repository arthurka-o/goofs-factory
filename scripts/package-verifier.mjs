import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, chmodSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Use Electron's redistributable runtime and its separate Chromium-codec build of FFmpeg.
const version = "45.8.2";
export const sources = {
  electron: {
    repo: "https://github.com/electron/electron.git",
    commit: "829b69e8cb3579771a0412e5ba35f46aabc55de8",
  },
  ffmpeg: {
    repo: "https://chromium.googlesource.com/chromium/third_party/ffmpeg.git",
    commit: "9db86ce5b5b454dfc96c435f9f0723012980c37f",
  },
};
export const notice = `Goofs Factory overlay checker

Electron ${version} (MIT): LICENSE. Chromium 156.0.8078.159 and third-party
notices: LICENSES.chromium.html. Electron dynamically links FFmpeg under
the GNU Lesser General Public License v2.1 or later (see the ffmpeg entry).
The separate Chromium-codec library can be replaced with a compatible build.

Corresponding source: overlay-checker-sources.tar alongside the download.
Electron: ${sources.electron.repo} at ${sources.electron.commit}
FFmpeg: ${sources.ffmpeg.repo} at ${sources.ffmpeg.commit}
See electron/DEPS, electron/patches/ffmpeg/.patches and electron/build/args/ffmpeg.gn.
Build instructions: electron/docs/development/build-instructions-gn.md.
`;
const hashes = {
  "linux-x64": {
    electron: "fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3",
    ffmpeg: "65ff7234ca4d1e75eac7b188fb02c055b5b502b05b6c5ee4a7b4da250471de17",
  },
  "linux-arm64": {
    electron: "95495383472fad0dd0ad369db46ec53b59ec74b47ce44efc3f67011b8b31eecc",
    ffmpeg: "e91052de32e4795e85b4c9578f6cc1e306303204b58078c1b72644bce84a5dfa",
  },
  "win32-x64": {
    electron: "995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3",
    ffmpeg: "4b751554d9d914290c8292622df5997cfa8fd5055b63d1704b601bcf051418f1",
  },
};
const target = `${process.platform}-${process.arch}`;
const windows = process.platform === "win32";
const verifierExe = windows ? "electron.exe" : "electron";
export const verifierSource = join(import.meta.dirname, "../apps/desktop/src/goofs/verifier.cjs");
const manifest = JSON.stringify({ name: "goofs-verifier", version, main: "verifier.cjs" });
const runtimeFiles = [
  verifierExe, "LICENSE", "LICENSES.chromium.html", "NOTICE.txt", "icudtl.dat", "locales/en-US.pak",
  "chrome_100_percent.pak", "chrome_200_percent.pak", "resources.pak", "snapshot_blob.bin", "v8_context_snapshot.bin",
  "resources/app/package.json", "resources/app/verifier.cjs",
  ...(windows ? ["ffmpeg.dll", "electron_wer.dll"] : ["libffmpeg.so", "chrome_crashpad_handler", "chrome-sandbox"]),
];

export function verifierReady(dir) {
  try {
    accessSync(join(dir, verifierExe), constants.X_OK);
    return runtimeFiles.every(file => {
      const stat = statSync(join(dir, file));
      return stat.isFile() && stat.size > 0;
    }) && readFileSync(join(dir, "resources/app/package.json"), "utf8") === manifest &&
      readFileSync(join(dir, "resources/app/verifier.cjs")).equals(readFileSync(verifierSource));
  } catch {
    return false;
  }
}

async function archive(name, expected) {
  const cache = process.env.GOOFS_VERIFIER_CACHE || join(import.meta.dirname, "../node_modules/.cache/goofs-verifier");
  const file = join(cache, `${name}-v${version}-${target}.zip`);
  const cached = existsSync(file);
  let bytes;
  if (cached || process.env.GOOFS_VERIFIER_CACHE) {
    bytes = readFileSync(file);
  } else {
    const url = `https://github.com/electron/electron/releases/download/v${version}/${name}-v${version}-${target}.zip`;
    const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
    if (!response.ok) throw new Error(`Downloading ${name}: HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  if (createHash("sha256").update(bytes).digest("hex") !== expected) {
    throw new Error(`Overlay checker checksum mismatch: ${file}`);
  }
  if (!cached) {
    mkdirSync(cache, { recursive: true });
    const temp = mkdtempSync(join(cache, ".download-"));
    try {
      writeFileSync(join(temp, name), bytes);
      renameSync(join(temp, name), file);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
  return bytes;
}

export async function packageVerifier(resources) {
  if (!hashes[target]) throw new Error(`Unsupported overlay checker target: ${target}`);
  const temp = mkdtempSync(join(resources, ".checker-"));
  const dir = join(temp, "runtime");
  try {
    mkdirSync(dir);
    for (const name of ["electron", "ffmpeg"]) {
      const file = join(temp, `${name}.zip`);
      writeFileSync(file, await archive(name, hashes[target][name]));
      if (windows) execFileSync("tar.exe", ["-xf", file, "-C", dir]);
      else execFileSync("unzip", ["-qo", file, "-d", dir]);
    }
    // Offscreen software rendering needs neither the Electron demo nor GPU shader compilers.
    const gpu = windows
      ? ["dxcompiler.dll", "d3dcompiler_47.dll", "vulkan-1.dll", "vk_swiftshader.dll"]
      : ["libvulkan.so.1", "libvk_swiftshader.so"];
    for (const file of ["resources/default_app.asar", "vk_swiftshader_icd.json", ...gpu]) rmSync(join(dir, file));
    writeFileSync(join(dir, "NOTICE.txt"), notice);
    // The checker has no visible UI and uses a fixed locale, independent of the desktop language.
    for (const file of readdirSync(join(dir, "locales"))) {
      if (file !== "en-US.pak") rmSync(join(dir, "locales", file));
    }
    const app = join(dir, "resources/app");
    mkdirSync(app);
    copyFileSync(verifierSource, join(app, "verifier.cjs"));
    writeFileSync(join(app, "package.json"), manifest);
    if (!windows) chmodSync(join(dir, verifierExe), 0o755);
    if (!verifierReady(dir)) throw new Error("Incomplete overlay checker for " + target);
    renameSync(dir, join(resources, "verifier"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
