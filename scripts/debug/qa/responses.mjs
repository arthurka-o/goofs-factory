import { sha256Hex } from "../../../e2e/lib/util.mjs";
import { jobMode } from "./artifacts.mjs";

function activeItems(contract) {
  return new Map(contract.items.filter(item => item.status !== "removed").map(item => [item.id, item]));
}

function interpret(request, contract) {
  const active = activeItems(contract);
  const fields = ({ text, outward }) => ({ text, outward });
  if (jobMode(request) === "create") {
    return { outcome: "contract", name: contract.name, cardDescription: contract.cardDescription ?? "", reason: "", viewerOverlay: contract.viewerOverlay,
      items: [...active.values()].map(fields) };
  }
  const base = request.baseContract;
  const before = activeItems(base);
  const delta = { outcome: "delta", changes: [], additions: [], removals: [] };
  for (const [id, item] of active) {
    const old = before.get(id);
    if (!old) delta.additions.push(fields(item));
    else if (old.text !== item.text || old.outward !== item.outward) delta.changes.push({ id, ...fields(item) });
  }
  for (const id of before.keys()) if (!active.has(id)) delta.removals.push(id);
  if (contract.viewerOverlay !== base.viewerOverlay) delta.viewerOverlay = contract.viewerOverlay;
  return delta;
}

// Native call IDs are unique within one assistant turn, not across the session.
function toolReceipts(messages) {
  const receipts = [];
  let pending = [];
  // Mark the first receipt so a native batch must start and end with its model step.
  let batchSize = 0;
  for (const row of messages) {
    if (row.role !== "tool") {
      if (pending.length) return null;
      if (row.role !== "assistant" || row.calls_json == null) continue;
      pending = JSON.parse(row.calls_json);
      if (!Array.isArray(pending) || !pending.length ||
          pending.some(call => typeof call?.id !== "string" || !call.id.trim()) ||
          new Set(pending.map(call => call.id)).size !== pending.length) return null;
      batchSize = pending.length;
      continue;
    }
    const native = pending.shift();
    if ((row.call_id ?? undefined) !== native?.id) return null;
    receipts.push({ message: JSON.parse(row.content), native, batchSize });
    batchSize = 0;
  }
  return pending.length ? null : receipts;
}

// A later write or the host's card description can supersede an earlier write.
function recoverCall(message, files, native) {
  const { tool, resource, value } = message;
  if (tool === "workspace.write") {
    if (native && (native.name !== "write_file" || native.arguments?.path !== resource ||
        typeof native.arguments.content !== "string")) return { reason: "tool_receipt_mismatch" };
    const saved = native ? Buffer.from(native.arguments.content) : files.get(resource);
    if (!saved || value.path !== resource) return { reason: "write_source_missing" };
    const content = saved.toString("utf8");
    if (value.bytes !== saved.length || sha256Hex(saved) !== value.digest || !Buffer.from(content).equals(saved)) {
      return { reason: "write_digest_mismatch" };
    }
    return { tool: "write_file", path: resource, content };
  }
  if (tool === "build.finish" && typeof value.summary === "string" &&
      Array.isArray(value.caveats) && value.caveats.every(entry => typeof entry === "string")) {
    if (native) {
      const { summary, caveats = [] } = native.arguments ?? {};
      if (native.name !== "finish" || summary !== value.summary || JSON.stringify(caveats) !== JSON.stringify(value.caveats)) {
        return { reason: "tool_receipt_mismatch" };
      }
    }
    return { tool: "finish", summary: value.summary, caveats: value.caveats };
  }
  return { reason: "unsupported_call" };
}

const validText = (s, max) => typeof s === "string" && s.length > 0 && s === s.trim() && [...s].length <= max;

function questions(request, review, count, pending) {
  if (!Array.isArray(review) || review.length !== (count ? 2 * count + (pending ? 0 : 1) : 0) ||
      (count && (review[0]?.role !== "user" || review[0].text !== request.description))) return null;
  const turns = [];
  for (let i = 1; i < review.length; i += 2) {
    const question = review[i];
    const answer = review[i + 1];
    if (question?.role !== "assistant" || !validText(question.text, 1000) ||
        (i + 1 < review.length && (answer?.role !== "user" || !validText(answer.text, 2000)))) return null;
    const { choices, choiceDescriptions: details } = question;
    if (choices !== undefined && (!Array.isArray(choices) || choices.length < 2 || choices.length > 4 ||
        new Set(choices).size !== choices.length || choices.some(s => !validText(s, 80) || /\p{Cc}/u.test(s)))) return null;
    if (details !== undefined && (!Array.isArray(details) || details.length !== choices?.length ||
        details.some(s => s !== "" && (!validText(s, 160) || /\p{Cc}/u.test(s))))) return null;
    const options = choices?.map((label, j) => details?.[j] ? { label, description: details[j] } : label);
    turns.push({ outcome: "brainstorm", reply: question.text, choices: options });
  }
  return turns;
}

// Only the rejected category survived. Replay a synthetic example and label it as such.
export function failedConversation({ job, request, result, error, events, contract }) {
  const review = result?.review ?? [];
  const rejectedInput = error?.tag === "acceptance_invalid" && typeof error.message === "string" &&
    error.message.includes("the live runtime cannot deliver this custom input");
  const steps = events.filter(row => !row.kind.startsWith("worker_")).map(row => {
    const data = JSON.parse(row.payload_json);
    if (row.kind === "model_call") return data.stage;
    if (row.kind === "interpreted" && data.outcome === "brainstorm") return "question";
    if (row.kind === "interpret_rejected" && data.tag === "invalid_interpret") return "retry";
    if (row.kind === "acceptance_rejected" && data.reason === "source_invalid") return "unsupported";
    if (row.kind === "contract_ready" || row.kind === "contract_approved") return data.revision === contract?.revision ? row.kind : "mismatch";
    if (row.kind === "failed" && data.tag !== error.tag) return "mismatch";
    return row.kind;
  });
  const count = steps.filter(name => name === "question").length;
  const turns = questions(request, review, count, !rejectedInput);
  if (!turns || (!rejectedInput && count && !validText(result?.retryAnswer, 2000))) return { reason: "review_history_mismatch" };
  const expected = ["job_created", ...Array(count).fill(["interpret", "question"]).flat(), "interpret"];
  const rejected = { outcome: "unknown" };
  const creation = { interpret: turns };
  const substitutions = count ? ["creation.brainstorm_from_review", "creation.submitted_replies_from_review"] : [];
  if (steps[expected.length] === "retry") {
    expected.push("retry", "interpret");
    turns.push(rejected);
    substitutions.push("creation.synthetic_invalid_outcomes");
  }
  if (rejectedInput) {
    if (job.stage !== "failed" || !contract?.approvedAt || contract.acceptanceSource || contract.acceptanceDigest ||
        contract.revision !== job.contract_revision || !Array.isArray(contract.items) || !contract.items.length ||
        !contract.items.every(item => item?.status === "active" && validText(item.text, 512))) return { reason: "approval_revision_mismatch" };
    expected.push("contract_ready", "contract_approved", "acceptance", "unsupported", "acceptance", "unsupported");
    turns.push(interpret(request, contract));
    const steps = [{ event: { type: "custom", name: "unavailable" }, expect: [{ path: "count", equals: 1 }] }];
    const source = "export const scenarios = " + JSON.stringify(contract.items.map(({ id }) => ({ id, steps }))) + ";";
    creation.acceptance = [{ source }, { source }];
    substitutions.push("creation.interpret_from_contract", "creation.synthetic_custom_input", "creation.expect_trigger_clarification");
  } else {
    if (contract || (count ? "brainstorming" : "failed") !== job.stage || error?.tag !== "invalid_interpret" ||
        error.path !== "outcome" || turns.at(-1) !== rejected) return { reason: "rejected_response_missing" };
    turns.push(rejected);
    if (steps[expected.length] === "retry") expected.push("retry");
  }
  if (JSON.stringify([...expected, "failed"]) !== JSON.stringify(steps)) return { reason: "unsupported_creation_turns" };
  return { scripts: { creation, agent: [{ message: "unexpected" }] }, substitutions, conversationOnly: true, rejectedInput };
}

function creationTurns(request, contract, result, events) {
  const turns = [];
  const order = [];
  for (const row of events) {
    const payload = JSON.parse(row.payload_json);
    if (row.kind === "model_call") {
      if (payload.stage !== "title") order.push(payload.stage);
    } else if (row.kind === "interpreted") {
      if (payload.outcome !== "brainstorm") return { reason: "unsupported_creation_turns" };
      order.push("brainstorm");
    } else if (["contract_ready", "contract_approved", "acceptance_frozen"].includes(row.kind)) {
      if (payload.revision !== contract.revision) return { reason: "approval_revision_mismatch" };
      order.push(row.kind);
    }
  }
  const count = order.filter(stage => stage === "brainstorm").length;
  const acceptance = order.includes("acceptance");
  const expected = [...Array(count).fill(["interpret", "brainstorm"]).flat(), "interpret", "contract_ready", "contract_approved"];
  if (acceptance) expected.push("acceptance");
  expected.push("acceptance_frozen");
  if (JSON.stringify(order) !== JSON.stringify(expected) || (count && jobMode(request) !== "create")) {
    return { reason: "unsupported_creation_turns" };
  }

  if (jobMode(request) === "create") {
    const prior = questions(request, result.review ?? [], count, false);
    if (!prior) return { reason: "review_history_mismatch" };
    turns.push(...prior);
  }
  turns.push(interpret(request, contract));
  return { turns, acceptance };
}

export function deriveScripts({ request, contract, result, events, artifacts, sessionMessages, agentSteps }) {
  try {
    const { turns, acceptance, reason } = creationTurns(request, contract, result, events);
    if (reason) return { reason };
    const source = contract.acceptanceSource;
    if (!source || !artifacts.acceptance.source.equals(Buffer.from(source)) ||
        (!acceptance && request.baseContract?.acceptanceSource !== source)) {
      return { reason: "frozen_source_mismatch" };
    }
    const creation = { interpret: turns, acceptance: acceptance ? [{ source }] : [] };
    const substitutions = ["creation.interpret_from_contract", "agent.turns_from_model_call_steps",
      acceptance ? "creation.acceptance_from_contract" : "creation.acceptance_reused"];
    if (turns.length > 1) substitutions.push("creation.brainstorm_from_review", "creation.submitted_replies_from_review");
    if (events.some(row => row.kind === "model_call" && JSON.parse(row.payload_json).stage === "title")) substitutions.push("creation.title_omitted");
    const receipts = toolReceipts(sessionMessages);
    if (!receipts) return { reason: "tool_receipt_mismatch" };
    const agent = [];
    let cursor = 0;
    let pending = [];
    for (const row of agentSteps) {
      const step = JSON.parse(row.payload_json);
      if (row.kind === "model_call") {
        if (pending.length || step.codemode || !step.toolCallCount || step.tools?.length !== step.toolCallCount) {
          return { reason: "unsupported_builder_turn" };
        }
        pending = [...step.tools];
        if (step.messageChars) substitutions.push("agent.assistant_text_omitted");
        agent.push({ tool_calls: [] });
        continue;
      }
      if (row.kind !== "tool_call") return { reason: "unsupported_agent_step" };
      const { message, native, batchSize } = receipts[cursor++] ?? {};
      if (batchSize && (agent.at(-1)?.tool_calls.length !== 0 || batchSize !== pending.length)) {
        return { reason: "tool_receipt_mismatch" };
      }
      if (!message || !pending.length || pending.shift() !== step.tool || step.tool !== message.tool ||
          step.resource !== message.resource || step.ok !== true || message.ok !== true) {
        return { reason: "tool_receipt_mismatch" };
      }
      const call = recoverCall(message, artifacts.candidate.files, native);
      if (call.reason) return call;
      substitutions.push(call.tool === "finish" ? "agent.finish_from_tool_result" :
        native ? "agent.write_from_linked_call" : "agent.write_from_candidate_digest");
      agent.at(-1).tool_calls.push(call);
    }
    if (pending.length || cursor !== receipts.length || agent.at(-1)?.tool_calls.at(-1)?.tool !== "finish") {
      return { reason: "incomplete_tool_history" };
    }
    return { scripts: { creation, agent }, substitutions: [...new Set(substitutions)] };
  } catch {
    return { reason: "invalid_response_evidence" };
  }
}
