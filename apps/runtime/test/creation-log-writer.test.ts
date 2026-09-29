import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createDb, generationEvents, generationRuns, type Db } from "@goofs/db";
import { DbGenerationLog } from "../src/goof/generationLog";
import { GenerationJobs } from "../src/goof/generation";

/**
 * The writer on its own, for the two properties the pipeline tests exercise only indirectly.
 */

let dir: string;
let db: Db;
/** Only its read side is used here, so it gets the minimum a `GenerationJobs` insists on. */
let jobs: GenerationJobs;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-log-writer-"));
  db = createDb(join(dir, "test.db"));
  jobs = new GenerationJobs({ db, goofsDir: ".", cacheRoot: dir, streamerId: "writer" });
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("the generation log writer", () => {
  test("seq is per-run and finishRun is idempotent", () => {
    const log = new DbGenerationLog(db);
    const runId = "run-writer-test";
    log.startRun({ runId, streamerId: "writer", description: "x", origin: "cli" });

    log.event(runId, { kind: "triage", status: "ok" });
    log.event(runId, { kind: "draft", status: "ok" });
    log.event(runId, { kind: "round", status: "ok", round: 1 });

    const seqs = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, runId))
      .all()
      .map((e) => e.seq)
      .sort((a, b) => a - b);
    assert.deepEqual(seqs, [1, 2, 3]);

    log.finishRun(runId, { outcome: "drafted" });
    log.finishRun(runId, { outcome: "failed-error" });

    const [run] = db.select().from(generationRuns).where(eq(generationRuns.id, runId)).all();
    assert.equal(run.outcome, "drafted", "the second call is ignored, not applied");
    assert.equal(run.origin, "cli");
  });
});

/**
 * The read side: what `GET /goofs/jobs/:id` hands the dashboard.
 *
 * The dashboard builds the timeline's rows entirely from this, so the properties that matter
 * are the ones a wrong answer would be invisible about — order across event kinds, the round
 * each row belongs to, and not handing back the rows of some other kind of event that happen
 * to sit on the same run.
 */
describe("reading a run's tool rows back", () => {
  test("they come back in the order they were written, with their round", () => {
    const log = new DbGenerationLog(db);
    const runId = "run-tool-rows";
    log.startRun({ runId, streamerId: "writer", description: "x", origin: "cli" });

    // A non-tool row between the tool ones, which the read must skip without disturbing the
    // order of the rest.
    log.event(runId, { kind: "triage", status: "ok" });
    log.event(runId, {
      kind: "tool-call",
      status: "ok",
      round: 1,
      payload: { name: "lookup", args: { name: "Stage" }, t: 0, ok: true },
    });
    log.event(runId, {
      kind: "tool-result",
      status: "ok",
      round: 1,
      payload: { name: "lookup", t: 9, ok: true, durationMs: 9, result: "…", error: undefined },
    });
    log.event(runId, {
      kind: "tool-call",
      status: "ok",
      round: 2,
      payload: { name: "submit_answer", args: { logic: "x" }, t: 0, ok: true },
    });

    const rows = jobs.toolEvents(runId);

    assert.deepEqual(
      rows.map((r) => [r.kind, r.round, r.payload.name]),
      [
        ["tool-call", 1, "lookup"],
        ["tool-result", 1, "lookup"],
        ["tool-call", 2, "submit_answer"],
      ]
    );
    assert.equal(rows[1].payload.durationMs, 9, "the payload survives the round trip");
  });

  test("a run with no tool rows is an empty list, not a missing key", () => {
    const log = new DbGenerationLog(db);
    const runId = "run-no-tool-rows";
    log.startRun({ runId, streamerId: "writer", description: "x", origin: "cli" });
    log.event(runId, { kind: "triage", status: "ok" });
    log.event(runId, { kind: "round", status: "ok", round: 1 });

    assert.deepEqual(jobs.toolEvents(runId), []);
    assert.deepEqual(jobs.toolEvents("run-that-never-existed"), []);
  });

  /**
   * The `kind` filter and the payload check are two different guards, and this is the case
   * only the second one catches: a row that says `tool-call` and carries something else. It
   * has to be dropped, because the timeline renders `payload.name` — a triage verdict on a tool
   * row is a step with no name on it.
   */
  test("a tool row carrying a payload that is not one is dropped", () => {
    const log = new DbGenerationLog(db);
    const runId = "run-mismatched-payload";
    log.startRun({ runId, streamerId: "writer", description: "x", origin: "cli" });

    db.insert(generationEvents)
      .values({
        id: "mismatched-1",
        runId,
        seq: 1,
        kind: "tool-call",
        status: "ok",
        retries: 0,
        // Cast because the column is the whole union and that is the point: the writer is
        // allowed to be wrong, and the reader is what has to survive it.
        payload: { verdict: "build", reason: "why not", waved: false } as never,
      })
      .run();

    assert.deepEqual(jobs.toolEvents(runId), []);
  });
});

/**
 * The `latency_ms` column existed, was typed, was written to by the insert, and was null on
 * every row in the database — because the nine call sites that log a usage row all passed
 * `usage` and none of them passed a time. Measuring a 73.7s generation meant reconstructing
 * the breakdown from the gaps between event rows, and the number that came out (two thirds
 * of the wall clock was `submit_answer`) is not where the token count pointed at all.
 */
describe("per-call latency", () => {
  test("it reaches the row when the usage carries it", () => {
    const log = new DbGenerationLog(db);
    const runId = "run-latency";

    log.startRun({ runId, streamerId: "writer", description: "x", origin: "cli" });
    log.event(runId, {
      kind: "round",
      status: "ok",
      round: 1,
      usage: {
        provider: "test",
        model: "test-model",
        inputTokens: 1000,
        outputTokens: 200,
        latencyMs: 4_321,
      },
    });

    const [row] = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, runId))
      .all();

    assert.equal(row.latencyMs, 4_321);
  });

  test("an explicit timing on the event wins over the usage's", () => {
    // The only reason both exist: a caller may time something that is not the model call.
    const log = new DbGenerationLog(db);
    const runId = "run-latency-explicit";

    log.startRun({ runId, streamerId: "writer", description: "x", origin: "cli" });
    log.event(runId, {
      kind: "compile",
      status: "ok",
      latencyMs: 137,
      usage: {
        provider: "test",
        model: "test-model",
        inputTokens: 0,
        outputTokens: 0,
        latencyMs: 9_999,
      },
    });

    const [row] = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, runId))
      .all();

    assert.equal(row.latencyMs, 137);
  });

  test("no timing anywhere is null, not zero", () => {
    // Zero would render as "0ms" and read as an infinitely fast call.
    const log = new DbGenerationLog(db);
    const runId = "run-latency-absent";

    log.startRun({ runId, streamerId: "writer", description: "x", origin: "cli" });
    log.event(runId, { kind: "triage", status: "ok" });

    const [row] = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, runId))
      .all();

    assert.equal(row.latencyMs, null);
  });
});
