import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { goofUsageEvents } from "@goofs/db";
import { createInstance } from "../src/goof/seed";
import { usageTotals } from "../src/goof/usage";
import {
  createTestPlatform,
  seededGoof,
  waitFor,
  type TestPlatform,
} from "./harness";

const SPOTLIGHT = "def-spotlight";
const BINGO = "def-bingo";

function rowsFor(platform: TestPlatform, instanceId: string) {
  return platform.db
    .select()
    .from(goofUsageEvents)
    .where(eq(goofUsageEvents.goofInstanceId, instanceId))
    .all();
}

/** Drives spotlight all the way to one spoken line, which is the only path that meters. */
async function speakOnce(
  platform: TestPlatform,
  instanceId: string,
  viewer: string,
  text: string
): Promise<void> {
  const runtime = platform.manager.get(instanceId)!;

  platform.simulated.inject(viewer, "!play");
  await waitFor(
    () => Object.values(runtime.snapshot().pool).some((p) => p.length > 0),
    `${instanceId}: viewer joined the pool`
  );

  runtime.dispatchControl("reroll", null);
  await waitFor(
    () => (runtime.snapshot().data as { selected: unknown }).selected !== null,
    `${instanceId}: a viewer was selected`
  );

  platform.simulated.inject(viewer, text);
  await waitFor(
    () => rowsFor(platform, instanceId).length > 0,
    `${instanceId}: the spoken line was metered`
  );
}

describe("metered usage is recorded per instance, carrying the vendor", () => {
  let dir: string;
  let platform: TestPlatform;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-usage-"));
    platform = await createTestPlatform(dir);
  });

  after(async () => {
    await platform.shutdown();
    await rm(dir, { recursive: true, force: true });
  });

  test("a spoken line writes one attributed row naming the provider", async () => {
    const { instanceId, definitionId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);

    await speakOnce(platform, instanceId, "pixel_pat", "hi chat");

    const rows = rowsFor(platform, instanceId);
    assert.equal(rows.length, 1, "one call, one row");

    const [row] = rows;
    assert.equal(row.kind, "tts");
    assert.equal(row.provider, "test", "the vendor that actually served it, since rates differ");
    assert.equal(row.characters, "hi chat".length, "TTS bills characters");
    assert.equal(row.voiceAlias, "spotlight", "the role the goof asked for");
    assert.equal(row.inputTokens, 0);
    assert.equal(row.outputTokens, 0);

    // All three ids on the row, because it carries no foreign keys: a bill has to survive the
    // goof it was for being deleted.
    assert.equal(row.goofInstanceId, instanceId);
    assert.equal(row.goofDefinitionId, definitionId);
    assert.equal(row.streamerId, "test-streamer");
  });

  test("a goof that reaches for nothing is billed for nothing", async () => {
    const { instanceId } = seededGoof(platform, BINGO);
    await platform.manager.startInstance(instanceId);

    const runtime = platform.manager.get(instanceId)!;
    runtime.dispatchControl("board:3", "3");
    await waitFor(
      () => (runtime.snapshot().data as { marked: number[] }).marked.length === 1,
      "bingo marked a square"
    );

    assert.deepEqual(rowsFor(platform, instanceId), [], "no external reach, no spend");

    const totals = usageTotals(platform.db, instanceId);
    assert.deepEqual(totals, {
      tts: { calls: 0, characters: 0 },
      llm: { calls: 0, inputTokens: 0, outputTokens: 0 },
      providers: [],
    });
  });

  test("two instances of one definition are billed separately", async () => {
    const spotlight = seededGoof(platform, SPOTLIGHT);

    const second = createInstance(platform.db, {
      id: "inst-spotlight-second-streamer",
      streamerId: "other-streamer",
      definitionId: spotlight.definitionId,
      version: spotlight.version,
    });
    await platform.manager.startInstance(second);

    const before = rowsFor(platform, spotlight.instanceId).length;
    await speakOnce(platform, second, "other_viewer", "a line from the other stream");

    const secondRows = rowsFor(platform, second);
    assert.equal(secondRows.length, 1);
    assert.equal(secondRows[0].streamerId, "other-streamer", "billed to the other streamer");
    assert.equal(
      secondRows[0].goofDefinitionId,
      spotlight.definitionId,
      "same code, so the definition is shared and only the instance separates them"
    );

    // The first instance is subscribed to the same simulated chat, so it may well have spoken
    // too. What must not happen is the two totals running together.
    assert.ok(
      rowsFor(platform, spotlight.instanceId).every((r) => r.streamerId === "test-streamer"),
      "one streamer's rows never land under the other's instance"
    );
    assert.ok(
      usageTotals(platform.db, second).tts.characters <
        "a line from the other stream".length + 1,
      "the second instance's total counts only its own line"
    );
    assert.ok(before >= 1, "the first instance kept the row it already had");
  });

  test("the snapshot reports the same totals the table holds", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);

    const rows = rowsFor(platform, instanceId);
    const characters = rows.reduce((sum, row) => sum + row.characters, 0);

    const snapshot = await platform.manager.snapshot(instanceId);
    assert.equal(snapshot.usage.tts.calls, rows.length);
    assert.equal(snapshot.usage.tts.characters, characters);
    assert.deepEqual(snapshot.usage.providers, ["test"]);
    assert.equal(snapshot.usage.llm.calls, 0);
  });
});

describe("spend survives a runtime restart", () => {
  let dir: string;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "goofs-usage-restart-"));
  });

  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** In-memory usage counters silently reset to zero on deploy, so totals must be read back from the database table. */
  test("totals are read back after the process goes away and comes back", async () => {
    const first = await createTestPlatform(dir);
    const { instanceId } = seededGoof(first, SPOTLIGHT);
    await first.manager.startInstance(instanceId);
    await speakOnce(first, instanceId, "pixel_pat", "before the restart");

    const spentBefore = usageTotals(first.db, instanceId);
    assert.equal(spentBefore.tts.characters, "before the restart".length);
    await first.shutdown();

    const second = await createTestPlatform(dir);
    try {
      const snapshot = await second.manager.snapshot(instanceId);
      assert.deepEqual(
        snapshot.usage,
        spentBefore,
        "a restart must not forget what a streamer already spent"
      );
    } finally {
      await second.shutdown();
    }
  });
});
