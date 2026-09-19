import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createDb, generationEvents, generationRuns, type Db } from "@goofs/db";
import type { RoundEventPayload } from "@goofs/types";
import { DbGenerationLog } from "../src/goof/generationLog";
import {
  deleteGenerationRun,
  pruneGenerationHistory,
} from "../src/goof/generationRetention";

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

describe("the generation log's retention window", () => {
  test("redacts a finished run past the window, keeping the counts and the verdict", () => {
    const log = new DbGenerationLog(db);
    const runId = "run-retention-old";
    log.startRun({
      runId,
      streamerId: "retention-streamer",
      description: "a goof that flashes my smart lights when I get raided",
      origin: "web",
    });
    log.event(runId, {
      kind: "triage",
      status: "refused",
      role: "generate",
      usage: {
        provider: "retention-vendor",
        model: "m",
        inputTokens: 12,
        outputTokens: 5,
      },
      payload: {
        verdict: "cannot_build",
        reason: "There is no way for a goof to reach a smart-home device.",
        missing: "smart lights",
        waved: false,
      },
    });
    log.event(runId, {
      kind: "draft",
      status: "ok",
      role: "draft",
      payload: { scenarios: [{ text: "the lights flash on a raid", outward: false }] },
    });
    log.event(runId, {
      kind: "round",
      status: "failed",
      round: 1,
      payload: { problems: ["logic.ts:3: the streamer asked for X"] },
      files: { "state.ts": "export type State = { raids: number };" },
    });
    log.finishRun(runId, { outcome: "refused" });

    db.update(generationRuns)
      .set({ finishedAt: daysAgo(120) })
      .where(eq(generationRuns.id, runId))
      .run();

    const result = pruneGenerationHistory(db, { olderThanDays: 90 });
    assert.ok(result.redactedRuns >= 1, "the stale run was redacted");

    const [run] = db.select().from(generationRuns).where(eq(generationRuns.id, runId)).all();
    assert.equal(run.description, "", "the streamer's words are gone from the run");
    assert.ok(run.redactedAt, "and it is marked, so a second pass skips it");
    assert.equal(run.outcome, "refused", "the outcome is envelope, and it stays");

    const events = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, runId))
      .all();
    const triage = events.find((e) => e.kind === "triage")!;
    assert.equal(
      (triage.payload as { missing?: string }).missing,
      "smart lights",
      "the parked capability survives — it is the request-log signal"
    );
    assert.equal(
      (triage.payload as { reason: string }).reason,
      "",
      "the prose about what this streamer asked for does not"
    );
    assert.equal(triage.inputTokens, 12, "token counts are kept");

    const draft = events.find((e) => e.kind === "draft")!;
    const scenarios = (draft.payload as { scenarios: { text: string; outward: boolean }[] })
      .scenarios;
    assert.equal(scenarios[0].text, "", "the drafted sentence text is stripped");
    assert.equal(scenarios[0].outward, false, "its flag and the list length are kept");

    const round = events.find((e) => e.kind === "round")!;
    assert.equal(round.files, null, "the bundle blob is dropped");
    assert.deepEqual((round.payload as RoundEventPayload).problems, []);
  });

  test("leaves fresh and unfinished runs alone, and is idempotent", () => {
    const log = new DbGenerationLog(db);
    log.startRun({
      runId: "run-retention-fresh",
      streamerId: "s",
      description: "a recent goof",
      origin: "web",
    });
    log.finishRun("run-retention-fresh", { outcome: "built" });

    log.startRun({
      runId: "run-retention-live",
      streamerId: "s",
      description: "a goof still generating",
      origin: "web",
    });
    db.update(generationRuns)
      .set({ startedAt: daysAgo(200) })
      .where(eq(generationRuns.id, "run-retention-live"))
      .run();

    pruneGenerationHistory(db, { olderThanDays: 90 });
    const second = pruneGenerationHistory(db, { olderThanDays: 90 });

    const [fresh] = db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, "run-retention-fresh"))
      .all();
    assert.equal(
      fresh.description,
      "a recent goof",
      "a finished but recent run is untouched"
    );
    const [live] = db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, "run-retention-live"))
      .all();
    assert.equal(
      live.description,
      "a goof still generating",
      "an unfinished run is never redacted, however old the start"
    );
    assert.equal(second.redactedRuns, 0, "nothing is left for the second pass to do");
  });

  test("olderThanDays 0 disables redaction entirely", () => {
    assert.equal(pruneGenerationHistory(db, { olderThanDays: 0 }).redactedRuns, 0);
  });

  test("deleteGenerationRun removes the run and cascades its events", () => {
    const log = new DbGenerationLog(db);
    log.startRun({ runId: "run-delete-me", streamerId: "s", description: "d", origin: "cli" });
    log.event("run-delete-me", { kind: "triage", status: "ok" });
    log.finishRun("run-delete-me", { outcome: "drafted" });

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
});
