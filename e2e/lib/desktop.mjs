import { spawn, spawnSync } from "node:child_process";
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

export const repoRoot = resolve(new URL("../..", import.meta.url).pathname);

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
    const keepProfile = options.keepProfile ?? this.options.keepProfile ?? false;
    if (this._closePromise) return this._closePromise;
    this.closing = true;
    this._closePromise = (async () => {
      if (!this.closed) {
        try { await this.rpcBeforeClose("shutdown", {}, 2000); } catch {}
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

export async function startDesktop(options = {}) {
  const bin = options.bin || ensureDesktopBuilt();
  const profile = options.profile || mkdtempSync(join(tmpdir(), "goofs-e2e-"));
  linkProfileResources(profile);
  const args = [
    "--headless",
    ...(options.testMode === false ? [] : ["--test-mode"]),
    "--test-rpc",
    "--profile", profile,
    "--port", String(options.port ?? 0),
    "--print-url",
    ...(options.args || []),
  ];
  const child = spawn(bin, args, {
    env: { ...cargoEnv(), ...(options.env || {}) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const harness = new DesktopHarness(child, profile, null, options);
  const rl = createInterface({ input: child.stdout });
  let readyResolve;
  let readyReject;
  let readySettled = false;
  const readyPromise = new Promise((resolvePromise, rejectPromise) => {
    readyResolve = resolvePromise;
    readyReject = rejectPromise;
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
  } catch (error) {
    child.kill("SIGKILL");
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
