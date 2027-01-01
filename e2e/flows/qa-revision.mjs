// QA case: a stuck revision reconstructs from its pinned base; a changed base blocks first.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { executeCase } from "../../scripts/debug/qa/run.mjs";
import * as phrase from "../../scripts/debug/scenarios/qa/phrase-revision.mjs";
import { conversation, goal } from "./creation-brief.mjs";
import { replayGoal } from "./creation-observations.mjs";
import { repoRoot } from "../lib/desktop.mjs";
import { assert, waitFor } from "../lib/util.mjs";

function reportOf(result) {
  try { return JSON.parse(result?.stdout ?? ""); } catch { return null; }
}

function state(report, result) {
  const checks = Array.isArray(report?.checks) ? report.checks.length : "no-checks";
  return (report?.firstIssue ?? report?.reasons?.[0] ?? report?.status ?? "no-report") + ":" + checks + ":" + (result?.status ?? "no-exit");
}

// Scripted replies omit the native provider's assistant row and call IDs.
function linkCalls(db, session, batches) {
  const rows = db.prepare("SELECT id, created_at FROM session_messages WHERE session_id = ? AND role = 'tool' ORDER BY created_at, rowid").all(session);
  assert(rows.length === batches.flat().length, "each builder call has a tool receipt");
  db.prepare("DELETE FROM session_messages WHERE session_id = ? AND role = 'assistant' AND calls_json IS NOT NULL").run(session);
  const insert = db.prepare("INSERT INTO session_messages (id, session_id, role, content, created_at, calls_json) VALUES (?, ?, 'assistant', '', ?, ?)");
  const link = db.prepare("UPDATE session_messages SET call_id = ?, created_at = ? WHERE id = ?");
  // Space out tied timestamps so each assistant row precedes exactly its own receipts.
  let time = rows[0].created_at;
  let cursor = 0;
  batches.forEach((tools, turn) => {
    const calls = tools.map(({ tool, ...args }, i) => ({ id: "call-" + i, name: tool, arguments: args }));
    insert.run(session + "-builder-" + turn, session, time++, JSON.stringify(calls));
    for (const call of calls) link.run(call.id, time++, rows[cursor++].id);
  });
}

async function checkFailedTurn(runDebug, removeEvidence) {
  const heard = "I press my own Goal button.";
  const invalid = { outcome: "not-an-answer" };
  const creation = { interpret: [
    { outcome: "brainstorm", reply: "How will it sound?", choices: ["Use text-to-speech", "Play a clip"] },
    { outcome: "brainstorm", reply: "What starts it?", choices: ["A button", "A command"] },
    invalid, invalid,
  ] };
  const { report, exitCode } = await executeCase({
    id: "qa-failed-turn", inputs: {}, required: ["answer.restored", "reconstruct.failedTurn", "reject.gap"],
    run: ({ session, check }) => session("failed-turn", { creation, agent: [{ message: "unexpected" }] }, async desktop => {
      const { id: jobId } = await desktop.rpc("creation.start", { description: "Announce a goal." });
      const wait = () => waitFor(async () => {
        const job = await desktop.rpc("creation.get", { jobId });
        return job.stage !== "interpreting" && job;
      }, { label: "interpretation", timeout: 15000 });
      for (const message of ["Use text-to-speech", heard]) {
        await wait();
        await desktop.rpc("creation.feedback", { jobId, message });
      }
      const failed = await wait();
      check("answer.restored", failed.stage === "brainstorming" && failed.error?.path === "outcome" &&
        failed.result?.review.length === 4 && failed.result.retryAnswer === heard && !failed.contract);
      await desktop.close();
      const replay = () => reportOf(runDebug(["qa", "run", "--job", jobId, "--mode", "reconstructed", "--profile", desktop.profile]));
      const made = replay();
      try {
        check("reconstruct.failedTurn", made?.status === "pass" && made.substitutions.includes("creation.synthetic_invalid_outcomes") &&
          !JSON.stringify(made).includes(heard) && made.checks.length === 3);
      } finally { if (made?.runId) removeEvidence(made); }
      const db = new DatabaseSync(join(desktop.profile, "goofs.db"));
      try { db.prepare("DELETE FROM creation_events WHERE job_id = ? AND seq = 2").run(jobId); }
      finally { db.close(); }
      const refused = replay();
      try { check("reject.gap", refused?.status === "blocked" && refused.firstIssue === "event_sequence_changed" && !refused.runId); }
      finally { if (refused?.runId) removeEvidence(refused); }
    }),
  });
  try { assert(exitCode === 0, "pre-build replay failed at " + report.firstIssue); }
  finally { if (report.runId) removeEvidence(report); }
}

async function checkReapproval(runDebug, removeEvidence) {
  const scripts = replayGoal();
  const invalid = { text: "{invalid" };
  const button = label => ({ kind: "button", value: label, quote: label + " button" });
  const count = "show a private count";
  const rule = label => ({ text: `Press ${label} to say GOAL! via TTS and ${count}.`, outward: true });
  const chosen = "Use the Goal button";
  const question = { outcome: "clarify", reply: "Which button should mark a goal?", choices: [
    { label: chosen, description: "You mark the goal in Studio." },
    { label: "Let chat send !goal", description: "Anyone can mark a goal." },
  ] };
  const source = event => "export const scenarios = " + JSON.stringify([
    { id: "item-1", steps: [{ event, expect: [{ path: "score", equals: 1 }] }] },
  ]) + ";";
  scripts.creation.conversation.splice(2, 3,
    { input: button("Cheer"), condition: count, items: [rule("Cheer")], viewerOverlay: false },
    { input: button("Goal"), changes: [{ id: "item-1", ...rule("Goal") }] },
    invalid, invalid);
  scripts.creation.acceptance = [
    { source: source({ type: "custom", name: "game.goal" }) }, question,
    { source: "export const scenarios = [];" }, { source: source({ type: "control", id: "goal", value: true }) },
  ];
  const { report, exitCode } = await executeCase({
    id: "qa-reapprove", inputs: {}, required: ["clarify", "discard", "reapprove", "replay", "reject.stale"],
    run: ({ session, check }) => session("reapprove", scripts, async desktop => {
      const c = conversation(desktop);
      const job = await c.feedback(await c.feedback(await c.start(goal.description), goal.voice), "Use a Cheer button and " + count + ".");
      const { id } = job;
      const settled = () => waitFor(async () => {
        const row = await c.settled(id);
        return !["accepting", "building", "verifying"].includes(row.stage) && row;
      }, { label: "verification", timeout: 45000 });
      await c.approve(job);
      const prompt = await settled();
      check("clarify", prompt.result?.requiresAnswer && !prompt.contract?.approvedAt && prompt.result.review.at(-1).choices[0] === chosen);
      const updated = await c.feedback(prompt, chosen);
      const failed = await c.feedback(updated, "Try this optional edit.");
      await desktop.rpc("creation.keep", { jobId: id, ifUpdatedAt: failed.updatedAt });
      const kept = await c.settled(id);
      check("discard", !kept.error && !kept.result.retryAnswer && kept.contract.revision === 2);
      await c.approve(kept);
      const finished = await settled();
      check("reapprove", finished.stage === "done" && finished.contract.revision === 2);
      await desktop.close();
      const db = new DatabaseSync(join(desktop.profile, "goofs.db"));
      const replay = () => reportOf(runDebug(["qa", "run", "--job", id, "--mode", "reconstructed", "--profile", desktop.profile]));
      try {
        linkCalls(db, finished.result.sessionId, scripts.agent.map(turn => turn.tool_calls));
        const made = replay();
        try {
          check("replay", made?.status === "pass" && made.substitutions.includes("creation.synthetic_custom_input") &&
            made.substitutions.includes("creation.synthetic_invalid_acceptance") && made.checks.some(c => c.id === "repro.approval") &&
            !JSON.stringify(made).includes(chosen), "replay", made?.firstIssue ?? "ok");
        } finally { if (made?.runId) removeEvidence(made); }
        db.prepare(`UPDATE creation_events SET payload_json = json_set(payload_json, '$.revision', 2)
          WHERE job_id = ? AND kind = 'contract_approved' AND json_extract(payload_json, '$.revision') = 1`).run(id);
        const refused = replay();
        try { check("reject.stale", refused?.firstIssue === "approval_revision_mismatch" && !refused.runId); }
        finally { if (refused?.runId) removeEvidence(refused); }
      } finally { db.close(); }
    }),
  });
  try {
    assert(exitCode === 0, "re-approval failed at " + report.firstIssue + " " + (report.errorCode ?? "") +
      " " + JSON.stringify(report.checks.filter(row => row.status !== "pass")));
  } finally { if (report.runId) removeEvidence(report); }
}
async function checkBriefReplay(runDebug, removeEvidence) {
  const scripts = replayGoal();
  scripts.creation.conversation[0].choices = [
    { label: goal.voice, description: "Use your configured voice." },
    { label: "Play my own recording", description: "Use a clip in Configure." },
  ];
  const invalid = { outcome: "not-an-answer" };
  scripts.creation.conversation.splice(2, 0, invalid, invalid);
  const interrupted = { conversation: [...scripts.creation.conversation.slice(0, 4),
    ...scripts.creation.conversation.slice(0, 3), { delayMs: 15000, ...invalid }] };
  const first = scripts.agent[0].tool_calls;
  first.unshift({ tool: "list_files" }, { tool: "list_files", path: "assets" });
  const panel = first.splice(first.findIndex(c => c.path === "panel.tsx"), 1)[0];
  first.push({ ...panel, content: "export default 0;" }, { ...panel, content: "export default 1;" });
  scripts.agent[1].tool_calls.unshift(
    { tool: "edit_file", path: "panel.tsx", old_string: "absent", new_string: "unchanged" },
    { tool: "edit_file", path: "panel.tsx", old_string: "1;", new_string: "'счёт';" }, panel);
  const revise = { tool_calls: [{ tool: "edit_file", file_path: "logic.ts", old_string: "GOAL!", new_string: "BRAVO!" }, ...scripts.agent.at(-1).tool_calls] };
  scripts.creation.conversation.push({ line: "BRAVO!" });
  const { report, exitCode } = await executeCase({
    id: "qa-brief-turns", inputs: {}, required: ["resume", "failed.turn", "replay.delivery", "reject.reordered", "reject.length", "reject.superseded",
      "reject.edit", "reject.observation", "reject.summary", "revised", "replay.revision", "reject.base", "reject.archive", "reject.delivery", "reject.prior"],
    run: ({ session, check }) => session("brief", { agent: [...scripts.agent, revise], creation: interrupted }, async (desktop, restart) => {
      let c = conversation(desktop);
      const ask = async () => c.feedback(await c.start(goal.description), goal.voice, 0);
      const failed = await c.feedback(await ask(), goal.signal);
      const pending = await ask();
      await desktop.rpc("creation.feedback", { jobId: pending.id, ifUpdatedAt: pending.updatedAt, message: goal.signal });
      await waitFor(async () => (await desktop.rpc("creation.events", { jobId: pending.id })).events
        .some(e => e.kind === "interpret_rejected"), { label: "correction in flight", timeout: 5000 });
      await desktop.close();
      writeFileSync(join(desktop.profile, "creation.json"), JSON.stringify({ conversation: scripts.creation.conversation.slice(2) }));
      desktop = await restart();
      c = conversation(desktop);
      check("resume", (await c.settled(pending.id)).stage === "interrupted");
      await desktop.rpc("creation.resume", { jobId: pending.id });
      const dropped = await c.settled(pending.id);
      if (dropped.error?.tag !== "invalid_interpret") throw Object.assign(new Error(), { reason: "missing.retry" });
      const edited = await c.feedback(dropped, "I press the Goal button in Studio. Audio only, please.");
      const answered = await c.feedback(edited, "Where is the button?");
      const ready = await c.feedback(answered, "Change the Studio button label to Goal. Keep GOAL!");
      if (ready.error) throw Object.assign(new Error(),{ reason: "ready." + ready.error.tag });
      await c.approve(ready);
      await waitFor(async () => {
        const job = await c.settled(ready.id);
        return ["failed", "done"].includes(job.stage);
      }, { label: "brief delivery", timeout: 30000 });
      const completed = await c.settled(ready.id);
      if (completed.stage !== "done") throw Object.assign(new Error(),{reason:"delivery." + completed.error?.tag});
      await desktop.rpc("goofs.rename", { goofId: completed.goofId, name: "Announcer in Studio" });
      const message = "Say BRAVO! instead with the same button and voice.";
      const revision = await desktop.rpc("creation.revise", { goofId: completed.goofId, message });
      await c.approve(await c.settled(revision.id));
      const delivered = await waitFor(async () => {
        const job = await c.settled(revision.id);
        return ["done", "failed"].includes(job.stage) && job;
      }, { label: "revision delivery", timeout: 30000 });
      check("revised", delivered.stage === "done" && delivered.result.treeSha256 !== completed.result.treeSha256 &&
        delivered.contract.revision === completed.contract.revision + 1);
      await desktop.close();
      const sessionDb = new DatabaseSync(join(desktop.profile, "goofs.db"));
      let basePin;
      try {
        basePin = JSON.parse(sessionDb.prepare("SELECT request_json FROM creation_jobs WHERE id = ?").get(revision.id).request_json).baseTree;
        linkCalls(sessionDb, completed.result.sessionId, scripts.agent.map(turn => turn.tool_calls));
        linkCalls(sessionDb, delivered.result.sessionId, [revise.tool_calls]);
      } finally { sessionDb.close(); }
      function checkReplay(id, key, verify) {
        const result = runDebug(["qa", "run", "--job", id, "--mode", "reconstructed", "--profile", desktop.profile]);
        const made = reportOf(result);
        try {
          if (!verify(made)) throw Object.assign(new Error(), { reason: key + " " + state(made, result) });
          check(key, !JSON.stringify(made).includes(goal.signal));
        } finally { if (made?.runId) removeEvidence(made); }
      }
      checkReplay(revision.id, "replay.revision", r => r?.status === "pass" &&
        r.substitutions.includes("creation.base_from_accepted_candidate") && r.substitutions.includes("creation.renamed_manifest_from_backup") &&
        r.substitutions.includes("agent.edit_from_linked_call") &&
        r.checks.some(c => c.id === "repro.delivery"));
      const backups = join(desktop.profile, "backups", "goofs", completed.goofId);
      const old = readdirSync(backups).find(name => name.endsWith(basePin.slice(0, 12)));
      const archive = join(backups, old, "goof.json");
      const bytes = readFileSync(archive);
      try {
        writeFileSync(archive, Buffer.concat([bytes, Buffer.from("\n")]));
        checkReplay(revision.id, "reject.archive", r => r?.firstIssue === "base_changed" && !r.runId);
      } finally { writeFileSync(archive, bytes); }
      const prior = join(desktop.profile, "candidates", completed.goofId, completed.result.candidateId, "source", "logic.ts");
      const source = readFileSync(prior);
      try {
        writeFileSync(prior, Buffer.concat([source, Buffer.from("\n")]));
        checkReplay(revision.id, "reject.base", r => r?.firstIssue === "base_changed" && !r.runId);
      } finally { writeFileSync(prior, source); }
      checkReplay(failed.id, "failed.turn", r => r?.status === "pass" &&
        r.substitutions.includes("creation.synthetic_invalid_contribution"));
      checkReplay(ready.id, "replay.delivery", r => r?.status === "pass" &&
        r.substitutions.includes("creation.interrupted_attempt_omitted") &&
        r.substitutions.includes("creation.host_examples") && r.substitutions.includes("agent.operation_from_receipt") &&
        r.substitutions.includes("creation.synthetic_discarded_reply") && r.substitutions.includes("agent.write_from_linked_call") &&
        r.checks.some(c => c.id === "repro.delivery"));
      const db = new DatabaseSync(join(desktop.profile, "goofs.db"));
      try {
        const batches = scripts.agent.map(turn => turn.tool_calls);
        const changedEdit = structuredClone(batches);
        changedEdit[1][1].new_string = "2;";
        linkCalls(db, completed.result.sessionId, changedEdit);
        checkReplay(ready.id, "reject.edit", r => r?.firstIssue === "tool_receipt_mismatch" && !r.runId);
        const changedWrites = structuredClone(batches);
        changedWrites[0].at(-2).content = "export default 2;";
        linkCalls(db, completed.result.sessionId, changedWrites);
        checkReplay(ready.id, "reject.superseded", r => r?.firstIssue === "write_digest_mismatch" && !r.runId);
        linkCalls(db, completed.result.sessionId, batches);
        const reply = db.prepare("SELECT seq, payload_json FROM creation_events WHERE job_id = ? AND kind = 'reply_submitted' ORDER BY seq LIMIT 1").get(ready.id);
        const update = db.prepare("UPDATE creation_events SET payload_json = ? WHERE job_id = ? AND seq = ?");
        update.run(JSON.stringify({ ...JSON.parse(reply.payload_json), messageChars: 42 }), ready.id, reply.seq);
        checkReplay(ready.id, "reject.length", r => r?.firstIssue === "conversation_receipt_mismatch" && !r.runId);
        update.run(reply.payload_json, ready.id, reply.seq);
        const delivery = db.prepare("SELECT seq, payload_json FROM creation_events WHERE job_id = ? AND kind = 'delivered'").get(ready.id);
        update.run(JSON.stringify({ ...JSON.parse(delivery.payload_json), candidateId: delivered.result.candidateId }), ready.id, delivery.seq);
        checkReplay(ready.id, "reject.delivery", r => r?.firstIssue === "delivery_receipt_mismatch" && !r.runId);
        checkReplay(revision.id, "reject.prior", r => r?.firstIssue === "base_candidate_missing" && !r.runId);
        update.run(delivery.payload_json, ready.id, delivery.seq);
        const verification = db.prepare("SELECT seq, payload_json FROM creation_events WHERE job_id = ? AND kind = 'verification' ORDER BY seq LIMIT 1").get(ready.id);
        const round = JSON.parse(verification.payload_json);
        round.observations[0].calls += 1;
        update.run(JSON.stringify(round), ready.id, verification.seq);
        checkReplay(ready.id, "reject.observation", r => r?.firstIssue === "repro.verifier");
        update.run(verification.payload_json, ready.id, verification.seq);
        const storedPlan = db.prepare("SELECT contract_json FROM creation_jobs WHERE id = ?").get(ready.id);
        const setPlan = db.prepare("UPDATE creation_jobs SET contract_json = ? WHERE id = ?");
        setPlan.run(JSON.stringify({ ...JSON.parse(storedPlan.contract_json), cardDescription: "A different promise." }), ready.id);
        checkReplay(ready.id, "reject.summary", r => r?.firstIssue === "repro.contract");
        setPlan.run(storedPlan.contract_json, ready.id);
        const receipt = db.prepare("SELECT result_json FROM creation_jobs WHERE id = ?").get(ready.id);
        const changed = JSON.parse(receipt.result_json);
        changed.briefTurns.reverse();
        db.prepare("UPDATE creation_jobs SET result_json = ? WHERE id = ?").run(JSON.stringify(changed), ready.id);
      } finally { db.close(); }
      checkReplay(ready.id, "reject.reordered", r => r?.status === "blocked" && r.firstIssue === "conversation_receipt_mismatch");
    }),
  });
  try { assert(exitCode === 0, "conversation receipts: " + report.firstIssue + " " + (report.errorCode ?? "")); }
  finally { if (report.runId) removeEvidence(report); }
}

export async function checkRevisionHistory({ runDebug, removeEvidence }) {
  await checkFailedTurn(runDebug, removeEvidence);
  await checkBriefReplay(runDebug, removeEvidence);
  await checkReapproval(runDebug, removeEvidence);
  const creation = structuredClone(phrase.creation);
  const selected = "Match a chat message";
  const choice = "Use a countdown";
  const edited = choice + " of five seconds";
  creation.interpret[0].cardDescription = "A matching chat message starts the countdown.";
  creation.interpret[0].expectPrompt = [selected, edited];
  creation.interpret.unshift(
    { outcome: "brainstorm", reply: "What starts the game?", choices: [{label: selected, description: "Use the phrase from chat."}, {label: "Press a button", description: "Start the timer from Studio."}] },
    { outcome: "brainstorm", reply: "How should the game end?", choices: ["Immediately", choice], expectPrompt: [selected] },
  );
  const agent = structuredClone(phrase.agent);
  agent[1].tool_calls[0].content = "export const broken = ;";
  agent.push({ tool_calls: [agent[1].tool_calls[1]] });
  const writes = agent[0].tool_calls;
  const finish = writes.pop();
  agent.splice(1, 0, { tool_calls: [finish] });
  const required = ["base.created", "revision.failed", "inspect.base", "inspect.revision", "reconstruct.revision", "reconstruct.base",
    "batch.split", "batch.merged", "finish.summary", "finish.caveats", "finish.default",
    "base.changed", "receipt.missing", "reply.missing", "write.changed", "write.unlinked"];
  const { report, exitCode } = await executeCase({
    id: "qa-revision", inputs: {}, required,
    run: ({ session, check }) => session("revision", { creation, agent }, async (desktop) => {
      const create = async () => {
        await desktop.rpc("ui.start");
        await desktop.rpc("ui.setInput", { key: "dashboard.prompt", value: phrase.basePrompt });
        await desktop.rpc("ui.click", { target: "Send idea" });
        const job = await waitFor(async () => {
          const snap = await desktop.rpc("ui.snapshot", { waitMs: 100 });
          return snap.creation.find(row => row.stage === "brainstorming");
        }, { timeout: 15000, label: "brainstorm" });
        await desktop.rpc("ui.click", { target: "role:radio:" + selected });
        await desktop.rpc("ui.click", { target: "role:button:Send answer" });
        await waitFor(async () => (await desktop.rpc("ui.snapshot", { waitMs: 100 })).elements.some(e => e.role === "radio" && e.name === choice),
          { timeout: 15000, label: "second brainstorm" });
        await desktop.rpc("ui.click", { target: "role:radio:Something else" });
        await desktop.rpc("ui.setInput", { key: "creation.feedback." + job.id, value: edited });
        await desktop.rpc("ui.click", { target: "role:button:Send answer" });
        return job;
      };
      const build = async (job) => {
        const get = () => desktop.rpc("creation.get", { jobId: job.id });
        await waitFor(async () => (await get()).stage === "awaiting_contract", { timeout: 15000, label: "contract" });
        await desktop.rpc("creation.approve", { jobId: job.id });
        return waitFor(async () => {
          const current = await get();
          return ["done", "failed"].includes(current.stage) ? current : null;
        }, { timeout: 35000, label: "build result" });
      };
      const cli = (args) => { const result = runDebug(args); return { result, report: reportOf(result) }; };
      const inspect = (job, id) => {
        const { result, report: inspected } = cli(["qa", "inspect", "--job", job.id, "--profile", desktop.profile]);
        check(id, result.status === 0 && inspected?.status === "pass" && inspected.jobId === job.id && inspected.reasons?.length === 0, "inspect pass", state(inspected, result));
      };
      const reconstruct = (job, id, concerns = () => true) => {
        const { result, report: made } = cli(["qa", "run", "--job", job.id, "--mode", "reconstructed", "--profile", desktop.profile]);
        try {
          check(id, result.status === 0 && made?.mode === "reconstructed" && made.status === "pass" &&
            made.firstIssue === null && made.substitutions?.length > 0 && concerns(made), "reconstructed pass", state(made, result));
        } finally { if (made?.runId) removeEvidence(made); }
      };

      const base = await build(await create());
      const revision = await build(await desktop.rpc("creation.revise", { goofId: base.result.goofId, message: phrase.revisionPrompt }));
      await desktop.close();
      check("base.created", base.stage === "done", "done", base.stage);
      // The broken view fails verification twice, so the revision ends stuck.
      check("revision.failed", revision.stage === "failed" && revision.error?.tag === "stuck", "failed/stuck", revision.stage + "/" + (revision.error?.tag ?? "none"));
      inspect(revision, "inspect.revision");
      reconstruct(revision, "reconstruct.revision");

      const refuse = (job, id, reason) => {
        const { result, report } = cli(["qa", "run", "--job", job.id, "--mode", "reconstructed", "--profile", desktop.profile]);
        try {
          check(id, result.status === 2 && report?.status === "blocked" && report.firstIssue === reason && report.reasons?.[0] === reason &&
            report.fidelity?.reconstruction === "blocked" && report.checks?.length === 0 &&
            !report.runId && !report.evidenceDir && !report.effects,
            "blocked before execution", state(report, result));
        } finally { if (report?.runId) removeEvidence(report); }
      };
      const db = new DatabaseSync(join(desktop.profile, "goofs.db"));
      try {
        refuse(base, "write.unlinked", "write_digest_mismatch");
        const link = (...batches) => linkCalls(db, base.result.sessionId, batches);
        link(writes.slice(0, 2), writes.slice(2), [finish]);
        refuse(base, "batch.split", "tool_receipt_mismatch");
        link([...writes, finish]);
        refuse(base, "batch.merged", "tool_receipt_mismatch");
        link(writes, [{ ...finish, summary: "different summary" }]);
        refuse(base, "finish.summary", "tool_receipt_mismatch");
        link(writes, [{ ...finish, caveats: ["different caveat"] }]);
        refuse(base, "finish.caveats", "tool_receipt_mismatch");
        link(writes, [{ tool: "finish", summary: finish.summary }]);
        inspect(base, "finish.default");
        link(writes, [finish]);
        inspect(base, "inspect.base");
        const checkpoints = ["repro.review", "repro.approval", "repro.writes", "repro.candidate", "repro.delivery", "repro.running"];
        reconstruct(base, "reconstruct.base", made => made.substitutions.includes("agent.write_from_linked_call") &&
          ![selected, edited].some(text => JSON.stringify(made).includes(text)) &&
          checkpoints.every(id => made.checks.some(entry => entry.id === id && entry.status === "pass")));
        link([{ ...writes[0], content: "{}" }, ...writes.slice(1)], [finish]);
        refuse(base, "write.changed", "write_digest_mismatch");
        link(writes, [finish]);
        db.prepare("UPDATE creation_jobs SET result_json = json_remove(result_json, '$.review[2]') WHERE id = ?").run(base.id);
        refuse(base, "reply.missing", "review_history_mismatch");
        db.prepare("UPDATE creation_jobs SET result_json = ? WHERE id = ?").run(JSON.stringify(base.result), base.id);
        db.prepare("DELETE FROM session_messages WHERE rowid = (SELECT rowid FROM session_messages WHERE session_id = ? AND role = 'tool' ORDER BY rowid LIMIT 1)")
          .run(base.result.sessionId);
        refuse(base, "receipt.missing", "tool_receipt_mismatch");
      } finally { db.close(); }

      const logic = join(desktop.profile, "workspace", "goofs", base.result.goofId, "logic.ts");
      writeFileSync(logic, readFileSync(logic, "utf8") + "\n// qa changed base\n");
      refuse(revision, "base.changed", "base_changed");
    }),
  });
  try {
    assert(exitCode === 0 && report.status === "pass", "qa revision history failed at " + report.firstIssue + " " +
      (report.checks ?? []).filter((entry) => entry.status !== "pass").map((entry) => entry.id + "=" + entry.status + "(" + (entry.actual ?? "") + ")").join(","));
  } finally { if (report.runId) removeEvidence(report); }
}

function localRunDebug(args, options = {}) {
  return spawnSync(process.execPath, [join(repoRoot, "scripts", "debug.mjs"), ...args], {
    cwd: repoRoot, encoding: "utf8", timeout: options.timeout ?? 600000,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    maxBuffer: 10 * 1024 * 1024,
  });
}

function localRemoveEvidence(report) {
  assert(/^goofs-qa-[a-zA-Z0-9]{6}$/.test(report.runId), "the QA run owns its output directory");
  const root = existsSync("/tmp/opencode") ? "/tmp/opencode" : "/tmp";
  const dir = join(root, report.runId);
  assert(report.evidenceDir === dir, "only clean up this QA run");
  rmSync(dir, { recursive: true, force: true });
}

export default async function run() {
  await checkRevisionHistory({ runDebug: localRunDebug, removeEvidence: localRemoveEvidence });
}
