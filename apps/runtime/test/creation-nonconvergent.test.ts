import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import {
  createDb,
  generationEvents,
  goofUsageEvents,
  type Db,
} from "@goofs/db";
import type { RoundEventPayload } from "@goofs/types";
import { GenerationJobs } from "../src/goof/generation";
import { GOOFS_DIR, readBundle, waitFor } from "./harness";
import { APPROVED, answerFor, roundEvents, runRow, scriptedProvider } from "./creationHarness";

let dir: string;
let db: Db;
let cacheRoot: string;

const STREAMER = "test-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-nonconvergent-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("a generation that never converges", () => {
  /**
   * The case the event log exists for above all. A run that produced nothing still produced the
   * most useful artifact a generation makes — the bundle that missed — and before these rows
   * were written the web path discarded it, while the CLI had been writing it to disk all along.
   */
  test("leaves every round in the log, with the files it wrote", async () => {
    const broken = await readBundle("bingo");
    // Referencing a field that does not exist fails `tsc`, so no round can ever validate.
    broken["logic.ts"] = broken["logic.ts"].replace("state.get()", "state.get().nothingHere");

    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => scriptedProvider(answerFor(broken)),
    });

    // Started from approved sentences, which is where a web generation begins once the
    // streamer has read what it would do — with one of them edited, so the second triage pass
    // runs and the row it costs is part of what this asserts below.
    const job = jobs.start("a goof that cannot be written", {
      scenarios: APPROVED.map((scenario, index) => ({ ...scenario, edited: index === 0 })),
    });
    await waitFor(
      () => jobs.get(job.id, STREAMER)?.status === "failed",
      "the generation gave up",
      30_000
    );

    const rounds = roundEvents(db, job.id);

    // The scripted answer never changes, so round 2 fails on the exact same reference error
    // round 1 did — no round left could have answered differently, so the loop stops there
    // rather than spending the rest of the cap repeating it.
    assert.equal(rounds.length, 2, "stopped once a round changed nothing, short of the cap");
    assert.equal(rounds[0].status, "failed");
    assert.ok(
      (rounds[0] as { files?: Record<string, string> }).files?.["logic.ts"]?.includes(
        "nothingHere"
      ),
      "the bundle that missed is kept, not just the complaint about it"
    );
    assert.ok(
      ((rounds[0] as unknown as { payload: RoundEventPayload }).payload).problems.length > 0,
      "and what was wrong with it"
    );
    assert.equal(rounds[0].inputTokens, 100, "rounds carry what they cost");

    const run = runRow(db, job.id) as { description: string; outcome: string; definitionId: string | null; finishedAt: number | null };
    assert.equal(
      run.description,
      "a goof that cannot be written",
      "a failed run has nowhere else to record what was asked"
    );
    // Stuck, not merely non-convergent: a round that repeats the last round's failure exactly
    // is not the streamer's sentence being hard, it is nothing left worth spending on.
    assert.equal(run.outcome, "failed-stuck");
    assert.equal(run.definitionId, null, "nothing compiled, so there is no definition");
    assert.ok(run.finishedAt, "and the run is closed");

    // The whole run, as one ordered story.
    const events = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, job.id))
      .all()
      .sort((a, b) => a.seq - b.seq);
    assert.deepEqual(
      events.map((e) => e.seq),
      events.map((_, i) => i + 1),
      "seq is 1..n with no gaps"
    );
    assert.deepEqual(
      events.map((e) => e.kind),
      ["decision", "triage-review", "write-tests", "round", "round"],
      "the steps that ran, in order — one edited sentence, so the review pass ran, and only" +
        " two rounds since the loop stopped itself short of the cap"
    );
  });

  test("bills every round it spent, with no instance and no definition", () => {
    const rows = db
      .select()
      .from(goofUsageEvents)
      .where(eq(goofUsageEvents.provider, "scripted"))
      .all();

    assert.equal(
      rows.length,
      4,
      "two rounds, plus the pass over the sentence the streamer changed and the call that" +
        " wrote the tests — a gate that spends unrecorded money is the same bug as a round" +
        " that does"
    );
    assert.ok(rows.every((row) => row.goofInstanceId === null));
    assert.ok(rows.every((row) => row.streamerId === STREAMER));
    assert.ok(
      rows.every((row) => typeof row.runId === "string"),
      "and every creation-time row names the generation it belongs to"
    );
  });
});
