import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assert, freePort, waitFor } from "./lib/util.mjs";
import { checkWindowsRuntime } from "./lib/windows-runtime.mjs";

const windows = process.platform === "win32";
const version = process.env.GOOFS_UPDATE_VERSION;
assert(version && process.argv[2], "expected an update version and installer output");
const root = mkdtempSync(join(tmpdir(), "Goofs Beta "));
const profile = windows ? join(root, "Goofs Factory") : join(root, "goofs-factory-beta/profile");
const env = { ...process.env, HOME: root, LOCALAPPDATA: root, USERPROFILE: root, XDG_STATE_HOME: root, XDG_DATA_HOME: root };
for (const key of ["GOOFS_WORKSPACE", "GOOFS_CURATED_GOOFS", "NODE_PATH"]) delete env[key];
let exe = resolve(process.argv[2]);
if (!windows) {
  // Launch AppRun directly so the test owns the process even on runners without FUSE.
  execFileSync(exe, ["--appimage-extract"], { cwd: root, stdio: "ignore", timeout: 60000 });
  const app = join(root, "squashfs-root");
  exe = join(app, "AppRun");
  for (const size of [16, 24, 32, 48, 64, 128, 256, 1024]) {
    const icon = readFileSync(join(app, `usr/share/icons/hicolor/${size}x${size}/apps/goofs-factory.png`));
    assert(icon.readUInt32BE(16) === size && icon.readUInt32BE(20) === size, `${size}px launcher icon`);
    assert(icon.equals(readFileSync(new URL(`../assets/icons/${size}.png`, import.meta.url))), `${size}px artwork`);
    if (size === 256) assert(icon.equals(readFileSync(join(app, "goofs-factory.png"))), "AppImage icon");
  }
}
if (process.env.GOOFS_CHANGELOG) {
  const binary = windows ? exe : join(root, "squashfs-root/usr/bin/goofs-factory");
  assert(readFileSync(binary).includes(readFileSync(process.env.GOOFS_CHANGELOG)), "embedded release notes match the release artifact");
}
const port = await freePort();
env.GOOFS_LAUNCH_START_MS = String(Date.now());
const child = spawn(exe, ["--port", String(port)], { cwd: root, env, stdio: "inherit" });
const exit = once(child, "exit");
try {
  await waitFor(() => {
    if (child.exitCode !== null || child.signalCode) return true;
    const records = readFileSync(join(root, "goofs-factory-iterations.jsonl"), "utf8");
    return records.trim().split("\n").some(line => {
      const row = JSON.parse(line);
      return row.event === "firstDataDraw" && row.version === version;
    });
  }, { timeout: 60000, interval: 200, label: "populated beta window at " + version });
  assert(child.exitCode === null && !child.signalCode, "desktop stayed open");
  const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) });
  assert(response.ok && (await response.json()).version === version, "matching overlay server");
  const resources = join(profile, "resources", version);
  if (windows) checkWindowsRuntime(exe, resources);
  assert(readFileSync(join(resources, "Inter-LICENSE.txt")).equals(
    readFileSync(new URL("../assets/fonts/Inter-LICENSE.txt", import.meta.url))), "Inter font license");
  for (const file of ["library.pub", "update.pub", "sidecar.mjs", "goofs/tomato-throw/goof.json"]) {
    assert(existsSync(join(resources, file)), "packaged " + file);
  }
  execFileSync(join(resources, windows ? "node/node.exe" : "node/bin/node"), ["-e", `
    require("typescript");
    require("esbuild").transformSync("const score: number = 1", {loader: "ts"});
  `], { cwd: resources, env, timeout: 30000, stdio: "inherit" });
  console.log("Beta package: compiler, native window and overlay server OK");
} finally {
  if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
  await exit;
}
