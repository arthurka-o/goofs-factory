import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createDb, generationEvents, type Db } from "@goofs/db";
import { GenerationJobs } from "../src/goof/generation";
import { GOOFS_DIR, readBundle, waitFor } from "./harness";
import { APPROVED, answerFor, roundEvents, runRow, scriptedProvider } from "./creationHarness";

/**
 * Cancel stops the run at the next phase boundary — the vendor call in flight at the moment
 * the streamer hits Stop is allowed to finish (the cost is already billed), but the next
 * round never starts. The DB row records this as `outcome: "cancelled"`, distinct from
 * `failed-error`, because nothing went wrong: the streamer decided the next round was not
 * worth its tokens.
 *
 * The timing here is *important*: `runGeneration` enters a `try { checkCancelled; ... await ... }`
 * and the `await loadWorkedExample` between approvePhase and generateGoof is the first place
 * the event loop turns. Cancel calls landed after `start()` returns but before that await
 * resolves reliably land before the first round of `generateGoof`. There is no assertion
 * about *which* round was cancelled — only that the bookkeeping is right.
 */

let dir: string;
let db: Db;
let cacheRoot: string;

const STREAMER = "cancel-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-cancel-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("cancel stops the run at the next phase boundary", () => {
  test("a cancel between approvePhase and generateGoof records outcome: cancelled", async () => {
    const bundle = await readBundle("bingo");
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => scriptedProvider(answerFor(bundle)),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });

    // Cancel as soon as start returns. The run loop has just yielded on `loadWorkedExample`,
    // which is the first async work after approvePhase — the next `checkCancelled` is the one
    // immediately before `generateGoof`, so this lands there.
    const result = jobs.cancel(job.id, STREAMER);
    assert.deepEqual(result, { ok: true }, "cancel returns ok for the running job it owns");

    await waitFor(() => jobs.get(job.id, STREAMER)?.finishedAt !== undefined, "the run ends", 10_000);

    const settled = jobs.get(job.id, STREAMER)!;
    assert.equal(settled.status, "failed");
    assert.equal(settled.error, "Cancelled", "the streamer-facing reason is the literal word");

    const run = runRow(db, job.id) as { outcome: string };
    assert.equal(
      run.outcome,
      "cancelled",
      "the run row distinguishes cancel from a real failure"
    );

    // No round events: the cancel landed before the first round of generateGoof started.
    assert.equal(
      roundEvents(db, job.id).length,
      0,
      "no repair round was ever written — that is the point"
    );
  });

  test("cancelling a finished job is a no-op", async () => {
    const bundle = await readBundle("bingo");
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => scriptedProvider(answerFor(bundle)),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(() => jobs.get(job.id, STREAMER)?.status === "done", "it finished", 60_000);

    const result = jobs.cancel(job.id, STREAMER);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "already finished");
  });

  test("another streamer cannot cancel the job", async () => {
    const bundle = await readBundle("bingo");
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => scriptedProvider(answerFor(bundle)),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });

    const result = jobs.cancel(job.id, "someone-else");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "not found", "ownership is reported as not-found, not as not-yours");

    // Clean up: cancel as the owner so the run ends before the test exits.
    jobs.cancel(job.id, STREAMER);
    await waitFor(() => jobs.get(job.id, STREAMER)?.finishedAt !== undefined, "cleanup", 10_000);
  });

  test("cancelling an unknown job reports not found", () => {
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => scriptedProvider(answerFor({} as never)),
    });

    const result = jobs.cancel("no-such-job", STREAMER);
    assert.equal(result.ok, false);
    assert.equal(result.reason, "not found");
  });

  test("a cancelled run never writes a generation_events row past the cancel point", async () => {
    // Distinct from the first test because it asserts the *absence* of late events, which is
    // what tells the admin panel "no stray tokens leaked". Generation_events is the ledger of
    // what was billed — if cancel left a tail of events past the cancel point, the spend
    // would not match what the streamer saw.
    const bundle = await readBundle("bingo");
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => scriptedProvider(answerFor(bundle)),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    jobs.cancel(job.id, STREAMER);
    await waitFor(() => jobs.get(job.id, STREAMER)?.finishedAt !== undefined, "the run ends", 10_000);

    // The events that landed before the cancel are fine — those were the streamer's spend.
    // The assertion is that no `compile` or `install` event landed, which would mean
    // generateGoof's tail ran after the cancel.
    const events = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, job.id))
      .all();
    const compileOrInstall = events.filter(
      (event) => event.kind === "compile" || event.kind === "install"
    );
    assert.equal(
      compileOrInstall.length,
      0,
      "the cancel landed before generateGoof finished, so no compile/install event was written"
    );
  });
});
