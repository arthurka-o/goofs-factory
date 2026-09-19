import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createDb, generationEvents, generationRuns, type Db } from "@goofs/db";
import { DbGenerationLog } from "../src/goof/generationLog";

/**
 * The writer on its own, for the two properties the pipeline tests exercise only indirectly.
 */

let dir: string;
let db: Db;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-log-writer-"));
  db = createDb(join(dir, "test.db"));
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
