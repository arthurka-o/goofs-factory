import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { and, eq, isNull } from "drizzle-orm";
import {
  createDb,
  generationEvents,
  generationRuns,
  goofDefinitions,
  goofDefinitionVersions,
  goofInstances,
  goofUsageEvents,
  type Db,
} from "@goofs/db";
import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import type { RoundEventPayload } from "@goofs/types";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmObjectCompletion,
  LlmProvider,
} from "@goofs/llm";
import { GenerationJobs } from "../src/goof/generation";
import { DbGenerationLog } from "../src/goof/generationLog";
import {
  deleteGenerationRun,
  pruneGenerationHistory,
} from "../src/goof/generationRetention";
import { storeGoofBundle } from "../src/goof/seed";
import { recordPreInstallUsage, usageTotals } from "../src/goof/usage";
import { GOOFS_DIR, readBundle, waitFor } from "./harness";

/**
 * The two seams the create surface added underneath itself: storing a bundle that never
 * touched disk, and metering spend that has no instance to belong to.
 *
 * Neither is reachable from the screens without a paid model call, which is exactly why they
 * are tested here instead — the parts that can be checked for free are the parts that were
 * about to be checked only by spending money and watching.
 */

let dir: string;
let db: Db;
let cacheRoot: string;

const STREAMER = "test-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("storing a bundle that arrived in memory", () => {
  /**
   * A generated bundle's files come back from the pipeline, not from `goofs/`. Reusing bingo's
   * files is the point rather than a shortcut: the bytes are known-good, so anything that
   * fails here is the storage path rather than the bundle.
   */
  test("becomes a definition, a version and an instance the streamer owns", async () => {
    const files = await readBundle("bingo");

    const stored = await storeGoofBundle({ db, streamerId: STREAMER, cacheRoot }, files, {
      definitionId: "def-generated",
      instanceId: "inst-generated",
      name: "Generated Goof",
      description: "the streamer's own words",
      origin: "generated",
      visibility: "private",
    });

    assert.equal(stored.version, 1, "the first store is version 1");
    assert.ok(stored.bundleHash.length > 0, "a stored bundle is content-addressed");

    const [definition] = db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, "def-generated"))
      .all();

    assert.equal(definition.origin, "generated");
    assert.equal(definition.visibility, "private");
    assert.equal(
      definition.authorStreamerId,
      STREAMER,
      "a generated goof records who described it; a library goof has no author"
    );
    assert.equal(
      definition.description,
      "the streamer's own words",
      "the description kept is the streamer's, since that is what a later fix amends"
    );

    const [instance] = db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, "inst-generated"))
      .all();

    assert.equal(instance.pinnedVersion, 1, "the instance pins the version just stored");
    assert.equal(instance.running, false, "nothing starts itself");
    assert.ok(instance.overlayToken, "an instance is useless without its overlay URL");
  });

  /**
   * `kind` is derivable and therefore not worth asking anyone for. The check has to be a goof
   * that declares `llm`, or "derived" and "defaulted to static" are the same observation —
   * which is the same trap the two contract goofs exist to keep the platform out of.
   */
  test("kind comes from what the bundle declared, not from a guess", async () => {
    const files = await readBundle("bingo");
    files["capabilities.ts"] = [
      'import type { GoofCapabilityManifest } from "@goofs/goof-sdk";',
      'export const capabilities: GoofCapabilityManifest = ["llm"];',
    ].join("\n");

    await storeGoofBundle({ db, streamerId: STREAMER, cacheRoot }, files, {
      definitionId: "def-asks-a-model",
      instanceId: "inst-asks-a-model",
      name: "Asks A Model",
      description: "a goof that puts a question to an AI",
      origin: "generated",
      visibility: "private",
    });

    const [definition] = db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, "def-asks-a-model"))
      .all();

    assert.equal(definition.kind, "llm-enabled");
  });
});

describe("spend from before an instance exists", () => {
  test("is billed to the streamer with no instance to name", () => {
    recordPreInstallUsage(db, { streamerId: STREAMER }, {
      kind: "llm",
      provider: "test-vendor",
      model: "test-model",
      inputTokens: 1200,
      outputTokens: 800,
    });

    const [row] = db
      .select()
      .from(goofUsageEvents)
      .where(isNull(goofUsageEvents.goofInstanceId))
      .all();

    assert.equal(row.streamerId, STREAMER, "every metered call can name who to bill");
    assert.equal(row.goofInstanceId, null);
    assert.equal(
      row.goofDefinitionId,
      null,
      "a generation that has not compiled yet has no definition either"
    );
    assert.equal(row.inputTokens, 1200);
    assert.equal(row.outputTokens, 800);
  });

  /**
   * The reason the column went nullable rather than being given a placeholder instance: every
   * existing reader means *runtime* spend, and a sentinel row would have silently joined the
   * totals a streamer reads off the panel.
   */
  test("never lands in what an instance is shown to have spent", () => {
    const totals = usageTotals(db, "inst-generated");
    assert.equal(totals.llm.calls, 0);
    assert.equal(totals.llm.inputTokens, 0);
    assert.deepEqual(totals.providers, []);
  });
});

/** A triage answer that waves everything through. */
const PASSES_TRIAGE = {
  verdict: "build",
  reason: "ordinary",
  missing: "",
  dropped: "",
  buildable: "",
};

/**
 * A drafted scenario set, and the sentences a bundle built from it has to be named after.
 *
 * Bingo's own test names, because that is the bundle every job here answers with: the
 * sentence-to-test binding is checked at validation, so a draft of anything else would fail
 * every round for a reason that has nothing to do with what is under test.
 */
const BINGO_SENTENCES = [
  "a square can be marked and unmarked from the panel",
  "the streamer can write the squares",
  "writing the squares does not move the marks",
];

const DRAFTS_SCENARIOS = {
  scenarios: BINGO_SENTENCES.map((text) => ({ text, outward: false })),
};

/** What the review screen sends back when the streamer approves the draft untouched. */
const APPROVED = BINGO_SENTENCES.map((text) => ({ text, outward: false, edited: false }));

/** Nothing is a problem, and nothing was reclassified. */
const SCENARIOS_PASS = { problems: [], outward: [] };

/**
 * A provider that answers from a script, so the whole job — triage, rounds, metering,
 * persistence — runs with no vendor and no bill. `real: true` because the runner refuses the
 * fixture provider by design, and what is under test here is everything that happens *around*
 * the model call.
 *
 * A job now makes several *shapes* of call, so the script is dispatched by which schema
 * arrived rather than by call order. Order would work today and would silently answer the
 * wrong question the moment a step is added in front of another — which is exactly what
 * triage, and then drafting, each did to this file.
 */
function scriptedProvider(
  answer: ReturnType<typeof answerFor>,
  triage: object = PASSES_TRIAGE,
  scenarios: object = DRAFTS_SCENARIOS,
  judgement: object = SCENARIOS_PASS
): LlmProvider {
  // The acceptance tests are their own call now, answered with the same bundle's own test
  // file — the runner really runs it against the bundle, so the two have to come from the
  // same place or every round fails for a reason that is nothing to do with what is tested.
  const { tests, ...bundle } = answer;
  return {
    name: "scripted",
    real: true,
    model: "scripted-1",
    async generateText(_options: GenerateTextOptions) {
      throw new Error("the pipeline should never ask for prose");
    },
    async generateObject<T>(options: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      const scripted =
        first(options, triage) ??
        first(options, judgement) ??
        first(options, scenarios) ??
        first(options, { tests }) ??
        options.schema.parse(bundle);
      return {
        object: scripted,
        usage: {
          provider: "scripted",
          model: "scripted-1",
          inputTokens: 100,
          outputTokens: 200,
        },
      };
    },
  };
}

/**
 * Same shape as {@link scriptedProvider}, but the round answer cycles through several bundles
 * instead of repeating one.
 *
 * Exists for the one case a single fixed answer cannot exercise: a run that genuinely never
 * converges *without* two consecutive rounds ever reporting the identical failure — the loop's
 * stagnation check only stops a round that repeated its predecessor exactly, so a script that
 * always answers the same way stops early now (see the "stuck" describe block below) rather
 * than running to the cap.
 */
function scriptedProviderVaryingRounds(
  answers: ReturnType<typeof answerFor>[],
  triage: object = PASSES_TRIAGE,
  scenarios: object = DRAFTS_SCENARIOS,
  judgement: object = SCENARIOS_PASS
): LlmProvider {
  const tests = answers[0].tests;
  const bundles = answers.map(({ tests: _tests, ...bundle }) => bundle);
  let call = 0;
  return {
    name: "scripted",
    real: true,
    model: "scripted-1",
    async generateText(_options: GenerateTextOptions) {
      throw new Error("the pipeline should never ask for prose");
    },
    async generateObject<T>(options: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      const scripted =
        first(options, triage) ??
        first(options, judgement) ??
        first(options, scenarios) ??
        first(options, { tests });
      const object = scripted ?? options.schema.parse(bundles[Math.min(call, bundles.length - 1)]);
      if (scripted === undefined) call++;
      return {
        object,
        usage: {
          provider: "scripted",
          model: "scripted-1",
          inputTokens: 100,
          outputTokens: 200,
        },
      };
    },
  };
}

/**
 * The first script whose shape the asked-for schema accepts.
 *
 * Ordered narrowest first: the scenario-triage answer and the draft are both objects of
 * arrays, and a draft parsed as a judgement would answer the wrong call with a plausible
 * value — which is the failure mode that made dispatch-by-order unusable here in the first
 * place.
 */
function first<T>(options: GenerateObjectOptions<T>, script: object): T | undefined {
  const parsed = options.schema.safeParse(script);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Both answers a generation needs, off one file set on disk.
 *
 * `tests` is no longer a field of the bundle answer — `logic.test.ts` is written by its own
 * call before the first round and handed back to every round as fixed input — so it is split
 * out of the object before the bundle is parsed.
 */
function answerFor(files: GoofBundleFiles) {
  return {
    name: "Scripted Goof",
    summary: "what the model says it wrote",
    state: files["state.ts"],
    controls: files["controls.ts"],
    logic: files["logic.ts"],
    capabilities: files["capabilities.ts"],
    view: files["view.tsx"] ?? "",
    tests: files[BUNDLE_TEST] ?? "",
    caveats: [] as string[],
  };
}

/** The `round` events of a run, oldest first. Replaces the `goof_generation_attempts` rows. */
function roundEvents(runId: string) {
  return db
    .select()
    .from(generationEvents)
    .where(and(eq(generationEvents.runId, runId), eq(generationEvents.kind, "round")))
    .all()
    .sort((a, b) => a.seq - b.seq);
}

function runRow(runId: string) {
  const [row] = db.select().from(generationRuns).where(eq(generationRuns.id, runId)).all();
  return row;
}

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
      () => jobs.get(job.id)?.status === "failed",
      "the generation gave up",
      30_000
    );

    const rounds = roundEvents(job.id);

    // The scripted answer never changes, so round 2 fails on the exact same reference error
    // round 1 did — no round left could have answered differently, so the loop stops there
    // rather than spending the rest of the cap repeating it.
    assert.equal(rounds.length, 2, "stopped once a round changed nothing, short of the cap");
    assert.equal(rounds[0].status, "failed");
    assert.ok(
      rounds[0].files?.["logic.ts"]?.includes("nothingHere"),
      "the bundle that missed is kept, not just the complaint about it"
    );
    assert.ok(
      (rounds[0].payload as RoundEventPayload).problems.length > 0,
      "and what was wrong with it"
    );
    assert.equal(rounds[0].inputTokens, 100, "rounds carry what they cost");

    const run = runRow(job.id);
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

/**
 * Step 2, doing the only thing it exists to do: ending a run before it is paid for.
 *
 * The assertion that matters in every one of these is the *absence* of rounds. A refusal that
 * still generated would be indistinguishable on screen from one that did not, and would cost
 * exactly what the gate was added to save.
 */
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
      streamerId: "triage-streamer",
      resolveProvider: () => scriptedProvider(answerFor({} as GoofBundleFiles), triage),
    });
  }

  test("a refused description never reaches a generation round", async () => {
    const jobs = jobsRefusing(REFUSES);

    const job = jobs.start("play my airhorn when someone subs");
    await waitFor(() => jobs.get(job.id)?.status === "blocked", "triage settled it", 10_000);

    const settled = jobs.get(job.id)!;
    assert.equal(settled.triage?.outcome, "cannot_build");
    assert.equal(settled.triage?.missing, "playing an audio file");
    assert.ok(settled.triage?.overridable, "a missing capability leaves the streamer a way on");
    assert.deepEqual(settled.rounds, [], "nothing was written, so nothing was paid for");

    assert.equal(roundEvents(job.id).length, 0);

    // But the refusal is not lost — the whole reason the log exists.
    const run = runRow(job.id);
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
    await waitFor(() => jobs.get(job.id)?.status === "blocked", "triage settled it", 10_000);

    const settled = jobs.get(job.id)!;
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
    await waitFor(() => jobs.get(job.id)?.status === "blocked", "triage settled it", 10_000);

    const settled = jobs.get(job.id)!;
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
      streamerId: "override-streamer",
      resolveProvider: () => scriptedProvider(answerFor(bingo), REFUSES),
    });

    const job = jobs.start("play my airhorn when someone subs", { override: true });
    await waitFor(
      () => jobs.get(job.id)?.status === "scenarios",
      "it drafted rather than refusing",
      10_000
    );

    const drafted = jobs.get(job.id)!;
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
    await waitFor(() => jobs.get(build.id)?.status === "done", "it built anyway", 60_000);

    const settled = jobs.get(build.id)!;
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

    const run = runRow(build.id);
    assert.equal(run.outcome, "built");
    assert.equal(run.overridden, true, "the run row remembers it too");
    assert.equal(run.definitionId, settled.definitionId);
  });
});

/**
 * The writer on its own, for the two properties the pipeline tests exercise only indirectly.
 */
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

    const run = runRow(runId);
    assert.equal(run.outcome, "drafted", "the second call is ignored, not applied");
    assert.equal(run.origin, "cli");
  });
});


/**
 * Steps 4 and 5, as two calls with the streamer in between.
 *
 * The pause is deliberately not held here: a job parked mid-review would be lost by every
 * `tsx watch` restart, taking sentences that were paid for with it. A draft job **ends** at
 * `scenarios` and the browser holds them until the streamer is done reading, which is why
 * every test below is two `start` calls.
 */
describe("scenarios, in front of the code", () => {
  const REVIEW_STREAMER = "review-streamer";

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
    await waitFor(() => jobs.get(job.id)?.status === "scenarios", "it drafted", 10_000);

    const drafted = jobs.get(job.id)!;
    assert.deepEqual(
      drafted.scenarios?.map((scenario) => scenario.text),
      BINGO_SENTENCES
    );
    assert.deepEqual(drafted.rounds, [], "nothing was written, so nothing was paid for");

    assert.equal(roundEvents(job.id).length, 0);

    const run = runRow(job.id);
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
    await waitFor(() => jobs.get(job.id)?.status === "failed", "it gave up", 10_000);

    assert.match(jobs.get(job.id)!.error ?? "", /nothing to agree to/);
    assert.deepEqual(jobs.get(job.id)!.rounds, []);
  });

  test("approving them builds the goof and freezes what it was built from", async () => {
    const bingo = await readBundle("bingo");
    const jobs = jobsFor(answerFor(bingo));

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(() => jobs.get(job.id)?.status === "done", "it built", 60_000);

    const settled = jobs.get(job.id)!;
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
    await waitFor(() => jobs.get(job.id)?.status === "done", "it built", 60_000);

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
      () => jobs.get(job.id)?.status === "scenarios",
      "it came back to the review screen",
      10_000
    );

    const settled = jobs.get(job.id)!;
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
    await waitFor(() => jobs.get(job.id)?.status === "blocked", "it stopped", 10_000);

    const settled = jobs.get(job.id)!;
    assert.equal(settled.triage?.outcome, "will_not_build");
    assert.equal(settled.triage?.overridable, false);
  });
});

const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();

/**
 * The log holds streamer-authored text indefinitely for our benefit; the retention window is
 * what keeps that honest. Redaction strips the words and keeps the envelope, so refusal rate
 * stays a question about all of history.
 */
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

    const run = runRow(runId);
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

    assert.equal(
      runRow("run-retention-fresh").description,
      "a recent goof",
      "a finished but recent run is untouched"
    );
    assert.equal(
      runRow("run-retention-live").description,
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
    assert.equal(runRow("run-delete-me"), undefined);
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

/**
 * A non-converging run, escalated in the streamer's words: the sentences whose test cases
 * failed, matched back by name so a give-up screen can point at what to reword.
 */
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
      streamerId: "escalation-streamer",
      resolveProvider: () =>
        scriptedProviderVaryingRounds([
          answerFor({ ...bundle, "logic.ts": variantA }),
          answerFor({ ...bundle, "logic.ts": variantB }),
          answerFor({ ...bundle, "logic.ts": variantA }),
        ]),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(
      () => jobs.get(job.id)?.status === "failed",
      "the generation gave up",
      30_000
    );

    const settled = jobs.get(job.id)!;
    assert.deepEqual(
      settled.failingScenarios,
      ["a square can be marked and unmarked from the panel"],
      "the streamer's own sentence, verbatim"
    );
    assert.equal(
      runRow(job.id).outcome,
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
      streamerId: "stuck-streamer",
      resolveProvider: () => scriptedProvider(answerFor(bundle)),
    });

    const job = jobs.start("a bingo board my chat can fill in", { scenarios: APPROVED });
    await waitFor(
      () => jobs.get(job.id)?.status === "failed",
      "the generation gave up",
      30_000
    );

    const settled = jobs.get(job.id)!;
    assert.equal(
      settled.failingScenarios,
      undefined,
      "not the streamer's sentence being wrong — nothing to reword"
    );
    assert.ok(settled.error?.length, "a generic reason is given instead");
    assert.equal(runRow(job.id).outcome, "failed-stuck");
    assert.equal(
      roundEvents(job.id).length,
      2,
      "stopped once a round changed nothing, short of the cap"
    );
  });
});
