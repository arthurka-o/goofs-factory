// Reconstructs one inspected creation job in a fresh profile from verified saved inputs.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { waitFor } from "../../../e2e/lib/util.mjs";
import { jobMode, normalizeRelative } from "./artifacts.mjs";

const GOOF_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;
const HEX = /^[0-9a-f]{64}$/;
const TERMINAL = new Set(["done", "answered", "failed", "blocked", "cancelled", "interrupted"]);
const APPROVE = { create: "Approve & build", revise: "Approve change" };
const CHECKS = {
  review: "repro.review", approval: "repro.approval", writes: "repro.writes",
  base: "repro.base", contract: "repro.contract", digest: "repro.digest", verifier: "repro.verifier",
  candidate: "repro.candidate", outcome: "repro.outcome", delivery: "repro.delivery", running: "repro.running",
};

const object = (value) => (value !== null && typeof value === "object" && !Array.isArray(value) ? value : null);
const stage = (value) => (typeof value === "string" && /^[a-z][a-z0-9_.:-]{0,63}$/.test(value) ? value : "other");
const tag = (value) => (typeof value === "string" ? stage(value) : "none");
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function digest(value) {
  if (typeof value !== "string") return null;
  const bare = value.trim().replace(/^sha256:/i, "").toLowerCase();
  return HEX.test(bare) ? bare : null;
}

function parse(value) {
  const direct = object(value);
  if (direct) return direct;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    return object(JSON.parse(value));
  } catch {
    return null;
  }
}

function activeItems(contract) {
  const items = Array.isArray(contract?.items) ? contract.items : [];
  return items
    .filter((item) => object(item) && item.status !== "removed")
    .map((item) => ({ id: typeof item.id === "string" ? item.id : "", outward: item.outward === true, text: typeof item.text === "string" ? item.text : "" }))
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

function verification(events, root) {
  return (Array.isArray(events) ? events : []).filter((event) => event?.kind === "verification").map((event) => {
    const payload = parse(event.payload_json ?? event.payload);
    if (!payload) return null;
    const failures = payload.failures?.map(message => message.replaceAll(root, "<candidate>"));
    return [payload.round, payload.ok, payload.checksOk, payload.testsOk, payload.digestMatches,
      payload.failureCount, failures, payload.missingCount, payload.missing];
  });
}

function writes(messages) {
  return messages.filter(row => row.role === "tool").map(row => JSON.parse(row.content))
    .filter(row => row.tool === "workspace.write")
    .map(({ ok, resource, value }) => [ok, resource, value.path, value.bytes, value.digest]);
}

function installedMap(listed) {
  if (!Array.isArray(listed?.goofs)) throw Object.assign(new Error("list"), { reason: "goofs_list_invalid", exitCode: 2 });
  return Object.fromEntries(listed.goofs.filter((row) => object(row) && typeof row.id === "string")
    .map((row) => [row.id, digest(row.treeSha256) ?? ""])
    .sort(([left], [right]) => (left < right ? -1 : 1)));
}

function candidateTree(profile, candidateId) {
  if (typeof candidateId !== "string" || !ID.test(candidateId)) return null;
  const db = new DatabaseSync(join(profile, "goofs.db"), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    return digest(parse(db.prepare("SELECT value FROM settings WHERE key = ?").get("goof.candidate." + candidateId)?.value)?.report?.treeSha256);
  } catch {
    return null;
  } finally {
    db.close();
  }
}

const seedError = (reason) => Object.assign(new Error("seed"), { reason, exitCode: 2 });

function seedRevision(profile, inputs, goofId) {
  const base = object(inputs.artifacts?.base);
  const files = base?.files instanceof Map ? base.files : null;
  const pinned = digest(base?.treeSha256);
  const workspace = object(inputs.workspace);
  const baseContract = object(object(inputs.request)?.baseContract);
  const acceptedRow = object(inputs.acceptedContract);
  const accepted = parse(acceptedRow?.value);
  const rows = Array.isArray(inputs.goofContracts) ? inputs.goofContracts.filter(object) : [];
  const baseAcceptance = digest(baseContract?.acceptanceDigest);
  const row = baseAcceptance === null ? null : rows.find((entry) => entry.version === workspace?.version
    && Number(entry.revision) === baseContract?.revision
    && digest(entry.acceptance_digest) === baseAcceptance);
  if (!GOOF_ID.test(goofId ?? "") || !files?.size || !pinned || !row || typeof row.acceptance_source !== "string"
    || !acceptedRow || typeof acceptedRow.value !== "string" || !accepted || digest(accepted.treeSha256) !== pinned) {
    throw seedError("revision_seed_unsupported");
  }

  const root = join(profile, "workspace", "goofs", goofId);
  const entries = [...files].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  for (const [relative, bytes] of entries) {
    const safe = normalizeRelative(relative);
    if (!safe || !(bytes instanceof Uint8Array)) throw seedError("revision_seed_unsupported");
    mkdirSync(dirname(join(root, safe)), { recursive: true });
    writeFileSync(join(root, safe), bytes, { flag: "wx", mode: 0o600 });
  }
  const now = Date.now();
  const db = new DatabaseSync(join(profile, "goofs.db"));
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    db.prepare(`INSERT INTO goof_workspace (goof_id, version, digest, lineage, path, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(goof_id) DO UPDATE SET version = excluded.version, digest = excluded.digest, lineage = excluded.lineage,
        path = excluded.path, updated_at = excluded.updated_at`)
      .run(goofId, String(workspace.version), pinned, workspace.lineage ?? null, root, now);
    db.prepare(`INSERT INTO goof_contracts (goof_id, version, revision, contract_json, acceptance_digest, acceptance_source, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(goof_id, version, revision) DO UPDATE SET contract_json = excluded.contract_json,
        acceptance_digest = excluded.acceptance_digest, acceptance_source = excluded.acceptance_source, updated_at = excluded.updated_at`)
      .run(goofId, String(row.version), Number(row.revision), String(row.contract_json), row.acceptance_digest ?? null,
        row.acceptance_source ?? null, Number(row.created_at ?? now), Number(row.updated_at ?? now));
    db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
      .run("goof.contract." + goofId, String(acceptedRow.value), Number(acceptedRow.updated_at ?? now));
  } finally {
    db.close();
  }
}

const blocked = (jobId, substitutions, reason) => ({
  exitCode: 2,
  report: { schemaVersion: 1, mode: "reconstructed", jobId, status: "blocked", firstIssue: stage(reason), checks: [], substitutions },
});

async function replayAnswers(rpc, id, review, check, retry) {
  const answers = retry === undefined ? review : [...review, { role: "user", text: retry }];
  for (let i = 2; i < answers.length; i += 2) {
    const job = await waitFor(async () => {
      const current = await rpc("creation.get", {jobId: id});
      return current.stage !== "interpreting" && current;
    }, {label: "brainstorm", timeout: 15000});
    if (job.stage !== "brainstorming" || job.error || !same(job.result?.review, answers.slice(0, i))) {
      check(CHECKS.review, false, "match", "turn " + i / 2);
    }
    await rpc("creation.feedback", { jobId: id, message: answers[i].text });
  }
}

async function replayFailure({ job, request, result, error, derived, contract }, executeCase) {
  const review = result?.review ?? [];
  return executeCase({
    id: "reconstructed.conversation", mode: "reconstructed", jobId: job.id, substitutions: derived.substitutions,
    inputs: { history: sha256(JSON.stringify([review, result?.retryAnswer, derived.scripts.creation])), stage: job.stage },
    required: [CHECKS.review, CHECKS.outcome, CHECKS.delivery],
    async run({ session, check }) {
      await session("conversation", derived.scripts, async desktop => {
        const rpc = (method, params) => desktop.rpc(method, params);
        const { id: jobId } = await rpc("creation.start", { description: request.description, platforms: request.platforms });
        await replayAnswers(rpc, jobId, review, check, result?.retryAnswer);
        const settled = () => waitFor(async () => {
          const j = await rpc("creation.get", { jobId });
          return !["interpreting", "accepting"].includes(j.stage) && j;
        }, { label: "conversation", timeout: 15000 });
        const current = await settled();
        check(CHECKS.review, same(current.result?.review ?? [], review) && current.result?.retryAnswer === result?.retryAnswer);
        let last = current;
        if (derived.rejectedInput) {
          if (!same(activeItems(current.contract), activeItems(contract)) || current.contract?.revision !== contract.revision) {
            check(CHECKS.outcome, false, "approved plan", "mismatch");
          }
          await rpc("creation.approve", { jobId });
          last = await settled();
          check(CHECKS.outcome, last.stage === "awaiting_contract" && last.result?.requiresAnswer === true &&
            !last.contract?.approvedAt && same(last.result.review.slice(0, -1), review), "trigger clarification", last.stage);
        } else {
          check(CHECKS.outcome, last.stage === job.stage && last.error?.tag === error.tag && last.error?.path === error.path);
        }
        const { events } = await rpc("creation.events", { jobId });
        check(CHECKS.delivery, !last.contract?.approvedAt && !last.result?.candidateId && !last.result?.sessionId &&
          events.filter(e => e.kind === "contract_approved").length === Number(!!derived.rejectedInput) &&
          !events.some(e => ["acceptance_frozen", "build_started", "delivered"].includes(e.kind)));
      });
    },
  });
}

export async function reconstruct(inspection, executeCase) {
  const { inputs, report: { jobId } } = inspection;
  const { job, request, contract, result, error, events, derived } = inputs;
  if (derived.conversationOnly) return replayFailure(inputs, executeCase);
  const { scripts, substitutions } = derived;
  const mode = jobMode(request);
  const description = typeof request.description === "string" ? request.description : "";
  const goofId = [result.goofId, job.goof_id, contract.goofId].find((value) => typeof value === "string" && GOOF_ID.test(value)) ?? null;
  if (!description) return blocked(jobId, substitutions, "job_description_missing");
  if (mode === "revise" && !goofId) return blocked(jobId, substitutions, "revision_seed_unsupported");

  const review = mode === "create" ? result.review ?? [] : [];
  const recordedItems = activeItems(contract);
  const recordedRounds = verification(events, inputs.candidate.root);
  const recordedDelivered = events.filter((event) => event?.kind === "delivered");
  const expectedStage = typeof job.stage === "string" ? job.stage : "other";
  const expectedTag = tag(error?.tag);
  const expectedDigest = digest(contract.acceptanceDigest);
  const expectedCandidate = digest(inputs.candidate?.report?.treeSha256);
  const pinned = digest(inputs.artifacts?.base?.treeSha256);

  return executeCase({
    id: "reconstructed",
    mode: "reconstructed",
    jobId,
    substitutions,
    inputs: {
      scripts: sha256(JSON.stringify(scripts)), review: sha256(JSON.stringify(review)), contract: sha256(JSON.stringify(recordedItems)),
      acceptance: expectedDigest ?? sha256("none"), base: pinned ?? sha256("none"),
      workspace: digest(inputs.workspace?.digest) ?? sha256("none"), candidate: expectedCandidate ?? sha256("none"),
      messages: sha256(JSON.stringify(inputs.sessionMessages ?? [])), steps: sha256(JSON.stringify(inputs.agentSteps ?? [])),
      events: sha256(JSON.stringify(events)),
    },
    required: [
      ...(mode === "revise" ? [CHECKS.base] : []),
      ...(review.length ? [CHECKS.review] : []),
      CHECKS.contract, CHECKS.approval, CHECKS.writes, CHECKS.digest, CHECKS.verifier, CHECKS.candidate, CHECKS.outcome, CHECKS.delivery, CHECKS.running,
    ],
    async run({ session, check }) {
      await session("reconstructed", scripts, async (desktop, restart) => {
        const rpc = (method, params = {}) => desktop.rpc(method, params);
        const snapshot = () => rpc("ui.snapshot", { waitMs: 100 });
        const screen = (name, predicate, timeout = 15000) => waitFor(async () => {
          const value = await snapshot();
          return predicate(value) ? value : null;
        }, { label: name, timeout, interval: 100 });
        const button = (name, text) => screen(name, (value) =>
          (value.elements ?? []).some((entry) => entry.role === "button" && entry.name === text && entry.disabled !== true));

        if (mode === "revise") {
          await desktop.close();
          seedRevision(desktop.profile, inputs, goofId);
          desktop = await restart();
        }

        await rpc("ui.start");
        await screen("start", (value) => typeof value?.screen === "string");
        const listed = await rpc("goofs.list");
        const before = installedMap(listed);
        if (mode === "revise") {
          check(CHECKS.base, pinned !== null && before[goofId] === pinned, "match", before[goofId] === pinned ? "match" : "mismatch");
        }

        let currentId;
        if (mode === "revise") {
          const name = (listed.goofs ?? []).find((entry) => entry.id === goofId)?.name;
          if (typeof name !== "string") throw Object.assign(new Error("seed"), { reason: "revision_seed_unsupported", exitCode: 2 });
          await rpc("ui.click", { target: "role:button:Library" });
          await screen("library", (value) => value.screen === "Library"
            && (value.elements ?? []).some((entry) => entry.role === "button" && entry.name === `Open ${name}`));
          await rpc("ui.click", { target: `role:button:Open ${name}` });
          await screen("studio", (value) => value.screen === "Goof Studio" && value.focus?.goofId === goofId);
          await rpc("ui.click", { target: "key:studio-options" });
          await button("studio options", "Ask for a change");
          await rpc("ui.click", { target: "role:button:Ask for a change" });
          await screen("revision workspace", (value) => value.screen === "Workbench" && value.texts.includes("Back to Studio"));
          await rpc("ui.setInput", { key: "studio.change", value: description });
          await button("send", "Send");
          await rpc("ui.click", { target: "role:button:Send" });
          const submitted = await screen("submitted", (value) => (value.creation ?? []).some((entry) => entry.mode === "revise" && entry.goofId === goofId));
          currentId = submitted.creation.find((entry) => entry.mode === "revise" && entry.goofId === goofId)?.id;
        } else {
          await rpc("ui.setInput", { key: "dashboard.prompt", value: description });
          await button("build", "Send idea");
          await rpc("ui.click", { target: "role:button:Send idea" });
          const submitted = await screen("submitted", (value) => (value.creation ?? []).some((entry) => entry.mode === "create"));
          currentId = submitted.creation.find((entry) => entry.mode === "create")?.id;
        }
        if (typeof currentId !== "string") throw Object.assign(new Error("start"), { reason: "creation_start_failed", exitCode: 2 });

        const waitJob = (predicate, name, timeout = 120000) => waitFor(async () => {
          const value = await rpc("creation.get", { jobId: currentId });
          return predicate(value) ? value : null;
        }, { label: name, timeout, interval: 100 });

        const contractMatch = (value) => {
          const itemsOk = same(activeItems(value?.contract), recordedItems) &&
            value?.contract?.viewerOverlay === contract.viewerOverlay && value.contract.name === contract.name;
          const revisionOk = Number(value?.contract?.revision) === Number(contract.revision);
          return { ok: itemsOk && revisionOk, actual: itemsOk ? (revisionOk ? "match" : "revision") : "items" };
        };

        await replayAnswers(rpc, currentId, review, check);
        const pending = await waitJob((value) => value.stage === "awaiting_contract" || TERMINAL.has(value.stage), "contract");
        if (review.length) check(CHECKS.review, same(pending.result?.review, review));
        const matched = contractMatch(pending);
        check(CHECKS.contract, pending.stage === "awaiting_contract" && !pending.contract?.approvedAt && matched.ok, "match",
          pending.stage !== "awaiting_contract" ? stage(pending.stage) : matched.actual);
        const approve = APPROVE[mode];
        const approvalKey = "creation-approve:" + currentId;
        await screen("review approval", view => view.creation.some(row => row.id === currentId && row.stage === "awaiting_contract") &&
          view.texts.includes("Review the plan") && view.elements.some(e => e.key === approvalKey && e.name === approve && !e.disabled) &&
          !view.elements.some(e => e.key === "creation-feedback:" + currentId));
        await rpc("ui.click", { target: "key:" + approvalKey });

        const finished = await waitJob((value) => TERMINAL.has(value.stage), "terminal");
        const frozen = digest(finished.contract?.acceptanceDigest);
        check(CHECKS.digest, expectedDigest !== null && frozen === expectedDigest, "match", frozen === expectedDigest ? "match" : "mismatch");

        const eventsResult = await rpc("creation.events", { jobId: currentId });
        if (!Array.isArray(eventsResult?.events)) throw Object.assign(new Error("events"), { reason: "creation_events_invalid", exitCode: 2 });
        const eventsNow = eventsResult.events;
        const approvals = eventsNow.filter(event => event.kind === "contract_approved");
        const approved = approvals.length === 1 && approvals[0].payload.revision === contract.revision &&
          finished.contract?.approvedAt != null && contractMatch(finished).ok;
        check(CHECKS.approval, approved, "match", approved ? "match" : "mismatch");
        const builder = await rpc("agent.session.get", { sessionId: finished.result.sessionId });
        const ordered = same(writes(inputs.sessionMessages), writes(builder.messages));
        check(CHECKS.writes, ordered, "match", ordered ? "match" : "mismatch");
        const rounds = verification(eventsNow, join(desktop.profile, "candidates", goofId, finished.result?.candidateId ?? "missing"));
        const mismatch = recordedRounds.findIndex((round, index) => !same(round, rounds[index]));
        const roundsMatch = mismatch < 0 && rounds.length === recordedRounds.length;
        check(CHECKS.verifier, roundsMatch, "same rounds", roundsMatch ? "same rounds" :
          "different round " + (mismatch < 0 ? recordedRounds.length + 1 : mismatch + 1));

        const actualCandidate = candidateTree(desktop.profile, finished.result?.candidateId);
        check(CHECKS.candidate, expectedCandidate !== null && actualCandidate === expectedCandidate, "match", actualCandidate === expectedCandidate ? "match" : "mismatch");
        check(CHECKS.outcome, finished.stage === expectedStage && tag(finished.error?.tag) === expectedTag,
          `${expectedStage}:${expectedTag}`, `${stage(finished.stage)}:${tag(finished.error?.tag)}`);

        const listedNow = await rpc("goofs.list");
        const after = installedMap(listedNow);
        const deliveredNow = eventsNow.filter((event) => event?.kind === "delivered");
        if (expectedStage === "done") {
          const expectedTree = digest(parse(recordedDelivered[0]?.payload_json ?? recordedDelivered[0]?.payload)?.treeSha256);
          const version = (listedNow.goofs ?? []).find((entry) => entry.id === goofId)?.version;
          const changed = Object.keys(after).filter((id) => before[id] !== after[id]);
          const delivered = recordedDelivered.length === 1 && deliveredNow.length === 1 && changed.length === 1
            && changed[0] === goofId && typeof result.version === "string" && version === result.version
            && expectedTree !== null && after[goofId] === expectedTree && deliveredNow[0].payload.treeSha256 === expectedTree;
          check(CHECKS.delivery, delivered, "match", delivered ? "match" : "mismatch");
        } else {
          const unchanged = same(after, before);
          check(CHECKS.delivery, recordedDelivered.length === 0 && deliveredNow.length === 0 && unchanged,
            "preserved", unchanged ? "preserved" : "changed");
        }

        if (expectedStage === "done") {
          const instanceId = "qa-reconstructed";
          await rpc("instances.create", { goofId, id: instanceId, name: "QA reconstructed" });
          const started = await rpc("instances.start", { instanceId });
          check(CHECKS.running, started?.status === "running", "running", stage(started?.status));
          await rpc("instances.stop", { instanceId });
        } else {
          const state = await rpc("instances.list");
          const rows = Array.isArray(state?.instances) ? state.instances : null;
          check(CHECKS.running, rows !== null && rows.length === 0, 0, rows === null ? "missing" : rows.length);
        }
      });
    },
  });
}
