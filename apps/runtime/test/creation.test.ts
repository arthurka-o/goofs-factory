import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq, isNull } from "drizzle-orm";
import {
  createDb,
  goofDefinitions,
  goofGenerationAttempts,
  goofInstances,
  goofUsageEvents,
  type Db,
} from "@goofs/db";
import { BUNDLE_TEST, type GoofBundleFiles } from "@goofs/goof-sdk";
import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  LlmObjectCompletion,
  LlmProvider,
} from "@goofs/llm";
import { GenerationJobs } from "../src/goof/generation";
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

/**
 * A provider that answers from a script, so the whole job — rounds, metering, persistence —
 * runs with no vendor and no bill. `real: true` because the runner refuses the fixture
 * provider by design, and what is under test here is everything that happens *around* the
 * model call.
 */
function scriptedProvider(answer: object): LlmProvider {
  return {
    name: "scripted",
    real: true,
    model: "scripted-1",
    async generateText(_options: GenerateTextOptions) {
      throw new Error("the pipeline should never ask for prose");
    },
    async generateObject<T>(options: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      return {
        object: options.schema.parse(answer),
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
  };
}

describe("a generation that never converges", () => {
  /**
   * The case this whole table exists for. A run that produced nothing still produced the most
   * useful artifact a generation makes — the bundle that missed — and before these rows were
   * written the web path discarded it, while the CLI had been writing it to disk all along.
   */
  test("leaves every round on disk, with the files it wrote", async () => {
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

    const job = jobs.start("a goof that cannot be written");
    await waitFor(
      () => jobs.get(job.id)?.status === "failed",
      "the generation gave up",
      30_000
    );

    const rounds = db
      .select()
      .from(goofGenerationAttempts)
      .where(eq(goofGenerationAttempts.runId, job.id))
      .all();

    assert.equal(rounds.length, 4, "one row per round of the capped repair loop");
    assert.equal(
      rounds[0].description,
      "a goof that cannot be written",
      "a failed run has nowhere else to record what was asked"
    );
    assert.equal(rounds[0].definitionId, null, "nothing compiled, so there is no definition");
    assert.equal(rounds[0].succeeded, false);
    assert.ok(
      rounds[0].files?.["logic.ts"]?.includes("nothingHere"),
      "the bundle that missed is kept, not just the complaint about it"
    );
    assert.ok(
      rounds[0].errors && rounds[0].errors.length > 0,
      "and what was wrong with it"
    );
    assert.equal(rounds[0].promptTokens, 100, "rounds carry what they cost");
  });

  test("bills every round it spent, with no instance and no definition", () => {
    const rows = db
      .select()
      .from(goofUsageEvents)
      .where(eq(goofUsageEvents.provider, "scripted"))
      .all();

    assert.equal(rows.length, 4, "a run that produced nothing still cost four calls");
    assert.ok(rows.every((row) => row.goofInstanceId === null));
    assert.ok(rows.every((row) => row.streamerId === STREAMER));
  });
});
