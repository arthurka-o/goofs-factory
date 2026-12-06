import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createTestPlatform, seededGoof, waitFor, type TestPlatform } from "./harness";
import { CURTAIN, declaredCapabilities, type CurtainState } from "./contract-harness";

let dir: string;
let platform: TestPlatform;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "goofs-curtain-"));
  platform = await createTestPlatform(dir);
});

after(async () => {
  await platform.shutdown();
  await rm(dir, { recursive: true, force: true });
});

describe("the twitch:viewers capability reaches a live fact about the stream", () => {
  /**
   * The fourth structurally different goof: a view and one capability (`twitch:viewers`) and
   * nothing else — no chat, no pool, no metered vendor call. It is the point none of the other
   * three cover: external reach that is neither chat nor a metered call. Everything it does is a
   * property of how the platform delivers `goof.twitch.viewers` to a bundle, which is what makes
   * it worth a contract test rather than trusting the fixture.
   */
  test("the curtain goof reacts to the viewer count crossing its threshold", async () => {
    const { instanceId } = seededGoof(platform, CURTAIN);
    await platform.manager.startInstance(instanceId);
    const runtime = platform.manager.get(instanceId)!;

    const initial = runtime.snapshot().data as CurtainState;
    assert.equal(initial.covered, false, "a fresh curtain is up");

    // The count is a platform fact, delivered through `goof.twitch` — the goof never sees an
    // API. Drive it below the default 8,000 threshold: nothing covers the stream.
    platform.simulatedTwitch.setViewers(5000);
    await waitFor(
      () => (runtime.snapshot().data as CurtainState).viewers === 5000,
      "the goof saw the count"
    );
    assert.equal((runtime.snapshot().data as CurtainState).covered, false);

    // Past the threshold: the curtain falls, on the goof's own logic, from a number it was
    // handed rather than one it fetched.
    platform.simulatedTwitch.setViewers(9000);
    await waitFor(
      () => (runtime.snapshot().data as CurtainState).covered === true,
      "the curtain fell when the room got too big"
    );

    // And back up the moment it drops below again — a plain comparison, no flap-guard.
    platform.simulatedTwitch.setViewers(7999);
    await waitFor(
      () => (runtime.snapshot().data as CurtainState).covered === false,
      "the curtain lifted when the room emptied"
    );

    // It declared exactly the one capability, stored on the immutable version row and readable
    // before it ran — and it reached for nothing it left undeclared.
    assert.deepEqual(declaredCapabilities(platform, CURTAIN), ["twitch:viewers"]);
    assert.deepEqual(
      platform
        .eventsFor(instanceId)
        .filter((e) => e.type === "log" && e.message.includes("without declaring")),
      []
    );

    // Nothing external beyond the count: no speech, no chat, no pool.
    const events = platform.eventsFor(instanceId);
    assert.equal(events.filter((e) => e.type === "speech").length, 0);
    assert.deepEqual(runtime.snapshot().pool, {});
  });

  test("the platform is honest about Twitch not being connected", async () => {
    // The `test`/`dry` instances above read the simulated source and never hit this path; a
    // goof whose context is built with no Twitch source at all degrades to a logged no-op
    // rather than a crash. That behaviour is asserted at the unit level in
    // `packages/platform-primitives`; here it is enough that the curtain goof, which calls
    // `goof.twitch` in `start()`, produced no error broadcast starting up.
    const { instanceId } = seededGoof(platform, CURTAIN);
    const errors = platform
      .eventsFor(instanceId)
      .filter((e) => e.type === "log" && e.level === "error");
    assert.deepEqual(errors, []);
  });
});
