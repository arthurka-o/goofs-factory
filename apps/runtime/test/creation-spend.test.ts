import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { isNull } from "drizzle-orm";
import { createDb, goofUsageEvents, type Db } from "@goofs/db";
import { recordPreInstallUsage, usageTotals } from "../src/goof/usage";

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

  /** A placeholder instance row would be silently counted as runtime spend in the totals a streamer reads off the panel. */
  test("never lands in what an instance is shown to have spent", () => {
    const totals = usageTotals(db, "inst-generated");
    assert.equal(totals.llm.calls, 0);
    assert.equal(totals.llm.inputTokens, 0);
    assert.deepEqual(totals.providers, []);
  });
});
