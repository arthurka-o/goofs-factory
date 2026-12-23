import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import net from "node:net";
import { dirname, join, resolve } from "node:path";
import { freePort, tempDir, waitFor } from "./util.mjs";

export function findEmbeddedPostgres() {
  const candidates = [
    process.env.GOOFS_EMBEDDED_POSTGRES_DIR,
    "/target/audit/pg/package",
    "/tmp/opencode/pg/package",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(join(candidate, "native/bin/initdb"))) return candidate;
  }
  return null;
}

export function findPostgresBinDir() {
  const dirs = [];
  if (process.env.GOOFS_PG_BIN) dirs.push(process.env.GOOFS_PG_BIN);
  const pkg = findEmbeddedPostgres();
  if (pkg) dirs.push(join(pkg, "native/bin"));
  if (process.env.PATH) {
    for (const entry of process.env.PATH.split(":")) {
      if (entry && existsSync(join(entry, "initdb"))) dirs.push(entry);
    }
  }
  if (process.platform === "linux" && existsSync("/usr/lib/postgresql")) {
    const versions = readdirSync("/usr/lib/postgresql").sort().reverse();
    for (const version of versions) dirs.push(join("/usr/lib/postgresql", version, "bin"));
  }
  for (const dir of dirs) {
    if (existsSync(join(dir, "initdb")) && existsSync(join(dir, "pg_ctl"))) return dir;
  }
  return null;
}

function pgEnv(pkg) {
  if (!pkg) return { ...process.env };
  const lib = join(pkg, "native/lib");
  return {
    ...process.env,
    LD_LIBRARY_PATH: [lib, process.env.LD_LIBRARY_PATH].filter(Boolean).join(":"),
  };
}

function ensureLibrarySymlinks(pkg) {
  if (!pkg) return;
  const check = ["libpq.so", "libicuuc.so", "libicudata.so", "libssl.so.3", "libcrypto.so.3"];
  const lib = join(pkg, "native/lib");
  const missing = check.some((name) => !existsSync(join(lib, name)) && existsSync(join(lib, name.replace(/.so(?:\.\d+)?$/, ".so"))));
  const script = join(pkg, "scripts/hydrate-symlinks.js");
  if (missing && existsSync(script)) {
    spawnSync(process.execPath, [script], { env: pgEnv(pkg), stdio: "ignore" });
  }
}

function waitTcp(port, timeout = 15_000) {
  return waitFor(() => new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.setTimeout(300);
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
    socket.once("timeout", () => { socket.destroy(); resolve(false); });
  }), { timeout, interval: 50, label: "postgres port " + port });
}

export async function startPostgres(options = {}) {
  const pkg = findEmbeddedPostgres();
  const binDir = findPostgresBinDir();
  if (!binDir) throw new Error("postgres binaries not found (set GOOFS_PG_BIN or install postgresql)");
  ensureLibrarySymlinks(pkg);
  const root = options.dir ?? tempDir("goofs-e2e-pg-");
  const dataDir = join(root, "data");
  const sockDir = join(root, "sock");
  const logFile = join(root, "postgres.log");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(sockDir, { recursive: true });
  const port = options.port ?? (await freePort());
  const env = pgEnv(pkg);
  const initdb = spawnSync(join(binDir, "initdb"), [
    "-D", dataDir, "-U", "postgres", "--auth=trust", "--encoding=UTF8", "--locale=C",
  ], { env, encoding: "utf8", timeout: 60_000 });
  if (initdb.status !== 0) {
    throw new Error("initdb failed: " + (initdb.stderr || initdb.stdout || initdb.error));
  }
  const pgOptions = [
    "-p", String(port),
    "-k", sockDir,
    "-h", "127.0.0.1",
    "-c", "fsync=off",
    "-c", "synchronous_commit=off",
    "-c", "full_page_writes=off",
    "-c", "shared_buffers=32MB",
    "-c", "max_connections=32",
  ].join(" ");
  const start = spawnSync(join(binDir, "pg_ctl"), [
    "-D", dataDir, "-l", logFile, "-o", pgOptions, "-w", "start",
  ], { env, encoding: "utf8", timeout: 45_000 });
  if (start.status !== 0) {
    const log = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
    if (!options.keepDir) rmSync(root, { recursive: true, force: true });
    throw new Error("postgres start failed: " + (start.stderr || start.stdout) + "\n" + log.slice(-2000));
  }
  await waitTcp(port);
  let stopped = false;
  const handle = {
    root, port, dataDir, sockDir, logFile, pkg, binDir,
    url(database) {
      return "postgres://postgres@127.0.0.1:" + port + "/" + database;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      spawnSync(join(binDir, "pg_ctl"), [
        "-D", dataDir, "-m", "immediate", "-w", "stop",
      ], { env, encoding: "utf8", timeout: 30_000, stdio: "ignore" });
      if (!options.keepDir) rmSync(root, { recursive: true, force: true });
    },
  };
  return handle;
}
