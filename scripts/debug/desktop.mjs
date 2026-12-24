import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { repoRoot, startDesktop } from "../../e2e/lib/desktop.mjs";
import { freePort, tempDir } from "../../e2e/lib/util.mjs";
import { redactEnv, redactValue, serviceSecrets } from "./redact.mjs";

export { repoRoot };

export function defaultProfileDir() {
  if (process.platform === "win32") return join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Goofs Factory");
  return join(homedir(), ".local", "share", "goofs-factory");
}

function canonical(path) {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if (error.code !== "ENOENT" || dirname(path) === path) throw error;
    return join(canonical(dirname(path)), basename(path));
  }
}

function contains(parent, child) {
  const part = relative(parent, child);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

function assertWorkspace(dir) {
  const workspace = join(dir, "workspace");
  function check(path, entry) {
    if (entry?.isSymbolicLink()) throw new Error("refusing to launch with a link in the workspace: " + path);
    if (!entry?.isDirectory()) return;
    for (const child of readdirSync(path, { withFileTypes: true })) check(join(path, child.name), child);
  }
  check(workspace, lstatSync(workspace, { throwIfNoEntry: false }));
}

export function assertWorkProfile(dir, source) {
  const homeData = join(homedir(), ".local", "share");
  const protectedPaths = [defaultProfileDir(), join(homedir(), "Goofs")];
  if (process.env.GOOFS_WORKSPACE) protectedPaths.push(process.env.GOOFS_WORKSPACE);
  for (const data of new Set([homeData, process.env.XDG_DATA_HOME || homeData])) {
    protectedPaths.push(join(data, "goofs-factory"), join(data, "goofs-factory-beta"));
  }
  if (source) protectedPaths.push(source);
  const work = canonical(resolve(dir));
  for (const path of protectedPaths) {
    const live = canonical(resolve(path));
    if (contains(live, work) || contains(work, live)) {
      throw new Error("refusing to launch a test desktop on the live profile; use --profile copy or a separate directory");
    }
  }
  assertWorkspace(work);
}

export function defaultLogPath() {
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(state, "goofs-factory-launch.log");
}

export function copyProfile(source, dir) {
  const root = realpathSync.native(source);
  assertWorkspace(root);
  const diagnosticsDir = join(root, "diagnostics");
  cpSync(root, dir, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (entry) => resolve(entry) !== diagnosticsDir && resolve(entry) !== join(root, ".goofs-ui-shot"),
  });
}

export function prepareProfile(mode, options = {}) {
  const value = mode ?? "new";
  if (value === "new") {
    return { dir: tempDir(options.prefix ?? "goofs-debug-"), owned: true, mode: "new" };
  }
  if (value === "copy") {
    const source = resolve(options.sourceProfile ?? defaultProfileDir());
    if (!existsSync(join(source, "service.json"))) {
      throw new Error("no live profile at " + source + " to copy");
    }
    const dir = tempDir(options.prefix ?? "goofs-debug-copy-");
    rmSync(dir, { recursive: true, force: true });
    copyProfile(source, dir);
    return { dir, owned: true, mode: "copy" };
  }
  const dir = resolve(value);
  assertWorkProfile(dir);
  mkdirSync(dir, { recursive: true });
  return { dir, owned: false, mode: "dir" };
}

export function readService(profileDir) {
  const path = join(resolve(profileDir), "service.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error("service.json is not readable: " + error.message);
  }
}

export async function serviceStatusReport(profileDir) {
  const dir = resolve(profileDir);
  const service = readService(dir);
  if (!service) throw new Error("no service.json in " + dir);
  const secrets = serviceSecrets(service);
  const instances = service.instances && typeof service.instances === "object" ? Object.keys(service.instances).sort() : [];
  let health = { reachable: false };
  try {
    const response = await fetch("http://127.0.0.1:" + service.port + "/health", { signal: AbortSignal.timeout(1000) });
    if (response.ok) {
      const body = await response.json();
      health = { reachable: true, ok: Boolean(body.ok), version: body.version ?? null, appRelease: body.appRelease ?? null };
    } else {
      health = { reachable: true, ok: false, status: response.status };
    }
  } catch (error) {
    health = { reachable: false, reason: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "unreachable" };
  }
  const report = {
    profile: dir,
    present: true,
    serviceFile: join(dir, "service.json"),
    version: health.version ?? null,
    serviceFileVersion: service.version ?? null,
    port: service.port ?? null,
    rePairRequired: Boolean(service.re_pair_required),
    updatedAt: service.updated_at ?? null,
    instances,
    instanceCount: instances.length,
    installCapabilityPresent: typeof service.install_capability === "string" && service.install_capability.length > 0,
    ticketSecretPresent: typeof service.ticket_secret === "string" && service.ticket_secret.length > 0,
    health,
    logPath: defaultLogPath(),
  };
  return redactValue(report, secrets);
}

export function profileSecrets(profileDir) {
  const secrets = [];
  const service = readService(profileDir);
  if (service) secrets.push(...serviceSecrets(service));
  try {
    const file = JSON.parse(readFileSync(join(profileDir, "secrets.json"), "utf8"));
    for (const value of Object.values(file.secrets ?? {})) {
      if (typeof value === "string" && value.length >= 6) secrets.push(value);
    }
  } catch {}
  return Array.from(new Set(secrets));
}

export async function openDesktop(options = {}) {
  const prepared = prepareProfile(options.profile, { prefix: options.prefix, sourceProfile: options.sourceProfile });
  const keep = Boolean(options.keep);
  try {
    if (options.beforeStart) await options.beforeStart(prepared.dir);
    const env = typeof options.env === "function" ? options.env(prepared.dir) : options.env;
    assertWorkspace(prepared.dir);
    const port = options.port ?? await freePort();
    const desktop = await startDesktop({
      profile: prepared.dir,
      env,
      keepProfile: true,
      args: options.args,
      port,
      readyTimeoutMs: options.readyTimeoutMs,
      ...(options.testMode === false ? { testMode: false } : {}),
      ...(options.bin ? { bin: options.bin } : {}),
    });
    return {
      desktop,
      profile: prepared.dir,
      mode: prepared.mode,
      async close() {
        try {
          await desktop.close({ keepProfile: true });
        } finally {
          if (prepared.owned) {
            if (keep) console.error("kept profile: " + prepared.dir);
            else rmSync(prepared.dir, { recursive: true, force: true });
          } else if (keep) {
            console.error("profile: " + prepared.dir);
          }
        }
      },
    };
  } catch (error) {
    if (prepared.owned && !keep) rmSync(prepared.dir, { recursive: true, force: true });
    if (error && error.env !== undefined) error.env = redactEnv(error.env);
    throw error;
  }
}
