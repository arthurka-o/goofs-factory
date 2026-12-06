import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createTestPlatform, seededGoof, waitFor } from "./harness";
import { BINGO, SPOTLIGHT, type BingoState, type SpotlightState } from "./contract-harness";

let dir: string;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-restart-"));
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("M2 (c) — a runtime restart restores state, controls, and the viewer pool", () => {
  /**
   * A streamer must not lose a half-marked board because we deployed mid-stream. This is the
   * condition that makes durable state a property of the platform rather than a promise, and
   * it is checked against a real second process-lifetime over the same database file.
   */
  test("a half-marked board is still half-marked after the runtime dies", async () => {
    const before = await createTestPlatform(dir);
    const bingo = seededGoof(before, BINGO);
    const spotlight = seededGoof(before, SPOTLIGHT);

    await before.manager.startInstance(bingo.instanceId);
    await before.manager.startInstance(spotlight.instanceId);

    const board = before.manager.get(bingo.instanceId)!;
    for (const i of [2, 8, 14]) board.dispatchControl(`board:${i}`, String(i));
    await waitFor(
      () => (board.snapshot().data as BingoState).marked.length === 3,
      "three squares were marked"
    );

    before.simulated.inject("queue_of_hearts", "!play");
    const spot = before.manager.get(spotlight.instanceId)!;
    await waitFor(
      () => (spot.snapshot().pool["!play"] ?? []).length === 1,
      "a viewer opted in"
    );
    spot.dispatchControl("reroll", null);
    await waitFor(
      () => (spot.snapshot().data as SpotlightState).selected !== null,
      "a viewer was selected"
    );

    // The process goes away. Not a stop: `running` must survive, or boot resumes nothing.
    await before.shutdown();

    const after = await createTestPlatform(dir);
    try {
      await after.manager.bootRunning();

      const rebootedBoard = after.manager.get(bingo.instanceId);
      assert.ok(rebootedBoard, "the bingo instance was resumed automatically");
      assert.equal(rebootedBoard.isRunning(), true);
      assert.deepEqual(
        (rebootedBoard.snapshot().data as BingoState).marked,
        [2, 8, 14],
        "the half-marked board came back half-marked"
      );

      // Controls survive too, so the panel renders correctly before anything is pressed.
      const declared = rebootedBoard.snapshot().controls.find((c) => c.id === "board");
      assert.ok(declared && declared.kind === "grid");
      assert.equal(declared.cells[8].state, "marked");

      const rebootedSpot = after.manager.get(spotlight.instanceId)!;
      assert.equal(
        (rebootedSpot.snapshot().data as SpotlightState).selected?.displayName,
        "queue_of_hearts",
        "the selected viewer survived the restart"
      );
      assert.equal(
        (rebootedSpot.snapshot().pool["!play"] ?? []).length,
        1,
        "the opt-in pool survived, so nobody has to type !play again"
      );

      // And the restored state is live, not a frozen snapshot.
      rebootedBoard.dispatchControl("board:3", "3");
      await waitFor(
        () => (rebootedBoard.snapshot().data as BingoState).marked.length === 4,
        "the resumed goof still responds to controls"
      );
    } finally {
      await after.shutdown();
    }
  });

  test("an explicit stop is remembered as a stop, and reset returns to initial state", async () => {
    const platform = await createTestPlatform(dir);
    try {
      const bingo = seededGoof(platform, BINGO);
      await platform.manager.bootRunning();

      const board = platform.manager.get(bingo.instanceId)!;
      assert.equal(board.isRunning(), true);

      await board.resetState();
      assert.deepEqual(
        (board.snapshot().data as BingoState).marked,
        [],
        "reset returns the goof to its declared initial state"
      );
      assert.equal(board.isRunning(), true, "reset restarts a running goof");

      await board.stop();
    } finally {
      await platform.shutdown();
    }

    // A stopped goof stays stopped across a restart: lifecycle is persisted, not inferred
    // from process uptime.
    const later = await createTestPlatform(dir);
    try {
      await later.manager.bootRunning();
      assert.equal(
        later.manager.get(seededGoof(later, BINGO).instanceId),
        undefined,
        "a goof the streamer stopped is not resumed"
      );
    } finally {
      await later.shutdown();
    }
  });
});
