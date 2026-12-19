import { cpSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openDesktop, profileSecrets } from "./desktop.mjs";
import { redactValue } from "./redact.mjs";

const scenariosDir = join(dirname(fileURLToPath(import.meta.url)), "scenarios");

export function scenarioPath(name) {
  if (existsSync(name)) return resolve(name);
  const direct = join(scenariosDir, name);
  if (existsSync(direct)) return direct;
  const withExt = direct.endsWith(".json") ? direct : direct + ".json";
  if (existsSync(withExt)) return withExt;
  throw new Error("scenario not found: " + name);
}

export function getPath(value, path) {
  if (!path) return value;
  const normalized = String(path).replace(/\[(\d+)\]/g, ".$1");
  let current = value;
  for (const part of normalized.split(".").filter(Boolean)) {
    if (current === null || current === undefined) return undefined;
    current = current[part];
  }
  return current;
}

export function matches(actual, expected) {
  if (expected === null || typeof expected !== "object") return Object.is(actual, expected);
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    if (expected.length === 0) return actual.length === 0;
    return expected.every((entry) => actual.some((candidate) => matches(candidate, entry)));
  }
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false;
  return Object.entries(expected).every(([key, value]) => matches(actual[key], value));
}

function substitute(value, vars) {
  if (typeof value === "string") {
    return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, name) => {
      if (!(name in vars)) throw new Error("unknown scenario variable: " + name);
      return String(vars[name]);
    });
  }
  if (Array.isArray(value)) return value.map((entry) => substitute(entry, vars));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, entry] of Object.entries(value)) out[key] = substitute(entry, vars);
    return out;
  }
  return value;
}

function dumpUiState(snapshot, secrets) {
  if (!snapshot) return null;
  return redactValue({
    screen: snapshot.screen ?? null,
    settingsPage: snapshot.settingsPage ?? null,
    palette: snapshot.palette ?? null,
    paletteQuery: snapshot.paletteQuery ?? null,
    paletteLabel: snapshot.paletteLabel ?? null,
    focusedKey: snapshot.focusedKey ?? null,
    focus: snapshot.focus ?? null,
    toast: snapshot.toast ?? null,
    toasts: snapshot.toasts ?? [],
    pending: snapshot.pending ?? [],
    confirm: snapshot.confirm ?? null,
    alertsOpen: snapshot.alertsOpen ?? null,
    ttsCatalogOpen: snapshot.ttsCatalogOpen ?? null,
    viewport: snapshot.viewport ?? null,
    creation: (snapshot.creation ?? []).map((job) => ({
      id: job.id,
      mode: job.mode,
      stage: job.stage,
      revision: job.revision,
      outcome: job.outcome,
      error: job.error,
      errorTag: job.errorTag,
    })),
    instances: (snapshot.instances ?? []).map((instance) => ({
      id: instance.id,
      goofId: instance.goofId,
      status: instance.status,
      state: instance.state,
    })),
  }, secrets);
}

function fixtureEnv(scenario, scenarioDir, profile) {
  const env = {};
  for (const [key, value] of Object.entries(scenario.env ?? {})) {
    env[key] = String(value).split("${profile}").join(profile).split("${scenarioDir}").join(scenarioDir);
  }
  const fixtures = scenario.fixtures ?? {};
  if (fixtures.creation) {
    const dest = join(profile, "creation-script.json");
    cpSync(resolve(scenarioDir, fixtures.creation), dest);
    env.GOOFS_TEST_CREATION_SCRIPT = dest;
  }
  if (fixtures.agent) {
    const dest = join(profile, "agent-script.json");
    cpSync(resolve(scenarioDir, fixtures.agent), dest);
    env.GOOFS_TEST_AGENT_SCRIPT = dest;
  }
  return env;
}

export async function runScenario(script, options = {}) {
  const file = scenarioPath(script);
  const scenario = JSON.parse(readFileSync(file, "utf8"));
  const scenarioDir = dirname(file);
  const actions = Array.isArray(scenario.actions) ? scenario.actions : [];
  const profileMode = options.profile ?? scenario.profile ?? "new";
  const defaultTimeout = options.timeoutMs ?? scenario.timeoutMs ?? 15000;
  const vars = {};
  const reads = {};
  let lastSnapshot = null;
  let lastRpcResult;
  let uiStarted = false;
  let secrets = [];
  const session = await openDesktop({
    profile: profileMode,
    keep: options.keep,
    prefix: "goofs-debug-ui-",
    env: (profile) => fixtureEnv(scenario, scenarioDir, profile),
  });
  try {
    const desktop = session.desktop;
    secrets = profileSecrets(session.profile);
    const ensureUi = async () => {
      if (!uiStarted) {
        lastSnapshot = await desktop.rpc("ui.start");
        uiStarted = true;
      }
      return lastSnapshot;
    };
    for (let index = 0; index < actions.length; index += 1) {
      const action = substitute(actions[index], vars);
      const op = action.op;
      try {
        if (op === "rpc") {
          lastRpcResult = await desktop.rpc(action.method, action.params ?? {});
        } else if (op === "click") {
          await ensureUi();
          lastSnapshot = await desktop.rpc("ui.click", { target: action.target });
        } else if (op === "key") {
          await ensureUi();
          lastSnapshot = await desktop.rpc("ui.key", { key: action.key });
        } else if (op === "setInput") {
          await ensureUi();
          lastSnapshot = await desktop.rpc("ui.setInput", { key: action.key, value: action.value ?? "" });
        } else if (op === "resize") {
          await ensureUi();
          lastSnapshot = await desktop.rpc("ui.resize", { width: action.width, height: action.height });
        } else if (op === "let") {
          const base = action.from === "rpc" ? lastRpcResult : lastSnapshot;
          if (base === undefined || base === null) throw new Error("let needs a result before reading");
          let value = action.path ? getPath(base, action.path) : base;
          if (action.where !== undefined) {
            if (!Array.isArray(value)) throw new Error("let path is not an array: " + action.path);
            const found = value.find((entry) => matches(entry, action.where));
            if (!found) throw new Error("let found no item matching " + JSON.stringify(action.where));
            value = action.field ? getPath(found, action.field) : found;
          } else if (action.field) {
            value = getPath(value, action.field);
          }
          if (value === undefined) throw new Error("let " + action.name + " resolved no value");
          vars[action.name] = value;
        } else if (op === "waitFor") {
          await ensureUi();
          if (!action.expect || typeof action.expect !== "object") throw new Error("waitFor needs an expect object");
          const timeoutMs = action.timeoutMs ?? defaultTimeout;
          const started = Date.now();
          let matched = false;
          for (;;) {
            lastSnapshot = await desktop.rpc("ui.snapshot", { waitMs: action.waitMs ?? 100 });
            if (matches(lastSnapshot, action.expect)) {
              matched = true;
              break;
            }
            if (Date.now() - started > timeoutMs) break;
            await new Promise((resolvePromise) => setTimeout(resolvePromise, action.intervalMs ?? 25));
          }
          if (!matched) {
            const error = new Error("timed out waiting for " + (action.label ?? JSON.stringify(action.expect)) + " after " + timeoutMs + "ms");
            error.state = dumpUiState(lastSnapshot, secrets);
            throw error;
          }
        } else if (op === "read") {
          let base;
          if (action.from === "rpc") base = lastRpcResult;
          else {
            await ensureUi();
            base = lastSnapshot;
          }
          if (base === undefined || base === null) throw new Error("read has no snapshot");
          const value = getPath(base, action.path);
          reads[action.label ?? action.path] = redactValue(value ?? null, secrets);
        } else {
          throw new Error("unknown scenario action: " + op);
        }
      } catch (error) {
        const wrapped = new Error(error.message ?? String(error));
        wrapped.actionIndex = index;
        wrapped.action = op;
        wrapped.code = error.code ?? error.error?.tag;
        wrapped.path = error.error?.path ?? error.path;
        wrapped.retryable = error.error?.retryable ?? error.retryable;
        wrapped.state = error.state ?? dumpUiState(lastSnapshot, secrets);
        wrapped.secrets = secrets;
        throw wrapped;
      }
    }
    return redactValue({
      scenario: scenario.name ?? basename(file),
      ok: true,
      actions: actions.length,
      reads,
    }, secrets);
  } finally {
    await session.close();
  }
}
