import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assert, freePort, waitFor } from "./lib/util.mjs";
import { checkWindowsRuntime } from "./lib/windows-runtime.mjs";
import { checkPackagedVerifier } from "./lib/packaged-verifier.mjs";

assert(process.platform === "win32" && process.argv[2], "pass the unpacked Windows package directory");
const app = resolve(process.argv[2]);
const exe = join(app, "goofs-factory.exe");
const resources = join(app, "resources");
const root = mkdtempSync(join(tmpdir(), "Goofs Windows smoke "));
const env = { ...process.env, LOCALAPPDATA: root, USERPROFILE: root, XDG_STATE_HOME: root };
for (const key of ["HOME", "GOOFS_WORKSPACE", "GOOFS_CURATED_GOOFS", "NODE_PATH"]) delete env[key];

checkWindowsRuntime(exe, resources);
execFileSync(exe, ["--check-overlay"], { cwd: root, env, timeout: 60_000, windowsHide: true });
checkPackagedVerifier(join(resources, "verifier"));
for (const file of ["library.pub", "update.pub", "sidecar.mjs", "goofs/tomato-throw/goof.json",
  "overlay/assets.json", "overlay/shell.js", "overlay/pixi.backend.js"]) {
  assert(existsSync(join(resources, file)), "packaged " + file);
}
execFileSync(join(resources, "node/node.exe"), ["-e", `
  require("typescript");
  require("esbuild").transformSync("const score: number = 1", {loader: "ts"});
`], { cwd: resources, env, timeout: 30000, stdio: "inherit" });

const port = await freePort();
env.GOOFS_LAUNCH_START_MS = String(Date.now());
const child = spawn(exe, ["--port", String(port)], { cwd: root, env, stdio: "inherit" });
const exit = once(child, "exit");
try {
  const ready = waitFor(() => {
    if (child.exitCode !== null || child.signalCode) return true;
    const records = readFileSync(join(root, "goofs-factory-iterations.jsonl"), "utf8");
    return records.trim().split("\n").some(line => JSON.parse(line).event === "firstDataDraw");
  }, { timeout: 60000, interval: 200, label: "a populated native Rune window" });
  await Promise.race([ready, exit]);
  assert(child.exitCode === null && !child.signalCode, "desktop stayed open: " + child.exitCode);
  assert(existsSync(join(root, "Goofs Factory/goofs.db")), "fresh Windows profile");
  assert(existsSync(join(root, "Goofs")), "fresh workspace");
  assert(!existsSync(join(app, "scratch")), "sidecar scratch stays outside the package");
  const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) });
  assert(response.ok && (await response.json()).ok, "packaged overlay server");
  console.log("Windows package: compiler, native window, profile and overlay server OK");
} finally {
  if (child.exitCode === null && !child.signalCode) child.kill();
  await exit;
}
