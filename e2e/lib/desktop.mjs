import { spawn, spawnSync } from "node:child_process";
import { accessSync, constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

export const repoRoot = resolve(import.meta.dirname, "../..");

function defaultCargoHome() {
  return existsSync("/target") ? "/target/cargo-home" : join(homedir(), ".cargo");
}

function defaultTargetDir() {
  return process.env.CARGO_TARGET_DIR || (existsSync("/target") ? "/target" : join(repoRoot, "target"));
}

export function cargoEnv() {
  return {
    ...process.env,
    CARGO_HOME: process.env.CARGO_HOME || defaultCargoHome(),
    CARGO_TARGET_DIR: defaultTargetDir(),
    CARGO_PROFILE_DEV_DEBUG: "0",
    CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || "1",
    CARGO_INCREMENTAL: "0",
  };
}

function newestMtime(path) {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const name of readdirSync(path)) {
    newest = Math.max(newest, newestMtime(join(path, name)));
  }
  return newest;
}

export function desktopBin() {
  const names = process.platform === "win32" ? ["goofs-factory.exe", "goofs-factory"] : ["goofs-factory"];
  const candidates = [
    process.env.GOOFS_DESKTOP_BIN,
    ...names.map((name) => join(defaultTargetDir(), "debug", name)),
    ...names.map((name) => join(repoRoot, "target", "debug", name)),
  ].filter(Boolean);
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return null;
}

let resourcesStaged = false;
function stagedResourcesRoot() {
  return join(repoRoot, "apps", "desktop", "resources");
}
export function ensureResourcesStaged() {
  if (resourcesStaged) return stagedResourcesRoot();
  const result = spawnSync(process.execPath, [join(repoRoot, "scripts", "stage-resources.mjs"), "--out", stagedResourcesRoot()], {
    cwd: repoRoot, encoding: "utf8", timeout: 120_000,
  });
  if (result.status !== 0) {
    throw new Error("staging desktop resources failed: " + (result.stderr || result.stdout).slice(-1200));
  }
  resourcesStaged = true;
  return stagedResourcesRoot();
}

export function linkProfileResources(profile) {
  const source = ensureResourcesStaged();
  const target = join(profile, "resources");
  mkdirSync(target, { recursive: true });
  for (const name of readdirSync(source)) {
    if (name === ".staging.json") continue;
    const dest = join(target, name);
    if (existsSync(dest)) continue;
    const from = join(source, name);
    // The confined checker sees the profile resources mount, not the staged goofs symlink target.
    if (name === "goofs") {
      cpSync(from, dest, { recursive: true });
      continue;
    }
    if (name === "sidecar.mjs") {
      try {
        copyFileSync(from, dest, constants.COPYFILE_EXCL);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      continue;
    }
    try {
      symlinkSync(from, dest, process.platform === "win32" ? "junction" : "dir");
    } catch {
      cpSync(from, dest, { recursive: true, dereference: true });
    }
  }
}

let desktopBuildChecked = false;
export function ensureDesktopBuilt() {
  if (desktopBuildChecked) {
    const binary = desktopBin();
    if (!binary) throw new Error("desktop binary not found");
    return binary;
  }
  desktopBuildChecked = true;
  const existing = desktopBin();
  const sourceMtime = Math.max(
    newestMtime(join(repoRoot, "apps/desktop/src")),
    newestMtime(join(repoRoot, "apps/diagnostics.rs")),
    newestMtime(join(repoRoot, "apps/desktop/Cargo.toml")),
    newestMtime(join(repoRoot, "Cargo.toml")),
    newestMtime(join(repoRoot, "packages/protocol/rust/src")),
    newestMtime(join(repoRoot, "packages/harness/prompts")),
  );
  const functional = existing
    ? spawnSync(existing, ["--test-mode", "--test-rpc", "--version"], { encoding: "utf8", timeout: 5000 }).status === 0
    : false;
  const stale = !existing || statSync(existing).mtimeMs < sourceMtime || !functional;
  if (stale && process.env.GOOFS_E2E_NO_BUILD !== "1") {
    const r = spawnSync("cargo", ["build", "-p", "goofs-desktop", "--no-default-features", "--features", "headless,test-tooling,rune-ui"], {
      cwd: repoRoot, env: cargoEnv(), stdio: "inherit",
    });
    if (r.status !== 0) throw new Error("cargo build desktop failed");
  }
  const bin = desktopBin();
  if (!bin) throw new Error("desktop binary not found after build");
  return bin;
}

function releaseTargetDir() {
  return process.env.GOOFS_RELEASE_TARGET_DIR || join(defaultTargetDir(), "e2e-release-target");
}

export function releaseDesktopBin() {
  const targetDir = releaseTargetDir();
  const names = process.platform === "win32" ? ["goofs-factory.exe", "goofs-factory"] : ["goofs-factory"];
  for (const name of names) {
    const binary = join(targetDir, "debug", name);
    if (existsSync(binary)) return binary;
  }
  return null;
}

export function ensureReleaseDesktopBuilt() {
  const existing = releaseDesktopBin();
  if (existing) return existing;
  const targetDir = releaseTargetDir();
  const env = { ...cargoEnv(), CARGO_TARGET_DIR: targetDir };
  const r = spawnSync("cargo", ["build", "-p", "goofs-desktop", "--no-default-features", "--features", "headless"], {
    cwd: repoRoot, env, stdio: "inherit", timeout: 600_000,
  });
  if (r.status !== 0) throw new Error("cargo build release-mode desktop failed");
  const binary = releaseDesktopBin();
  if (!binary) throw new Error("release-mode desktop binary not found after build");
  return binary;
}

export class DesktopHarness {
  constructor(child, profile, ready, options = {}) {
    this.child = child;
    this.profile = profile;
    this.ready = ready;
    this.options = options;
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = [];
    this.closed = false;
    this.closing = false;
    this._exitResolve = null;
    this.exitPromise = new Promise((resolvePromise) => { this._exitResolve = resolvePromise; });
  }

  rpc(method, params = {}, timeoutMs = 30_000) {
    if (this.closed || this.closing) return Promise.reject(new Error("desktop process closed"));
    const id = "e2e-" + (this.nextId++);
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error("rpc timeout " + method));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        this.child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectPromise(error);
      }
    });
  }

  async close(options = {}) {
    const keepProfile = this.options.isolated || (options.keepProfile ?? this.options.keepProfile ?? false);
    if (this._closePromise) return this._closePromise;
    this.closing = true;
    if (this.options.signal?.aborted) {
      try { this.child.kill("SIGKILL"); } catch {}
    }
    this._closePromise = (async () => {
      if (!this.closed) {
        if (!this.options.signal?.aborted) {
          try { await this.rpcBeforeClose("shutdown", {}, 2000); } catch {}
        }
        try { this.child.stdin.end(); } catch {}
        const graceful = await Promise.race([
          this.exitPromise.then(() => true),
          new Promise((resolvePromise) => setTimeout(() => resolvePromise(false), 1500)),
        ]);
        if (!graceful && this.child.exitCode === null && this.child.signalCode === null) {
          this.child.kill("SIGTERM");
          const terminated = await Promise.race([
            this.exitPromise.then(() => true),
            new Promise((resolvePromise) => setTimeout(() => resolvePromise(false), 1500)),
          ]);
          if (!terminated && this.child.exitCode === null && this.child.signalCode === null) {
            this.child.kill("SIGKILL");
            await Promise.race([this.exitPromise, new Promise((resolvePromise) => setTimeout(resolvePromise, 1000))]);
          }
        }
      }
      if (!keepProfile && process.env.GOOFS_E2E_KEEP_PROFILE !== "1") {
        try { rmSync(this.profile, { recursive: true, force: true }); } catch {}
      }
    })();
    return this._closePromise;
  }

  rpcBeforeClose(method, params, timeoutMs) {
    if (this.closed) return Promise.reject(new Error("desktop process closed"));
    const id = "e2e-close-" + this.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error("rpc timeout " + method));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
}

function isolatedLaunch(options, bin, profile, args) {
  const bwrap = "/usr/bin/bwrap";
  accessSync(bwrap, constants.X_OK);
  const scripts = ["GOOFS_TEST_AGENT_SCRIPT", "GOOFS_TEST_CREATION_SCRIPT"];
  if (options.testMode === false || options.args || options.port || Object.keys(options.env ?? {}).length !== 2) {
    throw new Error("isolated desktop requires test mode and two scripted adapters");
  }
  for (const key of scripts) {
    const path = options.env[key];
    if (!path || dirname(path) !== profile || realpathSync(path) !== path || !statSync(path).isFile()) {
      throw new Error("isolated script must be a regular file inside the profile");
    }
  }
  const browser = join(homedir(), ".cache", "ms-playwright");
  const resources = stagedResourcesRoot();
  const dirs = {
    HOME: join(profile, "home"), TMPDIR: join(profile, "tmp"),
    XDG_CONFIG_HOME: join(profile, "config"), XDG_DATA_HOME: join(profile, "data"),
    XDG_CACHE_HOME: join(profile, "cache"), XDG_STATE_HOME: join(profile, "state"),
  };
  for (const dir of Object.values(dirs)) {
    if (!existsSync(dir)) mkdirSync(dir);
    if (realpathSync(dir) !== dir) throw new Error("isolated desktop directory escaped the profile");
  }
  return spawn(bwrap, [
    "--unshare-net", "--unshare-pid", "--die-with-parent", "--ro-bind", "/", "/",
    "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/home",
    "--tmpfs", "/run", "--tmpfs", "/root", "--ro-bind", resources, resources,
    ...(existsSync(browser) ? ["--ro-bind", browser, "/tmp/qa-browser"] : []),
    "--ro-bind", bin, "/tmp/qa-desktop", "--bind", profile, profile, "--chdir", profile,
    "--", "/tmp/qa-desktop", ...args,
  ], { env: { ...dirs, PATH: "/usr/bin:/bin", PLAYWRIGHT_BROWSERS_PATH: "/tmp/qa-browser", ...options.env } });
}

export async function startDesktop(options = {}) {
  const isolated = options.isolated === true;
  const signal = options.signal ?? null;
  signal?.throwIfAborted();

  const bin = options.bin || ensureDesktopBuilt();
  const previous = options.previous;
  const restart = isolated && previous instanceof DesktopHarness && previous.closed &&
    previous.options.isolated && previous.profile === options.profile;
  if (isolated && (!options.profile || realpathSync(options.profile) !== options.profile ||
      !/^\/tmp\/(opencode\/)?goofs-qa-profile-[A-Za-z0-9]{6}$/.test(options.profile) ||
      (!restart && readdirSync(options.profile).some(name => !["creation.json", "agent.json"].includes(name))))) {
    throw new Error("isolated desktop requires a fresh QA profile");
  }
  const profile = options.profile || mkdtempSync(join(tmpdir(), "goofs-e2e-"));
  if (!restart && !options.embeddedResources) linkProfileResources(profile);
  const args = [
    "--headless",
    ...(options.testMode === false ? [] : ["--test-mode"]),
    "--test-rpc",
    "--profile", profile,
    "--port", String(options.port ?? 0),
    "--print-url",
    ...(options.args || []),
  ];
  const child = isolated ? isolatedLaunch(options, bin, profile, args) :
    spawn(bin, args, {
      cwd: options.embeddedResources ? profile : undefined,
      env: { ...cargoEnv(), ...(options.env || {}) },
      stdio: ["pipe", "pipe", "pipe"],
    });
  // A write after the child exits surfaces as an EPIPE error on stdin.
  child.stdin.on("error", () => {});
  const harness = new DesktopHarness(child, profile, null, options);
  const rl = createInterface({ input: child.stdout });
  let readyResolve;
  let readyReject;
  let readySettled = false;
  const readyPromise = new Promise((resolvePromise, rejectPromise) => {
    readyResolve = resolvePromise;
    readyReject = rejectPromise;
  });
  const onAbort = () => {
    // --unshare-pid makes the desktop PID 1, so killing it closes its whole tree.
    try { child.kill("SIGKILL"); } catch {}
    if (!readySettled) {
      readySettled = true;
      readyReject(signal.reason);
    }
  };
  const removeAbort = () => signal?.removeEventListener("abort", onAbort);
  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  }
  child.on("error", (error) => {
    if (harness.closed) return;
    harness.closed = true;
    removeAbort();
    harness._exitResolve({ code: null, signal: null, error });
    for (const pending of harness.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    harness.pending.clear();
    if (!readySettled) {
      readySettled = true;
      readyReject(error);
    }
  });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.event === "ready") {
      harness.ready = message;
      readySettled = true;
      readyResolve(message);
      return;
    }
    if (message.id !== undefined && harness.pending.has(message.id)) {
      const pending = harness.pending.get(message.id);
      harness.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.ok) pending.resolve(message.value ?? message.result ?? null);
      else pending.reject(Object.assign(new Error(message.error?.message || "rpc error"), {
        code: message.error?.tag,
        error: message.error,
      }));
    }
  });
  child.stderr.on("data", (chunk) => harness.stderr.push(chunk.toString()));
  child.on("exit", (code, signal) => {
    removeAbort();
    harness.closed = true;
    harness._exitResolve({ code, signal });
    for (const pending of harness.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("desktop exited " + code + "/" + signal + ": " + harness.stderr.join("").slice(-500)));
    }
    harness.pending.clear();
    if (!readySettled) {
      readySettled = true;
      readyReject(new Error("desktop exited before ready: " + code + "/" + signal + " " + harness.stderr.join("").slice(-800)));
    }
  });
  const timer = setTimeout(() => {
    if (!readySettled) {
      readySettled = true;
      readyReject(new Error("desktop ready timeout; stderr: " + harness.stderr.join("").slice(-800)));
    }
  }, options.readyTimeoutMs ?? 15_000);
  try {
    await readyPromise;
    signal?.throwIfAborted();
  } catch (error) {
    removeAbort();
    try { child.kill("SIGKILL"); } catch {}
    await Promise.race([harness.exitPromise, new Promise((resolvePromise) => setTimeout(resolvePromise, 2000))]);
    if (!options.profile && process.env.GOOFS_E2E_KEEP_PROFILE !== "1") {
      try { rmSync(profile, { recursive: true, force: true }); } catch {}
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return harness;
}

export async function waitForHealth(url, timeoutMs = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url + "/health");
      if (response.ok) return await response.json();
    } catch {}
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  throw new Error("health timeout " + url);
}
