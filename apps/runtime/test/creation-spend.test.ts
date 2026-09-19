import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { isNull } from "drizzle-orm";
import { createDb, goofUsageEvents, type Db } from "@goofs/db";
import { recordPreInstallUsage, usageTotals } from "../src/goof/usage";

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

const STREAMER = "test-streamer";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-creation-spend-"));
  db = createDb(join(dir, "test.db"));
});

after(async () => {
  (db as unknown as { $client: { close(): void } }).$client.close();
  await rm(dir, { recursive: true, force: true });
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
