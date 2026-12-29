// QA case: a stuck revision reconstructs from its pinned base; a changed base blocks first.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { executeCase } from "../../scripts/debug/qa/run.mjs";
import * as phrase from "../../scripts/debug/scenarios/qa/phrase-revision.mjs";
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
    insert.run("builder-" + turn, session, time++, JSON.stringify(calls));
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

export async function checkRevisionHistory({ runDebug, removeEvidence }) {
  await checkFailedTurn(runDebug, removeEvidence);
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
