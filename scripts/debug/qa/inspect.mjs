// Inspects one recorded creation job from a private snapshot of the profile database.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sha256Hex } from "../../../e2e/lib/util.mjs";
import { deriveScripts, failedConversation } from "./responses.mjs";
import { inspectArtifacts, jobMode } from "./artifacts.mjs";

const EXIT_CODES = { pass: 0, blocked: 2, safety: 3 };
const SAFE_REFERENCE = /^[A-Za-z0-9][A-Za-z0-9.:-]{0,127}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SAFE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const UNSAFE_REFERENCE = /[*?%_/\\\s\0]/;
const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,127}$/;
const SIDECARS = ["-wal", "-shm", "-journal"];
const INTERRUPTED_STAGES = new Set(["interrupted", "cancelled"]);
const MAX_DATABASE_BYTES = 1 << 30;

const REQUIRED_SCHEMA = {
  settings: ["key", "value", "updated_at"],
  creation_jobs: ["id", "draft_id", "goof_id", "stage", "contract_revision", "request_json", "contract_json", "result_json", "error_json", "created_at", "updated_at"],
  creation_events: ["job_id", "seq", "kind", "payload_json", "created_at"],
  agent_steps: ["session_id", "seq", "kind", "payload_json", "created_at"],
  sessions: ["id", "kind", "status", "goof_id", "created_at", "updated_at"],
  session_messages: ["id", "session_id", "role", "content", "created_at"],
  goof_workspace: ["goof_id", "version", "digest", "lineage", "path", "updated_at"],
  goof_contracts: ["goof_id", "version", "revision", "contract_json", "acceptance_digest", "acceptance_source", "created_at", "updated_at"],
};

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const asBool = (value) => (typeof value === "boolean" ? value : null);
const charCount = (value) => (typeof value === "string" ? [...value].length : 0);
const addReason = (reasons, reason) => { if (!reasons.includes(reason)) reasons.push(reason); };
const token = (value, fallback = "other") => (typeof value === "string" && SAFE_TOKEN.test(value.trim()) ? value.trim() : fallback);
const identifier = (value) => (typeof value === "string" && SAFE_ID.test(value.trim()) ? value.trim() : null);
function integer(value) {
  const parsed = Number.isSafeInteger(value) ? value : typeof value === "string" && /^-?\d+$/.test(value.trim()) ? Number(value) : null;
  return Number.isSafeInteger(parsed) ? parsed : null;
}
function digest(value) {
  if (typeof value !== "string") return null;
  const bare = value.trim().replace(/^sha256:/i, "").toLowerCase();
  return /^[a-f0-9]{8,128}$/.test(bare) ? bare : null;
}
function json(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try { return JSON.parse(value); } catch { return null; }
}
// Report evidence keeps only short plain strings; prompts, paths and blobs become null.
function filtered(value, depth = 0) {
  if (depth > 8 || value === undefined) return null;
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return PLAIN.test(value) ? value : null;
  if (Array.isArray(value)) return value.slice(0, 64).map((entry) => filtered(entry, depth + 1));
  if (!isObject(value)) return null;
  const out = {};
  for (const [key, entry] of Object.entries(value).slice(0, 64)) if (SAFE_TOKEN.test(key)) out[key] = filtered(entry, depth + 1);
  return out;
}
const rootOf = (profileDir) => { const root = resolve(profileDir); try { return realpathSync(root); } catch { return root; } };
function stateOf(path, required = false) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (!required && error?.code === "ENOENT") return null;
    throw Object.assign(new Error("database state"), { reason: error?.code === "ENOENT" ? "database_missing" : "database_unreadable" });
  }
  if (stat.isSymbolicLink()) throw Object.assign(new Error("symlink"), { reason: "database_symlink", unsafe: true });
  if (!stat.isFile()) throw Object.assign(new Error("not a file"), { reason: "database_not_file" });
  if (stat.size > MAX_DATABASE_BYTES) throw Object.assign(new Error("too large"), { reason: "database_too_large" });
  return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs };
}
const sameState = (before, after) => before === after || Boolean(before && after
  && before.dev === after.dev && before.ino === after.ino && before.size === after.size
  && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs);
// The source is never opened: a private 0700 copy absorbs WAL recovery and every later write.
function snapshotDatabase(databasePath) {
  let before;
  try {
    before = Object.fromEntries(["", ...SIDECARS].map((suffix) => [suffix, stateOf(databasePath + suffix, suffix === "")]));
  } catch (error) {
    return { reason: error.reason ?? "database_unreadable", unsafe: error.unsafe };
  }
  if (before["-journal"]?.size) return { reason: "database_hot_journal" };
  const dir = mkdtempSync(join(existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir(), "goofs-qa-inspect-"));
  chmodSync(dir, 0o700);
  const copy = join(dir, "goofs.db");
  try {
    copyFileSync(databasePath, copy);
    if (before["-wal"]) copyFileSync(databasePath + "-wal", copy + "-wal");
    if (!["", "-wal", "-journal"].every((suffix) => sameState(before[suffix], stateOf(databasePath + suffix, suffix === "")))) {
      throw Object.assign(new Error("changed"), { reason: "database_changed" });
    }
    const db = new DatabaseSync(copy);
    try {
      db.exec("PRAGMA trusted_schema = OFF");
      db.exec("PRAGMA query_only = ON");
      db.prepare("SELECT count(*) FROM sqlite_master").get();
    } catch (error) { db.close(); throw error; }
    return { db, dispose: () => { try { db.close(); } finally { rmSync(dir, { recursive: true, force: true }); } } };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    return { reason: error.reason ?? "database_unreadable", unsafe: error.unsafe };
  }
}
function checkSchema(db) {
  const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row.name)));
  const missingTables = [];
  const missingColumns = {};
  for (const [table, required] of Object.entries(REQUIRED_SCHEMA)) {
    if (!names.has(table)) { missingTables.push(table); continue; }
    let columns;
    try { columns = new Set(db.prepare("PRAGMA table_info(" + table + ")").all().map((row) => String(row.name))); }
    catch { missingTables.push(table); continue; }
    const missing = required.filter((column) => !columns.has(column));
    if (missing.length) missingColumns[table] = missing;
  }
  return { ok: missingTables.length === 0 && Object.keys(missingColumns).length === 0, missingTables, missingColumns };
}
function contractSummary(contract) {
  if (!isObject(contract)) return { present: false };
  const items = Array.isArray(contract.items) ? contract.items.filter(isObject) : [];
  const active = items.filter((item) => item.status !== "removed");
  return {
    present: true, goofId: identifier(contract.goofId), revision: integer(contract.revision),
    approved: contract.approvedAt !== null && contract.approvedAt !== undefined, active: active.length,
    scenarios: active.filter((item) => typeof item.scenarioId === "string" && item.scenarioId).length,
    acceptance: digest(contract.acceptanceDigest), sourceChars: charCount(contract.acceptanceSource),
  };
}
const validDescription = value => typeof value === "string" && !!value.trim() && [...value].length <= 4000;
function eventSummary(events) {
  const summary = { kinds: {}, contiguous: true, invalidPayloads: 0 };
  let expected = 1;
  for (const event of events) {
    const kind = token(event.kind);
    summary.kinds[kind] = (summary.kinds[kind] ?? 0) + 1;
    const seq = integer(event.seq);
    if (seq !== expected) summary.contiguous = false;
    expected = (seq ?? expected) + 1;
    if (!isObject(json(event.payload_json))) summary.invalidPayloads += 1;
  }
  return summary;
}
function verifierSummary(events) {
  const rounds = [];
  let invalid = 0;
  for (const event of events) {
    if (event.kind !== "verification") continue;
    const payload = json(event.payload_json);
    if (isObject(payload) && Array.isArray(payload.failures) && payload.round === rounds.length + 1 &&
        payload.failureCount === payload.failures.length && sha256Hex(payload.failures.join("\n")) === payload.signature) {
      rounds.push({ ok: asBool(payload.ok), checksOk: asBool(payload.checksOk), testsOk: asBool(payload.testsOk),
        digestMatches: asBool(payload.digestMatches), failures: payload.failureCount });
    }
    else invalid += 1;
  }
  return { rounds, invalid, last: rounds.at(-1) ?? null };
}
function candidateFacts(candidate) {
  const report = isObject(candidate.report) ? candidate.report : {};
  const tests = Array.isArray(report.tests) ? report.tests.filter(isObject) : [];
  const scenarios = Array.isArray(report.scenarios) ? report.scenarios.filter(isObject) : [];
  return {
    ids: new Set([...tests, ...scenarios].map((entry) => (typeof entry.id === "string" ? entry.id : null)).filter(Boolean)),
    testDiff: isObject(report.testDiff) ? report.testDiff : null,
  };
}
function matchesDelivery(goofId, result, candidate, receipts) {
  const receipt = receipts.length === 1 && json(receipts[0].payload_json);
  const tree = digest(result?.treeSha256);
  return !!tree && !!result.version && !!receipt && candidate?.status === "accepted" &&
    candidate.goofId === goofId && candidate.id === result.candidateId && digest(candidate.report?.treeSha256) === tree &&
    result.goofId === goofId && receipt.goofId === goofId && receipt.candidateId === candidate.id &&
    receipt.version === result.version && digest(receipt.treeSha256) === tree;
}

// A delivered revision has already replaced its workspace. Its prior delivery owns the state schema.
function deliveredBase(db, job, request, candidate, listed) {
  const tree = digest(candidate.baseTreeSha256);
  const contract = request.baseContract;
  if (!tree || tree !== digest(request.baseTree) || !candidate.baseVersion || !contract?.acceptanceDigest) return null;
  const row = db.prepare(`SELECT id, result_json, contract_json, updated_at FROM creation_jobs
    WHERE goof_id = ? AND stage = 'done' AND updated_at <= ? AND id <> ? AND contract_revision = ?
    ORDER BY updated_at DESC LIMIT 1`).get(job.goof_id, job.created_at, job.id, contract.revision);
  const delivered = json(row?.result_json);
  const original = digest(delivered?.treeSha256);
  const id = identifier(delivered?.candidateId);
  if (!original || !id || !listed.includes(id) || id === candidate.id || delivered.version !== candidate.baseVersion ||
      json(row.contract_json)?.acceptanceDigest !== contract.acceptanceDigest) return null;
  const base = json(db.prepare("SELECT value FROM settings WHERE key = ?").get("goof.candidate." + id)?.value);
  const receipts = db.prepare("SELECT payload_json FROM creation_events WHERE job_id = ? AND kind = 'delivered' LIMIT 2").all(row.id);
  if (!matchesDelivery(job.goof_id, delivered, base, receipts) ||
      !isObject(base.report.stateContract) || !isObject(base.report.initialState)) return null;
  const accepted = { contract: base.report.stateContract, initialState: base.report.initialState,
    treeSha256: tree, acceptedAt: row.updated_at };
  return { id, original, root: base.root, source: base.source, accepted: { value: JSON.stringify(accepted), updated_at: row.updated_at } };
}

export function inspectJob(profileDir, jobId) {
  const reasons = [];
  const evidence = {};
  const inputs = {};
  let unsafe = false;
  let reportJobId = null;
  const block = (bad, reason) => { if (bad) addReason(reasons, reason); };
  const finish = () => {
    const status = unsafe ? "safety" : reasons.length ? "blocked" : "pass";
    return {
      report: {
        schemaVersion: 1, mode: "inspection", jobId: reportJobId, status,
        reasons: [...new Set(reasons)], evidence: filtered(evidence),
        fidelity: { diagnosis: reportJobId ? "available" : "unavailable", candidateValidation: "not_run", reconstruction: status === "pass" ? "inputs_collected" : "blocked", recordedReplay: "not_run" },
      },
      exitCode: EXIT_CODES[status], inputs,
    };
  };
  const reference = typeof jobId === "string" ? jobId.trim() : "";
  if (!reference) { block(true, "job_reference_invalid"); evidence.reference = { kind: "invalid" }; return finish(); }
  if (/^latest$/i.test(reference) || UNSAFE_REFERENCE.test(reference) || !SAFE_REFERENCE.test(reference)) {
    unsafe = true; block(true, "job_reference_unsafe"); evidence.reference = { kind: "unsafe" }; return finish();
  }
  if (typeof profileDir !== "string" || !profileDir.trim()) { block(true, "profile_invalid"); return finish(); }
  const root = rootOf(profileDir);
  const opened = snapshotDatabase(join(root, "goofs.db"));
  if (!opened.db) {
    if (opened.unsafe) unsafe = true;
    block(true, opened.reason ?? "database_unreadable");
    return finish();
  }
  const db = opened.db;
  try {
    const schema = checkSchema(db);
    evidence.schema = { ok: schema.ok, missingTables: schema.missingTables, missingColumns: schema.missingColumns };
    if (!schema.ok) { block(true, "schema_changed"); return finish(); }
    const jobIds = db.prepare("SELECT id FROM creation_jobs ORDER BY created_at, id").all().map((row) => String(row.id));
    const exact = jobIds.filter((id) => id === reference);
    const matches = exact.length ? exact : jobIds.filter((id) => id.startsWith(reference));
    evidence.reference = { kind: exact.length ? "exact" : "prefix", matchCount: matches.length };
    if (!matches.length) { block(true, "job_missing"); return finish(); }
    if (matches.length > 1) { block(true, "job_ambiguous"); return finish(); }
    if (!identifier(matches[0])) { block(true, "job_id_invalid"); return finish(); }
    const resolvedJobId = matches[0];
    reportJobId = identifier(resolvedJobId);
    const job = db.prepare("SELECT * FROM creation_jobs WHERE id = ?").get(resolvedJobId);
    if (!isObject(job)) { block(true, "job_missing"); return finish(); }
    const request = json(job.request_json);
    const contract = json(job.contract_json);
    const result = json(job.result_json);
    const jobError = json(job.error_json);
    Object.assign(inputs, { job, request, contract, result, error: jobError });
    const requestObject = isObject(request) ? request : {};
    const resultObject = isObject(result) ? result : {};
    const stage = typeof job.stage === "string" ? job.stage : null;
    for (const [bad, reason] of [
      [typeof job.request_json === "string" && job.request_json.trim() && !isObject(request), "request_invalid"],
      [typeof job.result_json === "string" && job.result_json.trim() && !isObject(result), "result_invalid"],
      [typeof job.error_json === "string" && job.error_json.trim() && !isObject(jobError), "error_invalid"],
      [!token(stage, null), "job_stage_invalid"],
      [INTERRUPTED_STAGES.has(stage), "job_interrupted"],
    ]) block(bad, reason);

    const goofId = identifier(job.goof_id) ?? identifier(resultObject.goofId) ?? (isObject(contract) ? identifier(contract.goofId) : null);
    const candidateId = identifier(resultObject.candidateId);
    const sessionId = identifier(resultObject.sessionId);
    const mode = jobMode(requestObject);
    block(resultObject.candidateId && !candidateId, "candidate_id_invalid");
    block(resultObject.sessionId && !sessionId, "session_id_invalid");

    evidence.job = { mode, stage: token(stage), goofId, candidateId, sessionId, errorTag: token(jobError?.tag, null) };
    const events = db.prepare("SELECT job_id, seq, kind, payload_json, created_at FROM creation_events WHERE job_id = ? ORDER BY seq").all(resolvedJobId);
    inputs.events = events;
    const eventsMeta = eventSummary(events);
    if ((!contract || jobError?.tag === "acceptance_invalid" || requestObject.conversation && !contract.approvedAt) && !goofId && !candidateId && !sessionId && mode === "create" && jobError &&
        (stage === "brainstorming" || stage === "failed" || stage === "awaiting_contract")) {
      evidence.events = eventsMeta;
      evidence.conversation = { messages: resultObject.review?.length ?? 0, retrySaved: !!resultObject.retryAnswer,
        field: ["outcome", "contribution"].includes(jobError.path) ? jobError.path : null, approved: !!contract?.approvedAt };
      block(!eventsMeta.contiguous, "event_sequence_changed");
      block(eventsMeta.invalidPayloads > 0, "event_payload_invalid");
      block(!validDescription(requestObject.description), "job_description_missing");
      if (!reasons.length) {
        const replay = failedConversation(inputs);
        if (replay.reason) block(true, replay.reason);
        else {
          inputs.derived = replay;
          evidence.substitutions = replay.substitutions;
        }
      }
      return finish();
    }
    const items = isObject(contract) && Array.isArray(contract.items) ? contract.items : [];
    const meta = contractSummary(contract);
    if (!meta.present) block(true, "contract_missing");
    else for (const [bad, reason] of [
      [!meta.approved, "contract_not_approved"],
      [!meta.acceptance || meta.sourceChars === 0, "acceptance_not_frozen"],
      [meta.active === 0, "contract_empty"],
      [meta.revision !== integer(job.contract_revision), "contract_revision_mismatch"],
      [meta.goofId && goofId && meta.goofId !== goofId, "contract_goof_mismatch"],
      [meta.acceptance && meta.scenarios !== meta.active, "contract_scenario_missing"],
    ]) block(bad, reason);
    const itemIds = items.map((item) => (isObject(item) && typeof item.id === "string" ? item.id : null)).filter(Boolean);
    block(new Set(itemIds).size !== itemIds.length, "contract_item_duplicate");

    const baseMeta = contractSummary(isObject(requestObject.baseContract) ? requestObject.baseContract : null);
    block(mode === "revise" && !baseMeta.present, "base_contract_missing");
    const workspace = goofId ? db.prepare("SELECT goof_id, version, digest, lineage, path, updated_at FROM goof_workspace WHERE goof_id = ?").get(goofId) : null;
    inputs.workspace = workspace ?? null;
    block(mode === "revise" && !workspace, "base_workspace_missing");

    const goofContractRows = goofId ? db.prepare("SELECT * FROM goof_contracts WHERE goof_id = ? ORDER BY version, revision").all(goofId) : [];
    inputs.goofContracts = goofContractRows;
    const rowDigests = goofContractRows.map((row) => digest(row.acceptance_digest)).filter(Boolean);
    block(meta.acceptance && !rowDigests.includes(meta.acceptance) && ["done", "answered"].includes(stage), "contract_record_missing");
    // Older aligned jobs rewrote their comparison baseline in place. Its original inputs cannot be inferred.
    block(baseMeta.acceptance && !rowDigests.includes(baseMeta.acceptance),
      events.some(row => row.kind === "acceptance_controls_aligned") ? "legacy_control_baseline_unavailable" : "base_contract_record_missing");

    // goof.contract is the accepted state record, not the behavior contract; keep it for reconstruction only.
    const acceptedRow = goofId ? db.prepare("SELECT key, value, updated_at FROM settings WHERE key = ?").get("goof.contract." + goofId) : null;
    inputs.acceptedContract = acceptedRow ?? null;

    const candidateRow = candidateId ? db.prepare("SELECT key, value, updated_at FROM settings WHERE key = ?").get("goof.candidate." + candidateId) : null;
    const candidate = candidateRow ? json(candidateRow.value) : null;
    inputs.candidate = candidate;
    if (!candidateId) block(true, "candidate_unresolved");
    else if (!isObject(candidate)) block(true, "candidate_missing");
    else {
      const facts = candidateFacts(candidate);
      for (const [bad, reason] of [
        [identifier(candidate.goofId) && goofId && identifier(candidate.goofId) !== goofId, "candidate_goof_mismatch"],
        [candidate.status === "staging", "candidate_incomplete"],
        [mode === "revise" && workspace && !candidate.baseTreeSha256, "base_digest_missing"],
      ]) block(bad, reason);
      const activeIds = items.filter((item) => isObject(item) && item.status !== "removed" && typeof item.id === "string").map((item) => item.id);
      block(activeIds.length && activeIds.some((id) => !facts.ids.has(id)), "frozen_test_missing");
      block(facts.testDiff && meta.acceptance && digest(facts.testDiff.approvedDigest) !== meta.acceptance, "frozen_test_changed");
      if (goofId) {
        const indexRow = db.prepare("SELECT value FROM settings WHERE key = ?").get("goof.candidates." + goofId);
        const index = indexRow ? json(indexRow.value) : null;
        const listed = Array.isArray(index) ? index.filter((id) => typeof id === "string") : [];
        if (!indexRow) block(true, "candidate_index_missing");
        else block(!listed.includes(candidateId), "candidate_index_mismatch");
        if (mode === "revise" && stage === "done") {
          const base = deliveredBase(db, job, request, candidate, listed);
          block(!base, "base_candidate_missing");
          if (base) {
            inputs.baseCandidate = base;
            inputs.acceptedContract = base.accepted;
            inputs.workspace = { ...workspace, version: candidate.baseVersion, digest: candidate.baseTreeSha256 };
          }
        } else {
          block(candidate.baseVersion && workspace?.version && candidate.baseVersion !== workspace.version, "base_changed");
          block(candidate.baseTreeSha256 && workspace?.digest && digest(candidate.baseTreeSha256) !== digest(workspace.digest), "base_changed");
        }
      }
    }

    const session = sessionId ? db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId) : null;
    if (!sessionId) block(true, "session_unresolved");
    else if (!isObject(session)) block(true, "session_missing");
    else {
      inputs.sessionMessages = db.prepare("SELECT * FROM session_messages WHERE session_id = ? ORDER BY created_at, rowid").all(sessionId);
      const steps = db.prepare("SELECT session_id, seq, kind, payload_json, created_at FROM agent_steps WHERE session_id = ? ORDER BY seq").all(sessionId);
      inputs.agentSteps = steps;
      block(session.goof_id && goofId && session.goof_id !== goofId, "session_goof_mismatch");
      block(steps.length === 0, "tool_steps_missing");
      block(!steps.every((step, index) => integer(step.seq) === index + 1), "tool_step_sequence_changed");
    }

    evidence.contract = meta;
    evidence.session = { present: !!session, steps: inputs.agentSteps?.length ?? 0,
      toolReceipts: inputs.sessionMessages?.filter(row => row.role === "tool").length ?? 0 };
    block(!["done", "failed"].includes(stage), "job_not_terminal");
    const hasEvent = (kind) => (eventsMeta.kinds[kind] ?? 0) > 0;
    block(!eventsMeta.contiguous, "event_sequence_changed");
    block(eventsMeta.invalidPayloads > 0, "event_payload_invalid");
    block(meta.present && !hasEvent("contract_ready"), "contract_ready_missing");
    block(meta.approved && !hasEvent("contract_approved"), "contract_approved_missing");
    block(meta.acceptance && !hasEvent("acceptance_frozen"), "acceptance_frozen_missing");
    if (stage === "done") {
      const receipts = events.filter(row => row.kind === "delivered");
      block(!receipts.length, "delivery_event_missing");
      block(!matchesDelivery(goofId, result, candidate, receipts), "delivery_receipt_mismatch");
    } else block(hasEvent("delivered"), "delivery_unexpected");

    const verifier = verifierSummary(events);
    evidence.verifier = verifier;
    block(verifier.invalid > 0, "verifier_event_invalid");
    block(!verifier.rounds.length && (isObject(candidate) || ["building", "verifying", "done"].includes(stage)), "verifier_rounds_missing");
    block(stage === "done" && !verifier.rounds.some((round) => round.ok === true), "verifier_pass_missing");
    block(stage === "failed" && verifier.last?.ok === true, "verifier_state_mismatch");
    const firstPass = verifier.rounds.findIndex((round) => round.ok === true);
    block(firstPass >= 0 && firstPass < verifier.rounds.length - 1, "verifier_rounds_changed");

    const artifacts = inspectArtifacts({ profileDir: root, ...inputs });
    if (artifacts.unsafe) { unsafe = true; block(true, "artifacts_unsafe"); }
    for (const reason of artifacts.reasons) addReason(reasons, reason);
    Object.assign(evidence, artifacts.evidence);
    evidence.base = { ...evidence.base, contract: baseMeta };
    inputs.artifacts = artifacts.inputs;
    if (!reasons.length) {
      const derived = deriveScripts(inputs);
      if (derived.reason) block(true, derived.reason);
      else {
        if (inputs.baseCandidate) derived.substitutions.push("creation.base_from_accepted_candidate");
        if (evidence.base.renamed) derived.substitutions.push("creation.renamed_manifest_from_backup");
        inputs.derived = derived;
        evidence.substitutions = derived.substitutions;
      }
    }
    return finish();
  } catch {
    block(true, "database_unreadable");
    return finish();
  } finally {
    try { opened.dispose?.(); } catch { /* a closed snapshot handle needs no further action */ }
  }
}
