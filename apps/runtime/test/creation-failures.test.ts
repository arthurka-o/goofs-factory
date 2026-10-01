import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createDb, generationEvents, type Db } from "@goofs/db";
import { BUNDLE_TEST } from "@goofs/goof-sdk";
import { GenerationJobs } from "../src/goof/generation";
import { GOOFS_DIR, readBundle, waitFor } from "./harness";
import {
  APPROVED,
  answerFor,
  roundEvents,
  runRow,
  scriptedProvider,
  scriptedProviderVaryingRounds,
} from "./creationHarness";

let dir: string;
let db: Db;
let cacheRoot: string;

// Named rather than inline, because `jobs.get` asks whose job it wants: a test that passed a
// literal would be asserting nothing about the id matching the one the run was started under.
const ESCALATION = "escalation-streamer";
const STUCK = "stuck-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-failures-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("a failed run names the sentences it could not satisfy", () => {
  test("failingScenarios carries the approved sentence, not the assertion", async () => {
    const bundle = await readBundle("bingo");
    // The real, unmodified test file: it presses `board:7` and asserts `marked` becomes `[7]`.
    // Two variants of `logic.ts` mark the wrong cell instead — a genuine code defect, not an
    // unwinnable assertion — and mark a *different* wrong cell from each other, so the failure
    // (`actual: [0]` vs `actual: [1]`) is never byte-identical two rounds running: the loop's
    // stagnation check never trips and this exercises a run that genuinely runs out the cap.
    // (A script that answered the same way every round would stop early instead — that path is
    // the "stuck" describe block below, and belongs there, not here.) Only cell 7 is remapped,
    // so no other case in the file is disturbed.
    const marksWrongCell = (wrongIndex: number) =>
      bundle["logic.ts"].replace(
        "const index = Number(controlId.slice(CELL_PREFIX.length));",
        `const parsedIndex = Number(controlId.slice(CELL_PREFIX.length));\n` +
          `    const index = parsedIndex === 7 ? ${wrongIndex} : parsedIndex;`
      );
    const variantA = marksWrongCell(0);
    const variantB = marksWrongCell(1);

    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: ESCALATION,
      resolveProvider: () =>
        scriptedProviderVaryingRounds([
          answerFor({ ...bundle, "logic.ts": variantA }),
          answerFor({ ...bundle, "logic.ts": variantB }),
          answerFor({ ...bundle, "logic.ts": variantA }),
        ]),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(
      () => jobs.get(job.id, ESCALATION)?.status === "failed",
      "the generation gave up",
      30_000
    );

    const settled = jobs.get(job.id, ESCALATION)!;
    assert.deepEqual(
      settled.failingScenarios,
      ["a square can be marked and unmarked from the panel"],
      "the streamer's own sentence, verbatim"
    );
    const run = runRow(db, job.id) as { outcome: string };
    assert.equal(
      run.outcome,
      "failed-nonconvergent",
      "and the run records why it ended"
    );
  });
});

describe("a run stuck on its own tests does not blame the streamer's sentence", () => {
  test("an unsatisfiable assertion stops early as failed-stuck, with no failingScenarios", async () => {
    const bundle = await readBundle("bingo");
    // Unconditional — no bundle, however written, could ever make this pass. The scripted
    // answer never changes either, so round 2 fails exactly as round 1 did: the signature of
    // a test that is unwinnable by construction, not a hard-to-satisfy sentence.
    bundle[BUNDLE_TEST] = bundle[BUNDLE_TEST].replace(
      'test.assert(handled, "pressing a square must be wired to something");',
      'test.assert(false, "unsatisfiable, for the stuck test");'
    );

    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STUCK,
      resolveProvider: () => scriptedProvider(answerFor(bundle)),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(
      () => jobs.get(job.id, STUCK)?.status === "failed",
      "the generation gave up",
      30_000
    );

    const settled = jobs.get(job.id, STUCK)!;
    assert.equal(
      settled.failingScenarios,
      undefined,
      "not the streamer's sentence being wrong — nothing to reword"
    );
    assert.ok(settled.error?.length, "a generic reason is given instead");
    const run = runRow(db, job.id) as { outcome: string };
    assert.equal(run.outcome, "failed-stuck");
    assert.equal(
      roundEvents(db, job.id).length,
      2,
      "stopped once a round changed nothing, short of the cap"
    );
  });
});
