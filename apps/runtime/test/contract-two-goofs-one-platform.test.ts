import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { RuntimeEvent } from "@goofs/types";
import { createTestPlatform, seededGoof, waitFor, type TestPlatform } from "./harness";
import { declaredCapabilities, SPOTLIGHT, BINGO, type BingoState, type SpotlightState } from "./contract-harness";

let dir: string;
let platform: TestPlatform;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-contract-m2a-platform-"));
  platform = await createTestPlatform(dir);
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

describe("M2 (a) — two structurally different goofs, one platform", () => {
  test("the spotlight goof runs: pool, reroll, chat, and platform-owned speech", async () => {
    const { instanceId } = seededGoof(platform, SPOTLIGHT);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    // Rerolling before anyone has opted in is normal, not an error.
    assert.equal(runtime.dispatchControl("reroll", null), true);
    assert.equal((runtime.snapshot().data as SpotlightState).selected, null);

    platform.simulated.inject("pixel_pat", "!play");
    await waitFor(
      () => Object.values(runtime.snapshot().pool).some((p) => p.length > 0),
      "viewer joined the pool"
    );

    // Assign a clip to the fanfare pad — a press carrying its URL, exactly what the panel
    // sends. (That press plays it once too; the goof fires the same control on the next pick.)
    const fanfareClip = "/api/assets/22222222-2222-2222-2222-222222222222.mp3";
    runtime.dispatchControl("fanfare", fanfareClip);
    const audioBeforePick = platform
      .eventsFor(instanceId)
      .filter((e) => e.type === "audio").length;

    runtime.dispatchControl("reroll", null);
    await waitFor(
      () => (runtime.snapshot().data as SpotlightState).selected !== null,
      "a viewer was selected"
    );
    const selected = (runtime.snapshot().data as SpotlightState).selected!;
    assert.equal(selected.displayName, "pixel_pat");

    // The pick fired the fanfare on the goof's own decision — goof.audio.play("fanfare"), not
    // a press. Exactly one new audio event, carrying the assigned clip the goof never saw.
    const audio = platform
      .eventsFor(instanceId)
      .filter((e): e is Extract<RuntimeEvent, { type: "audio" }> => e.type === "audio");
    assert.equal(audio.length, audioBeforePick + 1, "one pick, one fanfare");
    assert.equal(audio.at(-1)!.controlId, "fanfare");
    assert.equal(audio.at(-1)!.url, fanfareClip, "resolved from the control the goof named");

    // A message from someone else is ignored; one from the selected viewer is spoken.
    platform.simulated.inject("someone_else", "hello?");
    platform.simulated.inject("pixel_pat", "hi chat");

    await waitFor(
      () => platform.eventsFor(instanceId).some((e) => e.type === "speech"),
      "speech was delivered"
    );

    const speech = platform
      .eventsFor(instanceId)
      .filter((e): e is Extract<RuntimeEvent, { type: "speech" }> => e.type === "speech");
    assert.equal(speech.length, 1, "only the selected viewer is voiced");
    assert.equal(speech[0].text, "hi chat");
    assert.equal(speech[0].speaker, "spotlight", "the goof names a speaker, not a channel");

    // The whole point of platform-owned audio: the goof's state never carries an audio URL,
    // which is also what makes opaque state and TTS non-contradictory.
    const published = JSON.stringify(runtime.snapshot().data);
    assert.ok(speech[0].audioUrl.startsWith("test://audio/"));
    assert.ok(!published.includes("test://audio"), "goof state must not contain audio URLs");
    assert.ok(!published.includes("audioUrl"));
    assert.ok(!published.includes(fanfareClip), "nor the fanfare clip it triggered");

    // Everything it just did, it declared — and nothing warned.
    assert.deepEqual(declaredCapabilities(platform, SPOTLIGHT).sort(), [
      "audio",
      "chat:read",
      "pool",
      "tts",
    ]);
    assert.deepEqual(
      platform
        .eventsFor(instanceId)
        .filter((e) => e.type === "log" && e.message.includes("without declaring")),
      []
    );
  });

  test("the bingo goof runs on the same platform using no capabilities at all", async () => {
    const { instanceId } = seededGoof(platform, BINGO);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    const initial = runtime.snapshot().data as BingoState;
    assert.equal(initial.marked.length, 0);
    assert.equal(initial.cells.length, 25);

    // A grid press: an id that was never declared as a descriptor, carrying a payload. This
    // is the case a closed control union cannot express at all.
    assert.equal(runtime.dispatchControl("board:7", "7"), true);
    await waitFor(
      () => (runtime.snapshot().data as BingoState).marked.length === 1,
      "square 7 was marked"
    );
    assert.deepEqual((runtime.snapshot().data as BingoState).marked, [7]);

    // Re-declaring controls at runtime is normal: the board's marks live in the declaration.
    const declared = runtime.snapshot().controls;
    const board = declared.find((c) => c.id === "board");
    assert.ok(board && board.kind === "grid");
    assert.equal(board.cells[7].state, "marked");
    assert.equal(board.cells[6].state, undefined);

    // A collection replaced wholesale, not index-merged — the exact shape of state change
    // that a flat-scalar goof could never have surfaced.
    runtime.dispatchControl("board:7", "7");
    await waitFor(
      () => (runtime.snapshot().data as BingoState).marked.length === 0,
      "square 7 was unmarked"
    );

    for (const i of [0, 1, 2, 3, 4]) runtime.dispatchControl(`board:${i}`, String(i));
    await waitFor(
      () => (runtime.snapshot().data as BingoState).lines.length > 0,
      "a winning line was detected"
    );
    assert.deepEqual((runtime.snapshot().data as BingoState).lines, [[0, 1, 2, 3, 4]]);

    // Nothing external: bingo never speaks, never reads chat, never touches the pool.
    const bingoEvents = platform.eventsFor(instanceId);
    assert.equal(bingoEvents.filter((e) => e.type === "speech").length, 0);
    assert.deepEqual(runtime.snapshot().pool, {});

    // ...and it said so up front. The three assertions above describe how this fixture
    // happens to behave; this one is a property of the bundle, stored on the immutable
    // version row and readable before the goof ever ran.
    assert.deepEqual(declaredCapabilities(platform, BINGO), []);

    // No capability warnings, which is the structural form of the same claim: bingo did not
    // reach for anything it left undeclared, and it declared nothing.
    assert.deepEqual(
      bingoEvents.filter((e) => e.type === "log" && e.message.includes("without declaring")),
      []
    );
  });

  /**
   * Reads the two instances the tests above started, and the state they left behind.
   *
   * Deliberate, and the reason the whole block shares one platform: "both goofs are running
   * at once" is only a claim worth making about goofs that were started independently and
   * have been doing their own thing since. Rebuilding them here would assert two goofs can be
   * started, which is what the two tests above already say one at a time.
   *
   * The cost is that this block is order-dependent and cannot be run a test at a time. Any
   * new test placed between these must leave both instances running.
   */
  test("both goofs are running at once and neither is the platform's special case", async () => {
    const spotlight = platform.manager.get(seededGoof(platform, SPOTLIGHT).instanceId)!;
    const bingo = platform.manager.get(seededGoof(platform, BINGO).instanceId)!;

    assert.equal(spotlight.isRunning(), true);
    assert.equal(bingo.isRunning(), true);

    // Stopping one must not disturb the other — the lifecycle is per instance.
    await bingo.stop();
    assert.equal(bingo.isRunning(), false);
    assert.equal(spotlight.isRunning(), true);
    assert.equal(
      (spotlight.snapshot().data as SpotlightState).selected?.displayName,
      "pixel_pat"
    );

    await bingo.start();
    assert.equal(bingo.isRunning(), true);
  });
});
