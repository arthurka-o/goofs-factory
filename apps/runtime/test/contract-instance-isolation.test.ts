import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { goofInstances } from "@goofs/db";
import { createInstance } from "../src/goof/seed";
import { createTestPlatform, seededGoof, waitFor, type TestPlatform } from "./harness";
import { BINGO, type BingoState } from "./contract-harness";

let dir: string;
let platform: TestPlatform;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-instances-"));
  platform = await createTestPlatform(dir);
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

describe("M2 (b) — one definition, many instances, independent state", () => {
  /**
   * The cheapest possible proof that the definition/instance split and capability-passing
   * actually hold. The first build's module-level `Map<streamerId, session>` that goof code
   * reached into by id could not have passed this at all.
   */
  test("two instances of the same definition share code and share nothing else", async () => {
    const bingo = seededGoof(platform, BINGO);

    const second = createInstance(platform.db, {
      id: "inst-bingo-second-streamer",
      streamerId: "other-streamer",
      definitionId: bingo.definitionId,
      version: bingo.version,
    });

    await platform.manager.startInstance(bingo.instanceId);
    await platform.manager.startInstance(second);

    const first = platform.manager.get(bingo.instanceId)!;
    const other = platform.manager.get(second)!;

    first.dispatchControl("board:1", "1");
    other.dispatchControl("board:20", "20");
    other.dispatchControl("board:21", "21");

    await waitFor(
      () => (other.snapshot().data as BingoState).marked.length === 2,
      "the second instance marked two squares"
    );

    assert.deepEqual((first.snapshot().data as BingoState).marked, [1]);
    assert.deepEqual((other.snapshot().data as BingoState).marked, [20, 21]);

    // Same code, different instances: one compiled module, two contexts.
    const rows = platform.db
      .select()
      .from(goofInstances)
      .all()
      .filter((r) => r.goofDefinitionId === bingo.definitionId);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].pinnedVersion, rows[1].pinnedVersion);

    // Events are addressed per instance, never per streamer.
    const firstStates = platform
      .eventsFor(bingo.instanceId)
      .filter((e) => e.type === "state");
    const otherStates = platform.eventsFor(second).filter((e) => e.type === "state");
    assert.ok(firstStates.length > 0 && otherStates.length > 0);
  });
});
