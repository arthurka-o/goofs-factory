import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { canonicalJson, sha256Hex } from "../../../e2e/lib/util.mjs";
import { addUsage, finishUsage, usageTotals } from "../usage.mjs";

const hash = value => sha256Hex(canonicalJson(value));
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const id = value => typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
const uint = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;

function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}

function snapshot(value) {
  const copy = JSON.parse(JSON.stringify(value));
  requireThat(isDeepStrictEqual(value, copy), "expected plain JSON data");
  return copy;
}

function checkList(items) {
  requireThat(Array.isArray(items) && items.length && items.every(i => id(i?.id)) &&
    new Set(items.map(i => i.id)).size === items.length, "expected unique case and arm IDs");
}

function validateTarget(value) {
  if (object(value)) {
    requireThat(Object.keys(value).length, "empty expectation");
    Object.values(value).forEach(validateTarget);
  } else if (Array.isArray(value)) value.forEach(validateTarget);
}

// An object's named fields are required. Arrays also assert length and order, including [] for silence.
function mismatch(actual, expected, path = []) {
  if (Object.is(actual, expected)) return null;
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || actual.length !== expected.length) return path;
  } else if (!object(expected) || !object(actual)) return path;
  for (const [key, value] of Object.entries(expected)) {
    const next = [...path, /^[a-zA-Z0-9_.-]{1,80}$/.test(key) ? key : "<field>"];
    if (!Object.hasOwn(actual, key)) return next;
    const issue = mismatch(actual[key], value, next);
    if (issue) return issue;
  }
  return null;
}

function schedule({ version, seed, repeats, arms, cases }) {
  requireThat(version === 1 && uint(seed) && uint(repeats) && repeats > 0, "expected version 1, seed and repeats");
  checkList(arms);
  checkList(cases);
  requireThat(cases.length * repeats * arms.length <= 10000, "too many trials");
  for (const entry of cases) {
    requireThat(object(entry.input) && object(entry.expect), "expected input and expect objects");
    validateTarget(entry.expect);
  }
  const slots = [];
  for (let repeat = 0; repeat < repeats; repeat++) {
    const order = cases.map(c => [hash([seed, repeat, c.id]), c.id]).sort();
    for (const [key, caseId] of order) {
      // Rotate the starting arm between repeats. All arms in a matched block see the same seed.
      const offset = (parseInt(hash([seed, caseId]).slice(0, 8), 16) + repeat) % arms.length;
      for (let i = 0; i < arms.length; i++) {
        const armId = arms[(offset + i) % arms.length].id;
        slots.push({ index: slots.length, caseId, armId, repeat, seed: parseInt(key.slice(0, 8), 16) });
      }
    }
  }
  return slots;
}

function write(dir, name, data) {
  const temp = join(dir, name + ".tmp");
  writeFileSync(temp, JSON.stringify({ sha256: hash(data), data }) + "\n", { flag: "wx", mode: 0o600, flush: true });
  renameSync(temp, join(dir, name));
}

function read(dir, name) {
  const path = join(dir, name);
  requireThat(lstatSync(path).isFile(), "expected a regular bench record");
  const { sha256, data } = readJson(path);
  requireThat(hash(data) === sha256, "bench record changed");
  return data;
}

export function readJson(path) {
  const body = readFileSync(path, "utf8");
  try { return JSON.parse(body); }
  catch { throw new Error("invalid JSON in bench input or record"); }
}

export function manifest(dir) {
  requireThat(lstatSync(dir).isDirectory(), "expected a bench directory");
  const plan = read(dir, "plan.json");
  requireThat(plan.version === 1 || plan.version === undefined, "unsupported bench format");
  requireThat(hash(schedule(plan.suite)) === hash(plan.slots), "bench schedule changed");
  return plan;
}

// Keep starts outside the trial folders so losing an entire receipt directory cannot authorize a rerun.
function claims(dir, slots) {
  const file = join(dir, "started");
  const stat = lstatSync(file);
  requireThat(stat.isFile() && stat.nlink === 1, "expected a regular bench journal");
  const ids = readFileSync(file, "utf8").split("\n");
  requireThat(ids.pop() === "" && ids.every(i => slots[i]?.index === Number(i)) &&
    new Set(ids).size === ids.length, "invalid bench journal");
  return new Set(ids.map(Number));
}

function validateResult({ facts, blocked, usage = [] }) {
  requireThat(object(facts) && (blocked === undefined || id(blocked)), "expected facts or a blocked reason");
  requireThat(Array.isArray(usage) && usage.every(object), "expected per-call usage");
}

function createRun(dir, plan) {
  // A nested output would invalidate the first run, even through an alias of its directory.
  for (let p = realpathSync(dirname(resolve(dir))); ; p = dirname(p)) {
    requireThat(!existsSync(join(p, "plan.json")) || !existsSync(join(p, "started")), "choose a separate bench directory");
    if (p === dirname(p)) break;
  }
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, "started"), "", { flag: "wx", mode: 0o600, flush: true });
  write(dir, "plan.json", plan);
}

// Keep the answer key out of the adapter's arguments. Run untrusted subjects in a separate sandbox.
export async function experiment(dir, suite, environment, observe, { resume = false, before = () => true } = {}) {
  const plan = snapshot({ version: 1, suite, environment, slots: schedule(suite) });
  let prior;
  if (resume) {
    requireThat(hash(manifest(dir)) === hash(plan), "suite or environment changed");
    prior = report(dir);
  } else createRun(dir, plan);
  const digest = hash(plan);
  for (const slot of plan.slots) {
    const folder = join(dir, String(slot.index));
    if (prior && prior.trials[slot.index].status !== "unstarted") continue;
    const input = plan.suite.cases.find(c => c.id === slot.caseId).input;
    const arm = plan.suite.arms.find(a => a.id === slot.armId);
    const trial = { ...slot, input, arm };
    if (!await before(structuredClone(trial))) break;
    // The exclusive claim precedes any side effect. A crash stays interrupted, never a free reroll.
    mkdirSync(folder, { mode: 0o700 });
    appendFileSync(join(dir, "started"), slot.index + "\n", { flush: true });
    const started = performance.now();
    const result = snapshot(await observe(structuredClone(trial)));
    validateResult(result);
    write(folder, "result.json", { plan: digest, index: slot.index, elapsedMs: Math.round(performance.now() - started), result });
  }
  return report(dir);
}

function withoutExpectations(suite) {
  return { ...suite, cases: suite.cases.map(({ expect, ...entry }) => entry) };
}

function counts(rows) {
  const totals = { pass: 0, fail: 0, blocked: 0, interrupted: 0, unstarted: 0 };
  for (const t of rows) totals[t.status]++;
  return totals;
}

export function report(dir, rescore) {
  const plan = manifest(dir);
  const digest = hash(plan);
  const { slots } = plan;
  const claimed = plan.version === 1 ? claims(dir, slots) : null;
  const suite = rescore ?? plan.suite;
  if (rescore) {
    schedule(suite);
    requireThat(hash(withoutExpectations(suite)) === hash(withoutExpectations(plan.suite)),
      "rescoring may only change expectations");
  }
  const keys = new Map(suite.cases.map(c => [c.id, c.expect]));
  const usage = new Map(suite.arms.map(a => [a.id, usageTotals()]));
  const times = new Map(suite.arms.map(a => [a.id, []]));
  for (const name of readdirSync(dir)) {
    if (name === "plan.json" || (claimed && name === "started")) continue;
    requireThat(/^(0|[1-9]\d*)$/.test(name) && slots[Number(name)] && lstatSync(join(dir, name)).isDirectory(),
      "unexpected entry in bench directory");
  }
  const trials = slots.map(slot => {
    const folder = join(dir, String(slot.index));
    if (!existsSync(folder) && !claimed?.has(slot.index)) return { ...slot, status: "unstarted" };
    if (!existsSync(join(folder, "result.json"))) return { ...slot, status: "interrupted" };
    requireThat(!claimed || claimed.has(slot.index), "trial missing from bench journal");
    const row = read(folder, "result.json");
    requireThat(row.plan === digest && row.index === slot.index && uint(row.elapsedMs), "wrong bench trial");
    validateResult(row.result);
    times.get(slot.armId).push(row.elapsedMs);
    const { facts, blocked } = row.result;
    for (const call of row.result.usage ?? []) addUsage(usage.get(slot.armId), call);
    const issue = blocked ? null : mismatch(facts, keys.get(slot.caseId));
    const status = blocked ? "blocked" : issue ? "fail" : "pass";
    return { ...slot, status, ...(blocked && { reason: blocked }), ...(issue && { mismatch: issue }), evidence: hash(facts) };
  });
  const groups = new Map(suite.arms.map(a => [a.id, []]));
  for (const trial of trials) groups.get(trial.armId).push(trial);
  const [baseline] = suite.arms;
  const arms = suite.arms.map(({ id }) => {
    const rows = groups.get(id);
    const grouped = Map.groupBy(rows, t => t.caseId);
    const byCase = suite.cases.map(c => ({ id: c.id, ...counts(grouped.get(c.id)) }));
    const consistent = byCase.filter(c => c.pass === suite.repeats).length;
    const durations = times.get(id).sort((a, b) => a - b);
    const percentile = p => durations[Math.ceil(durations.length * p) - 1] ?? null;
    const matched = id === baseline.id ? {} : { vsFirst: outcomes(groups.get(baseline.id), rows) };
    return { id, assigned: rows.length, ...counts(rows), casesPassingEveryRepeat: consistent, byCase, ...matched,
      observationMs: { count: durations.length, p50: percentile(.5), p95: percentile(.95) }, usage: finishUsage(usage.get(id)) };
  });
  return { version: 1, plan: digest, suite: hash(suite), ...(rescore && { originalSuite: hash(plan.suite) }),
    cases: suite.cases.length, arms, trials };
}

function outcomes(baseline, current) {
  const pairs = { improved: 0, regressed: 0, bothPass: 0, bothFail: 0, incomplete: 0 };
  current.forEach((t, i) => {
    const b = baseline[i];
    requireThat(b.caseId === t.caseId && b.repeat === t.repeat && b.seed === t.seed, "unmatched bench trials");
    if (![t.status, b.status].every(s => s === "pass" || s === "fail")) pairs.incomplete++;
    else if (t.status !== b.status) pairs[t.status === "pass" ? "improved" : "regressed"]++;
    else pairs[t.status === "pass" ? "bothPass" : "bothFail"]++;
  });
  return pairs;
}

export function compare(baseline, current) {
  requireThat(baseline.suite === current.suite, "cannot compare different suites");
  const changed = current.trials.filter((t, i) => {
    const b = baseline.trials[i];
    return t.evidence !== b.evidence || t.status !== b.status || t.reason !== b.reason;
  }).map(t => t.index);
  return { baselinePlan: baseline.plan, ...outcomes(baseline.trials, current.trials), changed };
}
