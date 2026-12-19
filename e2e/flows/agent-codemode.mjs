import { existsSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { startDesktop } from "../lib/desktop.mjs";
import { assert, assertEqual, expectRpcError, tempDir, waitFor } from "../lib/util.mjs";

function isMissing(error) {
  return !!error && (error.code === "io_error" || error.code === "not_found");
}

function lastAssistant(session) {
  const assistant = session.messages.filter((message) => message.role === "assistant");
  return assistant[assistant.length - 1]?.content ?? "";
}

export default async function run() {
  const profile = tempDir("goofs-e2e-agent-");
  let desktop = await startDesktop({ profile });
  try {
    const restartCreated = await desktop.rpc("agent.session.create", { kind: "app", title: "scripted approval restart" });
    const restartPending = await desktop.rpc("agent.session.message", {
      sessionId: restartCreated.id,
      content: 'tool {"tool":"write_file","path":"restart-note.txt","content":"restart-safe"}',
    });
    assert(restartPending.status === "waiting_approval" && restartPending.pending.length === 1, "scripted write asks for approval before restart");
    const restartApprovalId = restartPending.pending[0].id;
    await desktop.close({ keepProfile: true });
    desktop = await startDesktop({ profile });

    const firstResume = await desktop.rpc("agent.session.resume", { sessionId: restartCreated.id });
    assert(firstResume.status === "waiting_approval", "first resume after restart still waits for scripted approval");
    assertEqual(firstResume.pending.map((approval) => approval.id), [restartApprovalId], "first resume keeps the same one pending approval");
    const secondResume = await desktop.rpc("agent.session.resume", { sessionId: restartCreated.id });
    assert(secondResume.status === "waiting_approval", "second resume after restart still waits for scripted approval");
    assertEqual(secondResume.pending.map((approval) => approval.id), [restartApprovalId], "second resume keeps the same one pending approval");
    assert(isMissing(await desktop.rpc("agent.workspace.read", { path: "restart-note.txt" }).then(() => null, (error) => error)), "scripted pending write has not touched the workspace before allow");
    const restartDecided = await desktop.rpc("agent.approvals.decide", { approvalId: restartApprovalId, decision: "allow", decidedBy: "tester" });
    assert(restartDecided.status === "completed", "allowing the recovered scripted approval completes the turn");
    assertEqual((await desktop.rpc("agent.workspace.read", { path: "restart-note.txt" })).content, "restart-safe", "recovered scripted approval writes exact contents");
    assertEqual((await desktop.rpc("agent.approvals.list", { sessionId: restartCreated.id })).length, 0, "no pending approval remains after allowing once");
    const toolResultsAfterAllow = (await desktop.rpc("agent.session.get", { sessionId: restartCreated.id })).messages
      .filter((message) => message.role === "tool" && message.content.includes("restart-note.txt")).length;
    assertEqual(toolResultsAfterAllow, 1, "recovered scripted approval records one tool result");
    await desktop.rpc("agent.session.resume", { sessionId: restartCreated.id });
    const toolResultsAfterResume = (await desktop.rpc("agent.session.get", { sessionId: restartCreated.id })).messages
      .filter((message) => message.role === "tool" && message.content.includes("restart-note.txt")).length;
    assertEqual(toolResultsAfterResume, 1, "a further resume does not duplicate the scripted tool result");
    assertEqual((await desktop.rpc("agent.approvals.list", { sessionId: restartCreated.id })).length, 0, "a further resume leaves no pending approval");
    assertEqual((await desktop.rpc("agent.workspace.read", { path: "restart-note.txt" })).content, "restart-safe", "a further resume keeps the exact written contents");

    const created = await desktop.rpc("agent.session.create", { kind: "app", title: "approval flow" });
    assert(created.id && created.status === "idle" && created.kind === "app", "agent session is created idle");
    const approveTurn = await desktop.rpc("agent.session.message", {
      sessionId: created.id,
      content: 'tool {"tool":"write_file","path":"note.txt","content":"hello"}',
    });
    assert(approveTurn.status === "waiting_approval" && approveTurn.pending.length === 1, "a write asks for approval");
    const pendingWrite = approveTurn.pending[0];
    assert(pendingWrite.action === "workspace.write" && pendingWrite.resource === "note.txt" && pendingWrite.workspace_digest, "pending approval names action, resource and workspace digest");
    const resumed = await desktop.rpc("agent.session.resume", { sessionId: created.id });
    assertEqual(resumed.pending.map(p => p.id), [pendingWrite.id], "resuming preserves exactly the original approval");
    const beforeApprove = await desktop.rpc("agent.workspace.read", { path: "note.txt" }).then(() => null, (error) => error);
    assert(isMissing(beforeApprove), "a pending write has not touched the workspace");
    const decided = await desktop.rpc("agent.approvals.decide", { approvalId: pendingWrite.id, decision: "allow", decidedBy: "tester" });
    assert(decided.status === "completed", "approving a write completes the turn");
    assertEqual((await desktop.rpc("agent.workspace.read", { path: "note.txt" })).content, "hello", "approved write lands in the workspace");
    const decideAgain = await desktop.rpc("agent.approvals.decide", { approvalId: pendingWrite.id, decision: "allow" }).then(() => null, (error) => error);
    assert(decideAgain && decideAgain.code === "not_found", "an approval decision is consumed once");

    const denyTurn = await desktop.rpc("agent.session.message", {
      sessionId: created.id,
      content: 'tool {"tool":"write_file","path":"denied.txt","content":"no"}',
    });
    assert(denyTurn.status === "waiting_approval", "second write waits for approval");
    const denied = await desktop.rpc("agent.approvals.decide", { approvalId: denyTurn.pending[0].id, decision: "deny", decidedBy: "tester" });
    assert(denied.status === "completed", "denying a write finishes the turn");
    const deniedRead = await desktop.rpc("agent.workspace.read", { path: "denied.txt" }).then(() => null, (error) => error);
    assert(isMissing(deniedRead), "denied write never touched the workspace");
    const deniedSession = await desktop.rpc("agent.session.get", { sessionId: created.id });
    assert(deniedSession.messages.some((message) => message.role === "tool" && message.content.includes("denied")), "the transcript records the denial");

    const confinement = [
      ["../outside.txt", ["invalid_path"]],
      ["/etc/passwd", ["invalid_path"]],
      ["secrets.json", ["path_denied"]],
      ["goofs.db", ["path_denied"]],
      ["state/instance.json", ["path_denied"]],
      ["snapshots/x.json", ["path_denied"]],
    ];
    for (const [path, tags] of confinement) {
      const readError = await desktop.rpc("agent.workspace.read", { path }).then(() => null, (error) => error);
      assert(readError && tags.includes(readError.code), "workspace read denies " + path + " with " + tags.join("/") + " (got " + readError?.code + ")");
    }
    symlinkSync("/etc", join(profile, "workspace", "link"));
    const linkError = await desktop.rpc("agent.workspace.read", { path: "link/passwd" }).then(() => null, (error) => error);
    assert(linkError && ["symlink_not_allowed", "path_denied"].includes(linkError.code), "a symlink cannot escape the workspace");
    const applyError = await expectRpcError(desktop.rpc("agent.workspace.apply", {
      tool: { tool: "read_file", path: "../outside.txt" },
    }), "invalid_path");
    assert(applyError.code === "invalid_path", "workspace.apply rejects traversal");
    const writeEscape = await desktop.rpc("agent.workspace.write", { path: "../escaped.txt", content: "x" }).then(() => null, (error) => error);
    assert(writeEscape && writeEscape.code === "invalid_path" && !existsSync(join(profile, "workspace", "escaped.txt")), "workspace write cannot escape root");

    await desktop.rpc("agent.workspace.write", { path: "edit.txt", content: "A" });
    await desktop.rpc("agent.workspace.write", { path: "edit.txt", content: "B" });
    const diff = await desktop.rpc("agent.workspace.diff", { path: "edit.txt" });
    assert(diff.changed === true && diff.added.includes("B") && diff.removed.includes("A"), "workspace diff compares the snapshot with disk");
    const undo = await desktop.rpc("agent.workspace.undo", { path: "edit.txt" });
    assert(undo.restored === true, "workspace undo restores the previous snapshot");
    assertEqual((await desktop.rpc("agent.workspace.read", { path: "edit.txt" })).content, "A", "undo restores the earlier content");

    const queueSession = await desktop.rpc("agent.session.create", { kind: "app", title: "queue" });
    const queuePending = await desktop.rpc("agent.session.message", {
      sessionId: queueSession.id,
      content: 'tool {"tool":"write_file","path":"queued.txt","content":"Q"}',
    });
    assert(queuePending.status === "waiting_approval", "queue test starts waiting");
    const queued = await desktop.rpc("agent.session.queue", { sessionId: queueSession.id, content: "say queued reply" });
    assert(queued.id && queued.content === "say queued reply", "queue stores a message");
    assert((await desktop.rpc("agent.session.get", { sessionId: queueSession.id })).status === "waiting_approval", "queueing does not bypass approval");
    const flushed = await desktop.rpc("agent.approvals.decide", { approvalId: queuePending.pending[0].id, decision: "allow" });
    assert(flushed.status === "completed" && lastAssistant(await desktop.rpc("agent.session.get", { sessionId: queueSession.id })) === "queued reply", "the queued message runs after approval");
    assertEqual((await desktop.rpc("agent.workspace.read", { path: "queued.txt" })).content, "Q", "approval and queued turn both completed");

    const cancelSession = await desktop.rpc("agent.session.create", { kind: "app", title: "cancel" });
    const cancelPending = await desktop.rpc("agent.session.message", {
      sessionId: cancelSession.id,
      content: 'tool {"tool":"write_file","path":"cancelled.txt","content":"C"}',
    });
    await desktop.rpc("agent.session.queue", { sessionId: cancelSession.id, content: "say never" });
    const cancelled = await desktop.rpc("agent.session.cancel", { sessionId: cancelSession.id });
    assert(cancelled === "cancelled" || cancelled?.status === "cancelled", "cancel_session marks the session cancelled");
    assert((await desktop.rpc("agent.approvals.list", { sessionId: cancelSession.id })).length === 0, "cancel clears pending approvals");
    const afterCancel = await desktop.rpc("agent.session.message", { sessionId: cancelSession.id, content: "say after cancel" });
    assert(afterCancel.status === "completed" && lastAssistant(await desktop.rpc("agent.session.get", { sessionId: cancelSession.id })) === "after cancel", "a cancelled session accepts a fresh message");
    const cancelledRead = await desktop.rpc("agent.workspace.read", { path: "cancelled.txt" }).then(() => null, (error) => error);
    assert(isMissing(cancelledRead), "cancelled approval never wrote a file");
    assert(!(await desktop.rpc("agent.session.get", { sessionId: cancelSession.id })).messages.some((message) => message.content === "never"), "cancel drops the queued message");

    const steerSession = await desktop.rpc("agent.session.create", { kind: "app", title: "steer" });
    const steer = await desktop.rpc("agent.session.steer", { sessionId: steerSession.id, content: "say steered reply" });
    assert(steer.steered === true, "steer_session accepts guidance");
    const steeredTurn = await desktop.rpc("agent.session.message", { sessionId: steerSession.id, content: "say original reply" });
    assert(steeredTurn.status === "completed", "the next message completes with the steer");
    assertEqual(lastAssistant(await desktop.rpc("agent.session.get", { sessionId: steerSession.id })), "steered reply", "steer guides the next model call");

    const codemodeSession = await desktop.rpc("agent.session.create", { kind: "codemode", title: "codemode restart" });
    const codemode = await desktop.rpc("agent.codemode.start", {
      sessionId: codemodeSession.id,
      program: 'log("begin"); const written = await writeFile("c1.txt", "one"); return written;',
    });
    assert(codemode.status === "awaiting_approval" && codemode.session_id === codemodeSession.id, "codemode suspends on an ask-rule tool");
    const pendingBeforeRestart = await desktop.rpc("agent.approvals.list", { sessionId: codemodeSession.id });
    assert(pendingBeforeRestart.length === 1 && pendingBeforeRestart[0].codemode_id === codemode.id, "the codemode pending call is recorded");
    assert(pendingBeforeRestart[0].action === "workspace.write" && pendingBeforeRestart[0].resource === "c1.txt", "codemode approval binds action and resource");
    const digestBeforeRestart = pendingBeforeRestart[0].workspace_digest;
    assert(/^[0-9a-f]{64}$/.test(digestBeforeRestart), "the approval binds a workspace digest");
    assert(isMissing(await desktop.rpc("agent.workspace.read", { path: "c1.txt" }).then(() => null, (error) => error)), "suspended codemode has not written yet");

    await desktop.close({ keepProfile: true });
    desktop = await startDesktop({ profile });
    const afterRestartSession = await desktop.rpc("agent.session.get", { sessionId: codemodeSession.id });
    assert(afterRestartSession.status === "waiting_approval", "the waiting session survives a desktop restart");
    const pendingAfterRestart = await desktop.rpc("agent.approvals.list", { sessionId: codemodeSession.id });
    assertEqual(pendingAfterRestart.length, 1, "the pending approval survives a desktop restart");
    assertEqual(pendingAfterRestart[0].workspace_digest, digestBeforeRestart, "the persisted approval keeps its workspace digest");
    const batchesAfterRestart = await desktop.rpc("agent.codemode.list", { sessionId: codemodeSession.id });
    assert(batchesAfterRestart.some((batch) => batch.id === codemode.id && batch.status === "awaiting_approval"), "the codemode snapshot survives restart");

    await desktop.rpc("agent.workspace.write", { path: "other.txt", content: "changed workspace" });
    const staleApproval = await desktop.rpc("agent.codemode.approve", { codemodeId: codemode.id, decision: "allow", decidedBy: "tester" });
    assert(staleApproval.status === "awaiting_approval", "changed workspace requires a fresh approval");
    assert(isMissing(await desktop.rpc("agent.workspace.read", { path: "c1.txt" }).then(() => null, (error) => error)), "stale approval fails closed without running the tool");
    const freshPending = await desktop.rpc("agent.approvals.list", { sessionId: codemodeSession.id });
    assert(freshPending.length === 1 && freshPending[0].workspace_digest !== digestBeforeRestart, "the fresh approval carries the new workspace digest");
    const approvedResume = await desktop.rpc("agent.codemode.approve", { codemodeId: codemode.id, decision: "allow", decidedBy: "tester" });
    assert(approvedResume.status === "completed", "fresh approval resumes and completes the codemode batch");
    assertEqual((await desktop.rpc("agent.workspace.read", { path: "c1.txt" })).content, "one", "resumed codemode writes the file");
    const completedSession = await desktop.rpc("agent.session.get", { sessionId: codemodeSession.id });
    assert(completedSession.status === "completed", "the session completes after codemode");
    assert(completedSession.messages.some((message) => message.role === "tool" && message.content.includes("c1.txt")), "the transcript records the completed codemode call");
    const replayApprove = await desktop.rpc("agent.codemode.approve", { codemodeId: codemode.id, decision: "allow" }).then(() => null, (error) => error);
    assert(replayApprove && replayApprove.code === "nothing_to_resume", "an approved codemode batch cannot be approved twice");

    const completedSessionId = (await desktop.rpc("agent.session.create", { kind: "app", title: "completed snapshot" })).id;
    const completedBatch = await desktop.rpc("agent.codemode.start", {
      sessionId: completedSessionId,
      program: 'await writeFile("done.txt", "done"); return "finished";',
    });
    const completedPending = await desktop.rpc("agent.approvals.list", { sessionId: completedSessionId });
    await desktop.rpc("agent.codemode.approve", { codemodeId: completedBatch.id, decision: "allow" });
    assertEqual((await desktop.rpc("agent.workspace.read", { path: "done.txt" })).content, "done", "completed batch ran its write");
    assert(completedPending.length === 1, "completed snapshot started as a pending call");

    const transcriptSession = await desktop.rpc("agent.session.create", { kind: "app", title: "expiry" });
    await desktop.rpc("agent.session.message", { sessionId: transcriptSession.id, content: "say transcript-kept" });

    const expiredBuildSession = await desktop.rpc("agent.session.create", { kind: "codemode", title: "expire build" });
    const expiredBuild = await desktop.rpc("agent.codemode.start", {
      sessionId: expiredBuildSession.id,
      program: 'await writeFile("expired-build.txt", "never"); return "never";',
    });
    assert(expiredBuild.status === "awaiting_approval", "build-expiry batch suspends");
    const expiredContractSession = await desktop.rpc("agent.session.create", { kind: "codemode", title: "expire contract" });
    const expiredContract = await desktop.rpc("agent.codemode.start", {
      sessionId: expiredContractSession.id,
      program: 'await writeFile("expired-contract.txt", "never"); return "never";',
    });
    assert(expiredContract.status === "awaiting_approval", "contract-expiry batch suspends");

    await desktop.close({ keepProfile: true });
    const db = new DatabaseSync(join(profile, "goofs.db"));
    try {
      for (const [sessionId, batchId, mutate] of [
        [expiredBuildSession.id, expiredBuild.id, (envelope) => { envelope.build = "old-build-stamp"; }],
        [expiredContractSession.id, expiredContract.id, (envelope) => { envelope.tool_contract = 0; }],
      ]) {
        const rows = db.prepare("SELECT id, label, files_json FROM codemode_snapshots WHERE session_id = ?").all(sessionId);
        let updated = 0;
        for (const row of rows) {
          if (!row.label.includes(batchId)) continue;
          const record = JSON.parse(row.files_json);
          mutate(record.envelope);
          db.prepare("UPDATE codemode_snapshots SET files_json = ? WHERE id = ?").run(JSON.stringify(record), row.id);
          updated += 1;
        }
        assert(updated >= 1, "mutated the pending snapshot for " + batchId);
      }
      const callsRow = db.prepare("SELECT files_json FROM codemode_snapshots WHERE session_id = ? ORDER BY created_at DESC, label DESC LIMIT 1").get(codemodeSession.id);
      const completedRecord = JSON.parse(callsRow.files_json);
      assert(completedRecord.envelope.calls.length === 1, "the approved codemode call ran exactly once");
      const doneSnapshots = db.prepare("SELECT COUNT(*) AS count FROM workspace_snapshots WHERE path = ?").get("c1.txt");
      assert(doneSnapshots.count === 1, "c1.txt was snapshotted exactly once");
    } finally {
      db.close();
    }
    desktop = await startDesktop({ profile });

    const buildExpiredList = await desktop.rpc("agent.codemode.list", { sessionId: expiredBuildSession.id });
    assert(buildExpiredList.length === 1 && buildExpiredList[0].status === "expired", "a changed build stamp expires the pending snapshot");
    const contractExpiredList = await desktop.rpc("agent.codemode.list", { sessionId: expiredContractSession.id });
    assert(contractExpiredList.length === 1 && contractExpiredList[0].status === "expired", "a changed tool contract expires the pending snapshot");
    assert((await desktop.rpc("agent.approvals.list", { sessionId: expiredBuildSession.id })).length === 0, "expired build snapshot dismisses pending approvals");
    assert((await desktop.rpc("agent.approvals.list", { sessionId: expiredContractSession.id })).length === 0, "expired contract snapshot dismisses pending approvals");
    const expiredApprove = await desktop.rpc("agent.codemode.approve", { codemodeId: expiredBuild.id, decision: "allow" }).then(() => null, (error) => error);
    assert(expiredApprove && expiredApprove.code === "codemode_expired", "an expired codemode batch refuses to resume");
    for (const path of ["expired-build.txt", "expired-contract.txt"]) {
      const missing = await desktop.rpc("agent.workspace.read", { path }).then(() => null, (error) => error);
      assert(isMissing(missing), "expired codemode did not run " + path);
    }
    const keptSession = await desktop.rpc("agent.session.get", { sessionId: transcriptSession.id });
    assert(lastAssistant(keptSession) === "transcript-kept", "transcript survives the update invalidation");
    const expiredSession = await desktop.rpc("agent.session.get", { sessionId: expiredBuildSession.id });
    assert(expiredSession.messages.some((message) => message.role === "system" && message.content.includes("expired")), "the transcript records the expired snapshot");
    const completedList = await desktop.rpc("agent.codemode.list", { sessionId: completedSessionId });
    assert(completedList.length === 1 && completedList[0].status === "completed", "completed snapshots stay completed after an update");
    assertEqual((await desktop.rpc("agent.workspace.read", { path: "done.txt" })).content, "done", "completed workspace state is kept");

    const nativeRecovered = await desktop.rpc("agent.session.create", { kind: "app", title: "native checkpoint recovered" });
    const nativeUncertain = await desktop.rpc("agent.session.create", { kind: "app", title: "native checkpoint uncertain" });
    const nativeFinish = await desktop.rpc("agent.session.create", { kind: "app", title: "native finish recovered" });
    const finishSummary = "seeded finish summary";
    const finishCaveats = ["first caveat", "second caveat"];
    await desktop.rpc("agent.workspace.write", { path: "native-first.txt", content: "first" });
    await desktop.rpc("agent.workspace.write", { path: "native-second.txt", content: "second" });

    await desktop.close({ keepProfile: true });
    const finalDb = new DatabaseSync(join(profile, "goofs.db"), { readOnly: true });
    try {
      const rows = finalDb.prepare("SELECT COUNT(*) AS count FROM workspace_snapshots WHERE path = ?").get("done.txt");
      assert(rows.count >= 1, "completed workspace snapshots are kept in storage");
      const codemodeRows = finalDb.prepare("SELECT label, files_json FROM codemode_snapshots WHERE session_id = ?").all(completedSessionId);
      assert(codemodeRows.some((row) => JSON.parse(row.files_json).status === "completed"), "completed codemode snapshots are kept in storage");
    } finally {
      finalDb.close();
    }

    const seedDb = new DatabaseSync(join(profile, "goofs.db"));
    try {
      const now = Date.now();
      const insertSetting = seedDb.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
      const insertMessage = seedDb.prepare("INSERT INTO session_messages (id, session_id, role, content, created_at, calls_json, call_id) VALUES (?, ?, ?, ?, ?, ?, ?)");
      const batch = [
        { tool: "read_file", path: "native-first.txt" },
        { tool: "read_file", path: "native-second.txt" },
      ];
      const seedCheckpoint = (session, prefix, withResult) => {
        const calls = [
          { id: prefix + "-1", name: "read_file", arguments: { tool: "read_file", path: "native-first.txt" } },
          { id: prefix + "-2", name: "read_file", arguments: { tool: "read_file", path: "native-second.txt" } },
        ];
        insertMessage.run(prefix + "-user", session.id, "user", "read both", now, null, null);
        insertMessage.run(prefix + "-assistant", session.id, "assistant", "", now + 1, JSON.stringify(calls), null);
        if (withResult) insertMessage.run(prefix + "-result", session.id, "tool", JSON.stringify({ tool: "read_file", resource: "native-first.txt", ok: true, value: { content: "first" } }), now + 2, null, prefix + "-1");
        insertSetting.run("agent.turn." + session.id, JSON.stringify({
          session_id: session.id,
          batch,
          native_ids: [prefix + "-1", prefix + "-2"],
          executing: true,
          index: 0,
          approval_id: null,
          cancelled: false,
        }), now + 3);
      };
      seedCheckpoint(nativeRecovered, "recover", true);
      seedCheckpoint(nativeUncertain, "uncertain", false);
      const finishCall = { tool: "finish", summary: finishSummary, caveats: finishCaveats };
      insertMessage.run("finish-user", nativeFinish.id, "user", "finish", now, null, null);
      insertMessage.run("finish-assistant", nativeFinish.id, "assistant", "", now + 1, JSON.stringify([{ id: "finish-1", name: "finish", arguments: finishCall }]), null);
      insertMessage.run("finish-result", nativeFinish.id, "tool", JSON.stringify({ tool: "build.finish", resource: "finish", ok: true, value: { summary: finishSummary, caveats: finishCaveats } }), now + 2, null, "finish-1");
      insertSetting.run("agent.turn." + nativeFinish.id, JSON.stringify({ session_id: nativeFinish.id, batch: [finishCall], native_ids: ["finish-1"], executing: true, index: 0, approval_id: null, cancelled: false }), now + 3);
      seedDb.prepare("UPDATE sessions SET status = 'running' WHERE id = ?").run(nativeFinish.id);
    } finally {
      seedDb.close();
    }

    desktop = await startDesktop({ profile });
    const recovered = await desktop.rpc("agent.session.resume", { sessionId: nativeRecovered.id });
    assert(recovered.status === "completed", "seeded native checkpoint with linked result resumes to completion");
    const recoveredMessages = (await desktop.rpc("agent.session.get", { sessionId: nativeRecovered.id })).messages;
    const counts = { first: 0, second: 0 };
    for (const message of recoveredMessages) {
      if (message.role !== "tool") continue;
      if (message.content.includes("native-first.txt")) counts.first += 1;
      if (message.content.includes("native-second.txt")) counts.second += 1;
    }
    assertEqual(counts, { first: 1, second: 1 }, "seeded first result is kept and only the second read executes once");
    const uncertainBefore = await desktop.rpc("agent.session.get", { sessionId: nativeUncertain.id });
    const uncertainError = await desktop.rpc("agent.session.resume", { sessionId: nativeUncertain.id }).then(() => null, (error) => error);
    assert(uncertainError && uncertainError.code === "uncertain_tool_result", "native checkpoint without a linked result refuses to resume");
    const uncertainAfter = await desktop.rpc("agent.session.get", { sessionId: nativeUncertain.id });
    assertEqual(uncertainAfter.messages.length, uncertainBefore.messages.length, "uncertain checkpoint performs no retry");
    assert(!uncertainAfter.messages.some((message) => message.role === "tool"), "uncertain checkpoint appends no tool result");

    const finishBefore = await desktop.rpc("agent.session.get", { sessionId: nativeFinish.id });
    const finishTool = finishBefore.messages.find((message) => message.role === "tool");
    assertEqual(JSON.parse(finishTool.content).value, { summary: finishSummary, caveats: finishCaveats }, "seeded finish result carries summary and caveats");
    const finishResumed = await desktop.rpc("agent.session.resume", { sessionId: nativeFinish.id });
    assert(finishResumed.status === "completed", "stale executing checkpoint with linked finish resumes to completed");
    const finishAfterFirst = await desktop.rpc("agent.session.get", { sessionId: nativeFinish.id });
    assert(finishAfterFirst.status === "completed" && finishAfterFirst.messages.length === finishBefore.messages.length, "linked finish recovery appends no messages");
    const finishSecond = await desktop.rpc("agent.session.resume", { sessionId: nativeFinish.id });
    assert(finishSecond.status === "completed", "second resume of linked finish stays completed");
    const finishAfterSecond = await desktop.rpc("agent.session.get", { sessionId: nativeFinish.id });
    assertEqual(finishAfterSecond.messages.map((message) => message.role), finishBefore.messages.map((message) => message.role), "second finish resume appends no assistant or tool message");
    await desktop.close({ keepProfile: true });
    const finishDb = new DatabaseSync(join(profile, "goofs.db"), { readOnly: true });
    try {
      const stored = finishDb.prepare("SELECT value FROM settings WHERE key = ?").get("agent.finish." + nativeFinish.id);
      assertEqual(JSON.parse(stored.value), { summary: finishSummary, caveats: finishCaveats }, "linked finish recovery stores the finish report");
    } finally {
      finishDb.close();
    }
  } finally {
    await desktop.close();
    rmSync(profile, { recursive: true, force: true });
  }
}
