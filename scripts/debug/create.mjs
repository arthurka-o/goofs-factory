import { cpSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { openDesktop, profileSecrets } from "./desktop.mjs";
import { redactText, redactValue } from "./redact.mjs";
import { scenarioPath } from "./ui.mjs";

const MINIMAX_VENDOR = "minimax";
const MINIMAX_MODEL = "DeepSeek-Flash";
const MINIMAX_BASE_URL = "https://api.minimax.io/v1";

function loadScenario(options) {
  if (!options.scenario || options.scenario === true) return null;
  return JSON.parse(readFileSync(scenarioPath(options.scenario), "utf8"));
}

function isLoopbackUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

function isAllowedRealModelBaseUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && String(value).replace(/\/+$/, "").toLowerCase() === MINIMAX_BASE_URL;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export async function runCreate(options = {}) {
  const scenario = loadScenario(options);
  const prompt = typeof options.prompt === "string" ? options.prompt : scenario?.prompt;
  if (!prompt) throw new Error("--prompt TEXT is required");
  const managed = Boolean(options.managed);
  const realModel = Boolean(options["real-model"]);
  const providerOptionsPresent = ["base-url", "vendor", "model"].some((name) => options[name] !== undefined);
  if (managed && realModel) throw new Error("--managed cannot be combined with --real-model");
  if (managed && providerOptionsPresent) throw new Error("--managed cannot be combined with --vendor, --model or --base-url");
  if (managed && options.profile !== "copy") throw new Error("--managed requires --profile copy so the live profile is isolated");
  const liveModel = managed || realModel;
  const platforms = Array.isArray(scenario?.platforms) ? scenario.platforms : ["twitch"];
  const timeoutMs = Number(options.timeout ?? scenario?.timeoutMs ?? (liveModel ? 480000 : 60000));
  const autoApprove = !options["no-approve"] && !options["stop-at-contract"];
  const keep = Boolean(options.keep);
  let fixturePath = null;
  let agentFixturePath = null;
  const env = {};
  let vendor = null;
  let model = null;
  let testMode = true;
  if (managed) {
    const serverUrl = process.env.GOOFS_SERVER_URL || "http://127.0.0.1:8787";
    if (!isLoopbackUrl(serverUrl)) {
      throw new Error("--managed requires a loopback local server (got " + serverUrl + ")");
    }
    env.GOOFS_TEST_LLM_ROUTES = "";
    env.GOOFS_TEST_BYOK_KEY = "";
    env.GOOFS_TEST_LLM_API_KEY = "";
    env.GOOFS_BYOK_LLM_BASE_URL = "";
    env.GOOFS_TEST_LLM_BASE_URL = "";
    env.LLM_API_KEY = "";
    env.GOOFS_BYOK_LLM_KEY = "";
    testMode = false;
  } else if (realModel) {
    vendor = options.vendor ?? scenario?.model?.vendor ?? MINIMAX_VENDOR;
    model = options.model ?? scenario?.model?.model ?? MINIMAX_MODEL;
    const baseUrl = options["base-url"] ?? scenario?.model?.baseUrl ?? process.env.GOOFS_BYOK_LLM_BASE_URL;
    if (String(vendor).trim().toLowerCase() !== MINIMAX_VENDOR) {
      throw new Error("--real-model only supports vendor minimax (got " + vendor + ")");
    }
    if (String(model).trim().toLowerCase() !== MINIMAX_MODEL.toLowerCase()) {
      throw new Error("--real-model only supports model DeepSeek-Flash (got " + model + ")");
    }
    if (baseUrl && !isAllowedRealModelBaseUrl(String(baseUrl))) {
      throw new Error("--real-model only supports base URL " + MINIMAX_BASE_URL + " (got " + baseUrl + ")");
    }
    const apiKey = process.env.LLM_API_KEY || process.env.GOOFS_BYOK_LLM_KEY;
    if (!apiKey) throw new Error("--real-model needs LLM_API_KEY in the environment");
    if (!baseUrl) throw new Error("--real-model needs --base-url or scenario.model.baseUrl");
    env.GOOFS_BYOK_LLM_BASE_URL = String(baseUrl);
    env.GOOFS_TEST_BYOK_KEY = apiKey;
    env.GOOFS_TEST_LLM_VENDOR = String(vendor);
    testMode = false;
  } else {
    if (providerOptionsPresent) throw new Error("--vendor, --model and --base-url require --real-model");
    const fixtureName = options.fixture ?? scenario?.fixture ?? "ui-creation-review.creation.json";
    const agentName = options["agent-fixture"] ?? scenario?.agentFixture ?? "ui-creation-review.agent.json";
    fixturePath = resolve(dirname(scenarioPath(fixtureName)), fixtureName);
    agentFixturePath = resolve(dirname(scenarioPath(agentName)), agentName);
  }
  const session = await openDesktop({
    profile: options.profile ?? "new",
    keep,
    prefix: "goofs-debug-create-",
    testMode,
    env: (profile) => {
      if (fixturePath) {
        const dest = resolve(profile, "creation-script.json");
        cpSync(fixturePath, dest);
        const next = { ...env, GOOFS_TEST_CREATION_SCRIPT: dest };
        if (agentFixturePath) {
          const agentDest = resolve(profile, "agent-script.json");
          cpSync(agentFixturePath, agentDest);
          next.GOOFS_TEST_AGENT_SCRIPT = agentDest;
        }
        return next;
      }
      return env;
    },
  });
  const secrets = [];
  try {
    secrets.push(...profileSecrets(session.profile));
    if (env.GOOFS_TEST_BYOK_KEY) secrets.push(env.GOOFS_TEST_BYOK_KEY);
    const desktop = session.desktop;
    if (managed) {
      await desktop.rpc("settings.set", { key: "integration.llm.mode", value: "managed" });
    } else if (realModel) {
      await desktop.rpc("settings.set", { key: "integration.llm.mode", value: "byok" });
      await desktop.rpc("settings.set", { key: "integration.llm.vendor", value: String(vendor) });
      await desktop.rpc("settings.set", { key: "integration.llm.model", value: String(model) });
    }
    const job = await desktop.rpc("creation.start", { description: prompt, platforms });
    const stages = [job.stage];
    const started = Date.now();
    let current = job;
    let approved = false;
    for (;;) {
      const elapsed = Date.now() - started;
      if (elapsed > timeoutMs) throw new Error("creation timed out in stage " + current.stage);
      current = await desktop.rpc("creation.get", { jobId: job.id });
      if (stages[stages.length - 1] !== current.stage) stages.push(current.stage);
      if (current.stage === "awaiting_contract" && !approved) {
        if (!autoApprove) break;
        const approvedJob = await desktop.rpc("creation.approve", { jobId: job.id, ifUpdatedAt: current.updatedAt });
        approved = true;
        if (stages[stages.length - 1] !== approvedJob.stage) stages.push(approvedJob.stage);
        continue;
      }
      if (["brainstorming", "done", "failed", "blocked", "answered", "cancelled"].includes(current.stage)) break;
      await sleep(300);
    }
    const events = await desktop.rpc("creation.events", { jobId: job.id });
    const verification = current.result?.verification;
    const report = {
      ok: current.stage === "done",
      mode: managed ? "managed-model" : realModel ? "real-model" : "scripted",
      stage: current.stage,
      stages,
      events: (events.events ?? []).map((event) => event.kind),
      itemCount: (current.contract?.items ?? []).length,
      goofId: current.result?.goofId ?? null,
      candidateId: current.result?.candidateId ?? null,
      verification: verification
        ? {
            ok: Boolean(verification.ok),
            checksOk: Boolean(verification.checksOk),
            testsOk: Boolean(verification.testsOk),
            failures: (verification.failures ?? []).length,
          }
        : null,
      error: current.error ? redactText(typeof current.error === "string" ? current.error : current.error.message ?? JSON.stringify(current.error), secrets) : null,
      ...(keep ? { keptProfile: session.profile } : {}),
    };
    if (keep) console.error("kept profile: " + session.profile);
    return { report: redactValue(report, secrets), ok: report.ok };
  } catch (error) {
    const wrapped = new Error(error.message ?? String(error));
    wrapped.code = error.code ?? error.error?.tag;
    wrapped.path = error.error?.path ?? error.path;
    wrapped.retryable = error.error?.retryable ?? error.retryable;
    wrapped.secrets = secrets;
    throw wrapped;
  } finally {
    await session.close();
  }
}
