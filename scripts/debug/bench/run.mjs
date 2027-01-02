import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { ensureResourcesStaged, repoRoot } from "../../../e2e/lib/desktop.mjs";
import { canonicalJson, sha256Hex } from "../../../e2e/lib/util.mjs";
import { assertWorkProfile } from "../desktop.mjs";
import { readGoofTree, validGoofId } from "../qa/artifacts.mjs";
import { isolatedBinary, isolatedSession, revision } from "../qa/run.mjs";
import { compare, experiment, manifest, readJson, report } from "./ledger.mjs";
import { workbench } from "./workbench.mjs";

function resourceDigest(root) {
  const names = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(f => f.isFile() && f.name !== ".staging.json")
    .map(f => join(f.parentPath, f.name).slice(root.length + 1)).sort();
  return sha256Hex(canonicalJson(names.map(name => [name, sha256Hex(readFileSync(join(root, name)))])));
}

function driverDigest() {
  const paths = [
    "run.mjs", "ledger.mjs", "workbench.mjs", "../usage.mjs", "../qa/artifacts.mjs", "../qa/run.mjs", "../desktop.mjs",
    "../../../e2e/lib/desktop.mjs", "../../../e2e/lib/util.mjs", "../../../e2e/flows/creation-brief.mjs",
  ];
  return sha256Hex(canonicalJson(paths.map(p => sha256Hex(readFileSync(new URL(p, import.meta.url))))));
}

async function probe({ input, seed, arm }, local, trees, signal) {
  // An installed delivery gets a fresh desktop with neither the build session nor its scripted answers.
  const scripts = { creation: { conversation: [] }, agent: { responses: [] } };
  return isolatedSession(scripts, async desktop => {
    if (local) {
      const root = join(desktop.profile, "workspace", "goofs", local.id);
      mkdirSync(root);
      for (const { path, bytes } of local.files) {
        const dest = join(root, path);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, bytes, { flag: "wx", mode: 0o600 });
      }
    }
    const { setup, liveWorkers, clockOriginMs = 0 } = arm;
    const { steps, resolveButtons } = input.build ?? input;
    const goofId = local?.id ?? input.goofId;
    const facts = await desktop.rpc("runner.probe", { goofId, steps, resolveButtons, seed, setup, liveWorkers, clockOriginMs }, 120000);
    if (facts.treeSha256 !== (local?.digest ?? trees.get(goofId)) || facts.seed !== seed || facts.clockOriginMs !== clockOriginMs) {
      return { facts: {}, blocked: "identity_mismatch" };
    }
    return { facts };
  }, signal);
}

async function observe(trial, local, trees) {
  const signal = AbortSignal.timeout(150000);
  let prior = {};
  try {
    if (trial.input.responses) {
      const result = await workbench(trial.input, signal);
      if (!result.tree) return result;
      prior = result.facts;
      local = result.tree;
    }
    const result = await probe(trial, local, trees, signal);
    return { ...result, facts: { ...prior, ...result.facts } };
  } catch (error) {
    if (error.exitCode === 3 || error instanceof ReferenceError || error instanceof TypeError) throw error;
    const code = typeof error.code === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(error.code);
    return { facts: prior, blocked: code ? error.code : "probe_unavailable" };
  }
}

function fields(item, allowed) {
  if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).some(k => !allowed.includes(k))) {
    throw new Error("unexpected bench fields");
  }
}

function validateEvent(event) {
  if (event?.type === "chat") {
    fields(event, ["type", "message"]);
    const m = event.message;
    fields(m, ["author", "body", "id", "channel", "authorId", "badges", "subscriptionTier"]);
    if (typeof m.body !== "string" || typeof m.author !== "string" ||
        [m.id, m.channel, m.authorId].some(v => v !== undefined && typeof v !== "string") ||
        (m.badges !== undefined && (!Array.isArray(m.badges) || m.badges.some(b => typeof b !== "string"))) ||
        (m.subscriptionTier !== undefined && ![1, 2, 3].includes(m.subscriptionTier))) {
      throw new Error("invalid chat message");
    }
  } else if (event?.type === "control") {
    fields(event, ["type", "id", "value"]);
    if (typeof event.id !== "string" || !Object.hasOwn(event, "value")) throw new Error("expected control id and value");
  } else if (event?.type === "custom") {
    fields(event, ["type", "name", "payload"]);
    if (typeof event.name !== "string" || !Object.hasOwn(event, "payload")) throw new Error("expected custom name and payload");
  } else throw new Error("use chat, control or custom events; advance timers with atMs");
}

function validate(suite) {
  const script = (rows, max, min = 1) => Array.isArray(rows) && rows.length >= min && rows.length <= max &&
    rows.every(r => r && typeof r === "object" && !Array.isArray(r) && !Object.hasOwn(r, "delayMs"));
  fields(suite, ["version", "seed", "repeats", "arms", "cases"]);
  if (!Array.isArray(suite.arms) || !Array.isArray(suite.cases)) throw new Error("expected arms and cases");
  for (const arm of suite.arms) {
    fields(arm, ["id", "setup", "liveWorkers", "clockOriginMs"]);
    if (arm.clockOriginMs !== undefined && (!Number.isInteger(arm.clockOriginMs) ||
        arm.clockOriginMs < 0 || arm.clockOriginMs > 253_402_300_799_999)) {
      throw new Error("expected a clock origin in milliseconds from 1970 through 9999");
    }
    if (arm.liveWorkers !== undefined && typeof arm.liveWorkers !== "boolean") {
      throw new Error("expected a liveWorkers boolean");
    }
    if (arm.setup !== undefined && (!arm.setup || typeof arm.setup !== "object" || Array.isArray(arm.setup))) {
      throw new Error("expected a Configure field map");
    }
  }
  for (const entry of suite.cases) {
    fields(entry, ["id", "input", "expect"]);
    if (entry.expect?.ok !== true || Object.keys(entry.expect).length < 2) throw new Error("expected ok: true and independent checks");
    if (!entry.input || typeof entry.input !== "object") throw new Error("expected case input");
    if (Object.hasOwn(entry.input, "responses")) {
      fields(entry.input, ["description", "language", "responses", "replies", "build"]);
      const { description, language = "en", responses, replies, build } = entry.input;
      if (!["en", "ru"].includes(language) || typeof description !== "string" || !description.trim() || !script(responses, 130) ||
          !Array.isArray(replies) || replies.length > 64) {
        throw new Error("invalid scripted conversation");
      }
      for (const reply of replies) {
        if (reply?.narrow === true) {
          fields(reply, ["narrow"]);
          continue;
        }
        fields(reply, ["message", "choiceIndex"]);
        if (typeof reply.message !== "string" || !reply.message.trim() ||
            (reply.choiceIndex !== undefined && (!Number.isInteger(reply.choiceIndex) || reply.choiceIndex < 0))) {
          throw new Error("invalid scripted answer");
        }
      }
      if (build === undefined) {
        if (!Array.isArray(entry.expect.turns) || entry.expect.turns.length !== replies.length + 1) {
          throw new Error("check each saved conversation turn");
        }
        if (suite.arms.length !== 1 || Object.keys(suite.arms[0]).length !== 1) {
          throw new Error("use one unconfigured arm for a scripted conversation");
        }
        continue;
      }
      fields(build, ["approve", "acceptance", "agent", "steps", "resolveButtons"]);
      // The host can derive the whole suite for a fixed spoken line, with no acceptance model call.
      if (!build.approve?.items?.length || !script(build.acceptance, 2, 0) || !script(build.agent, 40)) {
        throw new Error("supply the reviewed plan, acceptance and agent responses");
      }
    } else {
      fields(entry.input, ["goofId", "steps", "resolveButtons"]);
      if (!validGoofId(entry.input.goofId)) throw new Error("expected a goof ID");
    }
    const { steps, resolveButtons } = entry.input.build ?? entry.input;
    const { steps: checkpoints, calls } = entry.expect;
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 128 ||
        (resolveButtons !== undefined && typeof resolveButtons !== "boolean") ||
        (checkpoints !== undefined && (!Array.isArray(checkpoints) || checkpoints.length !== steps.length)) ||
        (calls !== undefined && !Array.isArray(calls)) || !(checkpoints || calls)) {
      throw new Error("supply steps and independent checks of state or calls");
    }
    let previous = 0;
    for (const step of steps) {
      fields(step, ["atMs", "event"]);
      if (!Number.isInteger(step.atMs) || step.atMs < previous || step.atMs > 0xffffffff) throw new Error("invalid clock");
      if (step.event !== undefined) validateEvent(step.event);
      previous = step.atMs;
    }
  }
}

async function simulate(suite, out, source, baseline, resume = false) {
  validate(suite);
  out = resolve(out);
  if (source) source = resolve(source);
  assertWorkProfile(out, repoRoot);
  if (source) assertWorkProfile(out, realpathSync(source));
  const bin = isolatedBinary();
  const resources = ensureResourcesStaged();
  // The debug binary and staging directory can be replaced by a concurrent desktop build.
  const stamp = () => [bin, join(resources, ".staging.json")].map(path => {
    const s = statSync(path, { bigint: true });
    return `${s.dev}:${s.ino}:${s.ctimeNs}`;
  }).join("/");
  const original = stamp();
  const local = source && readGoofTree(source);
  const trees = new Map();
  for (const { input: { goofId } } of suite.cases) {
    if (!goofId || trees.has(goofId)) continue;
    const tree = local ?? readGoofTree(join(resources, "goofs", goofId));
    if (tree.id !== goofId) throw new Error("source does not match the requested goof");
    trees.set(goofId, tree.digest);
  }
  if (local && !trees.size) throw new Error("a source requires a runtime case");
  const environment = {
    mode: "simulation", revision: revision(), node: process.version, driver: driverDigest(), binary: sha256Hex(readFileSync(bin)),
    resources: resourceDigest(resources), source: local?.digest ?? null, trees: Object.fromEntries(trees),
  };
  if (baseline && canonicalJson(environment) !== canonicalJson(baseline.environment)) {
    throw new Error("replay environment changed; run a new suite and compare with --against");
  }
  return experiment(out, suite, environment, async trial => {
    const observed = await observe(trial, local, trees);
    return stamp() === original ? observed : { ...observed, blocked: "environment_changed" };
  }, { resume, before: () => stamp() === original });
}

export async function runBench(args) {
  if (args.some(arg => arg.startsWith("-") && !/^--(out|source|against|rescore)(=|$)/.test(arg))) {
    throw Object.assign(new Error("offline bench only; see pnpm debug --help"), { exitCode: 3 });
  }
  const { positionals: [action, path, ...extra], values } = parseArgs({
    args, allowPositionals: true, options: {
      out: { type: "string" }, source: { type: "string" }, against: { type: "string" }, rescore: { type: "string" },
    },
  });
  const { out, source, against, rescore } = values;
  if (!path || extra.length || Object.values(values).some(v => !v)) throw new Error("expected a bench command and paths");
  let result;
  if (action === "report" && !out && !source) {
    const suite = rescore && readJson(rescore);
    if (rescore && !suite) throw new Error("expected a suite for rescoring");
    if (rescore && manifest(path).environment.mode === "simulation") validate(suite);
    result = report(path, suite);
    if (against) result.comparison = compare(report(against, suite), result);
  } else if (action === "run" && out && !against && !rescore) {
    result = await simulate(readJson(path), out, source);
  } else if (((action === "replay" && out) || (action === "resume" && !out)) && !against && !rescore) {
    const plan = manifest(path);
    const original = report(path);
    if (plan.environment.mode !== "simulation") throw new Error("only offline simulations can be replayed");
    result = await simulate(plan.suite, out ?? path, source, plan, action === "resume");
    if (action === "replay") result.replay = compare(original, result);
  } else throw new Error("see pnpm debug --help for bench commands and options");
  const incomplete = result.arms.some(a => a.blocked + a.unstarted + a.interrupted > 0) ||
    result.comparison?.incomplete || result.replay?.incomplete;
  const failed = result.arms.some(a => a.fail > 0) || result.replay?.changed.length;
  return { report: result, exitCode: incomplete ? 2 : failed ? 1 : 0 };
}
