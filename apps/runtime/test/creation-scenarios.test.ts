import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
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
  BINGO_SENTENCES,
  DRAFTS_SCENARIOS,
  PASSES_TRIAGE,
  SCENARIOS_PASS,
  answerFor,
  roundEvents,
  runRow,
  scriptedProvider,
} from "./creationHarness";

/**
 * Steps 4 and 5, as two calls with the streamer in between.
 *
 * The pause is deliberately not held here: a job parked mid-review would be lost by every
 * `tsx watch` restart, taking sentences that were paid for with it. A draft job **ends** at
 * `scenarios` and the browser holds them until the streamer is done reading, which is why
 * every test below is two `start` calls.
 */

let dir: string;
let db: Db;
let cacheRoot: string;

const REVIEW_STREAMER = "review-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-scenarios-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("scenarios, in front of the code", () => {
  function jobsFor(
    answer: ReturnType<typeof answerFor>,
    judgement: object = SCENARIOS_PASS,
    scenarios: object = DRAFTS_SCENARIOS
  ): GenerationJobs {
    return new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: REVIEW_STREAMER,
      resolveProvider: () => scriptedProvider(answer, PASSES_TRIAGE, scenarios, judgement),
    });
  }

  test("a description stops at sentences to read, before a round is paid for", async () => {
    const jobs = jobsFor(answerFor({} as GoofBundleFiles));

    const job = jobs.start("a bingo board my chat can fill in");
    await waitFor(() => jobs.get(job.id, REVIEW_STREAMER)?.status === "scenarios", "it drafted", 10_000);

    const drafted = jobs.get(job.id, REVIEW_STREAMER)!;
    assert.deepEqual(
      drafted.scenarios?.map((scenario) => scenario.text),
      BINGO_SENTENCES
    );
    assert.deepEqual(drafted.rounds, [], "nothing was written, so nothing was paid for");

    assert.equal(roundEvents(db, job.id).length, 0);

    const run = runRow(db, job.id) as { outcome: string };
    assert.equal(run.outcome, "drafted", "the draft run ended; the browser holds the ball");
    const kinds = db
      .select()
      .from(generationEvents)
      .where(eq(generationEvents.runId, job.id))
      .all()
      .sort((a, b) => a.seq - b.seq)
      .map((e) => e.kind);
    assert.deepEqual(kinds, ["triage", "draft"], "triage waved it through, then it drafted");
  });

  /**
   * Generating anyway would spend four rounds on a description nobody was shown a reading of,
   * which is the state this step exists to end — arrived at by accident rather than by
   * decision.
   */
  test("a draft with no sentences in it fails rather than building unread", async () => {
    const jobs = jobsFor(answerFor({} as GoofBundleFiles), SCENARIOS_PASS, { scenarios: [] });

    const job = jobs.start("something the model had nothing to say about");
    await waitFor(() => jobs.get(job.id, REVIEW_STREAMER)?.status === "failed", "it gave up", 10_000);

    assert.match(jobs.get(job.id, REVIEW_STREAMER)!.error ?? "", /nothing to agree to/);
    assert.deepEqual(jobs.get(job.id, REVIEW_STREAMER)!.rounds, []);
  });

  test("approving them builds the goof and freezes what it was built from", async () => {
    const bingo = await readBundle("bingo");
    const jobs = jobsFor(answerFor(bingo));

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(() => jobs.get(job.id, REVIEW_STREAMER)?.status === "done", "it built", 60_000);

    const settled = jobs.get(job.id, REVIEW_STREAMER)!;
    const [version] = db
      .select()
      .from(goofDefinitionVersions)
      .where(eq(goofDefinitionVersions.definitionId, settled.definitionId!))
      .all();

    assert.deepEqual(
      version.spec?.scenarios.map((scenario) => scenario.text),
      BINGO_SENTENCES,
      "the immutable row says what this code was actually built against"
    );
    assert.equal(version.spec?.description, "a bingo board my chat can fill in");
    assert.equal(version.spec?.overridden, undefined);
  });

  /**
   * Most approvals change nothing, and the ones that change nothing cost nothing: an untouched
   * draft came from a description that has already been through the gate.
   */
  test("an approval that changed nothing is not re-judged", async () => {
    const bingo = await readBundle("bingo");
    const judged: string[] = [];
    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: REVIEW_STREAMER,
      resolveProvider: () => {
        const provider = scriptedProvider(answerFor(bingo));
        return {
          ...provider,
          async generateObject(options) {
            if (options.prompt.includes("theirs — judge this one")) judged.push(options.prompt);
            return provider.generateObject(options);
          },
        };
      },
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(() => jobs.get(job.id, REVIEW_STREAMER)?.status === "done", "it built", 60_000);

    assert.deepEqual(judged, [], "nothing was edited, so nothing was worth a call");
  });

  test("a sentence the streamer wrote that we cannot build parks, and the rest wait", async () => {
    const jobs = jobsFor(answerFor({} as GoofBundleFiles), {
      problems: [
        {
          index: 0,
          verdict: "cannot_build",
          reason: "There is no way to play a sound file.",
          missing: "playing an audio file",
        },
      ],
      outward: [],
    });

    const job = jobs.start("a bingo board my chat can fill in", {
      scenarios: [
        { text: "an airhorn plays on a full line", outward: false, edited: true },
        ...APPROVED,
      ],
    });
    await waitFor(
      () => jobs.get(job.id, REVIEW_STREAMER)?.status === "scenarios",
      "it came back to the review screen",
      10_000
    );

    const settled = jobs.get(job.id, REVIEW_STREAMER)!;
    assert.deepEqual(settled.scenarioProblems, [
      {
        index: 0,
        reason: "There is no way to play a sound file.",
        missing: "playing an audio file",
      },
    ]);
    assert.deepEqual(
      settled.scenarios?.map((scenario) => scenario.text),
      ["an airhorn plays on a full line", ...BINGO_SENTENCES],
      "the whole list comes back, so the streamer edits rather than retypes"
    );
    assert.deepEqual(settled.rounds, [], "the screen decides, before anything is spent");
  });

  test("a sentence refused on policy grounds blocks, as it does at step 2", async () => {
    const jobs = jobsFor(answerFor({} as GoofBundleFiles), {
      problems: [
        {
          index: 0,
          verdict: "will_not_build",
          reason: "This points the stream at one named person.",
          missing: "",
        },
      ],
      outward: [],
    });

    const job = jobs.start("a bingo board my chat can fill in", {
      scenarios: [
        { text: "every square is about one viewer by name", outward: false, edited: true },
        ...APPROVED,
      ],
    });
    await waitFor(() => jobs.get(job.id, REVIEW_STREAMER)?.status === "blocked", "it stopped", 10_000);

    const settled = jobs.get(job.id, REVIEW_STREAMER)!;
    assert.equal(settled.triage?.outcome, "will_not_build");
    assert.equal(settled.triage?.overridable, false);
  });
});
