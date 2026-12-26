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

  const review = result.review ?? [];
  if (jobMode(request) === "create" && (!Array.isArray(review) || review.length !== (count ? 2 * count + 1 : 0) ||
      (count && (review[0]?.role !== "user" || review[0].text !== request.description)))) {
    return { reason: "review_history_mismatch" };
  }
  const validText = (text, max) => typeof text === "string" && text.length && text === text.trim() && [...text].length <= max;
  for (let i = 1; i <= count * 2; i += 2) {
    const assistant = review[i];
    const user = review[i + 1];
    const choices = assistant?.choices;
    if (assistant?.role !== "assistant" || !validText(assistant.text, 1000) ||
        user?.role !== "user" || !validText(user.text, 2000) ||
        (choices !== undefined && (!Array.isArray(choices) || choices.length < 2 || choices.length > 4 ||
          new Set(choices).size !== choices.length || choices.some(text => !validText(text, 80) || /\p{Cc}/u.test(text))))) {
      return { reason: "review_history_mismatch" };
    }
    turns.push({ outcome: "brainstorm", reply: assistant.text, choices });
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
