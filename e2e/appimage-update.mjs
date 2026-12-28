// Manual Linux integration: set APPIMAGETOOL and APPIMAGE_RUNTIME, then run node e2e/appimage-update.mjs.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, createReadStream, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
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
  for (const version of ["0.2.0", "0.2.12"]) {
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
  writeFileSync(join(dir, "stale.json"), sign("sign", "0.2.13", "1", origin, `${target}=${dir}/0.2.0.AppImage`));
  writeFileSync(join(dir, "older.json"), sign("sign", "0.1.9", "1", origin, `${target}=${dir}/0.2.12.AppImage`));
  writeFileSync(join(dir, "beta.json"), sign("sign", "0.2.12", "2", origin, `${target}=${dir}/0.2.12.AppImage`));
}

function populate(profile) {
  const model = "piper-lessac-medium";
  const voice = {
    "piper/piper": "test engine",
    "piper/espeak-ng-data/voice": "test data",
    [`models/${model}/en_US-lessac-medium.onnx`]: "downloaded voice",
    [`models/${model}/en_US-lessac-medium.onnx.json`]: "{}",
  };
  for (const [file, contents] of Object.entries(voice)) {
    const path = join(profile, "tts", file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents, { mode: 0o700 });
  }
  const db = new DatabaseSync(profile + "goofs.db");
  db.exec(readFileSync("/e2e/fixtures/sqlite-migrations/v0.3.6.sql", "utf8"));
  db.exec(`INSERT INTO settings VALUES ('integration.tts.mode','local',1),('integration.tts.local.model','${model}',1)`);
  db.close();
  return () => {
    for (const [file, contents] of Object.entries(voice)) {
      assert(readFileSync(join(profile, "tts", file), "utf8") === contents, "preserved " + file);
    }
    const db = new DatabaseSync(profile + "goofs.db", { readOnly: true });
    const setting = db.prepare("SELECT value FROM settings WHERE key = ?");
    assert(setting.get("integration.tts.mode").value === "local" &&
      setting.get("integration.tts.local.model").value === model, "saved local voice selection");
    db.close();
  };
}

function seedResources(root) {
  for (const name of ["0.1.9", "0.1.10", "0.1.11", "0.2.10", "0.9.0", "0.1.3-backup", "0.1.4"]) {
    const path = join(root, name);
    mkdirSync(join(path, "node/bin"), { recursive: true });
    if (name !== "0.1.11") {
      for (const dir of ["goofs", "harness", "prompts", "node_modules"]) mkdirSync(join(path, dir));
    }
    for (const file of ["sidecar.mjs", "node/bin/node", "update.pub", "library.pub"]) {
      writeFileSync(join(path, file), name);
    }
  }
  writeFileSync(join(root, "0.2.10/.pending-launch"), "never reached a frame");
  writeFileSync(join(root, "0.1.4/notes"), "not part of the package");
  mkdirSync(join(root, ".goofs-retired-2aa1626d-93af-4e49-8935-742ced973bb2/node"), { recursive: true });
  mkdirSync(join(root, ".stage.keep"));
  symlinkSync("0.9.0", join(root, "0.1.5"));
  writeFileSync(join(root, "sidecar.mjs"), "unversioned");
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
  const resources = profile + "resources";
  const checkVoice = populate(profile);
  seedResources(resources);
  const read = name => JSON.parse(readFileSync(name));
  const updates = profile + "updates/beta/";
  const ready = () => existsSync(updates + "staged-linux.json");
  const health = async version => {
    const service = read(profile + "service.json");
    const response = await fetch(`http://127.0.0.1:${service.port}/health`);
    return (await response.json()).version === version;
  };
  const x = (...args) => command("xdotool", args, env);
  const openUpdates = async () => {
    const win = await waitFor(() => x("search", "--onlyvisible", "--name", "Goofs Factory"), { label: "visible Rune window" });
    x("windowfocus", win.split("\n")[0], "key", "ctrl+comma");
    await delay(400);
    x("mousemove", "120", "434", "click", "1");
    await delay(400);
  };
  const check = async (label, offer, truncate = false) => {
    next = { manifest: JSON.stringify(offer), truncate, disconnect: offer === null };
    // Only a completed check enables the next click. Inspect staging before serving its response.
    await waitFor(() => {
      if (serving === next) return true;
      x("mousemove", "314", "392", "click", "1");
      return false;
    }, { timeout: 15000, interval: 400, label: "manual update check: " + label });
    assert(!serving.wasReady, "no rejected update staged before " + label);
    return serving;
  };
  const recovery = async () => {
    const image = "/case/recovery.AppImage";
    const root = "/case/recovery/goofs-factory-beta/profile/";
    const dir = root + "updates/beta/";
    const receipt = dir + "installed-linux.json";
    cpSync(app, image);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { dev, ino } = statSync(image);
    writeFileSync(receipt, JSON.stringify({ dev, ino, version: "0.2.12", sha256: read("beta.json").release.targets[target].sha256 }));
    writeFileSync("/case/xdg-open", '#!/bin/sh\nprintf "%s" "$1" > /case/opened-url\n', { mode: 0o700 });
    const child = spawn(image, [], {
      env: { ...env, XDG_DATA_HOME: "/case/recovery", PATH: "/case:" + env.PATH, GOOFS_OBS_RUNNING: "0" },
      stdio: "inherit",
    });
    await openUpdates();
    const identity = read(root + "service.json").install_capability;
    renameSync(receipt, receipt + ".seen");
    // Make the relaunched app lose its in-place update target while fetching the signed offer.
    next = { manifest: readFileSync("beta.json"), move: image };
    x("mousemove", "314", "392", "click", "1");
    await delay(500);
    x("mousemove", "810", "402", "click", "1");
    await waitFor(() => child.exitCode === 0 && serving === next, { timeout: 30000, label: "restart without installing" });
    await openUpdates();
    assert(identity && read(root + "service.json").install_capability === identity, "restart kept the profile");
    await waitFor(() => {
      if (existsSync("opened-url")) return true;
      x("mousemove", "314", "392", "click", "1");
      return false;
    }, { interval: 400, label: "manual update opened the browser" });
    assert(readFileSync("opened-url", "utf8") === "https://github.com/arthurka-o/goofs-factory/releases", "official releases page");
    assert(!serving.downloaded && !existsSync(dir + "staged-linux.json"), "manual update did not install a payload");
    x("key", "ctrl+q");
    await waitFor(() => !spawnSync("xdotool", ["search", "--onlyvisible", "--name", "Goofs Factory"], { env }).stdout.length,
      { label: "restarted window closed" });
    next = { manifest: readFileSync("current.json") };
    checks = 0;
  };
  const rollback = async (afterExit, upgrade) => {
    const blocked = resources + "/0.2.12";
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
      // Staging precedes the next UI refresh. Retry until the supervisor starts.
      await waitFor(async () => {
        if (logSize() > before) return true;
        x("mousemove", "314", "392", "click", "1");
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
      if (serving.move && existsSync(serving.move)) renameSync(serving.move, serving.move + ".moved");
      if (serving.disconnect) return req.socket.destroy();
      return res.end(serving.manifest);
    }
    serving.downloaded = true;
    if (req.url !== "/0.2.12.AppImage") return res.writeHead(404).end();
    if (serving.truncate) {
      return createReadStream("0.2.12.AppImage", { end: 65535 }).pipe(res);
    }
    createReadStream("0.2.12.AppImage").pipe(res);
  });
  server.listen(39574, "127.0.0.1");
  await once(server, "listening");
  try {
    await waitFor(() => existsSync("/tmp/.X11-unix/X92"), { label: "private display" });
    await recovery();
    const upgrade = read("beta.json");
    let identity, panel;
    for (const phase of ["busy", "install", "verify"]) {
      const child = spawn(app, [], {
        env: { ...env, GOOFS_OBS_RUNNING: phase === "busy" ? "1" : "0" },
        stdio: ["inherit", "inherit", phase === "busy" ? "pipe" : "inherit"],
      });
      let log = "";
      child.stderr?.setEncoding("utf8").on("data", chunk => {
        log += chunk;
        process.stderr.write(chunk);
      });
      const failure = reason => waitFor(() => stripVTControlCharacters(log).includes("desktop update failed reason=" + reason),
        { label: "update failure: " + reason });
      const exit = once(child, "exit");
      await waitFor(() => health(phase === "verify" ? "0.2.12" : "0.2.0"), { timeout: 30000, label: phase + " version" });
      const service = read(profile + "service.json");
      identity ??= service.install_capability;
      assert(identity && service.install_capability === identity, "same profile");
      checkVoice();
      await openUpdates();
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
        await waitFor(() => !existsSync(resources + "/0.1.9"), { label: "removed oldest packaged tools" });
        assert(existsSync(resources + "/0.1.10/sidecar.mjs"), "kept newest older version in numeric order");
        await waitFor(() => readdirSync(resources).every(name => !name.startsWith(".goofs-retired-")),
          { label: "finished interrupted cleanup" });
        assert(!existsSync(resources + "/0.2.0/.pending-launch"), "confirmed launch with the packaged font license");
        assert(existsSync(resources + "/0.2.0/Inter-LICENSE.txt"), "included the font license");
        assert(checks === 1 && !ready(), "opening the window did not double-check");
        const current = read("current.json");
        const mismatched = structuredClone(upgrade);
        mismatched.release.targets[target].signature = current.release.targets[target].signature;
        const disconnected = await check("lost connection", null);
        await failure("Connection");
        assert(!disconnected.downloaded && !ready(), "a lost connection never reaches the download");
        const older = await check("older release", read("older.json"));
        const other = await check("wrong channel", { ...upgrade, channel: "stable" });
        const invalid = await check("mismatched signature", mismatched);
        await failure("Check");
        const partial = await check("short transfer", upgrade, true);
        await failure("Download");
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
        assert(existsSync(profile + "resources/0.2.12/sidecar.mjs"), "matching resources");
        await waitFor(() => !existsSync(resources + "/0.1.10") && !existsSync(resources + "/0.2.10"),
          { label: "retired old and never-launched packages" });
        assert(existsSync(resources + "/0.2.0/sidecar.mjs"), "previous working version available after skipping releases");
        assert(existsSync(resources + "/0.1.11/sidecar.mjs"), "incomplete resources left alone without displacing recovery");
        assert(!existsSync(resources + "/0.2.12/.pending-launch"), "new launch confirmed");
        for (const file of ["0.9.0/sidecar.mjs", "0.1.3-backup/sidecar.mjs", "0.1.4/notes", "0.1.5/sidecar.mjs", "sidecar.mjs", ".stage.keep"]) {
          assert(existsSync(join(resources, file)), "kept unrelated or newer resources: " + file);
        }
        checkVoice();
      } else {
        await waitFor(ready, { timeout: 60000, label: "signed staged release" });
      }
      if (phase === "install") {
        for (const afterExit of [false, true]) {
          if (afterExit) next = { manifest: JSON.stringify(upgrade) };
          await rollback(afterExit, upgrade);
          checkVoice();
          assert(existsSync(resources + "/0.1.10/sidecar.mjs"), "failure kept recovery resources");
          assert(child.signalCode === null && (child.exitCode !== null) === afterExit, "original process survived only the pre-launch failure");
          assert(read(profile + "service.json").install_capability === identity, "profile after rollback");
          if (afterExit) {
            await waitFor(() => serving === next, { label: "restored build checks the same offer" });
            await openUpdates();
          }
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
        assert(readFileSync(app).equals(readFileSync("0.2.12.AppImage")), "signed bytes installed");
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
