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

// A final file only reconstructs a particular write when the saved tool receipt agrees byte for byte.
function recoverCall(message, files) {
  const { tool, resource, value } = message;
  if (tool === "workspace.write") {
    const saved = files.get(resource);
    if (!saved || value.path !== resource) return { reason: "write_source_missing" };
    const content = saved.toString("utf8");
    if (value.bytes !== saved.length || sha256Hex(saved) !== value.digest || !Buffer.from(content).equals(saved)) {
      return { reason: "write_digest_mismatch" };
    }
    return { tool: "write_file", path: resource, content };
  }
  if (tool === "build.finish" && typeof value.summary === "string" &&
      Array.isArray(value.caveats) && value.caveats.every(entry => typeof entry === "string")) {
    return { tool: "finish", summary: value.summary, caveats: value.caveats };
  }
  return { reason: "unsupported_call" };
}

export function deriveScripts({ request, contract, events, artifacts, sessionMessages, agentSteps }) {
  try {
    const stages = events.filter(row => row.kind === "model_call").map(row => JSON.parse(row.payload_json).stage);
    const acceptance = stages.filter(stage => stage === "acceptance").length;
    if (stages.filter(stage => stage === "interpret").length !== 1 || acceptance > 1 ||
        stages.some(stage => !["title", "interpret", "acceptance"].includes(stage))) {
      return { reason: "unsupported_creation_turns" };
    }
    const source = contract.acceptanceSource;
    if (!source || !artifacts.acceptance.source.equals(Buffer.from(source)) ||
        (!acceptance && request.baseContract?.acceptanceSource !== source)) {
      return { reason: "frozen_source_mismatch" };
    }
    const creation = { interpret: [interpret(request, contract)], acceptance: acceptance ? [{ source }] : [] };
    const substitutions = ["creation.interpret_from_contract", "agent.turns_from_model_call_steps",
      acceptance ? "creation.acceptance_from_contract" : "creation.acceptance_reused"];
    if (stages.includes("title")) substitutions.push("creation.title_omitted");
    const messages = sessionMessages.filter(row => row.role === "tool").map(row => JSON.parse(row.content));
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
      const message = messages[cursor++];
      if (!message || !pending.length || pending.shift() !== step.tool || step.tool !== message.tool ||
          step.resource !== message.resource || step.ok !== true || message.ok !== true) {
        return { reason: "tool_receipt_mismatch" };
      }
      const call = recoverCall(message, artifacts.candidate.files);
      if (call.reason) return call;
      substitutions.push(call.tool === "finish" ? "agent.finish_from_tool_result" : "agent.write_from_candidate_digest");
      agent.at(-1).tool_calls.push(call);
    }
    if (pending.length || cursor !== messages.length || agent.at(-1)?.tool_calls.at(-1)?.tool !== "finish") {
      return { reason: "incomplete_tool_history" };
    }
    return { scripts: { creation, agent }, substitutions: [...new Set(substitutions)] };
  } catch {
    return { reason: "invalid_response_evidence" };
  }
}
