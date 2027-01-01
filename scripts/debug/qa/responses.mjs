import { sha256Hex } from "../../../e2e/lib/util.mjs";
import { jobMode, normalizeRelative } from "./artifacts.mjs";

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
function recoverCall(message, files, native, step) {
  const { tool, resource, value } = message;
  const operations = {
    "workspace.read": "read_file", "workspace.list": "list_files", "workspace.delete": "delete",
    "workspace.move": "move", "goof.validate": "validate_goof",
  };
  if (Object.hasOwn(operations, tool)) {
    const name = operations[tool];
    const args = tool === "goof.validate" ? { goof_id: resource } :
      tool === "workspace.move" ? { from: resource, to: value.to } : { path: resource };
    const supplied = name === "list_files" && native?.arguments ? { path: ".", ...native.arguments } : native?.arguments;
    if (native && (native.name !== name || Object.entries(args).some(([k,v]) => supplied?.[k] !== v))) {
      return { reason: "tool_receipt_mismatch" };
    }
    if (message.ok === false) {
      // A builder may look for an optional directory or file before creating it.
      if ((name !== "list_files" && name !== "read_file") || message.tag !== "io_error" ||
          !native || value !== null || !normalizeRelative(resource)) return { reason: "tool_receipt_mismatch" };
      return { tool: name, ...args };
    }
    if (tool === "workspace.move" && (value.from !== resource || typeof value.to !== "string") ||
        tool.startsWith("workspace.") && tool !== "workspace.move" && value.path !== resource ||
        tool === "goof.validate" && value.goofId !== resource) return { reason: "tool_receipt_mismatch" };
    return { tool: name, ...args };
  }
  if (tool === "workspace.write") {
    if (step.editDigest) {
      const args = native?.arguments ?? {};
      const { old_string, new_string } = args;
      const path = args.path ?? args.file_path;
      if (!["edit_file", "edit"].includes(native?.name) || !normalizeRelative(resource) ||
          Object.keys(args).length !== 3 || path !== resource || typeof old_string !== "string" ||
          typeof new_string !== "string" || sha256Hex(Buffer.from(JSON.stringify([path, old_string, new_string]))) !== step.editDigest) {
        return { reason: "tool_receipt_mismatch" };
      }
      if (message.ok ? value?.path !== path || value.bytes !== step.bytes || !/^[0-9a-f]{64}$/.test(value.digest) :
          value !== null || !["edit_mismatch", "io_error", "denied"].includes(message.tag)) {
        return { reason: "write_digest_mismatch" };
      }
      return { tool: "edit_file", path, old_string, new_string };
    }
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

function savedQuestion(question, outcome) {
  if (question?.role !== "assistant" || !validText(question.text, 1000)) return null;
  const { choices, choiceDescriptions: details } = question;
  if (choices !== undefined && (!Array.isArray(choices) || choices.length < 2 || choices.length > 4 ||
      new Set(choices).size !== choices.length || choices.some(s => !validText(s, 80) || /\p{Cc}/u.test(s)))) return null;
  if (details !== undefined && (!Array.isArray(details) || details.length !== choices?.length ||
      details.some(s => s !== "" && (!validText(s, 160) || /\p{Cc}/u.test(s))))) return null;
  const options = choices?.map((label, j) => details?.[j] ? { label, description: details[j] } : label);
  return { outcome, reply: question.text, choices: options };
}

function questions(request, review, count, pending) {
  if (!Array.isArray(review) || review.length !== (count ? 2 * count + (pending ? 0 : 1) : 0) ||
      (count && (review[0]?.role !== "user" || review[0].text !== request.description))) return null;
  const turns = [];
  for (let i = 1; i < review.length; i += 2) {
    const question = savedQuestion(review[i], "brainstorm");
    const answer = review[i + 1];
    if (!question || (i + 1 < review.length && (answer?.role !== "user" || !validText(answer.text, 2000)))) return null;
    turns.push(question);
  }
  return turns;
}

function unsupportedInput(ids) {
  const steps = [{ event: { type: "custom", name: "unavailable" }, expect: [{ path: "count", equals: 1 }] }];
  return { source: "export const scenarios = " + JSON.stringify(ids.map(id => ({ id, steps }))) + ";" };
}

function briefTurns(request, contract, result, events, failure) {
  const { briefTurns: saved = [], review = [] } = result ?? {};
  const invalid = { reason: "conversation_receipt_mismatch" };
  const missing = { reason: "acceptance_response_missing" };
  const stale = { reason: "approval_revision_mismatch" };
  if (request.conversation !== "briefV1" || !Array.isArray(saved) || !Array.isArray(review)) return invalid;
  const turns = [], replay = [], priorAttempts = [];
  let pending = false, i = 0, rejected = 0, action = "start", revision = request.baseContract?.revision ?? 0;
  let approval, frozen = false, acceptance = false;
  let replyChars, selected = null, failed = false, interrupted = false, messages = 0;
  const substitutions = ["creation.validated_contributions"];
  for (const row of events) {
    const payload = JSON.parse(row.payload_json);
    const last = replay.at(-1);
    if (row.kind === "interrupted" && payload.previousStage === "interpreting") {
      if (interrupted || !action || failed || approval || frozen) return invalid;
      interrupted = true;
      continue;
    }
    if (interrupted) {
      if (row.kind !== "resumed" || payload.stage !== "interpreting") return invalid;
      // A restarted worker gets a fresh correction attempt. Only the committed turn can be replayed.
      turns.length -= rejected;
      pending = false;
      rejected = 0;
      interrupted = false;
      substitutions.push("creation.interrupted_attempt_omitted");
      continue;
    }
    if (row.kind === "resumed" && payload.stage === "interpreting") return invalid;
    if (row.kind === "contract_approved") {
      if (!last || action || pending || approval || frozen || payload.revision !== revision) return stale;
      approval = { calls: 0, rejected: [] };
    } else if (row.kind === "model_call" && payload.stage === "acceptance") {
      if (!approval || approval.calls !== approval.rejected.length || ++approval.calls > 2) return missing;
    } else if (row.kind === "acceptance_rejected") {
      if (!approval || payload.attempt !== approval.rejected.length || approval.calls !== payload.attempt + 1) return missing;
      approval.rejected.push(payload.reason);
    } else if (row.kind === "contract_clarified" && payload.reason === "live_trigger") {
      if (!approval || payload.revision !== revision || jobMode(request) !== "create") return stale;
      const ids = payload.itemIds;
      const question = savedQuestion(review[messages], "clarify");
      if (approval.calls !== 2 || !approval.rejected.length || approval.rejected.some(r => r !== "source_invalid") ||
          !question || !Array.isArray(ids) || !ids.length || ids.length > 7 || new Set(ids).size !== ids.length ||
          ids.some(id => !/^item-[1-9]\d*$/.test(id))) return missing;
      const unsupported = unsupportedInput(ids);
      const fallback = approval.rejected.length === 2;
      priorAttempts.push(unsupported, fallback ? unsupported : question);
      substitutions.push("creation.synthetic_custom_input", "creation.expect_trigger_clarification");
      last.after.push({ action: "approve", ids, messages: ++messages, ru: fallback && question.reply.startsWith("Я ") });
      approval = null;
    } else if (row.kind === "acceptance_frozen") {
      if (!approval || payload.revision !== revision || revision !== contract?.revision) return stale;
      acceptance = approval.calls > 0;
      if (approval.calls !== approval.rejected.length + Number(acceptance) ||
          (acceptance && payload.hostExamples === true)) return missing;
      if (approval.rejected.length) {
        const reason = jobMode(request) === "create" ? "source_invalid" : "revision_merge";
        if (approval.rejected[0] !== reason) return missing;
        priorAttempts.push({ source: "export const scenarios = [];" });
        substitutions.push("creation.synthetic_invalid_acceptance");
      }
      frozen = true;
      approval = null;
    } else if (row.kind === "model_call") {
      if (payload.stage === "conversation") {
        if (approval || frozen || !action || pending || failed || rejected === 2 || payload.interface !== request.conversation) return invalid;
        pending = true;
      } else if (payload.stage !== "title") return invalid;
    } else if (["reply_submitted", "narrowed", "edit_discarded"].includes(row.kind)) {
      if (pending || approval || frozen || !last || (action && !failed)) return invalid;
      if (failed) {
        if (action !== "feedback" || row.kind === "narrowed") return invalid;
        // An edited retry replaces the rejected text. Only its length survives.
        last.after.push({ action: "retry", length: replyChars, messages, selected });
        if (selected === null) substitutions.push("creation.synthetic_discarded_reply");
        failed = false;
        rejected = 0;
      } else if (row.kind === "edit_discarded") return invalid;
      if (row.kind === "edit_discarded") {
        if (payload.revision !== revision) return invalid;
        last.after.push({ action: "keep" });
        action = null;
        continue;
      }
      action = row.kind === "narrowed" ? "narrow" : "feedback";
      if (action === "feedback") {
        replyChars = payload.messageChars;
        const choiceIndex = payload.choiceIndex ?? null;
        if (choiceIndex !== null && (!Number.isSafeInteger(choiceIndex) || choiceIndex < 0 ||
            !validText(review[messages - 1]?.choices?.[choiceIndex], 80))) return invalid;
        selected = choiceIndex;
        if (payload.revision !== revision || !Number.isSafeInteger(replyChars) || replyChars < 1 || replyChars > 2000) return invalid;
      }
    } else if (row.kind === "failed" && payload.stage === "interpreting") {
      if (failed || pending || rejected !== 2 || payload.tag !== "invalid_interpret") return invalid;
      failed = true;
    } else if (row.kind === "interpret_rejected") {
      if (!pending || ++rejected > 2 || payload.attempt !== rejected || payload.interface !== request.conversation) return invalid;
      turns.push({ text: "{invalid" });
      substitutions.push("creation.synthetic_invalid_contribution");
      pending = false;
    } else if (["interpreted", "contract_ready", "contract_refined", "contract_clarified"].includes(row.kind)) {
      const turn = saved[i++];
      if (!pending || !action || !turn?.fields || typeof turn.fields !== "object" || typeof turn.ru !== "boolean" ||
          !Number.isSafeInteger(turn.at) || turn.at < 0 || !Number.isSafeInteger(payload.messages) ||
          payload.messages < turn.at + 1 || payload.messages > turn.at + 2 || payload.messages > review.length ||
          turn.at !== messages + Number(action === "narrow") ||
          review[turn.at]?.role !== "user" || !validText(review[turn.at]?.text, 4000) ||
          (action === "feedback" && ([...review[turn.at].text].length !== replyChars || (review[turn.at].choiceIndex ?? null) !== selected)) ||
          payload.interface !== request.conversation || !/^[0-9a-f]{64}$/.test(turn.digest) || payload.planDigest !== turn.digest) return invalid;
      revision = payload.revision;
      messages = payload.messages;
      turns.push({ text: JSON.stringify(turn.fields) });
      replay.push({ action, kind: row.kind, at: turn.at, digest: turn.digest, ru: turn.ru, revision, messages, after: [] });
      pending = false; rejected = 0; action = null;
    } else if (row.kind === "review_kept") {
      if (!last || pending || action || approval || frozen || last.after.length || payload.revision !== revision) return invalid;
      last.after.push({ action: "keep" });
    }
  }
  if (pending || interrupted || approval || i !== saved.length || messages !== review.length) return invalid;
  if (failure) {
    if (!failed || frozen || rejected !== 2 || failure.tag !== "invalid_interpret" || failure.path !== "contribution" ||
        (i ? action !== "feedback" || (result.retryChoice ?? null) !== selected || !validText(result.retryAnswer, 2000) || [...result.retryAnswer].length !== replyChars : action !== "start")) {
      return { reason: "rejected_response_missing" };
    }
  } else if (!frozen || action || rejected) return invalid;
  return { turns, replay, acceptance, priorAttempts, substitutions: [...new Set(substitutions)] };
}

// Only the rejected category survived. Replay a synthetic example and label it as such.
export function failedConversation({ job, request, result, error, events, contract }) {
  if (request.conversation) {
    const brief = briefTurns(request, contract, result, events, error);
    if (brief.reason) return { reason: brief.reason };
    return { scripts: { creation: {conversation: brief.turns, acceptance: brief.priorAttempts}, agent: [{message: "unexpected"}] },
      replay: brief.replay, substitutions: brief.substitutions, conversationOnly: true };
  }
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
    const unsupported = unsupportedInput(contract.items.map(item => item.id));
    creation.acceptance = [unsupported, unsupported];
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
    const parsed = request.conversation ? briefTurns(request, contract, result, events) : creationTurns(request, contract, result, events);
    const { turns, acceptance, reason, replay } = parsed;
    if (reason) return { reason };
    const source = contract.acceptanceSource;
    if (!source || !artifacts.acceptance.source.equals(Buffer.from(source)) ||
        (!acceptance && !replay && request.baseContract?.acceptanceSource !== source)) {
      return { reason: "frozen_source_mismatch" };
    }
    const attempts = [...(parsed.priorAttempts ?? [])];
    if (acceptance) attempts.push({ source });
    const creation = { [replay ? "conversation" : "interpret"]: turns, acceptance: attempts };
    const substitutions = [...(parsed.substitutions ?? ["creation.interpret_from_contract"]), "agent.turns_from_model_call_steps",
      acceptance ? "creation.acceptance_from_contract" : request.baseContract?.acceptanceSource === source ? "creation.acceptance_reused" : "creation.host_examples"];
    if (!replay && turns.length > 1) substitutions.push("creation.brainstorm_from_review", "creation.submitted_replies_from_review");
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
          step.resource !== message.resource || typeof step.ok !== "boolean" || step.ok !== message.ok ||
          (!step.ok && (step.tag !== message.tag || !(step.editDigest && step.tool === "workspace.write") && !["workspace.list", "workspace.read"].includes(step.tool)))) {
        return { reason: "tool_receipt_mismatch" };
      }
      const call = recoverCall(message, artifacts.candidate.files, native, step);
      if (call.reason) return call;
      substitutions.push(call.tool === "finish" ? "agent.finish_from_tool_result" :
        call.tool === "edit_file" ? "agent.edit_from_linked_call" :
        call.tool !== "write_file" ? "agent.operation_from_receipt" : native ? "agent.write_from_linked_call" : "agent.write_from_candidate_digest");
      agent.at(-1).tool_calls.push(call);
    }
    if (pending.length || cursor !== receipts.length || agent.at(-1)?.tool_calls.at(-1)?.tool !== "finish") {
      return { reason: "incomplete_tool_history" };
    }
    return { scripts: { creation, agent }, replay, substitutions: [...new Set(substitutions)] };
  } catch {
    return { reason: "invalid_response_evidence" };
  }
}
