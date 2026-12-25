// Manual Linux integration: set APPIMAGETOOL and APPIMAGE_RUNTIME, then run node e2e/appimage-update.mjs.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, createReadStream, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
  writeFileSync(join(dir, "stale.json"), sign("sign", "0.2.2", "1", origin, `${target}=${dir}/0.2.0.AppImage`));
  writeFileSync(join(dir, "older.json"), sign("sign", "0.1.9", "1", origin, `${target}=${dir}/0.2.1.AppImage`));
  writeFileSync(join(dir, "beta.json"), sign("sign", "0.2.1", "2", origin, `${target}=${dir}/0.2.1.AppImage`));
}

async function exercise() {
  const env = {
    PATH: "/tools/bin:/usr/bin", LD_LIBRARY_PATH: "/tools/lib", DISPLAY: ":92", HOME: "/case", TMPDIR: "/case", XDG_RUNTIME_DIR: "/case",
    APPIMAGE_EXTRACT_AND_RUN: "1", GOOFS_FILE_SECRETS: "1", XDG_DATA_HOME: "/case/data",
  };
  let next = { manifest: readFileSync("current.json") };
  let serving;
  let checks = 0;
  const app = "/case/0.2.0.AppImage";
  const profile = "data/goofs-factory-beta/profile/";
  const read = name => JSON.parse(readFileSync(name));
  const updates = profile + "updates/beta/";
  const ready = () => existsSync(updates + "staged-linux.json");
  const health = async version => {
    const service = read(profile + "service.json");
    const response = await fetch(`http://127.0.0.1:${service.port}/health`);
    return (await response.json()).version === version;
  };
  const x = (...args) => command("xdotool", args, env);
  const check = async (label, offer, truncate = false) => {
    next = { manifest: JSON.stringify(offer), truncate };
    // Only a completed check enables the next click. Inspect staging before serving its response.
    await waitFor(() => {
      if (serving === next) return true;
      x("mousemove", "165", "777", "click", "1");
      return false;
    }, { timeout: 15000, interval: 400, label: "manual update check: " + label });
    assert(!serving.wasReady, "no rejected update staged before " + label);
    return serving;
  };
  const rollback = async (afterExit, upgrade) => {
    const resources = profile + "resources";
    const blocked = resources + "/0.2.1";
    const mode = statSync(resources).mode;
    const timing = updates + "apply-timing.json";
    const previous = existsSync(timing) && read(timing).pid;
    const staged = read(updates + "staged-linux.json");
    const log = updates + "apply.log";
    const logSize = () => statSync(log, { throwIfNoEntry: false })?.size ?? 0;
    const before = logSize();
    // AppRun needs a writable parent. A file at the version path instead trips AppCore after handoff.
    if (afterExit) writeFileSync(blocked, "", { flag: "wx" });
    else chmodSync(resources, 0o555);
    try {
      // Staging precedes the sidebar refresh. Retry the confirmation until the supervisor starts.
      await waitFor(async () => {
        if (logSize() > before) return true;
        x("mousemove", "120", "777", "click", "1");
        await delay(500);
        x("mousemove", "810", "402", "click", "1");
        return false;
      }, { timeout: 15000, interval: 800, label: "Restart to update confirmation" });
      const report = await waitFor(() => {
        const current = read(timing);
        return current.pid !== previous && current;
      }, { timeout: 45000, label: "failed replacement handoff" });
      const marks = report.marks_delta_us;
      assert(report.relaunch && !report.ok && "helper.swapped" in marks && "helper.rolled_back" in marks, "swapped and rolled back");
      assert(("helper.ready_main" in marks) === afterExit && ("helper.old_exited" in marks) === afterExit, "expected launch failure phase");
      assert(("helper.go_sent" in marks) === afterExit && !("helper.ready_frame" in marks), "replacement never presented a frame");
      const failure = read(updates + "apply-error.json");
      assert(failure.kind === "replacement_crashed" && failure.digest === upgrade.release.targets[target].sha256, "failed release recorded");
      assert(!ready() && !existsSync(join(staged.root ?? updates, staged.dir)), "failed staging directory and receipt retired");
      assert(!existsSync(updates + "installed-linux.json"), "no successful install receipt");
      const restored = createHash("sha256").update(readFileSync(app)).digest("hex");
      assert(restored === read("current.json").release.targets[target].sha256, "original AppImage restored");
      await waitFor(() => health("0.2.0"), { timeout: 30000, label: "original version healthy after rollback" });
      console.error("AppImage update: rolled back", afterExit ? "after exit" : "before exit", "via", report.swapped_via);
    } finally {
      if (afterExit) rmSync(blocked);
      else chmodSync(resources, mode);
    }
  };
  const xserver = spawn("Xvfb", [env.DISPLAY, "-screen", "0", "1280x800x24", "-nolisten", "tcp", "-noreset"], { env });
  const server = createServer((req, res) => {
    if (req.url === "/beta.json") {
      checks++;
      serving = next;
      serving.wasReady = ready();
      return res.end(serving.manifest);
    }
    serving.downloaded = true;
    if (req.url !== "/0.2.1.AppImage") return res.writeHead(404).end();
    if (serving.truncate) {
      return createReadStream("0.2.1.AppImage", { end: 65535 }).pipe(res);
    }
    createReadStream("0.2.1.AppImage").pipe(res);
  });
  server.listen(39574, "127.0.0.1");
  await once(server, "listening");
  try {
    await waitFor(() => existsSync("/tmp/.X11-unix/X92"), { label: "private display" });
    const upgrade = read("beta.json");
    let identity, panel;
    for (const phase of ["busy", "install", "verify"]) {
      const child = spawn(app, [], { env: { ...env, GOOFS_OBS_RUNNING: phase === "busy" ? "1" : "0" }, stdio: "inherit" });
      const exit = once(child, "exit");
      await waitFor(() => health(phase === "verify" ? "0.2.1" : "0.2.0"), { timeout: 30000, label: phase + " version" });
      const service = read(profile + "service.json");
      identity ??= service.install_capability;
      assert(identity && service.install_capability === identity, "same profile");
      const fixture = "/e2e/fixtures/chat-identity";
      const saved = "data/goofs-factory-beta/Goofs/goofs/chat-identity";
      const compiled = join(saved, "panel.json");
      if (phase === "install") {
        panel = readFileSync(compiled);
        assert(JSON.parse(panel).nodes.some(node => node.props.value === "Chat identity"), "compiled fixture panel");
      }
      if (phase === "busy") {
        cpSync(fixture, saved, { recursive: true });
        await waitFor(() => checks === 1, { label: "startup check" });
        // Allow the 1.5s bridge tick to paint the current-version footer on the fixed 1280×800 display.
        await delay(2000);
        assert(checks === 1 && !ready(), "opening the window did not double-check");
        const current = read("current.json");
        const mismatched = structuredClone(upgrade);
        mismatched.release.targets[target].signature = current.release.targets[target].signature;
        const older = await check("older release", read("older.json"));
        const other = await check("wrong channel", { ...upgrade, channel: "stable" });
        const invalid = await check("mismatched signature", mismatched);
        const partial = await check("short transfer", upgrade, true);
        assert(!older.downloaded && !other.downloaded && !invalid.downloaded, "version, channel and signature checked before download");
        await check("retry", upgrade);
        assert(partial.downloaded, "the incomplete download was attempted");
      }
      if (phase === "verify") {
        await waitFor(() => serving === next, { label: "startup check after restart" });
        const stale = serving;
        await check("current after stale sequence", upgrade);
        assert(!stale.downloaded, "a higher version with a stale sequence was rejected before download");
        assert(readFileSync(compiled).equals(panel), "preserved the compiled panel");
        for (const name of readdirSync(fixture)) {
          assert(readFileSync(join(saved, name)).equals(readFileSync(join(fixture, name))), "preserved " + name);
        }
        assert(existsSync(profile + "resources/0.2.1/sidecar.mjs"), "matching resources");
      } else {
        await waitFor(ready, { timeout: 60000, label: "signed staged release" });
      }
      if (phase === "install") {
        for (const afterExit of [false, true]) {
          if (afterExit) next = { manifest: JSON.stringify(upgrade) };
          await rollback(afterExit, upgrade);
          assert(child.signalCode === null && (child.exitCode !== null) === afterExit, "original process survived only the pre-launch failure");
          assert(read(profile + "service.json").install_capability === identity, "profile after rollback");
          if (afterExit) await waitFor(() => serving === next, { label: "restored build checks the same offer" });
          const startup = serving;
          const retry = await check("manual retry after rollback", upgrade);
          if (afterExit) assert(!startup.downloaded, "failed build not automatically retried");
          await waitFor(ready, { timeout: 60000, label: "restaged after rollback" });
          assert(retry.downloaded && !existsSync(updates + "apply-error.json"), "manual retry cleared the failure and downloaded again");
        }
      }
      const win = await waitFor(() => x("search", "--onlyvisible", "--name", "Goofs Factory"), { label: "visible Rune window" });
      x("windowfocus", win.split("\n")[0], "key", "ctrl+q");
      if (phase !== "install") {
        await waitFor(() => child.exitCode !== null || child.signalCode !== null, { label: phase + " quit" });
        await exit;
      }
      if (phase === "busy") assert(ready(), "active OBS postponed installation");
      if (phase === "install") {
        // The supervisor relaunched this window. Its quit is observed through the new install receipt.
        await waitFor(() => existsSync(updates + "installed-linux.json"), { timeout: 30000, label: "install on quit" });
        assert(readFileSync(app).equals(readFileSync("0.2.1.AppImage")), "signed bytes installed");
        next = { manifest: readFileSync("stale.json") };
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
      // The nested sidecar sandbox mounts private filesystems over these directories.
      "--dir", "/home", "--dir", "/root", "--dir", "/run", "--dir", "/var",
      "--dir", "/tmp/.X11-unix", "--ro-bind", process.execPath, "/node", "--ro-bind", "e2e", "/e2e",
      "--ro-bind", "scripts/debug", "/scripts/debug",
      "--setenv", "APPIMAGE_EXTRACT_AND_RUN", "1", "--setenv", "TMPDIR", "/case",
      "--ro-bind", process.env.GOOFS_X11_TOOLS ?? "/usr", "/tools",
      "--bind", dir, "/case", "--chdir", "/case", "/node", "/e2e/appimage-update.mjs", "--inside"]);
    console.log("AppImage update: refused invalid offers, retried a short download, deferred with OBS and preserved the profile and goof on upgrade");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
