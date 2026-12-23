import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { copyProfile, defaultProfileDir, openDesktop, profileSecrets } from "./desktop.mjs";
import { redactText, redactValue } from "./redact.mjs";
import { tempDir } from "../../e2e/lib/util.mjs";

const DROPPED_KEYS = new Set([
  "description",
  "prompt",
  "system",
  "contract",
  "acceptanceSource",
  "source",
  "content",
  "text",
  "items",
  "problems",
  "reason",
  "buildable",
  "reply",
  "summary",
  "caveats",
]);

function parseJson(text, fallback = null) {
  if (typeof text !== "string" || !text.trim()) return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (DROPPED_KEYS.has(key)) continue;
      out[key] = sanitize(entry);
    }
    return out;
  }
  return value;
}

function openDb(profileDir) {
  const dbPath = join(resolve(profileDir), "goofs.db");
  if (!existsSync(dbPath)) throw new Error("no goofs.db in " + resolve(profileDir));
  return new DatabaseSync(dbPath, { readOnly: true });
}

function errorSummary(error, secrets) {
  if (!error) return null;
  const value = typeof error === "string" ? { message: error } : error;
  return {
    tag: value.tag ?? null,
    message: value.message ? redactText(value.message, secrets) : null,
    retryable: value.retryable,
  };
}

function jobSummary(row, secrets) {
  const request = parseJson(row.request_json, {}) ?? {};
  const result = parseJson(row.result_json, {}) ?? {};
  const error = parseJson(row.error_json, null);
  return {
    id: row.id,
    mode: request.mode ?? "create",
    stage: row.stage,
    goofId: row.goof_id ?? result.goofId ?? null,
    candidateId: result.candidateId ?? null,
    sessionId: result.sessionId ?? null,
    descriptionChars: typeof request.description === "string" ? request.description.length : 0,
    platforms: Array.isArray(request.platforms) ? request.platforms : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    elapsedMs: row.updated_at - row.created_at,
    error: errorSummary(error, secrets),
  };
}

function resolveJob(db, reference) {
  const wanted = reference && reference !== "latest" ? reference : null;
  const row = wanted
    ? db.prepare("SELECT * FROM creation_jobs WHERE id = ?1").get(wanted)
    : db.prepare("SELECT * FROM creation_jobs ORDER BY created_at DESC, id DESC LIMIT 1").get();
  if (!row) throw new Error(wanted ? "creation job not found: " + wanted : "no creation jobs in the profile");
  return row;
}

export function resolveCreationJobId(profileDir, reference) {
  const db = openDb(profileDir);
  try {
    return resolveJob(db, reference).id;
  } finally {
    db.close();
  }
}

function rewriteCandidatePaths(targetProfile, sourceProfile) {
  const db = new DatabaseSync(join(targetProfile, "goofs.db"));
  try {
    const rows = db.prepare("SELECT key, value FROM settings WHERE key LIKE 'goof.candidate.%'").all();
    const update = db.prepare("UPDATE settings SET value = ?1 WHERE key = ?2");
    for (const row of rows) {
      if (!String(row.value).includes(sourceProfile)) continue;
      update.run(String(row.value).split(sourceProfile).join(targetProfile), row.key);
    }
  } finally {
    db.close();
  }
}

function settingsValue(db, key) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?1").get(key);
  return row ? parseJson(row.value, null) : null;
}

function readEvents(db, jobId) {
  return db
    .prepare("SELECT seq, kind, payload_json, created_at FROM creation_events WHERE job_id = ?1 ORDER BY seq")
    .all(jobId)
    .map((row) => ({
      seq: row.seq,
      kind: row.kind,
      payload: sanitize(parseJson(row.payload_json, {}) ?? {}),
      createdAt: row.created_at,
    }));
}

function readSteps(db, sessionId) {
  if (!sessionId) return [];
  return db
    .prepare("SELECT seq, kind, payload_json, created_at FROM agent_steps WHERE session_id = ?1 ORDER BY seq")
    .all(sessionId)
    .map((row) => ({
      seq: row.seq,
      kind: row.kind,
      payload: sanitize(parseJson(row.payload_json, {}) ?? {}),
      createdAt: row.created_at,
    }));
}

function firstTime(events, kinds) {
  for (const event of events) {
    if (kinds.includes(event.kind)) return event.createdAt;
  }
  return null;
}

function duration(from, to) {
  return from !== null && to !== null && to >= from ? to - from : null;
}

function emptyCacheFields() {
  return {
    cachedInputTokens: 0,
    cachePromptInputTokens: 0,
    cacheReportedCalls: 0,
    cacheInvalidCalls: 0,
    cacheUnknownCalls: 0,
    cacheHitRate: null,
    cacheReportingCoverage: null,
  };
}

function addCacheCall(totals, payload) {
  if (typeof payload.cacheInvalid === "string") {
    totals.cacheReportedCalls += 1;
    totals.cacheInvalidCalls += 1;
    return;
  }
  if (typeof payload.cachedInputTokens !== "number") {
    totals.cacheUnknownCalls += 1;
    return;
  }
  totals.cacheReportedCalls += 1;
  if (!Number.isSafeInteger(payload.inputTokens) || payload.inputTokens < 0 ||
      !Number.isSafeInteger(payload.cachedInputTokens) || payload.cachedInputTokens < 0 ||
      payload.cachedInputTokens > payload.inputTokens) {
    totals.cacheInvalidCalls += 1;
    return;
  }
  totals.cachePromptInputTokens += payload.inputTokens;
  totals.cachedInputTokens += payload.cachedInputTokens;
}

function finishCache(totals) {
  totals.cacheHitRate = totals.cachePromptInputTokens > 0
    ? totals.cachedInputTokens / totals.cachePromptInputTokens
    : null;
  totals.cacheReportingCoverage = totals.calls > 0
    ? totals.cacheReportedCalls / totals.calls
    : null;
}

function modelTotals(calls) {
  const out = {
    calls: calls.length,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    durationMs: 0,
    ...emptyCacheFields(),
    byStage: {},
    byModel: {},
  };
  for (const call of calls) {
    const payload = call.payload ?? {};
    const input = Number(payload.inputTokens ?? 0) || 0;
    const output = Number(payload.outputTokens ?? 0) || 0;
    const durationMs = Number(payload.durationMs ?? 0) || 0;
    out.inputTokens += input;
    out.outputTokens += output;
    out.totalTokens += input + output;
    out.durationMs += durationMs;
    addCacheCall(out, payload);
    const stage = String(payload.stage ?? call.stage ?? "build");
    const model = String(payload.model ?? "unknown");
    const stageEntry = out.byStage[stage] ?? {
      calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, ...emptyCacheFields(),
    };
    stageEntry.calls += 1;
    stageEntry.inputTokens += input;
    stageEntry.outputTokens += output;
    stageEntry.durationMs += durationMs;
    addCacheCall(stageEntry, payload);
    out.byStage[stage] = stageEntry;
    const modelEntry = out.byModel[model] ?? {
      calls: 0, inputTokens: 0, outputTokens: 0, durationMs: 0, ...emptyCacheFields(),
    };
    modelEntry.calls += 1;
    modelEntry.inputTokens += input;
    modelEntry.outputTokens += output;
    modelEntry.durationMs += durationMs;
    addCacheCall(modelEntry, payload);
    out.byModel[model] = modelEntry;
  }
  finishCache(out);
  for (const entry of Object.values(out.byStage)) finishCache(entry);
  for (const entry of Object.values(out.byModel)) finishCache(entry);
  return out;
}

function toolTotals(steps) {
  const out = { calls: 0, failures: 0, durationMs: 0, inputBytes: 0, resultBytes: 0, byTool: {}, errors: [] };
  for (const step of steps) {
    if (step.kind !== "tool_call") continue;
    const payload = step.payload ?? {};
    const tool = String(payload.tool ?? "unknown");
    const durationMs = Number(payload.durationMs ?? 0) || 0;
    out.calls += 1;
    out.durationMs += durationMs;
    out.inputBytes += Number(payload.inputBytes ?? 0) || 0;
    out.resultBytes += Number(payload.resultBytes ?? 0) || 0;
    if (payload.ok === false) out.failures += 1;
    const entry = out.byTool[tool] ?? { count: 0, failures: 0, durationMs: 0 };
    entry.count += 1;
    if (payload.ok === false) entry.failures += 1;
    entry.durationMs += durationMs;
    out.byTool[tool] = entry;
    for (const error of Array.isArray(payload.errors) ? payload.errors : []) {
      if (out.errors.length < 12) out.errors.push(String(error));
    }
  }
  return out;
}

function processingMs(row, events) {
  const runs = events.filter(e => e.kind === "worker_run").map(e => e.payload);
  if (!runs.length || !["done", "answered", "failed", "cancelled", "blocked"].includes(row.stage)) return null;
  // A crash can lose the last interval. A terminal event can also precede its worker's return.
  const starts = events.filter(e => e.kind === "worker_started");
  if (starts.length || runs.some(run => run.runId)) {
    const pending = new Set(starts.map(e => e.payload.runId));
    if (pending.size !== starts.length || runs.some(run => !run.runId || !pending.delete(run.runId)) || pending.size) return null;
  } else if (events.some(e => e.kind === "interrupted")) return null;
  if (row.stage === "done" && !runs.some(r => r.stage === "build")) return null;
  const end = events.findLast(e => ["delivered", "answered", "failed", "cancelled", "blocked"].includes(e.kind))?.createdAt ?? row.updated_at;
  let through = row.created_at;
  let total = 0;
  // The next stage can start before its predecessor has finished handing off.
  for (const { startedAt, endedAt } of runs.sort((a, b) => a.startedAt - b.startedAt)) {
    if (!Number.isSafeInteger(startedAt) || !Number.isSafeInteger(endedAt) || endedAt < startedAt) return null;
    total += Math.max(0, Math.min(end, endedAt) - Math.max(through, startedAt));
    through = Math.max(through, endedAt);
  }
  return total;
}

function summarize(db, row, events, steps, secrets, trace) {
  const summary = jobSummary(row, secrets);
  const result = parseJson(row.result_json, {}) ?? {};
  const sessionId = result.sessionId ?? null;
  const start = row.created_at;
  const contractReady = firstTime(events, ["contract_ready"]);
  const approved = firstTime(events, ["contract_approved"]);
  const frozen = firstTime(events, ["acceptance_frozen"]);
  const end = firstTime(events, ["delivered", "answered", "blocked", "failed", "cancelled"]) ?? row.updated_at;
  const verifications = events
    .filter((event) => event.kind === "verification")
    .map((event) => ({
      round: event.payload.round ?? null,
      ok: Boolean(event.payload.ok),
      durationMs: event.payload.durationMs ?? null,
      signature: event.payload.signature ?? null,
      failures: Array.isArray(event.payload.failures) ? event.payload.failures : [],
    }));
  const creationCalls = events
    .filter((event) => event.kind === "model_call")
    .map((event) => ({ stage: event.payload.stage ?? "unknown", payload: event.payload, createdAt: event.createdAt }));
  const buildCalls = steps
    .filter((step) => step.kind === "model_call")
    .map((step) => ({ stage: "build", payload: step.payload, createdAt: step.createdAt }));
  return {
    job: summary,
    error: summary.error,
    lastVerification: verifications.length ? verifications[verifications.length - 1] : null,
    verifications,
    repairLoops: verifications.filter((verification) => !verification.ok).length,
    processingMs: processingMs(row, events),
    stageDurationsMs: {
      interpreting: contractReady !== null ? duration(start, contractReady) : duration(start, end),
      awaitingApproval: duration(contractReady, approved),
      accepting: duration(approved, frozen),
      building: duration(frozen, end),
      total: duration(start, end),
    },
    modelCalls: {
      creation: modelTotals(creationCalls),
      build: modelTotals(buildCalls),
      retries: events.filter((event) => event.kind === "model_error").length + steps.filter((step) => step.kind === "model_retry").length,
    },
    toolCalls: toolTotals(steps),
    budgets: {
      agent: sessionId ? settingsValue(db, "agent.budget." + sessionId) : null,
      creationMeter: settingsValue(db, "creation.meter." + row.id),
    },
    events: events.map((event) => ({
      seq: event.seq,
      kind: event.kind,
      atMs: event.createdAt - start,
      payload: event.payload,
    })),
    agentStepCounts: steps.reduce((counts, step) => {
      counts[step.kind] = (counts[step.kind] ?? 0) + 1;
      return counts;
    }, {}),
    ...(trace ? { steps } : {}),
  };
}

function benchmark(db, row, rates) {
  const events = readEvents(db, row.id);
  const sessionId = parseJson(row.result_json, {})?.sessionId;
  const calls = readSteps(db, sessionId).filter(step => step.kind === "model_call");
  const totals = modelTotals([...events.filter(event => event.kind === "model_call"), ...calls]);
  const buildTotals = modelTotals(calls);
  const start = events.findLast(event => event.kind === "build_started")?.payload;
  const systemChars = calls.at(-1)?.payload.systemChars ?? start?.systemChars;
  // Match the desktop reservation estimator. Provider usage covers the whole request.
  const estimated = chars => Number.isFinite(chars) ? Math.ceil(chars / 4) : null;
  const sdk = estimated(start?.viewSdkChars);
  const spend = rates ? (totals.inputTokens * rates.input + totals.outputTokens * rates.output) / 1e6 : null;
  return {
    jobId: row.id, stage: row.stage, calls: totals.calls, buildCalls: calls.length,
    processingMs: processingMs(row, events),
    failedVerifications: events.filter(e => e.kind === "verification" && e.payload.ok === false).length,
    maxBuildSteps: start?.maxSteps ?? null, maxBuildOutputTokens: start?.maxOutputTokens ?? null,
    buildOutputTokens: buildTotals.outputTokens,
    inputTokens: totals.inputTokens, outputTokens: totals.outputTokens, totalTokens: totals.totalTokens,
    cachedInputTokens: totals.cachedInputTokens,
    cachePromptInputTokens: totals.cachePromptInputTokens,
    cacheReportedCalls: totals.cacheReportedCalls,
    cacheInvalidCalls: totals.cacheInvalidCalls,
    cacheUnknownCalls: totals.cacheUnknownCalls,
    cacheHitRate: totals.cacheHitRate,
    cacheReportingCoverage: totals.cacheReportingCoverage,
    estimatedUsd: spend,
    estimatedBuildSystemTokens: estimated(systemChars),
    estimatedViewSdkTokensPerCall: sdk,
    estimatedViewSdkInputTokens: sdk === null ? null : sdk * calls.length,
    estimatedViewSdkUsd: sdk === null || !rates ? null : sdk * calls.length * rates.input / 1e6,
  };
}

function benchmarkRates(options) {
  const input = options["input-usd-per-million"];
  const output = options["output-usd-per-million"];
  const rates = input === undefined && output === undefined ? null : { input: Number(input), output: Number(output) };
  if (rates && [input, output].some(n => typeof n !== "string" || !n.trim() || !Number.isFinite(Number(n)) || Number(n) < 0)) {
    throw new Error("supply both non-negative USD rates per million tokens");
  }
  return rates;
}

function benchmarkReport(db, reference, options) {
  const rates = benchmarkRates(options);
  const current = benchmark(db, resolveJob(db, reference), rates);
  const report = { ok: true, usdPerMillion: rates, promptEstimate: "ceil(characters / 4)", current };
  if (options.baseline !== undefined) {
    if (typeof options.baseline !== "string") throw new Error("--baseline requires a job id");
    report.baseline = benchmark(db, resolveJob(db, options.baseline), rates);
    report.delta = {};
    for (const [field, value] of Object.entries(current)) {
      if (typeof value === "number" && typeof report.baseline[field] === "number") {
        report.delta[field] = value - report.baseline[field];
      }
    }
  }
  return report;
}

function readSuite(file) {
  const cases = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(cases) || !cases.length) throw new Error("expected a nonempty array of benchmark cases");
  const ids = new Set();
  for (const { id, prompt, checks } of cases) {
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/i.test(id) || ids.has(id)) throw new Error("expected unique case ids");
    ids.add(id);
    if (typeof prompt !== "string" || !prompt.trim()) throw new Error(`${id}: missing prompt`);
    if (!Array.isArray(checks) || !checks.length || checks.some(c =>
      typeof c?.expect !== "string" || !c.expect.trim() || ![true, false, null].includes(c.pass))) {
      throw new Error(`${id}: supply checks with expect and pass (true, false or null for unreviewed)`);
    }
  }
  return cases;
}

function suiteReport(db, cases, options) {
  const rates = benchmarkRates(options);
  const jobs = new Set();
  const runs = cases.map(({ id, prompt, jobId, checks }) => {
    if (typeof jobId !== "string" || !jobId.trim() || jobId === "latest" || jobs.has(jobId)) {
      throw new Error(`${id}: supply a distinct, explicit jobId`);
    }
    jobs.add(jobId);
    const row = resolveJob(db, jobId);
    if (parseJson(row.request_json, {})?.description !== prompt) {
      throw new Error(`${id}: prompt does not match the recorded job`);
    }
    const metrics = benchmark(db, row, rates);
    const behavior = checks.some(c => c.pass === false) ? "fail"
      : checks.every(c => c.pass) ? "pass" : "unreviewed";
    return { id, ...metrics, behavior };
  });
  const completed = runs.filter(r => r.stage === "done");
  const passed = completed.filter(r => r.behavior === "pass");
  const times = completed.map(r => r.processingMs).filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = p => times[Math.ceil(times.length * p) - 1] ?? null;
  const usage = { ...emptyCacheFields(), calls: 0, inputTokens: 0, outputTokens: 0 };
  for (const run of runs) {
    for (const key of Object.keys(usage)) {
      if (typeof usage[key] === "number") usage[key] += run[key];
    }
  }
  finishCache(usage);
  const estimatedUsd = rates ? runs.reduce((sum, run) => sum + run.estimatedUsd, 0) : null;
  return {
    ok: true, usage, usdPerMillion: rates, estimatedUsd,
    cases: runs.length, completed: completed.length, behaviorPassed: passed.length,
    passedWithoutVerifierRepair: passed.filter(r => r.failedVerifications === 0).length,
    passedAfterVerifierRepair: passed.filter(r => r.failedVerifications > 0).length,
    behaviorFailed: completed.filter(r => r.behavior === "fail").length,
    unreviewedCompleted: completed.filter(r => r.behavior === "unreviewed").length,
    passedUnder60s: passed.filter(r => r.processingMs !== null && r.processingMs < 60_000).length,
    completedTiming: { measured: times.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95) },
    runs,
  };
}

export async function runCreation(positionals, options = {}) {
  const subcommand = positionals[0] ?? "list";
  if (subcommand === "suite") {
    if (!positionals[1]) throw new Error("supply a suite file");
    const cases = readSuite(positionals[1]);
    if (options.preview) {
      const entries = cases.map(({ id, checks }) => ({ id, checks: checks.length }));
      return { ok: true, report: { ok: true, cases: cases.length, entries } };
    }
    if (typeof options.profile !== "string" || !options.profile.trim()) throw new Error("supply --profile DIR or --preview");
    const db = openDb(resolve(options.profile));
    try {
      return { report: suiteReport(db, cases, options), ok: true };
    } finally {
      db.close();
    }
  }
  const profileDir = resolve(options.profile && options.profile !== true ? options.profile : defaultProfileDir());
  const secrets = profileSecrets(profileDir);
  if (subcommand === "list") {
    const limit = Math.max(1, Math.min(200, Number(options.limit ?? 20) || 20));
    const db = openDb(profileDir);
    try {
      const rows = db
        .prepare("SELECT * FROM creation_jobs ORDER BY created_at DESC, id DESC LIMIT ?1")
        .all(limit);
      const jobs = rows.map((row) => jobSummary(row, secrets));
      return { report: redactValue({ ok: true, profile: profileDir, jobs }, secrets), ok: true };
    } finally {
      db.close();
    }
  }
  if (subcommand === "benchmark") {
    const db = openDb(profileDir);
    try {
      return { report: benchmarkReport(db, positionals[1], options), ok: true };
    } finally {
      db.close();
    }
  }
  if (subcommand === "show") {
    const db = openDb(profileDir);
    try {
      const row = resolveJob(db, positionals[1]);
      const events = readEvents(db, row.id);
      const result = parseJson(row.result_json, {}) ?? {};
      const steps = readSteps(db, result.sessionId ?? null);
      const report = summarize(db, row, events, steps, secrets, Boolean(options.trace));
      const hint = "node scripts/debug.mjs diagnostics " + row.id + " --profile " + JSON.stringify(profileDir);
      return { report: redactValue({ ok: true, profile: profileDir, ...report, diagnosticsHint: hint }, secrets), ok: true };
    } finally {
      db.close();
    }
  }
  if (subcommand === "replay") {
    const db = openDb(profileDir);
    let summary;
    try {
      const row = resolveJob(db, positionals[1]);
      summary = jobSummary(row, secrets);
    } finally {
      db.close();
    }
    if (!summary.candidateId) throw new Error("creation job has no candidate to replay: " + summary.id);
    if (!existsSync(profileDir)) throw new Error("profile directory not found: " + profileDir);
    const temp = tempDir("goofs-debug-replay-");
    copyProfile(profileDir, temp);
    rewriteCandidatePaths(temp, profileDir);
    const keep = Boolean(options.keep);
    let session = null;
    try {
      session = await openDesktop({ profile: temp, keep, prefix: "goofs-debug-replay-" });
      const result = await session.desktop.rpc("goofs.validateCandidate", { candidateId: summary.candidateId });
      return {
        report: redactValue({ ok: Boolean(result.ok), profile: profileDir, jobId: summary.id, candidateId: summary.candidateId, result }, secrets),
        ok: Boolean(result.ok),
      };
    } finally {
      if (session) await session.close();
      if (!keep) rmSync(temp, { recursive: true, force: true });
    }
  }
  throw new Error("unknown creation subcommand: " + subcommand);
}
