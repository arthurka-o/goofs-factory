import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createTestPlatform, seededGoof, type TestPlatform } from "./harness";

/**
 * `polled` is the declaration that a valued control is read on demand rather than subscribed
 * to, and this file is the runtime half of it: `dispatchControl` must answer `true` for one,
 * because the dispatch accomplished something even though no handler ran.
 *
 * Found by Arthur using it, twice. The fullscreen-picture goof's `fadeSeconds` is read inside
 * the `show` handler — the next show uses the streamer's latest setting, so reacting at change
 * time would fire the wrong thing — and the panel raised a red *"Nothing is listening"*. The
 * value had persisted correctly the whole time; only the answer was wrong.
 *
 * Why the runtime and not just the panel: `test.press` returns this boolean to generated tests
 * (`platform-primitives/src/testing.ts`), so a test asserting `test.assert(handled, ...)` on a
 * polled control would be told a working control is dead. Fixing only the web panel leaves the
 * codegen pipeline feeding on a lie.
 *
 * There is no contract goof that declares `polled` yet — the four seeded ones either subscribe
 * (`curtain`, `bingo`) or are exempt by kind (`image`/`audio`). This is asserted against the
 * soundboard because its pads are `audio`, the case where the two routes deliberately overlap.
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
  /**
   * The soundboard declares twelve `audio` pads and its `logic.ts` has no handler for any of
   * them, so it is the one seeded goof whose controls are genuinely unlistened. Its pads pass
   * `dispatchControl` for the *audio* reason rather than the `polled` one, which is what makes
   * it the useful place to pin both routes apart.
   */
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
    // The same boolean reached through the runtime rather than the registry directly — the
    // path the panel's POST lands on. `platform-primitives` owns the polled rule; this pins
    // that the runtime's own `audio` carve-out in front of it has not come to shadow it, and
    // that the subscription route is untouched.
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
    // `curtain` subscribes to both its valued controls (`logic.ts` calls
    // `controls.on(THRESHOLD_CONTROL, evaluate)`), so this pins the other half: the flag is
    // additive, and a working subscription was never the problem.
    const { instanceId } = seededGoof(platform, "def-curtain");
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    assert.equal(runtime.dispatchControl("threshold", 1200), true);
    assert.equal(runtime.dispatchControl("direction", "below"), true);
  });
});
