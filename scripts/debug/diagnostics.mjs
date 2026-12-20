import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { resolveCreationJobId } from "./creation.mjs";
import { defaultProfileDir } from "./desktop.mjs";
import { redactText } from "./redact.mjs";

const CORRELATION_FIELDS = ["jobId", "sessionId", "candidateId", "requestId", "logRef"];
const SAFE_STRING_FIELDS = [
  "component", "stage", "previousStage", "status", "mode", "kind", "tag", "code", "errorTag",
  "operation", "outcome", "method", "route", "provider", "vendor", "model", "field", "tool",
  "finishReason", "reasoningEffort", "category", "errorCategory", "effort", "outputShape",
  "sidecarRequestId", "stopped", "reasonCode", "outputTag", "testHost", "previewStatus",
];
const SAFE_NUMBER_FIELDS = [
  "visiblePixels", "opaquePixels", "totalPixels",
  "diagnosticCount", "extensionIssues", "scenarioCount", "failedScenarios",
  "durationMs", "elapsedMs", "count", "bytes", "statusCode", "status", "attempt", "modelAttempt", "continuation", "round", "index",
  "inputTokens", "outputTokens", "totalTokens", "actual", "min", "max", "limit", "maxTokens",
  "maxOutputTokens", "toolCount", "messageCount", "exitCode", "signal", "timeoutMs", "batchSize",
  "inputMessages", "inputChars", "inputTools", "toolResults", "toolResultChars", "toolSchemaChars",
  "estimatedInputTokens", "responseChars", "responseToolCalls", "responseBytes", "toolCallCount",
  "promptChars", "systemChars", "delayMs", "errorCount", "retry", "textChars", "maxCallsPerRun",
  "reservedUnits", "settledUnits", "upstreamStatus", "requestedMaxTokens", "configuredMaxOutputTokens", "upstreamTimeoutMs", "maxRequestBytes", "characters",
];
const SAFE_BOOLEAN_FIELDS = [
  "viewerOverlay", "debugUi",
  "validationOk", "typecheckOk", "lintOk", "logicBundled", "surfaceOk",
  "ok", "retryable", "refresh", "fatal", "fallback", "success", "executing", "native", "replayed", "charged", "estimated", "vendorReported",
];
const ID = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;
const LABEL = /^[a-z0-9_.:\/\[\]-]{1,256}$/i;
const MAX_LINE_CHARS = 64 * 1024;
const DAY_MS = 86_400_000;

function boundString(value) {
  return redactText(value).slice(0, 256);
}

function optionDirectory(value, name) {
  if (value === true) throw new Error("--" + name + " DIR is required");
  if (typeof value !== "string" || !value) throw new Error("--" + name + " DIR is required");
  return resolve(value);
}

function defaultServerDiagnosticsDir() {
  const override = process.env.GOOFS_SERVER_DIAGNOSTICS_DIR;
  if (typeof override === "string" && override.trim()) return resolve(override);
  const state = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(state, "goofs-factory-server", "diagnostics");
}

function diagnosticsSource(kind, dir) {
  return { kind, dir: resolve(dir), files: [], invalidLines: 0, records: [] };
}

function isReadableDirectory(dir) {
  try {
    const stat = lstatSync(dir);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function readTextFileNoFollow(path) {
  let fd;
  try {
    const linkStat = lstatSync(path);
    if (!linkStat.isFile() || linkStat.isSymbolicLink()) return null;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) return null;
    return readFileSync(fd, "utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

function sanitizeRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (typeof value.tsMs !== "number" || !Number.isFinite(value.tsMs)) return null;
  if (typeof value.event !== "string" || !LABEL.test(value.event)) return null;
  const out = { tsMs: value.tsMs, event: boundString(value.event) };
  for (const field of CORRELATION_FIELDS) {
    if (typeof value[field] === "string" && ID.test(value[field])) {
      out[field] = boundString(value[field]);
    }
  }
  for (const field of SAFE_STRING_FIELDS) {
    if (typeof value[field] === "string" && LABEL.test(value[field])) {
      out[field] = boundString(value[field]);
    }
  }
  for (const field of SAFE_NUMBER_FIELDS) {
    if (typeof value[field] === "number" && Number.isFinite(value[field])) {
      out[field] = value[field];
    }
  }
  for (const field of SAFE_BOOLEAN_FIELDS) {
    if (typeof value[field] === "boolean") out[field] = value[field];
  }
  for (const field of ["toolNames", "responseToolNames", "stderrClasses", "argumentLengths"]) {
    if (Array.isArray(value[field])) {
      out[field] = value[field].slice(0, 64).filter(item =>
        Number.isSafeInteger(item) || (typeof item === "string" && LABEL.test(item)));
    }
  }
  return out;
}

function collectSource(kind, dir, days) {
  const source = diagnosticsSource(kind, dir);
  if (!isReadableDirectory(source.dir)) return source;
  for (const day of days) {
    const name = "events-" + day + ".jsonl";
    const text = readTextFileNoFollow(join(source.dir, name));
    if (text === null) continue;
    source.files.push(name);
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (rawLine.length > MAX_LINE_CHARS) {
        source.invalidLines += 1;
        continue;
      }
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        source.invalidLines += 1;
        continue;
      }
      const record = sanitizeRecord(parsed);
      if (!record) {
        source.invalidLines += 1;
        continue;
      }
      source.records.push(record);
    }
  }
  return source;
}

function correlate(records, jobId) {
  const known = {};
  for (const field of CORRELATION_FIELDS) known[field] = new Set();
  known.jobId.add(jobId);
  const selected = new Set();
  // A shared lower-level reference must never pull in a different session or request.
  for (const [level, field] of CORRELATION_FIELDS.entries()) {
    for (const [index, record] of records.entries()) {
      if (!known[field].has(record[field])) continue;
      if (CORRELATION_FIELDS.find(key => record[key] !== undefined) !== field) continue;
      selected.add(index);
      for (const child of CORRELATION_FIELDS.slice(level + 1)) {
        if (record[child] !== undefined) known[child].add(record[child]);
      }
    }
  }
  return { selected, known };
}

export function runDiagnostics(positionals, options = {}) {
  const reference = positionals[0] ?? "latest";
  if (typeof reference !== "string" || !reference.trim()) throw new Error("JOB_ID or latest is required");
  const profileDir = options.profile !== undefined ? optionDirectory(options.profile, "profile") : resolve(defaultProfileDir());
  const serverDir = options["server-dir"] !== undefined
    ? optionDirectory(options["server-dir"], "server-dir")
    : defaultServerDiagnosticsDir();
  const jobId = reference === "latest" ? resolveCreationJobId(profileDir, "latest") : reference;
  if (!ID.test(jobId)) throw new Error("expected a creation job UUID or latest");
  const desktopDir = join(profileDir, "diagnostics");
  const today = Math.floor(Date.now() / DAY_MS);
  const days = [today, today - 1, today - 2];
  const sources = [collectSource("desktop", desktopDir, days)];
  if (resolve(serverDir) !== resolve(desktopDir)) sources.push(collectSource("server", serverDir, days));
  const records = sources.flatMap((source) => source.records);
  const { selected, known } = correlate(records, jobId);
  const events = [...selected]
    .map((index) => ({ record: records[index], index }))
    .sort((left, right) => left.record.tsMs - right.record.tsMs || left.index - right.index)
    .map((entry) => entry.record);
  const report = {
    ok: true,
    jobId,
    profile: profileDir,
    desktopDir,
    serverDir,
    days,
    sources: sources.map((source) => ({
      kind: source.kind,
      dir: source.dir,
      files: source.files,
      events: source.records.length,
      invalidLines: source.invalidLines,
    })),
    correlation: {
      jobIds: [...known.jobId].sort(),
      sessionIds: [...known.sessionId].sort(),
      candidateIds: [...known.candidateId].sort(),
      requestIds: [...known.requestId].sort(),
      logRefs: [...known.logRef].sort(),
    },
    invalidLines: sources.reduce((total, source) => total + source.invalidLines, 0),
    events,
  };
  return { report, ok: true };
}
