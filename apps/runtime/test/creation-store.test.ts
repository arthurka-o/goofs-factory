import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { createDb, goofDefinitions, goofInstances, type Db } from "@goofs/db";
import { storeGoofBundle } from "../src/goof/seed";
import { readBundle } from "./harness";

let dir: string;
let db: Db;
let cacheRoot: string;

const STREAMER = "test-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-store-"));
  db = createDb(join(dir, "test.db"));
  cacheRoot = join(dir, "goof-cache");
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("storing a bundle that arrived in memory", () => {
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
   * `kind` is derived from the bundle, so the bundle must declare `llm`.
   * "Derived" and "defaulted to static" are indistinguishable.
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
