import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { cargoEnv, repoRoot } from "./desktop.mjs";
import { freePort, tempDir, waitFor } from "./util.mjs";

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

export function serverBin() {
  const candidates = [
    process.env.GOOFS_SERVER_BIN,
    join(process.env.CARGO_TARGET_DIR || "/target", "debug", "goofs-server"),
    join(repoRoot, "target", "debug", "goofs-server"),
  ].filter(Boolean);
  for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  return null;
}

let serverBuildChecked = false;
export function ensureServerBuilt() {
  if (serverBuildChecked) return serverBin();
  serverBuildChecked = true;
  const existing = serverBin();
  const sourceMtime = Math.max(
    newestMtime(join(repoRoot, "apps/server/src")),
    newestMtime(join(repoRoot, "apps/diagnostics.rs")),
    newestMtime(join(repoRoot, "apps/server/Cargo.toml")),
    newestMtime(join(repoRoot, "Cargo.toml")),
    newestMtime(join(repoRoot, "packages/protocol/rust/src")),
  );
  const stale = !existing || statSync(existing).mtimeMs < sourceMtime;
  if (stale && process.env.GOOFS_E2E_NO_BUILD !== "1") {
    const r = spawnSync("cargo", ["build", "-p", "goofs-server"], {
      cwd: repoRoot, env: cargoEnv(), stdio: "inherit",
    });
    if (r.status !== 0) throw new Error("cargo build goofs-server failed");
  }
  const built = serverBin();
  if (!built) throw new Error("goofs-server binary not found");
  return built;
}

export async function startServer(options = {}) {
  const bin = options.bin || ensureServerBuilt();
  const port = options.port ?? (await freePort());
  const ownedDir = !options.dir;
  const dir = options.dir ?? tempDir("goofs-e2e-server-");
  mkdirSync(dir, { recursive: true });
  const signingKeyPath = options.signingKeyPath ?? join(dir, "signing-key.hex");
  let seedHex = options.signingKeyHex;
  if (!seedHex) {
    if (existsSync(signingKeyPath)) {
      seedHex = await import("node:fs").then((fs) => fs.readFileSync(signingKeyPath, "utf8").trim().replace(/^ed25519:/, ""));
    } else {
      seedHex = randomBytes(32).toString("hex");
      writeFileSync(signingKeyPath, seedHex, { mode: 0o600 });
    }
  } else if (!existsSync(signingKeyPath)) {
    writeFileSync(signingKeyPath, seedHex, { mode: 0o600 });
  }
  if (!options.databaseUrl) throw new Error("startServer requires databaseUrl");
  const args = [
    "--test-mode",
    "--bind", "127.0.0.1:" + port,
    "--database-url", options.databaseUrl,
    "--signing-key", signingKeyPath,
    "--print-ready",
  ];
  if (options.createDatabase !== false) args.push("--create-database");
  if (options.publicUrl) args.push("--public-url", options.publicUrl);
  const testControlKey = options.testControlKey ?? "e2e-test-key";
  const adminToken = options.adminToken ?? "e2e-admin-token";
  const env = {
    ...process.env,
    TEST_CONTROL_KEY: testControlKey,
    ADMIN_TOKEN: adminToken,
    DB_CONNECT_ATTEMPTS: String(options.dbConnectAttempts ?? 40),
    DB_CONNECT_RETRY_MS: "150",
    ...(options.env || {}),
  };
  const proc = spawn(bin, args, { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] });
  const stderr = [];
  proc.stderr.on("data", (chunk) => stderr.push(chunk.toString()));
  const rl = createInterface({ input: proc.stdout });
  let ready;
  let resolveReady;
  let rejectReady;
  const readyPromise = new Promise((resolvePromise, rejectPromise) => {
    resolveReady = resolvePromise;
    rejectReady = rejectPromise;
  });
  let exitResolve;
  const exitPromise = new Promise((resolvePromise) => { exitResolve = resolvePromise; });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    try {
      const message = JSON.parse(line);
      if (message.event === "ready") {
        ready = message;
        resolveReady(message);
      }
    } catch {}
  });
  proc.on("exit", (code, signal) => {
    exitResolve({ code, signal });
    if (!ready) rejectReady(new Error("goofs-server exited before ready: " + code + "/" + signal + " " + stderr.join("").slice(-1200)));
  });
  const timer = setTimeout(() => rejectReady(new Error("goofs-server ready timeout: " + stderr.join("").slice(-1200))), options.readyTimeoutMs ?? 15_000);
  try {
    await readyPromise;
  } catch (error) {
    try { proc.kill("SIGKILL"); } catch {}
    if (ownedDir) rmSync(dir, { recursive: true, force: true });
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const base = ready.url || "http://127.0.0.1:" + port;
  try {
    await waitFor(async () => {
      try {
        const response = await fetch(base + "/healthz");
        return response.ok;
      } catch {
        return false;
      }
    }, { timeout: 15_000, interval: 50, label: "server /healthz" });
  } catch (error) {
    proc.kill("SIGKILL");
    if (ownedDir) rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  let stopped = false;
  return {
    proc, pid: proc.pid, port, base, dir, signingKeyPath, signingKeyHex: seedHex,
    testControlKey, adminToken,
    stderr() { return stderr.join(""); },
    exit: exitPromise,
    async stop() {
      if (stopped) return;
      stopped = true;
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill("SIGTERM");
        const exited = await Promise.race([
          exitPromise.then(() => true),
          new Promise((resolvePromise) => setTimeout(() => resolvePromise(false), 2000)),
        ]);
        if (!exited && proc.exitCode === null && proc.signalCode === null) {
          proc.kill("SIGKILL");
          await Promise.race([exitPromise, new Promise((resolvePromise) => setTimeout(resolvePromise, 1000))]);
        }
      }
      if (ownedDir) rmSync(dir, { recursive: true, force: true });
    },
  };
}
