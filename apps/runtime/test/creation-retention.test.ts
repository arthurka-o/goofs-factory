import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createDb, generationEvents, generationRuns, type Db } from "@goofs/db";
import type { RunEvent, Usage } from "@goofs/types";
import { RunLog } from "../src/generation/generationLog";
import {
  deleteGenerationHistoryForStreamer,
  deleteGenerationRun,
  pruneGenerationHistory,
} from "../src/generation/generationRetention";

/**
 * The log holds streamer-authored text indefinitely for our benefit; the retention window is
 * what keeps that honest. Redaction strips the words and keeps the envelope, so refusal rate
 * stays a question about all of history.
 */

let dir: string;
let db: Db;

const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-retention-"));
  db = createDb(join(dir, "test.db"));
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

/**
 * One event's payload, narrowed to its kind.
 *
 * The payload column is JSON, so the row is where the shape comes from — and a field the
 * redaction set to `undefined` is simply not there when it is read back.
 */
function payloadOf<K extends RunEvent["kind"]>(
  rows: { payload: RunEvent | null }[],
  kind: K
): Extract<RunEvent, { kind: K }> {
  const payload = rows.find((r) => r.payload?.kind === kind)?.payload;
  assert.ok(payload, `the ${kind} event was written`);
  return payload as unknown as Extract<RunEvent, { kind: K }>;
}

/** The tool call before it ran — its `args` are the model's edits, and they quote the streamer. */
function toolCall(
  rows: { payload: RunEvent | null }[]
): Extract<RunEvent, { kind: "tool"; phase: "call" }> {
  const payload = rows.find((r) => {
    const event = r.payload;
    return event?.kind === "tool" && event.phase === "call";
  })?.payload;
  assert.ok(payload, "the tool call was written");
  return payload as Extract<RunEvent, { kind: "tool"; phase: "call" }>;
}

/** The tool result after it ran — what it said, and what went wrong with it. */
function toolResult(
  rows: { payload: RunEvent | null }[]
): Extract<RunEvent, { kind: "tool"; phase: "result" }> {
  const payload = rows.find((r) => {
    const event = r.payload;
    return event?.kind === "tool" && event.phase === "result";
  })?.payload;
  assert.ok(payload, "the tool result was written");
  return payload as Extract<RunEvent, { kind: "tool"; phase: "result" }>;
}

describe("the generation log's retention window", () => {
  test("redacts a finished run past the window, keeping the counts and the verdict", () => {
    const log = new RunLog(db);
    const runId = "run-retention-old";
    const run = {
      runId,
      streamerId: "retention-streamer",
      description: "a goof that flashes my smart lights when I get raided",
    };
    log.start(run);

    const usage: Usage = {
      provider: "retention-vendor",
      model: "m",
      inputTokens: 12,
      outputTokens: 5,
    };

    log.event(run, {
      kind: "stage",
      stage: "triage",
      status: "refused",
      usage,
      note: "There is no way for a goof to reach a smart-home device.",
    });
    log.event(run, { kind: "turn", turn: 1, status: "ok", usage });
    log.event(run, {
      kind: "tool",
      turn: 1,
      name: "write_file",
      phase: "call",
      args: { path: "state.ts", content: "export type State = { raids: number };" },
    });
    log.event(run, {
      kind: "tool",
      turn: 1,
      name: "write_file",
      phase: "result",
      ok: false,
      result: "wrote 1 file",
      error: "state.ts:3: the streamer asked for X",
      ms: 12,
    });
    log.event(run, { kind: "message", role: "model", text: "the lights flash on a raid" });
    log.event(run, {
      kind: "problems",
      source: "tests",
      problems: [{ file: "state.ts", line: 3, message: "the streamer asked for X" }],
    });
    log.event(run, { kind: "retry", stage: "patch", reason: "the bundle did not compile", usage });
    log.event(run, {
      kind: "error",
      stage: "patch",
      message: "the model gave nothing usable",
      text: "the raw answer, verbatim",
      usage,
    });

    log.finish(run, { outcome: "refused" });

    // The bundle blob is not written by the log any more, but the column is still there and a
    // row from an older build still carries one: redaction has to clear it either way.
    db.update(generationEvents)
      .set({ files: { "state.ts": "export type State = { raids: number };" } })
      .where(eq(generationEvents.runId, runId))
      .run();
    assert.ok(
      db
        .select()
        .from(generationEvents)
        .where(eq(generationEvents.runId, runId))
        .all()
        .every((e) => e.files !== null),
      "the rows carry a bundle blob before the pass, so the pass is what drops it"
    );

    db.update(generationRuns)
      .set({ finishedAt: daysAgo(120) })
      .where(eq(generationRuns.id, runId))
      .run();

    const pruned = pruneGenerationHistory(db, { olderThanDays: 90 });
    assert.ok(pruned.redactedRuns >= 1, "the stale run was redacted");

    const [row] = db.select().from(generationRuns).where(eq(generationRuns.id, runId)).all();
    assert.equal(row.description, "", "the streamer's words are gone from the run");
    assert.ok(row.redactedAt, "and it is marked, so a second pass skips it");
    assert.equal(row.outcome, "refused", "the outcome is envelope, and it stays");

    const events = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, runId))
      .all();

    const stage = payloadOf(events, "stage");
    assert.equal(stage.note, undefined, "the stage's note does not");
    assert.equal(stage.stage, "triage", "which stage it was stays");
    assert.equal(stage.status, "refused", "and how it ended");
    assert.equal(stage.usage?.inputTokens, 12, "and what it cost");
    // The old triage payload carried the missing capability, and it used to survive
    // redaction because it was the request-log signal. There is no `missing` on a `RunEvent`
    // any more — a refusal is a turn result, and the job's triage report is where the
    // capability is parked now — so the claim that survives here is the envelope above.

    const stageRow = events.find((e) => e.kind === "stage")!;
    assert.equal(stageRow.status, "refused", "the envelope column says so too");
    assert.equal(stageRow.inputTokens, null, "the row does not duplicate what the call cost");
    assert.equal(stageRow.outputTokens, null, "neither token count");
    assert.equal(stage.usage?.inputTokens, 12, "the cost is read from the payload instead");
    assert.equal(stage.usage?.outputTokens, 5, "both of them");

    const turn = payloadOf(events, "turn");
    assert.deepEqual(
      turn,
      { kind: "turn", turn: 1, status: "ok", usage },
      "a turn carries no words of the streamer's, so it comes back whole"
    );

    const call = toolCall(events);
    assert.equal(call.args, undefined, "the model's edits are the words by proxy");
    assert.equal(call.turn, 1, "the envelope of the call stays");
    assert.equal(call.name, "write_file");
    assert.equal(call.phase, "call");

    const result = toolResult(events);
    assert.equal(result.result, undefined, "what the tool said does not");
    assert.equal(result.error, undefined, "nor what went wrong with it");
    assert.equal(result.ok, false, "but whether it worked stays");
    assert.equal(result.ms, 12, "and how long it took");
    assert.equal(result.name, "write_file");
    assert.equal(result.turn, 1);
    assert.equal(
      events.find((e) => e.kind === "tool" && e.status === "failed")?.status,
      "failed",
      "a failed tool stays failed, without the words"
    );

    const message = payloadOf(events, "message");
    assert.equal(message.text, "", "the model's answer is emptied");
    assert.equal(message.role, "model", "and who said it stays");

    const problems = payloadOf(events, "problems");
    assert.deepEqual(
      problems.problems,
      [{ file: "state.ts", line: 3, message: "" }],
      "what the problems say does not"
    );
    assert.equal(problems.source, "tests", "but where they came from, and how many, stays");

    const retry = payloadOf(events, "retry");
    assert.equal(retry.reason, "", "the reason for the retry does not");
    assert.equal(retry.stage, "patch", "which stage retried stays");
    assert.equal(retry.usage?.inputTokens, 12, "and what the retry cost");

    const error = payloadOf(events, "error");
    assert.equal(error.message, "", "the error's message is emptied");
    assert.equal(error.text, undefined, "and its raw text is gone entirely");
    assert.equal(error.stage, "patch", "which stage failed stays");
    assert.equal(error.usage?.outputTokens, 5, "and what the failure cost");

    for (const event of events) {
      assert.equal(event.files, null, "the bundle blob is dropped from every event");
    }
  });

  test("leaves fresh and unfinished runs alone, and is idempotent", () => {
    const log = new RunLog(db);
    const fresh = {
      runId: "run-retention-fresh",
      streamerId: "fresh-streamer",
      description: "a recent goof",
    };
    log.start(fresh);
    log.finish(fresh, { outcome: "built" });

    const live = {
      runId: "run-retention-live",
      streamerId: "live-streamer",
      description: "a goof still generating",
    };
    log.start(live);
    db.update(generationRuns)
      .set({ startedAt: daysAgo(200) })
      .where(eq(generationRuns.id, "run-retention-live"))
      .run();

    pruneGenerationHistory(db, { olderThanDays: 90 });
    const second = pruneGenerationHistory(db, { olderThanDays: 90 });

    const [freshRow] = db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, "run-retention-fresh"))
      .all();
    assert.equal(
      freshRow.description,
      "a recent goof",
      "a finished but recent run is untouched"
    );
    assert.equal(freshRow.redactedAt, null, "and it is not even marked");

    const [liveRow] = db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, "run-retention-live"))
      .all();
    assert.equal(
      liveRow.description,
      "a goof still generating",
      "an unfinished run is never redacted, however old the start"
    );
    assert.equal(liveRow.redactedAt, null, "and it is not marked either");
    assert.equal(second.redactedRuns, 0, "nothing is left for the second pass to do");
  });

  test("olderThanDays 0 disables redaction entirely", () => {
    const log = new RunLog(db);
    const run = {
      runId: "run-retention-window-off",
      streamerId: "window-off-streamer",
      description: "a goof well past the window",
    };
    log.start(run);
    log.finish(run, { outcome: "built" });
    db.update(generationRuns)
      .set({ finishedAt: daysAgo(120) })
      .where(eq(generationRuns.id, run.runId))
      .run();

    assert.equal(pruneGenerationHistory(db, { olderThanDays: 0 }).redactedRuns, 0);

    const [row] = db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, run.runId))
      .all();
    assert.equal(row.description, "a goof well past the window", "a zero window redacts nothing");
    assert.equal(row.redactedAt, null, "and nothing is marked");
  });

  test("deleteGenerationRun removes the run and cascades its events", () => {
    const log = new RunLog(db);
    const run = {
      runId: "run-delete-me",
      streamerId: "delete-streamer",
      description: "d",
    };
    log.start(run);
    log.event(run, { kind: "stage", stage: "triage", status: "ok" });
    log.finish(run, { outcome: "drafted" });

    assert.equal(deleteGenerationRun(db, "run-delete-me").deleted, true);
    const [deleted] = db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, "run-delete-me"))
      .all();
    assert.equal(deleted, undefined);
    assert.equal(
      db
        .select()
        .from(generationEvents)
        .where(eq(generationEvents.runId, "run-delete-me"))
        .all().length,
      0,
      "the events go with the run"
    );
    assert.equal(
      deleteGenerationRun(db, "run-delete-me").deleted,
      false,
      "deleting a run that is already gone is a no-op"
    );
  });

  test("deleteGenerationHistoryForStreamer removes one streamer's history and no other's", () => {
    const log = new RunLog(db);
    const first = {
      runId: "run-streamer-one",
      streamerId: "streamer-one",
      description: "the first goof",
    };
    log.start(first);
    log.event(first, { kind: "stage", stage: "bundle", status: "ok" });
    log.finish(first, { outcome: "built" });

    const second = {
      runId: "run-streamer-one-2",
      streamerId: "streamer-one",
      description: "the second goof",
    };
    log.start(second);
    log.finish(second, { outcome: "drafted" });

    const theirs = {
      runId: "run-streamer-two",
      streamerId: "streamer-two",
      description: "somebody else's goof",
    };
    log.start(theirs);
    log.event(theirs, { kind: "stage", stage: "bundle", status: "ok" });
    log.finish(theirs, { outcome: "built" });

    assert.equal(
      deleteGenerationHistoryForStreamer(db, "streamer-one").deletedRuns,
      2,
      "both of that streamer's runs are gone"
    );

    const runs = db.select().from(generationRuns).all();
    assert.equal(
      runs.filter((r) => r.streamerId === "streamer-one").length,
      0,
      "and none of them is left"
    );
    assert.equal(
      runs.filter((r) => r.streamerId === "streamer-two").length,
      1,
      "another streamer's run is left alone"
    );

    const events = db.select().from(generationEvents).all();
    assert.equal(
      events.filter((e) => e.runId === "run-streamer-one").length,
      0,
      "their events go with the runs"
    );
    assert.equal(events.filter((e) => e.runId === "run-streamer-one-2").length, 0);
    assert.equal(
      events.filter((e) => e.runId === "run-streamer-two").length,
      1,
      "and the other streamer's event stays"
    );
  });
});
