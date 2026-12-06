import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { RuntimeEvent } from "@goofs/types";
import { createTestPlatform, seededGoof, waitFor, type TestPlatform } from "./harness";
import { declaredCapabilities, SOUNDBOARD } from "./contract-harness";

let dir: string;
let platform: TestPlatform;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-soundboard-"));
  platform = await createTestPlatform(dir);
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

describe("the audio control kind plays a clip the goof never touches", () => {
  /**
   * The soundboard is the third structurally different goof: no view, no state, no capability,
   * and a `logic.ts` that only declares its pads. Everything it does is a property of how the
   * platform handles the `audio` control kind — which is exactly what makes it worth a contract
   * test rather than trusting the fixture.
   */
  test("a press on an audio control emits an audio event and the goof stays opaque", async () => {
    const { instanceId } = seededGoof(platform, SOUNDBOARD);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    const pads = runtime.snapshot().controls;
    assert.equal(pads.length, 12, "twelve pads, declared at start");
    assert.ok(pads.every((c) => c.kind === "audio"));

    const clip = "/api/assets/11111111-1111-1111-1111-111111111111.mp3";

    // Assigning a clip and firing it are the same dispatch — see AudioControl. Either way the
    // platform emits a playback event; nothing in the goof is listening.
    assert.equal(runtime.dispatchControl("pad:3", clip), true, "an audio press is never a no-op");

    await waitFor(
      () => platform.eventsFor(instanceId).some((e) => e.type === "audio"),
      "an audio event was broadcast"
    );

    const audio = platform
      .eventsFor(instanceId)
      .filter((e): e is Extract<RuntimeEvent, { type: "audio" }> => e.type === "audio");
    assert.equal(audio.length, 1);
    assert.equal(audio[0].url, clip, "the event carries the clip the panel assigned");
    assert.equal(audio[0].controlId, "pad:3", "keyed by the pad, so the overlay can channel it");

    // The clip URL lives on the instance's control values, never in goof state — same boundary
    // as speech, and here the goof has no state at all.
    assert.deepEqual(runtime.snapshot().data, {}, "a soundboard publishes nothing");
    assert.equal(runtime.currentControlValues()["pad:3"], clip, "the assignment persists");

    // Firing again with no fresh assignment still plays: the panel re-sends the stored URL.
    runtime.dispatchControl("pad:3", clip);
    await waitFor(
      () => platform.eventsFor(instanceId).filter((e) => e.type === "audio").length === 2,
      "a replay is another event"
    );

    // Declared nothing, reached for nothing, warned about nothing.
    assert.deepEqual(declaredCapabilities(platform, SOUNDBOARD), []);
    assert.deepEqual(
      platform
        .eventsFor(instanceId)
        .filter((e) => e.type === "log" && e.message.includes("without declaring")),
      []
    );
  });

  test("an audio control with no clip assigned does nothing", async () => {
    const { instanceId } = seededGoof(platform, SOUNDBOARD);
    const runtime = platform.manager.get(instanceId)!;
    const before = platform.eventsFor(instanceId).filter((e) => e.type === "audio").length;

    // A bare press with no value — the panel disables this, but the runtime must not assume it.
    runtime.dispatchControl("pad:8", null);
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(
      platform.eventsFor(instanceId).filter((e) => e.type === "audio").length,
      before,
      "no clip, no sound"
    );
  });
});
