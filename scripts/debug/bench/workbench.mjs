import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { conversation } from "../../../e2e/flows/creation-brief.mjs";
import { sha256Hex, waitFor } from "../../../e2e/lib/util.mjs";
import { readGoofTree, validGoofId } from "../qa/artifacts.mjs";
import { isolatedSession } from "../qa/run.mjs";

function turn({ contract, result, stage, error }) {
  // A new job has a new contract ID. Everything else in the saved plan participates in approval.
  const { id, ...plan } = contract ?? {};
  return {
    stage, error: error?.tag ?? null, needsAnswer: stage === "brainstorming" || !!result?.requiresAnswer,
    approved: !!contract?.approvedAt, plan: contract ? plan : null, attempts: 0, corrections: [],
    ...(stage === "blocked" && { reason: result?.reason ?? null, alternative: result?.buildable ?? null }),
    review: result?.review ?? [], retryChoice: result?.retryChoice ?? null,
  };
}

function receipt(events, kind) {
  const rows = events.filter(e => e.kind === kind);
  return rows.length === 1 ? rows[0].payload : null;
}

// A retry can consume the answer meant for a later edit even when the total number of calls matches.
function countAttempts(turns, events) {
  let index = 0, calls = 0;
  for (const { kind, payload } of events) {
    if (kind === "reply_submitted" || kind === "narrowed") index++;
    if (kind === "model_call") {
      turns[index].attempts++;
      calls++;
    }
    if (kind === "interpret_rejected") turns[index].corrections.push(payload.path);
  }
  return calls;
}

function matchesDelivery({ contract, result, goofId }, approved, frozen, verified, delivered) {
  if (!validGoofId(goofId) || !delivered || result.goofId !== goofId ||
      !["goofId", "treeSha256", "version", "candidateId"].every(key => result[key] && delivered[key] === result[key])) return false;
  const { acceptanceSource, acceptanceDigest } = contract;
  if (typeof acceptanceSource !== "string" || sha256Hex(acceptanceSource) !== acceptanceDigest ||
      frozen?.revision !== approved.revision || frozen.sourceChars !== [...acceptanceSource].length ||
      !verified?.ok || !verified.digestMatches || !verified.checksOk || !verified.testsOk ||
      verified.signature !== result.verification.signature) return false;
  // Freezing links active requirements to scenarios. Delivery may add the goof ID but cannot change the approved brief.
  const items = approved.items.map(item => item.status === "active" ? { ...item, scenarioId: item.id } : item);
  return isDeepStrictEqual(contract, { ...approved, items, goofId, acceptanceDigest, acceptanceSource });
}

export function workbench({ description, language = "en", responses, replies, build }, signal) {
  const scripts = {
    creation: { conversation: responses, acceptance: build?.acceptance ?? [] },
    agent: { responses: build?.agent ?? [] },
  };
  return isolatedSession(scripts, async desktop => {
    await desktop.rpc("settings.set", { key: "ui.language", value: language });
    const chat = conversation(desktop);
    let job = await chat.start(description);
    const turns = [turn(job)];
    for (const { message, choiceIndex, narrow } of replies) {
      if (narrow) {
        if (job.stage !== "blocked" || !job.result?.buildable) break;
        job = await chat.narrow(job);
      } else {
        if (!["brainstorming", "awaiting_contract"].includes(job.stage)) break;
        // A changed choice is a measured disagreement, not a broken desktop or permission to choose something else.
        if (choiceIndex !== undefined && job.result?.review?.at(-1)?.choices?.[choiceIndex]?.trim() !== message.trim()) break;
        job = await chat.feedback(job, message, choiceIndex);
      }
      turns.push(turn(job));
    }
    const jobId = job.id;
    const { events } = await desktop.rpc("creation.events", { jobId });
    const modelCalls = countAttempts(turns, events);
    const ok = modelCalls === responses.length && turns.length === replies.length + 1 &&
      turns.every(t => !t.approved && !t.error && ["brainstorming", "awaiting_contract", "blocked"].includes(t.stage)) &&
      !events.some(e => e.kind === "build_started" || e.kind === "contract_approved");
    const facts = { turns, modelCalls, ok };
    if (!build) return { facts };
    const last = turns.at(-1);
    if (!ok || last.needsAnswer || last.stage !== "awaiting_contract" || !isDeepStrictEqual(build.approve, last.plan)) {
      return { facts: { ...facts, ok: false, build: { approved: false } } };
    }

    const accepted = await chat.approve(job);
    const { approvedAt, ...saved } = accepted.contract ?? {};
    if (!approvedAt || !isDeepStrictEqual(saved, job.contract)) {
      return { facts, blocked: "identity_mismatch" };
    }
    const done = await waitFor(async () => {
      const row = await desktop.rpc("creation.get", { jobId });
      return !["interpreting", "accepting", "building", "verifying"].includes(row.stage) && row;
    }, { timeout: 90000, label: "scripted build" });
    const { events: history, agentSteps } = await desktop.rpc("creation.trace", { jobId });
    const count = kind => history.filter(e => e.kind === kind).length;
    const { stage, contract, result } = done;
    const approved = contract?.approvedAt === approvedAt && receipt(history, "contract_approved")?.revision === saved.revision;
    const frozen = receipt(history, "acceptance_frozen");
    const delivered = receipt(history, "delivered");
    const rounds = history.filter(e => e.kind === "verification").map(e => e.payload);
    const digest = contract?.acceptanceDigest ?? null;
    const acceptanceCalls = count("model_call") - modelCalls;
    const agentCalls = agentSteps.filter(e => e.kind === "model_call").length;
    const verification = rounds.map(({ ok, signature, digestMatches, checksOk, testsOk, missingCount, failureCount }) =>
      ({ ok, signature, digestMatches, checksOk, testsOk, missingCount, failureCount }));
    facts.build = { approved, stage, error: done.error?.tag ?? null, acceptanceCalls, agentCalls, verification,
      rejected: rounds.filter(r => !r.ok).length, digest, delivered: false };
    facts.ok = false;
    if (stage !== "done") return { facts };
    if (!approved || !result?.verification?.ok || (acceptanceCalls === 0) !== frozen?.hostExamples ||
        !matchesDelivery(done, accepted.contract, frozen, rounds.at(-1), delivered)) {
      return { facts, blocked: "identity_mismatch" };
    }
    const tree = readGoofTree(join(desktop.profile, "workspace", "goofs", result.goofId));
    const test = tree.files.find(f => f.path === "logic.test.ts");
    if (tree.id !== result.goofId || tree.digest !== result.treeSha256 || !test || sha256Hex(test.bytes) !== digest) {
      return { facts, blocked: "identity_mismatch" };
    }
    facts.build.delivered = true;
    facts.build.treeSha256 = tree.digest;
    if (acceptanceCalls !== build.acceptance.length || agentCalls !== build.agent.length) return { facts };
    return { facts, tree };
  }, signal);
}
