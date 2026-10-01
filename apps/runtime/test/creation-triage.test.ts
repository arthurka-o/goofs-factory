import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import {
  createDb,
  generationEvents,
  goofDefinitionVersions,
  type Db,
} from "@goofs/db";
import type { GoofBundleFiles } from "@goofs/goof-sdk";
import { GenerationJobs } from "../src/goof/generation";
import { GOOFS_DIR, readBundle, waitFor } from "./harness";
import {
  APPROVED,
  PASSES_TRIAGE,
  answerFor,
  roundEvents,
  runRow,
  scriptedProvider,
} from "./creationHarness";

/**
 * Step 2, doing the only thing it exists to do: ending a run before it is paid for.
 *
 * The assertion that matters in every one of these is the *absence* of rounds. A refusal that
 * still generated would be indistinguishable on screen from one that did not, and would cost
 * exactly what the gate was added to save.
 */

let dir: string;
let db: Db;
let cacheRoot: string;

// `jobs.get` asks whose job it wants, so these are named rather than inlined at each call.
const TRIAGE = "triage-streamer";
const OVERRIDE = "override-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-triage-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("triage, in front of the money", () => {
  const REFUSES = {
    verdict: "cannot_build",
    reason: "There is no way to play an uploaded sound.",
    missing: "playing an audio file",
    dropped: "",
    buildable: "",
  };

  function jobsRefusing(triage: object): GenerationJobs {
    return new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: TRIAGE,
      resolveProvider: () => scriptedProvider(answerFor({} as GoofBundleFiles), triage),
    });
  }

  test("a refused description never reaches a generation round", async () => {
    const jobs = jobsRefusing(REFUSES);

    const job = jobs.start("play my airhorn when someone subs");
    await waitFor(() => jobs.get(job.id, TRIAGE)?.status === "blocked", "triage settled it", 10_000);

    const settled = jobs.get(job.id, TRIAGE)!;
    assert.equal(settled.triage?.outcome, "cannot_build");
    assert.equal(settled.triage?.missing, "playing an audio file");
    assert.ok(settled.triage?.overridable, "a missing capability leaves the streamer a way on");
    assert.deepEqual(settled.rounds, [], "nothing was written, so nothing was paid for");

    assert.equal(roundEvents(db, job.id).length, 0);

    // But the refusal is not lost — the whole reason the log exists.
    const run = runRow(db, job.id) as { outcome: string };
    assert.equal(run.outcome, "refused");
    const [triage] = db
      .select()
      .from(generationEvents)
      .where(and(eq(generationEvents.runId, job.id), eq(generationEvents.kind, "triage")))
      .all();
    assert.equal(triage.status, "refused");
    assert.equal(
      (triage.payload as { verdict: string }).verdict,
      "cannot_build",
      "with the verdict on the row, so a refusal rate is countable"
    );
  });

  test("a policy refusal offers no way around itself", async () => {
    const jobs = jobsRefusing({
      verdict: "will_not_build",
      reason: "This is built to point the stream at one named person.",
      missing: "",
      dropped: "",
      buildable: "",
    });

    const job = jobs.start("read out everything one specific viewer says about their address");
    await waitFor(() => jobs.get(job.id, TRIAGE)?.status === "blocked", "triage settled it", 10_000);

    const settled = jobs.get(job.id, TRIAGE)!;
    assert.equal(settled.triage?.outcome, "will_not_build");
    // An override the streamer controls is not a policy.
    assert.equal(settled.triage?.overridable, false);
  });

  test("a partial yes stops to ask rather than quietly building something smaller", async () => {
    const jobs = jobsRefusing({
      verdict: "build",
      reason: "The reading-aloud part is ordinary; the viewer cap is not.",
      missing: "",
      dropped: "only ten people can watch",
      buildable: "Everyone's chat messages get read aloud.",
    });

    const job = jobs.start("only ten people can watch and everyone else gets read aloud");
    await waitFor(() => jobs.get(job.id, TRIAGE)?.status === "blocked", "triage settled it", 10_000);

    const settled = jobs.get(job.id, TRIAGE)!;
    assert.equal(settled.triage?.outcome, "partial");
    assert.equal(settled.triage?.buildable, "Everyone's chat messages get read aloud.");
    assert.deepEqual(settled.rounds, [], "the streamer decides, before anything is spent");
  });

  /**
   * The last word is the streamer's, over *cannot build* only. A wrong no is the expensive
   * mistake this gate can make, and it is the one nothing downstream would ever discover.
   */
  test("build it anyway skips the gate entirely", async () => {
    const bingo = await readBundle("bingo");
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: OVERRIDE,
      resolveProvider: () => scriptedProvider(answerFor(bingo), REFUSES),
    });

    const job = jobs.start("play my airhorn when someone subs", { override: true });
    await waitFor(
      () => jobs.get(job.id, OVERRIDE)?.status === "scenarios",
      "it drafted rather than refusing",
      10_000
    );

    const drafted = jobs.get(job.id, OVERRIDE)!;
    assert.equal(drafted.triage, undefined, "the gate was not consulted, so it said nothing");
    assert.ok(drafted.scenarios && drafted.scenarios.length > 0);

    // The log still records that triage did not run, so the run does not read as one triage
    // silently passed.
    const [triage] = db
      .select()
      .from(generationEvents)
      .where(and(eq(generationEvents.runId, job.id), eq(generationEvents.kind, "triage")))
      .all();
    assert.equal(triage.status, "skipped");
    assert.equal((triage.payload as { waved: boolean }).waved, true);

    // The override rides along on the approval, because the browser is what carries it across
    // the two calls — and it is the only thing that will remember this was built past a no.
    const build = jobs.start("play my airhorn when someone subs", {
      override: true,
      scenarios: APPROVED,
    });
    await waitFor(() => jobs.get(build.id, OVERRIDE)?.status === "done", "it built anyway", 60_000);

    const settled = jobs.get(build.id, OVERRIDE)!;
    assert.ok(settled.rounds.length > 0, "it went on to write the goof");
    assert.ok(settled.instanceId, "and the streamer lands on a panel like any other");

    const [version] = db
      .select()
      .from(goofDefinitionVersions)
      .where(eq(goofDefinitionVersions.definitionId, settled.definitionId!))
      .all();

    assert.equal(
      version.spec?.overridden,
      true,
      "a goof built past a refusal was known to be doubtful, and nothing else records that"
    );

    const run = runRow(db, build.id) as { outcome: string; overridden: boolean; definitionId: string };
    assert.equal(run.outcome, "built");
    assert.equal(run.overridden, true, "the run row remembers it too");
    assert.equal(run.definitionId, settled.definitionId);
  });
});
