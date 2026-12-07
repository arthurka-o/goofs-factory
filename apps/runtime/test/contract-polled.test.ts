import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createTestPlatform, seededGoof, type TestPlatform } from "./harness";

/**
 * A polled control has no handler, but `dispatchControl` must return true; `test.press` passes it to generated tests.
 * Soundboard `audio` pads are where audio and polled rules overlap.
 */

let dir: string;
let platform: TestPlatform;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-polled-"));
  platform = await createTestPlatform(dir);
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

describe("a polled control reports its dispatch as handled", () => {
  test("an audio pad is handled for the audio reason, with no polled flag", async () => {
    const { instanceId } = seededGoof(platform, "def-soundboard");
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    const pads = runtime.snapshot().controls;
    assert.ok(pads.every((c) => c.kind === "audio"));

    const clip = "/api/assets/22222222-2222-2222-2222-222222222222.mp3";
    // Assign-and-play in one dispatch, with nothing listening.
    assert.equal(runtime.dispatchControl("pad:1", clip), true);
    assert.equal(runtime.dispatchControl("pad:2", clip), true);
    // The control that declares the kind does the work; `handled` is not the handler count.
    assert.equal(
      runtime.dispatchControl("pad:3", null),
      false,
      "no clip assigned is still a no-op, polled or not"
    );
  });

  test("a control nobody declared is not excusable", async () => {
    const { instanceId } = seededGoof(platform, "def-soundboard");
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    // A stale panel pressing something the goof does not declare has no descriptor to carry
    // `polled` or an audio kind, so it stays a reported no-op.
    assert.equal(runtime.dispatchControl("gone", "x"), false);
  });

  test("the runtime reports both routes, and does not shadow either", async () => {
    // `platform-primitives` owns the polled rule; the runtime's `audio` carve-out sits in front of it and must not shadow it.
    // The polled rule must not shadow the subscription route either.
    const { instanceId } = seededGoof(platform, "def-soundboard");
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    const clip = "/api/assets/33333333-3333-3333-3333-333333333333.mp3";
    assert.equal(runtime.dispatchControl("pad:5", clip), true, "audio pads keep their route");

    const bingo = seededGoof(platform, "def-bingo");
    await platform.manager.startInstance(bingo.instanceId);
    const bingoRuntime = platform.manager.get(bingo.instanceId)!;
    assert.equal(
      bingoRuntime.dispatchControl("board:0", "0"),
      true,
      "a subscribed prefix handler is still handled"
    );
  });

  test("a subscribed control still reports handled, and that route is untouched", async () => {
    // The polled flag is additive: a subscribed control stays handled through its subscription.
    const { instanceId } = seededGoof(platform, "def-curtain");
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    assert.equal(runtime.dispatchControl("threshold", 1200), true);
    assert.equal(runtime.dispatchControl("direction", "below"), true);
  });
});
