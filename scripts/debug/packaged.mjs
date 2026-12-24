import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { linkProfileResources } from "../../e2e/lib/desktop.mjs";
import { freePort } from "../../e2e/lib/util.mjs";
import { redactText, redactValue } from "./redact.mjs";

function resolveTarget(options) {
  if (options.bin && options.bin !== true) return { command: resolve(options.bin), packagedResources: null };
  if (!options.app || options.app === true) throw new Error("--bin PATH or --app PATH is required");
  const target = resolve(options.app);
  if (!existsSync(target)) throw new Error("packaged app not found: " + target);
  if (!statSync(target).isDirectory()) return { command: target, launcher: process.platform === "linux" };
  const appRun = join(target, "AppRun");
  if (existsSync(appRun)) return { command: appRun, launcher: true };
  const candidates = [
    join(target, "usr", "bin", "goofs-factory"),
    join(target, "goofs-factory"),
    join(target, "app", "usr", "bin", "goofs-factory"),
  ];
  const command = candidates.find((candidate) => existsSync(candidate));
  if (!command) throw new Error("no goofs-factory binary in " + target);
  const resourceCandidates = [
    join(target, "usr", "share", "goofs-factory", "resources"),
    join(target, "resources"),
    join(target, "app", "usr", "share", "goofs-factory", "resources"),
  ];
  return { command, packagedResources: resourceCandidates.find((candidate) => existsSync(candidate)) ?? null };
}

function waitForReady(child, state) {
  return new Promise((resolvePromise) => {
    let buffer = "";
    const done = (value) => {
      clearTimeout(timer);
      resolvePromise(value);
    };
    const timer = setTimeout(() => done({ ready: null, error: "ready timeout" }), state.readyTimeoutMs);
    const onStdout = (chunk) => {
      buffer += chunk.toString();
      for (const line of buffer.split("\n")) {
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line);
          if (message.event === "ready" && typeof message.url === "string") {
            child.stdout.off("data", onStdout);
            return done({ ready: message });
          }
        } catch {}
      }
    };
    child.stdout.on("data", onStdout);
    child.once("exit", (code, signal) => {
      child.stdout.off("data", onStdout);
      done({ ready: null, exit: { code, signal }, stderr: state.stderr.join("") });
    });
    child.once("error", (error) => {
      child.stdout.off("data", onStdout);
      done({ ready: null, error: error.message ?? String(error) });
    });
  });
}

async function waitExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return { code: child.exitCode, signal: child.signalCode };
  }
  return await new Promise((resolvePromise) => {
    const timer = setTimeout(() => resolvePromise({ timeout: true }), timeoutMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal });
    });
  });
}

function stopDesktop(child, pid) {
  if (process.platform !== "linux" || pid === child.pid) return child.kill("SIGTERM");
  // Extract-and-run keeps the AppImage runtime alive while its direct child runs the desktop.
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("invalid desktop PID");
  const parent = readFileSync(`/proc/${pid}/status`, "utf8").match(/^PPid:\s+(\d+)$/m);
  if (Number(parent?.[1]) !== child.pid) {
    throw new Error("the ready PID is not a child of the packaged launcher");
  }
  process.kill(pid, "SIGTERM");
}

function killTest(child) {
  if (process.platform !== "linux" || !child.pid) return child.kill("SIGKILL");
  try { process.kill(-child.pid, "SIGKILL"); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
}

export async function runPackagedSmoke(options = {}) {
  const target = resolveTarget(options);
  const root = mkdtempSync(join(tmpdir(), "goofs-debug-packaged-"));
  const home = join(root, "home");
  const dataHome = join(home, ".local", "share");
  const profile = join(dataHome, "goofs-factory");
  const profileArgs = path => target.launcher ? [] : ["--profile", path];
  mkdirSync(home, { recursive: true });
  if (!target.launcher) mkdirSync(profile, { recursive: true });
  if (target.packagedResources) {
    cpSync(target.packagedResources, join(profile, "resources"), { recursive: true, dereference: true });
  } else if (options.bin) {
    linkProfileResources(profile);
  }
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: join(home, "AppData", "Local"),
    XDG_CACHE_HOME: join(home, ".cache"),
    GOOFS_FILE_SECRETS: "1",
    XDG_DATA_HOME: dataHome,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  };
  delete env.GOOFS_WORKSPACE;
  const report = {
    ok: false,
    mode: "packaged-smoke",
    command: target.command,
    profile,
    ready: false,
    health: null,
    stayedAlive: false,
    shutdown: null,
    rejectedTestMode: false,
    profileRemoved: false,
  };
  const secrets = [];
  let child = null;
  try {
    const port = await freePort();
    const state = { stderr: [], readyTimeoutMs: Number(options.timeout ?? 20000) };
    child = spawn(target.command, [...profileArgs(profile), "--port", String(port), "--headless", "--print-url"], {
      env,
      detached: process.platform === "linux",
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr.on("data", (chunk) => state.stderr.push(chunk.toString()));
    const launched = await waitForReady(child, state);
    if (!launched.ready) {
      const detail = launched.error ?? ("exited " + JSON.stringify(launched.exit ?? null) + ": " + (launched.stderr ?? state.stderr.join("")).slice(-800));
      throw new Error("the packaged app did not become ready: " + detail);
    }
    report.ready = true;
    if (target.launcher) {
      const beta = join(dataHome, "goofs-factory-beta", "profile");
      report.profile = [profile, beta].find(dir => existsSync(join(dir, "service.json")));
      if (!report.profile) throw new Error("the launcher did not create an isolated service profile");
    }
    report.url = redactText(launched.ready.url, secrets);
    const response = await fetch(launched.ready.url + "/health", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("health returned HTTP " + response.status);
    const health = await response.json();
    report.health = { reachable: true, ok: Boolean(health.ok), version: health.version ?? null, appRelease: health.appRelease ?? null };
    report.stayedAlive = child.exitCode === null && child.signalCode === null;
    if (!report.stayedAlive) throw new Error("the packaged app exited after becoming ready");
    stopDesktop(child, launched.ready.pid);
    const exited = await waitExit(child, Number(options.shutdownTimeout ?? 10000));
    if (exited.timeout) {
      killTest(child);
      await waitExit(child, 2000);
      throw new Error("the packaged app did not shut down on SIGTERM");
    }
    report.shutdown = { code: exited.code, signal: exited.signal };
    if (exited.code !== 0) throw new Error("the packaged app exited with " + exited.code + " on SIGTERM");
    if (existsSync(report.profile)) report.profileFiles = readdirSync(report.profile).sort().slice(0, 30);

    const rejectChild = spawn(target.command, [...profileArgs(join(root, "reject-profile")), "--headless", "--test-mode"], {
      env,
      detached: process.platform === "linux",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const rejectStderr = [];
    rejectChild.stderr.on("data", (chunk) => rejectStderr.push(chunk.toString()));
    const rejected = await waitExit(rejectChild, 10000);
    if (rejected.timeout) {
      killTest(rejectChild);
      await waitExit(rejectChild, 2000);
    } else {
      report.rejectedTestMode = rejected.code !== 0 && rejectStderr.join("").toLowerCase().includes("test-tooling");
    }
    if (!report.rejectedTestMode) throw new Error("the packaged app accepted --test-mode or did not report the missing test-tooling feature");
    report.ok = true;
  } catch (error) {
    report.error = error.message ?? String(error);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      killTest(child);
      await waitExit(child, 2000);
    }
    rmSync(root, { recursive: true, force: true });
    report.profileRemoved = !existsSync(root);
  }
  return { report: redactValue(report, secrets), ok: report.ok === true };
}
