import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import {
  createDb,
  generationRuns,
  goofDefinitions,
  goofDefinitionVersions,
  goofInstances,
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
import { GOOFS_DIR, readBundle, waitFor } from "./harness";

/**
 * Step 13 through `GenerationJobs`, against a scripted provider — a revision writes version
 * N+1 into the same definition, leaves the instance where it was, and records the lineage.
 */

let dir: string;
let db: Db;
let cacheRoot: string;
const STREAMER = "revise-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-revision-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

const SCENARIOS_PASS = { problems: [], outward: [] };
const CHANGELOG = { lines: ["The board now clears when you press Reset."] };

function first<T>(options: GenerateObjectOptions<T>, script: object): T | undefined {
  const parsed = options.schema.safeParse(script);
  return parsed.success ? parsed.data : undefined;
}

function bundleAnswer(files: GoofBundleFiles) {
  return {
    name: "Revised Goof",
    summary: "what the model says it changed",
    state: files["state.ts"],
    controls: files["controls.ts"],
    logic: files["logic.ts"],
    capabilities: files["capabilities.ts"],
    view: files["view.tsx"] ?? "",
    caveats: [] as string[],
  };
}

/** Answers triage, the reviseTests call, the changelog, and the bundle rounds — all by shape. */
function scriptedProvider(files: GoofBundleFiles): LlmProvider {
  const bundle = bundleAnswer(files);
  const tests = files[BUNDLE_TEST] ?? "";
  return {
    name: "scripted",
    real: true,
    model: "scripted-1",
    async generateText(_o: GenerateTextOptions) {
      throw new Error("revision should never ask for prose");
    },
    async generateObject<T>(options: GenerateObjectOptions<T>): Promise<LlmObjectCompletion<T>> {
      const scripted =
        first(options, SCENARIOS_PASS) ??
        first(options, CHANGELOG) ??
        first(options, { tests }) ??
        options.schema.parse(bundle);
      return {
        object: scripted,
        usage: { provider: "scripted", model: "scripted-1", inputTokens: 100, outputTokens: 200 },
      };
    },
  };
}

async function seedPrivate(definitionId: string, instanceId: string) {
  const files = await readBundle("bingo");
  await storeGoofBundle({ db, streamerId: STREAMER, cacheRoot }, files, {
    definitionId,
    instanceId,
    name: "My Bingo",
    description: "a bingo board the streamer writes and marks",
    origin: "generated",
    visibility: "private",
    spec: {
      description: "a bingo board the streamer writes and marks",
      scenarios: [
        { text: "a square can be marked and unmarked from the panel", outward: false },
      ],
    },
  });
  return files;
}

describe("startRevision", () => {
  test("writes version 2 into the same definition and leaves the instance on v1", async () => {
    const files = await seedPrivate("def-rev-1", "inst-rev-1");

    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => scriptedProvider(files),
    });

    const job = jobs.startRevision({
      streamerId: STREAMER,
      definitionId: "def-rev-1",
      fromVersion: 1,
      feedback: "clear the board when I press Reset",
    });

    await waitFor(() => jobs.get(job.id, STREAMER)?.status === "done", "the revision finished", 30_000);

    const view = jobs.get(job.id, STREAMER)!;
    assert.equal(view.definitionId, "def-rev-1");
    assert.equal(view.revisedVersion, 2);
    assert.equal(view.instanceId, undefined, "a revision does not create or repin an instance");

    const versions = db
      .select()
      .from(goofDefinitionVersions)
      .where(eq(goofDefinitionVersions.definitionId, "def-rev-1"))
      .all()
      .sort((a, b) => a.version - b.version);
    assert.equal(versions.length, 2, "v1 and the revised v2");
    assert.equal(versions[1].parentVersion, 1, "v2 records where it came from");
    assert.deepEqual(versions[1].changelog, [
      "The board now clears when you press Reset.",
    ]);

    const [instance] = db
      .select()
      .from(goofInstances)
      .where(eq(goofInstances.id, "inst-rev-1"))
      .all();
    assert.equal(instance.pinnedVersion, 1, "the streamer promotes from the panel, not the job");

    const [run] = db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.id, job.id))
      .all();
    assert.equal(run.outcome, "revised");
    assert.deepEqual(run.basis, { definitionId: "def-rev-1", fromVersion: 1 });

    const [def] = db
      .select()
      .from(goofDefinitions)
      .where(eq(goofDefinitions.id, "def-rev-1"))
      .all();
    assert.equal(
      def.scenarios?.some((s) => s.text === "clear the board when I press Reset"),
      true,
      "the living scenarios now include the streamer's change"
    );
  });

  test("refuses a library goof — it has to be forked first", async () => {
    const files = await readBundle("bingo");
    await storeGoofBundle({ db, streamerId: STREAMER, cacheRoot }, files, {
      definitionId: "def-rev-lib",
      instanceId: "inst-rev-lib",
      name: "Library Bingo",
      description: "shared bingo",
      origin: "library",
      visibility: "library",
    });

    const jobs = new GenerationJobs({
      db,
      goofsDir: GOOFS_DIR,
      cacheRoot,
      streamerId: STREAMER,
      resolveProvider: () => scriptedProvider(files),
    });

    assert.throws(
      () =>
        jobs.startRevision({
          streamerId: STREAMER,
          definitionId: "def-rev-lib",
          fromVersion: 1,
          feedback: "make it bigger",
        }),
      /library/i
    );
  });
});
