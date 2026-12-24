// Manual Linux integration: set APPIMAGETOOL and APPIMAGE_RUNTIME, then run node e2e/appimage-update.mjs.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createReadStream, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assert, waitFor } from "./lib/util.mjs";

const origin = "http://127.0.0.1:39574/";
const target = process.arch === "arm64" ? "linux-aarch64" : "linux-x86_64";
const command = (file, args, env = process.env) =>
  execFileSync(file, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 1_200_000 }).trim();

function build(dir) {
  delete process.env.GOOFS_UPDATE_KEY;
  const keys = join(dir, "keys");
  const sign = (method, ...args) => command(process.execPath, ["scripts/update-feed.mjs", method, "beta", keys, ...args]);
  const key = sign("keygen");
  for (const version of ["0.2.0", "0.2.1"]) {
    const env = {
      ...process.env, GOOFS_UPDATE_CHANNEL: "beta", GOOFS_UPDATE_KEY: key,
      GOOFS_UPDATE_URL: origin + "beta.json", GOOFS_UPDATE_VERSION: version,
    };
    delete env.GOOFS_BETA_URL;
    command("cargo", ["build", "--locked", "-p", "goofs-desktop", "--bin", "goofs-factory"], env);
    const bin = join(env.CARGO_TARGET_DIR ?? "target", "debug/goofs-factory");
    const out = join(dir, version);
    command(process.execPath, ["scripts/package-desktop.mjs", "--bin", bin, "--out", out], env);
    cpSync(join(out, `GoofsFactory-${target.slice(6)}.AppImage`), join(dir, version + ".AppImage"));
  }
  writeFileSync(join(dir, "current.json"), sign("sign", "0.2.0", "1", origin, `${target}=${dir}/0.2.0.AppImage`));
  writeFileSync(join(dir, "beta.json"), sign("sign", "0.2.1", "2", origin, `${target}=${dir}/0.2.1.AppImage`));
}

async function exercise() {
  const env = {
    PATH: "/tools/bin:/usr/bin", LD_LIBRARY_PATH: "/tools/lib", DISPLAY: ":92", HOME: "/case", TMPDIR: "/case", XDG_RUNTIME_DIR: "/case",
    APPIMAGE_EXTRACT_AND_RUN: "1", GOOFS_FILE_SECRETS: "1", XDG_DATA_HOME: "/case/data",
  };
  let manifest = readFileSync("current.json");
  let checks = 0;
  const app = "/case/0.2.0.AppImage";
  const profile = "data/goofs-factory-beta/profile/";
  const read = name => JSON.parse(readFileSync(profile + name));
  const ready = () => existsSync(profile + "updates/beta/staged-linux.json");
  const x = (...args) => command("xdotool", args, env);
  const xserver = spawn("Xvfb", [env.DISPLAY, "-screen", "0", "1280x800x24", "-nolisten", "tcp", "-noreset"], { env });
  const server = createServer((req, res) => {
    if (req.url === "/beta.json") {
      checks++;
      return res.end(manifest);
    }
    if (req.url !== "/0.2.1.AppImage") return res.writeHead(404).end();
    createReadStream("0.2.1.AppImage").pipe(res);
  });
  server.listen(39574, "127.0.0.1");
  await once(server, "listening");
  try {
    await waitFor(() => existsSync("/tmp/.X11-unix/X92"), { label: "private display" });
    let identity;
    for (const phase of ["busy", "install", "verify"]) {
      const child = spawn(app, [], { env: { ...env, GOOFS_OBS_RUNNING: phase === "busy" ? "1" : "0" }, stdio: "inherit" });
      const exit = once(child, "exit");
      await waitFor(async () => {
        const service = read("service.json");
        const response = await fetch(`http://127.0.0.1:${service.port}/health`);
        return (await response.json()).version === (phase === "verify" ? "0.2.1" : "0.2.0");
      }, { timeout: 30000, label: phase + " version" });
      const service = read("service.json");
      identity ??= service.install_capability;
      assert(identity && service.install_capability === identity, "same profile");
      const marker = "data/goofs-factory-beta/Goofs/kept.txt";
      if (phase === "busy") {
        writeFileSync(marker, "keep");
        await waitFor(() => checks === 1, { label: "startup check" });
        // Allow the 1.5s bridge tick to paint the current-version footer on the fixed 1280×800 display.
        await delay(2000);
        assert(checks === 1 && !ready(), "opening the window did not double-check");
        manifest = readFileSync("beta.json");
        x("mousemove", "165", "777", "click", "1");
        await waitFor(() => checks === 2, { timeout: 8000, label: "bottom-left manual check" });
      }
      if (phase === "verify") {
        assert(readFileSync(marker, "utf8") === "keep", "preserved workspace");
        assert(existsSync(profile + "resources/0.2.1/sidecar.mjs"), "matching resources");
      } else {
        await waitFor(ready, { timeout: 60000, label: "signed staged release" });
      }
      const win = await waitFor(() => x("search", "--onlyvisible", "--name", "Goofs Factory"), { label: "visible Rune window" });
      x("windowfocus", win.split("\n")[0], "key", "ctrl+q");
      await waitFor(() => child.exitCode !== null || child.signalCode !== null, { label: phase + " quit" });
      await exit;
      if (phase === "busy") assert(ready(), "active OBS postponed installation");
      if (phase === "install") {
        await waitFor(() => existsSync(profile + "updates/beta/installed-linux.json"), { timeout: 30000, label: "install on quit" });
        assert(readFileSync(app).equals(readFileSync("0.2.1.AppImage")), "signed bytes installed");
      }
    }
  } finally {
    server.close();
    xserver.kill();
  }
}

if (process.argv[2] === "--inside") {
  assert(process.cwd() === "/case" && existsSync("/case/beta.json"), "private update sandbox");
  const { runPackagedSmoke } = await import("../scripts/debug/packaged.mjs");
  const { report } = await runPackagedSmoke({ app: "/case/0.2.0.AppImage" });
  assert(report.ok && report.health.ok && report.profileRemoved, "packaged smoke: " + (report.error ?? "health or cleanup"));
  assert(report.profile.endsWith("/goofs-factory-beta/profile") && report.profileFiles.includes("goofs.db"), "AppRun chose the beta profile");
  await exercise();
} else {
  assert(process.platform === "linux" && process.env.APPIMAGETOOL && process.env.APPIMAGE_RUNTIME, "Linux AppImage tooling");
  const dir = mkdtempSync(join(tmpdir(), "goofs-upgrade-"));
  try {
    build(dir);
    command("bwrap", ["--die-with-parent", "--unshare-net", "--unshare-pid", "--ro-bind", "/usr", "/usr",
      "--ro-bind", "/etc", "/etc", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
      "--symlink", "usr/lib", "/lib64", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
      "--dir", "/tmp/.X11-unix", "--ro-bind", process.execPath, "/node", "--ro-bind", "e2e", "/e2e",
      "--ro-bind", "scripts/debug", "/scripts/debug",
      "--setenv", "APPIMAGE_EXTRACT_AND_RUN", "1", "--setenv", "TMPDIR", "/case",
      "--ro-bind", process.env.GOOFS_X11_TOOLS ?? "/usr", "/tools",
      "--bind", dir, "/case", "--chdir", "/case", "/node", "/e2e/appimage-update.mjs", "--inside"]);
    console.log("AppImage update: staged, deferred with OBS, installed on quit and preserved profile and workspace");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
